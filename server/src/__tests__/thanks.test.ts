import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { prisma } from '../db/client.js';
import { privateResponse } from '../middlewares/privateResponse.js';
import { errorMiddleware } from '../middleware/error.js';
import { mintSession } from '../lib/jwt.js';
import notificationRoutes, { olderNotificationRoutes } from '../routes/notifications.js';
import thanksRoutes from '../routes/thanks.js';
import type { Presentation } from '../shared/presentation.js';
import { matches, type MemoryDb } from './helpers/memory-db.js';

const queries = vi.hoisted(() => {
  vi.stubEnv('ADMIN_WALLETS', 'G_ADMIN');
  return { pass: vi.fn(), job: vi.fn(), create: vi.fn(), winner: vi.fn(), detail: vi.fn() };
});

vi.mock('../db/client.js', async () => {
  const { createMemoryDb } = await import('./helpers/memory-db.js');
  const db = createMemoryDb();
  return {
    prisma: {
      ...db,
      claimPass: { findUnique: queries.pass },
      outbox: { findUnique: queries.job },
      notification: { ...db.notification, create: queries.create },
      giftThankYou: { findFirst: queries.detail, findUniqueOrThrow: queries.winner },
      eventThankYou: { findFirst: async () => null }, // none here: event-thanks.db.test.ts has them
    },
  };
});

const db = prisma as unknown as MemoryDb;
const app = express().use(express.json()).use('/api/thanks', thanksRoutes).use('/api/notifications', notificationRoutes, olderNotificationRoutes);
const randomHex = () => randomBytes(32).toString('hex');
const digest = (raw: string) => createHash('sha256').update(raw).digest('hex');
const session = (wallet: string) => ({ Authorization: 'Bearer ' + mintSession(wallet) });
const author = (key: string) => ({ Authorization: 'GiftReply ' + key });
const owner = Keypair.random().publicKey();
const other = Keypair.random().publicKey();
const text = 'You made my day 💙';
const presentation: Presentation = {
  version: 1, assetVersion: 2, wrap: 'card', skin: 'signature', reveal: 'unfold', celebration: 'confetti',
};
const path = '/api/thanks/gifts/j1';
const send = (body: object = { text }, key = first.key) => request(app).post(path).set(author(key)).send(body);
const status = (key = first.key) => request(app).get(path).set(author(key));
const open = (id: string) => request(app).post('/api/thanks/notifications/' + id + '/open');
const bell = (wallet: string) => request(app).get('/api/notifications').set(session(wallet));

function gift(n: number, ownerWallet: string) {
  const raw = randomHex();
  const key = randomHex();
  const recipient = { id: 'r' + n, projectId: 'p' + n, name: 'Sam', status: 'OPENED', channel: 'EMAIL', email: 'sam@example.test', amount: 5 };
  const metadata: { senderName: string; presentation?: Presentation; skinId?: string } = { senderName: 'Dana', presentation };
  const event = {
    id: 'e' + n, eventType: 'DIRECT', metadata,
    amountAtomic: 50000000n, fundedAtomic: 50000000n, paidAtomic: 50000000n, refundedAtomic: 0n,
  };
  const pass = {
    id: 'c' + n, tokenHash: digest(raw), replyKeyHash: digest(key) as string | null, projectId: recipient.projectId, status: 'REDEEMED',
    redeemedAt: new Date(Date.now() - 60000), expiresAt: new Date(Date.now() + 60000),
    walletAddress: Keypair.random().publicKey(), claimTxHash: randomHex(), qrCodeId: null as string | null,
    email: 'sam@example.test', reservedAmount: 5, recipient, tokens: [] as { tokenHash: string; usedAt: Date | null }[],
    project: { ownerWallet: ownerWallet as string | null, kind: 'STANDARD', assetCode: 'XLM', _count: { recipients: 1 }, qrEvent: event },
  };
  const job = {
    id: 'j' + n, type: 'QR_PAYOUT', dedupeKey: 'qr_payout:' + pass.id, txHash: pass.claimTxHash,
    confirmedAt: new Date() as Date | null, failedAt: null as Date | null,
    payload: {
      sponsorType: 'GIFT', claimId: pass.id, projectId: pass.projectId, eventId: event.id,
      recipient: pass.walletAddress, recipientId: recipient.id, amount: '5', amountAtomic: event.amountAtomic.toString(),
    },
  };
  return { raw, key, pass, event, job };
}

