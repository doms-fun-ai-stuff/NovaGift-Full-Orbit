import './setup';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import { randomBytes } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import type { PrismaClient } from '@prisma/client';

// Save My Spot when its email cannot be sent (round 4, C1) and a spot that has ended (C1b), against a real
// PostgreSQL database through the real routes. The email call is replaced; while it is "in flight" a test can
// redeem or revoke the pass through the real routes, as a concurrent request would. Horizon is faked at the
// fetch level (the redeem route reads the guest's account). Gate: RUN_DB_TESTS=true with DATABASE_URL on a
// disposable, migrated database (scripts/rehearsal/db-suites.mjs).
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';

vi.hoisted(() => {
  process.env.NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
  process.env.HORIZON_URL = 'http://127.0.0.1:9';
  return true;
});
vi.mock('../config/env.js', () => ({
  env: {
    APP_BASE_URL: 'http://localhost:5173',
    QR_BASE_URL: 'http://localhost:5173',
    HORIZON_URL: 'http://127.0.0.1:9',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    JWT_SECRET: 'save-my-spot-db-test',
    USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    PAYOUT_SLIPPAGE_BPS: 100,
  },
}));
vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});
const OWNER = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, _res: unknown, next: () => void) => {
    req.auth = { wallet: 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG' };
    next();
  },
}));
// The provider call: by default it accepts; a test sets what happens while it is in flight and how it ends.
const mail = vi.hoisted(() => ({
  during: null as null | ((args: { to: string; html: string }) => Promise<void>),
  ending: 'accept' as 'accept' | 'refuse' | 'timeout',
}));
vi.mock('../lib/email.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/email.js')>()),
  sendEmail: vi.fn(async (args: { to: string; html: string }) => {
    if (mail.during) await mail.during(args);
    if (mail.ending === 'refuse') throw new Error('Email provider rejected message');
    if (mail.ending === 'timeout') throw Object.assign(new Error('Email provider did not answer in time'), { name: 'EmailTimeoutError' });
    return { success: true, id: 'msg-test' };
  }),
}));

const HOUR = 3_600_000;
const XLM = (n: number) => BigInt(n) * 10_000_000n;
const unique = () => randomBytes(6).toString('hex');
const GUEST = Keypair.random().publicKey();

let prisma: PrismaClient;
let app: express.Express;

beforeAll(async () => {
  if (!RUN_DB_TESTS) return;
  ({ prisma } = await import('../db/client.js'));
  const qrRoutes = (await import('../routes/qr.js')).default;
  app = express().use(express.json()).use('/api/qr', qrRoutes);
});
afterAll(async () => {
  if (RUN_DB_TESTS) await prisma.$disconnect();
});
afterEach(() => {
  mail.during = null;
  mail.ending = 'accept';
  vi.unstubAllGlobals();
});

/** Horizon knows the guest's wallet, so a redemption can reach its consuming transaction. */
function guestWalletExists() {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: GUEST, balances: [{ asset_type: 'native', balance: '100.0000000' }], data: {} })));
}

/** A live, fully funded two-ticket POOL event (2 x 3 XLM) whose passes can be collected during the event. */
async function liveEvent() {
  const project = await prisma.project.create({
    data: { kind: 'QR_EVENT', name: 'Save My Spot ' + unique(), assetCode: 'XLM', budget: '6', status: 'ACTIVE', ownerWallet: OWNER },
  });
  const event = await prisma.qrEvent.create({
    data: {
      projectId: project.id,
      startAt: new Date(Date.now() - HOUR),
      endAt: new Date(Date.now() + HOUR),
      eventType: 'POOL',
      poolSize: 2,
      amountAtomic: XLM(3),
      fundedAtomic: XLM(6),
      graceMinutes: 0,
      redemptionMode: 'DURING_EVENT_AND_AFTER',
      redemptionEndsAt: new Date(Date.now() + 48 * HOUR),
      depositMemo: 'NG-' + unique().toUpperCase().slice(0, 10),
    },
  });
  const tickets = [];
  for (let i = 0; i < 2; i++) tickets.push(await prisma.qrCode.create({ data: { eventId: event.id, code: unique().toUpperCase().slice(0, 8) } }));
  return { projectId: project.id, eventId: event.id, tickets };
}

const saveSpot = (ev: { projectId: string }, code: string, email: string) => request(app).post('/api/qr/passes/issue').send({ projectId: ev.projectId, email, code });
const fundingOf = async (projectId: string) => (await request(app).get('/api/qr/projects/' + projectId + '/funding')).body.funding;
const balanced = (f: Record<string, string>) =>
  BigInt(f.paidAtomic) + BigInt(f.reservedAtomic) + BigInt(f.availableAtomic) + BigInt(f.excessAtomic) + BigInt(f.refundedAtomic) === BigInt(f.fundedAtomic);
