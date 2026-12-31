import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const send = vi.fn();
vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(() => ({ emails: { send } })),
}));

const saved = { ...process.env };
const invite = {
  recipientEmail: 'gift@example.test',
  amount: '3',
  assetCode: 'XLM',
  envelopeId: 'e'.repeat(64),
  inviteToken: 'token',
};

/** lib/email.tsx reads its settings at import, so each case imports a fresh copy. */
async function loadSendInviteEmail() {
  vi.resetModules();
  return (await import('../../lib/email.js')).sendInviteEmail;
}

describe('sendInviteEmail', () => {
  beforeEach(() => {
    send.mockReset();
    delete process.env.RESEND_API_KEY;
  });
  afterEach(() => {
    process.env = { ...saved };
  });

  it('fails loudly without a provider outside unit tests instead of returning a fake id', async () => {
    process.env.NODE_ENV = 'development';
    const sendInviteEmail = await loadSendInviteEmail();
    await expect(sendInviteEmail(invite)).rejects.toThrow(/not configured/);
    expect(send).not.toHaveBeenCalled();
  });

  it('treats the documented dummy key as no provider', async () => {
    Object.assign(process.env, { NODE_ENV: 'production', RESEND_API_KEY: 're_dummy_key_for_testing' });
    const sendInviteEmail = await loadSendInviteEmail();
    await expect(sendInviteEmail(invite)).rejects.toThrow(/not configured/);
  });

  it('sends from EMAIL_FROM when a provider is configured', async () => {
    Object.assign(process.env, { NODE_ENV: 'development', RESEND_API_KEY: 're_test', EMAIL_FROM: 'Rig <rig@example.test>' });
    send.mockResolvedValue({ data: { id: 'msg_1' }, error: null });
    const sendInviteEmail = await loadSendInviteEmail();
    await expect(sendInviteEmail(invite)).resolves.toEqual({ id: 'msg_1' });
    expect(send.mock.calls[0][0]).toMatchObject({ from: 'Rig <rig@example.test>', to: 'gift@example.test' });
  });
});
