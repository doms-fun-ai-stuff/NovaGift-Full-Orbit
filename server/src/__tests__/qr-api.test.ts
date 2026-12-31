import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';

// Hoisted env setup (before any imports)
vi.hoisted(() => {
  process.env.APP_BASE_URL = 'http://localhost:5173';
  process.env.QR_BASE_URL = 'http://localhost:5173';
  process.env.NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
  process.env.HORIZON_URL = 'http://127.0.0.1:65535';
  process.env.SOROBAN_RPC_URL = 'http://127.0.0.1:65535';
  process.env.DATABASE_URL = 'file:./test.db';
  process.env.JWT_SECRET = 'test-secret';
  process.env.JWT_EXPIRES_IN = '1h';
  process.env.ESCROW_CONTRACT_ID = 'C1234567890';
  process.env.FUNDING_SECRET_KEY = 'S1234567890';
  process.env.WEB_AUTH_HOME_DOMAIN = 'localhost';
  process.env.WEB_AUTH_DOMAIN = 'localhost';
  process.env.RESEND_API_KEY = 're_dummy_key_for_testing';
  process.env.EMAIL_FROM = 'test@example.com';
  process.env.FROM_EMAIL = 'test@example.com';
  return true;
});

// Mock config/env with .js extension
vi.mock('../config/env.js', () => ({
  env: {
    APP_BASE_URL: 'http://localhost:5173',
    QR_BASE_URL: 'http://localhost:5173',
    HORIZON_URL: 'http://127.0.0.1:65535',
    SOROBAN_RPC_URL: 'http://127.0.0.1:65535',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    ESCROW_CONTRACT_ID: 'C1234567890',
    FUNDING_SECRET_KEY: 'S1234567890',
    DATABASE_URL: 'file:./test.db',
    WEB_AUTH_HOME_DOMAIN: 'localhost',
    WEB_AUTH_DOMAIN: 'localhost',
    WEB_AUTH_SERVER_SECRET: 'test-secret',
    JWT_SECRET: 'test-secret',
    JWT_EXPIRES_IN: '1h',
    RESEND_API_KEY: 're_dummy_key_for_testing',
    USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    PAYOUT_SLIPPAGE_BPS: 100,
  },
}));

// Event creation is rate limited per IP; this file posts more events than one window allows.
vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});

// Mock email with .js extension
vi.mock('../lib/email.js', () => ({
  sendEmail: vi.fn().mockResolvedValue(undefined),
}));

// Mock db/tx with .js extension
vi.mock('../db/tx.js', () => ({
  withTx: vi.fn((fn: any) => fn({
    project: { create: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    qrEvent: { create: vi.fn(), upsert: vi.fn() },
    qrCode: { createMany: vi.fn(), findUnique: vi.fn().mockResolvedValue(null) },
    claimPass: { createMany: vi.fn() },
  })),
}));

// Mock Prisma client with .js extension
vi.mock('../db/client.js', () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    project: {
      create: vi.fn().mockResolvedValue({ id: 'mock-project-123', ownerWallet: 'OWNER_WALLET' }),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      findUniqueOrThrow: vi.fn().mockRejectedValue(new Error('Project not found')),
      update: vi.fn().mockResolvedValue({}),
    },
    qrProject: {
      create: vi.fn().mockResolvedValue({ id: 'mock-project-123' }),
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn().mockResolvedValue({}),
    },
    qrCode: {
      create: vi.fn().mockResolvedValue({ id: 'mock-code-123', code: 'TEST123' }),
      findUnique: vi.fn().mockResolvedValue(null), // Default to null (not found)
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    qrEvent: {
      create: vi.fn().mockResolvedValue({ id: 'mock-event-123' }),
      findUnique: vi.fn().mockResolvedValue(null),
      findUniqueOrThrow: vi.fn().mockRejectedValue(new Error('Event not found')),
      upsert: vi.fn().mockResolvedValue({ id: 'mock-event-123' }),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    envelope: {
      createMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    claimPassToken: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
    claimPass: {
      findUnique: vi.fn().mockResolvedValue(null),
      count: vi.fn().mockResolvedValue(0),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      aggregate: vi.fn().mockResolvedValue({ _sum: { reservedAmount: null } }),
    },
    contact: {
      findUnique: vi.fn().mockResolvedValue(null),
    },
    outbox: {
      create: vi.fn().mockResolvedValue({ id: 'mock-outbox-123' }),
    },
    // Deposit reservations: none (the delete route settles an unresolved one before it reads the ledger).
    eventDepositAttempt: {
      findMany: vi.fn().mockResolvedValue([]),
    },
  },
}));

// The deposit scan wraps the real one; delete and scan cases override what it finds.
vi.mock('../lib/funding.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/funding.js')>();
  return { ...actual, scanDeposits: vi.fn(actual.scanDeposits) };
});

// Mock requireAuth middleware with .js extension
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, res: any, next: any) => {
    // Bundle 4: Check for auth header
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'missing_token' });
    }

    // Extract wallet from token (simplified mock)
    const token = authHeader.replace('Bearer ', '');
    if (token === 'admin-token') {
      req.auth = { wallet: 'ADMIN_WALLET', role: 'admin' };
      req.wallet = { publicKey: 'ADMIN_WALLET' };
    } else if (token === 'owner-token') {
      req.auth = { wallet: 'OWNER_WALLET', role: undefined };
      req.wallet = { publicKey: 'OWNER_WALLET' };
    } else if (token === 'non-owner-token') {
      req.auth = { wallet: 'NON_OWNER_WALLET', role: undefined };
      req.wallet = { publicKey: 'NON_OWNER_WALLET' };
    } else {
      return res.status(401).json({ error: 'invalid_token' });
    }
    next();
  },
}));

import qrRoutes from '../routes/qr.js';
import { forgetAura } from '../lib/aura.js';
import { withTx } from '../db/tx.js';
import { HorizonUnavailableError, scanDeposits } from '../lib/funding.js';

// A valid ed25519 public key (the routes check StrKey, not just the leading G).
const VALID_WALLET = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';

/** QrEvent rows as the funding summary reads them; funded 6 XLM for a 2 x 3 XLM event by default. */
async function mockEventFunding(fundedAtomic: bigint) {
  const { prisma } = await import('../db/client.js');
  (prisma.qrEvent.findUnique as any).mockResolvedValue({
    id: 'event-123',
    projectId: 'test-project-123',
    poolSize: 2,
    amountAtomic: BigInt(30000000),
    fundedAtomic,
    paidAtomic: BigInt(0),
    refundedAtomic: BigInt(0),
    spentAtomic: BigInt(0),
    depositMemo: 'NG-ABCDEFGH23',
    deposits: [],
  });
}

const app = express();
app.use(express.json());
app.use('/api/qr', qrRoutes);

