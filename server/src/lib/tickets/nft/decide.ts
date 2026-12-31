/**
 * What to do next for one request: the pure half of mint.ts.
 *
 * decide() looks at the stored row, its deployment and the facts read so far,
 * and names one next step: read something, write something, send, or wait. It
 * reads and writes nothing itself. The rules it keeps:
 *
 * - Doubt is "wait". A fact that could not be read is 'unavailable', and no
 *   branch takes it for a value.
 * - Only a reserved transaction the ledger reported successful is evidence of
 *   issuance. Owning the token alone never makes a request saved.
 * - A dead transaction of an open request is closed, and a new one reserved,
 *   only after is_issued read false at a later ledger than the newest one of
 *   the answer that proved it dead. The same ledger is not enough. A request
 *   that is over, or whose contract the settings no longer name, never gets a
 *   new one, so there the answer about the transaction itself is enough.
 * - At most `maxAttempts` transactions are ever reserved (the setting
 *   PASS_NFT_MAX_ATTEMPTS: one, two or three), all for the same number and
 *   destination. When the last one is dead and the number is not issued, the
 *   request ends.
 * - What a reserved transaction is, and until when it can land, is read from
 *   the bytes of its own attempt, which is written once. The request's copies
 *   of them decide nothing: a copy that differs blocks the request.
 * - An attempt establishes something only while its record is whole (isWhole).
 *   Otherwise its transaction is not even looked up: the request is blocked, or
 *   keeps its status when it is over, and holds the issuer's turn until a
 *   person has sorted it out.
 * - A reserved transaction holds the issuer's turn, whatever the request's
 *   status, until the ledger has shown that it landed or never can.
 * - The ledger's clock alone says how long a transaction can land. The server's
 *   clock is for leases and for the pause between two sends.
 */
import type { TicketNftStatus } from '@prisma/client';
import type { Permission } from './eligibility.js';
import type { CollectionRead, IssuedRead, MintFacts, MintRefused, OwnerRead, PreparedMint, TxLookup, UriRead } from './ledger.js';

/** The highest edition number (an unsigned 32-bit token id). */
export const MAX_EDITION = 4_294_967_295;
/** The same transaction is sent again at most this often. */
const RESEND_MS = 5_000;
/**
 * Nothing is sent any more this long before the lease ends: a send takes up to
 * 5 seconds, and it has to be over before another worker can take the request.
 */
export const LEASE_MARGIN_MS = 5_000;
/**
 * The longest time from the start of the last gate's permission reads
 * (Hold.passGate in mint.ts) to the signature and to the request leaving. It
 * covers everything in between: the reads themselves, the gate's one update,
 * its commit, and a process that stood still. Measured on a clock that never
 * jumps (performance.now()), never on the wall clock. The driver checks it as
 * `signBefore` immediately before it signs and again immediately before the
 * request leaves, and answers 'not_sent' once it is over. At the first check
 * nothing has been signed. At the second a signature exists, and is thrown away
 * unsent. A decision committed inside this time may not be seen.
 */
export const GATE_TO_SEND_MS = 2_000;
/** A prepared transaction may be valid for at most this long. */
const MAX_VALID_MS = 300_000;

/** The attempt outcomes of a transaction nobody knows the end of yet. */
export const OPEN_OUTCOMES: readonly string[] = ['reserved', 'sent', 'rejected_at_submission'];

/** The attempt behind a request says something its own bytes do not, or the request is for another mint. Only a person ends this. */
const RECORD_MISMATCH = 'attempt_record_mismatch';

/** A transaction as its attempt records it: written once, before any signature existed. */
export interface AttemptRecord {
  txHash: string;
  /** What the attempt's own bytes are; null when they cannot be described. */
  described: MintFacts | null;
  /** The latest valid time written down beside the bytes. */
  maxTime: Date;
}

/** The attempt behind the request's reserved transaction. */
export interface Reserved extends AttemptRecord {
  /** The request's own copies are the same, and it has no other open attempt. */
  copied: boolean;
}

