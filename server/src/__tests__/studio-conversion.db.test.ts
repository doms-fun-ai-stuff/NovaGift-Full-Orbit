import './setup';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomBytes } from 'node:crypto';
import { Keypair, TransactionBuilder, type Operation, type Transaction } from '@stellar/stellar-sdk';
import type { PrismaClient } from '@prisma/client';
import { NETWORK, SIM, T0, XLM, config, conversionResultXdr, distribution, issuer } from './helpers/conversion-sim.js';
import { fakeHorizon, xlmText, type ReaderMethod } from './helpers/deposit-attempt-sim.js';

// Funding from USDC on a real PostgreSQL: what only the database can prove. A conversion and a deposit
// can never both be PREPARED for one project or one wallet (the reservation's two partial unique
// indexes, across both routes, two API processes and a restart); the event row lock is free while a
// quote or a prepare waits for Horizon; the trigger of migration 20261224120000_studio_usdc_funding
// completes a conversion with its deposit, and a rollback undoes it; no request of the funding flow
// writes the project row. Horizon is the substituted reader over a small simulated ledger; the
// simulator's own answers come over a stubbed fetch.
// Gate: RUN_DB_TESTS=true with DATABASE_URL on a disposable, migrated database.
const RUN_DB_TESTS = process.env.RUN_DB_TESTS === 'true';
vi.setConfig({ testTimeout: 30_000 });

const HOUR = 3_600_000;
const unique = () => randomBytes(6).toString('hex');
const cuid = () => 'c' + randomBytes(12).toString('hex');
const hash = () => randomBytes(32).toString('hex');
type Ledger = ReturnType<typeof fakeHorizon>;

let prisma: PrismaClient;
let other: PrismaClient;
let newClient: () => PrismaClient;
let lib: typeof import('../lib/studio-conversion.js');
let reservation: typeof import('../lib/deposit-attempt.js');
let funding: typeof import('../lib/funding.js');

beforeAll(async () => {
  if (!RUN_DB_TESTS) return;
  const { PrismaClient } = await import('@prisma/client');
  newClient = () => new PrismaClient();
  prisma = newClient();
  other = newClient();
  lib = await import('../lib/studio-conversion.js');
  reservation = await import('../lib/deposit-attempt.js');
  funding = await import('../lib/funding.js');
});
afterAll(async () => {
  if (!RUN_DB_TESTS) return;
  await prisma.$disconnect();
  await other.$disconnect();
});

/** The simulator's own answers over fetch; a test can hold one back. */
const market = { before: new Map<string, () => Promise<void> | void>() };
beforeEach(() => {
  market.before.clear();
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.origin === SIM && url.pathname === '/health') {
      await market.before.get('health')?.();
      return json({ ok: true, role: 'sim-horizon', networkPassphrase: NETWORK, usdcIssuer: issuer });
    }
    if (url.origin === SIM && url.pathname === '/paths/strict-receive') {
      await market.before.get('paths')?.();
      const due = BigInt((url.searchParams.get('destination_amount') ?? '0').replace('.', ''));
      return json({ _embedded: { records: [{
        source_asset_type: 'credit_alphanum4', source_asset_code: 'USDC', source_asset_issuer: issuer, source_amount: xlmText(due / 4n),
        destination_asset_type: 'native', destination_amount: xlmText(due), path: [],
      }] } });
    }
    throw new Error('no network in database tests');
  }));
});

/** A Studio draft with its ledger row: two 3 XLM gifts, nothing funded, open now. */
async function project(ownerWallet: string) {
  const row = await prisma.project.create({
    data: { id: cuid(), kind: 'QR_EVENT', name: 'Conversion ' + unique(), assetCode: 'XLM', budget: '6', status: 'DRAFT', ownerWallet },
  });
  const event = await prisma.qrEvent.create({
    data: {
      projectId: row.id, startAt: new Date(Date.now() - 60_000), endAt: new Date(Date.now() + HOUR), eventType: 'POOL', poolSize: 2, amountAtomic: XLM(3),
      depositMemo: 'NG-' + unique().toUpperCase().slice(0, 10),
    },
  });
  return { projectId: row.id, eventId: event.id, ownerWallet, memo: event.depositMemo as string, createdAt: row.createdAt };
}
type Draft = Awaited<ReturnType<typeof project>>;

/** An owner with 100 XLM and 500 USDC on the simulated ledger. */
function wallet(ledger: Ledger) {
  const keys = Keypair.random();
  ledger.fund(keys.publicKey(), '100.0000000', {
    balances: [
      { asset_type: 'native', balance: '100.0000000', buying_liabilities: '0.0000000', selling_liabilities: '0.0000000' },
      { asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance: '500.0000000', buying_liabilities: '0.0000000', selling_liabilities: '0.0000000', is_authorized: true },
    ],
    subentry_count: 1,
  });
  return keys;
}

/** One API process: its own database client, the shared ledger, a clock. */
function api(db: PrismaClient, ledger: Ledger, clock = () => T0, paced = false) {
  const deps = { db, horizon: ledger.reader, clock, ...(paced ? {} : { lookIntervalMs: 0, heldLookupIntervalMs: 0 }) };
  const scope = async (p: Draft) => {
    const row = await db.project.findUniqueOrThrow({ where: { id: p.projectId }, include: { qrEvent: true } });
    const { qrEvent, ...rest } = row;
    return { project: rest, event: qrEvent!, wallet: p.ownerWallet };
  };
  const projectScope = (p: Draft) => ({
    project: { id: p.projectId, ownerWallet: p.ownerWallet, createdAt: p.createdAt }, eventId: p.eventId, distributionAddress: distribution.publicKey(),
  });
  return {
    quote: async (p: Draft, key = 'quote-' + unique() + '-key') =>
      lib.quoteConversion({ ...(await scope(p)), key, body: { expectedDueAtomic: XLM(6).toString(), sourceAsset: { code: 'USDC', issuer } } }, deps),
    prepare: async (p: Draft, attemptId: string, key = 'window-A-key') => lib.prepareConversion({ ...(await scope(p)), attemptId, key, body: {} }, deps),
    confirm: async (p: Draft, attemptId: string, key?: string) => lib.confirmConversion({ ...(await scope(p)), attemptId, key, body: {} }, deps),
    deposit: (p: Draft, key = 'window-A-key') => reservation.prepareDeposit({ ...projectScope(p), idempotencyKey: key, expectedDueAtomic: XLM(6) }, deps),
    check: (p: Draft) => reservation.reconcileProject(projectScope(p), deps),
    funding: async (p: Draft) => {
      const s = await scope(p);
      return lib.ownerFunding(db, s.project, s.event, p.ownerWallet) as Promise<Record<string, any>>;
    },
  };
}

