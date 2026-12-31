import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
vi.mock('resend', () => ({ Resend: class { emails = { send }; } }));
vi.mock('../config/env.js', () => ({ env: { RESEND_API_KEY: 're_test', EMAIL_FROM: 'Rig <rig@example.test>', NODE_ENV: 'development' } }));

const { EMAIL_SEND_TIMEOUT_MS, sendEmail } = await import('../lib/email.js');

const mail = { to: 'guest@example.test', subject: 'You are invited', html: '<p>Hello</p>' };
const taken = { data: { id: 'msg_1' }, error: null };
const refused = (name: string) => ({ data: null, error: { name, message: 'No.' } });

/** What became of one mail, with the clock moved on until it is settled. */
async function settled(sending: Promise<unknown>) {
  const from = Date.now();
  let took = 0;
  const result = sending.then(
    (value) => { took = Date.now() - from; return { value }; },
    (error: Error) => { took = Date.now() - from; return { error }; }
  );
  await vi.advanceTimersByTimeAsync(60_000);
  return { ...(await result), took } as { value?: unknown; error?: Error; took: number };
}

describe('a provider that says "too fast"', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    send.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it('gets the same message again a second later, until it takes it', async () => {
    send.mockResolvedValueOnce(refused('rate_limit_exceeded')).mockResolvedValueOnce(refused('rate_limit_exceeded')).mockResolvedValue(taken);
    const { value, took } = await settled(sendEmail({ ...mail, idempotencyKey: 'key-1' }));
    expect(value).toEqual({ success: true, id: 'msg_1' });
    expect(send).toHaveBeenCalledTimes(3);
    expect(send.mock.calls[2]).toEqual(send.mock.calls[0]);
    expect(took).toBeGreaterThanOrEqual(2_000);
    expect(took).toBeLessThan(2_600);
  });

  it('is asked no longer than the caller waits, and the caller hears of the failure', async () => {
    send.mockResolvedValue(refused('rate_limit_exceeded'));
    const { error, took } = await settled(sendEmail(mail));
    expect(error?.message).toBe('Email provider rejected message');
    expect(took).toBeLessThanOrEqual(EMAIL_SEND_TIMEOUT_MS);
    expect(send.mock.calls.length).toBeGreaterThan(5);
    expect(send.mock.calls.length).toBeLessThan(12);
  });

  it.each(['daily_quota_exceeded', 'monthly_quota_exceeded', 'validation_error', 'application_error'])('is not what "%s" says: one try', async (name) => {
    send.mockResolvedValue(refused(name));
    const { error } = await settled(sendEmail(mail));
    expect(error?.message).toBe('Email provider rejected message');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('is never asked again when an answer is missing: that mail may have gone out', async () => {
    send.mockResolvedValueOnce(refused('rate_limit_exceeded')).mockReturnValue(new Promise(() => {}));
    const { error, took } = await settled(sendEmail(mail));
    expect(error?.name).toBe('EmailTimeoutError');
    expect(send).toHaveBeenCalledTimes(2);
    expect(took).toBe(EMAIL_SEND_TIMEOUT_MS);
  });
});
