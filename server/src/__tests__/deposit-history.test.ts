import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Asset, Account, Keypair, Memo, Operation, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { HorizonUnavailableError, invalidateFloat } from '../lib/funding.js';
import { prepareDeposit } from '../lib/deposit-attempt.js';
import { HISTORY_PAGE_BUDGET, HISTORY_PAGE_LIMIT, horizonReader, reconcileDeposits } from '../lib/deposit-history.js';
import { NETWORK, T0, XLM, fakeHorizon, memoryDb, payment, paymentResultXdr, timeout } from './helpers/deposit-attempt-sim.js';

// Reconciliation (contract section 4, step 2): before any payment is released the owner's own
// payment history is read forward to the present and every valid deposit in it is recorded, once.
// An incomplete or unreachable history releases nothing.

const ownerKeys = Keypair.random();
const owner = ownerKeys.publicKey();
const distribution = Keypair.random();
const friend = Keypair.random().publicKey();
const MINUTE = 60_000;

beforeEach(() => {
  invalidateFloat();
  vi.stubEnv('DISTRIBUTION_SECRET', distribution.secret());
  vi.stubEnv('NETWORK_PASSPHRASE', NETWORK);
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:9');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  invalidateFloat();
});

/** One project of 2 x 3 XLM created an hour ago (unless told otherwise); its owner holds 100 XLM. */
function world(createdMinutesAgo = 60) {
  const db = memoryDb();
  const horizon = fakeHorizon(db);
  const project = db.seedProject({ ownerWallet: owner, createdAt: new Date(T0 - createdMinutesAgo * MINUTE) });
  horizon.fund(owner, '100.0000000');
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in unit tests'); }));
  const time = { now: T0 };
  const context = () => ({ networkPassphrase: NETWORK, distributionAddress: distribution.publicKey(), ownerWallet: owner, memo: project.memo });
  const prepare = (key = 'window-B-key', expectedDueAtomic = XLM(6)) =>
    prepareDeposit(
      { project: { id: project.projectId, ownerWallet: owner, createdAt: project.createdAt }, eventId: project.eventId,
        distributionAddress: distribution.publicKey(), idempotencyKey: key, expectedDueAtomic },
      // The 15-second look interval is switched off here; deposit-request-budget.test.ts is about it.
      { db: db.client, horizon: horizon.reader, clock: () => time.now, lookIntervalMs: 0 }
    );
  const reconcile = () =>
    reconcileDeposits(db.client, horizon.reader, { eventId: project.eventId, ownerWallet: owner, projectCreatedAt: project.createdAt, context: context() });
  /** The owner pays the project outside the reservation (an older tab, another device) and nobody posts the hash. */
  const deposit = (stroops: bigint, closedAtMs?: number) =>
    horizon.land(payment({ from: owner, to: distribution.publicKey(), memo: project.memo, stroops, signer: ownerKeys }), { closedAtMs });
  /** Unrelated payments by the owner, one second apart. */
  const noise = (count: number, fromMs?: number) => {
    let last;
    for (let i = 0; i < count; i++) {
      last = horizon.land(payment({ from: owner, to: friend, memo: 'lunch', stroops: 1_0000000n }), {
        closedAtMs: fromMs === undefined ? horizon.chain.closedAtMs + 1_000 : fromMs + i * 1_000,
      });
    }
    return last!;
  };
  return { db, horizon, project, time, prepare, reconcile, deposit, noise };
}

const released = (w: ReturnType<typeof world>) => w.db.attempts().length;

