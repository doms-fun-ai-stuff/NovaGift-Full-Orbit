import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Account, Asset, Horizon, Keypair, Networks, Operation, Transaction, TransactionBuilder } from '@stellar/stellar-sdk';
import type { Outbox } from '@prisma/client';
import express from 'express';
import request from 'supertest';

const db = vi.hoisted(() => ({
  outbox: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  project: { findUnique: vi.fn() },
  qrEvent: { update: vi.fn() },
  qrCode: { update: vi.fn() },
  claimPass: { update: vi.fn() },
  $transaction: vi.fn(),
}));
vi.mock('../db/client.js', () => ({ prisma: db }));
vi.mock('../middlewares/requireAuth.js', () => ({
  requireAuth(req: { auth?: { wallet: string } }, _res: unknown, next: () => void) {
    req.auth = { wallet: 'owner' };
    next();
  },
}));
vi.mock('../config/env.js', () => ({ env: {} }));
vi.mock('../../lib/email.js', () => ({ sendInviteEmail: vi.fn() }));

const source = Keypair.random();
let OutboxWorker: typeof import('../jobs/outbox.js').OutboxWorker;
beforeAll(async () => {
  vi.stubEnv('DISTRIBUTION_SECRET', source.secret());
  vi.stubEnv('HORIZON_URL', 'http://127.0.0.1:65535');
  vi.stubEnv('SOROBAN_RPC_URL', 'http://127.0.0.1:65535');
  vi.stubEnv('NETWORK_PASSPHRASE', Networks.TESTNET);
  ({ OutboxWorker } = await import('../jobs/outbox.js'));
});
afterAll(() => vi.unstubAllEnvs());

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Apply the same lease and state conditions to reads, stale release and writes.
function matchesWhere(row: Outbox, where: Record<string, any>): boolean {
  return Object.entries(where).every(([key, filter]) => {
    if (key === 'OR') return filter.some((part: Record<string, unknown>) => matchesWhere(row, part));
    const value = row[key as keyof Outbox];
    if (filter === undefined) return true;
    if (filter instanceof Date) return value instanceof Date && value.getTime() === filter.getTime();
    if (filter === null || typeof filter !== 'object') return value === filter;
    if ('in' in filter) return filter.in.includes(value);
    if ('notIn' in filter && filter.notIn.includes(value)) return false;
    if ('not' in filter) return value !== filter.not;
    if (value == null) return false;
    if ('lt' in filter) return value < filter.lt;
    if ('lte' in filter) return value <= filter.lte;
    if ('gt' in filter) return value > filter.gt;
    throw new Error('Unhandled outbox condition: ' + key);
  });
}

// Keep the rows across ticks, including a worker restart. Apply both findMany
// orderings and the actual batch limit so a retry outside the batch is observable.
function queue(count: number) {
  const recipient = Keypair.random().publicKey();
  const rows: Outbox[] = Array.from({ length: count }, (_, i) => {
    const createdAt = new Date(Date.now() - count + i);
    return {
      id: 'job-' + i, type: 'QR_PAYOUT', createdAt, updatedAt: createdAt, runAfter: createdAt,
      lockedBy: null, lockedAt: null, processedAt: null, failedAt: null, attempts: 0,
      txXdr: null, txHash: null, submittedAt: null, confirmedAt: null, lastError: null, dedupeKey: null,
      payload: {
        recipient, amount: '3', amountAtomic: '30000000', assetCode: 'XLM', sponsorType: 'QR_EVENT',
        claimId: 'ticket-' + i, eventId: 'event-' + (i % 2), projectId: 'project-' + (i % 2),
      },
    };
  });
  db.outbox.findMany.mockImplementation(({ where, orderBy, take }) => {
    const matches = rows.filter((row) => matchesWhere(row, where));
    matches.sort((a, b) => {
      for (const clause of orderBy) {
        const key = Object.keys(clause)[0] as 'submittedAt' | 'runAfter' | 'createdAt';
        const sort = clause[key];
        const direction = (sort.sort ?? sort) === 'desc' ? -1 : 1;
        const missing = sort.nulls === 'first' ? -Infinity : Infinity;
        const rank = (row: Outbox) => row[key] === null ? missing : direction * row[key].getTime();
        if (rank(a) !== rank(b)) return rank(a) - rank(b);
      }
      return 0;
    });
    return matches.slice(0, take).map((row) => ({ ...row }));
  });
  db.outbox.findFirst.mockImplementation(({ where }) => rows.find(row => matchesWhere(row, where)) ?? null);
  db.outbox.updateMany.mockImplementation(({ where, data }) => {
    const matches = rows.filter(row => matchesWhere(row, where));
    // Model the partial unique index, including a late store after the other job confirmed.
    if (matches.length && data.txHash && rows.some(r =>
      r.type === 'QR_PAYOUT' && r.id !== where.id && r.txHash === data.txHash)) {
      throw Object.assign(new Error('duplicate payout hash'), { code: 'P2002' });
    }
    for (const row of matches) Object.assign(row, data);
    return { count: matches.length };
  });
  db.outbox.update.mockImplementation(({ where, data }) => Object.assign(rows.find((row) => row.id === where.id)!, data));
  db.$transaction.mockImplementation((run) => run(db));
  return rows;
}

// Real signing and reconciliation, with all HTTP reads and submissions intercepted.
// The first submission loses its response. The test controls when the ledger sees it.
function evidence(hash: string, sequence = '101') {
  return { hash, source_account: source.publicKey(), source_account_sequence: sequence, successful: true };
}
/** One successful payment, as the transaction result says it. */
const PAID = 'AAAAAAAAAGQAAAAAAAAAAQAAAAAAAAABAAAAAAAAAAA=';
/** The same inside a sponsor's transaction (txFeeBumpInnerSuccess), whose result names the payment by its hash. */
function sponsoredResult(hash: string) {
  const head = Buffer.alloc(12);
  head.writeBigInt64BE(200n);
  head.writeInt32BE(1, 8);
  return Buffer.concat([head, Buffer.from(hash, 'hex'), Buffer.from(PAID, 'base64'), Buffer.alloc(4)]).toString('base64');
}
/** A payment that was looked up is recorded at the second look: ten seconds later, on a newer ledger, here by a new worker. */
async function lookAgain(view: { height: number }, row: Outbox) {
  expect([row.confirmedAt, row.payload]).toEqual([null, expect.objectContaining({ firstFailure: expect.anything() })]);
  view.height++;
  vi.setSystemTime(Date.now() + 10_000);
  await new OutboxWorker().tick();
}
function ledger(rows: Outbox[]) {
  const state = { sequence: 100, height: 10, lookup: 'pending', badSubmit: false };
  const sends: Array<{ sequence: number; stored: boolean }> = [];
  vi.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementation(async (tx) => {
    if (!('sequence' in tx)) throw new Error('unexpected fee bump');
    sends.push({ sequence: Number(tx.sequence), stored: rows.some((row) => row.txXdr === tx.toXDR()) });
    if (sends.length === 1) throw new Error('transport_interrupted');
    state.sequence++;
    return (state.badSubmit ? {} : evidence(tx.hash().toString('hex'), tx.sequence)) as Horizon.HorizonApi.SubmitTransactionResponse;
  });
  vi.stubGlobal('fetch', async (url: string) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/transactions') && state.lookup === 'confirmed') {
      return Response.json({ _embedded: { records: [{ ...evidence(rows[0].txHash!), ledger: 10, result_xdr: PAID }] } });
    }
    if (path.startsWith('/accounts/')) {
      const sequence = state.lookup === 'confirmed' && rows[0].txHash ? Math.max(state.sequence, 101) : state.sequence;
      return Response.json({ account_id: path.split('/')[2], sequence: String(sequence), balances: [] }, { headers: { 'Latest-Ledger': String(state.height) } });
    }
    if (path === '/fee_stats') return Response.json({});
    if (path === '/ledgers/' + state.height) return Response.json({ sequence: state.height, closed_at: new Date().toISOString() });
    if (path.startsWith('/transactions/')) {
      if (state.lookup === 'confirmed') return Response.json({ ...evidence(rows[0].txHash!), ledger: 10, result_xdr: PAID });
      if (state.lookup === 'incomplete') return Response.json({ ...evidence(rows[0].txHash!), successful: undefined });
      if (state.lookup === 'wrong') return Response.json(evidence('a'.repeat(64)));
      if (state.lookup === '429') return new Response(null, { status: 429 });
      if (state.lookup === 'timeout') throw new DOMException('timeout', 'TimeoutError');
      return new Response(null, { status: 404 });
    }
    throw new Error('unexpected Horizon path');
  });
  return { state, sends };
}

// Run the SDK's real memo check and submit path with all reads and POSTs intercepted.
async function refusalQueue(refusal: 'drop' | 'memo' | 'stale') {
  // @ts-expect-error The rig publishes this JavaScript simulator without declarations.
  const { SimLedger } = await import('../../../scripts/rig/sim-horizon.mjs');
  vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
  const [held, next] = queue(2);
  const first = (held.payload as { recipient: string }).recipient;
  const second = Keypair.random().publicKey();
  next.payload = { ...(next.payload as object), recipient: second };
  const accounts = {
    [source.publicKey()]: { sequence: '100', balance: '100000000' },
    [first]: { sequence: '5', balance: '10000000' },
    [second]: { sequence: '6', balance: '10000000' },
  };
  const ledgers = [{ sequence: 1, closedAt: new Date().toISOString() }];
  const sim = new SimLedger({ accounts, networkPassphrase: Networks.TESTNET, transactions: {}, ledgers }, () => {});
  const state = { drop: refusal === 'drop', memo: refusal === 'memo', lostReply: false };
  let staleReads = 4;
  const posted: string[] = [];
  const sdk = new Horizon.Server('http://127.0.0.1:65535');
  const submit = sdk.submitTransaction.bind(sdk);
  vi.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementation(submit);
  vi.spyOn(sdk, 'loadAccount').mockImplementation(async id => ({
    data_attr: id === first && state.memo ? { 'config.memo_required': 'MQ==' } : {},
  } as Awaited<ReturnType<typeof sdk.loadAccount>>));
  const record = (hash: string) => {
    const r = sim.transaction(hash);
    return r && {
      ...evidence(hash, r.sourceAccountSequence), successful: r.successful, ledger: r.ledger,
      envelope_xdr: r.envelopeXdr, result_xdr: r.resultXdr,
    };
  };
  vi.spyOn(sdk.httpClient, 'post').mockImplementation(async (_url, body) => {
    const bytes = new URLSearchParams(body).get('tx')!;
    const op = new Transaction(bytes, Networks.TESTNET).operations[0];
    if (op.type !== 'payment') throw new Error('expected payment');
    if (![held, next].some(row => row.txXdr === bytes)) throw new Error('submission before storage');
    posted.push(op.destination);
    if (op.destination === first && state.drop) throw new Error('transport_interrupted');
    const outcome = sim.submit(bytes);
    if (outcome.kind !== 'included') throw new Error('simulated rejection');
    if (state.lostReply) throw new Error('lost response');
    return { data: record(outcome.record.hash), headers: {}, config: {}, status: 200, statusText: 'OK' };
  });
  vi.stubGlobal('fetch', async (url: string) => {
    const [, resource, id, collection] = new URL(url).pathname.split('/');
    if (resource === 'fee_stats') return Response.json({});
    if (refusal === 'stale' && resource === 'accounts' && id === source.publicKey() && held.confirmedAt) {
      // Signing sees the previous ledger. Reconciliation sees the actual payment that took 101.
      if (collection === 'transactions') return Response.json({ _embedded: { records: [record(held.txHash!)] } });
      if (!next.txXdr && staleReads > 0) {
        staleReads--;
        return Response.json({ account_id: id, sequence: '100' }, { headers: { 'Latest-Ledger': '1' } });
      }
    }
    if (collection === 'transactions') {
      // The ledger can include a transfer before this worker has recorded it locally.
      const records = [next, held].filter(row => row.txHash).map(row => record(row.txHash!))
        .filter(Boolean).sort((a, b) => Number(b!.source_account_sequence) - Number(a!.source_account_sequence));
      return Response.json({ _embedded: { records } });
    }
    if (resource === 'accounts') return Response.json({ ...accounts[id], account_id: id, balances: [] },
      { headers: { 'Latest-Ledger': String(sim.latest.sequence) } });
    if (resource === 'ledgers') return Response.json({ sequence: sim.latest.sequence, closed_at: sim.latest.closedAt });
    if (resource === 'transactions') {
      const found = record(id);
      if (!found) return new Response(null, { status: 404 });
      return state.lostReply ? new Response(null, { status: 503 }) : Response.json(found);
    }
    throw new Error('unexpected ledger read');
  });
  const tick = async (seconds = 0, close = true) => {
    vi.setSystemTime(Date.now() + seconds * 1000);
    if (seconds && close) ledgers.push({ sequence: sim.latest.sequence + 1, closedAt: new Date().toISOString() });
    await new OutboxWorker().tick();
  };
  return { held, next, first, second, state, accounts, sim, posted, tick };
}

