/**
 * An in-memory stand-in for what the deposit reservation needs: the Prisma calls of
 * deposit-attempt.ts, deposit-history.ts and the funding helpers they use (recordDeposit,
 * loadFunding, ensureDepositMemo, lockEventForSpend), and a Horizon reader over a small
 * simulated ledger. It keeps the two rules the database enforces (one PREPARED attempt per
 * project and per wallet, settlement when a deposit row is inserted) so the unit tests see
 * what PostgreSQL would do; deposit-attempt.db.test.ts proves those rules on PostgreSQL itself.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import {
  Account,
  Asset,
  Keypair,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
  type FeeBumpTransaction,
  type Transaction,
} from '@stellar/stellar-sdk';
import { HorizonUnavailableError } from '../../lib/funding.js';
import type { HistoryQuery, HorizonReader } from '../../lib/deposit-history.js';

export const NETWORK = Networks.TESTNET;
export const XLM = (n: number) => BigInt(n) * 10_000_000n;
/**
 * The moment the tests call "now" (real-time milliseconds, a whole second). Years away: on PostgreSQL a project gets the
 * real time of its creation, and a look at the ledger stops at payments older than the project.
 */
export const T0 = Date.parse('2036-12-24T12:00:00Z');
export const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const id = () => 'c' + randomBytes(12).toString('hex');
/** Stroops as the decimal text a Stellar operation takes, without floating point. */
export const xlmText = (stroops: bigint) => `${stroops / 10_000_000n}.${(stroops % 10_000_000n).toString().padStart(7, '0')}`;

type Row = Record<string, any>;

const p2002 = (target: string) => Object.assign(new Error('Unique constraint failed on ' + target), { code: 'P2002' });
const p2003 = (target: string) => Object.assign(new Error('Foreign key constraint violated on ' + target), { code: 'P2003' });

function matches(row: Row, where: Row | undefined): boolean {
  return Object.entries(where ?? {}).every(([key, condition]) => {
    if (key === 'OR') return (condition as Row[]).some((part) => matches(row, part));
    if (key === 'AND') return (condition as Row[]).every((part) => matches(row, part));
    if (condition instanceof Date) return row[key] instanceof Date && row[key].getTime() === condition.getTime();
    if (condition !== null && typeof condition === 'object') {
      const filter = condition as Row;
      if (Array.isArray(filter.in)) return filter.in.includes(row[key]);
      if ('lte' in filter) return row[key] <= filter.lte;
      if ('gt' in filter) return row[key] > filter.gt;
      if ('not' in filter) return row[key] !== filter.not;
      throw new Error('memory db: unsupported filter on ' + key);
    }
    return row[key] === condition;
  });
}

/** Newest first by createdAt, then by id: the one ordering the conversion code asks for. */
const newestFirst = (a: Row, b: Row) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1);

