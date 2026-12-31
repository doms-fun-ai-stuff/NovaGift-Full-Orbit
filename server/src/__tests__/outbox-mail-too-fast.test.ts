import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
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

/** A provider that limits the mails of a second refuses some of a long guest list. That must never use up a mail: money is held for it. */
describe('a gift mail that the provider refuses', () => {
  const outbox = prisma.outbox as unknown as Record<string, ReturnType<typeof vi.fn>>;
  const start = new Date('2026-12-29T21:40:00.000Z').getTime();
  const HOUR = 60 * 60_000;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('RESEND_API_KEY', 're_test'); // made up: the provider itself is a stand-in here
    vi.useFakeTimers({ now: start, toFake: ['Date'] });
    for (const method of ['log', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const row = (over: Record<string, unknown> = {}) => ({
    id: 'mail', type: 'EMAIL_SEND', payload: { template: 'studio_invite', to: 'guest@example.invalid', data: { subject: 'A gift', html: '<p>gift</p>' } },
    runAfter: new Date(start), attempts: 0, lockedBy: 'here', lockedAt: new Date(start), processedAt: null, failedAt: null, createdAt: new Date(start), ...over,
  });

  /** One round of the worker over these jobs, one of them a mail. */
  async function round(jobs: ReturnType<typeof row>[]) {
    outbox.findMany.mockResolvedValueOnce(jobs).mockResolvedValueOnce(jobs).mockResolvedValue([]);
    outbox.updateMany.mockResolvedValue({ count: 1 });
    outbox.update.mockResolvedValue(jobs[0]);
    const worker = new OutboxWorker();
    await worker.tick();
    worker.stop();
    expect(sent).toHaveBeenCalledTimes(1);
    return (worker as unknown as { id: string }).id;
  }
  const refuses = (name: string) => sent.mockResolvedValue({ data: null, error: { name, message: 'No.' } });
  /** What the worker wrote on a job after a refusal. */
  const written = (method: 'update' | 'updateMany') => outbox[method].mock.calls.map(([call]) => call).filter(({ data }) => data.lastError);

  it.each(['standard_gift', 'studio_invite', 'walletless_claim'])('for coming too fast waits and uses no attempt, also before its last one (%s)', async (template) => {
    refuses('rate_limit_exceeded');
    const worker = await round([row({ attempts: 4, payload: { template, to: 'guest@example.invalid', data: { subject: 'A gift', html: '<p>gift</p>' } } })]);
    expect(written('update')).toEqual([]);
    expect(written('updateMany')).toEqual([{
      // A mail that another worker has taken since, because this one slept for longer than a lock lasts, is left alone.
      where: { id: 'mail', lockedBy: worker, lockedAt: new Date(start), processedAt: null },
      data: { lockedBy: null, lockedAt: null, lastError: 'mail_provider_busy', runAfter: expect.any(Date) },
    }]);
  });

  it.each([
    [0, 1_000, 2_000],
    [20_000, 10_000, 20_000],
    [HOUR - 1, 30_000, 60_000],
  ])('waits longer the longer it has waited, so that a long list does not stand before the payouts (%i ms: %i to %i)', async (age, least, most) => {
    refuses('rate_limit_exceeded');
    for (const [chance, wait] of [[0, least], [1, most]]) {
      for (const mock of [sent, outbox.update, outbox.updateMany]) mock.mockClear();
      vi.spyOn(Math, 'random').mockReturnValue(chance);
      await round([row({ createdAt: new Date(start - age) })]);
      expect(written('updateMany')[0].data.runAfter.getTime() - start).toBe(wait);
    }
  });

  it('uses attempts again an hour after it was queued, so that nobody is asked for ever', async () => {
    refuses('rate_limit_exceeded');
    await round([row({ attempts: 4, createdAt: new Date(start - HOUR) })]);
    expect(written('update')).toEqual([{ where: { id: 'mail' }, data: expect.objectContaining({ attempts: 5, failedAt: new Date(start) }) }]);
  });

  it('lets a payout of the same round go out at once, and the round ends without waiting for the mail', async () => {
    const paid = vi.spyOn(OutboxWorker.prototype as unknown as { handleQrPayout: () => Promise<void> }, 'handleQrPayout').mockResolvedValue();
    const timers = vi.spyOn(globalThis, 'setTimeout');
    refuses('rate_limit_exceeded');
    await round([row(), row({ id: 'payout', type: 'QR_PAYOUT', payload: {} })]);
    expect(paid).toHaveBeenCalledTimes(1);
    expect(timers).not.toHaveBeenCalled();
    expect([...written('update'), ...written('updateMany')].map(({ where }) => where.id)).toEqual(['mail']);
  });

  it.each(['daily_quota_exceeded', 'validation_error', 'application_error'])('for any other reason (%s) uses an attempt, and the fifth is the last', async (name) => {
    refuses(name);
    await round([row()]);
    expect(written('update')[0].data).toMatchObject({ attempts: 1, runAfter: new Date(start + 2_000), lastError: 'Email send failed: No.' });
    for (const mock of [sent, outbox.update]) mock.mockClear();
    await round([row({ attempts: 4 })]);
    expect(written('update')[0].data).toMatchObject({ attempts: 5, failedAt: new Date(start) });
  });

  it('uses an attempt as before when the answer never came', async () => {
    sent.mockRejectedValue(new Error('fetch failed'));
    await round([row()]);
    expect(written('update')[0].data).toMatchObject({ attempts: 1, runAfter: new Date(start + 2_000) });
  });
});
