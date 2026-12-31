import './setup';
import { createHash, randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { Keypair } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { shortCode } from '../lib/ids.js';
import { mintSession } from '../lib/jwt.js';
import { raceBehindLock, waitForBlocked } from './helpers/db-race.js';

// Real routes, transactions and row locks on the disposable database in scripts/rehearsal/db-suites.mjs.
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
const { lookup, clock } = vi.hoisted(() => ({ lookup: vi.fn(), clock: vi.fn() }));
vi.mock('../lib/clock.js', () => ({ now: clock }));
vi.mock('../lib/funding.js', async (load) => ({
  ...await load<typeof import('../lib/funding.js')>(),
  horizonGet: lookup, distributionAddress: () => null,
}));
vi.mock('../config/env.js', () => ({ env: { QR_BASE_URL: 'http://localhost', APP_BASE_URL: 'http://localhost' } }));
vi.mock('../lib/email.js', () => ({ sendEmail: async () => ({ success: true }) }));

const amountAtomic = 30_000_000n;
const start = Date.UTC(2030, 6, 1);
const endAt = new Date(start + 60_000);
let time: number;
let prisma: PrismaClient;
let app: express.Express;

async function liveEvent(eventType: 'POOL' | 'ASSIGNED' = 'POOL') {
  const ownerWallet = Keypair.random().publicKey();
  const wallet = Keypair.random().publicKey();
  const { id: projectId } = await prisma.project.create({
    data: { ownerWallet, name: 'Claim booking', kind: 'QR_EVENT', status: 'ACTIVE', assetCode: 'XLM', budget: '6' },
  });
  const { id: eventId } = await prisma.qrEvent.create({
    data: {
      projectId, eventType, poolSize: 2, generated: 2, amountAtomic, fundedAtomic: 2n * amountAtomic,
      startAt: new Date(start - 3_600_000), endAt, graceMinutes: 1,
      redemptionMode: 'DURING_EVENT_AND_AFTER', redemptionEndsAt: new Date(start + 86_400_000),
    },
  });
  const contact = eventType === 'ASSIGNED'
    ? await prisma.contact.create({ data: { ownerWallet, wallet, displayName: 'Guest' } })
    : null;
  const ticket = await prisma.qrCode.create({ data: { eventId, code: shortCode(), assignedContact: contact?.id } });
  const other = await prisma.qrCode.create({ data: { eventId, code: shortCode() } });
  const claim = () => request(app).post('/api/qr/claim').send({ code: ticket.code, wallet });
  const issue = (code: string) => request(app).post('/api/qr/passes/issue')
    .send({ projectId, code, email: 'guest@example.invalid' });
  const end = () => request(app).post('/api/qr/projects/' + projectId + '/end')
    .set('Authorization', 'Bearer ' + mintSession(ownerWallet)).send({});
  return { projectId, eventId, wallet, ticket, other, claim, issue, end };
}

type EventFixture = Awaited<ReturnType<typeof liveEvent>>;

/** Check both tickets, every hold, the event counters and all payout jobs for this fixture. */
async function expectBookings(
  { projectId, eventId, wallet, ticket, other }: EventFixture,
  { ended, claimed, reserved }: { ended: boolean; claimed: boolean; reserved?: string },
) {
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: {
      status: true,
      claimPasses: { select: { qrCodeId: true, status: true, reservedAmount: true } },
      qrEvent: { include: { codes: { select: { id: true, status: true, claimedAt: true } } } },
    },
  });
  expect(project.status).toBe(ended ? 'ENDED' : 'ACTIVE');
  expect(project.qrEvent).toMatchObject({
    id: eventId, redeemed: claimed ? 1 : 0, spentAtomic: claimed ? amountAtomic : 0n,
    amountAtomic, fundedAtomic: 2n * amountAtomic, paidAtomic: 0n, refundedAtomic: 0n,
  });
  const codes = project.qrEvent!.codes;
  expect(codes).toHaveLength(2);
  for (const { id } of [ticket, other]) {
    const used = claimed && id === ticket.id;
    expect(codes.find((code) => code.id === id)).toEqual({
      id, status: used ? 'USED' : id === reserved ? 'RESERVED' : 'ACTIVE', claimedAt: used ? new Date(time) : null,
    });
  }
  expect(project.claimPasses.map((pass) => ({ ...pass, reservedAmount: pass.reservedAmount.toString() })))
    .toEqual(reserved ? [{ qrCodeId: reserved, status: 'ISSUED', reservedAmount: '3' }] : []);

  const jobs = await prisma.outbox.findMany({
    where: {
      type: 'QR_PAYOUT',
      OR: [
        { dedupeKey: { in: [ticket.id, other.id].map((id) => 'qr_payout:' + id) } },
        { payload: { path: ['projectId'], equals: projectId } },
        { payload: { path: ['eventId'], equals: eventId } },
      ],
    },
    select: { dedupeKey: true, payload: true },
  });
  expect(jobs).toEqual(claimed ? [{
    dedupeKey: 'qr_payout:' + ticket.id,
    payload: expect.objectContaining({
      claimId: ticket.id, eventId, projectId, recipient: wallet, sponsorType: 'QR_EVENT',
      amountAtomic: amountAtomic.toString(), amount: '3', assetCode: 'XLM',
    }),
  }] : []);
}

