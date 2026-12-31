import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import express from 'express';
import request from 'supertest';
import qrRoutes from '../routes/qr.js';

// Exercise the real route with a changing database view and a controlled wallet
// lookup. Test the lock semantics separately on a disposable PostgreSQL database.
const { transaction, lookup, clock } = vi.hoisted(() => ({
  transaction: vi.fn(), lookup: vi.fn(), clock: vi.fn(),
}));
vi.mock('../db/client.js', () => ({ prisma: { $transaction: transaction } }));
vi.mock('../config/env.js', () => ({ env: { APP_BASE_URL: 'http://127.0.0.1:5173', QR_BASE_URL: 'http://127.0.0.1:5173' } }));
vi.mock('../lib/clock.js', () => ({ now: clock }));
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../lib/funding.js', async (load) => ({
  ...await load<typeof import('../lib/funding.js')>(),
  horizonGet: lookup, distributionAddress: () => null,
}));

const app = express().use(express.json()).use('/api/qr', qrRoutes);
const wallet = Keypair.random().publicKey();
const start = Date.UTC(2030, 6, 1);
let time = start;
let serial = 0;
beforeEach(() => {
  time = start;
  clock.mockImplementation(() => new Date(time));
});
afterEach(() => vi.resetAllMocks());

function fixture(type = 'ASSIGNED') {
  const project = { id: 'cproject00000000000000001', status: 'ACTIVE', name: 'Test event', kind: 'QR_EVENT', assetCode: 'XLM' };
  const event = {
    id: 'event', projectId: project.id, eventType: type, startAt: new Date(start - 1_000),
    endAt: new Date(start + 1_000), graceMinutes: 0, poolSize: 2, redeemed: 0,
    amountAtomic: 30_000_000n, spentAtomic: 0n, fundedAtomic: 60_000_000n, refundedAtomic: 0n,
  };
  const code = {
    id: 'ticket', code: String(++serial).padStart(8, 'T'), eventId: event.id, status: 'ACTIVE',
    assignedContact: type === 'ASSIGNED' ? 'guest' : null,
  };
  const contact: { wallet: string | null } = { wallet };
  const spend = vi.fn().mockResolvedValue({count: 1});
  const book = vi.fn().mockResolvedValue({count: 1});
  const queue = vi.fn();
  const reserve = vi.fn().mockResolvedValue({ id: 'pass' });
  const db = {
    qrCode: {
      findUnique: async () => ({ ...code, qrEvent: { ...event, project: { ...project } } }),
      updateMany: async (args: { data: { status: string } }) =>
        args.data.status === 'ACTIVE' ? { count: 0 } : book(args),
    },
    contact: { findUnique: async () => ({ ...contact }) },
    qrEvent: { update: spend, updateMany: spend },
    claimPass: {
      count: async () => 0, updateMany: async () => ({ count: 0 }),
      aggregate: async () => ({ _sum: { reservedAmount: null } }),
      findUnique: async () => null, create: reserve,
    },
    outbox: { create: queue },
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('FROM "Project"') && sql.includes('FOR SHARE')) return [{ ...project }];
      if (sql.includes('FROM "QrEvent"') && sql.includes('FOR UPDATE')) return [{ ...event }];
      if (sql.includes('FROM "QrCode"') && sql.includes('FOR UPDATE')) return [{ ...code }];
      if (sql.includes('FROM "Contact"') && sql.includes('FOR SHARE')) return [{ ...contact }];
      throw new Error('Unexpected locking read');
    },
  };
  transaction.mockImplementation(async (run) => run(db));
  const claim = () => request(app).post('/api/qr/claim').send({ code: code.code, wallet });
  return { project, event, code, contact, book, spend, queue, claim, reserve, db };
}

