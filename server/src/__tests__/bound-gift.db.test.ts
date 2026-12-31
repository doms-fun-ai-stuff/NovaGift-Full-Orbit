import './setup';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { PrismaClient } from '@prisma/client';
import { Account, Asset, Keypair, Memo, MuxedAccount, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { raceBehindLock, waitForBlocked } from './helpers/db-race.js';

// Bound gifts (feature 04, rules G1 to G15) on real PostgreSQL through the real routes, with the rig's simulated
// ledger answering every Horizon call, so each wallet exists (or not) on a ledger and each payment can be observed.
// Only on the throwaway, migrated database of scripts/rehearsal/db-suites.mjs. No public network, mail or wallet.
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
const { clock, mail } = vi.hoisted(() => ({ clock: vi.fn(), mail: vi.fn(async () => ({ success: true })) }));
vi.mock('../lib/clock.js', () => ({ now: clock }));
vi.mock('../config/env.js', () => ({ env: { QR_BASE_URL: 'http://localhost:5173', APP_BASE_URL: 'http://localhost:5173' } }));
vi.mock('../lib/email.js', () => ({ sendEmail: mail }));
vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});

const NETWORK = Networks.TESTNET;
const OTHER_NETWORK = 'Public Global Stellar Network ; September 2015';
const WEB = 'http://localhost:5173';
const HOUR = 3_600_000;
const NOTE = 'For the long nights. Thank you.';
const GENERIC = { access: 'sign_in', message: 'A gift is waiting. Sign in with the wallet it was sent to.' };
const SIGN_IN = { error: 'sign_in_required', message: 'Sign in with the wallet this gift was sent to.' };
const NOT_FOUND = { error: 'pass_not_found', message: 'Claim Pass not found or expired' };
/** A postcard that is no longer issued: only in rows this file writes itself, as an earlier gift has it. */
const presentation = { version: 1, assetVersion: 2, wrap: 'card', skin: 'signature', reveal: 'unfold', celebration: 'confetti' };
/** What a gift made through the routes carries: a free postcard of today's collection. */
const issued = { ...presentation, assetVersion: 3, skin: 'silver' };
const hex = (bytes = 32) => randomBytes(bytes).toString('hex');
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const stroops = (xlm: string) => (BigInt(Math.round(Number(xlm) * 1e7))).toString();
const distribution = Keypair.random();

type Sim = { url: string; close(): Promise<void>; ledger: {
  friendbot(address: string): unknown; submit(xdr: string): { kind: string; record?: { hash: string } };
  account(id: string): { balance: string; sequence: string } | null;
  state: { accounts: Record<string, unknown>; transactions: Record<string, SimTx> };
} };
type SimTx = { hash: string; successful: boolean; sourceAccount: string; feeCharged: string;
  operations: { type: string; to?: string; account?: string; amount?: string; starting_balance?: string }[] };
type Headers = Record<string, string>;

let prisma: PrismaClient;
let app: express.Express;
let sim: Sim;
let dir = '';
let offset = 0;
let mint: (wallet: string) => string;
let confirmPayout: typeof import('../lib/payout-reconcile.js').confirmPayout;
let OutboxWorker: typeof import('../jobs/outbox.js').OutboxWorker;
let redeemPass: typeof import('../routes/qr.js').redeemPass;
const savedSetting = process.env.BOUND_GIFTS;

/** The setting under test. It is read on each request, so a test may flip it between two calls. */
const setting = (on: boolean) => { process.env.BOUND_GIFTS = on ? 'true' : 'false'; };
const session = (wallet: string): Headers => ({ Authorization: 'Bearer ' + mint(wallet) });
const expiredSession = (wallet: string): Headers => ({
  Authorization: 'Bearer ' + jwt.sign({ sub: wallet, network: NETWORK }, process.env.JWT_SECRET as string, { expiresIn: -60 }),
});
const signedOut: Headers = {};
const advance = (ms: number) => { offset += ms; };

/** The new routes and their library. Loaded on first use, so each test that needs them fails by name until they exist. */
let boundRoutes: Promise<unknown> | undefined;
async function withBoundRoutes() {
  boundRoutes ??= import('../routes/bound-gift.js').then((module) => { app.use('/api/bound-gifts', module.default); });
  await boundRoutes;
}

/** A real payment on the simulated ledger: the sender funds the project with the memo the server asked for. */
function pay(from: Keypair, memo: string, amount: string): string {
  const source = sim.ledger.account(from.publicKey());
  if (!source) throw new Error('the paying account is not on the simulated ledger');
  const tx = new TransactionBuilder(new Account(from.publicKey(), source.sequence), { fee: '100', networkPassphrase: NETWORK })
    .addOperation(Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount }))
    .addMemo(Memo.text(memo)).setTimeout(60).build();
  tx.sign(from);
  const outcome = sim.ledger.submit(tx.toEnvelope().toXDR('base64'));
  if (outcome.kind !== 'included' || !outcome.record) throw new Error('the simulated ledger refused the deposit');
  return outcome.record.hash;
}

/** The ledger observer: every successful credit of XLM to an address, read from the ledger's own records. */
function credits(address: string) {
  return Object.values(sim.ledger.state.transactions).filter((tx) => tx.successful).flatMap((tx) =>
    tx.operations.flatMap((op) => {
      if (op.type === 'payment' && op.to === address) return [{ hash: tx.hash, from: tx.sourceAccount, amount: op.amount as string, fee: tx.feeCharged }];
      if (op.type === 'create_account' && op.account === address) {
        return [{ hash: tx.hash, from: tx.sourceAccount, amount: op.starting_balance as string, fee: tx.feeCharged }];
      }
      return [];
    }));
}
const balance = (address: string) => BigInt(sim.ledger.account(address)?.balance ?? '0');

type GiftOptions = { amount?: string; email?: string; onLedger?: boolean; minutes?: number; jules?: Keypair; maya?: Keypair };

/** Jules's project with Maya as its one bound recipient, prepared and funded on the ledger, not yet sent. */
async function fundedDraft(options: GiftOptions = {}) {
  await withBoundRoutes();
  setting(true);
  const amount = options.amount ?? '3';
  const jules = options.jules ?? Keypair.random();
  const maya = options.maya ?? Keypair.random();
  if (!sim.ledger.account(jules.publicKey())) sim.ledger.friendbot(jules.publicKey());
  if (options.onLedger !== false && !sim.ledger.account(maya.publicKey())) sim.ledger.friendbot(maya.publicKey());
  const asJules = session(jules.publicKey());
  const key = 'gift-' + hex(8);
  const create = () => request(app).post('/api/qr/projects').set(asJules).set('Idempotency-Key', key)
    .send({ name: 'For Maya', assetCode: 'XLM', budget: amount });
  const project = (await create().expect(200)).body.project as { id: string };
  const base = '/api/qr/projects/' + project.id;
  const fields = {
    projectId: project.id, name: 'Maya', amount, wallet: maya.publicKey(), network: NETWORK,
    ...(options.email ? { email: options.email } : {}),
  };
  const addRecipient = () => request(app).post('/api/recipients').set(asJules).send(fields);
  const recipient = (await addRecipient().expect(200)).body.recipient as { id: string };
  const prepared = await request(app).post(base + '/standard/prepare').set(asJules)
    .send({ note: NOTE, senderName: 'Jules', presentation: issued }).expect(200);
  const depositHash = pay(jules, prepared.body.funding.deposit.memo, amount);
  await request(app).post(base + '/deposits').set(asJules).send({ txHash: depositHash }).expect(200);
  const expected = [{ email: options.email ?? '', amountAtomic: stroops(amount), wallet: maya.publicKey(), network: NETWORK }];
  const send = (body: object = {}) => request(app).post(base + '/standard/send').set(asJules)
    .send({ expected, ...(options.minutes ? { expiresInMinutes: options.minutes } : {}), ...body });
  const funding = async () => (await request(app).get(base + '/funding').set(asJules).expect(200)).body.funding;
  const passes = () => prisma.claimPass.findMany({ where: { projectId: project.id } });
  return {
    jules, maya, asJules, asMaya: session(maya.publicKey()), projectId: project.id, recipientId: recipient.id, amount,
    key, create, addRecipient, send, funding, passes, depositHash, base,
    refund: (headers: Headers = asJules, body: object = {}) => request(app).post(base + '/refund').set(headers).send(body),
    record: (headers: Headers = asJules) => request(app).get('/api/bound-gifts/sent/' + project.id).set(headers),
    project: (headers: Headers = asJules) => request(app).get(base).set(headers),
  };
}

/** The same, sent: one bound gift waiting for Maya, with every call a test makes on it. */
async function boundGift(options: GiftOptions = {}) {
  const draft = await fundedDraft(options);
  const sent = await draft.send().expect(200);
  const [pass] = await draft.passes();
  const locator = pass.boundLocator as string;
  const path = '/api/bound-gifts/' + locator;
  return {
    ...draft, sent: sent.body, passId: pass.id, locator, path, link: WEB + '/gift/' + locator,
    open: (headers: Headers) => request(app).get(path).set(headers),
    collect: (headers: Headers, body: object = {}) => request(app).post(path + '/collect').set(headers).send(body),
    replyState: (headers: Headers) => request(app).get(path + '/reply').set(headers),
    reply: (headers: Headers, text = 'Thank you, Jules!') => request(app).post(path + '/reply').set(headers).send({ text }),
    /** The organizer's older release route, which ends a pass that has not been collected. */
    release: (headers: Headers = draft.asJules) => request(app).post(draft.base + '/claim-passes/' + pass.id + '/revoke').set(headers).send({}),
    job: () => prisma.outbox.findUnique({ where: { dedupeKey: 'qr_payout:' + pass.id } }),
    pass: () => prisma.claimPass.findUniqueOrThrow({ where: { id: pass.id }, include: { tokens: true, thankYou: true } }),
  };
}
type Gift = Awaited<ReturnType<typeof boundGift>>;

/** Settles the gift's payout as the worker does once the ledger has it (the worker itself runs in the race test). */
async function settle(gift: Gift) {
  const job = await gift.job();
  if (!job) throw new Error('no payout job to settle');
  expect(await confirmPayout(prisma, job, hex())).toBe(true);
}

/** A bound gift written straight into the database: for a stored network or a token no route would ever create. */
async function storedBoundGift(fields: { wallet: string; network?: string; tokenHash?: string; status?: 'ISSUED' | 'REDEEMED'; more?: object }) {
  const owner = Keypair.random().publicKey();
  const locator = hex(16);
  const at = new Date(Date.now() - 60_000);
  const expiresAt = new Date(Date.now() + HOUR);
  const { id: projectId } = await prisma.project.create({
    data: { name: 'Stored bound gift', kind: 'STANDARD', ownerWallet: owner, status: 'ACTIVE', assetCode: 'XLM', budget: '3', issueAt: at },
  });
  await prisma.qrEvent.create({
    data: {
      projectId, eventType: 'DIRECT', poolSize: 1, startAt: at, endAt: at, redemptionEndsAt: expiresAt, graceMinutes: 0,
      redemptionMode: 'DURING_EVENT_AND_AFTER', metadata: { senderName: 'Jules', note: NOTE, presentation },
      amountAtomic: 30_000_000n, fundedAtomic: 30_000_000n,
    },
  });
  const pass = await prisma.claimPass.create({
    data: {
      projectId, email: null, tokenHash: fields.tokenHash ?? 'bound:' + locator, status: fields.status ?? 'ISSUED',
      reservedAmount: '3', issuedAt: at, expiresAt, boundWallet: fields.wallet, boundNetwork: fields.network ?? NETWORK,
      boundLocator: locator, ...fields.more,
    },
  });
  await prisma.recipient.create({
    data: { projectId, name: 'Maya', wallet: fields.wallet, amount: '3', assetCode: 'XLM', status: 'ISSUED', claimPassId: pass.id,
      metadata: { bound: { network: fields.network ?? NETWORK } } },
  });
  return { projectId, passId: pass.id, locator, owner, path: '/api/bound-gifts/' + locator };
}

/** Every row a gift's money or privacy depends on, to prove that a refused call changed nothing. */
async function rowsOf(projectId: string) {
  const project = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    include: { recipients: true, claimPasses: { include: { tokens: true, thankYou: true } }, qrEvent: { include: { deposits: true } } },
  });
  const jobs = await prisma.outbox.findMany({ where: { payload: { path: ['projectId'], equals: projectId } }, orderBy: { id: 'asc' } });
  const notices = await prisma.notification.count({ where: { walletAddress: project.ownerWallet ?? '' } });
  return { project, jobs, notices };
}
async function expectUnchanged(projectId: string, before: Awaited<ReturnType<typeof rowsOf>>) {
  const after = await rowsOf(projectId);
  for (const key of Object.keys(before) as (keyof typeof before)[]) {
    expect(isDeepStrictEqual(after[key], before[key]), key + ' changed').toBe(true);
  }
}

/** The older routes, called with a value in the place of a gift link's token. */
function olderRoutes(value: string, wallet: string) {
  return [
    request(app).get('/api/qr/passes/' + value),
    request(app).post('/api/qr/passes/' + value + '/redeem').send({ wallet }),
    request(app).get('/api/qr/payout-options').query({ token: value, address: wallet }),
  ];
}