export function memoryDb() {
  let state = {
    projects: [] as Row[],
    events: [] as Row[],
    deposits: [] as Row[],
    attempts: [] as Row[],
    cursors: [] as Row[],
    jobs: [] as Row[],
    conversions: [] as Row[],
    quoteReplies: [] as Row[],
    /** The gift list of a Standard project: { projectId, claimPassId } (claimPassId: the pass issued when its gift was sent). */
    recipients: [] as Row[],
  };
  const hooks = {
    /** Runs after a transaction's work and before it commits; a rejection rolls it back. */
    beforeCommit: null as null | (() => Promise<void>),
    /**
     * Runs when a transaction is about to begin: another request's write that commits at the last moment
     * before this one takes its lock. (What it writes is not part of the transaction, so a rollback keeps it.)
     */
    beforeTransaction: null as null | (() => unknown),
    /** Makes the next attempt insert fail with this error. */
    failAttemptInsert: null as null | Error,
    /** Makes the next cursor upsert fail with this error. */
    failCursorUpsert: null as null | Error,
    /** True: a deposit insert settles no reservation (the database trigger is left out), so only the library's own writes show. */
    withoutTrigger: false,
  };
  let open = 0;
  const copy = <T>(row: T): T => structuredClone(row);
  const eventWith = (event: Row) => ({
    ...copy(event),
    deposits: state.deposits.filter((d) => d.eventId === event.id).map(copy),
  });
  const findEvent = (where: Row) =>
    state.events.find((e) => (where.id !== undefined ? e.id === where.id : where.depositMemo !== undefined ? e.depositMemo === where.depositMemo : e.projectId === where.projectId));

  const client = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      if (!strings.join('?').includes('FROM "QrEvent"')) throw new Error('memory db: unexpected raw query');
      return state.events.filter((e) => e.id === values[0]).map(copy);
    },
    $transaction: async <T>(work: (tx: unknown) => Promise<T>): Promise<T> => {
      await hooks.beforeTransaction?.();
      const snapshot = structuredClone(state);
      open += 1;
      try {
        const result = await work(client);
        await hooks.beforeCommit?.();
        return result;
      } catch (error) {
        state = snapshot;
        throw error;
      } finally {
        open -= 1;
      }
    },
    project: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const project = state.projects.find((p) => p.id === where.id);
        if (!project) return null;
        const event = state.events.find((e) => e.projectId === project.id);
        return { ...copy(project), qrEvent: event ? copy(event) : null };
      },
      // The host's End (POST /projects/:id/end) sets the status.
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        const project = state.projects.find((p) => p.id === where.id);
        if (!project) throw Object.assign(new Error('Record not found'), { code: 'P2025' });
        Object.assign(project, data);
        const event = state.events.find((e) => e.projectId === project.id);
        return { ...copy(project), qrEvent: event ? copy(event) : null };
      },
    },
    qrEvent: {
      findUnique: async ({ where }: { where: Row }) => {
        const event = findEvent(where);
        return event ? eventWith(event) : null;
      },
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        const event = findEvent(where) as Row;
        // Recording a deposit adds to fundedAtomic; reserving a refund adds to refundedAtomic.
        for (const [column, value] of Object.entries(data)) {
          if (value !== null && typeof value === 'object' && 'increment' in (value as Row)) event[column] += (value as Row).increment;
          else event[column] = value;
        }
        return copy(event);
      },
      updateMany: async () => ({ count: 0 }),
      aggregate: async () => ({
        _sum: {
          fundedAtomic: state.events.reduce((sum, e) => sum + e.fundedAtomic, 0n),
          paidAtomic: state.events.reduce((sum, e) => sum + e.paidAtomic, 0n),
          refundedAtomic: state.events.reduce((sum, e) => sum + e.refundedAtomic, 0n),
        },
      }),
    },
    eventDeposit: {
      findUnique: async ({ where }: { where: { txHash: string } }) => {
        const row = state.deposits.find((d) => d.txHash === where.txHash);
        return row ? copy(row) : null;
      },
      create: async ({ data }: { data: Row }) => {
        if (!state.events.some((e) => e.id === data.eventId)) throw p2003('EventDeposit_eventId_fkey');
        if (state.deposits.some((d) => d.txHash === data.txHash)) throw p2002('EventDeposit.txHash');
        const row: Row = { id: id(), createdAt: new Date(), ...data };
        state.deposits.push(row);
        // The trigger "EventDeposit_settles_attempt": a DEPOSIT row only, and the conversion it funded from.
        for (const attempt of hooks.withoutTrigger ? [] : state.attempts) {
          if (attempt.txHash === row.txHash && attempt.eventId === row.eventId && ['PREPARED', 'EXPIRED'].includes(attempt.state) && attempt.kind === 'DEPOSIT') {
            Object.assign(attempt, { state: 'VERIFIED', resolvedAt: new Date(), ledger: row.ledger });
            const conversion = state.conversions.find((c) => c.id === attempt.conversionId && c.state === 'CONVERTED' && c.eventId === row.eventId && c.ownerWallet === row.source);
            if (conversion) Object.assign(conversion, { state: 'COMPLETE', resolvedAt: new Date() });
          }
        }
        return copy(row);
      },
    },
    eventDepositAttempt: {
      // SELECT max("sequence") over the rows asked for.
      aggregate: async ({ where }: { where: Row }) => {
        const used = state.attempts.filter((a) => matches(a, where)).map((a) => a.sequence as bigint);
        return { _max: { sequence: used.length === 0 ? null : used.reduce((top, sequence) => (sequence > top ? sequence : top)) } };
      },
      findMany: async ({ where }: { where?: Row } = {}) =>
        state.attempts.filter((a) => matches(a, where)).sort((a, b) => a.createdAt - b.createdAt).map(copy),
      deleteMany: async ({ where }: { where?: Row } = {}) => {
        const before = state.attempts.length;
        state.attempts = state.attempts.filter((a) => !matches(a, where));
        return { count: before - state.attempts.length };
      },
      create: async ({ data }: { data: Row }) => {
        if (hooks.failAttemptInsert) {
          const error = hooks.failAttemptInsert;
          hooks.failAttemptInsert = null;
          throw error;
        }
        const row: Row = {
          id: id(), route: 'XLM', kind: 'DEPOSIT', conversionId: null, state: 'PREPARED', resultCode: null, feeChargedAtomic: null, ledger: null, slotCursor: null,
          createdAt: new Date(), resolvedAt: null, ...data,
        };
        if (!state.events.some((e) => e.id === row.eventId)) throw p2003('EventDepositAttempt_eventId_fkey');
        if (row.conversionId !== null && !state.conversions.some((c) => c.id === row.conversionId)) throw p2003('EventDepositAttempt_conversionId_fkey');
        if (!(row.amountAtomic > 0n && row.feeAtomic > 0n && row.sequence > 0n)) throw new Error('check EventDepositAttempt_positive');
        if (!(['XLM', 'USDC'].includes(row.route) && (row.kind === 'DEPOSIT' || (row.conversionId !== null && row.route === 'USDC')))) {
          throw new Error('check EventDepositAttempt_kind');
        }
        if (row.kind === 'CONVERSION' && state.attempts.some((a) => a.kind === 'CONVERSION' && a.conversionId === row.conversionId)) {
          throw p2002('EventDepositAttempt_conversion_tx');
        }
        if (state.attempts.some((a) => a.txHash === row.txHash)) throw p2002('EventDepositAttempt.txHash');
        if (row.state === 'PREPARED') {
          const live = state.attempts.filter((a) => a.state === 'PREPARED');
          if (live.some((a) => a.eventId === row.eventId)) throw p2002('EventDepositAttempt_pending_event');
          if (live.some((a) => a.ownerWallet === row.ownerWallet)) throw p2002('EventDepositAttempt_pending_wallet');
        }
        state.attempts.push(row);
        return copy(row);
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const hits = state.attempts.filter((a) => matches(a, where));
        hits.forEach((a) => Object.assign(a, data));
        return { count: hits.length };
      },
    },
    eventDepositCursor: {
      findUnique: async ({ where }: { where: { eventId: string } }) => {
        const row = state.cursors.find((c) => c.eventId === where.eventId);
        return row ? copy(row) : null;
      },
      upsert: async ({ where, create, update }: { where: { eventId: string }; create: Row; update: Row }) => {
        if (hooks.failCursorUpsert) {
          const error = hooks.failCursorUpsert;
          hooks.failCursorUpsert = null;
          throw error;
        }
        const row = state.cursors.find((c) => c.eventId === where.eventId);
        if (row) return copy(Object.assign(row, update, { updatedAt: new Date() }));
        if (!state.events.some((e) => e.id === create.eventId)) throw p2003('EventDepositCursor_eventId_fkey');
        const made = { backfillCursor: null, ...create, updatedAt: new Date() };
        state.cursors.push(made);
        return copy(made);
      },
      update: async ({ where, data }: { where: { eventId: string }; data: Row }) => {
        const row = state.cursors.find((c) => c.eventId === where.eventId);
        if (!row) throw Object.assign(new Error('Record not found'), { code: 'P2025' });
        return copy(Object.assign(row, data, { updatedAt: new Date() }));
      },
    },
    // Funding from USDC: the quote terms and results, and the stored quote replies.
    studioConversion: {
      findUnique: async ({ where }: { where: Row }) => {
        const row = state.conversions.find((c) => matches(c, where.ownerWallet_requestHash ?? where));
        return row ? copy(row) : null;
      },
      findFirst: async ({ where, orderBy }: { where?: Row; orderBy?: unknown }) => {
        const rows = state.conversions.filter((c) => matches(c, where));
        if (orderBy) rows.sort(newestFirst);
        return rows[0] ? copy(rows[0]) : null;
      },
      findMany: async ({ where, orderBy, take }: { where?: Row; orderBy?: unknown; take?: number } = {}) => {
        const rows = state.conversions.filter((c) => matches(c, where));
        if (orderBy) rows.sort(newestFirst);
        return rows.slice(0, take).map(copy);
      },
      create: async ({ data }: { data: Row }) => {
        const row: Row = {
          id: id(), state: 'QUOTED', requestAliases: [], acknowledgeConversionId: null, actualSourceAtomic: null, feeChargedAtomic: null,
          ledger: null, failureCode: null, resolvedAt: null, createdAt: new Date(), ...data,
        };
        if (!state.events.some((e) => e.id === row.eventId)) throw p2003('StudioConversion_eventId_fkey');
        if (state.conversions.some((c) => c.ownerWallet === row.ownerWallet && (c.requestHash === row.requestHash || c.requestAliases.includes(row.requestHash)))) {
          throw p2002('StudioConversion_ownerWallet_requestHash_key');
        }
        const quoted = state.conversions.filter((c) => c.state === 'QUOTED');
        if (row.state === 'QUOTED' && quoted.some((c) => c.eventId === row.eventId)) throw p2002('StudioConversion_quoted_event');
        if (row.state === 'QUOTED' && quoted.some((c) => c.ownerWallet === row.ownerWallet)) throw p2002('StudioConversion_quoted_wallet');
        if (!(row.destAtomic > 0n && row.estimatedSourceAtomic > 0n && row.sendMaxAtomic >= row.estimatedSourceAtomic && row.networkFeeAtomic > 0n &&
              row.depositFeeAtomic > 0n && row.lookSequence >= 0n && row.lookLedger >= 0 && row.expiresAt > row.quotedAt)) {
          throw new Error('check StudioConversion_amounts');
        }
        state.conversions.push(row);
        return copy(row);
      },
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        const row = state.conversions.find((c) => c.id === where.id);
        if (!row) throw Object.assign(new Error('Record not found'), { code: 'P2025' });
        for (const [key, value] of Object.entries(data)) {
          if (value !== null && typeof value === 'object' && 'push' in (value as Row)) row[key].push((value as Row).push);
          else row[key] = value;
        }
        return copy(row);
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        const hits = state.conversions.filter((c) => matches(c, where));
        hits.forEach((c) => Object.assign(c, data));
        return { count: hits.length };
      },
      deleteMany: async ({ where }: { where?: Row } = {}) => {
        const going = state.conversions.filter((c) => matches(c, where));
        if (going.some((c) => state.attempts.some((a) => a.conversionId === c.id))) throw p2003('EventDepositAttempt_conversionId_fkey');
        state.conversions = state.conversions.filter((c) => !going.includes(c));
        return { count: going.length };
      },
    },
    studioQuoteReply: {
      findUnique: async ({ where }: { where: { ownerWallet_requestHash: Row } }) => {
        const row = state.quoteReplies.find((r) => matches(r, where.ownerWallet_requestHash));
        return row ? copy(row) : null;
      },
      create: async ({ data }: { data: Row }) => {
        if (state.quoteReplies.some((r) => r.ownerWallet === data.ownerWallet && r.requestHash === data.requestHash)) throw p2002('StudioQuoteReply_pkey');
        const row = { errorCode: null, ...data };
        state.quoteReplies.push(row);
        return copy(row);
      },
      deleteMany: async ({ where }: { where?: Row } = {}) => {
        const before = state.quoteReplies.length;
        state.quoteReplies = state.quoteReplies.filter((r) => !matches(r, where));
        return { count: before - state.quoteReplies.length };
      },
    },
    recipient: {
      findFirst: async ({ where }: { where: Row }) => {
        const row = state.recipients.find((r) => matches(r, where));
        return row ? copy(row) : null;
      },
    },
    claimPass: { aggregate: async () => ({ _sum: { reservedAmount: null } }) },
    outbox: {
      findMany: async () => [],
      // A queued payout (the refund route queues one); kept only so a test can look at it.
      create: async ({ data }: { data: Row }) => {
        const job: Row = { id: id(), status: 'PENDING', attempts: 0, createdAt: new Date(), updatedAt: new Date(), lockedAt: null, lastError: null, ...data };
        state.jobs.push(job);
        return copy(job);
      },
    },
  };

  /** A draft project with its ledger row: poolSize gifts of amountAtomic each, nothing funded. */
  function seedProject(fields: { ownerWallet: string | null; amountAtomic?: bigint; poolSize?: number; createdAt?: Date; kind?: string }) {
    const created = fields.createdAt ?? new Date(T0 - 3_600_000);
    const project = {
      id: id(), kind: fields.kind ?? 'QR_EVENT', name: 'Gift night', assetCode: 'XLM', status: 'DRAFT',
      ownerWallet: fields.ownerWallet, createdAt: created, updatedAt: created,
    };
    // The event's window is told by the business clock (the machine's own time): open now, ending in an hour.
    const event = {
      id: id(), projectId: project.id, eventType: 'POOL', poolSize: fields.poolSize ?? 2, amountAtomic: fields.amountAtomic ?? XLM(3),
      fundedAtomic: 0n, paidAtomic: 0n, spentAtomic: 0n, refundedAtomic: 0n,
      depositMemo: 'NG-' + randomBytes(5).toString('hex').toUpperCase(),
      startAt: new Date(Date.now() - 60_000), endAt: new Date(Date.now() + 3_600_000), redemptionEndsAt: new Date(Date.now() + 7_200_000),
      redemptionMode: 'AFTER_EVENT', graceMinutes: 0, metadata: null,
    };
    state.projects.push(project);
    state.events.push(event);
    return { projectId: project.id, eventId: event.id, memo: event.depositMemo, createdAt: project.createdAt };
  }

  return {
    client: client as unknown as PrismaClient,
    hooks,
    seedProject,
    /** True while a transaction is open: no Horizon read may happen then. */
    inTransaction: () => open > 0,
    event: (eventId: string) => state.events.find((e) => e.id === eventId) as Row,
    project: (projectId: string) => state.projects.find((p) => p.id === projectId) as Row,
    deposits: (eventId?: string) => state.deposits.filter((d) => eventId === undefined || d.eventId === eventId),
    attempts: (eventId?: string) => state.attempts.filter((a) => eventId === undefined || a.eventId === eventId),
    conversions: (eventId?: string) => state.conversions.filter((c) => eventId === undefined || c.eventId === eventId),
    quoteReplies: () => state.quoteReplies,
    cursor: (eventId: string) => state.cursors.find((c) => c.eventId === eventId)?.cursor as string | undefined,
    /** Where the unfinished first look goes on reading back from (null once it is done; undefined before any look). */
    backfill: (eventId: string) => state.cursors.find((c) => c.eventId === eventId)?.backfillCursor as string | null | undefined,
    /** Writes straight to the tables, as another API process would. */
    raw: () => state,
    /**
     * Deletes a draft as the delete route does once nothing holds it: its expired reservations, its
     * ledger row (the history cursor goes by its cascade) and the project.
     */
    deleteDraft: (projectId: string) => {
      const event = state.events.find((e) => e.projectId === projectId);
      if (event && (state.deposits.some((d) => d.eventId === event.id) || state.attempts.some((a) => a.eventId === event.id && a.state !== 'EXPIRED'))) {
        throw p2003('a deposit or a reservation still refers to the ledger row');
      }
      state.attempts = state.attempts.filter((a) => a.eventId !== event?.id);
      state.cursors = state.cursors.filter((c) => c.eventId !== event?.id);
      state.events = state.events.filter((e) => e.projectId !== projectId);
      state.projects = state.projects.filter((p) => p.id !== projectId);
    },
    insertAttempt: (data: Row) => client.eventDepositAttempt.create({ data }),
  };
}

