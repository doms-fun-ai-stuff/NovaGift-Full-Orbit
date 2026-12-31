import './setup';
import { createHash, randomBytes } from 'node:crypto';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import type { PrismaClient } from '@prisma/client';
import { sendEmail } from '../lib/email.js';

// "Run it again" (feature 09) against a real PostgreSQL database, through the real routes: the new
// request, and the project, Standard and recipient routes a host uses on the draft afterwards.
// Horizon is faked at the fetch level, as in late-deposits.db.test.ts. The six checks of the
// independent verifier are in the test names (I-1 to I-6). Every person named is a test persona.
// Gate: RUN_DB_TESTS=true with DATABASE_URL on a disposable, migrated database (scripts/rehearsal/db-suites.mjs).
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';

vi.hoisted(() => {
  process.env.NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
  process.env.HORIZON_URL = 'http://127.0.0.1:9';
  return true;
});
vi.mock('../config/env.js', () => ({
  env: {
    APP_BASE_URL: 'http://localhost:5173',
    QR_BASE_URL: 'http://localhost:5173',
    HORIZON_URL: 'http://127.0.0.1:9',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    JWT_SECRET: 'run-again-db-test',
    USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    PAYOUT_SLIPPAGE_BPS: 100,
  },
}));
vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn().mockResolvedValue(undefined) }));
const who = vi.hoisted(() => ({ wallet: '', role: undefined as string | undefined }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: { auth?: unknown }, _res: unknown, next: () => void) => {
    req.auth = { ...who };
    next();
  },
}));

const HORIZON = 'http://127.0.0.1:9';
const HOUR = 3_600_000;
const XLM = (n: number) => BigInt(n) * 10_000_000n;
const owner = Keypair.random();
const stranger = Keypair.random();
const distribution = Keypair.random();
const hex = () => randomBytes(32).toString('hex');
const unique = () => randomBytes(6).toString('hex');
const LOOK = { version: 1, assetVersion: 3, wrap: 'card', skin: 'silver', reveal: 'unfold', celebration: 'confetti' };
const TICKET_LOOK = { version: 1, assetVersion: 1, skin: 'coral', reveal: 'unfold', celebration: 'starlight' };
const TEMPLATE = 'Thank you for helping at launch night.';
const SIGNED = 'The volunteers desk';
// The day the original event was held, as its host typed it: never today's date, which every new row carries in its times.
const LOCAL_DAY = '2031-03-09';
let sequence = 100;

let prisma: PrismaClient;
let app: express.Express;
/** Every request the code under test made to the ledger's address during a test. */
let ledgerRequests: Array<{ method: string; path: string }> = [];
/** What the faked ledger holds: transactions by hash, and the distribution account's recent history. */
let ledger: { byHash: LedgerRecord[]; recent: LedgerRecord[] } = { byHash: [], recent: [] };

type LedgerRecord = { hash: string; successful: boolean; ledger: number; envelope_xdr: string; created_at: string; memo_type: string; memo: string };

function stubLedger() {
  const account = (id: string) => ({ id, account_id: id, sequence: '1', subentry_count: 0, balances: [{ asset_type: 'native', balance: '10000.0000000' }], data: {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL, init?: { method?: string }) => {
    const path = String(url).slice(HORIZON.length);
    ledgerRequests.push({ method: init?.method ?? 'GET', path: path.split('?')[0] });
    const found = ledger.byHash.find((r) => path === '/transactions/' + r.hash);
    if (found) return Response.json(found);
    if (path.startsWith('/accounts/' + distribution.publicKey() + '/transactions?')) return Response.json({ _embedded: { records: ledger.recent } });
    if (path === '/accounts/' + distribution.publicKey() || path === '/accounts/' + owner.publicKey()) {
      return Response.json(account(path.split('/')[2]), { headers: { 'Latest-Ledger': '5000' } });
    }
    return Response.json({ status: 404 }, { status: 404 });
  }));
}

/** The host's payment of xlm to the distribution account carrying this memo, as Horizon records it. */
function payment(xlm: number, memo: string): LedgerRecord {
  const tx = new TransactionBuilder(new Account(owner.publicKey(), String(sequence++)), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: String(xlm) }))
    .addMemo(Memo.text(memo))
    .setTimeout(180)
    .build();
  tx.sign(owner);
  return { hash: tx.hash().toString('hex'), successful: true, ledger: 4242, envelope_xdr: tx.toXDR(), created_at: new Date().toISOString(), memo_type: 'text', memo };
}

beforeAll(async () => {
  if (!RUN_DB_TESTS) return;
  who.wallet = owner.publicKey();
  // Throwaway keys for this run; the routes derive the distribution address from the secret.
  process.env.DISTRIBUTION_SECRET = distribution.secret();
  ({ prisma } = await import('../db/client.js'));
  const runAgain = (await import('../routes/run-again.js')).default;
  const standard = (await import('../routes/standard.js')).default;
  const qr = (await import('../routes/qr.js')).default;
  const recipients = (await import('../routes/recipients.js')).default;
  // The order of server/src/server.ts.
  app = express().use(express.json()).use('/api/recipients', recipients).use('/api/qr', runAgain).use('/api/qr', standard).use('/api/qr', qr);
});
afterAll(async () => {
  if (RUN_DB_TESTS) await prisma.$disconnect();
});
afterEach(() => {
  vi.unstubAllGlobals();
  who.wallet = owner.publicKey();
  who.role = undefined;
});

// ---------------------------------------------------------------------------
// The two campaigns that ran before: every table a campaign writes to holds rows of theirs.
// ---------------------------------------------------------------------------

type Original = { projectId: string; eventId: string; name: string; memo: string; kind: 'STANDARD' | 'QR_EVENT'; privates: Array<[string, string]> };