/** The signed payment runs out of time, and a second reading ten seconds later agrees. */
async function expire(tick: (seconds: number) => Promise<void>) {
  await tick(186);
  await tick(10);
}

describe('refusal before ledger inclusion', () => {
  it('backs off after four verified stale-sequence conflicts and pays the next guest once', async () => {
    const { held, next, first, second, accounts, posted, tick, sim } = await refusalQueue('stale');
    await tick();
    expect(held.confirmedAt).toBeInstanceOf(Date);
    // The account is stale again at each signing. Each tick starts a new worker.
    for (let i = 0; i < 4; i++) {
      const hash = next.txHash;
      expect(next.payload).toMatchObject({ firstFailure: { txHash: hash, lastCompetitor: held.txHash } });
      expect((next.payload as { deadRebuilds?: number }).deadRebuilds ?? 0).toBe(i);
      expect([posted.length, next.attempts, !!next.confirmedAt]).toEqual([2 + i, 0, false]);
      await tick(10);
      expect(next.txHash).not.toBe(hash);
    }
    expect(posted).toEqual([first, second, second, second, second]);
    expect([accounts[first].balance, accounts[second].balance, accounts[source.publicKey()].sequence])
      .toEqual(['40000000', '10000000', '101']);
    expect({
      failed: !!next.failedAt, attempts: next.attempts, reason: next.lastError, retryIn: next.runAfter.getTime() - Date.now(),
      cleared: next.txXdr === null && next.txHash === null && next.submittedAt === null,
    }).toEqual({ failed: false, attempts: 1, reason: 'payout_rebuild_limit', retryIn: 2000, cleared: true });
    expect(next.payload).not.toHaveProperty('deadRebuilds');
    await tick(1);
    expect(posted).toHaveLength(5);
    await tick(1);
    expect([!!next.confirmedAt, !!next.processedAt, next.failedAt, next.lastError, next.attempts])
      .toEqual([true, true, null, null, 1]);
    await tick(86_400);
    expect(posted).toHaveLength(6);
    expect(sim.transaction(next.txHash).sourceAccountSequence).toBe('102');
    expect([accounts[first].balance, accounts[second].balance, accounts[source.publicKey()].sequence])
      .toEqual(['40000000', '40000000', '102']);
    expect(db.qrEvent.update.mock.calls.map(([{ where, data }]) => [where.id, data.paidAtomic.increment]))
      .toEqual([['event-0', 30000000n], ['event-1', 30000000n]]);
    expect(db.qrCode.update.mock.calls.map(([{ data }]) => data.claimTxHash)).toEqual([held.txHash, next.txHash]);
  });

  it('a newer lease keeps the stored count and bytes at the conflict limit', async () => {
    const { next, tick } = await refusalQueue('stale');
    await tick();
    for (let i = 0; i < 3; i++) await tick(10);
    const { txXdr, txHash, payload } = next;
    expect(payload).toMatchObject({ deadRebuilds: 3, firstFailure: { txHash } });
    const update = db.outbox.updateMany.getMockImplementation()!;
    db.outbox.updateMany.mockImplementation(args => {
      if (args.data.txXdr === null) {
        next.lockedAt = new Date(Date.now() + 1);
        db.outbox.updateMany.mockImplementation(update);
      }
      return update(args);
    });
    await tick(10);
    expect([next.txXdr === txXdr, next.txHash, next.payload, next.attempts]).toEqual([true, txHash, payload, 0]);
    expect(next.lockedBy).not.toBeNull();
    await tick(61);
    expect([next.txXdr, next.txHash, next.attempts, next.lastError]).toEqual([null, null, 1, 'payout_rebuild_limit']);
  });

  it.each(['drop', 'memo', 'memo on refund'])('bounds repeated %s across restarts and pays the next guest once', async refusal => {
    const memo = refusal !== 'drop';
    const { held, next, first, second, accounts, posted, tick } = await refusalQueue(memo ? 'memo' : 'drop');
    if (refusal === 'memo on refund') {
      held.payload = { ...(held.payload as object), sponsorType: 'REFUND', claimId: 'event-0' };
    }
    const cause = memo ? 'account requires memo' : 'transport_interrupted';
    await tick();
    const identities = new Set<string>();
    for (let window = 0; window < 6 && !held.failedAt; window++) {
      const bytes = held.txXdr, hash = held.txHash;
      expect([!!bytes, !!hash, held.lastError, held.attempts, next.lastError, !!next.txXdr])
        .toEqual([true, true, cause, 0, 'payout_waiting_for_sequence', false]);
      identities.add(hash!);
      expect(identities.size).toBe(window + 1);
      await tick(180); // A close at maxTime still permits inclusion.
      expect([held.txXdr === bytes, held.txHash === hash, held.attempts, held.failedAt]).toEqual([true, true, 0, null]);
      expect([accounts[first].balance, accounts[second].balance, accounts[source.publicKey()].sequence])
        .toEqual(['10000000', '10000000', '100']);
      expect(db.qrEvent.update).not.toHaveBeenCalled();
      await tick(6); // First due two-second poll after the five-second wait.
      expect([held.txXdr === bytes, held.txHash === hash, held.lastError, held.attempts, held.failedAt, !!next.txXdr])
        .toEqual([true, true, cause, 0, null, false]); // Out of time, by one reading.
      await tick(10);
    }
    expect({
      signedWindows: identities.size, failed: !!held.failedAt, reason: held.lastError,
      next: next.lastError, nextPaid: !!next.confirmedAt, balance: accounts[second].balance,
    }).toEqual({
      signedWindows: 4, failed: true, reason: expect.stringContaining(cause),
      next: null, nextPaid: true, balance: '40000000',
    });
    expect(posted.filter(id => id === first)).toHaveLength(memo ? 0 : 8);
    expect(held.lastError).toContain('payout_rebuild_limit');
    expect([held.txXdr === null, held.txHash, held.submittedAt, held.confirmedAt, held.processedAt, held.lockedBy, held.lockedAt])
      .toEqual([true, null, null, null, null, null, null]);
    await tick(86_400);
    expect(posted.filter(id => id === second)).toHaveLength(1);
    expect([accounts[first].balance, accounts[second].balance, accounts[source.publicKey()].sequence])
      .toEqual(['10000000', '40000000', '101']);
    expect(db.qrEvent.update).toHaveBeenCalledOnce();
    expect(db.qrEvent.update.mock.calls[0][0].where.id).toBe('event-1');
    expect(db.qrCode.update).toHaveBeenCalledOnce();
    expect(db.qrCode.update.mock.calls[0][0].data.claimTxHash === next.txHash).toBe(true);
  });

  it('keeps the final signed payment without a post-bound close, even after restart', async () => {
    const { held, next, tick } = await refusalQueue('drop');
    await tick();
    for (let i = 0; i < 3; i++) await expire(tick);
    const bytes = held.txXdr, hash = held.txHash;
    await tick(186, false);
    expect([!!bytes, held.txXdr === bytes, held.txHash === hash, held.failedAt, next.lastError])
      .toEqual([true, true, true, null, 'payout_waiting_for_sequence']);
    await tick(6);
    expect([held.txXdr === bytes, held.failedAt]).toEqual([true, null]);
    await tick(10);
    expect([!!held.failedAt, !!next.confirmedAt]).toEqual([true, true]);
  });

  it('counts the replacement even when signing has to wait for another worker', async () => {
    const { held, next, tick } = await refusalQueue('drop');
    await tick();
    await tick(186);
    db.outbox.findFirst.mockResolvedValueOnce({ id: 'another-in-flight' });
    await tick(10);
    expect([held.lastError, held.txXdr === null, !!held.failedAt]).toEqual(['payout_waiting_for_sequence', true, false]);
    await tick(2);
    for (let i = 0; i < 3; i++) await expire(tick);
    expect([!!held.failedAt, !!next.confirmedAt, db.qrEvent.update.mock.calls.length]).toEqual([true, true, 1]);
  });

  it('at the last expiry a stale worker cannot clear or fail the new lease', async () => {
    const { held, next, tick } = await refusalQueue('drop');
    await tick();
    for (let i = 0; i < 3; i++) await expire(tick);
    const bytes = held.txXdr, hash = held.txHash;
    const update = db.outbox.updateMany.getMockImplementation()!;
    db.outbox.updateMany.mockImplementation(args => {
      if (args.data.txXdr === null) {
        Object.assign(held, { lockedBy: 'replacement', lockedAt: new Date() });
        db.outbox.updateMany.mockImplementation(update);
      }
      return update(args);
    });
    await expire(tick);
    expect([held.lockedBy, held.txXdr === bytes, held.txHash === hash, held.failedAt, !!next.confirmedAt])
      .toEqual(['replacement', true, true, null, false]);
    await tick(61);
    expect([!!held.failedAt, !!next.confirmedAt, db.qrEvent.update.mock.calls.length]).toEqual([true, true, 1]);
  });

  it('releases the queue by minute 16 with proof on the last poll of each in-flight window', async () => {
    const { held, next, tick } = await refusalQueue('drop');
    const start = Date.now();
    await tick();
    for (let i = 0; i < 4; i++) {
      for (let elapsed = 2; elapsed < 228; elapsed += 2) await tick(2, false);
      await tick(2);
      expect([!!held.failedAt, !!next.confirmedAt, next.lastError]).toEqual([false, false, 'payout_waiting_for_sequence']);
      await tick(12); // The second reading.
    }
    expect([held.failedAt?.getTime(), next.confirmedAt?.getTime()]).toEqual([start + 960_000, start + 960_000]);
  });

  it('lets the next guest go first when a payment is first found out of time at minute four, and then replaces it once', async () => {
    const { held, next, first, second, accounts, state, tick } = await refusalQueue('drop');
    await tick();
    const hash = held.txHash;
    for (let elapsed = 2; elapsed < 240; elapsed += 2) await tick(2, false);
    await tick(2);
    expect([held.txHash === hash, held.failedAt, !!next.confirmedAt]).toEqual([true, null, true]);
    state.drop = false;
    await tick(10); // The next guest has the number now, which says the same as the first reading.
    expect([!!held.confirmedAt, held.txHash !== hash, accounts[first].balance, accounts[second].balance, accounts[source.publicKey()].sequence])
      .toEqual([true, true, '40000000', '40000000', '102']);
    expect(db.qrEvent.update).toHaveBeenCalledTimes(2);
  });

  it('with no new close, the next guest can be paid at four minutes while the original bytes stay intact', async () => {
    const { held, next, tick, accounts, first, second } = await refusalQueue('drop');
    await tick();
    const bytes = held.txXdr, hash = held.txHash;
    await tick(239, false);
    expect(next.lastError).toBe('payout_waiting_for_sequence');
    await tick(1, false);
    expect([!!next.confirmedAt, accounts[first].balance, accounts[second].balance]).toEqual([true, '10000000', '40000000']);
    expect([!!bytes, held.txXdr === bytes, held.txHash === hash, held.attempts, held.failedAt])
      .toEqual([true, true, true, 0, null]);
  });

  it('a memo refusal on resend cannot discard a previous send that can still land', async () => {
    const { held, first, accounts, posted, sim, state, tick } = await refusalQueue('drop');
    await tick();
    const bytes = held.txXdr!, hash = held.txHash;
    state.memo = true;
    await tick(6);
    expect([held.txXdr === bytes, held.txHash === hash, held.failedAt, held.lastError])
      .toEqual([true, true, null, 'account requires memo']);
    // The first POST actually reached the network. Its copy is included after the SDK refused a resend.
    expect(sim.submit(bytes).record.successful).toBe(true);
    await tick(6);
    await tick(186);
    expect([posted.filter(id => id === first).length, !!held.confirmedAt, held.txHash === hash, accounts[first].balance])
      .toEqual([1, true, true, '40000000']);
    expect(db.qrEvent.update.mock.calls.filter(([{ where }]) => where.id === 'event-0')).toHaveLength(1);
  });

  it('two manual retries after exhaustion and a lost answer credit each guest exactly once', async () => {
    const { held, next, first, second, accounts, sim, state, tick } = await refusalQueue('drop');
    const app = express().use('/api/outbox', (await import('../routes/outbox.js')).default);
    db.project.findUnique.mockResolvedValue({ ownerWallet: 'owner' });
    db.outbox.findUnique.mockImplementation(({ where }) => where.id === held.id ? { ...held } : null);
    const retry = () => request(app).post('/api/outbox/' + held.id + '/retry').send({});
    const status = async () => {
      db.outbox.findMany.mockResolvedValueOnce([{ ...held }]);
      const view = await request(app).get('/api/outbox/projects/project-0/payouts').expect(200);
      return view.body.payouts[0].status;
    };
    await tick();
    for (let i = 0; i < 3; i++) await expire(tick);
    const last = held.txXdr!;
    await expire(tick);
    expect(await status()).toBe('failed');
    expect(sim.submit(last).code).toBe('tx_too_late');
    await request(app).post('/api/outbox/typo/retry').send({ id: held.id }).expect(404);
    expect(await status()).toBe('failed');
    const results = await Promise.all([retry(), retry()]);
    expect(results.map(r => [r.status, r.body.outcome]).sort()).toEqual([[200, 'requeued'], [400, 'already_retrying']]);
    expect(await status()).toBe('queued');
    // The first fresh send is also dropped. It was the fifth payment of this gift, and the app signs no more by itself.
    await tick();
    expect(await status()).toBe('submitted');
    await expire(tick);
    expect([await status(), held.lastError, held.txHash]).toEqual(['failed', 'payout_payment_limit', null]);
    // Each press allows one more.
    expect((await retry()).body.outcome).toBe('requeued');
    await tick();
    expect(await status()).toBe('submitted');
    await expire(tick);
    expect([await status(), held.lastError]).toEqual(['failed', 'payout_payment_limit']);
    expect((await retry()).body.outcome).toBe('requeued');
    state.drop = false;
    state.lostReply = true;
    await tick();
    const hash = held.txHash;
    expect([await status(), held.lastError, accounts[first].balance, (await retry()).body.outcome])
      .toEqual(['submitted', 'horizon_unavailable', '40000000', 'already_retrying']);
    state.lostReply = false;
    await tick(6);
    expect([await status(), (await retry()).body.outcome]).toEqual(['submitted', 'already_retrying']);
    await tick(10);
    expect([await status(), (await retry()).body.outcome]).toEqual(['confirmed', 'already_paid']);
    await tick(86_400);
    expect([held.txHash === hash, !!next.confirmedAt, accounts[first].balance, accounts[second].balance,
      accounts[source.publicKey()].sequence, accounts[source.publicKey()].balance])
      .toEqual([true, true, '40000000', '40000000', '102', '39999800']);
    expect(db.qrEvent.update.mock.calls.map(([{ where, data }]) => [where.id, data.paidAtomic.increment]))
      .toEqual([['event-1', 30000000n], ['event-0', 30000000n]]);
    expect(db.qrCode.update.mock.calls.map(([{ where }]) => where.id)).toEqual(['ticket-1', 'ticket-0']);
  });
});