describe.skipIf(!RUN_DB_TESTS)('claim booking on PostgreSQL', () => {
  beforeAll(async () => {
    vi.stubEnv('JWT_SECRET', randomBytes(32).toString('hex'));
    ({ prisma } = await import('../db/client.js'));
    const qr = (await import('../routes/qr.js')).default;
    app = express().use(express.json()).use('/api/qr', qr);
  });
  beforeEach(() => {
    time = start;
    clock.mockImplementation(() => new Date(time));
    lookup.mockReset().mockResolvedValue({});
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await prisma?.$disconnect();
  });

  it.each(['released', 'different event', 'deadline'])('R2 a mismatched or late spot rolls back (%s)', async change => {
    const f = await liveEvent();
    const code = change === 'different event' ? (await liveEvent()).ticket : f.ticket;
    const expiresAt = new Date(time + 30_000);
    const raw = randomBytes(32).toString('hex');
    const hash = () => createHash('sha256').update(raw).digest('hex');
    const pass = await prisma.claimPass.create({ data: {
      projectId: f.projectId, email: 'spot@example.invalid', tokenHash: hash(),
      qrCodeId: code.id, expiresAt, reservedAmount: '3',
    } });
    const status = change === 'released' ? 'ACTIVE' : 'RESERVED';
    await prisma.qrCode.update({ where: { id: code.id }, data: { status } });
    const redeem = () => request(app).post('/api/qr/passes/' + raw + '/redeem').send({ wallet: f.wallet });
    if (change === 'deadline') {
      const { PrismaClient } = await import('@prisma/client');
      const blocker = new PrismaClient();
      let pending: Promise<request.Response> | undefined;
      try {
        await blocker.$transaction(async tx => {
          await tx.$queryRaw`SELECT id FROM "ClaimPass" WHERE id = ${pass.id} FOR UPDATE`;
          pending = Promise.resolve(redeem().timeout({ deadline: 10000 }));
          await waitForBlocked(tx, 1);
          time = expiresAt.getTime() + 1;
        });
        expect((await pending)?.body.error).toBe('pass_expired');
      } finally {
        await Promise.allSettled([pending, blocker.$disconnect()]);
      }
    } else {
      expect((await redeem().expect(409)).body.error).toBe('booking_changed');
    }
    const stored = await prisma.claimPass.findUniqueOrThrow({ where: { id: pass.id } });
    expect([stored.status, stored.walletAddress, stored.redeemedAt]).toEqual(['ISSUED', null, null]);
    const ticket = await prisma.qrCode.findUniqueOrThrow({ where: { id: code.id } });
    expect([ticket.status, ticket.claimedAt]).toEqual([status, null]);
    const event = await prisma.qrEvent.findUniqueOrThrow({ where: { id: f.eventId } });
    expect([event.redeemed, event.spentAtomic]).toEqual([0, 0n]);
    expect(await prisma.outbox.count({ where: { dedupeKey: 'qr_payout:' + pass.id } })).toBe(0);
  }, 15000);

  it('books a pool ticket and queues its one payment', async () => {
    const event = await liveEvent();
    const response = await event.claim();
    expect([response.status, response.body.success, response.body.amount, response.body.assetCode]).toEqual([200, true, '3', 'XLM']);
    await expectBookings(event, { ended: false, claimed: true });
  });

  it.each([
    ['a pool with nothing left', 'pool_exhausted'],
    ['an event that is over', 'event_inactive'],
    ['a wallet address that is none', 'invalid_wallet'],
  ])('refuses %s before it asks the network, and changes nothing', async (what, error) => {
    const event = await liveEvent();
    if (error === 'pool_exhausted') await prisma.qrEvent.update({ where: { id: event.eventId }, data: { redeemed: 2, spentAtomic: 2n * amountAtomic } });
    if (error === 'event_inactive') time = endAt.getTime() + 60_001;
    const read = () => Promise.all([
      prisma.qrEvent.findUniqueOrThrow({ where: { id: event.eventId }, include: { codes: { orderBy: { id: 'asc' } } } }),
      prisma.outbox.count({ where: { dedupeKey: 'qr_payout:' + event.ticket.id } }),
    ]);
    const before = await read();
    const response = await request(app).post('/api/qr/claim')
      .send({ code: event.ticket.code, wallet: error === 'invalid_wallet' ? event.wallet.slice(0, -1) + (event.wallet.endsWith('A') ? 'B' : 'A') : event.wallet });
    expect([response.status, response.body.error], what).toEqual([400, error]);
    expect(lookup).not.toHaveBeenCalled();
    expect(await read()).toEqual(before);
    expect(before[1]).toBe(0);
  });

  it('refuses a claim when the host ends the project during the wallet lookup', async () => {
    const event = await liveEvent();
    let endStatus = 0;
    lookup.mockImplementationOnce(async () => {
      endStatus = (await event.end()).status;
      return {};
    });
    const response = await event.claim();
    expect(lookup).toHaveBeenCalledOnce();
    expect(endStatus).toBe(200);
    expect([response.status, response.body.error]).toEqual([400, 'project_inactive']);
    await expectBookings(event, { ended: true, claimed: false });
  });

  it.each(['clock advances', 'event shortened'])('refuses a window closed during wallet lookup (%s)', async (change) => {
    const event = await liveEvent();
    lookup.mockImplementationOnce(async () => {
      if (change === 'clock advances') time = endAt.getTime() + 60_001;
      else await prisma.qrEvent.update({ where: { id: event.eventId }, data: { endAt: new Date(time - 60_001) } });
      return {};
    });
    const response = await event.claim();
    expect(lookup).toHaveBeenCalledOnce();
    expect([response.status, response.body.error]).toEqual([400, 'event_inactive']);
    await expectBookings(event, { ended: false, claimed: false });
  });

  it.each([
    ['wallet changed', 'wallet_mismatch'],
    ['wallet removed', 'contact_wallet_missing'],
    ['ticket reassigned', 'wallet_mismatch'],
    ['ticket unassigned', 'wallet_mismatch'],
  ])('refuses an assigned claim when its contact changes during wallet lookup (%s)', async (change, error) => {
    const event = await liveEvent('ASSIGNED');
    const contactId = event.ticket.assignedContact!;
    const another = Keypair.random().publicKey();
    lookup.mockImplementationOnce(async () => {
      if (change === 'ticket unassigned') {
        await prisma.qrCode.update({ where: { id: event.ticket.id }, data: { assignedContact: null } });
      } else if (change === 'ticket reassigned') {
        const { ownerWallet } = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
        const { id } = await prisma.contact.create({ data: { ownerWallet, wallet: another, displayName: 'Other guest' } });
        await prisma.qrCode.update({ where: { id: event.ticket.id }, data: { assignedContact: id } });
      } else {
        await prisma.contact.update({ where: { id: contactId }, data: { wallet: change === 'wallet removed' ? null : another } });
      }
      return {};
    });
    const response = await event.claim();
    expect(lookup).toHaveBeenCalledOnce();
    expect([response.status, response.body.error]).toEqual([403, error]);
    await expectBookings(event, { ended: false, claimed: false });
  });

  it('books a valid assigned ticket once when two claims finish wallet lookup during grace', async () => {
    const event = await liveEvent('ASSIGNED');
    lookup.mockImplementation(async () => {
      time = endAt.getTime() + 1_000;
      return {};
    });
    const responses = await raceBehindLock('QrEvent', () => [event.claim(), event.claim()]);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(responses.map((res) => res.status).sort()).toEqual([200, 400]);
    expect(responses.find((res) => res.status === 200)?.body.success).toBe(true);
    expect(responses.find((res) => res.status === 400)?.body.error).toBe('code_already_used');
    await expectBookings(event, { ended: false, claimed: true });
  }, 15_000);

  it.each(['same', 'different'])('claim, Save My Spot and end finish without deadlock (%s ticket)', async (which) => {
    const event = await liveEvent();
    const spot = which === 'same' ? event.ticket : event.other;
    const [claim, issue, end] = await raceBehindLock('QrEvent', () => [event.claim(), event.issue(spot.code)], event.end);
    expect([end.status, end.body.project?.status]).toEqual([200, 'ENDED']);
    if (which === 'different') {
      expect([claim.status, issue.status]).toEqual([200, 200]);
    } else if (claim.status === 200) {
      expect([issue.status, issue.body.error]).toEqual([409, 'code_used']);
    } else {
      expect([issue.status, claim.status, claim.body.error]).toEqual([200, 409, 'code_reserved']);
    }
    await expectBookings(event, {
      ended: true, claimed: claim.status === 200, reserved: issue.status === 200 ? spot.id : undefined,
    });
  }, 15_000);

  it('B2 concurrent saves of one email on distinct tickets only reserve one', async () => {
    const event = await liveEvent();
    const results = await raceBehindLock('QrEvent', () => [event.issue(event.ticket.code), event.issue(event.other.code)]);
    expect(results.filter((r) => r.status === 200).length).toBe(1);
    await expectBookings(event, {
      ended: false, claimed: false, reserved: results[0].status === 200 ? event.ticket.id : event.other.id,
    });
    const loser = results.find((r) => r.status !== 200)!;
    expect([loser.status, loser.body.error]).toEqual([400, 'pass_exists']);
    expect(loser.body.message).toContain('Ask the host for a new link');
  }, 15_000);
});
