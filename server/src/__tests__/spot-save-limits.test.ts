import { randomBytes } from 'node:crypto';
import express from 'express';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { issueTicketProof } from '../middlewares/ticketProof.js';
import { venueOrApiLimiter } from '../middlewares/venue.js';
import qrRoutes from '../routes/qr.js';
import { keptServer } from './helpers/kept-server.js';

// Save My Spot behind one address: what counts for the ticket, what for the network, and how many emails leave.
// The real route and the real counters; the database is a map of tickets in this file, and the mail is only counted.
const { status, mail, booked } = vi.hoisted(() => ({ status: new Map<string, string>(), mail: vi.fn(), booked: vi.fn() }));
const PROJECT = 'c' + 'a'.repeat(24);
vi.mock('../config/env.js', () => ({ env: { QR_BASE_URL: 'http://localhost', APP_BASE_URL: 'http://localhost' } }));
vi.mock('../lib/email.js', () => ({ sendEmail: mail }));
vi.mock('../db/client.js', () => {
  const db = {
    qrCode: {
      findUnique: async ({ where }: { where: { code?: string; id?: string } }) => ticket(where.code ?? where.id!.slice(3)),
      updateMany: async ({ where, data }: { where: { id?: string; status?: string }; data: { status: string } }) => {
        const code = String(where.id).slice(3);
        if (status.get(code) !== where.status) return { count: 0 };
        status.set(code, data.status);
        return { count: 1 };
      },
    },
    claimPassToken: { findUnique: async () => null },
    claimPass: {
      findUnique: async () => null,
      count: async () => 0,
      aggregate: async () => ({ _sum: { reservedAmount: null } }),
      updateMany: async () => ({ count: 0 }),
      deleteMany: async () => ({ count: 1 }),
      create: async (row: { data: { qrCodeId: string } }) => { booked(row.data.qrCodeId); return { id: 'pass' + row.data.qrCodeId }; },
    },
    $queryRaw: async (strings: TemplateStringsArray, id: string) => {
      const sql = strings.join('?');
      if (sql.includes('FROM "Project"')) return [{ status: 'ACTIVE', assetCode: 'XLM' }];
      if (sql.includes('FROM "QrCode"')) return [{ status: status.get(String(id).slice(3)), assignedContact: null }];
      if (sql.includes('FROM "QrEvent"')) return [ticket('locked').qrEvent];
      throw new Error('Unexpected locking read');
    },
  };
  return { prisma: { ...db, $transaction: (run: (tx: typeof db) => unknown) => run(db) } };
});

function ticket(code: string) {
  return {
    id: 'id-' + code, code, status: status.get(code) ?? 'ACTIVE', assignedContact: null,
    qrEvent: {
      id: 'event', projectId: PROJECT, eventType: 'POOL', poolSize: 5000, redeemed: 0, amountAtomic: 30_000_000n,
      startAt: new Date(Date.now() - 1000), endAt: new Date(Date.now() + 3_600_000), graceMinutes: 30, timeZone: 'UTC',
      redemptionMode: 'DURING_EVENT', redemptionEndsAt: null,
      fundedAtomic: 600_000_000_000n, refundedAtomic: 0n, spentAtomic: 0n,
      project: { id: PROJECT, name: 'Venue', kind: 'QR_EVENT', status: 'ACTIVE', assetCode: 'XLM' },
    },
  };
}

const app = express();
app.set('trust proxy', 1);
app.use(express.json(), venueOrApiLimiter);
app.use('/api/qr', qrRoutes);
const http = keptServer(app);
const code = (i: number) => String(i).padStart(8, 'S');
const proofFor = (one: string) => issueTicketProof(one, ticket(one), true)!;
const save = (ip: string, one: string, proof?: string, email = one + '@example.test') => {
  const req = http.post('/api/qr/passes/issue').set('X-Forwarded-For', ip).send({ projectId: PROJECT, code: one, email });
  return proof ? req.set('X-Ticket-Proof', proof) : req;
};