export type MemoryDb = ReturnType<typeof memoryDb>;

// ---------------------------------------------------------------------------
// A simulated ledger behind the Horizon reader
// ---------------------------------------------------------------------------

interface Landed {
  hash: string;
  /** The hash of the transaction itself when a fee bump wraps it (Horizon finds it by either). */
  innerHash: string;
  /** The source account and sequence number of the transaction itself (the inner one of a fee bump). */
  source: string;
  sequence: string;
  successful: boolean;
  ledger: number;
  token: bigint;
  closedAtMs: number;
  envelope: string;
  feeCharged: string;
  resultXdr: string;
  involved: string[];
  /** What GET /transactions/{hash}/operations lists for it, when a test says (a conversion's one operation). */
  operations?: unknown[];
}

const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');

/** The result of a one-payment transaction, as the network encodes it. */
export function paymentResultXdr(code: 'success' | 'underfunded' | 'no_destination', fee = '100'): string {
  const payment =
    code === 'success' ? xdr.PaymentResult.paymentSuccess()
      : code === 'underfunded' ? xdr.PaymentResult.paymentUnderfunded()
        : xdr.PaymentResult.paymentNoDestination();
  const results = [xdr.OperationResult.opInner(xdr.OperationResultTr.payment(payment))];
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString(fee),
    result: code === 'success' ? xdr.TransactionResultResult.txSuccess(results) : xdr.TransactionResultResult.txFailed(results),
    ext: new xdr.TransactionResultExt(0),
  }).toXDR('base64');
}

