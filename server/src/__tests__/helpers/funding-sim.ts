import { randomBytes } from 'node:crypto';
import { Account, Asset, Keypair, Memo, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { invalidateFloat, type VerifiedDeposit } from '../../lib/funding.js';
import qr from '../../routes/qr.js';

// Run the actual routes, verification, spend gate and summaries. Supply Prisma rows and Horizon
// answers in memory. No worker, network, real wallets, mail or persisted transaction fixtures.
const { db, clock, caller } = vi.hoisted(() => ({ db: {}, clock: vi.fn(), caller: { wallet: '', role: 'user' } }));
vi.mock('../../db/client.js', () => ({ prisma: db }));
vi.mock('../../lib/clock.js', () => ({ now: clock }));
vi.mock('../../lib/email.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../../config/env.js', () => ({ env: { QR_BASE_URL: 'http://127.0.0.1:5173' } }));
vi.mock('../../middlewares/requireAuth.js', () => ({
  requireAuth: (req: { auth: typeof caller }, _res: unknown, next: () => void) => {
    req.auth = caller;
    next();
  },
}));

const app = express().use(express.json()).use('/api/qr', qr);
const network = 'NovaGift offline simulation';
const sender = Keypair.random();
const owner = sender.publicKey();
const distribution = Keypair.random();
const amount = 50_000_000n;
const deadline = new Date('2030-04-01T12:00:00Z');

beforeEach(() => {
  invalidateFloat();
  caller.wallet = owner;
  caller.role = 'user';
  clock.mockReturnValue(deadline);
  vi.stubEnv('DISTRIBUTION_SECRET', distribution.secret());
  vi.stubEnv('NETWORK_PASSPHRASE', network);
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:9');
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  invalidateFloat();
});

// Approximate a simulator record, signed only with the disposable fixture key.
function payment(sequence: number, input: string | Memo, source = owner) {
  const memo = typeof input === 'string' ? Memo.text(input) : input;
  const tx = new TransactionBuilder(new Account(source, String(sequence)), { fee: '100', networkPassphrase: network })
    .addOperation(Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '5' }))
    .addMemo(memo).setTimeout(60).build();
  if (source === owner) tx.sign(sender);
  return { successful: true, hash: tx.hash().toString('hex'), ledger: sequence,
    envelope_xdr: tx.toXDR(), created_at: new Date().toISOString(), memo_type: String(memo.type),
    memo: Buffer.isBuffer(memo.value) ? memo.value.toString('base64') : memo.value ?? undefined };
}

