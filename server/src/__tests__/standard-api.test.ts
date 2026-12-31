/**
 * STANDARD projects on the verified-deposit ledger: prepare, send, end, refund,
 * and the guards that keep QR-only routes away from a DIRECT ledger (whose
 * amount is the whole project total, not one gift).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

vi.hoisted(() => {
  process.env.NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
  process.env.HORIZON_URL = 'https://horizon-testnet.stellar.org';
  return true;
});

vi.mock('../config/env.js', () => ({
  env: {
    APP_BASE_URL: 'http://localhost:5173',
    QR_BASE_URL: 'http://localhost:5173',
    HORIZON_URL: 'https://horizon-testnet.stellar.org',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    JWT_SECRET: 'test-secret',
  },
}));
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn().mockResolvedValue({ success: true, id: 'x' }) }));

// One transaction client per test, shared by prisma.$transaction (standard.ts) and withTx (qr.ts).
const state = vi.hoisted(() => ({ tx: {} as any }));
vi.mock('../db/client.js', () => ({
  prisma: {
    $transaction: vi.fn((fn: any) => fn(state.tx)),
    $queryRaw: vi.fn().mockResolvedValue([{ delivered: 0n }]), // the owner's delivered gifts (Aura Points)
    project: { findUnique: vi.fn(), update: vi.fn() },
    qrEvent: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn() },
    outbox: { findMany: vi.fn().mockResolvedValue([]) },
  },
}));
vi.mock('../db/tx.js', () => ({ withTx: vi.fn((fn: any) => fn(state.tx)) }));
vi.mock('../lib/funding.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/funding.js')>()),
  loadFunding: vi.fn(async () => ({ eventId: 'ledger-1', shortfallAtomic: '50000000' })),
}));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, res: any, next: any) => {
    const token = (req.headers.authorization ?? '').replace('Bearer ', '');
    if (token === 'owner-token') req.auth = { wallet: 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG' };
    else if (token === 'admin-token') req.auth = { wallet: 'ADMIN', role: 'admin' };
    else if (token === 'other-token') req.auth = { wallet: 'SOMEONE_ELSE' };
    else return res.status(401).json({ error: 'missing_token' });
    next();
  },
}));

import { prisma } from '../db/client.js';
import { confirmPayout } from '../lib/payout-reconcile.js';
import standardRoutes from '../routes/standard.js';
import qrRoutes from '../routes/qr.js';

const app = express();
app.use(express.json());
app.use('/api/qr', standardRoutes);
app.use('/api/qr', qrRoutes);
const db = prisma as any;

const OWNER = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';
const XLM = (n: number) => BigInt(n) * 10_000_000n;
const as = (token: string) => ({
  post: (path: string, body: object = {}) => request(app).post(path).set('Authorization', 'Bearer ' + token).send(body),
});
const owner = as('owner-token');

function standardProject(fields: Record<string, unknown> = {}) {
  return { id: 'proj-1', name: 'Thank-you gifts', kind: 'STANDARD', status: 'DRAFT', ownerWallet: OWNER, assetCode: 'XLM', qrEvent: null, ...fields };
}
function directLedger(fields: Record<string, unknown> = {}) {
  return { id: 'ledger-1', projectId: 'proj-1', eventType: 'DIRECT', poolSize: 1, amountAtomic: XLM(9), redemptionEndsAt: null, ...fields };
}
/** The ledger row as the spend gate reads it under its lock. */
function lockedRow(fields: Record<string, unknown> = {}) {
  return { id: 'ledger-1', projectId: 'proj-1', eventType: 'DIRECT', redemptionEndsAt: null, poolSize: 1, amountAtomic: XLM(9), fundedAtomic: XLM(9), refundedAtomic: 0n, spentAtomic: 0n, ...fields };
}
function recipient(id: string, email: string | null, amount: string, fields: Record<string, unknown> = {}) {
  return { id, projectId: 'proj-1', name: id, email, amount: { toFixed: () => amount }, claimPassId: null, status: 'DRAFT', ...fields };
}
const threeGifts = () => [recipient('r1', 'ana@example.com', '3'), recipient('r2', 'Ben@Example.com ', '3'), recipient('r3', 'cy@example.com', '3')];
/** The recipients as a sender's page shows them: the send body's expected list. */
const seen = (...gifts: Array<[string, number]>) => gifts.map(([email, xlm]) => ({ email, amountAtomic: String(XLM(xlm)) }));
const SEEN_THREE = seen(['ana@example.com', 3], ['ben@example.com', 3], ['cy@example.com', 3]);