describe('payout queue with an uncertain submission', () => {
  it('settles a due signed payout ahead of a full batch waiting for its sequence, across projects', async () => {
    const rows = queue(21);
    const { state, sends } = ledger(rows);
    const worker = new OutboxWorker();
    await worker.tick();
    expect(rows[0].lastError).toBe('transport_interrupted');
    expect(rows[0].runAfter.getTime()).toBe(Date.now() + 5000);
    vi.setSystemTime(Date.now() + 4999);
    await worker.tick();
    expect(sends.length).toBe(1);
    expect(rows.slice(1).every((row) => row.lastError === 'payout_waiting_for_sequence')).toBe(true);

    state.lookup = 'confirmed';
    state.sequence++;
    vi.setSystemTime(Date.now() + 1);
    await worker.tick();
    expect(sends.length).toBe(1); // The others wait for the second look too.
    await lookAgain(state, rows[0]);
    expect(rows[0].confirmedAt).toBeInstanceOf(Date);
    expect(rows.filter((row) => row.processedAt).length).toBe(20);
    await worker.tick();
    expect(rows.every((row) => row.confirmedAt && row.processedAt && !row.attempts && !row.failedAt)).toBe(true);
    expect(sends.map((send) => send.sequence)).toEqual(rows.map((_, i) => 101 + i));
    expect(sends.every((send) => send.stored)).toBe(true);
    expect(db.qrEvent.update.mock.calls.map(([{ where, data }]) => [where.id, data.paidAtomic.increment]))
      .toEqual(rows.map((_, i) => ['event-' + (i % 2), 30000000n]));
    expect(db.qrCode.update.mock.calls.length).toBe(rows.length);
  });

  it('retains the original bytes through 429 and timeout, then retries the same transaction once', async () => {
    const rows = queue(2);
    const { state, sends } = ledger(rows);
    const worker = new OutboxWorker();
    await worker.tick();
    const original = rows[0].txXdr;
    for (const lookup of ['429', 'timeout']) {
      state.lookup = lookup;
      vi.setSystemTime(Date.now() + 5000);
      await worker.tick();
      expect(rows[0].lastError).toBe('horizon_unavailable');
      expect(rows[0].txXdr === original && !!original).toBe(true);
      expect(rows.every((row) => !row.attempts && !row.confirmedAt)).toBe(true);
      expect(sends.length).toBe(1);
    }

    state.lookup = 'pending';
    vi.setSystemTime(Date.now() + 5000);
    await worker.tick();
    expect(sends.map((send) => send.sequence)).toEqual([101, 101, 102]);
    expect(rows[0].txXdr === original && sends.every((send) => send.stored)).toBe(true);
    expect(db.qrEvent.update.mock.calls.length).toBe(2);
  });

  it('recovers a stale lock after restart and records a landed payout without resending it', async () => {
    const rows = queue(1);
    const { state, sends } = ledger(rows);
    const previous = new OutboxWorker();
    await previous.tick();
    rows[0].lockedBy = previous.id;
    rows[0].lockedAt = new Date();
    state.lookup = 'confirmed';

    const restarted = new OutboxWorker();
    vi.setSystemTime(Date.now() + 60_000);
    await restarted.tick();
    expect(rows[0].lockedBy).toBe(previous.id);
    expect(rows[0].confirmedAt).toBeNull();
    vi.setSystemTime(Date.now() + 1);
    await restarted.tick();
    await lookAgain(state, rows[0]);
    expect(rows[0].confirmedAt).toBeInstanceOf(Date);
    expect(rows[0].lockedBy).toBeNull();
    expect(sends.length).toBe(1);
    expect(db.qrEvent.update.mock.calls.length).toBe(1);
  });
});

describe('equal gifts with two workers sharing one account', () => {
  it.each(['concurrent', 'late store', 'lost submission response'])('pays both exactly once (%s)', async timing => {
    const lost = timing === 'lost submission response';
    const view = { height: 10 };
    const rows = queue(2);
    const destination = Keypair.random().publicKey();
    for (const row of rows) {
      row.payload = {
        sponsorType: 'GIFT', amount: '3', amountAtomic: '30000000', assetCode: 'XLM', recipient: destination,
        projectId: 'project-' + row.id, eventId: 'event-' + row.id, claimId: 'pass-' + row.id,
      };
    }
    // A second gift becomes due just after worker A leases the first one.
    rows[1].runAfter = new Date(Date.now() + 1000);
    const first = new OutboxWorker(), second = new OutboxWorker();
    const reads: number[] = [], sends: number[] = [];
    const credits = new Map<string, { destination: string; amount: string }>();
    let firstReading!: () => void, bothReading!: () => void;
    const one = new Promise<void>(resolve => { firstReading = resolve; });
    const both = new Promise<void>(resolve => { bothReading = resolve; });
    vi.stubGlobal('fetch', async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/accounts/' + source.publicKey()) {
        const sequence = 100 + credits.size;
        const call = reads.push(sequence);
        if (call === 1) {
          firstReading();
          await both;
        } else if (call === 2) {
          bothReading();
          if (timing === 'late store') await finished;
        }
        return Response.json({ account_id: source.publicKey(), sequence: String(sequence) }, { headers: { 'Latest-Ledger': String(view.height) } });
      }
      if (path === '/accounts/' + destination) return Response.json({ balances: [] });
      if (path === '/fee_stats') return Response.json({});
      if (path.endsWith('/transactions')) {
        const records = [...credits.keys()].map((hash, i) => ({ ...evidence(hash, String(101 + i)), ledger: 10, result_xdr: PAID }));
        return Response.json({ _embedded: { records: records.reverse() } });
      }
      if (path.startsWith('/transactions/') && credits.has(path.split('/')[2])) {
        return Response.json({ ...evidence(path.split('/')[2]), ledger: 10, result_xdr: PAID });
      }
      throw new Error('unexpected ledger read');
    });
    vi.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementation(async tx => {
      if (!('sequence' in tx)) throw new Error('unexpected fee bump');
      const op = tx.operations[0];
      if (op.type !== 'payment') throw new Error('unexpected operation');
      sends.push(Number(tx.sequence));
      const hash = tx.hash().toString('hex');
      if (credits.has(hash) || Number(tx.sequence) !== 101 + credits.size) throw new Error('tx_bad_seq');
      credits.set(hash, { destination: op.destination, amount: op.amount });
      if (timing === 'lost submission response' && credits.size === 1) throw new Error('response lost');
      return evidence(hash, tx.sequence) as unknown as Horizon.HorizonApi.SubmitTransactionResponse;
    });

    const finished = first.tick();
    await one;
    rows[1].runAfter = new Date();
    await Promise.all([finished, second.tick()]);
    expect(reads).toEqual(lost ? [100, 100, 101] : [100, 100]);
    const confirmed = () => rows.filter(r => r.confirmedAt).length;
    const paid = () => db.qrEvent.update.mock.calls.reduce((sum, [{ data }]) => sum + data.paidAtomic.increment, 0n);
    const hashes = () => new Set(rows.map(r => r.txHash).filter(Boolean)).size;
    expect({ confirmed: confirmed(), distinct: hashes(), credits: credits.size, paid: paid(), submissions: sends.length })
      .toEqual({ confirmed: lost ? 0 : 1, distinct: 1, credits: 1, paid: lost ? 0n : 30_000_000n, submissions: 1 });
    const waiting = rows.find(r => !r.txXdr)!;
    expect([waiting.attempts, waiting.lockedBy, waiting.processedAt, waiting.failedAt, Boolean(waiting.txXdr),
      Boolean(waiting.txHash), waiting.lastError]).toEqual([0, null, null, null, false, false, 'payout_waiting_for_sequence']);

    // Any worker can now rebuild from the advanced sequence, without using up a retry.
    if (lost) await lookAgain(view, rows.find(r => r.txXdr)!);
    else await new OutboxWorker().tick();
    expect(reads).toEqual(lost ? [100, 100, 101, 101, 101] : [100, 100, 101]);
    expect(sends).toEqual([101, 102]);
    expect([confirmed(), hashes(), credits.size, paid()]).toEqual([2, 2, 2, 60_000_000n]);
    expect(rows.every(row => row.processedAt && !row.attempts && !row.failedAt && credits.has(row.txHash!))).toBe(true);
    expect([...credits.values()].every(c => c.destination === destination && Number(c.amount) === 3)).toBe(true);
    for (const row of rows) {
      expect(db.claimPass.update.mock.calls.some(([{ where, data }]) =>
        where.id === 'pass-' + row.id && data.claimTxHash === row.txHash)).toBe(true);
      expect(db.qrEvent.update.mock.calls.filter(([{ where }]) => where.id === 'event-' + row.id)).toHaveLength(1);
    }
  });
});