const passOf = (projectId: string, email: string) => prisma.claimPass.findUnique({ where: { projectId_email: { projectId, email } } });
const ticketStatus = async (id: string) => (await prisma.qrCode.findUniqueOrThrow({ where: { id } })).status;

describe.skipIf(!RUN_DB_TESTS)('Save My Spot when its email cannot be sent, on a real database', () => {
  it('a refused email answers 502 email_not_sent and holds nothing; the same address can try again; a good address then saves', async () => {
    const ev = await liveEvent();
    const [ticket] = ev.tickets;
    mail.ending = 'refuse';
    const refused = await saveSpot(ev, ticket.code, 'refused@example.com');
    expect([refused.status, refused.body.error]).toEqual([502, 'email_not_sent']);
    expect(refused.body.message).toBe('We could not send the email, so your spot was not saved. Check the address and try again.');
    expect(await passOf(ev.projectId, 'refused@example.com')).toBeNull();
    expect(await ticketStatus(ticket.id)).toBe('ACTIVE');
    const after = await fundingOf(ev.projectId);
    expect([after.reservedAtomic, after.availableAtomic, balanced(after)]).toEqual(['0', String(XLM(6)), true]);

    const again = await saveSpot(ev, ticket.code, 'refused@example.com');
    expect([again.status, again.body.error], 'the same address is not told a pass was already sent').toEqual([502, 'email_not_sent']);

    mail.ending = 'accept';
    const saved = await saveSpot(ev, ticket.code, 'good@example.com');
    expect([saved.status, saved.body.success]).toEqual([200, true]);
    expect((await passOf(ev.projectId, 'good@example.com'))?.status).toBe('ISSUED');
    expect(await ticketStatus(ticket.id)).toBe('RESERVED');
  });

  it('the answer says from when the saved spot can be collected (walk 3.3)', async () => {
    const ev = await liveEvent();
    expect((await saveSpot(ev, ev.tickets[0].code, 'now@example.com')).body).toMatchObject({ success: true, opensAt: null });
    const event = await prisma.qrEvent.update({ where: { id: ev.eventId }, data: { redemptionMode: 'AFTER_EVENT', graceMinutes: 15 } });
    expect((await saveSpot(ev, ev.tickets[1].code, 'later@example.com')).body).toMatchObject({
      success: true,
      opensAt: new Date(event.endAt.getTime() + 15 * 60_000).toISOString(),
    });
  });

  it('a provider that did not answer in time gets its own true sentence, and the spot is not saved', async () => {
    const ev = await liveEvent();
    mail.ending = 'timeout';
    const res = await saveSpot(ev, ev.tickets[0].code, 'slow@example.com');
    expect([res.status, res.body.error]).toEqual([502, 'email_not_sent']);
    expect(res.body.message).toBe(
      'The email service did not answer in time, so your spot was not saved. If an email arrives anyway, its link will not work. Please try again.',
    );
    expect(await passOf(ev.projectId, 'slow@example.com')).toBeNull();
    expect(await ticketStatus(ev.tickets[0].id)).toBe('ACTIVE');
  });

  it('redeem race: a pass redeemed while its email was failing is not touched, and the guest is answered 200', async () => {
    const ev = await liveEvent();
    const [ticket] = ev.tickets;
    guestWalletExists();
    let redeemed = 0;
    mail.during = async ({ html }) => {
      const token = /\/claim-pass\/([0-9a-f]{64})/.exec(html)?.[1];
      const res = await request(app).post('/api/qr/passes/' + token + '/redeem').send({ wallet: GUEST });
      redeemed = res.status;
    };
    mail.ending = 'refuse';
    const res = await saveSpot(ev, ticket.code, 'quick@example.com');
    expect(redeemed, 'the concurrent redemption went through').toBe(200);
    expect([res.status, res.body.success]).toEqual([200, true]);
    const pass = await passOf(ev.projectId, 'quick@example.com');
    expect(pass?.status).toBe('REDEEMED');
    expect(await ticketStatus(ticket.id)).toBe('USED');
    expect(await prisma.outbox.count({ where: { dedupeKey: 'qr_payout:' + pass?.id } })).toBe(1);
  });

  it('host-revoke race: a pass the host released while its email was failing answers 502, not 200, and then pass_ended', async () => {
    const ev = await liveEvent();
    const [ticket] = ev.tickets;
    let revoked = 0;
    mail.during = async () => {
      const pass = await passOf(ev.projectId, 'released@example.com');
      revoked = (await request(app).post('/api/qr/projects/' + ev.projectId + '/claim-passes/' + pass?.id + '/revoke').send({})).status;
    };
    mail.ending = 'refuse';
    const res = await saveSpot(ev, ticket.code, 'released@example.com');
    expect(revoked, 'the concurrent revoke went through').toBe(200);
    expect([res.status, res.body.error]).toEqual([502, 'email_not_sent']);
    // Not "try again": the retry below is refused, because the host ended this spot.
    expect(res.body.message).toBe('We could not send the email, and this spot has since ended. Ask the host if you need help.');
    expect((await passOf(ev.projectId, 'released@example.com'))?.status).toBe('EXPIRED');
    expect(await ticketStatus(ticket.id)).toBe('ACTIVE');
    expect((await fundingOf(ev.projectId)).reservedAtomic).toBe('0');

    mail.during = null;
    mail.ending = 'accept';
    const retry = await saveSpot(ev, ticket.code, 'released@example.com');
    expect([retry.status, retry.body.error]).toEqual([409, 'pass_ended']);
  });

  /** While the first email is in flight the host sends the link again; what that second email carried, and how the host was answered. */
  function hostSendsAgainMeanwhile(ev: { projectId: string }, email: string, second: 'accept' | 'refuse') {
    const seen = { status: 0, token: '', calls: 0 };
    mail.during = async () => {
      mail.during = async ({ html }) => {
        seen.calls += 1;
        seen.token = /\/claim-pass\/([0-9a-f]{64})/.exec(html)?.[1] ?? '';
      };
      mail.ending = second;
      const pass = await passOf(ev.projectId, email);
      seen.status = (await request(app).post('/api/qr/projects/' + ev.projectId + '/claim-passes/' + pass?.id + '/resend').send({})).status;
      mail.ending = 'refuse'; // and then the first email fails
    };
    return seen;
  }
  const SAVED_WITH_A_NEWER_LINK =
    'Your spot is saved, but the link in this first email does not work any more: the host has made you a newer one. If no link that you receive opens your spot, ask the host for help.';

  it('host-resend race: the first email fails after the host sent a newer link: the spot stays, and that link collects the gift', async () => {
    const ev = await liveEvent();
    const [ticket] = ev.tickets;
    guestWalletExists();
    const again = hostSendsAgainMeanwhile(ev, 'twice@example.com', 'accept');
    const first = await saveSpot(ev, ticket.code, 'twice@example.com');
    expect(again.status, 'the host was told that the newer link was sent').toBe(200);
    expect((await passOf(ev.projectId, 'twice@example.com'))?.status, 'the spot is still held').toBe('ISSUED');
    expect(await ticketStatus(ticket.id)).toBe('RESERVED');
    const held = await fundingOf(ev.projectId);
    expect([held.reservedAtomic, held.availableAtomic, balanced(held)]).toEqual([String(XLM(3)), String(XLM(3)), true]);
    expect([first.status, first.body.error, first.body.message]).toEqual([502, 'email_not_sent', SAVED_WITH_A_NEWER_LINK]);

    const collected = await request(app).post('/api/qr/passes/' + again.token + '/redeem').send({ wallet: GUEST });
    expect(collected.status, 'the newer link works').toBe(200);
    expect(await ticketStatus(ticket.id)).toBe('USED');
    const pass = await passOf(ev.projectId, 'twice@example.com');
    expect(await prisma.outbox.count({ where: { dedupeKey: 'qr_payout:' + pass?.id } })).toBe(1);
  });

  it('host-resend race: when both emails fail the spot stays held, the guest is told the truth, and the host can send again or release it', async () => {
    const ev = await liveEvent();
    const [ticket] = ev.tickets;
    const again = hostSendsAgainMeanwhile(ev, 'never@example.com', 'refuse');
    const first = await saveSpot(ev, ticket.code, 'never@example.com');
    expect([again.status, again.calls, again.token.length], 'the newer link went to the mail service, and the host was told that it failed').toEqual([500, 1, 64]);
    expect([first.status, first.body.error, first.body.message]).toEqual([502, 'email_not_sent', SAVED_WITH_A_NEWER_LINK]);
    const pass = await passOf(ev.projectId, 'never@example.com');
    expect([pass?.status, await ticketStatus(ticket.id)]).toEqual(['ISSUED', 'RESERVED']);
    const held = await fundingOf(ev.projectId);
    expect([held.reservedAtomic, held.paidAtomic, balanced(held)]).toEqual([String(XLM(3)), '0', true]);
    expect(await prisma.outbox.count({ where: { dedupeKey: 'qr_payout:' + pass?.id } })).toBe(0);
    mail.during = null;
    const retry = await saveSpot(ev, ticket.code, 'never@example.com');
    expect([retry.status, retry.body.error], 'a second try is refused, and nothing more is held').toEqual([400, 'pass_exists']);
    expect((await fundingOf(ev.projectId)).reservedAtomic).toBe(String(XLM(3)));

    mail.ending = 'accept';
    const path = '/api/qr/projects/' + ev.projectId + '/claim-passes/' + pass?.id;
    expect((await request(app).post(path + '/resend').send({})).status).toBe(200);
    expect((await request(app).post(path + '/revoke').send({})).status).toBe(200);
    expect(await ticketStatus(ticket.id)).toBe('ACTIVE');
    expect((await fundingOf(ev.projectId)).reservedAtomic).toBe('0');
  });

  it('host-resend race, the other order: once the first email has failed and the spot is undone, the host has nothing to send again, and nothing is sent', async () => {
    const ev = await liveEvent();
    const [ticket] = ev.tickets;
    let id = '';
    mail.during = async () => {
      id = (await passOf(ev.projectId, 'gone@example.com'))?.id ?? '';
    };
    mail.ending = 'refuse';
    expect((await saveSpot(ev, ticket.code, 'gone@example.com')).status).toBe(502);
    let sent = 0;
    mail.during = async () => {
      sent += 1;
    };
    mail.ending = 'accept';
    const late = await request(app).post('/api/qr/projects/' + ev.projectId + '/claim-passes/' + id + '/resend').send({});
    expect([late.status, late.body.error, sent]).toEqual([404, 'pass_not_found', 0]);
    expect([await ticketStatus(ticket.id), (await fundingOf(ev.projectId)).reservedAtomic]).toEqual(['ACTIVE', '0']);
  });

  it('the undo leaves outbox jobs alone: an unsent reminder for the pass stays (the payout worker may hold it)', async () => {
    const ev = await liveEvent();
    let jobId = '';
    mail.during = async () => {
      // A reminder the scheduler queued for this pass in the seconds before the undo.
      const pass = await passOf(ev.projectId, 'reminded@example.com');
      const job = await prisma.outbox.create({
        data: { type: 'EMAIL_SEND', payload: { template: 'claimpass_reminder', to: 'reminded@example.com', data: {} }, dedupeKey: 'claimpass_reminder:open:' + pass?.id },
      });
      jobId = job.id;
    };
    mail.ending = 'refuse';
    const res = await saveSpot(ev, ev.tickets[0].code, 'reminded@example.com');
    expect([res.status, res.body.error]).toEqual([502, 'email_not_sent']);
    expect(await passOf(ev.projectId, 'reminded@example.com')).toBeNull();
    expect(await prisma.outbox.findUnique({ where: { id: jobId } }), 'the reminder job row is not deleted by the undo').not.toBeNull();
  });

  it('a failed undo does not claim success or hide the email failure, and logs nothing private', async () => {
    const ev = await liveEvent();
    const [ticket] = ev.tickets;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    let token = '';
    mail.during = async ({ html }) => {
      token = /\/claim-pass\/([0-9a-f]{64})/.exec(html)?.[1] ?? '';
      await prisma.$executeRawUnsafe(
        `CREATE OR REPLACE FUNCTION ngtest_refuse_delete() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'refused by test'; END $$ LANGUAGE plpgsql`,
      );
      await prisma.$executeRawUnsafe('CREATE TRIGGER ngtest_refuse_delete BEFORE DELETE ON "ClaimPass" FOR EACH ROW EXECUTE FUNCTION ngtest_refuse_delete()');
    };
    mail.ending = 'refuse';
    let res;
    let logged = '';
    let logCalls = 0;
    try {
      res = await saveSpot(ev, ticket.code, 'stuck@example.com');
    } finally {
      await prisma.$executeRawUnsafe('DROP TRIGGER IF EXISTS ngtest_refuse_delete ON "ClaimPass"');
      await prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS ngtest_refuse_delete()');
      logged = JSON.stringify(errors.mock.calls);
      logCalls = errors.mock.calls.length;
      errors.mockRestore();
    }
    expect([res.status, res.body.error]).toEqual([502, 'email_not_sent']);
    expect(res.body.message).toBe('We could not send the email, and the spot could not be released. Please ask the host for help.');
    // The spot is still held, as the answer says; expiry or the host's release frees it.
    expect((await passOf(ev.projectId, 'stuck@example.com'))?.status).toBe('ISSUED');
    expect(await ticketStatus(ticket.id)).toBe('RESERVED');
    expect(logCalls).toBeGreaterThan(0);
    expect(logged).not.toContain('stuck@example.com');
    expect(token.length).toBe(64);
    expect(logged).not.toContain(token);
  });
});