export interface RowFacts {
  status: TicketNftStatus;
  tokenNumber: number;
  destination: string;
  attempts: number;
  /** The request's copy of the hash of its reserved transaction. */
  txHash: string | null;
  /** The attempt behind it, or null when none is open. */
  reserved: Reserved | null;
  /** Every other attempt of the request, closed ones included. */
  others: AttemptRecord[];
  lastSentAt: Date | null;
  issuedAt: Date | null;
  issuedLedger: number | null;
}

export interface DeploymentFacts {
  /** Whether it is the deployment the settings name, issuer and base URI included. */
  configured: boolean;
  /** Whether it is at least the contract the settings name. */
  named: boolean;
  /** Whether it is on the ledger and network the settings name, so that its transactions can be looked up. */
  reachable: boolean;
  state: string;
  collection: string;
  issuer: string;
  baseUri: string;
}

export type Prepared = PreparedMint & { described: MintFacts | null };

/** What was read in this pass. Absent: not read yet. */
export interface Facts {
  /** The transaction was reserved in this pass, a moment ago: send it without looking it up first. */
  justReserved?: boolean;
  tx?: TxLookup | 'unavailable';
  /** The newest ledger of the first answer that proved the reserved transaction dead, when an earlier pass had one. */
  deadSince?: number;
  issued?: IssuedRead | 'unavailable';
  /** is_issued read once more, after the contract refused to prepare a mint because the number is issued. */
  issuedAfterRefusal?: IssuedRead | 'unavailable';
  /** Every transaction ever reserved for the request, looked up again. `outcome`: what its attempt says so far. */
  attempts?: Array<{ txHash: string; outcome: string } & TxLookup> | 'unavailable';
  uri?: UriRead | 'unavailable';
  owner?: OwnerRead | 'unavailable';
  permission?: Permission;
  collection?: CollectionRead | 'unavailable';
  prepared?: Prepared | { refused: MintRefused['code'] } | 'unavailable';
}

/**
 * How a reserved transaction ended that can never land any more:
 * 'failed_on_ledger'  the ledger says so;
 * 'expired'           past its time, and it did not land: the node remembers every ledger it could be in;
 * 'expired_unseen'    past its time, and whether it landed cannot be told: the node has forgotten some of them.
 */
type Fated = 'failed_on_ledger' | 'expired' | 'expired_unseen';
/** 'expired_unissued': past its time, and the number was read as not issued at a later ledger. So it did not land, whoever remembers what. */
export type DeadOutcome = Fated | 'expired_unissued';
/** The reserved transaction that is proven dead, and how. Closed in the same write as the step that names it. */
export interface Closing {
  txHash: string;
  outcome: DeadOutcome;
}

/**
 * Why a request ends that may reserve nothing more. The word says how many
 * transactions were reserved for it, not what the bound is: the bound may have
 * been lowered since. The database allows three at most.
 */
type AttemptsUsed = 'one_attempt' | 'two_attempts' | 'three_attempts';

export type Action =
  | { do: 'done' }
  /**
   * `dead`: a transaction was proven dead by an answer whose newest ledger was this one, and a later ledger has to say
   * that the number is not issued. The next pass gets that ledger back as Facts.deadSince.
   */
  | { do: 'wait'; dead?: { txHash: string; ledger: number } }
  | {
      do: 'read';
      what: 'tx' | 'issued' | 'issued_after_refusal' | 'attempts' | 'token' | 'permission' | 'collection' | 'prepared';
    }
  /** Its transaction stays, and with it the issuer's turn, unless `closing` proves it dead in the same write. */
  | { do: 'suspend'; failure: 'deployment_lost' | 'out_of_step' | 'deployment_not_configured'; closing?: Closing }
  | { do: 'mark_lost' }
  /** `ledger` and `closedAt` are the transaction's own, never those of the answer that reported it. */
  | { do: 'record'; txHash: string; ledger: number; closedAt: Date; closing?: Closing }
  | { do: 'settle'; status: 'SAVED' | 'MOVED'; observedLedger: number }
  /** Closes a dead transaction and opens the request for a new one. */
  | { do: 'close'; closing: Closing }
  /** Closes a dead transaction of a request that is over: the issuer's turn is given back, the status stays. */
  | { do: 'resolve'; closing: Closing }
  /** Only notes why a request that is over needs a person. Its status, its transaction and the issuer's turn stay. */
  | { do: 'flag'; failure: typeof RECORD_MISMATCH }
  | { do: 'reserve'; prepared: PreparedMint }
  | { do: 'send' }
  | { do: 'fail'; failure: AttemptsUsed | 'admission_denied'; closing?: Closing }
  | { do: 'block'; failure: string; closing?: Closing };

