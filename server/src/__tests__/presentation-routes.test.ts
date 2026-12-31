/**
 * The design contract at the routes that carry money (UI integration, step S19): a standard gift
 * (POST /projects/:id/standard/prepare, then the recipient's page GET /passes/:token) and a QR
 * event's ticket look (POST /events). Neither route file is changed by this step: they take what
 * server/src/shared/presentation.ts exports.
 *
 * Checks served: every one of the 22 current designs is stored as chosen and shown to the recipient
 * with its edition, note, amount and opening effect; a gift issued with an earlier edition keeps
 * its artwork (an old Red Seal stays an edition 2 seal); Holo Blue is locked at 0 Aura Points and
 * unlocks at 10; an invalid personalization is refused before any write.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import { allDesigns, oldGifts } from './fixtures/legacy-designs.js';
import { GiftDesignSchema, storedPresentation } from '../lib/gift-design.js';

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
// This file saves more events and opens more gifts than one rate-limit window allows (10 a minute, 30 in 5 minutes).
vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});
vi.mock('../lib/rate-limiter.js', async (importOriginal) => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<typeof import('../lib/rate-limiter.js')>()), rateLimiters: { claimPassStatus: pass, claim: pass } };
});

// One transaction client per request, shared by prisma.$transaction (standard.ts) and withTx (qr.ts).
const state = vi.hoisted(() => ({ tx: {} as any }));
vi.mock('../db/client.js', () => ({
  prisma: {
    $transaction: vi.fn((fn: any) => fn(state.tx)),
    $queryRaw: vi.fn(), // the owner's delivered gifts (Aura Points)
    project: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
    qrEvent: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn() },
    outbox: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
    claimPassToken: { findUnique: vi.fn().mockResolvedValue(null) },
    qrCode: { updateMany: vi.fn() },
    claimPass: {
      findUnique: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      aggregate: vi.fn().mockResolvedValue({ _count: 1, _sum: { reservedAmount: 3 } }),
      count: vi.fn().mockResolvedValue(1),
    },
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
    else return res.status(401).json({ error: 'missing_token' });
    next();
  },
}));

import { prisma } from '../db/client.js';
import { forgetAura } from '../lib/aura.js';
import standardRoutes from '../routes/standard.js';
import qrRoutes from '../routes/qr.js';

const app = express();
app.use(express.json());
app.use('/api/qr', standardRoutes);
app.use('/api/qr', qrRoutes);
const db = prisma as any;

const OWNER = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';
const XLM = (n: number) => BigInt(n) * 10_000_000n;
const owner = {
  post: (path: string, body: object = {}) => request(app).post(path).set('Authorization', 'Bearer owner-token').send(body),
};
const PREPARE = '/api/qr/projects/proj-1/standard/prepare';
const PASS = '/api/qr/passes/' + 'a'.repeat(64);

type Design = Record<string, unknown>;
/** The current collection, from the designers' register: shape, finish, edition, name. */
const CURRENT: ReadonlyArray<readonly [string, string, number, string]> = [
  ['wax', 'signature', 5, 'Signature Ivory'],
  ['wax', 'vaporwave', 5, 'Vaporwave Blue Seal'],
  ['wax', 'obsidian', 5, 'Obsidian Gold Seal'],
  ['wax', 'iceglass', 5, 'Iceglass Seal'],
  ['wax', 'starlight', 5, 'Midnight Starlight Seal'],
  ['wax', 'holoBlue', 3, 'Holo Blue'],
  ['heirloom', 'heirloom', 3, 'Emerald Filigree'],
  ['heirloom', 'obsidian', 3, 'Midnight Onyx'],
  ['heirloom', 'amethyst', 3, 'Royal Amethyst'],
  ['heirloom', 'signature', 3, 'Ivory Pearl'],
  ['heirloom', 'coral', 3, 'Crimson Gold'],
  ['present', 'vaporwave', 3, 'Vaporwave Gift'],
  ['present', 'silver', 4, 'Midnight Vinyl'],
  ['present', 'emerald', 3, 'Emerald Luxe'],
  ['present', 'coral', 4, 'Velvet Bloom'],
  ['present', 'starlight', 3, 'Midnight Giftbox'],
  ['present', 'auroraUnique', 3, 'Aurora Crystal'],
  ['card', 'iceglass', 3, 'Christmas Eve'],
  ['card', 'silver', 3, 'Mountain High'],
  ['card', 'starlight', 3, 'Toronto'],
  ['card', 'vaporwave', 3, 'Make a Wish'],
  ['card', 'emerald', 2, 'Emerald Note Card'],
];
/** Issued before this step and no longer part of the collection. */
const EARLIER: ReadonlyArray<readonly [string, string, number, string]> = [
  ['wax', 'signature', 2, 'Signature Ivory, Red Seal'],
  ['wax', 'vaporwave', 2, 'Vaporwave Red Seal'],
  ['wax', 'obsidian', 2, 'Obsidian Gold Seal, Red Seal'],
  ['wax', 'iceglass', 2, 'Iceglass Seal, Red Seal'],
  ['wax', 'starlight', 2, 'Midnight Starlight Seal, Red Seal'],
  ['heirloom', 'heirloom', 2, 'Emerald Filigree, first model'],
  ['heirloom', 'obsidian', 2, 'Midnight Onyx, first model'],
  ['heirloom', 'amethyst', 2, 'Royal Amethyst, first model'],
  ['heirloom', 'signature', 2, 'Ivory Pearl, first model'],
  ['heirloom', 'coral', 2, 'Crimson Gold, first model'],
  ['present', 'vaporwave', 2, 'Vaporwave Present'],
  ['present', 'silver', 2, 'Silver Ribbon'],
  ['present', 'emerald', 2, 'Emerald Luxe, first print'],
  ['present', 'coral', 2, 'Coral Celebration'],
  ['present', 'starlight', 2, 'Midnight Giftbox, first print'],
  ['card', 'signature', 2, 'Signature Foil Card (retired postcard)'],
  ['card', 'coral', 2, 'Celebration Postcard (retired postcard)'],
  ['card', 'starlight', 2, 'Starlight Card'],
  ['card', 'vaporwave', 2, 'Vaporwave Card'],
];
const look = (wrap: string, skin: string, assetVersion: number, extra: Design = {}): Design => ({
  version: 1,
  assetVersion,
  skin,
  wrap,
  reveal: 'unfold',
  celebration: 'starlight',
  ...extra,
});
/** PostgreSQL returns a jsonb object's keys by length, then by bytes: the order a stored gift is read in. */
const asStored = (value: Design): Design =>
  JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)))));

