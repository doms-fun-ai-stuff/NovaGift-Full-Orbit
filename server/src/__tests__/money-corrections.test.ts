import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import { Keypair } from '@stellar/stellar-sdk';

// Route-level checks for the server corrections from the outside review (claims 1, 2, 3, 4 and 11),
// with the database replaced by mocks. The real-process versions are in
// tests/reliability/money-corrections.test.mjs.

vi.hoisted(() => {
  process.env.APP_BASE_URL = 'http://localhost:5173';
  process.env.QR_BASE_URL = 'http://localhost:5173';
  process.env.NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
  process.env.HORIZON_URL = 'http://127.0.0.1:65535';
  process.env.SOROBAN_RPC_URL = 'http://127.0.0.1:65535';
  process.env.DATABASE_URL = 'file:./test.db';
  process.env.JWT_SECRET = 'test-secret';
  process.env.WEB_AUTH_HOME_DOMAIN = 'localhost';
  process.env.WEB_AUTH_DOMAIN = 'localhost';
  process.env.RESEND_API_KEY = 're_dummy_key_for_testing';
  process.env.EMAIL_FROM = 'test@example.com';
  return true;
});

vi.mock('../config/env.js', () => ({
  env: {
    APP_BASE_URL: 'http://localhost:5173',
    QR_BASE_URL: 'http://localhost:5173',
    HORIZON_URL: 'http://127.0.0.1:65535',
    SOROBAN_RPC_URL: 'http://127.0.0.1:65535',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
    DATABASE_URL: 'file:./test.db',
    WEB_AUTH_HOME_DOMAIN: 'localhost',
    WEB_AUTH_DOMAIN: 'localhost',
    JWT_SECRET: 'test-secret',
    RESEND_API_KEY: 're_dummy_key_for_testing',
    USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    PAYOUT_SLIPPAGE_BPS: 100,
  },
}));

vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});

vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn().mockResolvedValue(undefined) }));

// The database: route reads go to db, transaction work to tx.
const db = vi.hoisted(() => ({
  project: { findUnique: vi.fn() },
  qrEvent: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn() },
  qrCode: { findUnique: vi.fn(), findFirst: vi.fn() },
}));
const tx = vi.hoisted(() => ({
  qrCode: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  qrEvent: { update: vi.fn() },
  claimPass: { findUnique: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
  claimPassToken: { findUnique: vi.fn(), updateMany: vi.fn() },
  contact: { findUnique: vi.fn() },
  recipient: { updateMany: vi.fn() },
  outbox: { upsert: vi.fn(), create: vi.fn() },
}));
vi.mock('../db/client.js', () => ({ prisma: db }));
vi.mock('../db/tx.js', () => ({ withTx: vi.fn((fn: (t: typeof tx) => unknown) => fn(tx)) }));

vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, _res: unknown, next: () => void) => {
    req.auth = { wallet: 'OWNER_WALLET' };
    next();
  },
}));

// The spend gate and the budget hold are the funding module's own tests' business; here they always pass.
vi.mock('../lib/funding.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/funding.js')>();
  return { ...actual, lockEventForSpend: vi.fn(async () => ({
    id: 'event-1', startAt: new Date(Date.now() - HOUR), endAt: new Date(Date.now() + HOUR),
    graceMinutes: 0, redemptionEndsAt: new Date(Date.now() + 48 * HOUR), redemptionMode: 'DURING_EVENT_AND_AFTER',
  })), holdCapacity: vi.fn(async () => undefined) };
});

// Codes the generator draws, in order; empty means the real generator.
const drawn = vi.hoisted(() => ({ queue: [] as string[] }));
vi.mock('../lib/ids.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/ids.js')>();
  return { ...actual, shortCode: (length?: number) => drawn.queue.shift() ?? actual.shortCode(length) };
});

import { createHash } from 'crypto';
import qrRoutes from '../routes/qr.js';
import { withTx } from '../db/tx.js';
import { sendEmail } from '../lib/email.js';

const app = express().use(express.json()).use('/api/qr', qrRoutes);
const DISTRIBUTION = Keypair.random();
const PROJECT = 'cproject00000000000000001';
const HOUR = 3_600_000;

beforeAll(() => {
  // A throwaway distribution key for this run; the routes derive its address from the secret.
  process.env.DISTRIBUTION_SECRET = DISTRIBUTION.secret();
});

