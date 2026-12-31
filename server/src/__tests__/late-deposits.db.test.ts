import './setup';
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import request from 'supertest';
import express from 'express';
import { randomBytes } from 'node:crypto';
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import type { PrismaClient } from '@prisma/client';
import { raceBehindLock } from './helpers/db-race.js';

// A payment that reaches the distribution account after a Standard project's gifts were sent, or after a QR
// event ended, is still recorded (by its hash, or found by the scan), shows as refundable, and keeps the
// funding identity. Real PostgreSQL through the real routes; Horizon is faked at the fetch level.
// Gate: RUN_DB_TESTS=true with DATABASE_URL on a disposable, migrated database (scripts/rehearsal/db-suites.mjs).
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
    JWT_SECRET: 'late-deposits-db-test',
    USDC_ISSUER: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    PAYOUT_SLIPPAGE_BPS: 100,
  },
}));
vi.mock('express-rate-limit', async (importOriginal) => {
  const pass = () => (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...(await importOriginal<object>()), default: pass, rateLimit: pass };
});
vi.mock('../lib/email.js', () => ({ sendEmail: vi.fn().mockResolvedValue(undefined) }));
const who = vi.hoisted(() => ({ wallet: '' }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth: (req: any, _res: unknown, next: () => void) => {
    req.auth = { wallet: who.wallet };
    next();
  },
}));

const HORIZON = 'http://127.0.0.1:9';
const HOUR = 3_600_000;
const XLM = (n: number) => BigInt(n) * 10_000_000n;
const owner = Keypair.random();
const distribution = Keypair.random();
const unique = () => randomBytes(6).toString('hex');
let sequence = 100;

let prisma: PrismaClient;
let app: express.Express;

beforeAll(async () => {
  if (!RUN_DB_TESTS) return;
  who.wallet = owner.publicKey();
  // Throwaway keys for this run; the routes derive the distribution address from the secret.
  process.env.DISTRIBUTION_SECRET = distribution.secret();
  ({ prisma } = await import('../db/client.js'));
  const qrRoutes = (await import('../routes/qr.js')).default;
  app = express().use(express.json()).use('/api/qr', qrRoutes);
});
afterAll(async () => {
  if (RUN_DB_TESTS) await prisma.$disconnect();
});
afterEach(() => vi.unstubAllGlobals());

type Record = { hash: string; successful: boolean; ledger: number; envelope_xdr: string; created_at: string; memo_type: string; memo: string };

/** The host's payment of xlm to the distribution account with the event's memo, as Horizon records it. */
function payment(xlm: number, memo: string): Record {
  const tx = new TransactionBuilder(new Account(owner.publicKey(), String(sequence++)), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: String(xlm) }))
    .addMemo(Memo.text(memo))
    .setTimeout(180)
    .build();
  tx.sign(owner);
  return { hash: tx.hash().toString('hex'), successful: true, ledger: 4242, envelope_xdr: tx.toXDR(), created_at: new Date().toISOString(), memo_type: 'text', memo };
}

/** Horizon knowing these transactions by hash, listing `recent` on the distribution account, and both accounts existing. */
function horizon(byHash: Record[], recent: Record[] = []) {
  const account = (id: string) => ({ id, account_id: id, sequence: '1', subentry_count: 0, balances: [{ asset_type: 'native', balance: '10000.0000000' }], data: {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
    const path = String(url).slice(HORIZON.length);
    const found = byHash.find((r) => path === '/transactions/' + r.hash);
    if (found) return Response.json(found);
    if (path.startsWith('/accounts/' + distribution.publicKey() + '/transactions?')) return Response.json({ _embedded: { records: recent } });
    if (path === '/accounts/' + distribution.publicKey() || path === '/accounts/' + owner.publicKey()) {
      return Response.json(account(path.split('/')[2]), { headers: { 'Latest-Ledger': '5000' } });
    }
    return Response.json({ status: 404 }, { status: 404 });
  }));
}

