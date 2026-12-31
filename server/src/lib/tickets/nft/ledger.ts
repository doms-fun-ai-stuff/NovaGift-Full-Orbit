/**
 * The one interface between the keepsake NFT service and a ledger.
 *
 * Two drivers stand behind it: `ledger-sim.ts` talks to the local stand-in
 * process, `ledger-rpc.ts` talks to a Soroban RPC server. The service never
 * knows which one it has, except through `mode`.
 *
 * The rules both drivers keep:
 *
 * - Doubt is never an answer. A read that failed, timed out, could not be
 *   understood or "needs restoring" throws LedgerUnavailable. It is never
 *   reported as "not issued", "no owner" or "no such contract".
 * - A transaction is prepared unsigned, in its final form, so that its hash is
 *   fixed before any signature exists. It is signed only inside `submit`, in
 *   memory, and the signed form is never returned, stored or logged.
 * - Permission to sign can run out at any moment, so nothing is waited for
 *   between the caller's permission and the signature: `ready` asks the network
 *   beforehand, and `submit` only looks up what `ready` found.
 * - What `ready` found is believed for 60 seconds at most, and not at all after
 *   a connection to that address failed: another server may stand there by then.
 * - The answer to a send is never an outcome. Only `lookup` says what happened,
 *   and only when its answer identifies the transaction that was asked about.
 * - A transaction's lifetime is counted on the ledger's clock, never on this
 *   server's. The end of a permission is this server's own time (SubmitLimits).
 * - The drivers log nothing.
 */
import type { LedgerMode, NftConfigOn } from './config.js';
import { RpcLedger } from './ledger-rpc.js';
import { SimLedger } from './ledger-sim.js';

export type { LedgerMode };

/** The exact unsigned transaction. Its hash is fixed before any signature exists. */
export interface PreparedMint {
  unsignedXdr: string;
  txHash: string;
  maxTime: Date;
  /**
   * The close time of the ledger the validity was counted from: maxTime = ledgerClosedAt + validSeconds exactly.
   * It is also the earliest valid time in the bytes: `describe` gives the very same time as minTime.
   */
  ledgerClosedAt: Date;
}

/** What unsigned bytes really are. Pure: no network. */
export interface MintFacts {
  hash: string;
  collection: string;
  source: string;
  to: string;
  tokenNumber: number;
  /** The transaction can only be in a ledger that closed from minTime to maxTime. minTime is after 1970 and before maxTime. */
  minTime: Date;
  maxTime: Date | null;
}

/** A reading of a clock that never jumps: performance.now(), in milliseconds. Never a wall-clock time. */
export type Monotonic = number;

/** Until when a permission to sign holds. Both limits have to hold. */
export interface SubmitLimits {
  /** Wall clock: the lease's end minus its margin. */
  notAfter: Date;
  /** Monotonic: the start of the gate's permission read plus GATE_TO_SEND_MS. */
  signBefore: Monotonic;
}

/**
 * Never an outcome. 'unknown': a timeout, a lost reply, "try again later", or
 * bytes or keys that do not fit; treat it as possibly sent. 'not_sent': nothing
 * left this process, because the network was not known or a limit had passed. It
 * does not say that nothing was signed: see `submit`, 5.
 */
export type SubmitResult = 'accepted' | 'rejected' | 'unknown' | 'not_sent';

export interface TxLookup {
  status: 'success' | 'failed' | 'not_found';
  /**
   * The newest ledger the answer knew about, and when it closed: both from one answer. For 'not_found' from an RPC
   * server: the first of its two answers.
   */
  latestLedger: number;
  latestLedgerClosedAt: Date;
  /**
   * When the oldest ledger this answer's source still remembers closed. For 'not_found' from an RPC server: from the
   * second of its two answers, which is never the earlier one. In theory it can be later than latestLedgerClosedAt.
   */
  oldestLedgerClosedAt: Date;
  /** Only for success and failed, and then always: the ledger the transaction itself is in, and when that ledger closed. */
  ledger?: number;
  closedAt?: Date;
  failureCode?: string;
}