describe('R3 legacy payout completion', () => {
  it('repairs unlocked and abandoned confirmations once without touching a live lease or another job type', async () => {
    const rows = queue(5);
    const { sends } = ledger(rows);
    const [unlocked, stale, live, finished, other] = rows;
    const stamp = new Date(Date.now() - 80_000);
    for (const [i, row] of rows.entries()) {
      const destination = (row.payload as { recipient: string }).recipient;
      const tx = new TransactionBuilder(new Account(source.publicKey(), String(100 + i)), {
        fee: '100', networkPassphrase: Networks.TESTNET,
      }).addOperation(Operation.payment({ destination, asset: Asset.native(), amount: '3' })).setTimeout(180).build();
      row.txHash = tx.hash().toString('hex');
      row.confirmedAt = stamp;
    }
    Object.assign(stale, { lockedBy: 'old', lockedAt: stamp, failedAt: stamp, lastError: 'interrupted' });
    Object.assign(live, { lockedBy: 'live', lockedAt: new Date(Date.now() - 60_000) });
    finished.processedAt = stamp;
    other.type = 'EMAIL_SEND';
    await new OutboxWorker().tick();
    for (const row of [unlocked, stale]) {
      expect([row.confirmedAt, row.processedAt, row.lockedBy, row.lockedAt, row.failedAt, row.lastError])
        .toEqual([stamp, new Date(), null, null, null, null]);
    }
    expect([live.processedAt, live.lockedBy, finished.processedAt, other.processedAt]).toEqual([null, 'live', stamp, null]);
    const first = unlocked.processedAt;
    vi.setSystemTime(Date.now() + 1);
    await Promise.all([new OutboxWorker().tick(), new OutboxWorker().tick()]);
    expect([unlocked.processedAt, stale.processedAt, live.processedAt, live.lockedBy, live.lockedAt])
      .toEqual([first, first, new Date(), null, null]);
    expect(sends).toHaveLength(0);
    expect(db.qrEvent.update).not.toHaveBeenCalled();
    expect(db.qrCode.update).not.toHaveBeenCalled();
    expect(db.claimPass.update).not.toHaveBeenCalled();
    expect(db.outbox.findFirst).not.toHaveBeenCalled();
  });

  it('leaves damaged confirmations without a hash and their failure evidence for investigation', async () => {
    const rows = queue(4);
    const { sends } = ledger(rows);
    const stamp = new Date(Date.now() - 80_000);
    for (const row of rows) Object.assign(row, { confirmedAt: stamp, failedAt: stamp, lastError: 'interrupted' });
    Object.assign(rows[1], { lockedAt: stamp, lockedBy: 'old' });
    rows[2].txHash = '';
    Object.assign(rows[3], { failedAt: null, lastError: null });
    const original = rows.map(row => ({ ...row }));
    await new OutboxWorker().tick();
    vi.setSystemTime(Date.now() + 86_400_000);
    await new OutboxWorker().tick();
    expect(rows).toEqual(original);
    expect(sends).toHaveLength(0);
    expect(db.qrEvent.update).not.toHaveBeenCalled();
    expect(db.qrCode.update).not.toHaveBeenCalled();
    expect(db.claimPass.update).not.toHaveBeenCalled();
  });
});

describe('R2 worker recovery', () => {
  it('records an externally sponsored payout after a lost response and restart without resending', async () => {
    const rows = queue(1);
    const { sends } = ledger(rows);
    await new OutboxWorker().tick();
    const [job] = rows;
    const original = job.txXdr;
    const inner = new Transaction(original!, Networks.TESTNET);
    const hash = inner.hash().toString('hex');
    const sponsor = Keypair.random();
    const bump = TransactionBuilder.buildFeeBumpTransaction(sponsor, '200', inner, inner.networkPassphrase);
    bump.sign(sponsor);
    const view = { height: 10 };
    vi.stubGlobal('fetch', async (url: string) => {
      const path = new URL(url).pathname;
      if (path === '/accounts/' + source.publicKey()) {
        return Response.json({ account_id: source.publicKey(), sequence: '101' }, { headers: { 'Latest-Ledger': String(view.height) } });
      }
      const record = {
        ledger: 10, result_xdr: sponsoredResult(hash),
        id: hash, hash, successful: true, source_account: inner.source, source_account_sequence: inner.sequence,
        inner_transaction: { hash }, fee_bump_transaction: { hash: bump.hash().toString('hex') },
        fee_account: sponsor.publicKey(), envelope_xdr: bump.toXDR(),
      };
      if (path.endsWith('/transactions')) return Response.json({ _embedded: { records: [{ ...record, id: record.fee_bump_transaction.hash, hash: record.fee_bump_transaction.hash }] } });
      if (path !== '/transactions/' + hash) throw new Error('unexpected read');
      return Response.json(record);
    });
    vi.setSystemTime(job.runAfter);
    await new OutboxWorker().tick();
    await lookAgain(view, job);
    await new OutboxWorker().tick();
    expect([job.txXdr === original, job.txHash === hash, !!job.confirmedAt, !!job.processedAt, sends.length])
      .toEqual([true, true, true, true, 1]);
    expect(db.qrEvent.update).toHaveBeenCalledTimes(1);
    expect(db.qrEvent.update.mock.calls[0][0].data.paidAtomic.increment).toBe(30_000_000n);
    expect(db.qrCode.update).toHaveBeenCalledTimes(1);
    expect(db.qrCode.update.mock.calls[0][0].data.claimTxHash === hash).toBe(true);
  });

  it.each(['identity mismatch', 'unreadable lookup'])('limits the effect on another project after %s', async problem => {
    vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
    const rows = queue(2);
    const { state, sends } = ledger(rows);
    state.lookup = 'incomplete';
    const worker = new OutboxWorker();
    await worker.tick();
    const [held, next] = rows;
    const original = held.txXdr;
    state.sequence = 101; // The payment landed, but the worker still cannot prove it.
    if (problem === 'identity mismatch') held.txHash = 'e'.repeat(64);
    const retainedHash = held.txHash;
    vi.setSystemTime(held.submittedAt!.getTime() + 239_999);
    await worker.tick();
    expect([sends.length, next.lastError, next.attempts]).toEqual([1, 'payout_waiting_for_sequence', 0]);
    expect([held.attempts, held.runAfter.getTime() - Date.now()]).toEqual([0, 5000]);
    vi.setSystemTime(Date.now() + 1);
    await worker.tick();
    expect(sends.map(send => send.sequence)).toEqual([101, 102]);
    expect(next.confirmedAt).toBeInstanceOf(Date);

    for (let i = 0; i < 5; i++) {
      vi.setSystemTime(held.runAfter);
      await worker.tick();
    }
    const { serializePayout } = await import('../lib/payout-reconcile.js');
    const status = () => serializePayout(held, Networks.TESTNET).status;
    expect([held.txXdr === original, !!original, !!held.processedAt, sends.length]).toEqual([true, true, false, 2]);
    const reason = problem === 'identity mismatch' ? 'payout_identity_unresolved' : 'horizon_unavailable';
    expect([held.lastError, held.attempts, !!held.failedAt, status(), held.txHash === retainedHash])
      .toEqual([reason, 5, true, 'failed', true]);
    const reads = db.qrEvent.update.mock.calls.length;
    state.lookup = 'confirmed';
    vi.setSystemTime(Date.now() + 86_400_000);
    await new OutboxWorker().tick();
    expect([status(), sends.length, db.qrEvent.update.mock.calls.length]).toEqual(['failed', 2, reads]);
  });

  it('R3 counts a hash with no bytes immediately and preserves it through the final attempt', async () => {
    const rows = queue(1);
    const { sends } = ledger(rows);
    const [job] = rows;
    const hash = 'd'.repeat(64);
    job.txHash = hash;
    for (let i = 1; i <= 5; i++) {
      await new OutboxWorker().tick();
      expect([job.attempts, job.lastError, job.txHash === hash, job.txXdr === null, !!job.failedAt])
        .toEqual([i, 'payout_identity_unresolved', true, true, i === 5]);
      vi.setSystemTime(job.runAfter);
    }
    expect(sends).toHaveLength(0);
    expect(db.qrEvent.update).not.toHaveBeenCalled();
  });

  it('R3 three batches of old identity mismatches cannot monopolize every poll', async () => {
    const rows = queue(61);
    const damaged = rows.slice(0, 60);
    damaged.forEach((job, i) => {
      job.txHash = i.toString(16).padStart(64, '0');
      job.submittedAt = new Date(Date.now() - 300_000);
    });
    const { sends } = ledger(rows);
    const worker = new OutboxWorker();
    for (let poll = 0; poll < 30; poll++) {
      await worker.tick();
      vi.setSystemTime(Date.now() + 2000);
    }
    expect(rows[60].confirmedAt).toBeInstanceOf(Date);
    expect(damaged.every((job, i) => job.attempts === 5 && job.failedAt && job.txHash === i.toString(16).padStart(64, '0'))).toBe(true);
    expect(sends.map(send => send.sequence)).toEqual([101, 101]);
    expect(db.qrEvent.update).toHaveBeenCalledOnce();
  });

  it('R3 uses the signed bound through grace and counts one millisecond later even with a stale submission time', async () => {
    const rows = queue(1);
    const { sends, state } = ledger(rows);
    await new OutboxWorker().tick();
    const [job] = rows;
    const hash = job.txHash, bytes = job.txXdr!;
    const grace = (Number(new Transaction(bytes, Networks.TESTNET).timeBounds!.maxTime) + 60) * 1000;
    job.submittedAt = new Date(0);
    job.txHash = null;
    vi.setSystemTime(grace);
    await new OutboxWorker().tick();
    expect([job.attempts, job.runAfter.getTime()]).toEqual([0, grace + 5000]);
    job.runAfter = new Date(grace + 1);
    vi.setSystemTime(job.runAfter);
    await new OutboxWorker().tick();
    expect([job.attempts, job.runAfter.getTime(), job.txHash, job.txXdr === bytes]).toEqual([1, grace + 2001, null, true]);
    job.txHash = hash; // A verified operator repair before the final attempt.
    state.lookup = 'confirmed';
    vi.setSystemTime(job.runAfter);
    await new OutboxWorker().tick();
    await lookAgain(state, job);
    expect([!!job.confirmedAt, sends.length, db.qrEvent.update.mock.calls.length]).toEqual([true, 1, 1]);
  });

  it.each(['incomplete', 'wrong'])('lost submission response with incomplete transaction evidence retains signed payout (%s)', async lookup => {
    const rows = queue(1);
    const { state, sends } = ledger(rows);
    state.lookup = lookup;
    await new OutboxWorker().tick();
    const original = rows[0].txXdr;
    expect(!!original && !!rows[0].txHash).toBe(true);
    expect([rows[0].confirmedAt, rows[0].processedAt, rows[0].attempts]).toEqual([null, null, 0]);
    vi.setSystemTime(Date.now() + 5000);
    await new OutboxWorker().tick();
    expect(sends.length).toBe(1);
    state.lookup = 'confirmed';
    vi.setSystemTime(Date.now() + 5000);
    await new OutboxWorker().tick();
    await lookAgain(state, rows[0]);
    expect(rows[0].txXdr === original && !!rows[0].confirmedAt).toBe(true);
    expect([sends.length, db.qrEvent.update.mock.calls.length]).toEqual([1, 1]);
  });

  it('does not confirm a successful HTTP submission with no transaction evidence', async () => {
    const rows = queue(1);
    const { state, sends } = ledger(rows);
    await new OutboxWorker().tick();
    state.badSubmit = true;
    vi.setSystemTime(Date.now() + 5000);
    await new OutboxWorker().tick();
    expect([sends.length, !!rows[0].txXdr, !!rows[0].confirmedAt]).toEqual([2, true, false]);
  });

  it('does not resend when stored hash and bytes disagree', async () => {
    const rows = queue(1);
    const { sends } = ledger(rows);
    await new OutboxWorker().tick();
    rows[0].txHash = 'e'.repeat(64);
    vi.setSystemTime(Date.now() + 5000);
    await new OutboxWorker().tick();
    expect([sends.length, !!rows[0].confirmedAt]).toEqual([1, false]);
  });

  it.each([0, 4])('expired worker cannot change a payout confirmed by the next lease (prior attempts %i)', async attempts => {
    const rows = queue(1);
    const { state, sends } = ledger(rows);
    rows[0].attempts = attempts;
    const original = db.outbox.findFirst.getMockImplementation()!;
    let resume!: () => void, pause!: () => void;
    const paused = new Promise<void>(resolve => { pause = resolve; });
    const wait = new Promise<void>(resolve => { resume = resolve; });
    db.outbox.findFirst.mockImplementationOnce(async args => { pause(); await wait; return original(args); });
    const slow = new OutboxWorker().tick();
    await paused;
    vi.setSystemTime(Date.now() + 60_001);
    state.lookup = 'confirmed';
    await new OutboxWorker().tick();
    await lookAgain(state, rows[0]);
    const winner = { ...rows[0] };
    resume();
    await slow;
    expect(!!winner.confirmedAt && !!winner.processedAt && !winner.failedAt).toBe(true);
    expect([sends.length, db.qrEvent.update.mock.calls.length, rows[0].failedAt, rows[0].attempts])
      .toEqual([1, 1, null, attempts]);
    expect(JSON.stringify(rows[0]) === JSON.stringify(winner)).toBe(true);
  });

  it('late wait and completion cannot release a replacement lease or rewrite confirmed state', async () => {
    const rows = queue(1);
    const stale = new OutboxWorker();
    const original = { ...rows[0], lockedBy: stale.id, lockedAt: new Date() };
    const worker = stale as unknown as { processJob(job: Outbox): Promise<void>; handleJobError(job: Outbox, e: unknown): Promise<void> };
    const { PayoutWaitError } = await import('../lib/payout-reconcile.js');
    rows[0].lockedBy = 'replacement';
    await worker.handleJobError(original, new PayoutWaitError('waiting', 5000));
    expect(rows[0].lockedBy).toBe('replacement');
    const stamp = new Date(Date.now() - 500);
    Object.assign(rows[0], { confirmedAt: stamp, processedAt: stamp, lockedBy: null });
    await worker.processJob({ ...original, confirmedAt: stamp });
    expect(rows[0].processedAt).toEqual(stamp);
  });
});