/** A Standard campaign: three gifts of 3 XLM funded and sent; one collected and thanked, one waiting, one bound to a wallet. */
async function standardCampaign({ people = 3, note = TEMPLATE, ownerWallet = owner.publicKey() as string | null } = {}): Promise<Original> {
  const tag = unique();
  const sentAt = new Date(Date.now() - 2 * HOUR);
  const expiresAt = new Date(Date.now() + 46 * HOUR);
  const cast = [
    { name: 'Maya (test persona)', email: 'maya-' + tag + '@inbox.test' },
    { name: 'Lee (test persona)', email: 'lee-' + tag + '@inbox.test' },
    { name: 'Ari (test persona)', email: 'ari-' + tag + '@inbox.test' },
  ].slice(0, people);
  const total = XLM(3 * cast.length);
  const name = 'Thank-you gifts ' + tag;
  const project = await prisma.project.create({
    data: { kind: 'STANDARD', name, assetCode: 'XLM', budget: String(3 * cast.length), status: 'ACTIVE', issueAt: sentAt, ownerWallet },
  });
  const memo = 'NG-' + tag.toUpperCase().slice(0, 10);
  const depositHash = hex();
  const event = await prisma.qrEvent.create({
    data: {
      projectId: project.id, eventType: 'DIRECT', poolSize: 1, amountAtomic: total, startAt: sentAt, endAt: sentAt, graceMinutes: 0,
      redemptionMode: 'DURING_EVENT_AND_AFTER', redemptionEndsAt: expiresAt, redeemed: 1,
      metadata: { presentation: LOOK, note, senderName: SIGNED, timeZone: 'America/Toronto' },
      fundedAtomic: total, spentAtomic: XLM(3), paidAtomic: XLM(3), depositMemo: memo,
      deposits: { create: { txHash: depositHash, source: owner.publicKey(), amountAtomic: total, ledger: 4100 } },
    },
  });
  const privates: Array<[string, string]> = [
    ['the original project id', project.id], ['the original name', name], ['the ledger row id', event.id],
    ['the deposit memo', memo], ['the deposit transaction hash', depositHash], ['the sender time zone', 'America/Toronto'],
    ['the day the gifts were sent', sentAt.toISOString().slice(0, 19)], ['the day the links expire', expiresAt.toISOString().slice(0, 19)],
  ];
  for (const [index, person] of cast.entries()) {
    const raw = hex();
    const wallet = Keypair.random().publicKey();
    const bound = index === 2;
    const collected = index === 0;
    const contact = await prisma.contact.create({ data: { displayName: person.name, email: person.email, wallet, ownerWallet: owner.publicKey(), lastUsedAt: sentAt } });
    const locator = hex();
    const replyKey = hex();
    const payoutHash = hex();
    const pass = await prisma.claimPass.create({
      data: {
        projectId: project.id, email: person.email, reservedAmount: '3', issuedAt: sentAt, expiresAt,
        tokenHash: bound ? 'bound:' + locator : createHash('sha256').update(raw).digest('hex'),
        ...(bound ? { boundWallet: wallet, boundNetwork: Networks.TESTNET, boundLocator: locator } : {}),
        ...(collected
          ? { status: 'REDEEMED' as const, redeemedAt: new Date(), walletAddress: wallet, claimTxHash: payoutHash, replyKeyHash: createHash('sha256').update(replyKey).digest('hex') }
          : { status: 'ISSUED' as const }),
      },
    });
    const recipient = await prisma.recipient.create({
      data: {
        projectId: project.id, contactId: contact.id, name: person.name, email: person.email, amount: '3', assetCode: 'XLM',
        status: collected ? 'OPENED' : 'ISSUED', channel: 'EMAIL', claimPassId: pass.id,
        ...(bound ? { wallet, metadata: { bound: { network: Networks.TESTNET } } } : {}),
      },
    });
    const link = 'http://localhost:5173/claim-pass/' + raw;
    await prisma.outbox.create({
      data: { type: 'EMAIL_SEND', dedupeKey: 'standard_gift:' + recipient.id, processedAt: new Date(), payload: { template: 'standard_gift', to: person.email, data: { subject: SIGNED + ' sent you a gift', html: link, text: link } } },
    });
    privates.push(
      ['recipient ' + (index + 1) + ', name', person.name], ['recipient ' + (index + 1) + ', email', person.email], ['recipient ' + (index + 1) + ', wallet', wallet],
      ['recipient ' + (index + 1) + ', row id', recipient.id], ['recipient ' + (index + 1) + ', contact id', contact.id],
      ['gift ' + (index + 1) + ', pass id', pass.id], ['gift ' + (index + 1) + ', link token', raw], ['gift ' + (index + 1) + ', stored token', pass.tokenHash],
      ['gift ' + (index + 1) + ', claim link', link],
    );
    if (bound) privates.push(['gift ' + (index + 1) + ', locator', locator]);
    if (!collected) {
      const reminder = hex();
      await prisma.claimPassToken.create({ data: { claimPassId: pass.id, tokenHash: createHash('sha256').update(reminder).digest('hex'), purpose: 'REMINDER', expiresAt } });
      privates.push(['gift ' + (index + 1) + ', reminder token', createHash('sha256').update(reminder).digest('hex')]);
      continue;
    }
    const payout = await prisma.outbox.create({
      data: {
        type: 'QR_PAYOUT', dedupeKey: 'qr_payout:' + pass.id, txHash: payoutHash, txXdr: 'AAAA' + hex(), submittedAt: new Date(), confirmedAt: new Date(), processedAt: new Date(),
        payload: { sponsorType: 'GIFT', projectId: project.id, eventId: event.id, claimId: pass.id, recipientId: recipient.id, recipient: wallet, amount: '3', amountAtomic: String(XLM(3)), assetCode: 'XLM', requestedAsset: 'XLM' },
      },
    });
    const notice = await prisma.notification.create({ data: { type: 'THANK_YOU', title: 'Thank-you', message: 'You received a thank-you', walletAddress: owner.publicKey() } });
    const thanks = 'The gift made my week, thank you so much';
    await prisma.giftThankYou.create({ data: { claimPassId: pass.id, notificationId: notice.id, text: thanks } });
    privates.push(
      ['gift 1, reply key', createHash('sha256').update(replyKey).digest('hex')], ['gift 1, payout transaction hash', payoutHash],
      ['gift 1, payout job id', payout.id], ['gift 1, thank-you', thanks], ['gift 1, notification id', notice.id],
    );
  }
  return { projectId: project.id, eventId: event.id, name, memo, kind: 'STANDARD', privates };
}

/** A QR event that ended: three tickets of 3 XLM; one claimed and paid, one held by a saved spot, one exported; the rest refunded. */
async function qrCampaign(): Promise<Original> {
  const tag = unique();
  const startAt = new Date(Date.now() - 6 * HOUR);
  const endAt = new Date(Date.now() - 4 * HOUR);
  const redemptionEndsAt = new Date(Date.now() + 5 * 24 * HOUR);
  const name = 'Volunteer Night ' + tag;
  const project = await prisma.project.create({
    data: { kind: 'QR_EVENT', name, assetCode: 'XLM', budget: '9', status: 'ENDED', ownerWallet: owner.publicKey() },
  });
  const memo = 'NG-' + tag.toUpperCase().slice(0, 10);
  const depositHash = hex();
  const event = await prisma.qrEvent.create({
    data: {
      projectId: project.id, eventType: 'POOL', poolSize: 3, amountAtomic: XLM(3), startAt, endAt, graceMinutes: 15, redemptionEndsAt,
      redemptionMode: 'AFTER_EVENT', startDateLocal: LOCAL_DAY, startTimeLocal: '18:30', endDateLocal: LOCAL_DAY, endTimeLocal: '20:30', timeZone: 'America/Toronto',
      remindersEnabled: true, reminderOpenSentAt: endAt, reminderLastDaySentAt: null, generated: 3, redeemed: 1,
      metadata: { presentation: TICKET_LOOK },
      fundedAtomic: XLM(9), spentAtomic: XLM(3), paidAtomic: XLM(3), refundedAtomic: XLM(3), depositMemo: memo,
      deposits: { create: { txHash: depositHash, source: owner.publicKey(), amountAtomic: XLM(9), ledger: 4200 } },
    },
  });
  const guest = Keypair.random().publicKey();
  const claimHash = hex();
  const refundHash = hex();
  const saver = 'lee-' + tag + '@inbox.test';
  const invited = 'ari-' + tag + '@inbox.test';
  const codes = [unique(), unique(), unique()].map((c) => c.toUpperCase().slice(0, 8));
  const used = await prisma.qrCode.create({ data: { eventId: event.id, code: codes[0], status: 'USED', claimedAt: endAt, claimTxHash: claimHash } });
  const held = await prisma.qrCode.create({ data: { eventId: event.id, code: codes[1], status: 'RESERVED', assignedContact: saver } });
  const exported = await prisma.qrCode.create({ data: { eventId: event.id, code: codes[2], status: 'ACTIVE', assignedContact: invited, exportedAt: startAt } });
  const raw = hex();
  const spot = await prisma.claimPass.create({
    data: { projectId: project.id, email: saver, tokenHash: createHash('sha256').update(raw).digest('hex'), status: 'ISSUED', reservedAmount: '3', expiresAt: redemptionEndsAt, qrCodeId: held.id },
  });
  await prisma.outbox.create({
    data: {
      type: 'QR_PAYOUT', dedupeKey: 'qr_payout:' + used.id, txHash: claimHash, submittedAt: endAt, confirmedAt: endAt, processedAt: endAt,
      payload: { sponsorType: 'QR_EVENT', projectId: project.id, eventId: event.id, claimId: used.id, recipient: guest, amount: '3', amountAtomic: String(XLM(3)), assetCode: 'XLM', requestedAsset: 'XLM' },
    },
  });
  await prisma.outbox.create({
    data: {
      type: 'QR_PAYOUT', dedupeKey: 'qr_refund:' + event.id + ':1', txHash: refundHash, submittedAt: endAt, confirmedAt: endAt, processedAt: endAt,
      payload: { sponsorType: 'REFUND', projectId: project.id, eventId: event.id, recipient: owner.publicKey(), amount: '3', amountAtomic: String(XLM(3)), assetCode: 'XLM' },
    },
  });
  const ticketLink = 'http://localhost:5173/qr-claim?code=' + codes[2];
  await prisma.outbox.create({
    data: { type: 'EMAIL_SEND', dedupeKey: 'qr_invite:' + exported.id + ':' + invited, processedAt: startAt, payload: { template: 'qr_invite', to: invited, data: { subject: 'Your ticket', html: ticketLink, text: ticketLink } } },
  });
  const privates: Array<[string, string]> = [
    ['the original project id', project.id], ['the original name', name], ['the event id', event.id],
    ['the deposit memo', memo], ['the deposit transaction hash', depositHash],
    ['the start time', startAt.toISOString().slice(0, 19)], ['the end time', endAt.toISOString().slice(0, 19)],
    ['the redemption deadline', redemptionEndsAt.toISOString().slice(0, 19)],
    // The local times of day ("18:30") are too short to search for: that the draft has no ledger row at all is what shows they were not copied.
    ['the local date', LOCAL_DAY], ['the time zone', 'America/Toronto'],
    ['ticket 1, code', codes[0]], ['ticket 2, code', codes[1]], ['ticket 3, code', codes[2]],
    ['ticket 1, row id', used.id], ['ticket 2, row id', held.id], ['ticket 3, row id', exported.id],
    ['ticket 3, link', ticketLink], ['the guest who saved a spot', saver], ['the guest who was invited', invited], ['the guest who was paid', guest],
    ['the saved spot, pass id', spot.id], ['the saved spot, link token', raw], ['the saved spot, stored token', spot.tokenHash],
    ['the claim transaction hash', claimHash], ['the refund transaction hash', refundHash],
  ];
  return { projectId: project.id, eventId: event.id, name, memo, kind: 'QR_EVENT', privates };
}

