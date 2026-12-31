import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, TransactionBuilder, type Operation, type Transaction } from '@stellar/stellar-sdk';
import { invalidateFloat } from '../lib/funding.js';
import { prepareDeposit } from '../lib/deposit-attempt.js';
import { NETWORK, T0, XLM, fakeHorizon, memoryDb, payment, paymentResultXdr, sha256, timeout } from './helpers/deposit-attempt-sim.js';

// The deposit reservation (contract section 4): a project's one payment is stored before it is
// released, settled from ledger evidence only, and released again only to the window that prepared it.
// The real library, verification and funding summary run against an in-memory database and a
// substituted Horizon reader. No network, no wallet, no persisted fixture.

const ownerKeys = Keypair.random();
const owner = ownerKeys.publicKey();
const distribution = Keypair.random();
const VALID_FOR_MS = 120_000;

interface Prepared {
  attempt: { id: string; route: string; state: string; txHash: string; amountAtomic: string; validUntil: string };
  xdr: string;
  networkPassphrase: string;
  horizonUrl: string;
  deposit: { destination: string; memo: string; memoType: string; amountAtomic: string; networkFeeAtomic: string };
  funding: { eventId: string; shortfallAtomic: string; fundedAtomic: string };
}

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

/** One project of 2 x 3 XLM owned by a wallet holding 100 XLM, on a ledger whose newest close is 5 s old. */
function world() {
  const db = memoryDb();
  const horizon = fakeHorizon(db);
  const project = db.seedProject({ ownerWallet: owner });
  horizon.fund(owner, '100.0000000');
  // The float on the funding summary is the one Horizon read outside the reader; it has no network here.
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (db.inTransaction()) horizon.readsInsideTransaction.push('fetch ' + url);
    throw new Error('no network in unit tests');
  }));
  const time = { now: T0 };
  const prepare = (key: string, expectedDueAtomic = XLM(6), target = project) =>
    prepareDeposit(
      {
        project: { id: target.projectId, ownerWallet: owner, createdAt: target.createdAt },
        eventId: target.eventId,
        distributionAddress: distribution.publicKey(),
        idempotencyKey: key,
        expectedDueAtomic,
      },
      // The 15-second look interval is switched off here; deposit-request-budget.test.ts is about it.
      { db: db.client, horizon: horizon.reader, clock: () => time.now, lookIntervalMs: 0 }
    );
  /** The first window prepares, and the transaction it was given. */
  const first = async (key = 'window-A-key') => {
    const answer = await prepare(key);
    expect(answer.status).toBe(200);
    const body = answer.body as unknown as Prepared;
    return { body, tx: TransactionBuilder.fromXDR(body.xdr, NETWORK) as Transaction };
  };
  /** The wallet signs it and the network applies it. */
  const pay = (tx: Transaction, outcome: { successful?: boolean; resultXdr?: string; closedAtMs?: number } = {}) => {
    tx.sign(ownerKeys);
    return horizon.land(tx, outcome);
  };
  return { db, horizon, project, time, prepare, first, pay };
}

const withoutTransaction = (body: Record<string, unknown>) => {
  expect(Object.keys(body)).not.toContain('xdr');
  expect(JSON.stringify(body)).not.toMatch(/AAAA[A-Za-z0-9+/=]{40,}/); // no transaction envelope anywhere in it
};

const ISO_UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;
const STROOPS = /^(0|[1-9]\d*)$/;
const HASH = /^[0-9a-f]{64}$/;

/** Every time, amount and hash anywhere in an answer is written the one way the contract states. Returns how many it checked. */
function checkFormats(value: unknown, key = ''): number {
  if (Array.isArray(value)) return value.reduce((sum: number, item) => sum + checkFormats(item, key), 0);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).reduce((sum, [name, inner]) => sum + checkFormats(inner, name), 0);
  }
  if (key.endsWith('Atomic')) expect([key, typeof value, STROOPS.test(String(value))]).toEqual([key, 'string', true]);
  else if (key === 'validUntil' || key === 'createdAt') {
    expect([key, typeof value, ISO_UTC.test(String(value)), new Date(String(value)).toISOString()]).toEqual([key, 'string', true, value]);
  } else if (key === 'txHash') expect([key, typeof value, HASH.test(String(value))]).toEqual([key, 'string', true]);
  else return 0;
  return 1;
}

