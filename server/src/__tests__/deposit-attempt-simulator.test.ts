import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Account, Asset, Keypair, Memo, Operation, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { mintSession } from '../lib/jwt.js';
import { depositAttemptRouter } from '../routes/deposit-attempts.js';
import { invalidateFloat } from '../lib/funding.js';
import { prepareDeposit, reconcileProject } from '../lib/deposit-attempt.js';
import { NETWORK, XLM, memoryDb } from './helpers/deposit-attempt-sim.js';

vi.hoisted(() => { process.env.JWT_SECRET = 'deposit-simulator-local-test'; });
vi.mock('../db/client.js', () => ({ prisma: {} }));

// The reservation read through the reader it uses in production (no substitute), over HTTP, against
// the repository's simulated Horizon on loopback: the requests it sends and the answers it relies on
// are the simulator's own, and the payment it builds is one the simulated ledger accepts.
// The database is the in-memory stand-in; nothing leaves 127.0.0.1.

interface Sim {
  url: string;
  close(): Promise<void>;
  ledger: {
    friendbot(address: string): unknown;
    submit(envelope: string): { kind: string; code?: string; record?: { successful: boolean; ledger: number; hash: string } };
    account(address: string): { sequence: string } | null;
    latest: { sequence: number };
  };
}

let sim: Sim;
let stateDir: string;
const distribution = Keypair.random();
const friend = Keypair.random();
let asked: string[] = [];

beforeAll(async () => {
  stateDir = mkdtempSync(join(tmpdir(), 'ng-deposit-attempt-'));
  // @ts-expect-error The rig publishes this JavaScript simulator without declarations.
  const { startSimHorizon } = await import('../../../scripts/rig/sim-horizon.mjs');
  sim = await startSimHorizon({ port: 0, stateFile: join(stateDir, 'ledger.json'), networkPassphrase: NETWORK });
  sim.ledger.friendbot(distribution.publicKey());
  sim.ledger.friendbot(friend.publicKey());
});
afterAll(async () => {
  await sim?.close();
  if (stateDir) rmSync(stateDir, { recursive: true, force: true });
});
beforeEach(() => {
  invalidateFloat();
  vi.stubEnv('DISTRIBUTION_SECRET', distribution.secret());
  vi.stubEnv('NETWORK_PASSPHRASE', NETWORK);
  vi.stubEnv('HORIZON_URL', sim.url);
  // Every request the server makes, for the record; they all go to the simulator.
  asked = [];
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
    asked.push(String(url).slice(sim.url.length));
    expect(String(url).startsWith(sim.url + '/')).toBe(true);
    return real(url, init);
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  invalidateFloat();
});

/** A project of 2 x 3 XLM created a minute ago, owned by a wallet Friendbot just funded. */
function world() {
  const keys = Keypair.random();
  const owner = keys.publicKey();
  sim.ledger.friendbot(owner);
  const db = memoryDb();
  const project = db.seedProject({ ownerWallet: owner, createdAt: new Date(Date.now() - 60_000) });
  const prepare = (key: string, options: { expectedDueAtomic?: bigint; clock?: () => number } = {}) =>
    prepareDeposit(
      { project: { id: project.projectId, ownerWallet: owner, createdAt: project.createdAt }, eventId: project.eventId,
        distributionAddress: distribution.publicKey(), idempotencyKey: key, expectedDueAtomic: options.expectedDueAtomic ?? XLM(6) },
      { db: db.client, lookIntervalMs: 0, ...(options.clock ? { clock: options.clock } : {}) }
    );
  /** "Check again": a look at the ledger without preparing anything. */
  const check = () =>
    reconcileProject(
      { project: { id: project.projectId, ownerWallet: owner, createdAt: project.createdAt }, eventId: project.eventId, distributionAddress: distribution.publicKey() },
      { db: db.client, lookIntervalMs: 0 }
    );
  /** The wallet signs and submits; the simulated ledger checks signature, sequence, time limit and fee. */
  const submit = (tx: Transaction) => {
    tx.sign(keys);
    return sim.ledger.submit(tx.toEnvelope().toXDR('base64'));
  };
  /** A payment the owner makes on their own, outside the reservation. */
  const pay = (to: string, xlm: string, memo?: string) => {
    const builder = new TransactionBuilder(new Account(owner, sim.ledger.account(owner)!.sequence), { fee: '100', networkPassphrase: NETWORK })
      .addOperation(Operation.payment({ destination: to, asset: Asset.native(), amount: xlm }))
      .setTimeout(60);
    if (memo) builder.addMemo(Memo.text(memo));
    const outcome = submit(builder.build());
    expect(outcome.kind).toBe('included');
    return outcome.record!;
  };
  const historyAsked = () => asked.filter((path) => path.startsWith('/accounts/' + owner + '/transactions'));
  return { db, keys, owner, project, prepare, check, submit, pay, historyAsked };
}

