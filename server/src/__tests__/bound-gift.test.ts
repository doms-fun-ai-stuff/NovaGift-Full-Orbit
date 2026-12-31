import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Prisma } from '@prisma/client';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Bound gifts without a database: the setting, the locator, who counts as the recipient, the generic answer, the
// guards on the older routes, reminders, the email and the recipient input. The money and the races are in
// bound-gift.db.test.ts, on PostgreSQL.
const q = vi.hoisted(() => {
  process.env.JWT_SECRET = 'bound-gift-unit-test';
  const fn = () => vi.fn();
  return {
    claimPass: { findUnique: fn(), findFirst: fn(), findMany: fn(), updateMany: fn(), create: fn(), update: fn(), aggregate: fn() },
    claimPassToken: { findUnique: fn(), create: fn(), updateMany: fn() },
    outbox: { findUnique: fn(), findFirst: fn(), findMany: fn(), create: fn() },
    qrEvent: { update: fn(), updateMany: fn() },
    giftThankYou: { findUniqueOrThrow: fn() },
    notificationCreate: fn(),
    lookup: fn(),
    mail: fn(),
    state: { distribution: null as string | null },
  };
});
vi.mock('../db/client.js', async () => {
  const { createMemoryDb } = await import('./helpers/memory-db.js');
  const memory = createMemoryDb();
  const prisma: Record<string, unknown> = {
    ...memory, claimPass: q.claimPass, claimPassToken: q.claimPassToken, outbox: q.outbox, qrEvent: q.qrEvent,
    giftThankYou: q.giftThankYou, notification: { ...memory.notification, create: q.notificationCreate },
  };
  prisma.$transaction = async (run: (tx: unknown) => Promise<unknown>) => run(prisma);
  return { prisma };
});
vi.mock('../config/env.js', () => ({ env: { QR_BASE_URL: 'http://localhost:5173', APP_BASE_URL: 'http://localhost:5173' } }));
vi.mock('../lib/email.js', () => ({ sendEmail: q.mail }));
vi.mock('../lib/funding.js', async (load) => ({
  ...await load<typeof import('../lib/funding.js')>(),
  horizonGet: q.lookup, distributionAddress: () => q.state.distribution, networkPassphrase: () => 'Test SDF Network ; September 2015',
}));

import { prisma } from '../db/client.js';
import { HorizonUnavailableError } from '../lib/funding.js';
import { isPersonalGift } from '../lib/personal-gift.js';
import { mintSession } from '../lib/jwt.js';
import qrRoutes from '../routes/qr.js';
import recipientsRoutes from '../routes/recipients.js';
import thanksRoutes from '../routes/thanks.js';
import { matches, type MemoryDb } from './helpers/memory-db.js';

const db = prisma as unknown as MemoryDb;
const NETWORK = Networks.TESTNET;
const OTHER_NETWORK = 'Public Global Stellar Network ; September 2015';
const NOTE = 'For the long nights. Thank you.';
const GENERIC = { access: 'sign_in', message: 'A gift is waiting. Sign in with the wallet it was sent to.' };
const SIGN_IN = { error: 'sign_in_required', message: 'Sign in with the wallet this gift was sent to.' };
const HOUR = 3_600_000;
const ROOT = join(__dirname, '..', '..', '..');
const hex = (bytes = 32) => randomBytes(bytes).toString('hex');
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const session = (wallet: string) => ({ Authorization: 'Bearer ' + mintSession(wallet) });
const expiredSession = (wallet: string) => ({ Authorization: 'Bearer ' + jwt.sign({ sub: wallet, network: NETWORK }, process.env.JWT_SECRET as string, { expiresIn: -60 }) });
const WRITES = [q.claimPass.updateMany, q.claimPass.create, q.claimPass.update, q.claimPassToken.create, q.claimPassToken.updateMany,
  q.outbox.create, q.qrEvent.update, q.qrEvent.updateMany, q.notificationCreate];
const READS = [q.claimPass.findUnique, q.claimPass.findFirst, q.claimPass.findMany, q.claimPassToken.findUnique, q.outbox.findUnique, q.outbox.findFirst];
const expectNoWrites = () => { for (const write of WRITES) expect(write).not.toHaveBeenCalled(); };

const app = express().use(express.json()).use('/api/qr', qrRoutes).use('/api/thanks', thanksRoutes).use('/api/recipients', recipientsRoutes);
/** The new modules, loaded on first use so that each test fails by name until they exist. */
const lib = () => import('../lib/bound-gift.js');
let mounted: Promise<unknown> | undefined;
async function withBoundRoutes() {
  mounted ??= import('../routes/bound-gift.js').then((module) => { app.use('/api/bound-gifts', module.default); });
  await mounted;
}