/** A fresh transaction client; tests override what they need. */
function txWith(fields: Record<string, any> = {}) {
  state.tx = {
    $queryRaw: vi.fn().mockResolvedValue([lockedRow()]),
    recipient: { findMany: vi.fn().mockResolvedValue(threeGifts()), update: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
    qrEvent: { upsert: vi.fn(), create: vi.fn().mockResolvedValue({ id: 'ledger-1' }),
      update: vi.fn().mockResolvedValue({ id: 'ledger-1' }), findUnique: vi.fn().mockResolvedValue(null) },
    project: { update: vi.fn() },
    claimPass: {
      create: vi.fn(async ({ data }: any) => ({ id: 'pass-' + data.email, ...data })),
      aggregate: vi.fn().mockResolvedValue({ _sum: { reservedAmount: null } }),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    qrCode: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    outbox: { create: vi.fn(async ({ data }: any) => ({ id: 'job-1', txXdr: null, txHash: null, confirmedAt: null, failedAt: null, ...data })) },
    ...fields,
  };
  state.tx.eventLock = state.tx.$queryRaw;
  state.tx.$queryRaw = vi.fn((sql: TemplateStringsArray, ...values: unknown[]) =>
    sql.join(' ').includes('FROM "Project"') ? [standardProject()] : state.tx.eventLock(sql, ...values));
  return state.tx;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  txWith();
});

describe('a personal gift: look, note and sender name (prepare, send, pass page)', () => {
  const free = { version: 1, assetVersion: 1, skin: 'vaporwave', reveal: 'unfold', celebration: 'confetti' };

  const displayed = { note: 'For everyone', senderName: 'Jules', presentation: free };
  it.each([{ note: '' }, { senderName: 'Lee' }, { presentation: { ...free, celebration: 'none' } }])(
    'refuses stale gift details %j under the ledger lock, without issuing anything', async change => {
      db.project.findUnique.mockResolvedValueOnce(standardProject({ qrEvent: directLedger({ metadata: displayed }) }));
      const tx = txWith();
      tx.qrEvent.findUnique.mockResolvedValue({ metadata: { ...displayed, ...change } });
      const answer = await owner.post('/api/qr/projects/proj-1/standard/send', { expected: SEEN_THREE, expectedDesign: displayed });
      expect(answer.status).toBe(409);
      expect(answer.body.error).toBe('design_changed');
      expect(tx.eventLock.mock.invocationCallOrder[0]).toBeLessThan(tx.qrEvent.findUnique.mock.invocationCallOrder[0]);
      expect(tx.claimPass.create).not.toHaveBeenCalled();
      expect(tx.outbox.create).not.toHaveBeenCalled();
      expect(tx.qrEvent.update).not.toHaveBeenCalled();
    },
  );

  it('requires a complete comparison when supplied and accepts equivalent design field order', async () => {
    const send = (expectedDesign: object) => owner.post('/api/qr/projects/proj-1/standard/send', { expected: SEEN_THREE, expectedDesign });
    expect((await send({ note: '' })).status).toBe(400);
    db.project.findUnique.mockResolvedValueOnce(standardProject({ qrEvent: directLedger() }));
    const tx = txWith();
    tx.qrEvent.findUnique.mockResolvedValue({ metadata: displayed });
    expect((await send({ ...displayed, presentation: Object.fromEntries(Object.entries(free).reverse()) })).body.sent).toBe(3);
  });

  it('stores the look, note and display name on the ledger row and answers them back', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject());
    const tx = txWith();
    const response = await owner.post('/api/qr/projects/proj-1/standard/prepare', {
      presentation: free,
      note: '  Thank you for everything <3  ',
      senderName: ' Dana ',
    });
    expect(response.status).toBe(200);
    const metadata = { presentation: free, note: 'Thank you for everything <3', senderName: 'Dana' };
    expect(tx.qrEvent.create.mock.calls[0][0].data.metadata).toEqual(metadata);
    expect(response.body).toMatchObject({ ...metadata, newWalletMinAtomic: '30000000', totalAtomic: String(XLM(9)) });
  });

  it('keeps the stored design when a repeat omits it, and removes a note sent as ""', async () => {
    const stored = { presentation: free, note: 'Hi', senderName: 'Dana' };
    db.project.findUnique.mockResolvedValue(standardProject({ qrEvent: directLedger() }));
    const tx = txWith({ $queryRaw: vi.fn().mockResolvedValue([lockedRow({ fundedAtomic: 0n })]) });
    tx.qrEvent.findUnique.mockResolvedValue({ metadata: stored });
    const repeat = await owner.post('/api/qr/projects/proj-1/standard/prepare', {});
    expect(repeat.body).toMatchObject(stored);
    expect(tx.qrEvent.update.mock.calls[0][0].data).not.toHaveProperty('metadata');
    await owner.post('/api/qr/projects/proj-1/standard/prepare', { note: '' });
    expect(tx.qrEvent.update.mock.calls[1][0].data.metadata).toEqual({ presentation: free, senderName: 'Dana' });
  });

  it('refuses a look the owner has not unlocked, with the same body as events, before any write', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject());
    const tx = txWith();
    db.$queryRaw.mockResolvedValue([{ delivered: 0n }]); // no delivered gifts: 0 Aura Points
    const response = await owner.post('/api/qr/projects/proj-1/standard/prepare', { presentation: { ...free, skin: 'obsidian' } });
    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      error: 'skin_locked',
      message: 'This skin unlocks at 1000 Aura Points; the project owner has 0.',
      skinId: 'obsidian',
      minAuraPoints: 1000,
      auraPoints: 0,
    });
    expect(tx.qrEvent.upsert).not.toHaveBeenCalled();
    expect(tx.qrEvent.create).not.toHaveBeenCalled();
    expect(tx.qrEvent.update).not.toHaveBeenCalled();
  });

  it('stores the sender\'s IANA time zone with the note, refuses an unknown one, and dates the email in it', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject());
    const tx = txWith();
    const stored = await owner.post('/api/qr/projects/proj-1/standard/prepare', { note: 'Hi', timeZone: 'America/New_York' });
    expect(stored.status).toBe(200);
    expect(tx.qrEvent.create.mock.calls[0][0].data.metadata).toEqual({ note: 'Hi', timeZone: 'America/New_York' });
    expect(stored.body.timeZone).toBe('America/New_York');
    // Refused by validation before the project is read.
    const bad = await owner.post('/api/qr/projects/proj-1/standard/prepare', { timeZone: 'Mars/Olympus_Mons' });
    expect([bad.status, bad.body.error]).toEqual([400, 'validation_failed']);

    // The front-door gift names its project after the recipient: the mail never shows that address as its title.
    db.project.findUnique.mockResolvedValueOnce(
      standardProject({ name: 'Gift for ana@example.com', qrEvent: directLedger() })
    );
    const sendTx = txWith();
    sendTx.qrEvent.findUnique.mockResolvedValue({ metadata: { note: 'Happy birthday', senderName: 'Dana', timeZone: 'America/New_York' } });
    expect((await owner.post('/api/qr/projects/proj-1/standard/send', { expected: SEEN_THREE })).status).toBe(200);
    const mail = sendTx.outbox.create.mock.calls[0][0].data.payload.data;
    expect(mail.text).toContain('Time zone: America/New York');
    expect(mail.text).toMatch(/Collect by: .* (EST|EDT)/); // the sender's zone, not UTC
    expect(mail.subject).toBe('Dana sent you a gift');
    expect(mail.html).not.toContain('Gift for ana@example.com');
    expect(mail.text).not.toContain('Gift for');
  });

  it('caps the note and the name', async () => {
    db.project.findUnique.mockResolvedValue(standardProject());
    const long = await owner.post('/api/qr/projects/proj-1/standard/prepare', { note: 'x'.repeat(501) });
    expect([long.status, long.body.error]).toEqual([400, 'validation_failed']);
    const name = await owner.post('/api/qr/projects/proj-1/standard/prepare', { senderName: 'n'.repeat(61) });
    expect([name.status, name.body.error]).toEqual([400, 'validation_failed']);
  });

  it('refuses to change the look or note once the gift is sent, but an unchanged repeat is fine', async () => {
    const stored = { presentation: free, note: 'Hi' };
    db.project.findUnique.mockResolvedValue(standardProject({ qrEvent: directLedger() }));
    const tx = txWith({
      recipient: { findMany: vi.fn().mockResolvedValue(threeGifts().map((r) => ({ ...r, claimPassId: 'pass-' + r.id }))) },
    });
    tx.qrEvent.findUnique.mockResolvedValue({ metadata: stored });
    const changed = await owner.post('/api/qr/projects/proj-1/standard/prepare', { note: 'Changed my mind' });
    expect([changed.status, changed.body.error]).toEqual([409, 'gift_sent']);
    const same = await owner.post('/api/qr/projects/proj-1/standard/prepare', { note: 'Hi' });
    expect(same.status).toBe(200);
    expect(tx.qrEvent.update).not.toHaveBeenCalled();
  });

  it('puts the note, escaped, and the sender name in the gift email', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject({ qrEvent: directLedger() }));
    const tx = txWith();
    tx.qrEvent.findUnique.mockResolvedValue({ metadata: { note: 'For you <b>& yours</b>', senderName: 'Dana' } });
    const response = await owner.post('/api/qr/projects/proj-1/standard/send', { expected: SEEN_THREE });
    expect(response.status).toBe(200);
    const mail = tx.outbox.create.mock.calls[0][0].data.payload.data;
    expect(mail.subject).toBe('Dana sent you a gift');
    expect(mail.html).toContain('A note from Dana');
    expect(mail.html).toContain('For you &lt;b&gt;&amp; yours&lt;/b&gt;');
    expect(mail.html).not.toContain('<b>& yours</b>');
    expect(mail.text).toContain('For you <b>& yours</b>');
  });

  it('shows the look, note and sender on the gift pass page and on its receipt', async () => {
    const event = directLedger({
      startAt: new Date(Date.now() - 60_000),
      endAt: new Date(Date.now() - 60_000),
      graceMinutes: 0,
      redemptionMode: 'DURING_EVENT_AND_AFTER',
      redemptionEndsAt: new Date(Date.now() + 3_600_000),
      metadata: { presentation: free, note: 'Hi', senderName: 'Dana' },
    });
    const pass = {
      id: 'pass-1',
      projectId: 'proj-1',
      status: 'ISSUED',
      reservedAmount: { toString: () => '3' },
      expiresAt: new Date(Date.now() + 3_600_000),
      issuedAt: new Date(),
      redeemedAt: null,
      walletAddress: null,
      project: { ...standardProject(), status: 'ACTIVE', qrEvent: event },
    };
    db.claimPassToken = { findUnique: vi.fn().mockResolvedValue(null) };
    db.claimPass = { findUnique: vi.fn().mockResolvedValue(pass) };
    db.outbox.findFirst = vi.fn().mockResolvedValue(null); // no payout queued yet
    const open = await request(app).get('/api/qr/passes/' + 'a'.repeat(64));
    expect(open.status).toBe(200);
    expect(open.body).toMatchObject({ kind: 'GIFT', presentation: free, note: 'Hi', senderName: 'Dana', newWalletMinAtomic: '30000000' });
    db.claimPass.findUnique.mockResolvedValue({ ...pass, status: 'REDEEMED', redeemedAt: new Date() });
    const receipt = await request(app).get('/api/qr/passes/' + 'a'.repeat(64));
    expect(receipt.body).toMatchObject({ status: 'REDEEMED', kind: 'GIFT', presentation: free, note: 'Hi', senderName: 'Dana' });
  });
});