describe('a valid deposit that was never posted', () => {
  it('finds a deposit beside a payment whose result holds more than this library knows', async () => {
    const w = world();
    const paid = w.deposit(XLM(6));
    const newer = w.noise(1);
    // Code 0, so it went through, and one operation's result of an unknown kind.
    const result_xdr = Buffer.from('0000000000000064' + '00000000' + '0000000100000000' + '00000063' + '00000000', 'hex').toString('base64');
    expect(() => xdr.TransactionResult.fromXDR(result_xdr, 'base64')).toThrow();
    w.horizon.chain.rewrite = (record) => (record.hash === newer.hash ? { ...record, result_xdr } : record);
    await w.reconcile();
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);
  });

  it('takes a row that went through while its own result says that it failed for no answer', async () => {
    const w = world();
    const paid = w.deposit(XLM(6));
    const result_xdr = paymentResultXdr('underfunded');
    w.horizon.chain.rewrite = (record) => (record.hash === paid.hash ? { ...record, result_xdr } : record);
    await expect(w.reconcile()).rejects.toThrow(HorizonUnavailableError);
    expect(w.db.deposits()).toEqual([]);
    w.horizon.chain.rewrite = null;
    await w.reconcile();
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);
  });

  it('is recorded once and the answer is nothing_due with recorded = 1; replaying changes nothing', async () => {
    const w = world();
    const paid = w.deposit(XLM(6), T0 - 10 * MINUTE);
    const answer = await w.prepare();
    expect([answer.status, answer.body.error, answer.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(Object.keys(answer.body)).not.toContain('xdr');
    expect(w.db.deposits().map((d) => [d.eventId, d.txHash, d.source, d.amountAtomic, d.ledger]))
      .toEqual([[w.project.eventId, paid.hash, owner, XLM(6), paid.ledger]]);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
    expect(released(w)).toBe(0);

    for (const key of ['window-B-key', 'window-C-key']) {
      const replay = await w.prepare(key);
      expect([replay.status, replay.body.error, replay.body.recorded]).toEqual([409, 'nothing_due', 0]);
    }
    expect((await w.reconcile()).recorded).toBe(0);
    expect(w.db.deposits().length).toBe(1);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
  });

  it('that covers only part of the amount gives funding_changed with recorded = 1 and the new amount due', async () => {
    const w = world();
    w.deposit(XLM(2), T0 - 10 * MINUTE);
    const answer = await w.prepare();
    expect([answer.status, answer.body.error, answer.body.recorded]).toEqual([409, 'funding_changed', 1]);
    expect(answer.body.funding).toMatchObject({ fundedAtomic: '20000000', shortfallAtomic: '40000000' });
    expect(Object.keys(answer.body)).not.toContain('xdr');
    expect(released(w)).toBe(0);
    // The window that now expects the 4 XLM still due is given exactly that payment.
    const next = await w.prepare('window-B-key', XLM(4));
    expect([next.status, (next.body.deposit as { amountAtomic: string }).amountAtomic]).toEqual([200, '40000000']);
    expect(w.db.deposits().length).toBe(1);
  });

  it('counts only what the deposit rules accept: the owner\'s single native payment to the distribution account under the memo', async () => {
    const w = world();
    const at = (minutes: number) => ({ closedAtMs: T0 - minutes * MINUTE });
    w.horizon.land(payment({ from: owner, to: friend, memo: w.project.memo, signer: ownerKeys }), at(30)); // wrong destination
    w.horizon.land(payment({ from: owner, to: distribution.publicKey(), memo: 'NG-SOMEONEELSE', signer: ownerKeys }), at(29)); // wrong memo
    w.horizon.land(payment({ from: owner, to: distribution.publicKey(), signer: ownerKeys }), at(28)); // no memo
    const two = new TransactionBuilder(new Account(owner, '77'), { fee: '200', networkPassphrase: NETWORK, timebounds: { minTime: 0, maxTime: 0 } })
      .addOperation(Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '3' }))
      .addOperation(Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '3' }))
      .addMemo(Memo.text(w.project.memo)).build();
    w.horizon.land(two, at(27)); // two operations
    w.horizon.land(payment({ from: friend, to: owner, memo: w.project.memo }), at(26)); // a payment to the owner, from someone else
    const good = w.deposit(XLM(1), T0 - 25 * MINUTE);
    const outcome = await w.reconcile();
    expect(outcome).toMatchObject({ state: 'complete', recorded: 1 });
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([good.hash]);
  });

  it('recorded by another request at the same moment is not counted twice', async () => {
    const w = world();
    const paid = w.deposit(XLM(6), T0 - 10 * MINUTE);
    const client = w.db.client as unknown as { $transaction: (work: (tx: unknown) => Promise<unknown>) => Promise<unknown> };
    const transaction = client.$transaction;
    // The other request's recording commits first; ours then hits the unique hash.
    client.$transaction = async (work) => {
      client.$transaction = transaction;
      await transaction(work);
      throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    };
    expect(await w.reconcile()).toMatchObject({ state: 'complete', recorded: 0 });
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
  });
});