/** A bound gift as its rows read, with the sender, the recipient and a third wallet. */
function boundGift(fields: Record<string, unknown> = {}) {
  const jules = Keypair.random().publicKey();
  const maya = Keypair.random().publicKey();
  const locator = hex(16);
  const sentAt = new Date(Date.now() - HOUR);
  const expiresAt = new Date(Date.now() + 24 * HOUR);
  const event = {
    id: 'event', projectId: 'project', eventType: 'DIRECT', poolSize: 1, startAt: sentAt, endAt: sentAt, graceMinutes: 0,
    redemptionMode: 'DURING_EVENT_AND_AFTER', redemptionEndsAt: expiresAt, metadata: { note: NOTE, senderName: 'Jules' },
    amountAtomic: 30_000_000n, fundedAtomic: 30_000_000n, paidAtomic: 0n, refundedAtomic: 0n, spentAtomic: 0n, timeZone: null,
  };
  const project = { id: 'project', name: 'For Maya', kind: 'STANDARD', assetCode: 'XLM', ownerWallet: jules, qrEvent: event, _count: { recipients: 1 } };
  const recipient = { id: 'recipient', projectId: 'project', name: 'Maya', email: null, wallet: maya, status: 'ISSUED', amount: new Prisma.Decimal(3) };
  const pass = {
    id: 'pass', projectId: 'project', email: null as string | null, tokenHash: 'bound:' + locator, status: 'ISSUED', replyKeyHash: null as string | null,
    issuedAt: sentAt, expiresAt, redeemedAt: null as Date | null, qrCodeId: null, claimTxHash: null as string | null, walletAddress: null as string | null,
    reservedAmount: new Prisma.Decimal('3'), boundWallet: maya, boundNetwork: NETWORK, boundLocator: locator,
    project, recipient, thankYou: null, tokens: [], ...fields,
  };
  return { jules, maya, ari: Keypair.random().publicKey(), locator, pass, path: '/api/bound-gifts/' + locator };
}

beforeEach(() => {
  vi.resetAllMocks();
  db.reset();
  q.state.distribution = null;
  q.lookup.mockResolvedValue({});
  for (const read of READS) read.mockResolvedValue(null);
  q.claimPass.findMany.mockResolvedValue([]);
  q.outbox.findMany.mockResolvedValue([]);
  delete process.env.BOUND_GIFTS;
});
afterEach(() => { delete process.env.BOUND_GIFTS; });
afterAll(() => { vi.unstubAllEnvs(); });

describe('the setting', () => {
  it('is off unless BOUND_GIFTS is exactly "true"', async () => {
    const { boundGiftsEnabled } = await lib();
    expect(boundGiftsEnabled()).toBe(false);
    for (const [value, on] of [['true', true], ['false', false], ['TRUE', false], ['1', false], ['yes', false], ['', false]] as const) {
      process.env.BOUND_GIFTS = value;
      expect(boundGiftsEnabled(), value).toBe(on);
    }
  });

  it('is read only where a gift is created (the recipients route and the send route) and where the public settings say whether one can be, and nowhere that protects, reads, collects or reminds', () => {
    const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path);
      return path.endsWith('.ts') ? [path] : [];
    });
    const source = join(ROOT, 'server', 'src');
    const readers = files(source).filter((path) => /boundGiftsEnabled|BOUND_GIFTS/.test(readFileSync(path, 'utf8')))
      .map((path) => relative(source, path).split('\\').join('/')).sort();
    expect(readers).toEqual(['config/env.ts', 'lib/bound-gift.ts', 'routes/qr.ts', 'routes/recipients.ts', 'routes/standard.ts']);
  });

  it('routes/qr.ts, which holds the older routes that protect a bound gift, uses the setting exactly once: in the public settings answer', () => {
    const qr = readFileSync(join(ROOT, 'server', 'src', 'routes', 'qr.ts'), 'utf8');
    // The environment variable itself is never named there, and the function is called once.
    expect(qr).not.toMatch(/BOUND_GIFTS/);
    expect(qr.match(/boundGiftsEnabled\s*\(/g) ?? []).toHaveLength(1);
    // The public settings handler, from its registration to the end of its function.
    const start = qr.indexOf("router.get('/settings',");
    expect(start).toBeGreaterThan(-1);
    const end = qr.indexOf('\n});\n', start);
    expect(end).toBeGreaterThan(start);
    const handler = qr.slice(start, end);
    expect(handler.match(/boundGiftsEnabled\(\)/g) ?? []).toHaveLength(1);
    expect(handler).toContain('boundGifts: boundGiftsEnabled(),');
    // Outside that handler the name appears in the one import line and nowhere else: no guard, page, collect,
    // resend, payout option or release in this file can follow the setting.
    const outside = (qr.slice(0, start) + qr.slice(end)).split('\n').filter((line) => /boundGiftsEnabled/.test(line));
    expect(outside).toHaveLength(1);
    expect(outside[0]).toMatch(/^import \{[^}]*\bboundGiftsEnabled\b[^}]*\} from '\.\.\/lib\/bound-gift\.js';$/);
  });
});