describe.skipIf(!RUN_DB_TESTS)('bound gifts on PostgreSQL', () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ng-bound-gift-'));
    // @ts-expect-error The rig's simulated Horizon is plain JavaScript, started here in this process on a free loopback port.
    const { startSimHorizon } = await import('../../../scripts/rig/sim-horizon.mjs');
    sim = await startSimHorizon({ port: 0, stateFile: join(dir, 'ledger.json'), networkPassphrase: NETWORK });
    // Set before any route or the worker is imported: several modules read these when they load.
    process.env.HORIZON_URL = sim.url;
    process.env.NETWORK_PASSPHRASE = NETWORK;
    process.env.DISTRIBUTION_SECRET = distribution.secret();
    process.env.JWT_SECRET = hex();
    process.env.USDC_PAYOUTS = 'false';
    process.env.MIN_XLM_ACTIVATION = '3';
    sim.ledger.friendbot(distribution.publicKey());
    ({ prisma } = await import('../db/client.js'));
    mint = (await import('../lib/jwt.js')).mintSession;
    ({ confirmPayout } = await import('../lib/payout-reconcile.js'));
    ({ OutboxWorker } = await import('../jobs/outbox.js'));
    ({ redeemPass } = await import('../routes/qr.js'));
    app = express().use(express.json())
      .use('/api/qr', (await import('../routes/standard.js')).default)
      .use('/api/qr', (await import('../routes/qr.js')).default)
      .use('/api/recipients', (await import('../routes/recipients.js')).default)
      .use('/api/thanks', (await import('../routes/thanks.js')).default);
  }, 30_000);
  beforeEach(() => {
    offset = 0;
    clock.mockImplementation(() => new Date(Date.now() + offset));
    mail.mockClear();
    setting(false);
  });
  afterAll(async () => {
    if (savedSetting === undefined) delete process.env.BOUND_GIFTS;
    else process.env.BOUND_GIFTS = savedSetting;
    await sim?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    await prisma?.$disconnect();
  });

  describe('choosing a gift by username', () => {
    const namedProject = async (count: number, discoverable = true) => {
      setting(true);
      vi.stubEnv('VERIFIED_NAMES', 'true');
      const { mintSession } = await import('../lib/jwt.js');
      const { normalizeName } = await import('../lib/verified-names.js');
      const jules = Keypair.random();
      sim.ledger.friendbot(jules.publicKey());
      const headers = { Authorization: 'Bearer ' + mintSession(jules.publicKey(), 'active') };
      const budget = String(count * 3);
      const created = await request(app).post('/api/qr/projects').set(headers)
        .send({ name: 'For Maya', assetCode: 'XLM', budget }).expect(200);
      const projectId = created.body.project.id as string;
      const rows = [];
      for (let i = 0; i < count; i++) {
        const wallet = Keypair.random().publicKey();
        sim.ledger.friendbot(wallet);
        const username = 'Maya_' + hex(6);
        await prisma.verifiedName.create({ data: {
          network: NETWORK, name: username, normalized: normalizeName(username), wallet, discoverable,
        } });
        rows.push({ projectId, wallet, network: NETWORK, username, amount: '3', name: 'Maya' });
      }
      return { jules, headers, budget, projectId, rows };
    };

    afterEach(() => vi.unstubAllEnvs());

    it('B-2 adding after lookup is switched off leaves the project untouched', async () => {
      const { projectId, headers, rows } = await namedProject(1);
      await prisma.verifiedName.updateMany({ where: { wallet: rows[0].wallet }, data: { discoverable: false } });
      const before = await rowsOf(projectId);
      const answer = await request(app).post('/api/recipients').set(headers).send(rows[0]);
      expect(answer.body.error).toBe('username_changed');
      expect(await prisma.recipient.count({ where: { projectId } })).toBe(0);
      await expectUnchanged(projectId, before);
    });

    it.each(['single', 'bulk'])('waits for an uncommitted visibility change before adding by username (%s)', async route => {
      const { projectId, headers, rows } = await namedProject(1);
      const { PrismaClient } = await import('@prisma/client');
      const blocker = new PrismaClient();
      // Give the shared account reader room for this addition.
      await new Promise(resolve => setTimeout(resolve, 1050));
      const { projectId: id, ...recipient } = rows[0];
      const add = route === 'single'
        ? request(app).post('/api/recipients').set(headers).send(rows[0])
        : request(app).post('/api/recipients/bulk').set(headers).send({ projectId: id, recipients: [recipient] });
      let answer: Promise<request.Response> | undefined;
      try {
        await blocker.$transaction(async tx => {
          const hidden = await tx.verifiedName.updateMany({
            where: { network: NETWORK, wallet: recipient.wallet }, data: { discoverable: false },
          });
          expect(hidden.count).toBe(1);
          // Ordinary reads still see the public name. Only the locked recheck must wait.
          answer = Promise.resolve(add.timeout({ deadline: 10_000 }));
          await waitForBlocked(tx, 1);
          expect(await tx.recipient.count({ where: { projectId } })).toBe(0);
        }, { timeout: 10_000 });
      } finally {
        await blocker.$disconnect();
        await answer;
      }
      const result = await answer;
      expect([result?.status, result?.body.error]).toEqual([409, 'username_changed']);
      expect(await prisma.recipient.count({ where: { projectId } })).toBe(0);
    }, 20_000);

    async function ready(count = 1) {
      const { jules, headers, budget, projectId, rows } = await namedProject(count);
      const base = '/api/qr/projects/' + projectId;
      for (let i = 0; i < count; i++) {
        // Only adds use the identity budget. Leave room for two starts per second.
        if (i % 2 === 0) await new Promise(resolve => setTimeout(resolve, 1050));
        await request(app).post('/api/recipients').set(headers).send(rows[i]).expect(200);
      }
      const prepared = await request(app).post(base + '/standard/prepare').set(headers).send({}).expect(200);
      const txHash = pay(jules, prepared.body.funding.deposit.memo, budget);
      await request(app).post(base + '/deposits').set(headers).send({ txHash }).expect(200);
      const expected = rows.map(({ wallet, network, username }) => ({ wallet, network, username, email: '', amountAtomic: stroops('3') }));
      const send = (shown: object[] = expected) => request(app).post(base + '/standard/send').set(headers).send({ expected: shown });
      const funding = async () => (await request(app).get(base + '/funding').set(headers).expect(200)).body.funding;
      const passes = () => prisma.claimPass.findMany({ where: { projectId } });
      return { send, funding, passes, projectId, expected, wallet: rows[0].wallet };
    }

    it('B-1 sends ten usernames once, holding 3 XLM each, and replays without more holds', async () => {
      const draft = await ready(10);
      expect((await draft.send().expect(200)).body.sent).toBe(10);
      vi.stubEnv('VERIFIED_NAMES', 'false');
      expect((await draft.send().expect(200)).body.sent).toBe(0);
      const passes = await draft.passes();
      expect(passes.map(p => p.boundWallet).sort()).toEqual(draft.expected.map(r => r.wallet).sort());
      expect(passes.every(p => p.reservedAmount.toString() === '3')).toBe(true);
      expect((await draft.funding()).reservedAtomic).toBe(stroops('30'));
    }, 30_000);

    it('refuses names after rollback until the same address is confirmed without the username', async () => {
      const draft = await ready();
      vi.stubEnv('VERIFIED_NAMES', 'false');
      expect((await draft.send().expect(409)).body.error).toBe('username_changed');
      expect(await draft.passes()).toHaveLength(0);
      expect((await draft.funding()).reservedAtomic).toBe('0');
      const shown = [{ ...draft.expected[0], username: undefined, walletOnly: true }];
      expect((await draft.send(shown).expect(200)).body.sent).toBe(1);
      const row = await prisma.recipient.findFirstOrThrow({ where: { projectId: draft.projectId } });
      expect(row.wallet).toBe(draft.wallet);
      expect(row.metadata).toEqual({ bound: { network: NETWORK } });
      expect((await draft.passes()).map(p => p.boundWallet)).toEqual([draft.wallet]);
    }, 15_000);

    it.each(['visibility', 'send'])('serializes a send against a visibility change, %s first', async first => {
      const draft = await ready();
      const { PrismaClient } = await import('@prisma/client');
      const blocker = new PrismaClient();
      const pending: Promise<unknown>[] = [];
      let status = 0;
      try {
        await blocker.$transaction(async tx => {
          if (first === 'visibility') {
            await tx.verifiedName.updateMany({ where: { wallet: draft.wallet }, data: { discoverable: false } });
          } else {
            // Allow capacity reads but stop the insert, after the name was checked.
            await tx.$executeRaw`LOCK TABLE "ClaimPass" IN SHARE MODE`;
          }
          pending.push(draft.send().then(res => { status = res.status; }));
          await waitForBlocked(tx, 1);
          if (first === 'send') {
            pending.push(prisma.verifiedName.updateMany({
              where: { wallet: draft.wallet }, data: { discoverable: false },
            }).then(result => expect(result.count).toBe(1)));
            await waitForBlocked(tx, 2);
          }
        }, { timeout: 10_000 });
      } finally {
        await blocker.$disconnect();
        await Promise.all(pending);
      }
      const sent = first === 'send';
      expect(status).toBe(sent ? 200 : 409);
      expect(await draft.passes()).toHaveLength(sent ? 1 : 0);
      expect((await draft.funding()).reservedAtomic).toBe(sent ? stroops('3') : '0');
      expect((await prisma.verifiedName.findFirstOrThrow({ where: { wallet: draft.wallet } })).discoverable).toBe(false);
    }, 20_000);
  });

  it.each(['not checked', 'pending activation', 'active'] as const)(
    'verified names on: a %s recipient reads, collects and replies once after settlement', async status => {
      const previous = process.env.VERIFIED_NAMES;
      process.env.VERIFIED_NAMES = 'true';
      try {
        const gift = await boundGift();
        const { mintSession } = await import('../lib/jwt.js');
        const wallet = gift.maya.publicKey();
        const recipient = { Authorization: 'Bearer ' + mintSession(wallet, status) };
        const other = { Authorization: 'Bearer ' + mintSession(gift.jules.publicKey(), status) };
        expect((await gift.open(other)).body.access).toBe('sign_in');
        expect((await gift.collect(other)).status).toBe(401);
        expect((await gift.reply(other)).status).toBe(401);
        expect((await gift.open(recipient)).body.access).toBe('recipient');
        const collected = await gift.collect(recipient);
        expect(collected.body.payout?.destination).toBe(wallet);
        expect((await gift.reply(recipient)).status).toBe(409);
        await settle(gift);
        expect((await gift.collect(recipient)).body.payout?.status).toBe('confirmed');
        expect((await gift.replyState(recipient)).status).toBe(200);
        expect((await gift.reply(recipient)).body.created).toBe(true);
        expect((await gift.reply(recipient)).body.created).toBe(false);
        expect(await prisma.giftThankYou.count({ where: { claimPassId: gift.passId } })).toBe(1);
      } finally {
        if (previous === undefined) delete process.env.VERIFIED_NAMES;
        else process.env.VERIFIED_NAMES = previous;
      }
    });

  // ------------------------------------------------------------------------------------------------------------
  // The setting switched off (checks B-21a to B-21e). It may stop a bound gift being made. It decides nothing else.
  // ------------------------------------------------------------------------------------------------------------
  describe('with the setting switched off', () => {
    it('B-21a no bound recipient can be added, a funded bound draft cannot be prepared or sent, and nothing is held', async () => {
      const draft = await fundedDraft();
      const fresh = await request(app).post('/api/qr/projects').set(draft.asJules).send({ name: 'Another', assetCode: 'XLM', budget: '3' });
      const before = await rowsOf(draft.projectId);
      setting(false);

      const added = await request(app).post('/api/recipients').set(draft.asJules)
        .send({ projectId: fresh.body.project.id, name: 'Maya', amount: '3', wallet: draft.maya.publicKey(), network: NETWORK });
      expect([added.status, added.body.error]).toEqual([403, 'bound_gifts_disabled']);
      expect(await prisma.recipient.count({ where: { projectId: fresh.body.project.id } })).toBe(0);

      const prepared = await request(app).post(draft.base + '/standard/prepare').set(draft.asJules).send({});
      expect([prepared.status, prepared.body.error]).toEqual([403, 'bound_gifts_disabled']);
      const sent = await draft.send();
      expect([sent.status, sent.body.error]).toEqual([403, 'bound_gifts_disabled']);

      expect(await draft.passes()).toEqual([]);
      const funding = await draft.funding();
      expect([funding.reservedAtomic, funding.availableAtomic, funding.fundedAtomic]).toEqual(['0', stroops('3'), stroops('3')]);
      expect(await prisma.outbox.count({ where: { dedupeKey: { in: ['bound_gift:' + draft.recipientId, 'standard_gift:' + draft.recipientId] } } })).toBe(0);
      await expectUnchanged(draft.projectId, before);

      // The same request is accepted once the setting is on: the refusal was the setting and nothing else.
      setting(true);
      expect((await draft.send().expect(200)).body.sent).toBe(1);
      expect(await draft.passes()).toHaveLength(1);
    });

    it('B-21b the older routes refuse an existing bound gift, called with its locator, its link, a token forced to match, or a reminder token', async () => {
      const gift = await boundGift({ email: 'maya@example.invalid' });
      // No route creates these two: a bound pass whose stored hash has a known token, and one already collected and paid.
      const known = hex();
      const forced = await storedBoundGift({ wallet: gift.maya.publicKey(), tokenHash: sha(known) });
      const paidToken = hex();
      const replyKey = hex();
      const txHash = hex();
      const paid = await storedBoundGift({
        wallet: gift.maya.publicKey(), tokenHash: sha(paidToken), status: 'REDEEMED',
        more: { replyKeyHash: sha(replyKey), walletAddress: gift.maya.publicKey(), redeemedAt: new Date(), claimTxHash: txHash },
      });
      const payout = await prisma.outbox.create({ data: {
        type: 'QR_PAYOUT', dedupeKey: 'qr_payout:' + paid.passId, txHash, confirmedAt: new Date(), processedAt: new Date(),
        payload: { sponsorType: 'GIFT', projectId: paid.projectId, claimId: paid.passId, recipient: gift.maya.publicKey(), amount: '3', amountAtomic: '30000000', assetCode: 'XLM' },
      } });
      const reminder = hex();
      const usedReminder = hex();
      await prisma.claimPassToken.createMany({ data: [
        { claimPassId: forced.passId, tokenHash: sha(reminder), purpose: 'REMINDER_LAST_DAY' },
        { claimPassId: paid.passId, tokenHash: sha(usedReminder), purpose: 'REMINDER_LAST_DAY', usedAt: new Date() },
      ] });
      // And a bound pass on a QR event's ledger, with an email and a free ticket beside it: where a gift is stored must not matter.
      const spotToken = hex();
      const host = Keypair.random().publicKey();
      const { id: eventProject } = await prisma.project.create({
        data: { name: 'An event', kind: 'QR_EVENT', ownerWallet: host, status: 'ACTIVE', assetCode: 'XLM', budget: '6' },
      });
      const { id: eventId } = await prisma.qrEvent.create({ data: {
        projectId: eventProject, eventType: 'POOL', poolSize: 2, generated: 1, amountAtomic: 30_000_000n, fundedAtomic: 60_000_000n,
        startAt: new Date(Date.now() - HOUR), endAt: new Date(Date.now() + HOUR), graceMinutes: 0,
        redemptionMode: 'DURING_EVENT_AND_AFTER', redemptionEndsAt: new Date(Date.now() + 48 * HOUR),
      } });
      const ticket = await prisma.qrCode.create({ data: { eventId, code: 'BG' + hex(3).toUpperCase() } });
      const onEvent = await prisma.claimPass.create({ data: {
        projectId: eventProject, email: 'maya@example.invalid', tokenHash: sha(spotToken), reservedAmount: '3',
        expiresAt: new Date(Date.now() + 24 * HOUR), boundWallet: gift.maya.publicKey(), boundNetwork: NETWORK, boundLocator: hex(16),
      } });
      const before = [await rowsOf(gift.projectId), await rowsOf(forced.projectId), await rowsOf(paid.projectId), await rowsOf(eventProject)];
      setting(false);

      const wallet = gift.maya.publicKey();
      const unknown = await Promise.all(olderRoutes(hex(), wallet));
      expect(unknown.map((r) => r.status)).toEqual([404, 404, 404]);
      expect(unknown[0].body).toEqual(NOT_FOUND);
      const values = {
        'the locator': gift.locator, 'the stored marker': 'bound:' + gift.locator, 'the hash of the locator': sha(gift.locator),
        'the link': encodeURIComponent(gift.link), 'the pass id': gift.passId, 'a token forced to match': known,
        'a token forced to match a paid gift': paidToken, 'a reminder token': reminder, 'a used reminder token': usedReminder,
        'a token forced to match on an event ledger': spotToken,
      };
      for (const [name, value] of Object.entries(values)) {
        const answers = await Promise.all(olderRoutes(value, wallet));
        // Byte for byte what an unknown token gets, on each of the three routes.
        expect(answers.map((r) => [r.status, r.text]), name).toEqual(unknown.map((r) => [r.status, r.text]));
      }

      // The browser-held reply of the older design: a key forced onto a paid bound gift opens nothing.
      const replyPath = '/api/thanks/gifts/' + payout.id;
      const noKey = await request(app).get(replyPath).set('Authorization', 'GiftReply ' + hex());
      expect(noKey.status).toBe(401);
      for (const call of [
        request(app).get(replyPath).set('Authorization', 'GiftReply ' + replyKey),
        request(app).post(replyPath).set('Authorization', 'GiftReply ' + replyKey).send({ text: 'hello' }),
      ]) {
        const answer = await call;
        expect([answer.status, answer.text]).toEqual([noKey.status, noKey.text]);
      }

      // Asking for the link again as the host, or saving a spot under the gift's email: each answers what it
      // answers when there is no such pass, on the gift's own ledger and on an event's, mints no token and sends no mail.
      const email = 'maya@example.invalid';
      const hostResend = (projectId: string, passId: string, wallet: string) =>
        request(app).post('/api/qr/projects/' + projectId + '/claim-passes/' + passId + '/resend').set(session(wallet)).send({});
      const issue = (projectId: string, code: string) => request(app).post('/api/qr/passes/issue').send({ projectId, email, code });
      const pairs: [string, request.Test, request.Test][] = [
        ['host resend', hostResend(gift.projectId, gift.passId, gift.jules.publicKey()), hostResend(gift.projectId, 'c' + hex(12), gift.jules.publicKey())],
        ['host resend on an event ledger', hostResend(eventProject, onEvent.id, host), hostResend(eventProject, 'c' + hex(12), host)],
        ['save a spot on an event ledger', issue(eventProject, ticket.code), issue(eventProject, 'ZZ' + hex(3).toUpperCase())],
      ];
      for (const [name, forTheGift, forNothing] of pairs) {
        const [answer, baseline] = [await forTheGift, await forNothing];
        expect([answer.status, answer.text], name).toEqual([baseline.status, baseline.text]);
        expect(answer.status, name).toBe(404);
      }
      expect(mail).not.toHaveBeenCalled();
      expect((await prisma.qrCode.findUniqueOrThrow({ where: { id: ticket.id } })).status).toBe('ACTIVE');

      await expectUnchanged(gift.projectId, before[0]);
      await expectUnchanged(forced.projectId, before[1]);
      await expectUnchanged(paid.projectId, before[2]);
      await expectUnchanged(eventProject, before[3]);
      expect(await prisma.giftThankYou.count({ where: { claimPassId: paid.passId } })).toBe(0);
    });

    it('B-21c the link of an existing bound gift shows only the generic page to everyone but the recipient', async () => {
      const gift = await boundGift();
      const twin = await storedBoundGift({ wallet: gift.maya.publicKey(), network: OTHER_NETWORK });
      const before = await rowsOf(gift.projectId);
      setting(false);
      const ari = Keypair.random().publicKey();
      const answers = [
        await gift.open(signedOut),
        await gift.open(signedOut).set('User-Agent', 'TelegramBot (like TwitterBot)'),
        await gift.open(gift.asJules),
        await gift.open(session(ari)),
        await gift.open(expiredSession(gift.maya.publicKey())),
        await request(app).get(twin.path).set(gift.asMaya),
        await request(app).get('/api/bound-gifts/' + hex(16)).set(gift.asMaya),
        await request(app).get('/api/bound-gifts/not-a-locator'),
      ];
      for (const answer of answers) {
        expect([answer.status, answer.text, answer.headers['cache-control']]).toEqual([200, JSON.stringify(GENERIC), 'private, no-store']);
      }
      await expectUnchanged(gift.projectId, before);
      expect((await gift.open(gift.asMaya)).body.access).toBe('recipient');
    });

    it('B-21d the recipient of an existing bound gift opens it, collects once, sees the receipt and replies once', async () => {
      const gift = await boundGift();
      setting(false);
      const opened = await gift.open(gift.asMaya).expect(200);
      expect(opened.body).toMatchObject({
        access: 'recipient', status: 'ISSUED', amount: '3', assetCode: 'XLM', note: NOTE, senderName: 'Jules', presentation: issued,
        wallet: gift.maya.publicKey(), network: NETWORK, canCollect: true, payout: null, reply: null,
      });

      const first = await gift.collect(gift.asMaya).expect(200);
      const again = await gift.collect(gift.asMaya).expect(200);
      expect(first.body).toMatchObject({ access: 'recipient', status: 'REDEEMED', payout: { status: 'queued', destination: gift.maya.publicKey(), amountAtomic: stroops('3') } });
      expect(again.body).toEqual(first.body);
      expect(await prisma.outbox.count({ where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: gift.projectId } } })).toBe(1);

      await settle(gift);
      const receipt = await gift.open(gift.asMaya).expect(200);
      expect(receipt.body.payout).toMatchObject({ id: first.body.payout.id, status: 'confirmed', destination: gift.maya.publicKey() });
      expect((await gift.collect(gift.asMaya).expect(200)).body).toEqual(receipt.body);

      expect((await gift.replyState(gift.asMaya).expect(200)).body).toEqual({ senderName: 'Jules', reply: null });
      const replied = await gift.reply(gift.asMaya, 'Thank you, Jules!').expect(200);
      const repeated = await gift.reply(gift.asMaya, 'A second note').expect(200);
      expect([replied.body.created, repeated.body.created]).toEqual([true, false]);
      const replies = await prisma.giftThankYou.findMany({ where: { claimPassId: gift.passId } });
      expect(replies.map((reply) => reply.text)).toEqual(['Thank you, Jules!']);
      expect(await prisma.notification.count({ where: { walletAddress: gift.jules.publicKey(), type: 'THANK_YOU' } })).toBe(1);
      expect(await prisma.outbox.count({ where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: gift.projectId } } })).toBe(1);
    });

    it('B-21e the sender still sees the record and the link, and after expiry takes the money back once', async () => {
      const gift = await boundGift({ minutes: 60 });
      setting(false);
      const record = await gift.record().expect(200);
      expect(record.body.gifts).toHaveLength(1);
      expect(record.body.gifts[0]).toMatchObject({
        recipientId: gift.recipientId, name: 'Maya', wallet: gift.maya.publicKey(), network: NETWORK, amount: '3',
        status: 'ISSUED', link: gift.link, payout: null, reply: null,
      });
      // Before expiry the hold stands: there is nothing to take back.
      const early = await gift.refund();
      expect([early.status, early.body.error]).toEqual([409, 'nothing_to_refund']);

      advance(61 * 60_000);
      const refused = await gift.collect(gift.asMaya);
      expect(refused.status).toBe(400);
      expect(['pass_expired', 'window_closed']).toContain(refused.body.error);

      const refund = await gift.refund(gift.asJules, { expectedRefundAtomic: stroops('3') }).expect(200);
      expect(refund.body.refundAtomic).toBe(stroops('3'));
      expect(refund.body.payout).toMatchObject({ kind: 'REFUND', destination: gift.jules.publicKey(), amountAtomic: stroops('3') });
      const second = await gift.refund();
      expect([second.status, second.body.error]).toEqual([409, 'nothing_to_refund']);
      const jobs = await prisma.outbox.findMany({ where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: gift.projectId } } });
      expect(jobs.map((job) => (job.payload as { sponsorType: string }).sponsorType)).toEqual(['REFUND']);

      await gift.project().expect(200); // the project page sweeps the expired hold
      expect((await gift.record().expect(200)).body.gifts[0]).toMatchObject({ status: 'EXPIRED', link: gift.link });
      expect((await gift.open(gift.asMaya).expect(200)).body).toMatchObject({ access: 'recipient', status: 'EXPIRED', canCollect: false });
      expect((await gift.collect(gift.asMaya)).status).toBe(400);
      expect(await gift.job()).toBeNull();
    });
  });

  // ------------------------------------------------------------------------------------------------------------
  // Ordinary emailed gifts are unchanged (check B-16): the same bytes on the wire, the same rows, setting on or off.
  // ------------------------------------------------------------------------------------------------------------
  describe('an ordinary emailed gift', () => {
    const FIXED = Date.UTC(2031, 0, 15, 12);

    /**
     * One ordinary gift taken through every older route, as [step, status, Cache-Control, body]. The pass is written
     * as the build before the migration wrote it. Values that differ from gift to gift are replaced by their names.
     */
    async function journey() {
      clock.mockImplementation(() => new Date(FIXED));
      const owner = Keypair.random().publicKey();
      const wallet = Keypair.random().publicKey();
      sim.ledger.friendbot(wallet);
      const raw = hex();
      const id = { project: 'c' + hex(12), event: 'c' + hex(12), pass: 'c' + hex(12), recipient: 'c' + hex(12) };
      const email = 'sam@example.invalid';
      const issuedAt = new Date(FIXED - 60_000);
      const expiresAt = new Date(FIXED + 7 * 24 * HOUR);
      await prisma.project.create({ data: {
        id: id.project, name: 'Private gift', kind: 'STANDARD', ownerWallet: owner, status: 'ACTIVE', assetCode: 'XLM', budget: '3.5', issueAt: issuedAt,
      } });
      await prisma.qrEvent.create({ data: {
        id: id.event, projectId: id.project, eventType: 'DIRECT', poolSize: 1, startAt: issuedAt, endAt: issuedAt, redemptionEndsAt: expiresAt,
        graceMinutes: 0, redemptionMode: 'DURING_EVENT_AND_AFTER', metadata: { senderName: 'Dana', note: 'Enjoy!', presentation },
        amountAtomic: 35_000_000n, fundedAtomic: 35_000_000n,
      } });
      await prisma.$executeRaw`INSERT INTO "ClaimPass" ("id", "projectId", "email", "tokenHash", "status", "reservedAmount", "issuedAt", "expiresAt")
        VALUES (${id.pass}, ${id.project}, ${email}, ${sha(raw)}, 'ISSUED', 3.5, ${issuedAt}, ${expiresAt})`;
      await prisma.recipient.create({ data: {
        id: id.recipient, projectId: id.project, name: 'Sam', email, amount: '3.5', assetCode: 'XLM', channel: 'EMAIL', status: 'ISSUED', claimPassId: id.pass,
      } });
      const stored = await prisma.claimPass.findUniqueOrThrow({ where: { id: id.pass } });
      expect([stored.issuedAt.getTime(), stored.expiresAt.getTime()]).toEqual([issuedAt.getTime(), expiresAt.getTime()]);

      const names: Record<string, string> = { [wallet]: '<wallet>', [id.recipient]: '<recipientId>', [id.project]: '<projectId>' };
      const steps: [string, number, string | null, string][] = [];
      const record = (step: string, answer: request.Response) => {
        const body = Object.entries(names).reduce((text, [value, name]) => text.split(value).join(name), answer.text);
        steps.push([step, answer.status, answer.headers['cache-control'] ?? null, body]);
      };
      const page = '/api/qr/passes/' + raw;
      record('page', await request(app).get(page));
      record('payout options', await request(app).get('/api/qr/payout-options').query({ token: raw, address: wallet }));
      const collected = await request(app).post(page + '/redeem').send({ wallet });
      expect(collected.body.replyKey).toMatch(/^[0-9a-f]{64}$/);
      names[collected.body.replyKey] = '<replyKey>';
      record('collect', collected);
      record('collect again', await request(app).post(page + '/redeem').send({ wallet }));
      const job = await prisma.outbox.findUniqueOrThrow({ where: { dedupeKey: 'qr_payout:' + id.pass } });
      names[job.id] = '<payoutId>';
      record('receipt while the payment is queued', await request(app).get(page));
      const reply = '/api/thanks/gifts/' + job.id;
      const key = { Authorization: 'GiftReply ' + collected.body.replyKey };
      record('reply before the payment', await request(app).get(reply).set(key));
      const txHash = hex();
      names[txHash] = '<txHash>';
      expect(await confirmPayout(prisma, job, txHash)).toBe(true);
      const paid = await prisma.outbox.findUniqueOrThrow({ where: { id: job.id } });
      names[(paid.confirmedAt as Date).toISOString()] = '<confirmedAt>';
      record('receipt', await request(app).get(page));
      record('reply offered', await request(app).get(reply).set(key));
      const replied = await request(app).post(reply).set(key).send({ text: 'Thank you!' });
      names[replied.body.reply.createdAt] = '<createdAt>';
      record('reply', replied);
      record('reply again', await request(app).post(reply).set(key).send({ text: 'Changed my mind' }));
      record('reply with another key', await request(app).get(reply).set('Authorization', 'GiftReply ' + hex()));
      const notice = await prisma.notification.findFirstOrThrow({ where: { walletAddress: owner } });
      record('the sender opens the reply', await request(app).post('/api/thanks/notifications/' + notice.id + '/open').set(session(owner)).send({}));
      return steps;
    }

    // Recorded at 865a030, before any change of this package, by running this same journey there.
    const AT_865A030: [string, number, string | null, string][] = [
      ['page', 200, 'private, no-store',
        '{"status":"ISSUED","kind":"GIFT","amount":"3.5","presentation":{"version":1,"assetVersion":2,"skin":"signature","wrap":"card","reveal":"unfold","celebration":"confetti"},"note":"Enjoy!","senderName":"Dana","newWalletMinAtomic":"30000000","assetCode":"XLM","projectName":"Private gift","expiresAt":"2031-01-22T12:00:00.000Z","endedEarly":false,"issuedAt":"2031-01-15T11:59:00.000Z","redeemedAt":null,"walletAddress":null,"canRedeem":true,"windowMessage":"","event":{"startAt":"2031-01-15T11:59:00.000Z","endAt":"2031-01-15T11:59:00.000Z","redemptionEndsAt":"2031-01-22T12:00:00.000Z","graceMinutes":0,"redemptionMode":"DURING_EVENT_AND_AFTER","startDateLocal":null,"startTimeLocal":null,"endDateLocal":null,"endTimeLocal":null,"timeZone":null}}'],
      ['payout options', 200, null,
        '{"amountAtomic":"35000000","options":[{"asset":"XLM","available":true},{"asset":"USDC","available":false,"reason":"unavailable"}],"usdc":{"code":"USDC","issuer":""},"network":"simulated","pricesAreTestnet":false}'],
      ['collect', 200, 'private, no-store',
        '{"success":true,"replyKey":"<replyKey>","amount":"3.5","assetCode":"XLM","receiveAsset":"XLM","minReceiveAtomic":null,"message":"3.5 XLM claimed successfully - payment processing"}'],
      ['collect again', 400, 'private, no-store',
        '{"error":"already_redeemed","message":"This Claim Pass has already been redeemed"}'],
      ['receipt while the payment is queued', 200, 'private, no-store',
        '{"status":"REDEEMED","kind":"GIFT","amount":"3.5","presentation":{"version":1,"assetVersion":2,"skin":"signature","wrap":"card","reveal":"unfold","celebration":"confetti"},"note":"Enjoy!","senderName":"Dana","assetCode":"XLM","eventName":"Private gift","projectName":"Private gift","walletAddress":"<wallet>","redeemedAt":"2031-01-15T12:00:00.000Z","payout":{"id":"<payoutId>","kind":"GIFT","codeId":null,"recipientId":"<recipientId>","destination":"<wallet>","amountAtomic":"35000000","status":"queued","txHash":null,"explorerUrl":null,"confirmedAt":null,"requestedAsset":"XLM","deliveredAsset":null,"deliveredAmountAtomic":null,"minReceiveAtomic":null,"fallbackReason":null}}'],
      ['reply before the payment', 409, 'private, no-store',
        '{"error":"gift_unavailable"}'],
      ['receipt', 200, 'private, no-store',
        '{"status":"REDEEMED","kind":"GIFT","amount":"3.5","presentation":{"version":1,"assetVersion":2,"skin":"signature","wrap":"card","reveal":"unfold","celebration":"confetti"},"note":"Enjoy!","senderName":"Dana","assetCode":"XLM","eventName":"Private gift","projectName":"Private gift","walletAddress":"<wallet>","redeemedAt":"2031-01-15T12:00:00.000Z","payout":{"id":"<payoutId>","kind":"GIFT","codeId":null,"recipientId":"<recipientId>","destination":"<wallet>","amountAtomic":"35000000","status":"confirmed","txHash":"<txHash>","explorerUrl":null,"confirmedAt":"<confirmedAt>","requestedAsset":"XLM","deliveredAsset":null,"deliveredAmountAtomic":null,"minReceiveAtomic":null,"fallbackReason":null}}'],
      ['reply offered', 200, 'private, no-store',
        '{"senderName":"Dana","reply":null}'],
      ['reply', 200, 'private, no-store',
        '{"senderName":"Dana","reply":{"createdAt":"<createdAt>"},"created":true}'],
      ['reply again', 200, 'private, no-store',
        '{"senderName":"Dana","reply":{"createdAt":"<createdAt>"},"created":false}'],
      ['reply with another key', 401, 'private, no-store',
        '{"error":"invalid_credential"}'],
      ['the sender opens the reply', 200, 'private, no-store',
        '{"text":"Thank you!","recipientLabel":"Sam","createdAt":"<createdAt>","read":true,"gift":{"projectId":"<projectId>","amount":"3.5","assetCode":"XLM","presentation":{"version":1,"assetVersion":2,"skin":"signature","wrap":"card","reveal":"unfold","celebration":"confetti"}}}'],
    ];

    it.each([['off', false], ['on', true]] as const)(
      'B-16 stored with the columns of before the migration, answers every older route byte for byte as at 865a030 (setting %s)',
      async (_name, on) => {
        setting(on);
        expect(await journey()).toEqual(AT_865A030);
      },
    );

    it.each([['off', false], ['on', true]] as const)(
      'B-16 sent through the real routes, it is the same bearer pass and the same email as before, even when the recipient carries a wallet (setting %s)',
      async (_name, on) => {
        setting(on);
        const jules = Keypair.random();
        sim.ledger.friendbot(jules.publicKey());
        const asJules = session(jules.publicKey());
        const project = (await request(app).post('/api/qr/projects').set(asJules).send({ name: 'For Sam', assetCode: 'XLM', budget: '3' }).expect(200)).body.project;
        const base = '/api/qr/projects/' + project.id;
        // A recipient could always carry a wallet. Without a network it is not bound, whatever the setting.
        const recipient = (await request(app).post('/api/recipients').set(asJules)
          .send({ projectId: project.id, name: 'Sam', email: 'Sam@Example.invalid', amount: '3', wallet: Keypair.random().publicKey() }).expect(200)).body.recipient;
        const prepared = await request(app).post(base + '/standard/prepare').set(asJules).send({ note: NOTE, senderName: 'Jules' }).expect(200);
        await request(app).post(base + '/deposits').set(asJules).send({ txHash: pay(jules, prepared.body.funding.deposit.memo, '3') }).expect(200);
        const sent = await request(app).post(base + '/standard/send').set(asJules)
          .send({ expected: [{ email: 'sam@example.invalid', amountAtomic: stroops('3') }] }).expect(200);
        expect(Object.keys(sent.body)).toEqual(['sent', 'expiresAt', 'funding']);
        expect(sent.body.sent).toBe(1);

        const [pass] = await prisma.claimPass.findMany({ where: { projectId: project.id } });
        expect(pass).toMatchObject({ email: 'sam@example.invalid', status: 'ISSUED' });
        expect(pass.tokenHash).toMatch(/^[0-9a-f]{64}$/);
        const columns = pass as unknown as Record<string, unknown>;
        expect([columns.boundWallet ?? null, columns.boundNetwork ?? null, columns.boundLocator ?? null]).toEqual([null, null, null]);

        const job = await prisma.outbox.findUniqueOrThrow({ where: { dedupeKey: 'standard_gift:' + recipient.id } });
        const payload = job.payload as { template: string; to: string; data: { subject: string; text: string } };
        expect([job.type, payload.template, payload.to, payload.data.subject])
          .toEqual(['EMAIL_SEND', 'standard_gift', 'sam@example.invalid', 'Jules sent you a gift']);
        const link = /http:\/\/localhost:5173\/claim-pass\/([0-9a-f]{64})/.exec(payload.data.text);
        expect(link && sha(link[1])).toBe(pass.tokenHash);
        expect(payload.data.text).not.toContain('/gift/');
        // The emailed link still opens the gift for whoever holds it.
        const page = await request(app).get('/api/qr/passes/' + (link as RegExpExecArray)[1]).expect(200);
        expect(page.body).toMatchObject({ status: 'ISSUED', kind: 'GIFT', amount: '3', note: NOTE, senderName: 'Jules', canRedeem: true });
      },
    );
  });

  // ------------------------------------------------------------------------------------------------------------
  // Who may do what (checks B-4, B-5 and B-14), on the new routes and on the older ones, in three states of a gift.
  // ------------------------------------------------------------------------------------------------------------
  describe('who may do what', () => {
    const RECIPIENT_FIELDS = ['access', 'status', 'amount', 'assetCode', 'presentation', 'note', 'senderName', 'wallet', 'network',
      'expiresAt', 'canCollect', 'redeemedAt', 'payout', 'reply'];
    const SENDER_FIELDS = ['recipientId', 'name', 'wallet', 'network', 'email', 'amount', 'assetCode', 'status', 'expiresAt', 'link',
      'redeemedAt', 'payout', 'reply'];

    it.each(['waiting', 'collected, payment pending', 'paid and replied'] as const)(
      'B-5 B-14 a gift that is %s: only the recipient reads and writes, only the sender has the record, and no refused call changes anything',
      async (state) => {
        const email = 'maya@example.invalid';
        const gift = await boundGift({ email });
        const maya = gift.maya.publicKey();
        if (state !== 'waiting') await gift.collect(gift.asMaya).expect(200);
        if (state === 'paid and replied') {
          await settle(gift);
          await gift.reply(gift.asMaya).expect(200);
        }
        // Maya's own address, on a gift stored for another network.
        const twin = await storedBoundGift({ wallet: maya, network: OTHER_NETWORK, status: state === 'waiting' ? 'ISSUED' : 'REDEEMED' });
        const before = [await rowsOf(gift.projectId), await rowsOf(twin.projectId)];
        const balances = [balance(maya), balance(gift.jules.publicKey()), balance(distribution.publicKey())];
        const outboxBefore = await prisma.outbox.count();

        const strangers: [string, Headers][] = [
          ['the sender', gift.asJules],
          ['a third wallet', session(Keypair.random().publicKey())],
          ['signed out', signedOut],
          ['an expired session of the recipient', expiredSession(maya)],
        ];
        for (const [who, headers] of strangers) {
          const page = await gift.open(headers);
          expect([page.status, page.text, page.headers['cache-control']], who).toEqual([200, JSON.stringify(GENERIC), 'private, no-store']);
          for (const write of [gift.collect(headers), gift.replyState(headers), gift.reply(headers)]) {
            const answer = await write;
            expect([answer.status, answer.body, answer.headers['cache-control']], who).toEqual([401, SIGN_IN, 'private, no-store']);
          }
        }
        // The right wallet on another network is a stranger too.
        const elsewhere = await request(app).get(twin.path).set(gift.asMaya);
        expect([elsewhere.status, elsewhere.text]).toEqual([200, JSON.stringify(GENERIC)]);
        for (const write of [
          request(app).post(twin.path + '/collect').set(gift.asMaya).send({}),
          request(app).get(twin.path + '/reply').set(gift.asMaya),
          request(app).post(twin.path + '/reply').set(gift.asMaya).send({ text: 'hello' }),
        ]) {
          const answer = await write;
          expect([answer.status, answer.body]).toEqual([401, SIGN_IN]);
        }
        expect((await request(app).get('/api/bound-gifts/sent/' + twin.projectId).set(session(twin.owner)).expect(200)).body).toEqual({ gifts: [] });

        // The organizer's release route is the sender's alone: the recipient and a third wallet cannot end the gift.
        for (const [headers, status] of [[gift.asMaya, 403], [strangers[1][1], 403], [signedOut, 401], [strangers[3][1], 401]] as const) {
          expect((await gift.release(headers)).status).toBe(status);
        }
        // Asking for the link again as the sender, or saving a spot under the gift's email: each answers
        // what it answers for a pass that does not exist. No token is minted and no mail is sent or queued.
        const nobody = 'nobody@example.invalid';
        const pairs: [request.Test, request.Test][] = [
          [request(app).post(gift.base + '/claim-passes/' + gift.passId + '/resend').set(gift.asJules).send({}),
            request(app).post(gift.base + '/claim-passes/c' + hex(12) + '/resend').set(gift.asJules).send({})],
          [request(app).post('/api/qr/passes/issue').send({ projectId: gift.projectId, email, code: 'BG' + hex(3).toUpperCase() }),
            request(app).post('/api/qr/passes/issue').send({ projectId: gift.projectId, email: nobody, code: 'BG' + hex(3).toUpperCase() })],
        ];
        for (const [forTheGift, forNothing] of pairs) {
          const [answer, baseline] = [await forTheGift, await forNothing];
          expect([answer.status, answer.text]).toEqual([baseline.status, baseline.text]);
          expect(answer.status).toBe(404);
        }
        expect(mail).not.toHaveBeenCalled();

        // The sender's record: the sender only.
        const refusals = [
          [await gift.record(gift.asMaya), 404], [await gift.record(strangers[1][1]), 404],
          [await gift.record(signedOut), 401], [await gift.record(strangers[3][1]), 401],
        ] as const;
        for (const [answer, status] of refusals) {
          expect(answer.status).toBe(status);
          expect(answer.text).not.toContain(gift.locator);
          expect(answer.headers['cache-control']).toBe('private, no-store');
        }
        const record = await gift.record().expect(200);
        expect(Object.keys(record.body.gifts[0])).toEqual(SENDER_FIELDS);
        expect(record.body.gifts[0]).toMatchObject({
          recipientId: gift.recipientId, wallet: maya, network: NETWORK, link: gift.link,
          status: state === 'waiting' ? 'ISSUED' : 'REDEEMED',
          reply: state === 'paid and replied' ? { text: 'Thank you, Jules!' } : null,
        });

        // The recipient: the permitted fields and nothing that identifies the sender's wallet, the project or the rows.
        const mine = await gift.open(gift.asMaya).expect(200);
        expect(Object.keys(mine.body)).toEqual(RECIPIENT_FIELDS);
        expect(mine.body).toMatchObject({ access: 'recipient', note: NOTE, senderName: 'Jules', amount: '3', wallet: maya, network: NETWORK });
        for (const hidden of [gift.jules.publicKey(), gift.projectId, gift.passId, gift.recipientId, 'bound:', 'Thank you, Jules!']) {
          expect(mine.text).not.toContain(hidden);
        }

        // The older routes never serve it, whatever is sent in the token's place.
        const unknown = await Promise.all(olderRoutes(hex(), maya));
        for (const value of [gift.locator, 'bound:' + gift.locator, sha(gift.locator), gift.passId, encodeURIComponent(gift.link)]) {
          const answers = await Promise.all(olderRoutes(value, maya));
          expect(answers.map((r) => [r.status, r.text])).toEqual(unknown.map((r) => [r.status, r.text]));
        }
        // A recipient naming another wallet is refused before anything is read from the ledger or booked.
        const named = await gift.collect(gift.asMaya, { wallet: Keypair.random().publicKey() });
        expect([named.status, named.body.error]).toEqual([403, 'wallet_mismatch']);

        await expectUnchanged(gift.projectId, before[0]);
        await expectUnchanged(twin.projectId, before[1]);
        expect(await prisma.outbox.count()).toBe(outboxBefore);
        expect([balance(maya), balance(gift.jules.publicKey()), balance(distribution.publicKey())]).toEqual(balances);
      },
    );

    it('B-14 an ordinary gift is not reachable through the new routes, and a bound gift is not listed for a project of another owner', async () => {
      const gift = await boundGift();
      const raw = hex();
      const wallet = Keypair.random().publicKey();
      const { id: projectId } = await prisma.project.create({
        data: { name: 'Ordinary', kind: 'STANDARD', ownerWallet: gift.jules.publicKey(), status: 'ACTIVE', assetCode: 'XLM', budget: '3' },
      });
      const pass = await prisma.claimPass.create({
        data: { projectId, email: 'sam@example.invalid', tokenHash: sha(raw), reservedAmount: '3', expiresAt: new Date(Date.now() + HOUR), walletAddress: wallet },
      });
      for (const value of [raw, sha(raw), pass.id]) {
        const page = await request(app).get('/api/bound-gifts/' + value).set(session(wallet));
        expect([page.status, page.text]).toEqual([200, JSON.stringify(GENERIC)]);
        const write = await request(app).post('/api/bound-gifts/' + value + '/collect').set(session(wallet)).send({});
        expect([write.status, write.body]).toEqual([401, SIGN_IN]);
      }
      // The sender's own ordinary project has no bound gift to show.
      expect((await request(app).get('/api/bound-gifts/sent/' + projectId).set(gift.asJules).expect(200)).body).toEqual({ gifts: [] });
      expect((await request(app).get('/api/bound-gifts/sent/' + hex(12)).set(gift.asJules)).status).toBe(404);
    });

    it.each(['waiting', 'cancelled by the sender', 'collected'] as const)(
      'a sent bound gift that is %s cannot be deleted: not its recipient row, not its project. The gift, its hold and its link are unchanged',
      async (state) => {
        const gift = await boundGift({ minutes: 60 });
        if (state === 'cancelled by the sender') await gift.release().expect(200);
        if (state === 'collected') await gift.collect(gift.asMaya).expect(200);
        const before = await rowsOf(gift.projectId);
        const record = (await gift.record().expect(200)).body.gifts;
        const funding = await gift.funding();
        const view = (await gift.open(gift.asMaya).expect(200)).body;
        expect(record[0].link).toBe(gift.link);
        expect(funding.reservedAtomic).toBe(state === 'cancelled by the sender' ? '0' : stroops('3'));

        const removeRow = (headers: Headers) => request(app).delete('/api/recipients/' + gift.recipientId).set(headers);
        const removeProject = (headers: Headers) => request(app).delete(gift.base).set(headers);
        // The sender, with the setting on and off: the refusals belong to the sent gift, not to the setting.
        for (const on of [true, false]) {
          setting(on);
          const row = await removeRow(gift.asJules);
          expect([row.status, row.body.error]).toEqual([409, 'recipients_locked']);
          const project = await removeProject(gift.asJules);
          expect([project.status, project.body.error]).toEqual([409, 'project_not_deletable']);
        }
        // No one else comes that far.
        for (const headers of [gift.asMaya, session(Keypair.random().publicKey())]) {
          expect((await removeRow(headers)).status).toBe(403);
          expect((await removeProject(headers)).status).toBe(403);
        }
        expect((await removeRow(signedOut)).status).toBe(401);
        expect((await removeProject(signedOut)).status).toBe(401);

        await expectUnchanged(gift.projectId, before);
        expect((await gift.record().expect(200)).body.gifts).toEqual(record);
        expect(await gift.funding()).toEqual(funding);
        expect((await gift.open(gift.asMaya).expect(200)).body).toEqual(view);
      },
    );
  });

  // ------------------------------------------------------------------------------------------------------------
  // Collection, expiry, release and refund racing for one gift (checks B-7, B-8 and B-17), with the real payout
  // worker paying on the simulated ledger and the ledger observer counting what reached the stored wallet.
  // ------------------------------------------------------------------------------------------------------------
  describe('one outcome for the money', () => {
    type Worker = { id: string; tick(): Promise<void>; reconcileStored: (signed: unknown) => Promise<unknown> };
    const newWorker = () => new OutboxWorker() as unknown as Worker;
    /** What became of a payment is asked twice, at least ten seconds apart and on a newer ledger. */
    const secondLook = async (worker: Worker) => {
      sim.ledger.friendbot(Keypair.random().publicKey());
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 12_000 }); // the worker's own clock, which advance() does not move
      try { await worker.tick(); } finally { vi.useRealTimers(); }
    };
    /** Leaves the worker under test this gift's payout only: every other job waiting in the shared test database is deferred. */
    const deferOtherJobs = (jobId: string) => prisma.outbox.updateMany({
      where: { id: { not: jobId }, processedAt: null, confirmedAt: null, failedAt: null },
      data: { runAfter: new Date(Date.now() + 24 * HOUR) },
    });
    const until = async (done: () => boolean, what: string) => {
      const deadline = Date.now() + 10_000;
      while (!done()) {
        if (Date.now() > deadline) throw new Error('timed out waiting for ' + what);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    };
    const payoutJobs = (projectId: string) => prisma.outbox.findMany({
      where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: projectId } }, orderBy: { createdAt: 'asc' },
    });
    type Paid = { sponsorType: string; recipient: string; amountAtomic: string };
    /** What the gift's 3 XLM became: stroops queued for the recipient, and stroops taken back by the sender. */
    async function outcome(gift: Gift) {
      const jobs = (await payoutJobs(gift.projectId)).map((job) => job.payload as unknown as Paid);
      const sum = (kind: string, to: string) => jobs.filter((job) => job.sponsorType === kind && job.recipient === to)
        .reduce((total, job) => total + BigInt(job.amountAtomic), 0n);
      const event = await prisma.qrEvent.findUniqueOrThrow({ where: { projectId: gift.projectId } });
      expect(jobs.length).toBe(1);
      expect(event.spentAtomic + event.refundedAtomic).toBe(30_000_000n);
      return { toRecipient: sum('GIFT', gift.maya.publicKey()), toSender: sum('REFUND', gift.jules.publicKey()), event };
    }

    it('B-8 B-17 two collections together, the worker stopped after the ledger pays, a restart: one commitment, one payment, one receipt, and no refund during or after', async () => {
      const gift = await boundGift({ minutes: 60 });
      const maya = gift.maya.publicKey();
      const start = { maya: balance(maya), jules: balance(gift.jules.publicKey()), distribution: balance(distribution.publicKey()) };

      // Two collections reach the booking at the same moment.
      const [a, b] = await raceBehindLock('QrEvent', () => [gift.collect(gift.asMaya), gift.collect(gift.asMaya)]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(a.body).toEqual(b.body);
      expect(a.body).toMatchObject({ status: 'REDEEMED', payout: { status: 'queued', destination: maya, amountAtomic: stroops('3') } });
      const [job, ...extra] = await payoutJobs(gift.projectId);
      expect(extra).toEqual([]);
      expect(job).toMatchObject({ dedupeKey: 'qr_payout:' + gift.passId, payload: { recipient: maya, sponsorType: 'GIFT', amount: '3', claimId: gift.passId } });
      const event = () => prisma.qrEvent.findUniqueOrThrow({ where: { projectId: gift.projectId } });
      expect(await event()).toMatchObject({ redeemed: 1, spentAtomic: 30_000_000n, paidAtomic: 0n, refundedAtomic: 0n });

      // The worker signs, stores the bytes and submits. The ledger applies the payment and the answer never arrives.
      // The worker is stopped at that instant: it asks nothing more and writes nothing more.
      await deferOtherJobs(job.id);
      const stopped = newWorker();
      stopped.reconcileStored = () => new Promise(() => {});
      await fetch(sim.url + '/__sim/faults', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fault: 'apply-then-drop' }) });
      void stopped.tick();
      await until(() => credits(maya).some((credit) => credit.from === distribution.publicKey()), 'the ledger to pay');

      const [paidOnLedger, ...more] = credits(maya).filter((credit) => credit.from === distribution.publicKey());
      expect(more).toEqual([]);
      expect(paidOnLedger.amount).toBe('3.0000000');
      const unrecorded = await prisma.outbox.findUniqueOrThrow({ where: { id: job.id } });
      expect([unrecorded.txHash, unrecorded.confirmedAt, unrecorded.lockedBy]).toEqual([paidOnLedger.hash, null, stopped.id]);
      expect((await gift.pass()).claimTxHash).toBeNull();

      // While the database does not know: the same pending booking, no reply yet, and nothing for the sender to take back
      // or to release.
      const pending = await gift.collect(gift.asMaya).expect(200);
      expect(pending.body).toMatchObject({ status: 'REDEEMED', payout: { id: job.id, status: 'submitted', txHash: paidOnLedger.hash } });
      expect((await gift.replyState(gift.asMaya)).status).toBe(409);
      const during = await gift.refund();
      expect([during.status, during.body.error]).toEqual([409, 'nothing_to_refund']);
      const released = await gift.release();
      expect([released.status, released.body.error]).toEqual([400, 'pass_redeemed']);

      // The gift's expiry passes while the payment is unsettled. It stays owed: still no refund, still the same booking.
      advance(61 * 60_000);
      await gift.project().expect(200);
      const afterExpiry = await gift.refund(gift.asJules, { expectedRefundAtomic: '0' });
      expect([afterExpiry.status, afterExpiry.body.error]).toEqual([409, 'nothing_to_refund']);
      expect((await gift.collect(gift.asMaya).expect(200)).body.payout).toMatchObject({ id: job.id, status: 'submitted' });
      expect((await gift.pass()).status).toBe('REDEEMED');

      // A restarted worker finds the stale lock, reads the stored bytes' hash on the ledger and records the payment once.
      await prisma.outbox.update({ where: { id: job.id }, data: { lockedAt: new Date(Date.now() - 120_000) } });
      // One look is not enough: until a second one, later and on a newer ledger, says the same, nothing is recorded.
      const restarted = newWorker();
      await restarted.tick();
      await restarted.tick();
      expect(await prisma.outbox.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ txHash: paidOnLedger.hash, confirmedAt: null, failedAt: null });
      await secondLook(restarted);
      const settled = await prisma.outbox.findUniqueOrThrow({ where: { id: job.id } });
      expect(settled.txHash).toBe(paidOnLedger.hash);
      expect(settled.confirmedAt).not.toBeNull();
      expect((await gift.pass()).claimTxHash).toBe(paidOnLedger.hash);
      expect(await event()).toMatchObject({ redeemed: 1, spentAtomic: 30_000_000n, paidAtomic: 30_000_000n, refundedAtomic: 0n });

      // One receipt, the same from any tab, and the reply opens now.
      const receipt = await gift.collect(gift.asMaya).expect(200);
      expect(receipt.body.payout).toMatchObject({ id: job.id, status: 'confirmed', txHash: paidOnLedger.hash, destination: maya, deliveredAsset: 'XLM' });
      expect((await gift.open(gift.asMaya).expect(200)).body).toEqual(receipt.body);
      expect((await gift.replyState(gift.asMaya)).status).toBe(200);

      // Asked again after settlement, the refund still pays nothing.
      const after = await gift.refund();
      expect([after.status, after.body.error]).toEqual([409, 'nothing_to_refund']);
      expect((await payoutJobs(gift.projectId)).map((row) => row.id)).toEqual([job.id]);

      // The ledger alone (simulated): one credit of 3 XLM to the stored wallet; Jules paid 3 and the fee of his one payment
      // out of Friendbot's 10,000 XLM; NovaGift's account received 3 and paid 3 plus the payout's fee.
      expect(credits(maya).filter((credit) => credit.from === distribution.publicKey())).toEqual([paidOnLedger]);
      expect(balance(maya) - start.maya).toBe(30_000_000n);
      expect(balance(gift.jules.publicKey())).toBe(start.jules);
      expect(100_000_000_000n - start.jules).toBe(30_000_000n + 100n);
      expect(start.distribution - balance(distribution.publicKey())).toBe(30_000_000n + BigInt(paidOnLedger.fee));
    }, 60_000);

    it.each(['the collection', 'the release'] as const)(
      'B-17 collection, release and refund together while the gift is waiting, %s first: exactly one outcome for the 3 XLM',
      async (first) => {
        const gift = await boundGift({ minutes: 60 });
        const calls = { collect: () => gift.collect(gift.asMaya), release: () => gift.release(), refund: () => gift.refund() };
        const order = first === 'the collection' ? ['collect', 'release', 'refund'] as const : ['release', 'collect', 'refund'] as const;
        const pending = {} as Record<keyof typeof calls, Promise<request.Response>>;
        const { PrismaClient } = await import('@prisma/client');
        const blocker = new PrismaClient();
        try {
          await blocker.$transaction(async (tx) => {
            // Hold the gift's own row. Each request runs until it needs that row, or the event the first one locked, and waits:
            // all three overlap, queued in this order, and are let go together.
            await tx.$queryRaw`SELECT id FROM "ClaimPass" WHERE id = ${gift.passId} FOR UPDATE`;
            for (const [index, name] of order.entries()) {
              pending[name] = Promise.resolve(calls[name]().timeout({ deadline: 10_000 }));
              await waitForBlocked(tx, index + 1);
            }
          }, { timeout: 10_000 });
        } finally {
          await blocker.$disconnect();
        }
        const [collected, released, refund] = [await pending.collect, await pending.release, await pending.refund];
        const result = await outcome(gift);
        if (first === 'the collection') {
          expect([collected.status, released.status, released.body.error, refund.status, refund.body.error])
            .toEqual([200, 400, 'pass_redeemed', 409, 'nothing_to_refund']);
          expect([result.toRecipient, result.toSender]).toEqual([30_000_000n, 0n]);
          expect((await gift.pass()).status).toBe('REDEEMED');
        } else {
          expect([released.status, collected.status, refund.status, refund.body.refundAtomic]).toEqual([200, 400, 200, stroops('3')]);
          expect(['pass_expired', 'window_closed']).toContain(collected.body.error);
          expect([result.toRecipient, result.toSender]).toEqual([0n, 30_000_000n]);
          expect((await gift.pass()).status).toBe('EXPIRED');
        }

        // Every request made again, and the expiry passing: nothing more is paid, held or refunded.
        const jobs = (await payoutJobs(gift.projectId)).map((row) => row.id);
        await gift.collect(gift.asMaya);
        await gift.release();
        const again = await gift.refund();
        expect([again.status, again.body.error]).toEqual([409, 'nothing_to_refund']);
        advance(61 * 60_000);
        await gift.project().expect(200);
        const late = await gift.refund();
        expect([late.status, late.body.error]).toEqual([409, 'nothing_to_refund']);
        expect((await payoutJobs(gift.projectId)).map((row) => row.id)).toEqual(jobs);
        expect(await outcome(gift)).toMatchObject({ toRecipient: result.toRecipient, toSender: result.toSender });
      },
      30_000,
    );

    it('B-17 collection, release and refund together as the gift expires: the refund takes the 3 XLM once and the collection is refused', async () => {
      const gift = await boundGift({ minutes: 60 });
      advance(59 * 60_000);
      const { PrismaClient } = await import('@prisma/client');
      const blocker = new PrismaClient();
      let pending: Promise<request.Response>[] = [];
      let released: request.Response | undefined;
      try {
        await blocker.$transaction(async (tx) => {
          await tx.$executeRaw`LOCK TABLE "QrEvent" IN EXCLUSIVE MODE`;
          pending = [gift.collect(gift.asMaya), gift.refund(gift.asJules, { expectedRefundAtomic: stroops('3') })]
            .map((call) => Promise.resolve(call.timeout({ deadline: 10_000 })));
          await waitForBlocked(tx, 2);
          advance(2 * 60_000); // both are waiting for the event's lock when the hold ends
          released = await gift.release().timeout({ deadline: 5_000 }); // the release needs no event lock: it lands first
        }, { timeout: 15_000 });
      } finally {
        await blocker.$disconnect();
      }
      const [collected, refund] = await Promise.all(pending);
      expect(released?.status).toBe(200);
      expect(collected.status).toBe(400);
      expect(['pass_expired', 'window_closed']).toContain(collected.body.error);
      expect([refund.status, refund.body.refundAtomic]).toEqual([200, stroops('3')]);
      const result = await outcome(gift);
      expect([result.toRecipient, result.toSender]).toEqual([0n, 30_000_000n]);

      // Asked again, each answers the same and nothing more is paid or held. The hold ends once.
      const jobs = (await payoutJobs(gift.projectId)).map((row) => row.id);
      expect((await gift.collect(gift.asMaya)).status).toBe(400);
      const second = await gift.refund();
      expect([second.status, second.body.error]).toEqual([409, 'nothing_to_refund']);
      await gift.release();
      await gift.project().expect(200);
      await gift.project().expect(200);
      expect((await gift.pass()).status).toBe('EXPIRED');
      expect((await payoutJobs(gift.projectId)).map((row) => row.id)).toEqual(jobs);
      expect(await prisma.qrEvent.findUniqueOrThrow({ where: { projectId: gift.projectId } }))
        .toMatchObject({ redeemed: 0, spentAtomic: 0n, paidAtomic: 0n, refundedAtomic: 30_000_000n });
    }, 30_000);

    it('B-22 the sender cancels an uncollected gift: only the sender can, it succeeds once, the 3 XLM becomes refundable once, and the recipient sees the gift is no longer available', async () => {
      const gift = await boundGift({ minutes: 60 });
      const maya = gift.maya.publicKey();
      const third = session(Keypair.random().publicKey());

      // Only the sender's session can cancel: not the recipient, a third wallet, a signed-out caller or an expired session.
      const before = await rowsOf(gift.projectId);
      const others: [Headers, number][] = [[gift.asMaya, 403], [third, 403], [signedOut, 401], [expiredSession(gift.jules.publicKey()), 401]];
      for (const [headers, status] of others) expect((await gift.release(headers)).status).toBe(status);
      await expectUnchanged(gift.projectId, before);
      expect((await gift.open(gift.asMaya).expect(200)).body).toMatchObject({ status: 'ISSUED', canCollect: true });
      const held = await gift.refund();
      expect([held.status, held.body.error]).toEqual([409, 'nothing_to_refund']);

      // The sender cancels, well before the gift's own expiry. A second cancel changes nothing.
      expect((await gift.release().expect(200)).body.success).toBe(true);
      const cancelled = await rowsOf(gift.projectId);
      expect(cancelled.project.claimPasses[0]).toMatchObject({ status: 'EXPIRED', walletAddress: null, redeemedAt: null, boundWallet: maya });
      expect(cancelled.project.recipients[0].status).toBe('EXPIRED');
      expect(cancelled.project.claimPasses[0].expiresAt.getTime()).toBeGreaterThan(Date.now());
      await gift.release().expect(200);
      await expectUnchanged(gift.projectId, cancelled);

      // The recipient, signed in, is told the gift is no longer available and is offered no collection. Trying anyway
      // is refused and books nothing. Everyone else still gets the generic answer and nothing more.
      const seen = await gift.open(gift.asMaya).expect(200);
      expect(seen.body).toMatchObject({ access: 'recipient', status: 'ENDED', canCollect: false, redeemedAt: null, payout: null });
      const tried = await gift.collect(gift.asMaya);
      expect([tried.status, tried.body.error]).toEqual([400, 'pass_expired']);
      for (const headers of [signedOut, gift.asJules, third]) {
        const page = await gift.open(headers);
        expect([page.status, page.text]).toEqual([200, JSON.stringify(GENERIC)]);
        const write = await gift.collect(headers);
        expect([write.status, write.body]).toEqual([401, SIGN_IN]);
      }
      expect((await gift.record().expect(200)).body.gifts[0]).toMatchObject({ status: 'ENDED', link: gift.link, payout: null });
      await expectUnchanged(gift.projectId, cancelled);
      expect(await gift.job()).toBeNull();

      // The 3 XLM is the sender's to take back, once, through the existing refund, and the existing worker pays it.
      const freed = await gift.funding();
      expect([freed.reservedAtomic, freed.availableAtomic]).toEqual(['0', stroops('3')]);
      const refund = await gift.refund(gift.asJules, { expectedRefundAtomic: stroops('3') }).expect(200);
      expect(refund.body.refundAtomic).toBe(stroops('3'));
      const again = await gift.refund();
      expect([again.status, again.body.error]).toEqual([409, 'nothing_to_refund']);
      const [job, ...extra] = await payoutJobs(gift.projectId);
      expect(extra).toEqual([]);
      expect(job.payload).toMatchObject({ sponsorType: 'REFUND', recipient: gift.jules.publicKey(), amount: '3' });
      await deferOtherJobs(job.id);
      await newWorker().tick();
      expect(credits(gift.jules.publicKey()).filter((credit) => credit.from === distribution.publicKey()).map((credit) => credit.amount)).toEqual(['3.0000000']);
      expect(credits(maya).filter((credit) => credit.from === distribution.publicKey())).toEqual([]);

      // Cancelled, collected or refunded again, and after the gift's own expiry: nothing more moves.
      await gift.release().expect(200);
      expect((await gift.collect(gift.asMaya)).status).toBe(400);
      advance(61 * 60_000);
      await gift.project().expect(200);
      const late = await gift.refund();
      expect([late.status, late.body.error]).toEqual([409, 'nothing_to_refund']);
      expect((await gift.open(gift.asMaya).expect(200)).body).toMatchObject({ status: 'EXPIRED', canCollect: false });
      expect((await payoutJobs(gift.projectId)).map((row) => row.id)).toEqual([job.id]);
      expect(await outcome(gift)).toMatchObject({ toRecipient: 0n, toSender: 30_000_000n });
    }, 30_000);

    it('B-22 once a collection is booked the cancel is refused, while the payout is pending and after it is confirmed, and the payout goes to the stored wallet once', async () => {
      const gift = await boundGift({ minutes: 60 });
      const maya = gift.maya.publicKey();
      const booked = await gift.collect(gift.asMaya).expect(200);
      expect(booked.body).toMatchObject({ status: 'REDEEMED', payout: { status: 'queued', destination: maya } });

      const pending = await rowsOf(gift.projectId);
      const whilePending = await gift.release();
      expect([whilePending.status, whilePending.body.error]).toEqual([400, 'pass_redeemed']);
      await expectUnchanged(gift.projectId, pending);

      // The existing worker pays the booked collection on the simulated ledger: one credit, to the stored wallet.
      const [job, ...extra] = await payoutJobs(gift.projectId);
      expect(extra).toEqual([]);
      await deferOtherJobs(job.id);
      await newWorker().tick();
      const paid = credits(maya).filter((credit) => credit.from === distribution.publicKey());
      expect(paid.map((credit) => credit.amount)).toEqual(['3.0000000']);
      const settled = await gift.job();
      expect([settled?.txHash, settled?.confirmedAt !== null]).toEqual([paid[0].hash, true]);

      const confirmed = await rowsOf(gift.projectId);
      const whenConfirmed = await gift.release();
      expect([whenConfirmed.status, whenConfirmed.body.error]).toEqual([400, 'pass_redeemed']);
      await expectUnchanged(gift.projectId, confirmed);
      expect((await gift.open(gift.asMaya).expect(200)).body)
        .toMatchObject({ status: 'REDEEMED', payout: { id: booked.body.payout.id, status: 'confirmed', destination: maya, txHash: paid[0].hash } });

      // Nothing for the sender to take back, and a second run of the worker pays nothing more.
      const refund = await gift.refund();
      expect([refund.status, refund.body.error]).toEqual([409, 'nothing_to_refund']);
      await newWorker().tick();
      expect(credits(maya).filter((credit) => credit.from === distribution.publicKey())).toEqual(paid);
      expect(await outcome(gift)).toMatchObject({ toRecipient: 30_000_000n, toSender: 0n });
    }, 30_000);

    // ----------------------------------------------------------------------------------------------------------
    // Check B-23 (the owner's rule correction of 23 December). For a bound gift the expiry governs only collecting
    // it. Once the payment is confirmed the recipient keeps one private thank-you, also after the gift's own expiry.
    // An ordinary emailed gift keeps the rule it had: a first reply closes at its expiry.
    // ----------------------------------------------------------------------------------------------------------
    describe('B-23 the thank-you after the expiry', () => {
      const alertsOf = (wallet: string) => prisma.notification.findMany({ where: { walletAddress: wallet } });
      const repliesOf = (passId: string) => prisma.giftThankYou.findMany({ where: { claimPassId: passId } });
      /** A sign-in made now, with a token of its own: another device, or the same person coming back later. */
      const newSignIn = (wallet: string): Headers => ({
        Authorization: 'Bearer ' + jwt.sign({ sub: wallet, network: NETWORK, jti: hex(4) }, process.env.JWT_SECRET as string, { expiresIn: 600 }),
      });
      const UNAVAILABLE = [409, { error: 'gift_unavailable' }];

      it('B-23a paid before the expiry, thanked after it: the receipt reopens with a new sign-in, one reply is accepted, and the sender has one alert and sees it in the record', async () => {
        const gift = await boundGift({ minutes: 60 });
        const maya = gift.maya.publicKey();
        await gift.collect(gift.asMaya).expect(200);
        await settle(gift);
        const receipt = (await gift.open(gift.asMaya).expect(200)).body;
        expect(receipt).toMatchObject({ status: 'REDEEMED', canCollect: false, payout: { status: 'confirmed', destination: maya }, reply: null });

        advance(26 * HOUR); // the gift lived one hour
        await gift.project().expect(200); // the sender's page sweeps expired holds; this gift was collected, so nothing ends
        const later = newSignIn(maya);
        expect((await gift.open(later).expect(200)).body).toEqual(receipt);
        expect((await gift.replyState(later).expect(200)).body).toEqual({ senderName: 'Jules', reply: null });
        expect((await gift.reply(later, 'Thank you, Jules!').expect(200)).body.created).toBe(true);

        const [reply, ...moreReplies] = await repliesOf(gift.passId);
        expect(moreReplies).toEqual([]);
        expect(reply.text).toBe('Thank you, Jules!');
        const [alert, ...moreAlerts] = await alertsOf(gift.jules.publicKey());
        expect(moreAlerts).toEqual([]);
        expect(alert).toMatchObject({ id: reply.notificationId, type: 'THANK_YOU', read: false });
        expect((await gift.record().expect(200)).body.gifts[0]).toMatchObject({
          status: 'REDEEMED', payout: { status: 'confirmed', destination: maya },
          reply: { text: 'Thank you, Jules!', createdAt: reply.createdAt.toISOString(), notificationId: alert.id },
        });

        // The receipt now carries the reply's time. A second note, then or on a later visit, changes nothing.
        expect((await gift.open(later).expect(200)).body).toEqual({ ...receipt, reply: { createdAt: reply.createdAt.toISOString() } });
        expect((await gift.reply(later, 'One more').expect(200)).body.created).toBe(false);
        advance(26 * HOUR);
        expect((await gift.reply(newSignIn(maya), 'And another').expect(200)).body.created).toBe(false);
        expect((await repliesOf(gift.passId)).map((row) => row.text)).toEqual(['Thank you, Jules!']);
        expect(await alertsOf(gift.jules.publicKey())).toHaveLength(1);

        // The payment and the refund are as they were: one payout, and nothing for the sender to take back.
        const refund = await gift.refund();
        expect([refund.status, refund.body.error]).toEqual([409, 'nothing_to_refund']);
        expect(await outcome(gift)).toMatchObject({ toRecipient: 30_000_000n, toSender: 0n });
      });

      it('B-23b a payment that settles after the expiry: no reply while it is unsettled, then the reply is offered and accepted once', async () => {
        const gift = await boundGift({ minutes: 60 });
        const maya = gift.maya.publicKey();
        await gift.collect(gift.asMaya).expect(200); // booked before the expiry
        const [job] = await payoutJobs(gift.projectId);

        // The worker is stopped after the ledger pays and before the database records it, as in the B-8 test.
        await deferOtherJobs(job.id);
        const stopped = newWorker();
        stopped.reconcileStored = () => new Promise(() => {});
        await fetch(sim.url + '/__sim/faults', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fault: 'apply-then-drop' }) });
        void stopped.tick();
        await until(() => credits(maya).some((credit) => credit.from === distribution.publicKey()), 'the ledger to pay');

        // The gift's expiry passes with the payment still unsettled: no reply yet, by either call.
        advance(61 * 60_000);
        expect((await gift.open(gift.asMaya).expect(200)).body).toMatchObject({ status: 'REDEEMED', payout: { status: 'submitted' } });
        for (const early of [await gift.replyState(gift.asMaya), await gift.reply(gift.asMaya)]) {
          expect([early.status, early.body]).toEqual(UNAVAILABLE);
        }
        expect(await alertsOf(gift.jules.publicKey())).toEqual([]);

        // A restarted worker settles it. Now the reply is offered, and accepted once.
        await prisma.outbox.update({ where: { id: job.id }, data: { lockedAt: new Date(Date.now() - 120_000) } });
        await newWorker().tick();
        expect((await gift.job())?.confirmedAt).toBeNull(); // the first of its two looks
        await secondLook(newWorker());
        expect((await gift.job())?.confirmedAt).not.toBeNull();
        expect((await gift.open(gift.asMaya).expect(200)).body).toMatchObject({ status: 'REDEEMED', payout: { status: 'confirmed', destination: maya } });
        expect((await gift.replyState(gift.asMaya).expect(200)).body).toEqual({ senderName: 'Jules', reply: null });
        const first = await gift.reply(gift.asMaya, 'It arrived. Thank you!').expect(200);
        const second = await gift.reply(gift.asMaya, 'Once more').expect(200);
        expect([first.body.created, second.body.created]).toEqual([true, false]);
        expect((await repliesOf(gift.passId)).map((row) => row.text)).toEqual(['It arrived. Thank you!']);
        expect(await alertsOf(gift.jules.publicKey())).toHaveLength(1);
        expect(credits(maya).filter((credit) => credit.from === distribution.publicKey()).map((credit) => credit.amount)).toEqual(['3.0000000']);
        expect(await outcome(gift)).toMatchObject({ toRecipient: 30_000_000n, toSender: 0n });
      }, 30_000);

      it('B-23c no duplicates after the expiry: two replies together from two sign-ins, and two more after the modules are reloaded, leave one stored reply and one alert', async () => {
        const gift = await boundGift({ minutes: 60 });
        const maya = gift.maya.publicKey();
        await gift.collect(gift.asMaya).expect(200);
        await settle(gift);
        advance(26 * HOUR);

        const texts = ['Thank you, Jules!', 'You made my week'];
        const [a, b] = await raceBehindLock('Notification', () => [gift.reply(newSignIn(maya), texts[0]), gift.reply(newSignIn(maya), texts[1])]);
        expect([a.status, b.status]).toEqual([200, 200]);
        expect([a.body.created, b.body.created].sort()).toEqual([false, true]);
        const [reply, ...moreReplies] = await repliesOf(gift.passId);
        expect(moreReplies).toEqual([]);
        expect(texts).toContain(reply.text);
        expect((await alertsOf(gift.jules.publicKey())).map((row) => row.id)).toEqual([reply.notificationId]);

        // The process restarts: freshly loaded code with nothing in memory, and two more replies arrive together.
        vi.resetModules();
        const restarted = express().use(express.json()).use('/api/bound-gifts', (await import('../routes/bound-gift.js')).default);
        const restartedDb = (await import('../db/client.js')).prisma;
        expect(restartedDb).not.toBe(prisma);
        try {
          const send = (text: string) => request(restarted).post(gift.path + '/reply').set(newSignIn(maya)).send({ text });
          const [c, d] = await Promise.all([send('After the restart'), send('And again')]);
          expect([c.status, d.status, c.body.created, d.body.created]).toEqual([200, 200, false, false]);
          expect((await request(restarted).get(gift.path).set(newSignIn(maya)).expect(200)).body.reply).toEqual({ createdAt: reply.createdAt.toISOString() });
        } finally {
          await restartedDb.$disconnect();
        }
        expect((await repliesOf(gift.passId)).map((row) => row.text)).toEqual([reply.text]);
        expect((await alertsOf(gift.jules.publicKey())).map((row) => row.id)).toEqual([reply.notificationId]);
      }, 20_000);

      it('B-23d what the expiry still governs: an uncollected gift after its expiry cannot be collected or replied to and is refunded as before, and a cancelled gift cannot be replied to', async () => {
        const gift = await boundGift({ minutes: 60 });
        advance(61 * 60_000);
        const collected = await gift.collect(gift.asMaya);
        expect(collected.status).toBe(400);
        expect(['pass_expired', 'window_closed']).toContain(collected.body.error);
        for (const call of [await gift.replyState(gift.asMaya), await gift.reply(gift.asMaya)]) {
          expect([call.status, call.body]).toEqual(UNAVAILABLE);
        }
        const refund = await gift.refund(gift.asJules, { expectedRefundAtomic: stroops('3') }).expect(200);
        expect(refund.body.refundAtomic).toBe(stroops('3'));
        const again = await gift.refund();
        expect([again.status, again.body.error]).toEqual([409, 'nothing_to_refund']);
        await gift.project().expect(200);
        expect((await gift.open(gift.asMaya).expect(200)).body).toMatchObject({ status: 'EXPIRED', canCollect: false, payout: null, reply: null });
        expect([(await gift.reply(gift.asMaya)).status, (await gift.collect(gift.asMaya)).status]).toEqual([409, 400]);
        expect([await repliesOf(gift.passId), await alertsOf(gift.jules.publicKey())]).toEqual([[], []]);
        expect(await outcome(gift)).toMatchObject({ toRecipient: 0n, toSender: 30_000_000n });

        // Cancelled by the sender: never collected, so never thanked, before its own expiry or after.
        const cancelled = await boundGift({ minutes: 60 });
        await cancelled.release().expect(200);
        for (const wait of [0, 61 * 60_000]) {
          advance(wait);
          for (const call of [await cancelled.replyState(cancelled.asMaya), await cancelled.reply(cancelled.asMaya)]) {
            expect([call.status, call.body]).toEqual(UNAVAILABLE);
          }
        }
        expect([await repliesOf(cancelled.passId), await alertsOf(cancelled.jules.publicKey())]).toEqual([[], []]);
      });

      it('B-23e an ordinary emailed gift keeps its rule: a first reply by its browser-held key after the expiry is refused, and a reply made in time stays readable', async () => {
        /** An ordinary gift, collected and paid, with the reply key its collecting browser holds. It expires in an hour. */
        async function paidOrdinaryGift() {
          const owner = Keypair.random().publicKey();
          const wallet = Keypair.random().publicKey();
          const key = hex();
          const txHash = hex();
          const email = 'sam@example.invalid';
          const issuedAt = new Date(Date.now() - 60_000);
          const expiresAt = new Date(Date.now() + HOUR);
          const { id: projectId } = await prisma.project.create({
            data: { name: 'Private gift', kind: 'STANDARD', ownerWallet: owner, status: 'ACTIVE', assetCode: 'XLM', budget: '3', issueAt: issuedAt },
          });
          const { id: eventId } = await prisma.qrEvent.create({ data: {
            projectId, eventType: 'DIRECT', poolSize: 1, startAt: issuedAt, endAt: issuedAt, redemptionEndsAt: expiresAt, graceMinutes: 0,
            redemptionMode: 'DURING_EVENT_AND_AFTER', metadata: { senderName: 'Dana', presentation }, redeemed: 1,
            amountAtomic: 30_000_000n, fundedAtomic: 30_000_000n, spentAtomic: 30_000_000n, paidAtomic: 30_000_000n,
          } });
          const { id: passId } = await prisma.claimPass.create({ data: {
            projectId, email, status: 'REDEEMED', issuedAt, expiresAt, redeemedAt: new Date(), walletAddress: wallet, reservedAmount: '3',
            tokenHash: sha(hex()), claimTxHash: txHash, replyKeyHash: sha(key),
          } });
          const { id: recipientId } = await prisma.recipient.create({
            data: { projectId, name: 'Sam', email, amount: '3', assetCode: 'XLM', channel: 'EMAIL', status: 'OPENED', claimPassId: passId },
          });
          const { id: payoutId } = await prisma.outbox.create({ data: {
            type: 'QR_PAYOUT', dedupeKey: 'qr_payout:' + passId, txHash, confirmedAt: new Date(), processedAt: new Date(),
            payload: {
              sponsorType: 'GIFT', projectId, eventId, claimId: passId, recipientId, recipient: wallet,
              amount: '3', amountAtomic: '30000000', assetCode: 'XLM', requestedAsset: 'XLM',
            },
          } });
          const path = '/api/thanks/gifts/' + payoutId;
          return {
            owner, passId,
            state: () => request(app).get(path).set('Authorization', 'GiftReply ' + key),
            send: (text: string) => request(app).post(path).set('Authorization', 'GiftReply ' + key).send({ text }),
          };
        }
        const silent = await paidOrdinaryGift();
        const thanked = await paidOrdinaryGift();
        expect((await silent.state().expect(200)).body).toEqual({ senderName: 'Dana', reply: null });
        const inTime = await thanked.send('Thank you!').expect(200);
        expect(inTime.body.created).toBe(true);

        advance(2 * HOUR);
        // No first reply after the expiry, as today.
        for (const call of [await silent.state(), await silent.send('Too late')]) {
          expect([call.status, call.body]).toEqual(UNAVAILABLE);
        }
        expect([await repliesOf(silent.passId), await alertsOf(silent.owner)]).toEqual([[], []]);
        // A reply made in time is still shown, and still the only one.
        expect((await thanked.state().expect(200)).body).toEqual({ senderName: 'Dana', reply: inTime.body.reply });
        expect((await thanked.send('Another').expect(200)).body).toEqual({ senderName: 'Dana', reply: inTime.body.reply, created: false });
        expect((await repliesOf(thanked.passId)).map((row) => row.text)).toEqual(['Thank you!']);
        expect(await alertsOf(thanked.owner)).toHaveLength(1);
      });
    });
  });

  // ------------------------------------------------------------------------------------------------------------
  // Sending, reading, collecting and replying (checks B-1, B-6, B-7, B-9, B-11, B-12, B-13, B-15 and B-18).
  // ------------------------------------------------------------------------------------------------------------
  describe('one private gift, from sending to the reply', () => {
    it('B-1 one gift and one hold however often it is sent; a deliberate second gift is a second hold; details changed after the fact are refused', async () => {
      const draft = await fundedDraft();
      // The key that named the gift before anything was sent: the same key and details give the same project back.
      const replay = await draft.create().expect(200);
      expect([replay.body.project.id, replay.headers['idempotent-replayed']]).toEqual([draft.projectId, 'true']);
      const changed = await request(app).post('/api/qr/projects').set(draft.asJules).set('Idempotency-Key', draft.key)
        .send({ name: 'For Maya', assetCode: 'XLM', budget: '4' });
      expect([changed.status, changed.body.error]).toEqual([409, 'idempotency_key_reused']);
      const doubled = await draft.addRecipient();
      expect([doubled.status, doubled.body.error]).toEqual([409, 'duplicate_wallet']);

      // A double click.
      const [first, second] = await Promise.all([draft.send(), draft.send()]);
      expect([first.status, second.status]).toEqual([200, 200]);
      expect([first.body.sent, second.body.sent].sort()).toEqual([0, 1]);
      const [pass, ...others] = await draft.passes();
      expect(others).toEqual([]);
      expect(pass).toMatchObject({
        status: 'ISSUED', email: null, boundWallet: draft.maya.publicKey(), boundNetwork: NETWORK, tokenHash: 'bound:' + pass.boundLocator,
      });
      expect(pass.boundLocator).toMatch(/^[0-9a-f]{32}$/);
      expect(pass.reservedAmount.toString()).toBe('3');
      const held = await draft.funding();
      expect([held.reservedAtomic, held.availableAtomic]).toEqual([stroops('3'), '0']);

      // A reload after the answer was lost: nothing new, the same link and the same expiry.
      const record = (await draft.record().expect(200)).body.gifts;
      const reload = await draft.send().expect(200);
      expect(reload.body.sent).toBe(0);
      expect((await draft.record().expect(200)).body.gifts).toEqual(record);
      expect(record).toHaveLength(1);
      expect(record[0]).toMatchObject({ link: WEB + '/gift/' + pass.boundLocator, expiresAt: pass.expiresAt.toISOString(), status: 'ISSUED' });
      expect(await draft.passes()).toHaveLength(1);
      expect((await draft.funding()).reservedAtomic).toBe(stroops('3'));

      // The same request naming another wallet: refused, and the gift that exists is untouched.
      const other = Keypair.random().publicKey();
      const renamed = await draft.send({ expected: [{ email: '', amountAtomic: stroops('3'), wallet: other, network: NETWORK }] });
      expect([renamed.status, renamed.body.error]).toEqual([409, 'recipients_changed']);
      const edited = await request(app).patch('/api/recipients/' + draft.recipientId).set(draft.asJules).send({ wallet: other });
      expect([edited.status, edited.body.error]).toEqual([409, 'recipients_locked']);
      expect((await draft.passes())[0].boundWallet).toBe(draft.maya.publicKey());

      // A deliberate second gift from Jules to the same wallet: its own project, its own gift, its own hold.
      const again = await boundGift({ jules: draft.jules, maya: draft.maya });
      expect(again.projectId).not.toBe(draft.projectId);
      expect(again.locator).not.toBe(pass.boundLocator);
      expect((await again.funding()).reservedAtomic).toBe(stroops('3'));
      expect((await draft.funding()).reservedAtomic).toBe(stroops('3'));
    });

    it('B-1 a creation asked again two days later gives the first project, whose gift is out: nothing new could be paid; only a deleted project frees its key', async () => {
      const gift = await boundGift();
      const unpaid = 'gift-' + hex(8);
      const make = (to: express.Express, key: string, budget = gift.amount) => request(to).post('/api/qr/projects').set(gift.asJules)
        .set('Idempotency-Key', key).send({ name: 'For Maya', assetCode: 'XLM', budget });
      const removed = (await make(app, unpaid).expect(200)).body.project.id as string;
      const ofJules = () => prisma.project.count({ where: { ownerWallet: gift.jules.publicKey() } });
      await prisma.projectCreateKey.updateMany({
        where: { projectId: { in: [gift.projectId, removed] } }, data: { createdAt: new Date(Date.now() - 49 * HOUR) },
      });
      await prisma.project.delete({ where: { id: removed } });
      expect([await ofJules(), await prisma.projectCreateKey.count({ where: { projectId: removed } })]).toEqual([1, 0]);

      // An older tab tries again, and the process that made the project has been restarted since.
      vi.resetModules();
      const restarted = express().use(express.json()).use('/api/qr', (await import('../routes/qr.js')).default);
      const restartedDb = (await import('../db/client.js')).prisma;
      expect(restartedDb).not.toBe(prisma);
      try {
        const again = await make(restarted, gift.key);
        expect([again.status, again.body.project.id, again.headers['idempotent-replayed']]).toEqual([200, gift.projectId, 'true']);
        const changed = await make(restarted, gift.key, '4');
        expect([changed.status, changed.body.error]).toEqual([409, 'idempotency_key_reused']);
        expect(await ofJules()).toBe(1);
        const fresh = await make(restarted, unpaid);
        expect([fresh.status, fresh.headers['idempotent-replayed'], await ofJules()]).toEqual([200, undefined, 2]);
      } finally {
        await restartedDb.$disconnect();
      }
      expect((await gift.project().expect(200)).body.project.recipients.map((r: { status: string }) => r.status.toLowerCase())).toEqual(['issued']);
    });

    it('G1 a gift cannot be bound to the sender, to the paying account, to another network or to a malformed address', async () => {
      await withBoundRoutes();
      setting(true);
      const jules = Keypair.random();
      const asJules = session(jules.publicKey());
      const project = (await request(app).post('/api/qr/projects').set(asJules).send({ name: 'For me', assetCode: 'XLM', budget: '3' }).expect(200)).body.project;
      const add = (fields: object) => request(app).post('/api/recipients').set(asJules).send({ projectId: project.id, name: 'Maya', amount: '3', ...fields });
      const cases: [object, number, string][] = [
        [{ wallet: jules.publicKey(), network: NETWORK }, 400, 'recipient_is_sender'],
        [{ wallet: distribution.publicKey(), network: NETWORK }, 400, 'recipient_is_distribution'],
        [{ wallet: Keypair.random().publicKey(), network: OTHER_NETWORK }, 400, 'network_mismatch'],
        [{ network: NETWORK }, 400, 'wallet_required'],
        [{ wallet: 'GABC', network: NETWORK }, 400, 'validation_failed'],
      ];
      for (const [fields, status, error] of cases) {
        const answer = await add(fields);
        expect([answer.status, answer.body.error]).toEqual([status, error]);
      }
      expect(await prisma.recipient.count({ where: { projectId: project.id } })).toBe(0);
    });

    it('B-6 B-7 B-9 the recipient reads the gift with each new sign-in, collects to the stored wallet only, and an expired sign-in collects nothing', async () => {
      const gift = await boundGift();
      const maya = gift.maya.publicKey();
      const seen = await gift.open(gift.asMaya).expect(200);
      expect(seen.body).toEqual({
        access: 'recipient', status: 'ISSUED', amount: '3', assetCode: 'XLM', presentation: issued, note: NOTE, senderName: 'Jules',
        wallet: maya, network: NETWORK, expiresAt: (await gift.pass()).expiresAt.toISOString(), canCollect: true,
        redeemedAt: null, payout: null, reply: null,
      });
      expect(seen.headers['cache-control']).toBe('private, no-store');
      const returning = { Authorization: 'Bearer ' + jwt.sign({ sub: maya, network: NETWORK, jti: hex(4) }, process.env.JWT_SECRET as string, { expiresIn: 600 }) };
      expect((await gift.open(returning).expect(200)).body).toEqual(seen.body);
      const before = await rowsOf(gift.projectId);

      // Her sign-in expires before she collects: she is asked to sign in again, and nothing was booked.
      const lapsed = await gift.collect(expiredSession(maya));
      expect([lapsed.status, lapsed.body]).toEqual([401, SIGN_IN]);
      // What is paid comes from the stored row alone: the stored wallet, in XLM, with no memo. A request may be empty or
      // name that same wallet. Anything else is refused and nothing is booked.
      const muxed = new MuxedAccount(new Account(maya, '0'), '7').accountId();
      expect(muxed).toMatch(/^M[A-Z2-7]{68}$/);
      const refusals: [object, number, string][] = [
        [{ wallet: Keypair.random().publicKey() }, 403, 'wallet_mismatch'],
        [{ wallet: muxed }, 403, 'wallet_mismatch'],
        [{ receiveAsset: 'USDC' }, 400, 'invalid_request'],
        [{ wallet: maya, receiveAsset: 'USDC' }, 400, 'invalid_request'],
        [{ memo: '12345' }, 400, 'invalid_request'],
        [{ wallet: maya, memo: '12345', memoType: 'id' }, 400, 'invalid_request'],
      ];
      for (const [body, status, error] of refusals) {
        const refused = await gift.collect(gift.asMaya, body);
        expect([refused.status, refused.body.error], JSON.stringify(Object.keys(body))).toEqual([status, error]);
      }
      await expectUnchanged(gift.projectId, before);

      // Signed in again, she collects once: one job, to the stored wallet.
      const collected = await gift.collect(returning, { wallet: maya }).expect(200);
      expect(collected.body).toMatchObject({ status: 'REDEEMED', canCollect: false, payout: { kind: 'GIFT', status: 'queued', destination: maya, amountAtomic: stroops('3') } });
      expect((await gift.collect(gift.asMaya).expect(200)).body).toEqual(collected.body);
      const pass = await gift.pass();
      expect([pass.status, pass.walletAddress, pass.replyKeyHash, pass.boundWallet]).toEqual(['REDEEMED', maya, null, maya]);
      const jobs = await prisma.outbox.findMany({ where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: gift.projectId } } });
      expect(jobs).toHaveLength(1);
      expect(jobs[0]).toMatchObject({
        dedupeKey: 'qr_payout:' + gift.passId,
        payload: { recipient: maya, amount: '3', amountAtomic: stroops('3'), assetCode: 'XLM', sponsorType: 'GIFT', requestedAsset: 'XLM', recipientId: gift.recipientId },
      });
      expect(collected.text).not.toContain('replyKey');
    });

    it('B-11 B-12 B-13 payment processing, then the receipt; the reply only after confirmation, once, with one alert; 26 hours later both sides still see it', async () => {
      const gift = await boundGift();
      const alerts = () => prisma.notification.findMany({ where: { walletAddress: gift.jules.publicKey() } });
      await gift.collect(gift.asMaya).expect(200);
      const processing = await gift.open(gift.asMaya).expect(200);
      expect(processing.body).toMatchObject({ status: 'REDEEMED', payout: { status: 'queued', txHash: null, confirmedAt: null }, reply: null });
      for (const early of [await gift.replyState(gift.asMaya), await gift.reply(gift.asMaya)]) {
        expect([early.status, early.body]).toEqual([409, { error: 'gift_unavailable' }]);
      }
      expect(await alerts()).toEqual([]);

      await settle(gift);
      const receipt = await gift.open(gift.asMaya).expect(200);
      expect(receipt.body.payout).toMatchObject({ id: processing.body.payout.id, status: 'confirmed' });
      expect(receipt.body.payout.txHash).toMatch(/^[0-9a-f]{64}$/);
      expect((await gift.replyState(gift.asMaya).expect(200)).body).toEqual({ senderName: 'Jules', reply: null });

      // Two replies from two devices at once.
      const texts = ['Thank you, Jules!', 'You made my week'];
      const [a, b] = await raceBehindLock('Notification', () => [gift.reply(gift.asMaya, texts[0]), gift.reply(gift.asMaya, texts[1])]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect([a.body.created, b.body.created].sort()).toEqual([false, true]);
      const replies = await prisma.giftThankYou.findMany({ where: { claimPassId: gift.passId } });
      expect(replies).toHaveLength(1);
      expect(texts).toContain(replies[0].text);
      const [alert, ...moreAlerts] = await alerts();
      expect(moreAlerts).toEqual([]);
      expect(alert).toMatchObject({ id: replies[0].notificationId, type: 'THANK_YOU', read: false });
      const third = await gift.reply(gift.asMaya, 'One more').expect(200);
      expect(third.body).toEqual({ senderName: 'Jules', reply: { createdAt: replies[0].createdAt.toISOString() }, created: false });
      expect(await alerts()).toHaveLength(1);

      // The process that saves the reply and its alert restarts (they are one write of the API; there is no separate
      // alert process). Freshly loaded code with nothing in memory: still one stored reply and one alert, also when
      // two more replies arrive together.
      vi.resetModules();
      const restarted = express().use(express.json())
        .use('/api/bound-gifts', (await import('../routes/bound-gift.js')).default)
        .use('/api/notifications', (await import('../routes/notifications.js')).default);
      const restartedDb = (await import('../db/client.js')).prisma;
      expect(restartedDb).not.toBe(prisma);
      try {
        const send = (text: string) => request(restarted).post(gift.path + '/reply').set(gift.asMaya).send({ text });
        const [c, d] = await Promise.all([send('After the restart'), send('And again')]);
        expect([c.status, d.status, c.body.created, d.body.created]).toEqual([200, 200, false, false]);
        expect((await request(restarted).get(gift.path).set(gift.asMaya).expect(200)).body.reply).toEqual({ createdAt: replies[0].createdAt.toISOString() });
        const bell = await request(restarted).get('/api/notifications').query({ type: 'thank_you' }).set(gift.asJules).expect(200);
        expect(bell.body.data.recentNotifications.map((item: { id: string }) => item.id)).toEqual([alert.id]);
        expect(bell.body.data.totalUnread).toBe(2); // the filter is for the list: Holo Blue, which the payment unlocked, is counted
      } finally {
        await restartedDb.$disconnect();
      }
      expect((await prisma.giftThankYou.findMany({ where: { claimPassId: gift.passId } })).map((reply) => reply.text)).toEqual([replies[0].text]);
      const bellHolds = async () => (await alerts()).map((item) => [item.type === 'THANK_YOU' ? item.id : item.title, item.type, item.read]).sort();
      const unread = [[alert.id, 'THANK_YOU', false], ['Holo Blue unlocked', 'SYSTEM', false]].sort();
      expect(await bellHolds()).toEqual(unread);

      // 26 hours later (the gift lives a week): the same receipt and reply for Maya, the record and the reply for Jules.
      advance(26 * HOUR);
      const later = await gift.open(gift.asMaya).expect(200);
      expect(later.body).toEqual({ ...receipt.body, reply: { createdAt: replies[0].createdAt.toISOString() } });
      const record = (await gift.record().expect(200)).body.gifts[0];
      expect(record).toMatchObject({
        status: 'REDEEMED', link: gift.link, payout: { id: receipt.body.payout.id, status: 'confirmed' },
        reply: { text: replies[0].text, createdAt: replies[0].createdAt.toISOString(), notificationId: alert.id },
      });
      // Reading the record is not opening the alert.
      expect(await bellHolds()).toEqual(unread);
    }, 20_000);

    it('B-12 a recipient who never replies leaves the sender no alert', async () => {
      const gift = await boundGift();
      await gift.collect(gift.asMaya).expect(200);
      await settle(gift);
      await gift.open(gift.asMaya).expect(200);
      await gift.replyState(gift.asMaya).expect(200);
      advance(26 * HOUR);
      await gift.open(gift.asMaya).expect(200);
      expect(await prisma.notification.count({ where: { walletAddress: gift.jules.publicKey() } })).toBe(0);
      expect((await gift.record().expect(200)).body.gifts[0].reply).toBeNull();
    });

    it('B-15 a bound gift sent by email: the email holds the same link and nothing private, and the gift obeys the same rules', async () => {
      const gift = await boundGift({ email: 'Maya@Example.invalid' });
      const maya = gift.maya.publicKey();
      const pass = await gift.pass();
      expect([pass.email, pass.boundWallet, pass.tokenHash, pass.tokens]).toEqual(['maya@example.invalid', maya, 'bound:' + gift.locator, []]);
      const job = await prisma.outbox.findUniqueOrThrow({ where: { dedupeKey: 'bound_gift:' + gift.recipientId } });
      const payload = job.payload as { template: string; to: string; data: { subject: string; html: string; text: string } };
      expect([job.type, payload.template, payload.to]).toEqual(['EMAIL_SEND', 'bound_gift', 'maya@example.invalid']);
      expect(await prisma.outbox.count({ where: { dedupeKey: 'standard_gift:' + gift.recipientId } })).toBe(0);
      for (const part of [payload.data.text, payload.data.html]) {
        expect(part).toContain(gift.link);
        expect(part).toContain('A gift is waiting');
        expect(part).not.toContain('/claim-pass/');
        for (const secret of [NOTE, 'Jules', '3 XLM', maya, gift.jules.publicKey(), 'For Maya', 'personal link']) expect(part).not.toContain(secret);
      }
      expect(payload.data.subject).not.toMatch(/Jules|Maya|XLM/);
      expect((await gift.record().expect(200)).body.gifts[0]).toMatchObject({ email: 'maya@example.invalid', link: gift.link });

      // The link from the email is generic to a stranger and changes nothing; the recipient collects once, to the stored wallet.
      const before = await rowsOf(gift.projectId);
      const stranger = await gift.open(signedOut);
      expect([stranger.status, stranger.text]).toEqual([200, JSON.stringify(GENERIC)]);
      expect((await gift.collect(session(Keypair.random().publicKey()))).status).toBe(401);
      await expectUnchanged(gift.projectId, before);
      expect((await gift.open(gift.asMaya).expect(200)).body).toMatchObject({ note: NOTE, senderName: 'Jules', amount: '3' });
      const collected = await gift.collect(gift.asMaya, { wallet: Keypair.random().publicKey() });
      expect(collected.status).toBe(403);
      const [a, b] = await raceBehindLock('QrEvent', () => [gift.collect(gift.asMaya), gift.collect(gift.asMaya)]);
      expect([a.status, b.status, a.body.payout.id === b.body.payout.id]).toEqual([200, 200, true]);
      expect((await gift.job())?.payload).toMatchObject({ recipient: maya });
    }, 20_000);

    it('B-18 a wallet that is not on the ledger: 3 XLM is accepted, 1 XLM is refused before any hold, and one that disappears leaves the gift held', async () => {
      // 3 XLM, the new-wallet minimum: accepted, and collected to the stored wallet (the payment will create the account).
      const opening = await boundGift({ onLedger: false });
      expect(sim.ledger.account(opening.maya.publicKey())).toBeNull();
      expect((await opening.collect(opening.asMaya).expect(200)).body.payout).toMatchObject({ destination: opening.maya.publicKey(), status: 'queued' });
      // The existing worker pays it: one transaction that creates the account with the 3 XLM.
      const openingJob = await opening.job();
      await prisma.outbox.updateMany({
        where: { id: { not: openingJob?.id }, processedAt: null, confirmedAt: null, failedAt: null },
        data: { runAfter: new Date(Date.now() + 24 * HOUR) },
      });
      await (new OutboxWorker() as unknown as { tick(): Promise<void> }).tick();
      expect(credits(opening.maya.publicKey()).map((credit) => [credit.from, credit.amount])).toEqual([[distribution.publicKey(), '3.0000000']]);
      expect(balance(opening.maya.publicKey())).toBe(30_000_000n);
      expect((await opening.open(opening.asMaya).expect(200)).body.payout).toMatchObject({ status: 'confirmed', destination: opening.maya.publicKey() });

      // 1 XLM cannot open a wallet. Such a recipient is now refused when it is added (the G9 test below). A wallet that
      // was on the ledger then and is gone when the gift is sent is still refused when sending, before any hold.
      const small = await fundedDraft({ amount: '1' });
      delete sim.ledger.state.accounts[small.maya.publicKey()];
      const refused = await small.send();
      expect([refused.status, refused.body.error]).toEqual([400, 'wallet_not_activated']);
      expect(await small.passes()).toEqual([]);
      const untouched = await small.funding();
      expect([untouched.reservedAtomic, untouched.availableAtomic]).toEqual(['0', stroops('1')]);

      // On the ledger when bound, gone when collecting: refused for now, and the gift stays held.
      const gone = await boundGift({ amount: '1', minutes: 60 });
      const account = sim.ledger.state.accounts[gone.maya.publicKey()];
      delete sim.ledger.state.accounts[gone.maya.publicKey()];
      const waiting = await gone.collect(gone.asMaya);
      expect([waiting.status, waiting.body.error]).toEqual([400, 'wallet_not_activated']);
      expect((await gone.pass()).status).toBe('ISSUED');
      expect((await gone.funding()).reservedAtomic).toBe(stroops('1'));
      const noRefund = await gone.refund();
      expect([noRefund.status, noRefund.body.error]).toEqual([409, 'nothing_to_refund']);
      expect((await gone.open(gone.asMaya).expect(200)).body).toMatchObject({ status: 'ISSUED', canCollect: true });
      // Active again: collected.
      sim.ledger.state.accounts[gone.maya.publicKey()] = account;
      expect((await gone.collect(gone.asMaya).expect(200)).body.status).toBe('REDEEMED');
      // Had it stayed away, the hold would have ended at expiry and gone back to the sender on request.
      const never = await boundGift({ amount: '1', minutes: 60 });
      delete sim.ledger.state.accounts[never.maya.publicKey()];
      expect((await never.collect(never.asMaya)).status).toBe(400);
      advance(61 * 60_000);
      expect((await never.refund(never.asJules, { expectedRefundAtomic: stroops('1') }).expect(200)).body.refundAtomic).toBe(stroops('1'));
    });

    it('G9 when a bound recipient is added, before any funding: under the minimum to a wallet that is not on the ledger is refused with nothing stored; the minimum is accepted; a wallet on the ledger at any valid amount; a ledger that cannot be read refuses; and sending still checks again', async () => {
      await withBoundRoutes();
      setting(true);
      const jules = Keypair.random();
      sim.ledger.friendbot(jules.publicKey());
      const asJules = session(jules.publicKey());
      const newProject = async (budget: string) =>
        (await request(app).post('/api/qr/projects').set(asJules).send({ name: 'For Maya', assetCode: 'XLM', budget }).expect(200)).body.project as { id: string };
      const add = (projectId: string, fields: object) => request(app).post('/api/recipients').set(asJules).send({ projectId, name: 'Maya', network: NETWORK, ...fields });
      const stored = (projectId: string) => prisma.recipient.count({ where: { projectId } });
      const words = 'This wallet does not exist on Stellar yet, and a new wallet needs at least 3 XLM to open. Send at least 3 XLM, or ask the recipient to use a wallet that has already received XLM.';

      // Under the minimum, to a wallet that is not on the ledger: refused when it is added, one at a time or in a list.
      const absent = Keypair.random().publicKey();
      const tooSmall = await newProject('2');
      const refused = await add(tooSmall.id, { wallet: absent, amount: '2' });
      expect([refused.status, refused.body.error, refused.body.message, refused.body.newWalletMinAtomic]).toEqual([400, 'wallet_not_activated', words, stroops('3')]);
      const inList = await request(app).post('/api/recipients/bulk').set(asJules)
        .send({ projectId: tooSmall.id, recipients: [{ name: 'Lee', amount: '1', email: 'lee@example.test' }, { name: 'Maya', amount: '2', wallet: absent, network: NETWORK }] });
      expect([inList.status, inList.body.error]).toEqual([400, 'wallet_not_activated']);
      // Nothing is stored and nothing can be prepared, so nothing is ever paid for it.
      expect(await stored(tooSmall.id)).toBe(0);
      expect(await prisma.qrEvent.count({ where: { projectId: tooSmall.id } })).toBe(0);
      const prepare = await request(app).post('/api/qr/projects/' + tooSmall.id + '/standard/prepare').set(asJules).send({});
      expect(prepare.status).toBe(400);
      expect(sim.ledger.account(absent)).toBeNull();

      // At the minimum the same wallet is accepted: the payment will open it.
      const opening = await newProject('3');
      expect((await add(opening.id, { wallet: absent, amount: '3' }).expect(200)).body.recipient).toMatchObject({ wallet: absent, metadata: { bound: { network: NETWORK } } });

      // A wallet that is on the ledger: any valid amount.
      const there = Keypair.random();
      sim.ledger.friendbot(there.publicKey());
      const little = await newProject('1');
      await add(little.id, { wallet: there.publicKey(), amount: '1' }).expect(200);

      // The ledger cannot be read: refused, nothing stored. An ordinary recipient is not asked about and is stored as before.
      const blind = await newProject('6');
      const realUrl = process.env.HORIZON_URL;
      process.env.HORIZON_URL = 'http://127.0.0.1:9';
      try {
        const unread = await add(blind.id, { wallet: there.publicKey(), amount: '3' });
        expect([unread.status, unread.body.error]).toEqual([503, 'horizon_unavailable']);
        expect(unread.body.message).toBe('Could not check the wallet on the Stellar network, so the recipient was not added. Try again shortly.');
        expect(await stored(blind.id)).toBe(0);
        await request(app).post('/api/recipients').set(asJules).send({ projectId: blind.id, name: 'Lee', amount: '3', email: 'lee@example.test', wallet: there.publicKey() }).expect(200);
      } finally {
        process.env.HORIZON_URL = realUrl;
      }
      await add(blind.id, { wallet: there.publicKey(), amount: '3' }).expect(200);
      expect(await stored(blind.id)).toBe(2);

      // The check when sending is unchanged and still the last word: on the ledger when added, gone when sent.
      const draft = await fundedDraft({ amount: '1' });
      const account = sim.ledger.state.accounts[draft.maya.publicKey()];
      delete sim.ledger.state.accounts[draft.maya.publicKey()];
      const late = await draft.send();
      expect([late.status, late.body.error, late.body.message]).toEqual([400, 'wallet_not_activated', words]);
      expect(await draft.passes()).toEqual([]);
      const untouched = await draft.funding();
      expect([untouched.reservedAtomic, untouched.availableAtomic]).toEqual(['0', stroops('1')]);
      sim.ledger.state.accounts[draft.maya.publicKey()] = account;
      expect((await draft.send().expect(200)).body.sent).toBe(1);
    });

    it('G9 one request adds at most 10 recipients by wallet: 11 are refused with nothing stored, 10 are stored, and 3 with the ledger unreadable store nothing', async () => {
      await withBoundRoutes();
      setting(true);
      const jules = Keypair.random();
      sim.ledger.friendbot(jules.publicKey());
      const asJules = session(jules.publicKey());
      const project = (await request(app).post('/api/qr/projects').set(asJules).send({ name: 'Team thanks', assetCode: 'XLM', budget: '60' }).expect(200)).body.project as { id: string };
      const bulk = (recipients: object[]) => request(app).post('/api/recipients/bulk').set(asJules).send({ projectId: project.id, recipients });
      // Wallets that are not on the ledger, at the new-wallet minimum: each is accepted once the ledger has been asked.
      const byWallet = (count: number) => Array.from({ length: count }, (_, n) => ({ name: 'Wallet ' + n, amount: '3', wallet: Keypair.random().publicKey(), network: NETWORK }));
      const stored = () => prisma.recipient.count({ where: { projectId: project.id } });

      const eleven = await bulk([{ name: 'Lee', amount: '3', email: 'lee@example.test' }, ...byWallet(11)]);
      expect([eleven.status, eleven.body.error, eleven.body.limit]).toEqual([400, 'too_many_wallet_recipients', 10]);
      expect(eleven.body.message).toBe('At most 10 recipients can be added by wallet in one request. Add the others in a further request.');
      expect(await stored()).toBe(0);

      const realUrl = process.env.HORIZON_URL;
      process.env.HORIZON_URL = 'http://127.0.0.1:9';
      try {
        const unread = await bulk([{ name: 'Lee', amount: '3', email: 'lee@example.test' }, ...byWallet(3)]);
        expect([unread.status, unread.body.error]).toEqual([503, 'horizon_unavailable']);
        expect(await stored()).toBe(0);
      } finally {
        process.env.HORIZON_URL = realUrl;
      }

      const ten = byWallet(10);
      expect((await bulk([{ name: 'Lee', amount: '3', email: 'lee@example.test' }, ...ten]).expect(200)).body.created).toBe(11);
      expect(await prisma.recipient.count({ where: { projectId: project.id, wallet: { in: ten.map((r) => r.wallet) } } })).toBe(10);
      expect(await stored()).toBe(11);
    });

    it('B-18 sending is refused, and nothing is held, when the ledger cannot say whether the wallet exists', async () => {
      const draft = await fundedDraft();
      const realUrl = process.env.HORIZON_URL;
      process.env.HORIZON_URL = 'http://127.0.0.1:9';
      try {
        const refused = await draft.send();
        expect([refused.status, refused.body.error]).toEqual([503, 'horizon_unavailable']);
      } finally {
        process.env.HORIZON_URL = realUrl;
      }
      expect(await draft.passes()).toEqual([]);
      expect((await draft.send().expect(200)).body.sent).toBe(1);
    });
  });

  // ------------------------------------------------------------------------------------------------------------
  // Review S1: the front page settles a send whose answer it lost by sending the same gift of the same project again.
  // Two API processes, each with its own database client, take the two sends.
  // ------------------------------------------------------------------------------------------------------------
  describe.each(['wallet', 'email'] as const)('the same gift sent again while its first send is still running (a gift by %s)', kind => {
    let first: { app: express.Express; prisma: PrismaClient };
    let hold: { arrived: () => void; gate: Promise<void> } | null = null;

    /** A second API process: its own copy of the routes and its own database client. */
    beforeAll(async () => {
      vi.resetModules();
      const { prisma: client } = await import('../db/client.js');
      expect(client).not.toBe(prisma);
      const begin = client.$transaction.bind(client) as (...args: unknown[]) => Promise<unknown>;
      Object.defineProperty(client, '$transaction', { configurable: true, value: async (...args: unknown[]) => {
        const waits = hold;
        hold = null;
        waits?.arrived();
        await waits?.gate;
        return begin(...args);
      } });
      first = { prisma: client, app: express().use(express.json()).use('/api/qr', (await import('../routes/standard.js')).default) };
    });
    afterAll(() => first?.prisma.$disconnect());

    /** Paid for and not sent, with the same request ready for either process. */
    async function paidDraft() {
      setting(true);
      const jules = Keypair.random();
      const maya = Keypair.random();
      for (const wallet of [jules, maya]) sim.ledger.friendbot(wallet.publicKey());
      const asJules = session(jules.publicKey());
      const { id } = (await request(app).post('/api/qr/projects').set(asJules).send({ name: 'For Maya', assetCode: 'XLM', budget: '3' }).expect(200)).body.project;
      const base = '/api/qr/projects/' + id;
      const to = kind === 'wallet' ? { wallet: maya.publicKey(), network: NETWORK } : { email: 'maya@example.invalid' };
      await request(app).post('/api/recipients').set(asJules).send({ projectId: id, name: 'Maya', amount: '3', ...to }).expect(200);
      const prepared = await request(app).post(base + '/standard/prepare').set(asJules).send({ note: NOTE, senderName: 'Jules', presentation: issued }).expect(200);
      await request(app).post(base + '/deposits').set(asJules).send({ txHash: pay(jules, prepared.body.funding.deposit.memo, '3') }).expect(200);
      const body = {
        expected: [{ email: '', amountAtomic: stroops('3'), ...to }],
        expectedDesign: { note: NOTE, senderName: 'Jules', presentation: issued }, expiresInMinutes: 60,
      };
      const send = (through: express.Express) => request(through).post(base + '/standard/send').set(asJules).send(body);
      /** What a read of the project finds, and what is held and queued for it. */
      const state = async () => {
        const [project, funding, passes, recipients] = await Promise.all([
          request(app).get(base).set(asJules).expect(200), request(app).get(base + '/funding').set(asJules).expect(200),
          prisma.claimPass.count({ where: { projectId: id } }), prisma.recipient.findMany({ where: { projectId: id } }),
        ]);
        const mails = await prisma.outbox.count({ where: { dedupeKey: { in: recipients.map(r => 'standard_gift:' + r.id) } } });
        return { status: String(project.body.project.recipients[0].status).toLowerCase(), passes, held: funding.body.funding.reservedAtomic, mails };
      };
      return { send, state };
    }
    const NONE = { status: 'draft', passes: 0, held: '0', mails: 0 };
    const ONE = { status: 'issued', passes: 1, held: stroops('3'), mails: kind === 'email' ? 1 : 0 };

    /** Holds the first process's send where it waits: its wallet is checked, and its transaction has not begun. */
    function holdFirst() {
      let release!: () => void;
      let arrived!: () => void;
      const gate = new Promise<void>(done => { release = done; });
      const waiting = new Promise<void>(done => { arrived = done; });
      hold = { arrived, gate };
      return { waiting, release };
    }

    it('the second one goes out first: the first then sends nothing, and there is one gift and one hold', async () => {
      const gift = await paidDraft();
      const held = holdFirst();
      const early = gift.send(first.app).then(answer => answer);
      await held.waiting;
      expect(await gift.state(), 'a read while the first send is running finds no gift').toEqual(NONE);
      const again = await gift.send(app);
      expect([again.status, again.body.sent]).toEqual([200, 1]);
      held.release();
      const late = await early;
      expect([late.status, late.body.sent]).toEqual([200, 0]);
      expect(await gift.state()).toEqual(ONE);
    }, 20_000);

    it('the first one goes out first: the second waits for it and sends nothing, and there is one gift and one hold', async () => {
      const gift = await paidDraft();
      const { PrismaClient } = await import('@prisma/client');
      const blocker = new PrismaClient();
      const pending: Promise<request.Response>[] = [];
      try {
        await blocker.$transaction(async tx => {
          await tx.$executeRaw`LOCK TABLE "ClaimPass" IN SHARE MODE`; // the first send stops at its gift, holding the ledger lock
          pending.push(gift.send(first.app).then(answer => answer));
          await waitForBlocked(tx, 1);
          pending.push(gift.send(app).then(answer => answer));
          await waitForBlocked(tx, 2);
        }, { timeout: 10_000 });
      } finally {
        await blocker.$disconnect();
        await Promise.allSettled(pending);
      }
      const [early, again] = await Promise.all(pending);
      expect([early.status, early.body.sent]).toEqual([200, 1]);
      expect([again.status, again.body.sent]).toEqual([200, 0]);
      expect(await gift.state()).toEqual(ONE);
    }, 20_000);

    it.runIf(kind === 'wallet')('a second one refused because Stellar cannot be read says nothing about the first, which can still go out', async () => {
      const gift = await paidDraft();
      const held = holdFirst();
      const early = gift.send(first.app).then(answer => answer);
      await held.waiting;
      const realUrl = process.env.HORIZON_URL;
      process.env.HORIZON_URL = 'http://127.0.0.1:9';
      let again;
      try {
        again = await gift.send(app);
      } finally {
        process.env.HORIZON_URL = realUrl;
      }
      expect([again.status, again.body.error]).toEqual([503, 'horizon_unavailable']);
      expect(await gift.state()).toEqual(NONE);
      held.release();
      const late = await early;
      expect([late.status, late.body.sent]).toEqual([200, 1]);
      expect(await gift.state()).toEqual(ONE);
    }, 20_000);
  });

  // ------------------------------------------------------------------------------------------------------------
  // Storage: a gift is bound or ordinary from the moment it is stored, and what it is bound to never changes.
  // ------------------------------------------------------------------------------------------------------------
  describe('the stored type', () => {
    it('G1 G5 the record, the page and the payment follow the wallet stored on the gift, not the recipient row', async () => {
      const gift = await boundGift();
      const maya = gift.maya.publicKey();
      const other = Keypair.random();
      sim.ledger.friendbot(other.publicKey());
      // No route can do this once a gift is sent (the list is locked). Written straight into the database.
      await prisma.recipient.update({ where: { id: gift.recipientId }, data: { wallet: other.publicKey() } });
      expect((await gift.record().expect(200)).body.gifts[0]).toMatchObject({ wallet: maya, network: NETWORK });
      const stranger = await gift.open(session(other.publicKey()));
      expect([stranger.status, stranger.text]).toEqual([200, JSON.stringify(GENERIC)]);
      expect((await gift.collect(session(other.publicKey()))).status).toBe(401);
      expect((await gift.collect(gift.asMaya).expect(200)).body.payout).toMatchObject({ destination: maya });
      expect((await gift.job())?.payload).toMatchObject({ recipient: maya });
    });

    it('G6 the collect core, called as the bound route calls it but naming another wallet, refuses and books nothing', async () => {
      const gift = await boundGift();
      const maya = gift.maya.publicKey();
      const other = Keypair.random().publicKey();
      sim.ledger.friendbot(other); // on the ledger and payable: only the gift's stored wallet stands in its way
      const stored = await gift.pass();
      const before = await rowsOf(gift.projectId);
      const call = async (wallet: string) => {
        const answer = {
          code: 200, body: undefined as unknown,
          status(code: number) { answer.code = code; return answer; },
          json(body: unknown) { answer.body = body; return answer; },
        };
        // What routes/bound-gift.ts passes after its own checks: the stored hash, XLM, and a wallet in the body.
        await redeemPass({ params: {}, body: { wallet, receiveAsset: 'XLM' } }, answer, { tokenHash: stored.tokenHash });
        return answer;
      };

      const refused = await call(other);
      // The money first: nothing booked, nothing queued, for either wallet.
      await expectUnchanged(gift.projectId, before);
      expect(await gift.job()).toBeNull();
      expect(await prisma.outbox.count({ where: { type: 'QR_PAYOUT', payload: { path: ['recipient'], equals: other } } })).toBe(0);
      expect((await gift.pass()).walletAddress).toBeNull();
      // Then the answer: as for no such pass.
      expect([refused.code, refused.body]).toEqual([404, { error: 'pass_not_found', message: 'Claim Pass not found' }]);

      // The same call with the stored wallet books it: the refusal was the wallet and nothing else.
      expect((await call(maya)).code).toBe(200);
      expect((await gift.pass())).toMatchObject({ status: 'REDEEMED', walletAddress: maya });
      expect((await gift.job())?.payload).toMatchObject({ recipient: maya, sponsorType: 'GIFT' });
      expect(await prisma.outbox.count({ where: { type: 'QR_PAYOUT', payload: { path: ['recipient'], equals: other } } })).toBe(0);
    });

    it('G1 G3 the three fields are stored together or not at all, only a bound gift may lack an email, and none of the three can be changed', async () => {
      // These rules live in the migration, not in schema.prisma: this database must have been built by the migrations.
      const applied = await prisma.$queryRaw<{ finished: boolean }[]>`
        SELECT "finished_at" IS NOT NULL AS finished FROM "_prisma_migrations" WHERE "migration_name" = '20261224100000_bound_gift'`;
      expect(applied).toEqual([{ finished: true }]);
      const gift = await boundGift();
      const wallet = Keypair.random().publicKey();
      const row = (data: object) => prisma.claimPass.create({
        data: { projectId: gift.projectId, tokenHash: hex(), reservedAmount: '1', expiresAt: new Date(Date.now() + HOUR), ...data } as never,
      });
      await expect(row({ email: 'a@example.invalid', boundWallet: wallet })).rejects.toThrow();
      await expect(row({ email: 'b@example.invalid', boundWallet: wallet, boundNetwork: NETWORK })).rejects.toThrow();
      await expect(row({ email: 'c@example.invalid', boundLocator: hex(16) })).rejects.toThrow();
      await expect(row({ email: null })).rejects.toThrow();
      await expect(row({ email: null, boundWallet: wallet, boundNetwork: NETWORK, boundLocator: gift.locator })).rejects.toMatchObject({ code: 'P2002' });
      const ordinary = await row({ email: 'd@example.invalid' });

      const change = (id: string, data: object) => prisma.claimPass.update({ where: { id }, data });
      await expect(change(gift.passId, { boundWallet: wallet })).rejects.toThrow();
      await expect(change(gift.passId, { boundNetwork: OTHER_NETWORK })).rejects.toThrow();
      await expect(change(gift.passId, { boundLocator: hex(16) })).rejects.toThrow();
      await expect(change(gift.passId, { boundWallet: null, boundNetwork: null, boundLocator: null, email: 'e@example.invalid' })).rejects.toThrow();
      await expect(change(ordinary.id, { boundWallet: wallet, boundNetwork: NETWORK, boundLocator: hex(16) })).rejects.toThrow();
      await expect(change(ordinary.id, { email: null })).rejects.toThrow();

      // Every other column of either kind is written as before.
      await change(ordinary.id, { status: 'EXPIRED' });
      await change(gift.passId, { email: 'later@example.invalid' });
      const stored = await gift.pass();
      expect([stored.boundWallet, stored.boundNetwork, stored.boundLocator]).toEqual([gift.maya.publicKey(), NETWORK, gift.locator]);
    });
  });
});
