/**
 * Memory in place of PostgreSQL and a scripted ledger, for tests that call the
 * real mint.ts and sweep.ts with the input that triggers a fault.
 *
 * It answers only the calls those files make, and applies every condition of a
 * write exactly as it was given. It refuses what must never happen: nftDb()
 * inside a transaction (a second connection), a request written without its
 * lock, and a lock on any table but the NFT's own two.
 *
 * It has no unique indexes and one thread. Four moments inside a transaction are
 * ones in which a test lets something be committed or time go by: the wait for a
 * lock (duringNextLock), the last permission read (duringNextPermission), the
 * update of a request (duringNextUpdate) and the commit (duringNextCommit). What
 * needs two real connections is proven on PostgreSQL by
 * scripts/pass-nft/journey.mjs.
 *
 * There are two clocks, as in a real process. pass() moves both. setWallClock()
 * moves only the one that Date reads: performance.now() never jumps. A read of
 * the ledger that takes a while awaits takes(), so that reads made side by side
 * take as long as the longest of them, and not as long as all of them together.
 */
import type { PrismaClient } from '@prisma/client';
import { vi } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import { TESTNET_PASSPHRASE, type NftConfigOn } from '../config.js';
import type { MintFacts, NftLedger, SubmitLimits, TxLookup } from '../ledger.js';

export type Row = Record<string, any>;

export const START = new Date('2026-12-27T20:00:00Z');
export const after = (seconds: number): Date => new Date(START.getTime() + seconds * 1000);

/** What performance.now() says at START. It has nothing to do with the time of day. */
const MONOTONIC_START = 5_000_000;
let monotonic = MONOTONIC_START;

/** Somebody sets the server's clock, and no time goes by. */
export const setWallClock = (seconds: number): void => void vi.setSystemTime(Date.now() + seconds * 1000);
/** Lets time go by. */
export function pass(seconds: number): void {
  monotonic += seconds * 1000;
  setWallClock(seconds);
}

/** The answers that are on their way, each with the time it arrives at. */
let underWay: Array<{ due: number; arrives: () => void }> = [];

/** Moves the time to the earliest answer, and lets it arrive. */
function nextArrival(): void {
  underWay.sort((a, b) => a.due - b.due);
  const next = underWay.shift();
  if (!next) return;
  if (next.due > monotonic) pass((next.due - monotonic) / 1000);
  next.arrives();
}

/** One request to the ledger that takes this long, while others may be on their way as well. */
export const takes = (seconds: number): Promise<void> =>
  new Promise((resolve) => {
    underWay.push({ due: monotonic + seconds * 1000, arrives: resolve });
    // Only once nothing else can run: by then every request made side by side with this one is on its way too.
    setImmediate(nextArrival);
  });

/** What a send may be given when the gate began its permission reads `asked` seconds after START, under a lease taken at `leased`. */
export const limitsOf = (asked: number, leased = asked): SubmitLimits => ({
  notAfter: after(leased + 25),
  signBefore: MONOTONIC_START + asked * 1000 + 2_000,
});

export const GUEST = Keypair.random().publicKey();
export const ISSUER = Keypair.random().publicKey();
const CHALLENGE_KEY = Keypair.random().secret();
const BASE_URI = 'https://novapass.invalid/after-hours/';
const OWNER = 'organizer-wallet';

// ---------------------------------------------------------------- the database

export const tables = {
  mints: [] as Row[],
  attempts: [] as Row[],
  deployments: [] as Row[],
  pilots: [] as Row[],
  logs: [] as Row[],
  admissions: [] as Row[],
  disputes: [] as Row[],
  events: [] as Row[],
  guests: [] as Row[],
  sessions: [] as Row[],
};
type Table = keyof typeof tables;
const TABLES = Object.keys(tables) as Table[];

export const world = {
  /** Every change of a request row that was applied, in order. */
  writes: [] as Row[],
  /** The settings each ledger driver was made with, in order. */
  drivers: [] as NftConfigOn[],
  /** Every statement of every transaction, in order, such as "begin", "lock mints", "read mints", "update mints", "commit". */
  statements: [] as string[],
  /** The hashes of the transactions the calm ledger sent, in order. */
  sent: [] as string[],
};

type Moment = 'lock' | 'permission' | 'update' | 'commit';
/** What is to happen when a transaction reaches a moment next. Once only. */
const planned = new Map<Moment, () => void>();
const during =
  (moment: Moment) =>
  (happens: () => void): void =>
    void planned.set(moment, happens);

