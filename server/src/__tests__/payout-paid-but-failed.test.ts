// What becomes of a payout when the ledger and the database part for a while:
//   1. a gift that WAS paid ends as "failed": does the host's retry then settle it without paying again?
//   2. two retries of one failure, the second one late: does it leave a newer failure alone, and can it pay twice?
// The worker, the reconciliation and the retry route are the real ones. The database is a list of rows that keeps
// every condition of every write; Horizon is the rig's own simulated ledger in memory, whose answers a test can
// withhold. No port, no file, no database.
//
// Above all, no order of events here pays twice. The tests whose names begin with OPEN pin exactly what is still wrong,
// each with its reason: they turn red as soon as their case is cured, and are then written the right way round.
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Horizon, Keypair, Networks, xdr, type Transaction } from '@stellar/stellar-sdk';
import type { Outbox } from '@prisma/client';
import express from 'express';
import request from 'supertest';

const { db, config } = vi.hoisted(() => ({
  db: {
    outbox: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    project: { findUnique: vi.fn() },
    qrEvent: { update: vi.fn() },
    qrCode: { update: vi.fn() },
    $transaction: vi.fn(),
  },
  config: { USDC_ISSUER: '' },
}));
vi.mock('../db/client.js', () => ({ prisma: db }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth(req: { auth?: { wallet: string } }, _res: unknown, next: () => void) {
    req.auth = { wallet: 'owner' };
    next();
  },
}));
vi.mock('../config/env.js', () => ({ env: config }));
vi.mock('../../lib/email.js', () => ({ sendInviteEmail: vi.fn() }));