function fixture() {
  const project = {
    id: 'c' + randomBytes(12).toString('hex'), name: 'Gift', ownerWallet: owner, status: 'DRAFT', kind: 'STANDARD',
    assetCode: 'XLM', createdAt: new Date(),
  };
  const event = {
    id: 'evt', projectId: project.id, eventType: 'DIRECT', poolSize: 1, amountAtomic: amount,
    fundedAtomic: 0n, paidAtomic: 0n, spentAtomic: 0n, refundedAtomic: 0n, depositMemo: 'NG-' + randomBytes(5).toString('hex').toUpperCase(),
  };
  const route = '/api/qr/projects/' + project.id;
  const deposits: (VerifiedDeposit & { eventId: string; createdAt: Date })[] = [];
  const jobs: { payload: { recipient: string; amountAtomic: string; sponsorType: string } }[] = [];
  // Deposit reservations (EventDepositAttempt rows); none unless a test adds one.
  const attempts: Record<string, any>[] = [];
  const attemptMatches = (row: Record<string, any>, where: Record<string, any> = {}): boolean =>
    Object.entries(where).every(([key, value]) =>
      key === 'OR' ? (value as Record<string, any>[]).some((part) => attemptMatches(row, part))
        : Array.isArray(value?.in) ? value.in.includes(row[key]) : row[key] === value);
  const state = { deleted: false, pass: '', expiresAt: deadline, historyStatus: 200, malformed: false };
  const history: ReturnType<typeof payment>[] = [];
  const fetcher = vi.fn(async (url: string) => {
    const path = new URL(url).pathname;
    if (path === '/accounts/' + distribution.publicKey() + '/transactions') {
      if (state.malformed) return Response.json({});
      return Response.json({ _embedded: { records: history.slice(0, 200) } }, { status: state.historyStatus });
    }
    const record = history.find((row) => path === '/transactions/' + row.hash);
    if (record) return Response.json(record);
    if (path === '/accounts/' + owner || path === '/accounts/' + distribution.publicKey()) {
      return Response.json({ sequence: '1', subentry_count: 0, balances: [{ asset_type: 'native', balance: '100' }] });
    }
    return Response.json({}, { status: 404 });
  });
  vi.stubGlobal('fetch', fetcher);
  const readEvent = () => ({ ...event, deposits: [...deposits], _count: { deposits: deposits.length } });
  const readProject = () => {
    const qrEvent = { ...event, _count: { deposits: deposits.length } };
    return state.deleted ? null : { ...project, qrEvent, _count: { claimPasses: state.pass ? 1 : 0 } };
  };
  const aggregate = vi.fn(async ({ where }) => ({
    _sum: { reservedAmount: state.pass === 'ISSUED' && state.expiresAt >= where.expiresAt.gte ? '5' : null },
  }));
  const empty = async () => 0;
  const del = async () => ({ count: 0 });
  const client = Object.assign(db, {
    $transaction: (fn: (client: unknown) => unknown) => fn(db),
    $queryRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join('?');
      if (sql.includes('AS invites')) return [{ invites: 0n }];
      if (sql.includes('FROM "Project"')) return [readProject()];
      if (sql.includes('FROM "QrEvent"')) return [readEvent()];
      throw new Error('unexpected query');
    },
    project: {
      findUnique: readProject,
      update: async ({ where, data }: { where: { status?: string }; data: object }) => {
        if (where.status && where.status !== project.status) throw Object.assign(new Error('stale'), { code: 'P2025' });
        Object.assign(project, data);
        return readProject();
      },
      delete: async () => { state.deleted = true; },
    },
    qrEvent: {
      findUnique: readEvent, aggregate: async () => ({ _sum: event }), delete: del,
      update: async ({ data }: { data: { fundedAtomic?: { increment: bigint }; refundedAtomic?: { increment: bigint } } }) => {
        event.fundedAtomic += data.fundedAtomic?.increment ?? 0n;
        event.refundedAtomic += data.refundedAtomic?.increment ?? 0n;
        return readEvent();
      },
    },
    eventDeposit: {
      findUnique: async ({ where }: { where: { txHash: string } }) => deposits.find((d) => d.txHash === where.txHash) ?? null,
      create: async ({ data }: { data: VerifiedDeposit & { eventId: string } }) => {
        const row = { ...data, createdAt: new Date() };
        deposits.push(row);
        return row;
      },
    },
    claimPass: {
      aggregate, updateMany: del, findUnique: async () => ({ status: state.pass, projectId: project.id, project: readProject() }),
    },
    eventDepositAttempt: {
      findMany: async ({ where }: { where?: Record<string, any> } = {}) => attempts.filter((row) => attemptMatches(row, where)).map((row) => ({ ...row })),
      updateMany: async ({ where, data }: { where: Record<string, any>; data: Record<string, any> }) => {
        const hits = attempts.filter((row) => attemptMatches(row, where));
        hits.forEach((row) => Object.assign(row, data));
        return { count: hits.length };
      },
      deleteMany: async ({ where }: { where: Record<string, any> }) => {
        const hits = attempts.filter((row) => attemptMatches(row, where));
        hits.forEach((row) => attempts.splice(attempts.indexOf(row), 1));
        return { count: hits.length };
      },
    },
    // Funding from USDC: this fixture never quotes or converts, so there is nothing to find and nothing to delete.
    studioConversion: { findFirst: async () => null, findMany: async () => [], updateMany: del, deleteMany: del },
    studioQuoteReply: { deleteMany: del },
    qrCode: { count: empty, updateMany: del, deleteMany: del },
    recipient: { count: empty, deleteMany: del },
    outbox: {
      count: async () => jobs.length, findMany: async () => jobs,
      create: async ({ data }: { data: typeof jobs[number] }) => {
        jobs.push(data);
        return { ...data, id: 'job', txHash: null, confirmedAt: null, failedAt: null };
      },
    },
  });
  const pay = () => {
    const record = payment(100 + history.length, event.depositMemo);
    history.unshift(record);
    return record.hash;
  };
  const post = (step: string, data = {}) => request(app).post(route + '/' + step).send(data);
  const funding = async () => (await request(app).get(route + '/funding').expect(200)).body.funding;
  const remove = () => request(app).delete(route);
  return { client, project, event, state, deposits, jobs, attempts, history, fetcher, aggregate, pay, post, funding, remove };
}

export { amount, app, caller, clock, db, deadline, distribution, fixture, network, owner, payment };
