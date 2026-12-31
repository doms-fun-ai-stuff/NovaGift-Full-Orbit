import { describe, it, expect, vi, beforeEach } from 'vitest';

const send = vi.fn();
const env = { NODE_ENV: 'development', RESEND_API_KEY: '', EMAIL_FROM: 'NovaGift Rig <rig@example.test>' };

vi.mock('../../config/env.js', () => ({ env }));
vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(() => ({ emails: { send } })),
}));

/** email.ts builds its client at import, so each case imports a fresh copy. */
async function loadSendEmail() {
  vi.resetModules();
  return (await import('../email.js')).sendEmail;
}

const message = { to: 'guest@example.test', subject: 'Hello', html: '<p>Hello</p>' };

describe('sendEmail', () => {
  beforeEach(() => {
    send.mockReset();
    Object.assign(env, { NODE_ENV: 'development', RESEND_API_KEY: '' });
  });

  it.each(['development', 'production'])('fails loudly without a provider in %s', async (nodeEnv) => {
    Object.assign(env, { NODE_ENV: nodeEnv });
    const sendEmail = await loadSendEmail();
    await expect(sendEmail(message)).rejects.toThrow(/not configured/);
  });

  it('only unit tests may run without a provider, and the result says nothing was sent', async () => {
    Object.assign(env, { NODE_ENV: 'test' });
    const sendEmail = await loadSendEmail();
    await expect(sendEmail(message)).resolves.toMatchObject({ success: true, mock: true });
  });

  it('sends from EMAIL_FROM with the plain-text alternative', async () => {
    Object.assign(env, { RESEND_API_KEY: 're_test' });
    send.mockResolvedValue({ data: { id: 'msg_1' }, error: null });
    const sendEmail = await loadSendEmail();
    await expect(sendEmail({ ...message, text: 'Hello' })).resolves.toEqual({ success: true, id: 'msg_1' });
    expect(send).toHaveBeenCalledWith({ from: 'NovaGift Rig <rig@example.test>', ...message, text: 'Hello' });
  });

  it('passes a key on for a mail that may be tried again, and nothing for one that has none', async () => {
    Object.assign(env, { RESEND_API_KEY: 're_test' });
    send.mockResolvedValue({ data: { id: 'msg_3' }, error: null });
    const sendEmail = await loadSendEmail();
    await sendEmail({ ...message, idempotencyKey: 'receipt:one' });
    await sendEmail(message);
    expect(send.mock.calls.map((call) => call.slice(1))).toEqual([[{ idempotencyKey: 'receipt:one' }], []]);
    expect(send.mock.calls[0][0]).not.toHaveProperty('idempotencyKey');
  });

  it('lets a caller override the sender', async () => {
    Object.assign(env, { RESEND_API_KEY: 're_test' });
    send.mockResolvedValue({ data: { id: 'msg_2' }, error: null });
    const sendEmail = await loadSendEmail();
    await sendEmail({ ...message, from: 'Other <other@example.test>' });
    expect(send.mock.calls[0][0].from).toBe('Other <other@example.test>');
  });

  it('stops waiting for a provider that does not answer within 15 seconds, with an error that says so (round 4, C1)', async () => {
    Object.assign(env, { RESEND_API_KEY: 're_test' });
    send.mockReturnValue(new Promise(() => {})); // the provider never answers
    vi.useFakeTimers();
    try {
      const sendEmail = await loadSendEmail();
      let outcome: unknown = 'still waiting';
      sendEmail(message).then(
        () => (outcome = 'sent'),
        (error: unknown) => (outcome = error),
      );
      await vi.advanceTimersByTimeAsync(14_999);
      expect(outcome).toBe('still waiting');
      await vi.advanceTimersByTimeAsync(1);
      expect(outcome, 'after 15 seconds the caller is told the provider did not answer').toBeInstanceOf(Error);
      expect([(outcome as Error).name, (outcome as Error).message]).toEqual(['EmailTimeoutError', 'Email provider did not answer in time']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('throws when the provider rejects the message or returns no id', async () => {
    Object.assign(env, { RESEND_API_KEY: 're_test' });
    const sendEmail = await loadSendEmail();
    send.mockResolvedValueOnce({ data: null, error: { name: 'validation_error', message: 'nope' } });
    await expect(sendEmail(message)).rejects.toThrow('Email provider rejected message');
    send.mockResolvedValueOnce({ data: {}, error: null });
    await expect(sendEmail(message)).rejects.toThrow('Email provider rejected message');
  });
});