describe('the first look at a project (no cursor yet)', () => {
  it('reads newest first back to the project\'s creation minus 10 minutes and stores the newest record as the cursor', async () => {
    const w = world();
    w.noise(3, T0 - 120 * MINUTE); // long before the project existed
    const edge = w.noise(1, T0 - 70 * MINUTE - 1_000); // just older than creation minus 10 minutes
    w.noise(2, T0 - 65 * MINUTE); // inside the margin: still examined
    const paid = w.deposit(XLM(6), T0 - 20 * MINUTE);
    const newest = w.noise(1, T0 - 5 * MINUTE);
    expect(await w.reconcile()).toMatchObject({ state: 'complete', recorded: 1 });
    // One page back to the project's creation, then one page forward from the newest record seen: the present.
    expect(w.horizon.pages()).toEqual([{ order: 'desc', limit: HISTORY_PAGE_LIMIT }, { order: 'asc', cursor: newest.token.toString(), limit: HISTORY_PAGE_LIMIT }]);
    expect(w.db.cursor(w.project.eventId)).toBe(newest.token.toString());
    expect(w.db.raw().cursors[0].ownerWallet).toBe(owner);
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);
    expect(edge.closedAtMs).toBeLessThan(w.project.createdAt.getTime() - 10 * MINUTE);
  });

  it('finds a deposit hidden behind more than one page of later transactions', async () => {
    const w = world();
    const paid = w.deposit(XLM(6), T0 - 50 * MINUTE);
    const later = [];
    for (let i = 0; i < 250; i++) later.push(w.noise(1));
    const answer = await w.prepare();
    expect([answer.status, answer.body.error, answer.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);
    // Two pages back, the second continuing below the last record of the first; then one forward.
    expect(w.horizon.pages()).toEqual([
      { order: 'desc', limit: 200 },
      { order: 'desc', cursor: later[50].token.toString(), limit: 200 },
      { order: 'asc', cursor: later[249].token.toString(), limit: 200 },
    ]);
    expect(w.db.cursor(w.project.eventId)).toBe(later[249].token.toString());
  });

  it('a deposit that lands while the first look is still reading back is found before the history is called complete', async () => {
    const w = world();
    const old = [];
    for (let i = 0; i < 250; i++) old.push(w.noise(1, T0 - 50 * MINUTE + i * 1_000)); // two pages to read back
    // The organizer pays by hand while the second page is being read: after "the present" of the first page.
    let paid: ReturnType<typeof w.deposit> | undefined;
    w.horizon.before.set('accountTransactions', (_address: string, query: { order: string; cursor?: string }) => {
      if (query.order === 'desc' && query.cursor !== undefined && !paid) paid = w.deposit(XLM(6));
    });
    const answer = await w.prepare();
    expect([answer.status, answer.body.error, answer.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(Object.keys(answer.body)).not.toContain('xdr');
    expect(released(w)).toBe(0);
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid!.hash]);
    // Back to the project's creation, then forward from where the look began.
    expect(w.horizon.pages()).toEqual([
      { order: 'desc', limit: 200 },
      { order: 'desc', cursor: old[50].token.toString(), limit: 200 },
      { order: 'asc', cursor: old[249].token.toString(), limit: 200 },
    ]);
    expect(w.db.cursor(w.project.eventId)).toBe(paid!.token.toString());
  });

  it('a first look that uses its whole page budget reading back is not yet complete: the look forward comes with the next request', async () => {
    const w = world(180);
    w.noise(1, T0 - 240 * MINUTE); // older than the project: the look back ends at it, on its tenth page
    const since = [];
    for (let i = 0; i < 9 * HISTORY_PAGE_LIMIT + 195; i++) since.push(w.noise(1, T0 - 170 * MINUTE + i * 1_000));
    const first = await w.prepare();
    expect([first.status, first.body.error]).toEqual([409, 'history_incomplete']);
    expect(w.horizon.pages().length).toBe(HISTORY_PAGE_BUDGET);
    expect(released(w)).toBe(0);
    // The look back is done (nothing left to continue); only the present has not been reached.
    expect([w.db.cursor(w.project.eventId), w.db.backfill(w.project.eventId)]).toEqual([since[since.length - 1].token.toString(), null]);
    w.horizon.forget();
    const second = await w.prepare();
    expect(second.status).toBe(200);
    expect(w.horizon.pages()).toEqual([{ order: 'asc', cursor: since[since.length - 1].token.toString(), limit: 200 }]);
  });

  it('with no history at all reads forward from the paging token of the newest ledger, as Horizon returned it and read before the scan, and stores no position', async () => {
    const w = world();
    // A token that is not "sequence shifted left by 32": it must be taken as returned.
    const token = ((BigInt(w.horizon.chain.ledger) << 32n) | 4096n).toString();
    w.horizon.faults.set('newestLedger', () => ({
      _embedded: { records: [{ sequence: w.horizon.chain.ledger, closed_at: '2036-12-24T11:59:55Z', paging_token: token }] },
    }));
    expect(await w.reconcile()).toMatchObject({ state: 'complete', recorded: 0 });
    expect(w.horizon.pages()).toEqual([{ order: 'desc', limit: 200 }, { order: 'asc', cursor: token, limit: 200 }]);
    expect(w.db.raw().cursors).toEqual([]);
    const order = w.horizon.calls.map((c) => c.method);
    expect(order.indexOf('newestLedger')).toBeGreaterThanOrEqual(0);
    expect(order.indexOf('newestLedger')).toBeLessThan(order.indexOf('accountTransactions'));
  });

  it('an account that does not exist yet has no history: complete, with an empty result', async () => {
    for (const unknownAccountIs404 of [true, false]) { // a real Horizon answers 404; the simulator an empty list
      const w = world();
      w.horizon.chain.accounts.delete(owner);
      w.horizon.chain.unknownAccountIs404 = unknownAccountIs404;
      expect(await w.reconcile()).toMatchObject({ state: 'complete', recorded: 0 });
      expect(w.db.raw().cursors).toEqual([]);
      const answer = await w.prepare();
      expect([answer.status, answer.body.error]).toEqual([422, 'account_not_found']);
      expect(w.db.raw().cursors).toEqual([]);
    }
  });

  it('an empty answer from a lagging instance stores no position: a payment by hand below the newest ledger is found by the next look, and credited once', async () => {
    for (const unknownAccountIs404 of [false, true]) { // the lagging instance answers an empty list, or knows no such account at all
      const w = world();
      const paid = w.deposit(XLM(6), T0 - 10 * MINUTE);
      w.horizon.closeLedger(T0 - 5_000); // the newest ledger, from an instance that is up to date, lies after the payment
      w.horizon.chain.unseen.add(paid.hash); // the history comes from one that lags
      if (unknownAccountIs404) w.horizon.chain.accounts.delete(owner);
      expect(await w.reconcile()).toEqual({ state: 'complete', recorded: 0 }); // the answer is what it was
      expect(w.db.raw().cursors).toEqual([]);

      w.horizon.chain.unseen.clear();
      w.horizon.fund(owner, '94.0000000');
      expect(await w.reconcile()).toEqual({ state: 'complete', recorded: 1 });
      expect(await w.reconcile()).toEqual({ state: 'complete', recorded: 0 });
      expect(w.db.deposits().map((d) => [d.txHash, d.amountAtomic])).toEqual([[paid.hash, XLM(6)]]);
      expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
      expect(w.db.cursor(w.project.eventId)).toBe(paid.token.toString()); // now it stands on a record
    }
  });

  it('also when the look forward then shows something that landed meanwhile: the look back found no record, so no position is stored', async () => {
    const w = world();
    const paid = w.deposit(XLM(6), T0 - 10 * MINUTE);
    w.horizon.closeLedger(T0 - 5_000);
    w.horizon.chain.unseen.add(paid.hash);
    w.horizon.before.set('accountTransactions', (_address: string, query: { order: string }) => {
      if (query.order !== 'asc') return;
      w.horizon.before.delete('accountTransactions');
      w.noise(1); // the page read forward shows this one, and still not the payment below it
    });
    expect(await w.reconcile()).toEqual({ state: 'complete', recorded: 0 });
    expect(w.db.raw().cursors).toEqual([]);
    w.horizon.chain.unseen.clear();
    expect(await w.reconcile()).toEqual({ state: 'complete', recorded: 1 });
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);
  });

  it('the page budget gives history_incomplete, releases nothing, and keeps both where to read forward from and where to go on reading back', async () => {
    const w = world();
    const all = [];
    for (let i = 0; i < HISTORY_PAGE_BUDGET * HISTORY_PAGE_LIMIT + 1; i++) all.push(w.noise(1, T0 - 50 * MINUTE + i * 1_000));
    const answer = await w.prepare();
    expect([answer.status, answer.body.error]).toEqual([409, 'history_incomplete']);
    expect(Object.keys(answer.body)).not.toContain('xdr');
    expect(w.horizon.pages().length).toBe(HISTORY_PAGE_BUDGET);
    expect(released(w)).toBe(0);
    // Forward: from the newest record the scan saw. Backward: from the last record it examined.
    expect(w.db.cursor(w.project.eventId)).toBe(all[all.length - 1].token.toString());
    expect(w.db.backfill(w.project.eventId)).toBe(all[1].token.toString());
  });

  it('a history that ends before reaching back to the project gives history_unreachable and releases nothing', async () => {
    const w = world();
    w.noise(3, T0 - 20 * MINUTE);
    // The server keeps history only from a ledger that closed after the project was created.
    w.horizon.chain.elder = 900;
    w.horizon.chain.elderClosedAtMs = T0 - 30 * MINUTE;
    const answer = await w.prepare();
    expect([answer.status, answer.body.error]).toEqual([409, 'history_unreachable']);
    expect(Object.keys(answer.body)).not.toContain('xdr');
    expect(released(w)).toBe(0);
    expect(w.db.cursor(w.project.eventId)).toBeUndefined();

    // Kept from before the project (minus the margin): reachable.
    w.horizon.chain.elderClosedAtMs = T0 - 70 * MINUTE;
    expect((await w.prepare()).status).toBe(200);
  });
});