function standardProject(fields: Record<string, unknown> = {}) {
  return { id: 'proj-1', name: 'Thank-you gifts', kind: 'STANDARD', status: 'DRAFT', ownerWallet: OWNER, assetCode: 'XLM', qrEvent: null, ...fields };
}
function directLedger(fields: Record<string, unknown> = {}) {
  return { id: 'ledger-1', projectId: 'proj-1', eventType: 'DIRECT', poolSize: 1, amountAtomic: XLM(9), redemptionEndsAt: null, ...fields };
}
function recipient(id: string, email: string, amount: string) {
  return { id, projectId: 'proj-1', name: id, email, amount: { toFixed: () => amount }, claimPassId: null, status: 'DRAFT' };
}
/** A fresh transaction client for a standard gift; a test overrides what it needs. */
function txWith(fields: Record<string, any> = {}) {
  state.tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'ledger-1', projectId: 'proj-1', eventType: 'DIRECT', redemptionEndsAt: null, poolSize: 1, amountAtomic: XLM(9), fundedAtomic: 0n, refundedAtomic: 0n, spentAtomic: 0n }]),
    recipient: { findMany: vi.fn().mockResolvedValue([recipient('r1', 'ana@example.com', '3'), recipient('r2', 'ben@example.com', '3'), recipient('r3', 'cy@example.com', '3')]) },
    qrEvent: { create: vi.fn().mockResolvedValue({ id: 'ledger-1' }), update: vi.fn().mockResolvedValue({ id: 'ledger-1' }), findUnique: vi.fn().mockResolvedValue(null) },
    project: { update: vi.fn() },
    ...fields,
  };
  const eventLock = state.tx.$queryRaw;
  state.tx.$queryRaw = vi.fn((sql: TemplateStringsArray, ...values: unknown[]) =>
    sql.join(' ').includes('FROM "Project"') ? [standardProject()] : eventLock(sql, ...values));
  return state.tx;
}
/** The project owner has delivered n gifts: n x 10 Aura Points. */
function delivered(gifts: number) {
  forgetAura();
  db.$queryRaw.mockResolvedValue([{ delivered: BigInt(gifts) }]);
}
/** Prepares a new standard gift with this body; answers the response and the metadata written to the ledger row. */
async function prepare(body: object) {
  db.project.findUnique.mockResolvedValue(standardProject());
  const tx = txWith();
  const response = await owner.post(PREPARE, body);
  return { response, tx, stored: tx.qrEvent.create.mock.calls[0]?.[0].data.metadata as Design | undefined };
}
/** The recipient opens the emailed gift whose ledger row holds this metadata; 3 XLM is reserved for them. */
async function openPass(metadata: Design, status: 'ISSUED' | 'REDEEMED' = 'ISSUED') {
  const event = directLedger({
    startAt: new Date(Date.now() - 60_000),
    endAt: new Date(Date.now() - 60_000),
    graceMinutes: 0,
    redemptionMode: 'DURING_EVENT_AND_AFTER',
    redemptionEndsAt: new Date(Date.now() + 3_600_000),
    metadata,
  });
  db.claimPass.findUnique.mockResolvedValue({
    id: 'pass-1',
    projectId: 'proj-1',
    status,
    reservedAmount: { toString: () => '3' },
    expiresAt: new Date(Date.now() + 3_600_000),
    issuedAt: new Date(),
    redeemedAt: status === 'REDEEMED' ? new Date() : null,
    walletAddress: null,
    project: { ...standardProject(), status: 'ACTIVE', qrEvent: event },
  });
  return request(app).get(PASS);
}
const EVENT = {
  projectId: 'cjld2cjxh0000qzrmn831i7rn',
  eventType: 'POOL',
  poolSize: 2,
  amount: '3',
};
/** Saves a QR event with this ticket look; answers the response and the metadata written with the event. */
async function saveEvent(presentation: Design) {
  db.project.findUnique.mockResolvedValue({ ownerWallet: OWNER });
  db.project.findUniqueOrThrow.mockResolvedValue({ id: EVENT.projectId, kind: 'QR_EVENT', status: 'DRAFT', budget: '100', ownerWallet: OWNER, qrEvent: null });
  const create = vi.fn(async ({ data }: any) => ({ id: 'event-1', ...data }));
  state.tx = { $queryRaw: vi.fn().mockResolvedValue([]), qrEvent: { create } };
  const response = await owner.post('/api/qr/events', {
    ...EVENT,
    startAt: new Date().toISOString(),
    endAt: new Date(Date.now() + 3_600_000).toISOString(),
    presentation,
  });
  return { response, create, stored: create.mock.calls[0]?.[0].data.metadata as { presentation: Design } | undefined };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.project.findUnique.mockReset();
  db.project.findUniqueOrThrow.mockReset();
  db.claimPassToken.findUnique.mockResolvedValue(null);
  db.outbox.findFirst.mockResolvedValue(null);
  db.outbox.findMany.mockResolvedValue([]);
  txWith();
  delivered(100); // 1000 Aura Points: every finish is unlocked unless a test says otherwise
});