describe('booking a QR claim after the wallet lookup', () => {
  it.each([
    ['host ended the project', 'project_inactive', 400, (f) => { f.project.status = 'ENDED'; }],
    ['window elapsed', 'event_inactive', 400, () => { time += 1_001; }],
    ['host shortened the event', 'event_inactive', 400, (f) => { f.event.endAt = new Date(start - 1); }],
    ['different wallet', 'wallet_mismatch', 403, (f) => { f.contact.wallet = Keypair.random().publicKey(); }],
    ['missing wallet', 'contact_wallet_missing', 403, (f) => { f.contact.wallet = null; }],
    ['ticket reassigned', 'wallet_mismatch', 403, (f) => { f.code.assignedContact = 'different'; }],
  ] as [string, string, number, (f: ReturnType<typeof fixture>) => void][])(
    'refuses a stale claim when %s', async (_name, error, status, change) => {
      const f = fixture();
      lookup.mockImplementationOnce(async () => { change(f); return {}; });
      const response = await f.claim();
      expect(lookup).toHaveBeenCalledOnce();
      expect({ status: response.status, error: response.body.error, bookings: f.book.mock.calls.length,
        debits: f.spend.mock.calls.length, payouts: f.queue.mock.calls.length })
        .toEqual({ status, error, bookings: 0, debits: 0, payouts: 0 });
    });

  it.each(['ASSIGNED', 'POOL', 'CHECKIN'])('uses the final time for a valid %s claim during grace', async type => {
    const f = fixture(type);
    f.event.graceMinutes = 1;
    lookup.mockImplementationOnce(async () => { time += 2_000; return {}; });
    await f.claim().expect(200);
    expect(f.book).toHaveBeenCalledOnce();
    expect(f.book.mock.calls[0][0].data.claimedAt).toEqual(new Date(time));
    expect(f.queue).toHaveBeenCalledOnce();
    expect(f.queue.mock.calls[0][0].data.payload).toMatchObject({ recipient: wallet, amountAtomic: '30000000' });
  });
});

describe('new reservations while the event is ending', () => {
  it.each(['ENDED', 'elapsed'])('refuses a new spot after %s while the ticket is being checked', async change => {
    const f = fixture('POOL');
    const read = f.db.qrCode.findUnique;
    f.db.qrCode.findUnique = async () => {
      const snapshot = await read();
      if (change === 'ENDED') f.project.status = 'ENDED';
      else time = start + 2_000;
      return snapshot;
    };
    const response = await request(app).post('/api/qr/passes/issue').send({
      code: f.code.code, projectId: f.project.id, email: 'guest@example.invalid',
    });
    expect([response.status, response.body.error, f.reserve.mock.calls.length]).toEqual([400, change === 'ENDED' ? 'project_inactive' : 'window_closed', 0]);
    expect(response.status).toBe(400);
    expect(f.reserve).not.toHaveBeenCalled();
    expect(f.book).not.toHaveBeenCalled();
  });
});