let first: ReturnType<typeof gift>;
let second: ReturnType<typeof gift>;
const replies = new Map<string, { notificationId: string; reply: { text: string; createdAt: Date } }>();

vi.stubEnv('JWT_SECRET', randomHex());
afterAll(() => { vi.unstubAllEnvs(); });

beforeEach(() => {
  vi.resetAllMocks();
  db.reset();
  replies.clear();
  first = gift(1, owner);
  second = gift(2, other);
  const gifts = [first, second];

  queries.pass.mockImplementation(({ where }) => {
    const pass = gifts.map(g => g.pass).find(p => matches(p, where));
    return pass ? { ...pass, recipient: { ...pass.recipient, amount: new Prisma.Decimal(pass.recipient.amount) }, reservedAmount: new Prisma.Decimal(pass.reservedAmount), thankYou: replies.get(pass.id)?.reply ?? null } : null;
  });
  queries.job.mockImplementation(({ where }) => gifts.find((g) => matches(g.job, where))?.job ?? null);

  // Emulate the nested write and the unique key on claimPassId. A collision commits neither row.
  queries.create.mockImplementation(({ data }) => {
    const { thankYou, ...summary } = data;
    const { claimPassId, text } = thankYou.create;
    if (replies.has(claimPassId)) throw Object.assign(new Error('duplicate'), { code: 'P2002' });
    const notice = db.notification.seed({ ...summary, thankYou: { claimPassId } });
    const reply = { text, createdAt: notice.createdAt };
    replies.set(claimPassId, { notificationId: notice.id, reply });
    return { thankYou: reply };
  });
  queries.winner.mockImplementation(({ where }) => replies.get(where.claimPassId)!.reply);
  queries.detail.mockImplementation(async ({ where }) => {
    const { notificationId, notification, claimPass } = where;
    const notice = await db.notification.findFirst({ where: { id: notificationId, ...notification } });
    const pass = gifts.find((g) => replies.get(g.pass.id)?.notificationId === notificationId)?.pass;
    if (!notice || !pass || !matches(pass.project, claimPass.project)) return null;
    return { ...replies.get(pass.id)!.reply, claimPass: { ...pass, reservedAmount: new Prisma.Decimal(pass.reservedAmount) } };
  });
});