type Funding = { fundedAtomic: string; paidAtomic: string; reservedAtomic: string; availableAtomic: string; excessAtomic: string; refundedAtomic: string };
const balanced = (f: Funding) =>
  BigInt(f.paidAtomic) + BigInt(f.reservedAtomic) + BigInt(f.availableAtomic) + BigInt(f.excessAtomic) + BigInt(f.refundedAtomic) === BigInt(f.fundedAtomic);
const refundable = (f: Funding) => BigInt(f.availableAtomic) + BigInt(f.excessAtomic);
const post = (path: string, body: object = {}) => request(app).post('/api/qr' + path).send(body);
const fundingOf = async (projectId: string) => (await request(app).get('/api/qr/projects/' + projectId + '/funding')).body.funding as Funding;

/** A ledger row funded with one recorded deposit. */
async function ledger(projectId: string, fields: { eventType: 'DIRECT' | 'POOL'; poolSize: number; amountAtomic: bigint; fundedAtomic: bigint; spentAtomic?: bigint; paidAtomic?: bigint; ended: boolean }) {
  const memo = 'NG-' + unique().toUpperCase().slice(0, 10);
  const event = await prisma.qrEvent.create({
    data: {
      projectId,
      startAt: new Date(Date.now() - 2 * HOUR),
      endAt: new Date(fields.ended ? Date.now() - HOUR : Date.now() + HOUR),
      eventType: fields.eventType,
      poolSize: fields.poolSize,
      amountAtomic: fields.amountAtomic,
      fundedAtomic: fields.fundedAtomic,
      spentAtomic: fields.spentAtomic ?? 0n,
      paidAtomic: fields.paidAtomic ?? 0n,
      redemptionMode: 'DURING_EVENT_AND_AFTER',
      redemptionEndsAt: new Date(Date.now() + 48 * HOUR),
      depositMemo: memo,
    },
  });
  await prisma.eventDeposit.create({
    data: { eventId: event.id, txHash: randomBytes(32).toString('hex'), source: owner.publicKey(), amountAtomic: fields.fundedAtomic, ledger: 4000 },
  });
  return { eventId: event.id, memo };
}

/** A Standard project of two 3 XLM gifts, fully funded and sent: two live passes hold all 6 XLM. */
async function standardSent() {
  const project = await prisma.project.create({
    data: { kind: 'STANDARD', name: 'Late deposit ' + unique(), assetCode: 'XLM', budget: '6', status: 'ACTIVE', ownerWallet: owner.publicKey() },
  });
  const { memo } = await ledger(project.id, { eventType: 'DIRECT', poolSize: 1, amountAtomic: XLM(6), fundedAtomic: XLM(6), ended: true });
  for (const name of ['ana', 'ben']) {
    const pass = await prisma.claimPass.create({
      data: { projectId: project.id, email: name + '-' + unique() + '@example.com', tokenHash: randomBytes(32).toString('hex'), status: 'ISSUED', reservedAmount: '3', expiresAt: new Date(Date.now() + 24 * HOUR) },
    });
    await prisma.recipient.create({
      data: { projectId: project.id, name, email: pass.email, amount: '3', assetCode: 'XLM', status: 'ISSUED', claimPassId: pass.id },
    });
  }
  return { projectId: project.id, memo };
}

/** A two-ticket QR event the host ended after one 3 XLM gift was claimed and paid. */
async function endedEvent() {
  const project = await prisma.project.create({
    data: { kind: 'QR_EVENT', name: 'Ended ' + unique(), assetCode: 'XLM', budget: '6', status: 'ENDED', ownerWallet: owner.publicKey() },
  });
  const { memo } = await ledger(project.id, { eventType: 'POOL', poolSize: 2, amountAtomic: XLM(3), fundedAtomic: XLM(6), spentAtomic: XLM(3), paidAtomic: XLM(3), ended: true });
  return { projectId: project.id, memo };
}