it.each(['confirmed', 'failed', 'dead'])('R3 a stale %s outcome cannot clear bytes or change paid totals after losing its lease', async outcome => {
  const rows = queue(1);
  const { state, sends } = ledger(rows);
  await new OutboxWorker().tick();
  if (outcome === 'failed') {
    let height = 500;
    vi.stubGlobal('fetch', async (url: string) => {
      const path = new URL(url).pathname;
      const record = { ...evidence(rows[0].txHash!), successful: false, ledger: 500, result_xdr: 'AAAAAAAAAGT/////AAAAAQAAAAAAAAAB/////gAAAAA=' };
      if (path.endsWith('/transactions')) return Response.json({ _embedded: { records: [record] } });
      return path.startsWith('/accounts/')
        ? Response.json({ account_id: source.publicKey(), sequence: '101' }, { headers: { 'Latest-Ledger': String(height) } })
        : Response.json(record);
    });
    vi.setSystemTime(Date.now() + 6_000);
    await new OutboxWorker().tick();
    expect(rows[0].payload).toHaveProperty('firstFailure');
    height++;
    vi.setSystemTime(Date.now() + 10_000);
  }
  if (outcome === 'confirmed') {
    state.lookup = 'confirmed';
    vi.setSystemTime(Date.now() + 6_000);
    await new OutboxWorker().tick();
    expect(rows[0].payload).toHaveProperty('firstFailure');
    state.height++;
    vi.setSystemTime(Date.now() + 10_000);
  }
  if (outcome === 'dead') { // Unused, with a post-bound closed ledger, and read a second time below.
    vi.setSystemTime(Date.now() + 300_000);
    const early = new OutboxWorker(), late = { ...rows[0], lockedBy: early.id, lockedAt: new Date() };
    Object.assign(rows[0], { lockedBy: 'replacement', lockedAt: new Date() });
    await (early as unknown as { processJob(job: Outbox): Promise<void> }).processJob(late);
    expect(rows[0].payload).not.toHaveProperty('firstFailure'); // Without the lease not even the first reading is kept.
    expect(rows[0].lockedBy).toBe('replacement');
    Object.assign(rows[0], { lockedBy: null, lockedAt: null });
    await new OutboxWorker().tick();
    expect(rows[0].payload).toHaveProperty('firstFailure');
    state.height++;
    vi.setSystemTime(Date.now() + 10_000);
  }
  const worker = new OutboxWorker();
  const stale = { ...rows[0], lockedBy: worker.id, lockedAt: new Date() };
  Object.assign(rows[0], { lockedBy: 'replacement', lockedAt: new Date() });
  await (worker as unknown as { processJob(job: Outbox): Promise<void> }).processJob(stale);
  const write = db.outbox.updateMany.mock.calls.find(([{ data }]) =>
    outcome === 'confirmed' ? data.confirmedAt : data.txXdr === null);
  expect(write?.[0].where).toEqual({
    id: stale.id, txHash: stale.txHash, lockedBy: worker.id, confirmedAt: null,
    ...(outcome === 'dead' && { lockedAt: stale.lockedAt }),
  });
  expect([!!stale.txXdr, !!stale.txHash, rows[0].txXdr === stale.txXdr, rows[0].txHash === stale.txHash])
    .toEqual([true, true, true, true]);
  expect([rows[0].lockedBy, !!rows[0].confirmedAt, sends.length, db.qrEvent.update.mock.calls.length])
    .toEqual(['replacement', false, 1, 0]);
});

it('R3 a late error from the same worker ID cannot release a newer lease timestamp', async () => {
  const [row] = queue(1);
  const worker = new OutboxWorker();
  row.lockedBy = worker.id;
  row.lockedAt = new Date();
  const stale = { ...row, lockedAt: new Date(Date.now() - 61_000) };
  await (worker as unknown as { handleJobError(job: Outbox, e: Error): Promise<void> }).handleJobError(stale, new Error('late'));
  expect([row.lockedBy, row.lockedAt, row.attempts, row.lastError]).toEqual([worker.id, new Date(), 0, null]);
});

it.each(['incomplete lookup', 'sponsor summary', 'missing middle row'])(
  'R3 a real in-memory simulation credit survives a lost answer, %s and restart exactly once', async fault => {
  // @ts-expect-error The rig publishes this JavaScript simulator without declarations.
  const { SimLedger } = await import('../../../scripts/rig/sim-horizon.mjs');
  const rows = queue(1);
  const recipient = (rows[0].payload as { recipient: string }).recipient;
  const accounts = {
    [source.publicKey()]: { sequence: '100', balance: '100000000' },
    [recipient]: { sequence: '5', balance: '10000000' },
  };
  const sim = new SimLedger({ accounts, networkPassphrase: Networks.TESTNET, transactions: {}, ledgers: [{ sequence: 1 }] }, () => {});
  let reads = 0;
  let complete = false;
  const view = { height: 2 };
  let signed = '', hash = '', outer = '', wrapper = '';
  const submit = vi.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementation(async tx => {
    if (!(tx instanceof Transaction)) throw new Error('expected a signed inner payment');
    // SimLedger applies only ordinary payments. Model the sponsor's wrapping and Horizon evidence here.
    let payment = tx;
    if (!signed) {
      signed = tx.toXDR();
      hash = tx.hash().toString('hex');
      if (fault !== 'incomplete lookup') {
        const sponsor = Keypair.random();
        const bump = TransactionBuilder.buildFeeBumpTransaction(sponsor, '200', tx, tx.networkPassphrase);
        bump.sign(sponsor);
        outer = bump.hash().toString('hex');
        wrapper = bump.toXDR();
        payment = bump.innerTransaction;
      }
    }
    const outcome = sim.submit(payment.toXDR());
    if (outcome.kind !== 'included' || !outcome.record.successful) throw new Error('simulated transfer refused');
    throw new Error('lost response');
  });
  vi.stubGlobal('fetch', async (url: string) => {
    const [, resource, id, collection] = new URL(url).pathname.split('/');
    if (resource === 'fee_stats') return Response.json({});
    if (collection === 'transactions') {
      if (complete && fault === 'incomplete lookup') {
        const r = sim.transaction(hash);
        return Response.json({ _embedded: { records: [{
          ...evidence(hash, r.sourceAccountSequence), ledger: 2, result_xdr: r.resultXdr, envelope_xdr: r.envelopeXdr,
        }] } });
      }
      const summary = { ...evidence(outer), id: outer };
      const records = fault === 'sponsor summary' ? [summary] : [evidence('a'.repeat(64), '102'), evidence('b'.repeat(64), '100')];
      if (complete) return Response.json({ _embedded: { records: [{
        ...summary, inner_transaction: { hash }, fee_bump_transaction: { hash: outer }, envelope_xdr: wrapper,
        ledger: 2, result_xdr: sponsoredResult(hash),
      }] } });
      return Response.json({ _embedded: { records } });
    }
    if (resource === 'accounts') return Response.json({ ...accounts[id], account_id: id, balances: [] },
      { headers: { 'Latest-Ledger': String(view.height) } });
    if (resource !== 'transactions') throw new Error('unexpected read');
    const r = sim.transaction(id);
    reads++;
    if (fault !== 'incomplete lookup') return new Response(null, { status: 404 });
    return Response.json({
      id: r.hash, hash: r.hash, source_account: r.sourceAccount, source_account_sequence: r.sourceAccountSequence,
      envelope_xdr: r.envelopeXdr, result_xdr: r.resultXdr, ledger: 2,
      successful: reads === 1 ? undefined : reads === 2 ? false : r.successful,
    });
  });
  await new OutboxWorker().tick();
  const original = rows[0].txXdr;
  expect([!!original, original === signed, rows[0].txHash === hash, !!rows[0].confirmedAt, accounts[recipient].balance])
    .toEqual([true, true, true, false, '40000000']);
  vi.setSystemTime(Date.now() + 5000);
  await new OutboxWorker().tick();
  expect([!!rows[0].confirmedAt, rows[0].txXdr === original, rows[0].txHash === hash, db.qrEvent.update.mock.calls.length])
    .toEqual([false, true, true, 0]);
  complete = true;
  vi.setSystemTime(Date.now() + 5000);
  await new OutboxWorker().tick();
  await lookAgain(view, rows[0]);
  await new OutboxWorker().tick();
  expect([!!rows[0].confirmedAt, rows[0].txXdr === original, db.qrEvent.update.mock.calls.length]).toEqual([true, true, 1]);
  expect(submit.mock.calls.length).toBe(fault === 'incomplete lookup' ? 1 : 2);
  expect(submit.mock.calls.every(([tx]) => tx.toXDR() === signed)).toBe(true);
  expect(rows[0].txHash === hash).toBe(true);
  expect([accounts[recipient].balance, accounts[source.publicKey()].balance, accounts[source.publicKey()].sequence])
    .toEqual(['40000000', '69999900', '101']);
  expect(db.qrEvent.update.mock.calls[0][0].data.paidAtomic.increment).toBe(30000000n);
  expect(db.qrCode.update).toHaveBeenCalledOnce();
  expect(db.qrCode.update.mock.calls[0][0].data.claimTxHash === hash).toBe(true);
});