/** The owner signs a prepared conversion and the network applies it. */
function convert(ledger: Ledger, owner: Keypair, xdrText: string) {
  const tx = TransactionBuilder.fromXDR(xdrText, NETWORK) as Transaction;
  const op = tx.operations[0] as Operation.PathPaymentStrictReceive;
  const dest = BigInt(op.destAmount.replace('.', ''));
  tx.sign(owner);
  return ledger.land(tx, {
    resultXdr: conversionResultXdr(owner.publicKey(), dest, 'success'),
    operations: [{
      type: 'path_payment_strict_receive', transaction_hash: tx.hash().toString('hex'), transaction_successful: true, source_account: owner.publicKey(),
      from: owner.publicKey(), to: owner.publicKey(), asset_type: 'native', amount: op.destAmount, source_max: op.sendMax, source_amount: xlmText(dest / 4n),
      source_asset_type: 'credit_alphanum4', source_asset_code: 'USDC', source_asset_issuer: issuer, path: [],
    }],
  });
}
function pay(ledger: Ledger, owner: Keypair, xdrText: string) {
  const tx = TransactionBuilder.fromXDR(xdrText, NETWORK) as Transaction;
  tx.sign(owner);
  return ledger.land(tx);
}

const rowsOf = (where: { eventId?: string; ownerWallet?: string }) =>
  prisma.eventDepositAttempt.findMany({ where, orderBy: { createdAt: 'asc' } }).then((rows) => rows.map((row) => [row.kind, row.state]));
const noTransaction = (body: Record<string, unknown>) => {
  expect(Object.keys(body)).not.toContain('xdr');
  expect(JSON.stringify(body)).not.toMatch(/AAAA[A-Za-z0-9+/=]{40,}/);
};

/** Holds every request at one of the named reads until that many wait there, then lets them all go at once. */
function meetAt(ledger: Ledger, methods: ReaderMethod[], parties: number) {
  let waiting = 0;
  let open!: () => void;
  const all = new Promise<void>((resolve) => (open = resolve));
  for (const method of methods) {
    ledger.before.set(method, async () => {
      waiting += 1;
      if (waiting >= parties) open();
      await all;
    });
  }
}

