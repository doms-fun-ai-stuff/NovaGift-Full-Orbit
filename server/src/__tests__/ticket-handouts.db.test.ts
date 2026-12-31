import './setup';
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import express from 'express';
import { randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

// One ticket is either handed out as a file or emailed, never both (third review, defect 3), checked
// against a real PostgreSQL database through the real routes. Gate: RUN_DB_TESTS=true with DATABASE_URL
// pointing at a disposable, migrated database (see the report for the throwaway container used).
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';

vi.hoisted(() => {
  process.env.NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
  process.env.HORIZON_URL = 'http://127.0.0.1:9';
  process.env.QR_BASE_URL = 'http://localhost:5173';
  return true;
});
vi.mock('../config/env.js', () => ({
  env: {
    APP_BASE_URL: 'http://localhost:5173',
    QR_BASE_URL: 'http://localhost:5173',
    HORIZON_URL: 'http://127.0.0.1:9',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    JWT_SECRET: 'handouts-db-test',
    USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    PAYOUT_SLIPPAGE_BPS: 100,
  },
}));
vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn().mockResolvedValue(undefined) }));
const OWNER = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, _res: unknown, next: () => void) => {
    req.auth = { wallet: 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG' };
    next();
  },
}));

const HOUR = 3_600_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const unique = () => randomBytes(6).toString('hex');

let prisma: PrismaClient;
let app: express.Express;

beforeAll(async () => {
  if (!RUN_DB_TESTS) return;
  ({ prisma } = await import('../db/client.js'));
  const qrRoutes = (await import('../routes/qr.js')).default;
  app = express().use(express.json()).use('/api/qr', qrRoutes);
});
afterAll(async () => {
  if (RUN_DB_TESTS) await prisma.$disconnect();
});

type TicketSpec = { status?: 'ACTIVE' | 'RESERVED' | 'USED'; assignedContact?: string; exportedAt?: Date };

/** A live POOL event owned by OWNER (or by someone else), with one ticket per spec. */
async function eventWith(specs: TicketSpec[], ownerWallet = OWNER, eventType: 'POOL' | 'ASSIGNED' = 'POOL') {
  const project = await prisma.project.create({
    data: { kind: 'QR_EVENT', name: 'Handouts ' + unique(), assetCode: 'XLM', budget: '9', status: 'ACTIVE', ownerWallet },
  });
  const event = await prisma.qrEvent.create({
    data: {
      projectId: project.id,
      startAt: new Date(Date.now() - HOUR),
      endAt: new Date(Date.now() + HOUR),
      eventType,
      poolSize: specs.length,
      amountAtomic: 30_000_000n,
      depositMemo: 'NG-' + unique().toUpperCase(),
    },
  });
  const tickets = [];
  for (const spec of specs) {
    tickets.push(
      await prisma.qrCode.create({
        data: { eventId: event.id, code: unique().toUpperCase().slice(0, 8), status: spec.status ?? 'ACTIVE', assignedContact: spec.assignedContact, exportedAt: spec.exportedAt },
      }),
    );
  }
  return { projectId: project.id, eventId: event.id, tickets };
}

const handouts = (eventId: string, body: object = {}) => request(app).post('/api/qr/events/' + eventId + '/handouts').send(body);
const invite = (eventId: string, codeId: string, email: string, extra: object = {}) =>
  request(app).post('/api/qr/events/' + eventId + '/invites').send({ email, codeId, ...extra });
const ids = (res: request.Response) => (res.body.codes ?? []).map((c: { id: string }) => c.id).sort();
const invitesFor = (codeId: string) => prisma.outbox.count({ where: { dedupeKey: { startsWith: 'qr_invite:' + codeId + ':' } } });