const source = Keypair.random();
let OutboxWorker: typeof import('../jobs/outbox.js').OutboxWorker;
let app: express.Express;
beforeAll(async () => {
  vi.stubEnv('DISTRIBUTION_SECRET', source.secret());
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:65535');
  vi.stubEnv('SOROBAN_RPC_URL', 'http://127.0.0.1:65535');
  vi.stubEnv('NETWORK_PASSPHRASE', Networks.TESTNET);
  vi.stubEnv('USDC_PAYOUTS', 'true');
  ({ OutboxWorker } = await import('../jobs/outbox.js'));
  app = express().use('/api/outbox', (await import('../routes/outbox.js')).default);
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Whether a row meets a Prisma condition, for the conditions the worker, the route and the library use. */
function meets(row: Outbox, where: Record<string, any>): boolean {
  return Object.entries(where).every(([key, filter]) => {
    if (key === 'OR') return filter.some((part: Record<string, unknown>) => meets(row, part));
    if (key === 'payload') return true; // the route's list of one project: every row here is that project's
    const value = row[key as keyof Outbox] as any;
    if (filter === undefined) return true;
    if (filter instanceof Date) return value instanceof Date && value.getTime() === filter.getTime();
    if (filter === null || typeof filter !== 'object') return value === filter;
    if ('in' in filter) return filter.in.includes(value);
    if ('notIn' in filter && filter.notIn.includes(value)) return false;
    if ('not' in filter) return value !== filter.not;
    if (value == null) return false;
    if ('lt' in filter) return value < filter.lt;
    if ('lte' in filter) return value <= filter.lte;
    if ('gt' in filter) return value > filter.gt;
    throw new Error('Unhandled condition: ' + key);
  });
}

/** One gift of 3 XLM, to be received as XLM or as USDC, and everything around it. */
async function world(asset: 'XLM' | 'USDC') {
  // @ts-expect-error The rig publishes this JavaScript fixture without declarations.
  const { conversionFixture } = await import('../../../scripts/rig/lib/conversion-fixture.mjs');
  const f = conversionFixture({ now: () => Date.now() });
  config.USDC_ISSUER = f.issuer;
  const guest = Keypair.random().publicKey();
  const { accounts } = f.ledger.state;
  const line = accounts[f.host.publicKey()].trustlines[f.key];
  accounts[source.publicKey()] = { ...accounts[f.distribution.publicKey()] };
  accounts[guest] = { ...accounts[f.distribution.publicKey()], balance: '100000000', trustlines: { [f.key]: { ...line, balance: '0' } } };

  const at = new Date();
  const job: Outbox = {
    id: 'job', type: 'QR_PAYOUT', createdAt: at, updatedAt: at, runAfter: at,
    lockedBy: null, lockedAt: null, processedAt: null, failedAt: null, attempts: 0,
    txXdr: null, txHash: null, submittedAt: null, confirmedAt: null, lastError: null, dedupeKey: null,
    payload: {
      recipient: guest, amount: '3', amountAtomic: '30000000', assetCode: 'XLM', sponsorType: 'QR_EVENT',
      claimId: 'ticket', eventId: 'event', projectId: 'project',
      ...(asset === 'USDC' ? { requestedAsset: 'USDC', requestedIssuer: f.issuer, minReceiveAtomic: '5700000' } : {}),
    },
  };
  const found = (where: Record<string, unknown>) => (meets(job, where) ? [{ ...job }] : []);
  const save = ({ where, data }: { where: Record<string, unknown>; data: Partial<Outbox> }) => {
    const count = found(where).length;
    if (count) Object.assign(job, data);
    return { count };
  };
  db.outbox.findMany.mockImplementation(async ({ where }) => found(where));
  db.outbox.findFirst.mockImplementation(async ({ where }) => found(where)[0] ?? null);
  db.outbox.findUnique.mockImplementation(async ({ where }) => found(where)[0] ?? null);
  db.outbox.updateMany.mockImplementation(async (args) => save(args));
  db.outbox.update.mockImplementation(async (args) => save(args));
  db.project.findUnique.mockResolvedValue({ ownerWallet: 'owner' });
  db.$transaction.mockImplementation((run) => run(db));

  const horizon = {
    /** Reads that Horizon refuses (429: the hour's requests are used up). */
    refuses: (_path: string) => false,
    /** What becomes of a submission: answered, landed without an answer, or dropped on the way. */
    submission: 'answered' as 'answered' | 'landed' | 'dropped',
    /** What happens between the landing and its answer. */
    beforeAnswer: async () => {},
    /** Whether this look at a payment is told that it failed, whatever became of it. */
    callsFailed: (_hash: string) => false,
    /** Simulate both views being wrong only for the existing payment-limit cases. */
    alsoMisreportHistory: false,
    /** The result that such an answer names. */
    failure: 'AAAAAAAAAGT/////AAAAAQAAAAAAAAAB/////gAAAAA=',
    /** Milliseconds that every answer takes, and what happens elsewhere meanwhile. */
    takes: 0,
    meanwhile: () => {},
    /** The amount that the list of operations names instead of the true one. */
    namesAmount: undefined as string | undefined,
  };
  const misreported = new Set<string>();
  const sent: string[] = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const url = new URL(input);
    if (horizon.refuses(url.pathname)) return new Response(null, { status: 429 });
    const asked = Date.now();
    const answer = await f.request(url.pathname + url.search);
    if (horizon.takes) {
      await new Promise((resolve) => setImmediate(resolve)); // questions asked at the same time are answered at the same time
      vi.setSystemTime(Math.max(Date.now(), asked + horizon.takes));
      horizon.meanwhile();
    }
    const [, hash] = /^\/transactions\/([0-9a-f]{64})$/.exec(url.pathname) ?? [];
    if (hash && answer.ok) {
      if (!horizon.callsFailed(hash)) misreported.delete(hash);
      else {
        misreported.add(hash);
        return Response.json({ ...(await answer.json()), successful: false, result_xdr: horizon.failure });
      }
    }
    if (horizon.alsoMisreportHistory && answer.ok && url.pathname.endsWith('/transactions')) {
      const page = await answer.json();
      for (const row of page._embedded.records) {
        if (misreported.has(row.hash)) Object.assign(row, { successful: false, result_xdr: horizon.failure });
      }
      return Response.json(page);
    }
    if (!horizon.namesAmount || !url.pathname.endsWith('/operations')) return answer;
    const page = await answer.json();
    for (const record of page._embedded.records) record.amount = horizon.namesAmount;
    return Response.json(page);
  });
  vi.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementation(async (tx) => {
    if (tx.toEnvelope().toXDR('base64') !== job.txXdr) throw new Error('sent before it was stored');
    sent.push(tx.hash().toString('hex'));
    if (horizon.submission === 'dropped') throw new Error('transport_interrupted');
    const answer = await f.request('/transactions', { method: 'POST', body: new URLSearchParams({ tx: (tx as Transaction).toXDR() }) });
    const body = await answer.json();
    await horizon.beforeAnswer();
    if (horizon.submission === 'landed') throw new Error('transport_interrupted');
    if (!answer.ok) throw Object.assign(new Error('refused'), { response: { data: body } });
    return body;
  });

  const later = (seconds: number) => {
    vi.setSystemTime(Date.now() + seconds * 1000);
    f.ledger.closeIdle();
  };
  /** A worker's look at the queue, by a worker that has just been started. */
  const tick = async (seconds = 0) => {
    if (seconds) later(seconds);
    await new OutboxWorker().tick();
  };
  /** The worker's own pace, a look every two seconds, until the payout is settled or ten minutes have gone; the seconds it took. */
  const untilSettled = async () => {
    let seconds = 0;
    for (; seconds < 600 && !job.failedAt && !job.confirmedAt; seconds += 2) await tick(2);
    return seconds;
  };
  const retry = async () => {
    const { status, body } = await request(app).post('/api/outbox/job/retry').send();
    return [status, body.outcome] as [number, string];
  };
  /** What the guest's page and the host's page are told. */
  const shown = async () => {
    const { body } = await request(app).get('/api/outbox/projects/project/payouts');
    const [{ status, txHash, deliveredAsset, deliveredAmountAtomic }] = body.payouts;
    return { status, txHash, delivered: deliveredAsset && [deliveredAsset, deliveredAmountAtomic] };
  };
  /** Payments to the guest that are on the ledger, and what the wallet gained. */
  const received = () => ({
    payments: Object.values<any>(f.ledger.state.transactions).filter((tx) => tx.successful && tx.sourceAccount === source.publicKey()).length,
    xlm: BigInt(accounts[guest].balance) - 100000000n,
    usdc: BigInt(accounts[guest].trustlines[f.key].balance),
  });
  return { f, job, horizon, sent, later, tick, untilSettled, retry, shown, received, paid: asset === 'USDC' ? { payments: 1, xlm: 0n, usdc: 6000000n } : { payments: 1, xlm: 30000000n, usdc: 0n } };
}
type World = Awaited<ReturnType<typeof world>>;
const everything = () => true;
const counted = () => db.qrEvent.update.mock.calls.map(([{ data }]) => data.paidAtomic.increment);