// ---------------------------------------------------------------------------
// Reading the database as it is stored
// ---------------------------------------------------------------------------

const tableNames = async () =>
  (await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations' ORDER BY 1`).map((t) => t.table_name);

/** Every row of every table, each as the text PostgreSQL gives for it: every column, to the last digit of every time and amount. */
async function everyRow(): Promise<Record<string, string[]>> {
  const all: Record<string, string[]> = {};
  for (const table of await tableNames()) {
    const rows = await prisma.$queryRawUnsafe<{ row: string }[]>('SELECT row_to_json(t)::text AS row FROM "' + table + '" t');
    all[table] = rows.map((r) => r.row).sort();
  }
  return all;
}

/** The tables in which any column of any row holds this text, with how many rows do. */
async function rowsHolding(text: string): Promise<Record<string, number>> {
  const found: Record<string, number> = {};
  for (const table of await tableNames()) {
    const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>('SELECT count(*)::int AS n FROM "' + table + '" t WHERE position($1 in row_to_json(t)::text) > 0', text);
    if (n > 0) found[table] = n;
  }
  return found;
}

/** The stored row of one project, column by column, as PostgreSQL gives it. */
async function storedProject(id: string): Promise<Record<string, unknown>> {
  const rows = await prisma.$queryRaw<{ row: Record<string, unknown> }[]>`SELECT row_to_json(p) AS row FROM "Project" p WHERE p."id" = ${id}`;
  expect(rows).toHaveLength(1);
  return rows[0].row;
}

/** What mail, the ledger, the holds and the outgoing queue hold now. Nothing here may move when a draft is made or opened. */
async function sendingAndHolding() {
  const [queue] = await prisma.$queryRaw<Record<string, number>[]>`
    SELECT count(*)::int AS "jobs",
           count(*) FILTER (WHERE "type" = 'EMAIL_SEND')::int AS "emailJobs",
           count(*) FILTER (WHERE "type" = 'QR_PAYOUT')::int AS "payoutJobs",
           count(*) FILTER (WHERE "processedAt" IS NULL)::int AS "waitingJobs" FROM "Outbox"`;
  const [holds] = await prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT (SELECT count(*)::int FROM "ClaimPass") AS "passes",
           (SELECT count(*)::int FROM "ClaimPass" WHERE "status" = 'ISSUED') AS "heldPasses",
           (SELECT coalesce(sum("reservedAmount"), 0)::text FROM "ClaimPass" WHERE "status" = 'ISSUED') AS "heldAmount",
           (SELECT count(*)::int FROM "QrCode" WHERE "status" = 'RESERVED') AS "heldTickets",
           (SELECT coalesce(sum("spentAtomic"), 0)::text FROM "QrEvent") AS "spent"`;
  const [money] = await prisma.$queryRaw<Record<string, unknown>[]>`
    SELECT (SELECT count(*)::int FROM "EventDeposit") AS "deposits",
           (SELECT coalesce(sum("amountAtomic"), 0)::text FROM "EventDeposit") AS "deposited",
           (SELECT coalesce(sum("fundedAtomic"), 0)::text FROM "QrEvent") AS "funded",
           (SELECT coalesce(sum("paidAtomic"), 0)::text FROM "QrEvent") AS "paid",
           (SELECT coalesce(sum("refundedAtomic"), 0)::text FROM "QrEvent") AS "refunded",
           (SELECT count(*)::int FROM "QrEvent") AS "ledgerRows"`;
  const [people] = await prisma.$queryRaw<Record<string, number>[]>`
    SELECT (SELECT count(*)::int FROM "Recipient") AS "recipients", (SELECT count(*)::int FROM "Contact") AS "contacts",
           (SELECT count(*)::int FROM "QrCode") AS "tickets", (SELECT count(*)::int FROM "ClaimPassToken") AS "linkTokens",
           (SELECT count(*)::int FROM "Notification") AS "notifications", (SELECT count(*)::int FROM "GiftThankYou") AS "thankYous"`;
  return {
    queue, holds, money, people,
    mailSent: vi.mocked(sendEmail).mock.calls.length,
    ledgerWrites: ledgerRequests.filter((r) => r.method !== 'GET').length,
    ledgerRequests: ledgerRequests.length,
    ledgerHistory: ledger.recent.length + ledger.byHash.length,
  };
}

const press = (id: string, key = 'again-' + unique(), name = 'Second round ' + unique()) =>
  request(app).post('/api/qr/projects/' + id + '/run-again').set('Idempotency-Key', key).send({ name });
const get = (path: string) => request(app).get('/api/qr' + path);
const post = (path: string, body: object = {}) => request(app).post('/api/qr' + path).send(body);
const fundingOf = async (projectId: string) => (await get('/projects/' + projectId + '/funding')).body.funding as { fundedAtomic: string; requiredAtomic: string; deposit: { memo: string } | null };
const NOT_FOUND = { error: 'project_not_found', message: 'Project not found' };
const PROJECT_COLUMNS = ['assetCode', 'budget', 'createdAt', 'id', 'issueAt', 'kind', 'name', 'ownerWallet', 'startsFrom', 'status', 'updatedAt'];
/** The six keys the stored start of a draft may have, and no others. */
const START_KEYS = ['note', 'presentation', 'senderName', 'suggestedAmount', 'suggestedCount', 'wordsLeftBehind'];
const blank = (id: string) => request(app).delete('/api/qr/projects/' + id + '/run-again');

/** before and after hold the same rows in every table, except the drafts made in between and their key rows. */
function expectOnlyDraftsAdded(before: Record<string, string[]>, after: Record<string, string[]>, draftIds: string[]) {
  expect(Object.keys(after)).toEqual(Object.keys(before));
  for (const table of Object.keys(before)) {
    const added = after[table].filter((row) => !before[table].includes(row));
    const gone = before[table].filter((row) => !after[table].includes(row));
    expect(gone, 'no row of ' + table + ' was changed or removed').toEqual([]);
    const allowed = table === 'Project' || table === 'ProjectCreateKey' ? draftIds.length : 0;
    expect(added.length, 'rows added to ' + table).toBe(allowed);
    for (const row of added) expect(draftIds.some((id) => row.includes(id)), 'a row added to ' + table + ' belongs to a draft').toBe(true);
  }
}

describe.skipIf(!RUN_DB_TESTS)('Run it again on PostgreSQL', () => {
  const campaigns = [
    { label: 'a Standard campaign', make: () => standardCampaign(), kind: 'STANDARD', budget: 9, start: { presentation: LOOK, note: TEMPLATE, senderName: SIGNED, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: null } },
    { label: 'a QR event', make: qrCampaign, kind: 'QR_EVENT', budget: 9, start: { presentation: TICKET_LOOK, note: null, senderName: null, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: null } },
  ] as const;

  for (const c of campaigns) {
    it('I-1 from ' + c.label + ' a new draft is made with an identity of its own; its stored row carries the design, the reusable message and the suggested amount', async () => {
      stubLedger();
      const source = await c.make();
      const started = Date.now();
      const res = await press(source.projectId, undefined, 'Second round');
      expect(res.status).toBe(200);
      const draft = res.body.project as { id: string };
      expect(draft.id).toMatch(/^c[a-z0-9]{20,}$/);
      expect(draft.id).not.toBe(source.projectId);
      // The answer is the stored row, nothing more.
      expect(Object.keys(res.body)).toEqual(['project']);
      expect(Object.keys(res.body.project).sort()).toEqual(PROJECT_COLUMNS);
      expect(res.body.project.startsFrom).toEqual(c.start);
      // What it starts from is in the stored record, in one column of the draft's own row, as PostgreSQL holds it.
      const stored = await storedProject(draft.id);
      expect(stored.startsFrom).toEqual(c.start);
      // So it is there for its owner wherever the draft is opened next: nothing depends on the browser that made it.
      const reopened = await get('/projects/' + draft.id);
      expect([reopened.status, reopened.body.project.startsFrom]).toEqual([200, c.start]);
      expect((await get('/projects')).body.projects.find((p: { id: string }) => p.id === draft.id).startsFrom).toEqual(c.start);
      expect([stored.kind, stored.assetCode, stored.status, stored.name, Number(stored.budget), stored.ownerWallet]).toEqual([c.kind, 'XLM', 'DRAFT', 'Second round', c.budget, owner.publicKey()]);
      expect(Date.parse(stored.createdAt + 'Z')).toBeGreaterThanOrEqual(started - 1000);
      // Editable as any draft: the project route renames it and changes its budget.
      const renamed = await request(app).patch('/api/qr/projects/' + draft.id).send({ name: 'Second round, renamed', budget: '12' });
      expect([renamed.status, renamed.body.project?.name, Number(renamed.body.project?.budget)]).toEqual([200, 'Second round, renamed', 12]);
    });

    it('I-2 the stored draft made from ' + c.label + ' holds nothing else: each stored column, the six keys of its start, each table that could hang from it, and each private value of the original, one by one', async () => {
      stubLedger();
      const source = await c.make();
      const before = await storedProject(source.projectId);
      const key = 'again-' + unique();
      const res = await press(source.projectId, key, 'Second round');
      const draftId = res.body.project.id as string;

      // 1. The stored project row, column by column. A column added to the table later fails here until it is decided.
      const row = await storedProject(draftId);
      expect(Object.keys(row).sort(), 'the columns of a project').toEqual(PROJECT_COLUMNS);
      expect(row.id, 'id: its own').not.toBe(before.id);
      expect(row.kind, 'kind: carried').toBe(before.kind);
      expect(row.assetCode, 'asset: carried').toBe(before.assetCode);
      expect(row.name, 'name: typed now, not the original').toBe('Second round');
      expect(row.name).not.toBe(before.name);
      expect(Number(row.budget), 'budget: the suggested gift amount times the suggested count').toBe(c.budget);
      expect(row.status, 'status: a draft, whatever the original is').toBe('DRAFT');
      expect(before.status).not.toBe('DRAFT');
      expect(row.issueAt, 'issue date: none').toBeNull();
      expect(row.ownerWallet, 'owner: the same wallet').toBe(before.ownerWallet);
      expect(row.createdAt, 'created: now, not when the original was').not.toBe(before.createdAt);
      expect(row.updatedAt, 'updated: now, not when the original was').not.toBe(before.updatedAt);
      // The start: the one column where carried values may live, with exactly its six keys and exactly what the rule allows.
      expect(before.startsFrom, 'the original has no start of its own').toBeNull();
      const start = row.startsFrom as Record<string, unknown>;
      expect(Object.keys(start).sort(), 'the keys of the stored start').toEqual(START_KEYS);
      expect(start.presentation, 'start.presentation: the look, carried').toEqual(c.start.presentation);
      expect(start.note, 'start.note: the message, when it was sent to several people and names none').toBe(c.start.note);
      expect(start.senderName, 'start.senderName: its signature, on the same condition').toBe(c.start.senderName);
      expect(start.suggestedAmount, 'start.suggestedAmount: the amount of one gift').toBe('3');
      expect(start.suggestedCount, 'start.suggestedCount: the number of gifts').toBe(3);
      expect(start.wordsLeftBehind, 'start.wordsLeftBehind: nothing was left behind here').toBeNull();

      // 2. Everything that could hang from it, table by table: nothing does.
      const count = async (sql: string) => Number((await prisma.$queryRawUnsafe<{ n: number }[]>(sql, draftId))[0].n);
      expect(await count('SELECT count(*)::int AS n FROM "Recipient" WHERE "projectId" = $1'), 'recipients').toBe(0);
      expect(await count('SELECT count(*)::int AS n FROM "QrEvent" WHERE "projectId" = $1'), 'ledger row: dates, schedule, deposit memo, funding totals').toBe(0);
      expect(await count('SELECT count(*)::int AS n FROM "QrCode" c JOIN "QrEvent" e ON e."id" = c."eventId" WHERE e."projectId" = $1'), 'tickets and their codes').toBe(0);
      expect(await count('SELECT count(*)::int AS n FROM "EventDeposit" d JOIN "QrEvent" e ON e."id" = d."eventId" WHERE e."projectId" = $1'), 'deposits').toBe(0);
      expect(await count('SELECT count(*)::int AS n FROM "ClaimPass" WHERE "projectId" = $1'), 'gifts, saved spots, link tokens, locators, reply keys').toBe(0);
      expect(await count('SELECT count(*)::int AS n FROM "ClaimPassToken" t JOIN "ClaimPass" p ON p."id" = t."claimPassId" WHERE p."projectId" = $1'), 'reminder links').toBe(0);
      expect(await count('SELECT count(*)::int AS n FROM "GiftThankYou" g JOIN "ClaimPass" p ON p."id" = g."claimPassId" WHERE p."projectId" = $1'), 'thank-yous').toBe(0);
      expect(await count('SELECT count(*)::int AS n FROM "Outbox" WHERE "payload"::text LIKE \'%\' || $1 || \'%\' OR "dedupeKey" LIKE \'%\' || $1 || \'%\''), 'payouts, refunds and emails in the outgoing queue').toBe(0);
      expect(await count('SELECT count(*)::int AS n FROM "Envelope" WHERE "projectId" = $1'), 'envelopes').toBe(0);
      // And in general: across every table of the database, the draft's id is in its own row and its key row only.
      expect(await rowsHolding(draftId), 'every row anywhere that names the draft').toEqual({ Project: 1, ProjectCreateKey: 1 });

      // 3. Its key row: who pressed and with which key, and a digest of what was asked. It names neither project nor the name.
      const [keyRow] = await prisma.$queryRaw<{ row: Record<string, string> }[]>`SELECT row_to_json(k) AS row FROM "ProjectCreateKey" k WHERE k."projectId" = ${draftId}`;
      expect(Object.keys(keyRow.row).sort()).toEqual(['createdAt', 'fingerprint', 'projectId', 'slot']);
      expect(keyRow.row.slot).toBe(owner.publicKey() + ':' + key);
      expect(keyRow.row.fingerprint).toMatch(/^[0-9a-f]{64}$/);

      // 4. No private value of the original is anywhere in what was stored for the draft, nor in the answer.
      // Outside the start the draft's own columns hold three carried values, each asserted above: the kind, the asset
      // and the budget (what the suggested gifts add up to). No text of the original is stored outside the start;
      // inside it, only the look and the reusable words are.
      const storedText = JSON.stringify({ ...row, startsFrom: null }) + JSON.stringify(keyRow.row);
      const startText = JSON.stringify(start);
      const answerText = res.text;
      for (const [what, value] of source.privates) {
        expect(storedText.includes(value), what + ' is stored with the draft').toBe(false);
        expect(startText.includes(value), what + ' is in the stored start').toBe(false);
        expect(answerText.includes(value), what + ' is in the answer').toBe(false);
      }
      // 5. And none of the original's own rows was read into the draft by another route: every stored text of the
      // original that is long enough to be a value (an id, a hash, an address, a time, a name) is absent from it.
      const originals = await prisma.$queryRawUnsafe<{ row: string }[]>(
        'SELECT row_to_json(t)::text AS row FROM "QrEvent" t WHERE t."projectId" = $1 ' +
        'UNION ALL SELECT row_to_json(t)::text FROM "Recipient" t WHERE t."projectId" = $1 ' +
        'UNION ALL SELECT row_to_json(t)::text FROM "ClaimPass" t WHERE t."projectId" = $1 ' +
        'UNION ALL SELECT row_to_json(t)::text FROM "QrCode" t JOIN "QrEvent" e ON e."id" = t."eventId" WHERE e."projectId" = $1 ' +
        'UNION ALL SELECT row_to_json(t)::text FROM "EventDeposit" t JOIN "QrEvent" e ON e."id" = t."eventId" WHERE e."projectId" = $1 ' +
        'UNION ALL SELECT row_to_json(t)::text FROM "Outbox" t WHERE t."payload"::text LIKE \'%\' || $1 || \'%\'', source.projectId);
      const carriedText = JSON.stringify([LOOK, TICKET_LOOK, TEMPLATE, SIGNED]);
      const values = new Set<string>();
      const leaves = (value: unknown): void => {
        if (typeof value === 'string' && value.length >= 10) values.add(value);
        else if (Array.isArray(value)) value.forEach(leaves);
        else if (value && typeof value === 'object') Object.values(value).forEach(leaves);
      };
      originals.forEach((o) => leaves(JSON.parse(o.row)));
      values.delete(owner.publicKey()); // the same host owns both
      // The moment a row of this fixture was written, a few milliseconds ago, is no value of the campaign, and it can
      // read as the beginning of the draft's own time of creation. The campaign's dates are hours away and stay in.
      for (const value of values) {
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value) && Math.abs(Date.parse(value + 'Z') - Date.now()) < 60_000) values.delete(value);
      }
      expect(values.size).toBeGreaterThan(c.kind === 'STANDARD' ? 30 : 20);
      for (const value of values) {
        expect(storedText.includes(value), 'a stored value of the original (' + value.slice(0, 3) + '…, ' + value.length + ' characters) is stored with the draft, outside its start').toBe(false);
        if (carriedText.includes(value)) continue; // the look and the reusable words: allowed in the start, and only there
        expect(startText.includes(value), 'a stored value of the original (' + value.slice(0, 3) + '…) is in the stored start').toBe(false);
        expect(answerText.includes(value), 'a stored value of the original (' + value.slice(0, 3) + '…) is in the answer').toBe(false);
      }
    });

    it('I-3 making and then opening the draft of ' + c.label + ' sends nothing and holds nothing: mail, ledger, holds and outgoing queue counted before and after', async () => {
      stubLedger();
      const source = await c.make();
      vi.mocked(sendEmail).mockClear();
      ledgerRequests = [];
      const before = await sendingAndHolding();
      const rowsBefore = await everyRow();

      const made = await press(source.projectId);
      expect(made.status).toBe(200);
      const draftId = made.body.project.id as string;
      const afterMaking = await sendingAndHolding();
      expect(afterMaking).toEqual(before);
      expect([afterMaking.mailSent, afterMaking.ledgerWrites, afterMaking.ledgerRequests]).toEqual([0, 0, 0]);

      // Opening it, as the Studio page does: the project, its list, its funding and its payouts are read.
      const opened = await get('/projects/' + draftId);
      expect(opened.status).toBe(200);
      expect([opened.body.project.status, opened.body.project.recipients, opened.body.project.qrEvent, opened.body.funding]).toEqual(['DRAFT', [], null, null]);
      expect(opened.body.project.startsFrom).toEqual(c.start);
      expect(opened.body.claimPassStats).toEqual({ issued: 0, redeemed: 0, expired: 0, total: 0, reservedAmount: 0 });
      expect((await get('/projects')).status).toBe(200);
      const funding = await get('/projects/' + draftId + '/funding');
      expect([funding.status, funding.body.error]).toEqual([400, 'not_qr_event']);
      const afterOpening = await sendingAndHolding();
      expect({ ...afterOpening, ledgerRequests: 0 }).toEqual(before);
      expect([afterOpening.mailSent, afterOpening.ledgerWrites]).toEqual([0, 0]);
      expectOnlyDraftsAdded(rowsBefore, await everyRow(), [draftId]);
    });

    it('I-4 the records of ' + c.label + ' are unchanged, every row of every table compared before and after, and so is every other row in the database', async () => {
      stubLedger();
      const source = await c.make();
      const other = await (c.kind === 'STANDARD' ? qrCampaign() : standardCampaign());
      const before = await everyRow();
      const ownRows = (all: Record<string, string[]>) => Object.values(all).flat().filter((row) => row.includes(source.projectId) || row.includes(source.eventId));
      expect(ownRows(before).length).toBeGreaterThan(c.kind === 'STANDARD' ? 5 : 4);

      const first = await press(source.projectId);
      const again = await press(source.projectId, 'again-' + unique());
      const replay = await press(source.projectId, 'again-' + unique(), 'Third round');
      expect([first.status, again.status, replay.status]).toEqual([200, 200, 200]);
      const draftIds = [first, again, replay].map((r) => r.body.project.id as string);
      await get('/projects/' + draftIds[0]);

      const after = await everyRow();
      expect(ownRows(after)).toEqual(ownRows(before));
      expectOnlyDraftsAdded(before, after, draftIds);
      expect(await storedProject(source.projectId)).toEqual(JSON.parse(before.Project.find((row) => row.includes('"id":"' + source.projectId + '"'))!));
      // The new column is empty on the original, before and after: nothing was written back to it.
      expect((await storedProject(source.projectId)).startsFrom).toBeNull();
      expect(JSON.parse(before.Project.find((row) => row.includes('"id":"' + source.projectId + '"'))!).startsFrom).toBeNull();
      expect(await storedProject(other.projectId)).toEqual(JSON.parse(before.Project.find((row) => row.includes('"id":"' + other.projectId + '"'))!));
    });
  }

  it('I-2 a gift written to one person leaves its words behind; a message that names a recipient is not stored either; the start says which', async () => {
    stubLedger();
    const personal = await standardCampaign({ people: 1, note: 'Happy birthday, see you on Friday' });
    const one = await press(personal.projectId);
    const oneStored = await storedProject(one.body.project.id);
    expect(oneStored.startsFrom).toEqual({ presentation: LOOK, note: null, senderName: null, suggestedAmount: '3', suggestedCount: 1, wordsLeftBehind: 'not_to_several' });
    expect(Number(oneStored.budget)).toBe(3);
    expect(one.text + JSON.stringify(oneStored)).not.toMatch(/birthday|Friday|volunteers desk/);
    const naming = await standardCampaign({ note: 'Thank you Maya, Lee and Ari.' });
    const two = await press(naming.projectId);
    const twoStored = await storedProject(two.body.project.id);
    expect(twoStored.startsFrom).toEqual({ presentation: LOOK, note: null, senderName: SIGNED, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: 'names_recipient' });
    expect(two.text + JSON.stringify(twoStored)).not.toMatch(/Maya|Lee\b|Ari\b/);
  });

  it.each([
    ['an email address', 'Questions go to desk@novagift.test please.', 'desk@novagift.test'],
    ['a wallet address', 'Send it back to ' + stranger.publicKey() + ' if unused.', stranger.publicKey()],
    ['a deposit memo', 'Funded with memo NG-ABCDEFGHJK last time.', 'NG-ABCDEFGHJK'],
    ['a link', 'Collect it at https://novagift.test/claim-pass/abc123 today.', 'claim-pass'],
    ['a date', 'See you again on 2026-11-07.', '2026-11-07'],
    ['a date with an ordinal day', 'See you on December 24th!', '24th'],
    ['a phone number', 'Call the desk on +1 415 555 0134.', '415 555'],
    ['a link without its scheme', 'Open novagift.app/gift/abcdef to see it.', 'novagift.app'],
    ['a time of day', 'Doors open at 18:30.', '18:30'],
  ])('I-2 through the rule, on the stored row: an original whose message holds %s gives a draft with no message in its start', async (_what, note, detail) => {
    stubLedger();
    const source = await standardCampaign({ note });
    const res = await press(source.projectId);
    const stored = await storedProject(res.body.project.id);
    expect(stored.startsFrom).toEqual({ presentation: LOOK, note: null, senderName: SIGNED, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: 'private_detail' });
    expect((JSON.stringify(stored) + res.text).includes(detail), 'the detail is stored or answered').toBe(false);
    expect(await rowsHolding(res.body.project.id)).toEqual({ Project: 1, ProjectCreateKey: 1 });
  });

  it('I-2 through the request: a body that offers a start, an email, a wallet, a memo, a link or a date is refused, and no row is written', async () => {
    stubLedger();
    const source = await standardCampaign();
    const before = await everyRow();
    const offers = [
      { startsFrom: { presentation: LOOK, note: 'Write to maya@inbox.test', senderName: null, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: null } },
      { email: 'maya@inbox.test' }, { wallet: stranger.publicKey() }, { depositMemo: source.memo },
      { claimUrl: 'https://novagift.test/claim-pass/abc123' }, { startAt: '2026-11-07T18:30:00.000Z' }, { note: 'Thank you Maya' },
    ];
    for (const extra of offers) {
      const res = await request(app).post('/api/qr/projects/' + source.projectId + '/run-again').set('Idempotency-Key', 'again-' + unique()).send({ name: 'Second round', ...extra });
      expect([res.status, res.body.error], JSON.stringify(Object.keys(extra))).toEqual([400, 'validation_failed']);
    }
    expect(await everyRow()).toEqual(before);
  });

  it('the database itself holds the start as one nullable JSON column: empty on every project made any other way', async () => {
    const [column] = await prisma.$queryRaw<{ data_type: string; is_nullable: string; column_default: string | null }[]>`
      SELECT data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'Project' AND column_name = 'startsFrom'`;
    expect(column).toEqual({ data_type: 'jsonb', is_nullable: 'YES', column_default: null });
    const byHand = await post('/projects', { name: 'Made by hand ' + unique(), assetCode: 'XLM', budget: '6' });
    expect(byHand.status).toBe(200);
    expect((await storedProject(byHand.body.project.id)).startsFrom).toBeNull();
  });

  it('the host can start from a blank draft instead: the stored start is emptied and nothing else of the row changes; the original and every other row stay as they are', async () => {
    stubLedger();
    const source = await standardCampaign();
    const draftId = (await press(source.projectId)).body.project.id as string;
    const before = await everyRow();
    const row = await storedProject(draftId);
    const cleared = await blank(draftId);
    expect([cleared.status, cleared.body]).toEqual([200, { cleared: true }]);
    const after = await storedProject(draftId);
    expect(after).toEqual({ ...row, startsFrom: null, updatedAt: after.updatedAt });
    const rows = await everyRow();
    for (const table of Object.keys(before)) {
      if (table !== 'Project') expect(rows[table], table).toEqual(before[table]);
      else expect(rows.Project.filter((r) => !r.includes(draftId))).toEqual(before.Project.filter((r) => !r.includes(draftId)));
    }
    // Only its owner, and only while it is a draft.
    who.wallet = stranger.publicKey();
    const other = (await press(source.projectId)).body;
    expect(other).toEqual(NOT_FOUND);
    who.wallet = owner.publicKey();
    const second = (await press(source.projectId)).body.project.id as string;
    who.wallet = stranger.publicKey();
    expect((await blank(second)).body).toEqual(NOT_FOUND);
    who.wallet = owner.publicKey();
    await prisma.project.update({ where: { id: second }, data: { status: 'ACTIVE' } });
    const late = await blank(second);
    expect([late.status, late.body.error]).toEqual([409, 'not_a_draft']);
    expect((await storedProject(second)).startsFrom).not.toBeNull();
  });

  it('the host decides about the words (review S2): an edit or a drop is stored in the start through the same rule, changes nothing else, and stops once the draft is set up', async () => {
    stubLedger();
    const source = await standardCampaign();
    const draftId = (await press(source.projectId)).body.project.id as string;
    const words = (body: object) => request(app).patch('/api/qr/projects/' + draftId + '/run-again').send(body);
    const started = { presentation: LOOK, note: TEMPLATE, senderName: SIGNED, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: null };
    const row = await storedProject(draftId);
    const before = await everyRow();

    const edited = await words({ note: 'Thank you all, see you in spring.', senderName: 'The spring desk' });
    expect([edited.status, edited.body.startsFrom]).toEqual([200, { ...started, note: 'Thank you all, see you in spring.', senderName: 'The spring desk' }]);
    let now = await storedProject(draftId);
    expect(now).toEqual({ ...row, startsFrom: edited.body.startsFrom, updatedAt: now.updatedAt });
    // Nothing else in the database moved: the original, its people, the queue, every other project.
    const rows = await everyRow();
    for (const table of Object.keys(before)) {
      if (table !== 'Project') expect(rows[table], table).toEqual(before[table]);
      else expect(rows.Project.filter((r) => !r.includes(draftId))).toEqual(before.Project.filter((r) => !r.includes(draftId)));
    }

    // The draft gets a roster; an edit that names one of them, or holds a number or an address, is refused and not stored.
    await request(app).post('/api/recipients/bulk').send({ projectId: draftId, recipients: [
      { name: 'Noor (test persona)', email: 'noor-' + unique() + '@inbox.test', amount: '3' },
      { name: 'Sam (test persona)', email: 'sam-' + unique() + '@inbox.test', amount: '3' },
    ] }).expect(200);
    for (const [body, reason] of [
      [{ note: 'Thank you Noor and everyone.', senderName: null }, 'names_recipient'],
      [{ note: 'See you at 6.', senderName: null }, 'private_detail'],
      [{ note: 'Write to desk@novagift.test.', senderName: null }, 'private_detail'],
      [{ note: null, senderName: 'novagift.app' }, 'private_detail'],
    ] as const) {
      const refused = await words(body);
      expect([refused.status, refused.body.error, refused.body.reason]).toEqual([400, 'words_not_reusable', reason]);
    }
    for (const extra of [{ presentation: TICKET_LOOK }, { suggestedAmount: '500' }, { email: 'maya@inbox.test' }]) {
      expect((await words({ note: 'Thank you.', senderName: null, ...extra })).body.error).toBe('validation_failed');
    }
    expect((await storedProject(draftId)).startsFrom).toEqual(edited.body.startsFrom);

    // Dropped alone: the look and the suggestions stay.
    const dropped = await words({ note: null, senderName: null });
    expect([dropped.status, dropped.body.startsFrom]).toEqual([200, { ...started, note: null, senderName: null }]);
    now = await storedProject(draftId);
    expect(now.startsFrom).toEqual({ ...started, note: null, senderName: null });

    // Another wallet, and an administrator who is not the owner: the 404 of a project that does not exist.
    who.wallet = stranger.publicKey();
    expect((await words({ note: 'Thank you.', senderName: null })).body).toEqual(NOT_FOUND);
    who.role = 'admin';
    expect((await words({ note: 'Thank you.', senderName: null })).body).toEqual(NOT_FOUND);
    who.wallet = owner.publicKey();
    who.role = undefined;

    // Once funding is prepared the ledger holds the words that will be sent; the start is a record and is no longer edited.
    await post('/projects/' + draftId + '/standard/prepare', { note: 'Thank you all.' }).expect(200);
    const late = await words({ note: 'Changed afterwards.', senderName: null });
    expect([late.status, late.body.error]).toEqual([409, 'not_a_draft']);
    expect((await storedProject(draftId)).startsFrom).toEqual({ ...started, note: null, senderName: null });
    const ledgerRow = await prisma.qrEvent.findUniqueOrThrow({ where: { projectId: draftId } });
    expect((ledgerRow.metadata as { note?: string }).note).toBe('Thank you all.');
    // A draft that was not started from anything has no words to edit here.
    const byHand = await post('/projects', { name: 'Made by hand ' + unique(), assetCode: 'XLM', budget: '6' });
    const plain = await request(app).patch('/api/qr/projects/' + byHand.body.project.id + '/run-again').send({ note: 'Thank you.', senderName: null });
    expect([plain.status, plain.body.error]).toEqual([409, 'no_start']);
  });

  it('only a project that was set up can be run again: a draft with no event and no funding ledger is refused and nothing is written; once set up, it can', async () => {
    stubLedger();
    const refusal = { error: 'nothing_to_run_again', message: 'This project has not been set up yet, so there is nothing to run again. Set up its event or prepare its funding first.' };
    // A Standard project made by hand: empty, then with a list, then with its funding prepared.
    const byHand = (await post('/projects', { name: 'Made by hand ' + unique(), assetCode: 'XLM', budget: '6' })).body.project.id as string;
    let before = await everyRow();
    const empty = await press(byHand);
    expect([empty.status, empty.body]).toEqual([409, refusal]);
    await request(app).post('/api/recipients/bulk').send({ projectId: byHand, recipients: [
      { name: 'Noor (test persona)', email: 'noor-' + unique() + '@inbox.test', amount: '3' },
      { name: 'Sam (test persona)', email: 'sam-' + unique() + '@inbox.test', amount: '3' },
    ] }).expect(200);
    before = await everyRow();
    const listed = await press(byHand);
    expect([listed.status, listed.body]).toEqual([409, refusal]);
    expect(await everyRow()).toEqual(before);
    await post('/projects/' + byHand + '/standard/prepare', { presentation: LOOK, note: TEMPLATE }).expect(200);
    const prepared = await press(byHand);
    expect([prepared.status, prepared.body.project.startsFrom]).toEqual([200, { presentation: LOOK, note: TEMPLATE, senderName: null, suggestedAmount: '3', suggestedCount: 2, wordsLeftBehind: null }]);

    // A QR draft made by Run it again: not until its own event is set up.
    const source = await qrCampaign();
    const draftId = (await press(source.projectId)).body.project.id as string;
    before = await everyRow();
    const early = await press(draftId);
    expect([early.status, early.body]).toEqual([409, refusal]);
    expect(await everyRow()).toEqual(before);
    await post('/events', { projectId: draftId, startAt: new Date(Date.now() + HOUR).toISOString(), endAt: new Date(Date.now() + 2 * HOUR).toISOString(), eventType: 'POOL', poolSize: 3, amount: '3', presentation: TICKET_LOOK }).expect(200);
    const again = await press(draftId);
    expect([again.status, again.body.project.kind, again.body.project.startsFrom?.suggestedCount]).toEqual([200, 'QR_EVENT', 3]);
  });

  it('I-5 a Standard draft needs its own roster, review and funding before anything can be sent, and then has a deposit memo of its own', async () => {
    stubLedger();
    const source = await standardCampaign();
    const draftId = (await press(source.projectId)).body.project.id as string;
    const base = '/projects/' + draftId;

    const send = await post(base + '/standard/send', { expected: [] });
    expect([send.status, send.body.error]).toEqual([400, 'not_prepared']);
    const prepare = await post(base + '/standard/prepare');
    expect([prepare.status, prepare.body.error]).toEqual([400, 'no_recipients']);
    expect([(await get(base + '/funding')).body.error, (await post(base + '/deposits/scan')).body.error]).toEqual(['not_qr_event', 'not_qr_event']);
    expect(await prisma.qrEvent.count({ where: { projectId: draftId } })).toBe(0);

    // Its own roster, then its own review: preparing with the carried look and message makes its ledger row.
    const roster = await request(app).post('/api/recipients/bulk').send({ projectId: draftId, recipients: [
      { name: 'Noor (test persona)', email: 'noor-' + unique() + '@inbox.test', amount: '3' },
      { name: 'Sam (test persona)', email: 'sam-' + unique() + '@inbox.test', amount: '3' },
    ] });
    expect([roster.status, roster.body.created]).toEqual([200, 2]);
    const prepared = await post(base + '/standard/prepare', { presentation: LOOK, note: TEMPLATE, senderName: SIGNED });
    expect(prepared.status).toBe(200);
    expect([prepared.body.totalAtomic, prepared.body.recipients, prepared.body.note, prepared.body.presentation]).toEqual([String(XLM(6)), 2, TEMPLATE, LOOK]);
    const funding = prepared.body.funding;
    expect([funding.fundedAtomic, funding.requiredAtomic, funding.isFullyFunded]).toEqual(['0', String(XLM(6)), false]);
    expect(funding.deposit.memo).toMatch(/^NG-[A-HJ-NP-Z2-9]{10}$/);
    expect(funding.deposit.memo, 'the memo of the draft is not the memo of the original').not.toBe(source.memo);
    // Its own funding: sending is still refused, and nothing was queued for the new people.
    const early = await post(base + '/standard/send', { expected: [] });
    expect(early.status).toBe(409);
    expect(await prisma.claimPass.count({ where: { projectId: draftId } })).toBe(0);
    expect(await prisma.outbox.count({ where: { payload: { path: ['to'], string_contains: 'noor-' } } })).toBe(0);
  });

  it('I-5 a QR draft needs its own schedule, tickets and funding before it can go live, and then has a deposit memo of its own', async () => {
    stubLedger();
    const source = await qrCampaign();
    const draftId = (await press(source.projectId)).body.project.id as string;
    const base = '/projects/' + draftId;

    const live = await post(base + '/activate');
    expect([live.status, live.body.error]).toEqual([400, 'not_qr_event']);
    expect([(await get(base + '/funding')).body.error, (await post(base + '/deposits', { txHash: hex() })).body.error]).toEqual(['not_qr_event', 'not_qr_event']);
    const detail = await get(base);
    expect([detail.body.project.qrEvent, detail.body.windowStatus, detail.body.funding]).toEqual([null, null, null]);

    // Its own schedule: the event route, with dates the host gives now and the carried look and suggestions.
    const startAt = new Date(Date.now() + HOUR);
    const endAt = new Date(Date.now() + 2 * HOUR);
    const event = await post('/events', {
      projectId: draftId, startAt: startAt.toISOString(), endAt: endAt.toISOString(), eventType: 'POOL', poolSize: 3, amount: '3',
      presentation: TICKET_LOOK, graceMinutes: 0, redemptionDays: 5, redemptionMode: 'AFTER_EVENT',
    });
    expect(event.status).toBe(200);
    const stored = await prisma.qrEvent.findUniqueOrThrow({ where: { projectId: draftId }, include: { codes: true, deposits: true } });
    const old = await prisma.qrEvent.findUniqueOrThrow({ where: { id: source.eventId } });
    expect(stored.depositMemo).toMatch(/^NG-[A-HJ-NP-Z2-9]{10}$/);
    expect(stored.depositMemo, 'the memo of the draft is not the memo of the original').not.toBe(old.depositMemo);
    expect([stored.startAt.toISOString(), stored.endAt.toISOString()]).toEqual([startAt.toISOString(), endAt.toISOString()]);
    expect([stored.startAt.getTime() === old.startAt.getTime(), stored.endAt.getTime() === old.endAt.getTime()]).toEqual([false, false]);
    expect([stored.startDateLocal, stored.timeZone, stored.reminderOpenSentAt, stored.graceMinutes]).toEqual([null, null, null, 0]);
    expect([stored.fundedAtomic, stored.spentAtomic, stored.paidAtomic, stored.refundedAtomic, stored.generated, stored.redeemed]).toEqual([0n, 0n, 0n, 0n, 0, 0]);
    expect([stored.codes.length, stored.deposits.length]).toEqual([0, 0]);
    expect(stored.metadata).toEqual({ presentation: TICKET_LOOK });
    // Its own tickets and its own funding: it cannot go live unfunded.
    const tickets = await post('/events/' + stored.id + '/codes', { count: 3 });
    expect([tickets.status, tickets.body.created]).toEqual([200, 3]);
    const oldCodes = (await prisma.qrCode.findMany({ where: { eventId: source.eventId } })).map((code) => code.code);
    const newCodes = (await prisma.qrCode.findMany({ where: { eventId: stored.id } })).map((code) => code.code);
    expect(newCodes.filter((code) => oldCodes.includes(code))).toEqual([]);
    const unfunded = await post(base + '/activate');
    expect([unfunded.status, unfunded.body.error]).toEqual([409, 'funding_required']);
    // The stored start is kept as a record of where the draft began. It changed nothing here: the event holds what the
    // host sent to the event route, and a guest who opens a ticket is shown none of it.
    expect((await storedProject(draftId)).startsFrom).toEqual({ presentation: TICKET_LOOK, note: null, senderName: null, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: null });
    const ticket = await get('/' + newCodes[0]);
    expect(ticket.status).toBe(200);
    expect(ticket.text.includes('startsFrom') || ticket.text.includes('suggestedAmount') || ticket.text.includes('wordsLeftBehind')).toBe(false);
  });

  for (const c of campaigns) {
    it('I-5 a payment carrying the memo of the original ' + (c.kind === 'STANDARD' ? 'Standard campaign' : 'QR event') + ', made after the draft exists, credits the original only: the draft stays at zero', async () => {
      stubLedger();
      const source = await c.make();
      const draftId = (await press(source.projectId)).body.project.id as string;
      const draftBase = '/projects/' + draftId;
      const sourceBase = '/projects/' + source.projectId;
      const originalBefore = await fundingOf(source.projectId);
      expect(originalBefore.deposit?.memo ?? source.memo).toBe(source.memo);

      // While the draft has no ledger row, nothing can be credited to it at all.
      const early = payment(2, source.memo);
      ledger = { byHash: [early], recent: [early] };
      const refused = await post(draftBase + '/deposits', { txHash: early.hash });
      expect([refused.status, refused.body.error]).toEqual([400, 'not_qr_event']);
      expect(await prisma.eventDeposit.count({ where: { txHash: early.hash } })).toBe(0);

      // The draft is set up by the ordinary routes and so gets its own memo.
      if (c.kind === 'STANDARD') {
        await request(app).post('/api/recipients/bulk').send({ projectId: draftId, recipients: [{ name: 'Noor (test persona)', email: 'noor-' + unique() + '@inbox.test', amount: '3' }] }).expect(200);
        await post(draftBase + '/standard/prepare').expect(200);
      } else {
        await post('/events', { projectId: draftId, startAt: new Date(Date.now() + HOUR).toISOString(), endAt: new Date(Date.now() + 2 * HOUR).toISOString(), eventType: 'POOL', poolSize: 1, amount: '3' }).expect(200);
      }
      const draftMemo = (await fundingOf(draftId)).deposit!.memo;
      expect(draftMemo).not.toBe(source.memo);
      expect(await prisma.qrEvent.count({ where: { depositMemo: { in: [draftMemo, source.memo] } } })).toBe(2);

      // Posted to the draft first: the memo is not the draft's, so nothing is recorded for anyone.
      const wrong = await post(draftBase + '/deposits', { txHash: early.hash });
      expect([wrong.status, wrong.body.error]).toEqual([422, 'deposit_memo_mismatch']);
      // The draft's own look at the ledger finds nothing of its own among payments that carry the other memo.
      const late = payment(1, source.memo);
      ledger = { byHash: [early, late], recent: [late, early] };
      const scan = await post(draftBase + '/deposits/scan');
      expect([scan.status, scan.body.found, scan.body.recorded, scan.body.funding.fundedAtomic]).toEqual([200, 0, 0, '0']);

      // Posted to the original: credited there, once.
      const credited = await post(sourceBase + '/deposits', { txHash: early.hash });
      expect([credited.status, credited.body.alreadyRecorded]).toEqual([200, false]);
      expect(BigInt(credited.body.funding.fundedAtomic)).toBe(BigInt(originalBefore.fundedAtomic) + XLM(2));
      // The same payment offered to the draft again is refused as belonging to another event.
      const reused = await post(draftBase + '/deposits', { txHash: early.hash });
      expect([reused.status, reused.body.error]).toEqual([409, 'deposit_already_used']);

      const draftAfter = await fundingOf(draftId);
      const originalAfter = await fundingOf(source.projectId);
      expect([draftAfter.fundedAtomic, draftAfter.deposit?.memo]).toEqual(['0', draftMemo]);
      expect(BigInt(originalAfter.fundedAtomic)).toBe(BigInt(originalBefore.fundedAtomic) + XLM(2));
      const draftEvent = await prisma.qrEvent.findUniqueOrThrow({ where: { projectId: draftId }, include: { deposits: true } });
      expect([draftEvent.fundedAtomic, draftEvent.deposits.length]).toEqual([0n, 0]);
      const rows = await prisma.eventDeposit.findMany({ where: { txHash: { in: [early.hash, late.hash] } } });
      expect(rows.map((d) => [d.eventId, d.amountAtomic])).toEqual([[source.eventId, XLM(2)]]);
    });
  }

  it('I-6 only the owner can run it again: another wallet, an administrator who is not the owner, and a project with no owner get the answer of a project that does not exist, and nothing is made', async () => {
    stubLedger();
    const source = await standardCampaign();
    const ownerless = await standardCampaign({ ownerWallet: null });
    const before = await everyRow();
    const missing = await press('c' + unique() + unique());
    expect([missing.status, missing.body]).toEqual([404, NOT_FOUND]);
    who.wallet = stranger.publicKey();
    const theirs = await press(source.projectId);
    expect([theirs.status, theirs.text, theirs.headers['content-type']]).toEqual([missing.status, missing.text, missing.headers['content-type']]);
    who.role = 'admin';
    expect((await press(source.projectId)).text).toBe(missing.text);
    expect((await press(ownerless.projectId)).text).toBe(missing.text);
    who.wallet = owner.publicKey();
    who.role = undefined;
    expect((await press(ownerless.projectId)).text).toBe(missing.text);
    expect(await everyRow()).toEqual(before);
    // The owner's draft is the owner's alone too.
    const draftId = (await press(source.projectId)).body.project.id as string;
    who.wallet = stranger.publicKey();
    expect((await get('/projects/' + draftId)).status).toBe(403);
    expect((await press(draftId)).text).toBe(missing.text);
  });

  it('I-6 a double press makes one draft: ten requests at once with one key, and a late repeat, all answer with the same project', async () => {
    stubLedger();
    const source = await qrCampaign();
    const before = await everyRow();
    const key = 'again-' + unique();
    const together = await Promise.all(Array.from({ length: 10 }, () => press(source.projectId, key, 'Second round')));
    const late = await press(source.projectId, key, 'Second round');
    expect([...together, late].map((r) => r.status)).toEqual(Array(11).fill(200));
    const ids = new Set([...together, late].map((r) => r.body.project.id));
    expect(ids.size).toBe(1);
    expect(together.filter((r) => r.headers['idempotent-replayed'] !== 'true')).toHaveLength(1);
    expect(late.headers['idempotent-replayed']).toBe('true');
    expectOnlyDraftsAdded(before, await everyRow(), [...ids] as string[]);

    // The same key for another name, or for another project, is refused and makes nothing.
    const reused = { error: 'idempotency_key_reused', message: 'This Idempotency-Key was already used to create a different project' };
    const renamed = await press(source.projectId, key, 'Another name');
    const elsewhere = await press((await standardCampaign()).projectId, key, 'Second round');
    expect([renamed.status, renamed.body, elsewhere.status, elsewhere.body]).toEqual([409, reused, 409, reused]);
    // A deliberate second press is a second draft.
    const second = await press(source.projectId, 'again-' + unique(), 'Second round');
    expect(second.status).toBe(200);
    expect(ids.has(second.body.project.id)).toBe(false);
    expect(await prisma.project.count({ where: { id: { in: [...ids, second.body.project.id] as string[] } } })).toBe(2);
  }, 20_000);

  it('B2 (review 5) the key of a gift two days old is refused here and its row stays, so that a late retry of the gift finds the first project; an old key of this request gives its first draft', async () => {
    stubLedger();
    const source = await standardCampaign();
    const key = 'gift-' + unique();
    const make = (to: express.Express) => request(to).post('/api/qr/projects').set('Idempotency-Key', key).send({ name: 'For Maya', assetCode: 'XLM', budget: '3' });
    const gift = (await make(app).expect(200)).body.project.id as string;
    const again = 'again-' + unique();
    const draft = (await press(source.projectId, again, 'Second round')).body.project.id as string;
    await prisma.projectCreateKey.updateMany({ where: { projectId: { in: [gift, draft] } }, data: { createdAt: new Date(Date.now() - 49 * HOUR) } });
    const before = await everyRow();

    const reused = await press(source.projectId, key, 'Second round');
    // The gift is tried again, and the process that made it has been restarted since.
    vi.resetModules();
    const restarted = express().use(express.json()).use('/api/qr', (await import('../routes/qr.js')).default);
    const restartedDb = (await import('../db/client.js')).prisma;
    expect(restartedDb).not.toBe(prisma);
    try {
      const late = await make(restarted);
      const row = await prisma.projectCreateKey.findUnique({ where: { slot: owner.publicKey() + ':' + key } });
      expect([reused.status, reused.body.error, row?.projectId, late.status, late.body.project?.id]).toEqual([409, 'idempotency_key_reused', gift, 200, gift]);
    } finally {
      await restartedDb.$disconnect();
    }
    const repeat = await press(source.projectId, again, 'Second round');
    expect([repeat.status, repeat.headers['idempotent-replayed'], repeat.body.project.id]).toEqual([200, 'true', draft]);
    expect(await everyRow()).toEqual(before);

    // Only a deleted draft frees its key: the row went with it.
    await prisma.project.delete({ where: { id: draft } });
    const afresh = await press(source.projectId, again, 'Second round');
    expect([afresh.status, afresh.headers['idempotent-replayed'], afresh.body.project.id === draft]).toEqual([200, undefined, false]);
  }, 20_000);
});