/** SELECT ... FOR UPDATE NOWAIT fails at once when the row is locked: it never waits. */
const lockAndRelease = (eventId: string) =>
  other.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "QrEvent" WHERE "id" = ${eventId} FOR UPDATE NOWAIT`;
    expect(rows.map((row) => row.id)).toEqual([eventId]);
  });

/** Runs one request while its answer from one read is held back; while it is held, the event row is locked and released elsewhere. */
async function heldAt<T>(hold: (waiter: () => Promise<void>) => void, release: () => void, send: () => Promise<T>, eventId: string): Promise<T> {
  let arrived!: () => void;
  const waiting = new Promise<void>((resolve) => (arrived = resolve));
  let go!: () => void;
  const held = new Promise<void>((resolve) => (go = resolve));
  let once = false;
  hold(async () => {
    if (once) return;
    once = true;
    arrived();
    await held;
  });
  const pending = send();
  await waiting;
  try {
    await lockAndRelease(eventId);
    await lockAndRelease(eventId);
  } finally {
    go();
    release();
  }
  return pending;
}

describe.skipIf(!RUN_DB_TESTS)('a conversion and a deposit can never both be PREPARED, on a real database', () => {
  it('for one project, in either order, and after a restart: the second route gets no transaction', async () => {
    // Conversion first.
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const before = newClient();
    let conversionXdr: string;
    try {
      const process1 = api(before, ledger);
      const quote = await process1.quote(p);
      expect(quote.status).toBe(201);
      const prepared = await process1.prepare(p, (quote.body.attempt as Record<string, any>).id);
      expect(prepared.status).toBe(200);
      conversionXdr = prepared.body.xdr as string;
    } finally {
      await before.$disconnect(); // the process is gone, with everything it held in memory
    }
    const after = newClient();
    try {
      const process2 = api(after, ledger);
      for (const key of ['window-A-key', 'window-B-key']) {
        const deposit = await process2.deposit(p, key);
        expect([deposit.status, deposit.body.error, (deposit.body.attempt as Record<string, any>).kind]).toEqual([409, 'funding_in_progress', 'CONVERSION']);
        noTransaction(deposit.body);
      }
      expect(await rowsOf({ eventId: p.eventId })).toEqual([['CONVERSION', 'PREPARED']]);
      // The database itself refuses a second PREPARED row for the project, whatever its kind.
      const direct = after.eventDepositAttempt.create({ data: {
        eventId: p.eventId, ownerWallet: Keypair.random().publicKey(), network: NETWORK, keyHash: hash(), txHash: hash(), unsignedXdr: 'AAAA',
        sequence: 5n, amountAtomic: XLM(6), feeAtomic: 100n, validUntil: new Date(T0 + 120_000),
      } });
      await expect(direct).rejects.toMatchObject({ code: 'P2002' });
      expect(conversionXdr.length).toBeGreaterThan(40);
    } finally {
      await after.$disconnect();
    }

    // Deposit first.
    const owner2 = wallet(ledger);
    const q = await project(owner2.publicKey());
    const one = api(prisma, ledger);
    const deposit = await one.deposit(q);
    expect(deposit.status).toBe(200);
    const restarted = newClient();
    try {
      const two = api(restarted, ledger);
      const quote = await two.quote(q);
      expect([quote.status, quote.body.error, (quote.body.attempt as Record<string, any>).kind]).toEqual([409, 'funding_in_progress', 'DEPOSIT']);
      noTransaction(quote.body);
      expect(await prisma.studioConversion.count({ where: { eventId: q.eventId } })).toBe(0);
    } finally {
      await restarted.$disconnect();
    }
    expect(await rowsOf({ eventId: q.eventId })).toEqual([['DEPOSIT', 'PREPARED']]);
  });

  it('for one project, a conversion and a deposit prepared at the same moment by two API processes: exactly one transaction', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const first = newClient();
    const second = newClient();
    try {
      const a = api(first, ledger);
      const b = api(second, ledger);
      const quote = await a.quote(p);
      expect(quote.status).toBe(201);
      // Both have read everything they need and are about to reserve: only the database decides.
      meetAt(ledger, ['accountWithLedger', 'feeStats'], 2);
      const answers = await Promise.all([a.prepare(p, (quote.body.attempt as Record<string, any>).id), b.deposit(p, 'window-B-key')]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
      const lost = answers.find((answer) => answer.status === 409)!;
      const won = answers.find((answer) => answer.status === 200)!;
      noTransaction(lost.body);
      expect(JSON.stringify(lost.body)).not.toContain(won.body.xdr as string);
      const rows = await prisma.eventDepositAttempt.findMany({ where: { eventId: p.eventId } });
      expect(rows.map((row) => [row.state, row.unsignedXdr])).toEqual([['PREPARED', won.body.xdr]]);
      // Whichever won, the conversion's own state agrees with the row.
      const conversion = await prisma.studioConversion.findFirstOrThrow({ where: { eventId: p.eventId } });
      expect(conversion.state).toBe(rows[0].kind === 'CONVERSION' ? 'PREPARED' : 'EXPIRED');
    } finally {
      await first.$disconnect();
      await second.$disconnect();
    }
  });

  it('for one wallet with two projects, a conversion for one and a deposit for the other at the same moment: exactly one transaction', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const q = await project(owner.publicKey());
    const first = newClient();
    const second = newClient();
    try {
      const a = api(first, ledger);
      const b = api(second, ledger);
      const quote = await a.quote(p);
      expect(quote.status).toBe(201);
      meetAt(ledger, ['accountWithLedger', 'feeStats'], 2);
      const answers = await Promise.all([a.prepare(p, (quote.body.attempt as Record<string, any>).id), b.deposit(q, 'window-B-key')]);
      expect(answers.map((answer) => answer.status).sort()).toEqual([200, 409]);
      noTransaction(answers.find((answer) => answer.status === 409)!.body);
      const rows = await prisma.eventDepositAttempt.findMany({ where: { ownerWallet: owner.publicKey(), state: 'PREPARED' } });
      expect(rows.length).toBe(1);
      expect(rows[0].unsignedXdr).toBe(answers.find((answer) => answer.status === 200)!.body.xdr);
    } finally {
      await first.$disconnect();
      await second.$disconnect();
    }
  });
});

describe.skipIf(!RUN_DB_TESTS)('two windows never convert twice for one amount due, on a real database with two API processes', () => {
  /** This client, except that its next read for a live quote waits for something another process does first. */
  function beforeTheLiveQuote(db: PrismaClient, run: () => Promise<void>): PrismaClient {
    let done = false;
    const bound = (target: object, name: string | symbol) => {
      const value = Reflect.get(target, name) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    };
    const conversions = new Proxy(db.studioConversion, {
      get: (target, name) => name !== 'findFirst' ? bound(target, name) : async (args: { where?: { state?: string } }) => {
        if (args.where?.state === 'QUOTED' && !done) {
          done = true;
          await run();
        }
        return target.findFirst(args as never);
      },
    });
    return new Proxy(db, { get: (target, name) => (name === 'studioConversion' ? conversions : bound(target, name)) });
  }
  const id = (answer: { body: Record<string, unknown> }) => (answer.body.attempt as Record<string, any>).id as string;
  const statesOf = (p: Draft) => prisma.studioConversion.findMany({ where: { eventId: p.eventId }, orderBy: { createdAt: 'asc' } }).then((rows) => rows.map((row) => row.state));

  it('window A prepares, or even converts, while window B is being quoted by another process: B is told so and gets no second quote', async () => {
    for (const lands of [false, true]) {
      const ledger = fakeHorizon();
      const owner = wallet(ledger);
      const p = await project(owner.publicKey());
      const a = api(prisma, ledger);
      const first = await a.quote(p);
      expect(first.status).toBe(201);
      let xdr = '';
      const b = api(beforeTheLiveQuote(other, async () => { xdr = (await a.prepare(p, id(first), 'window-A-key')).body.xdr as string; }), ledger);
      market.before.set('paths', async () => {
        market.before.delete('paths');
        if (!lands) return;
        convert(ledger, owner, xdr);
        expect(((await a.confirm(p, id(first), 'window-A-key')).body.attempt as Record<string, any>).state).toBe('CONVERTED');
      });
      const second = await b.quote(p);
      expect(xdr.length).toBeGreaterThan(40); // A was given its transaction after B's own check for a pending one
      expect([lands, second.status, second.body.error]).toEqual([lands, 409, lands ? 'conversion_awaiting_deposit' : 'conversion_pending']);
      expect(id(second)).toBe(id(first));
      noTransaction(second.body);
      expect(await statesOf(p)).toEqual([lands ? 'CONVERTED' : 'PREPARED']);
      expect((await rowsOf({ eventId: p.eventId })).length).toBe(1);
    }
  });

  it('a second quote that is there all the same (written by hand) prepares nothing in the other process, once its look finds that the first conversion landed', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const a = api(prisma, ledger);
    const first = await a.quote(p);
    convert(ledger, owner, (await a.prepare(p, id(first), 'window-A-key')).body.xdr as string); // it landed, and nobody confirmed it
    const terms = await prisma.studioConversion.findUniqueOrThrow({ where: { id: id(first) } });
    const second = await prisma.studioConversion.create({
      data: { ...terms, id: undefined, createdAt: undefined, state: 'QUOTED', requestHash: hash(), quotedAt: new Date(Date.now() - 1_000), expiresAt: new Date(Date.now() + 60_000) },
    });
    const late = api(other, ledger, () => T0 + 40_000); // past A's limit and its margin
    const answer = await late.prepare(p, second.id, 'window-B-key');
    expect([answer.status, answer.body.error, id(answer)]).toEqual([409, 'conversion_awaiting_deposit', id(first)]);
    noTransaction(answer.body);
    expect(await rowsOf({ eventId: p.eventId })).toEqual([['CONVERSION', 'VERIFIED']]); // one conversion, ever
  });
});

describe.skipIf(!RUN_DB_TESTS)('a sequence number the wallet has used meanwhile for another project, on a real database with two API processes', () => {
  it.each(['conversion', 'deposit'])('a slow %s, while the other process reserves, lands and settles the other route: it is built on the next number', async (slow) => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const q = await project(owner.publicKey());
    const quick = api(other, ledger);
    const quote = await quick.quote(p);
    const id = (quote.body.attempt as Record<string, any>).id as string;
    const convertIt = async (from: ReturnType<typeof api>, key: string) => {
      const answer = await from.prepare(p, id, key);
      expect([answer.status, answer.body.error]).toEqual([200, undefined]);
      return answer.body.xdr as string;
    };
    let used = 0n;
    const meanwhile = async () => {
      const xdr = slow === 'conversion' ? (await quick.deposit(q, 'window-B-key')).body.xdr as string : await convertIt(quick, 'window-B-key');
      used = BigInt((TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction).sequence);
      if (slow === 'conversion') {
        pay(ledger, owner, xdr);
        expect((await quick.check(q)).body).toMatchObject({ recorded: 1, attempt: null });
      } else {
        convert(ledger, owner, xdr);
        expect(((await quick.confirm(p, id, 'window-B-key')).body.attempt as Record<string, any>).state).toBe('CONVERTED');
      }
    };
    // Right before the slow request begins its reserving transaction: after every read of its first round.
    let begun = false;
    const client = new Proxy(prisma, { get: (target, name) => {
      const value = Reflect.get(target, name) as unknown;
      if (name !== '$transaction') return typeof value === 'function' ? value.bind(target) : value;
      return async (...args: unknown[]) => {
        if (!begun) {
          begun = true;
          await meanwhile();
        }
        return (value as (...args: unknown[]) => Promise<unknown>).apply(target, args);
      };
    } });
    const one = api(client, ledger);
    const xdr = slow === 'conversion' ? await convertIt(one, 'window-A-key') : (await one.deposit(q, 'window-A-key')).body.xdr as string;
    expect(used).toBeGreaterThan(0n);
    expect(BigInt((TransactionBuilder.fromXDR(xdr, NETWORK) as Transaction).sequence)).toBe(used + 1n);
    const rows = await prisma.eventDepositAttempt.findMany({ where: { ownerWallet: owner.publicKey() }, orderBy: { sequence: 'asc' } });
    expect(rows.map((row) => [row.kind, row.state, row.sequence])).toEqual(slow === 'conversion'
      ? [['DEPOSIT', 'VERIFIED', used], ['CONVERSION', 'PREPARED', used + 1n]]
      : [['CONVERSION', 'VERIFIED', used], ['DEPOSIT', 'PREPARED', used + 1n]]);
  });
});

describe.skipIf(!RUN_DB_TESTS)('the same between the last check of the reserving transaction and its insert, on a real database with two API processes', () => {
  /** This client, with something done by another process right before it inserts its next transaction's row, inside its open transaction. */
  function beforeTheInsert(db: PrismaClient, run: () => Promise<void>): PrismaClient {
    let done = false;
    const bound = (target: object, name: string | symbol) => {
      const value = Reflect.get(target, name) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    };
    const attempts = (table: object) => new Proxy(table, {
      get: (target, name) => name !== 'create' ? bound(target, name) : async (args: unknown) => {
        if (!done) {
          done = true;
          await run();
        }
        return (Reflect.get(target, 'create') as (args: unknown) => Promise<unknown>).call(target, args);
      },
    });
    return new Proxy(db, {
      get: (target, name) => name !== '$transaction' ? bound(target, name) : (work: (tx: unknown) => Promise<unknown>, options?: object) =>
        target.$transaction((tx) => work(new Proxy(tx, { get: (inner, key) => (key === 'eventDepositAttempt' ? attempts(inner.eventDepositAttempt) : bound(inner, key)) })), { timeout: 20_000, ...options }),
    });
  }

  it('the other project\'s deposit is reserved, lands and is settled there: the conversion is built on the next number', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const q = await project(owner.publicKey());
    const quick = api(other, ledger);
    const id = ((await quick.quote(p)).body.attempt as Record<string, any>).id as string;
    let used = 0n;
    const slow = api(beforeTheInsert(prisma, async () => {
      const deposit = await quick.deposit(q, 'window-B-key');
      expect([deposit.status, deposit.body.error]).toEqual([200, undefined]);
      used = BigInt(pay(ledger, owner, deposit.body.xdr as string).sequence);
      expect((await quick.check(q)).body).toMatchObject({ recorded: 1, attempt: null });
    }), ledger);
    const answer = await slow.prepare(p, id);
    expect([answer.status, answer.body.error]).toEqual([200, undefined]);
    expect(used).toBeGreaterThan(0n);
    expect(BigInt((TransactionBuilder.fromXDR(answer.body.xdr as string, NETWORK) as Transaction).sequence)).toBe(used + 1n);
    const rows = await prisma.eventDepositAttempt.findMany({ where: { ownerWallet: owner.publicKey() }, orderBy: { sequence: 'asc' } });
    expect(rows.map((row) => [row.kind, row.state, row.sequence])).toEqual([['DEPOSIT', 'VERIFIED', used], ['CONVERSION', 'PREPARED', used + 1n]]);
  });
});

describe.skipIf(!RUN_DB_TESTS)('whether a live quote still holds, on a real database', () => {
  it('is asked under the event row lock: a change that is about to commit there decides, not what the asking request has read', async () => {
    const ledger = fakeHorizon();
    const p = await project(wallet(ledger).publicKey());
    const quote = await api(other, ledger).quote(p); // for the 6 XLM due
    const id = (quote.body.attempt as Record<string, any>).id as string;
    await prisma.qrEvent.update({ where: { id: p.eventId }, data: { fundedAtomic: XLM(1) } }); // 5 XLM due
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let changed!: () => void;
    const isChanged = new Promise<void>((resolve) => (changed = resolve));
    const refunding = other.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "QrEvent" WHERE "id" = ${p.eventId} FOR UPDATE`;
      await tx.qrEvent.update({ where: { id: p.eventId }, data: { refundedAtomic: XLM(1) } }); // 6 XLM due again
      changed();
      await held;
    }, { timeout: 15_000 });
    await isChanged;
    let done = false;
    const asked = api(prisma, ledger).quote(p).then((answer) => { done = true; return answer; });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(done).toBe(false); // it has read that 5 XLM are due, and waits for the lock
    release();
    await refunding;
    const answer = await asked;
    expect([answer.status, answer.body.error, (answer.body.funding as Record<string, any>).shortfallAtomic]).toEqual([409, 'funding_changed', '60000000']);
    expect((await prisma.studioConversion.findUniqueOrThrow({ where: { id } })).state).toBe('QUOTED');
  });
});

