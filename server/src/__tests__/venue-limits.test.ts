import { createHash, randomBytes } from 'node:crypto';
import { get as ask } from 'node:http';
import express from 'express';
import type { Test } from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StrKey } from '@stellar/stellar-sdk';
import { mintSession } from '../lib/jwt.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { venueOrApiLimiter } from '../middlewares/venue.js';
import { issueTicketProof, verifyTicketProof } from '../middlewares/ticketProof.js';
import qrRoutes from '../routes/qr.js';
import { keptServer } from './helpers/kept-server.js';

// Real guest handlers, authentication and counters. Only the database, mail
// and wallet service are simulated here. The funded rehearsal checks the ledger.
const { lookup, payout, queue, destination, passes, spots } = vi.hoisted(() => ({
  lookup: vi.fn(), payout: vi.fn(), queue: vi.fn(), destination: vi.fn(), passes: vi.fn(async () => null),
  spots: new Map<string, unknown>(), // saved spots, by the hash of their link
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
    qrEvent: { updateMany: updated, update: updated },
    outbox: { findFirst: payout, create: queue },
    claimPassToken: { findUnique: passes },
    claimPass: {
      findUnique: async ({ where }: { where: { tokenHash?: string } }) => spots.get(where.tokenHash ?? '') ?? passes(),
      count: async () => 0,
      aggregate: async () => ({ _sum: { reservedAmount: null } }),
      // A pass is collected by its id. Without one it is the sweep for expired passes, and none has expired here.
      updateMany: async ({ where }: { where: { id?: string } }) => ({ count: where.id ? 1 : 0 }),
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
app.get(['/api/qr/projects/:id/funding', '/api/outbox/projects/:id/payouts', '/api/activity/received'], requireAuth, (_req, res) => res.sendStatus(204));
app.get('/ordinary', (_req, res) => res.sendStatus(204));
app.use('/api/qr', qrRoutes);
const http = keptServer(app);

const address = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1));
const code = (i: number) => String(i).padStart(8, 'A');
let projectId: string;

function ticket(id: string, status = 'ACTIVE') {
  return {
    id: projectId + id,
    code: id,
    status,
    qrEvent: {
      id: 'event', projectId, eventType: 'POOL', poolSize: 200, redeemed: 0, amountAtomic: 30_000_000n,
      startAt: new Date(Date.now() - 1000), endAt: new Date(Date.now() + 3600_000),
      fundedAtomic: 6_000_000_000n, refundedAtomic: 0n, spentAtomic: 0n,
      graceMinutes: null, redemptionEndsAt: null, redemptionMode: 'DURING_EVENT_AND_AFTER',
      project: { id: projectId, name: 'Venue', status: 'ACTIVE', assetCode: 'XLM' },
    },
  };
}
/** The link in the email of a saved spot, and the pass that the database holds for it. */
const link = (i: number) => createHash('sha256').update('spot ' + i).digest('hex');
function savedSpot(i: number) {
  const { project, ...event } = ticket(code(6000 + i)).qrEvent;
  const tokenHash = createHash('sha256').update(link(i)).digest('hex');
  const spot = {
    id: 'spot-' + i, projectId, qrCodeId: projectId + 'code' + i, status: 'ISSUED', reservedAmount: '3', boundWallet: null, tokenHash,
    walletAddress: null, issuedAt: new Date(), redeemedAt: null, expiresAt: new Date(Date.now() + 1800_000),
    project: { ...project, _count: { recipients: 0 }, qrEvent: event },
  };
  spots.set(tokenHash, spot);
  return spot;
}
const proofFor = (id: string) => issueTicketProof(id, ticket(id), true)!;
const get = (ip: string, path: string) => http.get(path).set('X-Forwarded-For', ip);
const open = (ip: string, id: string, proof?: string) => {
  const req = get(ip, '/api/qr/' + id);
  return proof ? req.set('X-Ticket-Proof', proof) : req;
};
const options = (ip: string, id: string, proof: string) =>
  get(ip, '/api/qr/payout-options').query({ code: id, address }).set('X-Ticket-Proof', proof);
const claim = (ip: string, id: string, proof?: string) => {
  const req = http.post('/api/qr/claim').set('X-Forwarded-For', ip).send({ code: id, wallet: address });
  return proof ? req.set('X-Ticket-Proof', proof) : req;
};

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
  spots.clear();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('venue admission through the global limiter', () => {
  it('serves 200 simultaneous guests, their quotes, claims, receipts and fresh opens on one network', async () => {
    const ip = '192.0.2.61';
    const ids = Array.from({ length: 200 }, (_, i) => code(i));
    const guests = await Promise.all(ids.map(async id => {
      const answer = await open(ip, id).expect(200);
      expect(answer.headers['cache-control']).toContain('no-store');
      expect(answer.body.network).toBe('simulated');
      expect(answer.body.usdcPayouts).toBe(false);
      expect(typeof answer.body.ticketProof).toBe('string');
      return { id, proof: answer.body.ticketProof };
    }));
    expect(lookup).toHaveBeenCalledTimes(200); // preflight and route share a single lookup
    await Promise.all(guests.map(({ id, proof }) => options(ip, id, proof).expect(200)));
    await Promise.all(guests.map(({ id, proof }) => claim(ip, id, proof).expect(200)));
    expect(queue).toHaveBeenCalledTimes(200);
    expect(new Set(queue.mock.calls.map(([job]) => job.data.dedupeKey)).size).toBe(200);
    lookup.mockImplementation(({ where }) => ticket(where.code, 'USED'));
    payout.mockResolvedValue({ id: 'job', payload: { sponsorType: 'QR_EVENT', amountAtomic: '30000000', recipient: address } });
    await Promise.all(guests.map(async ({ id, proof }) => {
      const receipt = await open(ip, id, proof).expect(200);
      expect(receipt.body.payout.status).toBe('queued');
      expect(receipt.body.payout.destination).toBe(address);
      expect(verifyTicketProof(receipt.body.ticketProof, id, false)).toBeUndefined();
    }));
    await Promise.all(ids.map(id => open(ip, id).expect(200)));
    const ordinary = await get(ip, '/ordinary').expect(204);
    expect(ordinary.headers['ratelimit-remaining']).toBe('99');
  }, 20_000);

  it('100 wrong codes stop anonymous lookups; ordinary, signed and dashboard traffic each go on until their own budget is spent', async () => {
    const ip = '192.0.2.62';
    const id = code(1000);
    const proof = (await open(ip, id).expect(200)).body.ticketProof;
    lookup.mockResolvedValue(null);
    for (let i = 0; i < 100; i++) await open(ip, code(i)).expect(404);
    await open(ip, code(100)).expect(429);
    expect(lookup).toHaveBeenCalledTimes(101);
    for (let i = 0; i < 100; i++) await get(ip, '/ordinary').expect(204);
    await get(ip, '/api/qr/projects/item/funding').set('Authorization', 'Bearer bogus').expect(429);
    const session = 'Bearer ' + mintSession(address);
    await get(ip, '/api/qr/projects/item/funding').set('Authorization', session).expect(204);
    await get(ip, '/api/outbox/projects/item/payouts').set('Authorization', session).expect(204);
    await get(ip, '/api/activity/received').expect(429);
    await get(ip, '/api/activity/received').set('Authorization', session).expect(204);
    await get(ip, '/ordinary').set('Authorization', session).expect(429);
    await get(ip, '/api/qr/settings').expect(200);
    lookup.mockResolvedValue(ticket(id));
    await open(ip, id, proof).expect(200);
    await options(ip, id, proof).expect(200);
    await claim(ip, id, proof).expect(200);
    await claim(ip, id).expect(429);
  });

  it('rejects malformed, read-only and other-ticket proofs as ordinary claims, even after 60', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const ip = '192.0.2.63';
    const id = code(1001);
    const valid = proofFor(id);
    const altered = valid.slice(0, -1) + (valid.endsWith('A') ? 'B' : 'A');
    for (const candidate of [altered, valid + '\n', valid + '=', 'x'.repeat(161)]) {
      expect(verifyTicketProof(candidate, id, false)).toBeUndefined();
    }
    for (let i = 0; i < 60; i++) await claim(ip, code(i)).expect(200);
    const readOnly = issueTicketProof(id, ticket(id), false);
    for (const proof of [readOnly, altered, proofFor(code(2)), undefined]) {
      const denied = await claim(ip, id, proof).expect(429);
      expect(denied.body.error).toBe('claim_rate_limited');
      expect(denied.headers['retry-after']).toBe('300');
    }
    await claim(ip, id, valid).expect(200);
  });

  it('a page that stood open for hours is still counted by its own ticket, whatever the others have used up', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const ip = '192.0.2.76', id = code(1005);
    const old = proofFor(id);
    vi.advanceTimersByTime(3 * 3600_000);
    // The address has spent its wrong codes, its ordinary requests and its collections without a proof.
    for (let i = 0; i < 60; i++) await claim(ip, code(5000 + i)).expect(200);
    lookup.mockResolvedValue(null);
    for (let i = 0; i < 40; i++) await open(ip, code(5100 + i)).expect(404);
    for (let i = 0; i < 100; i++) await get(ip, '/ordinary').expect(204);
    lookup.mockImplementation(({ where }) => ticket(where.code));
    await open(ip, id).expect(429);
    await claim(ip, id).expect(429);
    await options(ip, id, old).expect(200);
    const renewed = await open(ip, id, old).expect(200);
    expect(renewed.body.ticketProof).not.toBe(old);
    await claim(ip, id, old).expect(200);
  });

  it('blanks around a code open no second budget for the same ticket', async () => {
    const ip = '192.0.2.77', id = code(1006), proof = proofFor(id);
    lookup.mockImplementation(({ where }) => (where.code === id ? ticket(id) : null)); // the database takes the very code
    for (let i = 0; i < 10; i++) await claim(ip, id, proof).expect(200);
    await claim(ip, id, proof).expect(429);
    queue.mockClear();
    const spelled = [' ' + id, id + ' ', '  ' + id, id + '  ', ' ' + id + ' ', '\t' + id, id + '\n'];
    for (const one of spelled) for (let i = 0; i < 9; i++) expect((await claim(ip, one, proof)).status).not.toBe(200);
    expect(queue).not.toHaveBeenCalled();
    // They were counted as tries without a proof: sixty in five minutes, and no more.
    await claim(ip, spelled[0], proof).expect(429);
    // The event's own counter was not touched by them: another guest is served.
    lookup.mockImplementation(({ where }) => ticket(where.code));
    await claim(ip, code(1007), proofFor(code(1007))).expect(200);
  });

  it('a made-up link of a saved spot is looked for a hundred times a minute, and holds up no ticket', async () => {
    const ip = '192.0.2.78';
    const look = (i: number) => get(ip, '/api/qr/passes/' + String(i).padStart(64, '0'));
    const collect = (i: number) => http.post('/api/qr/passes/' + String(i).padStart(64, '0') + '/redeem').set('X-Forwarded-For', ip).send({ wallet: address });
    for (let i = 0; i < 50; i++) await look(i).expect(404);
    for (let i = 50; i < 100; i++) await collect(i).expect(404);
    passes.mockClear();
    await look(100).expect(429);
    await collect(101).expect(429);
    expect(passes).not.toHaveBeenCalled();
    await open(ip, code(1008)).expect(200);
    await claim(ip, code(1008), proofFor(code(1008))).expect(200);
    await get('192.0.2.79', '/api/qr/passes/' + '0'.repeat(64)).expect(404);
  });

  it('keeps the spend checks and rejects an old proof after a code is reissued', async () => {
    const ip = '192.0.2.67', id = code(1004);
    const proof = (await open(ip, id).expect(200)).body.ticketProof;
    lookup.mockResolvedValue(ticket(id, 'USED'));
    expect((await claim(ip, id, proof).expect(400)).body.error).toBe('code_already_used');
    lookup.mockResolvedValue({ ...ticket(id), id: 'replacement' });
    await open(ip, id, proof).expect(404);
    await options(ip, id, proof).expect(404);
    expect((await claim(ip, id, proof).expect(404)).body.error).toBe('invalid_code');
    expect(destination).not.toHaveBeenCalled();
    expect(queue).not.toHaveBeenCalled();
    const fresh = (await open(ip, id).expect(200)).body.ticketProof;
    await claim(ip, id, fresh).expect(200);
    expect(queue).toHaveBeenCalledTimes(1);
  });

  it('shares the 10-attempt counter across proofs, direct clients and IPv6 addresses on the same network', async () => {
    const id = code(1002);
    for (let i = 0; i < 5; i++) {
      await claim('2001:db8:61::1', id, proofFor(id)).expect(200);
      await claim('2001:db8:61::2', id).expect(200);
    }
    await claim('2001:db8:61::3', id, proofFor(id)).expect(429);
    await claim('2001:db8:61::1', id).expect(429);
    await claim('2001:db8:62::1', id, proofFor(id)).expect(200);
  });

  it('caps verified quote lookups before the database per network and per project', async () => {
    const first = '192.0.2.69', second = '192.0.2.70';
    const quote = (ip: string, i: number) => options(ip, code(i), proofFor(code(i)));
    for (let batch = 0; batch < 8; batch++) {
      await Promise.all(Array.from({ length: 100 }, (_, i) =>
        quote(batch < 6 ? first : second, 100 * batch + i).expect(200)));
      if (batch === 5) await quote(first, 600).expect(429);
    }
    await quote(second, 800).expect(429);
    expect(lookup).toHaveBeenCalledTimes(800);
  }, 10_000);

  it('limits ticket and option reads separately, and keeps the old options budget for wrong-ticket proofs', async () => {
    const ip = '192.0.2.66';
    const id = code(1003), proof = proofFor(id);
    for (let i = 0; i < 30; i++) {
      await open(ip, id, proof).expect(200);
      await options(ip, id, proof).expect(200);
      await options(ip, code(i), proof).expect(200);
    }
    await open(ip, id).expect(429);
    await options(ip, id, proof).expect(429);
    await options(ip, code(31), proof).expect(429);
    await options(ip, code(31), proofFor(code(31))).expect(200);
  });
  it('contains a noisy valid ticket without starving a second guest or a third', async () => {
    const ip = '192.0.2.81';
    const id = code(1352), proof = proofFor(id);
    const other = code(1353);
    for (let batch = 0; batch < 6; batch++) {
      await Promise.all(Array.from({ length: 40 }, () => claim(ip, id, proof)));
    }
    expect(queue).toHaveBeenCalledTimes(10);
    await claim(ip, other, proofFor(other)).expect(200);
    for (let batch = 0; batch < 10; batch++) {
      await Promise.all(Array.from({ length: 100 }, () => claim(ip, id, proof)));
    }
    const third = code(1354);
    await claim(ip, third, proofFor(third)).expect(200);
    expect(queue).toHaveBeenCalledTimes(12);
  }, 30_000);

  it('1,000 guests behind one address open, reload, collect and look in one minute; none of them waits', async () => {
    const ip = '192.0.2.72';
    const ids = Array.from({ length: 1000 }, (_, i) => code(2000 + i));
    const everyone = async <T,>(one: (id: string) => Promise<T>) => {
      const answers: T[] = [];
      for (let at = 0; at < 1000; at += 100) answers.push(...await Promise.all(ids.slice(at, at + 100).map(one)));
      return answers;
    };
    // The room is busy with other things as well: a hundred requests that used to leave no room for an opening.
    for (let i = 0; i < 100; i++) await get(ip, '/ordinary').expect(204);
    await get(ip, '/ordinary').expect(429);
    await everyone(async (id) => { await open(ip, id).expect(200); });
    const proofs = await everyone(async (id) => (await open(ip, id).expect(200)).body.ticketProof as string);
    await everyone(async (id) => { await claim(ip, id, proofs[ids.indexOf(id)]).expect(200); });
    expect(queue).toHaveBeenCalledTimes(1000);
    for (let look = 0; look < 2; look++) await everyone(async (id) => { await open(ip, id, proofs[ids.indexOf(id)]).expect(200); });
  }, 120_000);

  it('1,000 guests who come back by the link of their saved spot are all served behind one address: they look, collect and look again', async () => {
    const ip = '192.0.2.80';
    const rows = Array.from({ length: 1000 }, (_, i) => savedSpot(i));
    const everyone = async (one: (i: number) => Promise<unknown>) => {
      for (let at = 0; at < 1000; at += 100) await Promise.all(Array.from({ length: 100 }, (_, i) => one(at + i)));
    };
    const page = '/api/qr/passes/';
    // The ordinary hundred of this address is spent already.
    for (let i = 0; i < 100; i++) await get(ip, '/ordinary').expect(204);
    await get(ip, '/ordinary').expect(429);
    for (let look = 0; look < 2; look++) {
      await everyone(async (i) => {
        const { body } = await get(ip, page + link(i)).expect(200);
        expect(body).toMatchObject({ status: 'ISSUED', amount: '3', canRedeem: true });
      });
    }
    await everyone((i) => http.post(page + link(i) + '/redeem').set('X-Forwarded-For', ip).send({ wallet: address }).expect(200));
    expect(queue).toHaveBeenCalledTimes(1000);
    expect(new Set(queue.mock.calls.map(([job]) => job.data.dedupeKey)).size).toBe(1000);
    payout.mockResolvedValue({ id: 'job', payload: { sponsorType: 'CLAIM_PASS', amountAtomic: '30000000', recipient: address } });
    for (const spot of rows) Object.assign(spot, { status: 'REDEEMED', redeemedAt: new Date(), walletAddress: address });
    await everyone(async (i) => {
      const { body } = await get(ip, page + link(i)).expect(200);
      expect(body.payout.status).toBe('queued');
    });
  }, 120_000);

  it('the quote for a saved spot is counted by its link, in the budget for Stellar that the tickets have, and not in the ordinary hundred', async () => {
    const ip = '192.0.2.84';
    const quote = (token: string) => get(ip, '/api/qr/payout-options').query({ token, address });
    for (let i = 0; i < 300; i++) savedSpot(i);
    for (let i = 0; i < 100; i++) await get(ip, '/ordinary').expect(204);
    await get(ip, '/ordinary').expect(429);
    for (let i = 0; i < 300; i++) expect((await quote(link(i)).expect(200)).body.amountAtomic).toBe('30000000');
    for (let i = 1; i < 30; i++) await quote(link(0)).expect(200);
    await quote(link(0)).expect(429);
    await quote(link(1)).expect(200);
    // 330 are spent. The tickets of the same address have the other 270, and then nobody has more.
    for (let i = 0; i < 270; i++) await options(ip, code(7000 + i), proofFor(code(7000 + i))).expect(200);
    await options(ip, code(7300), proofFor(code(7300))).expect(429);
    await quote(link(2)).expect(429);
    // A made-up link costs a search here as on its own page, and is counted with the others.
    const guesser = '192.0.2.83', made = (i: number) => 'f'.repeat(60) + String(i).padStart(4, '0');
    for (let i = 0; i < 100; i++) await get(guesser, '/api/qr/payout-options').query({ token: made(i), address }).expect(404);
    await get(guesser, '/api/qr/payout-options').query({ token: made(100), address }).expect(429);
    await get(guesser, '/api/qr/passes/' + made(101)).expect(429);
    await get(guesser, '/ordinary').expect(204);
  }, 60_000);

  it('a code of blanks alone, or one sent twice, is no code: the link beside it is counted as a link', async () => {
    const ip = '192.0.2.86', quote = (query: string, token: string) => get(ip, '/api/qr/payout-options?' + query).query({ token, address });
    savedSpot(900);
    for (const query of ['code=', 'code=%20', 'code=%20%20', 'code=%09', 'code=AAAAAA1&code=AAAAAA2']) {
      for (let i = 0; i < 6; i++) await quote(query, link(900)).expect(200);
    }
    await quote('code=%20', link(900)).expect(429);
    await quote('', link(900)).expect(429);
    // A made-up link is counted with the others that lead to nothing, whatever stands beside it.
    const made = (i: number) => 'e'.repeat(60) + String(i).padStart(4, '0');
    for (let i = 0; i < 100; i++) await quote('code=%20', made(i)).expect(404);
    await quote('code=%20', made(100)).expect(429);
    await get(ip, '/api/qr/passes/' + made(101)).expect(429);
    expect((await get(ip, '/ordinary').expect(204)).headers['ratelimit-remaining']).toBe('99');
  });

  it('a room of 1,000 pages reads the settings and leaves the ordinary hundred to the host behind the same address', async () => {
    const ip = '192.0.2.85';
    for (let at = 0; at < 10; at++) await Promise.all(Array.from({ length: 100 }, () => get(ip, '/api/qr/settings').expect(200)));
    expect((await get(ip, '/api/qr/settings/').expect(200)).headers['ratelimit-limit']).toBe('3000');
    expect((await get(ip, '/ordinary').expect(204)).headers['ratelimit-remaining']).toBe('99');
    // Only the reading: anything else at that path is an ordinary request.
    expect((await http.post('/api/qr/settings').set('X-Forwarded-For', ip)).headers['ratelimit-limit']).toBe('100');
  });

  it('100 wrong codes in a minute, however they are sent, and no other spelling of a request is a second hundred', async () => {
    const wrong = (ip: string): Array<(id: string) => Test> => [
      (id) => open(ip, id),
      (id) => get(ip, '/API/QR/' + id + '/'),
      (id) => get(ip, '/api/qr/%41' + id.slice(1)),
      (id) => get(ip, '/api/qr//' + id),
      (id) => http.head('/api/qr/' + id).set('X-Forwarded-For', ip),
      (id) => open(ip, id, proofFor(code(1))),
      (id) => options(ip, id, 'no proof'),
      (id) => get(ip, '/api/qr/Payout-Options/').query({ code: ' ' + id + ' ', address }),
      (id) => claim(ip, id),
      (id) => http.post('/API/qr/claim/').set('X-Forwarded-For', ip).send({ code: id, wallet: address }),
      (id) => http.post('/api/qr/passes/issue').set('X-Forwarded-For', ip).send({ code: id, projectId: 'c' + 'a'.repeat(24), email: 'a@example.test' }),
    ];
    lookup.mockResolvedValue(null);
    // Every way in turn, a hundred tries in all. Then every way is shut, before anything is looked up.
    const mixed = '192.0.2.73', ways = wrong(mixed);
    for (let i = 0; i < 100; i++) expect((await ways[i % ways.length](code(4000 + i))).status, 'try ' + i).not.toBe(429);
    lookup.mockClear();
    for (const [way, send] of wrong(mixed).entries()) expect((await send(code(4200 + way))).status, 'way ' + way).toBe(429);
    expect(lookup).not.toHaveBeenCalled();
    await get(mixed, '/ordinary').expect(204);
    // Who has opened a ticket is not held up by them, and neither is another address.
    lookup.mockImplementation(({ where }) => ticket(where.code));
    await open(mixed, code(4300), proofFor(code(4300))).expect(200);
    await claim(mixed, code(4300), proofFor(code(4300))).expect(200);
    await open('192.0.2.74', code(4301)).expect(200);
  }, 30_000);

  it('a right code costs the wrong ones nothing, and a guest who leaves before the answer has still made a try', async () => {
    const ip = '192.0.2.75';
    for (let i = 0; i < 150; i++) await open(ip, code(4400 + i)).expect(200);
    const waiting: Array<() => void> = [];
    lookup.mockImplementation(() => new Promise((done) => waiting.push(() => done(null))));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((ready) => server.once('listening', ready));
    try {
      const { port } = server.address() as { port: number };
      const gone = Array.from({ length: 100 }, (_, i) => {
        // Not by fetch: other test files of the suite put their own in its place.
        const call = ask({ host: '127.0.0.1', port, path: `/api/qr/${code(4600 + i)}`, headers: { 'X-Forwarded-For': ip }, agent: false });
        return call.on('error', () => undefined); // it is broken off below
      });
      await vi.waitFor(() => expect(waiting).toHaveLength(100), { timeout: 5000 });
      await Promise.all(gone.map((call) => new Promise((closed) => call.once('close', closed).destroy())));
      waiting.forEach((done) => done());
      await vi.waitFor(async () => expect((await open(ip, code(4800))).status).toBe(429), { timeout: 5000 });
      expect(lookup.mock.calls.length).toBeLessThanOrEqual(252);
    } finally {
      server.closeAllConnections();
      await new Promise((closed) => server.close(closed));
    }
  }, 30_000);

  it('does not charge another verified guest for over-limit quotes on a noisy ticket', async () => {
    const ip = '192.0.2.82';
    const id = code(1355), proof = proofFor(id);
    for (let batch = 0; batch < 6; batch++) {
      await Promise.all(Array.from({ length: 100 }, () => options(ip, id, proof)));
    }
    expect(lookup).toHaveBeenCalledTimes(30);
    const other = code(1356);
    await options(ip, other, proofFor(other)).expect(200);
  }, 10_000);
});