describe('the locator, the stored type and the recipient', () => {
  it('a locator is 32 hex characters, new each time, and its stored marker is no token hash', async () => {
    const { newLocator, boundTokenMarker, boundGiftLink, isLocator } = await lib();
    const many = Array.from({ length: 500 }, () => newLocator());
    expect(new Set(many).size).toBe(500);
    for (const locator of many.slice(0, 20)) {
      expect(locator).toMatch(/^[0-9a-f]{32}$/);
      expect(isLocator(locator)).toBe(true);
      // The older routes look a pass up by the SHA-256 of what they are sent: 64 hex characters. This is never one.
      expect(boundTokenMarker(locator)).toBe('bound:' + locator);
      expect(boundTokenMarker(locator)).not.toMatch(/^[0-9a-f]{64}$/);
      expect(boundGiftLink('http://localhost:5173', locator)).toBe('http://localhost:5173/gift/' + locator);
    }
    for (const value of ['', 'not-a-locator', hex(), hex(16).toUpperCase(), hex(16) + '/', '../' + hex(14)]) expect(isLocator(value), value).toBe(false);
  });

  it('a gift is bound by what is stored on it, and the recipient is the stored wallet on the stored network', async () => {
    const { isBoundGift, isRecipient } = await lib();
    const wallet = Keypair.random().publicKey();
    expect([isBoundGift({ boundWallet: wallet }), isBoundGift({ boundWallet: null }), isBoundGift({}), isBoundGift({ boundWallet: undefined })])
      .toEqual([true, false, false, false]);
    const gift = { boundWallet: wallet, boundNetwork: NETWORK };
    expect(isRecipient({ wallet, network: NETWORK }, gift)).toBe(true);
    expect(isRecipient({ wallet, network: OTHER_NETWORK }, gift)).toBe(false);
    expect(isRecipient({ wallet: Keypair.random().publicKey(), network: NETWORK }, gift)).toBe(false);
    expect(isRecipient(null, gift)).toBe(false);
    expect(isRecipient({ wallet, network: NETWORK }, { boundWallet: null, boundNetwork: null })).toBe(false);
    expect(isRecipient({ wallet, network: NETWORK }, { boundWallet: wallet, boundNetwork: null })).toBe(false);
  });

  it('a bound gift counts as a personal gift with or without an email; an ordinary gift counts exactly as before', () => {
    const wallet = Keypair.random().publicKey();
    const project = { kind: 'STANDARD', _count: { recipients: 1 }, qrEvent: { eventType: 'DIRECT' } };
    const ordinary = { projectId: 'p', email: 'Sam@Example.test ', qrCodeId: null, project };
    const mine = { projectId: 'p', email: ' sam@example.test', wallet: null };
    expect(isPersonalGift(ordinary, mine)).toBe(true);
    expect(isPersonalGift(ordinary, { ...mine, wallet })).toBe(true);
    expect(isPersonalGift({ ...ordinary, email: ' ' }, { ...mine, email: ' ' })).toBe(false);
    expect(isPersonalGift(ordinary, { ...mine, email: 'other@example.test' })).toBe(false);
    expect(isPersonalGift(ordinary, { ...mine, email: null })).toBe(false);
    expect(isPersonalGift(ordinary, { ...mine, projectId: 'q' })).toBe(false);
    expect(isPersonalGift(ordinary, null)).toBe(false);
    expect(isPersonalGift({ ...ordinary, qrCodeId: 'ticket' }, mine)).toBe(false);
    expect(isPersonalGift({ ...ordinary, project: { ...project, _count: { recipients: 2 } } }, mine)).toBe(false);
    expect(isPersonalGift({ ...ordinary, project: { ...project, kind: 'QR_EVENT' } }, mine)).toBe(false);
    expect(isPersonalGift({ ...ordinary, project: { ...project, qrEvent: { eventType: 'POOL' } } }, mine)).toBe(false);

    const bound = { projectId: 'p', email: null, qrCodeId: null, boundWallet: wallet, project };
    const hers = { projectId: 'p', email: null, wallet };
    expect(isPersonalGift(bound, hers)).toBe(true);
    expect(isPersonalGift({ ...bound, email: 'maya@example.test' }, { ...hers, email: 'maya@example.test' })).toBe(true);
    expect(isPersonalGift({ ...bound, email: 'maya@example.test' }, hers)).toBe(true);
    expect(isPersonalGift(bound, { ...hers, wallet: Keypair.random().publicKey() })).toBe(false);
    expect(isPersonalGift(bound, { ...hers, wallet: null })).toBe(false);
    expect(isPersonalGift(bound, { ...hers, projectId: 'q' })).toBe(false);
    expect(isPersonalGift(bound, null)).toBe(false);
    expect(isPersonalGift({ ...bound, project: { ...project, _count: { recipients: 2 } } }, hers)).toBe(false);
    expect(isPersonalGift({ ...bound, project: { ...project, qrEvent: { eventType: 'POOL' } } }, hers)).toBe(false);
  });
});

