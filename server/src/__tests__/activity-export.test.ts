import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import { parseString } from 'fast-csv';
import { CreateGiftInputSchema } from '../services/gift.js';

// Set environment variables before importing router code
process.env.ENABLE_PASSKEYS = 'false';

// Mock dependencies before importing
vi.mock('../lib/prisma', () => ({
  prisma: {
    wallet: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
    envelope: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    emailInvite: {
      findFirst: vi.fn(),
      update: vi.fn(),
    },
    notification: {
      create: vi.fn(),
    },
    jti: {
      create: vi.fn(),
    },
    outbox: {
      create: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));
vi.mock('../security/link', () => ({
  makeOpenLink: vi.fn(),
}));
vi.mock('../lib/stellar', () => ({
  buildCancelXDR: vi.fn(),
}));
vi.mock('../middlewares/requireAuth', () => ({
  requireAuth: (req: any, _res: any, next: any) => {
    // Bundle 4: Set req.auth and req.wallet for requireAuth mock
    req.auth = { wallet: 'user123', role: undefined };
    req.wallet = { publicKey: 'user123' };
    next();
  },
}));

// Now import the modules after mocking
import { prisma } from '../lib/prisma.js';
import activityRouter, { olderActivityRoutes } from '../routes/activity/export.js';
import { makeOpenLink } from '../security/link.js';
import { buildCancelXDR } from '../lib/stellar.js';

const app = express();
app.use(express.json());

// Mock authenticated user - must be before router to set req.auth and req.wallet
app.use((req: any, _res, next) => {
  req.user = { id: 'user123' };
  req.auth = { wallet: 'user123', role: undefined };
  req.wallet = { publicKey: 'user123' };
  next();
});

app.use('/api/activity', activityRouter, olderActivityRoutes);

describe('Activity Export Routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('POST /api/activity/:id/resend', () => {
    const envelopeId = 'env123';
    const mockEnvelope = {
      id: envelopeId,
      sender: 'user123',
      status: 'FUNDED',
      amount: '100',
      asset: 'USDC',
      message: 'Test gift',
      expiryTs: Math.floor(Date.now() / 1000) + 3600,
      metadata: {},
    };

    it('should successfully resend an envelope link', async () => {
      // Mock database calls
      // Mock wallet for authentication
      (prisma.wallet.findFirst as any) = vi.fn().mockResolvedValue({
        id: 'wallet123',
        userId: 'user123',
        publicKey: 'user123', // Using 'user123' as the public key for test consistency
      });
      (prisma.envelope.findFirst as any) = vi.fn().mockResolvedValue(mockEnvelope);
      (prisma.emailInvite.findFirst as any) = vi.fn().mockResolvedValue({
        id: 'invite123',
        email: 'recipient@example.com',
        envelopeId,
      });
      (prisma.$transaction as any) = vi.fn().mockImplementation(async (fn: any) => fn(prisma));
      (prisma.envelope.update as any) = vi.fn().mockResolvedValue({ ...mockEnvelope } as any);
      (prisma.jti.create as any) = vi.fn().mockResolvedValue({} as any);
      (prisma.outbox.create as any) = vi.fn().mockResolvedValue({} as any);
      (prisma.emailInvite.update as any) = vi.fn().mockResolvedValue({} as any);

      // Mock link generation
      vi.mocked(makeOpenLink).mockReturnValue({
        url: 'http://localhost:5173/open/env123?t=token',
        jti: 'jti123',
        expiresAt: Date.now() + 1800000,
      });

      const response = await request(app).post(`/api/activity/${envelopeId}/resend`).send();

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        success: true,
        message: 'Link resent successfully',
        resendCount: 1,
        remainingResends: 2,
      });

      // Verify database operations
      expect(prisma.envelope.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: envelopeId },
          data: expect.objectContaining({
            metadata: expect.objectContaining({
              resendCount: 1,
            }),
          }),
        })
      );

      expect(prisma.outbox.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'EMAIL_SEND',
          }),
        })
      );
    });

    it('should enforce rate limiting after 3 resends', async () => {
      const envelopeWithResends = {
        ...mockEnvelope,
        metadata: { resendCount: 3 },
      };

      (prisma.envelope.findFirst as any) = vi.fn().mockResolvedValue(envelopeWithResends);

      const response = await request(app).post(`/api/activity/${envelopeId}/resend`).send();

      expect(response.status).toBe(429);
      expect(response.body.error).toContain('Maximum resend limit reached');
    });

    it('should prevent resending too frequently', async () => {
      const envelopeWithRecentResend = {
        ...mockEnvelope,
        metadata: {
          resendCount: 1,
          lastResentAt: new Date().toISOString(),
        },
      };

      (prisma.envelope.findFirst as any) = vi.fn().mockResolvedValue(envelopeWithRecentResend);

      const response = await request(app).post(`/api/activity/${envelopeId}/resend`).send();

      expect(response.status).toBe(429);
      expect(response.body.error).toMatch(/Please wait \d+ seconds/);
    });

    it('should return 404 for non-existent envelope', async () => {
      (prisma.envelope.findFirst as any) = vi.fn().mockResolvedValue(null);

      const response = await request(app).post(`/api/activity/${envelopeId}/resend`).send();

      expect(response.status).toBe(404);
      expect(response.body.error).toBe('Envelope not found');
    });

    it('should prevent resending envelopes in invalid state', async () => {
      const canceledEnvelope = {
        ...mockEnvelope,
        status: 'CANCELED',
      };

      (prisma.envelope.findFirst as any) = vi.fn().mockResolvedValue(canceledEnvelope);

      const response = await request(app).post(`/api/activity/${envelopeId}/resend`).send();

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('cannot be resent in its current state');
    });
  });

  describe('POST /api/activity/:id/return', () => {
    const envelopeId = 'env456';
    const mockEnvelope = {
      id: envelopeId,
      sender: 'user123',
      status: 'FUNDED',
      amount: '100',
      asset: 'USDC',
      expiryTs: Math.floor(Date.now() / 1000) + 3600,
      metadata: {},
    };

    it('should successfully initiate fund return', async () => {
      // Mock wallet for authentication
      (prisma.wallet.findFirst as any) = vi.fn().mockResolvedValue({
        id: 'wallet123',
        userId: 'user123',
        publicKey: 'user123',
      });
      (prisma.envelope.findFirst as any) = vi.fn().mockResolvedValue(mockEnvelope);
      (prisma.$transaction as any) = vi.fn().mockImplementation(async (fn: any) => fn(prisma));
      (prisma.outbox.create as any) = vi.fn().mockResolvedValue({});
      (prisma.envelope.update as any) = vi.fn().mockResolvedValue({ ...mockEnvelope });
      (prisma.notification.create as any) = vi.fn().mockResolvedValue({});

      vi.mocked(buildCancelXDR).mockResolvedValue('mock-xdr-string');

      const response = await request(app).post(`/api/activity/${envelopeId}/return`).send();

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        success: true,
        message: 'Fund return initiated successfully',
        status: 'PENDING',
        envelopeId,
        amount: '100',
        asset: 'USDC',
      });

      // Verify Stellar transaction was built
      expect(buildCancelXDR).toHaveBeenCalledWith({
        id: envelopeId,
        sender: 'user123',
      });

      // Verify outbox job was created
      expect(prisma.outbox.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'ENVELOPE_RETURN',
            payload: expect.objectContaining({
              envelopeId,
              senderWalletId: 'user123',
              unsignedXDR: 'mock-xdr-string',
            }),
          }),
        })
      );

      // Verify envelope was updated
      expect(prisma.envelope.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: envelopeId },
          data: expect.objectContaining({
            status: 'CANCELED',
            cancelReason: 'Returned to sender by user request',
          }),
        })
      );

      // Verify notification was created with wallet public key
      expect(prisma.notification.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            type: 'SYSTEM',
            title: 'Funds Return Initiated',
            walletAddress: 'user123', // This is the public key from the mocked wallet
            envelopeId,
          }),
        })
      );
    });

    it('should return 404 for non-existent envelope', async () => {
      (prisma.envelope.findFirst as any) = vi.fn().mockResolvedValue(null);

      const response = await request(app).post(`/api/activity/${envelopeId}/return`).send();

      expect(response.status).toBe(404);
      expect(response.body.error).toBe('Envelope not found');
    });

    it('should prevent returning already opened envelopes', async () => {
      const openedEnvelope = {
        ...mockEnvelope,
        status: 'OPENED',
      };

      (prisma.envelope.findFirst as any) = vi.fn().mockResolvedValue(openedEnvelope);

      const response = await request(app).post(`/api/activity/${envelopeId}/return`).send();

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('cannot be returned in OPENED state');
    });

    it('should prevent returning expired envelopes', async () => {
      const expiredEnvelope = {
        ...mockEnvelope,
        expiryTs: Math.floor(Date.now() / 1000) - 3600, // Expired 1 hour ago
      };

      (prisma.envelope.findFirst as any) = vi.fn().mockResolvedValue(expiredEnvelope);

      const response = await request(app).post(`/api/activity/${envelopeId}/return`).send();

      expect(response.status).toBe(400);
      expect(response.body.error).toContain('already expired');
    });

    it('should handle transaction building failures gracefully', async () => {
      (prisma.envelope.findFirst as any) = vi.fn().mockResolvedValue(mockEnvelope);
      vi.mocked(buildCancelXDR).mockRejectedValue(new Error('Network error'));
      (prisma.envelope.update as any) = vi.fn().mockResolvedValue({});

      const response = await request(app).post(`/api/activity/${envelopeId}/return`).send();

      expect(response.status).toBe(500);
      expect(response.body.error).toContain('Failed to initiate fund return');

      // Verify envelope was still updated with failure reason
      expect(prisma.envelope.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: envelopeId },
          data: expect.objectContaining({
            status: 'CANCELED',
            cancelReason: expect.stringContaining('Return failed'),
          }),
        })
      );
    });
  });

  describe('GET /api/activity/export', () => {
    it('exports gift messages and recipients as text even after CSV quoting is decoded', async () => {
      const messages = ['=1+1', '+2', '-3', '@SUM(1,2)', ' \t=4', '\r\n+5', '="Maya, Lee"'];
      const plain = 'Maya, "Lee"\n=1+1';
      const activities = [...messages, plain].map((message, i) => {
        const input = CreateGiftInputSchema.parse({
          mode: 'SINGLE', assetCode: 'XLM', amountAtomic: '30000000', senderWalletId: 'user123',
          recipients: ['=1+1'], expiryTs: 1800000000, message,
        });
        return {
          id: 'env' + i, sender: 'user123', recipient: input.recipients[0], message: input.message,
          amount: input.amountAtomic, asset: input.assetCode, status: 'CREATED', createdAt: new Date(0),
        };
      });
      vi.mocked(prisma.envelope.findMany).mockResolvedValueOnce(activities as any);

      const response = await request(app).get('/api/activity/export').expect(200);
      // Read records, not physical lines. A CSV quote is gone by the time a sheet sees the cell.
      const rows: string[][] = [];
      for await (const row of parseString(response.text, { headers: false })) rows.push(row);
      const [header, ...data] = rows;
      expect(data).toHaveLength(activities.length);
      expect(data.every(row => row.length === header.length)).toBe(true);
      const column = (key: string) => data.map(row => row[header.indexOf(key)]);
      expect(column('message')).toEqual([...messages.map(value => "'" + value), plain]);
      expect(column('recipient')).toEqual(activities.map(() => "'=1+1"));
      expect(column('amount')).toEqual(activities.map(() => '30000000'));
      expect(data.flat().some(cell => /^[=+\-@]/.test(cell.trimStart()))).toBe(false);
    });

    it('should export activity data as CSV', async () => {
      // Mock wallet for authentication
      (prisma.wallet.findFirst as any) = vi.fn().mockResolvedValue({
        id: 'wallet123',
        userId: 'user123',
        publicKey: 'user123',
      });

      const mockActivities = [
        {
          id: 'env1',
          sender: 'user123', // Matches wallet public key
          recipient: 'user456',
          status: 'FUNDED',
          amount: '100',
          asset: 'USDC',
          message: 'Test gift 1',
          projectId: null,
          createdAt: new Date('2024-01-01'),
          openedAt: null,
          expiryTs: 1735689600,
        },
        {
          id: 'env2',
          sender: 'user123',
          recipient: 'user789',
          status: 'OPENED',
          amount: '50',
          asset: 'XLM',
          message: 'Test gift 2',
          projectId: 'proj123',
          createdAt: new Date('2024-01-02'),
          openedAt: new Date('2024-01-03'),
          expiryTs: 1735689600,
        },
      ];

      (prisma.envelope.findMany as any) = vi.fn().mockResolvedValue(mockActivities);

      const response = await request(app).get('/api/activity/export').query({ type: 'sent' });

      expect(response.status).toBe(200);
      expect(response.headers['content-type']).toContain('text/csv');
      expect(response.headers['content-disposition']).toMatch(
        /attachment; filename="activity-export-.*\.csv"/
      );

      // Verify CSV content includes headers and data
      const csvContent = response.text;
      expect(csvContent).toContain('id,type,status,amount,asset');
      expect(csvContent).toContain('env1');
      expect(csvContent).toContain('env2');
    });
  });
});