/** Lets something be committed, or time go by, while the next row lock is waited for. */
export const duringNextLock = during('lock');
/** The same after the next reading of a dispute, the last of the permission reads: what happens now was not seen by it. */
export const duringNextPermission = during('permission');
/** The same while the next update of a request's row runs. */
export const duringNextUpdate = during('update');
/** The same while the next transaction commits: all its statements have run, and its caller still waits. */
export const duringNextCommit = during('commit');

function reach(moment: Moment): void {
  const happens = planned.get(moment);
  planned.delete(moment);
  happens?.();
}

const plain = (value: unknown): unknown => (value instanceof Date ? value.getTime() : value);

function fits(actual: unknown, wanted: unknown): boolean {
  if (wanted === null || typeof wanted !== 'object' || wanted instanceof Date) return plain(actual) === plain(wanted);
  return Object.entries(wanted).every(([operator, operand]) => {
    const [a, b] = [plain(actual), plain(operand)] as [number, number];
    if (operator === 'in') return (operand as unknown[]).includes(actual);
    if (operator === 'not') return a !== b;
    // As in SQL, a comparison with an empty field is never true.
    if (operator === 'gt') return actual !== null && a > b;
    if (operator === 'lt') return actual !== null && a < b;
    throw new Error(`worker-fixture.ts does not know the condition "${operator}"`);
  });
}

function matches(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([key, wanted]) => {
    if (key === 'OR') return (wanted as Row[]).some((part) => matches(row, part));
    if (key === 'AND') return (wanted as Row[]).every((part) => matches(row, part));
    if (key === 'deployment') return matches(row.deployment, wanted);
    if (key === 'tries') return (row.tries as Row[]).some((attempt) => matches(attempt, wanted.some));
    // A key of several columns, such as admissionId_realm.
    if (key.includes('_')) return matches(row, wanted);
    return fits(row[key], wanted);
  });
}

let ids = 0;
/** The requests the open transaction has locked, or null while none is open. */
let locked: Set<string> | null = null;

/** Notes a statement of the open transaction. */
function ran(statement: string): void {
  if (locked) world.statements.push(statement);
}

function model(name: Table, joined: (row: Row) => Row = (row) => ({ ...row }), defaults: () => Row = () => ({})) {
  const find = (where?: Row) => tables[name].filter((row) => matches(joined(row), where));
  const add = (data: Row): Row => {
    ran(`add ${name}`);
    ids += 1;
    const row = { id: `${name}-${ids}`, ...defaults(), ...data };
    tables[name].push(row);
    return joined(row);
  };
  const change = (row: Row, data: Row): void => {
    for (const [key, value] of Object.entries(data)) {
      row[key] = value !== null && typeof value === 'object' && 'increment' in value ? row[key] + value.increment : value;
    }
    if (name !== 'mints') return;
    row.updatedAt = new Date();
    world.writes.push(data);
  };
  const updating = (rows: Row[]): void => {
    ran(`update ${name}`);
    if (name !== 'mints') return;
    // Outside a transaction only the lease is given back, by one conditional statement.
    if (locked && rows.some((row) => !locked?.has(row.id))) throw new Error('worker-fixture.ts: a request was written without its lock');
    reach('update');
  };
  const first = async ({ where }: Row): Promise<Row | null> => {
    ran(`read ${name}`);
    const [row] = find(where);
    const answer = row ? joined(row) : null;
    if (name === 'disputes') reach('permission');
    return answer;
  };
  return {
    findUnique: first,
    findFirst: first,
    async findMany({ where, orderBy = {}, take }: Row): Promise<Row[]> {
      ran(`read ${name}`);
      const [field] = Object.keys(orderBy);
      const rows = find(where).map(joined);
      if (field) rows.sort((a, b) => Number(a[field]) - Number(b[field]));
      return rows.slice(0, take);
    },
    create: async ({ data }: Row): Promise<Row> => add(data),
    async createMany({ data }: Row): Promise<void> {
      for (const row of data as Row[]) add(row);
    },
    async update({ where, data }: Row): Promise<Row> {
      const [row] = find(where);
      if (!row) throw new Error(`worker-fixture.ts: no row to update in ${name}`);
      if (name === 'mints' && !locked) throw new Error('worker-fixture.ts: a request was written outside a transaction');
      updating([row]);
      change(row, data);
      // It answers with the row and what is joined to it, so it reads again.
      ran(`read ${name}`);
      return joined(row);
    },
    async updateMany({ where, data }: Row): Promise<{ count: number }> {
      const rows = find(where);
      updating(where.id ? rows : []);
      for (const row of rows) change(row, data);
      return { count: rows.length };
    },
  };
}