describe("the reservation against the repository's simulated Horizon, through the real reader", () => {
  it('prepares a payment the ledger accepts, then finds it paid and records it once', async () => {
    const w = world();
    const first = await w.prepare('window-A-key');
    expect(first.status).toBe(200);
    // The first look: the newest ledger, one page newest first, the root answer (the short history ended),
    // then one page forward from where the look began.
    expect(w.historyAsked()[0]).toBe('/accounts/' + w.owner + '/transactions?order=desc&limit=200');
    expect(w.historyAsked()[1]).toMatch(/\/transactions\?order=asc&limit=200&cursor=\d+$/);
    expect(w.historyAsked().length).toBe(2);
    expect(asked).toContain('/ledgers?order=desc&limit=1');
    expect(asked).toContain('/');
    expect(asked).toContain('/accounts/' + w.owner);
    expect(asked).toContain('/fee_stats');
    const cursor = w.db.cursor(w.project.eventId) as string;
    expect(cursor).toMatch(/^\d+$/);

    const body = first.body as { xdr: string; attempt: { txHash: string } };
    const tx = TransactionBuilder.fromXDR(body.xdr, NETWORK) as Transaction;
    const outcome = w.submit(tx);
    expect([outcome.kind, outcome.record?.successful, outcome.record?.hash]).toEqual(['included', true, body.attempt.txHash]);

    asked = [];
    const second = await w.check();
    expect([second.status, second.body.recorded, second.body.attempt]).toEqual([200, 1, null]);
    expect(asked[0]).toBe('/transactions/' + body.attempt.txHash);
    // The later look reads forward from the stored cursor.
    expect(w.historyAsked()).toEqual(['/accounts/' + w.owner + '/transactions?order=asc&limit=200&cursor=' + cursor]);
    expect(w.db.deposits().map((d) => [d.txHash, d.amountAtomic, d.ledger])).toEqual([[body.attempt.txHash, XLM(6), outcome.record!.ledger]]);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
    expect(w.db.attempts().map((a) => [a.state, a.ledger])).toEqual([['VERIFIED', outcome.record!.ledger]]);
    expect(BigInt(w.db.cursor(w.project.eventId) as string)).toBeGreaterThan(BigInt(cursor));

    const third = await w.prepare('window-A-key');
    expect([third.status, third.body.error, third.body.recorded]).toEqual([409, 'nothing_due', 0]);
    expect(w.db.deposits().length).toBe(1);
  });

  it('refuses a second window while the first payment is unpaid and its time limit has not passed on the ledger', async () => {
    const w = world();
    const first = await w.prepare('window-A-key');
    expect(first.status).toBe(200);
    asked = [];
    // A second window inside the time limit: the reservation's hash is looked up once, and nothing else is asked.
    const hashPath = '/transactions/' + (first.body.attempt as { txHash: string }).txHash;
    const second = await w.prepare('window-B-key');
    expect([second.status, second.body.error]).toEqual([409, 'funding_in_progress']);
    expect(Object.keys(second.body)).not.toContain('xdr');
    expect(asked).toEqual([hashPath]);
    // A third window a moment later is answered from the database: no request at all.
    const third = await w.prepare('window-C-key');
    expect([third.status, third.body.error]).toEqual([409, 'funding_in_progress']);
    expect(asked).toEqual([hashPath]);
    asked = [];
    // "Check again" does ask: the hash, then the account with the ledger its answer names, then that ledger.
    const looked = await w.check();
    expect([looked.status, (looked.body.attempt as { state: string }).state]).toEqual([200, 'PREPARED']);
    expect(asked.slice(0, 2)).toEqual(['/transactions/' + (first.body.attempt as { txHash: string }).txHash, '/accounts/' + w.owner]);
    expect(asked[2]).toMatch(/^\/ledgers\/\d+$/); // the ledger that account answer names
    expect(w.db.attempts().map((a) => a.state)).toEqual(['PREPARED']);
    const again = await w.prepare('window-A-key');
    expect([again.status, again.body.xdr]).toEqual([200, first.body.xdr]);
  });

  it("a payment by hand that lands while the history is being read: the released transaction carries a sequence number that payment used, the ledger refuses it, and the project is funded once", async () => {
    const w = world();
    // The project's history has been read once before ("Check again" on a project nothing was paid for).
    expect((await w.check()).body).toMatchObject({ recorded: 0, attempt: null });
    // The owner pays the project by hand, with its memo, at the moment the server has read the history
    // pages and asks for the root answer (a later look's last read).
    const recording = globalThis.fetch;
    let byHand: { hash: string } | null = null;
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (byHand === null && String(url) === sim.url + '/') byHand = w.pay(distribution.publicKey(), '6.0000000', w.project.memo);
      return recording(url, init);
    }));
    const answer = await w.prepare('window-A-key');
    expect(byHand).not.toBeNull();
    expect(w.historyAsked().length).toBeGreaterThan(0);
    // The look ended before the payment landed and saw nothing, so a transaction was released...
    expect(answer.status).toBe(200);
    const released = TransactionBuilder.fromXDR(answer.body.xdr as string, NETWORK) as Transaction;
    // ...built on the account as it stood before the history was read: the ledger refuses it.
    expect(w.submit(released)).toMatchObject({ kind: 'rejected', code: 'tx_bad_seq' });
    // "Check again": the reservation is proven over (another transaction holds its sequence number), and the
    // payment by hand is found and credited. The project is funded once, with 6 XLM.
    const checked = await w.check();
    expect([checked.status, checked.body.recorded, checked.body.attempt]).toEqual([200, 1, null]);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['EXPIRED']);
    expect(w.db.deposits().map((d) => [d.txHash, d.amountAtomic])).toEqual([[byHand!.hash, XLM(6)]]);
    expect(w.db.event(w.project.eventId).fundedAtomic).toBe(XLM(6));
  });

  it('expires an unpaid payment only once a ledger has closed after its time limit, and the ledger refuses that payment too', async () => {
    const w = world();
    // Prepared 130 seconds ago: its time limit ended 10 seconds ago.
    const old = await w.prepare('window-A-key', { clock: () => Date.now() - 130_000 });
    expect(old.status).toBe(200);
    const stale = TransactionBuilder.fromXDR(old.body.xdr as string, NETWORK) as Transaction;
    sim.ledger.friendbot(Keypair.random().publicKey()); // a ledger closes now
    const next = await w.prepare('window-B-key');
    expect(next.status).toBe(200);
    expect(w.db.attempts().map((a) => a.state)).toEqual(['EXPIRED', 'PREPARED']);
    // One look for the hash; then the account with the ledger its answer names, and that ledger's close time.
    expect(asked.filter((path) => path === '/transactions/' + stale.hash().toString('hex')).length).toBe(1);
    expect(asked.filter((path) => path === '/accounts/' + w.owner).length).toBeGreaterThanOrEqual(1);
    expect(asked.some((path) => /^\/ledgers\/\d+$/.test(path))).toBe(true);
    expect(w.submit(stale)).toMatchObject({ kind: 'rejected', code: 'tx_too_late' });
    // The new one is a different transaction and the ledger takes it.
    const fresh = TransactionBuilder.fromXDR(next.body.xdr as string, NETWORK) as Transaction;
    expect(fresh.hash().toString('hex')).not.toBe(stale.hash().toString('hex'));
    expect(w.submit(fresh)).toMatchObject({ kind: 'included', record: { successful: true } });
  });

  it('marks a payment the ledger applied but failed as FAILED with its fee and result code', async () => {
    const w = world();
    const nowhere = Keypair.random(); // a distribution account that does not exist on this ledger
    vi.stubEnv('DISTRIBUTION_SECRET', nowhere.secret());
    const prepare = (key: string) =>
      prepareDeposit(
        { project: { id: w.project.projectId, ownerWallet: w.owner, createdAt: w.project.createdAt }, eventId: w.project.eventId,
          distributionAddress: nowhere.publicKey(), idempotencyKey: key, expectedDueAtomic: XLM(6) },
        { db: w.db.client, lookIntervalMs: 0 }
      );
    const first = await prepare('window-A-key');
    expect(first.status).toBe(200);
    const outcome = w.submit(TransactionBuilder.fromXDR(first.body.xdr as string, NETWORK) as Transaction);
    expect([outcome.kind, outcome.record?.successful]).toEqual(['included', false]);
    const second = await prepare('window-A-key'); // the window that paid asks again: its lookup finds the failure
    const [failed] = w.db.attempts();
    expect([failed.state, failed.feeChargedAtomic, failed.resultCode, failed.ledger]).toEqual(['FAILED', 100n, 'paymentNoDestination', outcome.record!.ledger]);
    expect(w.db.deposits().length).toBe(0);
    expect(second.status).toBe(200); // the failed one used its sequence number; a new one may go out
  });

  it('finds a deposit paid outside the reservation, also behind more than one page of later payments', async () => {
    const w = world();
    // Paid by hand with the memo before the server ever looked, then 205 unrelated payments.
    const paid = w.pay(distribution.publicKey(), '6', w.project.memo);
    for (let i = 0; i < 205; i++) w.pay(friend.publicKey(), '0.0000001');
    const answer = await w.prepare('window-A-key');
    expect([answer.status, answer.body.error, answer.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(w.db.deposits().map((d) => [d.txHash, d.ledger])).toEqual([[paid.hash, paid.ledger]]);
    const pages = w.historyAsked();
    expect(pages.length).toBe(3);
    expect(pages[0]).toBe('/accounts/' + w.owner + '/transactions?order=desc&limit=200');
    expect(pages[1]).toMatch(/\?order=desc&limit=200&cursor=\d+$/);
    expect(pages[2]).toMatch(/\?order=asc&limit=200&cursor=\d+$/); // forward from where the look began

    // Later, another one by hand: one page forward from the cursor finds it.
    w.db.event(w.project.eventId).poolSize = 3; // 3 XLM more is due
    const more = w.pay(distribution.publicKey(), '3', w.project.memo);
    asked = [];
    const later = await w.prepare('window-A-key', { expectedDueAtomic: XLM(3) });
    expect([later.status, later.body.error, later.body.recorded]).toEqual([409, 'nothing_due', 1]);
    expect(w.historyAsked().length).toBe(1);
    expect(w.db.deposits().map((d) => d.txHash)).toEqual([paid.hash, more.hash]);
  }, 60_000);

  it('answers account_not_found for a wallet the ledger has never seen (its history is empty, not unreachable)', async () => {
    const db = memoryDb();
    const stranger = Keypair.random().publicKey();
    const project = db.seedProject({ ownerWallet: stranger, createdAt: new Date(Date.now() - 60_000) });
    const answer = await prepareDeposit(
      { project: { id: project.projectId, ownerWallet: stranger, createdAt: project.createdAt }, eventId: project.eventId,
        distributionAddress: distribution.publicKey(), idempotencyKey: 'window-A-key', expectedDueAtomic: XLM(6) },
      { db: db.client, lookIntervalMs: 0 }
    );
    expect([answer.status, answer.body.error]).toEqual([422, 'account_not_found']);
    expect(db.cursor(project.eventId)).toBeUndefined(); // no record, so no position
    expect(db.attempts().length).toBe(0);
  });
});