describe('POST /projects/:id/standard/prepare', () => {
  const prepare = () => owner.post('/api/qr/projects/proj-1/standard/prepare');

  it('answers 404 for a missing project and 403 for someone else', async () => {
    db.project.findUnique.mockResolvedValueOnce(null);
    expect((await prepare()).body.error).toBe('project_not_found');
    db.project.findUnique.mockResolvedValueOnce(standardProject());
    const other = await as('other-token').post('/api/qr/projects/proj-1/standard/prepare');
    expect([other.status, other.body.error]).toEqual([403, 'forbidden']);
  });

  it('refuses a QR event project', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject({ kind: 'QR_EVENT' }));
    const res = await prepare();
    expect([res.status, res.body.error]).toEqual([400, 'not_standard']);
  });

  it.each([
    ['no_recipients', 400, [], undefined],
    ['recipient_email_required', 400, [recipient('r1', ' ', '3'), recipient('r2', 'a@b.co', '3')], ['r1']],
    ['duplicate_email', 409, [recipient('r1', 'Ana@x.co', '3'), recipient('r2', ' ana@x.co', '3')], ['r1', 'r2']],
    ['amount_below_minimum', 400, [recipient('r1', 'a@x.co', '0.9999999'), recipient('r2', 'b@x.co', '3')], ['r1']],
    ['invalid_amount', 400, [recipient('r1', 'a@x.co', '1.00000001')], ['r1']],
  ])('refuses %s', async (code, status, recipients, ids) => {
    db.project.findUnique.mockResolvedValueOnce(standardProject());
    txWith().recipient.findMany.mockResolvedValue(recipients);
    const res = await prepare();
    expect([res.status, res.body.error, res.body.ids]).toEqual([status, code, ids]);
  });

  const list = (count: number, first: Record<string, unknown> = {}) =>
    Array.from({ length: count }, (_, i) => recipient('r' + i, `guest${i}@example.com`, '1', i === 0 ? first : {}));

  it('refuses a list longer than a project can send, before anything is written that could be paid', async () => {
    db.project.findUnique.mockResolvedValue(standardProject());
    const tx = txWith();
    tx.recipient.findMany.mockResolvedValue(list(501));
    const refused = await prepare();
    expect([refused.status, refused.body.error]).toEqual([400, 'too_many_recipients']);
    expect(refused.body.message).toBe('One project can send up to 500 gifts, and this list has 501. Nothing was changed. Keep up to 500 here and start another project for the others.');
    for (const write of [tx.qrEvent.create, tx.qrEvent.update, tx.project.update]) expect(write).not.toHaveBeenCalled();

    // Added after the first 500 were paid: the paid ledger stays as it is.
    db.project.findUnique.mockResolvedValue(standardProject({ qrEvent: directLedger({ amountAtomic: XLM(500) }) }));
    tx.eventLock.mockResolvedValue([lockedRow({ amountAtomic: XLM(500), fundedAtomic: XLM(500) })]);
    expect((await prepare()).body.error).toBe('too_many_recipients');
    expect(tx.qrEvent.update).not.toHaveBeenCalled();

    tx.recipient.findMany.mockResolvedValue(list(500));
    const accepted = await prepare();
    expect([accepted.status, accepted.body.totalAtomic, accepted.body.recipients]).toEqual([200, String(XLM(500)), 500]);
  });

  it('still answers a repeat on a longer list that was already sent', async () => {
    db.project.findUnique.mockResolvedValue(standardProject({ qrEvent: directLedger({ amountAtomic: XLM(501) }) }));
    const tx = txWith();
    tx.recipient.findMany.mockResolvedValue(list(501, { claimPassId: 'pass-r0' }));
    tx.eventLock.mockResolvedValue([lockedRow({ amountAtomic: XLM(501), fundedAtomic: XLM(501), spentAtomic: XLM(1) })]);
    expect((await prepare()).status).toBe(200);
  });

  it('creates the DIRECT ledger for the total and sets the budget', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject());
    const res = await prepare();
    expect(res.status).toBe(200);
    expect([res.body.totalAtomic, res.body.recipients]).toEqual(['90000000', 3]);
    const { data: create } = state.tx.qrEvent.create.mock.calls[0][0];
    expect(create).toMatchObject({
      eventType: 'DIRECT',
      poolSize: 1,
      amountAtomic: XLM(9),
      graceMinutes: 0,
      redemptionMode: 'DURING_EVENT_AND_AFTER',
    });
    expect(create.depositMemo).toMatch(/^NG-/);
    expect(state.tx.project.update).toHaveBeenCalledWith({ where: { id: 'proj-1' }, data: { budget: '9' } });
  });

  it('re-syncs a funded ledger to the recipients\' total while nothing has been sent (finding 2)', async () => {
    db.project.findUnique.mockResolvedValue(standardProject({ qrEvent: directLedger() }));
    // Prepared at 6 XLM and funded with 4; the recipients now total 9.
    txWith().eventLock.mockResolvedValue([lockedRow({ fundedAtomic: XLM(4), amountAtomic: XLM(6) })]);
    const resynced = await prepare();
    expect(resynced.status).toBe(200);
    expect(state.tx.qrEvent.update.mock.calls[0][0].data.amountAtomic).toBe(XLM(9));
    expect(resynced.body.totalAtomic).toBe(String(XLM(9)));
  });

  it('locks the ledger once a gift is sent or anything spent, and a repeat with the same total changes nothing', async () => {
    db.project.findUnique.mockResolvedValue(standardProject({ qrEvent: directLedger() }));
    const sentGifts = () => threeGifts().map((r, i) => (i === 0 ? { ...r, claimPassId: 'pass-r1' } : r));
    const tx = txWith({ recipient: { findMany: vi.fn().mockResolvedValue(sentGifts()) } });
    tx.eventLock.mockResolvedValue([lockedRow({ fundedAtomic: XLM(9), amountAtomic: XLM(6) })]);
    const afterSend = await prepare();
    expect([afterSend.status, afterSend.body.error]).toEqual([409, 'recipients_locked']);

    txWith().eventLock.mockResolvedValue([lockedRow({ fundedAtomic: XLM(9), amountAtomic: XLM(6), spentAtomic: XLM(3) })]);
    const afterSpend = await prepare();
    expect([afterSpend.status, afterSpend.body.error]).toEqual([409, 'recipients_locked']);

    txWith().eventLock.mockResolvedValue([lockedRow({ fundedAtomic: XLM(4) })]);
    const same = await prepare();
    expect(same.status).toBe(200);
    expect(state.tx.qrEvent.update).toHaveBeenCalledTimes(1); // unchanged total, unfunded portion: refreshed, not locked
  });
});