export interface DecideInput {
  row: RowFacts;
  deployment: DeploymentFacts;
  /** false: read and record outcomes only. Nothing is prepared, reserved or sent, whatever the row says. */
  signing: boolean;
  /** How many transactions may ever be reserved for the request, dead ones included. At least 1. */
  maxAttempts: number;
  facts: Facts;
  /** The server's clock: only for the pause between two sends. */
  at: Date;
}

const WAIT: Action = { do: 'wait' };
const read = (what: Extract<Action, { do: 'read' }>['what']): Action => ({ do: 'read', what });
const block = (failure: string, closing?: Closing): Action => ({ do: 'block', failure, ...(closing ? { closing } : {}) });

const attemptsUsed = ({ attempts }: RowFacts): AttemptsUsed =>
  attempts === 1 ? 'one_attempt' : attempts === 2 ? 'two_attempts' : 'three_attempts';

export const isOpen = (status: TicketNftStatus): boolean => status === 'REQUESTED' || status === 'SUBMITTED';

/**
 * Whether the request holds a transaction nobody knows the end of yet, and with it the issuer's turn. The index
 * TicketNftMint_one_live_tx sees the request's own copy only; an open attempt counts also when that copy is gone.
 */
export const isUnresolved = (row: { txHash: string | null; issuedAt: Date | null; reserved: unknown }): boolean =>
  row.issuedAt === null && (row.txHash !== null || row.reserved !== null);

/** A record whose bytes say all of it themselves. */
type Whole = AttemptRecord & { described: MintFacts & { maxTime: Date } };

/**
 * Whether a transaction's record can be trusted: its bytes can be described,
 * they have the hash and the latest valid time written down beside them, with an
 * earliest one before it, and they are exactly this request's mint: contract,
 * issuer, destination and number.
 *
 * Asked before an attempt establishes anything at all: a success, a failure, an
 * expiry, the end of the issuer's turn, or the right to a replacement. A record
 * that is not whole may name somebody else's transaction, so what the ledger
 * says about its hash proves nothing, and nothing else in it can stand in for
 * the bytes.
 */
function isWhole<R extends AttemptRecord>(
  record: R,
  row: Pick<RowFacts, 'destination' | 'tokenNumber'>,
  deployment: DeploymentFacts
): record is R & Whole {
  const { txHash, described, maxTime } = record;
  return (
    described !== null &&
    described.maxTime !== null &&
    described.hash === txHash &&
    described.collection === deployment.collection &&
    described.source === deployment.issuer &&
    described.to === row.destination &&
    described.tokenNumber === row.tokenNumber &&
    described.maxTime.getTime() === maxTime.getTime() &&
    described.minTime.getTime() < maxTime.getTime()
  );
}

/**
 * What an answer that is not a success says about the reserved transaction.
 *
 * It can never land any more once a ledger has closed after its latest valid
 * time. That alone releases the issuer's turn and lets the attempt be closed:
 * whatever the node remembers, no ledger will ever accept it again.
 *
 * Whether it did land is another question, and "not found" answers it only when
 * the node still remembers every ledger the transaction could be in. An RPC
 * server keeps a limited history: once that begins after the earliest valid
 * time, a mint that landed is "not found" as well. This decides only which of
 * the two outcomes is written down, 'expired' or 'expired_unseen'.
 *
 * Both times are read from the attempt's own bytes, so this is asked of a whole
 * record only. There is nothing to fall back on: a transaction whose bytes
 * cannot be described never counts as dead, however late it is.
 */