/** Holds the ticket's row the way a slow concurrent request would, so the next two requests queue behind it in order. */
function holdTicket(codeId: string, ms: number) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "QrCode" WHERE id = ${codeId} FOR UPDATE`;
      await sleep(ms);
    },
    { timeout: ms + 15_000, maxWait: 10_000 },
  );
}

describe.skipIf(!RUN_DB_TESTS)('ticket handouts and invites on a real database', () => {
  it('hands out only tickets nobody has: never emailed, used, held or assigned ones; a repeat returns the same tickets', async () => {
    const earlier = new Date(Date.now() - 10 * 60_000);
    const ev = await eventWith([
      {},
      {},
      { assignedContact: 'guest@example.com' }, // emailed
      { status: 'USED' },
      { status: 'RESERVED' },
      { exportedAt: earlier }, // exported before: printing again is allowed
    ]);
    const [free1, free2, emailed, used, held, exported] = ev.tickets;
    const other = await eventWith([{}]);

    const first = await handouts(ev.eventId);
    expect(first.status).toBe(200);
    expect(ids(first)).toEqual([free1.id, free2.id, exported.id].sort());
    for (const c of first.body.codes) expect(typeof c.code === 'string' && typeof c.exportedAt === 'string').toBe(true);
    expect(first.body.codes.find((c: { id: string }) => c.id === exported.id).exportedAt).toBe(earlier.toISOString());

    const again = await handouts(ev.eventId);
    expect(again.body.codes.sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id))).toEqual(
      first.body.codes.sort((a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id)),
    );

    const some = await handouts(ev.eventId, { codeIds: [free1.id, used.id, emailed.id, held.id, other.tickets[0].id] });
    expect(ids(some)).toEqual([free1.id]);

    const rows = await prisma.qrCode.findMany({ where: { id: { in: [emailed.id, used.id, held.id, other.tickets[0].id] } } });
    expect(rows.map((r) => r.exportedAt)).toEqual([null, null, null, null]);

    // On a POOL event a ticket with an assignedContact (an emailed one) is never handed out, and the route guards ownership like invites.
    const assigned = await eventWith([{ assignedContact: 'ccontact' + unique() }]);
    expect(ids(await handouts(assigned.eventId))).toEqual([]);
    const someoneElses = await eventWith([{}], 'GSOMEONEELSE');
    expect((await handouts(someoneElses.eventId)).status).toBe(403);
    expect((await handouts('cnosuchevent000000000000')).status).toBe(404);
    expect((await handouts(ev.eventId, { codeIds: 'all' })).status).toBe(400);
  });

  it('refuses to email an exported ticket without allowExported (409), and emails it with allowExported', async () => {
    const ev = await eventWith([{}]);
    const [ticket] = ev.tickets;
    expect(ids(await handouts(ev.eventId))).toEqual([ticket.id]);

    const refused = await invite(ev.eventId, ticket.id, 'late@example.com');
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: 'ticket_already_exported', message: "This ticket was already exported, so it may be in someone else's hands" });
    expect(await invitesFor(ticket.id)).toBe(0);
    expect((await prisma.qrCode.findUniqueOrThrow({ where: { id: ticket.id } })).assignedContact).toBeNull();

    const allowed = await invite(ev.eventId, ticket.id, 'late@example.com', { allowExported: true });
    expect(allowed.status).toBe(200);
    expect(await invitesFor(ticket.id)).toBe(1);
    expect((await prisma.qrCode.findUniqueOrThrow({ where: { id: ticket.id } })).assignedContact).toBe('late@example.com');
    // Emailed now, so it is no longer handed out as a file.
    expect(ids(await handouts(ev.eventId))).toEqual([]);
  });

  it('re-inviting the same address to an exported ticket the host already emailed changes nothing; another address is still refused', async () => {
    const ev = await eventWith([{}]);
    const [ticket] = ev.tickets;
    expect(ids(await handouts(ev.eventId))).toEqual([ticket.id]);
    expect((await invite(ev.eventId, ticket.id, 'kept@example.com', { allowExported: true })).status).toBe(200);

    const again = await invite(ev.eventId, ticket.id, 'Kept@Example.com');
    expect([again.status, again.body]).toEqual([200, { invited: true }]);
    expect(await invitesFor(ticket.id)).toBe(1); // one email per ticket and address

    for (const extra of [{}, { allowExported: true }]) {
      const other = await invite(ev.eventId, ticket.id, 'other@example.com', extra);
      expect([other.status, other.body.error]).toEqual([409, 'ticket_already_invited']);
    }
    expect((await prisma.qrCode.findUniqueOrThrow({ where: { id: ticket.id } })).assignedContact).toBe('kept@example.com');
    expect(await invitesFor(ticket.id)).toBe(1);
  });

  it("hands out an Assigned event's ACTIVE tickets whether or not they are bound to a contact, and never used or held ones", async () => {
    const ev = await eventWith([{ assignedContact: 'ccontact' + unique() }, {}, { status: 'USED', assignedContact: 'ccontact' + unique() }, { status: 'RESERVED' }], OWNER, 'ASSIGNED');
    const [bound, unbound] = ev.tickets;
    expect(ids(await handouts(ev.eventId))).toEqual([bound.id, unbound.id].sort());
    expect(ids(await handouts(ev.eventId, { codeIds: [bound.id] }))).toEqual([bound.id]);
    const rows = await prisma.qrCode.findMany({ where: { eventId: ev.eventId }, orderBy: { id: 'asc' } });
    expect(rows.filter((r) => r.exportedAt !== null).map((r) => r.id).sort()).toEqual([bound.id, unbound.id].sort());
    // The binding is kept: the ticket is still claimable only with the contact's wallet.
    expect((await prisma.qrCode.findUniqueOrThrow({ where: { id: bound.id } })).assignedContact).toBe(bound.assignedContact);
  });

  for (const first of ['handout', 'invite'] as const) {
    it('a handout and an invite queued on one ticket end with exactly one winner (' + first + ' first)', async () => {
      const ev = await eventWith([{}]);
      const [ticket] = ev.tickets;
      const lock = holdTicket(ticket.id, 1200);
      await sleep(300);
      const startHandout = () => handouts(ev.eventId, { codeIds: [ticket.id] }).then((r) => r);
      const startInvite = () => invite(ev.eventId, ticket.id, 'race@example.com').then((r) => r);
      const a = first === 'handout' ? startHandout() : startInvite();
      await sleep(300);
      const b = first === 'handout' ? startInvite() : startHandout();
      const [handed, invited] = first === 'handout' ? await Promise.all([a, b]) : (await Promise.all([a, b])).reverse();
      await lock;

      const row = await prisma.qrCode.findUniqueOrThrow({ where: { id: ticket.id } });
      if (first === 'handout') {
        expect(ids(handed)).toEqual([ticket.id]);
        expect([invited.status, invited.body.error]).toEqual([409, 'ticket_already_exported']);
        expect([row.exportedAt !== null, row.assignedContact, await invitesFor(ticket.id)]).toEqual([true, null, 0]);
      } else {
        expect(invited.status).toBe(200);
        expect(ids(handed)).toEqual([]);
        expect([row.exportedAt, row.assignedContact, await invitesFor(ticket.id)]).toEqual([null, 'race@example.com', 1]);
      }
    });
  }

  it('a handout and an invite fired together on one ticket end with exactly one winner, 25 rounds', async () => {
    const outcomes = { handout: 0, invite: 0 };
    for (let round = 0; round < 25; round++) {
      const ev = await eventWith([{}]);
      const [ticket] = ev.tickets;
      const calls = [handouts(ev.eventId, { codeIds: [ticket.id] }), invite(ev.eventId, ticket.id, 'together@example.com')];
      const [handed, invited] = round % 2 === 0 ? await Promise.all(calls) : (await Promise.all([calls[1], calls[0]])).reverse();
      const fileWon = ids(handed).includes(ticket.id);
      const emailWon = invited.status === 200;
      expect([fileWon, emailWon], 'round ' + round).toContain(true);
      expect(fileWon && emailWon, 'round ' + round + ': both a file and an email').toBe(false);
      if (!emailWon) expect(invited.body.error).toBe('ticket_already_exported');
      const row = await prisma.qrCode.findUniqueOrThrow({ where: { id: ticket.id } });
      expect([row.exportedAt !== null, row.assignedContact !== null, await invitesFor(ticket.id)], 'round ' + round).toEqual([fileWon, emailWon, emailWon ? 1 : 0]);
      outcomes[fileWon ? 'handout' : 'invite'] += 1;
    }
    expect(outcomes.handout + outcomes.invite).toBe(25);
  });

  it('shows exportedAt on every ticket of the project details', async () => {
    const ev = await eventWith([{}, {}]);
    await handouts(ev.eventId, { codeIds: [ev.tickets[0].id] });
    const res = await request(app).get('/api/qr/projects/' + ev.projectId);
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.project.qrEvent.codes.map((c: { id: string; exportedAt: string | null }) => [c.id, c.exportedAt]));
    expect(typeof byId[ev.tickets[0].id]).toBe('string');
    expect(Number.isNaN(Date.parse(byId[ev.tickets[0].id]))).toBe(false);
    expect(byId[ev.tickets[1].id]).toBeNull();
  });
});
