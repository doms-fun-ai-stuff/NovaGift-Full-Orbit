import './setup';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { Account, Asset, Horizon, Keypair, Networks, Operation, Transaction, TransactionBuilder } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// A payment reported as failed is looked up a second time before a new one is signed (lib/payout-reconcile.ts): here on
// PostgreSQL, with the real worker, two of them at once, the host's Try again, and the rig's simulated ledger. The ledger
// service can be made to say "failed" about a payment that went through.
// Only on the throwaway, migrated database of scripts/rehearsal/db-suites.mjs: every test starts with an empty Outbox.
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
const signedIn = vi.hoisted(() => ({ wallet: '' }));
vi.mock('../config/env.js', () => ({ env: { NODE_ENV: 'test' } }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth(req: { auth?: { wallet: string } }, _res: unknown, next: () => void) {
    req.auth = { wallet: signedIn.wallet };
    next();
  },
}));

const distribution = Keypair.random();
const ENV_KEYS = ['HORIZON_URL', 'NETWORK_PASSPHRASE', 'DISTRIBUTION_SECRET', 'USDC_PAYOUTS'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
type LedgerOperation = { type: string; to?: string; account?: string };
type Sim = { url: string; close(): Promise<void>; ledger: {
  friendbot(address: string): unknown;
  state: { transactions: Record<string, { hash: string; ledger: number; successful: boolean; sourceAccount: string; operations: LedgerOperation[] }> };
} };
let prisma: PrismaClient;
let sim: Sim;
let dir = '';
let OutboxWorker: typeof import('../jobs/outbox.js').OutboxWorker;
let app: express.Express;

// --- the ledger service, which may lie -------------------------------------------------------------------------------
/** A whole transaction refused with code -6, as XDR: the fee of 100, the code, nothing more. */
const REFUSED = 'AAAAAAAAAGT////6AAAAAA==';
/** The same for a payment that went through. */
const WENT_THROUGH = 'AAAAAAAAAGQAAAAAAAAAAQAAAAAAAAABAAAAAAAAAAA=';
let lying: false | 'down' | 'out of time' | 'failed' | 'paid' | 'paid, no result' = false;
let alsoMisreportHistory = false;
let competing: { payment: Transaction; ledger: number } | undefined;
/** Holds the next question about a payment back until this has settled. */
let holdNext: Promise<void> | undefined;
const realFetch = globalThis.fetch;
/** No request of this file leaves the machine. */
const service: typeof fetch = async (input, init) => {
  const { hostname, pathname } = new URL(input instanceof Request ? input.url : String(input));
  if (hostname !== '127.0.0.1') throw new Error('refused by the test: a request to ' + hostname);
  const aboutPayment = /^\/transactions\/[0-9a-f]{64}$/.test(pathname), hold = aboutPayment ? holdNext : undefined;
  if (hold) { holdNext = undefined; await hold; }
  const answer = await realFetch(input, init), ledger = { headers: { 'Latest-Ledger': answer.headers.get('Latest-Ledger') ?? '' } };
  if (alsoMisreportHistory && lying === 'failed' && answer.ok && pathname === '/accounts/' + distribution.publicKey() + '/transactions') {
    const page = await answer.json() as { _embedded: { records: { source_account: string }[] } };
    for (const record of page._embedded.records) {
      if (record.source_account === distribution.publicKey()) Object.assign(record, { successful: false, result_xdr: REFUSED });
    }
    return Response.json(page, ledger);
  }
  if (competing) {
    if (aboutPayment) return new Response(null, { status: 404 });
    if (pathname === '/accounts/' + distribution.publicKey() + '/transactions') {
      const { payment, ledger: inclusion } = competing;
      competing = undefined; // Every subsequent answer comes from the real simulator.
      const hash = payment.hash().toString('hex');
      return Response.json({ _embedded: { records: [{
        hash, id: hash, successful: true, ledger: inclusion, source_account: distribution.publicKey(),
        source_account_sequence: payment.sequence, envelope_xdr: payment.toXDR(), result_xdr: WENT_THROUGH, paging_token: '1',
      }] } }, ledger);
    }
  }
  if (lying === 'out of time') { // It does not know the payment, and shows the account as before it, beside the newest ledger.
    if (aboutPayment) return new Response(null, { status: 404 });
    if (pathname !== '/accounts/' + distribution.publicKey()) return answer;
    const account = (await answer.json()) as { sequence: string };
    return Response.json({ ...account, sequence: String(BigInt(account.sequence) - 1n) }, ledger);
  }
  if (!lying || !answer.ok || !aboutPayment) return answer;
  if (lying === 'down') return new Response(null, { status: 503 });
  const lie = { successful: lying !== 'failed', result_xdr: { failed: REFUSED, paid: WENT_THROUGH, 'paid, no result': undefined }[lying] };
  return Response.json({ ...((await answer.json()) as object), ...lie }, ledger);
};
const send = Horizon.Server.prototype.submitTransaction;
/** The next sending reaches the ledger, and its answer is lost on the way back. */
const loseNextAnswer = (before: () => void = () => {}) => vi.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementationOnce(async function (this: Horizon.Server, ...args) {
  before();
  await send.apply(this, args).catch(() => {});
  throw new Error('socket hang up');
});

// --- one gift, and what became of it ---------------------------------------------------------------------------------
const hex = (bytes = 32) => randomBytes(bytes).toString('hex');
async function gift(kind: 'QR_EVENT' | 'REFUND' = 'QR_EVENT') {
  const wallet = Keypair.random().publicKey(), owner = kind === 'REFUND' ? wallet : Keypair.random().publicKey(), at = new Date(Date.now() - 3_600_000);
  const project = await prisma.project.create({ data: { name: 'Volunteer Night', kind: 'QR_EVENT', assetCode: 'XLM', budget: '3', status: 'ACTIVE', ownerWallet: owner } });
  const event = await prisma.qrEvent.create({ data: {
    projectId: project.id, eventType: 'POOL', poolSize: 1, amountAtomic: 30_000_000n, fundedAtomic: 30_000_000n, refundedAtomic: kind === 'REFUND' ? 30_000_000n : 0n, startAt: at, endAt: at,
    redemptionEndsAt: new Date(Date.now() + 3_600_000), graceMinutes: 0, redemptionMode: 'DURING_EVENT_AND_AFTER', timeZone: 'America/Toronto',
  } });
  const ticket = await prisma.qrCode.create({ data: { eventId: event.id, code: hex(5).toUpperCase(), status: 'USED' } });
  if (kind === 'REFUND') sim.ledger.friendbot(wallet); // the host's own wallet, which exists
  const claimId = kind === 'REFUND' ? event.id : ticket.id;
  // Due by this file's clock, which stands still: the database's own is a moment ahead of it.
  const { id } = await prisma.outbox.create({ data: { type: 'QR_PAYOUT', dedupeKey: 'qr_payout:' + claimId, runAfter: new Date(), payload: {
    recipient: wallet, amount: '3', amountAtomic: '30000000', assetCode: 'XLM', claimId, projectId: project.id, eventId: event.id, sponsorType: kind,
  } } });
  return { id, wallet, owner, eventId: event.id, ticketId: ticket.id };
}
type Gift = Awaited<ReturnType<typeof gift>>;
const row = ({ id }: Gift) => prisma.outbox.findUniqueOrThrow({ where: { id } });
const reading = async (one: Gift) => ((await row(one)).payload as { firstFailure?: { txHash: string; readAt: number } }).firstFailure;
/** What the wallet has from the app, what the event's books say, and the transaction on the ticket. */
async function ends(one: Gift) {
  const paid = Object.values(sim.ledger.state.transactions).filter((tx) => tx.successful && tx.sourceAccount === distribution.publicKey() && tx.operations.some((op) => op.to === one.wallet || op.account === one.wallet));
  const [event, ticket] = [await prisma.qrEvent.findUniqueOrThrow({ where: { id: one.eventId } }), await prisma.qrCode.findUniqueOrThrow({ where: { id: one.ticketId } })];
  return { payments: paid.map(({ hash }) => hash), booked: event.paidAtomic, refunded: event.refundedAtomic, ticketHash: ticket.claimTxHash };
}
/** The clock of the worker and of the ledger. It never goes back, also not from one test to the next: a ledger does not either. */
let time = 0;
const later = (ms: number) => { time = Math.max(time, Date.now()) + ms; vi.setSystemTime(time); };
/** A worker that knows nothing but the rows, as after a restart. */
const look = () => new OutboxWorker().tick();
const lookTwice = () => Promise.all([look(), look()]);
/**
 * What the rows say on the way. PAYMENTS_ONLY=1 leaves it out and judges each case by its end alone, the payments, the
 * books and the ticket: to see on older code, which keeps no first look, that a gift is paid twice there.
 */
const onTheWay = async (check: () => Promise<void> | void) => { if (!process.env.PAYMENTS_ONLY) await check(); };
const tryAgain = (one: Gift) => request(app).post('/api/outbox/' + one.id + '/retry');

describe.skipIf(!RUN_DB_TESTS)('the second look at a failed payment, on PostgreSQL', () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ng-second-reading-'));
    // @ts-expect-error The rig's simulated Horizon is plain JavaScript, started here in this process on a free loopback port.
    const { startSimHorizon } = await import('../../../scripts/rig/sim-horizon.mjs');
    sim = await startSimHorizon({ port: 0, stateFile: join(dir, 'ledger.json'), networkPassphrase: Networks.TESTNET });
    // Set before the worker is imported: it reads these when it loads.
    Object.assign(process.env, { HORIZON_URL: sim.url, NETWORK_PASSPHRASE: Networks.TESTNET, DISTRIBUTION_SECRET: distribution.secret(), USDC_PAYOUTS: 'false' });
    globalThis.fetch = service;
    sim.ledger.friendbot(distribution.publicKey());
    vi.resetModules();
    ({ prisma } = await import('../db/client.js'));
    ({ OutboxWorker } = await import('../jobs/outbox.js'));
    app = express().use(express.json()).use('/api/outbox', (await import('../routes/outbox.js')).default);
  }, 30_000);
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    later(0);
    lying = false;
    competing = undefined;
    alsoMisreportHistory = false;
    holdNext = undefined;
    await prisma.outbox.deleteMany();
    for (const name of ['log', 'warn', 'error'] as const) vi.spyOn(console, name).mockImplementation(() => {});
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
  afterAll(async () => {
    globalThis.fetch = realFetch;
    await sim?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await prisma?.$disconnect();
  });

  /** The payment went through, its answer was lost, and the first look is told that it failed. */
  async function wronglyFailed(kind?: 'QR_EVENT' | 'REFUND') {
    const one = await gift(kind);
    lying = 'failed';
    loseNextAnswer();
    await look();
    const { payments: [hash, ...more] } = await ends(one);
    expect([hash?.length, more]).toEqual([64, []]);
    const held = await row(one);
    await onTheWay(async () => {
      expect(await reading(one)).toMatchObject({ txHash: hash });
      expect([held.txHash, held.txXdr !== null, held.confirmedAt, held.failedAt, held.lockedBy, held.attempts]).toEqual([hash, true, null, null, null, 0]);
    });
    return { one, hash, bytes: held.txXdr };
  }
  /** Moves the ledger on, since the second look has to be at a later one. */
  const nextLedger = () => sim.ledger.friendbot(Keypair.random().publicKey());

  it.each(['QR_EVENT', 'REFUND'] as const)('%s: one wrong answer, and two workers at the second look: one payment, booked once', async (kind) => {
    const { one, hash } = await wronglyFailed(kind);
    nextLedger();
    later(9_000);
    // Looked at too early, as when the row is asked for by hand: the same answer again is no second look yet.
    await prisma.outbox.update({ where: { id: one.id }, data: { runAfter: new Date() } });
    await lookTwice();
    await onTheWay(async () => { expect(await row(one)).toMatchObject({ txHash: hash, confirmedAt: null, attempts: 0 }); });
    await prisma.outbox.update({ where: { id: one.id }, data: { runAfter: new Date() } });
    lying = false;
    later(3_000);
    await lookTwice();
    // The true answer contradicts the first one, so it has to be read twice as well.
    await onTheWay(async () => { expect(await row(one)).toMatchObject({ txHash: hash, confirmedAt: null, attempts: 0 }); });
    nextLedger();
    later(60_000);
    await lookTwice();
    expect(await reading(one)).toBeUndefined();
    expect((await row(one)).confirmedAt).not.toBeNull();
    // A refund goes to the event's owner. It was counted as returned when it was asked for, and is not counted again.
    const refund = kind === 'REFUND';
    expect(await ends(one)).toEqual({ payments: [hash], booked: refund ? 0n : 30_000_000n, refunded: refund ? 30_000_000n : 0n, ticketHash: refund ? null : hash });
    const { ownerWallet } = await prisma.project.findFirstOrThrow({ where: { qrEvent: { id: one.eventId } } });
    expect(one.wallet === ownerWallet).toBe(refund);
  });

  /** The payment went through, its answer was lost, the service was silent, and now the payment's time limit is over. */
  async function silentPastItsTime(kind?: 'QR_EVENT' | 'REFUND') {
    const one = await gift(kind);
    lying = 'down';
    loseNextAnswer();
    await look();
    const { payments: [hash, ...more] } = await ends(one);
    expect([hash?.length, more, (await row(one)).txHash]).toEqual([64, [], hash]);
    later(200_000);
    nextLedger();
    lying = 'out of time';
    return { one, hash };
  }

  it.each(['QR_EVENT', 'REFUND'] as const)('%s: history names a signed payment which never took the number', async kind => {
    const { one, hash } = await silentPastItsTime(kind);
    lying = false;
    const before = await row(one);
    const original = new Transaction(before.txXdr!, Networks.TESTNET);
    const account = new Account(distribution.publicKey(), (BigInt(original.sequence) - 1n).toString());
    const payment = new TransactionBuilder(account, { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: one.wallet, amount: '2', asset: Asset.native() }))
      .setTimeout(180).build();
    payment.sign(distribution);
    competing = { payment, ledger: sim.ledger.state.transactions[hash].ledger };
    await lookTwice();
    expect(competing).toBeUndefined();
    await onTheWay(async () => {
      const kept = await row(one);
      expect([kept.txHash, kept.txXdr === before.txXdr, kept.confirmedAt, kept.attempts]).toEqual([hash, true, null, 0]);
      expect(await reading(one)).toMatchObject({ txHash: hash, lastCompetitor: payment.hash().toString('hex') });
    });
    for (const ms of [12_000, 12_000, 60_000]) { nextLedger(); later(ms); await lookTwice(); }
    const refund = kind === 'REFUND';
    expect(await ends(one)).toEqual({ payments: [hash], booked: refund ? 0n : 30_000_000n, refunded: refund ? 30_000_000n : 0n, ticketHash: refund ? null : hash });
    expect(await reading(one)).toBeUndefined();
  });

  it.each(['QR_EVENT', 'REFUND'] as const)('%s: a payment that went through, and one look that calls its time over, told to two workers: one payment, booked once', async (kind) => {
    const { one, hash } = await silentPastItsTime(kind);
    await lookTwice();
    lying = false;
    await onTheWay(async () => {
      expect(await row(one)).toMatchObject({ txHash: hash, confirmedAt: null, failedAt: null, attempts: 0 });
      expect(await reading(one)).toMatchObject({ txHash: hash, resultHash: 'dead' });
    });
    for (const ms of [12_000, 12_000, 60_000]) { nextLedger(); later(ms); await lookTwice(); }
    const refund = kind === 'REFUND';
    expect(await ends(one)).toEqual({ payments: [hash], booked: refund ? 0n : 30_000_000n, refunded: refund ? 30_000_000n : 0n, ticketHash: refund ? null : hash });
    expect((await row(one)).confirmedAt).not.toBeNull();
  });

  it('the same look told to the host, who presses Try again twice at once: one payment, booked once', async () => {
    const { one, hash } = await silentPastItsTime();
    signedIn.wallet = one.owner;
    await prisma.outbox.update({ where: { id: one.id }, data: { failedAt: new Date() } });
    const told = (await Promise.all([tryAgain(one), tryAgain(one)])).map(({ body }) => body.outcome).sort();
    await onTheWay(async () => {
      expect(told).toEqual(['already_retrying', 'checking']);
      expect(await row(one)).toMatchObject({ txHash: hash, confirmedAt: null, failedAt: null });
    });
    lying = false;
    for (const ms of [12_000, 12_000, 60_000]) { nextLedger(); later(ms); await lookTwice(); }
    expect(await ends(one)).toEqual({ payments: [hash], booked: 30_000_000n, refunded: 0n, ticketHash: hash });
  });

  it('a payment that never arrived is replaced once, after two looks past its time limit', async () => {
    const one = await gift();
    vi.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementationOnce(async () => { throw new Error('socket hang up'); });
    await look();
    const first = (await row(one)).txHash!;
    later(200_000);
    nextLedger();
    await lookTwice();
    expect((await ends(one)).payments).toEqual([]);
    await onTheWay(async () => { expect(await row(one)).toMatchObject({ txHash: first, attempts: 0, failedAt: null }); });
    nextLedger();
    later(12_000);
    await lookTwice();
    later(60_000);
    await lookTwice();
    await paidAnew(one, first);
  });

  /** The payment failed on the ledger, and one look has seen it, or the service was down. */
  async function reallyFailed(seen = true) {
    const one = await gift();
    // The wallet is opened by somebody else in the moment of sending, so the opening of the account fails on the ledger.
    loseNextAnswer(() => sim.ledger.friendbot(one.wallet));
    lying = seen ? false : 'down';
    await look();
    lying = false;
    const failed = Object.values(sim.ledger.state.transactions).filter((tx) => !tx.successful && tx.operations.some((op) => op.to === one.wallet || op.account === one.wallet));
    expect([failed.length, (await ends(one)).payments]).toEqual([1, []]);
    const first = failed[0].hash;
    await onTheWay(async () => { expect((await reading(one))?.txHash).toBe(seen ? first : undefined); });
    return { one, first };
  }
  async function paidAnew(one: Gift, first: string) {
    const { payments, booked, ticketHash } = await ends(one);
    expect(payments).toHaveLength(1);
    expect(payments[0]).not.toBe(first);
    expect([booked, ticketHash, (await row(one)).txHash]).toEqual([30_000_000n, payments[0], payments[0]]);
    expect(await reading(one)).toBeUndefined();
  }

  it('a payment that did fail, and two workers at every look: one new payment, booked once', async () => {
    const { one, first } = await reallyFailed();
    nextLedger();
    later(12_000);
    await lookTwice();
    await onTheWay(async () => { expect(await row(one)).toMatchObject({ attempts: 1, lastError: 'payout_failed_on_ledger', txHash: null }); });
    later(3_000);
    await lookTwice();
    later(60_000);
    await lookTwice();
    await paidAnew(one, first);
  });

  it.each(['paid', 'paid, no result'] as const)('a payment that did fail, then one false "%s", told to two workers and to the host: nothing is booked, and the guest is paid once', async (lie) => {
    const { one, first } = await reallyFailed();
    signedIn.wallet = one.owner;
    nextLedger();
    lying = lie;
    later(12_000);
    await lookTwice();
    expect(await ends(one)).toEqual({ payments: [], booked: 0n, refunded: 0n, ticketHash: null });
    await onTheWay(async () => {
      expect(await row(one)).toMatchObject({ txHash: first, confirmedAt: null, attempts: 0 });
      expect(await reading(one)).toMatchObject({ txHash: first });
      await prisma.outbox.update({ where: { id: one.id }, data: { failedAt: new Date() } });
      expect((await tryAgain(one)).body.outcome).toBe(lie === 'paid' ? 'checking' : 'horizon_unavailable');
    });
    expect(await ends(one)).toEqual({ payments: [], booked: 0n, refunded: 0n, ticketHash: null });
    lying = false;
    await tryAgain(one);
    for (const ms of [12_000, 12_000, 12_000, 60_000]) { nextLedger(); later(ms); await lookTwice(); }
    await paidAnew(one, first);
  });

  /** The host presses Try again on a payment marked as failed, and the ledger's answer to this press is held up. */
  async function heldPress(one: Gift) {
    signedIn.wallet = one.owner;
    await prisma.outbox.update({ where: { id: one.id }, data: { failedAt: new Date() } });
    let release = () => {};
    holdNext = new Promise((resolve) => { release = resolve; });
    const answer = tryAgain(one).then((response) => response);
    await vi.waitFor(() => { if (holdNext) throw new Error('the press has not asked the ledger yet'); });
    return async () => { release(); const { status, body } = await answer; return [status, body.outcome]; };
  }

  it.each(['paid', 'paid, no result'] as const)('the host presses Try again twice, one press is held up, and only that one is told a false "%s": nothing is booked, and the guest is paid once', async (lie) => {
    const { one, first } = await reallyFailed(false);
    const late = await heldPress(one);
    expect((await tryAgain(one)).body.outcome).toBe('checking'); // It saw the failure and kept it.
    lying = lie;
    const told = await late();
    lying = false;
    expect(await ends(one)).toEqual({ payments: [], booked: 0n, refunded: 0n, ticketHash: null });
    // A success that names no result is no answer at all: the press is told that Stellar cannot be read.
    expect(told).toEqual(lie === 'paid' ? [400, 'already_retrying'] : [502, 'horizon_unavailable']);
    await onTheWay(async () => {
      expect(await row(one)).toMatchObject({ txHash: first, confirmedAt: null, failedAt: null });
      expect(await reading(one)).toMatchObject({ txHash: first });
    });
    for (const ms of [12_000, 12_000, 60_000]) { nextLedger(); later(ms); await lookTwice(); }
    await paidAnew(one, first);
  });

  it('a press held up until the new payment has been made cannot put the failed one in its place', async () => {
    const { one, first } = await reallyFailed(false);
    const late = await heldPress(one);
    expect((await tryAgain(one)).body.outcome).toBe('checking');
    for (const ms of [12_000, 12_000, 60_000]) { nextLedger(); later(ms); await lookTwice(); }
    await paidAnew(one, first);
    lying = 'paid';
    expect(await late()).toEqual([400, 'already_paid']);
    await paidAnew(one, first);
  });

  it('a payment that went through is found by both presses, also by the one held up, and booked once', async () => {
    const one = await gift();
    lying = 'down';
    loseNextAnswer();
    await look();
    lying = false;
    const { payments: [hash] } = await ends(one);
    const late = await heldPress(one);
    const { status, body } = await tryAgain(one);
    const told = await late();
    await onTheWay(async () => {
      expect([status, body.outcome, told]).toEqual([200, 'checking', [400, 'already_retrying']]); // One success is not enough, a first one neither.
      expect((await ends(one)).booked).toBe(0n);
    });
    nextLedger();
    later(12_000);
    await lookTwice();
    expect(await ends(one)).toEqual({ payments: [hash], booked: 30_000_000n, refunded: 0n, ticketHash: hash });
  });

  it('the host presses Try again twice at once, and a worker looks beside it, when the payment did fail: one new payment', async () => {
    const { one, first } = await reallyFailed();
    signedIn.wallet = one.owner;
    await prisma.outbox.update({ where: { id: one.id }, data: { failedAt: new Date() } });
    nextLedger();
    later(12_000);
    const [a, b] = await Promise.all([tryAgain(one), tryAgain(one), look()]);
    expect([a.status, b.status].filter((status) => status >= 500)).toEqual([]);
    await onTheWay(() => { expect([a.body.outcome, b.body.outcome]).toContain('requeued'); });
    for (const ms of [3_000, 60_000]) { later(ms); await lookTwice(); }
    await paidAnew(one, first);
  });

  it('the host presses Try again twice at once, and a worker looks beside it: the payment that went through is found, once', async () => {
    const { one, hash } = await wronglyFailed();
    signedIn.wallet = one.owner;
    await prisma.outbox.update({ where: { id: one.id }, data: { failedAt: new Date() } });
    nextLedger();
    later(12_000);
    lying = false;
    const [a, b] = await Promise.all([tryAgain(one), tryAgain(one), look()]);
    expect([a.status, b.status].filter((status) => status >= 500)).toEqual([]);
    // Paid, but one answer after a failure does not say so yet.
    await onTheWay(() => {
      expect([a.body.outcome, b.body.outcome]).toContain('checking');
      expect([a.body.outcome, b.body.outcome]).not.toContain('already_paid');
    });
    nextLedger();
    later(60_000);
    await lookTwice();
    expect(await ends(one)).toEqual({ payments: [hash], booked: 30_000_000n, refunded: 0n, ticketHash: hash });
  });

  it('the host presses Try again too early: the first look is kept, and the payment is still not signed again', async () => {
    const { one, hash, bytes } = await wronglyFailed();
    const before = await reading(one);
    signedIn.wallet = one.owner;
    await prisma.outbox.update({ where: { id: one.id }, data: { failedAt: new Date() } });
    nextLedger();
    later(4_000);
    expect((await tryAgain(one)).body.outcome).toBe('checking');
    await onTheWay(async () => {
      expect(await row(one)).toMatchObject({ txHash: hash, txXdr: bytes, failedAt: null });
      expect(await reading(one)).toEqual(before);
    });
    lying = false;
    later(12_000);
    await lookTwice();
    nextLedger();
    later(60_000);
    await lookTwice();
    expect(await ends(one)).toEqual({ payments: [hash], booked: 30_000_000n, refunded: 0n, ticketHash: hash });
  });

  it.each(['QR_EVENT', 'REFUND'] as const)('%s: repeated wrong failure is held until the lookup agrees with history', async kind => {
    const { one, hash, bytes } = await wronglyFailed(kind);
    for (let i = 0; i < 4; i++) {
      nextLedger();
      later(20_000);
      await lookTwice();
    }
    const held = await row(one);
    expect([held.txHash, held.txXdr === bytes, held.confirmedAt]).toEqual([hash, true, null]);
    expect((await ends(one)).payments).toEqual([hash]);
    lying = false;
    for (let i = 0; i < 3; i++) { nextLedger(); later(20_000); await lookTwice(); }
    const refund = kind === 'REFUND';
    expect(await ends(one)).toEqual({
      payments: [hash], booked: refund ? 0n : 30_000_000n, refunded: refund ? 30_000_000n : 0n, ticketHash: refund ? null : hash,
    });
    expect((await row(one)).confirmedAt).not.toBeNull();
  });

  it('both lookup and history misreport every payment to two workers: five payments, one more for two presses at once, and none once the truth is told', async () => {
    const one = await gift();
    signedIn.wallet = one.owner;
    lying = 'failed';
    alsoMisreportHistory = true;
    vi.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementation(async function (this: Horizon.Server, ...args) {
      await send.apply(this, args);
      throw new Error('socket hang up');
    });
    const untilStopped = async () => {
      for (let i = 0; i < 40 && !(await row(one)).failedAt && !(await row(one)).confirmedAt; i += 1) { await lookTwice(); nextLedger(); later(20_000); }
      return (await ends(one)).payments.length;
    };
    expect([await untilStopped(), (await row(one)).failedAt !== null]).toEqual([5, true]);
    const presses = await Promise.all([tryAgain(one), tryAgain(one)]);
    expect(presses.map(({ body }) => body.outcome).sort()).toEqual(['already_retrying', 'requeued']);
    expect([await untilStopped(), (await row(one)).lastError]).toEqual([6, 'payout_payment_limit']);
    expect((await ends(one)).booked).toBe(0n);
    lying = false;
    expect((await tryAgain(one)).body.outcome).toBe('requeued');
    expect(await untilStopped()).toBe(6);
    const { payments, booked, ticketHash } = await ends(one);
    expect([booked, ticketHash]).toEqual([30_000_000n, (await row(one)).txHash]);
    expect(payments).toContain(ticketHash);
  });

  it('three gifts, the first wrongly reported: the other two wait and are paid once each', async () => {
    const { one, hash } = await wronglyFailed();
    const others = [await gift(), await gift()];
    lying = 'failed';
    later(2_000);
    await lookTwice();
    await onTheWay(async () => { for (const other of others) expect((await ends(other)).payments).toEqual([]); });
    lying = false;
    nextLedger();
    for (let i = 0; i < 8; i += 1) { nextLedger(); later(10_000); await lookTwice(); }
    expect(await ends(one)).toEqual({ payments: [hash], booked: 30_000_000n, refunded: 0n, ticketHash: hash });
    for (const other of others) {
      const { payments, booked, ticketHash } = await ends(other);
      expect(payments).toHaveLength(1);
      expect([booked, ticketHash]).toEqual([30_000_000n, payments[0]]);
    }
  });
});