describe.skipIf(!RUN_DB_TESTS)('an abandoned quote for project A, then a quote for B, on a real database', () => {
  it('A\'s quote ran out and nobody opened A again: B is quoted, by another API process, and can be prepared', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const a = await project(owner.publicKey());
    const b = await project(owner.publicKey());
    const first = await api(prisma, ledger).quote(a);
    expect(first.status).toBe(201);
    const early = await api(other, ledger).quote(b);
    expect([early.status, early.body.error, early.body.otherProjectId]).toEqual([409, 'conversion_pending', a.projectId]);
    // Its 30 seconds are over (the row is dated back; the business clock of this suite is the real one).
    await prisma.studioConversion.updateMany({ where: { eventId: a.eventId }, data: { quotedAt: new Date(Date.now() - 86_430_000), expiresAt: new Date(Date.now() - 86_400_000) } });
    const second = await api(other, ledger).quote(b);
    expect([second.status, second.body.error]).toEqual([201, undefined]);
    expect((await api(other, ledger).prepare(b, (second.body.attempt as Record<string, any>).id)).status).toBe(200);
    expect((await prisma.studioConversion.findFirstOrThrow({ where: { eventId: a.eventId } })).state).toBe('EXPIRED');
  });
});

describe.skipIf(!RUN_DB_TESTS)('a quote on terms that moved while its price was read, on a real database', () => {
  it('the other process records the whole payment meanwhile: nothing is due, and nothing is stored that would block the wallet\'s next project', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const next = await project(owner.publicKey());
    market.before.set('paths', async () => {
      market.before.delete('paths');
      await funding.recordDeposit(other, p.eventId, { txHash: hash(), source: owner.publicKey(), amountAtomic: XLM(6), ledger: 7020 });
    });
    const answer = await api(prisma, ledger).quote(p);
    expect([answer.status, answer.body.error, (answer.body.funding as Record<string, any>)?.shortfallAtomic]).toEqual([409, 'nothing_due', '0']);
    expect(await prisma.studioConversion.count({ where: { eventId: p.eventId } })).toBe(0);
    expect((await api(other, ledger).quote(next)).status).toBe(201);
  });
});