describe('question 1: a gift that was paid and is shown as failed', () => {
  /** Three ways for a landed payment to reach its last attempt unrecorded. */
  const ways: Array<[string, 'XLM' | 'USDC', (w: World) => Promise<void>]> = [
    // The payment is proven at every attempt: the lookup by hash says so. Only what it delivered cannot be read.
    ['USDC, proven at each attempt, its delivery unread', 'USDC', async (w) => {
      w.horizon.refuses = (path) => path.endsWith('/operations');
      await w.tick();
    }],
    // The payment is known to the network only.
    ['XLM, its answer lost and then no answer from Horizon', 'XLM', async (w) => {
      w.horizon.submission = 'landed';
      w.horizon.beforeAnswer = async () => { w.horizon.refuses = everything; };
      await w.tick();
    }],
    // The first worker holds the proof, but its lock has run out and another worker has looked at the row since.
    ['XLM, proven to a worker that has lost its lock', 'XLM', async (w) => {
      w.horizon.beforeAnswer = async () => {
        w.horizon.refuses = everything;
        await w.tick(61);
      };
      await w.tick();
    }],
  ];

  it.each(ways)('%s: no attempt, retry or restart pays again, and the retry records what was delivered', async (_way, asset, start) => {
    const w = await world(asset);
    await start(w);
    expect(w.received()).toEqual(w.paid); // the guest has the money from here on
    await w.untilSettled();
    expect(w.received()).toEqual(w.paid);

    // Asked again too early the host gets "try again", and nothing changes.
    if (w.job.failedAt && w.horizon.refuses('/transactions/any')) {
      const before = { ...w.job };
      expect(await w.retry()).toEqual([502, 'horizon_unavailable']);
      expect(w.job).toEqual(before);
    }
    // Horizon answers again. Nothing looks at the row by itself, for a day.
    w.horizon.refuses = () => false;
    w.horizon.submission = 'answered';
    await w.tick(86_400);
    if (asset === 'USDC') expect(await w.retry()).toEqual([200, 'already_paid']); // It was seen on the ledger at each attempt.
    else {
      if (w.job.failedAt) expect(await w.retry()).toEqual([200, 'checking']);
      expect([(await w.shown()).status, counted()]).toEqual(['submitted', []]);
      await w.tick(10);
    }
    expect(await w.shown()).toEqual({ status: 'confirmed', txHash: w.sent[0], delivered: asset === 'USDC' ? ['USDC', '6000000'] : ['XLM', '30000000'] });
    expect([w.job.failedAt, w.job.lastError, w.job.txHash]).toEqual([null, null, w.sent[0]]);

    expect(await w.retry()).toEqual([400, 'already_paid']);
    await w.tick(86_400);
    expect([w.sent.length, w.received(), counted()]).toEqual([1, w.paid, [30000000n]]);
  });

  // Only the ways in which the server had the proof. With the answer lost and Horizon silent it cannot know: "failed"
  // with a hash, which the pages call "not confirmed yet", is then the design (unknownOutcomeError).
  // Open: USDC, because an unread delivery uses up the attempts (jobs/outbox.ts, confirmDelivered); the lost lock,
  // because a proven payment is recorded only by the worker that still holds the row (confirmPayout).
  it.each(ways.filter(([way]) => way.includes('proven')))('OPEN 1, %s: a gift proven paid is still shown as failed', async (_way, asset, start) => {
    const w = await world(asset);
    await start(w);
    expect(w.received()).toEqual(w.paid);
    await w.untilSettled();
    expect(await w.shown()).toEqual({ status: 'failed', txHash: w.sent[0], delivered: null });
    expect([w.job.confirmedAt, w.job.attempts, w.job.lastError]).toEqual([null, 5, asset === 'USDC' ? 'delivery_unread' : 'horizon_unavailable']);
  });

  // Open: confirmDelivered does not ask whether confirmPayout recorded anything.
  it('OPEN 2: a worker that has lost its lock still says "confirmed" when it recorded nothing', async () => {
    const w = await world('XLM');
    const said = vi.spyOn(console, 'log');
    w.horizon.beforeAnswer = async () => {
      w.horizon.refuses = everything;
      await w.tick(61);
    };
    await w.tick();
    // Whole calls: a second argument could take the claim back.
    const claims = said.mock.calls.filter((call) => call.some((part) => String(part).includes('QR payout confirmed')));
    expect(claims).toEqual([[`[Outbox] QR payout confirmed: 3 XLM, tx ${w.sent[0]}`]]);
    expect([w.sent.length, w.job.confirmedAt, w.received()]).toEqual([1, null, w.paid]);
  });

  it('a lost lock alone does no harm: the worker that took over reads the ledger and records the payment once', async () => {
    const w = await world('XLM');
    w.horizon.beforeAnswer = () => w.tick(61);
    await w.tick();
    await w.tick(10);
    expect((await w.shown()).status).toBe('confirmed');
    expect([w.sent.length, w.received(), counted()]).toEqual([1, w.paid, [30000000n]]);
  });
});

it.each(['6', '0.06'])('one wrong amount (%s USDC) is not recorded: the gift is confirmed with what arrived', async (wrong) => {
  const w = await world('USDC');
  w.horizon.namesAmount = wrong;
  await w.tick();
  expect([w.received(), w.job.confirmedAt, w.job.txHash, counted()]).toEqual([w.paid, null, w.sent[0], []]);
  w.horizon.namesAmount = undefined;
  await w.tick(6);
  await w.tick(10);
  expect(await w.shown()).toEqual({ status: 'confirmed', txHash: w.sent[0], delivered: ['USDC', '6000000'] });
  expect([w.sent.length, w.received(), counted()]).toEqual([1, w.paid, [30000000n]]);
});

/** A conversion refused because the wallet holds no USDC trustline: the gift is then paid in XLM. */
const NO_TRUSTLINE = new xdr.TransactionResult({
  feeCharged: xdr.Int64.fromString('100'),
  result: xdr.TransactionResultResult.txFailed([
    xdr.OperationResult.opInner(xdr.OperationResultTr.pathPaymentStrictSend(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendNoTrust())),
  ]),
  ext: new xdr.TransactionResultExt(0),
}).toXDR('base64');

it('an ordinary USDC gift is recorded at once from the answer to its sending, also while the service refuses every question about that payment', async () => {
  const w = await world('USDC');
  w.horizon.refuses = (path) => /^\/transactions\/[0-9a-f]{64}$/.test(path);
  await w.tick();
  expect(await w.shown()).toEqual({ status: 'confirmed', txHash: w.sent[0], delivered: ['USDC', '6000000'] });
  expect([w.sent.length, w.received()]).toEqual([1, w.paid]);
});