describe('second reading before replacing a signed payout', () => {
  // Transaction results without an operation, as XDR: the fee, the code, and what a code brings along.
  const resultBytes = (fee: number, code: number, inner = Buffer.alloc(0)) => {
    const head = Buffer.alloc(12);
    head.writeBigInt64BE(BigInt(fee));
    head.writeInt32BE(code, 8);
    return Buffer.concat([head, inner, Buffer.alloc(4)]);
  };
  const badAuth = resultBytes(100, -6).toString('base64');
  // -18 (a frozen key) is newer than this version of the library, which cannot read it: so it is no answer.
  const unknownCode = resultBytes(100, -18).toString('base64');
  const underfunded = 'AAAAAAAAAGT/////AAAAAQAAAAAAAAAB/////gAAAAA=';
  const underMinimum = 'AAAAAAAAAGT/////AAAAAQAAAAAAAAAN////9AAAAAA=';
  const paid = 'AAAAAAAAAGQAAAAAAAAAAQAAAAAAAAABAAAAAAAAAAA=';

  function trial(kind = 'XLM', count = 1) {
    const start = Date.now();
    const rows = queue(count);
    const [job] = rows;
    const destination = (job.payload as { recipient: string }).recipient;
    const issuer = Keypair.random().publicKey();
    const path = kind === 'USDC';
    if (kind === 'refund') job.payload = { ...(job.payload as object), sponsorType: 'REFUND' };
    if (path) job.payload = {
      ...(job.payload as object), requestedAsset: 'USDC', requestedIssuer: issuer, minReceiveAtomic: '1000000', usdcTries: 2,
    };
    const tx = new TransactionBuilder(new Account(source.publicKey(), '100'), {
      fee: '100', networkPassphrase: Networks.TESTNET,
    }).addOperation(path ? Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(), sendAmount: '3', destination, destAsset: new Asset('USDC', issuer), destMin: '0.1', path: [],
    }) : Operation.payment({ destination, amount: '3', asset: Asset.native() })).setTimeout(180).build();
    tx.sign(source);
    const bytes = tx.toXDR();
    const hash = tx.hash().toString('hex');
    Object.assign(job, { txXdr: bytes, txHash: hash, submittedAt: new Date() });
    const view = {
      height: 500, ledger: 500, sequence: 101, answer: 'failed', history: kind === 'history',
      competitor: undefined as Transaction | undefined,
      result: (path ? underMinimum : kind === '-6' ? badAuth : underfunded) as string | undefined,
    };
    const reads: number[] = [];
    const sends: string[] = [];
    vi.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementation(async sent => {
      if (!('sequence' in sent)) throw new Error('unexpected fee bump');
      sends.push(sent.operations[0].type);
      view.sequence = Number(sent.sequence);
      return evidence(sent.hash().toString('hex'), sent.sequence) as unknown as Horizon.HorizonApi.SubmitTransactionResponse;
    });
    vi.stubGlobal('fetch', async (url: string) => {
      const pathname = new URL(url).pathname;
      const record = {
        ...evidence(hash), ledger: view.ledger, successful: view.answer.startsWith('paid'),
        result_xdr: view.answer === 'paid' ? paid : view.answer === 'paid, no result' ? undefined : view.result, envelope_xdr: bytes, paging_token: '1',
      };
      if (pathname.endsWith('/operations')) return Response.json({
        _embedded: { records: [{ type: 'path_payment_strict_send', amount: '0.15' }] },
      });
      if (pathname === '/transactions/' + hash) {
        reads.push(Date.now() - start);
        if (view.answer === 'down') return new Response(null, { status: 503 });
        if (view.answer === 'unreadable') return Response.json({ ...record, result_xdr: 'bad' });
        if (view.history || view.answer === '404') return new Response(null, { status: 404 });
        return Response.json(record);
      }
      if (/^\/transactions\/[0-9a-f]{64}$/.test(pathname)) return new Response(null, { status: 404 }); // The one that replaced it.
      if (pathname.endsWith('/transactions') && view.competitor) {
        const other = view.competitor;
        return Response.json({ _embedded: { records: [{
          ...evidence(other.hash().toString('hex'), other.sequence), ledger: view.ledger,
          result_xdr: paid, envelope_xdr: other.toXDR(), paging_token: '1',
        }] } });
      }
      if (pathname.endsWith('/transactions')) return Response.json({
        _embedded: { records: view.answer !== '404' ? [record] : [] },
      });
      if (pathname.startsWith('/accounts/')) return Response.json({
        account_id: pathname.split('/')[2], sequence: String(view.sequence), balances: [{
          asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance: '0', limit: '100',
        }],
      }, { headers: { 'Latest-Ledger': String(view.height) } });
      if (pathname === '/fee_stats') return Response.json({});
      if (pathname === '/paths/strict-send') return Response.json({ _embedded: { records: [{
        destination_asset_code: 'USDC', destination_asset_issuer: issuer, destination_amount: '0.15', path: [],
      }] } });
      if (pathname === '/ledgers/' + view.height) return Response.json({ sequence: view.height, closed_at: new Date().toISOString() });
      throw new Error('unexpected Horizon path');
    });
    const tick = async (ms: number) => {
      vi.setSystemTime(start + ms);
      await new OutboxWorker().tick(); // A fresh process has only the stored row to go on.
    };
    const held = () => {
      expect(job.txXdr === bytes && job.txHash === hash).toBe(true);
      expect(job.confirmedAt || job.failedAt || job.lockedBy).toBeNull();
      expect(sends).toEqual([]);
    };
    return { rows, job, view, tick, held, hash, reads, sends, issuer };
  }

  function competingPayment(amount = '1') {
    const payment = new TransactionBuilder(new Account(source.publicKey(), '100'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount }))
      .setTimeout(180).build();
    payment.sign(source);
    return payment;
  }

  it.each(['XLM', 'refund', 'USDC', 'host'])('one false competing payment cannot replace a landed gift (%s)', async kind => {
    const { job, view, tick, held, hash, sends } = trial(kind);
    view.answer = '404';
    view.competitor = competingPayment();
    if (kind === 'host') {
      vi.setSystemTime(job.submittedAt!.getTime() + 181_000);
      job.failedAt = new Date();
      expect(await retryAsHost(job)).toBe('checking');
    } else {
      await tick(181_000);
    }
    held();
    expect(job.payload).toMatchObject({ firstFailure: { txHash: hash, lastCompetitor: view.competitor.hash().toString('hex') } });
    view.competitor = undefined; // History has caught up.
    view.answer = 'paid';
    view.height++;
    await tick(191_000);
    held();
    view.height++;
    await tick(201_000);
    expect([!!job.confirmedAt, job.txHash, sends, db.qrEvent.update.mock.calls.length]).toEqual([true, hash, [], kind === 'refund' ? 0 : 1]);
    expect(job.payload).not.toHaveProperty('firstFailure');
  });

  it('can still confirm the original on the last attempt when a late competing report was wrong', async () => {
    const { job, view, tick, held, hash, sends } = trial();
    job.attempts = 4;
    Object.assign(view, { answer: '404', competitor: competingPayment() });
    await tick(300_000);
    held();
    view.competitor = undefined; // History has caught up.
    view.answer = 'paid';
    view.height++;
    await tick(310_000);
    held();
    view.height++;
    await tick(320_000);
    expect([!!job.confirmedAt, job.txHash, job.attempts, sends.length]).toEqual([true, hash, 4, 0]);
  });

  it('a competing payment in a ledger previously said to be unused needs a new first reading', async () => {
    const { view, tick, held, job, sends } = trial();
    Object.assign(view, { answer: '404', sequence: 100 });
    await tick(300_000);
    held();
    Object.assign(view, { sequence: 101, height: 501, competitor: competingPayment() });
    await tick(310_000);
    held();
    expect(job.payload).toMatchObject({ firstFailure: { ledger: 500, viewLedger: 501 } });
    view.height++;
    await tick(320_000);
    expect([!!job.confirmedAt, sends.length]).toEqual([true, 1]);
  });

  it.each(['identity', 'inclusion ledger'])('starts over when the competing %s changes, then replaces once', async change => {
    const { job, view, tick, held, sends, reads, hash } = trial();
    view.answer = '404';
    view.competitor = competingPayment();
    await tick(0);
    view.height++;
    await tick(9_999);
    expect(reads).toEqual([0]);
    if (change === 'identity') view.competitor = competingPayment('2');
    else view.ledger++;
    await tick(10_000);
    held();
    await tick(20_000); // Agreement without a newer view is insufficient.
    held();
    view.height++;
    await tick(25_000);
    // The last read is the one for the replaced payment, just before the new one is signed.
    expect([!!job.confirmedAt, job.txHash !== hash, sends.length, reads]).toEqual([true, true, 1, [0, 10_000, 20_000, 25_000, 25_000]]);
  });

  it.each([0, 501])('the competing inclusion ledger must be positive and visible in the account view (%i)', async ledger => {
    const { job, view, tick, held } = trial();
    Object.assign(view, { answer: '404', competitor: competingPayment(), ledger });
    await tick(0);
    await tick(10_000);
    held();
    expect(job.payload).not.toHaveProperty('firstFailure');
  });

  it.each(['frozen view', 'changing holder'])('returns a disputed sequence to the host with the original bytes (%s)', async problem => {
    const { job, view, tick, held, hash, sends } = trial();
    const start = job.submittedAt!.getTime(), bytes = job.txXdr;
    view.answer = '404';
    view.competitor = competingPayment();
    await tick(181_000);
    await tick(191_000);
    held();
    expect(job.attempts).toBe(0);
    for (let i = 1; i <= 5; i++) {
      if (problem === 'changing holder') {
        view.height++;
        view.competitor = competingPayment();
      }
      await tick(i === 1 ? 241_000 : job.runAfter.getTime() - start);
      expect([job.attempts, !!job.failedAt, job.txHash, job.txXdr === bytes, sends.length]).toEqual([i, i === 5, hash, true, 0]);
    }
    expect(job.lastError).toBe('payout_sequence_unresolved');
    expect(job.payload).toHaveProperty('firstFailure');
    // The host can still recover the original payment.
    view.competitor = undefined; // History has caught up.
    view.answer = 'paid';
    view.height++;
    expect(await retryAsHost(job)).toBe('checking');
    held();
    view.height++;
    await tick(job.runAfter.getTime() - start);
    expect([!!job.confirmedAt, job.txHash, sends.length, db.qrEvent.update.mock.calls.length]).toEqual([true, hash, 0, 1]);
  });

  it.each(['XLM', 'refund', 'USDC', '-6', 'history', 'expired'])('corrects one false %s report without paying again', async kind => {
    const { job, view, tick, held, hash, reads, sends } = trial(kind);
    const base = kind === 'expired' ? 300_000 : 0;
    await tick(base);
    held();
    expect(job.payload).toMatchObject({ firstFailure: { txHash: hash, ledger: 500, viewLedger: 500 } });
    view.height++;
    await tick(base + 9_999);
    held();
    view.answer = 'paid';
    await tick(base + 10_000);
    held(); // The two answers contradict each other, so the second one has to be said twice as well.
    view.height++;
    await tick(base + 19_999);
    held();
    await tick(base + 20_000);
    // A delivery in USDC is compared with the transaction's own result, which is one more look at the end.
    expect([...new Set(reads)].filter(at => at !== base + 9_999 && at !== base + 19_999)).toEqual([base, base + 10_000, base + 20_000]);
    expect([job.txHash === hash, !!job.confirmedAt, job.attempts, sends.length]).toEqual([true, true, 0, 0]);
    expect(job.payload).not.toHaveProperty('firstFailure');
    expect(db.qrEvent.update).toHaveBeenCalledTimes(kind === 'refund' ? 0 : 1);
    if (kind === 'USDC') expect(job.payload).toMatchObject({ deliveredAsset: 'USDC', deliveredAmountAtomic: '1500000', usdcTries: 2 });
  });

  it.each(['XLM', 'refund', 'USDC', '-6', 'history'])('does not take a bare word of success for the end of a failed %s payment', async kind => {
    const { job, view, tick, held, hash, reads, sends } = trial(kind);
    await tick(0);
    const { firstFailure } = job.payload as { firstFailure: object };
    view.height++;
    view.answer = 'paid, no result'; // An honest record of a payment always carries its result.
    await tick(10_000);
    held();
    expect(job.payload).toMatchObject({ firstFailure });
    expect([reads.length, job.attempts, db.qrEvent.update.mock.calls.length]).toEqual([2, 0, 0]);
    view.answer = 'failed';
    await tick(16_000);
    if (!job.confirmedAt) await tick(18_000);
    expect([!!job.confirmedAt, job.txHash !== hash, sends.length]).toEqual([true, true, 1]);
    expect(db.qrEvent.update).toHaveBeenCalledTimes(kind === 'refund' ? 0 : 1);
  });

  it.each(['XLM', 'refund', 'USDC', '-6', 'history'])('does not take one well-formed false success for the end of a failed %s payment', async kind => {
    const { job, view, tick, held, hash, sends } = trial(kind);
    await tick(0);
    for (const [ms, answer] of [[10_000, 'paid'], [20_000, 'failed']] as const) {
      view.height++;
      view.answer = answer;
      await tick(ms);
      held(); // Each contradiction starts over with its own answer.
      expect(job.payload).toMatchObject({ firstFailure: { txHash: hash, viewLedger: view.height } });
    }
    expect([job.attempts, db.qrEvent.update.mock.calls.length]).toEqual([0, 0]);
    view.height++;
    await tick(30_000);
    if (!job.confirmedAt) await tick(32_000);
    expect([!!job.confirmedAt, job.txHash !== hash, sends.length]).toEqual([true, true, 1]);
    expect(db.qrEvent.update).toHaveBeenCalledTimes(kind === 'refund' ? 0 : 1);
  });

  it('replaces a payment that never landed after one false failure, once its death is read twice', async () => {
    const { job, view, tick, held, hash, sends } = trial();
    await tick(0);
    Object.assign(view, { answer: '404', sequence: 100, height: 501 });
    await tick(300_000);
    held();
    view.height++;
    await tick(309_999);
    held();
    await tick(310_000);
    expect([!!job.confirmedAt, job.txHash !== hash, sends.length]).toEqual([true, true, 1]);
    expect(db.qrEvent.update).toHaveBeenCalledTimes(1);
  });

  it('does not pay again when one false death follows one false failure', async () => {
    const { job, view, tick, held, hash, sends } = trial();
    await tick(0);
    Object.assign(view, { answer: '404', sequence: 100, height: 501 });
    await tick(300_000);
    Object.assign(view, { answer: 'paid', sequence: 101 }); // The truth: it had landed.
    for (const ms of [310_000, 320_000]) {
      held();
      view.height++;
      await tick(ms);
    }
    expect([!!job.confirmedAt, job.txHash === hash, sends.length]).toEqual([true, true, 0]);
  });

  /** The service does not know the payment, and shows the account as before it on a ledger after its time limit. */
  const outOfTime = { answer: '404', sequence: 100, height: 501 };

  it.each(['XLM', 'refund', 'USDC'])('does not pay a landed %s payment again when one reading says that its time is over', async kind => {
    const { job, view, tick, held, hash, sends } = trial(kind);
    job.lastError = 'transport_interrupted';
    Object.assign(view, outOfTime);
    await tick(300_000);
    held();
    expect(job).toMatchObject({ attempts: 0, lastError: 'transport_interrupted', payload: { firstFailure: { txHash: hash, resultHash: 'dead' } } });
    Object.assign(view, { answer: 'paid', sequence: 101 }); // The truth: it had landed.
    for (const ms of [310_000, 320_000]) {
      held();
      view.height++;
      await tick(ms);
    }
    expect([!!job.confirmedAt, job.txHash === hash, job.attempts, sends.length]).toEqual([true, true, 0, 0]);
    expect(job.payload).not.toHaveProperty('firstFailure');
    expect(db.qrEvent.update).toHaveBeenCalledTimes(kind === 'refund' ? 0 : 1);
  });

  it.each(['XLM', 'refund', 'USDC'])('replaces a %s payment that ran out of time once, after two readings on two ledgers', async kind => {
    const { job, view, tick, held, hash, sends } = trial(kind);
    Object.assign(view, outOfTime);
    await tick(300_000);
    view.height++;
    await tick(309_999);
    held();
    view.height = 501;
    await tick(310_000); // The same ledger is no second reading, and does not start the wait again.
    held();
    expect(job.payload).toMatchObject({ firstFailure: { viewLedger: 501 } });
    view.height++;
    await tick(job.runAfter.getTime() - Date.parse(job.submittedAt!.toISOString()));
    expect([!!job.confirmedAt, job.txHash !== hash, sends.length]).toEqual([true, true, 1]);
    expect(db.qrEvent.update).toHaveBeenCalledTimes(kind === 'refund' ? 0 : 1);
  });

  it.each(['XLM', 'refund', 'USDC', 'expired'])('does not wait for a ledger far ahead that the service named once (%s)', async kind => {
    const { job, view, tick, held, hash, sends } = trial(kind);
    const base = kind === 'expired' ? 300_000 : 0;
    if (kind === 'expired') Object.assign(view, outOfTime);
    view.height = 0xffff_ffff;
    await tick(base);
    held();
    expect(job.payload).toMatchObject({ firstFailure: { viewLedger: 0xffff_ffff } });
    view.height = 501;
    await tick(base + 10_000); // The real ledger. The wait begins again from here.
    held();
    expect(job.payload).toMatchObject({ firstFailure: { viewLedger: 501 } });
    await tick(base + 20_000); // The same ledger is still no second reading.
    held();
    view.height = 502;
    await tick(base + 26_000);
    if (!job.confirmedAt) await tick(base + 28_000);
    expect([!!job.confirmedAt, job.txHash !== hash, sends.length]).toEqual([true, true, 1]);
    expect(db.qrEvent.update).toHaveBeenCalledTimes(kind === 'refund' ? 0 : 1);
  });

  it('keeps a payment whose time seems over when the service then falls silent', async () => {
    const { job, view, tick, hash, sends } = trial();
    const bytes = job.txXdr, start = job.submittedAt!.getTime();
    Object.assign(view, outOfTime);
    await tick(300_000);
    view.answer = 'down';
    for (let i = 0; i < 20 && !job.failedAt; i++) await tick(job.runAfter.getTime() - start);
    expect([!!job.failedAt, job.attempts, job.txXdr === bytes, job.txHash === hash, job.confirmedAt, sends.length]).toEqual([true, 5, true, true, null, 0]);
  });

  it('keeps a landed payment when the host presses Try again and one reading says that its time is over', async () => {
    const { job, view, tick, held, hash, sends } = trial();
    Object.assign(view, outOfTime);
    job.failedAt = new Date();
    vi.setSystemTime(Date.now() + 300_000);
    expect(await retryAsHost(job)).toBe('checking');
    held();
    expect(job).toMatchObject({ lastError: null, payload: { firstFailure: { txHash: hash, resultHash: 'dead' } } });
    Object.assign(view, { answer: 'paid', sequence: 101 });
    for (const ms of [310_000, 320_000]) {
      view.height++;
      await tick(ms);
    }
    expect([!!job.confirmedAt, job.txHash === hash, sends.length, db.qrEvent.update.mock.calls.length]).toEqual([true, true, 0, 1]);
  });

  it('takes a payment without a result for no answer, also when no failure was seen first', async () => {
    const { job, view, tick, held, hash, sends } = trial();
    view.answer = 'paid, no result';
    await tick(0);
    held();
    expect(job.payload).not.toHaveProperty('firstFailure');
    view.answer = 'paid';
    await tick(6_000);
    await lookAgain(view, job);
    expect([!!job.confirmedAt, job.txHash === hash, sends.length]).toEqual([true, true, 0]);
  });

  it.each(['worker', 'host'])('one false success, with no failure saved before it, does not book an unpaid gift (%s)', async who => {
    const { job, view, tick, held, hash, sends } = trial();
    view.answer = 'paid';
    if (who === 'host') {
      job.failedAt = new Date();
      expect(await retryAsHost(job)).toBe('checking');
    } else await tick(0);
    held();
    expect(job.lastError).toBeNull(); // Nothing was reported as failed.
    view.answer = 'failed'; // The truth, told twice.
    for (const ms of [10_000, 20_000]) {
      view.height++;
      await tick(ms);
      expect(db.qrEvent.update).not.toHaveBeenCalled();
    }
    await tick(22_000);
    expect([!!job.confirmedAt, job.txHash !== hash, sends.length, db.qrEvent.update.mock.calls.length]).toEqual([true, true, 1, 1]);
  });

  it.each([['paid, no result', 'horizon_unavailable'], ['paid', 'checking']])('does not tell the host that a failed payment was paid after one answer: %s', async (answer, told) => {
    const { job, view, tick, held } = trial();
    await tick(0);
    view.height++;
    view.answer = answer;
    job.failedAt = new Date();
    vi.setSystemTime(Date.now() + 10_000);
    expect(await retryAsHost(job)).toBe(told);
    job.failedAt = null;
    held();
    expect(job.payload).toHaveProperty('firstFailure');
    expect(db.qrEvent.update).not.toHaveBeenCalled();
  });

  it.each(['down', '404', 'unreadable', 'missing result', 'unused', 'same height', 'older view', 'missing ledger'])(
    'does not take %s for agreement, even after expiry', async problem => {
      const { job, view, tick, held } = trial();
      await tick(0);
      held();
      view.height++;
      if (problem === 'missing result') view.result = undefined;
      else if (problem === 'unused') view.sequence = 100;
      else if (problem === 'same height') view.height = 500;
      else if (problem === 'older view') view.height = 499;
      else if (problem === 'missing ledger') view.ledger = 0;
      else view.answer = problem;
      await tick(10_000);
      held();
      expect(job.attempts).toBe(0);
      await tick(300_000);
      held();
      expect(job.payload).toHaveProperty('firstFailure');
      if (problem === 'same height') {
        // A well-formed repeat at the same height still needs a later view.
        expect(job.attempts).toBe(0);
        return;
      }
      expect(job.attempts).toBe(1);
      for (const ms of [302_000, 306_000, 314_000, 330_000]) await tick(ms);
      expect([!!job.failedAt, job.attempts, !!job.txXdr, !!job.txHash, job.confirmedAt]).toEqual([true, 5, true, true, null]);
      expect(job.payload).toHaveProperty('firstFailure');
    });

  it.each(['inclusion ledger', 'result'])('starts over after a different %s', async change => {
    const { job, view, tick, held } = trial();
    await tick(0);
    held();
    if (change === 'result') view.result = badAuth;
    else view.ledger++;
    view.height++;
    await tick(10_000);
    held();
    view.height++;
    await tick(19_999);
    held();
    await tick(20_000);
    expect([job.txHash, job.attempts]).toEqual([null, 1]);
    expect(job.payload).not.toHaveProperty('firstFailure');
  });

  it.each(['XLM', 'refund', '-6', 'history'])('retries one honest %s failure once at 12s, after a restart', async kind => {
    const { job, view, tick, held, sends, hash } = trial(kind);
    await tick(0);
    held();
    view.height++;
    await tick(10_000);
    expect([job.txHash, job.attempts, job.lastError]).toEqual([null, 1, 'payout_failed_on_ledger']);
    await tick(12_000);
    expect([!!job.confirmedAt, job.txHash !== hash, job.attempts, sends]).toEqual([true, true, 1, ['payment']]);
    expect(db.qrEvent.update).toHaveBeenCalledTimes(kind === 'refund' ? 0 : 1);
  });

  it('takes a failure code that it cannot read for no answer, and confirms the payment when the truth is told', async () => {
    const { job, view, tick, held, hash, sends } = trial();
    view.result = unknownCode;
    await tick(0);
    held();
    expect(job.payload).not.toHaveProperty('firstFailure');
    view.height++;
    await tick(10_000);
    held();
    expect(job.attempts).toBe(0);
    view.answer = 'paid';
    await tick(20_000);
    await lookAgain(view, job);
    expect([job.txHash === hash, !!job.confirmedAt, job.attempts, sends.length]).toEqual([true, true, 0, 0]);
  });

  it('counts the fifth honest failure once and holds the funds', async () => {
    const { job, view, tick, held } = trial();
    job.attempts = 4;
    await tick(0);
    held();
    expect(job.attempts).toBe(4);
    view.height++;
    await tick(10_000);
    expect([!!job.failedAt, job.attempts, job.txHash, job.confirmedAt]).toEqual([true, 5, null, null]);
    expect(db.qrEvent.update).not.toHaveBeenCalled();
  });

  it('holds the next gift for 10s, then allows both in order of readiness', async () => {
    const { rows, view, tick, held, sends } = trial('XLM', 2);
    for (const time of [0, 2_000, 4_000, 6_000, 8_000]) {
      await tick(time);
      held();
      expect([rows[1].txHash, rows[1].attempts]).toEqual([null, 0]);
    }
    view.height++;
    await tick(10_000);
    expect([!!rows[1].confirmedAt, sends.length]).toEqual([true, 1]);
    await tick(12_000);
    expect([!!rows[0].confirmedAt, sends.length]).toEqual([true, 2]);
  });

  it('only changes USDC to XLM after agreement on the last path failure', async () => {
    const { job, view, tick, held, sends } = trial('USDC');
    await tick(0);
    held();
    expect(job.payload).toMatchObject({ usdcTries: 2 });
    view.height++;
    await tick(10_000);
    expect(sends).toEqual(['payment']);
    expect(job.payload).toMatchObject({ usdcTries: 3, deliveredAsset: 'XLM', fallbackReason: 'under_minimum' });
    expect(job.payload).not.toHaveProperty('firstFailure');
  });

  async function retryAsHost(job: Outbox) {
    db.outbox.findUnique.mockImplementation(() => ({ ...job }));
    const router = (await import('../routes/outbox.js')).default;
    const route = router.stack.find(layer => layer.route?.path === '/:id/retry')!.route!;
    const response = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const retry = route.stack.at(-1)!.handle as unknown as (req: unknown, res: unknown) => Promise<void>;
    await retry({ params: { id: job.id }, auth: { role: 'admin' } }, response);
    return response.json.mock.calls[0][0].outcome;
  }

  it.each(['paid, no result', 'paid'])('a stale host retry cannot book one false %s after a failure is stored', async answer => {
    vi.setSystemTime(Math.floor(Date.now() / 1000) * 1000);
    const { job, view, tick, hash, sends } = trial();
    const bytes = job.txXdr;
    // Horizon was down until the ordinary five attempts ran out. No receipt has yet been seen.
    view.answer = 'down';
    for (const ms of [246_000, 248_000, 252_000, 260_000, 276_000]) await tick(ms);
    expect([!!job.failedAt, job.attempts, !!job.confirmedAt, sends.length]).toEqual([true, 5, false, 0]);
    expect(job.payload).not.toHaveProperty('firstFailure');
    expect(job.txHash === hash && job.txXdr === bytes).toBe(true);

    // B has fetched the failed job and started its first lookup. Let A finish first.
    const original = globalThis.fetch;
    let park!: () => void;
    const parked = new Promise<void>(resolve => { park = resolve; });
    let release!: () => void;
    const resume = new Promise<void>(resolve => { release = resolve; });
    let block = true;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof globalThis.fetch>) => {
      if (block && new URL(String(args[0])).pathname === '/transactions/' + hash) {
        block = false;
        park();
        await resume;
      }
      return original(...args);
    });
    view.answer = 'failed';
    view.height++;
    const pending = retryAsHost(job);
    await parked;
    const fresh = await retryAsHost(job);
    const saved = (job.payload as { firstFailure?: { txHash: string } }).firstFailure;
    const held = saved?.txHash === hash && !job.failedAt && !job.confirmedAt && job.txXdr === bytes;

    // Only now does B get the single inaccurate response. A's truthful receipt must survive.
    view.answer = answer;
    release();
    const stale = await pending;
    expect([fresh, held]).toEqual(['checking', true]);
    expect({
      stale, original: job.txHash === hash && job.txXdr === bytes, confirmed: !!job.confirmedAt,
      booked: db.qrEvent.update.mock.calls.length, stamped: db.qrCode.update.mock.calls.length, sent: sends.length,
    }).toEqual({ stale: answer === 'paid' ? 'already_retrying' : 'horizon_unavailable', original: true, confirmed: false, booked: 0, stamped: 0, sent: 0 });
    expect(job.payload).toMatchObject({ firstFailure: saved });

    // A later true failure permits exactly one replacement.
    view.answer = 'failed';
    view.height++;
    await tick(286_000);
    if (!job.confirmedAt) await tick(288_000);
    expect([!!job.confirmedAt, job.txHash !== hash, sends.length]).toEqual([true, true, 1]);
    expect(db.qrEvent.update).toHaveBeenCalledTimes(1);
    expect(db.qrCode.update).toHaveBeenCalledTimes(1);
  });

  it.each(['paid', 'failed'])('returns a silent payment to the host and resumes from its first reading when %s', async answer => {
    vi.setSystemTime(Math.floor(Date.now() / 1000) * 1000); // The signed bound has whole seconds.
    const { job, view, tick, held, hash, sends } = trial();
    const original = job.txXdr;
    await tick(0);
    held();
    const reading = (job.payload as { firstFailure: unknown }).firstFailure;
    view.answer = 'down';
    await tick(10_000);
    await tick(240_000);
    held();
    expect(job.attempts).toBe(0);
    for (const ms of [246_000, 248_000, 252_000, 260_000, 276_000]) await tick(ms);
    expect([!!job.failedAt, job.attempts, job.confirmedAt, sends.length]).toEqual([true, 5, null, 0]);
    expect(job.txHash === hash && job.txXdr === original).toBe(true);
    expect(job.payload).toMatchObject({ firstFailure: reading });
    expect(await retryAsHost(job)).toBe('horizon_unavailable');
    expect(job.txHash === hash && job.txXdr === original && !!job.failedAt).toBe(true);
    view.answer = answer;
    view.height++;
    await tick(300_000);
    expect(job.confirmedAt).toBeNull();
    expect(await retryAsHost(job)).toBe(answer === 'paid' ? 'checking' : 'requeued'); // A success after a failure is not "already paid" at once.
    if (answer === 'paid') held();
    view.height++;
    await tick(answer === 'paid' ? 310_000 : 302_000);
    expect([!!job.confirmedAt, job.txHash === hash, sends.length]).toEqual([true, answer === 'paid', answer === 'paid' ? 0 : 1]);
    expect(job.payload).not.toHaveProperty('firstFailure');
    expect(db.qrEvent.update).toHaveBeenCalledTimes(1);
    expect(db.qrCode.update).toHaveBeenCalledTimes(1);
  });

  it('keeps the first reading when the host retries a failed payout', async () => {
    const { job, view, tick, held, hash, sends } = trial();
    job.failedAt = new Date();
    job.attempts = 5;
    expect(await retryAsHost(job)).toBe('checking');
    held();
    expect(job.payload).toMatchObject({ firstFailure: { txHash: hash } });
    view.answer = 'paid';
    for (const ms of [10_000, 20_000]) {
      held();
      view.height++;
      await tick(ms);
    }
    expect([!!job.confirmedAt, job.txHash === hash, sends.length]).toEqual([true, true, 0]);
  });

  it.each(['missing', 'down', 'failed', 'different ledger', 'different result'])(
    'keeps the original payout if two reports of success disagree with account history (%s)', async problem => {
      const { job, view, tick, held, hash } = trial();
      view.answer = 'paid';
      const load = globalThis.fetch;
      vi.stubGlobal('fetch', async (url: string) => {
        if (!new URL(url).pathname.endsWith('/transactions')) return load(url);
        if (problem === 'down') return new Response(null, { status: 503 });
        const alternative = resultBytes(120, 0, Buffer.from(paid, 'base64').subarray(12, -4)).toString('base64');
        const row = {
          ...evidence(hash), ledger: problem === 'different ledger' ? view.ledger - 1 : view.ledger,
          successful: problem !== 'failed', envelope_xdr: job.txXdr, paging_token: '1',
          result_xdr: problem === 'failed' ? underfunded : problem === 'different result' ? alternative : paid,
        };
        return Response.json({ _embedded: { records: problem === 'missing' ? [] : [row] } });
      });
      await tick(0);
      view.height++;
      await tick(10_000);
      held();
      expect(db.qrEvent.update).not.toHaveBeenCalled();
      vi.stubGlobal('fetch', load);
      view.height++;
      await tick(22_000);
      expect([job.txHash, !!job.confirmedAt]).toEqual([hash, true]);
    }
  );

  it('a host retry cannot book a direct success while history lists a different payment at this sequence', async () => {
    const { job, hash, view, tick, sends } = trial();
    view.answer = 'paid';
    await tick(0);
    view.competitor = competingPayment();
    view.height++;
    job.failedAt = new Date();
    const bytes = job.txXdr;
    vi.setSystemTime(Date.now() + 12_000);
    expect(await retryAsHost(job)).toBe('horizon_unavailable');
    expect([job.txHash, job.txXdr === bytes, !!job.failedAt, job.confirmedAt, sends]).toEqual([hash, true, true, null, []]);
    expect(db.qrEvent.update).not.toHaveBeenCalled();
    view.competitor = undefined;
    expect(await retryAsHost(job)).toBe('already_paid');
    expect([job.txHash, !!job.confirmedAt, sends]).toEqual([hash, true, []]);
  });

  it('documents the limit when lookup and account history both repeat the same wrong success', async () => {
    const { job, view, tick, held, sends, hash } = trial();
    // The original failed. Both later answers about it are false.
    await tick(0);
    view.answer = 'paid';
    for (const ms of [10_000, 20_000]) {
      held();
      view.height++;
      await tick(ms);
    }
    expect([job.txHash === hash, !!job.confirmedAt, sends.length]).toEqual([true, true, 0]);
  });

  it('documents the limit when lookup and account history both repeat the same wrong failure', async () => {
    const { job, view, tick, held, sends, hash } = trial();
    // The original landed. Both simulated answers about it are false.
    await tick(0);
    held();
    view.height++;
    await tick(10_000);
    await tick(12_000);
    expect([job.txHash !== hash, !!job.confirmedAt, sends.length]).toEqual([true, true, 1]);
    expect(db.qrEvent.update).toHaveBeenCalledTimes(1);
  });

  it('counts only the lookup after a rejected send, even when the rejection says failed', async () => {
    const { job, view, tick, reads, hash } = trial();
    const before = job.txXdr;
    Object.assign(job, { txHash: null, txXdr: null, submittedAt: null });
    view.sequence = 100;
    const submit = vi.mocked(Horizon.Server.prototype.submitTransaction);
    submit.mockImplementationOnce(async () => {
      view.sequence = 101;
      throw Object.assign(new Error('rejected'), { response: { data: { extras: { result_codes: { transaction: 'tx_failed' } } } } });
    });
    await tick(0);
    expect(job.txXdr === before && job.txHash === hash).toBe(true);
    expect(reads).toEqual([0]);
    expect(job.attempts).toBe(0);
    view.height++;
    view.answer = 'paid';
    await tick(10_000);
    view.height++;
    await tick(20_000);
    expect(submit).toHaveBeenCalledTimes(1);
    expect([!!job.confirmedAt, job.txHash === hash, job.attempts]).toEqual([true, true, 0]);
  });

  it('requires elapsed time even when a retry is forced early on a higher view', async () => {
    const { job, view, tick, held } = trial();
    await tick(0);
    held();
    view.height++;
    job.runAfter = new Date();
    await tick(9_999);
    held();
    expect(job.attempts).toBe(0);
  });

  it('cannot count a marker left by a different hash', async () => {
    const { job, view, tick, held } = trial();
    await tick(0);
    held();
    const previous = (job.payload as { firstFailure: object }).firstFailure;
    job.payload = { ...(job.payload as object), firstFailure: { ...previous, txHash: 'f'.repeat(64) } };
    view.height++;
    await tick(10_000);
    held();
    expect(job.attempts).toBe(0);
  });

  it('only re-quotes USDC after agreement on the first path failure', async () => {
    const { job, view, tick, held, sends, issuer } = trial('USDC');
    job.payload = { ...(job.payload as object), usdcTries: 0 };
    const { PAYOUT_ASSETS } = await import('../lib/payout-assets.js');
    vi.spyOn(PAYOUT_ASSETS.USDC, 'issuer').mockReturnValue(issuer);
    vi.spyOn(PAYOUT_ASSETS.USDC, 'enabled').mockReturnValue(true);
    await tick(0);
    held();
    expect(job.payload).toMatchObject({ usdcTries: 0 });
    view.height++;
    await tick(10_000);
    expect(sends).toEqual(['pathPaymentStrictSend']);
    expect(job.payload).toMatchObject({ usdcTries: 1, deliveredAsset: 'USDC' });
    expect(job.payload).not.toHaveProperty('firstFailure');
  });

  it('counts a failed fee bump by inner hash across a history and a direct read', async () => {
    const { job, view, tick, held } = trial('history');
    const tx = new Transaction(job.txXdr!, Networks.TESTNET);
    const sponsor = Keypair.random();
    const bump = TransactionBuilder.buildFeeBumpTransaction(sponsor, '200', tx, Networks.TESTNET);
    bump.sign(sponsor);
    const record = {
      ...evidence(bump.hash().toString('hex')), inner_transaction: { hash: job.txHash }, fee_bump_transaction: { hash: bump.hash().toString('hex') },
      successful: false, envelope_xdr: bump.toXDR(), ledger: 500, paging_token: '1',
      result_xdr: resultBytes(200, -13, Buffer.concat([tx.hash(), resultBytes(0, -6)])).toString('base64'),
    };
    const load = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/transactions')) return Response.json({ _embedded: { records: [record] } });
      if (!view.history && path.startsWith('/transactions/')) return Response.json({ ...record, hash: job.txHash });
      return load(url);
    });
    await tick(0);
    held();
    view.history = false;
    view.height++;
    await tick(10_000);
    expect([job.txHash, job.attempts]).toEqual([null, 1]);
  });

  it('applies the USDC plan once when the host sees an agreeing second answer', async () => {
    const { job, view, tick, held, sends } = trial('USDC');
    await tick(0);
    held();
    view.height++;
    job.failedAt = new Date();
    vi.setSystemTime(Date.now() + 10_000);
    expect(await retryAsHost(job)).toBe('requeued');
    expect([job.txXdr, job.txHash, job.failedAt, job.attempts]).toEqual([null, null, null, 0]);
    expect(job.payload).toMatchObject({ usdcTries: 3, fallbackReason: 'under_minimum' });
    expect(job.payload).not.toHaveProperty('firstFailure');
    await tick(12_000);
    expect(sends).toEqual(['payment']);
    expect(db.qrEvent.update).toHaveBeenCalledTimes(1);
  });

  it('cannot retire a newer failure while a host retry is reading the old one', async () => {
    const { job, view, tick, held, hash } = trial();
    await tick(0);
    held();
    job.failedAt = new Date();
    vi.setSystemTime(Date.now() + 10_000);
    view.height++;
    const load = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string) => {
      job.failedAt = new Date(); // Another retry has already run and stopped again.
      return load(url);
    });
    expect(await retryAsHost(job)).toBe('failed_again');
    expect([job.txHash === hash, !!job.txXdr, !!job.failedAt]).toEqual([true, true, true]);
  });

  it('cannot attach a first reading after losing the original lease', async () => {
    const { job, tick, hash } = trial();
    const load = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string) => {
      job.lockedAt = new Date(Date.now() + 1);
      return load(url);
    });
    await tick(0);
    expect([job.txHash === hash, !!job.txXdr, !!job.lockedAt]).toEqual([true, true, true]);
    expect(job.payload).not.toHaveProperty('firstFailure');
    expect(job.attempts).toBe(0);
  });
});
