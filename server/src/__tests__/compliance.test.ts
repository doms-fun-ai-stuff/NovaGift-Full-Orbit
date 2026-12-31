import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express, { Request, Response } from 'express';
import { Profile } from '@prisma/client';
import { requireConsent, checkConsent } from '../middlewares/consent';
import { runRetention } from '../jobs/retention';
import profileRoutes from '../routes/profile';

// Extend Express Request type for profile

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- Required for Express type extension
  namespace Express {
    interface Request {
      profile?: Profile;
    }
  }
}

// Mock Prisma client - use inline mock to avoid hoisting issues
vi.mock('../db/client', () => {
  const instance = {
    profile: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
      delete: vi.fn(),
    },
    $transaction: vi.fn(),
  };
  // Set up $transaction to call the callback with the mock client
  instance.$transaction.mockImplementation((fn: any) => fn(instance));
  return {
    prisma: instance,
  };
});

// Import after mock
import { prisma as prismaInstance } from '../db/client';

// Create test Express app
const createTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/profile', profileRoutes);
  return app;
};

describe('Compliance Middleware & Retention Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('Consent Middleware', () => {
    describe('requireConsent middleware', () => {
      it('blocks access when consent not given', async () => {
        const app = express();
        app.use(express.json());

        // Test route with requireConsent
        app.get('/test', requireConsent, (req: Request, res: Response) => {
          res.json({ success: true });
        });

        // Mock profile without consent
        prismaInstance.profile.findUnique.mockResolvedValue({
          wallet: 'test-wallet',
          consentGiven: false,
          consentTimestamp: null,
          dataRetentionUntil: null,
          language: 'en',
          km: 0,
          usdEarned: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as Profile);

        const res = await request(app).get('/test').set('x-wallet', 'test-wallet');

        expect(res.status).toBe(403);
        expect(res.body).toMatchObject({
          error: 'Consent required',
          code: 'CONSENT_REQUIRED',
          message: 'User consent is required to access or modify personal data',
        });
      });

      it('allows access when consent is given', async () => {
        const app = express();
        app.use(express.json());

        app.get('/test', requireConsent, (req: Request, res: Response) => {
          res.json({ success: true, profile: req.profile });
        });

        // Mock profile with consent
        const mockProfile: Profile = {
          wallet: 'test-wallet',
          consentGiven: true,
          consentTimestamp: new Date(),
          dataRetentionUntil: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
          language: 'en',
          km: 100,
          usdEarned: 250.5,
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        prismaInstance.profile.findUnique.mockResolvedValue(mockProfile);

        const res = await request(app).get('/test').set('x-wallet', 'test-wallet');

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.profile.wallet).toBe('test-wallet');
      });

      it('attaches profile to request when found', async () => {
        const app = express();
        app.use(express.json());

        app.get('/test', requireConsent, (req: Request, res: Response) => {
          res.json({ hasProfile: !!req.profile, wallet: req.profile?.wallet });
        });

        const mockProfile: Profile = {
          wallet: 'test-wallet',
          consentGiven: true,
          consentTimestamp: new Date(),
          dataRetentionUntil: null,
          language: 'fr',
          km: 50,
          usdEarned: 100,
          createdAt: new Date(),
          updatedAt: new Date(),
        };

        prismaInstance.profile.findUnique.mockResolvedValue(mockProfile);

        const res = await request(app).get('/test').set('x-wallet', 'test-wallet');

        expect(res.status).toBe(200);
        expect(res.body.hasProfile).toBe(true);
        expect(res.body.wallet).toBe('test-wallet');
      });

      it('proceeds without blocking when no wallet header', async () => {
        const app = express();
        app.use(express.json());

        app.get('/test', requireConsent, (req: Request, res: Response) => {
          res.json({ success: true, hasWallet: !!req.headers['x-wallet'] });
        });

        const res = await request(app).get('/test');

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.hasWallet).toBe(false);
        expect(prismaInstance.profile.findUnique).not.toHaveBeenCalled();
      });

      it('handles database errors gracefully', async () => {
        const app = express();
        app.use(express.json());

        app.get('/test', requireConsent, (req: Request, res: Response) => {
          res.json({ success: true });
        });

        // Mock database error
        prismaInstance.profile.findUnique.mockRejectedValue(
          new Error('Database connection failed')
        );

        const res = await request(app).get('/test').set('x-wallet', 'test-wallet');

        expect(res.status).toBe(500);
        expect(res.body).toMatchObject({
          error: 'Internal server error',
          code: 'CONSENT_CHECK_FAILED',
        });
      });

      it('proceeds when profile does not exist yet', async () => {
        const app = express();
        app.use(express.json());

        app.get('/test', requireConsent, (req: Request, res: Response) => {
          res.json({ success: true, hasProfile: !!req.profile });
        });

        // Mock no profile found
        prismaInstance.profile.findUnique.mockResolvedValue(null);

        const res = await request(app).get('/test').set('x-wallet', 'new-wallet');

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.hasProfile).toBe(false);
      });
    });

    describe('checkConsent middleware (soft check)', () => {
      it('logs warning but allows access without consent', async () => {
        const app = express();
        app.use(express.json());

        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        app.get('/analytics', checkConsent, (req: Request, res: Response) => {
          res.json({ success: true });
        });

        // Mock profile without consent
        prismaInstance.profile.findUnique.mockResolvedValue({
          wallet: 'test-wallet',
          consentGiven: false,
          consentTimestamp: null,
          dataRetentionUntil: null,
          language: 'en',
          km: 0,
          usdEarned: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as Profile);

        const res = await request(app).get('/analytics').set('x-wallet', 'test-wallet');

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Access without consent'));

        warnSpy.mockRestore();
      });

      it('continues on database error without blocking', async () => {
        const app = express();
        app.use(express.json());

        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        app.get('/analytics', checkConsent, (req: Request, res: Response) => {
          res.json({ success: true });
        });

        // Mock database error
        prismaInstance.profile.findUnique.mockRejectedValue(new Error('Database unavailable'));

        const res = await request(app).get('/analytics').set('x-wallet', 'test-wallet');

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(errorSpy).toHaveBeenCalledWith('Consent check error:', expect.any(Error));

        errorSpy.mockRestore();
      });
    });

    describe('Profile Routes with Consent', () => {
      const app = createTestApp();

      it('GET /api/profile requires consent', async () => {
        prismaInstance.profile.findUnique.mockResolvedValue({
          wallet: 'test-wallet',
          consentGiven: false,
          consentTimestamp: null,
          dataRetentionUntil: null,
          language: 'en',
          km: 0,
          usdEarned: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as Profile);

        const res = await request(app).get('/api/profile').set('x-wallet', 'test-wallet');

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('CONSENT_REQUIRED');
      });

      it('POST /api/profile/consent grants consent with retention period', async () => {
        const futureDate = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);

        prismaInstance.profile.upsert.mockResolvedValue({
          wallet: 'test-wallet',
          consentGiven: true,
          consentTimestamp: new Date(),
          dataRetentionUntil: futureDate,
          language: 'en',
          km: 0,
          usdEarned: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as Profile);

        const res = await request(app)
          .post('/api/profile/consent')
          .set('x-wallet', 'test-wallet')
          .send({
            consentGiven: true,
            retentionDays: 90,
          });

        expect(res.status).toBe(200);
        expect(res.body.consentGiven).toBe(true);
        expect(res.body.dataRetentionUntil).toBeDefined();

        // Verify upsert was called with correct parameters
        expect(prismaInstance.profile.upsert).toHaveBeenCalledWith({
          where: { wallet: 'test-wallet' },
          create: expect.objectContaining({
            wallet: 'test-wallet',
            consentGiven: true,
            consentTimestamp: expect.any(Date),
            dataRetentionUntil: expect.any(Date),
          }),
          update: expect.objectContaining({
            consentGiven: true,
            consentTimestamp: expect.any(Date),
            dataRetentionUntil: expect.any(Date),
          }),
        });
      });

      it('POST /api/profile/consent revokes consent', async () => {
        prismaInstance.profile.upsert.mockResolvedValue({
          wallet: 'test-wallet',
          consentGiven: false,
          consentTimestamp: null,
          dataRetentionUntil: null,
          language: 'en',
          km: 0,
          usdEarned: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as Profile);

        const res = await request(app)
          .post('/api/profile/consent')
          .set('x-wallet', 'test-wallet')
          .send({
            consentGiven: false,
          });

        expect(res.status).toBe(200);
        expect(res.body.consentGiven).toBe(false);
        expect(res.body.consentTimestamp).toBeNull();
        expect(res.body.dataRetentionUntil).toBeNull();
      });

      it('POST /api/profile/consent validates retention days range', async () => {
        const res = await request(app)
          .post('/api/profile/consent')
          .set('x-wallet', 'test-wallet')
          .send({
            consentGiven: true,
            retentionDays: 1000, // Exceeds max of 365
          });

        expect(res.status).toBe(400);
        expect(res.body.error).toBe('Invalid input');
        expect(res.body.details).toBeDefined();
      });

      it('PUT /api/profile requires consent to update', async () => {
        prismaInstance.profile.findUnique.mockResolvedValue({
          wallet: 'test-wallet',
          consentGiven: false,
          consentTimestamp: null,
          dataRetentionUntil: null,
          language: 'en',
          km: 0,
          usdEarned: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as Profile);

        const res = await request(app).put('/api/profile').set('x-wallet', 'test-wallet').send({
          language: 'fr',
          km: 150,
        });

        expect(res.status).toBe(403);
        expect(res.body.code).toBe('CONSENT_REQUIRED');
      });

      it('DELETE /api/profile marks for immediate deletion', async () => {
        // First mock for consent check
        prismaInstance.profile.findUnique.mockResolvedValue({
          wallet: 'test-wallet',
          consentGiven: true,
          consentTimestamp: new Date(),
          dataRetentionUntil: null,
          language: 'en',
          km: 100,
          usdEarned: 200,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as Profile);

        // Mock for update
        prismaInstance.profile.update.mockResolvedValue({
          wallet: 'test-wallet',
          consentGiven: true,
          consentTimestamp: new Date(),
          dataRetentionUntil: new Date(),
          language: 'en',
          km: 100,
          usdEarned: 200,
          createdAt: new Date(),
          updatedAt: new Date(),
        } as Profile);

        const res = await request(app).delete('/api/profile').set('x-wallet', 'test-wallet');

        expect(res.status).toBe(200);
        expect(res.body.message).toBe('Profile marked for deletion');

        // Verify update was called to set immediate deletion
        expect(prismaInstance.profile.update).toHaveBeenCalledWith({
          where: { wallet: 'test-wallet' },
          data: {
            dataRetentionUntil: expect.any(Date),
          },
        });
      });
    });
  });

  describe('Retention Job', () => {
    it('deletes profiles past retention date', async () => {
      const now = new Date('2024-01-15T00:00:00Z');
      vi.setSystemTime(now);

      // Mock expired profiles
      const expiredProfiles: Profile[] = [
        {
          wallet: 'expired-wallet-1',
          consentGiven: true,
          consentTimestamp: new Date('2023-10-15'),
          dataRetentionUntil: new Date('2024-01-14'), // Yesterday
          language: 'en',
          km: 100,
          usdEarned: 50,
          createdAt: new Date('2023-10-15'),
          updatedAt: new Date('2023-10-15'),
        },
        {
          wallet: 'expired-wallet-2',
          consentGiven: true,
          consentTimestamp: new Date('2023-11-01'),
          dataRetentionUntil: new Date('2024-01-10'), // 5 days ago
          language: 'fr',
          km: 200,
          usdEarned: 150,
          createdAt: new Date('2023-11-01'),
          updatedAt: new Date('2023-11-01'),
        },
      ];

      prismaInstance.profile.findMany.mockResolvedValue(expiredProfiles);
      prismaInstance.profile.delete.mockResolvedValue({} as Profile);

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await runRetention();

      // Verify profiles were found
      expect(prismaInstance.profile.findMany).toHaveBeenCalledWith({
        where: {
          dataRetentionUntil: {
            not: null,
            lte: now,
          },
        },
      });

      // Verify each profile was deleted
      expect(prismaInstance.profile.delete).toHaveBeenCalledTimes(2);
      expect(prismaInstance.profile.delete).toHaveBeenCalledWith({
        where: { wallet: 'expired-wallet-1' },
      });
      expect(prismaInstance.profile.delete).toHaveBeenCalledWith({
        where: { wallet: 'expired-wallet-2' },
      });

      // Verify logging
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Found 2 profiles to process'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Data retention job completed'));

      logSpy.mockRestore();
    });

    it('does not delete profiles with future retention dates', async () => {
      const now = new Date('2024-01-15T00:00:00Z');
      vi.setSystemTime(now);

      // Mock profiles - one expired, one future
      const profiles: Profile[] = [
        {
          wallet: 'expired-wallet',
          consentGiven: true,
          consentTimestamp: new Date('2023-10-15'),
          dataRetentionUntil: new Date('2024-01-14'), // Yesterday
          language: 'en',
          km: 100,
          usdEarned: 50,
          createdAt: new Date('2023-10-15'),
          updatedAt: new Date('2023-10-15'),
        },
        {
          wallet: 'active-wallet',
          consentGiven: true,
          consentTimestamp: new Date('2024-01-01'),
          dataRetentionUntil: new Date('2024-04-01'), // Future
          language: 'en',
          km: 50,
          usdEarned: 25,
          createdAt: new Date('2024-01-01'),
          updatedAt: new Date('2024-01-01'),
        },
      ];

      // Only return expired profile
      prismaInstance.profile.findMany.mockResolvedValue([profiles[0]]);
      prismaInstance.profile.delete.mockResolvedValue({} as Profile);

      await runRetention();

      // Verify only expired profile was deleted
      expect(prismaInstance.profile.delete).toHaveBeenCalledTimes(1);
      expect(prismaInstance.profile.delete).toHaveBeenCalledWith({
        where: { wallet: 'expired-wallet' },
      });
    });

    it('handles empty result set gracefully', async () => {
      prismaInstance.profile.findMany.mockResolvedValue([]);

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await runRetention();

      expect(prismaInstance.profile.delete).not.toHaveBeenCalled();
      expect(logSpy).toHaveBeenCalledWith('[Retention] No profiles to process');

      logSpy.mockRestore();
    });

    it('continues processing after individual deletion failure', async () => {
      const now = new Date('2024-01-15T00:00:00Z');
      vi.setSystemTime(now);

      const expiredProfiles: Profile[] = [
        {
          wallet: 'fail-wallet',
          consentGiven: true,
          consentTimestamp: new Date('2023-10-15'),
          dataRetentionUntil: new Date('2024-01-14'),
          language: 'en',
          km: 100,
          usdEarned: 50,
          createdAt: new Date('2023-10-15'),
          updatedAt: new Date('2023-10-15'),
        },
        {
          wallet: 'success-wallet',
          consentGiven: true,
          consentTimestamp: new Date('2023-11-01'),
          dataRetentionUntil: new Date('2024-01-10'),
          language: 'fr',
          km: 200,
          usdEarned: 150,
          createdAt: new Date('2023-11-01'),
          updatedAt: new Date('2023-11-01'),
        },
      ];

      prismaInstance.profile.findMany.mockResolvedValue(expiredProfiles);

      // First deletion fails, second succeeds
      prismaInstance.profile.delete
        .mockRejectedValueOnce(new Error('Foreign key constraint'))
        .mockResolvedValueOnce({} as Profile);

      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await runRetention();

      // Both deletions should be attempted
      expect(prismaInstance.profile.delete).toHaveBeenCalledTimes(2);

      // Error should be logged for failed deletion
      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to process wallet fail-wallet'),
        expect.any(Error)
      );

      // Job should complete successfully
      expect(logSpy).toHaveBeenCalledWith('[Retention] Data retention job completed');

      errorSpy.mockRestore();
      logSpy.mockRestore();
    });

    it('handles database connection failure', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      prismaInstance.profile.findMany.mockRejectedValue(new Error('Database connection lost'));

      await expect(runRetention()).rejects.toThrow();

      expect(errorSpy).toHaveBeenCalledWith('[Retention] Job failed:', expect.any(Error));

      errorSpy.mockRestore();
    });

    it('processes profiles with null retention dates correctly', async () => {
      const now = new Date('2024-01-15T00:00:00Z');
      vi.setSystemTime(now);

      // Should only find profiles with non-null retention dates in the past
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Test fixture for future use
      const profiles: Profile[] = [
        {
          wallet: 'null-retention-wallet',
          consentGiven: true,
          consentTimestamp: new Date('2023-10-15'),
          dataRetentionUntil: null, // No retention date set
          language: 'en',
          km: 100,
          usdEarned: 50,
          createdAt: new Date('2023-10-15'),
          updatedAt: new Date('2023-10-15'),
        },
      ];

      // Query should filter out null retention dates
      prismaInstance.profile.findMany.mockResolvedValue([]);

      await runRetention();

      // Verify the query includes NOT NULL check
      expect(prismaInstance.profile.findMany).toHaveBeenCalledWith({
        where: {
          dataRetentionUntil: {
            not: null,
            lte: now,
          },
        },
      });

      expect(prismaInstance.profile.delete).not.toHaveBeenCalled();
    });

    it('logs processed wallet addresses with privacy (partial display)', async () => {
      const now = new Date('2024-01-15T00:00:00Z');
      vi.setSystemTime(now);

      const expiredProfile: Profile = {
        wallet: 'GABCDEFGHIJKLMNOPQRSTUVWXYZ123456',
        consentGiven: true,
        consentTimestamp: new Date('2023-10-15'),
        dataRetentionUntil: new Date('2024-01-14'),
        language: 'en',
        km: 100,
        usdEarned: 50,
        createdAt: new Date('2023-10-15'),
        updatedAt: new Date('2023-10-15'),
      };

      prismaInstance.profile.findMany.mockResolvedValue([expiredProfile]);
      prismaInstance.profile.delete.mockResolvedValue({} as Profile);

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await runRetention();

      // Verify wallet is logged with only first 8 characters
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Processed wallet: GABCDEFG...'));

      logSpy.mockRestore();
    });

    it('respects data retention period calculation', async () => {
      // Test that retention dates are calculated correctly
      const now = new Date('2024-01-15T12:00:00Z');
      vi.setSystemTime(now);

      // Profile with retention set to exactly now
      const expiredToday: Profile = {
        wallet: 'expire-today',
        consentGiven: true,
        consentTimestamp: new Date('2023-10-15'),
        dataRetentionUntil: new Date('2024-01-15T12:00:00Z'),
        language: 'en',
        km: 0,
        usdEarned: 0,
        createdAt: new Date('2023-10-15'),
        updatedAt: new Date('2023-10-15'),
      };

      // Profile with retention 1 second in future
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Test fixture for future use
      const expireSoon: Profile = {
        wallet: 'expire-soon',
        consentGiven: true,
        consentTimestamp: new Date('2023-10-15'),
        dataRetentionUntil: new Date('2024-01-15T12:00:01Z'),
        language: 'en',
        km: 0,
        usdEarned: 0,
        createdAt: new Date('2023-10-15'),
        updatedAt: new Date('2023-10-15'),
      };

      // Only expired profile should be returned
      prismaInstance.profile.findMany.mockResolvedValue([expiredToday]);
      prismaInstance.profile.delete.mockResolvedValue({} as Profile);

      await runRetention();

      // Verify query uses less than or equal
      expect(prismaInstance.profile.findMany).toHaveBeenCalledWith({
        where: {
          dataRetentionUntil: {
            not: null,
            lte: now, // Less than or equal to current time
          },
        },
      });

      // Only expired profile should be deleted
      expect(prismaInstance.profile.delete).toHaveBeenCalledTimes(1);
      expect(prismaInstance.profile.delete).toHaveBeenCalledWith({
        where: { wallet: 'expire-today' },
      });
    });
  });

  describe('Integration: Consent and Retention Flow', () => {
    it('complete lifecycle: consent -> retention -> deletion', async () => {
      const app = createTestApp();

      // Step 1: Grant consent with 30-day retention
      const consentDate = new Date('2024-01-01T00:00:00Z');
      vi.setSystemTime(consentDate);

      const retentionDate = new Date('2024-01-31T00:00:00Z');

      prismaInstance.profile.upsert.mockResolvedValue({
        wallet: 'lifecycle-wallet',
        consentGiven: true,
        consentTimestamp: consentDate,
        dataRetentionUntil: retentionDate,
        language: 'en',
        km: 0,
        usdEarned: 0,
        createdAt: consentDate,
        updatedAt: consentDate,
      } as Profile);

      const consentRes = await request(app)
        .post('/api/profile/consent')
        .set('x-wallet', 'lifecycle-wallet')
        .send({
          consentGiven: true,
          retentionDays: 30,
        });

      expect(consentRes.status).toBe(200);
      expect(consentRes.body.consentGiven).toBe(true);

      // Step 2: Fast forward to after retention period
      const afterRetention = new Date('2024-02-01T00:00:00Z');
      vi.setSystemTime(afterRetention);

      prismaInstance.profile.findMany.mockResolvedValue([
        {
          wallet: 'lifecycle-wallet',
          consentGiven: true,
          consentTimestamp: consentDate,
          dataRetentionUntil: retentionDate,
          language: 'en',
          km: 100,
          usdEarned: 250,
          createdAt: consentDate,
          updatedAt: consentDate,
        },
      ] as Profile[]);

      prismaInstance.profile.delete.mockResolvedValue({} as Profile);

      // Step 3: Run retention job
      await runRetention();

      // Verify profile was deleted
      expect(prismaInstance.profile.delete).toHaveBeenCalledWith({
        where: { wallet: 'lifecycle-wallet' },
      });
    });

    it('immediate deletion request through DELETE endpoint', async () => {
      const app = createTestApp();
      const now = new Date('2024-01-15T00:00:00Z');
      vi.setSystemTime(now);

      // Mock profile with consent
      const profile: Profile = {
        wallet: 'delete-me-wallet',
        consentGiven: true,
        consentTimestamp: new Date('2024-01-01'),
        dataRetentionUntil: new Date('2024-06-01'), // Original retention in future
        language: 'en',
        km: 500,
        usdEarned: 1000,
        createdAt: new Date('2024-01-01'),
        updatedAt: new Date('2024-01-01'),
      };

      prismaInstance.profile.findUnique.mockResolvedValue(profile);
      prismaInstance.profile.update.mockResolvedValue({
        ...profile,
        dataRetentionUntil: now, // Updated to immediate
      });

      // Request deletion
      const deleteRes = await request(app)
        .delete('/api/profile')
        .set('x-wallet', 'delete-me-wallet');

      expect(deleteRes.status).toBe(200);

      // Now run retention job
      prismaInstance.profile.findMany.mockResolvedValue([
        {
          ...profile,
          dataRetentionUntil: now,
        },
      ]);
      prismaInstance.profile.delete.mockResolvedValue({} as Profile);

      await runRetention();

      // Verify profile was deleted
      expect(prismaInstance.profile.delete).toHaveBeenCalledWith({
        where: { wallet: 'delete-me-wallet' },
      });
    });
  });
});