describe('guest retries', () => {
  it('does no booking on a wallet timeout and checks the destination afresh on retry', async () => {
    const { HorizonUnavailableError } = await import('../lib/funding.js');
    const f = fixture();
    lookup.mockRejectedValueOnce(new HorizonUnavailableError()).mockResolvedValue({});
    const failed = await f.claim();
    expect([failed.status, failed.body.error]).toEqual([503, 'horizon_unavailable']);
    expect(lookup.mock.calls[0][1]).toBe(5000);
    expect(f.book).not.toHaveBeenCalled();
    expect(f.queue).not.toHaveBeenCalled();
    await f.claim().expect(200);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(f.queue).toHaveBeenCalledOnce();
  });

  it('makes a fresh attempt possible after a serialization failure at the booking lock', async () => {
    const f = fixture('POOL');
    lookup.mockResolvedValue({});
    const read = vi.spyOn(f.db, '$queryRaw');
    read.mockRejectedValueOnce(Object.assign(new Error('transaction conflict'), { code: 'P2034' }));
    const failed = await f.claim();
    expect([failed.status, failed.body.error]).toEqual([500, 'internal_server_error']);
    expect(f.book).not.toHaveBeenCalled();
    expect(f.queue).not.toHaveBeenCalled();
    expect(transaction).toHaveBeenCalledTimes(2);
    await f.claim().expect(200);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(f.queue).toHaveBeenCalledOnce();
    // A refresh after losing the successful response cannot consume it again.
    f.code.status = 'USED';
    const duplicate = await f.claim();
    expect([duplicate.status, duplicate.body.error]).toEqual([400, 'code_already_used']);
    expect(f.queue).toHaveBeenCalledOnce();
    expect(f.spend).toHaveBeenCalledOnce();
  });

  it('checks time again after waiting for the contact even when the wallet was fast', async () => {
    const f = fixture();
    lookup.mockResolvedValue({});
    const read = f.db.$queryRaw;
    f.db.$queryRaw = async (strings) => {
      const rows = await read(strings);
      if (strings.join('').includes('FROM "Contact"')) time += 1001;
      return rows;
    };
    const response = await f.claim();
    expect([response.status, response.body.error]).toEqual([400, 'event_inactive']);
    expect(f.queue).not.toHaveBeenCalled();
    expect(f.book).not.toHaveBeenCalled();
  });

  it('B2 gives resend guidance when another ticket just saved this email', async () => {
    const f = fixture('POOL');
    // Both tabs checked the same email before obtaining the event lock.
    Object.assign(f.db.claimPass, { findUnique: vi.fn().mockResolvedValueOnce(null).mockResolvedValue({ status: 'ISSUED' }) });
    f.reserve.mockRejectedValueOnce(Object.assign(new Error('duplicate'), {
      code: 'P2002', meta: { target: ['projectId', 'email'] },
    }));
    const result = await request(app).post('/api/qr/passes/issue').send({
      code: f.code.code, projectId: f.project.id, email: 'guest@example.invalid',
    });
    expect([result.status, result.body.error]).toEqual([400, 'pass_exists']);
    expect(result.body.message).toContain('Ask the host for a new link');
    expect(f.reserve).toHaveBeenCalledOnce();
    const retry = await request(app).post('/api/qr/passes/issue').send({
      code: f.code.code, projectId: f.project.id, email: 'Guest@example.invalid',
    });
    expect([retry.status, retry.body]).toEqual([result.status, result.body]);
    expect(f.reserve).toHaveBeenCalledOnce();
  });

  it.each([
    ['P2002', ['tokenHash']], ['P2002', ['qrCodeId']], ['P2002', ['projectId', 'email', 'other']],
    ['P2002', undefined], ['P2003', ['projectId', 'email']],
  ])('B2 does not mask an unrelated constraint %s on %j', async (code, target) => {
    const f = fixture('POOL');
    f.reserve.mockRejectedValueOnce(Object.assign(new Error('constraint'), { code, meta: { target } }));
    const result = await request(app).post('/api/qr/passes/issue').send({
      code: f.code.code, projectId: f.project.id, email: 'guest@example.invalid',
    });
    expect([result.status, result.body.error]).toEqual([500, 'internal_server_error']);
    expect(f.reserve).toHaveBeenCalledOnce();
  });

  function savedSpot() {
    const f = fixture('POOL');
    f.code.status = 'RESERVED';
    const expiresAt = new Date(f.event.endAt.getTime() + 86_400_000);
    const event = Object.assign(f.event, { redemptionEndsAt: expiresAt, redemptionMode: 'AFTER_EVENT' });
    Object.assign(f.db, { claimPassToken: { findUnique: async () => null } });
    const pass = { status: 'ISSUED' };
    const consume = vi.fn(async () => {
      pass.status = 'REDEEMED';
      return { count: 1 };
    });
    Object.assign(f.db.claimPass, {
      findUnique: async () => ({
        id: 'one', status: pass.status, reservedAmount: '3', expiresAt, qrCodeId: f.code.id,
        project: { ...f.project, qrEvent: { ...event } },
      }),
      updateMany: consume,
    });
    const raw = randomBytes(32).toString('hex');
    const redeem = () => request(app).post('/api/qr/passes/' + raw + '/redeem').send({ wallet });
    return { ...f, event, redeem, consume };
  }

  it.each(['released', 'other event', 'two transitions'])('R2 redeeming a saved spot rolls back if its reserved ticket no longer matches (%s)', async change => {
    const f = savedSpot();
    time = start + 2_000;
    lookup.mockImplementationOnce(async () => {
      if (change === 'released') f.code.status = 'ACTIVE';
      if (change === 'other event') f.code.eventId = 'different';
      return {};
    });
    f.book.mockImplementation(({ where }) => ({
      count: change === 'two transitions' ? 2 : Number(Object.entries(where).every(([k, v]) => f.code[k as keyof typeof f.code] === v)),
    }));
    const res = await f.redeem();
    expect([res.status, res.body.error, f.spend.mock.calls.length, f.queue.mock.calls.length])
      .toEqual([409, 'booking_changed', 0, 0]);
    expect(f.book.mock.calls[0][0].where).toEqual({ id: f.code.id, eventId: f.event.id, status: 'RESERVED' });
  });

  it.each(['pass', 'event'])('R2 redemption waiting on ClaimPass cannot commit after its deadline (%s)', async kind => {
    const f = savedSpot();
    time = start + 2_000;
    const limit = kind === 'pass' ? f.event.redemptionEndsAt.getTime() : time + 1_000;
    f.event.redemptionEndsAt = new Date(limit + (kind === 'pass' ? 100_000 : 0));
    lookup.mockResolvedValue({});
    f.consume.mockImplementationOnce(async () => { time = limit + 1; return { count: 1 }; });
    const res = await f.redeem();
    expect([res.status, res.body.error, f.book.mock.calls.length, f.spend.mock.calls.length, f.queue.mock.calls.length])
      .toEqual([400, kind === 'pass' ? 'pass_expired' : 'window_closed', 0, 0, 0]);
  });

  it('R2 valid collection at the deadline stamps the booking after wallet lookup', async () => {
    const f = savedSpot();
    time = start + 2_000;
    lookup.mockImplementationOnce(async () => { time = f.event.redemptionEndsAt.getTime(); return {}; });
    await f.redeem().expect(200);
    expect(f.consume.mock.calls[0]).toMatchObject([{ data: { redeemedAt: new Date(time) } }]);
    expect(f.book.mock.calls[0][0].data.claimedAt).toEqual(new Date(time));
  });

  it('B3 respects a change to after-event redemption during wallet lookup', async () => {
    const f = savedSpot();
    const { event, redeem } = f;
    const alreadyClosed = await redeem();
    expect([alreadyClosed.status, alreadyClosed.body.error]).toEqual([400, 'window_closed']);
    expect(lookup).not.toHaveBeenCalled();
    event.redemptionMode = 'DURING_EVENT_AND_AFTER';
    lookup.mockImplementationOnce(async () => { event.redemptionMode = 'AFTER_EVENT'; return {}; });
    const raced = await redeem();
    expect(lookup).toHaveBeenCalledOnce();
    expect([raced.status, raced.body.error, f.spend.mock.calls.length, f.queue.mock.calls.length])
      .toEqual([400, 'window_closed', 0, 0]);
    expect(raced.body.message).toBe('Redemption opens after event ends.');
    expect(f.consume).not.toHaveBeenCalled();
    expect(f.book).not.toHaveBeenCalled();
  });

  it('B3 uses business time after waiting for the event lock, even if the pass lasts longer', async () => {
    const f = savedSpot();
    f.event.redemptionMode = 'DURING_EVENT_AND_AFTER';
    f.event.redemptionEndsAt = new Date(start + 2_000);
    lookup.mockResolvedValue({});
    const read = f.db.$queryRaw;
    f.db.$queryRaw = async (strings) => {
      const rows = await read(strings);
      time = start + 2_001;
      return rows;
    };
    const res = await f.redeem();
    expect([res.status, res.body.error, res.body.message]).toEqual([400, 'window_closed', 'Redemption period has ended.']);
    expect(f.consume).not.toHaveBeenCalled();
    expect(f.queue).not.toHaveBeenCalled();
  });

  it('B3 explains grace and accepts an existing spot once after End and a lost response', async () => {
    const f = savedSpot();
    f.event.graceMinutes = 1;
    f.project.status = 'ENDED';
    lookup.mockResolvedValue({});
    const early = await f.redeem();
    expect([early.status, early.body.message]).toEqual([400, 'You can collect after the event and its 1-minute grace period end.']);
    time = f.event.endAt.getTime() + 60_000;
    expect((await f.redeem()).body.error).toBe('window_closed');
    expect(f.consume).not.toHaveBeenCalled();
    time++;
    await f.redeem().expect(200);
    expect((await f.redeem()).body.error).toBe('already_redeemed');
    expect(f.consume).toHaveBeenCalledOnce();
    expect(f.queue).toHaveBeenCalledOnce();
  });

  it('B3 gives no false promise if a rescheduled event ends after the spot expires', async () => {
    const f = savedSpot();
    f.event.endAt = new Date(f.event.redemptionEndsAt.getTime() + 1);
    f.event.redemptionEndsAt = new Date(f.event.endAt.getTime() + 86_400_000);
    const res = await f.redeem();
    expect([res.status, res.body.message]).toEqual([400, 'This spot expires before collection opens. Please contact the host.']);
    expect(lookup).not.toHaveBeenCalled();
  });
});