describe('a standard gift in each of the 22 current designs', () => {
  it.each(CURRENT)(
    '%s %s, edition %i (%s): stored as chosen, and the recipient sees that design, edition, note, amount and opening effect',
    async (wrap, skin, assetVersion) => {
      for (const celebration of ['none', 'starlight', 'confetti']) {
        const design = look(wrap, skin, assetVersion, { celebration });
        const { response, stored } = await prepare({ presentation: design, note: 'Happy birthday', senderName: 'Dana' });
        expect([response.status, response.body.error]).toEqual([200, undefined]);
        expect(stored).toEqual({ presentation: design, note: 'Happy birthday', senderName: 'Dana' });
        expect(response.body).toMatchObject({ presentation: design, note: 'Happy birthday', senderName: 'Dana', totalAtomic: String(XLM(9)) });
        expect(response.body.presentation).toEqual(design);

        // The recipient's page reads what the database returns for that row.
        const open = await openPass({ ...stored, presentation: asStored(design) });
        expect(open.status).toBe(200);
        expect(open.body).toMatchObject({ kind: 'GIFT', status: 'ISSUED', amount: '3', assetCode: 'XLM', note: 'Happy birthday', senderName: 'Dana' });
        expect(open.body.presentation).toEqual(design);
        expect([open.body.presentation.wrap, open.body.presentation.skin, open.body.presentation.assetVersion, open.body.presentation.celebration]).toEqual([
          wrap,
          skin,
          assetVersion,
          celebration,
        ]);
      }
    }
  );

  it('keeps the initial on the ribbon of an edition 4 gift, from the sender to the recipient and the receipt', async () => {
    const design = look('present', 'silver', 4, { initial: 'N', celebration: 'confetti' });
    const { response, stored } = await prepare({ presentation: design });
    expect(response.status).toBe(200);
    expect(stored).toEqual({ presentation: design });
    const open = await openPass({ presentation: asStored(design) });
    expect(open.body.presentation).toEqual(design);
    const receipt = await openPass({ presentation: asStored(design) }, 'REDEEMED');
    expect(receipt.body).toMatchObject({ status: 'REDEEMED', kind: 'GIFT', amount: '3' });
    expect(receipt.body.presentation).toEqual(design);
  });
});

