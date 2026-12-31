import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

// Hoisted env setup for testing (no external email/network calls)
vi.hoisted(() => {
  // A configured key: the worker now fails email jobs when no provider is set (see the test below).
  process.env.RESEND_API_KEY = 're_outbox_spec_key';
  process.env.EMAIL_FROM = 'test@example.com';
  process.env.FROM_EMAIL = 'test@example.com';
  // The settings config/env.ts requires, so this file also runs on its own (the suite shares one process).
  process.env.APP_BASE_URL ??= 'http://localhost:5173';
  process.env.HORIZON_URL ??= 'http://127.0.0.1:65535';
  process.env.SOROBAN_RPC_URL ??= 'http://127.0.0.1:65535';
  process.env.NETWORK_PASSPHRASE ??= 'Test SDF Network ; September 2015';
  process.env.DATABASE_URL ??= 'postgresql://qa@127.0.0.1:9/unused';
  process.env.JWT_SECRET ??= 'outbox-spec-secret';
  process.env.WEB_AUTH_DOMAIN ??= 'localhost';
  process.env.WEB_AUTH_HOME_DOMAIN ??= 'localhost';
  return true;
});

// Mock the prisma client before importing
vi.mock('../db/client.js', () => ({
  prisma: {
    outbox: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    },
  },
}));

// Mock hostname and process.pid
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  return {
    ...actual,
    hostname: () => 'test-host',
  };
});

// Mock email service (ESM path)
vi.mock('../../lib/email.js', () => ({
  sendInviteEmail: vi.fn().mockResolvedValue({ id: 'mock-email-id' }),
}));

// Mock Resend API to prevent external network calls
const deliveredMail = vi.hoisted(() => vi.fn().mockResolvedValue({ data: { id: 'mock-id' } }));
vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(() => ({
    emails: { send: deliveredMail },
  })),
}));

// Import after mocking
import { OutboxWorker, SENT_EMAIL_MARKER, redactDeliveredEmail } from '../jobs/outbox.js';
import { PayoutWaitError } from '../lib/payout-reconcile.js';
import { prisma } from '../db/client.js';
import { sendInviteEmail } from '../../lib/email.js';

// Type cast for testing
const mockPrisma = prisma as any;