describe('a first look that needs more than one request', () => {
  /**
   * A project created three hours ago whose owner has, since then: one deposit paid by hand (never
   * posted) and then `later` unrelated payments. One older payment predates the project.
   */
  function busy(later: number) {
    const w = world(180);
    w.noise(1, T0 - 240 * MINUTE);
    const paid = w.deposit(XLM(6), T0 - 100 * MINUTE);
    const records: Array<ReturnType<typeof w.noise>> = [];
    for (let i = 0; i < later; i++) records.push(w.noise(1, T0 - 99 * MINUTE + i * 1_000));
    // Every history page the server is given, and which records each backward page held.
    const seen = new Map<string, number>();
    const read = w.horizon.reader.accountTransactions;
    w.horizon.reader.accountTransactions = async (address, query) => {
      const listing = (await read(address, query)) as { _embedded: { records: Array<{ hash: string }> } };
      if (query.order === 'desc') for (const record of listing._embedded.records) seen.set(record.hash, (seen.get(record.hash) ?? 0) + 1);
      return listing;
    };
    /** The pages asked since the last call, split by direction. */
    const pages = () => {
      const asked = w.horizon.pages();
      w.horizon.forget();
      return { back: asked.filter((q) => q.order === 'desc'), forward: asked.filter((q) => q.order === 'asc') };
    };
    /** The token of the n-th newest of the later payments (1 = the newest). */
    const nth = (n: number) => records[records.length - n].token.toString();
    return { w, paid, records, seen, pages, nth };
  }

  it('finishes in several requests, each continuing where the last stopped, and finds a deposit at the far end once', async () => {
    const { w, paid, records, seen, pages, nth } = busy(4100); // more than twenty pages lie after the deposit
    const newest = nth(1);

    const first = await w.prepare();
    expect([first.status, first.body.error]).toEqual([409, 'history_incomplete']);
    const one = pages();
    expect([one.back.length, one.forward.length]).toEqual([10, 0]);
    expect(one.back[0]).toEqual({ order: 'desc', limit: 200 });
    expect(one.back.slice(1).map((q) => q.cursor)).toEqual([200, 400, 600, 800, 1000, 1200, 1400, 1600, 1800].map(nth));
    expect([w.db.cursor(w.project.eventId), w.db.backfill(w.project.eventId)]).toEqual([newest, nth(2000)]);

    const second = await w.prepare();
    expect([second.status, second.body.error]).toEqual([409, 'history_incomplete']);
    const two = pages();
    // It goes on below the last record of the first request, and looks forward once for what is new.
    expect(two.back.map((q) => q.cursor)).toEqual([2000, 2200, 2400, 2600, 2800, 3000, 3200, 3400, 3600].map(nth));
    expect(two.forward).toEqual([{ order: 'asc', cursor: newest, limit: 200 }]);
    expect(w.db.backfill(w.project.eventId)).toBe(nth(3800));
    expect([released(w), w.db.deposits().length]).toEqual([0, 0]);

    const third = await w.prepare();
    expect([third.status, third.body.error, third.body.recorded]).toEqual([409, 'nothing_due', 1]);
    const three = pages();
    expect(three.back.map((q) => q.cursor)).toEqual([3800, 4000].map(nth));
    expect(three.forward).toEqual([{ order: 'asc', cursor: newest, limit: 200 }]);
    expect(w.db.backfill(w.project.eventId)).toBeNull();
    expect(w.db.cursor(w.project.eventId)).toBe(newest);

    // No page of the backward read was asked twice, no request read more than ten pages, and every
    // record since the project began was handed over exactly once.
    const back = [...one.back, ...two.back, ...three.back].map((q) => q.cursor ?? 'top');
    expect(new Set(back).size).toBe(back.length);
    expect([one, two, three].map((p) => p.back.length + p.forward.length)).toEqual([10, 10, 3]);
    expect([...records, paid].every((record) => seen.get(record.hash) === 1)).toBe(true);
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));

    // From now on only what is new is read.
    const later = await w.prepare();
    expect([later.status, later.body.error, later.body.recorded]).toEqual([409, 'nothing_due', 0]);
    expect(pages()).toEqual({ back: [], forward: [{ order: 'asc', cursor: newest, limit: 200 }] });
    expect(w.db.deposits().length).toBe(1);
  });

  it('a forward look while the backfill is still open reads forward as usual and still answers history_incomplete', async () => {
    const { w, paid, pages, nth } = busy(4100);
    expect((await w.prepare()).body.error).toBe('history_incomplete');
    pages();
    // The owner pays again by hand while the old history is still being read.
    const fresh = w.deposit(XLM(1));
    const answer = await w.prepare();
    expect([answer.status, answer.body.error]).toEqual([409, 'history_incomplete']);
    expect(Object.keys(answer.body)).not.toContain('xdr');
    expect(pages().forward).toEqual([{ order: 'asc', cursor: nth(1), limit: 200 }]);
    // What the forward look found is credited at once; nothing is released until the backfill is done.
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([fresh.hash]);
    expect(w.db.cursor(w.project.eventId)).toBe(fresh.token.toString());
    expect(w.db.backfill(w.project.eventId)).toBe(nth(3800));
    expect(released(w)).toBe(0);

    const done = await w.prepare(); // the far-end deposit is found now; 7 XLM paid for a 6 XLM project
    expect([done.status, done.body.error, done.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(w.db.deposits().map((d) => d.txHash).sort()).toEqual([fresh.hash, paid.hash].sort());
    expect(w.db.backfill(w.project.eventId)).toBeNull();
  });

  it('answers history_unreachable when the server no longer holds the part still to be read back, and keeps its place', async () => {
    const { w, nth } = busy(2100);
    expect((await w.prepare()).body.error).toBe('history_incomplete');
    const place = [w.db.cursor(w.project.eventId), w.db.backfill(w.project.eventId)];
    expect(place).toEqual([nth(1), nth(2000)]);
    const pageOf = w.horizon.reader.accountTransactions;
    w.horizon.reader.accountTransactions = async (address, query) => (query.order === 'desc' ? 'gone' : pageOf(address, query));
    const answer = await w.prepare();
    expect([answer.status, answer.body.error]).toEqual([409, 'history_unreachable']);
    expect([w.db.cursor(w.project.eventId), w.db.backfill(w.project.eventId)]).toEqual(place);
    expect(released(w)).toBe(0);

    // A listing that simply ends short of the project, on a server whose history begins after it: the same.
    w.horizon.reader.accountTransactions = async (address, query) => (query.order === 'desc' ? { _embedded: { records: [] } } : pageOf(address, query));
    w.horizon.chain.elder = 900;
    w.horizon.chain.elderClosedAtMs = T0 - 120 * MINUTE; // after the project was created
    const short = await w.prepare();
    expect([short.status, short.body.error]).toEqual([409, 'history_unreachable']);
    expect([w.db.cursor(w.project.eventId), w.db.backfill(w.project.eventId)]).toEqual(place);
  });

  it('a later request shares its ten pages between both directions, and what is left to read forward goes on next time', async () => {
    const { w, paid, pages } = busy(3700);
    expect((await w.prepare()).body.error).toBe('history_incomplete');
    pages();
    const fresh = [];
    for (let i = 0; i < 450; i++) fresh.push(w.noise(1)); // three pages of new payments meanwhile
    const second = await w.prepare();
    expect([second.status, second.body.error]).toEqual([409, 'history_incomplete']);
    const two = pages();
    // Nine pages finish the look back (and find the deposit); the one page left reads forward and is full.
    expect([two.back.length, two.forward.length]).toEqual([9, 1]);
    expect(w.db.backfill(w.project.eventId)).toBeNull();
    expect(w.db.cursor(w.project.eventId)).toBe(fresh[199].token.toString());
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);
    expect(released(w)).toBe(0);

    const third = await w.prepare();
    expect([third.status, third.body.error, third.body.recorded]).toEqual([409, 'nothing_due', 0]);
    expect(pages()).toEqual({
      back: [],
      forward: [
        { order: 'asc', cursor: fresh[199].token.toString(), limit: 200 },
        { order: 'asc', cursor: fresh[399].token.toString(), limit: 200 },
      ],
    });
    expect(w.db.cursor(w.project.eventId)).toBe(fresh[449].token.toString());
  });
});