describe.skipIf(!RUN_DB_TESTS)('late deposits on a real database', () => {
  it('D1 concurrent refunds of a duplicate deposit reserve the excess once and keep the original gifts held', async () => {
    const { projectId, memo } = await standardSent();
    const extra = payment(6, memo);
    horizon([extra], [extra]);
    const base = '/projects/' + projectId;
    const scan = await post(base + '/deposits/scan');
    expect([scan.status, scan.body.recorded, scan.body.funding.excessAtomic]).toEqual([200, 1, String(XLM(6))]);
    const refund = () => post(base + '/refund');
    const results = await raceBehindLock('QrEvent', () => [refund(), refund()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)?.body.error).toBe('nothing_to_refund');
    expect((await refund()).body.error).toBe('nothing_to_refund');
    const jobs = await prisma.outbox.findMany({
      where: { type: 'QR_PAYOUT', payload: { path: ['projectId'], equals: projectId } },
      select: { payload: true, confirmedAt: true },
    });
    expect(jobs.length).toBe(1);
    const payload = jobs[0].payload as { recipient: string; sponsorType: string; amountAtomic: string };
    expect([payload.sponsorType, payload.amountAtomic, payload.recipient === owner.publicKey(), jobs[0].confirmedAt])
      .toEqual(['REFUND', String(XLM(6)), true, null]);
    const after = await fundingOf(projectId);
    expect([BigInt(after.fundedAtomic), BigInt(after.reservedAtomic), BigInt(after.refundedAtomic), refundable(after), balanced(after)])
      .toEqual([XLM(12), XLM(6), XLM(6), 0n, true]);
  }, 15_000);

  const cases = [
    { name: 'a Standard project whose gifts were already sent', make: standardSent, before: { reserved: XLM(6), available: 0n } },
    { name: 'a QR event that has ended', make: endedEvent, before: { reserved: 0n, available: XLM(3) } },
  ];
  for (const c of cases) {
    it('records a late payment by its hash and by the scan on ' + c.name + ', as refundable, and the identity holds', async () => {
      const project = await c.make();
      horizon([]);
      const start = await fundingOf(project.projectId);
      expect([BigInt(start.reservedAtomic), BigInt(start.availableAtomic), BigInt(start.excessAtomic), balanced(start)]).toEqual([c.before.reserved, c.before.available, 0n, true]);

      // Recorded by its hash.
      const late = payment(2, project.memo);
      horizon([late]);
      const posted = await post('/projects/' + project.projectId + '/deposits', { txHash: late.hash });
      expect([posted.status, posted.body.alreadyRecorded]).toEqual([200, false]);
      expect(BigInt(posted.body.funding.fundedAtomic)).toBe(BigInt(start.fundedAtomic) + XLM(2));
      expect(refundable(posted.body.funding)).toBe(refundable(start) + XLM(2));
      expect(BigInt(posted.body.funding.reservedAtomic)).toBe(c.before.reserved); // nothing already promised moves
      expect(balanced(posted.body.funding)).toBe(true);

      // A second payment whose hash was lost, found by the scan.
      const lost = payment(1, project.memo);
      horizon([late], [lost, late]);
      const scanned = await post('/projects/' + project.projectId + '/deposits/scan');
      expect(scanned.status).toBe(200);
      expect([scanned.body.recorded, scanned.body.refused]).toEqual([1, 0]);
      expect(BigInt(scanned.body.funding.fundedAtomic)).toBe(BigInt(start.fundedAtomic) + XLM(3));
      expect(refundable(scanned.body.funding)).toBe(refundable(start) + XLM(3));
      expect(balanced(scanned.body.funding)).toBe(true);

      // And the host can take it back: the refund covers both late payments (plus what was already available).
      const refund = await post('/projects/' + project.projectId + '/refund');
      expect(refund.status).toBe(200);
      expect(BigInt(refund.body.refundAtomic)).toBe(refundable(start) + XLM(3));
      expect([BigInt(refund.body.funding.availableAtomic), BigInt(refund.body.funding.excessAtomic), balanced(refund.body.funding)]).toEqual([0n, 0n, true]);
      expect(BigInt(refund.body.funding.reservedAtomic)).toBe(c.before.reserved);
    });
  }
});