describe('the link (check B-4)', () => {
  it('signed out, or with a session that cannot be verified, it answers the generic body without reading the database', async () => {
    await withBoundRoutes();
    const gift = boundGift();
    q.claimPass.findUnique.mockResolvedValue(gift.pass);
    const calls = [
      request(app).get(gift.path),
      request(app).get(gift.path).set('User-Agent', 'TelegramBot (like TwitterBot)'),
      request(app).get(gift.path).set('Authorization', 'Bearer not-a-session'),
      request(app).get(gift.path).set(expiredSession(gift.maya)),
      request(app).get(gift.path).set('Authorization', 'GiftReply ' + hex()),
      request(app).get('/api/bound-gifts/' + hex(16)),
      request(app).get('/api/bound-gifts/not-a-locator'),
    ];
    for (const call of calls) {
      const answer = await call;
      expect([answer.status, answer.text, answer.headers['cache-control']]).toEqual([200, JSON.stringify(GENERIC), 'private, no-store']);
    }
    for (const read of READS) expect(read).not.toHaveBeenCalled();
    expectNoWrites();
    for (const write of [request(app).post(gift.path + '/collect').send({}), request(app).get(gift.path + '/reply'),
      request(app).post(gift.path + '/reply').send({ text: 'hello' }), request(app).post(gift.path + '/collect').set(expiredSession(gift.maya)).send({})]) {
      const answer = await write;
      expect([answer.status, answer.body, answer.headers['cache-control']]).toEqual([401, SIGN_IN, 'private, no-store']);
    }
    for (const read of READS) expect(read).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it('with any session but the recipient\'s, on any network but the stored one, or for no gift at all, it answers the same body and writes nothing', async () => {
    await withBoundRoutes();
    const gift = boundGift();
    const elsewhere = boundGift({ boundNetwork: OTHER_NETWORK });
    const expired = boundGift({ expiresAt: new Date(Date.now() - HOUR) });
    q.claimPass.findUnique.mockImplementation(async ({ where }) =>
      [gift.pass, elsewhere.pass, expired.pass].find((pass) => matches(pass, where)) ?? null);
    const calls = [
      request(app).get(gift.path).set(session(gift.jules)),
      request(app).get(gift.path).set(session(gift.ari)),
      request(app).get(elsewhere.path).set(session(elsewhere.maya)),
      request(app).get('/api/bound-gifts/' + hex(16)).set(session(gift.maya)),
    ];
    for (const call of calls) {
      const answer = await call;
      expect([answer.status, answer.text, answer.headers['cache-control']]).toEqual([200, JSON.stringify(GENERIC), 'private, no-store']);
    }
    for (const write of [
      request(app).post(gift.path + '/collect').set(session(gift.jules)).send({}),
      request(app).post(gift.path + '/collect').set(session(gift.ari)).send({ wallet: gift.maya }),
      request(app).post(elsewhere.path + '/collect').set(session(elsewhere.maya)).send({}),
      request(app).post(gift.path + '/reply').set(session(gift.ari)).send({ text: 'hello' }),
    ]) {
      const answer = await write;
      expect([answer.status, answer.body]).toEqual([401, SIGN_IN]);
    }
    // The recipient reads the private contents. Reading never writes, not even to end a hold whose time is up.
    const mine = await request(app).get(gift.path).set(session(gift.maya)).expect(200);
    expect(mine.body).toMatchObject({ access: 'recipient', status: 'ISSUED', amount: '3', note: NOTE, senderName: 'Jules', wallet: gift.maya, network: NETWORK, canCollect: true });
    const late = await request(app).get(expired.path).set(session(expired.maya)).expect(200);
    expect(late.body).toMatchObject({ access: 'recipient', status: 'EXPIRED', canCollect: false });
    expect(q.lookup).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it('the recipient, like the sender, is told of payments that were given up: one of them may have arrived', async () => {
    const { recipientView } = await lib();
    const { pass } = boundGift({ status: 'REDEEMED' });
    const view = (payout: object) => recipientView(pass as never, { id: 'job', status: 'failed', txHash: null, ...payout } as never, new Date()).payout;
    expect(view({ paymentsTried: { failed: 4, neverArrived: 1 } })).toMatchObject({ status: 'failed', txHash: null, paymentsTried: { failed: 4, neverArrived: 1 } });
    expect(view({})).not.toHaveProperty('paymentsTried');
  });

  it('is rate limited like the older gift page and collect routes', async () => {
    await withBoundRoutes();
    const page = '/api/bound-gifts/' + hex(16);
    for (let i = 0; i < 30; i++) expect((await request(app).get(page)).status).toBe(200);
    expect((await request(app).get(page)).status).toBe(429);
    for (let i = 0; i < 10; i++) expect((await request(app).post(page + '/collect').send({})).status).toBe(401);
    expect((await request(app).post(page + '/collect').send({})).status).toBe(429);
  });
});

describe('the older routes (checks B-14 and B-21b)', () => {
  it('refuse a bound pass even when a token or a reminder token selects it: the same answer as for no pass, and no write', async () => {
    const token = hex();
    const reminder = hex();
    const usedReminder = hex();
    const wallet = Keypair.random().publicKey();
    const older = (value: string) => [
      request(app).get('/api/qr/passes/' + value),
      request(app).post('/api/qr/passes/' + value + '/redeem').send({ wallet }),
      request(app).get('/api/qr/payout-options').query({ token: value, address: wallet }),
    ];
    const unknown = await Promise.all(older(hex()));
    expect(unknown.map((answer) => answer.status)).toEqual([404, 404, 404]);

    for (const state of ['ISSUED', 'REDEEMED'] as const) {
      const gift = boundGift({ tokenHash: sha(token), status: state, ...(state === 'REDEEMED' ? { redeemedAt: new Date(), walletAddress: wallet } : {}) });
      q.claimPass.findUnique.mockImplementation(async ({ where }) => (matches(gift.pass, where) ? gift.pass : null));
      q.claimPassToken.findUnique.mockImplementation(async ({ where }) => {
        if (where.tokenHash === sha(reminder)) return { id: 'r1', usedAt: null, expiresAt: gift.pass.expiresAt, claimPass: gift.pass };
        if (where.tokenHash === sha(usedReminder)) return { id: 'r2', usedAt: new Date(), expiresAt: gift.pass.expiresAt, claimPass: gift.pass };
        return null;
      });
      for (const value of [token, reminder, usedReminder]) {
        const answers = await Promise.all(older(value));
        expect(answers.map((answer) => [answer.status, answer.text]), state).toEqual(unknown.map((answer) => [answer.status, answer.text]));
      }
    }
    expect(q.lookup).not.toHaveBeenCalled();
    expectNoWrites();
  });

  it('the browser-held reply refuses a bound pass even when a reply key selects it', async () => {
    const key = hex();
    const gift = boundGift({ status: 'REDEEMED', replyKeyHash: sha(key), redeemedAt: new Date(), claimTxHash: hex() });
    q.claimPass.findUnique.mockImplementation(async ({ where }) => (matches(gift.pass, where) ? gift.pass : null));
    q.outbox.findUnique.mockResolvedValue({ id: 'job', type: 'QR_PAYOUT', confirmedAt: new Date(), failedAt: null, txHash: gift.pass.claimTxHash, payload: {} });
    const path = '/api/thanks/gifts/job';
    const unknown = await request(app).get(path).set('Authorization', 'GiftReply ' + hex());
    expect([unknown.status, unknown.body]).toEqual([401, { error: 'invalid_credential' }]);
    for (const call of [
      request(app).get(path).set('Authorization', 'GiftReply ' + key),
      request(app).post(path).set('Authorization', 'GiftReply ' + key).send({ text: 'hello' }),
    ]) {
      const answer = await call;
      expect([answer.status, answer.text]).toEqual([unknown.status, unknown.text]);
    }
    expectNoWrites();
  });
});

describe('reminders', () => {
  it('never mint a link for a bound gift and skip a pass with no email; an ordinary gift is reminded as before', async () => {
    const { runClaimPassReminders } = await import('../jobs/claimpass-reminders.js');
    const at = new Date('2030-06-01T12:00:00Z');
    const DAY = 24 * HOUR;
    const row = (id: string, fields: Record<string, unknown>) => ({
      id, projectId: 'project', status: 'ISSUED', email: id + '@example.test', reservedAmount: { toString: () => '3' },
      expiresAt: new Date(at.getTime() + HOUR),
      project: { name: 'A gift', assetCode: 'XLM', qrEvent: {
        id: 'event-1', projectId: 'project', remindersEnabled: true, startAt: new Date(at.getTime() - 4 * DAY), redemptionMode: 'DURING_EVENT_AND_AFTER',
        redemptionEndsAt: new Date(at.getTime() + 7 * DAY), endAt: new Date(at.getTime() - 2 * DAY), graceMinutes: 0, eventType: 'DIRECT', timeZone: null,
      } },
      ...fields,
    });
    const wallet = Keypair.random().publicKey();
    const bound = { boundWallet: wallet, boundNetwork: NETWORK, boundLocator: hex(16) };
    const rows = [row('ordinary', {}), row('bound-with-email', bound), row('bound-no-email', { ...bound, boundLocator: hex(16), email: null })];
    db.ledgers.set('event-1', { fundedAtomic: 0n });
    q.claimPass.findMany.mockImplementation(async ({ where }) => (where.tokens.none.purpose === 'REMINDER_LAST_DAY' ? rows : []));
    q.claimPass.findFirst.mockImplementation(async ({ where }) => rows.find((pass) => pass.id === where.id) ?? null);
    q.claimPassToken.create.mockResolvedValue({});
    q.outbox.create.mockResolvedValue({});
    q.qrEvent.updateMany.mockResolvedValue({ count: 1 });

    expect(await runClaimPassReminders(at)).toEqual({ open: 0, lastDay: 1 });
    expect(q.claimPassToken.create.mock.calls.map(([call]) => call.data.claimPassId)).toEqual(['ordinary']);
    expect(q.outbox.create.mock.calls.map(([call]) => [call.data.payload.to, call.data.dedupeKey]))
      .toEqual([['ordinary@example.test', 'claimpass_reminder:last_day:ordinary']]);
  });
});

describe('the email of a bound gift (check B-15)', () => {
  it('holds the sign-in link and the generic sentence, and has no place for anything private', async () => {
    const { renderBoundGiftEmail } = await import('../lib/studio-emails.js');
    const link = 'http://localhost:5173/gift/' + hex(16);
    // Even if a caller passed private values, the renderer has no parameter that reaches the mail.
    const email = renderBoundGiftEmail({
      link, expiresAt: new Date('2031-01-22T12:00:00Z'), timeZone: 'America/New_York',
      ...({ senderName: 'Jules', message: NOTE, amount: '3', assetCode: 'XLM', projectName: 'For Maya' } as object),
    });
    for (const part of [email.text, email.html]) {
      expect(part).toContain(link);
      expect(part).toContain('A gift is waiting');
      expect(part).toContain('Sign in with the wallet it was sent to');
      for (const secret of ['Jules', NOTE, '3 XLM', 'For Maya', '/claim-pass/', 'personal link', 'anyone who has it']) expect(part).not.toContain(secret);
    }
    expect(email.subject).toBe('A gift is waiting for you');
    expect(email.text).toContain('January 22, 2031');
  });
});

describe('a bound recipient (rule G1 and check B-21a)', () => {
  const owner = Keypair.random().publicKey();
  const maya = Keypair.random().publicKey();
  let projectId: string;
  beforeEach(() => { projectId = db.project.seed({ name: 'For Maya', ownerWallet: owner }).id; });
  const add = (fields: object) => request(app).post('/api/recipients').set(session(owner)).send({ projectId, name: 'Maya', amount: '3', ...fields });

  it('is refused while the setting is off, and an ordinary recipient with a wallet is stored exactly as before', async () => {
    const refused = await add({ wallet: maya, network: NETWORK });
    expect([refused.status, refused.body.error]).toEqual([403, 'bound_gifts_disabled']);
    expect(db.recipient.rows()).toEqual([]);
    for (const on of [false, true]) {
      process.env.BOUND_GIFTS = String(on);
      const plain = await add({ email: on ? 'on@example.test' : 'off@example.test', wallet: Keypair.random().publicKey() }).expect(200);
      expect(Object.keys(plain.body.recipient)).not.toContain('metadata');
      expect(Object.keys(plain.body.recipient)).not.toContain('network');
    }
  });

  it('with the setting on, carries a wallet and this server\'s network; the sender\'s own wallet, the paying account, another network, a missing wallet and a second copy are refused', async () => {
    process.env.BOUND_GIFTS = 'true';
    q.state.distribution = Keypair.random().publicKey();
    const cases: [object, number, string][] = [
      [{ network: NETWORK }, 400, 'wallet_required'],
      [{ wallet: owner, network: NETWORK }, 400, 'recipient_is_sender'],
      [{ wallet: q.state.distribution, network: NETWORK }, 400, 'recipient_is_distribution'],
      [{ wallet: maya, network: OTHER_NETWORK }, 400, 'network_mismatch'],
      [{ wallet: 'GABC', network: NETWORK }, 400, 'validation_failed'],
    ];
    for (const [fields, status, error] of cases) {
      const answer = await add(fields);
      expect([answer.status, answer.body.error], error).toEqual([status, error]);
    }
    expect(db.recipient.rows()).toEqual([]);

    const added = await add({ wallet: maya, network: NETWORK }).expect(200);
    expect(added.body.recipient).toMatchObject({ name: 'Maya', wallet: maya, email: null, status: 'DRAFT', metadata: { bound: { network: NETWORK } } });
    expect(Object.keys(added.body.recipient)).not.toContain('network');
    const twice = await add({ wallet: maya, network: NETWORK });
    expect([twice.status, twice.body.error]).toEqual([409, 'duplicate_wallet']);
    // The same wallet may still be listed as an ordinary recipient with an email: that one is not bound.
    await add({ wallet: maya, email: 'maya@example.test' }).expect(200);
    expect(db.recipient.rows()).toHaveLength(2);

    // A draft can be bound, and a bound draft's wallet changed, only under the same rules.
    const draft = db.recipient.seed({ projectId, name: 'Ari', email: 'ari@example.test', amount: '3', assetCode: 'XLM' });
    const change = (fields: object) => request(app).patch('/api/recipients/' + draft.id).set(session(owner)).send(fields);
    expect((await change({ network: NETWORK })).body.error).toBe('wallet_required');
    expect((await change({ wallet: maya, network: NETWORK })).body.error).toBe('duplicate_wallet');
    const ari = Keypair.random().publicKey();
    expect((await change({ wallet: ari, network: NETWORK }).expect(200)).body.recipient).toMatchObject({ wallet: ari, metadata: { bound: { network: NETWORK } } });
    expect((await change({ wallet: owner })).body.error).toBe('recipient_is_sender');
    process.env.BOUND_GIFTS = 'false';
    expect((await change({ wallet: Keypair.random().publicKey() })).body.error).toBe('bound_gifts_disabled');
    expect((await change({ name: 'Ari B' }).expect(200)).body.recipient).toMatchObject({ name: 'Ari B', wallet: ari });
  });

  it('G9 is asked about on the ledger when it is added: a gift too small to open a wallet that is not there, a wallet that needs a memo and a ledger that cannot be read are refused with nothing stored; refusals that need no ledger come first and ask nothing of it', async () => {
    process.env.BOUND_GIFTS = 'true';
    const savedMinimum = process.env.MIN_XLM_ACTIVATION;
    process.env.MIN_XLM_ACTIVATION = '3';
    const bulk = (recipients: object[]) => request(app).post('/api/recipients/bulk').set(session(owner)).send({ projectId, recipients });
    try {
      // Not on the ledger, and 2 XLM cannot open a wallet: refused with the send route's own words.
      q.lookup.mockResolvedValue(null);
      const small = await add({ wallet: maya, network: NETWORK, amount: '2' });
      expect([small.status, small.body.error, small.body.newWalletMinAtomic]).toEqual([400, 'wallet_not_activated', '30000000']);
      expect(small.body.message).toBe('This wallet does not exist on Stellar yet, and a new wallet needs at least 3 XLM to open. Send at least 3 XLM, or ask the recipient to use a wallet that has already received XLM.');
      expect(q.lookup).toHaveBeenLastCalledWith('/accounts/' + maya, expect.any(Number));
      const smallInBulk = await bulk([{ name: 'Lee', amount: '5', email: 'lee@example.test' }, { name: 'Maya', amount: '2', wallet: maya, network: NETWORK }]);
      expect([smallInBulk.status, smallInBulk.body.error]).toEqual([400, 'wallet_not_activated']);

      // A wallet that takes payments only with a memo can never be paid a gift.
      q.lookup.mockResolvedValue({ data: { 'config.memo_required': 'MQ==' } });
      const memo = await add({ wallet: maya, network: NETWORK });
      expect([memo.status, memo.body.error, memo.body.message]).toEqual([400, 'destination_requires_memo', 'This wallet only accepts payments with a memo (usually an exchange account). Ask the recipient for a personal Stellar wallet.']);

      // The ledger cannot say: nothing is bound on a lookup that could not be made.
      q.lookup.mockRejectedValue(new HorizonUnavailableError());
      const blind = await add({ wallet: maya, network: NETWORK });
      expect([blind.status, blind.body.error]).toEqual([503, 'horizon_unavailable']);
      expect(blind.body.message).toBe('Could not check the wallet on the Stellar network, so the recipient was not added. Try again shortly.');
      expect((await bulk([{ name: 'Maya', amount: '3', wallet: maya, network: NETWORK }])).status).toBe(503);
      expect(db.recipient.rows()).toEqual([]);

      // Refusals that need no ledger come first: the setting, another owner's project, the binding rules. And an
      // ordinary recipient, wallet or not, is never asked about.
      q.lookup.mockClear();
      process.env.BOUND_GIFTS = 'false';
      expect((await add({ wallet: maya, network: NETWORK })).body.error).toBe('bound_gifts_disabled');
      process.env.BOUND_GIFTS = 'true';
      const stranger = await request(app).post('/api/recipients').set(session(Keypair.random().publicKey())).send({ projectId, name: 'Maya', amount: '3', wallet: maya, network: NETWORK });
      expect([stranger.status, stranger.body.error]).toEqual([403, 'forbidden']);
      expect((await add({ wallet: owner, network: NETWORK })).body.error).toBe('recipient_is_sender');
      expect((await add({ wallet: maya, network: OTHER_NETWORK })).body.error).toBe('network_mismatch');
      expect((await add({ network: NETWORK })).body.error).toBe('wallet_required');
      await add({ wallet: maya, email: 'plain@example.test', amount: '1' }).expect(200);
      expect(q.lookup).not.toHaveBeenCalled();
      expect(db.recipient.rows()).toHaveLength(1);

      // At the minimum a wallet that is not there is accepted (the payment will open it); a wallet that is there, at any valid amount.
      q.lookup.mockResolvedValue(null);
      await add({ wallet: maya, network: NETWORK, amount: '3' }).expect(200);
      q.lookup.mockResolvedValue({});
      await add({ wallet: Keypair.random().publicKey(), network: NETWORK, amount: '1' }).expect(200);
      expect(db.recipient.rows()).toHaveLength(3);
    } finally {
      if (savedMinimum === undefined) delete process.env.MIN_XLM_ACTIVATION;
      else process.env.MIN_XLM_ACTIVATION = savedMinimum;
    }
  });
});

describe('how much of the ledger one request to add recipients may ask (rule G9 at adding)', () => {
  const owner = Keypair.random().publicKey();
  let projectId: string;
  beforeEach(() => {
    projectId = db.project.seed({ name: 'Team thanks', ownerWallet: owner }).id;
    process.env.BOUND_GIFTS = 'true';
    q.lookup.mockReset().mockResolvedValue({});
  });
  const bulk = (recipients: object[]) => request(app).post('/api/recipients/bulk').set(session(owner)).send({ projectId, recipients });
  const byWallet = (count: number) => Array.from({ length: count }, (_, n) => ({ name: 'Wallet ' + n, amount: '3', wallet: Keypair.random().publicKey(), network: NETWORK }));
  const byEmail = (count: number, withNote = false) =>
    Array.from({ length: count }, (_, n) => ({ name: 'Email ' + n, amount: '3', email: 'person' + n + '@example.test', ...(withNote ? { wallet: Keypair.random().publicKey() } : {}) }));
  const asked = () => q.lookup.mock.calls.map(([path]) => path as string);

  it('more than 10 recipients by wallet in one request are refused as a whole, with a plain reason, nothing stored and the ledger not asked', async () => {
    const eleven = await bulk([...byEmail(5), ...byWallet(11)]);
    expect([eleven.status, eleven.body.error, eleven.body.limit]).toEqual([400, 'too_many_wallet_recipients', 10]);
    expect(eleven.body.message).toBe('At most 10 recipients can be added by wallet in one request. Add the others in a further request.');
    expect(q.lookup).not.toHaveBeenCalled();
    expect(db.recipient.rows()).toEqual([]);
  });

  it('the largest allowed request makes 10 reads, one for each wallet, whatever else it carries; recipients by email keep their limit of 1,000 and cost none', async () => {
    const wallets = byWallet(10);
    await bulk([...byEmail(40), ...wallets]).expect(200);
    expect(asked().sort()).toEqual(wallets.map((r) => '/accounts/' + r.wallet).sort());
    expect(db.recipient.rows()).toHaveLength(50);

    // Emailed recipients: 1,000 in one request as before, and a wallet kept only as a note (no network) binds nothing. No read.
    q.lookup.mockClear();
    const other = db.project.seed({ name: 'A thousand', ownerWallet: owner }).id;
    const toOther = (recipients: object[]) => request(app).post('/api/recipients/bulk').set(session(owner)).send({ projectId: other, recipients });
    expect((await toOther(byEmail(1000))).status).toBe(200);
    expect((await toOther(byEmail(1001))).status).toBe(400);
    const noted = db.project.seed({ name: 'With notes', ownerWallet: owner }).id;
    expect((await request(app).post('/api/recipients/bulk').set(session(owner)).send({ projectId: noted, recipients: byEmail(200, true) })).status).toBe(200);
    expect(q.lookup).not.toHaveBeenCalled();
  });

  it('never reads the same address twice: a wallet named twice in one request is refused before any read', async () => {
    const [one] = byWallet(1);
    const twice = await bulk([one, { ...one, name: 'Again' }, ...byWallet(2)]);
    expect([twice.status, twice.body.error]).toEqual([409, 'duplicate_wallet']);
    expect(q.lookup).not.toHaveBeenCalled();
    expect(db.recipient.rows()).toEqual([]);
  });

  it('when one read cannot be made the whole request is refused, nothing is stored, and no further wallet is asked about', async () => {
    const wallets = byWallet(4);
    q.lookup.mockResolvedValueOnce({}).mockRejectedValueOnce(new HorizonUnavailableError());
    const refused = await bulk([...byEmail(3), ...wallets]);
    expect([refused.status, refused.body.error]).toEqual([503, 'horizon_unavailable']);
    expect(asked()).toEqual(wallets.slice(0, 2).map((r) => '/accounts/' + r.wallet));
    expect(db.recipient.rows()).toEqual([]);
  });
});

// Last in the file: it reloads modules to read the real environment schema.
describe('the setting at boot', () => {
  it('is validated at boot, defaults to off there, and is off in both example files', async () => {
    const required = {
      APP_BASE_URL: 'http://127.0.0.1:25173', HORIZON_URL: 'http://127.0.0.1:24080', SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org',
      NETWORK_PASSPHRASE: NETWORK, DATABASE_URL: 'postgresql://localhost:25432/novagift_sim', WEB_AUTH_HOME_DOMAIN: 'localhost',
      WEB_AUTH_DOMAIN: 'localhost', JWT_SECRET: 'test-only', POSTER_SIGNING_KEY: 'test-only',
    };
    const saved = { ...process.env };
    const load = async (extra: Record<string, string> = {}) => {
      process.env = { ...required, ...extra };
      vi.resetModules();
      return (await vi.importActual<{ env: Record<string, unknown> }>('../config/env.js')).env;
    };
    try {
      expect((await load()).BOUND_GIFTS).toBe('false');
      expect((await load({ BOUND_GIFTS: 'true' })).BOUND_GIFTS).toBe('true');
      await expect(load({ BOUND_GIFTS: 'yes' })).rejects.toThrow();
    } finally {
      process.env = saved;
    }
    for (const file of ['.env.example', 'server/.env.example']) {
      const lines = readFileSync(join(ROOT, file), 'utf8').split('\n').filter((line) => /BOUND_GIFTS\s*=/.test(line));
      expect(lines.map((line) => line.replace(/^#\s*/, '').split('#')[0].trim()), file).toEqual(['BOUND_GIFTS=false']);
    }
  });
});