describe('revision 2 reply authority', () => {
  const calls = (key: string, url = path, scheme = 'GiftReply') => {
    const header = { Authorization: scheme + ' ' + key };
    return Promise.all([request(app).get(url).set(header), request(app).post(url).set(header).send({ text })]);
  };
  it('refuses both calls with the exact email credential, including in the new scheme', async () => {
    const results = [...await calls(first.raw, path, 'ClaimPass'), ...await calls(first.raw)];
    expect(results.map(r => [r.status, r.body.error])).toEqual(Array(4).fill([401, 'invalid_credential']));
    expect(queries.create).not.toHaveBeenCalled();
  });

  it('only accepts the key on its own payout and never in the body or an unrelated header', async () => {
    const wrong = [...await calls(second.key), ...await calls(first.key, '/api/thanks/gifts/j2'),
      await request(app).post(path).send({ text, replyKey: first.key }),
      await request(app).get(path).set('X-Reply-Key', first.key)];
    expect(wrong.map(r => r.status)).toEqual(Array(wrong.length).fill(401));
    expect(queries.create).not.toHaveBeenCalled();
    expect((await calls(first.key)).map(r => r.status)).toEqual([200, 200]);
  });

  it('keeps every recipient response free of saved text, keys and digests across retries', async () => {
    const results = [...await calls(first.key), ...await calls(first.key),
      await request(app).post(path).set('Authorization', 'GiftReply ' + first.key).send({ text: 'new draft' })];
    expect(results.map(r => r.status)).toEqual(Array(5).fill(200));
    const saved = replies.get(first.pass.id)!.reply;
    expect(saved.text).toBe(text);
    for (const [index, r] of results.entries()) {
      expect(r.headers['cache-control']).toBe('private, no-store');
      expect(r.body).toEqual({
        senderName: 'Dana', reply: index ? { createdAt: saved.createdAt.toISOString() } : null,
        ...([1, 3, 4].includes(index) ? { created: index === 1 } : {}),
      });
    }
    const [notice] = db.notification.rows();
    for (const r of [await bell(owner), await open(notice.id).set(session(owner))]) {
      expect(r.text.includes(first.key) || r.text.includes(digest(first.key))).toBe(false);
    }
  });

  it('never echoes submitted text through the email link before or after a saved reply', async () => {
    const submitted = await calls(first.raw, path, 'ClaimPass');
    await calls(first.key);
    const reopened = await calls(first.raw, path, 'ClaimPass');
    expect([...submitted, ...reopened].some(r => r.text.includes(text))).toBe(false);
    expect(replies.size).toBe(1);
  });

  it('keeps a broken JSON draft out of parser errors and shared caches', async () => {
    const api = express().use('/api/thanks', privateResponse).use(express.json()).use('/api/thanks', thanksRoutes).use(errorMiddleware);
    const failed = await request(api).post(path).set('Content-Type', 'application/json')
      .set('Authorization', 'GiftReply ' + first.key).send('{"text":brokenDraft}');
    expect([failed.status, failed.text.includes('brokenDraft'), failed.headers['cache-control'], failed.body.error])
      .toEqual([400, false, 'private, no-store', 'invalid_note']);
    expect(queries.create).not.toHaveBeenCalled();
  });

  it('offers nothing for a historical redemption with no key', async () => {
    first.pass.replyKeyHash = null;
    for (const r of [...await calls(first.key), ...await calls(first.raw, path, 'ClaimPass')]) {
      expect([r.status, r.body.error, r.headers['cache-control']]).toEqual([401, 'invalid_credential', 'private, no-store']);
    }
  });
});

