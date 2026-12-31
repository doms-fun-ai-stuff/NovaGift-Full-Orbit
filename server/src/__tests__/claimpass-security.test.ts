/**
 * ClaimPass Security Tests
 *
 * Tests for Phase 1 hardening:
 * - Resend expired pass returns 400 pass_expired
 * - XLM unfunded wallet guard returns 400 wallet_not_activated
 * - AFTER_EVENT mode blocks redemption during event
 * - Double-claim protection (TOCTOU)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import express from 'express';

// Mock fetch for Horizon account check
global.fetch = vi.fn();
// Horizon's answers to the destination check; a fresh Response each call, since a body reads once.
const horizonAccount = async () => Response.json({ data: {} });
const horizonMissing = async () => Response.json({ status: 404 }, { status: 404 });

// Mock env config to avoid Zod validation errors
vi.mock('../config/env', () => ({
  env: {
    APP_BASE_URL: 'http://localhost:5173',
    QR_BASE_URL: 'http://localhost:5173',
    HORIZON_URL: 'https://horizon-testnet.stellar.org',
    SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    ESCROW_CONTRACT_ID: 'C1234567890',
    FUNDING_SECRET_KEY: 'S1234567890',
    DATABASE_URL: 'file:./test.db',
    WEB_AUTH_HOME_DOMAIN: 'localhost',
    WEB_AUTH_DOMAIN: 'localhost',
    JWT_SECRET: 'test-secret',
    JWT_EXPIRES_IN: '1h',
  },
}));

// Mock email to avoid actual email sending
vi.mock('../lib/email', () => ({
  sendEmail: vi.fn().mockResolvedValue(undefined),
}));

// Mock Prisma - define inline to avoid hoisting issues
vi.mock('../db/client', () => {
  const mockPrismaClaimPass = {
    findUnique: vi.fn(),
    updateMany: vi.fn(),
    aggregate: vi.fn(),
    count: vi.fn(),
    update: vi.fn(),
  };

  const mockPrismaQrCode = {
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  };

  const mockPrismaQrEvent = {
    update: vi.fn(),
    updateMany: vi.fn(),
  };

  const mockPrismaOutbox = {
    create: vi.fn(),
  };

  return {
    prisma: {
      $transaction: vi.fn((fn: any) =>
        fn({
          claimPass: mockPrismaClaimPass,
          qrCode: mockPrismaQrCode,
          qrEvent: mockPrismaQrEvent,
          outbox: mockPrismaOutbox,
          project: { findUnique: vi.fn() },
        })
      ),
      claimPass: mockPrismaClaimPass,
      qrCode: mockPrismaQrCode,
      qrEvent: mockPrismaQrEvent,
      outbox: mockPrismaOutbox,
      project: { findUnique: vi.fn() },
    },
  };
});

vi.mock('../db/tx', () => {
  const mockPrismaClaimPass = {
    findUnique: vi.fn(),
    updateMany: vi.fn(),
    aggregate: vi.fn(),
    count: vi.fn(),
    update: vi.fn(),
  };

  const mockPrismaQrCode = {
    findUnique: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  };

  const mockPrismaQrEvent = {
    update: vi.fn(),
    updateMany: vi.fn(),
  };

  const mockPrismaOutbox = {
    create: vi.fn(),
  };

  const mockPrismaClaimPassToken = {
    findUnique: vi.fn(),
    update: vi.fn(),
  };

  return {
    withTx: vi.fn((fn: any) =>
      fn({
        claimPass: mockPrismaClaimPass,
        claimPassToken: mockPrismaClaimPassToken,
        qrCode: mockPrismaQrCode,
        qrEvent: mockPrismaQrEvent,
        outbox: mockPrismaOutbox,
        project: { findUnique: vi.fn() },
        contact: { findUnique: vi.fn() },
      })
    ),
  };
});

// A valid ed25519 public key: the routes now refuse addresses that fail StrKey checks.
const GUEST_WALLET = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';

// The event row the spend gate reads under its lock (SELECT ... FOR UPDATE).
function lockedEventRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'event-123',
    projectId: 'project-123',
    poolSize: 10,
    amountAtomic: BigInt(50000000),
    fundedAtomic: BigInt(500000000),
    refundedAtomic: BigInt(0),
    spentAtomic: BigInt(0),
    ...overrides,
  };
}
// The booking locks are acquired after the wallet lookup.
function bookingRows(overrides: Record<string, unknown> = {}) {
  return vi.fn()
    .mockResolvedValueOnce([{ status: 'ACTIVE', assetCode: 'XLM' }])
    .mockResolvedValueOnce([lockedEventRow({
      eventType: 'POOL', startAt: new Date('2020-01-01'), endAt: new Date('2030-12-31'),
      graceMinutes: 30, ...overrides,
    })])
    .mockResolvedValueOnce([{ status: 'ACTIVE', assignedContact: null }]);
}

const noPassesHeld = () => vi.fn().mockResolvedValue({ _sum: { reservedAmount: null } });

// Import after mocks
import { prisma } from '../db/client.js';
import { withTx } from '../db/tx.js';
import { mintSession } from '../lib/jwt.js';
import qrRoutes from '../routes/qr.js';

const app = express();
app.use(express.json());
app.use('/api/qr', qrRoutes);
/** The host asks for a guest's link again. */
function hostResend(id: string) {
  vi.stubEnv('JWT_SECRET', 'test-secret');
  (prisma.project.findUnique as any).mockResolvedValue({ ownerWallet: GUEST_WALLET });
  return request(app).post(`/api/qr/projects/${id}/claim-passes/${id}/resend`).set('Authorization', 'Bearer ' + mintSession(GUEST_WALLET));
}