it('a USDC gift that arrived is recorded although the service answers one question about it per look and refuses the next', async () => {
  const w = await world('USDC');
  w.horizon.submission = 'landed';
  let asked = 0;
  w.horizon.refuses = (path) => path === `/transactions/${w.job.txHash}` && ++asked > 1;
  await w.tick();
  for (let look = 0; look < 30 && !w.job.failedAt && !w.job.confirmedAt; look++) {
    asked = 0;
    await w.tick(10);
  }
  expect(await w.shown()).toEqual({ status: 'confirmed', txHash: w.sent[0], delivered: ['USDC', '6000000'] });
  expect([w.sent.length, w.received()]).toEqual([1, w.paid]);
});

describe('question 3: a service that is wrong about payments that went through', () => {
  /** Every payment arrives and its answer is lost, and the service calls each one failed at its first looks. */
  async function wrongAbout(looks: number, asset: 'XLM' | 'USDC' = 'XLM', failure?: string) {
    const w = await world(asset);
    w.horizon.alsoMisreportHistory = true;
    if (failure) w.horizon.failure = failure;
    w.horizon.submission = 'landed';
    const told = new Map<string, number>();
    w.horizon.callsFailed = (hash) => {
      told.set(hash, (told.get(hash) ?? 0) + 1);
      return told.get(hash)! <= looks;
    };
    await w.tick();
    return w;
  }

  it('recovers USDC in one bounded read when the latest history page no longer contains the payment', async () => {
    const w = await world('USDC');
    w.horizon.submission = 'landed';
    await w.tick();
    const hash = w.sent[0];
    const load = globalThis.fetch;
    const lookups: string[] = [];
    // The simulator serves the actual payment. Newer entries make an unpositioned page unusable.
    const reply = await w.f.request('/transactions/' + hash);
    const position = BigInt((await reply.json()).paging_token);
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      if (url.pathname.endsWith('/transactions')) {
        lookups.push(url.search);
        if (url.searchParams.get('cursor') !== String(position + 1n)) return Response.json({ _embedded: { records: [] } });
      }
      return load(input);
    });
    const before = Date.now();
    w.horizon.takes = 7_900;
    await w.tick(12);
    expect(lookups).toHaveLength(1);
    expect(new URLSearchParams(lookups[0]).get('limit')).toBe('1');
    expect(Date.now() - before - 12_000).toBeLessThan(60_000);
    expect([w.sent.length, !!w.job.confirmedAt, w.received(), counted()]).toEqual([1, true, w.paid, [30000000n]]);
  });

  it.each(['XLM', 'USDC'] as const)('keeps one %s payout when the lookup repeatedly reports failure but account history shows success', async asset => {
    const w = await world(asset);
    w.horizon.submission = 'landed';
    w.horizon.callsFailed = () => true;
    await w.tick();
    const hash = w.sent[0];
    for (let i = 0; i < 6; i++) await w.tick(12);
    expect([w.sent.length, w.received(), counted()]).toEqual([1, w.paid, []]);
    expect([w.job.txHash, w.job.confirmedAt, !!w.job.txXdr]).toEqual([hash, null, true]);
    w.horizon.callsFailed = () => false;
    await w.untilSettled();
    expect([w.sent.length, w.received(), counted()]).toEqual([1, w.paid, [30000000n]]);
    expect(await w.shown()).toMatchObject({ status: 'confirmed', txHash: hash });
  });

  it.each(['XLM', 'USDC'] as const)('twice about one payment (%s): it is asked for once more before another is signed, found and recorded', async (asset) => {
    const w = await wrongAbout(2, asset);
    await w.untilSettled();
    expect([w.sent.length, w.received(), counted()]).toEqual([1, w.paid, [30000000n]]);
    expect(await w.shown()).toEqual({ status: 'confirmed', txHash: w.sent[0], delivered: asset === 'USDC' ? ['USDC', '6000000'] : ['XLM', '30000000'] });
  });

  it('while an earlier payment cannot be read nothing new is signed, however long that takes', async () => {
    const w = await wrongAbout(2);
    await w.tick(10); // the second look, which agrees: given up
    expect([w.job.txHash, w.job.lastError]).toEqual([null, 'payout_failed_on_ledger']);
    w.horizon.refuses = (path) => path.startsWith('/transactions/');
    await w.untilSettled();
    expect([w.sent.length, w.job.failedAt, w.job.attempts, w.job.lastError]).toEqual([1, null, 1, 'horizon_unavailable']);
    w.horizon.refuses = () => false;
    await w.untilSettled();
    expect([w.sent.length, w.received(), counted()]).toEqual([1, w.paid, [30000000n]]);
  });

  it.each([0, 2, 4])('after the stop at five, while old payment %i alone cannot be read, a press signs nothing and is not lost', async (which) => {
    const w = await wrongAbout(Infinity);
    await w.untilSettled();
    expect([w.sent.length, w.job.lastError]).toEqual([5, 'payout_failed_on_ledger']);
    w.horizon.refuses = (path) => path === `/transactions/${w.sent[which]}`;
    expect(await w.retry()).toEqual([200, 'requeued']);
    await w.untilSettled();
    expect([w.sent.length, w.job.failedAt, w.job.lastError]).toEqual([5, null, 'horizon_unavailable']);
    w.horizon.refuses = () => false;
    await w.untilSettled();
    expect([w.sent.length, w.job.lastError]).toEqual([6, 'payout_payment_limit']);
  });

  it('after the stop at five, two presses at once allow one payment, and a press before it is used allows no second one', async () => {
    const w = await wrongAbout(Infinity);
    await w.untilSettled();
    expect((await Promise.all([w.retry(), w.retry()])).sort()).toEqual([[200, 'requeued'], [400, 'already_retrying']]);
    // The job fails before anything is signed, and is pressed again.
    w.job.failedAt = new Date();
    expect(await w.retry()).toEqual([200, 'requeued']);
    await w.untilSettled();
    expect([w.sent.length, w.job.lastError]).toEqual([6, 'payout_payment_limit']);
  });

  it('an earlier payment that came back and was given up again is counted once: the next press allows one payment, not two', async () => {
    const w = await wrongAbout(Infinity);
    await w.untilSettled();
    const wrong = w.horizon.callsFailed;
    expect(await w.retry()).toEqual([200, 'requeued']);
    w.horizon.callsFailed = (hash) => hash !== w.sent[4]; // reported as made, once: its bytes come back
    await w.tick(2);
    expect([w.job.txHash, w.sent.length]).toEqual([w.sent[4], 5]);
    w.horizon.callsFailed = wrong;
    w.job.failedAt = new Date(); // the worker gives up while the service is silent about it
    expect(await w.retry()).toEqual([200, 'checking']);
    await w.untilSettled();
    expect([w.sent.length, w.job.lastError]).toEqual([6, 'payout_payment_limit']);
  });

  it('a press while the sixth payment is still in the row allows a seventh: the press is not used up by the one it was made on', async () => {
    const w = await wrongAbout(Infinity);
    await w.untilSettled();
    expect(await w.retry()).toEqual([200, 'requeued']);
    await w.tick(2);
    expect([w.sent.length, w.job.txHash]).toEqual([6, w.sent[5]]);
    w.job.failedAt = new Date(); // the worker gives up before its second look
    expect(await w.retry()).toEqual([200, 'checking']);
    await w.untilSettled();
    expect([w.sent.length, w.job.lastError]).toEqual([7, 'payout_payment_limit']);
  });

  it.each([6, 19])('%i earlier payments and a slow service: the next one is signed before another worker may take the job over', async (count) => {
    const w = await wrongAbout(Infinity);
    await w.untilSettled();
    while (w.sent.length < count) {
      await w.retry();
      await w.untilSettled();
    }
    expect([w.sent.length, w.job.lastError]).toEqual([count, 'payout_payment_limit']);
    await w.retry();
    w.horizon.takes = 7_900; // just inside the time that a question may take
    let takenOver = 0;
    w.horizon.meanwhile = () => {
      // Once the bytes are in the row, whoever takes the job over goes on with them.
      if (w.job.txXdr || !w.job.lockedAt || Date.now() - w.job.lockedAt.getTime() <= 60_000) return;
      takenOver++;
      Object.assign(w.job, { lockedBy: 'another worker', lockedAt: new Date() });
    };
    await w.tick(2);
    expect([takenOver, w.sent.length]).toEqual([0, count + 1]);
  });

  it('a USDC payment that did arrive is recorded as what it delivered, also after the gift had turned to XLM', async () => {
    const w = await wrongAbout(2, 'USDC', NO_TRUSTLINE);
    await w.untilSettled();
    expect(w.job.payload).toMatchObject({ fallbackReason: 'no_trustline', earlier: [{ txHash: w.sent[0], why: 'failed' }] });
    expect([w.sent.length, w.received()]).toEqual([1, w.paid]);
    expect(await w.shown()).toEqual({ status: 'confirmed', txHash: w.sent[0], delivered: ['USDC', '6000000'] });
  });

  it('the host is told how many payments were given up and how, and nothing of it once one is confirmed', async () => {
    const w = await wrongAbout(Infinity);
    const tried = async () => (await request(app).get('/api/outbox/projects/project/payouts')).body.payouts[0].paymentsTried;
    expect(await tried()).toBeUndefined();
    await w.untilSettled();
    expect(await tried()).toEqual({ failed: 5, neverArrived: 0 });
    w.horizon.callsFailed = () => false;
    await w.retry();
    await w.untilSettled();
    expect([w.job.txHash, await tried()]).toEqual([w.sent[0], undefined]);
  });

  it('without end: five payments, one more for each press of Try again, and none once the truth is told', async () => {
    const w = await wrongAbout(Infinity);
    await w.untilSettled();
    expect([!!w.job.failedAt, w.received().payments]).toEqual([true, 5]);
    for (const payments of [6, 7]) {
      expect(await w.retry()).toEqual([200, 'requeued']);
      await w.untilSettled();
      expect([!!w.job.failedAt, w.job.lastError, w.received().payments]).toEqual([true, 'payout_payment_limit', payments]);
      await w.tick(86_400);
      expect(w.sent.length).toBe(payments);
    }
    expect(counted()).toEqual([]);
    w.horizon.callsFailed = () => false;
    expect(await w.retry()).toEqual([200, 'requeued']);
    await w.untilSettled();
    expect([w.sent.length, counted(), w.job.txHash]).toEqual([7, [30000000n], w.sent[0]]);
  });
});

