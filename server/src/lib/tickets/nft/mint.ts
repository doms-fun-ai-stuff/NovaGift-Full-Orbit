/**
 * Creating a request to save a keepsake as an NFT, and moving it forward.
 *
 * Nothing here waits on a ledger inside a database transaction. decide.ts says
 * what comes next; this file does it. The rules it keeps:
 *
 * - One worker at a time holds a request, under a 30-second lease. Every write
 *   locks the request's row first and takes the time after that, so a lease
 *   that ran out during the wait is seen. It needs the version this worker last
 *   saw, its own lease and time left on it; without them the worker stops.
 * - A transaction is committed unsigned, with its hash, before any signature
 *   exists. The permission is read once more in the transaction that commits
 *   it. Its attempt is written once and is the truth about it, as long as its
 *   record is whole (isWhole in decide.ts); the copies on the request decide
 *   nothing. It is signed only while it is sent, from the attempt's own bytes,
 *   and is never simulated or assembled again.
 * - Hold.passGate is the only way to a signature. The permissions are the last
 *   things it reads, after the row is locked and in the transaction that notes
 *   the send. From the start of those reads to the request leaving it is at
 *   most 2 seconds (GATE_TO_SEND_MS), the gate's own update and commit included
 *   and measured on a clock that never jumps. Later than that nothing leaves:
 *   either nothing was signed, or a signature made just before is thrown away
 *   unsent. A decision committed inside that window may not be seen.
 * - A pass has one budget for its ledger reads: its lease without the last 5
 *   seconds. No read is started that could end after that, and nothing is
 *   decided from an answer that came later or from some of the answers only.
 * - The answer to a send is never an outcome. Only a later lookup is.
 */
import crypto from 'node:crypto';
import type { Prisma, TicketNftDeployment } from '@prisma/client';
import { logger } from '../../log.js';
import { TX_OPTIONS, TicketRefused, isUniqueViolation, type Db } from '../core.js';
import {
  CHALLENGE_EXPIRED,
  CHALLENGE_USED,
  DESTINATION_CONFLICT,
  checkStoredChallenge,
  databaseChallenges,
  readChallenge,
} from './challenge.js';
import { nftConfig, workConfig, type NftConfigOn } from './config.js';
import { nftDb } from './db.js';
import {
  GATE_TO_SEND_MS,
  LEASE_MARGIN_MS,
  MAX_EDITION,
  OPEN_OUTCOMES,
  decide,
  isOpen,
  isStillToSend,
  isUnresolved,
  maySend,
  type Action,
  type AttemptRecord,
  type Closing,
  type DeploymentFacts,
  type Facts,
  type RowFacts,
} from './decide.js';
import { isConfigured, isNamed, isReachable, markLost, markOutOfStep } from './deployment.js';
import { NftUnavailable, eligibility, maySign, stillEligibleInside, type Permission } from './eligibility.js';
import { SESSION_ENDED, type GuestWithEvent } from './guest-auth.js';
import {
  LedgerUnavailable,
  MintRefused,
  ledgerFor,
  type IssuedRead,
  type MintFacts,
  type NftLedger,
  type PreparedMint,
  type SubmitLimits,
  type SubmitResult,
} from './ledger.js';
import { failureCode, nftLog } from './log.js';

export const CONSENT_VERSION = 'v2' as const;
const LEASE_MS = 30_000;
/** A guest waits for the answer: after this long their pass starts no new reading, and the sweep goes on from there. */
const GUEST_WAITS_MS = 8_000;
/** The longest one request to a ledger takes: CALL_TIMEOUT_MS of ledger-rpc.ts. That of the stand-in is shorter. */
const REQUEST_MS = 5_000;
/** A reserved transaction is valid for this long. */
const VALID_SECONDS = 90;
/** How often a request may lose its candidate number to another one before the guest is asked to try later. */
const MAX_REPEATS = 3;
/** Each statement must see what was committed before a lock was granted. */
const LOCKING = { ...TX_OPTIONS, isolationLevel: 'ReadCommitted' } as const;

