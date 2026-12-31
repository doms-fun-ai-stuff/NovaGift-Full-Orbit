import { randomBytes } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { Keypair } from '@stellar/stellar-sdk';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mintSession } from '../lib/jwt.js';
import qr from '../routes/qr.js';

const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  project: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn() },
  qrEvent: { findUniqueOrThrow: vi.fn() }, qrCode: { findUnique: vi.fn() }, contact: { findMany: vi.fn() },
}));
vi.mock('../db/client.js', () => ({ prisma: db }));
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../config/env.js', () => ({ env: { QR_BASE_URL: 'http://localhost' } }));
vi.mock('../lib/funding.js', async load => ({
  ...await load<typeof import('../lib/funding.js')>(), horizonGet: async () => ({}), distributionAddress: () => null,
}));

const ownerWallet = Keypair.random().publicKey(), guest = Keypair.random().publicKey(), other = Keypair.random().publicKey();
const contact = 'ccontact00000000000000001';
vi.stubEnv('JWT_SECRET', randomBytes(32).toString('hex'));
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => vi.resetAllMocks());
const app = express().use(express.json()).use('/api/qr', qr);
const host = (path: string) => request(app).post('/api/qr/' + path).set('Authorization', 'Bearer ' + mintSession(ownerWallet));