describe('OutboxWorker', () => {
  let worker: OutboxWorker;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    worker = new OutboxWorker();
    // Reset sendInviteEmail mock
    vi.mocked(sendInviteEmail).mockResolvedValue({ id: 'mock-email-id' });
  });

  afterEach(() => {
    worker.stop();
    vi.useRealTimers();
  });

  describe('tick', () => {
    it('should process jobs when available', async () => {
      const mockJob = {
        id: 'job1',
        type: 'EMAIL_SEND',
        payload: { to: 'test@example.com', template: 'welcome', data: {} },
        runAfter: new Date(),
        attempts: 0,
        lockedBy: null,
        lockedAt: null,
        processedAt: null,
        failedAt: null,
        createdAt: new Date(),
      };

      // Mock finding unlocked jobs
      mockPrisma.outbox.findMany
        .mockResolvedValueOnce([mockJob]) // Jobs to lock
        .mockResolvedValueOnce([{ ...mockJob, lockedBy: 'test-host-' + process.pid }]); // Locked jobs

      // Mock updating jobs
      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.outbox.update.mockResolvedValue(mockJob);

      await worker.tick();

      // Verify jobs were locked
      expect(mockPrisma.outbox.updateMany).toHaveBeenCalledWith({
        where: expect.objectContaining({
          id: { in: ['job1'] },
          lockedBy: null,
        }),
        data: expect.objectContaining({
          lockedBy: expect.stringContaining('test-host'),
          lockedAt: expect.any(Date),
        }),
      });

      // Verify job was marked as processed
      expect(mockPrisma.outbox.update).toHaveBeenCalledWith({
        where: { id: 'job1' },
        data: expect.objectContaining({
          processedAt: expect.any(Date),
          lockedBy: null,
          lockedAt: null,
        }),
      });
    });

    it('should handle no available jobs gracefully', async () => {
      mockPrisma.outbox.findMany.mockResolvedValueOnce([]);
      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 0 });

      await worker.tick();

      // Only conditional maintenance, with no new leases: two writes of the tick, and one of the look for receipts beside it.
      expect(mockPrisma.outbox.updateMany).toHaveBeenCalledTimes(3);
      expect(mockPrisma.outbox.updateMany).toHaveBeenCalledWith({
        where: {
          type: 'QR_PAYOUT', confirmedAt: { not: null }, processedAt: null, txHash: { not: null, notIn: [''] },
          OR: [{ lockedAt: null }, { lockedAt: { lt: new Date(Date.now() - 60_000) } }],
        },
        data: { processedAt: new Date(), lockedBy: null, lockedAt: null, failedAt: null, lastError: null },
      });
      expect(mockPrisma.outbox.update).not.toHaveBeenCalled();
    });

    it('should release stale locks', async () => {
      mockPrisma.outbox.findMany.mockResolvedValueOnce([]);
      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 1 });

      await worker.tick();

      // Check that stale locks were released: by the tick for every job but a receipt, then by the look for the receipts
      const receipts = { type: 'EMAIL_SEND', dedupeKey: { startsWith: 'receipt:' } };
      for (const [call, which] of [[2, { OR: [{ dedupeKey: null }, { NOT: receipts }] }], [3, receipts]] as const) {
        expect(mockPrisma.outbox.updateMany).toHaveBeenNthCalledWith(call, {
          where: {
            ...which,
            lockedAt: { lt: expect.any(Date) },
            confirmedAt: null,
            processedAt: null,
            failedAt: null,
          },
          data: {
            lockedBy: null,
            lockedAt: null,
          },
        });
      }
    });
  });

  describe('job processing', () => {
    it('should retry failed jobs with exponential backoff', async () => {
      const mockJob = {
        id: 'job1',
        type: 'UNKNOWN_TYPE', // Will cause an error
        payload: {},
        runAfter: new Date(),
        attempts: 1,
        lockedBy: 'test-host-' + process.pid,
        lockedAt: new Date(),
        processedAt: null,
        failedAt: null,
        createdAt: new Date(),
      };

      mockPrisma.outbox.findMany.mockResolvedValueOnce([mockJob]).mockResolvedValueOnce([mockJob]);

      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.outbox.update.mockResolvedValue(mockJob);

      await worker.tick();

      // Verify job was marked for retry
      expect(mockPrisma.outbox.update).toHaveBeenCalledWith({
        where: { id: 'job1' },
        data: expect.objectContaining({
          attempts: 2,
          runAfter: expect.any(Date),
          lockedBy: null,
          lockedAt: null,
        }),
      });
    });

    it('should mark job as permanently failed after max attempts', async () => {
      const mockJob = {
        id: 'job1',
        type: 'UNKNOWN_TYPE',
        payload: {},
        runAfter: new Date(),
        attempts: 4, // One less than MAX_ATTEMPTS
        lockedBy: 'test-host-' + process.pid,
        lockedAt: new Date(),
        processedAt: null,
        failedAt: null,
        createdAt: new Date(),
      };

      mockPrisma.outbox.findMany.mockResolvedValueOnce([mockJob]).mockResolvedValueOnce([mockJob]);

      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.outbox.update.mockResolvedValue(mockJob);

      await worker.tick();

      // Verify job was marked as failed
      expect(mockPrisma.outbox.update).toHaveBeenCalledWith({
        where: { id: 'job1' },
        data: expect.objectContaining({
          failedAt: expect.any(Date),
          attempts: 5,
          lockedBy: null,
          lockedAt: null,
        }),
      });
    });
  });

  describe('safety', () => {
    it('fails an email job instead of marking it sent when no provider is configured', async () => {
      const job = {
        id: 'job-mail',
        type: 'EMAIL_SEND',
        payload: { to: 'guest@example.com', template: 'studio_invite', data: { subject: 'Hi', html: '<p>Hi</p>' } },
        attempts: 0,
      };
      mockPrisma.outbox.findMany.mockResolvedValueOnce([job]).mockResolvedValueOnce([job]);
      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 1 });
      const saved = process.env.RESEND_API_KEY;
      process.env.RESEND_API_KEY = '';
      try {
        await worker.tick();
      } finally {
        process.env.RESEND_API_KEY = saved;
      }

      expect(mockPrisma.outbox.update).toHaveBeenCalledWith({
        where: { id: 'job-mail' },
        data: expect.objectContaining({ attempts: 1, lastError: 'Email provider is not configured' }),
      });
      expect(mockPrisma.outbox.update).not.toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ processedAt: expect.any(Date) }) })
      );
    });

    it.each(['studio_invite', 'standard_gift', 'claimpass_reminder', 'bound_gift'])(
      'delivers %s from the configured sender to one inbox with both parts intact',
      async (template) => {
        const to = 'maya@inbox.test';
        const data = { subject: 'Jules & "Lee" שלום', html: '<b>Jules</b>', text: 'Jules' };
        const job = { id: 'mail', type: 'EMAIL_SEND', payload: { template, to, data }, attempts: 0 };
        mockPrisma.outbox.findMany.mockResolvedValueOnce([job]).mockResolvedValueOnce([job]);
        mockPrisma.outbox.updateMany.mockResolvedValue({ count: 1 });
        await worker.tick();
        expect(deliveredMail).toHaveBeenCalledTimes(1);
        const [sent] = deliveredMail.mock.calls[0];
        expect(Object.keys(sent).sort()).toEqual(['from', 'html', 'subject', 'text', 'to']);
        expect(sent.from === 'test@example.com' && sent.to === to, 'addresses').toBe(true);
        expect(sent.subject === data.subject, 'subject').toBe(true);
        expect(sent.html === data.html, 'HTML').toBe(true);
        expect(sent.text === data.text, 'plain text').toBe(true);
      }
    );

    it('drops a delivered email\'s body and claim link in the same update that marks it processed', async () => {
      const link = 'http://localhost:5173/claim-pass/' + 'a'.repeat(64);
      const job = {
        id: 'job-sent',
        type: 'EMAIL_SEND',
        payload: {
          to: 'guest@example.com',
          template: 'standard_gift',
          data: { subject: 'A gift for you', html: '<a href="' + link + '">Open</a>', text: 'Open ' + link },
        },
        attempts: 0,
      };
      mockPrisma.outbox.findMany.mockResolvedValueOnce([job]).mockResolvedValueOnce([job]);
      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 1 });
      await worker.tick();

      expect(mockPrisma.outbox.update).toHaveBeenCalledTimes(1);
      const { data } = mockPrisma.outbox.update.mock.calls[0][0];
      expect(data.processedAt).toBeInstanceOf(Date);
      expect(data.payload).toEqual({
        template: 'standard_gift',
        to: 'guest@example.com',
        data: { subject: 'A gift for you', body: SENT_EMAIL_MARKER },
      });
      expect(JSON.stringify(data.payload)).not.toContain('claim-pass');
    });

    it('keeps a failed email\'s body so the retry can still send it', async () => {
      const job = {
        id: 'job-unsent',
        type: 'EMAIL_SEND',
        payload: { to: 'guest@example.com', template: 'studio_invite', data: { subject: 'Hi', html: '<p>Hi</p>' } },
        attempts: 0,
      };
      mockPrisma.outbox.findMany.mockResolvedValueOnce([job]).mockResolvedValueOnce([job]);
      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 1 });
      const saved = process.env.RESEND_API_KEY;
      process.env.RESEND_API_KEY = '';
      try {
        await worker.tick();
      } finally {
        process.env.RESEND_API_KEY = saved;
      }
      for (const [{ data }] of mockPrisma.outbox.update.mock.calls) expect(data).not.toHaveProperty('payload');
    });

    it('keeps only the recipient, template, subject and the ids other jobs look up', () => {
      const invite = {
        template: 'invite',
        to: 'guest@example.com',
        data: { recipientEmail: 'guest@example.com', inviteToken: 'secret-token', envelopeId: 'env-1', expiryTs: 1700000000, preimage: 'p' },
      };
      expect(redactDeliveredEmail(invite)).toEqual({
        template: 'invite',
        to: 'guest@example.com',
        data: { envelopeId: 'env-1', expiryTs: 1700000000, body: SENT_EMAIL_MARKER },
      });
      expect(redactDeliveredEmail(null)).toEqual({ data: { body: SENT_EMAIL_MARKER } });
    });

    it('does not start a tick while the previous one is still running', async () => {
      let release!: () => void;
      mockPrisma.outbox.updateMany.mockImplementationOnce(
        () => new Promise((resolve) => (release = () => resolve({ count: 0 })))
      );
      mockPrisma.outbox.findMany.mockResolvedValue([]);

      const first = worker.tick();
      await worker.tick(); // returns at once: the first tick holds the guard
      release();
      await first;

      // One tick: two writes and its batch, and beside it one write and one read of the look for receipts.
      await vi.waitFor(() => expect(mockPrisma.outbox.findMany).toHaveBeenCalledTimes(2));
      expect(mockPrisma.outbox.updateMany).toHaveBeenCalledTimes(3);
    });

    it('lets a payout wait without using an attempt, keeping its place when the delay is 0', async () => {
      const job = { id: 'job-wait', type: 'QR_PAYOUT', attempts: 2, lockedAt: new Date() };
      const handleJobError = (error: Error) =>
        (worker as unknown as { handleJobError(j: unknown, e: unknown): Promise<void> }).handleJobError(job, error);

      await handleJobError(new PayoutWaitError('payout_waiting_for_sequence', 0));
      expect(mockPrisma.outbox.updateMany).toHaveBeenLastCalledWith({
        where: { id: 'job-wait', lockedAt: job.lockedAt, lockedBy: worker.id, confirmedAt: null },
        data: { lockedBy: null, lockedAt: null, lastError: 'payout_waiting_for_sequence' },
      });

      const before = Date.now();
      await handleJobError(new PayoutWaitError('qa_transport_interrupted', 5000));
      const { data } = mockPrisma.outbox.updateMany.mock.lastCall[0];
      expect(data.attempts).toBeUndefined();
      expect(data.runAfter.getTime()).toBeGreaterThanOrEqual(before + 5000);
    });

    it('gives each worker instance its own lock id', () => {
      expect(new OutboxWorker().id).not.toBe(new OutboxWorker().id);
    });
  });

  describe('worker lifecycle', () => {
    it('should start and stop the worker', async () => {
      // Mock empty job list for start
      mockPrisma.outbox.findMany.mockResolvedValue([]);
      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 0 });

      await worker.start();

      // Worker should be running
      expect(worker['isRunning']).toBe(true);
      expect(worker['intervalId']).not.toBeNull();

      worker.stop();

      // Worker should be stopped
      expect(worker['isRunning']).toBe(false);
      expect(worker['intervalId']).toBeNull();
    });

    it('should not start multiple times', async () => {
      const consoleSpy = vi.spyOn(console, 'log');

      // Mock empty job list for start
      mockPrisma.outbox.findMany.mockResolvedValue([]);
      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 0 });

      await worker.start();
      await worker.start(); // Try to start again

      expect(consoleSpy).toHaveBeenCalledWith('[Outbox] Worker already running');

      consoleSpy.mockRestore();
    });
  });

  describe('job handlers', () => {
    it('should handle EMAIL_SEND jobs with invite template and display name', async () => {
      const mockJob = {
        id: 'job1',
        type: 'EMAIL_SEND',
        payload: {
          template: 'invite',
          to: 'test@example.com',
          data: {
            recipientEmail: 'test@example.com',
            inviteToken: 'test-token-123',
            amountDisplay: '100',
            assetCode: 'XLM',
            envelopeId: 'envelope-123',
            senderName: 'Alice',
          },
        },
        runAfter: new Date(),
        attempts: 0,
        lockedBy: 'test-host-' + process.pid,
        lockedAt: new Date(),
        processedAt: null,
        failedAt: null,
        createdAt: new Date(),
      };

      mockPrisma.outbox.findMany.mockResolvedValueOnce([mockJob]).mockResolvedValueOnce([mockJob]);

      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.outbox.update.mockResolvedValue(mockJob);

      await worker.tick();

      // Verify sendInviteEmail was called with the correct parameters
      expect(sendInviteEmail).toHaveBeenCalledWith({
        recipientEmail: 'test@example.com',
        amount: '100',
        assetCode: 'XLM',
        envelopeId: 'envelope-123',
        inviteToken: 'test-token-123',
        senderName: 'Alice',
      });

      // Verify job was marked as processed
      expect(mockPrisma.outbox.update).toHaveBeenCalledWith({
        where: { id: 'job1' },
        data: expect.objectContaining({
          processedAt: expect.any(Date),
          lockedBy: null,
          lockedAt: null,
        }),
      });
    });

    it('should handle EMAIL_SEND jobs with formatted public key', async () => {
      const mockJob = {
        id: 'job2',
        type: 'EMAIL_SEND',
        payload: {
          template: 'invite',
          to: 'recipient@example.com',
          data: {
            recipientEmail: 'recipient@example.com',
            inviteToken: 'token-456',
            amountDisplay: '50',
            assetCode: 'USDC',
            envelopeId: 'envelope-456',
            senderName: 'GCKW...ZTK4', // Formatted public key
          },
        },
        runAfter: new Date(),
        attempts: 0,
        lockedBy: 'test-host-' + process.pid,
        lockedAt: new Date(),
        processedAt: null,
        failedAt: null,
        createdAt: new Date(),
      };

      mockPrisma.outbox.findMany.mockResolvedValueOnce([mockJob]).mockResolvedValueOnce([mockJob]);

      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.outbox.update.mockResolvedValue(mockJob);

      await worker.tick();

      // Verify sendInviteEmail was called with formatted sender name
      expect(sendInviteEmail).toHaveBeenCalledWith({
        recipientEmail: 'recipient@example.com',
        amount: '50',
        assetCode: 'USDC',
        envelopeId: 'envelope-456',
        inviteToken: 'token-456',
        senderName: 'GCKW...ZTK4',
      });
    });

    it('should fail EMAIL_SEND jobs with missing required fields', async () => {
      const consoleWarnSpy = vi.spyOn(console, 'warn');
      const mockJob = {
        id: 'job2',
        type: 'EMAIL_SEND',
        payload: {
          template: 'invite',
          to: 'test@example.com',
          data: {
            // Missing required fields: inviteToken, amountDisplay, envelopeId
            recipientEmail: 'test@example.com',
            assetCode: 'XLM',
          },
        },
        runAfter: new Date(),
        attempts: 0,
        lockedBy: 'test-host-' + process.pid,
        lockedAt: new Date(),
        processedAt: null,
        failedAt: null,
        createdAt: new Date(),
      };

      mockPrisma.outbox.findMany.mockResolvedValueOnce([mockJob]).mockResolvedValueOnce([mockJob]);

      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.outbox.update.mockResolvedValue(mockJob);

      await worker.tick();

      // Verify warning was logged
      expect(consoleWarnSpy).toHaveBeenCalledWith(
        '[Outbox] Missing required fields in invite email payload:',
        ['inviteToken', 'amountDisplay', 'envelopeId'] // field names only, never the payload's values
      );

      // Verify job was marked for retry (not processed)
      expect(mockPrisma.outbox.update).toHaveBeenCalledWith({
        where: { id: 'job2' },
        data: expect.objectContaining({
          attempts: 1,
          runAfter: expect.any(Date),
        }),
      });

      consoleWarnSpy.mockRestore();
    });

    it('records PUSH_SEND as not supported, in one line without the token or message', async () => {
      const consoleSpy = vi.spyOn(console, 'log');
      const mockJob = {
        id: 'job1',
        type: 'PUSH_SEND',
        payload: {
          token: 'device-token',
          title: 'Test Notification',
          body: 'Test message',
        },
        runAfter: new Date(),
        attempts: 0,
        lockedBy: 'test-host-' + process.pid,
        lockedAt: new Date(),
        processedAt: null,
        failedAt: null,
        createdAt: new Date(),
      };

      mockPrisma.outbox.findMany.mockResolvedValueOnce([mockJob]).mockResolvedValueOnce([mockJob]);

      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.outbox.update.mockResolvedValue(mockJob);

      // Use real timers for this test to avoid timeout issues
      vi.useRealTimers();
      await worker.tick();
      vi.useFakeTimers();

      expect(consoleSpy).toHaveBeenCalledWith('[Outbox] PUSH_SEND is not supported in this build');
      const logged = JSON.stringify(consoleSpy.mock.calls);
      expect(logged).not.toContain('device-token');
      expect(logged).not.toContain('Test message');

      consoleSpy.mockRestore();
    });

    it('records NFT_MINT as not supported, in one line without the payload', async () => {
      const consoleSpy = vi.spyOn(console, 'log');
      const mockJob = {
        id: 'job-nft',
        type: 'NFT_MINT',
        payload: { envelopeId: 'envelope-1', recipient: 'GRECIPIENT', txHash: 'hash-1' },
        runAfter: new Date(),
        attempts: 0,
        lockedBy: 'test-host-' + process.pid,
        lockedAt: new Date(),
        processedAt: null,
        failedAt: null,
        createdAt: new Date(),
      };

      mockPrisma.outbox.findMany.mockResolvedValueOnce([mockJob]).mockResolvedValueOnce([mockJob]);
      mockPrisma.outbox.updateMany.mockResolvedValue({ count: 1 });
      mockPrisma.outbox.update.mockResolvedValue(mockJob);

      vi.useRealTimers();
      await worker.tick();
      vi.useFakeTimers();

      expect(consoleSpy).toHaveBeenCalledWith('[Outbox] NFT_MINT is not supported in this build');
      expect(JSON.stringify(consoleSpy.mock.calls)).not.toContain('envelope-1');

      consoleSpy.mockRestore();
    });
  });
});

describe('Outbox helper functions', () => {
  it('should create an outbox job', async () => {
    const mockJob = {
      id: 'job1',
      type: 'EMAIL_SEND',
      payload: { to: 'test@example.com' },
      runAfter: new Date(),
      attempts: 0,
      lockedBy: null,
      lockedAt: null,
      processedAt: null,
      failedAt: null,
      createdAt: new Date(),
    };

    mockPrisma.outbox.create.mockResolvedValue(mockJob);

    const result = await mockPrisma.outbox.create({
      data: {
        type: 'EMAIL_SEND',
        payload: { to: 'test@example.com' },
      },
    });

    expect(result).toEqual(mockJob);
    expect(mockPrisma.outbox.create).toHaveBeenCalledWith({
      data: {
        type: 'EMAIL_SEND',
        payload: { to: 'test@example.com' },
      },
    });
  });
});