describe('QR API Routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Bundle 4: Auth tests
  describe('Authentication & Authorization', () => {
    it('should return 401 for unauthenticated POST /projects', async () => {
      const projectData = {
        name: 'Test Project',
        assetCode: 'XLM',
        budget: '100.50',
      };

      const response = await request(app)
        .post('/api/qr/projects')
        .send(projectData);

      expect(response.status).toBe(401);
      expect(response.body.error).toBe('missing_token');
    });

    it('should return 403 for non-owner GET /projects/:id', async () => {
      const { prisma } = await import('../db/client.js');

      // Mock project with different owner
      (prisma.project.findUnique as any).mockResolvedValueOnce({
        id: 'test-project-123',
        ownerWallet: 'OWNER_WALLET',
      });

      const response = await request(app)
        .get('/api/qr/projects/test-project-123')
        .set('Authorization', 'Bearer non-owner-token');

      expect(response.status).toBe(403);
      expect(response.body.error).toBe('forbidden');
    });

    it('should return 200 for owner GET /projects/:id', async () => {
      const { prisma } = await import('../db/client.js');

      // Mock project with matching owner (for ownership check)
      (prisma.project.findUnique as any).mockResolvedValueOnce({
        id: 'test-project-123',
        ownerWallet: 'OWNER_WALLET',
      });

      // Mock project with full details
      (prisma.project.findUnique as any).mockResolvedValueOnce({
        id: 'test-project-123',
        name: 'Test Project',
        ownerWallet: 'OWNER_WALLET',
        assetCode: 'XLM',
        budget: '100',
        recipients: [],
        qrEvent: null,
      });

      const response = await request(app)
        .get('/api/qr/projects/test-project-123')
        .set('Authorization', 'Bearer owner-token');

      expect(response.status).toBe(200);
    });

    it('should allow admin to access any project', async () => {
      const { prisma } = await import('../db/client.js');

      // Admins skip the ownership lookup, so the only read is the full project.
      (prisma.project.findUnique as any).mockResolvedValueOnce({
        id: 'test-project-123',
        name: 'Test Project',
        ownerWallet: 'OWNER_WALLET',
        assetCode: 'XLM',
        budget: '100',
        recipients: [],
        qrEvent: null,
      });

      const response = await request(app)
        .get('/api/qr/projects/test-project-123')
        .set('Authorization', 'Bearer admin-token');

      expect(response.status).toBe(200);
    });
  });

  describe('POST /api/qr/projects', () => {
    it('should create a standard project', async () => {
      const projectData = {
        name: 'Test Project',
        assetCode: 'XLM',
        budget: '100.50',
      };

      const response = await request(app)
        .post('/api/qr/projects')
        .set('Authorization', 'Bearer owner-token')
        .send(projectData);

      expect(response.status).toBe(200);
    });

    it('should validate required fields', async () => {
      const response = await request(app)
        .post('/api/qr/projects')
        .set('Authorization', 'Bearer owner-token')
        .send({});

      expect(response.status).toBe(400);
    });

    it('should validate asset code', async () => {
      const response = await request(app)
        .post('/api/qr/projects')
        .set('Authorization', 'Bearer owner-token')
        .send({
          name: 'Test',
          assetCode: 'INVALID',
          budget: '100',
        });

      expect(response.status).toBe(400);
    });

    it('should reject USDC (XLM-only mode)', async () => {
      const response = await request(app)
        .post('/api/qr/projects')
        .set('Authorization', 'Bearer owner-token')
        .send({
          name: 'Test',
          assetCode: 'USDC',
          budget: '100',
        });

      expect(response.status).toBe(400);
    });

    it('should validate budget format', async () => {
      const response = await request(app)
        .post('/api/qr/projects')
        .set('Authorization', 'Bearer owner-token')
        .send({
          name: 'Test',
          assetCode: 'XLM',
          budget: 'invalid-amount',
        });

      expect(response.status).toBe(400);
    });
  });

  describe('POST /api/qr/events', () => {
    it('should validate event data', async () => {
      const eventData = {
        projectId: 'test-project-id',
        startAt: new Date().toISOString(),
        endAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        eventType: 'POOL',
        poolSize: 100,
        amount: '25.50',
      };

      const response = await request(app)
        .post('/api/qr/events')
        .set('Authorization', 'Bearer owner-token')
        .send(eventData);

      // Returns 400 (validation error) or 404 (project not found)
      // The mocked DB returns validation error first
      expect(response.status).toBe(400);
    });

    it('should reject invalid event types', async () => {
      const response = await request(app)
        .post('/api/qr/events')
        .set('Authorization', 'Bearer owner-token')
        .send({
          projectId: 'test',
          startAt: new Date().toISOString(),
          endAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          eventType: 'INVALID',
          poolSize: 100,
          amount: '25',
        });

      expect(response.status).toBe(400);
    });

    it('should reject invalid pool size', async () => {
      const response = await request(app)
        .post('/api/qr/events')
        .set('Authorization', 'Bearer owner-token')
        .send({
          projectId: 'test',
          startAt: new Date().toISOString(),
          endAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          eventType: 'POOL',
          poolSize: 10000, // Exceeds max
          amount: '25',
        });

      expect(response.status).toBe(400);
    });
  });

  describe('Gift minimum and ticket invites', () => {
    it('refuses a gift below 1 XLM, which could never open a new wallet', async () => {
      const response = await request(app)
        .post('/api/qr/events')
        .set('Authorization', 'Bearer owner-token')
        .send({
          projectId: 'cjld2cjxh0000qzrmn831i7rn',
          startAt: new Date().toISOString(),
          endAt: new Date(Date.now() + 3600000).toISOString(),
          eventType: 'POOL',
          poolSize: 2,
          amount: '0.9999999',
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('amount_below_minimum');
    });

    it('refuses a ticket look the shared presentation schema does not allow', async () => {
      const response = await request(app)
        .post('/api/qr/events')
        .set('Authorization', 'Bearer owner-token')
        .send({
          projectId: 'cjld2cjxh0000qzrmn831i7rn',
          startAt: new Date().toISOString(),
          endAt: new Date(Date.now() + 3600000).toISOString(),
          eventType: 'POOL',
          poolSize: 2,
          amount: '3',
          presentation: { version: 1, assetVersion: 2, skin: 'coral', reveal: 'unfold', celebration: 'none' },
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('validation_failed');
    });

    /** An ASSIGNED event's ticket, owned by OWNER_WALLET. */
    async function assignedTicket(assignedContact: string | null) {
      const { prisma } = await import('../db/client.js');
      (prisma.project.findUnique as any).mockResolvedValue({ ownerWallet: 'OWNER_WALLET' });
      (prisma.qrEvent.findUnique as any).mockResolvedValue({
        id: 'event-123',
        projectId: 'test-project-123',
        eventType: 'ASSIGNED',
        amountAtomic: BigInt(30000000),
        startAt: new Date(),
        endAt: new Date(Date.now() + 3600000),
        timeZone: null,
        project: { name: 'Volunteer Night', assetCode: 'XLM' },
      });
      (prisma.qrCode as any).findFirst = vi.fn().mockResolvedValue({
        id: 'code-1',
        code: 'TICKET01',
        status: 'ACTIVE',
        assignedContact,
      });
    }
    const invite = () =>
      request(app)
        .post('/api/qr/events/event-123/invites')
        .set('Authorization', 'Bearer owner-token')
        .send({ email: 'guest@example.com', codeId: 'code-1' });

    it('refuses to re-address an ASSIGNED ticket, which would drop its wallet lock', async () => {
      await assignedTicket('contact-1');
      const response = await invite();
      expect(response.status).toBe(409);
      expect(response.body.error).toBe('code_assigned');
    });

    it('refuses to email an unbound ticket of an ASSIGNED event, which could otherwise reach several addresses', async () => {
      await assignedTicket(null);
      const { withTx } = await import('../db/tx.js');
      const before = (withTx as any).mock.calls.length;

      const response = await invite();

      expect(response.status).toBe(409);
      expect(response.body.error).toBe('assigned_event_no_invites');
      expect((withTx as any).mock.calls.length).toBe(before); // nothing addressed or queued
    });
  });

  describe('skins on POST /api/qr/events need the owner\'s Aura Points', () => {
    const look = (skin: string) => ({ version: 1, assetVersion: 1, skin, reveal: 'instant', celebration: 'none' });
    const createEvent = (presentation?: object) =>
      request(app)
        .post('/api/qr/events')
        .set('Authorization', 'Bearer owner-token')
        .send({
          projectId: 'cjld2cjxh0000qzrmn831i7rn',
          startAt: new Date().toISOString(),
          endAt: new Date(Date.now() + 3600000).toISOString(),
          eventType: 'POOL',
          poolSize: 2,
          amount: '3',
          ...(presentation ? { presentation } : {}),
        });

    /** A QR project owned by OWNER_WALLET, whose payouts have delivered `gifts` gifts; `writes` when the save goes through. */
    async function ownerWithGifts(gifts: number, writes = true) {
      forgetAura();
      const { prisma } = await import('../db/client.js');
      const { withTx } = await import('../db/tx.js');
      (prisma.project.findUnique as any).mockResolvedValue({ ownerWallet: 'OWNER_WALLET' });
      (prisma.project.findUniqueOrThrow as any).mockResolvedValue({
        id: 'cjld2cjxh0000qzrmn831i7rn',
        kind: 'QR_EVENT',
        status: 'DRAFT',
        budget: '100',
        ownerWallet: 'OWNER_WALLET',
        qrEvent: null,
      });
      (prisma.$queryRaw as any).mockResolvedValue([{ delivered: BigInt(gifts) }]);
      const create = vi.fn(async ({ data }: any) => ({ id: 'event-1', ...data }));
      if (writes) {
        (withTx as any).mockImplementationOnce((fn: any) => fn({ $queryRaw: vi.fn().mockResolvedValue([]), qrEvent: { create } }));
      }
      return { prisma, create };
    }

    it('refuses a locked skin with the exact body', async () => {
      await ownerWithGifts(0, false);
      const response = await createEvent(look('holoBlue'));
      expect(response.status).toBe(403);
      expect(response.body).toEqual({
        error: 'skin_locked',
        message: 'This skin unlocks at 10 Aura Points; the project owner has 0.',
        skinId: 'holoBlue',
        minAuraPoints: 10,
        auraPoints: 0,
      });
    });

    it('accepts the skin once enough gifts were delivered', async () => {
      const { create } = await ownerWithGifts(1);
      const response = await createEvent(look('holoBlue'));
      expect(response.status).toBe(200);
      expect(create.mock.calls[0][0].data.metadata.presentation.skin).toBe('holoBlue');
    });

    it('always accepts a free skin, and an event without a presentation, without reading Aura Points', async () => {
      const { prisma } = await ownerWithGifts(0);
      expect((await createEvent(look('coral'))).status).toBe(200);
      await ownerWithGifts(0);
      expect((await createEvent()).status).toBe(200);
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/qr/:code', () => {
    it('should return 404 for non-existent code', async () => {
      const response = await request(app).get('/api/qr/NONEXISTENT123');

      expect(response.status).toBe(404);
      expect(response.body.error).toBe('code_not_found');
    });

    it('should accept valid code format', async () => {
      const response = await request(app).get('/api/qr/ABC123XY');

      // Returns 404 for non-existent code
      expect(response.status).toBe(404);
    });
  });

  // Walk 3.2: "Event not open ... right now" was all a late guest read.
  describe('GET /api/qr/:code says when the event starts or ended, by the server clock', () => {
    const read = async (event: object, projectStatus = 'ACTIVE') => {
      const { prisma } = await import('../db/client.js');
      (prisma.qrCode.findUnique as any).mockResolvedValueOnce({
        id: 'code-late', eventId: 'evt-late', code: 'LATETICKET', status: 'ACTIVE', assignedContact: null, metadata: null, claimPass: null,
        qrEvent: {
          id: 'evt-late', projectId: 'p-late', eventType: 'DIRECT', poolSize: 2, amountAtomic: 30_000_000n, redeemed: 0, metadata: null,
          fundedAtomic: 0n, refundedAtomic: 0n, spentAtomic: 0n, graceMinutes: 0, redemptionEndsAt: null,
          project: { id: 'p-late', name: 'Volunteer Night', status: projectStatus, assetCode: 'XLM' }, ...event,
        },
      });
      const { startsAt, endedAt } = (await request(app).get('/api/qr/LATETICKET')).body;
      return { startsAt, endedAt };
    };
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000);

    it('before the start: startsAt; after the end: endedAt; between them, also when the host ended it early: neither', async () => {
      const [soon, later] = [at(30), at(90)];
      expect(await read({ startAt: soon, endAt: later })).toEqual({ startsAt: soon.toISOString(), endedAt: undefined });
      const [before, over] = [at(-90), at(-30)];
      expect(await read({ startAt: before, endAt: over })).toEqual({ startsAt: undefined, endedAt: over.toISOString() });
      expect(await read({ startAt: before, endAt: later })).toEqual({ startsAt: undefined, endedAt: undefined });
      expect(await read({ startAt: before, endAt: later }, 'ENDED')).toEqual({ startsAt: undefined, endedAt: undefined });
    });
  });

  // Walk 1.1: the guest learns on opening a ticket, not after typing an address.
  describe('GET /api/qr/:code says whether a gift is still free', () => {
    const XLM = 10_000_000n;
    const row = (event: object = {}, over: object = {}) => ({
      id: 'code-free', eventId: 'evt-free', code: 'FREETICKET', status: 'ACTIVE', assignedContact: null, metadata: null, claimPass: null,
      qrEvent: {
        id: 'evt-free', projectId: 'p-free', eventType: 'POOL', poolSize: 2, amountAtomic: 3n * XLM, redeemed: 1, metadata: null,
        fundedAtomic: 6n * XLM, refundedAtomic: 0n, spentAtomic: 3n * XLM, graceMinutes: 0, redemptionEndsAt: null,
        startAt: new Date(Date.now() - 60_000), endAt: new Date(Date.now() + 3_600_000),
        project: { id: 'p-free', name: 'Volunteer Night', status: 'ACTIVE', assetCode: 'XLM' }, ...event,
      },
      ...over,
    });
    const read = async (ticket: unknown, held = '0') => {
      const { prisma } = await import('../db/client.js');
      (prisma.qrCode.findUnique as any).mockResolvedValueOnce(ticket);
      (prisma.claimPass.aggregate as any).mockClear();
      (prisma.claimPass.aggregate as any).mockResolvedValueOnce({ _sum: { reservedAmount: held } });
      const { body } = await request(app).get('/api/qr/FREETICKET');
      const asked = (prisma.claimPass.aggregate as any).mock.calls.length;
      (prisma.claimPass.aggregate as any).mockReset().mockResolvedValue({ _sum: { reservedAmount: null } });
      return { active: body.active, giftFree: body.giftFree, asked };
    };

    it('one of two gifts left: free; held by a saved spot, or collected: not', async () => {
      expect(await read(row())).toEqual({ active: true, giftFree: true, asked: 1 });
      expect(await read(row(), '3')).toEqual({ active: true, giftFree: false, asked: 1 });
      expect(await read(row({ spentAtomic: 6n * XLM }))).toEqual({ active: true, giftFree: false, asked: 1 });
      // More money than the event's gifts need opens no further gift.
      expect(await read(row({ spentAtomic: 6n * XLM, fundedAtomic: 60n * XLM }))).toEqual({ active: true, giftFree: false, asked: 1 });
    });

    it('a ticket that cannot be claimed anyway says nothing about it and asks nothing', async () => {
      expect(await read(row({ endAt: new Date(Date.now() - 1000) }))).toEqual({ active: false, giftFree: undefined, asked: 0 });
      expect(await read(row({}, { status: 'RESERVED' }))).toEqual({ active: false, giftFree: undefined, asked: 0 });
    });
  });

  // Walk 2.9: a new ticket must never take the number of an old one.
  describe('GET /api/qr/projects/:id lists the tickets oldest first', () => {
    it('asks for them in the order they were made', async () => {
      const { prisma } = await import('../db/client.js');
      (prisma.project.findUnique as any).mockResolvedValueOnce({ ownerWallet: 'OWNER_WALLET' }).mockResolvedValueOnce(null);
      (prisma.project.findUnique as any).mockClear();
      await request(app).get('/api/qr/projects/p-order').set('Authorization', 'Bearer owner-token');
      const read = (prisma.project.findUnique as any).mock.calls.map(([q]: any) => q.include?.qrEvent?.include?.codes).filter(Boolean);
      expect(read).toEqual([{ orderBy: { id: 'asc' } }]);
    });
  });

  describe('POST /api/qr/claim', () => {
    it('should validate claim data', async () => {
      const response = await request(app).post('/api/qr/claim').send({
        code: 'ABC123XY',
        wallet: VALID_WALLET,
      });

      // Returns 404 invalid_code when QR code not found
      expect(response.status).toBe(404);
      expect(response.body.error).toBe('invalid_code');
    });

    it('should reject invalid wallet address', async () => {
      const response = await request(app).post('/api/qr/claim').send({
        code: 'ABC123XY',
        wallet: 'invalid-wallet',
      });

      expect(response.status).toBe(400);
    });

    it('should reject a G address whose checksum is wrong', async () => {
      const response = await request(app).post('/api/qr/claim').send({
        code: 'ABC123XY',
        wallet: 'GCKFBEIYTKP7GX6ICBQ7VEVZR7B35XLSZHPRWIQSYJ2XUWQ7MJLHK274',
      });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('invalid_wallet');
    });

    it('should reject short codes', async () => {
      const response = await request(app).post('/api/qr/claim').send({
        code: 'ABC',
        wallet: VALID_WALLET,
      });

      expect(response.status).toBe(400);
    });
  });

  describe('draft projects: PATCH and DELETE /api/qr/projects/:id', () => {
    const PROJECT = 'ckdraftproject0000000001';
    type Facts = {
      exists?: boolean;
      status?: string;
      event?: boolean;
      fundedAtomic?: bigint;
      deposits?: number;
      payouts?: number;
      usedTickets?: number;
      passes?: number;
      sentRecipients?: number;
      invites?: number;
    };
    /** A transaction client holding one project with these facts; records what it was asked to change. */
    function draft(facts: Facts = {}) {
      const f = { exists: true, status: 'DRAFT', event: true, fundedAtomic: 0n, deposits: 0, payouts: 0, usedTickets: 0, passes: 0, sentRecipients: 0, invites: 0, ...facts };
      const tx = {
        $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
          const sql = strings.join('?');
          if (sql.includes('FROM "Project"')) return f.exists ? [{ id: PROJECT }] : [];
          if (sql.includes('qr_invite')) return [{ invites: BigInt(f.invites) }];
          return [];
        }),
        project: {
          findUnique: vi.fn().mockResolvedValue({
            id: PROJECT,
            name: 'Draft',
            budget: '6',
            status: f.status,
            ownerWallet: 'OWNER_WALLET',
            qrEvent: f.event
              ? { id: 'event-1', poolSize: 2, amountAtomic: 30000000n, fundedAtomic: f.fundedAtomic, _count: { deposits: f.deposits } }
              : null,
            _count: { claimPasses: f.passes },
          }),
          update: vi.fn(async ({ data }: any) => ({ id: PROJECT, status: 'DRAFT', ...data })),
          delete: vi.fn().mockResolvedValue({}),
        },
        outbox: { count: vi.fn().mockResolvedValue(f.payouts) },
        qrCode: { count: vi.fn().mockResolvedValue(f.usedTickets), deleteMany: vi.fn().mockResolvedValue({ count: 2 }) },
        recipient: { count: vi.fn().mockResolvedValue(f.sentRecipients), deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
        qrEvent: { delete: vi.fn().mockResolvedValue({}) },
        // No deposit reservation holds this draft.
        eventDepositAttempt: { findMany: vi.fn().mockResolvedValue([]), deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
        studioConversion: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
        studioQuoteReply: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      };
      vi.mocked(withTx).mockImplementationOnce((fn: any) => fn(tx));
      return tx;
    }
    async function owned() {
      const { prisma } = await import('../db/client.js');
      (prisma.project.findUnique as any).mockResolvedValueOnce({ ownerWallet: 'OWNER_WALLET' });
    }
    const del = (token = 'owner-token', id = PROJECT) => request(app).delete('/api/qr/projects/' + id).set('Authorization', 'Bearer ' + token);
    const patch = (body: unknown) =>
      request(app).patch('/api/qr/projects/' + PROJECT).set('Authorization', 'Bearer ' + 'owner-token').send(body as object);

    it('deletes an unfunded draft with its tickets, event and recipients in one transaction', async () => {
      await owned();
      const tx = draft();
      const response = await del();
      expect(response.status).toBe(200);
      expect(response.body).toEqual({ deleted: true, projectId: PROJECT });
      expect(tx.qrCode.deleteMany).toHaveBeenCalledWith({ where: { eventId: 'event-1' } });
      expect(tx.qrEvent.delete).toHaveBeenCalledWith({ where: { id: 'event-1' } });
      expect(tx.recipient.deleteMany).toHaveBeenCalledWith({ where: { projectId: PROJECT } });
      expect(tx.project.delete).toHaveBeenCalledWith({ where: { id: PROJECT } });
      // The rows are locked before anything is decided.
      expect(String(tx.$queryRaw.mock.calls[0][0].join('?'))).toContain('FOR UPDATE');
    });

    describe('the ledger is checked for a payment carrying the memo first (finding 1)', () => {
      // Each case uses its own project: the ledger check is throttled per project.
      let projects = 0;
      const withMemo = async (id = 'ckmemoproject' + ++projects) => {
        const { prisma } = await import('../db/client.js');
        const { Keypair } = await import('@stellar/stellar-sdk');
        process.env.DISTRIBUTION_SECRET = Keypair.random().secret();
        (prisma.project.findUnique as any)
          .mockResolvedValueOnce({ ownerWallet: 'OWNER_WALLET' })
          .mockResolvedValueOnce({
            id: PROJECT,
            status: 'DRAFT',
            ownerWallet: 'OWNER_WALLET',
            createdAt: new Date(),
            qrEvent: { id: 'event-1', depositMemo: 'NG-ABCDEFGH23', fundedAtomic: 0n },
          });
        return id;
      };
      const scan = (found: number, refused: number, recorded: number, complete = true) =>
        vi.mocked(scanDeposits).mockResolvedValueOnce({ found, refused, recorded, complete });
      afterEach(() => {
        delete process.env.DISTRIBUTION_SECRET;
      });

      it.each([
        ['funded', [1, 0, 1, true]],
        ['funded', [1, 0, 0, true]],
        ['deposit_found', [1, 1, 0, true]],
        ['deposits_unverified', [0, 0, 0, false]],
      ] as const)('refuses with %s and deletes nothing', async (reason, [found, refused, recorded, complete]) => {
        const id = await withMemo();
        scan(found, refused, recorded, complete);
        const response = await del('owner-token', id);
        expect(response.status).toBe(409);
        expect(response.body).toMatchObject({ error: 'project_not_deletable', reason });
        expect(withTx).not.toHaveBeenCalled();
      });

      it('fails closed with 502 when Horizon cannot be read', async () => {
        const id = await withMemo();
        vi.mocked(scanDeposits).mockRejectedValueOnce(new HorizonUnavailableError());
        const response = await del('owner-token', id);
        expect([response.status, response.body.error]).toEqual([502, 'horizon_unavailable']);
        expect(withTx).not.toHaveBeenCalled();
      });

      it('deletes when the whole history since the project began holds no such payment', async () => {
        const id = await withMemo();
        scan(0, 0, 0, true);
        const tx = draft();
        expect((await del('owner-token', id)).status).toBe(200);
        expect(vi.mocked(scanDeposits).mock.calls[0][1]).toMatchObject({ eventId: 'event-1', memo: 'NG-ABCDEFGH23', ownerWallet: 'OWNER_WALLET' });
        expect(tx.project.delete).toHaveBeenCalled();
      });

      it('shares the scan endpoint\'s per-project window: a second check within 15 seconds is 429 scan_throttled', async () => {
        const id = await withMemo();
        scan(1, 1, 0, true); // refused: a payment the rules reject sits under the memo
        expect((await del('owner-token', id)).body.reason).toBe('deposit_found');
        await withMemo(id);
        const again = await del('owner-token', id);
        expect(again.status).toBe(429);
        expect(again.body).toEqual({
          error: 'scan_throttled',
          message: `This project was checked a moment ago; try again in ${again.body.retryAfterSeconds} seconds`,
          retryAfterSeconds: again.body.retryAfterSeconds,
        });
        expect(again.body.retryAfterSeconds).toBeGreaterThan(0);
        expect(Number(again.headers['retry-after'])).toBe(again.body.retryAfterSeconds);
        // The scan endpoint answers the same inside the window, and Horizon was read once.
        const { prisma } = await import('../db/client.js');
        (prisma.project.findUnique as any)
          .mockResolvedValueOnce({ ownerWallet: 'OWNER_WALLET' })
          .mockResolvedValueOnce({ id, ownerWallet: 'OWNER_WALLET', createdAt: new Date(), qrEvent: { id: 'event-1', depositMemo: 'NG-ABCDEFGH23' } });
        const scanAgain = await request(app).post('/api/qr/projects/' + id + '/deposits/scan').set('Authorization', 'Bearer owner-token');
        expect([scanAgain.status, scanAgain.body.error]).toEqual([429, 'scan_throttled']);
        expect(scanDeposits).toHaveBeenCalledTimes(1);
        expect(withTx).not.toHaveBeenCalled();
      });

      it('needs no look at the ledger when no memo was ever issued', async () => {
        await owned();
        draft({ event: false });
        expect((await del()).status).toBe(200);
        expect(scanDeposits).not.toHaveBeenCalled();
      });
    });

    it('deletes a draft the wizard left without an event', async () => {
      await owned();
      const tx = draft({ event: false });
      expect((await del()).status).toBe(200);
      expect(tx.qrEvent.delete).not.toHaveBeenCalled();
      expect(tx.project.delete).toHaveBeenCalled();
    });

    it.each([
      ['not_draft', { status: 'ACTIVE' }],
      ['funded', { fundedAtomic: 60000000n }],
      ['funded', { deposits: 1 }],
      ['payouts_recorded', { payouts: 1 }],
      ['tickets_used', { usedTickets: 1 }],
      ['gifts_sent', { passes: 1 }],
      ['gifts_sent', { sentRecipients: 1 }],
      ['gifts_sent', { invites: 1 }],
    ] as const)('refuses with 409 project_not_deletable (%s) and deletes nothing', async (reason, facts) => {
      await owned();
      const tx = draft(facts as Facts);
      const response = await del();
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ error: 'project_not_deletable', reason });
      expect(response.body.message).toMatch(/^This project cannot be deleted\. /);
      expect(tx.project.delete).not.toHaveBeenCalled();
      expect(tx.qrCode.deleteMany).not.toHaveBeenCalled();
    });

    it('refuses someone else and answers 404 for a project that is gone', async () => {
      await owned();
      const forbidden = await del('non-owner-token');
      expect([forbidden.status, forbidden.body.error]).toEqual([403, 'forbidden']);
      await owned();
      draft({ exists: false });
      const missing = await del();
      expect([missing.status, missing.body.error]).toEqual([404, 'project_not_found']);
    });

    it('renames a draft and changes its budget', async () => {
      await owned();
      const tx = draft();
      const response = await patch({ name: '  Spring party ', budget: '9' });
      expect(response.status).toBe(200);
      expect(tx.project.update).toHaveBeenCalledWith({ where: { id: PROJECT }, data: { name: 'Spring party', budget: '9' } });
      expect(response.body.project).toMatchObject({ id: PROJECT, name: 'Spring party', budget: '9' });
    });

    it('refuses a budget below what the event needs, and an empty or malformed change', async () => {
      await owned();
      const tx = draft();
      const low = await patch({ budget: '5' }); // 2 tickets x 3 XLM need 6
      expect([low.status, low.body.error]).toEqual([400, 'budget_exceeded']);
      expect(low.body.message).toContain('6 XLM');
      expect(tx.project.update).not.toHaveBeenCalled();
      for (const body of [{}, { budget: 'lots' }, { name: '' }]) {
        const response = await patch(body);
        expect([response.status, response.body.error]).toEqual([400, 'validation_failed']);
        expect(typeof response.body.message).toBe('string');
      }
    });

    it.each([
      ['not_draft', { status: 'ENDED' }],
      ['funded', { fundedAtomic: 10000000n }],
      ['gifts_sent', { sentRecipients: 2 }],
    ] as const)('refuses an edit with 409 project_not_editable (%s)', async (reason, facts) => {
      await owned();
      const tx = draft(facts as Facts);
      const response = await patch({ name: 'Renamed' });
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ error: 'project_not_editable', reason });
      expect(response.body.message).toMatch(/^This project can no longer be edited\. /);
      expect(tx.project.update).not.toHaveBeenCalled();
    });
  });

  describe('project routes: a missing project is 404, someone else\'s is 403', () => {
    const routes: Array<[string, string]> = [
      ['get', '/api/qr/projects/ckmissing000000000000001'],
      ['get', '/api/qr/projects/ckmissing000000000000001/funding'],
      ['post', '/api/qr/projects/ckmissing000000000000001/activate'],
      ['post', '/api/qr/projects/ckmissing000000000000001/end'],
      ['post', '/api/qr/projects/ckmissing000000000000001/refund'],
      ['post', '/api/qr/projects/ckmissing000000000000001/deposits'],
      ['get', '/api/qr/projects/ckmissing000000000000001/claim-passes'],
      ['post', '/api/qr/projects/ckmissing000000000000001/deposits/scan'],
      ['patch', '/api/qr/projects/ckmissing000000000000001'],
      ['delete', '/api/qr/projects/ckmissing000000000000001'],
    ];
    it.each(routes)('%s %s answers 404 project_not_found for a project that does not exist', async (method, path) => {
      const { prisma } = await import('../db/client.js');
      (prisma.project.findUnique as any).mockResolvedValueOnce(null);
      const response = await (request(app) as any)[method](path).set('Authorization', 'Bearer owner-token').send({ name: 'x' });
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: 'project_not_found', message: 'Project not found' });
    });
    it.each(routes)('%s %s answers 403 forbidden for someone else\'s project', async (method, path) => {
      const { prisma } = await import('../db/client.js');
      (prisma.project.findUnique as any).mockResolvedValueOnce({ ownerWallet: 'OWNER_WALLET' });
      const response = await (request(app) as any)[method](path).set('Authorization', 'Bearer non-owner-token').send({ name: 'x' });
      expect([response.status, response.body.error]).toEqual([403, 'forbidden']);
    });
  });

  describe('POST /api/qr/projects/:id/deposits/scan', () => {
    async function project(id: string) {
      const { prisma } = await import('../db/client.js');
      (prisma.project.findUnique as any)
        .mockResolvedValueOnce({ ownerWallet: 'OWNER_WALLET' })
        .mockResolvedValueOnce({ id, ownerWallet: 'OWNER_WALLET', createdAt: new Date(), qrEvent: { id: 'event-123', depositMemo: 'NG-ABCDEFGH23' } });
      await mockEventFunding(60000000n);
      // The float needs what every event still owes; Horizon itself is unreachable here, so the float is null.
      (prisma.qrEvent as any).aggregate = vi.fn().mockResolvedValue({ _sum: { fundedAtomic: 0n, paidAtomic: 0n, refundedAtomic: 0n } });
      (prisma.outbox as any).findMany = vi.fn().mockResolvedValue([]);
    }
    const scanRoute = (id: string) => request(app).post('/api/qr/projects/' + id + '/deposits/scan').set('Authorization', 'Bearer owner-token');
    beforeEach(async () => {
      const { Keypair } = await import('@stellar/stellar-sdk');
      process.env.DISTRIBUTION_SECRET = Keypair.random().secret();
    });
    afterEach(() => {
      delete process.env.DISTRIBUTION_SECRET;
    });

    it('records what it finds and answers the funding; a second scan within 15 seconds is throttled', async () => {
      await project('scan-project-1');
      vi.mocked(scanDeposits).mockResolvedValueOnce({ found: 1, refused: 0, recorded: 1, complete: true });
      const first = await scanRoute('scan-project-1');
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({ recorded: 1, found: 1, refused: 0, complete: true, funding: { fundedAtomic: '60000000' } });
      expect(vi.mocked(scanDeposits).mock.calls[0][1]).toMatchObject({ eventId: 'event-123', memo: 'NG-ABCDEFGH23', ownerWallet: 'OWNER_WALLET' });

      await project('scan-project-1');
      const again = await scanRoute('scan-project-1');
      expect([again.status, again.body.error]).toEqual([429, 'scan_throttled']);
      expect(again.body.retryAfterSeconds).toBeGreaterThan(0);
      expect(Number(again.headers['retry-after'])).toBe(again.body.retryAfterSeconds);
      expect(scanDeposits).toHaveBeenCalledTimes(1);
    });

    it('answers 502 and records nothing when Horizon cannot be read', async () => {
      await project('scan-project-2');
      vi.mocked(scanDeposits).mockRejectedValueOnce(new HorizonUnavailableError());
      const response = await scanRoute('scan-project-2');
      expect(response.status).toBe(502);
      expect(response.body).toEqual({ error: 'horizon_unavailable', message: 'Could not read the Stellar network; nothing was recorded' });
    });
  });

  describe('an ended event sends no invites and adds no tickets', () => {
    const endedEvent = { id: 'event-ended', projectId: 'p-ended', eventType: 'POOL', poolSize: 2, project: { id: 'p-ended', status: 'ENDED', ownerWallet: 'OWNER_WALLET' } };
    async function owner() {
      const { prisma } = await import('../db/client.js');
      (prisma.project.findUnique as any).mockResolvedValueOnce({ ownerWallet: 'OWNER_WALLET' });
      return prisma;
    }

    it('refuses more codes with 409 project_ended', async () => {
      const prisma = await owner();
      (prisma.qrEvent.findUniqueOrThrow as any).mockResolvedValueOnce(endedEvent);
      const response = await request(app).post('/api/qr/events/event-ended/codes').set('Authorization', 'Bearer owner-token').send({ count: 2 });
      expect(response.status).toBe(409);
      expect(response.body).toEqual({ error: 'project_ended', message: 'This event has ended, so it can no longer send invites or add tickets' });
      expect(withTx).not.toHaveBeenCalled();
    });

    it('refuses an invite with 409 project_ended before looking at the ticket', async () => {
      const prisma = await owner();
      (prisma.qrEvent.findUnique as any).mockResolvedValueOnce(endedEvent);
      (prisma.qrCode as any).findFirst = vi.fn();
      const response = await request(app)
        .post('/api/qr/events/event-ended/invites')
        .set('Authorization', 'Bearer owner-token')
        .send({ email: 'guest@example.test', codeId: 'ckcode000000000000000001' });
      expect([response.status, response.body.error]).toEqual([409, 'project_ended']);
      expect((prisma.qrCode as any).findFirst).not.toHaveBeenCalled();
      expect(prisma.outbox.create).not.toHaveBeenCalled();
    });
  });

  // Walk 1.3: past the end time the host has not ended the event yet; its guests would only see that it is over.
  describe('after the event\'s end time no invites go out and no tickets are added', () => {
    const OVER = { error: 'event_over', message: "The event's end time has passed, so no more tickets can be made or emailed. Saved spots keep their own times." };
    const event = (over: object = {}) => ({
      id: 'event-over', projectId: 'p-over', eventType: 'POOL', poolSize: 2, graceMinutes: 0, startAt: new Date(Date.now() - 7_200_000), endAt: new Date(Date.now() - 1000),
      project: { id: 'p-over', status: 'ACTIVE', ownerWallet: 'OWNER_WALLET' }, ...over,
    });
    const send = (path: string, body: object) => request(app).post('/api/qr/events/event-over/' + path).set('Authorization', 'Bearer owner-token').send(body);
    const invite = { email: 'guest@example.test', codeId: 'ckcode000000000000000001' };

    it.each([
      ['active', event()],
      // The grace period is for claims already on their way, not for new guests.
      ['in its grace period', event({ graceMinutes: 60 })],
      ['never activated', event({ project: { id: 'p-over', status: 'FUNDED', ownerWallet: 'OWNER_WALLET' } })],
    ])('an event %s refuses both with 409 event_over and changes nothing', async (_when, row) => {
      const { prisma } = await import('../db/client.js');
      (prisma.project.findUnique as any).mockResolvedValueOnce({ ownerWallet: 'OWNER_WALLET' }).mockResolvedValueOnce({ ownerWallet: 'OWNER_WALLET' });
      (prisma.qrEvent.findUniqueOrThrow as any).mockResolvedValueOnce(row);
      (prisma.qrEvent.findUnique as any).mockResolvedValueOnce(row);
      (prisma.qrCode as any).findFirst = vi.fn();
      const codes = await send('codes', { count: 2 });
      expect([codes.status, codes.body]).toEqual([409, OVER]);
      const invited = await send('invites', invite);
      expect([invited.status, invited.body]).toEqual([409, OVER]);
      expect(withTx).not.toHaveBeenCalled();
      expect((prisma.qrCode as any).findFirst).not.toHaveBeenCalled();
      (prisma.project.findUnique as any).mockReset().mockResolvedValue(null);
    });
  });

  describe('POST /api/qr/projects/:id/end on an event that already ended', () => {
    it('answers with the current project and changes nothing', async () => {
      const { prisma } = await import('../db/client.js');
      (prisma.project.findUnique as any)
        .mockResolvedValueOnce({ ownerWallet: 'OWNER_WALLET' })
        .mockResolvedValueOnce({ id: 'p-ended', kind: 'QR_EVENT', status: 'ENDED', ownerWallet: 'OWNER_WALLET', qrEvent: null });
      const response = await request(app).post('/api/qr/projects/p-ended/end').set('Authorization', 'Bearer owner-token');
      expect(response.status).toBe(200);
      expect(response.body.project).toMatchObject({ id: 'p-ended', status: 'ENDED' });
      expect(prisma.project.update).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/qr/projects with an Idempotency-Key', () => {
    const body = { name: 'Lost response party', assetCode: 'XLM', budget: '6' };
    const post = (payload: object, key?: string) => {
      const req = request(app).post('/api/qr/projects').set('Authorization', 'Bearer owner-token');
      return (key ? req.set('Idempotency-Key', key) : req).send(payload);
    };
    async function projects() {
      const { prisma } = await import('../db/client.js');
      let n = 0;
      (prisma.project.create as any).mockImplementation(async ({ data }: any) => ({ id: 'created-' + ++n, ...data }));
      (prisma.project.findUnique as any).mockImplementation(async ({ where }: any) => ({ id: where.id, ...body, status: 'DRAFT' }));
      return prisma.project.create as any;
    }

    it('creates one project for a key and returns that same project when the request is repeated', async () => {
      const create = await projects();
      const first = await post(body, 'wizard-key-0001');
      const again = await post(body, 'wizard-key-0001');
      expect([first.status, again.status]).toEqual([200, 200]);
      expect(again.body.project.id).toBe(first.body.project.id);
      expect(again.headers['idempotent-replayed']).toBe('true');
      expect(create).toHaveBeenCalledTimes(1);
      // Without a key, or with another key, each request creates.
      await post(body);
      await post(body, 'wizard-key-0002');
      expect(create).toHaveBeenCalledTimes(3);
    });

    it('accepts the key in the body and settles two racing requests on one project', async () => {
      const create = await projects();
      const [a, b] = await Promise.all([
        post({ ...body, idempotencyKey: 'wizard-race-01' }),
        post({ ...body, idempotencyKey: 'wizard-race-01' }),
      ]);
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(a.body.project.id).toBe(b.body.project.id);
      expect(create).toHaveBeenCalledTimes(1);
    });

    it('refuses a key reused for a different project, and a malformed key', async () => {
      await projects();
      await post(body, 'wizard-key-0003');
      const reused = await post({ ...body, name: 'Another party' }, 'wizard-key-0003');
      expect([reused.status, reused.body.error]).toEqual([409, 'idempotency_key_reused']);
      const bad = await post(body, 'short');
      expect([bad.status, bad.body.error]).toEqual([400, 'invalid_idempotency_key']);
    });
  });

  describe('GET /api/qr/settings', () => {
    const CIRCLE = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    const settings = () => request(app).get('/api/qr/settings');

    afterEach(() => { vi.unstubAllEnvs(); });

    it.each([
      [undefined, false], ['false', false], ['true', true],
    ] as const)('answers the full public settings without sign-in, cacheable for a minute (VERIFIED_NAMES=%s)', async (setting, verifiedNames) => {
      vi.stubEnv('VERIFIED_NAMES', setting);
      vi.stubEnv('BOUND_GIFTS', undefined); // the other optional field, whatever the suite was started with
      const response = await settings();
      expect(response.status).toBe(200);
      expect(response.headers['cache-control']).toBe('public, max-age=60');
      // This file's Horizon is on loopback: the local simulator.
      expect(response.body).toEqual({
        network: 'simulated',
        newWalletMinAtomic: '30000000',
        minGiftAtomic: '10000000',
        usdcPayouts: false,
        studioUsdcFunding: false,
        usdc: null,
        pointsPerGift: 10,
        boundGifts: false,
        verifiedNames,
      });
    });

    it('says whether a gift to a wallet can be made: false by default, true only with the setting on, and no other field changes', async () => {
      // The answer without this field: the six fields that were there before it, and the usernames and USDC funding fields that came beside it.
      const before = { network: 'simulated', newWalletMinAtomic: '30000000', minGiftAtomic: '10000000', usdcPayouts: false, usdc: null, pointsPerGift: 10, verifiedNames: false, studioUsdcFunding: false };
      vi.stubEnv('VERIFIED_NAMES', undefined); // whatever the suite was started with
      const saved = process.env.BOUND_GIFTS;
      try {
        delete process.env.BOUND_GIFTS;
        const off = (await settings()).body;
        expect(off.boundGifts).toBe(false);
        process.env.BOUND_GIFTS = 'true';
        const on = (await settings()).body;
        expect(on.boundGifts).toBe(true);
        for (const answer of [off, on]) {
          const rest = { ...answer };
          delete rest.boundGifts;
          expect(rest).toEqual(before);
          expect(Object.keys(answer).sort()).toEqual([...Object.keys(before), 'boundGifts'].sort());
        }
        // Exactly "true", as the routes that make a bound gift read it (lib/bound-gift.ts).
        for (const other of ['false', 'TRUE', '1', 'yes', '']) {
          process.env.BOUND_GIFTS = other;
          expect((await settings()).body.boundGifts, other).toBe(false);
        }
      } finally {
        if (saved === undefined) delete process.env.BOUND_GIFTS;
        else process.env.BOUND_GIFTS = saved;
      }
    });

    it('names Testnet for a public Horizon and offers USDC only while its switch is on', async () => {
      const horizon = process.env.HORIZON_URL;
      process.env.HORIZON_URL = 'https://horizon-testnet.stellar.org';
      process.env.USDC_PAYOUTS = 'true';
      try {
        const response = await settings();
        expect(response.body).toMatchObject({ network: 'testnet', usdcPayouts: true, usdc: { code: 'USDC', issuer: CIRCLE } });
      } finally {
        process.env.HORIZON_URL = horizon;
        delete process.env.USDC_PAYOUTS;
      }
    });

    it('takes the new-wallet minimum from the same setting the claim refusal uses', async () => {
      process.env.MIN_XLM_ACTIVATION = '5';
      try {
        expect((await settings()).body.newWalletMinAtomic).toBe('50000000');
      } finally {
        delete process.env.MIN_XLM_ACTIVATION;
      }
    });
  });

  describe('GET /api/qr/payout-options', () => {
    const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    /** Asks for the options of ticket TICKET01, a 3 XLM gift (the lookup is mocked once, only when it will run). */
    async function options(address: string, query: Record<string, string> = { code: 'TICKET01' }, found = true) {
      const { prisma } = await import('../db/client.js');
      if (found && query.code && address !== 'bad') {
        (prisma.qrCode.findUnique as any).mockResolvedValueOnce({ qrEvent: { amountAtomic: 30000000n, eventType: 'POOL' } });
      }
      return request(app).get('/api/qr/payout-options').query({ address, ...query });
    }
    const usdcLine = {
      asset_type: 'credit_alphanum4',
      asset_code: 'USDC',
      asset_issuer: USDC_ISSUER,
      balance: '0.0000000',
      limit: '922337203685.4775807',
      buying_liabilities: '0.0000000',
      is_authorized: true,
    };
    /** Horizon with this account record, and a strict-send quote of 0.75 USDC for 3 XLM. */
    function horizon(balances: unknown[]) {
      return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: any) => {
        const url = String(input);
        const body = url.includes('/paths/strict-send?')
          ? {
              _embedded: {
                records: [
                  { destination_asset_code: 'USDC', destination_asset_issuer: USDC_ISSUER, destination_amount: '0.7500000', path: [] },
                ],
              },
            }
          : { id: VALID_WALLET, sequence: '1', balances: [{ asset_type: 'native', balance: '10.0000000' }, ...balances], data: {} };
        return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
      });
    }
    async function withUsdc<T>(fn: () => Promise<T>): Promise<T> {
      process.env.USDC_PAYOUTS = 'true';
      const { forgetQuotes } = await import('../lib/payout-assets.js');
      forgetQuotes();
      try {
        return await fn();
      } finally {
        delete process.env.USDC_PAYOUTS;
      }
    }

    it('refuses a bad address, and needs a real ticket or gift link (finding 3)', async () => {
      const badChecksum = await options('GCKFBEIYTKP7GX6ICBQ7VEVZR7B35XLSZHPRWIQSYJ2XUWQ7MJLHK274', { code: 'TICKET01' }, false);
      expect([badChecksum.status, badChecksum.body.error]).toEqual([400, 'invalid_wallet']);
      const none = await options(VALID_WALLET, { amountAtomic: '30000000' }, false);
      expect([none.status, none.body.error]).toEqual([400, 'gift_required']);
      const invalid: Record<string, string>[] = [{ code: 'NOSUCHCODE' }, { code: '<bad>' }, { token: 'f'.repeat(64) }, { token: 'short' }];
      for (const query of invalid) {
        const response = await options(VALID_WALLET, query, false);
        expect([response.status, response.body.error]).toEqual([404, 'gift_not_found']);
      }
    });

    it('quotes only the gift\'s own amount: a ticket\'s, or a gift link\'s, never a free amount', async () => {
      const ticket = await options(VALID_WALLET, { code: 'TICKET01', amountAtomic: '1' });
      expect(ticket.body.amountAtomic).toBe('30000000');
      const { prisma } = await import('../db/client.js');
      (prisma.claimPass.findUnique as any).mockResolvedValueOnce({ reservedAmount: { toString: () => '5' } });
      const pass = await options(VALID_WALLET, { token: 'a'.repeat(64) }, false);
      expect([pass.status, pass.body.amountAtomic]).toEqual([200, '50000000']);
      (prisma.qrCode.findUnique as any).mockResolvedValueOnce({ qrEvent: { amountAtomic: 90000000n, eventType: 'DIRECT' } });
      const direct = await options(VALID_WALLET, { code: 'LEDGER01' }, false);
      expect([direct.status, direct.body.error]).toEqual([404, 'gift_not_found']); // a project total is not one gift
    });

    it('quotes at most five different addresses per gift in five minutes; addresses already seen keep working', async () => {
      const { Keypair } = await import('@stellar/stellar-sdk');
      const spy = horizon([usdcLine]);
      const accountReads = () => spy.mock.calls.filter(([input]) => String(input).includes('/accounts/')).length;
      try {
        await withUsdc(async () => {
          const addresses = Array.from({ length: 6 }, () => Keypair.random().publicKey());
          for (const address of addresses.slice(0, 5)) expect((await options(address, { code: 'LIMIT001' })).status).toBe(200);
          const reads = accountReads();
          const sixth = await options(addresses[5], { code: 'LIMIT001' });
          expect([sixth.status, sixth.body.error]).toEqual([429, 'too_many_addresses']);
          expect(sixth.body.message).toContain(`try again in ${sixth.body.retryAfterSeconds} seconds`);
          expect(sixth.body.retryAfterSeconds).toBeGreaterThan(0);
          expect(Number(sixth.headers['retry-after'])).toBe(sixth.body.retryAfterSeconds);
          expect(accountReads()).toBe(reads); // refused before any Horizon read
          expect((await options(addresses[0], { code: 'LIMIT001' })).status).toBe(200); // already seen: from the cache
          expect(accountReads()).toBe(reads);
          expect((await options(addresses[5], { code: 'LIMIT002' })).status).toBe(200); // another gift has its own allowance
        });
      } finally {
        spy.mockRestore();
      }
    });

    it('names Stellar Testnet as the price source only on a public Horizon', async () => {
      const horizonUrl = process.env.HORIZON_URL;
      process.env.HORIZON_URL = 'https://horizon-testnet.stellar.org';
      try {
        const response = await options(VALID_WALLET, { code: 'NETWORK01' });
        expect([response.body.network, response.body.pricesAreTestnet]).toEqual(['testnet', true]);
      } finally {
        process.env.HORIZON_URL = horizonUrl;
      }
    });

    it('applies no address limit while USDC is off, when no Horizon read is made', async () => {
      const { Keypair } = await import('@stellar/stellar-sdk');
      for (let i = 0; i < 6; i++) expect((await options(Keypair.random().publicKey(), { code: 'LIMIT003' })).status).toBe(200);
    });

    it('reads an address from Horizon at most once in about 15 seconds', async () => {
      const spy = horizon([usdcLine]);
      try {
        await withUsdc(async () => {
          await options(VALID_WALLET);
          await options(VALID_WALLET);
        });
        const urls = spy.mock.calls.map(([input]) => String(input));
        expect(urls.filter((url) => url.includes('/accounts/'))).toHaveLength(1);
        expect(urls.filter((url) => url.includes('/paths/strict-send'))).toHaveLength(1);
      } finally {
        spy.mockRestore();
      }
    });

    it('offers XLM only, without asking Horizon, while USDC_PAYOUTS is off', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');
      try {
        const response = await options(VALID_WALLET);
        expect(response.status).toBe(200);
        // This file's Horizon is on loopback: the local simulator, whose prices are simulated (not Testnet's).
        expect(response.body).toEqual({
          amountAtomic: '30000000',
          options: [
            { asset: 'XLM', available: true },
            { asset: 'USDC', available: false, reason: 'unavailable' },
          ],
          usdc: { code: 'USDC', issuer: USDC_ISSUER },
          network: 'simulated',
          pricesAreTestnet: false,
        });
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('does not offer USDC to a wallet without the trustline', async () => {
      const spy = horizon([]);
      try {
        const response = await withUsdc(() => options(VALID_WALLET));
        expect(response.body.options[1]).toEqual({ asset: 'USDC', available: false, reason: 'no_trustline' });
      } finally {
        spy.mockRestore();
      }
    });

    it('offers USDC with the estimate and the promised minimum (1% under) to a trusting wallet', async () => {
      const spy = horizon([usdcLine]);
      try {
        const response = await withUsdc(() => options(VALID_WALLET));
        expect(response.body.options[1]).toMatchObject({
          asset: 'USDC',
          available: true,
          estimateAtomic: '7500000',
          minReceiveAtomic: '7425000',
        });
        expect(Date.parse(response.body.options[1].quotedAt)).not.toBeNaN();
      } finally {
        spy.mockRestore();
      }
    });

    it('treats Horizon trouble as USDC not offered right now', async () => {
      const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('slow down', { status: 429 }));
      try {
        const response = await withUsdc(() => options(VALID_WALLET));
        expect(response.status).toBe(200);
        expect(response.body.options).toEqual([
          { asset: 'XLM', available: true },
          { asset: 'USDC', available: false, reason: 'unavailable' },
        ]);
      } finally {
        spy.mockRestore();
      }
    });

    it('accepts only XLM or USDC as the asset a guest receives', async () => {
      const response = await request(app).post('/api/qr/claim').send({ code: 'ABC123XY', wallet: VALID_WALLET, receiveAsset: 'BTC' });
      expect(response.status).toBe(400);
    });
  });

  describe('POST /api/qr/projects/:id/activate', () => {
    it('should return 401 when unauthenticated', async () => {
      const response = await request(app).post('/api/qr/projects/test-project-123/activate');
      expect(response.status).toBe(401);
    });

    it('should return 403 for non-owner', async () => {
      const { prisma } = await import('../db/client.js');

      (prisma.project.findUnique as any).mockImplementation((args: any) => {
        if (args?.select?.ownerWallet) return { ownerWallet: 'OWNER_WALLET' };
        return {
          id: 'test-project-123',
          kind: 'QR_EVENT',
          status: 'DRAFT',
          ownerWallet: 'OWNER_WALLET',
          qrEvent: { id: 'event-123' },
        };
      });

      const response = await request(app)
        .post('/api/qr/projects/test-project-123/activate')
        .set('Authorization', 'Bearer non-owner-token');

      expect(response.status).toBe(403);
      expect(response.body.error).toBe('forbidden');
    });

    it('should refuse activation until verified deposits cover the event', async () => {
      const { prisma } = await import('../db/client.js');

      (prisma.project.findUnique as any).mockImplementation((args: any) => {
        if (args?.select?.ownerWallet) return { ownerWallet: 'OWNER_WALLET' };
        return {
          id: 'test-project-123',
          kind: 'QR_EVENT',
          status: 'DRAFT',
          ownerWallet: 'OWNER_WALLET',
          qrEvent: { id: 'event-123' },
        };
      });
      await mockEventFunding(BigInt(20000000));

      const response = await request(app)
        .post('/api/qr/projects/test-project-123/activate')
        .set('Authorization', 'Bearer owner-token');

      expect(response.status).toBe(409);
      expect(response.body.error).toBe('funding_required');
      expect(response.body.funding.shortfallAtomic).toBe('40000000');
      expect(prisma.project.update).not.toHaveBeenCalled();
    });

    it('should activate a QR project for owner', async () => {
      const { prisma } = await import('../db/client.js');
      await mockEventFunding(BigInt(60000000));

      (prisma.project.findUnique as any).mockImplementation((args: any) => {
        if (args?.select?.ownerWallet) return { ownerWallet: 'OWNER_WALLET' };
        return {
          id: 'test-project-123',
          kind: 'QR_EVENT',
          status: 'DRAFT',
          ownerWallet: 'OWNER_WALLET',
          qrEvent: { id: 'event-123' },
        };
      });

      (prisma.project.update as any).mockResolvedValueOnce({
        id: 'test-project-123',
        kind: 'QR_EVENT',
        status: 'ACTIVE',
        ownerWallet: 'OWNER_WALLET',
        qrEvent: { id: 'event-123' },
      });

      const response = await request(app)
        .post('/api/qr/projects/test-project-123/activate')
        .set('Authorization', 'Bearer owner-token');

      expect(response.status).toBe(200);
      expect(response.body.project.status).toBe('ACTIVE');
    });

    it('should return 400 for non-QR projects', async () => {
      const { prisma } = await import('../db/client.js');

      (prisma.project.findUnique as any).mockImplementation((args: any) => {
        if (args?.select?.ownerWallet) return { ownerWallet: 'OWNER_WALLET' };
        return {
          id: 'test-project-123',
          kind: 'STANDARD',
          status: 'DRAFT',
          ownerWallet: 'OWNER_WALLET',
          qrEvent: null,
        };
      });

      const response = await request(app)
        .post('/api/qr/projects/test-project-123/activate')
        .set('Authorization', 'Bearer owner-token');

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('not_qr_event');
    });

    it('should be idempotent when already ACTIVE', async () => {
      const { prisma } = await import('../db/client.js');

      (prisma.project.findUnique as any).mockImplementation((args: any) => {
        if (args?.select?.ownerWallet) return { ownerWallet: 'OWNER_WALLET' };
        return {
          id: 'test-project-123',
          kind: 'QR_EVENT',
          status: 'ACTIVE',
          ownerWallet: 'OWNER_WALLET',
          qrEvent: { id: 'event-123' },
        };
      });

      const response = await request(app)
        .post('/api/qr/projects/test-project-123/activate')
        .set('Authorization', 'Bearer owner-token');

      expect(response.status).toBe(200);
      expect(prisma.project.update).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/qr/projects/:id/deposits', () => {
    async function asOwnerOfQrEvent() {
      const { prisma } = await import('../db/client.js');
      (prisma.project.findUnique as any).mockImplementation((args: any) => {
        if (args?.select?.ownerWallet) return { ownerWallet: 'OWNER_WALLET' };
        return { id: 'test-project-123', kind: 'QR_EVENT', ownerWallet: 'OWNER_WALLET', qrEvent: { id: 'event-123' } };
      });
    }
    const post = (body: unknown) =>
      request(app)
        .post('/api/qr/projects/test-project-123/deposits')
        .set('Authorization', 'Bearer owner-token')
        .send(body as object);

    it('rejects anything but a 64-character hex hash', async () => {
      await asOwnerOfQrEvent();
      const response = await post({ txHash: 'abc' });
      expect(response.status).toBe(400);
      expect(response.body.error).toBe('invalid_tx_hash');
    });

    it('answers 503 when no distribution account is configured', async () => {
      await asOwnerOfQrEvent();
      const response = await post({ txHash: 'a'.repeat(64) });
      expect(response.status).toBe(503);
      expect(response.body.error).toBe('distribution_not_configured');
    });

    it('fails closed with 502 when Horizon cannot be reached', async () => {
      const { prisma } = await import('../db/client.js');
      await asOwnerOfQrEvent();
      (prisma as any).eventDeposit = { findUnique: vi.fn().mockResolvedValue(null) };
      const { Keypair } = await import('@stellar/stellar-sdk');
      process.env.DISTRIBUTION_SECRET = Keypair.random().secret();
      const offline = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));
      try {
        const response = await post({ txHash: 'b'.repeat(64) });
        expect(response.status).toBe(502);
        expect(response.body.error).toBe('horizon_unavailable');
      } finally {
        offline.mockRestore();
        delete process.env.DISTRIBUTION_SECRET;
      }
    });
  });

  describe('Rate Limiting', () => {
    it('should apply rate limits to endpoints', async () => {
      // This would need actual rate limit testing
      // For now, just verify endpoints exist
      const endpoints = ['/api/qr/projects', '/api/qr/events', '/api/qr/claim'];

      for (const endpoint of endpoints) {
        const response = await request(app).post(endpoint).send({});
        expect(response.status).not.toBe(404); // Route exists
      }
    });
  });

  // The projects list must count like the project page (rehearsal defects 5, 8a and 8b): expired and
  // confirmed gifts for Standard projects; valid saved spots and the server's own window status for QR events.
  describe('GET /api/qr/projects gives the counts the project page uses', () => {
    const HOUR = 3_600_000;
    type Mocks = { expiredRows?: unknown[]; redeemed?: unknown[]; confirmed?: unknown[]; savedRows?: unknown[] };
    /** Installs the extra Prisma reads the list makes, runs the request, and removes them again. */
    async function listWith(projects: unknown[], mocks: Mocks = {}) {
      const { prisma } = await import('../db/client.js');
      const db = prisma as any;
      const fns = {
        recipientGroupBy: vi.fn().mockResolvedValue(mocks.expiredRows ?? []),
        recipientFindMany: vi.fn().mockResolvedValue(mocks.redeemed ?? []),
        outboxFindMany: vi.fn().mockResolvedValue(mocks.confirmed ?? []),
        passGroupBy: vi.fn().mockResolvedValue(mocks.savedRows ?? []),
      };
      db.recipient = { groupBy: fns.recipientGroupBy, findMany: fns.recipientFindMany };
      db.outbox.findMany = fns.outboxFindMany;
      db.claimPass.groupBy = fns.passGroupBy;
      (prisma.project.findMany as any).mockResolvedValueOnce(projects);
      try {
        const response = await request(app).get('/api/qr/projects').set('Authorization', 'Bearer owner-token');
        expect(response.status).toBe(200);
        return { byId: Object.fromEntries(response.body.projects.map((p: any) => [p.id, p])), fns, prisma };
      } finally {
        delete db.recipient;
        delete db.outbox.findMany;
        delete db.claimPass.groupBy;
      }
    }
    const standard = (id: string, recipients: number) => ({
      id, kind: 'STANDARD', name: id, status: 'ACTIVE', ownerWallet: 'OWNER_WALLET', _count: { recipients },
      qrEvent: { id: 'l-' + id, eventType: 'DIRECT', redeemed: 2, amountAtomic: BigInt(90000000), paidAtomic: BigInt(30000000), _count: { codes: 0 } },
    });
    const event = (id: string, over: { status?: string; startAt: number; endAt: number; graceMinutes?: number; redemptionEndsAt?: number }) => ({
      id, kind: 'QR_EVENT', name: id, status: over.status ?? 'ACTIVE', ownerWallet: 'OWNER_WALLET', _count: { recipients: 0 },
      qrEvent: {
        id: 'e-' + id, eventType: 'POOL', generated: 3, redeemed: 1, amountAtomic: BigInt(30000000), paidAtomic: BigInt(0), _count: { codes: 3 },
        startAt: new Date(over.startAt), endAt: new Date(over.endAt), graceMinutes: over.graceMinutes ?? 0,
        redemptionEndsAt: over.redemptionEndsAt === undefined ? null : new Date(over.redemptionEndsAt),
      },
    });

    it('Standard: expired gifts by the page\'s rule, and opened only once the payout is confirmed; changes nothing', async () => {
      const before = Date.now();
      const { byId, fns, prisma } = await listWith([standard('std-1', 3), standard('std-2', 1)], {
        expiredRows: [{ projectId: 'std-1', _count: { _all: 1 } }],
        // Two gifts claimed in std-1, but only one payout confirmed so far.
        redeemed: [{ projectId: 'std-1', claimPassId: 'p1' }, { projectId: 'std-1', claimPassId: 'p2' }],
        confirmed: [{ dedupeKey: 'qr_payout:p1' }],
      });
      expect([byId['std-1'].expiredGifts, byId['std-1'].paidGifts, byId['std-2'].expiredGifts, byId['std-2'].paidGifts]).toEqual([1, 1, 0, 0]);
      expect(byId['std-1']).not.toHaveProperty('windowStatus');
      const { where } = fns.recipientGroupBy.mock.calls[0][0];
      expect(where.projectId).toEqual({ in: ['std-1', 'std-2'] });
      expect(where.OR).toEqual([
        { claimPassId: null, status: 'EXPIRED' },
        { claimPass: { is: { status: 'EXPIRED' } } },
        { claimPass: { is: { status: 'ISSUED', expiresAt: { lt: expect.any(Date) } } } },
      ]);
      const cutoff = where.OR[2].claimPass.is.expiresAt.lt.getTime();
      expect(cutoff).toBeGreaterThanOrEqual(before);
      expect(cutoff).toBeLessThanOrEqual(Date.now());
      expect(fns.outboxFindMany.mock.calls[0][0].where).toEqual({ type: 'QR_PAYOUT', confirmedAt: { not: null }, dedupeKey: { in: ['qr_payout:p1', 'qr_payout:p2'] } });
      expect(fns.passGroupBy).not.toHaveBeenCalled();
      // Read-only: listing projects expires no pass and releases no ticket.
      expect(prisma.claimPass.updateMany).not.toHaveBeenCalled();
      expect(prisma.qrCode.updateMany).not.toHaveBeenCalled();
    });

    // Walk 1.9: "Funded" counts verified deposits less what went back, against the gifts as they are now.
    it('says for a project that is not sent or activated whether its money covers it, and never for a sent or ended one', async () => {
      const XLM = 10_000_000n;
      const row = (id: string, kind: 'STANDARD' | 'QR_EVENT', status: string, ledger: { gifts?: bigint; of?: bigint; funded: bigint; refunded?: bigint } | null) => ({
        id, kind, name: id, status, ownerWallet: 'OWNER_WALLET', _count: { recipients: 2 },
        qrEvent: ledger && {
          id: 'l-' + id, eventType: kind === 'STANDARD' ? 'DIRECT' : 'POOL', poolSize: Number(ledger.gifts ?? 1n), amountAtomic: (ledger.of ?? 6n) * XLM,
          fundedAtomic: ledger.funded * XLM, refundedAtomic: (ledger.refunded ?? 0n) * XLM, redeemed: 0, paidAtomic: 0n, _count: { codes: 0 },
          startAt: new Date(Date.now() - HOUR), endAt: new Date(Date.now() + HOUR), graceMinutes: 0, redemptionEndsAt: null,
        },
      });
      const { byId, fns } = await listWith(
        [
          row('paid', 'STANDARD', 'DRAFT', { funded: 6n }),
          row('part', 'STANDARD', 'DRAFT', { funded: 5n }),
          row('refunded', 'STANDARD', 'DRAFT', { funded: 6n, refunded: 6n }),
          row('one more recipient since', 'STANDARD', 'DRAFT', { funded: 6n }),
          row('not prepared', 'STANDARD', 'DRAFT', null),
          row('sent', 'STANDARD', 'ACTIVE', { funded: 6n }),
          row('event paid', 'QR_EVENT', 'FUNDED', { gifts: 2n, of: 3n, funded: 6n }),
          row('event short', 'QR_EVENT', 'DRAFT', { gifts: 2n, of: 3n, funded: 3n }),
          row('event ended', 'QR_EVENT', 'ENDED', { gifts: 2n, of: 3n, funded: 6n }),
        ],
        { expiredRows: [{ projectId: 'paid', _sum: { amount: '6' }, _count: { _all: 0 } }, { projectId: 'one more recipient since', _sum: { amount: '9' }, _count: { _all: 0 } }] },
      );
      expect(Object.fromEntries(Object.entries(byId).map(([id, p]) => [id, (p as any).paidFor]))).toEqual({
        paid: true, part: false, refunded: false, 'one more recipient since': false, 'not prepared': false, sent: undefined,
        'event paid': true, 'event short': false, 'event ended': undefined,
      });
      expect((byId.paid as any).status).toBe('DRAFT'); // what is stored stays
      // Only the rows whose ledger is covered need their recipients added up.
      expect(fns.recipientGroupBy.mock.calls.at(-1)![0]).toEqual({ by: ['projectId'], where: { projectId: { in: ['paid', 'one more recipient since'] } }, _sum: { amount: true } });
    });

    it('QR events: valid saved spots, and the window status from the server: open, grace, closed, ended by the host', async () => {
      const now = Date.now();
      const { byId, fns } = await listWith(
        [
          event('open', { startAt: now - HOUR, endAt: now + HOUR }),
          event('grace', { startAt: now - 2 * HOUR, endAt: now - 5 * 60_000, graceMinutes: 15, redemptionEndsAt: now + 24 * HOUR }),
          event('closed', { startAt: now - 3 * HOUR, endAt: now - HOUR, graceMinutes: 15, redemptionEndsAt: now + 24 * HOUR }),
          event('host-ended', { status: 'ENDED', startAt: now - HOUR, endAt: now + HOUR }),
          { id: 'draft', kind: 'QR_EVENT', name: 'draft', status: 'DRAFT', ownerWallet: 'OWNER_WALLET', _count: { recipients: 0 }, qrEvent: null },
        ],
        { savedRows: [{ projectId: 'grace', _count: { _all: 1 } }, { projectId: 'closed', _count: { _all: 1 } }] },
      );
      expect(['open', 'grace', 'closed', 'host-ended'].map((id) => [byId[id].windowStatus, byId[id].savedSpots])).toEqual([
        ['active', 0],
        ['grace', 1],
        ['redemption-only', 1],
        ['ended', 0],
      ]);
      expect(byId.draft).not.toHaveProperty('windowStatus');
      expect(byId.open.qrEvent.paidAtomic).toBe('0');
      const { where } = fns.passGroupBy.mock.calls[0][0];
      expect(where).toEqual({ projectId: { in: ['open', 'grace', 'closed', 'host-ended'] }, status: 'ISSUED', expiresAt: { gte: expect.any(Date) } });
      expect(fns.recipientGroupBy).not.toHaveBeenCalled();
    });

    it('QR events: the simulator\'s clock, not the real one, decides that an event has closed', async () => {
      const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
      const { join } = await import('node:path');
      const { tmpdir } = await import('node:os');
      const dir = mkdtempSync(join(tmpdir(), 'novagift-clock-'));
      const saved = { clock: process.env.NOVAGIFT_TEST_CLOCK, file: process.env.NOVAGIFT_CLOCK_FILE, env: process.env.NODE_ENV };
      writeFileSync(join(dir, 'clock'), String(3 * HOUR)); // business time is 3 hours ahead
      Object.assign(process.env, { NOVAGIFT_TEST_CLOCK: '1', NOVAGIFT_CLOCK_FILE: join(dir, 'clock'), NODE_ENV: 'test' });
      try {
        const now = Date.now();
        // In real time the event is still open for another hour; by the shifted clock it closed two hours ago.
        const { byId, fns } = await listWith([event('moved', { startAt: now - HOUR, endAt: now + HOUR, redemptionEndsAt: now + 5 * 24 * HOUR })]);
        expect(byId.moved.windowStatus).toBe('redemption-only');
        expect(fns.passGroupBy.mock.calls[0][0].where.expiresAt.gte.getTime()).toBeGreaterThanOrEqual(now + 3 * HOUR - 1000);
      } finally {
        for (const [key, value] of [['NOVAGIFT_TEST_CLOCK', saved.clock], ['NOVAGIFT_CLOCK_FILE', saved.file], ['NODE_ENV', saved.env]] as const) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  // Regression: /:code must not shadow /projects
  describe('Route ordering (/:code vs /projects)', () => {
    it('GET /projects without auth returns 401 missing_token, not 404 code_not_found', async () => {
      const response = await request(app).get('/api/qr/projects');
      expect(response.status).toBe(401);
      expect(response.body.error).toBe('missing_token');
    });

    it('GET /projects with auth returns 200 + projects array', async () => {
      const { prisma } = await import('../db/client.js');
      (prisma.project.findMany as any).mockResolvedValueOnce([]);

      const response = await request(app)
        .get('/api/qr/projects')
        .set('Authorization', 'Bearer owner-token');

      expect(response.status).toBe(200);
      expect(response.body).toHaveProperty('projects');
      expect(Array.isArray(response.body.projects)).toBe(true);
    });

    it('GET /:code still reaches the code handler after reordering', async () => {
      const response = await request(app).get('/api/qr/ABCD1234');
      expect(response.status).toBe(404);
      expect(response.body.error).toBe('code_not_found');
    });
  });
});