describe('prepare stores the reservation before the transaction is returned', () => {
  it('returns one native payment of the amount due to the distribution account, and the reservation holds exactly it', async () => {
    const w = world();
    const answer = await w.prepare('window-A-key');
    expect(answer.status).toBe(200);
    const body = answer.body as unknown as Prepared;

    const tx = TransactionBuilder.fromXDR(body.xdr, NETWORK) as Transaction;
    expect(tx.operations.length).toBe(1);
    const op = tx.operations[0] as Operation.Payment;
    expect([op.type, op.asset.isNative(), op.amount, op.destination, op.source]).toEqual(['payment', true, '6.0000000', distribution.publicKey(), undefined]);
    expect([tx.source, tx.sequence]).toEqual([owner, '4294967297']); // the account's sequence + 1
    expect([tx.memo.type, tx.memo.value?.toString()]).toEqual(['text', w.project.memo]);
    expect([tx.timeBounds?.minTime, tx.timeBounds?.maxTime]).toEqual(['0', String(T0 / 1000 + 120)]);
    expect([tx.fee, tx.signatures.length]).toEqual(['100', 0]);
    expect(tx.hash().toString('hex')).toBe(body.attempt.txHash);

    const [row] = w.db.attempts();
    expect(w.db.attempts().length).toBe(1);
    expect(row).toMatchObject({
      eventId: w.project.eventId, ownerWallet: owner, network: NETWORK, route: 'XLM', state: 'PREPARED',
      keyHash: sha256('window-A-key'), txHash: body.attempt.txHash, unsignedXdr: body.xdr,
      sequence: 4294967297n, amountAtomic: XLM(6), feeAtomic: 100n, validUntil: new Date(T0 + VALID_FOR_MS),
    });
    expect(Object.values(row)).not.toContain('window-A-key'); // only the key's SHA-256 is kept

    expect(body).toEqual({
      attempt: { id: row.id, kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', txHash: row.txHash, amountAtomic: '60000000', validUntil: new Date(T0 + VALID_FOR_MS).toISOString() },
      xdr: row.unsignedXdr,
      networkPassphrase: NETWORK,
      horizonUrl: 'http://127.0.0.1:9',
      deposit: { destination: distribution.publicKey(), memo: w.project.memo, memoType: 'text', amountAtomic: '60000000', networkFeeAtomic: '100' },
      funding: expect.objectContaining({ eventId: w.project.eventId, shortfallAtomic: '60000000', fundedAtomic: '0' }),
      serverTime: new Date(T0).toISOString(),
    });
  });

  it('holds the answer back until the reservation is committed', async () => {
    const w = world();
    let commit!: () => void;
    const inserted = new Promise<void>((arrived) => {
      w.db.hooks.beforeCommit = () => new Promise<void>((resolve) => { commit = resolve; arrived(); });
    });
    let answered = false;
    const pending = w.prepare('window-A-key').then((answer) => { answered = true; return answer; });
    await inserted; // the row is written, its transaction has not committed
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(answered).toBe(false);
    expect(w.db.attempts().length).toBe(1);
    commit();
    const answer = await pending;
    expect([answer.status, (answer.body as unknown as Prepared).xdr]).toEqual([200, w.db.attempts()[0].unsignedXdr]);
  });

  it('returns no transaction when the reservation cannot be stored', async () => {
    const lostAtInsert = world();
    lostAtInsert.db.hooks.failAttemptInsert = new Error('the database refused the row');
    await expect(lostAtInsert.prepare('window-A-key')).rejects.toThrow('the database refused the row');
    expect(lostAtInsert.db.attempts().length).toBe(0);

    const lostAtCommit = world();
    lostAtCommit.db.hooks.beforeCommit = async () => { throw new Error('connection lost at commit'); };
    await expect(lostAtCommit.prepare('window-A-key')).rejects.toThrow('connection lost at commit');
    expect(lostAtCommit.db.attempts().length).toBe(0);
  });

  it('never reads Horizon while a database transaction is open', async () => {
    const w = world();
    const { tx } = await w.first();
    w.pay(tx);
    w.time.now = T0 + VALID_FOR_MS + 6_000; // a later device: past the time limit and its margin by the server's clock, so the ledger is asked
    await w.prepare('window-B-key'); // settles and records the first payment, then finds nothing due
    w.db.event(w.project.eventId).poolSize = 3; // 3 XLM more is due
    expect((await w.prepare('window-B-key', XLM(3))).status).toBe(200);
    expect(w.horizon.asked('transaction')).toBeGreaterThan(0);
    expect(w.horizon.readsInsideTransaction).toEqual([]);
  });

  it('answers account_not_found for a wallet with no account and insufficient_xlm when the spendable balance cannot cover amount and fee', async () => {
    const none = world();
    none.horizon.chain.accounts.delete(owner);
    const missing = await none.prepare('window-A-key');
    expect([missing.status, missing.body.error]).toEqual([422, 'account_not_found']);
    withoutTransaction(missing.body);
    expect(none.db.attempts().length).toBe(0);

    // Minimum balance 1 XLM (two base entries). 7.0000099 leaves one stroop too little for 6 XLM + 100 stroops.
    const short = world();
    short.horizon.fund(owner, '7.0000099');
    const refused = await short.prepare('window-A-key');
    expect([refused.status, refused.body.error, refused.body.neededAtomic]).toEqual([422, 'insufficient_xlm', '60000100']);
    withoutTransaction(refused.body);
    expect(short.db.attempts().length).toBe(0);
    short.horizon.fund(owner, '7.0000100');
    expect((await short.prepare('window-A-key')).status).toBe(200);

    // Subentries, sponsorship and selling liabilities all count: (2 + 3 + 2 - 1) x 0.5 = 3 XLM reserved, 0.5 XLM on offer.
    const held = world();
    const fields = { subentry_count: 3, num_sponsoring: 2, num_sponsored: 1 };
    const balance = (xlm: string) => [{ asset_type: 'native', balance: xlm, buying_liabilities: '0.0000000', selling_liabilities: '0.5000000' }];
    held.horizon.fund(owner, '0', { ...fields, balances: balance('9.5000099') });
    expect((await held.prepare('window-A-key')).body.error).toBe('insufficient_xlm');
    held.horizon.fund(owner, '0', { ...fields, balances: balance('9.5000100') });
    expect((await held.prepare('window-A-key')).status).toBe(200);
  });

  it('releases nothing when the account or the fee cannot be read, or the answer is malformed', async () => {
    const good = { sequence: '4294967296', subentry_count: 0, num_sponsoring: 0, num_sponsored: 0 };
    const native = (fields: Record<string, unknown>) => [{ asset_type: 'native', balance: '100.0000000', selling_liabilities: '0.0000000', ...fields }];
    const answers: Array<['account' | 'feeStats', () => unknown]> = [
      ['account', timeout],
      ['feeStats', timeout],
      ['account', () => ({})],
      ['account', () => ({ ...good, balances: native({}), sequence: 4294967296 })], // the sequence must be the exact text
      ['account', () => ({ ...good, balances: native({}), sequence: '-1' })],
      ['account', () => ({ ...good, balances: [] })],
      ['account', () => ({ ...good, balances: native({ balance: '100' }), subentry_count: '0' })],
      ['account', () => ({ ...good, balances: native({ balance: 'plenty' }) })],
      ['account', () => ({ ...good, balances: native({ selling_liabilities: undefined }) })],
      ['feeStats', () => ({})],
      ['feeStats', () => ({ last_ledger_base_fee: 100 })],
      ['feeStats', () => ({ last_ledger_base_fee: '0' })],
      ['feeStats', () => ({ last_ledger_base_fee: '99999999999' })],
    ];
    for (const [index, [method, answer]] of answers.entries()) {
      const w = world();
      w.horizon.faults.set(method, answer);
      const refused = await w.prepare('window-A-key');
      expect([index, refused.status, refused.body.error]).toEqual([index, 502, 'horizon_unavailable']);
      withoutTransaction(refused.body);
      expect(w.db.attempts().length).toBe(0);
    }
  });

  it('writes every time as an ISO 8601 UTC string, every amount as a stroop string and the hash as 64 lower-case hex, in the 200 answer and in the refusals', async () => {
    const w = world();
    const released = await w.prepare('window-A-key');
    expect(released.status).toBe(200);
    const body = released.body as unknown as Prepared;
    expect([typeof body.attempt.validUntil, body.attempt.validUntil]).toEqual(['string', '2036-12-24T12:02:00.000Z']);
    expect([body.attempt.amountAtomic, body.deposit.amountAtomic, body.deposit.networkFeeAtomic]).toEqual(['60000000', '60000000', '100']);
    expect(body.attempt.txHash).toMatch(HASH);
    expect(checkFormats(released.body)).toBeGreaterThanOrEqual(12); // the attempt, the deposit and the whole funding summary

    const inProgress = await w.prepare('window-B-key');
    expect(inProgress.body.attempt).toEqual({ kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: '2036-12-24T12:02:00.000Z' });
    expect(checkFormats(inProgress.body)).toBe(2);

    const poor = world();
    poor.horizon.fund(owner, '3.0000000');
    const short = await poor.prepare('window-A-key');
    expect([short.body.error, short.body.neededAtomic]).toEqual(['insufficient_xlm', '60000100']);
    expect(checkFormats(short.body)).toBe(1);

    // A recorded deposit in the funding summary of a refusal: its hash, amount and time.
    const paid = world();
    const { tx } = await paid.first('window-A-key');
    paid.pay(tx);
    paid.time.now = T0 + VALID_FOR_MS + 6_000;
    const nothing = await paid.prepare('window-B-key');
    expect([nothing.body.error, typeof nothing.body.recorded]).toEqual(['nothing_due', 'number']);
    const [deposit] = (nothing.body.funding as { deposits: Array<Record<string, unknown>> }).deposits;
    expect([deposit.txHash, deposit.amountAtomic, typeof deposit.createdAt]).toEqual([tx.hash().toString('hex'), '60000000', 'string']);
    expect(checkFormats(nothing.body)).toBeGreaterThanOrEqual(11); // the funding summary and its one deposit
  });

  it('answers nothing_due and funding_changed with the funding summary and no transaction', async () => {
    const w = world();
    const changed = await w.prepare('window-A-key', XLM(5));
    expect([changed.status, changed.body.error, changed.body.recorded]).toEqual([409, 'funding_changed', 0]);
    expect(changed.body.funding).toMatchObject({ shortfallAtomic: '60000000' });
    withoutTransaction(changed.body);
    w.db.event(w.project.eventId).fundedAtomic = XLM(6);
    const nothing = await w.prepare('window-A-key', XLM(6));
    expect([nothing.status, nothing.body.error, nothing.body.recorded]).toEqual([409, 'nothing_due', 0]);
    expect(nothing.body.funding).toMatchObject({ shortfallAtomic: '0', isFullyFunded: true });
    withoutTransaction(nothing.body);
    expect(w.db.attempts().length).toBe(0);
  });
});

describe('one transaction per project and per wallet at a time', () => {
  it('a second key gets funding_in_progress with no xdr field at all', async () => {
    const w = world();
    const { body } = await w.first('window-A-key');
    const second = await w.prepare('window-B-key');
    expect([second.status, second.body.error]).toEqual([409, 'funding_in_progress']);
    expect(second.body.attempt).toEqual({ kind: 'DEPOSIT', route: 'XLM', state: 'PREPARED', amountAtomic: '60000000', validUntil: body.attempt.validUntil });
    expect(Object.keys(second.body).sort()).toEqual(['attempt', 'error', 'message', 'serverTime']);
    withoutTransaction(second.body);
    expect(JSON.stringify(second.body)).not.toContain(body.attempt.txHash);
    expect(w.db.attempts().length).toBe(1);
  });

  it('the same key gets the identical bytes and no second reservation', async () => {
    const w = world();
    const { body } = await w.first('window-A-key');
    w.horizon.forget();
    w.time.now = T0 + 30_000;
    const again = await w.prepare('window-A-key');
    expect(again.status).toBe(200);
    // Everything as it was first released; only the server's time has moved on.
    expect(again.body).toEqual({ ...body, serverTime: new Date(T0 + 30_000).toISOString() });
    expect((again.body as unknown as Prepared).xdr).toBe(body.xdr);
    expect(w.db.attempts().length).toBe(1);
    // Nothing is rebuilt: the account and the fee are not read again.
    expect([w.horizon.asked('account'), w.horizon.asked('feeStats')]).toEqual([0, 0]);
  });

  it('the same key after the amount due changed gets a refusal with no xdr', async () => {
    const w = world();
    await w.first('window-A-key');
    w.db.event(w.project.eventId).poolSize = 3; // now 9 XLM is due; the stored transaction pays 6
    const stale = await w.prepare('window-A-key', XLM(6));
    expect([stale.status, stale.body.error]).toEqual([409, 'funding_changed']);
    withoutTransaction(stale.body);
    const informed = await w.prepare('window-A-key', XLM(9)); // even when the window now expects the new amount
    expect([informed.status, informed.body.error]).toEqual([409, 'funding_changed']);
    withoutTransaction(informed.body);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
  });

  it('the same key after validUntil passed gets a refusal with no xdr, and the reservation stays until the ledger says it is over', async () => {
    const w = world();
    await w.first('window-A-key');
    w.time.now = T0 + VALID_FOR_MS - 1;
    expect((await w.prepare('window-A-key')).status).toBe(200);
    w.time.now = T0 + VALID_FOR_MS; // the server's clock has reached validUntil; the ledger has not passed it
    const late = await w.prepare('window-A-key');
    expect([late.status, late.body.error]).toEqual([409, 'payment_expired']);
    withoutTransaction(late.body);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
  });

  it('the same key is refused when the stored transaction no longer pays this server\'s distribution account', async () => {
    const w = world();
    await w.first('window-A-key');
    vi.stubEnv('DISTRIBUTION_SECRET', Keypair.random().secret());
    const moved = await prepareDeposit(
      { project: { id: w.project.projectId, ownerWallet: owner, createdAt: w.project.createdAt }, eventId: w.project.eventId,
        distributionAddress: Keypair.random().publicKey(), idempotencyKey: 'window-A-key', expectedDueAtomic: XLM(6) },
      { db: w.db.client, horizon: w.horizon.reader, clock: () => w.time.now, lookIntervalMs: 0 }
    );
    expect([moved.status, moved.body.error]).toEqual([409, 'funding_in_progress']);
    withoutTransaction(moved.body);
  });

  it('a payment in progress from this wallet for another project refuses with otherProjectId and no transaction', async () => {
    const w = world();
    const other = w.db.seedProject({ ownerWallet: owner });
    await w.first('window-A-key');
    const refused = await w.prepare('window-A-key', XLM(6), other); // even the same window, for the other project
    expect([refused.status, refused.body.error, refused.body.otherProjectId]).toEqual([409, 'funding_in_progress', w.project.projectId]);
    expect(Object.keys(refused.body).sort()).toEqual(['error', 'message', 'otherProjectId', 'serverTime']);
    withoutTransaction(refused.body);
    expect(w.db.attempts(other.eventId).length).toBe(0);
  });

  it('a request that loses the insert to another one is refused with no transaction', async () => {
    const w = world();
    // Another API process reserves while this request is reading the account (after its own check found nothing).
    w.horizon.before.set('account', async () => {
      w.horizon.before.delete('account');
      await w.db.insertAttempt({
        eventId: w.project.eventId, ownerWallet: owner, network: NETWORK, keyHash: sha256('window-B-key'), txHash: 'b'.repeat(64),
        unsignedXdr: 'held-by-the-other-request', sequence: 9n, amountAtomic: XLM(6), feeAtomic: 100n, validUntil: new Date(T0 + VALID_FOR_MS),
      });
    });
    const lost = await w.prepare('window-A-key');
    expect([lost.status, lost.body.error]).toEqual([409, 'funding_in_progress']);
    expect(lost.body.attempt).toMatchObject({ state: 'PREPARED', amountAtomic: '60000000' });
    withoutTransaction(lost.body);
    expect(JSON.stringify(lost.body)).not.toContain('held-by-the-other-request');
    expect(w.db.attempts().length).toBe(1);
  });

  it('a request that loses the insert to its own retry answers with the stored transaction', async () => {
    const w = world();
    let stored = '';
    w.horizon.before.set('account', async () => {
      w.horizon.before.delete('account');
      const twin = await w.prepare('window-A-key'); // the same window asked twice at once; this one finishes first
      stored = (twin.body as unknown as Prepared).xdr;
    });
    const answer = await w.prepare('window-A-key');
    expect(answer.status).toBe(200);
    expect((answer.body as unknown as Prepared).xdr).toBe(stored);
    expect(w.db.attempts().length).toBe(1);
  });

  it('refuses inside the reserving transaction when the amount due changed after it was read', async () => {
    // The change lands while the fee is read. That is the last Horizon read before the lock, and it comes
    // after step 4 has read the amount due and found it as expected: only the check under the event row
    // lock can still refuse. (The account is read first of all since the account-before-history order, so a
    // change hung on that read is caught by step 4 and proves nothing about the lock.)
    const w = world();
    const locks = vi.spyOn(w.db.client, '$queryRaw');
    w.horizon.before.set('feeStats', async () => {
      w.horizon.before.delete('feeStats');
      expect(locks).not.toHaveBeenCalled(); // the reserving transaction has not begun
      w.db.event(w.project.eventId).fundedAtomic = XLM(6); // a deposit was recorded meanwhile
    });
    const answer = await w.prepare('window-A-key');
    expect([answer.status, answer.body.error]).toEqual([409, 'nothing_due']);
    withoutTransaction(answer.body);
    expect(w.db.attempts().length).toBe(0);
    // The refusal came from inside the reserving transaction, not from step 4: the request had gone on to
    // read the fee (step 4 would have refused before that), and it took the event row lock, once.
    expect([w.horizon.asked('feeStats'), locks.mock.calls.length]).toEqual([1, 1]);

    const partly = world();
    const partlyLocks = vi.spyOn(partly.db.client, '$queryRaw');
    partly.horizon.before.set('feeStats', async () => {
      partly.horizon.before.delete('feeStats');
      partly.db.event(partly.project.eventId).fundedAtomic = XLM(2);
    });
    const changed = await partly.prepare('window-A-key');
    expect([changed.status, changed.body.error]).toEqual([409, 'funding_changed']);
    expect(changed.body.funding).toMatchObject({ shortfallAtomic: '40000000' });
    withoutTransaction(changed.body);
    expect(partly.db.attempts().length).toBe(0);
    expect([partly.horizon.asked('feeStats'), partlyLocks.mock.calls.length]).toEqual([1, 1]);

    // A change that step 4 itself sees (it lands while the account is read, before anything else) is refused
    // without the fee ever being read and without the lock: the two refusals are told apart by that.
    const early = world();
    const earlyLocks = vi.spyOn(early.db.client, '$queryRaw');
    early.horizon.before.set('account', async () => {
      early.horizon.before.delete('account');
      early.db.event(early.project.eventId).fundedAtomic = XLM(2);
    });
    expect((await early.prepare('window-A-key')).body.error).toBe('funding_changed');
    expect([early.horizon.asked('feeStats'), earlyLocks.mock.calls.length]).toEqual([0, 0]);
  });
});

describe('the account is read before the history: the sequence number a payment is built with', () => {
  it("a payment of the owner's that lands after the history was read uses up the very sequence number the released transaction carries", async () => {
    const w = world();
    w.horizon.land(payment({ from: owner, to: Keypair.random().publicKey(), stroops: 1n, signer: ownerKeys }), { closedAtMs: T0 - 600_000 }); // a record for the first look to stand on
    // The project's history has been read once before (a request that asked for a stale amount).
    expect((await w.prepare('window-A-key', XLM(5))).body.error).toBe('funding_changed');
    w.horizon.forget();
    const stood = BigInt(w.horizon.chain.accounts.get(owner)!.sequence as string);
    // The owner pays the project by hand, with its memo, from another device. The payment reaches the ledger
    // after this request has read the history (a later look's last read is the root answer) and before the
    // transaction is built.
    let byHand: { sequence: string; hash: string } | null = null;
    w.horizon.before.set('root', () => {
      w.horizon.before.delete('root');
      byHand = w.horizon.land(payment({
        from: owner, to: distribution.publicKey(), memo: w.project.memo, stroops: XLM(6), signer: ownerKeys, sequence: (stood + 1n).toString(),
      }));
    });
    const answer = await w.prepare('window-A-key');
    expect(byHand).not.toBeNull();
    // The look could not see that payment, so a transaction is released: but it was built on the account as
    // it stood BEFORE the history was read, and the payment by hand has used that sequence number.
    expect(answer.status).toBe(200);
    const released = TransactionBuilder.fromXDR((answer.body as unknown as Prepared).xdr, NETWORK) as Transaction;
    expect(released.sequence).toBe((stood + 1n).toString());
    expect(released.sequence).toBe(byHand!.sequence);
    expect(released.hash().toString('hex')).not.toBe(byHand!.hash);
    // The account already stands at that number: no ledger can apply the released transaction (tx_bad_seq).
    expect(BigInt(w.horizon.chain.accounts.get(owner)!.sequence as string)).toBe(BigInt(released.sequence));
    // One account answer, read before the first history page, and none after.
    const order = w.horizon.calls.map((c) => c.method);
    expect(order.filter((method) => method === 'account').length).toBe(1);
    expect(order.indexOf('account')).toBeLessThan(order.indexOf('accountTransactions'));
    expect(order.indexOf('accountTransactions')).toBeLessThan(order.indexOf('root'));
  });

  it('a request refused from the database, or held back by the pace of looks, still reads no account', async () => {
    const w = world();
    await w.first('window-A-key');
    w.horizon.forget();
    // Another window inside the limit: the lookup of the reservation's hash, and nothing else.
    const second = await w.prepare('window-B-key');
    expect([second.status, second.body.error]).toEqual([409, 'funding_in_progress']);
    expect(w.horizon.calls.map((c) => c.method)).toEqual(['transaction']);
  });
});

describe('step 1: an earlier attempt is settled from ledger evidence only', () => {
  it('found and successful: it is recorded once and the event is funded once', async () => {
    const w = world();
    const { body, tx } = await w.first('window-A-key');
    const landed = w.pay(tx); // window A never reports the hash
    w.time.now = T0 + VALID_FOR_MS + 6_000; // a later device: past the time limit and its margin by the server's clock, so the ledger is asked
    const second = await w.prepare('window-B-key');
    expect([second.status, second.body.error, second.body.recorded]).toEqual([409, 'nothing_due', 1]);
    withoutTransaction(second.body);
    expect(w.db.deposits().map((d) => [d.eventId, d.txHash, d.source, d.amountAtomic, d.ledger]))
      .toEqual([[w.project.eventId, body.attempt.txHash, owner, XLM(6), landed.ledger]]);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
    expect(w.db.attempts().map((a) => [a.state, a.ledger])).toEqual([['VERIFIED', landed.ledger]]);

    // Asking again, from either window, records nothing more.
    for (const key of ['window-A-key', 'window-B-key', 'window-C-key']) {
      const replay = await w.prepare(key);
      expect([replay.status, replay.body.error, replay.body.recorded]).toEqual([409, 'nothing_due', 0]);
    }
    expect(w.db.deposits().length).toBe(1);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
    expect(w.db.attempts().length).toBe(1);
  });

  it('recorded counts what step 1 recorded for this project too, also when more is still due', async () => {
    const w = world();
    const { tx } = await w.first('window-A-key');
    w.pay(tx); // paid through NovaGift in another browser; the hash was never posted
    w.db.event(w.project.eventId).poolSize = 3; // the project now needs 9 XLM: 3 XLM stays due after that payment
    w.time.now = T0 + VALID_FOR_MS + 6_000;
    const answer = await w.prepare('window-B-key', XLM(6));
    expect([answer.status, answer.body.error, answer.body.recorded]).toEqual([409, 'funding_changed', 1]);
    expect(answer.body.funding).toMatchObject({ fundedAtomic: '60000000', shortfallAtomic: '30000000' });
    withoutTransaction(answer.body);
    const replay = await w.prepare('window-B-key', XLM(6));
    expect([replay.body.error, replay.body.recorded]).toEqual(['funding_changed', 0]);
  });

  it("recorded does not count a deposit that step 1 recorded for another project of the wallet", async () => {
    const w = world();
    const other = w.db.seedProject({ ownerWallet: owner });
    const { tx } = await w.first('window-A-key');
    w.pay(tx);
    // Asked for the other project, with a stale expectation so that the refusal carries the count.
    w.time.now = T0 + VALID_FOR_MS + 6_000;
    const answer = await w.prepare('window-B-key', XLM(5), other);
    expect([answer.status, answer.body.error, answer.body.recorded]).toEqual([409, 'funding_changed', 0]);
    expect((answer.body.funding as { eventId: string; fundedAtomic: string })).toMatchObject({ eventId: other.eventId, fundedAtomic: '0' });
    expect(w.db.deposits().map((d) => d.eventId)).toEqual([w.project.eventId]); // recorded, for the project it paid
  });

  it('a payment seen after its reservation was called over is recorded, and the reservation ends VERIFIED, not EXPIRED beside its own deposit', async () => {
    const w = world();
    const { body, tx } = await w.first('window-A-key');
    // Called over (wrongly, or by an older build), and then the payment turns up in the organizer's history.
    Object.assign(w.db.attempts()[0], { state: 'EXPIRED', resolvedAt: new Date(T0) });
    const landed = w.pay(tx);
    const second = await w.prepare('window-B-key');
    expect([second.status, second.body.error, second.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([body.attempt.txHash]);
    expect(w.db.attempts().map((a) => [a.state, a.ledger])).toEqual([['VERIFIED', landed.ledger]]);
  });

  it('a reservation called over by another request while this one was finding its payment ends VERIFIED', async () => {
    const w = world();
    const { tx } = await w.first('window-A-key');
    const landed = w.pay(tx);
    w.db.hooks.withoutTrigger = true; // only what the library itself writes
    // Between this request's read of the reservation and its lookup, another request marks it EXPIRED.
    w.horizon.before.set('transaction', () => {
      w.horizon.before.delete('transaction');
      Object.assign(w.db.attempts()[0], { state: 'EXPIRED', resolvedAt: new Date(T0) });
    });
    w.time.now = T0 + VALID_FOR_MS + 6_000;
    const second = await w.prepare('window-B-key');
    expect([second.status, second.body.error, second.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(w.db.attempts().map((a) => [a.state, a.ledger])).toEqual([['VERIFIED', landed.ledger]]);
  });

  it('found and successful inside a fee bump the wallet added: still recorded once under the reserved hash', async () => {
    const w = world();
    const { body, tx } = await w.first('window-A-key');
    tx.sign(ownerKeys);
    const sponsor = Keypair.random();
    const bump = TransactionBuilder.buildFeeBumpTransaction(sponsor, '200', tx, NETWORK);
    bump.sign(sponsor);
    w.horizon.land(bump);
    w.time.now = T0 + VALID_FOR_MS + 6_000;
    const second = await w.prepare('window-B-key');
    expect([second.status, second.body.error, second.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([body.attempt.txHash]);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['VERIFIED']);
  });

  it('found and successful for another project of this wallet: recorded for that project, then this one may be prepared', async () => {
    const w = world();
    const other = w.db.seedProject({ ownerWallet: owner });
    const { tx } = await w.first('window-A-key');
    w.pay(tx);
    w.time.now = T0 + VALID_FOR_MS + 6_000;
    const answer = await w.prepare('window-B-key', XLM(6), other);
    expect(answer.status).toBe(200);
    expect(w.db.deposits().map((d) => d.eventId)).toEqual([w.project.eventId]);
    expect([w.db.event(w.project.eventId).fundedAtomic, w.db.event(other.eventId).fundedAtomic]).toEqual([XLM(6), 0n]);
    expect(w.db.attempts(w.project.eventId).map((a) => a.state)).toEqual(['VERIFIED']);
    expect(w.db.attempts(other.eventId).map((a) => a.state)).toEqual(['PREPARED']);
  });

  it('found and failed: it becomes FAILED with its fee and result code, and a new payment can be prepared', async () => {
    const w = world();
    const { body, tx } = await w.first('window-A-key');
    const landed = w.pay(tx, { successful: false, resultXdr: paymentResultXdr('underfunded', '100') });
    w.time.now = T0 + VALID_FOR_MS + 6_000;
    const second = await w.prepare('window-B-key');
    const [failed, fresh] = w.db.attempts();
    expect([failed.state, failed.feeChargedAtomic, failed.resultCode, failed.ledger]).toEqual(['FAILED', 100n, 'paymentUnderfunded', landed.ledger]);
    expect(failed.resolvedAt).toBeInstanceOf(Date);
    expect(w.db.deposits().length).toBe(0);
    expect(second.status).toBe(200);
    const next = second.body as unknown as Prepared;
    expect(next.attempt.txHash).not.toBe(body.attempt.txHash);
    expect((TransactionBuilder.fromXDR(next.xdr, NETWORK) as Transaction).sequence).toBe('4294967298'); // the failed one used its number
    expect(fresh.state).toBe('PREPARED');
  });

  it('not found, the slot unused at a ledger that closed exactly 5 s after the limit: it stays PREPARED', async () => {
    const w = world();
    await w.first('window-A-key');
    w.horizon.closeLedger(T0 + VALID_FOR_MS + 5_000);
    w.time.now = T0 + VALID_FOR_MS + 60_000; // the server's own clock is no evidence
    const second = await w.prepare('window-B-key');
    expect([second.status, second.body.error]).toEqual([409, 'funding_in_progress']);
    withoutTransaction(second.body);
    expect(w.db.attempts().map((a) => [a.state, a.resolvedAt])).toEqual([['PREPARED', null]]);
  });

  it('not found, the slot unused at a ledger that closed strictly later: it becomes EXPIRED, and a new payment is prepared', async () => {
    const w = world();
    const { body } = await w.first('window-A-key');
    w.horizon.closeLedger(T0 + VALID_FOR_MS + 6_000);
    w.horizon.forget();
    w.time.now = T0 + VALID_FOR_MS + 7_000;
    const second = await w.prepare('window-B-key');
    // The account for the payment to come, read before anything else. Then the proof: one look for the hash,
    // the account together with the ledger its answer names, and that ledger.
    expect(w.horizon.calls.slice(0, 4).map((c) => [c.method, c.args[0]])).toEqual([
      ['account', owner], ['transaction', body.attempt.txHash], ['accountWithLedger', owner], ['ledger', w.horizon.chain.ledger],
    ]);
    const [expired, fresh] = w.db.attempts();
    expect([expired.state, expired.ledger, expired.feeChargedAtomic]).toEqual(['EXPIRED', null, null]);
    expect(expired.resolvedAt).toBeInstanceOf(Date);
    expect(second.status).toBe(200);
    expect((second.body as unknown as Prepared).attempt.txHash).not.toBe(body.attempt.txHash);
    expect(fresh.state).toBe('PREPARED');
    expect(w.db.deposits().length).toBe(0);
  });

  it("not found by its hash while the account's own history lists it: it is recorded, not expired", async () => {
    const w = world();
    const { tx } = await w.first('window-A-key');
    // It was applied just inside its time limit; the lookup by hash is stale, the history is not.
    w.pay(tx, { closedAtMs: T0 + VALID_FOR_MS - 1_000 });
    w.horizon.closeLedger(T0 + VALID_FOR_MS + 6_000);
    w.horizon.faults.set('transaction', () => null);
    w.time.now = T0 + VALID_FOR_MS + 7_000;
    const second = await w.prepare('window-B-key');
    expect([second.status, second.body.error, second.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['VERIFIED']);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
  });

  it('a Horizon timeout releases nothing', async () => {
    for (const method of ['transaction', 'accountWithLedger', 'ledger'] as const) {
      const w = world();
      const { body } = await w.first('window-A-key');
      w.horizon.closeLedger(T0 + VALID_FOR_MS + 60_000); // even when the ledger would prove it over
      w.time.now = T0 + VALID_FOR_MS + 61_000;
      w.horizon.faults.set(method, timeout);
      for (const key of ['window-A-key', 'window-B-key']) {
        const answer = await w.prepare(key);
        expect([method, answer.status, answer.body.error]).toEqual([method, 502, 'horizon_unavailable']);
        withoutTransaction(answer.body);
      }
      expect(w.db.attempts().map((a) => [a.state, a.txHash])).toEqual([['PREPARED', body.attempt.txHash]]);
    }
  });

  it('a malformed answer proves nothing either', async () => {
    const account = { id: owner, account_id: owner, sequence: '4294967296' };
    const answers: Array<[('transaction' | 'accountWithLedger' | 'ledger'), (w: ReturnType<typeof world>) => unknown]> = [
      ['transaction', () => ({ hash: 'f'.repeat(64) })],
      ['transaction', () => ({ hash: 'f'.repeat(64), successful: true, ledger: 5, envelope_xdr: 'AAAA' })],
      ['accountWithLedger', (w) => ({ body: {}, latestLedger: w.horizon.chain.ledger })],
      ['accountWithLedger', (w) => ({ body: { ...account, sequence: 4294967296 }, latestLedger: w.horizon.chain.ledger })], // not the exact text
      ['accountWithLedger', (w) => ({ body: { ...account, account_id: distribution.publicKey() }, latestLedger: w.horizon.chain.ledger })], // another account
      ['ledger', () => ({})],
      ['ledger', (w) => ({ sequence: w.horizon.chain.ledger, closed_at: 'later' })],
      ['ledger', (w) => ({ sequence: w.horizon.chain.ledger })],
      ['ledger', (w) => ({ sequence: w.horizon.chain.ledger - 1, closed_at: '2030-01-01T00:00:00Z' })], // not the ledger asked for
    ];
    for (const [index, [method, malformed]] of answers.entries()) {
      const w = world();
      await w.first('window-A-key');
      w.horizon.closeLedger(T0 + VALID_FOR_MS + 60_000);
      w.time.now = T0 + VALID_FOR_MS + 61_000;
      w.horizon.faults.set(method, () => malformed(w));
      const answer = await w.prepare('window-B-key');
      expect([index, method, answer.status, answer.body.error]).toEqual([index, method, 502, 'horizon_unavailable']);
      withoutTransaction(answer.body);
      expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
    }
  });

  it('does not call over a reservation that another request settled while this one was reading the proof (the EXPIRED update applies to a PREPARED row only)', async () => {
    const w = world();
    const { tx } = await w.first('window-A-key');
    w.horizon.closeLedger(T0 + VALID_FOR_MS + 6_000); // the slot unused at a ledger past the limit: this request will conclude "never"
    w.time.now = T0 + VALID_FOR_MS + 7_000;
    // While it reads that ledger, another request sees the payment after all and records it.
    w.horizon.before.set('ledger', async () => {
      w.horizon.before.delete('ledger');
      await w.db.client.eventDeposit.create({ data: { eventId: w.project.eventId, txHash: tx.hash().toString('hex'), source: owner, amountAtomic: XLM(6), ledger: 7 } });
      w.db.event(w.project.eventId).fundedAtomic += XLM(6);
    });
    const answer = await w.prepare('window-B-key');
    expect([answer.status, answer.body.error]).toEqual([409, 'nothing_due']);
    expect(w.db.attempts().map((a) => [a.state, a.ledger])).toEqual([['VERIFIED', 7]]);
    expect(w.db.attempts().length).toBe(1); // and nothing new was reserved beside a payment that is on the ledger
  });

  it('does not rewrite a failure that another request already settled (the FAILED update applies to a PREPARED row only)', async () => {
    const w = world();
    const { tx } = await w.first('window-A-key');
    w.pay(tx, { successful: false, resultXdr: paymentResultXdr('underfunded', '100') });
    const settledAt = new Date(T0 + 1_000);
    // Between this request's read of the reservation and its lookup, another request settles the same failure.
    w.horizon.before.set('transaction', () => {
      w.horizon.before.delete('transaction');
      Object.assign(w.db.attempts()[0], { state: 'FAILED', resolvedAt: settledAt, ledger: 5, feeChargedAtomic: 100n, resultCode: 'settled-by-the-other-request' });
    });
    w.time.now = T0 + VALID_FOR_MS + 6_000;
    await w.prepare('window-B-key');
    const [failed] = w.db.attempts();
    expect([failed.state, failed.resolvedAt, failed.ledger, failed.resultCode]).toEqual(['FAILED', settledAt, 5, 'settled-by-the-other-request']);
  });

  it("takes an answer to the lookup only when it is the reserved transaction itself: another transaction's record settles nothing", async () => {
    // Horizon answers the lookup of the reserved hash with the record of a different, failed transaction.
    const fromAnotherDevice = world();
    const reserved = await fromAnotherDevice.first('window-A-key');
    const other = fromAnotherDevice.horizon.land(payment({ from: owner, to: distribution.publicKey(), memo: 'not-it', stroops: 1n }), { successful: false });
    const wrongRecord = await fromAnotherDevice.horizon.reader.transaction(other.hash);
    fromAnotherDevice.horizon.faults.set('transaction', () => wrongRecord);
    fromAnotherDevice.time.now = T0 + VALID_FOR_MS + 6_000;
    const later = await fromAnotherDevice.prepare('window-B-key');
    expect([later.status, later.body.error]).toEqual([502, 'horizon_unavailable']);
    withoutTransaction(later.body);
    expect(fromAnotherDevice.db.attempts().map((a) => [a.state, a.txHash])).toEqual([['PREPARED', reserved.body.attempt.txHash]]);

    // The same when the preparing window asks again (its one lookup).
    const sameWindow = world();
    await sameWindow.first('window-A-key');
    const stray = sameWindow.horizon.land(payment({ from: owner, to: distribution.publicKey(), memo: 'not-it', stroops: 1n }), { successful: false });
    const strayRecord = await sameWindow.horizon.reader.transaction(stray.hash);
    sameWindow.horizon.faults.set('transaction', () => strayRecord);
    const again = await sameWindow.prepare('window-A-key');
    expect([again.status, again.body.error]).toEqual([502, 'horizon_unavailable']);
    withoutTransaction(again.body);
    expect(sameWindow.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
  });

  it('a successful transaction under the reserved hash that the deposit rules refuse is a server fault: 502, nothing released', async () => {
    const w = world();
    const { tx } = await w.first('window-A-key');
    w.pay(tx);
    w.db.event(w.project.eventId).depositMemo = 'NG-CHANGED000'; // the project no longer matches what was reserved
    w.time.now = T0 + VALID_FOR_MS + 6_000;
    const answer = await w.prepare('window-B-key');
    expect([answer.status, answer.body.error]).toEqual([502, 'attempt_unverifiable']);
    withoutTransaction(answer.body);
    expect(w.db.deposits().length).toBe(0);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
  });
});
