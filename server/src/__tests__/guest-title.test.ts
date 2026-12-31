import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, expect, it, vi } from 'vitest';
import { app, deadline, fixture } from './helpers/funding-sim.js';
import { sendEmail } from '../lib/email.js';
import { renderClaimReminderEmail, renderGiftEmail } from '../lib/studio-emails.js';

beforeEach(() => {
  vi.stubEnv('VERIFIED_NAMES', 'false');
  vi.stubEnv('BOUND_GIFTS', 'false');
  vi.mocked(sendEmail).mockClear();
});

const email = 'ari@example.test';
const mail = { amount: '5', assetCode: 'XLM', claimUrl: 'http://127.0.0.1/claim-pass/', expiresAt: deadline };
function pass(direct: boolean, status = 'ISSUED') {
  const f = fixture();
  const name = direct ? 'Gift for maya@example.test' : 'Nova@Nine';
  Object.assign(f.project, { name, kind: direct ? 'STANDARD' : 'QR_EVENT' });
  Object.assign(f.event, {
    eventType: direct ? 'DIRECT' : 'POOL', startAt: new Date(+deadline - 7200000),
    endAt: new Date(+deadline - 3600000), redemptionEndsAt: deadline, graceMinutes: 0, redemptionMode: 'AFTER_EVENT',
  });
  Object.assign(f.client, { claimPassToken: { findUnique: async () => null } });
  Object.assign(f.client.outbox, { findFirst: async () => null });
  Object.assign(f.client.claimPass, {
    findUnique: async () => ({
      id: 'one', status, projectId: f.project.id, project: f.client.project.findUnique(), email,
      issuedAt: new Date(+deadline - 7200000), expiresAt: deadline, reservedAmount: '5',
    }),
    updateMany: async ({ data }: { data: { tokenHash?: string } }) => ({ count: data.tokenHash ? 1 : 0 }),
  });
  return { ...f, name };
}

for (const direct of [false, true]) {
  const kind = direct ? 'GIFT' : 'PASS';
  it.each(['ISSUED', 'REDEEMED'])(kind + ' %s gives guests only the public title', async status => {
    const { name } = pass(direct, status);
    const { body } = await request(app).get('/api/qr/passes/' + randomUUID()).expect(200);
    expect(body.kind).toBe(kind);
    expect(body.projectName).toBe(direct ? null : name);
    if (status === 'REDEEMED') expect(body.eventName).toBe(direct ? null : name);
  });

  it(kind + ' reminder and mail use the public title', async () => {
    const { name, project } = pass(direct);
    const reminder = renderClaimReminderEmail({ ...mail, kind: 'last_day', passKind: direct ? 'GIFT' : 'SPOT', eventName: name });
    for (const part of [reminder.subject, reminder.text, reminder.html]) expect(part.includes(name)).toBe(!direct);
    const result = await request(app).post('/api/qr/projects/' + project.id + '/claim-passes/one/resend').send({});
    if (direct) {
      expect(result.body.error).toBe('not_qr_event');
      expect(sendEmail).not.toHaveBeenCalled();
      expect(JSON.stringify(renderGiftEmail({ ...mail, projectName: name })).includes(name)).toBe(false);
    } else {
      expect(result.status).toBe(200);
      const saved = vi.mocked(sendEmail).mock.calls[0][0];
      for (const part of [saved.subject, saved.text, saved.html]) expect(part?.includes(name)).toBe(true);
    }
  });
}