describe('a gift issued with an earlier edition keeps its artwork', () => {
  it.each(EARLIER)('%s %s, edition %i (%s) opens as it was issued, before and after it is collected', async (wrap, skin, assetVersion) => {
    const design = look(wrap, skin, assetVersion, { celebration: 'confetti', inside: 'iceglass' });
    const metadata = { presentation: asStored(design), note: 'Hi', senderName: 'Dana' };
    const open = await openPass(metadata);
    expect(open.status).toBe(200);
    expect(open.body).toMatchObject({ kind: 'GIFT', amount: '3', note: 'Hi', senderName: 'Dana' });
    expect(open.body.presentation).toEqual(design);
    expect(open.body.presentation.assetVersion).toBe(2);
    const receipt = await openPass(metadata, 'REDEEMED');
    expect(receipt.body.presentation).toEqual(design);
  });

  it('answers the stored earlier design back to its sender when a repeat of prepare sends none', async () => {
    for (const [wrap, skin, assetVersion] of EARLIER) {
      const design = look(wrap, skin, assetVersion);
      db.project.findUnique.mockResolvedValue(standardProject({ qrEvent: directLedger() }));
      const tx = txWith();
      tx.qrEvent.findUnique.mockResolvedValue({ metadata: { presentation: asStored(design), note: 'Hi' } });
      const repeat = await owner.post(PREPARE, {});
      expect([repeat.status, repeat.body.error]).toEqual([200, undefined]);
      expect(repeat.body.presentation).toEqual(design);
      expect(repeat.body.note).toBe('Hi');
    }
  });

  it('no longer issues any of them: a new gift in an earlier edition is refused before any write', async () => {
    for (const [wrap, skin, assetVersion] of EARLIER) {
      const { response, tx } = await prepare({ presentation: look(wrap, skin, assetVersion) });
      expect([response.status, response.body.error]).toEqual([400, 'validation_failed']);
      expect(tx.qrEvent.create).not.toHaveBeenCalled();
      expect(tx.qrEvent.update).not.toHaveBeenCalled();
    }
  });
});

describe('Holo Blue, a current Blue Seal (wax, edition 3): locked at 0 Aura Points, unlocked at 10', () => {
  const holoBlue = look('wax', 'holoBlue', 3);
  const locked = {
    error: 'skin_locked',
    message: 'This skin unlocks at 10 Aura Points; the project owner has 0.',
    skinId: 'holoBlue',
    minAuraPoints: 10,
    auraPoints: 0,
  };

  it('refuses it for a standard gift of a sender with no delivered gift, before any write, and stores it after one', async () => {
    delivered(0);
    const fresh = await prepare({ presentation: holoBlue });
    expect(fresh.response.status).toBe(403);
    expect(fresh.response.body).toEqual(locked);
    expect(fresh.tx.qrEvent.create).not.toHaveBeenCalled();
    expect(fresh.tx.qrEvent.update).not.toHaveBeenCalled();

    delivered(1); // one gift delivered on Stellar: 10 Aura Points
    const earned = await prepare({ presentation: holoBlue });
    expect(earned.response.status).toBe(200);
    expect(earned.stored).toEqual({ presentation: holoBlue });
  });

  it('refuses it as a ticket look of a host with no delivered gift, and stores it after one', async () => {
    delivered(0);
    const fresh = await saveEvent(holoBlue);
    expect(fresh.response.status).toBe(403);
    expect(fresh.response.body).toEqual(locked);
    expect(fresh.create).not.toHaveBeenCalled();

    delivered(1);
    const earned = await saveEvent(holoBlue);
    expect(earned.response.status).toBe(200);
    expect(earned.stored).toEqual({ presentation: holoBlue });
  });

  it('never asks a fresh sender for points on a free current design', async () => {
    delivered(0);
    for (const [wrap, skin, assetVersion] of [CURRENT[0], CURRENT[6], CURRENT[11], CURRENT[17]]) {
      expect((await prepare({ presentation: look(wrap, skin, assetVersion) })).response.status).toBe(200);
    }
  });
});

