import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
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
});
const sent = vi.hoisted(() => vi.fn());
vi.mock('../db/client.js', () => ({ prisma: { outbox: { findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn(), create: vi.fn() } } }));
vi.mock('../../lib/email.js', () => ({ sendInviteEmail: vi.fn().mockResolvedValue({ id: 'mock-email-id' }) }));
vi.mock('resend', () => ({ Resend: vi.fn().mockImplementation(() => ({ emails: { send: sent } })) }));

import { prisma } from '../db/client.js';
import { OutboxWorker } from '../jobs/outbox.js';

/**
 * The worker's log is read by whoever runs the rig, and shown when something goes wrong. It names the mail it is
 * sending by its template and its job; who the mail goes to is private and is never written there.
 */
describe('the mail worker\'s log', () => {
  const ADDRESS = 'maya.recipient@example.invalid';
  const outbox = prisma.outbox as unknown as Record<string, ReturnType<typeof vi.fn>>;
  const lines: string[] = [];

  beforeEach(() => {
    vi.clearAllMocks();
    lines.length = 0;
    for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation((...args) => void lines.push(args.map(String).join(' ')));
    sent.mockResolvedValue({ data: { id: 'mail-1' }, error: null });
  });
  afterEach(() => vi.restoreAllMocks());

  const run = async (template: string, data: Record<string, unknown>) => {
    const job = {
      id: 'job-1', type: 'EMAIL_SEND', payload: { template, to: ADDRESS, data }, runAfter: new Date(), attempts: 0,
      lockedBy: 'here', lockedAt: new Date(), processedAt: null, failedAt: null, createdAt: new Date(),
    };
    outbox.findMany.mockResolvedValueOnce([job]).mockResolvedValueOnce([job]);
    outbox.updateMany.mockResolvedValue({ count: 1 });
    outbox.update.mockResolvedValue(job);
    const worker = new OutboxWorker();
    await worker.tick();
    worker.stop();
  };

  it.each([
    ['standard_gift', { subject: 'Jules sent you a gift', html: '<p>gift</p>', text: 'gift' }],
    ['walletless_claim', { subject: 'A gift', html: '<p>gift</p>' }],
    ['invite', { recipientEmail: ADDRESS, inviteToken: 'token-1', amountDisplay: '5', assetCode: 'XLM', envelopeId: 'envelope-1' }],
  ])('names the mail (%s) and never its recipient', async (template, data) => {
    await run(template, data);
    expect(lines.some((line) => line.includes(`Sending ${template} email`))).toBe(true);
    expect(lines.some((line) => line.includes('successfully'))).toBe(true);
    expect(lines.filter((line) => line.includes(ADDRESS) || line.includes('maya'))).toEqual([]);
  });
});