describe("a history that is not there, for an account this very request was told exists", () => {
  /** Horizon answers the request's first account read, and from then on knows neither the account nor its history. */
  const forgets = (w: ReturnType<typeof world>, order?: 'asc') => {
    let reads = 0;
    w.horizon.before.set('account', () => {
      reads += 1;
      if (reads > 1) w.horizon.faults.set('account', () => null);
    });
    const listing = w.horizon.reader.accountTransactions;
    w.horizon.reader.accountTransactions = async (address, query) => {
      const page = await listing(address, query);
      return order === undefined || query.order === order ? 'not_found' : page;
    };
  };

  it('is a contradiction and not an empty history: 502 horizon_unavailable, nothing released and nothing stored, on every look and at whichever read it comes', async () => {
    const looks: Array<[string, (w: ReturnType<typeof world>) => Promise<unknown> | void, 'asc' | undefined]> = [
      ['the first look, reading back', () => undefined, undefined],
      ['the first look, reading forward', (w) => void w.noise(1, T0 - 30 * MINUTE), 'asc'],
      ['a later look', (w) => { w.noise(1, T0 - 30 * MINUTE); return w.reconcile(); }, undefined],
    ];
    for (const [name, before, order] of looks) {
      const w = world();
      await before(w);
      const stored = structuredClone(w.db.raw().cursors);
      const paid = w.deposit(XLM(6)); // what the answers hide
      w.horizon.chain.unseen.add(paid.hash);
      w.horizon.forget();
      forgets(w, order);
      const answer = await w.prepare();
      expect([name, answer.status, answer.body.error]).toEqual([name, 502, 'horizon_unavailable']);
      expect(Object.keys(answer.body)).not.toContain('xdr');
      expect([name, released(w), w.db.raw().cursors]).toEqual([name, 0, stored]);
      expect([name, w.horizon.asked('account')]).toEqual([name, 2]); // the two reads it always made, and none more
      expect(w.db.deposits().map((d) => d.txHash)).not.toContain(paid.hash);
    }
  });
});