describe('POST /projects/:id/standard/send', () => {
  const send = (body: Record<string, unknown> = {}) => owner.post('/api/qr/projects/proj-1/standard/send', { expected: SEEN_THREE, ...body });

  it('needs a prepared ledger', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject());
    const res = await send();
    expect([res.status, res.body.error]).toEqual([400, 'not_prepared']);
  });

  it('refuses to send before the full total is deposited, with the funding', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject({ qrEvent: directLedger() }));
    txWith().eventLock.mockResolvedValue([lockedRow({ fundedAtomic: XLM(4) })]);
    const res = await send();
    expect([res.status, res.body.error, res.body.funding?.shortfallAtomic]).toEqual([409, 'funding_required', '50000000']);
    expect(state.tx.claimPass.create).not.toHaveBeenCalled();
  });

  it('asks for a new prepare when the recipients no longer match the ledger', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject({ qrEvent: directLedger() }));
    txWith().eventLock.mockResolvedValue([lockedRow({ amountAtomic: XLM(6) })]);
    const res = await send();
    expect([res.status, res.body.error]).toEqual([409, 'prepare_again']);
  });

  it('treats a refund taken before sending as due again: funding_required with the funding (finding 5)', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject({ qrEvent: directLedger() }));
    txWith().eventLock.mockResolvedValue([lockedRow({ refundedAtomic: XLM(3) })]);
    const res = await send();
    expect([res.status, res.body.error]).toEqual([409, 'funding_required']);
    expect(res.body.funding).toBeTruthy(); // the amount now due, so the host can top up
    expect(state.tx.claimPass.create).not.toHaveBeenCalled();
  });

  it('issues one pass of each recipient\'s own amount and one email job each', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject({ qrEvent: directLedger() }));
    const tx = txWith();
    tx.recipient.findMany.mockResolvedValue([
      recipient('r1', 'ana@example.com', '2'),
      recipient('r2', 'Ben@Example.com ', '3'),
      recipient('r3', 'cy@example.com', '4'),
    ]);
    const res = await send({ expiresInMinutes: 60, expected: seen(['cy@example.com', 4], ['ana@example.com', 2], ['ben@example.com', 3]) });

    expect([res.status, res.body.sent]).toEqual([200, 3]);
    expect(tx.claimPass.create.mock.calls.map(([{ data }]: any) => [data.email, data.reservedAmount.toFixed()])).toEqual([
      ['ana@example.com', '2'],
      ['ben@example.com', '3'],
      ['cy@example.com', '4'],
    ]);
    expect(tx.recipient.update).toHaveBeenCalledWith({ where: { id: 'r2' }, data: { status: 'ISSUED', claimPassId: 'pass-ben@example.com' } });
    const jobs = tx.outbox.create.mock.calls.map(([{ data }]: any) => data);
    expect(jobs.map((j: any) => [j.type, j.dedupeKey])).toEqual([
      ['EMAIL_SEND', 'standard_gift:r1'],
      ['EMAIL_SEND', 'standard_gift:r2'],
      ['EMAIL_SEND', 'standard_gift:r3'],
    ]);
    expect(jobs[0].payload.data.html).toMatch(/\/claim-pass\/[0-9a-f]{64}/);
    expect(JSON.stringify(jobs)).not.toContain('tokenHash');
    expect(tx.project.update).toHaveBeenCalledWith({ where: { id: 'proj-1' }, data: expect.objectContaining({ status: 'ACTIVE' }) });
  });

  it('refuses recipients other than the ones the sender sees (same total), sending, holding and queueing nothing', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject({ qrEvent: directLedger() }));
    const tx = txWith();
    // The page shows dee; the project now holds cy instead (edited in Studio), for the same 9 XLM total.
    const res = await send({ expected: seen(['ana@example.com', 3], ['ben@example.com', 3], ['dee@example.com', 3]) });
    expect(res.status).toBe(409);
    expect(res.body).toEqual({
      error: 'recipients_changed',
      message: 'The recipients changed since this page was loaded',
      recipients: [
        { id: 'r1', email: 'ana@example.com', amountAtomic: '30000000', sent: false },
        { id: 'r2', email: 'Ben@Example.com ', amountAtomic: '30000000', sent: false },
        { id: 'r3', email: 'cy@example.com', amountAtomic: '30000000', sent: false },
      ],
    });
    expect(tx.claimPass.create).not.toHaveBeenCalled();
    expect(tx.outbox.create).not.toHaveBeenCalled();
    expect(tx.claimPass.aggregate).not.toHaveBeenCalled(); // no hold was computed, so nothing was reserved
    expect(tx.qrEvent.update).not.toHaveBeenCalled();
    expect(tx.project.update).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.$queryRaw.mock.calls[0][0].join(' ')).toMatch(/FROM "Project".*FOR NO KEY UPDATE/);
    expect(tx.$queryRaw.mock.calls[1][0].join(' ')).toMatch(/FROM "QrEvent".*FOR UPDATE/);
  });

  it('compares as a multiset of trimmed, lower-cased emails and exact stroops', async () => {
    const differs = [
      seen(['ana@example.com', 3], ['ben@example.com', 3]), // one recipient fewer
      seen(['ana@example.com', 3], ['ana@example.com', 3], ['ben@example.com', 3]), // a repeat in place of cy
      seen(['ana@example.com', 2], ['ben@example.com', 4], ['cy@example.com', 3]), // the same total, amounts moved
      [...SEEN_THREE.slice(0, 2), { email: 'cy@example.com', amountAtomic: '30000001' }], // one stroop more
    ];
    for (const expected of differs) {
      db.project.findUnique.mockResolvedValueOnce(standardProject({ qrEvent: directLedger() }));
      const res = await send({ expected });
      expect([res.status, res.body.error]).toEqual([409, 'recipients_changed']);
    }
    db.project.findUnique.mockResolvedValueOnce(standardProject({ qrEvent: directLedger() }));
    const same = await send({ expected: seen([' CY@example.com ', 3], ['Ana@Example.COM', 3], ['ben@example.com', 3]) });
    expect([same.status, same.body.sent]).toEqual([200, 3]);
  });

  it('refuses a repeat send whose expected list is stale instead of answering sent: 0', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject({ qrEvent: directLedger() }));
    txWith().recipient.findMany.mockResolvedValue(threeGifts().map((r) => ({ ...r, claimPassId: 'pass-' + r.id, status: 'ISSUED' })));
    const res = await send({ expected: seen(['ana@example.com', 3], ['ben@example.com', 3], ['dee@example.com', 3]) });
    expect([res.status, res.body.error]).toEqual([409, 'recipients_changed']);
    expect(res.body.recipients.map((r: { sent: boolean }) => r.sent)).toEqual([true, true, true]);
  });

  it('answers 400 when expected is missing or malformed, before reading the project', async () => {
    for (const body of [{}, { expected: 'ana@example.com' }, { expected: [{ email: 'ana@example.com', amountAtomic: '3.5' }] }, { expected: [{ amountAtomic: '30000000' }] }]) {
      const res = await owner.post('/api/qr/projects/proj-1/standard/send', body);
      expect([res.status, res.body.error]).toEqual([400, 'validation_failed']);
    }
    expect(db.project.findUnique).not.toHaveBeenCalled();
  });

  it('sends nothing new the second time', async () => {
    db.project.findUnique.mockResolvedValueOnce(standardProject({ qrEvent: directLedger() }));
    txWith().recipient.findMany.mockResolvedValue(threeGifts().map((r) => ({ ...r, claimPassId: 'pass-' + r.id, status: 'ISSUED' })));
    const res = await send();
    expect([res.status, res.body.sent]).toEqual([200, 0]);
    expect(state.tx.claimPass.create).not.toHaveBeenCalled();
  });
});