describe('one private thank-you per paid personal gift', () => {
  it('looks up an eligible gift without writing anything, so skipping has no effect', async () => {
    const res = await status();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ senderName: 'Dana', reply: null });
    expect(res.headers['cache-control']).toContain('no-store');
    expect(queries.create).not.toHaveBeenCalled();
    expect(db.notification.rows()).toHaveLength(0);
  });

  it('saves trimmed text and makes just one generic notification for the owner', async () => {
    const res = await send({ text: ' ' + text + '  ' });
    expect(res.status).toBe(200);
    const [notice] = db.notification.rows();
    expect(res.body).toEqual({ senderName: 'Dana', reply: { createdAt: notice.createdAt.toISOString() }, created: true });
    expect(replies.get(first.pass.id)?.reply.text).toBe(text);
    expect(notice.walletAddress).toBe(owner);
    expect(notice.metadata).toBeUndefined();
    const expected = {
      id: notice.id, type: 'thank_you', title: 'Thank-you', message: 'You received a thank-you',
      timestamp: notice.createdAt.getTime(), read: false,
    };
    for (const url of ['/api/notifications', '/api/notifications/' + owner]) {
      const list = await request(app).get(url).set(session(owner));
      expect(list.body.data).toEqual({ totalUnread: 1, pendingEnvelopes: 0, recentNotifications: [expected] });
    }
  });

  it('counts Unicode code points and accepts exactly 240', async () => {
    const long = '💙'.repeat(240);
    expect((await send({ text: long + 'a' })).status).toBe(400);
    const sent = await send({ text: long });
    expect(sent.body.reply).toEqual({ createdAt: expect.any(String) });
    expect(replies.get(first.pass.id)?.reply.text).toBe(long);
  });

  it('refuses blank, malformed and extra fields including client-selected names or addressees', async () => {
    for (const body of [
      {}, { text: null }, { text: 3 }, { text: '' }, { text: ' \n\t ' }, { text: 'x\0y' }, { text: '\ud800' },
      { text, walletAddress: other }, { text, senderName: 'Forged' }, { text, recipientLabel: 'Forged' },
    ]) {
      const res = await send(body);
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'invalid_note' });
    }
    expect(queries.create).not.toHaveBeenCalled();
  });

  it('recovers after a lost response, even past the deadline, without edits or a second notification', async () => {
    await send();
    const recovered = await status();
    expect(recovered.body.reply).toEqual({ createdAt: expect.any(String) });
    first.pass.expiresAt = new Date(Date.now() - 1000);
    expect((await send()).body).toEqual({ ...recovered.body, created: false });
    expect((await send({ text: 'That was so thoughtful' })).body).toEqual({ ...recovered.body, created: false });
    expect((await status()).body).toEqual(recovered.body);
    expect(replies.size).toBe(1);
    expect(replies.get(first.pass.id)?.reply.text).toBe(text);
    expect(db.notification.rows()).toHaveLength(1);
    expect(queries.create).toHaveBeenCalledOnce();
  });

  it('identifies the writer and returns the same timestamp when two sends both observe an empty slot', async () => {
    queries.pass.mockReturnValue({ ...first.pass, thankYou: null });
    const [a, b] = await Promise.all([send(), send({ text: 'Thanks' })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body.reply).toEqual(b.body.reply);
    const saved = replies.get(first.pass.id)!.reply;
    expect(a.body.reply).toEqual({ createdAt: saved.createdAt.toISOString() });
    expect([text, 'Thanks']).toContain(saved.text);
    expect([a.body.created, b.body.created]).toEqual([saved.text === text, saved.text === 'Thanks']);
    expect(queries.winner).toHaveBeenCalledOnce();
    expect(replies.size).toBe(1);
    expect(db.notification.rows()).toHaveLength(1);
  });

  it('leaves the gift, receipt and bell untouched on save failure and permits retry', async () => {
    const before = structuredClone(first);
    queries.create.mockRejectedValueOnce(new Error('private storage failure'));
    const failed = await send();
    expect(failed.status).toBe(500);
    expect(failed.body).toEqual({ error: 'thanks_unavailable' });
    expect(first).toEqual(before);
    expect((await status()).body.reply).toBeNull();
    expect(replies.size).toBe(0);
    expect(db.notification.rows()).toHaveLength(0);
    expect((await send()).status).toBe(200);
    expect(first).toEqual(before);
  });
});