function fixture(type = 'ASSIGNED') {
  const project = { id: 'cproject00000000000000001', name: 'Dinner', ownerWallet, budget: '6', status: 'ACTIVE', kind: 'QR_EVENT', assetCode: 'XLM' };
  if (type === 'DIRECT') Object.assign(project, { kind: 'STANDARD', status: 'DRAFT' });
  const event = {
    id: 'event', projectId: project.id, eventType: type, poolSize: 2, amountAtomic: 30_000_000n,
    fundedAtomic: 60_000_000n, spentAtomic: 0n, refundedAtomic: 0n, generated: 0, redeemed: 0,
    startAt: new Date(Date.now() - 60000), endAt: new Date(Date.now() + 60000), graceMinutes: 0,
  };
  const tickets: { id: string; eventId: string; status: string; code: string; assignedContact: string | null }[] = [];
  const queue = vi.fn();
  const reserve = vi.fn().mockResolvedValue({ id: 'spot' });
  db.project.findUnique.mockResolvedValue(project);
  db.project.findUniqueOrThrow.mockImplementation(async () => ({ ...project, qrEvent: { ...event } }));
  db.qrEvent.findUniqueOrThrow.mockImplementation(async () => ({ ...event, project }));
  db.qrCode.findUnique.mockResolvedValue(null);
  db.contact.findMany.mockImplementation(async ({ where }) => (where.ownerWallet === ownerWallet && where.id.in.includes(contact) ? [{ id: contact }] : []));
  const conflict = () => { throw Object.assign(new Error('type changed'), { code: 'P2025' }); };
  const tx = {
    project: { update: vi.fn() },
    $queryRaw: vi.fn(async (sql: TemplateStringsArray) => {
      const query = sql.join('?');
      if (query.includes('FROM "Project"')) return [project];
      if (query.includes('FROM "QrEvent"')) return [{ ...event }];
      if (query.includes('FROM "QrCode"')) return tickets;
      if (query.includes('FROM "Contact"')) return [{ wallet: guest }];
      throw new Error('unexpected read');
    }),
    qrEvent: {
      create: vi.fn(async ({ data }) => {
        if (tickets.length) throw Object.assign(new Error('project already has an event'), { code: 'P2002' });
        return Object.assign(event, data);
      }),
      upsert: vi.fn(async ({ update }) => Object.assign(event, update)),
      update: vi.fn(async ({ where, data }) => {
        if (where.eventType && where.eventType !== event.eventType) conflict();
        if (data.generated) event.generated += data.generated.increment;
        else if (data.redeemed) event.redeemed += data.redeemed.increment;
        else Object.assign(event, data);
        return event;
      }),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    qrCode: {
      create: vi.fn(async ({ data }) => tickets.push({ id: 'ticket', status: 'ACTIVE', ...data })),
      findUnique: vi.fn(async () => ({ ...tickets[0], qrEvent: { ...event, project } })),
      findFirst: vi.fn(async ({ where }) => tickets.find(t => t.eventId === where.eventId) ?? null),
      updateMany: vi.fn(async ({ data }) => {
        if (data.status === 'ACTIVE') return { count: 0 };
        tickets[0].status = data.status;
        return { count: 1 };
      }),
    },
    contact: { findUnique: async () => ({ wallet: guest }) },
    claimPass: {
      count: async () => 0, findUnique: async () => null, create: reserve, updateMany: async () => ({ count: 0 }),
      aggregate: async () => ({ _sum: { reservedAmount: null } }),
    },
    outbox: { create: queue },
  };
  db.$transaction.mockImplementation(async run => {
    // A conversion is visible outside this transaction only after a successful callback.
    const staged = { ...project };
    tx.project.update.mockImplementation(async ({ data }) => Object.assign(staged, data));
    const result = await run(tx);
    Object.assign(project, staged);
    return result;
  });
  const edit = (eventType: string) => host('events').send({
    projectId: project.id, poolSize: 2, amount: '3', eventType, graceMinutes: 5,
    startAt: event.startAt.toISOString(), endAt: event.endAt.toISOString(),
  });
  const issue = (assigned = true) => host('events/' + event.id + '/codes')
    .send(assigned ? { assignedContactIds: [contact] } : { count: 1 });
  const claim = (wallet: string) => request(app).post('/api/qr/claim').send({ code: tickets[0].code, wallet });
  const save = () => request(app).post('/api/qr/passes/issue')
    .send({ projectId: project.id, code: tickets[0].code, email: 'other@example.invalid' });
  return { tickets, event, tx, edit, claim, issue, save, queue, reserve };
}

describe('ticket assignment after issuance', () => {
  it.each(['POOL', 'CHECKIN'])('keeps a named ticket bound when a host switches to %s', async type => {
    const f = fixture();
    await f.issue().expect(200);
    expect(f.tickets[0].assignedContact === contact).toBe(true);
    const before = await f.claim(other);
    const edit = await f.edit(type);
    const after = await f.claim(other);
    expect([before.status, edit.status, after.status, f.event.eventType, f.tickets[0].status, f.queue.mock.calls.length])
      .toEqual([403, 409, 403, 'ASSIGNED', 'ACTIVE', 0]);
    expect(edit.body).toEqual({ error: 'assignment_locked', message: 'You cannot change who can claim tickets after tickets have been issued.' });
    expect(after.body.error).toBe('wallet_mismatch');
    await f.claim(guest).expect(200);
    expect(f.queue).toHaveBeenCalledOnce();
  });

  it('keeps Save My Spot closed for an assigned ticket after a stale edit', async () => {
    const f = fixture();
    await f.issue().expect(200);
    f.event.generated = 0; // Actual tickets still exist even with a stale counter.
    const edit = await f.edit('POOL');
    const save = await f.save();
    expect([edit.status, save.status, save.body.error, f.reserve.mock.calls.length])
      .toEqual([409, 409, 'code_bound_to_contact', 0]);
  });

  it('prevents an emailed pool ticket from becoming contact-only', async () => {
    const f = fixture('POOL');
    await f.issue(false).expect(200);
    f.tickets[0].assignedContact = 'invitee@example.invalid';
    expect((await f.edit('ASSIGNED')).status).toBe(409);
    expect(f.event.eventType).toBe('POOL');
    await f.claim(other).expect(200);
  });

  it('allows a switch before issuance and schedule edits with the same assignment rules', async () => {
    const f = fixture('POOL');
    await f.edit('ASSIGNED').expect(200);
    await f.issue().expect(200);
    f.event.graceMinutes = 0;
    await f.edit('ASSIGNED').expect(200);
    expect([f.event.eventType, f.event.graceMinutes, f.tickets[0].assignedContact === contact]).toEqual(['ASSIGNED', 5, true]);
  });

  it('does not overwrite an issued event if another tab creates it after an empty locking read', async () => {
    const f = fixture();
    db.project.findUniqueOrThrow.mockResolvedValueOnce({ ...await db.project.findUniqueOrThrow(), qrEvent: null });
    f.tx.$queryRaw.mockImplementationOnce(async () => {
      // No event existed when the first tab read it. The second tab commits and issues before the first writes.
      await f.issue().expect(200);
      return [];
    });
    const result = await f.edit('POOL');
    expect([result.status, f.event.eventType, f.tickets.length]).toEqual([409, 'ASSIGNED', 1]);
    await f.claim(other).expect(403);
  });

  it('refuses a batch drawn just before another tab changes assignment rules', async () => {
    const f = fixture();
    db.qrCode.findUnique.mockImplementationOnce(async () => {
      await f.edit('POOL').expect(200);
      return null;
    });
    const result = await f.issue();
    expect([result.status, f.event.eventType, f.event.generated, f.tickets.length]).toEqual([409, 'POOL', 0, 0]);
  });

  it('refuses a stale contact list submitted just after a switch to a pool', async () => {
    const f = fixture();
    await f.edit('POOL').expect(200);
    const result = await f.issue();
    expect([result.status, f.event.generated, f.tickets.length]).toEqual([409, 0, 0]);
  });
});

it('R3 a stale QR conversion rolls back project kind and preserves a just prepared Standard ledger', async () => {
  const f = fixture('DIRECT');
  db.project.findUniqueOrThrow.mockResolvedValueOnce({
    ...await db.project.findUniqueOrThrow(), qrEvent: null,
  });
  const result = await f.edit('POOL');
  expect([result.status, result.body.error, f.event.eventType]).toEqual([409, 'event_changed', 'DIRECT']);
  expect(db.project.update).not.toHaveBeenCalled();
  expect(f.tx.project.update).toHaveBeenCalledWith({ where: { id: f.event.projectId }, data: { kind: 'QR_EVENT' } });
  expect((await db.project.findUniqueOrThrow({ where: { id: f.event.projectId } })).kind).toBe('STANDARD');
  expect(f.tx.qrEvent.update).not.toHaveBeenCalled();
});