describe('QR-only routes refuse a DIRECT ledger', () => {
  it('refuses code generation', async () => {
    db.qrEvent.findUniqueOrThrow.mockResolvedValueOnce({ ...directLedger(), project: { id: 'proj-1' } });
    db.project.findUnique.mockResolvedValueOnce({ ownerWallet: OWNER });
    const res = await owner.post('/api/qr/events/ledger-1/codes', { count: 1 });
    expect([res.status, res.body.error]).toEqual([400, 'not_qr_event']);
  });

  it('refuses a QR claim', async () => {
    txWith().qrCode = {
      findUnique: vi.fn().mockResolvedValue({ id: 'c1', status: 'ACTIVE', qrEvent: { ...directLedger(), project: standardProject({ status: 'ACTIVE' }) } }),
    };
    const res = await request(app).post('/api/qr/claim').send({ code: 'ABCD1234', wallet: OWNER });
    expect([res.status, res.body.error]).toEqual([400, 'not_qr_event']);
  });

  it('refuses Save My Spot', async () => {
    txWith().qrCode = {
      findUnique: vi.fn().mockResolvedValue({
        id: 'c1',
        status: 'ACTIVE',
        qrEvent: { ...directLedger({ projectId: 'cjld2cjxh0000qzrmn831i7rn' }), project: standardProject() },
      }),
    };
    const direct = await request(app)
      .post('/api/qr/passes/issue')
      .send({ projectId: 'cjld2cjxh0000qzrmn831i7rn', email: 'a@x.co', code: 'ABCD1234' });
    expect([direct.status, direct.body.error]).toEqual([400, 'not_qr_event']);
  });

  it('refuses to turn a STANDARD project into a QR event', async () => {
    db.project.findUnique.mockResolvedValueOnce({ ownerWallet: OWNER });
    (db.project as any).findUniqueOrThrow = vi.fn().mockResolvedValue(standardProject({ qrEvent: { eventType: 'DIRECT' } }));
    const res = await owner.post('/api/qr/events', {
      projectId: 'cjld2cjxh0000qzrmn831i7rn',
      startAt: new Date().toISOString(),
      endAt: new Date(Date.now() + 3_600_000).toISOString(),
      eventType: 'POOL',
      poolSize: 1,
      amount: '3',
    });
    expect([res.status, res.body.error]).toEqual([400, 'not_qr_event']);
  });

  it('redeeming a 2 XLM gift from a 9 XLM project pays exactly 2 XLM and opens the recipient', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data: {} }));
    const tx = txWith();
    tx.$queryRaw.mockResolvedValue([lockedRow({
      startAt: new Date(Date.now() - 60_000), endAt: new Date(Date.now() - 30_000), graceMinutes: 0,
      redemptionEndsAt: new Date(Date.now() + 3_600_000), redemptionMode: 'DURING_EVENT_AND_AFTER',
    })]);
    tx.claimPassToken = { findUnique: vi.fn().mockResolvedValue(null), update: vi.fn() };
    tx.claimPass.findUnique = vi.fn().mockResolvedValue({
      id: 'pass-2',
      status: 'ISSUED',
      reservedAmount: { toString: () => '2', toFixed: () => '2.0000000' },
      expiresAt: new Date(Date.now() + 3_600_000),
      qrCodeId: null,
      project: {
        id: 'proj-1',
        assetCode: 'XLM',
        qrEvent: directLedger({
          startAt: new Date(Date.now() - 60_000),
          endAt: new Date(Date.now() - 30_000),
          graceMinutes: 0,
          redemptionEndsAt: new Date(Date.now() + 3_600_000),
          redemptionMode: 'DURING_EVENT_AND_AFTER',
        }),
      },
    });
    tx.claimPass.updateMany = vi.fn().mockResolvedValue({ count: 1 });
    tx.claimPass.aggregate = vi.fn().mockResolvedValue({ _sum: { reservedAmount: { toFixed: () => '7.0000000' } } });
    tx.recipient.findUnique = vi.fn().mockResolvedValue({ id: 'rcp-2' });

    const res = await request(app).post('/api/qr/passes/raw-token/redeem').send({ wallet: OWNER });

    expect([res.status, res.body.amount]).toEqual([200, '2']);
    const { payload } = tx.outbox.create.mock.calls[0][0].data;
    expect(payload).toMatchObject({ amount: '2', amountAtomic: '20000000', sponsorType: 'GIFT', recipientId: 'rcp-2' });
    expect(tx.qrEvent.update).toHaveBeenCalledWith({
      where: { id: 'ledger-1' },
      data: { redeemed: { increment: 1 }, spentAtomic: { increment: XLM(2) } },
    });
    expect(tx.recipient.update).toHaveBeenCalledWith({ where: { id: 'rcp-2' }, data: { status: 'OPENED' } });
  });
});