beforeEach(() => {
  vi.clearAllMocks();
  drawn.queue = [];
  db.project.findUnique.mockResolvedValue({ ownerWallet: 'OWNER_WALLET' });
  tx.qrCode.updateMany.mockResolvedValue({ count: 0 });
  tx.claimPass.updateMany.mockResolvedValue({ count: 0 });
});

describe('claim 1: the distribution address is not a gift destination', () => {
  it('refuses a ticket claim to the distribution address before any database work', async () => {
    const res = await request(app).post('/api/qr/claim').send({ code: 'TICKET01', wallet: DISTRIBUTION.publicKey() });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('destination_is_distribution');
    expect(withTx).not.toHaveBeenCalled();
  });

  it('refuses a Claim Pass redemption to the distribution address before any database work', async () => {
    const res = await request(app).post('/api/qr/passes/' + 'a'.repeat(64) + '/redeem').send({ wallet: DISTRIBUTION.publicKey() });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('destination_is_distribution');
    expect(withTx).not.toHaveBeenCalled();
  });
});

describe('claim 2: one ticket is emailed to one address', () => {
  /** A POOL ticket owned by OWNER_WALLET, already emailed to a@example.com. */
  function invitedTicket() {
    db.qrEvent.findUnique.mockResolvedValue({
      id: 'event-1',
      projectId: PROJECT,
      eventType: 'POOL',
      amountAtomic: 30_000_000n,
      startAt: new Date(),
      endAt: new Date(Date.now() + HOUR),
      timeZone: null,
      project: { name: 'Volunteer Night', assetCode: 'XLM', status: 'ACTIVE' },
    });
    db.qrCode.findFirst.mockResolvedValue({ id: 'code-1', code: 'TICKET01', status: 'ACTIVE', assignedContact: 'a@example.com' });
  }
  const invite = (email: string) => request(app).post('/api/qr/events/event-1/invites').send({ email, codeId: 'code-1' });

  it('refuses a second address with 409 ticket_already_invited and queues no email', async () => {
    invitedTicket();
    tx.qrCode.updateMany.mockResolvedValue({ count: 0 }); // the conditional update finds the ticket taken
    tx.qrCode.findUnique.mockReset().mockResolvedValue({ status: 'ACTIVE' }); // still usable, so the address was the reason
    const res = await invite('b@example.com');
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('ticket_already_invited');
    expect(tx.qrCode.updateMany).toHaveBeenCalledWith({
      where: { id: 'code-1', status: 'ACTIVE', OR: [{ assignedContact: null, exportedAt: null }, { assignedContact: 'b@example.com' }] },
      data: { assignedContact: 'b@example.com' },
    });
    expect(tx.outbox.upsert).not.toHaveBeenCalled();
  });

  it('refuses a ticket handed out as a file with 409 ticket_already_exported, unless the host allows it (third review)', async () => {
    invitedTicket();
    db.qrCode.findFirst.mockResolvedValue({ id: 'code-1', code: 'TICKET01', status: 'ACTIVE', assignedContact: null });
    tx.qrCode.updateMany.mockResolvedValue({ count: 0 });
    tx.qrCode.findUnique.mockReset().mockResolvedValue({ status: 'ACTIVE', assignedContact: null, exportedAt: new Date() });
    const refused = await invite('b@example.com');
    expect([refused.status, refused.body.error]).toEqual([409, 'ticket_already_exported']);
    // exportedAt binds only the branch that takes a ticket nobody was sent; the address it went to matches as it is.
    expect(tx.qrCode.updateMany.mock.calls[0][0].where.OR).toEqual([{ assignedContact: null, exportedAt: null }, { assignedContact: 'b@example.com' }]);
    expect(tx.outbox.upsert).not.toHaveBeenCalled();

    tx.qrCode.updateMany.mockReset().mockResolvedValue({ count: 1 });
    const allowed = await request(app).post('/api/qr/events/event-1/invites').send({ email: 'b@example.com', codeId: 'code-1', allowExported: true });
    expect(allowed.status).toBe(200);
    expect(tx.qrCode.updateMany.mock.calls[0][0].where.OR).toEqual([{ assignedContact: null }, { assignedContact: 'b@example.com' }]);
    expect(tx.outbox.upsert).toHaveBeenCalledTimes(1);
  });

  it('keeps the earlier refusals first: a ticket emailed to someone else is ticket_already_invited even if it was exported', async () => {
    invitedTicket();
    tx.qrCode.updateMany.mockResolvedValue({ count: 0 });
    tx.qrCode.findUnique.mockReset().mockResolvedValue({ status: 'ACTIVE', assignedContact: 'a@example.com', exportedAt: new Date() });
    const res = await invite('b@example.com');
    expect([res.status, res.body.error]).toEqual([409, 'ticket_already_invited']);
  });

  it('still invites the same address again (one email per ticket and address)', async () => {
    invitedTicket();
    tx.qrCode.updateMany.mockResolvedValue({ count: 1 });
    const res = await invite('A@Example.com');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ invited: true });
    expect(tx.outbox.upsert).toHaveBeenCalledTimes(1);
    expect(tx.outbox.upsert.mock.calls[0][0].where).toEqual({ dedupeKey: 'qr_invite:code-1:a@example.com' });
  });
});