function fateOf(tx: TxLookup, { described: { minTime, maxTime } }: Whole): 'may_land' | Fated {
  if (tx.status === 'failed') return 'failed_on_ledger';
  if (tx.latestLedgerClosedAt.getTime() <= maxTime.getTime()) return 'may_land';
  // "At or before": on a young ledger the first mint is prepared on the very oldest one.
  return tx.oldestLedgerClosedAt.getTime() <= minTime.getTime() ? 'expired' : 'expired_unseen';
}

/** A success is evidence only with the transaction's own ledger and close time. Without them it is doubt. */
function record(txHash: string, tx: TxLookup, closing?: Closing): Action {
  if (tx.ledger === undefined || tx.closedAt === undefined) return WAIT;
  return { do: 'record', txHash, ledger: tx.ledger, closedAt: tx.closedAt, ...(closing ? { closing } : {}) };
}

/**
 * The contract's own reads failed. That is doubt, unless the ledger positively
 * says the contract is gone: a reset network can never answer them again.
 */
function unreadable(facts: Facts): Action {
  if (facts.collection === undefined) return read('collection');
  return facts.collection !== 'unavailable' && !facts.collection.exists ? { do: 'mark_lost' } : WAIT;
}

/** Issuance is recorded: only the verification reads remain, and nothing may reserve or send again. */
function verify(row: RowFacts, deployment: DeploymentFacts, facts: Facts): Action {
  const { uri, owner } = facts;
  if (uri === undefined || owner === undefined) return read('token');
  if (uri === 'unavailable' || owner === 'unavailable') return unreadable(facts);
  if (row.issuedLedger === null || uri.ledger < row.issuedLedger || owner.ledger < row.issuedLedger) return WAIT;
  if (uri.uri === null || owner.owner === null) return block('success_without_token');
  if (uri.uri !== `${deployment.baseUri}${row.tokenNumber}`) return block('uri_mismatch');
  return { do: 'settle', status: owner.owner === row.destination ? 'SAVED' : 'MOVED', observedLedger: owner.ledger };
}

/**
 * The reading every reservation and every closing needs: is the number issued?
 * Returns the step to take, or null when it was just read as not issued and
 * nothing is left to close.
 *
 * A dead transaction is closed as "not issued" only by a reading from a later
 * ledger than `since`, the newest ledger of the answer that proved it dead: the
 * ledger that answer called its newest may not have been shown in full yet.
 * Within one pass both readings usually come from the same ledger. The worker
 * therefore remembers `since` (the `dead` of a wait), and the next pass, whose
 * own answer has to say "dead" again, counts from there. No reading may be
 * older than that pass's own answer either.
 */
function checkNumber(
  row: RowFacts,
  facts: Facts,
  maxAttempts: number,
  dead: { txHash: string; outcome: Fated; newest: number; since: number } | null
): Action | null {
  // When the contract refuses to prepare a mint because the number is issued, the reading from before is out of date.
  const refused = typeof facts.prepared === 'object' && 'refused' in facts.prepared && facts.prepared.refused === 'already_issued';
  const issued = refused ? facts.issuedAfterRefusal : facts.issued;
  if (issued === undefined) return read(refused ? 'issued_after_refusal' : 'issued');
  if (issued === 'unavailable') return unreadable(facts);
  if (dead && issued.ledger < dead.newest) return WAIT;
  if (!issued.issued) {
    // Refused as issued, then read as not issued: the two contradict each other. The next pass starts over.
    if (refused) return WAIT;
    if (!dead) return null;
    if (issued.ledger <= dead.since) return { do: 'wait', dead: { txHash: dead.txHash, ledger: dead.since } };
    // It would have issued the number. So it never landed, also when the node has forgotten its time.
    const outcome = dead.outcome === 'failed_on_ledger' ? dead.outcome : 'expired_unissued';
    const closing = { txHash: dead.txHash, outcome } as const;
    // The last attempt ends the request in the write that closes it, so no moment between the two can be left behind.
    return row.attempts >= maxAttempts ? { do: 'fail', failure: attemptsUsed(row), closing } : { do: 'close', closing };
  }

  // Issued. Only a success among this request's own transactions explains it.
  const closing = dead ? { txHash: dead.txHash, outcome: dead.outcome } : undefined;
  const { attempts } = facts;
  if (attempts === undefined) return read('attempts');
  if (attempts === 'unavailable') return WAIT;
  const success = attempts.find((attempt) => attempt.status === 'success');
  // An answer from before the number was seen as issued is no evidence yet, whatever it says.
  if (success && success.latestLedger < issued.ledger) return WAIT;
  if (success) return record(success.txHash, success, closing?.txHash === success.txHash ? undefined : closing);
  if (attempts.some((attempt) => attempt.latestLedger < issued.ledger)) return WAIT;
  if (attempts.length === 0) return block('issued_before_reservation');
  // One of our own may be what issued it, but no node we can ask remembers. Final, for a person, and never shown as saved.
  const forgotten = [dead?.outcome, ...attempts.map(({ outcome }) => outcome)].includes('expired_unseen');
  return block(forgotten ? 'issued_history_gone' : 'issued_without_proof', closing);
}

