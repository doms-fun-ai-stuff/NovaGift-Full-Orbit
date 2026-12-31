import './setup';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';
import { Keypair, Networks, Transaction } from '@stellar/stellar-sdk';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Before the Stellar library sends a payment, it reads the receiver's account once more by itself. When the ledger service
// keeps that answer back, the worker must not wait for ever: every other payment stands behind this one. Here on PostgreSQL
// with the real worker, the real library and the rig's simulated ledger behind a server that can keep one answer back.
// Only on the throwaway, migrated database of scripts/rehearsal/db-suites.mjs: every test starts with an empty Outbox.
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
vi.mock('../config/env.js', () => ({ env: { NODE_ENV: 'test' } }));

const distribution = Keypair.random();
const ENV_KEYS = ['HORIZON_URL', 'NETWORK_PASSPHRASE', 'DISTRIBUTION_SECRET', 'USDC_PAYOUTS'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
type Paid = { hash: string; successful: boolean; sourceAccount: string; operations: { to?: string }[] };
type Sim = { url: string; close(): Promise<void>; ledger: { friendbot(address: string): unknown; state: { transactions: Record<string, Paid> } } };
let prisma: PrismaClient;
let sim: Sim;
let front: Server;
let dir = '';
let OutboxWorker: typeof import('../jobs/outbox.js').OutboxWorker;

/** The wallet about which the library gets no answer, and the answers that are kept back. */
let silentAbout: string | null = null;
let kept: (() => void)[] = [];
/** The hashes of the payments that were sent to the ledger, in their order. */
let sent: string[] = [];

async function pass(method: string, path: string, body: string, res: ServerResponse) {
  const answer = await fetch(sim.url + path, method === 'POST' ? { method, body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } } : {});
  const text = await answer.text();
  if (res.destroyed) return;
  res.writeHead(answer.status, { 'Content-Type': 'application/json', 'Latest-Ledger': answer.headers.get('Latest-Ledger') ?? '' });
  res.end(text);
}

const row = (id: string) => prisma.outbox.findUniqueOrThrow({ where: { id } });
/** A guest whose wallet exists already, and the payment that is due to them. */
async function gift() {
  const wallet = Keypair.random().publicKey(), at = new Date(Date.now() - 3_600_000);
  sim.ledger.friendbot(wallet);
  const project = await prisma.project.create({ data: { name: 'Volunteer Night', kind: 'QR_EVENT', assetCode: 'XLM', budget: '3', status: 'ACTIVE', ownerWallet: Keypair.random().publicKey() } });
  const event = await prisma.qrEvent.create({ data: {
    projectId: project.id, eventType: 'POOL', poolSize: 1, amountAtomic: 30_000_000n, fundedAtomic: 30_000_000n, startAt: at, endAt: at,
    redemptionEndsAt: new Date(Date.now() + 3_600_000), graceMinutes: 0, redemptionMode: 'DURING_EVENT_AND_AFTER', timeZone: 'America/Toronto',
  } });
  const ticket = await prisma.qrCode.create({ data: { eventId: event.id, code: randomBytes(5).toString('hex').toUpperCase(), status: 'USED' } });
  const { id } = await prisma.outbox.create({ data: { type: 'QR_PAYOUT', dedupeKey: 'qr_payout:' + ticket.id, runAfter: new Date(), payload: {
    recipient: wallet, amount: '3', amountAtomic: '30000000', assetCode: 'XLM', claimId: ticket.id, projectId: project.id, eventId: event.id, sponsorType: 'QR_EVENT',
  } } });
  const payments = () => Object.values(sim.ledger.state.transactions)
    .filter((tx) => tx.successful && tx.sourceAccount === distribution.publicKey() && tx.operations.some((op) => op.to === wallet)).map(({ hash }) => hash);
  const booked = async () => (await prisma.qrEvent.findUniqueOrThrow({ where: { id: event.id } })).paidAtomic;
  return { id, wallet, payments, booked };
}
/** The clock of the worker and of the ledger. It never goes back, also not from one test to the next. */
let time = 0;
const later = (ms: number) => { time = Math.max(time, Date.now()) + ms; vi.setSystemTime(time); };
const wait = (ms: number) => new Promise<'still waiting'>((done) => setTimeout(() => done('still waiting'), ms));
/** One round of a worker that knows nothing but the rows; whether it came to its end within fifteen real seconds. */
const round = () => Promise.race([new OutboxWorker().tick().then(() => 'ended' as const), wait(15_000)]);

