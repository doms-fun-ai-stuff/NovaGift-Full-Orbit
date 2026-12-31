import { randomBytes } from 'node:crypto';
import express from 'express';
import type { Test } from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk';
import { venueOrApiLimiter } from '../middlewares/venue.js';
import { issueTicketProof } from '../middlewares/ticketProof.js';
import qrRoutes from '../routes/qr.js';
import { keptServer } from './helpers/kept-server.js';

// The ceilings of an address, met with a room of three guests instead of a thousand (middlewares/room.ts). Each guest
// presses until the own ticket refuses, and twice as many as the room holds are still served. The next one is not.
vi.mock('../middlewares/room.js', () => ({ ROOM: 3, roomFor: (own: number) => 2 * 3 * own }));
const { lookup, payout, queue, destination, used } = vi.hoisted(() => ({
  lookup: vi.fn(), payout: vi.fn(), queue: vi.fn(), destination: vi.fn(), used: vi.fn(),
}));
vi.mock('../config/env.js', () => ({ env: {} }));
vi.mock('../lib/funding.js', async (load) => ({
  ...await load<typeof import('../lib/funding.js')>(),
  horizonGet: destination,
  distributionAddress: () => null,
}));
vi.mock('../db/client.js', () => {
  const updated = async () => ({ count: 1 });
  const db = {
    qrCode: { findUnique: lookup, updateMany: updated },
    claimPassToken: { findUnique: used },
    qrEvent: { updateMany: updated },
    outbox: { findFirst: payout, create: queue },
    claimPass: {
      count: async () => 0,
      aggregate: async () => ({ _sum: { reservedAmount: null } }),
      updateMany: async () => ({ count: 0 }),
      findUnique: async () => null,
    },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('FROM "Project"')) return [{ status: 'ACTIVE', assetCode: 'XLM' }];
      if (sql.includes('FROM "QrCode"')) return [{ status: 'ACTIVE', assignedContact: null }];
      if (sql.includes('FROM "QrEvent"')) return [{
        ...ticket('locked').qrEvent,
      }];
      throw new Error('Unexpected locking read');
    },
  };
  return { prisma: { ...db, $transaction: (run: (tx: typeof db) => unknown) => run(db) } };
});
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn() }));


const app = express();
app.set('trust proxy', 1);
app.use(express.json(), venueOrApiLimiter);
app.use('/api/qr', qrRoutes);
const http = keptServer(app);

const address = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const code = (i: number) => String(i).padStart(8, 'R');
let projectId: string;
const ticket = (id: string) => ({
  id: projectId + id, code: id, status: 'ACTIVE',
  qrEvent: {
    id: 'event', projectId, eventType: 'POOL', poolSize: 200, redeemed: 0, amountAtomic: 30_000_000n,
    startAt: new Date(Date.now() - 1000), endAt: new Date(Date.now() + 3600_000),
    fundedAtomic: 6_000_000_000n, refundedAtomic: 0n, spentAtomic: 0n,
    project: { id: projectId, name: 'Room', status: 'ACTIVE', assetCode: 'XLM' },
  },
});
const proofFor = (id: string) => issueTicketProof(id, ticket(id), true)!;
const FIRST = '192.0.2.201', SECOND = '192.0.2.202', THIRD = '192.0.2.203';
const from = (ip: string, req: Test, proof?: string) => (proof ? req.set('X-Ticket-Proof', proof) : req).set('X-Forwarded-For', ip);
const look = (ip: string, id: string, proof?: string) => from(ip, http.get('/api/qr/' + id), proof);
const claim = (ip: string, id: string, proof?: string) => from(ip, http.post('/api/qr/claim').send({ code: id, wallet: address }), proof);
const save = (ip: string, id: string, proof?: string) =>
  from(ip, http.post('/api/qr/passes/issue').send({ code: id, projectId: 'c' + 'a'.repeat(24), email: 'a@example.test' }), proof);