describe('POST /projects/:id/end', () => {
  it('ends a QR event once and refuses a standard project', async () => {
    db.project.findUnique.mockResolvedValue(standardProject({ kind: 'QR_EVENT', status: 'ACTIVE' }));
    db.project.update.mockResolvedValue(standardProject({ kind: 'QR_EVENT', status: 'ENDED' }));
    const ended = await owner.post('/api/qr/projects/proj-1/end');
    expect([ended.status, ended.body.project.status]).toEqual([200, 'ENDED']);

    db.project.update.mockClear();
    db.project.findUnique.mockResolvedValue(standardProject({ kind: 'QR_EVENT', status: 'ENDED' }));
    expect((await owner.post('/api/qr/projects/proj-1/end')).status).toBe(200);
    expect(db.project.update).not.toHaveBeenCalled();

    db.project.findUnique.mockResolvedValue(standardProject());
    const standard = await owner.post('/api/qr/projects/proj-1/end');
    expect([standard.status, standard.body.error]).toEqual([400, 'not_qr_event']);
  });
});

describe('POST /projects/:id/refund', () => {
  const refund = (token = 'owner-token') => as(token).post('/api/qr/projects/proj-1/refund');
  const horizon = (status: number) =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data: {} }, { status }));

  it('refuses a live QR event and a project with no ledger', async () => {
    db.project.findUnique.mockResolvedValue(standardProject({ kind: 'QR_EVENT', status: 'ACTIVE', qrEvent: directLedger({ eventType: 'POOL' }) }));
    expect((await refund()).body.error).toBe('project_still_active');
    db.project.findUnique.mockResolvedValue(standardProject());
    const none = await refund();
    expect([none.status, none.body.error]).toEqual([409, 'nothing_to_refund']);
  });

  it('needs an owner wallet that exists on the ledger, and Horizon to say so', async () => {
    db.project.findUnique.mockResolvedValue(standardProject({ ownerWallet: null, qrEvent: directLedger() }));
    expect((await refund('admin-token')).body.error).toBe('owner_wallet_missing');

    db.project.findUnique.mockResolvedValue(standardProject({ qrEvent: directLedger() }));
    const fetchSpy = horizon(404);
    const missing = await refund();
    expect([missing.status, missing.body.error]).toEqual([400, 'owner_account_missing']);
    fetchSpy.mockImplementation(async () => Response.json({}, { status: 429 })); // the public rate limit
    const unknown = await refund();
    expect([unknown.status, unknown.body.error]).toEqual([503, 'horizon_unavailable']);
  });

  it('refuses an owner wallet that wants a memo with every payment, before anything is set aside', async () => {
    db.project.findUnique.mockResolvedValue(standardProject({ status: 'ACTIVE', qrEvent: directLedger() }));
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ data: { 'config.memo_required': 'MQ==' } }));
    const tx = txWith();
    const refused = await refund();
    expect([refused.status, refused.body.error]).toEqual([400, 'owner_wallet_requires_memo']);
    expect(tx.outbox.create).not.toHaveBeenCalled();
  });

  it('refunds available plus excess once, counting it as refunded in the same transaction', async () => {
    db.project.findUnique.mockResolvedValue(standardProject({ status: 'ACTIVE', qrEvent: directLedger() }));
    horizon(200);
    // 10 XLM deposited for 9 XLM of gifts; 6 XLM paid out and the last 3 XLM gift expired.
    const tx = txWith();
    tx.$queryRaw.mockResolvedValue([lockedRow({ fundedAtomic: XLM(10), spentAtomic: XLM(6) })]);

    const res = await refund();

    expect(res.status).toBe(200);
    expect([res.body.refundAtomic, res.body.payout.kind, res.body.payout.destination]).toEqual(['40000000', 'REFUND', OWNER]);
    expect(tx.qrEvent.update).toHaveBeenCalledWith({ where: { id: 'ledger-1' }, data: { refundedAtomic: { increment: XLM(4) } } });
    expect(tx.outbox.create.mock.calls[0][0].data.dedupeKey).toMatch(/^refund:ledger-1:/);

    txWith().$queryRaw.mockResolvedValue([lockedRow({ fundedAtomic: XLM(10), spentAtomic: XLM(6), refundedAtomic: XLM(4) })]);
    const again = await refund();
    expect([again.status, again.body.error]).toEqual([409, 'nothing_to_refund']);
  });

  it('a confirmed refund flips its payout but adds nothing to paid', async () => {
    const confirmTx = {
      outbox: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
      qrEvent: { update: vi.fn(), findUnique: vi.fn() },
      qrCode: { update: vi.fn() },
      claimPass: { update: vi.fn() },
    };
    const client = { $transaction: (fn: any) => fn(confirmTx) } as any;
    const job = {
      id: 'job-r',
      payload: { recipient: OWNER, amount: '3', amountAtomic: '30000000', assetCode: 'XLM', claimId: 'ledger-1', projectId: 'proj-1', sponsorType: 'REFUND' },
      txXdr: 'x',
      txHash: 'h',
      confirmedAt: null,
      failedAt: null,
    };
    expect(await confirmPayout(client, job, 'h')).toBe(true);
    expect(confirmTx.qrEvent.update).not.toHaveBeenCalled();
    expect(confirmTx.claimPass.update).not.toHaveBeenCalled();
  });
});