/** `ledger` is the sequence the answer was read at. */
export interface IssuedRead {
  issued: boolean;
  ledger: number;
}

/** `owner` is null ONLY on a positive "no such token". */
export interface OwnerRead {
  owner: string | null;
  ledger: number;
}

/** `uri` is null ONLY on a positive "no such token". */
export interface UriRead {
  uri: string | null;
  ledger: number;
}

export type CollectionRead =
  | { exists: true; issuer: string; baseUri: string; name: string; symbol: string }
  | { exists: false };

/**
 * Unreachable, timed out, unreadable, "needs restoring", or any other doubt.
 * The message is a fixed reason code, never text from a ledger or a library.
 */
export class LedgerUnavailable extends Error {
  name = 'LedgerUnavailable';
}

/**
 * The contract would refuse this mint, or it costs more than the configured ceiling or than what the round may still
 * spend (fee_over_ceiling for both). Nothing was sent.
 */
export class MintRefused extends Error {
  name = 'MintRefused';

  constructor(readonly code: 'already_issued' | 'not_issuer' | 'invalid_number' | 'fee_over_ceiling' | 'other') {
    super(code);
  }
}

export interface NftLedger {
  readonly mode: LedgerMode;
  /**
   * Is the ledger there, and is it the configured network? A yes is remembered
   * for this address and passphrase, for every driver object in the process, but
   * for 60 seconds at most, counted from the question. It is dropped at once when
   * any call to the address fails to connect, times out or is cut. After either,
   * this asks again. A failure is not remembered. Needs no key. Throws
   * LedgerUnavailable. Every read and `prepareMint` do this first by themselves;
   * `submit` does not.
   */
  ready(): Promise<void>;
  /** exists:false ONLY when the ledger positively answers that there is no such contract. */
  collection(): Promise<CollectionRead>;
  /** The contract's own is_issued. A failed read throws LedgerUnavailable; it is never `false`. */
  isIssued(tokenNumber: number): Promise<IssuedRead>;
  ownerOf(tokenNumber: number): Promise<OwnerRead>;
  tokenUri(tokenNumber: number): Promise<UriRead>;
  /**
   * Real networks: 'single_key' (no additional signer at all, and the master key
   * meets every threshold), 'not_created', or 'other'. The stand-in: 'not_checked'.
   */
  accountControl(address: string): Promise<'single_key' | 'not_created' | 'other' | 'not_checked'>;
  /**
   * Simulates and assembles the complete transaction WITHOUT signing it. It is
   * valid from the close time of the newest ledger until `validSeconds` after it.
   * Throws MintRefused (also when the total fee is above config.maxFeeStroops)
   * or LedgerUnavailable. Never submits. When config.roundLeftStroops is set, the
   * total fee is also refused if it is above that number together with the fees
   * of all transactions this process has signed. That is not a reservation: only
   * the same check in `submit` binds.
   */
  prepareMint(to: string, tokenNumber: number, validSeconds: number): Promise<PreparedMint>;
  /**
   * Pure and synchronous. Throws Error unless the bytes are exactly one call of
   * mint(to, token_id) on a contract, unsigned, with an earliest valid time
   * other than 0 that lies before the latest one.
   */
  describe(unsignedXdr: string): MintFacts;
  /**
   * Signs these exact bytes with the issuer key in memory and sends them.
   * Awaits nothing before the request leaves. In this order:
   *
   * 1. What `ready` found is not known any more, or never was: 'not_sent',
   *    without asking.
   * 2. The bytes have another hash than `txHash`, or config.canSign is false:
   *    'unknown', without signing. Their total fee is above the current
   *    config.maxFeeStroops: throws MintRefused('fee_over_ceiling'). The same
   *    when config.roundLeftStroops is set and their total fee is above it
   *    together with the fees of all other transactions this process has signed.
   * 3. Immediately before the signature: `notAfter` or `signBefore` has passed:
   *    'not_sent', and nothing is signed.
   * 4. Signs. From here on a signature exists, in memory only. The hash is
   *    computed again, and only `txHash` is sent.
   * 5. Immediately before the request leaves, both limits once more: 'not_sent'
   *    although it was signed. The signature is thrown away unsent.
   *
   * A limit has passed once its own clock reads exactly that time. The stand-in
   * signs nothing, so there 3 and 5 are one check. What the network needs to
   * carry the request away is not counted.
   *
   * Never stores or logs the signed form. Never simulates or assembles again.
   * Never throws for an uncertain result: returns 'unknown'.
   */
  submit(unsignedXdr: string, txHash: string, limits: SubmitLimits): Promise<SubmitResult>;
  /**
   * What the ledger knows about this transaction. 'success' and 'failed' only
   * when the answer itself identifies it; otherwise, and for every other doubt,
   * throws LedgerUnavailable.
   *
   * 'not_found' says that the source already held every ledger from
   * `oldestLedgerClosedAt` to `latestLedger` when it looked for the transaction,
   * and found it in none of them. A single answer of an RPC server does not prove
   * that, because the server looks for the transaction first and reads which
   * ledgers it holds afterwards (get_transaction.go of stellar-rpc), so that
   * driver asks twice and reports the newest ledger of the first answer. Both
   * answers must name the transaction, and the second must fit the first as the
   * same history a moment later. Each request has its own time limit.
   */
  lookup(txHash: string): Promise<TxLookup>;
}