const newMint = (): Row => ({
  status: 'REQUESTED',
  version: 0,
  attempts: 0,
  txXdr: null,
  txHash: null,
  txMaxTime: null,
  lastSentAt: null,
  issuedTxHash: null,
  issuedLedger: null,
  issuedAt: null,
  observedLedger: null,
  savedAt: null,
  failure: null,
  leaseUntil: null,
  leaseToken: null,
  createdAt: new Date(),
  updatedAt: new Date(),
});

const withWork = (row: Row): Row => ({
  ...row,
  deployment: { ...tables.deployments.find((deployment) => deployment.id === row.deploymentId) },
  tries: tables.attempts
    .filter((attempt) => attempt.mintId === row.id)
    .sort((a, b) => a.number - b.number)
    .map((attempt) => ({ ...attempt })),
});
const withDispute = (row: Row): Row => ({
  ...row,
  dispute: tables.disputes.find((dispute) => dispute.admissionId === row.id) ?? null,
});

const mints = model('mints', withWork, newMint);

/** What a transaction gets as `tx`. It cannot open another one. */
const inside = {
  ticketNftMint: {
    ...mints,
    async aggregate({ where }: Row) {
      const numbers = (await mints.findMany({ where })).map((row) => Number(row.tokenNumber));
      return { _max: { tokenNumber: numbers.length ? BigInt(Math.max(...numbers)) : null } };
    },
  },
  ticketNftAttempt: model('attempts', undefined, () => ({ outcome: 'reserved' })),
  ticketNftDeployment: model('deployments'),
  ticketNftPilot: model('pilots'),
  ticketNftLog: model('logs'),
  ticketAdmission: model('admissions', withDispute),
  ticketDispute: model('disputes'),
  ticketEvent: model('events'),
  ticketGuest: model('guests'),
  ticketSession: model('sessions'),
  $executeRaw: async (): Promise<number> => 1,
  /** The only statements that lock a row: one request, or one deployment. */
  async $queryRaw(statement: TemplateStringsArray, id: string): Promise<Row[]> {
    const [, table] = /^SELECT "id" FROM "(\w+)" WHERE "id" = \? FOR UPDATE$/.exec(statement.join('?')) ?? [];
    if (table !== 'TicketNftMint' && table !== 'TicketNftDeployment') throw new Error('worker-fixture.ts: unknown statement');
    ran(table === 'TicketNftMint' ? 'lock mints' : 'lock deployments');
    reach('lock');
    if (table === 'TicketNftMint') locked?.add(id);
    return [{ id }];
  },
};

const client = {
  ...inside,
  /** A failed transaction leaves nothing behind. */
  async $transaction<T>(run: (tx: unknown) => Promise<T>): Promise<T> {
    const before = TABLES.map((name) => [name, tables[name].map((row) => ({ ...row }))] as const);
    locked = new Set();
    ran('begin');
    try {
      const result = await run(inside);
      reach('commit');
      ran('commit');
      return result;
    } catch (error) {
      for (const [name, rows] of before) tables[name] = rows;
      throw error;
    } finally {
      locked = null;
    }
  },
};

/** What db.ts exports in these tests. */
export function nftDb(): PrismaClient {
  if (locked) throw new Error('worker-fixture.ts: nftDb() was asked for inside a transaction');
  return client as unknown as PrismaClient;
}

// ---------------------------------------------------------------- the ledger

/** The transaction itself is in ledger 400, long before the ledger the answer was given at. */
const OWN = { ledger: 400, closedAt: after(-100) };
/** As far back as any test needs: the node remembers everything. */
const LONG_AGO = after(-86_400);

/**
 * What a lookup answers. `latest` and `closedAt`: the newest ledger the answer
 * knew, and when it closed. `oldest`: when the oldest ledger it knew closed.
 */
export const lookedUp = (
  status: TxLookup['status'],
  latest = 500,
  closedAt: Date = START,
  oldest: Date = LONG_AGO
): TxLookup => ({
  status,
  latestLedger: latest,
  latestLedgerClosedAt: closedAt,
  oldestLedgerClosedAt: oldest,
  ...(status === 'not_found' ? {} : OWN),
});