/** The reserved transaction of a request that can go on: it is resolved before anything else. */
function followReserved(row: RowFacts, reserved: Whole, { signing, maxAttempts, facts, at }: DecideInput): Action {
  if (facts.justReserved) return signing ? { do: 'send' } : WAIT;
  const { tx } = facts;
  if (tx === undefined) return read('tx');
  if (tx === 'unavailable') return WAIT;
  const { txHash } = reserved;
  if (tx.status === 'success') return record(txHash, tx);
  const fate = fateOf(tx, reserved);
  if (fate === 'may_land') {
    const due = row.lastSentAt === null || at.getTime() - row.lastSentAt.getTime() > RESEND_MS;
    return signing && due ? { do: 'send' } : WAIT;
  }
  // The older one of the two: after a network reset the ledgers count from the beginning again.
  const since = Math.min(facts.deadSince ?? tx.latestLedger, tx.latestLedger);
  return checkNumber(row, facts, maxAttempts, { txHash, outcome: fate, newest: tx.latestLedger, since }) ?? WAIT;
}

/**
 * The request is over, and its transaction still holds the issuer's turn. Only
 * the lookup of that transaction ends it, and only when the attempt's record is
 * whole: otherwise nobody knows which transaction to look up. Nothing is
 * reserved, signed or sent, and the status stays what it is.
 */
function resolveOnly(row: RowFacts, deployment: DeploymentFacts, facts: Facts): Action {
  const { reserved } = row;
  // A copy of a hash without an open attempt behind it: there is nothing to look up, so a person has to.
  if (!reserved) return WAIT;
  if (!isWhole(reserved, row, deployment)) return { do: 'flag', failure: RECORD_MISMATCH };
  const { txHash } = reserved;
  const { tx } = facts;
  if (tx === undefined) return read('tx');
  if (tx === 'unavailable') return WAIT;
  if (tx.status === 'success') return record(txHash, tx);
  const fate = fateOf(tx, reserved);
  return fate === 'may_land' ? WAIT : { do: 'resolve', closing: { txHash, outcome: fate } };
}

/**
 * The settings have moved on to another contract on the same ledger, so nobody
 * will finish this request. Its transaction is resolved by reading, exactly as
 * for a request that is over, and then the request is suspended.
 */
function leave(row: RowFacts, deployment: DeploymentFacts, facts: Facts): Action {
  const suspend = (closing?: Closing): Action => ({
    do: 'suspend',
    failure: 'deployment_not_configured',
    ...(closing ? { closing } : {}),
  });
  if (!isUnresolved(row)) return suspend();
  const step = resolveOnly(row, deployment, facts);
  return step.do === 'resolve' ? suspend(step.closing) : step;
}