describe('R2 competing Standard writers', () => {
  it.each([
    ['stale first preparation cannot turn an existing gift obligation into refundable excess', 'STANDARD', 'DIRECT'],
    ['standard preparation cannot overwrite a QR event issued after its initial read', 'QR_EVENT', 'ASSIGNED'],
  ])('%s', async (_why, kind, eventType) => {
    db.project.findUnique.mockResolvedValueOnce(standardProject());
    const tx = txWith();
    const current = directLedger({ eventType, amountAtomic: XLM(5), fundedAtomic: XLM(5), spentAtomic: XLM(5) });
    tx.$queryRaw.mockImplementation(async (sql: TemplateStringsArray) =>
      sql.join(' ').includes('FROM "Project"') ? [standardProject({ kind })] : [current]);
    tx.qrEvent.findUnique.mockResolvedValue(current);
    tx.recipient.findMany.mockResolvedValue([recipient('r1', 'ana@example.invalid', '3')]);
    tx.qrEvent.upsert.mockImplementation(async ({ update }: any) => Object.assign(current, update));
    const result = await owner.post('/api/qr/projects/proj-1/standard/prepare');
    expect([result.status, result.body.error, current.eventType, current.amountAtomic])
      .toEqual([409, 'project_changed', eventType, XLM(5)]);
    expect(tx.qrEvent.update).not.toHaveBeenCalled();
    expect(tx.project.update).not.toHaveBeenCalled();
  });

  it.each(['kind', 'event type', 'ended', 'replaced'])('stale send after change to %s cannot queue gifts or activate', async change => {
    db.project.findUnique.mockResolvedValueOnce(standardProject({ qrEvent: directLedger() }));
    const tx = txWith();
    const current = standardProject({ kind: change === 'kind' ? 'QR_EVENT' : 'STANDARD', status: change === 'ended' ? 'ENDED' : 'DRAFT' });
    tx.$queryRaw.mockImplementation(async (sql: TemplateStringsArray) => sql.join(' ').includes('FROM "Project"')
      ? [current] : [lockedRow({ id: change === 'replaced' ? 'different' : 'ledger-1', eventType: change === 'event type' ? 'POOL' : 'DIRECT' })]);
    const result = await owner.post('/api/qr/projects/proj-1/standard/send', { expected: SEEN_THREE });
    expect([result.status, result.body.error]).toEqual([409, 'project_changed']);
    expect(tx.claimPass.create).not.toHaveBeenCalled();
    expect(tx.project.update).not.toHaveBeenCalled();
    expect(tx.outbox.create).not.toHaveBeenCalled();
  });
});