describe.skipIf(!RUN_DB_TESTS)('one quote key, one answer, on a real database', () => {
  const quotesOf = (p: Draft) => prisma.studioConversion.count({ where: { eventId: p.eventId } });
  const repliesOf = (p: Draft) => prisma.studioQuoteReply.findMany({ where: { eventId: p.eventId } }).then((rows) => rows.map((row) => row.errorCode));

  it('two API processes asked with the same key at the same moment: one conversion, one reply, and both answer with it', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    // Both have read their price before either stores anything.
    let waiting = 0;
    let open!: () => void;
    const both = new Promise<void>((resolve) => (open = resolve));
    market.before.set('paths', async () => {
      waiting += 1;
      if (waiting >= 2) open();
      await both;
    });
    const answers = await Promise.all([api(prisma, ledger).quote(p, 'quote-key-0001'), api(other, ledger).quote(p, 'quote-key-0001')]);
    expect(waiting).toBe(2);
    expect(answers.map((answer) => [answer.status, answer.body.error])).toEqual([[201, undefined], [201, undefined]]);
    const ids = answers.map((answer) => (answer.body.attempt as Record<string, any>).id);
    expect(ids[0]).toBe(ids[1]);
    expect([await quotesOf(p), await repliesOf(p)]).toEqual([1, [null]]);
  });

  it('a refusal stored first for the key leaves no quote of the other process beside it; and a second window\'s key is stored with the quote it joins', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    market.before.set('paths', async () => {
      market.before.delete('paths');
      // While this process waits for its price, the other one is refused for the same key: the wallet was emptied for a moment.
      const line = (ledger.chain.accounts.get(owner.publicKey())!.balances as Array<Record<string, string>>)[1];
      line.balance = '1.0000000';
      expect((await api(other, ledger).quote(p, 'quote-key-0001')).body.error).toBe('insufficient_usdc');
      line.balance = '500.0000000';
    });
    const answer = await api(prisma, ledger).quote(p, 'quote-key-0001');
    expect([answer.status, answer.body.error]).toEqual([422, 'insufficient_usdc']);
    expect([await quotesOf(p), await repliesOf(p)]).toEqual([0, ['insufficient_usdc']]);

    const quoted = await api(prisma, ledger).quote(p, 'quote-key-0002');
    const joined = await api(other, ledger).quote(p, 'quote-key-0003');
    ledger.forget();
    const again = await api(prisma, ledger).quote(p, 'quote-key-0003');
    expect([quoted.status, joined.status, again.status, ledger.calls.length]).toEqual([201, 201, 201, 0]);
    expect((again.body.attempt as Record<string, any>).id).toBe((quoted.body.attempt as Record<string, any>).id);
    expect(await quotesOf(p)).toBe(1);
  });
});

describe.skipIf(!RUN_DB_TESTS)('no row lock across a Horizon wait, on a real database', () => {
  it('while a quote or a prepare-conversion waits for any of its reads, another connection takes and releases the event row lock', async () => {
    const ledger = fakeHorizon();
    const one = api(prisma, ledger);
    const viaReader = (method: ReaderMethod) => ({
      hold: (waiter: () => Promise<void>) => ledger.before.set(method, waiter),
      release: () => ledger.before.delete(method),
    });
    const viaFetch = (name: 'health' | 'paths') => ({
      hold: (waiter: () => Promise<void>) => market.before.set(name, waiter),
      release: () => market.before.delete(name),
    });
    // The quote: the health read, the account, the look (its history pages), the fee read, the price.
    for (const at of [viaFetch('health'), viaReader('accountWithLedger'), viaReader('accountTransactions'), viaReader('feeStats'), viaFetch('paths')]) {
      const owner = wallet(ledger);
      const p = await project(owner.publicKey());
      const quote = await heldAt(at.hold, at.release, () => one.quote(p), p.eventId);
      expect(quote.status).toBe(201);
    }
    // The first prepare: the health read and the account.
    for (const at of [viaFetch('health'), viaReader('accountWithLedger')]) {
      const owner = wallet(ledger);
      const p = await project(owner.publicKey());
      const quote = await one.quote(p);
      const prepared = await heldAt(at.hold, at.release, () => one.prepare(p, (quote.body.attempt as Record<string, any>).id), p.eventId);
      expect(prepared.status).toBe(200);
      // The preparing key again: its hash lookup; and a confirmation: the lookup and, once it landed, the operations.
      const again = await heldAt(viaReader('transaction').hold, viaReader('transaction').release, () => one.prepare(p, (quote.body.attempt as Record<string, any>).id), p.eventId);
      expect([again.status, again.body.xdr]).toEqual([200, prepared.body.xdr]);
      convert(ledger, owner, prepared.body.xdr as string);
      const ops = viaReader('transactionOperations');
      const confirmed = await heldAt(ops.hold, ops.release, () => one.confirm(p, (quote.body.attempt as Record<string, any>).id, 'window-A-key'), p.eventId);
      expect((confirmed.body.attempt as Record<string, any>).state).toBe('CONVERTED');
    }
    expect(ledger.readsInsideTransaction).toEqual([]);
  });
});