describe('gift authority and confirmation', () => {
  it('rejects missing, malformed, incorrect and cross-gift credentials, including the receipt hash', async () => {
    const attempts = [
      request(app).get(path),
      request(app).post(path).send({ text }),
      request(app).post(path).set(session(first.pass.walletAddress)).send({ text }),
    ];
    for (const raw of [first.pass.walletAddress, first.job.txHash, randomHex(), second.raw, second.key, first.raw]) {
      attempts.push(status(raw), send({ text }, raw));
    }
    for (const res of await Promise.all(attempts)) {
      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'invalid_credential' });
    }
    expect(queries.create).not.toHaveBeenCalled();
  });

  it('requires the reply key when the reminder was never used', async () => {
    const reminder = randomHex();
    first.pass.tokens.push({ tokenHash: digest(reminder), usedAt: null });
    expect((await send({ text }, reminder)).status).toBe(401);
    expect((await send({ text }, first.raw)).status).toBe(401);
    expect((await send()).status).toBe(200);
    expect((await status(reminder)).status).toBe(401);
  });

  it('requires the reply key even when a reminder directed the payout', async () => {
    const reminder = randomHex();
    first.pass.tokens.push({ tokenHash: digest(reminder), usedAt: first.pass.redeemedAt });
    for (const raw of [first.raw, reminder]) {
      expect((await send({ text }, raw)).status).toBe(401);
      expect((await request(app).post(path).set('Authorization', 'ClaimPass ' + raw).send({ text })).status).toBe(401);
    }
    const sent = await send().expect(200);
    expect(sent.body).toEqual({ ...(await status()).body, created: true });
    expect((await status(first.raw)).status).toBe(401);
    expect((await status(reminder)).status).toBe(401);
    expect((await request(app).get(path).set('Authorization', 'ClaimPass ' + reminder)).status).toBe(401);
    first.pass.tokens[0].usedAt = new Date(first.pass.redeemedAt.getTime() + 1);
    expect((await status(reminder)).status).toBe(401);
  });

  const refusals: [string, (g: ReturnType<typeof gift>) => void][] = [
    ['unclaimed', ({ pass }) => { pass.status = 'ISSUED'; }],
    ['unpaid', ({ event }) => { event.paidAtomic = 0n; }],
    ['missing payout', ({ job }) => { job.dedupeKey = 'unrelated'; }],
    ['queued', ({ job }) => { job.txHash = ''; job.confirmedAt = null; }],
    ['submitted with a hash', ({ job }) => { job.confirmedAt = null; }],
    ['failed', ({ job }) => { job.confirmedAt = null; job.failedAt = new Date(); }],
    ['inconsistent failure and confirmation', ({ job }) => { job.failedAt = new Date(); }],
    ['expired', ({ pass }) => { pass.status = 'EXPIRED'; }],
    ['past the deadline', ({ pass }) => { pass.expiresAt = new Date(Date.now() - 1000); }],
    ['canceled recipient', ({ pass }) => { pass.recipient.status = 'CANCELED'; }],
    ['refunded gift', ({ event }) => { event.refundedAtomic = event.fundedAtomic; }],
    ['refund job', ({ job }) => { job.payload.sponsorType = 'REFUND'; }],
    ['wrong pass', ({ job }) => { job.payload.claimId = second.pass.id; }],
    ['wrong destination', ({ job }) => { job.payload.recipient = other; }],
    ['wrong recipient', ({ job }) => { job.payload.recipientId = second.pass.recipient.id; }],
    ['wrong amount', ({ job }) => { job.payload.amountAtomic = '1'; }],
    ['wrong receipt', ({ job }) => { job.txHash = randomHex(); }],
    ['QR ticket', ({ pass }) => { pass.qrCodeId = 'qr'; }],
    ['non-direct event', ({ event }) => { event.eventType = 'POOL'; }],
    ['non-standard project', ({ pass }) => { pass.project.kind = 'QR_EVENT'; }],
    ['multi-recipient project', ({ pass }) => { pass.project._count.recipients = 2; }],
    ['missing sender', ({ pass }) => { pass.project.ownerWallet = null; }],
  ];
  it.each(refusals)('refuses a gift that is %s', async (_state, change) => {
    change(first);
    for (const res of [await status(), await send()]) {
      expect(res.status).toBe(409);
      expect(res.body).toEqual({ error: 'gift_unavailable' });
    }
    expect(queries.create).not.toHaveBeenCalled();
    expect(db.notification.rows()).toHaveLength(0);
  });

  it('distinguishes a refund of excess funding from a refunded gift', async () => {
    first.event.fundedAtomic += 1n;
    first.event.refundedAtomic = 1n;
    expect((await send()).status).toBe(200);
  });
});