describe('question 2: two retries of one failure, the second one late', () => {
  /**
   * The first failure: a payment that was dropped on the way while Horizon gave no answer. The second retry reads
   * that row and is then held up; the first one requeues it, and the worker signs a new payment and fails again.
   */
  async function newerFailure(first: 'bytes cleared' | 'dead bytes', second: 'landed' | 'dropped') {
    const w = await world('XLM');
    w.horizon.submission = 'dropped';
    w.horizon.beforeAnswer = async () => { w.horizon.refuses = everything; };
    await w.tick();
    w.horizon.refuses = everything;
    await w.untilSettled();
    const old = { failedAt: w.job.failedAt, txHash: w.job.txHash };
    expect([!!old.failedAt, !!old.txHash]).toEqual([true, true]);
    // As a payment that failed on the ledger leaves it: failed, and nothing signed any more.
    if (first === 'bytes cleared') Object.assign(w.job, { txXdr: null, txHash: null, submittedAt: null });

    let go = () => {};
    const held = new Promise<void>((resolve) => { go = resolve; });
    const reading = new Promise<void>((resolve) => {
      db.project.findUnique.mockImplementationOnce(async () => {
        resolve(); // the route has read the row and is asking whose project it is
        await held;
        return { ownerWallet: 'owner' };
      });
    });
    const late = w.retry();
    await reading;

    w.horizon.refuses = () => false;
    expect(await w.retry()).toEqual([200, first === 'dead bytes' ? 'checking' : 'requeued']);
    w.horizon.submission = second;
    w.horizon.beforeAnswer = async () => { w.horizon.refuses = everything; };
    // Bytes whose time is over are replaced after a second reading, ten seconds after the one of the retry.
    await w.tick(first === 'dead bytes' ? 10 : 0);
    w.horizon.refuses = everything;
    await w.untilSettled();
    const newer = { ...w.job };
    expect([newer.failedAt! > old.failedAt!, !!newer.txXdr, newer.txHash !== old.txHash]).toEqual([true, true, true]);
    return { ...w, newer, late: async () => { go(); return late; } };
  }
  const cases = [
    ['bytes cleared', 'landed'], ['bytes cleared', 'dropped'], ['dead bytes', 'landed'], ['dead bytes', 'dropped'],
  ] as const;

  it.each(cases)('first failure with %s, newer payment %s: the late retry never leads to a second payment', async (first, second) => {
    const w = await newerFailure(first, second);
    w.horizon.refuses = () => false;
    w.horizon.submission = 'answered';
    w.horizon.beforeAnswer = async () => {};
    await w.late();
    // Whatever it answered, the signed bytes of the newer attempt are still there, and the worker asks for them first.
    expect([w.job.txXdr, w.job.txHash]).toEqual([w.newer.txXdr, w.newer.txHash]);
    if (w.job.failedAt) await w.retry();
    await w.untilSettled();
    await w.tick(86_400);
    expect((await w.shown()).status).toBe('confirmed');
    expect([w.received(), counted()]).toEqual([w.paid, [30000000n]]);
    // A newer payment that had landed is recorded, not sent again; one that was dropped is proven dead, then rebuilt.
    expect(w.job.txHash === w.newer.txHash).toBe(second === 'landed');
  });

  it.each(cases)('first failure with %s, newer payment %s: a late retry leaves the newer failure alone and says that it failed again', async (first, second) => {
    const w = await newerFailure(first, second);
    // With old dead bytes the late retry has to ask Horizon about those; without any it asks nothing at all.
    if (first === 'dead bytes') w.horizon.refuses = () => false;
    expect(await w.late()).toEqual([409, 'failed_again']);
    expect(w.job).toEqual(w.newer);
  });
});