describe.skipIf(!RUN_DB_TESTS)('Save My Spot for an email whose earlier spot ended, on a real database', () => {
  it('answers pass_ended for an EXPIRED pass, and keeps pass_exists for a waiting one and already_redeemed for a used one', async () => {
    const ev = await liveEvent();
    const pass = (email: string, status: 'ISSUED' | 'REDEEMED' | 'EXPIRED') =>
      prisma.claimPass.create({
        data: { projectId: ev.projectId, email, tokenHash: randomBytes(32).toString('hex'), status, reservedAmount: '3', expiresAt: new Date(Date.now() + 48 * HOUR) },
      });
    await pass('ended@example.com', 'EXPIRED');
    await pass('waiting@example.com', 'ISSUED');
    await pass('used@example.com', 'REDEEMED');
    const code = ev.tickets[1].code;

    const ended = await saveSpot(ev, code, 'Ended@Example.com');
    expect(ended.status).toBe(409);
    expect(ended.body).toEqual({
      error: 'pass_ended',
      message: 'The spot saved for this email has ended and cannot be saved again for this event. Ask the host if you need help.',
    });
    expect((await saveSpot(ev, code, 'waiting@example.com')).body.error).toBe('pass_exists');
    expect((await saveSpot(ev, code, 'used@example.com')).body.error).toBe('already_redeemed');
    expect(await ticketStatus(ev.tickets[1].id)).toBe('ACTIVE');
  });
});