beforeEach(() => {
  vi.stubEnv('JWT_SECRET', randomBytes(32).toString('hex'));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  status.clear();
  for (let i = 0; i < 3010; i++) status.set(code(i), 'ACTIVE');
  mail.mockReset().mockResolvedValue({ success: true });
  booked.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('1,000 guests behind one address save their spots within a minute; ten without the proof do as well, the eleventh waits', async () => {
  const ip = '192.0.2.120';
  for (let i = 0; i < 10; i++) await save(ip, code(2000 + i)).expect(200);
  // What the ten refuse takes nothing from the room.
  for (let i = 0; i < 30; i++) expect((await save(ip, code(2010 + i)).expect(429)).headers['ratelimit-limit']).toBe('10');
  for (let at = 2010; at < 3010; at += 50) {
    await Promise.all(Array.from({ length: 50 }, (_, i) => save(ip, code(at + i), proofFor(code(at + i))).expect(200)));
  }
  expect(mail).toHaveBeenCalledTimes(1010);
  expect(new Set(booked.mock.calls.map(([id]) => id)).size).toBe(1010);
}, 60_000);

it('the same ticket asked again and again sends one email, books once and is held by its own counter alone', async () => {
  const ip = '192.0.2.122', one = code(100), proof = proofFor(one);
  await save(ip, one, proof).expect(200);
  for (let i = 0; i < 4; i++) {
    const again = await save(ip, one, proof, 'other' + i + '@example.test');
    expect([again.status, again.body.error]).toEqual([409, 'code_reserved']);
  }
  expect((await save(ip, one, proof).expect(429)).headers['ratelimit-limit']).toBe('5');
  await save('192.0.2.123', one, proof).expect(429); // the ticket is what counts, not the address
  expect(mail).toHaveBeenCalledTimes(1);
  expect(booked).toHaveBeenCalledTimes(1);
  await save(ip, code(101), proofFor(code(101))).expect(200); // its neighbour is not held up
});

it('a ticket whose email keeps failing gets five tries in five minutes, and holds nothing', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const ip = '192.0.2.124', one = code(110), proof = proofFor(one);
  mail.mockRejectedValue(new Error('refused'));
  // With the proof and without it, from one address and from another: the same five.
  for (let i = 0; i < 5; i++) {
    const tried = await save(i < 3 ? ip : '192.0.2.127', one, i % 2 ? undefined : proof).expect(502);
    expect(tried.body.error).toBe('email_not_sent');
  }
  for (const [from, pass] of [[ip, proof], [ip, undefined], ['192.0.2.127', proof], ['192.0.2.129', undefined]] as const) {
    expect((await save(from, one, pass).expect(429)).headers['ratelimit-limit']).toBe('5');
  }
  expect(mail).toHaveBeenCalledTimes(5);
  expect(status.get(one)).toBe('ACTIVE');
  vi.advanceTimersByTime(5 * 60_000);
  mail.mockResolvedValue({ success: true });
  await save(ip, one, proof).expect(200);
});

it('another ticket\'s pass, a changed one, one that may only look and none share the network\'s ten a minute; an old one does not', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const ip = '192.0.2.125';
  const old = proofFor(code(231));
  vi.advanceTimersByTime(3 * 3600_000);
  const good = proofFor(code(201));
  const changed = good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A');
  const readOnly = issueTicketProof(code(203), ticket(code(203)), false)!;
  const tries: Array<[number, string | undefined]> = [[200, undefined], [201, changed], [202, good], [203, readOnly], [204, undefined]];
  for (const [i, proof] of tries) await save(ip, code(i), proof).expect(200);
  for (let i = 205; i < 210; i++) await save(ip, code(i)).expect(200);
  for (const [i, proof] of tries) expect((await save(ip, code(i + 20), proof).expect(429)).headers['ratelimit-limit']).toBe('10');
  expect(mail).toHaveBeenCalledTimes(10);
  await save(ip, code(230), proofFor(code(230))).expect(200); // the room with real tickets goes on
  await save(ip, code(231), old).expect(200); // and so does a page that stood open for hours
});

it('a pass of a ticket whose code now belongs to another ticket saves nothing', async () => {
  const one = code(240);
  const old = issueTicketProof(one, { id: 'replaced', qrEvent: { projectId: PROJECT } }, true)!;
  expect((await save('192.0.2.126', one, old)).body.error).toBe('code_not_found');
  expect(mail).not.toHaveBeenCalled();
  expect(booked).not.toHaveBeenCalled();
});