describe('an empty page never advances a stored position', () => {
  it('on a later look: the position stays on the last record read, however far the ledgers have moved on, and what the page did not show is found next time', async () => {
    const w = world();
    const last = w.noise(3, T0 - 30 * MINUTE);
    await w.reconcile();
    const paid = w.deposit(XLM(6), T0 - 10 * MINUTE);
    w.horizon.closeLedger(T0 - 5_000);
    w.horizon.chain.unseen.add(paid.hash);
    expect(await w.reconcile()).toEqual({ state: 'complete', recorded: 0 });
    expect([w.db.cursor(w.project.eventId), w.db.backfill(w.project.eventId)]).toEqual([last.token.toString(), null]);
    w.horizon.chain.unseen.clear();
    expect(await w.reconcile()).toEqual({ state: 'complete', recorded: 1 });
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);
  });

  it('on a later look that also goes on with an unfinished first look: only the place to read back from moves', async () => {
    const w = world(180);
    const last = w.noise(2_100, T0 - 170 * MINUTE);
    expect((await w.reconcile()).state).toBe('incomplete');
    const back = w.db.backfill(w.project.eventId);
    const paid = w.deposit(XLM(6), T0 - 10 * MINUTE);
    w.horizon.closeLedger(T0 - 5_000);
    w.horizon.chain.unseen.add(paid.hash);
    expect((await w.reconcile()).recorded).toBe(0);
    expect(w.db.cursor(w.project.eventId)).toBe(last.token.toString());
    expect(w.db.backfill(w.project.eventId)).not.toBe(back);
    w.horizon.chain.unseen.clear();
    expect((await w.reconcile()).recorded).toBe(1);
  });
});