const bytesOf = (facts: MintFacts): string => JSON.stringify(facts);
/** The same bytes, saying something else in some places. */
export const rewritten = (unsignedXdr: string, change: Row): string => JSON.stringify({ ...JSON.parse(unsignedXdr), ...change });

/** Prepares a mint on a ledger whose clock is the server's. */
export const prepare: NftLedger['prepareMint'] = async (to, tokenNumber, validSeconds) => {
  ids += 1;
  const ledgerClosedAt = new Date();
  const maxTime = new Date(ledgerClosedAt.getTime() + validSeconds * 1000);
  const hash = `prepared-${ids}`;
  const collection = String(process.env.PASS_NFT_COLLECTION);
  const unsignedXdr = bytesOf({ hash, collection, source: ISSUER, to, tokenNumber, minTime: ledgerClosedAt, maxTime });
  return { unsignedXdr, txHash: hash, maxTime, ledgerClosedAt };
};

export const ledger = {
  mode: 'simulated' as const,
  ready: vi.fn<NftLedger['ready']>(),
  collection: vi.fn<NftLedger['collection']>(),
  isIssued: vi.fn<NftLedger['isIssued']>(),
  ownerOf: vi.fn<NftLedger['ownerOf']>(),
  tokenUri: vi.fn<NftLedger['tokenUri']>(),
  accountControl: vi.fn<NftLedger['accountControl']>(),
  prepareMint: vi.fn<NftLedger['prepareMint']>(),
  submit: vi.fn<NftLedger['submit']>(),
  lookup: vi.fn<NftLedger['lookup']>(),
  /** Throws for anything that is not such bytes, as the real drivers do. */
  describe(unsignedXdr: string): MintFacts {
    const facts = JSON.parse(unsignedXdr) as MintFacts;
    return { ...facts, minTime: new Date(facts.minTime), maxTime: facts.maxTime && new Date(facts.maxTime) };
  },
} satisfies NftLedger;

/** Stands for the driver of ledger-sim.ts: whatever settings it is made with, it is the scripted ledger. */
export class ScriptedLedger {
  constructor(config: NftConfigOn) {
    world.drivers.push(config);
    return ledger;
  }
}

/** A ledger where nothing goes wrong, and which does not know any transaction yet. */
function calmLedger(): void {
  for (const call of Object.values(ledger)) if (vi.isMockFunction(call)) call.mockReset();
  ledger.ready.mockResolvedValue(undefined);
  ledger.collection.mockResolvedValue({ exists: true, issuer: ISSUER, baseUri: BASE_URI, name: 'After Hours', symbol: 'AFTR' });
  // One ledger later than what a lookup says, so that a dead transaction can be closed in the pass that sees it dead.
  ledger.isIssued.mockResolvedValue({ issued: false, ledger: 501 });
  ledger.ownerOf.mockResolvedValue({ owner: GUEST, ledger: 500 });
  ledger.tokenUri.mockImplementation(async (tokenNumber) => ({ uri: `${BASE_URI}${tokenNumber}`, ledger: 500 }));
  ledger.accountControl.mockResolvedValue('not_checked');
  ledger.prepareMint.mockImplementation(prepare);
  // The rule of the real drivers: once either limit has come, nothing leaves. They look before they sign and again
  // after it. This one signs nothing, so it looks once.
  ledger.submit.mockImplementation(async (_unsignedXdr, txHash, { notAfter, signBefore }) => {
    if (!(Date.now() < notAfter.getTime()) || !(performance.now() < signBefore)) return 'not_sent';
    world.sent.push(txHash);
    return 'accepted';
  });
  ledger.lookup.mockImplementation(async () => lookedUp('not_found', 500, new Date()));
}

// ---------------------------------------------------------------- the rows

export function addDeployment(id: string, changes: Row = {}): void {
  tables.deployments.push({
    id,
    ledger: 'simulated',
    networkPassphrase: TESTNET_PASSPHRASE,
    collection: process.env.PASS_NFT_COLLECTION,
    issuer: ISSUER,
    baseUri: BASE_URI,
    state: 'ACTIVE',
    ...changes,
  });
}

/** A request without a transaction. */
export function addRequest(id: string, changes: Row = {}): void {
  tables.mints.push({
    ...newMint(),
    id,
    admissionId: 'admission-1',
    eventId: 'event-1',
    realm: 'simulation',
    ledger: 'simulated',
    deploymentId: 'deployment-1',
    issuerScope: 'issuer-scope',
    tokenNumber: 7n,
    destination: GUEST,
    ...changes,
  });
}

