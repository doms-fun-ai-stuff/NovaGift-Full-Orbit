import './setup';
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { TransactionBuilder, type Keypair, type Transaction } from '@stellar/stellar-sdk';
import type { PrismaClient } from '@prisma/client';
import { NETWORK, XLM, config } from './helpers/conversion-sim.js';
// @ts-expect-error The rig publishes this JavaScript fixture without declarations.
import { conversionFixture } from '../../../scripts/rig/lib/conversion-fixture.mjs';

// Both approvals on a real PostgreSQL against the repository's own simulated Horizon (its engine behind
// its request handler, in process): nothing of the ledger and nothing of the database is substituted.
// The conversion is settled from the simulator's record, the deposit after it is recorded, and the
// trigger of migration 20261224120000_studio_usdc_funding completes the conversion.
// Gate: RUN_DB_TESTS=true with DATABASE_URL on a disposable, migrated database.
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
vi.setConfig({ testTimeout: 30_000 });

interface Fixture {
  base: string;
  host: Keypair;
  distribution: Keypair;
  issuer: string;
  ledger: { submit(envelope: string): { kind: string; code?: string; record?: { successful: boolean; ledger: number; hash: string } }; latest: { sequence: number } };
  request(path: string): Promise<Response>;
  control(name: string, body?: unknown): Promise<Record<string, any>>;
  dispose(): void;
}

let prisma: PrismaClient;
let lib: typeof import('../lib/studio-conversion.js');
let reservation: typeof import('../lib/deposit-attempt.js');
let open: Fixture | null = null;

beforeAll(async () => {
  if (!RUN_DB_TESTS) return;
  const { PrismaClient } = await import('@prisma/client');
  prisma = new PrismaClient();
  lib = await import('../lib/studio-conversion.js');
  reservation = await import('../lib/deposit-attempt.js');
});
afterAll(async () => {
  if (RUN_DB_TESTS) await prisma.$disconnect();
});
afterEach(() => {
  open?.dispose();
  open = null;
});

async function world() {
  const time = { now: Math.floor(Date.now() / 1000) * 1000 };
  const f: Fixture = conversionFixture({ now: () => time.now });
  open = f;
  const owner = f.host.publicKey();
  config.USDC_ISSUER = f.issuer;
  config.HORIZON_URL = f.base;
  vi.stubEnv('HORIZON_URL', f.base);
  vi.stubEnv('SIM_ASSETS_URL', f.base + '/__sim/assets');
  vi.stubEnv('USDC_ISSUER', f.issuer);
  vi.stubEnv('DISTRIBUTION_SECRET', f.distribution.secret());
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => f.request(String(input))));
  const row = await prisma.project.create({
    data: { id: 'c' + randomBytes(12).toString('hex'), kind: 'QR_EVENT', name: 'Simulated conversion', assetCode: 'XLM', budget: '6', status: 'DRAFT', ownerWallet: owner },
  });
  const event = await prisma.qrEvent.create({
    data: { projectId: row.id, startAt: new Date(Date.now() - 60_000), endAt: new Date(Date.now() + 3_600_000), eventType: 'POOL', poolSize: 2, amountAtomic: XLM(3) },
  });
  const deps = () => ({ db: prisma, clock: () => time.now, lookIntervalMs: 0, heldLookupIntervalMs: 0 });
  const scope = async () => {
    const { qrEvent, ...project } = await prisma.project.findUniqueOrThrow({ where: { id: row.id }, include: { qrEvent: true } });
    return { project, event: qrEvent!, wallet: owner };
  };
  const projectScope = () => ({ project: { id: row.id, ownerWallet: owner, createdAt: row.createdAt }, eventId: event.id, distributionAddress: f.distribution.publicKey() });
  const submit = (xdrText: string) => {
    const tx = TransactionBuilder.fromXDR(xdrText, NETWORK) as Transaction;
    tx.sign(f.host);
    return f.ledger.submit(tx.toEnvelope().toXDR('base64'));
  };
  return {
    f, time, owner, eventId: event.id, projectId: row.id, submit,
    quote: async () => lib.quoteConversion({ ...(await scope()), key: 'quote-' + randomBytes(6).toString('hex'), body: { expectedDueAtomic: XLM(6).toString(), sourceAsset: { code: 'USDC', issuer: f.issuer } } }, deps()),
    prepare: async (attemptId: string, key = 'window-A-key') => lib.prepareConversion({ ...(await scope()), attemptId, key, body: {} }, deps()),
    confirm: async (attemptId: string, key?: string) => lib.confirmConversion({ ...(await scope()), attemptId, key, body: {} }, deps()),
    deposit: (key = 'window-A-key') => reservation.prepareDeposit({ ...projectScope(), idempotencyKey: key, expectedDueAtomic: XLM(6) }, deps()),
    check: () => reservation.reconcileProject(projectScope(), deps()),
  };
}