describe('a QR event ticket in each of the 22 current designs', () => {
  it('stores the look with the event as chosen', async () => {
    for (const [wrap, skin, assetVersion] of CURRENT) {
      const design = look(wrap, skin, assetVersion, { celebration: 'none', reveal: 'instant' });
      const { response, stored } = await saveEvent(design);
      expect([response.status, response.body.error], [wrap, skin, assetVersion].join(' ')).toEqual([200, undefined]);
      expect(stored).toEqual({ presentation: design });
    }
  });
});

describe('an invalid personalization is refused before any write', () => {
  it.each([
    ['an initial on a design that is not an edition 4 gift', look('wax', 'signature', 5, { initial: 'A' })],
    ['a lower-case initial', look('present', 'silver', 4, { initial: 'n' })],
    ['two letters', look('present', 'coral', 4, { initial: 'NG' })],
    ['a retired accessory', look('heirloom', 'heirloom', 3, { charm: 'ruby-heart' })],
    ['an edition a finish is not issued in', look('wax', 'holoBlue', 5)],
    ['an edition that does not exist', look('wax', 'signature', 6)],
    ['an opening effect that does not exist', look('card', 'iceglass', 3, { celebration: 'fireworks' })],
  ])('%s', async (_what, presentation) => {
    const gift = await prepare({ presentation, note: 'Hi' });
    expect([gift.response.status, gift.response.body.error]).toEqual([400, 'validation_failed']);
    expect(gift.tx.qrEvent.create).not.toHaveBeenCalled();
    expect(gift.tx.qrEvent.update).not.toHaveBeenCalled();
    const ticket = await saveEvent(presentation);
    expect([ticket.response.status, ticket.response.body.error]).toEqual([400, 'validation_failed']);
    expect(ticket.create).not.toHaveBeenCalled();
  });
});

describe('pre-renewal designs at the sender and recipient routes', () => {
  it('reads every stored combination but only issues originals and the surviving Emerald Note Card', () => {
    for (const { presentation } of allDesigns()) {
      const { assetVersion, skin, wrap } = presentation;
      const issued = assetVersion === 1 || (wrap === 'card' && skin === 'emerald');
      expect(storedPresentation({ presentation })).toStrictEqual(presentation);
      expect(GiftDesignSchema.safeParse({ presentation }).success, JSON.stringify(presentation)).toBe(issued);
    }
  });

  it.each(oldGifts)('$id survives both reads and obeys the new gift rule', async ({ metadata, design }) => {
    const open = await openPass(metadata);
    expect(open.status).toBe(200);
    expect(open.body.presentation).toStrictEqual(design);

    const event = directLedger({
      metadata, startAt: new Date(), endAt: new Date(), graceMinutes: 0,
      redemptionEndsAt: new Date(Date.now() + 3_600_000),
    });
    db.project.findUnique.mockResolvedValue(standardProject({ status: 'ACTIVE', qrEvent: event, recipients: [] }));
    const sender = await request(app).get('/api/qr/projects/proj-1').set('Authorization', 'Bearer owner-token');
    expect(sender.status).toBe(200);
    expect(sender.body.project.qrEvent.metadata).toStrictEqual(metadata);

    // The owner's repeat prepare returns null for a row with no explicit presentation.
    db.project.findUnique.mockResolvedValue(standardProject({ qrEvent: event }));
    txWith().qrEvent.findUnique.mockResolvedValue({ metadata });
    const repeat = await owner.post(PREPARE, {});
    expect(repeat.status).toBe(200);
    expect(repeat.body.presentation).toStrictEqual('presentation' in metadata ? design : null);

    const { response, stored, tx } = await prepare({ presentation: design });
    if (design.assetVersion === 2 && !(design.wrap === 'card' && design.skin === 'emerald')) {
      expect([response.status, response.body.error]).toEqual([400, 'validation_failed']);
      expect(tx.qrEvent.create).not.toHaveBeenCalled();
      expect(tx.qrEvent.update).not.toHaveBeenCalled();
    } else {
      expect(response.status).toBe(200);
      expect(stored?.presentation).toStrictEqual(design);
    }
  });
});