/** No transaction can still land: reserve the next one, or stop. */
function reserve({ row, deployment, signing, maxAttempts, facts }: DecideInput): Action {
  const first = checkNumber(row, facts, maxAttempts, null);
  if (first) return first;
  // Asked before anything is prepared. The dead ones are closed already, perhaps while the bound was higher.
  if (row.attempts >= maxAttempts) return { do: 'fail', failure: attemptsUsed(row) };
  if (!signing) return WAIT;

  if (facts.permission === undefined) return read('permission');
  if (facts.permission === 'denied') return { do: 'fail', failure: 'admission_denied' };
  if (facts.permission !== 'yes') return WAIT;

  const { collection, prepared } = facts;
  if (collection === undefined) return read('collection');
  if (collection === 'unavailable') return WAIT;
  if (!collection.exists) return { do: 'mark_lost' };
  if (collection.issuer !== deployment.issuer || collection.baseUri !== deployment.baseUri) return block('collection_mismatch');

  if (prepared === undefined) return read('prepared');
  if (prepared === 'unavailable') return WAIT;
  if ('refused' in prepared) return block(prepared.refused);
  const { described, ...transaction } = prepared;
  // Measured on the ledger's clock, from the ledger the transaction was prepared against.
  const validFor = transaction.maxTime.getTime() - transaction.ledgerClosedAt.getTime();
  // What would become the attempt's record has to be whole from the start.
  if (!isWhole({ ...transaction, described }, row, deployment) || !(validFor > 0 && validFor <= MAX_VALID_MS)) {
    return block('stored_tx_mismatch');
  }
  return { do: 'reserve', prepared: transaction };
}

export function decide(input: DecideInput): Action {
  const { row, deployment, facts } = input;
  // On another kind of ledger or another network nothing about it can be read here.
  if (!deployment.reachable) return isOpen(row.status) || isUnresolved(row) ? WAIT : { do: 'done' };
  if (!isOpen(row.status)) return isUnresolved(row) ? resolveOnly(row, deployment, facts) : { do: 'done' };
  // The right contract with another issuer or base URI is a mistake in the settings. It ends nobody's request.
  if (deployment.named && !deployment.configured) return WAIT;
  if (deployment.state === 'LOST') return { do: 'suspend', failure: 'deployment_lost' };
  if (deployment.state !== 'ACTIVE') return { do: 'suspend', failure: 'out_of_step' };
  // The success was taken from a whole attempt. What is left to do rests on the token, not on any attempt.
  if (row.issuedAt) return deployment.configured ? verify(row, deployment, facts) : leave(row, deployment, facts);
  // Closed attempts count as well: a replacement rests on their end, and one of them may be what issued the number.
  // The block gives nothing back.
  const { reserved } = row;
  if (reserved && !isWhole(reserved, row, deployment)) return block(RECORD_MISMATCH);
  if (!row.others.every((attempt) => isWhole(attempt, row, deployment))) return block(RECORD_MISMATCH);
  // The attempt is in order and the request's copies are not. This gives nothing back either: the transaction is then
  // resolved by its attempt alone.
  if (isUnresolved(row) && !reserved?.copied) return block('stored_tx_mismatch');
  if (!deployment.configured) return leave(row, deployment, facts);
  return reserved ? followReserved(row, reserved, input) : reserve(input);
}

/** What a worker believes it holds, checked against the row as it is now. */
export interface SendGateInput {
  /** The row read again from the database, after it was locked. */
  row: RowFacts & { version: number; leaseToken: string | null };
  held: { leaseToken: string; version: number; txHash: string };
  deployment: DeploymentFacts;
}

/**
 * The first half of the last check before a signature: everything that needs
 * neither a permission nor the time. The request is still this worker's, the
 * deployment may issue, and what would be signed is exactly the attempt's.
 */
export function isStillToSend({ row, held, deployment }: SendGateInput): boolean {
  const { reserved } = row;
  const lease = row.leaseToken;
  return (
    deployment.configured &&
    deployment.state === 'ACTIVE' &&
    row.status === 'SUBMITTED' &&
    row.issuedAt === null &&
    row.version === held.version &&
    lease === held.leaseToken &&
    row.txHash === held.txHash &&
    reserved !== null &&
    reserved.copied &&
    isWhole(reserved, row, deployment)
  );
}

/**
 * The second half, asked when nothing is left to read: `at` is taken after the
 * last permission read. Any miss in either half: nothing is signed or sent.
 */
export const maySend = ({ permission, leaseUntil, at }: { permission: Permission; leaseUntil: Date | null; at: Date }): boolean =>
  permission === 'yes' && leaseUntil !== null && leaseUntil.getTime() - at.getTime() > LEASE_MARGIN_MS;