describe.skipIf(!RUN_DB_TESTS)('the settlement trigger and the constraints of the USDC funding migration, on a real database', () => {
  /** A converted conversion with its verified row, and a prepared deposit that funds from it. */
  async function converted() {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const one = api(prisma, ledger);
    const quote = await one.quote(p);
    const id = (quote.body.attempt as Record<string, any>).id as string;
    const prepared = await one.prepare(p, id);
    convert(ledger, owner, prepared.body.xdr as string);
    await one.confirm(p, id, 'window-A-key');
    const deposit = await api(prisma, ledger, () => T0 + 20_000).deposit(p);
    expect(deposit.status).toBe(200);
    return { ledger, owner, p, one, id, deposit, conversionHash: (prepared.body.attempt as Record<string, any>).txHash as string };
  }
  const conversionState = (id: string) => prisma.studioConversion.findUniqueOrThrow({ where: { id } }).then((row) => row.state);

  it('the deposit after a conversion is linked to it, and recording that deposit sets the conversion COMPLETE in the same transaction', async () => {
    const { p, id, deposit } = await converted();
    const txHash = (deposit.body.attempt as Record<string, any>).txHash as string;
    expect(await prisma.eventDepositAttempt.findUniqueOrThrow({ where: { txHash } })).toMatchObject({ kind: 'DEPOSIT', route: 'USDC', conversionId: id, state: 'PREPARED' });
    await prisma.$transaction(async (tx) => {
      await tx.eventDeposit.create({ data: { eventId: p.eventId, txHash, source: p.ownerWallet, amountAtomic: XLM(6), ledger: 7001 } });
      // Inside the recording transaction the conversion is already COMPLETE; nobody else sees it until the commit.
      expect((await tx.studioConversion.findUniqueOrThrow({ where: { id } })).state).toBe('COMPLETE');
      expect((await other.studioConversion.findUniqueOrThrow({ where: { id } })).state).toBe('CONVERTED');
    });
    const done = await prisma.studioConversion.findUniqueOrThrow({ where: { id } });
    expect([done.state, done.resolvedAt instanceof Date]).toEqual(['COMPLETE', true]);
    expect(await rowsOf({ eventId: p.eventId })).toEqual([['CONVERSION', 'VERIFIED'], ['DEPOSIT', 'VERIFIED']]);
  });

  it('completes a conversion only with a deposit of its own event and its own owner: a link written wrongly completes nothing, in the trigger and in the library\'s fallback', async () => {
    const { p, id } = await converted();
    const elsewhere = await project(p.ownerWallet); // another event of the same organizer
    const stranger = Keypair.random().publicKey();
    for (const [wrong, eventId, ownerWallet] of [['event', elsewhere.eventId, p.ownerWallet], ['owner', p.eventId, stranger]] as const) {
      const txHash = hash();
      // The row's own foreign key allows it; no request writes such a link.
      const attempt = await prisma.eventDepositAttempt.create({ data: {
        eventId, ownerWallet, network: NETWORK, keyHash: hash(), txHash, unsignedXdr: 'AAAA' + unique(), sequence: 9n, amountAtomic: XLM(6), feeAtomic: 100n,
        validUntil: new Date(T0 + 120_000), state: 'EXPIRED', kind: 'DEPOSIT', route: 'USDC', conversionId: id,
      } });
      await prisma.eventDeposit.create({ data: { eventId, txHash, source: ownerWallet, amountAtomic: XLM(6), ledger: 7010 } });
      expect([wrong, (await prisma.eventDepositAttempt.findUniqueOrThrow({ where: { txHash } })).state, await conversionState(id)]).toEqual([wrong, 'VERIFIED', 'CONVERTED']);
      const { completeConversion } = await import('../lib/conversion-settle.js');
      await completeConversion(prisma, attempt);
      expect([wrong, await conversionState(id)]).toEqual([wrong, 'CONVERTED']);
    }
  });

  it('closing a converted attempt waits for the event row lock: a deposit being reserved from it in another process is seen', async () => {
    const { p, id } = await converted();
    // Its deposit is proven over, and the event is funded another way: the attempt would be closed.
    await prisma.eventDepositAttempt.updateMany({ where: { eventId: p.eventId, kind: 'DEPOSIT' }, data: { state: 'EXPIRED', resolvedAt: new Date() } });
    await prisma.qrEvent.update({ where: { id: p.eventId }, data: { fundedAtomic: XLM(6) } });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reserved!: () => void;
    const isReserved = new Promise<void>((resolve) => (reserved = resolve));
    const reserving = other.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "QrEvent" WHERE "id" = ${p.eventId} FOR UPDATE`;
      await tx.eventDepositAttempt.create({ data: {
        eventId: p.eventId, ownerWallet: p.ownerWallet, network: NETWORK, keyHash: hash(), txHash: hash(), unsignedXdr: 'AAAA' + unique(), sequence: 11n,
        amountAtomic: XLM(6), feeAtomic: 100n, validUntil: new Date(T0 + 220_000), kind: 'DEPOSIT', route: 'USDC', conversionId: id,
      } });
      reserved();
      await held;
    }, { timeout: 15_000 });
    await isReserved;
    let done = false;
    const read = api(prisma, fakeHorizon()).funding(p).then((answer) => { done = true; return answer; });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(done).toBe(false); // it waits for the reserving transaction
    release();
    await reserving;
    await read;
    expect(await conversionState(id)).toBe('CONVERTED');
  });

  it('a rolled-back deposit insert leaves the conversion CONVERTED and its deposit PREPARED', async () => {
    const { p, id, deposit } = await converted();
    const txHash = (deposit.body.attempt as Record<string, any>).txHash as string;
    await expect(prisma.$transaction(async (tx) => {
      await tx.eventDeposit.create({ data: { eventId: p.eventId, txHash, source: p.ownerWallet, amountAtomic: XLM(6), ledger: 7002 } });
      expect((await tx.studioConversion.findUniqueOrThrow({ where: { id } })).state).toBe('COMPLETE');
      throw new Error('rolled back');
    })).rejects.toThrow('rolled back');
    expect(await conversionState(id)).toBe('CONVERTED');
    expect(await rowsOf({ eventId: p.eventId })).toEqual([['CONVERSION', 'VERIFIED'], ['DEPOSIT', 'PREPARED']]);
    expect(await prisma.eventDeposit.count({ where: { eventId: p.eventId } })).toBe(0);
  });

  it('through the requests: the look that records the deposit completes the conversion, and the event is funded once', async () => {
    const { ledger, owner, p, id, deposit } = await converted();
    const paid = pay(ledger, owner, deposit.body.xdr as string);
    const checked = await api(prisma, ledger, () => T0 + 40_000).check(p);
    expect([checked.status, checked.body.recorded, checked.body.attempt]).toEqual([200, 1, null]);
    expect(await conversionState(id)).toBe('COMPLETE');
    const event = await prisma.qrEvent.findUniqueOrThrow({ where: { id: p.eventId }, include: { deposits: true } });
    expect([event.fundedAtomic, event.deposits.map((d) => d.txHash)]).toEqual([XLM(6), [paid.hash]]);
  });

  it('a deposit never settles a conversion: a deposit row inserted under a conversion\'s hash leaves that row and its conversion as they are', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const one = api(prisma, ledger);
    const quote = await one.quote(p);
    const id = (quote.body.attempt as Record<string, any>).id as string;
    const prepared = await one.prepare(p, id);
    const txHash = (prepared.body.attempt as Record<string, any>).txHash as string;
    await prisma.eventDeposit.create({ data: { eventId: p.eventId, txHash, source: p.ownerWallet, amountAtomic: XLM(6), ledger: 7003 } });
    expect(await rowsOf({ eventId: p.eventId })).toEqual([['CONVERSION', 'PREPARED']]);
    expect(await conversionState(id)).toBe('PREPARED');
  });

  it('the trigger still cannot make the deposit insert fail: with the conversion row locked elsewhere, the deposit is recorded', async () => {
    const { p, id, deposit } = await converted();
    const txHash = (deposit.body.attempt as Record<string, any>).txHash as string;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const holder = other.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "StudioConversion" WHERE "id" = ${id} FOR UPDATE`;
      locked();
      await held;
    }, { timeout: 15_000 });
    await isLocked;
    try {
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL lock_timeout = '300ms'`;
        await tx.eventDeposit.create({ data: { eventId: p.eventId, txHash, source: p.ownerWallet, amountAtomic: XLM(6), ledger: 7004 } });
      });
    } finally {
      release();
      await holder;
    }
    expect(await prisma.eventDeposit.count({ where: { txHash, eventId: p.eventId } })).toBe(1);
    // The settling was given up as a whole and is left to the next look, which has a fallback for both rows.
    expect(await conversionState(id)).toBe('CONVERTED');
  });

  it('stores a quote with lookLedger 0 ("never skip the look") in both ways a quote says it, and its prepare looks again', async () => {
    const ways: Array<[string, (ledger: Ledger, owner: Keypair) => void]> = [
      // Horizon's history lags behind its account answer: the owner's last transaction is not listed yet.
      ['the look read less far than the account answer reflects', (ledger, owner) => {
        ledger.chain.accounts.get(owner.publicKey())!.last_modified_ledger = ledger.chain.ledger;
      }],
      // The account read that names its ledger gave no answer once; the plain one did.
      ['the account answer names no ledger', (ledger) => {
        ledger.faults.set('accountWithLedger', () => { throw new funding.HorizonUnavailableError(); });
      }],
    ];
    for (const [way, arrange] of ways) {
      const ledger = fakeHorizon();
      const owner = wallet(ledger);
      const p = await project(owner.publicKey());
      arrange(ledger, owner);
      const quote = await api(prisma, ledger).quote(p);
      expect([way, quote.status, quote.body.error]).toEqual([way, 201, undefined]);
      const attempt = quote.body.attempt as Record<string, any>;
      expect([way, (await prisma.studioConversion.findUniqueOrThrow({ where: { id: attempt.id } })).lookLedger]).toEqual([way, 0]);
      ledger.faults.delete('accountWithLedger');
      ledger.forget();
      expect([way, (await api(other, ledger).prepare(p, attempt.id)).status]).toEqual([way, 200]);
      expect([way, ledger.asked('accountTransactions') > 0]).toEqual([way, true]); // the look, never skipped
    }
  });

  it('a new quote after a conversion that failed on the ledger is stored: the failure moved the account on, and the history lists successful transactions only', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const first = await api(prisma, ledger).quote(p);
    const id = (first.body.attempt as Record<string, any>).id;
    const prepared = await api(prisma, ledger).prepare(p, id);
    const tx = TransactionBuilder.fromXDR(prepared.body.xdr as string, NETWORK) as Transaction;
    const failed = ledger.land(tx, { successful: false, resultXdr: conversionResultXdr(owner.publicKey(), XLM(6), 'over_sendmax') });
    ledger.chain.accounts.get(owner.publicKey())!.last_modified_ledger = failed.ledger;
    expect(((await api(prisma, ledger).confirm(p, id)).body.attempt as Record<string, any>).state).toBe('FAILED');
    const again = await api(prisma, ledger).quote(p);
    expect([again.status, again.body.error]).toEqual([201, undefined]);
    expect((await prisma.studioConversion.findUniqueOrThrow({ where: { id: (again.body.attempt as Record<string, any>).id } })).lookLedger).toBe(0);
  });

  it('with the paces of production and a 10-second quote, the conversion after a failed one is prepared at once', async () => {
    config.STUDIO_USDC_QUOTE_SECONDS = 10; // put back before each test (helpers/conversion-sim.ts)
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const at = (seconds: number) => api(prisma, ledger, () => T0 + seconds * 1_000, true);
    const id = (answer: { body: Record<string, unknown> }) => (answer.body.attempt as Record<string, any>).id as string;
    const first = await at(0).quote(p);
    const prepared = await at(5).prepare(p, id(first));
    expect(prepared.status).toBe(200);
    const failed = ledger.land(TransactionBuilder.fromXDR(prepared.body.xdr as string, NETWORK) as Transaction, {
      successful: false, resultXdr: conversionResultXdr(owner.publicKey(), XLM(6), 'over_sendmax'),
    });
    ledger.chain.accounts.get(owner.publicKey())!.last_modified_ledger = failed.ledger;
    expect(((await at(12).confirm(p, id(first), 'window-A-key')).body.attempt as Record<string, any>).state).toBe('FAILED');
    const again = await at(15).quote(p);
    expect([again.status, again.body.error]).toEqual([201, undefined]);
    expect((await prisma.studioConversion.findUniqueOrThrow({ where: { id: id(again) } })).lookLedger).toBe(0); // its prepare must look
    ledger.forget();
    const next = await at(15).prepare(p, id(again));
    expect([next.status, next.body.error]).toEqual([200, undefined]);
    expect(ledger.asked('accountTransactions')).toBeGreaterThan(0);
  });

  it('refuses a conversion row without its conversion or off the USDC route, a second transaction for one conversion, and a second live quote', async () => {
    const refused = async (work: Promise<unknown>) => work.then(() => null, (error: { code?: string; message?: string }) => error.code ?? (/(check|constraint)/i.test(String(error.message)) ? 'check' : 'error'));
    const { p, id } = await converted();
    const stranger = await project(Keypair.random().publicKey());
    const row = (fields: Record<string, unknown>) => ({
      eventId: stranger.eventId, ownerWallet: stranger.ownerWallet, network: NETWORK, keyHash: hash(), txHash: hash(), unsignedXdr: 'AAAA' + unique(),
      sequence: 9n, amountAtomic: XLM(6), feeAtomic: 100n, validUntil: new Date(T0 + 120_000), state: 'EXPIRED' as const, ...fields,
    });
    expect(await refused(prisma.eventDepositAttempt.create({ data: row({ kind: 'CONVERSION', route: 'USDC' }) }))).not.toBeNull(); // no conversionId
    expect(await refused(prisma.eventDepositAttempt.create({ data: row({ kind: 'CONVERSION', route: 'XLM', conversionId: id }) }))).not.toBeNull();
    expect(await refused(prisma.eventDepositAttempt.create({ data: row({ route: 'EURC' }) }))).not.toBeNull();
    expect(await refused(prisma.eventDepositAttempt.create({ data: row({ kind: 'CONVERSION', route: 'USDC', conversionId: id }) }))).toBe('P2002'); // one transaction per conversion
    expect(await refused(prisma.eventDepositAttempt.create({ data: row({ conversionId: 'cnosuchconversion0000000' }) }))).toBe('P2003');
    expect(await refused(prisma.eventDepositAttempt.create({ data: row({ route: 'USDC', conversionId: id }) }))).toBeNull(); // a deposit may name it
    // A conversion that has rows cannot be deleted under them.
    expect(await refused(prisma.studioConversion.delete({ where: { id } }))).toBe('P2003');
    // One live quote per project and per wallet.
    const terms = (eventId: string, ownerWallet: string) => ({
      eventId, ownerWallet, requestHash: hash(), revision: hash(), network: NETWORK, issuer, destAtomic: XLM(6), estimatedSourceAtomic: 15_000_000n,
      sendMaxAtomic: 15_075_000n, toleranceBps: 50, networkFeeAtomic: 100n, depositFeeAtomic: 100n, lookSequence: 1n, lookLedger: 1,
      quotedAt: new Date(T0), expiresAt: new Date(T0 + 30_000),
    });
    const elsewhere = await project(p.ownerWallet);
    expect(await refused(prisma.studioConversion.create({ data: terms(stranger.eventId, stranger.ownerWallet) }))).toBeNull();
    expect(await refused(prisma.studioConversion.create({ data: terms(stranger.eventId, Keypair.random().publicKey()) }))).toBe('P2002');
    expect(await refused(prisma.studioConversion.create({ data: terms(elsewhere.eventId, stranger.ownerWallet) }))).toBe('P2002');
    expect(await refused(prisma.studioConversion.create({ data: { ...terms(elsewhere.eventId, p.ownerWallet), sendMaxAtomic: 1n } }))).not.toBeNull(); // the amounts CHECK
  });

  it('one request key names one conversion of a wallet, whether it was its first key or joined it later; another wallet may use the same', async () => {
    const owner = Keypair.random().publicKey();
    const at = async (ownerWallet: string, fields: Record<string, unknown>) => {
      const p = await project(ownerWallet);
      return prisma.studioConversion.create({ data: {
        eventId: p.eventId, ownerWallet, requestHash: hash(), revision: hash(), network: NETWORK, issuer, destAtomic: XLM(6), estimatedSourceAtomic: 15_000_000n,
        sendMaxAtomic: 15_075_000n, toleranceBps: 50, networkFeeAtomic: 100n, depositFeeAtomic: 100n, lookSequence: 1n, lookLedger: 1,
        quotedAt: new Date(T0), expiresAt: new Date(T0 + 30_000), state: 'EXPIRED', ...fields,
      } });
    };
    const refused = (work: Promise<unknown>) => work.then(() => null, (error: { code?: string }) => error.code);
    const [first, joined, joinedToo] = [hash(), hash(), hash()];
    const one = await at(owner, { requestHash: first, requestAliases: [joined] });
    const two = await at(owner, {});
    expect(await refused(at(owner, { requestHash: joined }))).toBe('P2002'); // another conversion's alias as a first key
    expect(await refused(at(owner, { requestAliases: [first] }))).toBe('P2002'); // another's first key as an alias
    expect(await refused(at(owner, { requestAliases: [joinedToo, joined] }))).toBe('P2002'); // the same alias twice
    expect(await refused(prisma.studioConversion.update({ where: { id: two.id }, data: { requestAliases: { push: joined } } }))).toBe('P2002'); // joining later
    expect(await refused(prisma.studioConversion.update({ where: { id: one.id }, data: { requestAliases: { push: joinedToo } } }))).toBeNull(); // its own next one
    expect(await refused(at(Keypair.random().publicKey(), { requestHash: joined, requestAliases: [first] }))).toBeNull();
  });

  it('R-2 on the real tables: a proven-over conversion goes with the draft, a landed one keeps it', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const one = api(prisma, ledger);
    const quote = await one.quote(p);
    const id = (quote.body.attempt as Record<string, any>).id as string;
    const prepared = await one.prepare(p, id);
    const limit = Date.parse((prepared.body.attempt as Record<string, any>).validUntil);
    const drop = () => prisma.$transaction(async (tx) => {
      const held = await reservation.clearReservationsForDelete(tx, p.eventId);
      if (held) return held;
      await tx.qrEvent.delete({ where: { id: p.eventId } });
      await tx.project.delete({ where: { id: p.projectId } });
      return null;
    });
    // Past its limit by the server's clock, no ledger to prove it: still in the way.
    expect(await drop()).toBe('payment_in_progress');
    ledger.closeLedger(limit + 6_000);
    await api(prisma, ledger, () => limit + 7_000).confirm(p, id, 'window-A-key');
    expect(await rowsOf({ eventId: p.eventId })).toEqual([['CONVERSION', 'EXPIRED']]);
    expect(await drop()).toBeNull();
    expect([
      await prisma.project.count({ where: { id: p.projectId } }), await prisma.studioConversion.count({ where: { id } }),
      await prisma.studioQuoteReply.count({ where: { eventId: p.eventId } }), await prisma.eventDepositAttempt.count({ where: { eventId: p.eventId } }),
    ]).toEqual([0, 0, 0, 0]);

    const kept = await converted();
    expect(await prisma.$transaction((tx) => reservation.clearReservationsForDelete(tx, kept.p.eventId))).toBe('payment_in_progress'); // its deposit is prepared
    await prisma.eventDepositAttempt.updateMany({ where: { eventId: kept.p.eventId, kind: 'DEPOSIT' }, data: { state: 'EXPIRED', resolvedAt: new Date() } });
    expect(await prisma.$transaction((tx) => reservation.clearReservationsForDelete(tx, kept.p.eventId))).toBe('has_money_history'); // the conversion landed
    expect(await rowsOf({ eventId: kept.p.eventId })).toEqual([['CONVERSION', 'VERIFIED'], ['DEPOSIT', 'EXPIRED']]);
  });
});

describe.skipIf(!RUN_DB_TESTS)('the funding flow leaves the project row alone, on a real database', () => {
  // The quote's revision is computed from the fields that change the money or the schedule, not from the row's
  // updatedAt; this shows besides that no request of the flow touches the project row at all (ruling 11.2).
  it('no request of the funding flow writes the project row: quote, prepare, confirm, the deposit\'s prepare, Check again, the recording and the trigger', async () => {
    const ledger = fakeHorizon();
    const owner = wallet(ledger);
    const p = await project(owner.publicKey());
    const stamp = async () => (await prisma.project.findUniqueOrThrow({ where: { id: p.projectId } })).updatedAt.getTime();
    const at = await stamp();
    const one = api(prisma, ledger);
    const quote = await one.quote(p);
    const id = (quote.body.attempt as Record<string, any>).id as string;
    expect(await stamp()).toBe(at);
    const prepared = await one.prepare(p, id);
    expect(await stamp()).toBe(at);
    convert(ledger, owner, prepared.body.xdr as string);
    await one.confirm(p, id, 'window-A-key');
    expect(await stamp()).toBe(at);
    await one.funding(p);
    const deposit = await api(prisma, ledger, () => T0 + 20_000).deposit(p);
    expect([deposit.status, await stamp()]).toEqual([200, at]);
    pay(ledger, owner, deposit.body.xdr as string);
    const checked = await api(prisma, ledger, () => T0 + 40_000).check(p);
    expect([checked.body.recorded, await stamp()]).toEqual([1, at]);
    expect((await prisma.studioConversion.findUniqueOrThrow({ where: { id } })).state).toBe('COMPLETE');
    await one.funding(p);
    expect(await stamp()).toBe(at);
    // And a real edit by the host does move it (Prisma stamps the row on update): that is what a quote notices.
    await prisma.project.update({ where: { id: p.projectId }, data: { name: 'Renamed ' + unique() } });
    expect(await stamp()).toBeGreaterThan(at);
    void funding;
    void config;
  });
});