describe('private sender detail', () => {
  it('withholds the note and gift from a public address, claim credential, wrong session or admin', async () => {
    await send();
    const [notice] = db.notification.rows();
    for (const url of ['/api/notifications', '/api/notifications/' + owner]) {
      expect((await request(app).get(url)).status).toBe(401);
    }
    expect((await request(app).get('/api/notifications/' + owner).set(session(other))).status).toBe(403);
    expect((await bell(other)).body.data.recentNotifications).toEqual([]);
    const anonymous = await open(notice.id).send({ walletAddress: owner });
    expect(anonymous.status).toBe(401);
    expect(anonymous.body).toEqual({ error: 'missing_token' });
    const claimant = await open(notice.id).set('Authorization', 'ClaimPass ' + first.raw);
    await open(notice.id).set(author(first.key)).expect(401);
    expect([claimant.status, claimant.body]).toEqual([401, { error: 'missing_token' }]);
    const invalid = await open(notice.id).set('Authorization', 'Bearer ' + randomHex());
    expect([invalid.status, invalid.body]).toEqual([401, { error: 'invalid_token' }]);
    for (const wallet of [other, first.pass.walletAddress, 'G_ADMIN']) {
      const res = await open(notice.id).set(session(wallet)).send({ walletAddress: owner });
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'not_found' });
    }
    expect(notice.read).toBe(false);
    expect(notice.readAt).toBeNull();
  });

  it('requires both the notice wallet and the project owner to match', async () => {
    await send();
    const [notice] = db.notification.rows();
    first.pass.project.ownerWallet = other;
    for (const wallet of [owner, other]) {
      const res = await open(notice.id).set(session(wallet));
      expect([res.status, res.body]).toEqual([404, { error: 'not_found' }]);
    }
    expect(notice.read).toBe(false);
  });

  it('opens as plain text and persists the first read across refreshes and reopens', async () => {
    const literal = '<b>Thanks & cheers</b>';
    const sent = await send({ text: literal });
    const [notice] = db.notification.rows();
    const res = await open(notice.id).set(session(owner)).send({});
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body).toEqual({
      text: literal, recipientLabel: 'Sam', createdAt: sent.body.reply.createdAt, read: true,
      gift: { projectId: first.pass.projectId, amount: '5', assetCode: 'XLM', presentation },
    });
    const readAt = notice.readAt;
    expect(readAt).toBeInstanceOf(Date);
    const refreshed = await bell(owner);
    expect(refreshed.body.data.totalUnread).toBe(0);
    expect(refreshed.body.data.recentNotifications[0].read).toBe(true);
    expect(refreshed.body.data.recentNotifications[0]).not.toHaveProperty('gift');
    expect((await open(notice.id).set(session(owner))).body).toEqual(res.body);
    expect(notice.readAt).toBe(readAt);
    expect((await send()).body).toEqual({ ...sent.body, created: false });
    expect((await bell(owner)).body.data.totalUnread).toBe(0);
  });

  it('returns the pass amount, project asset and receipt fallback for a legacy gift only on owner open', async () => {
    first.event.metadata = { senderName: 'Dana', skinId: 'coral' };
    first.pass.reservedAmount = 5.125;
    first.pass.project.assetCode = 'USDC';
    first.event.amountAtomic = first.event.fundedAtomic = first.event.paidAtomic = 51250000n;
    first.job.payload.amountAtomic = '51250000';
    first.job.payload.amount = '5.125';
    first.pass.recipient.amount = 5.125;
    const sent = await send();
    expect(sent.status).toBe(200);
    expect(sent.body).not.toHaveProperty('gift');
    expect(sent.body).toEqual({ ...(await status()).body, created: true });
    const [notice] = db.notification.rows();
    const detail = await open(notice.id).set(session(owner));
    expect(detail.status).toBe(200);
    expect(detail.body.gift).toEqual({
      projectId: first.pass.projectId, amount: '5.125', assetCode: 'USDC',
      presentation: { version: 1, assetVersion: 1, skin: 'coral', reveal: 'instant', celebration: 'none' },
    });
  });

  it('uses the stored email when a gift has no recipient name and works after mark-all-read', async () => {
    first.pass.recipient.name = '';
    first.event.metadata = { senderName: '' };
    expect((await send()).body.senderName).toBeNull();
    const [notice] = db.notification.rows();
    await request(app).post('/api/notifications/mark-all-read').set(session(owner)).expect(200);
    expect(notice.read).toBe(true);
    const detail = await open(notice.id).set(session(owner));
    expect(detail.body.recipientLabel).toBe(first.pass.email);
    expect(detail.body.gift.presentation).toEqual({
      version: 1, assetVersion: 1, skin: 'silver', reveal: 'instant', celebration: 'none',
    });
  });
});

