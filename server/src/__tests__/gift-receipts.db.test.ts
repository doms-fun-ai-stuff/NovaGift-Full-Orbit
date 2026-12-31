import './setup';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Prisma, PrismaClient } from '@prisma/client';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The receipt mails (jobs/gift-receipts.ts) on PostgreSQL: who gets one, that nobody gets two, and that they hold up no
// payment. The payments that matter here are made by the real worker on the rig's simulated ledger, and the mails go
// through the real mail client to a mail server of this file, which can answer, refuse or keep silent.
// Only on the throwaway, migrated database of scripts/rehearsal/db-suites.mjs: every test starts with an empty Outbox.
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
const { clock, env } = vi.hoisted(() => ({
  clock: vi.fn(() => new Date()),
  env: { NODE_ENV: 'test', QR_BASE_URL: 'http://localhost:5173', APP_BASE_URL: 'http://localhost:5173', RESEND_API_KEY: 're_receipts_test', EMAIL_FROM: 'NovaGift Studio <studio@novagift.test>' },
}));
vi.mock('../lib/clock.js', () => ({ now: clock, clockOffsetMs: () => 0 }));
// The mail package keeps the address it finds when it is loaded, and in a run of all suites an earlier one has loaded it,
// with the address of the real service. So this file loads a copy of its own, once its own mail server's address is set.
vi.mock('resend', () => {
  const load = createRequire(import.meta.url);
  delete load.cache[load.resolve('resend')];
  return load('resend');
});
vi.mock('../config/env.js', () => ({ env }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const hex = (bytes = 32) => randomBytes(bytes).toString('hex');
const distribution = Keypair.random();
const ENV_KEYS = ['HORIZON_URL', 'NETWORK_PASSPHRASE', 'DISTRIBUTION_SECRET', 'USDC_PAYOUTS', 'RESEND_API_KEY', 'RESEND_BASE_URL', 'EMAIL_FROM'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

type LedgerOperation = { type: string; to?: string; account?: string };
type Sim = { url: string; close(): Promise<void>; ledger: {
  friendbot(address: string): unknown;
  state: { transactions: Record<string, { hash: string; successful: boolean; operations: LedgerOperation[] }> };
} };

let prisma: PrismaClient;
let sim: Sim;
let dir = '';
let OutboxWorker: typeof import('../jobs/outbox.js').OutboxWorker;
const job = () => import('../jobs/gift-receipts.js');
const look = async () => (await job()).runGiftReceipts();

// --- a mail server that answers, refuses, or takes the message and never answers -----------------------------------
type Delivered = { to: string; subject: string; html: string; text: string };
const post = { mode: 'answers' as 'answers' | 'refuses' | 'silent', /** How long an answer takes. */ delayMs: 0, delivered: [] as Delivered[], asked: 0, keys: [] as (string | undefined)[] };
let mailServer: Server;
/** No request of this file leaves the machine, whatever address a package kept from an earlier suite of the same process. */
const realFetch = globalThis.fetch;
const localFetch: typeof fetch = (input, init) => {
  const { hostname } = new URL(input instanceof Request ? input.url : String(input));
  return hostname === '127.0.0.1' ? realFetch(input, init) : Promise.reject(new Error('refused by the test: a request to ' + hostname));
};
function startMailServer(): Promise<string> {
  mailServer = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      post.asked += 1;
      post.keys.push(req.headers['idempotency-key'] as string | undefined);
      if (post.mode === 'silent') return;
      res.setHeader('Content-Type', 'application/json');
      if (post.mode === 'refuses') {
        res.writeHead(503).end(JSON.stringify({ statusCode: 503, name: 'application_error', message: 'away' }));
        return;
      }
      post.delivered.push(JSON.parse(body) as Delivered);
      const answer = JSON.stringify({ id: 'mail-' + post.delivered.length });
      setTimeout(() => res.writeHead(200).end(answer), post.delayMs);
    });
  });
  return new Promise((resolve) => mailServer.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + (mailServer.address() as AddressInfo).port)));
}

// --- one payment and what it pays for --------------------------------------------------------------------------------
type Kind = 'GIFT' | 'CLAIM_PASS' | 'QR_EVENT' | 'REFUND';
interface Options {
  kind?: Kind;
  /** null: a wallet gift without an address. */
  email?: string | null;
  boundWallet?: boolean;
  confirmedAt?: Date | null;
  payload?: Record<string, unknown>;
  row?: Partial<Prisma.OutboxUncheckedCreateInput>;
  name?: string;
  metadata?: Prisma.InputJsonValue | null;
}