beforeEach(() => {
  vi.stubEnv('JWT_SECRET', randomBytes(32).toString('hex'));
  vi.stubEnv('USDC_PAYOUTS', 'false');
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1');
  projectId = randomBytes(8).toString('hex');
  lookup.mockReset().mockImplementation(({ where }) => ticket(where.code));
  payout.mockReset().mockResolvedValue(null);
  queue.mockReset();
  destination.mockReset().mockResolvedValue({});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** Presses until the ticket itself refuses: `own` answers, then three refusals, which must cost the room nothing. */
async function exhaust(own: number, press: () => Test, served = 200) {
  for (let i = 0; i < own; i++) expect((await press()).status, 'press ' + i).toBe(served);
  for (let i = 0; i < 3; i++) await press().expect(429);
}

it('looks: six guests take all their thirty, a seventh meets the address, then the event', async () => {
  for (let i = 0; i < 6; i++) await exhaust(30, () => look(FIRST, code(i), proofFor(code(i))));
  expect((await look(FIRST, code(6), proofFor(code(6))).expect(429)).headers['ratelimit-limit']).toBe('180');
  // Opening a ticket does not depend on what the others look at.
  await look(FIRST, code(7)).expect(200);
  await look(SECOND, code(8), proofFor(code(8))).expect(429); // the event's 180, from whatever address
});

it('collecting: six guests take all their ten; the seventh reads how long; without the proof there is a budget apart', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  for (let i = 10; i < 16; i++) await exhaust(10, () => claim(FIRST, code(i), proofFor(code(i))));
  const network = await claim(FIRST, code(16), proofFor(code(16))).expect(429);
  expect(network.body).toMatchObject({ error: 'claim_rate_limited', message: 'Too many claim attempts on this network. Try again in 300 seconds.' });
  expect(network.headers['retry-after']).toBe('300');
  await claim(FIRST, code(17)).expect(200);
  const project = await claim(SECOND, code(18), proofFor(code(18))).expect(429);
  expect(project.body.message).toContain('event');
  vi.advanceTimersByTime(300_000);
  await claim(FIRST, code(16), proofFor(code(16))).expect(200);
});

it('saving a spot: six guests take all their five, a seventh meets the address, another address does not', async () => {
  // The route answers 404 here: the tickets of this file are another project's. That spots are saved: spot-save-limits.
  for (let i = 20; i < 26; i++) await exhaust(5, () => save(FIRST, code(i), proofFor(code(i))), 404);
  expect((await save(FIRST, code(26), proofFor(code(26))).expect(429)).headers['ratelimit-limit']).toBe('30');
  await save(SECOND, code(27), proofFor(code(27))).expect(404);
});

it('opening: three times for each of three guests, then nothing is looked up; who has opened goes on', async () => {
  for (let i = 0; i < 9; i++) await look(THIRD, code(30 + (i % 3))).expect(200);
  lookup.mockClear();
  expect((await look(THIRD, code(33)).expect(429)).headers['ratelimit-limit']).toBe('9');
  expect(lookup).not.toHaveBeenCalled();
  await look(THIRD, code(30), proofFor(code(30))).expect(200);
});

it('the page of a saved spot: six links take all their looks and all their collections, each apart from the other', async () => {
  const link = (i: number) => '/api/qr/passes/' + String(i).padStart(64, 'a');
  // Links that were used: the route has found them, and says so.
  used.mockResolvedValue({ id: 'token', usedAt: new Date(), expiresAt: null, claimPass: { status: 'ISSUED', boundWallet: null } });
  // The address counts before the link here (a made-up link must not cost memory), so nobody presses past the own limit.
  const all = async (own: number, press: () => Test) => { for (let i = 0; i < own; i++) await press().expect(400); };
  for (let i = 0; i < 6; i++) await all(30, () => from(FIRST, http.get(link(i))));
  await from(FIRST, http.get(link(6))).expect(429);
  // A GET where only a POST belongs spends none of the collections.
  for (let i = 0; i < 70; i++) await from(FIRST, http.get(link(0) + '/redeem')).expect(404);
  for (let i = 0; i < 6; i++) await all(10, () => from(FIRST, http.post(link(i) + '/redeem').send({ wallet: address })));
  await from(FIRST, http.post(link(6) + '/redeem').send({ wallet: address })).expect(429);
});