// Walk 1.3: the refusal is for new guests only. Whoever saved a spot before the end keeps every mail about it.
describe.skipIf(!RUN_DB_TESTS)('after the event\'s end time, on a real database', () => {
  it('no invitation and no new ticket, while a saved spot still gets its link again, its reminder and its last-day mail', async () => {
    const { runClaimPassReminders } = await import('../jobs/claimpass-reminders.js');
    const { sendEmail } = await import('../lib/email.js');
    const ev = await liveEvent();
    const email = `late-${unique()}@example.test`;
    expect((await saveSpot(ev, ev.tickets[0].code, email)).status).toBe(200);
    const invite = () => request(app).post(`/api/qr/events/${ev.eventId}/invites`).send({ email: `new-${unique()}@example.test`, codeId: ev.tickets[1].id });
    const more = () => request(app).post(`/api/qr/events/${ev.eventId}/codes`).send({ count: 1 });
    const invited = () => prisma.outbox.count({ where: { dedupeKey: { startsWith: 'qr_invite:' + ev.tickets[1].id } } });
    const made = () => prisma.qrCode.count({ where: { eventId: ev.eventId } });

    await prisma.qrEvent.update({ where: { id: ev.eventId }, data: { endAt: new Date(Date.now() - 1000) } });
    expect([await invite(), await more()].map((r) => [r.status, r.body.error])).toEqual([[409, 'event_over'], [409, 'event_over']]);
    expect([await invited(), await made(), await ticketStatus(ev.tickets[1].id)]).toEqual([0, 2, 'ACTIVE']);

    // The host sends the claim link again.
    const pass = (await passOf(ev.projectId, email))!;
    vi.mocked(sendEmail).mockClear();
    expect((await request(app).post(`/api/qr/projects/${ev.projectId}/claim-passes/${pass.id}/resend`).send({})).status).toBe(200);
    expect(vi.mocked(sendEmail).mock.calls.map(([m]) => m.to)).toEqual([email]);
    // Both reminders are written: "now open", and "last day" once less than a day is left.
    const reminders = async () => (await prisma.claimPassToken.findMany({ where: { claimPassId: pass.id }, orderBy: { id: 'asc' } })).map((t) => t.purpose).filter((p) => p.startsWith('REMINDER'));
    await runClaimPassReminders();
    expect(await reminders()).toEqual(['REMINDER_OPEN']);
    await runClaimPassReminders(new Date(pass.expiresAt.getTime() - HOUR));
    expect(await reminders()).toEqual(['REMINDER_OPEN', 'REMINDER_LAST_DAY']);
    expect(await prisma.outbox.count({ where: { payload: { path: ['to'], equals: email } } })).toBe(2);
    // Still refused, and nothing about the spot changed.
    expect((await invite()).body.error).toBe('event_over');
    expect((await passOf(ev.projectId, email))!.status).toBe('ISSUED');
  });
});
