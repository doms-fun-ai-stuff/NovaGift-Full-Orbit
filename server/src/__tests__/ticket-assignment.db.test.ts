import './setup';
import { randomBytes } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import type { PrismaClient } from '@prisma/client';
import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mintSession } from '../lib/jwt.js';
import { raceBehindLock, waitForBlocked } from './helpers/db-race.js';

vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../config/env.js', () => ({ env: {} }));
vi.mock('../lib/funding.js', async load => ({
  ...await load<typeof import('../lib/funding.js')>(), horizonGet: async () => ({}), distributionAddress: () => null,
}));

const app = express().use(express.json());
const admin = Keypair.random().publicKey();
let prisma: PrismaClient;

async function eventFixture() {
  const ownerWallet = Keypair.random().publicKey(), wallet = Keypair.random().publicKey();
  const startAt = new Date(Date.now() - 60000), endAt = new Date(Date.now() + 600000);
  const { id: projectId } = await prisma.project.create({
    data: { ownerWallet, name: 'Tickets', kind: 'QR_EVENT', status: 'ACTIVE', assetCode: 'XLM', budget: '6' },
  });
  const { id: eventId } = await prisma.qrEvent.create({
    data: { projectId, startAt, endAt, eventType: 'ASSIGNED', poolSize: 2, amountAtomic: 30_000_000n, fundedAtomic: 60_000_000n },
  });
  const { id } = await prisma.contact.create({ data: { ownerWallet, wallet, displayName: 'Guest' } });
  const host = (path: string) => request(app).post('/api/qr/' + path).set('Authorization', 'Bearer ' + mintSession(ownerWallet));
  const generate = (ids = [id], by = ownerWallet) => request(app).post('/api/qr/events/' + eventId + '/codes')
    .set('Authorization', 'Bearer ' + mintSession(by)).send({ assignedContactIds: ids });
  const edit = () => host('events').send({ projectId, startAt, endAt, eventType: 'POOL', poolSize: 2, amount: '3' });
  const read = () => prisma.qrEvent.findUniqueOrThrow({ where: { id: eventId }, include: { codes: true } });
  return { id, wallet, generate, edit, read };
}

describe.skipIf(process.env.RUN_DB_TESTS !== 'true')('ticket assignment on PostgreSQL', () => {
  beforeAll(async () => {
    vi.stubEnv('JWT_SECRET', randomBytes(32).toString('hex'));
    vi.stubEnv('ADMIN_WALLETS', admin);
    ({ prisma } = await import('../db/client.js'));
    app.use('/api/qr', (await import('../routes/qr.js')).default);
  });
  afterAll(async () => { vi.unstubAllEnvs(); await prisma?.$disconnect(); });

  it('R3 persists STANDARD and DIRECT after a stale QR conversion is refused', async () => {
    const ownerWallet = Keypair.random().publicKey();
    const { id } = await prisma.project.create({
      data: { ownerWallet, name: 'Gift', kind: 'STANDARD', status: 'DRAFT', assetCode: 'XLM', budget: '6' },
    });
    const startAt = new Date(), endAt = new Date(Date.now() + 600_000);
    const { PrismaClient } = await import('@prisma/client');
    const host = new PrismaClient();
    let pending: Promise<request.Response> | undefined;
    try {
      await host.$transaction(async tx => {
        // The QR pre-read cannot see this ledger, but its project update must wait for the commit.
        await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${id} FOR UPDATE`;
        await tx.qrEvent.create({
          data: { projectId: id, startAt, endAt: startAt, eventType: 'DIRECT', poolSize: 1, amountAtomic: 60_000_000n },
        });
        pending = request(app).post('/api/qr/events').set('Authorization', 'Bearer ' + mintSession(ownerWallet))
          .send({ projectId: id, startAt, endAt, eventType: 'POOL', poolSize: 2, amount: '3' })
          .timeout({ deadline: 10_000 }).then(response => response);
        await waitForBlocked(tx, 1);
      }, { timeout: 10_000 });
      const result = await pending!;
      expect([result.status, result.body.error]).toEqual([409, 'event_changed']);
      const saved = await prisma.project.findUniqueOrThrow({ where: { id }, include: { qrEvent: true } });
      expect([saved.kind, saved.qrEvent?.eventType, saved.qrEvent?.amountAtomic]).toEqual(['STANDARD', 'DIRECT', 60_000_000n]);
    } finally {
      await host.$disconnect();
      await pending;
    }
  }, 15_000);

  it('keeps issued tickets assigned, including with a stale counter', async () => {
    const f = await eventFixture();
    await f.generate().expect(200);
    const { id, codes: [ticket] } = await f.read();
    await prisma.qrEvent.update({ where: { id }, data: { generated: 0 } });
    const edit = await f.edit().expect(409);
    expect(edit.body.error).toBe('assignment_locked');
    const claim = (wallet: string) => request(app).post('/api/qr/claim').send({ code: ticket.code, wallet });
    await claim(Keypair.random().publicKey()).expect(403);
    expect((await f.read()).spentAtomic).toBe(0n);
    await claim(f.wallet).expect(200);
    expect((await f.read()).spentAtomic).toBe(30_000_000n);
  });

  it("sets tickets aside only for contacts of the event's host, and keeps those of a contact deleted since", async () => {
    const f = await eventFixture(), another = await eventFixture();
    const { id: admins } = await prisma.contact.create({ data: { ownerWallet: admin, wallet: Keypair.random().publicKey(), displayName: 'Mine' } });
    const answers = [];
    for (const id of [another.id, admins, 'cnobody000000000000000001']) {
      answers.push(await f.generate([f.id, id]), await f.generate([id], admin));
    }
    expect(new Set(answers.map(({ status, text }) => status + ' ' + text)).size).toBe(1);
    expect([answers[0].status, answers[0].body.error]).toEqual([400, 'contact_not_in_list']);
    expect(await f.read()).toMatchObject({ generated: 0, codes: [] });

    await f.generate([f.id], admin).expect(200);
    await prisma.contact.delete({ where: { id: f.id } });
    const { codes: [ticket], generated } = await f.read();
    expect([ticket.assignedContact, generated]).toEqual([f.id, 1]);
    const claim = await request(app).post('/api/qr/claim').send({ code: ticket.code, wallet: f.wallet });
    expect([claim.status, claim.body.error]).toEqual([403, 'contact_wallet_missing']);
    await f.generate().expect(400);
  });

  it('serializes a host edit with generation in a second tab', async () => {
    const f = await eventFixture();
    const [issue, edit] = await raceBehindLock('QrEvent', () => [f.generate(), f.edit()]);
    expect([issue.status, edit.status].sort()).toEqual([200, 409]);
    const saved = await f.read();
    expect([saved.eventType, saved.generated, saved.codes.length])
      .toEqual(issue.status === 200 ? ['ASSIGNED', 1, 1] : ['POOL', 0, 0]);
  }, 15000);
});