describe.skipIf(!RUN_DB_TESTS)("funding from USDC on a real database against the repository's simulated Horizon", () => {
  it('both approvals: every transaction is a row of the reservation, the simulator applies both, the event is funded once and the trigger completes the conversion', async () => {
    const w = await world();
    const quote = await w.quote();
    expect([quote.status, quote.body.error]).toEqual([201, undefined]);
    const id = (quote.body.attempt as Record<string, any>).id as string;
    const prepared = await w.prepare(id);
    expect(prepared.status).toBe(200);
    const converted = w.submit(prepared.body.xdr as string);
    expect([converted.kind, converted.record?.successful]).toEqual(['included', true]);
    const confirmed = await w.confirm(id, 'window-A-key');
    expect(confirmed.body.attempt).toMatchObject({ state: 'CONVERTED', actualSourceAtomic: '12000000', feeChargedAtomic: '100', ledger: converted.record!.ledger });
    expect((await prisma.qrEvent.findUniqueOrThrow({ where: { id: w.eventId } })).fundedAtomic).toBe(0n); // a conversion never credits

    w.time.now += 10_000;
    const deposit = await w.deposit();
    expect([deposit.status, (deposit.body.attempt as Record<string, any>).route]).toEqual([200, 'USDC']);
    const paid = w.submit(deposit.body.xdr as string);
    expect([paid.kind, paid.record?.successful]).toEqual(['included', true]);
    w.time.now += 10_000;
    const checked = await w.check();
    expect([checked.status, checked.body.recorded, checked.body.attempt]).toEqual([200, 1, null]);

    const event = await prisma.qrEvent.findUniqueOrThrow({ where: { id: w.eventId }, include: { deposits: true, depositAttempts: { orderBy: { createdAt: 'asc' } } } });
    expect([event.fundedAtomic, event.deposits.map((d) => [d.txHash, d.amountAtomic])]).toEqual([XLM(6), [[paid.record!.hash, XLM(6)]]]);
    expect(event.depositAttempts.map((a) => [a.kind, a.state, a.route, a.conversionId])).toEqual([['CONVERSION', 'VERIFIED', 'USDC', id], ['DEPOSIT', 'VERIFIED', 'USDC', id]]);
    const conversion = await prisma.studioConversion.findUniqueOrThrow({ where: { id } });
    expect([conversion.state, conversion.actualSourceAtomic, conversion.lookSequence]).toEqual(['COMPLETE', 12_000_000n, 41n]);
    expect((await w.f.control('path-requests')).counts['strict-receive']).toBe(1);
  });

  it('a conversion that is never signed is ended by an idle close of the simulator past its limit, row and conversion together', async () => {
    const w = await world();
    const quote = await w.quote();
    const id = (quote.body.attempt as Record<string, any>).id as string;
    const prepared = await w.prepare(id);
    const limit = Date.parse((prepared.body.attempt as Record<string, any>).validUntil);
    w.time.now = limit + 6_000;
    const tick = await w.f.control('tick', {});
    expect([tick.simulated, tick.released]).toEqual([true, false]);
    w.time.now = limit + 30_000;
    expect((await w.confirm(id, 'window-A-key')).body.attempt).toMatchObject({ state: 'EXPIRED' });
    expect((await prisma.eventDepositAttempt.findMany({ where: { eventId: w.eventId } })).map((a) => [a.kind, a.state])).toEqual([['CONVERSION', 'EXPIRED']]);
    expect((await prisma.studioConversion.findUniqueOrThrow({ where: { id } })).state).toBe('EXPIRED');
  });
});