/** A project with its ledger row, one pass, and the payment for it, as the routes and the worker leave them. Confirmed a minute ago unless told otherwise. */
async function payment(options: Options = {}) {
  const kind = options.kind ?? 'GIFT';
  const at = new Date(Date.now() - HOUR);
  const wallet = Keypair.random().publicKey();
  const locator = hex(16);
  const isGift = kind === 'GIFT';
  const project = await prisma.project.create({
    data: { name: options.name ?? (isGift ? 'Thank-you gifts' : 'Volunteer Night'), kind: isGift ? 'STANDARD' : 'QR_EVENT', assetCode: 'XLM', budget: '3', status: 'ACTIVE', ownerWallet: Keypair.random().publicKey() },
  });
  const metadata = options.metadata === undefined ? { senderName: 'Jules', note: 'For the long nights.' } : options.metadata;
  const event = await prisma.qrEvent.create({
    data: {
      projectId: project.id, eventType: isGift ? 'DIRECT' : 'POOL', poolSize: 1, amountAtomic: 30_000_000n, fundedAtomic: 30_000_000n,
      startAt: at, endAt: at, redemptionEndsAt: new Date(Date.now() + HOUR), graceMinutes: 0, redemptionMode: 'DURING_EVENT_AND_AFTER',
      timeZone: 'America/Toronto', ...(isGift && metadata !== null ? { metadata } : {}),
    },
  });
  const email = options.email === undefined ? 'friend-' + hex(6) + '@example.invalid' : options.email;
  const pass = await prisma.claimPass.create({
    data: {
      projectId: project.id, email, status: 'REDEEMED', reservedAmount: '3', expiresAt: new Date(Date.now() + HOUR), walletAddress: wallet,
      tokenHash: options.boundWallet ? 'bound:' + locator : hex(),
      ...(options.boundWallet ? { boundWallet: wallet, boundNetwork: Networks.TESTNET, boundLocator: locator } : {}),
    },
  });
  const ticket = isGift ? null : await prisma.qrCode.create({ data: { eventId: event.id, code: hex(5).toUpperCase(), status: 'USED' } });
  const claimId = kind === 'QR_EVENT' ? ticket!.id : kind === 'REFUND' ? event.id : pass.id;
  const confirmedAt = options.confirmedAt === undefined ? new Date(Date.now() - MINUTE) : options.confirmedAt;
  const payout = await prisma.outbox.create({
    data: {
      type: 'QR_PAYOUT', dedupeKey: 'qr_payout:' + claimId, confirmedAt, processedAt: confirmedAt, txHash: confirmedAt ? hex() : null,
      payload: {
        recipient: wallet, amount: '3', amountAtomic: '30000000', assetCode: 'XLM', claimId, projectId: project.id, eventId: event.id, sponsorType: kind,
        ...(confirmedAt ? { deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000' } : {}), ...options.payload,
      },
      ...options.row,
    },
  });
  return { payoutId: payout.id, email, wallet, passId: pass.id, projectId: project.id, eventId: event.id, ticketId: ticket?.id ?? null };
}
type Paid = Awaited<ReturnType<typeof payment>>;

const receipts = () => prisma.outbox.findMany({ where: { NOT: { type: 'QR_PAYOUT' } }, orderBy: { createdAt: 'asc' } });
const keysOf = async () => (await receipts()).map((row) => row.dedupeKey).sort();
const keys = (...paid: Paid[]) => paid.map((p) => 'receipt:' + p.payoutId).sort();
type MailJob = { template: string; to: string; data: { subject: string; html?: string; text?: string; body?: string } };
const mailOf = async (paid: Paid) => (await prisma.outbox.findUniqueOrThrow({ where: { dedupeKey: 'receipt:' + paid.payoutId } })).payload as unknown as MailJob;
/** Payments the ledger made to this wallet. */
const credits = (wallet: string) => Object.values(sim.ledger.state.transactions)
  .filter((tx) => tx.successful && tx.operations.some((op) => op.to === wallet || op.account === wallet)).length;
/** The rows a payment is made of, to show that no mail ever changed them. */
const moneyOf = async (paid: Paid) => ({
  payout: await prisma.outbox.findUniqueOrThrow({ where: { id: paid.payoutId } }),
  pass: await prisma.claimPass.findUnique({ where: { id: paid.passId } }),
  event: await prisma.qrEvent.findUnique({ where: { id: paid.eventId } }),
});

describe.skipIf(!RUN_DB_TESTS)('receipts by email, on PostgreSQL', () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ng-gift-receipts-'));
    // @ts-expect-error The rig's simulated Horizon is plain JavaScript, started here in this process on a free loopback port.
    const { startSimHorizon } = await import('../../../scripts/rig/sim-horizon.mjs');
    sim = await startSimHorizon({ port: 0, stateFile: join(dir, 'ledger.json'), networkPassphrase: Networks.TESTNET });
    // Set before the worker and the mail client are imported: they read these when they load.
    process.env.HORIZON_URL = sim.url;
    process.env.NETWORK_PASSPHRASE = Networks.TESTNET;
    process.env.DISTRIBUTION_SECRET = distribution.secret();
    process.env.USDC_PAYOUTS = 'false';
    process.env.RESEND_API_KEY = env.RESEND_API_KEY;
    process.env.RESEND_BASE_URL = await startMailServer();
    process.env.EMAIL_FROM = env.EMAIL_FROM;
    globalThis.fetch = localFetch;
    sim.ledger.friendbot(distribution.publicKey());
    vi.resetModules();
    ({ prisma } = await import('../db/client.js'));
    ({ OutboxWorker } = await import('../jobs/outbox.js'));
  }, 30_000);
  beforeEach(async () => {
    clock.mockImplementation(() => new Date());
    Object.assign(post, { mode: 'answers', delayMs: 0, delivered: [], asked: 0, keys: [] });
    await prisma.outbox.deleteMany();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => { vi.restoreAllMocks(); });
  afterAll(async () => {
    globalThis.fetch = realFetch;
    mailServer?.closeAllConnections();
    await new Promise<void>((resolve) => (mailServer ? mailServer.close(() => resolve()) : resolve()));
    await sim?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await prisma?.$disconnect();
  });

  // ---------------------------------------------------------------------------------------------------- who gets one
  it('one for an emailed gift and one for a saved spot, to the address on the pass, and no second at the next look', async () => {
    const gift = await payment();
    const spot = await payment({ kind: 'CLAIM_PASS' });
    expect(await look()).toMatchObject({ queued: 2, failed: 0 });
    for (const [paid, from] of [[gift, 'Jules'], [spot, 'Volunteer Night']] as const) {
      const row = await prisma.outbox.findUniqueOrThrow({ where: { dedupeKey: 'receipt:' + paid.payoutId } });
      const mail = row.payload as unknown as MailJob;
      expect([row.type, mail.template, mail.to, mail.data.subject]).toEqual(['EMAIL_SEND', 'gift_receipt', paid.email, 'Receipt: your gift from ' + from]);
      const { txHash } = await prisma.outbox.findUniqueOrThrow({ where: { id: paid.payoutId } });
      expect(mail.data.text).toContain('Transaction hash: ' + txHash);
      expect(mail.data.html).toContain(txHash);
    }
    expect((await mailOf(spot)).data.text).toContain('Time zone: America/Toronto');
    expect(await look()).toMatchObject({ queued: 0, failed: 0 });
    expect(await keysOf()).toEqual(keys(gift, spot));
  });

  it('none for a gift bound to a wallet, with an address or without one', async () => {
    await payment({ boundWallet: true });
    await payment({ boundWallet: true, email: null });
    const control = await payment();
    await look();
    expect(await keysOf()).toEqual(keys(control));
  });

  it('none for a ticket collected by scan, also when its invitation was mailed, and none for a refund', async () => {
    const scan = await payment({ kind: 'QR_EVENT' });
    const invitation = await prisma.outbox.create({
      data: { type: 'EMAIL_SEND', dedupeKey: 'qr_invite:' + scan.ticketId + ':sam@example.invalid', processedAt: new Date(), payload: { template: 'qr_invite', to: 'sam@example.invalid', data: { subject: 'You are invited' } } },
    });
    await payment({ kind: 'REFUND' });
    const control = await payment({ kind: 'CLAIM_PASS' });
    await look();
    expect(await keysOf()).toEqual([invitation.dedupeKey, ...keys(control)].sort());
  });

  it('none for a payment that is queued, submitted, failed, or without a transaction', async () => {
    await payment({ confirmedAt: null });
    await payment({ confirmedAt: null, row: { txHash: hex(), submittedAt: new Date() } });
    await payment({ confirmedAt: null, row: { txHash: hex(), submittedAt: new Date(), failedAt: new Date(), lastError: 'tx_failed' } });
    await payment({ row: { failedAt: new Date() } });
    await payment({ row: { txHash: null } });
    await payment({ row: { txHash: '' } });
    expect(await look()).toMatchObject({ queued: 0, failed: 0 });
    expect(await keysOf()).toEqual([]);
  });

  it('a day back in real time: 23 hours and 59 minutes gets one, 24 hours and 1 minute does not', async () => {
    const inside = await payment({ confirmedAt: new Date(Date.now() - 24 * HOUR + MINUTE) });
    await payment({ confirmedAt: new Date(Date.now() - 24 * HOUR - MINUTE) });
    await look();
    expect(await keysOf()).toEqual(keys(inside));
  });

  it('a rig whose business clock runs 26 hours ahead still sends it, and at once', async () => {
    clock.mockImplementation(() => new Date(Date.now() + 26 * HOUR));
    const gift = await payment();
    expect(await look()).toMatchObject({ queued: 1 });
    const row = await prisma.outbox.findUniqueOrThrow({ where: { dedupeKey: 'receipt:' + gift.payoutId } });
    expect(Math.abs(row.runAfter.getTime() - Date.now())).toBeLessThan(MINUTE);
  });

  // ------------------------------------------------------------------------------------------------------ never two
  it('looks at the same time queue each receipt once', async () => {
    const paid = await Promise.all(Array.from({ length: 8 }, () => payment()));
    const results = await Promise.all(Array.from({ length: 6 }, look));
    expect(results.reduce((sum, result) => sum + result.queued, 0)).toBe(8);
    expect(await keysOf()).toEqual(keys(...paid));
  });

  it('a key that is already there is left exactly as it is, delivered or not', async () => {
    const sent = await payment();
    const waiting = await payment();
    const before = await Promise.all([
      prisma.outbox.create({ data: { type: 'EMAIL_SEND', dedupeKey: 'receipt:' + sent.payoutId, processedAt: new Date(), payload: { template: 'gift_receipt', data: { body: 'removed after delivery' } } } }),
      prisma.outbox.create({ data: { type: 'EMAIL_SEND', dedupeKey: 'receipt:' + waiting.payoutId, attempts: 2, payload: { template: 'gift_receipt' } } }),
    ]);
    expect(await look()).toMatchObject({ queued: 0 });
    expect(await prisma.outbox.findMany({ where: { id: { in: before.map((row) => row.id) } }, orderBy: { attempts: 'asc' } })).toEqual(before);
  });

  // ---------------------------------------------------------------------------------------- many, and some that cannot
  it('more payments than one look takes: a few open at a time, and in the end one for each', async () => {
    const { MAX_OPEN_RECEIPTS } = await job();
    const paid: Paid[] = [];
    for (let i = 0; i < 2 * MAX_OPEN_RECEIPTS + 3; i++) paid.push(await payment({ confirmedAt: new Date(Date.now() - (60 - i) * 1000) }));
    const open = () => prisma.outbox.count({ where: { type: 'EMAIL_SEND', processedAt: null } });
    const deliver = () => prisma.outbox.updateMany({ where: { type: 'EMAIL_SEND', processedAt: null }, data: { processedAt: new Date() } });
    // The oldest payment is written to first, and nothing more is queued while those mails wait.
    expect(await look()).toMatchObject({ queued: MAX_OPEN_RECEIPTS });
    expect(await keysOf()).toEqual(keys(...paid.slice(0, MAX_OPEN_RECEIPTS)));
    expect(await look()).toMatchObject({ queued: 0 });
    expect(await open()).toBe(MAX_OPEN_RECEIPTS);
    await deliver();
    expect(await look()).toMatchObject({ queued: MAX_OPEN_RECEIPTS });
    await deliver();
    expect(await look()).toMatchObject({ queued: 3 });
    await deliver();
    expect(await look()).toMatchObject({ queued: 0 });
    expect(await keysOf()).toEqual(keys(...paid));
  });

  it('receipts that cannot be made are passed over, do not come first again, and leave no address in the log', async () => {
    const { MAX_OPEN_RECEIPTS } = await job();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const bad: Paid[] = [];
    // Older than the good ones, and more than one look can take.
    for (let i = 0; i < MAX_OPEN_RECEIPTS + 2; i++) bad.push(await payment({ confirmedAt: new Date(Date.now() - HOUR + i), payload: { deliveredAmountAtomic: 'three' } }));
    const good = [await payment(), await payment({ kind: 'CLAIM_PASS' })];
    expect(await look()).toMatchObject({ queued: 2, failed: bad.length });
    expect(await keysOf()).toEqual(keys(...good));
    // Named once each, by the payment's id and nothing else.
    const lines = error.mock.calls.map((call) => call.join(' '));
    expect(lines).toHaveLength(bad.length);
    for (const line of lines) expect(line).not.toMatch(/@|three|Jules/);
    const later = await payment();
    expect(await look()).toMatchObject({ queued: 1, failed: 0 });
    expect(await keysOf()).toEqual(keys(...good, later));
    expect(error).toHaveBeenCalledTimes(bad.length);
  });

  it('a database error that quotes the row leaves its code in the log and none of its words', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const paid = await payment();
    const create = prisma.outbox.createMany;
    prisma.outbox.createMany = (async (args: Prisma.OutboxCreateManyArgs) => {
      throw Object.assign(new Error('Invalid value in ' + JSON.stringify(args.data)), { code: 'P2000' });
    }) as never;
    try {
      expect(await look()).toMatchObject({ queued: 0, failed: 1 });
    } finally {
      prisma.outbox.createMany = create;
    }
    expect(error.mock.calls).toEqual([['[receipts] no receipt for payment ' + paid.payoutId + ': P2000']]);
  });

  it('a deleted project gets none and stops nobody; a gift with no ledger row, name or design still gets one', async () => {
    const deleted = await payment();
    await prisma.qrEvent.delete({ where: { id: deleted.eventId } });
    await prisma.project.delete({ where: { id: deleted.projectId } });
    const bare = await payment({ name: '', metadata: null });
    const noLedgerRow = await payment({ name: '' });
    await prisma.qrEvent.delete({ where: { id: noLedgerRow.eventId } });
    expect(await look()).toMatchObject({ queued: 2, failed: 0 });
    expect(await keysOf()).toEqual(keys(bare, noLedgerRow));
    for (const paid of [bare, noLedgerRow]) {
      expect((await mailOf(paid)).data.subject).toBe('Receipt: your gift');
      expect((await mailOf(paid)).data.text).toContain('Your gift was paid to the wallet below.');
    }
  });

  it('says what the ledger delivered: USDC with the XLM it came from, or XLM with the reason', async () => {
    const usdc = await payment({ payload: { requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '7462500' } });
    const xlm = await payment({ kind: 'CLAIM_PASS', payload: { requestedAsset: 'USDC', fallbackReason: 'no_trustline' } });
    await look();
    expect((await mailOf(usdc)).data.text).toMatch(/^Delivered: 0\.74625 USDC\nConverted from: 3 XLM$/m);
    const { text } = (await mailOf(xlm)).data;
    expect(text).toMatch(/^Delivered: 3 XLM\nSent to: /m);
    expect(text).toContain('Paid in XLM: the wallet had no USDC trustline when NovaGift tried the conversion.');
  });

  // ------------------------------------------------------------------------------------- with the worker and the ledger
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  /** One tick, and time for the receipts that no tick waits for: to show that nothing more is sent. */
  const tickAndSettle = async (worker: InstanceType<typeof OutboxWorker>) => { await worker.tick(); await sleep(250); };
  /** A payment the worker has still to make. */
  const queuedPayment = (options: Options = {}) => payment({ ...options, confirmedAt: null });

  it('the payment, a restart, the look, the mail: one payment, one mail, and its body is removed after delivery', async () => {
    const gift = await queuedPayment();
    await new OutboxWorker().tick();
    expect([credits(gift.wallet), await keysOf()]).toEqual([1, []]);
    const money = await moneyOf(gift);
    // The process ends here. Another one, which knows nothing of the payment, finds it.
    vi.resetModules();
    await (await import('../jobs/gift-receipts.js')).runGiftReceipts();
    await new (await import('../jobs/outbox.js')).OutboxWorker().tick();
    await vi.waitFor(async () => expect((await receipts())[0].processedAt).not.toBeNull());
    await look();
    await tickAndSettle(new OutboxWorker());
    expect(post.delivered.map((mail) => [mail.to, mail.subject])).toEqual([[gift.email, 'Receipt: your gift from Jules']]);
    expect(post.keys).toEqual(['receipt:' + gift.payoutId]);
    expect((await mailOf(gift)).data).toEqual({ subject: 'Receipt: your gift from Jules', body: 'removed after delivery' });
    expect(credits(gift.wallet)).toBe(1);
    expect(await moneyOf(gift)).toEqual(money);
  });

  it('the mail server away, then back: the payment is untouched, and one mail comes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const gift = await queuedPayment();
    const worker = new OutboxWorker();
    await worker.tick();
    const money = await moneyOf(gift);
    await look();
    const dueNow = () => prisma.outbox.updateMany({ where: { type: 'EMAIL_SEND' }, data: { runAfter: new Date() } });
    const tried = (attempts: number) => vi.waitFor(async () => expect(await receipts()).toMatchObject([{ attempts, lockedBy: null }]));
    post.mode = 'refuses';
    for (let attempt = 1; attempt <= 5; attempt++) {
      await dueNow();
      await worker.tick();
      await tried(attempt);
    }
    // The worker has given up after its five tries, as for every mail. The look takes it up again when it has rested.
    expect((await receipts())[0].failedAt).not.toBeNull();
    expect(await look()).toMatchObject({ queued: 0, again: 0 });
    post.mode = 'answers';
    await prisma.outbox.updateMany({ where: { type: 'EMAIL_SEND' }, data: { failedAt: new Date(Date.now() - 2 * MINUTE), createdAt: new Date(Date.now() - 3 * MINUTE) } });
    expect(await look()).toMatchObject({ queued: 0, again: 1 });
    await worker.tick();
    await vi.waitFor(async () => expect((await receipts())[0].processedAt).not.toBeNull());
    await look();
    await tickAndSettle(worker);
    expect(post.delivered).toHaveLength(1);
    expect(new Set(post.keys)).toEqual(new Set(['receipt:' + gift.payoutId]));
    expect(credits(gift.wallet)).toBe(1);
    expect(await moneyOf(gift)).toEqual(money);
  });

  it('the longer a receipt has been failing, the longer it rests, and never past the day of its payment', async () => {
    const [soon, rested, old] = [await payment(), await payment(), await payment()];
    const failed = (paid: Paid, createdAgo: number, failedAgo: number) => prisma.outbox.create({ data: {
      type: 'EMAIL_SEND', dedupeKey: 'receipt:' + paid.payoutId, attempts: 5, payload: { template: 'gift_receipt' }, lastError: 'away',
      createdAt: new Date(Date.now() - createdAgo), failedAt: new Date(Date.now() - failedAgo),
    } });
    await failed(soon, 2 * HOUR, 50 * MINUTE); // failing for 70 minutes, resting for 50
    await failed(rested, 2 * HOUR, 65 * MINUTE); // failing for 55, resting for 65
    await failed(old, 25 * HOUR, 24 * HOUR);
    expect(await look()).toMatchObject({ queued: 0, again: 1 });
    expect((await receipts()).filter((row) => row.failedAt === null).map((row) => [row.dedupeKey, row.attempts])).toEqual([['receipt:' + rested.payoutId, 0]]);
  });

  it('receipts take no payment\'s place: with ten older ones due, the first tick makes the same payments as without them', async () => {
    const { MAX_OPEN_RECEIPTS } = await job();
    /** Which of 25 due payments the first tick makes. One has no key, as an older row may, and one a key that looks like a receipt's. */
    const oddKeys = new Map([[3, null], [4, 'receipt:of-a-payment']]);
    const firstTick = async (withReceipts: boolean) => {
      await prisma.outbox.deleteMany();
      const due: Paid[] = [];
      for (let i = 0; i < 25; i++) due.push(await queuedPayment({ row: { runAfter: new Date(Date.now() - MINUTE), ...(oddKeys.has(i) ? { dedupeKey: oddKeys.get(i) } : {}) } }));
      if (withReceipts) {
        for (let i = 0; i < MAX_OPEN_RECEIPTS; i++) await payment();
        expect(await look()).toMatchObject({ queued: MAX_OPEN_RECEIPTS });
        await prisma.outbox.updateMany({ where: { type: 'EMAIL_SEND' }, data: { runAfter: new Date(Date.now() - HOUR) } });
      }
      await new OutboxWorker().tick();
      return Promise.all(due.map(async (paid) => (await moneyOf(paid)).payout.confirmedAt !== null));
    };
    const without = await firstTick(false);
    expect(without).toEqual(Array.from({ length: 25 }, (_, i) => i < 20));
    expect(await firstTick(true)).toEqual(without);
    // Beside them two receipts and no more: what comes of a mail is written over the payments' own database connections.
    await vi.waitFor(async () => expect((await receipts()).filter((row) => row.processedAt)).toHaveLength(2));
    expect([post.asked, (await receipts()).filter((row) => row.lockedBy).length]).toEqual([2, 0]);
  }, 60_000);

  /**
   * The worker's next look for receipts reads its rows at once, and gets them only when the function returned here is
   * called. No spy: Prisma's client loses a method that a spy gives back.
   */
  function holdNextLook(): () => void {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const read = prisma.outbox.findMany as unknown as (args?: Prisma.OutboxFindManyArgs) => Promise<unknown>;
    let held = false;
    prisma.outbox.findMany = (async (args?: Prisma.OutboxFindManyArgs) => {
      const rows = await read(args);
      if (!held && args?.take && JSON.stringify(args.where?.dedupeKey ?? null).includes('receipt:')) {
        held = true;
        await released;
      }
      return rows;
    }) as never;
    letGo = () => { release(); prisma.outbox.findMany = read as never; };
    return letGo;
  }
  let letGo = () => {};
  afterEach(() => letGo());
  const within = (ms: number, work: Promise<unknown>) =>
    Promise.race([work, sleep(ms).then(() => { throw new Error('still waiting after ' + ms + ' ms'); })]);

  it('a look for receipts that does not come back holds up no tick, no next poll and no payment', async () => {
    const gift = await payment();
    await look();
    const release = holdNextLook();
    const worker = new OutboxWorker();
    try {
      await within(1_500, worker.start());
      const behind = await queuedPayment();
      await vi.waitFor(async () => expect((await moneyOf(behind)).payout.confirmedAt).not.toBeNull(), { timeout: 5_000 });
      expect(post.asked).toBe(0); // the look is still open, and no second one has begun
    } finally {
      release();
      worker.stop();
    }
    await vi.waitFor(() => expect(post.keys).toEqual(keys(gift)));
  }, 15_000);

  it('a look that is still open when the next ticks come: each receipt is sent once', async () => {
    const { MAX_OPEN_RECEIPTS } = await job();
    const paid: Paid[] = [];
    for (let i = 0; i < MAX_OPEN_RECEIPTS; i++) paid.push(await payment());
    await look();
    post.delayMs = 300;
    const release = holdNextLook();
    const worker = new OutboxWorker();
    for (let i = 0; i < 2; i++) await within(1_500, worker.tick());
    await sleep(100);
    release();
    await vi.waitFor(async () => {
      await worker.tick();
      expect((await receipts()).every((row) => row.processedAt)).toBe(true);
    }, { timeout: 8_000 });
    expect([...post.keys].sort()).toEqual(keys(...paid));
  }, 15_000);

  it.each(['is held', 'is refused'])('a release of old receipt locks that %s leaves the tick and its payment alone, and a stale receipt is still sent', async (trouble) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const gift = await payment();
    await look();
    await prisma.outbox.updateMany({ where: { type: 'EMAIL_SEND' }, data: { lockedBy: 'a worker that stopped', lockedAt: new Date(Date.now() - 2 * MINUTE) } });
    const due = await queuedPayment();
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const write = prisma.outbox.updateMany as unknown as (args: Prisma.OutboxUpdateManyArgs) => Promise<unknown>;
    // Every write that takes old locks off receipts: not the repair of confirmed payouts, and not a release that names the other jobs.
    prisma.outbox.updateMany = (async (args: Prisma.OutboxUpdateManyArgs) => {
      if (args.where?.lockedAt && args.where.type !== 'QR_PAYOUT' && !args.where.OR) {
        if (trouble === 'is refused') throw new Error('refused by the test');
        await released;
      }
      return write(args);
    }) as never;
    letGo = () => { release(); prisma.outbox.updateMany = write as never; };
    const worker = new OutboxWorker();
    await within(1_500, worker.tick());
    expect((await moneyOf(due)).payout.confirmedAt).not.toBeNull();
    expect(post.asked).toBe(0);
    letGo();
    await vi.waitFor(async () => { await worker.tick(); expect(post.keys).toEqual(keys(gift)); }, { timeout: 5_000 });
  }, 15_000);

  const lockedAgo = (ms: number, data: Prisma.OutboxUpdateManyMutationInput = {}) =>
    prisma.outbox.updateMany({ where: { type: 'EMAIL_SEND' }, data: { ...data, lockedAt: new Date(Date.now() - ms) } });

  it('with no payment waiting, receipts with old locks are sent, and give their places to the next ones', async () => {
    const { MAX_OPEN_RECEIPTS } = await job();
    for (let i = 0; i < MAX_OPEN_RECEIPTS; i++) await payment();
    await look();
    await lockedAgo(2 * MINUTE, { lockedBy: 'a worker that stopped' });
    const eleventh = await payment();
    expect(await look()).toMatchObject({ queued: 0 }); // the old locks keep all ten places
    const worker = new OutboxWorker();
    await vi.waitFor(async () => { await worker.tick(); expect(post.delivered).toHaveLength(MAX_OPEN_RECEIPTS); }, { timeout: 8_000 });
    await vi.waitFor(async () => expect((await receipts()).every((row) => row.processedAt && !row.lockedBy)).toBe(true));
    expect(await look()).toMatchObject({ queued: 1 });
    expect(await keysOf()).toContain('receipt:' + eleventh.payoutId);
  }, 15_000);

  it('after a restart, the receipt that the stopped worker had locked is sent once by the next worker', async () => {
    const gift = await payment();
    await look();
    // The first worker locks the receipt and ends there: it never reads back what it locked.
    const read = prisma.outbox.findMany as unknown as (args?: Prisma.OutboxFindManyArgs) => Promise<unknown>;
    prisma.outbox.findMany = ((args?: Prisma.OutboxFindManyArgs) => (args?.where?.lockedBy ? new Promise(() => {}) : read(args))) as never;
    letGo = () => { prisma.outbox.findMany = read as never; };
    const stopped = new OutboxWorker();
    await stopped.tick();
    await vi.waitFor(async () => expect((await receipts())[0].lockedBy).toBe(stopped.id));
    letGo();
    const next = new OutboxWorker();
    expect(next.id).not.toBe(stopped.id);
    await tickAndSettle(next);
    expect(post.asked).toBe(0); // a lock younger than a minute may still be at work
    await lockedAgo(MINUTE + 1_000);
    await tickAndSettle(next);
    expect(post.keys).toEqual(keys(gift));
    expect((await receipts())[0]).toMatchObject({ lockedBy: null, processedAt: expect.any(Date) });
  });

  it('a mail server that never answers holds up no payment', async () => {
    const { MAX_OPEN_RECEIPTS } = await job();
    for (let i = 0; i < MAX_OPEN_RECEIPTS + 5; i++) await payment();
    await look();
    post.mode = 'silent';
    const worker = new OutboxWorker();
    // The first ticks are the ones that ask the silent server, two receipts at a look, so none of them must wait for it.
    let slowest = 0;
    const tick = async () => { const started = Date.now(); await worker.tick(); slowest = Math.max(slowest, Date.now() - started); };
    await vi.waitFor(async () => { await tick(); expect(post.asked).toBe(MAX_OPEN_RECEIPTS); }, { timeout: 10_000 });
    const behind = [await queuedPayment(), await queuedPayment({ kind: 'QR_EVENT' })];
    await tick();
    expect(slowest).toBeLessThan(5_000);
    for (const paid of behind) expect((await moneyOf(paid)).payout.confirmedAt).not.toBeNull();
    // Nor is any of the silent ones asked a second time while it waits.
    expect(post.asked).toBe(MAX_OPEN_RECEIPTS);
  }, 30_000);
});