/** The reader's methods: what a test can count, hold back, fail or damage. */
export type ReaderMethod = keyof HorizonReader;

export function fakeHorizon(db?: MemoryDb) {
  const chain = {
    ledger: 1000,
    closedAtMs: T0 - 5_000,
    /** When each ledger closed. */
    closes: new Map<number, number>([[1000, T0 - 5_000]]),
    /**
     * An account as a lagging Horizon instance still sees it: this sequence number, in an answer that
     * names this ledger. Unset: the account as it is, in an answer that names the newest ledger.
     */
    staleAccounts: new Map<string, { sequence: string; ledger: number }>(),
    /** False: the account answer comes without the header that names its ledger. */
    namesItsLedger: true,
    /** False: this Horizon does not hold the ledgers asked for by number (404). */
    holdsLedgers: true,
    /** Rewrites a transaction record on its way out of a history listing (a doctored or damaged answer). */
    rewrite: null as null | ((record: Row) => Row),
    /** Transactions (by hash) that this Horizon does not show yet, by lookup or in a listing: a lagging instance, a cached 404. */
    unseen: new Set<string>(),
    /** history_elder_ledger of the root answer, and when that ledger closed. */
    elder: 1,
    elderClosedAtMs: Date.parse('2015-09-30T16:46:54Z'),
    /** What the root answer says its newest ledger is, when it should differ from the chain. */
    rootLatest: null as number | null,
    baseFee: '100',
    /** Like a real Horizon: an account it has never seen has no history resource (404), not an empty list. */
    unknownAccountIs404: true,
    txs: [] as Landed[],
    accounts: new Map<string, Row>(),
  };
  const calls: Array<{ method: ReaderMethod; args: unknown[] }> = [];
  /** What a method does instead of answering, until removed. */
  const faults = new Map<ReaderMethod, (...args: any[]) => unknown>();
  /** Runs before a method answers (used to hold an answer back, or to change the world meanwhile). */
  const before = new Map<ReaderMethod, (...args: any[]) => unknown>();
  /** Horizon reads made while a database transaction was open (rule 1 forbids every one). */
  const readsInsideTransaction: string[] = [];

  const tokenOf = (ledger: number, order = 1) => (BigInt(ledger) << 32n) | (BigInt(order) << 12n);
  const ledgerJson = (sequence: number, closedAtMs: number) => ({
    id: sha256('ledger:' + sequence), paging_token: (BigInt(sequence) << 32n).toString(), hash: sha256('ledger:' + sequence),
    sequence, closed_at: iso(closedAtMs), base_fee_in_stroops: Number(chain.baseFee), base_reserve_in_stroops: 5_000_000,
  });
  const txJson = (tx: Landed): Row => ({
    id: tx.hash, paging_token: tx.token.toString(), successful: tx.successful, hash: tx.hash, ledger: tx.ledger,
    created_at: iso(tx.closedAtMs), fee_charged: tx.feeCharged, envelope_xdr: tx.envelope, result_xdr: tx.resultXdr,
    source_account: tx.source, source_account_sequence: tx.sequence,
    // A fee bump is listed under its own hash and names the transaction inside it.
    ...(tx.innerHash === tx.hash ? {} : { inner_transaction: { hash: tx.innerHash }, fee_bump_transaction: { hash: tx.hash } }),
  });
  /** The account as this Horizon answers it now, and the ledger its answer names. */
  const accountView = (address: string) => {
    const account = chain.accounts.get(address);
    if (!account) return null;
    const stale = chain.staleAccounts.get(address);
    // A copy, as an HTTP answer is: what lands later does not change an answer already given.
    return { body: structuredClone(stale ? { ...account, sequence: stale.sequence } : account), latestLedger: stale?.ledger ?? chain.ledger };
  };

  async function answer<T>(method: ReaderMethod, args: unknown[], produce: () => T): Promise<T> {
    calls.push({ method, args });
    if (db?.inTransaction()) readsInsideTransaction.push(method);
    await before.get(method)?.(...args);
    const fault = faults.get(method);
    if (fault) return fault(...args) as T;
    return produce();
  }

  const reader: HorizonReader = {
    transaction: (hash) => answer('transaction', [hash], () => {
      const tx = chain.txs.find((t) => (t.hash === hash || t.innerHash === hash) && !chain.unseen.has(t.hash));
      return tx ? txJson(tx) : null;
    }),
    newestLedger: () => answer('newestLedger', [], () => ({ _embedded: { records: [ledgerJson(chain.ledger, chain.closedAtMs)] } })),
    oldestLedger: () => answer('oldestLedger', [], () => ({ _embedded: { records: [ledgerJson(chain.elder, chain.elderClosedAtMs)] } })),
    root: () => answer('root', [], () => ({
      horizon_version: 'test', history_latest_ledger: chain.rootLatest ?? chain.ledger, history_elder_ledger: chain.elder,
      network_passphrase: NETWORK,
    })),
    account: (address) => answer('account', [address], () => accountView(address)?.body ?? null),
    accountWithLedger: (address) => answer('accountWithLedger', [address], () => {
      // The server's own helper treats an account answer that does not name its ledger as no answer.
      if (!chain.namesItsLedger) throw new HorizonUnavailableError();
      return accountView(address);
    }),
    ledger: (sequence) => answer('ledger', [sequence], () => {
      const closedAtMs = chain.closes.get(sequence);
      if (closedAtMs === undefined || !chain.holdsLedgers) throw new HorizonUnavailableError(); // a ledger this Horizon does not hold is no answer
      return ledgerJson(sequence, closedAtMs);
    }),
    accountTransactions: (address, query: HistoryQuery) => answer('accountTransactions', [address, query], () => {
      const own = chain.txs.filter((t) =>
        (t.successful || query.includeFailed === true) && t.involved.includes(address) && !chain.unseen.has(t.hash));
      if (own.length === 0 && !chain.accounts.has(address) && chain.unknownAccountIs404) return 'not_found' as const;
      const cursor = query.cursor === undefined ? null : BigInt(query.cursor);
      const ordered = query.order === 'asc'
        ? own.filter((t) => cursor === null || t.token > cursor)
        : [...own].reverse().filter((t) => cursor === null || t.token < cursor);
      return { _embedded: { records: ordered.slice(0, query.limit).map(txJson).map((record) => chain.rewrite?.(record) ?? record) } };
    }),
    feeStats: () => answer('feeStats', [], () => ({ last_ledger: String(chain.ledger), last_ledger_base_fee: chain.baseFee })),
    transactionOperations: (hash) => answer('transactionOperations', [hash], () => {
      const tx = chain.txs.find((t) => (t.hash === hash || t.innerHash === hash) && !chain.unseen.has(t.hash));
      return tx ? { _embedded: { records: tx.operations ?? [] } } : null;
    }),
  };

  /** An account with this much XLM and nothing else. */
  function fund(address: string, xlm: string, fields: Row = {}) {
    chain.accounts.set(address, {
      id: address, account_id: address, sequence: '4294967296', subentry_count: 0, num_sponsoring: 0, num_sponsored: 0,
      balances: [{ asset_type: 'native', balance: xlm, buying_liabilities: '0.0000000', selling_liabilities: '0.0000000' }],
      ...fields,
    });
  }

  /** Closes an empty ledger at this real time. */
  function closeLedger(closedAtMs: number) {
    chain.ledger += 1;
    chain.closedAtMs = closedAtMs;
    chain.closes.set(chain.ledger, closedAtMs);
  }

  /** Puts a transaction on the ledger, in a new ledger closing 5 s after the last unless told when. */
  function land(
    tx: Transaction | FeeBumpTransaction,
    options: { successful?: boolean; resultXdr?: string; closedAtMs?: number; feeCharged?: string; operations?: unknown[] } = {}
  ) {
    closeLedger(options.closedAtMs ?? chain.closedAtMs + 5_000);
    const inner = 'innerTransaction' in tx ? tx.innerTransaction : tx;
    const successful = options.successful ?? true;
    const feeCharged = options.feeCharged ?? '100';
    const destinations = inner.operations.flatMap((op) => ('destination' in op ? [op.destination as string] : []));
    const record: Landed = {
      hash: tx.hash().toString('hex'),
      innerHash: inner.hash().toString('hex'),
      source: inner.source,
      sequence: inner.sequence,
      successful,
      ledger: chain.ledger,
      token: tokenOf(chain.ledger),
      closedAtMs: chain.closedAtMs,
      envelope: tx.toXDR(),
      feeCharged,
      resultXdr: options.resultXdr ?? paymentResultXdr(successful ? 'success' : 'underfunded', feeCharged),
      involved: [inner.source, ...destinations],
      ...(options.operations ? { operations: options.operations } : {}),
    };
    chain.txs.push(record);
    const account = chain.accounts.get(inner.source);
    if (account) account.sequence = inner.sequence;
    // An account that says in which ledger it last changed (as the simulator's does) keeps saying so.
    for (const address of record.involved) {
      const touched = chain.accounts.get(address);
      if (touched && 'last_modified_ledger' in touched) touched.last_modified_ledger = chain.ledger;
    }
    return record;
  }

  return {
    reader, chain, calls, faults, before, readsInsideTransaction, fund, closeLedger, land, accountView, ledgerJson,
    /** How many times each reader method was asked since the last reset. */
    asked: (method: ReaderMethod) => calls.filter((c) => c.method === method).length,
    pages: () => calls.filter((c) => c.method === 'accountTransactions').map((c) => c.args[1] as HistoryQuery),
    forget: () => { calls.length = 0; },
    tokenOf,
  };
}

export type FakeHorizon = ReturnType<typeof fakeHorizon>;

/** A Horizon answer that never came. */
export const timeout = () => { throw new HorizonUnavailableError(); };

let sequence = 5_000_000;

/** A payment as a wallet would build it outside the reservation (unsigned unless a signer is given). */
export function payment(input: { from: string; to: string; memo?: string; stroops?: bigint; signer?: Keypair; maxTime?: number; sequence?: string }) {
  // With a sequence given, the transaction carries exactly that number (the account stood one below it).
  const account = input.sequence === undefined ? String(sequence++) : (BigInt(input.sequence) - 1n).toString();
  const builder = new TransactionBuilder(new Account(input.from, account), {
    fee: '100', networkPassphrase: NETWORK, timebounds: { minTime: 0, maxTime: input.maxTime ?? 0 },
  }).addOperation(Operation.payment({ destination: input.to, asset: Asset.native(), amount: xlmText(input.stroops ?? XLM(6)) }));
  if (input.memo !== undefined) builder.addMemo(Memo.text(input.memo));
  const tx = builder.build();
  if (input.signer) tx.sign(input.signer);
  return tx;
}