describe('a lookup that contradicts the account history for longer than the worker waits', () => {
  it.each(['XLM', 'USDC'] as const)('%s: one payment, the row ends failed with its bytes, and the host settles it once the two agree', async (asset) => {
    const w = await world(asset);
    w.horizon.submission = 'landed';
    w.horizon.callsFailed = () => true;
    await w.tick();
    const [hash] = w.sent;
    const bytes = w.job.txXdr;
    await w.untilSettled();
    expect([w.sent.length, w.received(), counted()]).toEqual([1, w.paid, []]);
    expect([w.job.txHash, w.job.txXdr, !!w.job.failedAt, w.job.confirmedAt]).toEqual([hash, bytes, true, null]);

    expect(await w.retry()).toEqual([502, 'horizon_unavailable']);
    await w.tick(86_400);
    expect([w.sent.length, w.received(), w.job.confirmedAt]).toEqual([1, w.paid, null]);

    w.horizon.callsFailed = () => false;
    expect(await w.retry()).toEqual([200, 'checking']);
    for (let look = 0; look < 10 && !w.job.confirmedAt; look++) await w.tick(12);
    expect([w.sent.length, w.received(), counted(), !!w.job.confirmedAt]).toEqual([1, w.paid, [30000000n], true]);
  });

  // Every answer takes 7.9 seconds, so that this one look lasts 63 seconds, longer than the worker's hold on the row.
  it('a second worker that takes the row over meanwhile signs nothing more, and the gift is booked once', async () => {
    const w = await world('USDC');
    w.horizon.submission = 'landed';
    w.horizon.callsFailed = (hash) => hash === w.sent[0];
    w.horizon.alsoMisreportHistory = true;
    w.horizon.failure = NO_TRUSTLINE;
    await w.tick();
    w.horizon.takes = 7_900;
    const from = Date.now() + 12_000;
    let other: Promise<void> | undefined;
    w.horizon.meanwhile = () => {
      if (other || Date.now() - from <= 60_000) return;
      w.horizon.takes = 0;
      other = new OutboxWorker().tick();
    };
    await w.tick(12);
    expect(other, 'the row was held for longer than a minute').toBeDefined();
    await other;
    w.horizon.meanwhile = () => {};
    w.horizon.takes = 0;
    for (let look = 0; look < 10 && !w.job.confirmedAt; look++) await w.tick(12);
    // The first payment is misreported by both views, so it is replaced: that limit is documented above.
    expect([w.sent.length, counted()]).toEqual([2, [30000000n]]);
  });
});

