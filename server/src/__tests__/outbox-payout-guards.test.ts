import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';

// The payout worker's checks before it signs (review claims 1 and 9b): it never signs a payout to
// its own source account, and while Horizon cannot answer it waits without using an attempt.
vi.hoisted(() => {
  process.env.APP_BASE_URL ??= 'http://localhost:5173';
  process.env.HORIZON_URL = 'http://127.0.0.1:65535';
  process.env.SOROBAN_RPC_URL ??= 'http://127.0.0.1:65535';
  process.env.NETWORK_PASSPHRASE = 'Test SDF Network ; September 2015';
  process.env.DATABASE_URL ??= 'postgresql://qa@127.0.0.1:9/unused';
  process.env.JWT_SECRET ??= 'outbox-guard-secret';
  process.env.WEB_AUTH_DOMAIN ??= 'localhost';
  process.env.WEB_AUTH_HOME_DOMAIN ??= 'localhost';
  process.env.RESEND_API_KEY ??= 're_outbox_guard_key';
  return true;
});

const db = vi.hoisted(() => ({
  outbox: { findFirst: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
}));
vi.mock('../db/client.js', () => ({ prisma: db }));
vi.mock('../../lib/email.js', () => ({ sendInviteEmail: vi.fn() }));
vi.mock('resend', () => ({ Resend: vi.fn() }));

const DISTRIBUTION = Keypair.random();
const HORIZON = 'http://127.0.0.1:65535';
let worker: { id: string; processJob(job: unknown): Promise<void> };
let lease: Date;

beforeAll(async () => {
  // A throwaway distribution key for this run; the worker reads it when its module loads.
  process.env.DISTRIBUTION_SECRET = DISTRIBUTION.secret();
  const { OutboxWorker } = await import('../jobs/outbox.js');
  worker = new OutboxWorker() as unknown as typeof worker;
});

beforeEach(() => {
  vi.clearAllMocks();
  db.outbox.findFirst.mockResolvedValue(null); // no other payout in flight
  db.outbox.update.mockResolvedValue({});
  lease = new Date(Date.now() - 1000);
  db.outbox.updateMany.mockImplementation(({ where }) => ({
    count: where.id === 'job-pay' && where.lockedBy === worker.id && where.lockedAt?.getTime() === lease.getTime()
      && where.confirmedAt === null ? 1 : 0,
  }));
});
afterEach(() => vi.unstubAllGlobals());

function payoutJob(recipient: string) {
  return {
    id: 'job-pay',
    type: 'QR_PAYOUT',
    payload: {
      recipient,
      amount: '3',
      amountAtomic: '30000000',
      assetCode: 'XLM',
      claimId: 'code-1',
      projectId: 'project-1',
      eventId: 'event-1',
      sponsorType: 'QR_EVENT',
      requestedAsset: 'XLM',
    },
    txXdr: null,
    txHash: null,
    confirmedAt: null,
    failedAt: null,
    processedAt: null,
    attempts: 0,
    lockedBy: worker.id,
    lockedAt: lease,
    runAfter: new Date(),
    createdAt: new Date(),
  };
}

/** Horizon answering every read with this (a thrown error is a network failure). */
function horizonAnswers(answer: (path: string) => Response) {
  const paths: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string | URL) => {
    const path = String(url).slice(HORIZON.length);
    paths.push(path);
    return answer(path);
  }));
  return paths;
}
function lastUpdate() {
  expect(db.outbox.update).not.toHaveBeenCalled();
  expect(db.outbox.updateMany).toHaveBeenCalledTimes(1);
  const [{ where, data }] = db.outbox.updateMany.mock.lastCall!;
  expect(where).toEqual({ id: 'job-pay', confirmedAt: null, lockedBy: worker.id, lockedAt: lease });
  expect(db.outbox.updateMany.mock.results[0].value.count).toBe(1);
  expect(data).not.toHaveProperty('txXdr');
  expect(data).not.toHaveProperty('txHash');
  return data;
}

describe('payout worker before signing', () => {
  it('refuses to sign a payout to its own source account, before asking Horizon anything (claim 1)', async () => {
    const paths = horizonAnswers(() => new Response('{}', { status: 500 }));
    await worker.processJob(payoutJob(DISTRIBUTION.publicKey()));
    expect(paths).toEqual([]);
    expect(lastUpdate()).toMatchObject({ attempts: 1, lastError: 'payout_destination_is_source' });
  });

  const unavailable: Array<[string, (path: string) => Response]> = [
    ['a network error', () => {
      throw new TypeError('fetch failed');
    }],
    ['HTTP 503', () => new Response('{}', { status: 503 })],
    ['HTTP 500', () => new Response('{}', { status: 500 })],
    ['HTTP 429', () => new Response('{}', { status: 429 })],
  ];
  for (const [what, answer] of unavailable) {
    it('waits without using an attempt when Horizon answers with ' + what + ' (claim 9b)', async () => {
      horizonAnswers(answer);
      const before = Date.now();
      await worker.processJob(payoutJob(Keypair.random().publicKey()));
      const data = lastUpdate();
      expect(data).toMatchObject({ lockedBy: null, lockedAt: null, lastError: 'horizon_unavailable' });
      expect(data).not.toHaveProperty('attempts');
      expect(data).not.toHaveProperty('failedAt');
      expect(data.runAfter.getTime()).toBeGreaterThanOrEqual(before + 5000);
    });
  }

  it('still counts an attempt when Horizon answers that the distribution account does not exist', async () => {
    horizonAnswers((path) => (path.startsWith('/fee_stats') ? Response.json({ fee_charged: { p90: '100' } }) : new Response('{}', { status: 404 })));
    await worker.processJob(payoutJob(Keypair.random().publicKey()));
    expect(lastUpdate()).toMatchObject({ attempts: 1, lastError: 'distribution_account_missing' });
  });
});