/** How long the answer of an address about its network is believed. After that another server may stand there. */
const KNOWN_FOR_MS = 60_000;

/** What this process knows about whoever answers at one address. */
interface Place {
  /** The one network it was verified for, and when the question was asked. */
  known: { networkPassphrase: string; askedAt: Monotonic } | null;
  /** How often a connection to it was lost. An answer to a question from before the last loss proves nothing. */
  losses: number;
  /** The questions under way, by the network they ask about. */
  asking: Map<string, Promise<void>>;
}
const places = new Map<string, Place>();

/** The kind is part of the name: the health of a stand-in proves nothing about an RPC server. */
function placeAt(kind: 'stand-in' | 'rpc', address: string): Place {
  const name = JSON.stringify([kind, address]);
  const place = places.get(name) ?? { known: null, losses: 0, asking: new Map<string, Promise<void>>() };
  places.set(name, place);
  return place;
}

/** What this process knows about one ledger. */
export interface Readiness {
  /** From memory, at once: `submit` may not wait. */
  isKnown(): boolean;
  /** Asks unless it is known. Calls made meanwhile share the one question. Throws what `ask` throws. */
  establish(): Promise<void>;
  /** A connection to this address failed, timed out or was cut. Forgets the answer, for every network and driver object. */
  drop(): void;
}

/** For the drivers. */
export function readinessOf(
  kind: 'stand-in' | 'rpc',
  address: string,
  networkPassphrase: string,
  ask: () => Promise<void>
): Readiness {
  const place = placeAt(kind, address);
  const isKnown = () =>
    place.known !== null &&
    place.known.networkPassphrase === networkPassphrase &&
    performance.now() - place.known.askedAt < KNOWN_FOR_MS;
  const question = async () => {
    const { losses } = place;
    const askedAt = performance.now();
    await ask();
    if (place.losses !== losses) throw new LedgerUnavailable('connection_lost');
    place.known = { networkPassphrase, askedAt };
  };
  return {
    isKnown,
    async establish() {
      if (isKnown()) return;
      let asked = place.asking.get(networkPassphrase);
      if (!asked) {
        asked = question().finally(() => {
          place.asking.delete(networkPassphrase);
        });
        place.asking.set(networkPassphrase, asked);
      }
      await asked;
    },
    drop() {
      place.known = null;
      place.losses += 1;
    },
  };
}

/**
 * The kind is compared as it is, never turned into a string or used to look
 * something up: a list that holds 'testnet' is not 'testnet', and must not get
 * past the checks of Testnet that compare strictly.
 */
export function ledgerFor(config: NftConfigOn): NftLedger {
  const kind: unknown = config.ledger;
  if (typeof kind === 'string') {
    if (kind === 'simulated') return new SimLedger(config);
    if (kind === 'local' || kind === 'testnet') return new RpcLedger(config);
  }
  throw new Error('nft_ledger_kind_refused');
}