describe('N6 · transfers made with the details by hand', () => {
  function routes() {
    const w = world();
    const app = express().use(express.json()).use(depositAttemptRouter({ db: w.db.client, lookIntervalMs: 0 }));
    const ask = (step: 'prepare' | 'reconcile') =>
      request(app).post('/projects/' + w.project.projectId + '/deposits/' + step)
        .set('Authorization', 'Bearer ' + mintSession(w.owner))
        .set('Idempotency-Key', 'same-tab-key')
        .send(step === 'prepare' ? { expectedDueAtomic: XLM(6).toString() } : {});
    return { ...w, ask };
  }

  it('finds a manual transfer before releasing a wallet payment', async () => {
    const w = routes();
    expect(w.pay(distribution.publicKey(), '6', w.project.memo).successful).toBe(true);
    const next = await w.ask('prepare');
    expect([next.status, next.body.error, 'xdr' in next.body]).toEqual([409, 'nothing_due', false]);
    expect(w.db.deposits().map(d => d.amountAtomic)).toEqual([XLM(6)]);
  });

  it('a manual transfer that takes the reserved sequence prevents the prepared payment landing', async () => {
    const w = routes();
    const first = await w.ask('prepare');
    expect(first.status).toBe(200);
    expect(w.pay(first.body.deposit.destination, '6', first.body.deposit.memo).successful).toBe(true);
    const outcome = w.submit(TransactionBuilder.fromXDR(first.body.xdr, NETWORK) as Transaction);
    expect(outcome.code).toBe('tx_bad_seq');
    expect((await w.ask('reconcile')).body.funding.fundedAtomic).toBe('60000000');
    expect((await w.ask('prepare')).body.error).toBe('nothing_due');
  });

  it('a manual transfer using copied details after the wallet payment lands bypasses prepare and is credited as excess', async () => {
    const w = routes();
    const first = await w.ask('prepare');
    expect(first.status).toBe(200);
    const tx = TransactionBuilder.fromXDR(first.body.xdr, NETWORK) as Transaction;
    expect(w.submit(tx).record?.successful).toBe(true);
    // This approval goes directly to Stellar. No second prepare request ever reaches the server.
    expect(w.pay(first.body.deposit.destination, '6', first.body.deposit.memo).successful).toBe(true);
    const checked = await w.ask('reconcile');
    expect(checked.status).toBe(200);
    expect(checked.body.funding).toMatchObject({ fundedAtomic: '120000000', excessAtomic: '60000000' });
    expect((await w.ask('prepare')).body.error).toBe('nothing_due');
  });
});