describe('the account history that has to agree is longer than one look at it, or does not list the payment', () => {
  const sender = Keypair.random().publicKey();
  const listing = (path: string) => path === `/accounts/${source.publicKey()}/transactions`;
  /** Newer entries of other people in front of the payment: so many full pages of them, and the lookup names no place or a wrong one. */
  function behind(pages: number, place: 'no place' | 'a wrong place' | 'its place', refusal?: 400 | 404 | 410) {
    const load = globalThis.fetch;
    const asked: string[] = [];
    vi.stubGlobal('fetch', async (input: string) => {
      const url = new URL(input);
      if (/^\/transactions\/[0-9a-f]{64}$/.test(url.pathname) && place !== 'its place') {
        const answer = await load(input);
        if (!answer.ok) return answer;
        return Response.json({ ...(await answer.json()), paging_token: place === 'no place' ? undefined : '5' });
      }
      if (!listing(url.pathname)) return load(input);
      asked.push(url.search);
      const cursor = url.searchParams.get('cursor');
      if (url.searchParams.get('limit') === '1') return refusal ? new Response(null, { status: refusal }) : load(input);
      const page = cursor ? Number(cursor.slice(5)) + 1 : 1;
      const answer = await load(url.origin + url.pathname + '?order=desc&limit=200&include_failed=true');
      if (page > pages) return answer;
      return Response.json({ _embedded: { records: Array.from({ length: 200 }, (_, i) => ({
        hash: createHash('sha256').update(`${page}/${i}`).digest('hex'), source_account: sender, paging_token: `newer${page}`,
      })) } });
    });
    return asked;
  }

  it.each([
    ['XLM', 1, 'no place'], ['USDC', 1, 'no place'], ['XLM', 1, 'a wrong place'], ['USDC', 1, 'a wrong place'],
    ['XLM', 4, 'no place'], ['XLM', 4, 'a wrong place'], ['USDC', 4, 'a wrong place'],
  ] as const)('%s, %i full pages of newer entries, the lookup names %s: found, booked once, one payment', async (asset, pages, place) => {
    const w = await world(asset);
    w.horizon.submission = 'landed';
    await w.tick();
    const asked = behind(pages, place);
    await w.untilSettled();
    expect([w.sent.length, w.received(), counted(), !!w.job.confirmedAt]).toEqual([1, w.paid, [30000000n], true]);
    expect(asked).toHaveLength(pages + 1 + (place === 'a wrong place' ? 1 : 0));
  });

  it.each([['XLM', 400], ['XLM', 404], ['XLM', 410], ['USDC', 400], ['USDC', 404], ['USDC', 410]] as const)('%s, a wrong place that the service refuses with %i, one full page of newer entries: found, booked once, one payment', async (asset, refusal) => {
    const w = await world(asset);
    w.horizon.submission = 'landed';
    await w.tick();
    const asked = behind(1, 'a wrong place', refusal);
    await w.untilSettled();
    expect([w.sent.length, w.received(), counted(), !!w.job.confirmedAt]).toEqual([1, w.paid, [30000000n], true]);
    expect(asked).toHaveLength(3);
  });

  it.each(['number', 'account'] as const)('the named place gives an entry that claims our payment with another %s: held, no second search', async (what) => {
    const w = await world('XLM');
    w.horizon.submission = 'landed';
    await w.tick();
    const asked = behind(0, 'its place');
    const load = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string) => {
      const answer = await load(input);
      if (!input.includes('limit=1&')) return answer;
      const page = await answer.json();
      const [record] = page._embedded.records;
      if (what === 'number') record.source_account_sequence = String(BigInt(record.source_account_sequence) + 1n);
      else record.source_account = sender;
      return Response.json(page);
    });
    while (!(w.job.payload as { firstFailure?: unknown }).firstFailure) await w.tick(2);
    await w.tick(12);
    expect(asked).toHaveLength(1);
    await w.untilSettled();
    expect(asked.every((search) => search.includes('limit=1&'))).toBe(true);
    expect([w.sent.length, w.received(), counted(), !!w.job.failedAt, w.job.confirmedAt]).toEqual([1, w.paid, [], true, null]);
  });

  it('behind five full pages it is held with its bytes, nothing is sent, and the host is told to try again', async () => {
    const w = await world('XLM');
    w.horizon.submission = 'landed';
    await w.tick();
    const bytes = w.job.txXdr;
    behind(5, 'no place');
    await w.untilSettled();
    expect([w.sent.length, w.received(), counted(), !!w.job.failedAt, w.job.txXdr]).toEqual([1, w.paid, [], true, bytes]);
    expect(await w.retry()).toEqual([502, 'horizon_unavailable']);
    expect(w.sent).toHaveLength(1);
  });

  it('a wrong failure is still contradicted from page two, by the worker and for the host', async () => {
    const w = await world('XLM');
    w.horizon.submission = 'landed';
    w.horizon.callsFailed = () => true;
    await w.tick();
    behind(1, 'a wrong place');
    await w.untilSettled();
    expect(await w.retry()).toEqual([502, 'horizon_unavailable']);
    expect([w.sent.length, w.received(), counted()]).toEqual([1, w.paid, []]);
  });

  /** The ledger really refuses the first payment: the wallet cannot take USDC at that moment. */
  async function reallyRefused() {
    const w = await world('USDC');
    const { recipient } = w.job.payload as { recipient: string };
    const lines = w.f.ledger.state.accounts[recipient].trustlines;
    const kept = { ...lines };
    const ask = w.f.request;
    let refused = false;
    w.f.request = async (path: string, init?: RequestInit) => {
      if (init?.method !== 'POST' || refused) return ask(path, init);
      refused = true;
      for (const key of Object.keys(lines)) delete lines[key];
      const answer = await ask(path, init);
      Object.assign(lines, kept);
      return answer;
    };
    return w;
  }

  it.each(['its place', 'a wrong place'] as const)('a payment that was really refused, one page back, the lookup names %s: paid anew, once', async (place) => {
    const w = await reallyRefused();
    behind(1, place);
    await w.untilSettled();
    expect([w.sent.length, w.received(), counted()]).toEqual([2, { payments: 1, xlm: 30000000n, usdc: 0n }, [30000000n]]);
  });

  // The limit that this check brings: without the history nothing is decided, so a guest can wait for a person to look.
  it('LIMIT: a payment that was really refused and that the history does not list is not replaced; once listed, one press pays it', async () => {
    const w = await reallyRefused();
    const load = globalThis.fetch;
    let hides = true;
    vi.stubGlobal('fetch', async (input: string) => (hides && listing(new URL(input).pathname) ? Response.json({ _embedded: { records: [] } }) : load(input)));
    await w.untilSettled();
    w.later(86_400);
    expect(await w.retry()).toEqual([502, 'horizon_unavailable']);
    expect([w.sent.length, w.received().payments, counted(), (await w.shown()).status]).toEqual([1, 0, [], 'failed']);
    hides = false;
    expect(await w.retry()).toEqual([200, 'requeued']);
    await w.untilSettled();
    expect([w.sent.length, w.received(), counted()]).toEqual([2, { payments: 1, xlm: 30000000n, usdc: 0n }, [30000000n]]);
  });

  // Not brought by this check, and not closed by it: here the lookup by hash is still the only question.
  it('LIMIT: a payment given up before this check existed is paid again when the lookup still calls it failed', async () => {
    const w = await world('XLM');
    w.horizon.submission = 'landed';
    await w.tick();
    const payload: Record<string, unknown> = { ...(w.job.payload as object) };
    delete payload.firstFailure;
    const [old] = w.sent;
    Object.assign(w.job, {
      payload: { ...payload, earlier: [{ txHash: old, txXdr: w.job.txXdr, why: 'failed' }] },
      txXdr: null, txHash: null, submittedAt: null, failedAt: new Date(), attempts: 5, lockedBy: null, lockedAt: null,
    });
    w.horizon.callsFailed = (hash) => hash === old;
    w.horizon.submission = 'answered';
    w.later(300);
    expect(await w.retry()).toEqual([200, 'requeued']);
    await w.untilSettled();
    expect([w.sent.length, w.received().payments]).toEqual([2, 2]);
  });

  it.each([
    ['its place', 0, true], ['a wrong place', 0, true], ['no place', 1, true], ['a wrong place', 1, false], ['no place', 2, false],
  ] as const)('every answer takes 7.9 seconds, the lookup names %s, %i full pages of newer entries: the search ends inside the hold (found: %s)', async (place, pages, found) => {
    const w = await world('XLM');
    w.horizon.submission = 'landed';
    await w.tick();
    behind(pages, place);
    while (!(w.job.payload as { firstFailure?: unknown }).firstFailure) await w.tick(2);
    w.later(12);
    w.horizon.takes = 7_900;
    let longest = 0;
    w.horizon.meanwhile = () => { if (w.job.lockedAt) longest = Math.max(longest, Date.now() - w.job.lockedAt.getTime()); };
    await w.tick();
    expect(longest).toBeLessThan(60_000);
    expect([w.sent.length, w.received(), !!w.job.confirmedAt]).toEqual([1, w.paid, found]);
  });

  it('a second worker takes the row at any read of a long search: one payment, booked once', async () => {
    for (let at = 1; at <= 9; at++) {
      const w = await world('XLM');
      db.qrEvent.update.mockClear();
      w.horizon.submission = 'landed';
      await w.tick();
      behind(4, 'a wrong place');
      while (!(w.job.payload as { firstFailure?: unknown }).firstFailure) await w.tick(2);
      w.later(12);
      const load = globalThis.fetch;
      let reads = 0;
      let taken = false;
      vi.stubGlobal('fetch', async (input: string) => {
        const answer = await load(input);
        if (taken || ++reads !== at) return answer;
        taken = true;
        w.later(61);
        await w.tick();
        return answer;
      });
      await w.tick();
      await w.untilSettled();
      expect([at, taken, w.sent.length, w.received(), counted(), !!w.job.confirmedAt]).toEqual([at, at <= 8, 1, w.paid, [30000000n], true]);
    }
  });

  // The one turn in which the search and a new payment meet.
  it('really refused, slow answers, wrong place: looked up, searched and paid anew inside the hold', async () => {
    const w = await reallyRefused();
    await w.tick();
    behind(0, 'a wrong place');
    while (!(w.job.payload as { firstFailure?: unknown }).firstFailure) await w.tick(2);
    w.later(12);
    w.horizon.takes = 7_900;
    const from = Date.now();
    await w.tick();
    expect(Date.now() - from).toBeLessThan(60_000);
    expect([w.sent.length, w.received(), counted(), !!w.job.confirmedAt]).toEqual([2, { payments: 1, xlm: 30000000n, usdc: 0n }, [30000000n], true]);
  });

  it.each(['a whole turn', 'only takes the row'] as const)('really refused, wrong place, a second worker at any read (%s): the guest is paid once', async (how) => {
    const seen: boolean[] = [];
    for (let at = 1; at <= 9; at++) {
      const w = await reallyRefused();
      db.qrEvent.update.mockClear();
      await w.tick();
      behind(0, 'a wrong place');
      while (!(w.job.payload as { firstFailure?: unknown }).firstFailure) await w.tick(2);
      w.later(12);
      const load = globalThis.fetch;
      let reads = 0;
      let taken = false;
      vi.stubGlobal('fetch', async (input: string) => {
        const answer = await load(input);
        if (taken || ++reads !== at) return answer;
        taken = true;
        w.later(61);
        if (how === 'a whole turn') await w.tick();
        else Object.assign(w.job, { lockedBy: 'another worker', lockedAt: new Date() });
        return answer;
      });
      await w.tick();
      seen.push(taken);
      w.later(61);
      await w.untilSettled();
      expect([at, new Set(w.sent).size, w.received(), counted(), !!w.job.confirmedAt]).toEqual([at, 2, { payments: 1, xlm: 30000000n, usdc: 0n }, [30000000n], true]);
    }
    expect(seen).toEqual([true, true, true, true, true, true, true, true, false]);
  });
});
