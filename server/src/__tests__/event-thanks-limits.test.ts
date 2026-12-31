import { randomBytes } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { eventReplyKey } from '../lib/event-reply-key.js';
import { venueOrApiLimiter } from '../middlewares/venue.js';

// The real counters. The database is asked only by a first opening of a ticket, and knows no ticket here.
vi.mock('../db/client.js', () => ({ prisma: { qrCode: { findUnique: async () => null } } }));

const app = express();
app.set('trust proxy', 1);
app.use(express.json(), venueOrApiLimiter);
app.use((_req, res) => { res.sendStatus(204); });

const reply = (ip: string, key?: string) => {
  const req = request(app).post('/api/thanks/event').set('X-Forwarded-For', ip).send({ text: 'Thank you' });
  return key === undefined ? req : req.set('Authorization', 'EventReply ' + key);
};
const ordinary = (ip: string) => request(app).get('/ordinary').set('X-Forwarded-For', ip);
const firstOpening = (ip: string) => request(app).get('/api/qr/ABCDEFGH').set('X-Forwarded-For', ip);
/** Sends them in turn and counts the answers by status. */
async function count(requests: Array<() => request.Test>) {
  const got: Record<number, number> = {};
  for (const send of requests) {
    const { status } = await send();
    got[status] = (got[status] ?? 0) + 1;
  }
  return got;
}
let run = '';
const keyOf = (n: number) => eventReplyKey('claim' + run + n)!;

beforeEach(() => {
  vi.stubEnv('JWT_SECRET', randomBytes(32).toString('hex'));
  run = randomBytes(6).toString('hex');
});
afterEach(() => { vi.unstubAllEnvs(); });

it('200 guests behind one address thank within a minute, and nobody is kept from opening a ticket', async () => {
  const ip = '192.0.2.81';
  expect(await count(Array.from({ length: 200 }, (_, n) => () => reply(ip, keyOf(n))))).toEqual({ 204: 200 });
  await firstOpening(ip).expect(204);
  const next = await ordinary(ip).expect(204);
  expect(next.headers['ratelimit-remaining']).toBe('99'); // this one alone: the opening of an unknown ticket has a budget of its own
}, 20_000);

it('one claim has ten a minute, says how long to wait, and takes nothing from the next guest', async () => {
  const ip = '192.0.2.82';
  expect(await count(Array.from({ length: 10 }, () => () => reply(ip, keyOf(1))))).toEqual({ 204: 10 });
  const refused = await reply(ip, keyOf(1)).expect(429);
  expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
  await reply('192.0.2.83', keyOf(1)).expect(429); // also from another address: the budget is the claim's
  await reply(ip, keyOf(2)).expect(204);
});

it('one address has 600 a minute for them, apart from everything else it asks', async () => {
  const ip = '192.0.2.84';
  expect(await count(Array.from({ length: 601 }, (_, n) => () => reply(ip, keyOf(n))))).toEqual({ 204: 600, 429: 1 });
  await ordinary(ip).expect(204);
  await reply('192.0.2.85', keyOf(1000)).expect(204);
}, 30_000);

it('without a key that proves its claim it is ordinary traffic, so guessing keys gains nothing', async () => {
  const ip = '192.0.2.86';
  const forged = keyOf(1).split('.')[0] + '.' + randomBytes(32).toString('hex');
  const tries = [undefined, 'x', forged, keyOf(1) + '0'];
  expect(await count(Array.from({ length: 101 }, (_, n) => () => reply(ip, tries[n % tries.length])))).toEqual({ 204: 100, 429: 1 });
  await ordinary(ip).expect(429);
  await reply(ip, keyOf(1)).expect(204);
  // The key opens this one road only: on any other it is ordinary traffic too.
  await request(app).post('/api/thanks/gifts/any').set('X-Forwarded-For', ip).set('Authorization', 'EventReply ' + keyOf(2)).send({}).expect(429);
}, 20_000);