describe.skipIf(!RUN_DB_TESTS)('a payment whose receiver cannot be read, on PostgreSQL', () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ng-silent-read-'));
    // @ts-expect-error The rig's simulated Horizon is plain JavaScript, started here in this process on a free loopback port.
    const { startSimHorizon } = await import('../../../scripts/rig/sim-horizon.mjs');
    sim = await startSimHorizon({ port: 0, stateFile: join(dir, 'ledger.json'), networkPassphrase: Networks.TESTNET });
    front = createServer((req, res) => {
      let body = '';
      req.on('data', (part) => { body += part; });
      req.on('end', () => {
        const go = () => void pass(req.method!, req.url!, body, res);
        if (req.method === 'POST') sent.push(new Transaction(new URLSearchParams(body).get('tx')!, Networks.TESTNET).hash().toString('hex'));
        // Only the library names itself; the app's own reads have their own time limit and are answered.
        if (req.headers['x-client-name'] && silentAbout && req.url === '/accounts/' + silentAbout) kept.push(go);
        else go();
      });
    });
    await new Promise<void>((done) => front.listen(0, '127.0.0.1', done));
    // Set before the worker is imported: it reads these when it loads.
    Object.assign(process.env, { HORIZON_URL: `http://127.0.0.1:${(front.address() as AddressInfo).port}`, NETWORK_PASSPHRASE: Networks.TESTNET, DISTRIBUTION_SECRET: distribution.secret(), USDC_PAYOUTS: 'false' });
    sim.ledger.friendbot(distribution.publicKey());
    vi.resetModules();
    ({ prisma } = await import('../db/client.js'));
    ({ OutboxWorker } = await import('../jobs/outbox.js'));
  }, 30_000);
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    later(0);
    [silentAbout, kept, sent] = [null, [], []];
    await prisma.outbox.deleteMany();
    for (const name of ['log', 'warn', 'error'] as const) vi.spyOn(console, name).mockImplementation(() => {});
  });
  afterEach(async () => {
    silentAbout = null;
    for (const go of kept) go();
    await wait(300); // on code without a time limit the round that hung ends now
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    front?.closeAllConnections();
    front?.close();
    await sim?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    await prisma?.$disconnect();
  });
  const nextLedger = () => sim.ledger.friendbot(Keypair.random().publicKey());

  it('the round ends, nothing is sent and nothing new is signed; when the answer comes again, the same payment goes out once', async () => {
    const one = await gift(), other = await gift();
    silentAbout = one.wallet;
    expect(await round()).toBe('ended');
    expect(kept).toHaveLength(1);
    const { txHash, txXdr } = await row(one.id);
    expect([txHash?.length, new Transaction(txXdr!, Networks.TESTNET).hash().toString('hex')]).toEqual([64, txHash]);
    expect((await row(other.id)).txHash).toBeNull(); // both would take the same number of the paying account
    // The late answer reaches nobody.
    silentAbout = null;
    for (const go of kept.splice(0)) go();
    await wait(300);
    expect(sent).toEqual([]);

    for (let i = 0; i < 6; i++) { nextLedger(); later(15_000); expect(await round()).toBe('ended'); }
    expect(sent.filter((hash) => hash === txHash)).toHaveLength(1);
    expect([one.payments(), other.payments().length, sent.length]).toEqual([[txHash], 1, 2]);
    expect([await one.booked(), await other.booked()]).toEqual([30_000_000n, 30_000_000n]);
  }, 60_000);
});