/** A ledger read, or 'unavailable' for any doubt. Doubt is never turned into a value. */
async function readable<T>(reading: Promise<T>): Promise<T | 'unavailable'> {
  try {
    return await reading;
  } catch (error) {
    if (error instanceof LedgerUnavailable) return 'unavailable';
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Creating a request
// ---------------------------------------------------------------------------

export interface MintRequest {
  guest: GuestWithEvent;
  /** The id of the guest's own live TicketSession. */
  sessionId: string;
  consent: string | undefined;
  signedXdr: string | undefined;
}

const DESTINATION_UNSUPPORTED = () =>
  new TicketRefused(
    409,
    'destination_unsupported',
    'This wallet is shared or controlled by more than one key. Please choose an ordinary wallet with a single key.'
  );

/** Whether this admission already has a request for this destination. A request for another one is refused, and never changed. */
async function hasRequestFor(admissionId: string, realm: NftConfigOn['realm'], destination: string): Promise<boolean> {
  const row = await nftDb().ticketNftMint.findUnique({
    where: { admissionId_realm: { admissionId, realm } },
    select: { destination: true },
  });
  if (row && row.destination !== destination) throw DESTINATION_CONFLICT();
  return row !== null;
}

/** The next edition number of a deployment: one above the highest ever given out. */
async function nextEdition(db: Db, deploymentId: string): Promise<number> {
  const { _max } = await db.ticketNftMint.aggregate({ where: { deploymentId }, _max: { tokenNumber: true } });
  return Number(_max.tokenNumber ?? 0) + 1;
}

/**
 * Who shares one turn: the requests of one issuer account on one network of one
 * kind of ledger. The kind belongs to it because the stand-in uses the Testnet
 * passphrase: a simulated request must never hold the turn of a real one.
 */
const issuerScope = ({ ledger, networkPassphrase, issuer }: TicketNftDeployment): string =>
  crypto.createHash('sha256').update(`${ledger}|${networkPassphrase}|${issuer}`).digest('hex');

/**
 * Asks whether the candidate number is unissued. Only an observation: the
 * caller decides nothing from it before it has the deployment's lock.
 */
async function probeEdition(ledger: NftLedger, edition: number, deploymentId: string): Promise<IssuedRead> {
  const probe = await readable(ledger.isIssued(edition));
  if (probe !== 'unavailable') return probe;
  // Unreadable is doubt, unless the ledger positively says the contract is gone (a reset network).
  const collection = await readable(ledger.collection());
  if (collection !== 'unavailable' && !collection.exists) {
    await markLost(deploymentId);
    throw new NftUnavailable('deployment_lost');
  }
  throw new NftUnavailable('ledger_unavailable');
}

type Creation = { kind: 'created'; mintId: string } | { kind: 'exists' } | { kind: 'number_taken' } | { kind: 'out_of_step' };

/**
 * Makes the request, or returns null when one already exists by now. Throws a
 * refusal otherwise; the wallet proof is used up only by a request that is made.
 */
async function createRequest(
  config: NftConfigOn,
  { guest, sessionId }: MintRequest,
  proof: { destination: string; txHash: string }
): Promise<string | null> {
  const eligible = await eligibility(config, guest, { live: true });
  if (!eligible.ok) throw new NftUnavailable(eligible.reason);
  const { admissionId, deployment } = eligible;
  const deploymentId = deployment.id;
  const { destination } = proof;
  const { challengeId } = await checkStoredChallenge(databaseChallenges(nftDb()), proof.txHash, {
    admissionId,
    sessionId,
    deploymentId,
    destination,
  });

  const ledger = ledgerFor(config);
  const control = await readable(ledger.accountControl(destination));
  if (control === 'unavailable') throw new NftUnavailable('ledger_unavailable');
  if (control === 'other') throw DESTINATION_UNSUPPORTED();

  const create = (edition: number, probe: IssuedRead) =>
    nftDb().$transaction(async (tx): Promise<Creation> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`pass-nft:${deploymentId}`}))`;
      // Everything is read again under the lock before the probe is acted on.
      const existing = await tx.ticketNftMint.findUnique({
        where: { admissionId_realm: { admissionId, realm: config.realm } },
        select: { id: true },
      });
      if (existing) return { kind: 'exists' };
      const at = new Date();
      const session = await tx.ticketSession.findUnique({ where: { id: sessionId }, select: { revokedAt: true, expiresAt: true } });
      if (!session || session.revokedAt || session.expiresAt <= at) throw SESSION_ENDED();
      const still = await stillEligibleInside(tx, guest, admissionId);
      if (!still.ok) throw new NftUnavailable(still.reason);
      const current = await tx.ticketNftDeployment.findUnique({ where: { id: deploymentId }, select: { state: true } });
      if (current?.state !== 'ACTIVE') throw new NftUnavailable(current?.state === 'LOST' ? 'deployment_lost' : 'out_of_step');
      // Another request took the number meanwhile, so the probe says nothing about this one.
      if ((await nextEdition(tx, deploymentId)) !== edition) return { kind: 'number_taken' };

      if (probe.issued) {
        // The contract knows a number this database does not: a restored or emptied database.
        await markOutOfStep(deploymentId, tx);
        return { kind: 'out_of_step' };
      }
      // Also refused when the proof ran out while this request waited for the ledger or for the lock.
      const used = await databaseChallenges(tx).consume(challengeId);
      if (used !== 'ok') throw used === 'expired' ? CHALLENGE_EXPIRED() : CHALLENGE_USED();
      const row = await tx.ticketNftMint.create({
        data: {
          admissionId,
          realm: config.realm,
          ledger: deployment.ledger,
          deploymentId,
          issuerScope: issuerScope(deployment),
          eventId: guest.eventId,
          tokenNumber: BigInt(edition),
          destination,
          consentVersion: CONSENT_VERSION,
          consentAt: at,
        },
        select: { id: true },
      });
      await nftLog(tx, 'REQUESTED', { mintId: row.id, admissionId, deploymentId });
      return { kind: 'created', mintId: row.id };
    }, LOCKING);

  for (let repeat = 0; repeat <= MAX_REPEATS; repeat++) {
    const edition = await nextEdition(nftDb(), deploymentId);
    if (edition > MAX_EDITION) throw new NftUnavailable('editions_exhausted');
    const probe = await probeEdition(ledger, edition, deploymentId);
    let made: Creation;
    try {
      made = await create(edition, probe);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // Rolled back: the admission or the number was taken. Look again, in a new transaction.
      if (await hasRequestFor(admissionId, config.realm, destination)) return null;
      continue;
    }
    if (made.kind === 'created') return made.mintId;
    if (made.kind === 'exists') return null;
    if (made.kind === 'out_of_step') throw new NftUnavailable('out_of_step');
  }
  throw new NftUnavailable('ledger_unavailable');
}

/**
 * The guest's one request for this keepsake. Returns once it exists, whether
 * this call made it or an earlier one did; anything else is a refusal.
 */
export async function requestMint(request: MintRequest): Promise<void> {
  if (request.consent !== CONSENT_VERSION || !request.signedXdr) {
    throw new TicketRefused(400, 'validation_failed', 'Please read and accept the text, then confirm with your wallet.');
  }
  const config = nftConfig();
  if (!config.on) throw new NftUnavailable(config.reason === 'off' ? 'not_enabled' : 'misconfigured');
  if (!config.canSign) throw new NftUnavailable('misconfigured');

  // The proof is read without asking whether it was used or has expired: a
  // repeat of a request whose reply was lost is answered with that request.
  const proof = readChallenge(config, request.signedXdr);
  const admission = await nftDb().ticketAdmission.findUnique({ where: { guestId: request.guest.id }, select: { id: true } });
  const alreadyRequested = async () => admission !== null && (await hasRequestFor(admission.id, config.realm, proof.destination));
  if (await alreadyRequested()) return;

  let mintId: string | null;
  try {
    mintId = await createRequest(config, request, proof);
  } catch (error) {
    // Another tab may have made the request meanwhile and used the proof: the request answers, not the refusal.
    if (error instanceof TicketRefused && (await alreadyRequested())) return;
    throw error;
  }
  if (mintId === null) {
    if (await alreadyRequested()) return;
    throw new NftUnavailable('ledger_unavailable');
  }
  await advanceQuietly(mintId);
}

// ---------------------------------------------------------------------------
// A worker's hold on a request
// ---------------------------------------------------------------------------

const WORK = {
  deployment: true,
  tries: {
    select: { txHash: true, unsignedXdr: true, txMaxTime: true, outcome: true },
    orderBy: { number: 'asc' },
  },
} satisfies Prisma.TicketNftMintInclude;
type WorkRow = Prisma.TicketNftMintGetPayload<{ include: typeof WORK }>;
type Attempt = WorkRow['tries'][number];
type Change = Prisma.TicketNftMintUpdateInput;

const NO_LEASE = { leaseUntil: null, leaseToken: null } as const;
/** The request's copies. Only ever cleared together with the proof that the transaction is dead: they hold the issuer's turn. */
const NO_TRANSACTION = { txXdr: null, txHash: null, txMaxTime: null, lastSentAt: null } as const;

/** isUnresolved, asked of the database: a transaction nobody knows the end of yet, whatever the request's status. */
export const UNRESOLVED = {
  issuedAt: null,
  OR: [{ txHash: { not: null } }, { tries: { some: { outcome: { in: [...OPEN_OUTCOMES] } } } }],
} satisfies Prisma.TicketNftMintWhereInput;

const openAttempts = (row: WorkRow) => row.tries.filter(({ outcome }) => OPEN_OUTCOMES.includes(outcome));

/**
 * The attempt behind the request's transaction: the open one its copy of the
 * hash names. When that copy is wrong or gone, any that is open: each of them
 * may still land, so they are resolved one after another. Whether its record can
 * be trusted is asked in decide.ts, before anything is done with it.
 */
function openAttempt(row: WorkRow): Attempt | null {
  const open = openAttempts(row);
  return open.find(({ txHash }) => txHash === row.txHash) ?? open[0] ?? null;
}

/**
 * The request's own row, locked until the transaction ends and read after that.
 * Nothing else is locked. The time must be taken after this call, never before
 * it: the wait for the lock can outlast a lease.
 */
async function lockRequest(tx: Db, mintId: string): Promise<WorkRow | null> {
  await tx.$queryRaw`SELECT "id" FROM "TicketNftMint" WHERE "id" = ${mintId} FOR UPDATE`;
  return tx.ticketNftMint.findUnique({ where: { id: mintId }, include: WORK });
}

/** Writes a row that is locked, as a new version, and answers with the row as it is then. */
const writeLocked = (tx: Db, { id }: WorkRow, change: Change): Promise<WorkRow> =>
  tx.ticketNftMint.update({ where: { id }, data: { ...change, version: { increment: 1 } }, include: WORK });

interface WriteOptions {
  /** What belongs to the same step, written in the same transaction. */
  also?: (tx: Db) => Promise<void>;
  /** Only while the deployment is ACTIVE, read after the lock: for closing a transaction so that a new one can follow. */
  whileActive?: boolean;
}

/** What the last gate lets through: exactly these bytes, within these limits. */
interface Cleared {
  unsignedXdr: string;
  txHash: string;
  limits: SubmitLimits;
}

/** One worker's hold on one request. It can write only while its own lease lasts and nobody else has moved the row. */
class Hold {
  /** Set once the row was no longer this worker's: the lease ran out, or someone else moved the request. */
  private lost = false;

  private constructor(
    /** As this worker last wrote it. */
    public row: WorkRow,
    /** The random name of this worker's lease. */
    readonly lease: string
  ) {}

  /** A request that can still move, or one that is over while its transaction is unresolved. */
  static async take(mintId: string): Promise<Hold | null> {
    // A random name for this worker's hold. It is not a credential: it only tells two workers apart.
    const lease = crypto.randomUUID();
    const row = await nftDb().$transaction(async (tx) => {
      const found = await lockRequest(tx, mintId);
      if (!found || !(isOpen(found.status) || isUnresolved({ ...found, reserved: openAttempt(found) }))) return null;
      const at = new Date();
      if (found.leaseUntil && found.leaseUntil >= at) return null;
      return writeLocked(tx, found, { leaseToken: lease, leaseUntil: new Date(at.getTime() + LEASE_MS) });
    }, LOCKING);
    return row && new Hold(row, lease);
  }

  /**
   * The budget of this pass for its ledger reads: whether that many requests, one
   * after the other, end before the last 5 seconds of the lease even when each
   * takes as long as it may. Those seconds belong to what comes after a read.
   */
  hasTimeFor(requests: number): boolean {
    const { leaseUntil } = this.row;
    return leaseUntil !== null && Date.now() + requests * REQUEST_MS <= leaseUntil.getTime() - LEASE_MARGIN_MS;
  }

  /** Still this worker's: the version it last wrote, its own lease, and time left on it. */
  private isHeld(row: WorkRow, at: Date): boolean {
    return row.version === this.row.version && this.lease === row.leaseToken && row.leaseUntil !== null && row.leaseUntil > at;
  }

  /**
   * The one way to write, but for the last gate's own note. In one transaction
   * the row is locked, then the time is taken, and only then it is asked whether
   * the row is still this worker's. While the lock lasts nobody can take the
   * request over, whatever the clock says. `step` answers with the change, or
   * with null to write nothing.
   */
  private async fenced(step: (tx: Db, row: WorkRow) => Promise<Change | null>): Promise<boolean> {
    if (this.lost) return false;
    const written = await nftDb().$transaction(async (tx) => {
      const row = await lockRequest(tx, this.row.id);
      if (!row || !this.isHeld(row, new Date())) return 'lost' as const;
      const change = await step(tx, row);
      return change && writeLocked(tx, row, change);
    }, LOCKING);
    if (written === 'lost') this.lost = true;
    if (written === null || written === 'lost') return false;
    this.row = written;
    return true;
  }

  /** Writes the row and, in the same transaction, whatever belongs to that step. False: nothing was written, stop at once. */
  write(change: Change, { also, whileActive = false }: WriteOptions = {}): Promise<boolean> {
    return this.fenced(async (tx, row) => {
      if (whileActive && row.deployment.state !== 'ACTIVE') return null;
      await also?.(tx);
      return change;
    });
  }

  /**
   * Reserves a prepared transaction: its attempt, and the request's copies of
   * it. Preparing asks the network and can take long, so the permission is read
   * again here, after the lock and before anything is written. The answer is
   * that permission, and only with 'yes' something was reserved. Null: the
   * request is no longer this worker's.
   */
  async reserve({ unsignedXdr, txHash, maxTime }: PreparedMint): Promise<Permission | null> {
    let permission = null as Permission | null;
    await this.fenced(async (tx, row) => {
      permission = await maySign(row, tx);
      if (permission !== 'yes') return null;
      const number = row.attempts + 1;
      await tx.ticketNftAttempt.create({ data: { mintId: row.id, number, unsignedXdr, txHash, txMaxTime: maxTime } });
      return { status: 'SUBMITTED', attempts: number, txXdr: unsignedXdr, txHash, txMaxTime: maxTime, lastSentAt: null };
    });
    return permission;
  }

  /**
   * The last gate, and the only way to a signature. One transaction, in exactly
   * this order:
   *   1. the row is locked, then loaded with its attempts and its deployment;
   *   2. whatever needs neither a permission nor the time is checked;
   *   3. the monotonic clock is read;
   *   4. the permissions are read, on the same connection. They are the last
   *      reads: nothing is read after them;
   *   5. the wall clock is read, for the lease and for the note of the send;
   *   6. one plain update notes the send. It loads nothing back, so this
   *      worker's copy of the row is brought up to date in memory;
   *   7. commit.
   * So a decision that was committed while this waited for the lock is seen, and
   * so is a lease that ran out meanwhile.
   *
   * A decision that is committed after step 4 read it is not seen here. What
   * bounds that is `signBefore`: it counts from step 3, so slow permission reads,
   * a slow update and a slow commit all use up the same 2 seconds. The driver
   * looks at it twice. When they are over at the first look, nothing is signed;
   * at the second, the signature it has just made is thrown away unsent.
   */
  async passGate(config: NftConfigOn, ledger: NftLedger): Promise<Cleared | null> {
    const { version, txHash } = this.row;
    if (this.lost || txHash === null) return null;
    const held = { leaseToken: this.lease, version, txHash };
    const passed = await nftDb().$transaction(async (tx) => {
      const row = await lockRequest(tx, this.row.id);
      const attempt = row && openAttempt(row);
      if (!row || !attempt) return null;
      const { leaseToken, leaseUntil } = row;
      const stored = { ...rowFacts(ledger, row), version: row.version, leaseToken };
      if (!leaseUntil || !isStillToSend({ row: stored, held, deployment: deploymentFacts(config, row) })) return null;

      const asked = performance.now();
      const permission = await maySign(row, tx);
      const at = new Date();
      if (!maySend({ permission, leaseUntil, at })) return null;

      await tx.ticketNftMint.updateMany({ where: { id: row.id }, data: { lastSentAt: at, version: { increment: 1 } } });
      const limits: SubmitLimits = {
        notAfter: new Date(leaseUntil.getTime() - LEASE_MARGIN_MS),
        signBefore: asked + GATE_TO_SEND_MS,
      };
      return {
        row: { ...row, lastSentAt: at, version: row.version + 1 },
        cleared: { unsignedXdr: attempt.unsignedXdr, txHash: attempt.txHash, limits },
      };
    }, LOCKING);
    if (!passed) return null;
    this.row = passed.row;
    return passed.cleared;
  }

  /** The contract is gone. Only while this worker holds its request, which is asked in the transaction that marks. */
  async markDeploymentLost(): Promise<void> {
    if (this.lost) return;
    await markLost(this.row.deploymentId, async (tx) => {
      const row = await lockRequest(tx, this.row.id);
      return row !== null && this.isHeld(row, new Date());
    });
  }

  /**
   * Gives the lease back, unless the row has moved on or a final step already
   * cleared it. It writes nothing else and needs no time, so one conditional
   * statement is enough.
   */
  async release(): Promise<void> {
    if (this.lost || this.row.leaseToken !== this.lease) return;
    await nftDb().ticketNftMint.updateMany({
      where: { id: this.row.id, version: this.row.version, leaseToken: this.lease },
      data: { ...NO_LEASE, version: { increment: 1 } },
    });
  }
}

// ---------------------------------------------------------------------------
// Moving a request forward
// ---------------------------------------------------------------------------

function describe(ledger: NftLedger, unsignedXdr: string): MintFacts | null {
  try {
    return ledger.describe(unsignedXdr);
  } catch {
    return null;
  }
}

/** A transaction as its attempt records it, with what its bytes say themselves. */
const recordOf = (ledger: NftLedger, { txHash, unsignedXdr, txMaxTime }: Attempt): AttemptRecord => ({
  txHash,
  described: describe(ledger, unsignedXdr),
  maxTime: txMaxTime,
});

/** Whether the request's own copies say the same as this attempt, and it is the only open one. */
const isCopied = (row: WorkRow, { txHash, unsignedXdr, txMaxTime }: Attempt): boolean =>
  openAttempts(row).length === 1 &&
  row.txHash === txHash &&
  row.txXdr === unsignedXdr &&
  row.txMaxTime?.getTime() === txMaxTime.getTime();

function rowFacts(ledger: NftLedger, row: WorkRow): RowFacts {
  const reserved = openAttempt(row);
  return {
    status: row.status,
    tokenNumber: Number(row.tokenNumber),
    destination: row.destination,
    attempts: row.attempts,
    txHash: row.txHash,
    reserved: reserved && { ...recordOf(ledger, reserved), copied: isCopied(row, reserved) },
    others: row.tries.filter((attempt) => attempt !== reserved).map((attempt) => recordOf(ledger, attempt)),
    lastSentAt: row.lastSentAt,
    issuedAt: row.issuedAt,
    issuedLedger: row.issuedLedger,
  };
}

const deploymentFacts = (config: NftConfigOn, { deployment }: WorkRow): DeploymentFacts => ({
  configured: isConfigured(config, deployment),
  named: isNamed(config, deployment),
  reachable: isReachable(config, deployment),
  state: deployment.state,
  collection: deployment.collection,
  issuer: deployment.issuer,
  baseUri: deployment.baseUri,
});

/**
 * The driver for this request's own contract. For any contract but the one the
 * settings name it can only read: it gets no key, and that contract's issuer,
 * without which the bytes of its transactions could not be described.
 */
function ledgerOf(config: NftConfigOn, { deployment }: WorkRow): NftLedger {
  if (isConfigured(config, deployment)) return ledgerFor(config);
  const { collection, issuer, baseUri } = deployment;
  return ledgerFor({
    ...config,
    canSign: false,
    issuerSecret: undefined,
    challengeSecret: undefined,
    collection,
    issuer,
    baseUri,
  });
}

/**
 * Every transaction ever reserved for the request, looked up again: all of them,
 * or 'unavailable' when one cannot be read. There are at most three, whatever
 * PASS_NFT_MAX_ATTEMPTS says now, and they are asked for side by side: one after
 * the other they could outlast the lease in every pass. No database connection
 * is held meanwhile.
 */
async function lookupAttempts(ledger: NftLedger, row: WorkRow): Promise<NonNullable<Facts['attempts']>> {
  const answers = await Promise.all(
    row.tries.map(async ({ txHash, outcome }) => {
      const tx = await readable(ledger.lookup(txHash));
      return tx === 'unavailable' ? tx : { txHash, outcome, ...tx };
    })
  );
  const known = answers.filter((answer): answer is Exclude<typeof answer, 'unavailable'> => answer !== 'unavailable');
  return known.length === answers.length ? known : 'unavailable';
}

async function prepare(ledger: NftLedger, row: WorkRow): Promise<NonNullable<Facts['prepared']>> {
  try {
    const prepared = await readable(ledger.prepareMint(row.destination, Number(row.tokenNumber), VALID_SECONDS));
    return prepared === 'unavailable' ? prepared : { ...prepared, described: describe(ledger, prepared.unsignedXdr) };
  } catch (error) {
    if (error instanceof MintRefused) return { refused: error.code };
    throw error;
  }
}

/**
 * By the hash of a transaction: the newest ledger of the first answer that
 * proved it dead. It is closed only once a later ledger says that its number is
 * not issued, and in one pass both answers usually name the same ledger, so
 * without this no pass would get further than the one before. Kept in this
 * process only: after a restart the next answer counts as the first one.
 */
const deadSince = new Map<string, number>();

type Reading = Extract<Action, { do: 'read' }>['what'];

/**
 * How many requests each reading makes one after the other, at most; those made
 * side by side count once. It follows ledger-rpc.ts, which needs the most.
 *
 * The question whether the ledger is there is not in it. Its answer is believed
 * for a minute, so it falls into a pass now and then and makes one read longer
 * by one request. The last 5 seconds of the lease are as long as that: the read
 * still ends within the lease, and is not decided on when it ends inside them.
 */
const REQUESTS: Record<Reading, number> = {
  tx: 2,
  issued: 1,
  issued_after_refusal: 1,
  attempts: 2,
  // Two for the URI, then two for the owner.
  token: 4,
  // Asked of the database only.
  permission: 0,
  collection: 2,
  prepared: 2,
};

async function readFacts(what: Reading, ledger: NftLedger, row: WorkRow): Promise<Facts> {
  const edition = Number(row.tokenNumber);
  switch (what) {
    case 'tx': {
      const attempt = openAttempt(row);
      if (!attempt) return { tx: 'unavailable' };
      return { tx: await readable(ledger.lookup(attempt.txHash)), deadSince: deadSince.get(attempt.txHash) };
    }
    case 'issued':
      return { issued: await readable(ledger.isIssued(edition)) };
    case 'issued_after_refusal':
      return { issuedAfterRefusal: await readable(ledger.isIssued(edition)) };
    case 'attempts':
      return { attempts: await lookupAttempts(ledger, row) };
    case 'token':
      return { uri: await readable(ledger.tokenUri(edition)), owner: await readable(ledger.ownerOf(edition)) };
    case 'permission':
      return { permission: await maySign(row) };
    case 'collection':
      return { collection: await readable(ledger.collection()) };
    case 'prepared':
      return { prepared: await prepare(ledger, row) };
  }
}

/**
 * Whether another request of the same issuer account holds the issuer's turn:
 * a reserved transaction nobody knows the end of yet, whatever the request's
 * status. The index TicketNftMint_one_live_tx asks the same of the request's
 * own copy of the hash; here an open attempt counts too, so that a request
 * whose copies were cleared by hand still holds the turn.
 *
 * The turn is taken by the reservation. Exactly two writes give it back, and
 * both take their evidence from the attempt, never from the request's copies:
 *   (a) the success is recorded (issuedAt), from a lookup of that transaction;
 *   (b) the transaction is closed because it cannot land any more: it failed on
 *       the ledger, or it is not found by an answer whose newest ledger closed
 *       after the latest valid time in the attempt's own bytes. The same write
 *       closes that one attempt and clears txXdr, txHash and txMaxTime. An open
 *       request of the contract the settings name also needs the number to have
 *       been read after that: as not issued, at a later ledger, or as issued.
 * Both need an attempt whose record is whole (isWhole in decide.ts): its bytes
 * can be described, have the stored hash and latest valid time, and are this
 * request's mint. Without that its transaction is not even looked up, and no
 * time that passes gives the turn back.
 * How far back the node remembers plays no part in (b): whatever it remembers,
 * that transaction can never be accepted again. It decides only what is written
 * on the attempt, "expired" or "expired_unseen" (fateOf in decide.ts).
 *
 * What that means for each end state:
 *   SAVED, MOVED    (a), before the state is reached: both need the recorded success.
 *   FAILED          one_attempt, two_attempts, three_attempts (as many as were reserved): (b), in the write that
 *                   fails the request, when a dead transaction was still open.
 *                   admission_denied: nothing to give back, it needs a request without a transaction.
 *                   Should one hold a transaction all the same, the sweep goes on until (a) or (b).
 *   BLOCKED         uri_mismatch, success_without_token: (a), recorded before.
 *                   issued_without_proof, issued_history_gone: (b), in the same write, when a dead
 *                   transaction was still open.
 *                   stored_tx_mismatch on a reserved transaction (the attempt is whole, the request's
 *                   copies differ): NOT given back by the block. The sweep goes on by the attempt's hash
 *                   and bytes until (a) or (b); the status stays BLOCKED.
 *                   attempt_record_mismatch on a reserved transaction (the attempt is not whole): NOT
 *                   given back at all, until a person has sorted out the attempt.
 *                   Every other block is decided before a reservation: nothing to give back.
 *   SUSPENDED       deployment_not_configured: (a) before it, or (b) in the same write, by reading only.
 *                   Any other: NOT given back by the suspension. The sweep goes on until (a) or (b); the
 *                   status stays SUSPENDED.
 *   Deployment lost Its open requests are SUSPENDED, so the same holds: the loss itself gives nothing back.
 *                   A request SAVED or MOVED before the loss gave it back then.
 * FAILED, BLOCKED or SUSPENDED with an attempt that is not whole: the status stays, the failure code becomes
 * attempt_record_mismatch, and the turn is kept until a person has sorted out the attempt.
 *
 * After a real network reset the new chain's clock passes the latest valid time,
 * so the transaction cannot land any more and the turn comes back by (b). The
 * attempt then reads "expired_unseen" when the new chain began after the
 * transaction's window.
 *
 * It is kept for as long as nothing can be proven: the ledger does not answer, a
 * request names a hash without an open attempt behind it, the attempt's record
 * is not whole, or the sweep is switched off everywhere.
 */
async function issuerBusy(row: Pick<WorkRow, 'id' | 'issuerScope'>): Promise<boolean> {
  const other = await nftDb().ticketNftMint.findFirst({
    where: { ...UNRESOLVED, issuerScope: row.issuerScope, id: { not: row.id } },
    select: { id: true },
  });
  return other !== null;
}

/** No attempt fits this outcome, or more than one: the records contradict each other, and the whole write is undone. */
class AttemptMismatch extends Error {
  readonly code = 'nft_attempt_mismatch';
}

/** Closed because it could not land any more. A lookup that finds it successful after all is still the ledger's word. */
const EXPIRED_OUTCOMES = ['expired', 'expired_unseen', 'expired_unissued'];

/**
 * Writes what became of one attempt, which must still be open. Only a success
 * may also replace one of the expired outcomes: when the number turns out to be
 * issued, every earlier transaction is looked up once more.
 */
async function setOutcome(tx: Db, mintId: string, txHash: string, outcome: string): Promise<void> {
  const from = outcome === 'succeeded' ? [...OPEN_OUTCOMES, ...EXPIRED_OUTCOMES] : [...OPEN_OUTCOMES];
  const { count } = await tx.ticketNftAttempt.updateMany({ where: { mintId, txHash, outcome: { in: from } }, data: { outcome } });
  if (count !== 1) throw new AttemptMismatch('save as NFT: an outcome fits no single attempt');
}

/**
 * By the id of a request: how many times in a row a send was not made because
 * the 2 seconds of GATE_TO_SEND_MS were over. Nothing is decided from it. It
 * only makes a server visible that is too slow to send at all. Kept in this
 * process only.
 */
const missedSends = new Map<string, number>();

/**
 * One more. From the second in a row on each writes a line with the id, the
 * count, and `ms`: from the start of the permission reads to the driver's check.
 */
function noteMissedSend(mintId: string, ms: number): void {
  const count = (missedSends.get(mintId) ?? 0) + 1;
  missedSends.set(mintId, count);
  if (count >= 2) logger.warn({ mintId, count, ms: Math.round(ms) }, 'save as NFT was not sent in time');
}

/** The last gate, the send, and a note of the ledger's first answer, which is never an outcome. */
async function send(hold: Hold, config: NftConfigOn, ledger: NftLedger): Promise<void> {
  // Before the gate, never after it: a question to the network would let the permission grow old.
  if (!hold.hasTimeFor(1) || (await readable(ledger.ready())) === 'unavailable') return;
  const cleared = await hold.passGate(config, ledger);
  if (!cleared) return;

  // The gate has committed, and nothing may be awaited before this call. The driver looks at both limits immediately
  // before it signs and again immediately before the request leaves.
  const { id: mintId } = hold.row;
  const { unsignedXdr, txHash, limits } = cleared;
  let answer: SubmitResult;
  let checkedAt: number;
  try {
    const sending = ledger.submit(unsignedXdr, txHash, limits);
    // It awaits nothing before its last look at the limits, so this is the time of that look.
    checkedAt = performance.now();
    answer = await sending;
  } catch (error) {
    if (!(error instanceof MintRefused)) throw error;
    // The ceiling was lowered after this transaction was reserved, or what the round may still spend no longer holds
    // it beside what was signed since, so it was not signed. It stays reserved and is looked up like any other. Once
    // it is dead, the next preparation is refused the same way and blocks the request.
    // When it was the last one the request may have (maxAttempts), there is no next preparation: the request fails.
    logger.warn({ mintId, failure: error.code }, 'save as NFT was not sent');
    return;
  }

  // 'unknown' may have been sent and 'not_sent' was not. Neither says anything about the transaction, so nothing is
  // written. The next pass goes through the whole gate again.
  if (answer === 'not_sent') {
    // Another reason (the end of the lease, a network not known any more) neither adds to the count nor ends it.
    if (checkedAt >= limits.signBefore) noteMissedSend(mintId, checkedAt - (limits.signBefore - GATE_TO_SEND_MS));
    return;
  }
  // For the count 'unknown' is a send: it was not the 2 seconds that stopped it.
  missedSends.delete(mintId);
  if (answer === 'unknown') return;
  const outcome = answer === 'accepted' ? 'sent' : 'rejected_at_submission';
  await hold.write({}, { also: (tx) => setOutcome(tx, mintId, txHash, outcome) });
}

/**
 * Takes steps until the request is final, has to wait, or the time is up.
 *
 * The one budget for everything a pass asks the ledger is its lease
 * (Hold.hasTimeFor). A read that might not end in time is not started, and an
 * answer that came later than that is not decided on. Either way the pass ends
 * there: the request waits, a reserved transaction keeps the issuer's turn, and
 * nothing is written that earlier reads had not established. The next pass
 * begins again, with a whole lease, and mostly with the ledger already known to
 * be there (ledger.ts), so it gets further.
 *
 * `startBy` is not another budget: somebody waits for this pass, so no new
 * reading is started after it. What was read until then is decided on.
 */
async function work(hold: Hold, config: NftConfigOn, startBy: number): Promise<void> {
  const ledger = ledgerOf(config, hold.row);
  let facts: Facts = {};
  for (;;) {
    const { row } = hold;
    const { id: mintId, admissionId, deploymentId } = row;
    const close = async (tx: Db, closing: Closing | undefined) => {
      if (!closing) return;
      await setOutcome(tx, mintId, closing.txHash, closing.outcome);
      deadSince.delete(closing.txHash);
    };
    const action = decide({
      row: rowFacts(ledger, row),
      deployment: deploymentFacts(config, row),
      signing: config.canSign,
      maxAttempts: config.maxAttempts,
      facts,
      at: new Date(),
    });
    switch (action.do) {
      case 'done':
        return;
      case 'wait':
        if (action.dead) deadSince.set(action.dead.txHash, action.dead.ledger);
        return;
      case 'read':
        if (Date.now() >= startBy || !hold.hasTimeFor(REQUESTS[action.what])) return;
        facts = { ...facts, ...(await readFacts(action.what, ledger, row)) };
        if (!hold.hasTimeFor(0)) return;
        break;
      case 'record': {
        // The transaction's own ledger and close time, not those of the answer that reported it.
        const issued = { issuedTxHash: action.txHash, issuedLedger: action.ledger, issuedAt: action.closedAt };
        const recorded = await hold.write(
          { ...issued, ...(action.closing ? NO_TRANSACTION : {}) },
          {
            also: async (tx) => {
              await setOutcome(tx, mintId, action.txHash, 'succeeded');
              await close(tx, action.closing);
            },
          }
        );
        if (!recorded) return;
        facts = {};
        break;
      }
      case 'close': {
        const cleared = { status: 'REQUESTED', ...NO_TRANSACTION } as const;
        if (!(await hold.write(cleared, { also: (tx) => close(tx, action.closing), whileActive: true }))) return;
        // The number was just read as not issued: that reading also opens the next reservation.
        facts = { issued: facts.issued };
        break;
      }
      case 'resolve':
        await hold.write(NO_TRANSACTION, { also: (tx) => close(tx, action.closing) });
        return;
      case 'flag':
        // Written once. The status, the transaction and the issuer's turn stay as they are, for a person.
        if (row.failure !== action.failure && (await hold.write({ failure: action.failure }))) {
          logger.warn({ mintId, failure: action.failure }, 'save as NFT needs a person');
        }
        return;
      case 'reserve': {
        // Wait for the issuer's turn by looking first. The index TicketNftMint_one_live_tx stays the guard for two
        // requests that look at the same moment; an undone transaction should not be the usual way to wait.
        if (await issuerBusy(row)) return;
        let permission: Permission | null;
        try {
          permission = await hold.reserve(action.prepared);
        } catch (error) {
          // Another request has the issuer's turn. This transaction was never signed: drop it and wait.
          if (isUniqueViolation(error)) return;
          throw error;
        }
        if (!permission) return;
        // Reserved: what is sent is checked against the attempt as it was stored, not against the preparation.
        // Otherwise the preparation is dropped, and decide() says what the permission means, as after any reading of it.
        facts = permission === 'yes' ? { justReserved: true } : { issued: facts.issued, permission };
        break;
      }
      case 'send':
        await send(hold, config, ledger);
        return;
      case 'settle':
        await hold.write(
          { status: action.status, observedLedger: action.observedLedger, savedAt: new Date(), ...NO_LEASE },
          { also: (tx) => nftLog(tx, action.status, { mintId, admissionId, deploymentId }) }
        );
        return;
      case 'fail':
      case 'block': {
        const status = action.do === 'fail' ? 'FAILED' : 'BLOCKED';
        const { failure, closing } = action;
        // A reserved transaction leaves the row only with the proof that it is dead. Otherwise it keeps the issuer's turn.
        await hold.write(
          { status, failure, ...NO_LEASE, ...(closing ? NO_TRANSACTION : {}) },
          {
            also: async (tx) => {
              await close(tx, closing);
              await nftLog(tx, status, { mintId, admissionId, deploymentId, detail: { failure } });
            },
          }
        );
        return;
      }
      case 'suspend': {
        const { failure, closing } = action;
        // Without that proof the transaction stays: the next pass resolves it.
        await hold.write(
          { status: 'SUSPENDED', failure, ...NO_LEASE, ...(closing ? NO_TRANSACTION : {}) },
          { also: (tx) => close(tx, closing) }
        );
        return;
      }
      case 'mark_lost':
        await hold.markDeploymentLost();
        return;
    }
  }
}

/**
 * Moves one request forward, within one lease. No new reading is started after
 * `waitsMs`, for a caller who waits; Infinity leaves the lease as the only
 * limit. The only code that talks to the ledger for a request. Does nothing when
 * another worker holds it; callers read the row again for their answer. In
 * reconcile mode (workConfig) it reads and records outcomes and sends nothing.
 */
export async function advance(mintId: string, waitsMs = GUEST_WAITS_MS): Promise<void> {
  const config = workConfig();
  if (!config.on) return;
  const hold = await Hold.take(mintId);
  if (!hold) return;
  try {
    await work(hold, config, Date.now() + waitsMs);
    // Nothing of a request that is over is ever sent again.
    if (!isOpen(hold.row.status)) missedSends.delete(mintId);
  } finally {
    await hold.release();
  }
}

/** advance() for callers whose own answer must not depend on it: a failure is logged as a code, and the sweep tries again. */
export async function advanceQuietly(mintId: string, waitsMs?: number): Promise<void> {
  try {
    await advance(mintId, waitsMs);
  } catch (error) {
    logger.error({ mintId, failure: failureCode(error) }, 'save as NFT step failed');
  }
}