describe('a later look (a cursor is stored)', () => {
  /** A project whose first look is done: the cursor stands at the newest of three old payments. */
  async function looked() {
    const w = world();
    const last = w.noise(3, T0 - 30 * MINUTE);
    expect(await w.reconcile()).toMatchObject({ state: 'complete', recorded: 0 });
    expect(w.db.cursor(w.project.eventId)).toBe(last.token.toString());
    w.horizon.forget();
    return { w, cursor: last.token.toString(), cursorLedger: last.ledger };
  }

  it('reads only what is new: one page, forward from the cursor', async () => {
    const { w, cursor } = await looked();
    w.noise(2);
    const paid = w.deposit(XLM(6));
    const newest = w.noise(1);
    const answer = await w.prepare();
    expect([answer.status, answer.body.error, answer.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(w.horizon.pages()).toEqual([{ order: 'asc', cursor, limit: HISTORY_PAGE_LIMIT }]);
    expect(w.horizon.asked('newestLedger')).toBe(0);
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);
    expect(w.db.cursor(w.project.eventId)).toBe(newest.token.toString());

    // Nothing new since: one empty page, and the cursor stays.
    w.horizon.forget();
    expect(await w.reconcile()).toMatchObject({ state: 'complete', recorded: 0 });
    expect(w.horizon.pages()).toEqual([{ order: 'asc', cursor: newest.token.toString(), limit: HISTORY_PAGE_LIMIT }]);
    expect(w.db.cursor(w.project.eventId)).toBe(newest.token.toString());
  });

  it('finds a deposit that lies more than one page ahead', async () => {
    const { w, cursor } = await looked();
    const later = [];
    for (let i = 0; i < 250; i++) later.push(w.noise(1));
    const paid = w.deposit(XLM(6));
    expect(await w.reconcile()).toMatchObject({ state: 'complete', recorded: 1 });
    expect(w.horizon.pages()).toEqual([
      { order: 'asc', cursor, limit: 200 },
      { order: 'asc', cursor: later[199].token.toString(), limit: 200 },
    ]);
    expect(w.db.cursor(w.project.eventId)).toBe(paid.token.toString());
  });

  it('the page budget gives history_incomplete, releases nothing, and the next request continues where it stopped', async () => {
    const { w } = await looked();
    const later = [];
    for (let i = 0; i < HISTORY_PAGE_BUDGET * HISTORY_PAGE_LIMIT + 1; i++) later.push(w.noise(1));
    const paid = w.deposit(XLM(6));
    const answer = await w.prepare();
    expect([answer.status, answer.body.error]).toEqual([409, 'history_incomplete']);
    expect(Object.keys(answer.body)).not.toContain('xdr');
    expect(w.horizon.pages().length).toBe(HISTORY_PAGE_BUDGET);
    expect(released(w)).toBe(0);
    expect(w.db.deposits().length).toBe(0);
    const stopped = later[HISTORY_PAGE_BUDGET * HISTORY_PAGE_LIMIT - 1].token.toString();
    expect(w.db.cursor(w.project.eventId)).toBe(stopped);

    w.horizon.forget();
    const next = await w.prepare();
    expect([next.status, next.body.error, next.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(w.horizon.pages()).toEqual([{ order: 'asc', cursor: stopped, limit: 200 }]);
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);
  });

  it('an unreachable history gives history_unreachable and releases nothing', async () => {
    // The server's oldest ledger is later than the cursor's: what lies between was never read.
    const trimmed = await looked();
    trimmed.w.horizon.chain.elder = trimmed.cursorLedger + 1;
    const paid = trimmed.w.deposit(XLM(6));
    const answer = await trimmed.w.prepare();
    expect([answer.status, answer.body.error]).toEqual([409, 'history_unreachable']);
    expect(Object.keys(answer.body)).not.toContain('xdr');
    expect(released(trimmed.w)).toBe(0);
    expect(trimmed.w.db.cursor(trimmed.w.project.eventId)).toBe(trimmed.cursor); // not moved past the gap
    // What it did see is still credited; only the release is refused.
    expect(trimmed.w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash]);

    // The cursor's own ledger still held: reachable.
    const kept = await looked();
    kept.w.horizon.chain.elder = kept.cursorLedger;
    expect((await kept.w.prepare()).status).toBe(200);
  });

  it('Horizon answering 410 for the history read gives history_unreachable, on the first look too', async () => {
    const later = await looked();
    later.w.horizon.faults.set('accountTransactions', () => 'gone');
    const answer = await later.w.prepare();
    expect([answer.status, answer.body.error]).toEqual([409, 'history_unreachable']);
    expect(released(later.w)).toBe(0);
    expect(later.w.db.cursor(later.w.project.eventId)).toBe(later.cursor);

    const first = world();
    first.horizon.faults.set('accountTransactions', () => 'gone');
    const refused = await first.prepare();
    expect([refused.status, refused.body.error]).toEqual([409, 'history_unreachable']);
    expect(released(first)).toBe(0);
    expect(first.db.cursor(first.project.eventId)).toBeUndefined();
  });

  it('Horizon answering 404 for the history of an account that exists gives history_unreachable', async () => {
    const { w, cursor } = await looked();
    w.horizon.faults.set('accountTransactions', () => 'not_found');
    const answer = await w.prepare();
    expect([answer.status, answer.body.error]).toEqual([409, 'history_unreachable']);
    expect(released(w)).toBe(0);
    expect(w.db.cursor(w.project.eventId)).toBe(cursor);
  });

  it('a 404 for the history of an account that exists is unreachable on the first look too, at whichever read it comes', async () => {
    // The first page of the first look.
    const first = world();
    first.horizon.faults.set('accountTransactions', () => 'not_found');
    const refused = await first.prepare();
    expect([refused.status, refused.body.error]).toEqual([409, 'history_unreachable']);
    expect([released(first), first.db.cursor(first.project.eventId)]).toEqual([0, undefined]);

    // The look forward that follows a first look.
    const forward = world();
    forward.noise(3, T0 - 30 * MINUTE);
    const page = forward.horizon.reader.accountTransactions;
    forward.horizon.reader.accountTransactions = async (address, query) => (query.order === 'asc' ? 'not_found' : page(address, query));
    const afterBack = await forward.prepare();
    expect([afterBack.status, afterBack.body.error]).toEqual([409, 'history_unreachable']);
    expect([released(forward), forward.db.cursor(forward.project.eventId)]).toEqual([0, undefined]);

    // An unfinished look back, going on.
    const going = world(180);
    going.noise(2100, T0 - 170 * MINUTE);
    expect((await going.prepare()).body.error).toBe('history_incomplete');
    const place = [going.db.cursor(going.project.eventId), going.db.backfill(going.project.eventId)];
    const listing = going.horizon.reader.accountTransactions;
    going.horizon.reader.accountTransactions = async (address, query) => (query.order === 'desc' ? 'not_found' : listing(address, query));
    const stopped = await going.prepare();
    expect([stopped.status, stopped.body.error]).toEqual([409, 'history_unreachable']);
    expect([released(going), going.db.cursor(going.project.eventId), going.db.backfill(going.project.eventId)]).toEqual([0, ...place]);
  });

  it('a server whose newest ledger is older than the cursor proves nothing: 502, nothing released', async () => {
    const { w, cursor, cursorLedger } = await looked();
    w.horizon.chain.rootLatest = cursorLedger - 1; // a lagging server, or a network that was reset
    const answer = await w.prepare();
    expect([answer.status, answer.body.error]).toEqual([502, 'horizon_unavailable']);
    expect(released(w)).toBe(0);
    expect(w.db.cursor(w.project.eventId)).toBe(cursor);
  });

  it('two looks storing the cursor at the same moment both succeed', async () => {
    const { w } = await looked();
    const newest = w.noise(1);
    // The other look's row appears between this one's read and its write.
    w.db.hooks.failCursorUpsert = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    expect(await w.reconcile()).toMatchObject({ state: 'complete', recorded: 0 });
    expect(w.db.cursor(w.project.eventId)).toBe(newest.token.toString());
    // Any other database error is not swallowed.
    w.noise(1);
    w.db.hooks.failCursorUpsert = new Error('connection lost');
    await expect(w.reconcile()).rejects.toThrow('connection lost');
    expect(w.db.cursor(w.project.eventId)).toBe(newest.token.toString());
  });

  it('a cursor stored for another wallet is not trusted: the history is read from the start again', async () => {
    const { w } = await looked();
    w.db.raw().cursors[0].ownerWallet = friend;
    const paid = w.deposit(XLM(6));
    expect(await w.reconcile()).toMatchObject({ state: 'complete', recorded: 1 });
    expect(w.horizon.pages()).toEqual([{ order: 'desc', limit: 200 }, { order: 'asc', cursor: paid.token.toString(), limit: 200 }]);
    expect(w.db.raw().cursors.map((c) => [c.ownerWallet, c.cursor])).toEqual([[owner, paid.token.toString()]]);
  });
});

describe('an answer that proves nothing', () => {
  it('a timeout on any read of the reconciliation releases nothing', async () => {
    for (const method of ['accountTransactions', 'root', 'newestLedger'] as const) {
      const w = world();
      if (method === 'root') {
        w.noise(1, T0 - 30 * MINUTE);
        await w.reconcile(); // the root answer is read on a later look
      }
      w.horizon.faults.set(method, timeout);
      const answer = await w.prepare();
      expect([method, answer.status, answer.body.error]).toEqual([method, 502, 'horizon_unavailable']);
      expect(Object.keys(answer.body)).not.toContain('xdr');
      expect(released(w)).toBe(0);
    }
  });

  it('a malformed history page releases nothing and records nothing from it', async () => {
    const good = (w: ReturnType<typeof world>) => w.horizon.land(payment({ from: owner, to: distribution.publicKey(), memo: w.project.memo, signer: ownerKeys }), { closedAtMs: T0 - 10 * MINUTE });
    const json = (tx: ReturnType<typeof good>, change: Record<string, unknown>) => ({
      id: tx.hash, paging_token: tx.token.toString(), successful: true, hash: tx.hash, ledger: tx.ledger,
      created_at: new Date(tx.closedAtMs).toISOString(), envelope_xdr: tx.envelope, ...change,
    });
    const pages: Array<(tx: ReturnType<typeof good>) => unknown> = [
      () => ({}),
      () => ({ _embedded: { records: 'none' } }),
      (tx) => ({ _embedded: { records: [json(tx, { paging_token: undefined })] } }),
      (tx) => ({ _embedded: { records: [json(tx, { paging_token: 'next' })] } }),
      (tx) => ({ _embedded: { records: [json(tx, { created_at: 'yesterday' })] } }),
      (tx) => ({ _embedded: { records: [json(tx, { ledger: '12' })] } }),
      (tx) => ({ _embedded: { records: [json(tx, { hash: 'e'.repeat(64) })] } }), // an envelope that is not that transaction
      (tx) => ({ _embedded: { records: [json(tx, { envelope_xdr: 'not an envelope' })] } }),
      (tx) => ({ _embedded: { records: [json(tx, {}), json(tx, {})] } }), // not in order
      (tx) => ({ _embedded: { records: Array.from({ length: 201 }, () => json(tx, {})) } }), // more than was asked for
    ];
    for (const [index, page] of pages.entries()) {
      const w = world();
      const tx = good(w);
      w.horizon.faults.set('accountTransactions', () => page(tx));
      const answer = await w.prepare();
      expect([index, answer.status, answer.body.error]).toEqual([index, 502, 'horizon_unavailable']);
      expect(released(w)).toBe(0);
      expect(w.db.cursor(w.project.eventId)).toBeUndefined();
    }
  });

  it('a later page that does not continue after the cursor releases nothing', async () => {
    const w = world();
    const old = w.noise(2, T0 - 30 * MINUTE);
    await w.reconcile();
    const cursor = w.db.cursor(w.project.eventId);
    // Horizon hands back the record the cursor already stands on.
    w.horizon.faults.set('accountTransactions', () => ({
      _embedded: { records: [{ id: old.hash, paging_token: old.token.toString(), successful: true, hash: old.hash, ledger: old.ledger,
        created_at: new Date(old.closedAtMs).toISOString(), envelope_xdr: old.envelope }] },
    }));
    const answer = await w.prepare();
    expect([answer.status, answer.body.error]).toEqual([502, 'horizon_unavailable']);
    expect(w.db.cursor(w.project.eventId)).toBe(cursor);
  });
});

describe('the Horizon reader used when none is substituted', () => {
  const address = Keypair.random().publicKey();
  const respond = (status: number, body: unknown = {}) => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status }));
    vi.stubGlobal('fetch', fetcher);
    return fetcher;
  };

  it('asks the documented history endpoint and tells 404 and 410 apart from an answer that proves nothing', async () => {
    const listing = { _embedded: { records: [] } };
    const fetcher = respond(200, listing);
    expect(await horizonReader.accountTransactions(address, { order: 'asc', cursor: '4294971392', limit: 200 })).toEqual(listing);
    expect(await horizonReader.accountTransactions(address, { order: 'desc', limit: 200 })).toEqual(listing);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      'http://127.0.0.1:9/accounts/' + address + '/transactions?order=asc&limit=200&cursor=4294971392',
      'http://127.0.0.1:9/accounts/' + address + '/transactions?order=desc&limit=200',
    ]);

    respond(404, { type: 'https://stellar.org/horizon-errors/not_found', status: 404 });
    expect(await horizonReader.accountTransactions(address, { order: 'asc', limit: 200 })).toBe('not_found');
    respond(410, { type: 'https://stellar.org/horizon-errors/before_history', title: 'Data Requested Is Before Recorded History', status: 410 });
    expect(await horizonReader.accountTransactions(address, { order: 'desc', cursor: '4294971392', limit: 200 })).toBe('gone');

    for (const status of [429, 500, 503, 504]) {
      respond(status, { status });
      await expect(horizonReader.accountTransactions(address, { order: 'asc', limit: 200 })).rejects.toBeInstanceOf(HorizonUnavailableError);
    }
    respond(200, '<html>gateway</html>');
    await expect(horizonReader.accountTransactions(address, { order: 'asc', limit: 200 })).rejects.toBeInstanceOf(HorizonUnavailableError);
    respond(200, 'null');
    await expect(horizonReader.accountTransactions(address, { order: 'asc', limit: 200 })).rejects.toBeInstanceOf(HorizonUnavailableError);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('timed out', 'TimeoutError'); }));
    await expect(horizonReader.accountTransactions(address, { order: 'asc', limit: 200 })).rejects.toBeInstanceOf(HorizonUnavailableError);
  });

  it('asks the other documented endpoints, and only a 404 on a transaction or an account means absent', async () => {
    const hash = 'a'.repeat(64);
    const fetcher = respond(200, { ok: true });
    await horizonReader.transaction(hash);
    await horizonReader.account(address);
    await horizonReader.newestLedger();
    await horizonReader.oldestLedger();
    await horizonReader.root();
    await horizonReader.feeStats();
    expect(fetcher.mock.calls.map(([url]) => String(url).replace('http://127.0.0.1:9', ''))).toEqual([
      '/transactions/' + hash,
      '/accounts/' + address,
      '/ledgers?order=desc&limit=1',
      '/ledgers?order=asc&limit=1',
      '/',
      '/fee_stats',
    ]);
    respond(404);
    expect(await horizonReader.transaction(hash)).toBeNull();
    expect(await horizonReader.account(address)).toBeNull();
    // No ledger, root or fee answer is no answer at all.
    await expect(horizonReader.newestLedger()).rejects.toBeInstanceOf(HorizonUnavailableError);
    await expect(horizonReader.oldestLedger()).rejects.toBeInstanceOf(HorizonUnavailableError);
    await expect(horizonReader.root()).rejects.toBeInstanceOf(HorizonUnavailableError);
    await expect(horizonReader.feeStats()).rejects.toBeInstanceOf(HorizonUnavailableError);
    respond(500);
    await expect(horizonReader.transaction(hash)).rejects.toBeInstanceOf(HorizonUnavailableError);
    await expect(horizonReader.account(address)).rejects.toBeInstanceOf(HorizonUnavailableError);
  });
});