describe('ClaimPass Security', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: account exists
    (global.fetch as any).mockImplementation(horizonAccount);
  });

  describe('Resend Expired Pass', () => {
    it('should return 400 pass_expired when pass is expired', async () => {
      const now = new Date();
      const pastDate = new Date(now.getTime() - 24 * 60 * 60 * 1000); // Yesterday

      // Configure withTx mock for this test
      (withTx as any).mockImplementation(async (fn: any) => {
        const mockTx = {
          qrCode: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
          claimPass: {
            findUnique: vi.fn().mockResolvedValue({
              id: 'clxyz1234567890abcdef', // Valid CUID-like ID
              projectId: 'clxyz1234567890abcdef',
              status: 'EXPIRED',
              email: 'test@example.com',
              expiresAt: pastDate,
              reservedAmount: '10',
              project: {
                id: 'clxyz1234567890abcdef',
                name: 'Test Project',
                assetCode: 'XLM',
                qrEvent: {
                  id: 'clxyz1234567890event1',
                  startAt: new Date('2025-01-01'),
                  endAt: new Date('2025-01-02'),
                  redemptionEndsAt: pastDate,
                  redemptionMode: 'AFTER_EVENT',
                },
              },
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
        };
        return fn(mockTx);
      });

      const response = await hostResend('clxyz1234567890abcdef');

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('pass_expired');
      expect(response.body.message).toBe('This Claim Pass has expired.');
    });

    it('should return 400 pass_redeemed when pass is already redeemed', async () => {
      (withTx as any).mockImplementation(async (fn: any) => {
        const mockTx = {
          qrCode: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
          claimPass: {
            findUnique: vi.fn().mockResolvedValue({
              id: 'clxyz1234567890abcdef',
              projectId: 'clxyz1234567890abcdef',
              status: 'REDEEMED',
              email: 'test@example.com',
              project: {
                id: 'clxyz1234567890abcdef',
                qrEvent: {
                  id: 'clxyz1234567890event1',
                },
              },
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
        };
        return fn(mockTx);
      });

      const response = await hostResend('clxyz1234567890abcdef');

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('pass_redeemed');
      expect(response.body.message).toBe('This Claim Pass was already redeemed.');
    });
  });

  describe('XLM Unfunded Wallet Guard', () => {
    it('should return 400 wallet_not_activated for unfunded wallet with small amount', async () => {
      // Mock Horizon to return 404 (account not found)
      (global.fetch as any).mockImplementation(horizonMissing);

      // Use dates relative to now to ensure event is active
      const now = new Date();
      const startAt = new Date(now.getTime() - 60 * 60 * 1000); // 1 hour ago
      const endAt = new Date(now.getTime() + 24 * 60 * 60 * 1000); // 1 day from now

      (withTx as any).mockImplementation(async (fn: any) => {
        const mockTx = {
          qrCode: {
            findUnique: vi.fn().mockResolvedValue({
              id: 'clxyz1234567890code01',
              code: 'TEST1234',
              status: 'ACTIVE',
              qrEvent: {
                id: 'clxyz1234567890event1',
                eventType: 'POOL',
                startAt,
                endAt,
                amountAtomic: BigInt(10000000), // 1 XLM (less than 3 XLM min)
                graceMinutes: 30,
                poolSize: 100,
                redeemed: 0,
                project: {
                  id: 'clxyz1234567890abcdef',
                  assetCode: 'XLM',
                  status: 'ACTIVE',
                },
              },
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          claimPass: {
            count: vi.fn().mockResolvedValue(0),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
          qrEvent: {
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          contact: {
            findUnique: vi.fn().mockResolvedValue(null),
          },
        };
        return fn(mockTx);
      });

      const response = await request(app).post('/api/qr/claim').send({
        code: 'TEST1234',
        wallet: GUEST_WALLET,
      });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('wallet_not_activated');
      // The refusal names the minimum a new wallet needs and what the guest can do (bug bash m3).
      expect(response.body.message).toBe(
        'This wallet does not exist on Stellar yet, and a new wallet needs at least 3 XLM to open. ' +
          'This gift is 1 XLM, so it cannot open it. Use a wallet that has already received XLM, ' +
          'or ask the sender for a gift of at least 3 XLM.'
      );
      expect(response.body.newWalletMinAtomic).toBe('30000000');
    });

    it('should allow claim for funded wallet', async () => {
      // Mock Horizon to return 200 (account exists)
      (global.fetch as any).mockImplementation(horizonAccount);

      (withTx as any).mockImplementation(async (fn: any) => {
        const mockTx = {
          $queryRaw: bookingRows({ poolSize: 100, amountAtomic: 10000000n }),
          outbox: prisma.outbox,
          qrCode: {
            findUnique: vi.fn().mockResolvedValue({
              id: 'code-123',
              code: 'TEST1234',
              status: 'ACTIVE',
              qrEvent: {
                id: 'event-123',
                eventType: 'POOL',
                startAt: new Date('2020-01-01'),
                endAt: new Date('2030-12-31'),
                amountAtomic: BigInt(10000000),
                graceMinutes: 30,
                poolSize: 100,
                redeemed: 0,
                project: {
                  id: 'project-123',
                  assetCode: 'XLM',
                  status: 'ACTIVE',
                },
              },
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          claimPass: {
            aggregate: noPassesHeld(),
            count: vi.fn().mockResolvedValue(0),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
          qrEvent: {
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          contact: {
            findUnique: vi.fn().mockResolvedValue(null),
          },
        };
        return fn(mockTx);
      });

      (prisma.outbox.create as any).mockResolvedValue({ id: 'outbox-123' });

      const response = await request(app).post('/api/qr/claim').send({
        code: 'TEST1234',
        wallet: GUEST_WALLET,
      });

      expect(response.status).toBe(200);
      expect(prisma.outbox.create).toHaveBeenCalledOnce();
      expect(response.body.error).not.toBe('wallet_not_activated');
    });

    it('should allow claim for unfunded wallet with amount >= MIN_XLM_ACTIVATION', async () => {
      // Mock Horizon to return 404 (account not found)
      (global.fetch as any).mockImplementation(horizonMissing);

      (withTx as any).mockImplementation(async (fn: any) => {
        const mockTx = {
          $queryRaw: bookingRows({ poolSize: 100, amountAtomic: 50000000n }),
          outbox: prisma.outbox,
          qrCode: {
            findUnique: vi.fn().mockResolvedValue({
              id: 'code-123',
              code: 'TEST1234',
              status: 'ACTIVE',
              qrEvent: {
                id: 'event-123',
                eventType: 'POOL',
                startAt: new Date('2020-01-01'),
                endAt: new Date('2030-12-31'),
                amountAtomic: BigInt(50000000), // 5 XLM (more than 3 XLM min)
                graceMinutes: 30,
                poolSize: 100,
                redeemed: 0,
                project: {
                  id: 'project-123',
                  assetCode: 'XLM',
                  status: 'ACTIVE',
                },
              },
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          claimPass: {
            aggregate: noPassesHeld(),
            count: vi.fn().mockResolvedValue(0),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
          qrEvent: {
            update: vi.fn().mockResolvedValue({}),
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          contact: {
            findUnique: vi.fn().mockResolvedValue(null),
          },
        };
        return fn(mockTx);
      });

      (prisma.outbox.create as any).mockResolvedValue({ id: 'outbox-123' });

      const response = await request(app).post('/api/qr/claim').send({
        code: 'TEST1234',
        wallet: GUEST_WALLET,
      });

      expect(response.status).toBe(200);
      expect(prisma.outbox.create).toHaveBeenCalledOnce();
      expect(response.body.error).not.toBe('wallet_not_activated');
    });
  });

  describe('AFTER_EVENT Redemption Mode', () => {
    it('should return 400 window_closed when redeeming during event with AFTER_EVENT mode', async () => {
      const now = new Date();
      const futureEnd = new Date(now.getTime() + 24 * 60 * 60 * 1000); // Tomorrow
      const startAt = new Date(now.getTime() - 60 * 60 * 1000); // 1 hour ago

      // Mock Horizon check
      (global.fetch as any).mockImplementation(horizonAccount);

      (withTx as any).mockImplementation(async (fn: any) => {
        const mockTx = {
          claimPassToken: {
            findUnique: vi.fn().mockResolvedValue(null),
          },
          claimPass: {
            findUnique: vi.fn().mockResolvedValue({
              id: 'pass-123',
              status: 'ISSUED',
              tokenHash: 'test-hash',
              reservedAmount: '10',
              expiresAt: futureEnd,
              project: {
                id: 'project-123',
                assetCode: 'XLM',
                qrEvent: {
                  id: 'event-123',
                  startAt,
                  endAt: futureEnd, // Event is still running
                  graceMinutes: 30,
                  amountAtomic: BigInt(100000000),
                  redemptionEndsAt: new Date(futureEnd.getTime() + 5 * 24 * 60 * 60 * 1000),
                  redemptionMode: 'AFTER_EVENT',
                },
              },
            }),
            updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          },
        };
        return fn(mockTx);
      });

      const response = await request(app)
        .post('/api/qr/passes/test-token/redeem')
        .send({
          wallet: GUEST_WALLET,
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('window_closed');
      // This particular spot expires at event end, before the 30-minute grace period finishes.
      expect(response.body.message).toBe('This spot expires before collection opens. Please contact the host.');
    });
  });

  describe('Double-Claim Protection (TOCTOU)', () => {
    it('should return code_already_used when QR code already used in mutation phase', async () => {
      // This test simulates a race condition where validation passes but
      // the code is claimed by another request before mutation completes

      // Mock Horizon check (account exists)
      (global.fetch as any).mockImplementation(horizonAccount);

      let callCount = 0;
      (withTx as any).mockImplementation(async (fn: any) => {
        callCount++;
        if (callCount === 1) {
          // Phase 1: Validation - code appears ACTIVE
          const mockTx = {
            qrCode: {
              updateMany: vi.fn().mockResolvedValue({ count: 0 }),
              findUnique: vi.fn().mockResolvedValue({
                id: 'code-123',
                code: 'RACE1234',
                status: 'ACTIVE',
                qrEvent: {
                  id: 'event-123',
                  eventType: 'POOL',
                  startAt: new Date('2020-01-01'),
                  endAt: new Date('2030-12-31'),
                  amountAtomic: BigInt(50000000), // 5 XLM
                  graceMinutes: 30,
                  poolSize: 100,
                  redeemed: 0,
                  project: {
                    id: 'project-123',
                    assetCode: 'XLM',
                    status: 'ACTIVE',
                  },
                },
              }),
            },
            claimPass: {
              count: vi.fn().mockResolvedValue(0),
              updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            },
            contact: {
              findUnique: vi.fn().mockResolvedValue(null),
            },
          };
          return fn(mockTx);
        } else {
          // Phase 3: Mutation - updateMany returns 0 (concurrent claim)
          const mockTx = {
            $queryRaw: bookingRows({ poolSize: 100 }),
            qrCode: {
              updateMany: vi.fn().mockResolvedValue({ count: 0 }),
              findUnique: vi.fn().mockResolvedValue({ status: 'USED' }),
            },
            claimPass: {
              count: vi.fn().mockResolvedValue(0),
            },
            qrEvent: {
              updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
          };
          return fn(mockTx);
        }
      });

      const response = await request(app).post('/api/qr/claim').send({
        code: 'RACE1234',
        wallet: GUEST_WALLET,
      });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('code_already_used');
      expect(response.body.message).toBe('This QR code has already been claimed');
    });

    it('should return pool_exhausted when pool filled during mutation phase', async () => {
      // This test simulates a race condition where pool has space during
      // validation but fills up before mutation completes

      // Mock Horizon check (account exists)
      (global.fetch as any).mockImplementation(horizonAccount);

      let callCount = 0;
      (withTx as any).mockImplementation(async (fn: any) => {
        callCount++;
        if (callCount === 1) {
          // Phase 1: Validation - pool has space
          const mockTx = {
            qrCode: {
              updateMany: vi.fn().mockResolvedValue({ count: 0 }),
              findUnique: vi.fn().mockResolvedValue({
                id: 'code-123',
                code: 'POOL1234',
                status: 'ACTIVE',
                qrEvent: {
                  id: 'event-123',
                  eventType: 'POOL',
                  startAt: new Date('2020-01-01'),
                  endAt: new Date('2030-12-31'),
                  amountAtomic: BigInt(50000000),
                  graceMinutes: 30,
                  poolSize: 10,
                  redeemed: 9,
                  project: {
                    id: 'project-123',
                    assetCode: 'XLM',
                    status: 'ACTIVE',
                  },
                },
              }),
            },
            claimPass: {
              count: vi.fn().mockResolvedValue(0), // No issued passes
              updateMany: vi.fn().mockResolvedValue({ count: 0 }),
            },
            contact: {
              findUnique: vi.fn().mockResolvedValue(null),
            },
          };
          return fn(mockTx);
        } else {
          // Phase 3: Mutation - pool is now full
          const mockTx = {
            $queryRaw: bookingRows({ spentAtomic: BigInt(450000000) }),
            qrCode: {
              updateMany: vi.fn().mockResolvedValue({ count: 1 }),
            },
            claimPass: {
              count: vi.fn().mockResolvedValue(10), // Pool full with issued passes
              aggregate: noPassesHeld(),
            },
            qrEvent: {
              updateMany: vi.fn().mockResolvedValue({ count: 0 }), // Fails
            },
          };
          return fn(mockTx);
        }
      });

      const response = await request(app).post('/api/qr/claim').send({
        code: 'POOL1234',
        wallet: GUEST_WALLET,
      });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('pool_exhausted');
    });

    it('should return already_redeemed when ClaimPass redeemed in mutation phase', async () => {
      // This test simulates a race condition where ClaimPass validation passes
      // but another request redeems it before mutation completes

      const now = new Date();
      const futureEnd = new Date(now.getTime() + 24 * 60 * 60 * 1000);
      const pastStart = new Date(now.getTime() - 48 * 60 * 60 * 1000); // 2 days ago
      const pastEnd = new Date(now.getTime() - 24 * 60 * 60 * 1000); // 1 day ago

      // Mock Horizon check
      (global.fetch as any).mockImplementation(horizonAccount);

      let callCount = 0;
      (withTx as any).mockImplementation(async (fn: any) => {
        callCount++;
        if (callCount === 1) {
          // Phase 1: Validation - pass appears ISSUED
          const mockTx = {
            claimPassToken: {
              findUnique: vi.fn().mockResolvedValue(null),
            },
            claimPass: {
              findUnique: vi.fn().mockResolvedValue({
                id: 'pass-123',
                status: 'ISSUED',
                tokenHash: 'test-hash',
                reservedAmount: '10',
                expiresAt: futureEnd,
                project: {
                  id: 'project-123',
                  assetCode: 'XLM',
                  qrEvent: {
                    id: 'event-123',
                    startAt: pastStart,
                    endAt: pastEnd, // Event ended (in redemption window)
                    graceMinutes: 30,
                    amountAtomic: BigInt(100000000),
                    redemptionEndsAt: futureEnd,
                    redemptionMode: 'AFTER_EVENT',
                  },
                },
              }),
            },
          };
          return fn(mockTx);
        } else {
          // Phase 3: Mutation - updateMany returns 0, re-fetch shows REDEEMED
          const mockTx = {
            $queryRaw: vi.fn().mockResolvedValue([lockedEventRow({
              startAt: pastStart, endAt: pastEnd, graceMinutes: 30, redemptionEndsAt: futureEnd, redemptionMode: 'AFTER_EVENT',
            })]),
            claimPassToken: {
              findUnique: vi.fn().mockResolvedValue(null),
            },
            claimPass: {
              updateMany: vi.fn().mockResolvedValue({ count: 0 }),
              findUnique: vi.fn().mockResolvedValue({
                id: 'pass-123',
                status: 'REDEEMED',
                expiresAt: futureEnd,
              }),
            },
            qrEvent: {
              update: vi.fn().mockResolvedValue({}),
            },
          };
          return fn(mockTx);
        }
      });

      const response = await request(app)
        .post('/api/qr/passes/test-token/redeem')
        .send({
          wallet: GUEST_WALLET,
        });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('already_redeemed');
      expect(response.body.message).toBe('This Claim Pass has already been redeemed');
    });
  });

  describe('Funding gate and ticket binding', () => {
    // Validation-phase transaction for an active POOL or CHECKIN ticket.
    function validationTx(status = 'ACTIVE', eventType = 'CHECKIN') {
      return {
        qrCode: {
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          findUnique: vi.fn().mockResolvedValue({
            id: 'code-123',
            code: 'GATE1234',
            status,
            qrEvent: {
              id: 'event-123',
              eventType,
              startAt: new Date('2020-01-01'),
              endAt: new Date('2030-12-31'),
              amountAtomic: BigInt(10000000),
              graceMinutes: 0,
              poolSize: 1,
              redeemed: 1,
              project: { id: 'project-123', assetCode: 'XLM', status: 'ACTIVE' },
            },
          }),
        },
        claimPass: { count: vi.fn().mockResolvedValue(0), updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
        contact: { findUnique: vi.fn().mockResolvedValue(null) },
      };
    }

    it('refuses a wallet with a bad checksum before touching the ticket', async () => {
      const badChecksum = GUEST_WALLET.slice(0, -1) + (GUEST_WALLET.endsWith('A') ? 'B' : 'A');
      const response = await request(app).post('/api/qr/claim').send({ code: 'GATE1234', wallet: badChecksum });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('invalid_wallet');
      expect(withTx).not.toHaveBeenCalled();
    });

    it('returns 409 code_reserved for a ticket held by a saved spot', async () => {
      (withTx as any).mockImplementation(async (fn: any) => fn(validationTx('RESERVED')));

      const response = await request(app).post('/api/qr/claim').send({ code: 'GATE1234', wallet: GUEST_WALLET });

      expect(response.status).toBe(409);
      expect(response.body.error).toBe('code_reserved');
    });

    it('answers 503 instead of guessing when Horizon cannot say whether the wallet exists', async () => {
      (withTx as any).mockImplementation(async (fn: any) => fn(validationTx()));
      (global.fetch as any).mockImplementation(async () => Response.json({ status: 429 }, { status: 429 }));

      const response = await request(app).post('/api/qr/claim').send({ code: 'GATE1234', wallet: GUEST_WALLET });

      expect(response.status).toBe(503);
      expect(response.body.error).toBe('horizon_unavailable');
      expect(withTx).toHaveBeenCalledTimes(1); // the ticket was never touched
    });

    it('refuses a destination that requires a memo (SEP-29) before using the ticket', async () => {
      (withTx as any).mockImplementation(async (fn: any) => fn(validationTx()));
      (global.fetch as any).mockImplementation(async () =>
        Response.json({ data: { 'config.memo_required': 'MQ==' } })
      );

      const response = await request(app).post('/api/qr/claim').send({ code: 'GATE1234', wallet: GUEST_WALLET });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('destination_requires_memo');
      expect(withTx).toHaveBeenCalledTimes(1);
    });

    it('caps a CHECKIN event at its funded budget (budget_exhausted)', async () => {
      const outboxCreate = vi.fn();
      let call = 0;
      (withTx as any).mockImplementation(async (fn: any) => {
        call++;
        if (call === 1) return fn(validationTx());
        // 1 XLM already committed out of 1 XLM funded: no room for another 1 XLM.
        return fn({
          $queryRaw: bookingRows({
            eventType: 'CHECKIN', poolSize: 5, amountAtomic: 10000000n, fundedAtomic: 10000000n, spentAtomic: 10000000n,
          }),
          qrCode: { updateMany: vi.fn().mockResolvedValue({ count: 1 }) },
          claimPass: { aggregate: noPassesHeld() },
          qrEvent: { update: vi.fn() },
          outbox: { create: outboxCreate },
        });
      });

      const response = await request(app).post('/api/qr/claim').send({ code: 'GATE1234', wallet: GUEST_WALLET });

      expect(response.status).toBe(400);
      expect(response.body.error).toBe('budget_exhausted');
      expect(outboxCreate).not.toHaveBeenCalled();
    });
  });
});