describe('reply and bell probes', () => {
  it('rejects altered scheme, padding, separators, case and an oversized value before lookup', async () => {
    const raw = first.key;
    for (const value of [
      'giftreply ' + raw, 'GIFTREPLY ' + raw, 'GiftReply  ' + raw, 'GiftReply\t' + raw,
      'GiftReply ' + raw.slice(0, 20) + ' ' + raw.slice(20), 'GiftReply A' + raw.slice(1),
      'GiftReply ' + raw.repeat(128),
    ]) {
      const res = await request(app).post(path).set('authorization', value).send({ text });
      expect([res.status, res.body.error]).toEqual([401, 'invalid_credential']);
    }
    expect(queries.pass).not.toHaveBeenCalled();
    expect((await request(app).get(path).set('AUTHORIZATION', 'GiftReply ' + raw)).status).toBe(200);
  });

  it('retries after confirmation commits between the two reads, without writing early', async () => {
    queries.pass.mockReturnValueOnce({
      ...first.pass, claimTxHash: null, thankYou: null,
      project: { ...first.pass.project, qrEvent: { ...first.event, paidAtomic: 0n } },
    });
    expect((await send()).status).toBe(409);
    expect(queries.job).toHaveBeenCalledOnce();
    expect(queries.create).not.toHaveBeenCalled();
    expect((await send()).status).toBe(200);
    expect((await status()).body.reply).toEqual({ createdAt: expect.any(String) });
    expect(replies.get(first.pass.id)?.reply.text).toBe(text);
    expect(db.notification.rows()).toHaveLength(1);
  });

  it('keeps the original XLM gift amount after USDC delivery and a refund of excess', async () => {
    Object.assign(first.job.payload, {
      requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '12500000', assetCode: 'XLM',
    });
    first.event.fundedAtomic *= 2n;
    first.event.refundedAtomic = first.event.amountAtomic;
    expect((await send()).status).toBe(200);
    const [notice] = db.notification.rows();
    expect((await open(notice.id).set(session(owner))).body.gift).toMatchObject({ assetCode: 'XLM', amount: '5' });
    first.event.refundedAtomic++;
    expect((await status()).status).toBe(409);
    expect((await open(notice.id).set(session(owner))).status).toBe(200);
  });

  it('distinguishes recipient recovery from private open after later changes to gift history', async () => {
    await send().expect(200);
    const [notice] = db.notification.rows();
    first.pass.project._count.recipients += 2;
    expect((await status()).status).toBe(409);
    first.pass.project._count.recipients = 1;
    queries.job.mockResolvedValueOnce(null); // a missing or archived payout
    expect((await status()).status).toBe(409);
    expect((await open(notice.id).set(session(owner))).body.text).toBe(text);
    expect((await status()).status).toBe(200);
  });

  it('allows the sixth item to be opened after mark-all and a wallet switch', async () => {
    for (let n = 5; n > 0; n--) {
      db.notification.seed({ type: 'SYSTEM', walletAddress: owner, createdAt: new Date(Date.now() + 1000 * n) });
    }
    await send().expect(200);
    const [notice] = db.notification.rows().slice(-1);
    db.notification.seed({ type: 'SYSTEM', walletAddress: other });
    const firstPage = (await bell(owner).query({ limit: 5 })).body.data;
    expect(firstPage.totalUnread).toBe(6);
    expect(firstPage.recentNotifications).toHaveLength(5);
    const next = (await bell(owner).query({ limit: 5, offset: 5 })).body.data;
    expect(next.recentNotifications.length).toBe(1);
    expect(next.recentNotifications[0].id === notice.id).toBe(true);
    const mark = () => request(app).post('/api/notifications/mark-all-read').set(session(owner)).send({ walletAddress: other });
    expect((await mark()).body.data.updatedCount).toBe(6);
    const readAt = notice.readAt;
    expect(readAt).toBeInstanceOf(Date);
    expect((await mark()).body.data.updatedCount).toBe(0);
    expect((await bell(owner)).body.data.totalUnread).toBe(0);
    expect((await bell(other)).body.data.totalUnread).toBe(1);
    expect((await open(notice.id).set(session(other))).status).toBe(404);
    expect((await open(notice.id).set(session(owner))).body.text).toBe(text);
    expect(notice.readAt).toBe(readAt);
  });

  it.each([1, 9])('T1 compares and displays a paid %i-stroop gift without exponents', async (stroops) => {
    const amount = stroops === 1 ? '0.0000001' : '0.0000009';
    first.pass.reservedAmount = Number(amount);
    first.event.amountAtomic = first.event.fundedAtomic = first.event.paidAtomic = BigInt(stroops);
    first.job.payload.amountAtomic = String(stroops);
    first.job.payload.amount = amount;
    first.pass.recipient.amount = Number(amount);
    await status().expect(200);
    await send().expect(200);
    const [notice] = db.notification.rows();
    const detail = await open(notice.id).set(session(owner)).expect(200);
    expect(detail.body.gift.amount).toBe(amount);
  });

  it('T1 refuses a pass amount different from the confirmed gift', async () => {
    first.pass.reservedAmount = 6;
    const result = await send();
    const [notice] = db.notification.rows();
    const shown = notice ? (await open(notice.id).set(session(owner))).body.gift?.amount : null;
    expect([result.status, shown, replies.size]).toEqual([409, null, 0]);
  });

  it.each([5.0000001, 4.9999999, 5.00000001])('T1 rejects a damaged amount of %s without rounding', async (amount) => {
    first.pass.reservedAmount = amount;
    for (const res of [await status(), await send()]) {
      expect([res.status, res.body.error]).toEqual([409, 'gift_unavailable']);
    }
    expect(queries.pass.mock.calls[0][0].select.reservedAmount).toBe(true);
    expect(queries.create).not.toHaveBeenCalled();
  });

  it('T1 withholds inconsistent owner detail without marking it read, and allows retry after repair', async () => {
    await send().expect(200);
    const [notice] = db.notification.rows();
    first.pass.reservedAmount = 6;
    const damaged = await open(notice.id).set(session(owner));
    expect([damaged.status, damaged.body.gift?.amount, damaged.body.error]).toEqual([404, undefined, 'not_found']);
    expect(notice.read).toBe(false);
    await status().expect(409);
    first.pass.reservedAmount = 5;
    first.event.paidAtomic--;
    await open(notice.id).set(session(owner)).expect(404);
    expect(notice.read).toBe(false);
    first.event.paidAtomic++;
    const repaired = await open(notice.id).set(session(owner)).expect(200);
    expect(repaired.body.gift.amount).toBe('5');
    expect(notice.read).toBe(true);
    expect(replies.size).toBe(1);
  });

  it('refuses the original unclaimed link just like a wrong credential when no payout exists', async () => {
    first.pass.status = 'ISSUED';
    first.pass.replyKeyHash = null;
    queries.job.mockResolvedValue(null);
    const email = { Authorization: 'ClaimPass ' + first.raw };
    for (const res of [await request(app).get(path).set(email), await request(app).post(path).set(email).send({ text }),
      await status(first.raw), await send({ text }, first.raw)]) {
      expect([res.status, res.body.error]).toEqual([401, 'invalid_credential']);
    }
    const wrong = await status(randomHex());
    expect([wrong.status, wrong.body.error]).toEqual([401, 'invalid_credential']);
    expect(queries.create).not.toHaveBeenCalled();
  });
});

it.each(['4.9999999', '5.00000001', '5e0', 'five', 5, undefined])(
  'R3 T1 rejects an invalid XLM payload decimal or disagreement with its atomic amount (%s)', async amount => {
    Object.assign(first.job.payload, { amount });
    expect([(await status()).status, (await send()).status, replies.size]).toEqual([409, 409, 0]);
  });

it.each(['delivery', 'recipient', 'email'])('R2 T1 rejects inconsistent %s evidence', async field => {
  if (field === 'delivery') Object.assign(first.job.payload, { deliveredAsset: 'XLM', deliveredAmountAtomic: '49999999' });
  if (field === 'recipient') first.pass.recipient.amount = 4.99999999;
  if (field === 'email') first.pass.recipient.email = '';
  expect([(await status()).status, (await send()).status, replies.size]).toEqual([409, 409, 0]);
});

it('R2 T1 compares equivalent fixed decimals in XLM even for USDC delivery', async () => {
  Object.assign(first.job.payload, {
    amount: '5.0000000', assetCode: 'XLM', requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '12500000',
  });
  await status().expect(200);
  first.job.payload.amount = '1.25';
  await send().expect(409);
});