/** When the transactions of addReserved are valid. */
export const VALID_FROM = after(-30);
export const VALID_UNTIL = after(60);

/**
 * An attempt of a request of addRequest, with a record that is whole: its bytes
 * have the stored hash and latest valid time, and are that request's mint. The
 * deployment comes first.
 */
export function addAttempt(mintId: string, number: number, outcome: string, deploymentId = 'deployment-1'): Row {
  const { collection, issuer } = tables.deployments.find((row) => row.id === deploymentId) as Row;
  const hash = `${mintId}-tx-${number}`;
  const window = { minTime: VALID_FROM, maxTime: VALID_UNTIL };
  const unsignedXdr = bytesOf({ hash, collection, source: issuer, to: GUEST, tokenNumber: 7, ...window });
  const attempt = { id: `${mintId}-try-${number}`, mintId, number, unsignedXdr, txHash: hash, txMaxTime: VALID_UNTIL, outcome };
  tables.attempts.push(attempt);
  return attempt;
}

/**
 * A request with a reserved transaction that nobody has sent yet: an attempt
 * with its own bytes, and the request's copies of them. The deployment comes
 * first. `changes` are for the request alone, so they can make the two differ.
 */
export function addReserved(id: string, changes: Row = {}): void {
  const attempts: number = changes.attempts ?? 1;
  for (let number = 1; number < attempts; number++) addAttempt(id, number, 'failed_on_ledger', changes.deploymentId);
  const { unsignedXdr, txHash, txMaxTime } = addAttempt(id, attempts, 'reserved', changes.deploymentId);
  addRequest(id, { status: 'SUBMITTED', attempts, txXdr: unsignedXdr, txHash, txMaxTime, ...changes });
}

export function mint(id = 'mint-1'): Row {
  const row = tables.mints.find((candidate) => candidate.id === id);
  if (!row) throw new Error(`no request ${id}`);
  return row;
}

/** How each transaction of a request ended, in order. */
export const outcomes = (id = 'mint-1'): string[] =>
  tables.attempts.filter((attempt) => attempt.mintId === id).map((attempt) => attempt.outcome);

export const dispute = (state: 'HOLD' | 'DENY' | 'HONOR'): void => {
  tables.disputes = [{ id: 'dispute-1', admissionId: 'admission-1', state }];
};

let runs = 0;

/** An admitted pilot guest with a keepsake, the feature on, and a calm ledger. */
export function setUp(): void {
  runs += 1;
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  monotonic = MONOTONIC_START;
  underWay = [];
  vi.spyOn(performance, 'now').mockImplementation(() => monotonic);
  for (const [name, value] of Object.entries({
    PASS_NFT: '1',
    PASS_NFT_RECONCILE: '',
    PASS_NFT_SWEEP: '',
    PASS_NFT_LEDGER: 'simulated',
    PASS_NFT_SIM_URL: 'http://127.0.0.1:1',
    // A name of its own for every test: deployment.ts remembers an active deployment for some seconds.
    PASS_NFT_COLLECTION: `worker-test-${runs}`,
    PASS_NFT_ISSUER: ISSUER,
    PASS_NFT_BASE_URI: BASE_URI,
    PASS_NFT_CHALLENGE_SECRET: CHALLENGE_KEY,
    PASS_NFT_MAX_FEE_STROOPS: '',
    PASS_NFT_MAX_ATTEMPTS: '',
    // Whether the picture has this hash is asked in artwork.test.ts.
    PASS_NFT_ARTWORK_SHA256: 'a'.repeat(64),
    APP_BASE_URL: 'http://127.0.0.1:33023',
  })) {
    vi.stubEnv(name, value);
  }

  for (const name of TABLES) tables[name] = [];
  locked = null;
  world.writes = [];
  world.drivers = [];
  world.statements = [];
  world.sent = [];
  planned.clear();
  addDeployment('deployment-1');
  tables.events.push({ id: 'event-1', ownerWallet: OWNER, passArtwork: 0 });
  tables.guests.push({ id: 'guest-1', eventId: 'event-1', passArtOverride: null });
  tables.admissions.push({ id: 'admission-1', eventId: 'event-1', guestId: 'guest-1', keepsake: { version: 1 } });
  tables.sessions.push({ id: 'session-1', revokedAt: null, expiresAt: after(86_400) });
  tables.pilots.push({ id: 1, eventId: 'event-1', guestId: 'guest-1', enabledBy: OWNER });
  calmLedger();
}

export function tearDown(): void {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
}