describe('claim 3: a resend never brings a pass back', () => {
  const event = {
    eventType: 'POOL',
    endAt: new Date(Date.now() + HOUR),
    redemptionEndsAt: new Date(Date.now() + 48 * HOUR),
    graceMinutes: 0,
    redemptionMode: 'AFTER_EVENT',
    timeZone: null,
  };
  const pass = {
    id: 'pass-1',
    projectId: PROJECT,
    email: 'guest@example.com',
    status: 'ISSUED',
    reservedAmount: { toString: () => '3' },
    expiresAt: new Date(Date.now() + 48 * HOUR),
    project: { name: 'Volunteer Night', assetCode: 'XLM', qrEvent: event },
  };
  /** The pass as the route reads it, then (after a refused update) as it is now. */
  function passThatBecomes(status: string | null, rotated: number) {
    tx.claimPass.findUnique.mockReset(); // no queued answer left over from an earlier test
    tx.claimPass.findUnique.mockResolvedValueOnce(pass).mockResolvedValueOnce(status ? { status } : null);
    // Only the token rotation carries a tokenHash; the expiry sweep before it changes nothing here.
    tx.claimPass.updateMany.mockImplementation(async (args: { data: { tokenHash?: string } }) => ({ count: args.data.tokenHash ? rotated : 0 }));
  }
  const rotation = () => tx.claimPass.updateMany.mock.calls.map((c) => c[0]).find((a) => a.data.tokenHash);
  const hostResend = () => request(app).post('/api/qr/projects/' + PROJECT + '/claim-passes/pass-1/resend').send({});

  it('a resend: rotates the link only while the pass is ISSUED and unexpired', async () => {
    passThatBecomes(null, 1);
    const res = await hostResend();
    expect(res.status).toBe(200);
    expect(rotation().where).toEqual({ id: 'pass-1', status: 'ISSUED', expiresAt: { gte: expect.any(Date) } });
    expect(rotation().data).not.toHaveProperty('status');
    expect(sendEmail).toHaveBeenCalledTimes(1);
  });

  it('a resend: a revoke or expiry that committed first wins (400 pass_expired, no email)', async () => {
    passThatBecomes('EXPIRED', 0);
    const res = await hostResend();
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('pass_expired');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('a resend: a redemption that committed first wins (400 pass_redeemed, no email)', async () => {
    passThatBecomes('REDEEMED', 0);
    const res = await hostResend();
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('pass_redeemed');
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe('claim 4: Save My Spot and a ticket bound to a contact', () => {
  it('refuses with 409 code_bound_to_contact and reserves nothing', async () => {
    tx.qrCode.findUnique.mockResolvedValue({
      id: 'code-1',
      code: 'TICKET01',
      assignedContact: 'ccontact0000000000000001',
      qrEvent: { id: 'event-1', projectId: PROJECT, eventType: 'ASSIGNED', project: { kind: 'QR_EVENT', status: 'ACTIVE' } },
    });
    const res = await request(app).post('/api/qr/passes/issue').send({ projectId: PROJECT, email: 'stranger@example.com', code: 'TICKET01' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('code_bound_to_contact');
    expect(tx.qrCode.updateMany).not.toHaveBeenCalled();
    expect(tx.claimPass.create).not.toHaveBeenCalled();
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe('claim 11: one batch of tickets never repeats a code', () => {
  it('draws again when the generator repeats a code the database cannot see yet', async () => {
    db.qrEvent.findUniqueOrThrow.mockResolvedValue({ id: 'event-1', eventType: 'POOL', poolSize: 2, project: { id: PROJECT, status: 'ACTIVE' } });
    db.qrCode.findUnique.mockResolvedValue(null); // none of them is in the database
    drawn.queue = ['TWINCODE', 'TWINCODE', 'OTHERONE'];
    const res = await request(app).post('/api/qr/events/event-1/codes').send({ count: 2 });
    expect(res.status).toBe(200);
    expect(res.body.codes).toEqual(['TWINCODE', 'OTHERONE']);
    expect(tx.qrCode.create.mock.calls.map((c) => c[0].data.code)).toEqual(['TWINCODE', 'OTHERONE']);
  });
});

describe('second review, item 2a: no ticket of an Assigned event is emailed', () => {
  it('refuses an unbound Assigned ticket with 409 assigned_event_no_invites and queues nothing', async () => {
    db.qrEvent.findUnique.mockResolvedValue({
      id: 'event-1',
      projectId: PROJECT,
      eventType: 'ASSIGNED',
      amountAtomic: 30_000_000n,
      startAt: new Date(),
      endAt: new Date(Date.now() + HOUR),
      timeZone: null,
      project: { name: 'Volunteer Night', assetCode: 'XLM', status: 'ACTIVE' },
    });
    db.qrCode.findFirst.mockResolvedValue({ id: 'code-1', code: 'TICKET01', status: 'ACTIVE', assignedContact: null });
    const res = await request(app).post('/api/qr/events/event-1/invites').send({ email: 'a@example.com', codeId: 'code-1' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('assigned_event_no_invites');
    expect(withTx).not.toHaveBeenCalled();
  });
});

describe('second review, item 3: the invite write requires the ticket to be ACTIVE still', () => {
  for (const [status, error] of [['USED', 'code_used'], ['RESERVED', 'code_reserved']] as const) {
    it('refuses with 409 ' + error + ' when the ticket became ' + status + ' after the read, and queues no email', async () => {
      db.qrEvent.findUnique.mockResolvedValue({
        id: 'event-1',
        projectId: PROJECT,
        eventType: 'POOL',
        amountAtomic: 30_000_000n,
        startAt: new Date(),
        endAt: new Date(Date.now() + HOUR),
        timeZone: null,
        project: { name: 'Volunteer Night', assetCode: 'XLM', status: 'ACTIVE' },
      });
      db.qrCode.findFirst.mockResolvedValue({ id: 'code-1', code: 'TICKET01', status: 'ACTIVE', assignedContact: null });
      tx.qrCode.updateMany.mockResolvedValue({ count: 0 });
      tx.qrCode.findUnique.mockReset().mockResolvedValue({ status });
      const res = await request(app).post('/api/qr/events/event-1/invites').send({ email: 'a@example.com', codeId: 'code-1' });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe(error);
      expect(tx.qrCode.updateMany.mock.calls[0][0].where).toMatchObject({ id: 'code-1', status: 'ACTIVE' });
      expect(tx.outbox.upsert).not.toHaveBeenCalled();
    });
  }
});

describe('second review, item 2b: a ticket bound to a contact fails closed', () => {
  const GUEST = Keypair.random().publicKey();
  function boundTicket() {
    tx.qrCode.findUnique.mockReset().mockResolvedValue({
      id: 'code-1',
      code: 'TICKET01',
      status: 'ACTIVE',
      assignedContact: 'ccontact0000000000000001',
      qrEvent: {
        id: 'event-1',
        eventType: 'ASSIGNED',
        startAt: new Date(Date.now() - HOUR),
        endAt: new Date(Date.now() + HOUR),
        graceMinutes: 0,
        poolSize: 2,
        redeemed: 0,
        amountAtomic: 30_000_000n,
        project: { id: PROJECT, status: 'ACTIVE', assetCode: 'XLM' },
      },
    });
  }
  const claim = () => request(app).post('/api/qr/claim').send({ code: 'TICKET01', wallet: GUEST });

  for (const [what, contact] of [['missing', null], ['without a wallet', { id: 'ccontact0000000000000001', wallet: null }]] as const) {
    it('refuses every wallet with 403 contact_wallet_missing when the contact is ' + what, async () => {
      boundTicket();
      tx.contact.findUnique.mockReset().mockResolvedValue(contact);
      const res = await claim();
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('contact_wallet_missing');
      expect(tx.outbox.create).not.toHaveBeenCalled();
    });
  }

  it("still refuses another wallet (403 wallet_mismatch) and lets the contact's own wallet past the check", async () => {
    boundTicket();
    tx.contact.findUnique.mockReset().mockResolvedValue({ id: 'ccontact0000000000000001', wallet: Keypair.random().publicKey() });
    expect((await claim()).body.error).toBe('wallet_mismatch');
    // With the contact's own wallet the claim goes on to ask Horizon about the destination (unreachable here).
    boundTicket();
    tx.contact.findUnique.mockReset().mockResolvedValue({ id: 'ccontact0000000000000001', wallet: GUEST });
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('fetch failed');
    }));
    try {
      const res = await claim();
      expect(res.status).toBe(503);
      expect(res.body.error).toBe('horizon_unavailable');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('second review, item 4: redemption re-checks its link and the expiry when it consumes the pass', () => {
  const GUEST = Keypair.random().publicKey();
  const RAW = 'b'.repeat(64);
  const HASH = createHash('sha256').update(RAW).digest('hex');
  const pass = {
    id: 'pass-1',
    status: 'ISSUED',
    tokenHash: HASH,
    expiresAt: new Date(Date.now() + 48 * HOUR),
    qrCodeId: 'code-1',
    reservedAmount: '3',
    project: {
      id: PROJECT,
      assetCode: 'XLM',
      qrEvent: {
        id: 'event-1',
        eventType: 'POOL',
        startAt: new Date(Date.now() - HOUR),
        endAt: new Date(Date.now() + HOUR),
        graceMinutes: 0,
        redemptionEndsAt: new Date(Date.now() + 48 * HOUR),
        redemptionMode: 'DURING_EVENT_AND_AFTER',
      },
    },
  };
  const redeem = () => request(app).post('/api/qr/passes/' + RAW + '/redeem').send({ wallet: GUEST });
  /** Horizon knows the guest's wallet, so the claim gets to the consuming transaction. */
  const horizonKnowsGuest = () =>
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: GUEST, balances: [{ asset_type: 'native', balance: '100.0000000' }], data: {} })));
  const consume = () => tx.claimPass.updateMany.mock.calls.map((c) => c[0]).find((a) => a.data.status === 'REDEEMED');

  beforeEach(() => {
    tx.claimPassToken.findUnique.mockReset().mockResolvedValue(null); // the pass's own link, not a reminder
    tx.claimPass.findUnique.mockReset();
    horizonKnowsGuest();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('refuses a link a resend replaced during the destination lookup (404 pass_not_found) and queues no payout', async () => {
    tx.claimPass.findUnique.mockResolvedValueOnce(pass).mockResolvedValueOnce({ ...pass, tokenHash: 'c'.repeat(64) });
    const res = await redeem();
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('pass_not_found');
    expect(consume().where).toEqual({
      id: 'pass-1', projectId: PROJECT, qrCodeId: 'code-1', status: 'ISSUED', expiresAt: { gte: expect.any(Date) }, tokenHash: HASH,
    });
    expect(tx.outbox.create).not.toHaveBeenCalled();
  });

  it('refuses a pass that expired during the destination lookup (400 pass_expired)', async () => {
    tx.claimPass.findUnique.mockResolvedValueOnce(pass).mockResolvedValueOnce({ ...pass, expiresAt: new Date(Date.now() - 1000) });
    const res = await redeem();
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('pass_expired');
    expect(tx.outbox.create).not.toHaveBeenCalled();
  });

  it('refuses a reminder link used by another request meanwhile (400 token_used), consuming nothing', async () => {
    tx.claimPassToken.findUnique.mockReset().mockResolvedValue({ id: 'token-1', usedAt: null, expiresAt: new Date(Date.now() + HOUR), claimPass: pass });
    tx.claimPass.updateMany.mockResolvedValue({ count: 1 });
    tx.claimPassToken.updateMany.mockResolvedValue({ count: 0 });
    tx.claimPassToken.findUnique.mockResolvedValueOnce({ id: 'token-1', usedAt: null, expiresAt: new Date(Date.now() + HOUR), claimPass: pass });
    tx.claimPassToken.findUnique.mockResolvedValueOnce({ usedAt: new Date() });
    const res = await redeem();
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('token_used');
    expect(consume().where).not.toHaveProperty('tokenHash'); // a reminder link is not the pass's own token
    expect(tx.claimPassToken.updateMany.mock.calls[0][0].where).toEqual({
      id: 'token-1',
      usedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gte: expect.any(Date) } }],
    });
    expect(tx.outbox.create).not.toHaveBeenCalled();
  });
});
