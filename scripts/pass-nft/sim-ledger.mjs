#!/usr/bin/env node
/**
 * Stand-in ledger for the keepsake NFT pilot (`simulated` mode only).
 *
 * NOT a blockchain. A small HTTP server on 127.0.0.1 that keeps the rules of
 * the keepsake contract (contracts/novapass-keepsake) and enough of a ledger's
 * behaviour in time to test the server against: transactions wait for the next
 * close, expire, get lost, or land while the reply is lost. Every answer says
 * "simulated": true and carries latestLedger and latestLedgerCloseTime (unix
 * seconds).
 *
 *   GET  /health                        { ok, kind }
 *   GET  /collections/:c                { exists: true, issuer, baseUri, name, symbol } or { exists: false }
 *   GET  /collections/:c/tokens/:n      { issued, owner, uri }   404 when there is no such collection
 *   POST /tx {"xdr": "<base64>"}        { status: "PENDING" | "DUPLICATE" | "ERROR", hash }
 *   GET  /tx/:hash                      { status: "NOT_FOUND", hash, oldestLedgerCloseTime } or
 *                                       { status: "SUCCESS" | "FAILED", hash, ledger, closedAt, code?, oldestLedgerCloseTime }
 *
 * Every answer about a transaction names it: hash is the one that was asked for
 * (only the fault wrong-tx breaks this). ledger and closedAt (unix seconds) are
 * the transaction's own: the ledger it is in, and when that ledger closed.
 * oldestLedgerCloseTime (unix seconds) says how far back the answer reaches:
 * when the oldest ledger that is still remembered closed. That is the first
 * ledger of all until the control forget moves it.
 *
 * A transaction is one canonical JSON document (see encodeSimTx); its hash is
 * the SHA-256 of the bytes. There are no signatures. It waits until the next
 * ledger closes and is then applied, in this order:
 *   the ledger closes before its minTime       never applied, never known
 *   the ledger closes after its maxTime        never applied, never known
 *   unknown collection, or not its issuer      FAILED not_issuer
 *   number 0                                   FAILED invalid_number
 *   number ever issued before                  FAILED already_issued
 *   otherwise                                  SUCCESS, and the number is issued for ever
 * One that waits is still NOT_FOUND. One that arrives after its maxTime, or
 * whose minTime is later than the close time of the newest ledger, is answered
 * { status: "ERROR", hash } and not kept: the same bytes may be sent again.
 * Bytes without a minTime, with minTime 0 or with a minTime that is not before
 * maxTime are no transaction: 400 invalid_xdr.
 *
 * Who may send: with no signatures, any program on this computer could. A
 * stand-in that was started with a token (the option token, for the program
 * PASS_NFT_SIM_TOKEN) takes POST /tx only with the header x-pass-nft-sim-token
 * equal to it. Anything else is answered 403 not_allowed, and nothing is
 * recorded. Started without one, as by the pilot's own tests, it takes them from
 * everybody. The program does that only with its controls (below), which say that
 * a test wants it so: with neither a token nor the controls it ends with one line
 * and exit code 1. Reads are open either way.
 *
 * Time: real time plus an offset. One ledger closes per second of that clock.
 * The counter and the close time always move together, so they need no saving
 * between changes and never go back after a restart.
 *
 * Control, for tests. These routes are there only in a stand-in that was started
 * with them (the option controls, for the program PASS_NFT_SIM_CONTROLS=1). In
 * every other one, the demo's among them, each is an unknown route (404):
 *   POST /__sim/collections {"collection","issuer","baseUri","name","symbol"}
 *        The contract constructor's rules. The same details again answer created: false.
 *   POST /__sim/faults {"next": "<name>", "count"?: n}
 *     drop-before-apply  the next send's connection is cut; nothing is applied
 *     apply-then-drop    the next send is taken, then its connection is cut unanswered
 *     fail               the next send is applied as FAILED code "forced"
 *     reject             the next send is answered ERROR; nothing is applied
 *     hold               transactions wait until "clear" (they still expire)
 *     offline            every route except /__sim/* cuts the connection until "clear"
 *     wrong-tx           the next lookup is answered with the outcome of another transaction: another hash, and
 *                        {"status": "FAILED" (default) | "SUCCESS"}. This ledger's own records do not change.
 *     stall              the next {"call": "collection" | "token" | "send" | "lookup"} waits
 *                        {"seconds": 1 to 300, default 35: longer than a worker's lease} before it is carried out.
 *                        A stalled send is carried out even when its sender has hung up by then: a transaction that
 *                        arrives late. /__sim/state names the calls waiting now under faults.stalled.
 *     clear              removes every fault; stalled calls go on at once
 *     The first four are used up one per send, in the order they were set; count (default 1) repeats one.
 *     wrong-tx and stall are used up the same way, by lookups and by calls of the named kind.
 *   POST /__sim/clock {"advanceSeconds": n}    moves the clock on and closes the ledgers in between
 *   POST /__sim/forget {"beforeLedger": n}     ledger n becomes the oldest one remembered, as on an RPC server with a
 *        limited history. n is a ledger number from the oldest remembered to the newest; memory never comes back.
 *        A transaction in an older ledger is NOT_FOUND from then on, although it did land: its token stays issued,
 *        and its bytes sent again are still a DUPLICATE. To forget everything up to now, advance the clock by a
 *        second and give the latestLedger of that answer. Kept over a restart and over reset.
 *   POST /__sim/transfer {"collection","tokenNumber","to"}   moves a token; its number stays issued
 *   POST /__sim/issue {"collection","tokenNumber","to"}      issues a number without a transaction
 *   POST /__sim/reset                          forgets every collection, token and transaction
 *   GET  /__sim/state                          everything, with the faults and how often the app called
 *
 * State persists to PASS_NFT_SIM_FILE, a file that says first of all that it is
 * a simulation (MARK). Faults and call counts do not: a restart clears them.
 * Nothing about a transaction or an address is ever logged, and never the token.
 *
 * Started as a program with PASS_NFT_COLLECTION, PASS_NFT_ISSUER and
 * PASS_NFT_BASE_URI all set, it makes sure of that collection before its port
 * opens: one that is missing is deployed, one with the same issuer and base URI
 * is left as it is, and with another issuer or base URI the program ends with
 * one line and exit code 1. With any of the three missing it deploys nothing by
 * itself, and whoever started it does that through the control above.
 */

import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { StrKey } from '@stellar/stellar-sdk';

const HOST = '127.0.0.1';
const DEFAULT_PORT = 24090;
const DEFAULT_STATE_FILE = fileURLToPath(new URL('../../.rig/pass-nft-sim-ledger.json', import.meta.url));
const SIM_NETWORK = 'novapass-simulation';
const MAX_BODY_BYTES = 64 * 1024;
const MAX_TOKEN_NUMBER = 4_294_967_295;
/** The latest time a JavaScript Date can hold, in unix seconds. */
const MAX_UNIX_SECONDS = 8_640_000_000_000;
const MAX_ADVANCE_SECONDS = 31_536_000; // one year
const MAX_FAULT_COUNT = 1000;
const CLOSE_CHECK_MS = 200; // how often to look whether a new second has begun
const SEND_FAULTS = ['drop-before-apply', 'apply-then-drop', 'fail', 'reject'];
const STALLED_CALLS = ['collection', 'token', 'send', 'lookup'];
const DEFAULT_STALL_SECONDS = 35; // a worker's lease is 30 seconds
const MAX_STALL_SECONDS = 300;
const STATE_VERSION = 2; // 2: an applied transaction keeps the close time of its ledger
/** The first keys of the saved file, so that whoever opens it reads them first. scripts/rig/lib/config.mjs names the same kind. */
const MARK = {
  simulated: true,
  kind: 'novapass-keepsake-stand-in-ledger',
  note: 'A simulation on this computer. Nothing in this file is on a blockchain, and nothing in it is evidence of a transaction.',
};
/** The header that carries the token. The server's ledger-sim.ts sends the same one. */
const TOKEN_HEADER = 'x-pass-nft-sim-token';
const MIN_TOKEN_LENGTH = 32;
const COLLECTION_PATTERN = /^[a-z0-9-]{3,40}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

// ---------------------------------------------------------------- rules

/** Own properties only: "constructor" is a valid collection name. */
const own = (map, key) => (Object.hasOwn(map, key) ? map[key] : undefined);

const isWhole = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const isCollectionName = (value) => typeof value === 'string' && COLLECTION_PATTERN.test(value);
const isAccount = (value) => typeof value === 'string' && StrKey.isValidEd25519PublicKey(value);
/** A token's owner may be an account or a contract, as in the real contract. */
const isOwner = (value) => isAccount(value) || (typeof value === 'string' && StrKey.isValidContract(value));

/** "https://", a host name, an optional ":" and up to 5 digits, then a printable path without ? and # that ends in "/". */
const BASE_URI = /^https:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(?::(\d{1,5}))?\/(?:[\x21\x22\x24-\x3e\x40-\x7e]*\/)?$/;

/** Exactly the check of the contract's constructor (contracts/novapass-keepsake/src/lib.rs). */
export function isBaseUri(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > 200) return false;
  const match = BASE_URI.exec(value);
  return match !== null && (match[1] === undefined || isWhole(Number(match[1]), 1, 65_535));
}

const isText = (value, maxBytes) =>
  typeof value === 'string' && value.length > 0 && Buffer.byteLength(value, 'utf8') <= maxBytes;

/** The pilot collection's name and symbol, which no setting holds. The same two as in sim.mjs. */
const PILOT_TITLE = { name: 'After Hours', symbol: 'AFTR' };

// ---------------------------------------------------------------- transactions

/** The canonical transaction bytes: these keys, in this order. The server's ledger-sim.ts makes the same ones. */
export function encodeSimTx({ collection, source, to, tokenNumber, minTime, maxTime, nonce }) {
  const bytes = Buffer.from(
    JSON.stringify({ v: 1, network: SIM_NETWORK, collection, source, to, tokenNumber, minTime, maxTime, nonce }),
    'utf8',
  );
  return { xdr: bytes.toString('base64'), hash: createHash('sha256').update(bytes).digest('hex') };
}

/** The transaction in these bytes, or null unless they are exactly canonical. */
function decodeSimTx(xdr) {
  if (typeof xdr !== 'string') return null;
  let value;
  try {
    value = JSON.parse(Buffer.from(xdr, 'base64').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { v, network, collection, source, to, tokenNumber, minTime, maxTime, nonce } = value;
  if (v !== 1 || network !== SIM_NETWORK || !isCollectionName(collection) || !isAccount(source) || !isOwner(to)) return null;
  if (!isWhole(tokenNumber, 0, MAX_TOKEN_NUMBER)) return null;
  if (!isWhole(maxTime, 1, MAX_UNIX_SECONDS) || !isWhole(minTime, 1, maxTime - 1)) return null;
  if (typeof nonce !== 'string' || !/^[0-9a-f]{32}$/.test(nonce)) return null;
  const tx = { collection, source, to, tokenNumber, minTime, maxTime, nonce };
  const canonical = encodeSimTx(tx);
  return canonical.xdr === xdr ? { tx, hash: canonical.hash } : null;
}

// ---------------------------------------------------------------- state

function freshState(now) {
  return {
    ...MARK,
    version: STATE_VERSION,
    clockOffsetSeconds: 0,
    latestLedger: 1,
    latestLedgerCloseTime: now,
    /** The oldest ledger lookups still know about. */
    oldestLedger: 1,
    /** name -> { issuer, baseUri, name, symbol } */
    collections: {},
    /** name -> { number -> { owner, ledger } }. Entries are never removed: a number is issued for ever. */
    tokens: {},
    /** hash -> { ...transaction, status: PENDING | SUCCESS | FAILED, code?, ledger?, closedAt? } */
    transactions: {},
    /** Hashes waiting for a ledger to close, in the order they arrived. */
    pending: [],
  };
}

function loadState(file, now) {
  if (!existsSync(file)) return freshState(now);
  const state = JSON.parse(readFileSync(file, 'utf8'));
  if (state.version !== STATE_VERSION) {
    throw new Error('The saved stand-in ledger has another format; remove it to start over (sim.mjs fresh)');
  }
  // The mark is named twice: the first gives it its place at the top, the last its words, whatever the file says. A file
  // from before the mark gets it here. A file from before the control forget: nothing was forgotten yet.
  return { ...MARK, oldestLedger: 1, ...state, ...MARK };
}

function saveState(file, state) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + process.pid + '.tmp';
  writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
  renameSync(temp, file);
}

export class SimNftLedger {
  /** While true, transactions wait instead of being applied. */
  held = false;

  constructor(state, persist, clock) {
    this.state = state;
    this.persist = () => persist(this.state);
    this.clock = clock;
  }

  /** This ledger's time in unix seconds. */
  now() {
    return Math.floor(this.clock() / 1000) + this.state.clockOffsetSeconds;
  }

  /** Closes every ledger that is due: one per second. Returns how many closed. */
  closeDue() {
    const due = this.now() - this.state.latestLedgerCloseTime;
    if (due <= 0) return 0;
    // What was waiting goes into the first of them, as if the network had never paused.
    let changed = this.close(1);
    if (due > 1) changed = this.close(due - 1) || changed;
    if (changed) this.persist();
    return due;
  }

  close(ledgers) {
    this.state.latestLedger += ledgers;
    this.state.latestLedgerCloseTime += ledgers;
    return this.applyPending();
  }

  /** Applies what waits to the ledger that just closed. Returns whether anything changed. */
  applyPending() {
    const { transactions, latestLedger, latestLedgerCloseTime } = this.state;
    const waiting = [];
    let changed = false;
    for (const hash of this.state.pending) {
      const tx = transactions[hash];
      if (latestLedgerCloseTime < tx.minTime || latestLedgerCloseTime > tx.maxTime) {
        delete transactions[hash]; // never applied and never known
        changed = true;
      } else if (this.held) {
        waiting.push(hash);
      } else {
        const code = tx.forced ? 'forced' : this.mint(tx);
        delete tx.forced;
        tx.status = code ? 'FAILED' : 'SUCCESS';
        if (code) tx.code = code;
        tx.ledger = latestLedger;
        tx.closedAt = latestLedgerCloseTime;
        changed = true;
      }
    }
    this.state.pending = waiting;
    return changed;
  }

  /** The contract's mint. Returns the code it refuses with, or null when the token was issued. */
  mint({ collection, source, to, tokenNumber }) {
    const deployed = own(this.state.collections, collection);
    if (!deployed || deployed.issuer !== source) return 'not_issuer';
    if (tokenNumber === 0) return 'invalid_number';
    if (this.token(collection, tokenNumber)) return 'already_issued';
    this.state.tokens[collection][tokenNumber] = { owner: to, ledger: this.state.latestLedger };
    return null;
  }

  collection(name) {
    return own(this.state.collections, name);
  }

  token(collection, tokenNumber) {
    return own(own(this.state.tokens, collection) ?? {}, String(tokenNumber));
  }

  submit({ tx, hash }, { forced = false } = {}) {
    if (own(this.state.transactions, hash)) return 'DUPLICATE';
    // Too late by the clock, or too early by the newest ledger: a network measures the start on what has closed.
    if (this.now() > tx.maxTime || this.state.latestLedgerCloseTime < tx.minTime) return 'ERROR';
    this.state.transactions[hash] = { ...tx, status: 'PENDING', ...(forced ? { forced } : {}) };
    this.state.pending.push(hash);
    this.persist();
    return 'PENDING';
  }

  /** When the oldest remembered ledger closed: one ledger closes per second, without gaps. */
  oldestLedgerCloseTime() {
    const { oldestLedger, latestLedger, latestLedgerCloseTime } = this.state;
    return latestLedgerCloseTime - (latestLedger - oldestLedger);
  }

  /** A waiting transaction is not in any ledger yet, and one in a forgotten ledger is not known any more: both NOT_FOUND. */
  lookup(hash) {
    const tx = own(this.state.transactions, hash);
    if (!tx || tx.status === 'PENDING' || tx.ledger < this.state.oldestLedger) return { status: 'NOT_FOUND', hash };
    const { status, ledger, closedAt, code } = tx;
    return { status, hash, ledger, closedAt, ...(code ? { code } : {}) };
  }

  /** The outcome of some other transaction, in the newest ledger: what a mixed-up answer to a lookup looks like. */
  otherOutcome(hash, status) {
    const { latestLedger: ledger, latestLedgerCloseTime: closedAt } = this.state;
    const other = createHash('sha256').update('another transaction than ' + hash).digest('hex');
    return { status, hash: other, ledger, closedAt, ...(status === 'FAILED' ? { code: 'forced' } : {}) };
  }

  deploy(name, details) {
    this.state.collections[name] = details;
    this.state.tokens[name] = {};
    this.persist();
  }

  transfer(collection, tokenNumber, to) {
    this.token(collection, tokenNumber).owner = to;
    this.persist();
  }

  advance(seconds) {
    this.state.clockOffsetSeconds += seconds;
    const closed = this.closeDue();
    this.persist();
    return closed;
  }

  /** Loses the memory of every ledger before this one. What those ledgers did stays done. */
  forget(beforeLedger) {
    this.state.oldestLedger = beforeLedger;
    this.persist();
  }

  /** A network reset. The clock and the ledger counter go on. */
  reset() {
    Object.assign(this.state, { collections: {}, tokens: {}, transactions: {}, pending: [] });
    this.persist();
  }
}

// ---------------------------------------------------------------- deploying

/**
 * Deploys a collection by the rules of the contract's constructor. Answers true when it was made now and false when it
 * is there already with the very same details; anything else is refused and changes nothing.
 */
function deployCollection(ledger, { collection, issuer, baseUri, name, symbol }) {
  if (!isCollectionName(collection)) throw refuse(400, 'invalid_collection', 'collection must be [a-z0-9-]{3,40}.');
  if (!isAccount(issuer)) throw refuse(400, 'invalid_address', 'issuer must be a Stellar account.');
  if (!isBaseUri(baseUri)) throw refuse(400, 'invalid_base_uri', 'baseUri is not one the contract accepts.');
  if (!isText(name, 40) || !isText(symbol, 10)) {
    throw refuse(400, 'invalid_details', 'name must be 1 to 40 bytes and symbol 1 to 10.');
  }
  const existing = ledger.collection(collection);
  if (existing) {
    const same =
      existing.issuer === issuer && existing.baseUri === baseUri && existing.name === name && existing.symbol === symbol;
    if (!same) throw refuse(409, 'collection_exists', 'This collection exists with other details.');
    return false;
  }
  ledger.deploy(collection, { issuer, baseUri, name, symbol });
  return true;
}

/**
 * Makes sure that this collection exists with this issuer and base URI: true when it was deployed now, false when it
 * was there. Throws, and changes nothing, when it is there with another issuer or base URI: the error names the
 * settings that disagree, never a value. The title of a collection that exists is not looked at, as in sim.mjs.
 */
export function ensureCollection(ledger, { collection, issuer, baseUri }) {
  const existing = ledger.collection(collection);
  if (!existing) return deployCollection(ledger, { collection, issuer, baseUri, ...PILOT_TITLE });
  const other = [
    ...(existing.issuer === issuer ? [] : ['PASS_NFT_ISSUER']),
    ...(existing.baseUri === baseUri ? [] : ['PASS_NFT_BASE_URI']),
  ];
  if (other.length) throw new Error('the saved ledger holds this collection with another ' + other.join(' and '));
  return false;
}

/** The collection that the program's settings name, or null unless all three settings are there. */
export function collectionOf({ PASS_NFT_COLLECTION: collection, PASS_NFT_ISSUER: issuer, PASS_NFT_BASE_URI: baseUri }) {
  return collection && issuer && baseUri ? { collection, issuer, baseUri } : null;
}

// ---------------------------------------------------------------- faults

/** Uses up one of the first fault in this list that fits, and returns it; null when none does. */
function takeFrom(faults, fits = () => true) {
  const index = faults.findIndex(fits);
  if (index < 0) return null;
  const fault = faults[index];
  fault.left -= 1;
  if (fault.left === 0) faults.splice(index, 1);
  return fault;
}

function createFaults(ledger) {
  // Each list in the order its faults were set; `left` says how often a fault still applies.
  let sends = []; // { next, left }
  let lookups = []; // { status, left }
  let stalls = []; // { call, seconds, left }
  let offline = false;
  /** The calls held back right now: { call, end(goOn) }. */
  const stalled = new Set();

  /** Ends every stall that is running: the calls go on at once, or never when the stand-in is closing. */
  const release = (goOn) => {
    for (const held of [...stalled]) held.end(goOn);
  };
  const copy = (faults) => faults.map((fault) => ({ ...fault }));

  return {
    release,
    snapshot: () => ({
      offline,
      hold: ledger.held,
      sends: copy(sends),
      lookups: copy(lookups),
      stalls: copy(stalls),
      stalled: [...stalled].map(({ call }) => call),
    }),
    get offline() {
      return offline;
    },
    /** Returns false for an unknown fault or one with a bad detail. */
    set({ next, count = 1, status = 'FAILED', call, seconds = DEFAULT_STALL_SECONDS }) {
      if (!isWhole(count, 1, MAX_FAULT_COUNT)) return false;
      if (next === 'clear') {
        sends = [];
        lookups = [];
        stalls = [];
        offline = false;
        ledger.held = false;
        release(true);
      } else if (next === 'offline') offline = true;
      else if (next === 'hold') ledger.held = true;
      else if (SEND_FAULTS.includes(next)) sends.push({ next, left: count });
      else if (next === 'wrong-tx' && (status === 'SUCCESS' || status === 'FAILED')) lookups.push({ status, left: count });
      else if (next === 'stall' && STALLED_CALLS.includes(call) && isWhole(seconds, 1, MAX_STALL_SECONDS)) {
        stalls.push({ call, seconds, left: count });
      } else return false;
      return true;
    },
    /** The fault for this send, if any. */
    forSend: () => takeFrom(sends)?.next ?? null,
    /** The status of the other transaction this lookup is to be answered with, if any. */
    forLookup: () => takeFrom(lookups)?.status ?? null,
    /** Holds this call back if a stall is set for its kind. Resolves to false when it must not be carried out any more. */
    async stall(call) {
      const fault = takeFrom(stalls, (entry) => entry.call === call);
      if (!fault) return true;
      return new Promise((resolve) => {
        const held = {
          call,
          end(goOn) {
            clearTimeout(timer);
            stalled.delete(held);
            resolve(goOn);
          },
        };
        const timer = setTimeout(() => held.end(true), fault.seconds * 1000);
        stalled.add(held);
      });
    },
  };
}

// ---------------------------------------------------------------- HTTP server

/** A refused request: answered as { error, message } with this status. */
function refuse(status, error, message) {
  return Object.assign(new Error(message), { status, code: error });
}

/** Whether the header holds the token. Of two texts of one length nothing is given away about where they differ. */
function isToken(given, token) {
  const [one, other] = [given ?? '', token].map((text) => Buffer.from(text, 'utf8'));
  return one.length === other.length && timingSafeEqual(one, other);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(refuse(413, 'too_large', 'The request is too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const text = await readBody(req);
  let body;
  try {
    body = JSON.parse(text || '{}');
  } catch {
    throw refuse(400, 'invalid_json', 'The body is not JSON.');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw refuse(400, 'invalid_json', 'The body is not a JSON object.');
  }
  return body;
}

/**
 * Starts the stand-in. Resolves { url, port, ledger, close() }.
 * port 0 picks a free port (tests). `clock` returns the real time in
 * milliseconds; with autoClose false, ledgers close only through /__sim/clock.
 * `pilot`: { collection, issuer, baseUri } of a collection that has to exist, or null.
 * `controls`: only with true are the routes under /__sim/ there, which move time, issue, transfer, reset and break things.
 * `token`: what POST /tx must carry in its header, or null when everybody may send.
 */
export async function startSimLedger({
  port = 0,
  stateFile = DEFAULT_STATE_FILE,
  clock = Date.now,
  autoClose = true,
  pilot = null,
  controls = false,
  token: tokenWanted = null,
} = {}) {
  // Before anything is read or written. The message names the setting, never what it holds.
  if (tokenWanted !== null && (typeof tokenWanted !== 'string' || tokenWanted.length < MIN_TOKEN_LENGTH)) {
    throw new Error('PASS_NFT_SIM_TOKEN must be at least ' + MIN_TOKEN_LENGTH + ' characters');
  }
  const startState = loadState(stateFile, Math.floor(clock() / 1000));
  const ledger = new SimNftLedger(startState, (state) => saveState(stateFile, state), clock);
  if (autoClose) ledger.closeDue(); // the ledgers that would have closed while it was stopped
  // Before the port opens. A server that finds the stand-in up and the collection missing may mark its deployment as
  // lost for ever (sim.mjs), so the very first answer has to know the collection. When this throws, no port opens.
  if (pilot) ensureCollection(ledger, pilot);
  ledger.persist();
  const faults = createFaults(ledger);
  /** What the app asked for, /health and /__sim/* apart. */
  const calls = { reads: 0, sends: 0 };

  function send(res, status, body) {
    if (res.destroyed) return; // the caller hung up while its call was stalled
    const { latestLedger, latestLedgerCloseTime } = ledger.state;
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ simulated: true, latestLedger, latestLedgerCloseTime, ...body }));
  }

  /** The collection and token number a control call names, or a refusal. */
  function target({ collection, tokenNumber, to }) {
    if (!isCollectionName(collection) || !ledger.collection(collection)) {
      throw refuse(404, 'no_collection', 'There is no such collection.');
    }
    if (!isWhole(tokenNumber, 1, MAX_TOKEN_NUMBER)) {
      throw refuse(400, 'invalid_number', 'tokenNumber must be 1 to 4294967295.');
    }
    if (!isOwner(to)) throw refuse(400, 'invalid_address', 'to must be a Stellar address.');
  }

  const control = {
    async collections(body) {
      const created = deployCollection(ledger, body);
      return { collection: body.collection, created };
    },
    async faults(body) {
      if (!faults.set(body)) throw refuse(400, 'invalid_fault', 'Unknown fault, or a bad count, status, call or seconds.');
      return { faults: faults.snapshot() };
    },
    async clock({ advanceSeconds }) {
      if (!isWhole(advanceSeconds, 1, MAX_ADVANCE_SECONDS)) {
        throw refuse(400, 'invalid_advance', 'advanceSeconds must be a whole number of at least 1.');
      }
      return { closed: ledger.advance(advanceSeconds), clockOffsetSeconds: ledger.state.clockOffsetSeconds };
    },
    async forget({ beforeLedger }) {
      const { oldestLedger, latestLedger } = ledger.state;
      if (!isWhole(beforeLedger, oldestLedger, latestLedger)) {
        throw refuse(400, 'invalid_ledger', 'beforeLedger must be a ledger from the oldest remembered one to the newest.');
      }
      ledger.forget(beforeLedger);
      return { oldestLedger: beforeLedger, oldestLedgerCloseTime: ledger.oldestLedgerCloseTime() };
    },
    async transfer(body) {
      target(body);
      const { collection, tokenNumber, to } = body;
      if (!ledger.token(collection, tokenNumber)) throw refuse(404, 'no_token', 'This number was never issued.');
      ledger.transfer(collection, tokenNumber, to);
      return { collection, tokenNumber, owner: to };
    },
    async issue(body) {
      target(body);
      const { collection, tokenNumber, to } = body;
      const code = ledger.mint({ collection, source: ledger.collection(collection).issuer, to, tokenNumber });
      if (code) throw refuse(409, code, 'This number is already issued.');
      ledger.persist();
      return { collection, tokenNumber, owner: to };
    },
    async reset() {
      ledger.reset();
      return { reset: true };
    },
  };

  async function submit(req, res) {
    const { xdr } = await readJson(req); // before a stall: the sender may hang up during it
    if (!(await faults.stall('send'))) return undefined;
    const decoded = decodeSimTx(xdr);
    if (!decoded) throw refuse(400, 'invalid_xdr', 'These bytes are not a simulated mint.');
    const { hash } = decoded;
    const fault = faults.forSend();
    if (fault === 'drop-before-apply') return req.socket.destroy();
    if (fault === 'reject') return send(res, 200, { status: 'ERROR', hash });
    const status = ledger.submit(decoded, { forced: fault === 'fail' });
    if (fault === 'apply-then-drop') return req.socket.destroy();
    return send(res, 200, { status, hash });
  }

  async function readOutcome(res, hash) {
    if (!HASH_PATTERN.test(hash)) throw refuse(400, 'invalid_hash', 'A hash is 64 lowercase hex characters.');
    if (!(await faults.stall('lookup'))) return undefined;
    const otherStatus = faults.forLookup();
    const outcome = otherStatus ? ledger.otherOutcome(hash, otherStatus) : ledger.lookup(hash);
    return send(res, 200, { ...outcome, oldestLedgerCloseTime: ledger.oldestLedgerCloseTime() });
  }

  async function readCollection(res, name) {
    if (!(await faults.stall('collection'))) return undefined;
    const deployed = ledger.collection(name);
    if (!deployed) return send(res, 200, { exists: false });
    const { issuer, baseUri, name: title, symbol } = deployed;
    return send(res, 200, { exists: true, issuer, baseUri, name: title, symbol });
  }

  async function readToken(res, name, number) {
    if (!(await faults.stall('token'))) return undefined;
    const deployed = ledger.collection(name);
    if (!deployed) throw refuse(404, 'no_collection', 'There is no such collection.');
    if (!/^(0|[1-9]\d{0,9})$/.test(number) || Number(number) > MAX_TOKEN_NUMBER) {
      throw refuse(400, 'invalid_number', 'A token number is 0 to 4294967295.');
    }
    const found = ledger.token(name, number);
    if (!found) return send(res, 200, { issued: false, owner: null, uri: null });
    return send(res, 200, { issued: true, owner: found.owner, uri: deployed.baseUri + number });
  }

  async function route(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const [first, second] = parts;
    // Without the controls such a request goes on to the end, where every unknown route is answered.
    if (controls === true && first === '__sim' && parts.length === 2) {
      if (req.method === 'GET' && second === 'state') {
        return send(res, 200, { ...ledger.state, faults: faults.snapshot(), calls: { ...calls } });
      }
      if (req.method === 'POST' && Object.hasOwn(control, second)) {
        return send(res, 200, await control[second](await readJson(req)));
      }
      throw refuse(404, 'not_found', 'There is no such route.');
    }

    const isHealth = req.method === 'GET' && url.pathname === '/health';
    const isSend = req.method === 'POST' && url.pathname === '/tx';
    // Before it is counted as a call of the app, uses up a fault or has its body read.
    if (isSend && tokenWanted !== null && !isToken(req.headers[TOKEN_HEADER], tokenWanted)) {
      throw refuse(403, 'not_allowed', 'This stand-in takes transactions only from its own app.');
    }
    if (isSend) calls.sends += 1;
    else if (!isHealth) calls.reads += 1;
    if (faults.offline) return req.socket.destroy();

    if (isHealth) return send(res, 200, { ok: true, kind: MARK.kind });
    if (isSend) return submit(req, res);
    if (req.method === 'GET' && first === 'tx' && parts.length === 2) return readOutcome(res, second);
    if (req.method === 'GET' && first === 'collections' && parts.length === 2) return readCollection(res, second);
    if (req.method === 'GET' && first === 'collections' && parts.length === 4 && parts[2] === 'tokens') {
      return readToken(res, second, parts[3]);
    }
    throw refuse(404, 'not_found', 'There is no such route.');
  }

  const server = createServer((req, res) => {
    Promise.resolve()
      .then(() => route(req, res, new URL(req.url ?? '/', 'http://' + HOST)))
      .catch((error) => {
        if (res.headersSent || req.socket.destroyed) return;
        if (error.status) send(res, error.status, { error: error.code, message: error.message });
        else send(res, 400, { error: 'bad_request', message: 'The request could not be processed.' });
      });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, resolve);
  });
  const timer = autoClose ? setInterval(() => ledger.closeDue(), CLOSE_CHECK_MS) : null;
  const actualPort = server.address().port;
  return {
    url: 'http://' + HOST + ':' + actualPort,
    port: actualPort,
    ledger,
    close: () =>
      new Promise((resolve) => {
        if (timer) clearInterval(timer);
        faults.release(false);
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

// ---------------------------------------------------------------- CLI

const controlsIn = (settings) => settings.PASS_NFT_SIM_CONTROLS === '1';
/** Read as the server reads it (config.ts): trimmed, and an empty setting is one that is not there. */
const tokenIn = (settings) => (settings.PASS_NFT_SIM_TOKEN ?? '').trim() || null;

/**
 * Why the program does not start with these settings, or null. With neither a token nor the controls it would take a
 * transaction from everybody, and nothing would say that somebody wanted it so.
 */
export function startProblem(settings) {
  if (tokenIn(settings) !== null || controlsIn(settings)) return null;
  return 'This stand-in starts only with its app\'s token (PASS_NFT_SIM_TOKEN) or, for the pilot\'s own tests, with its controls (PASS_NFT_SIM_CONTROLS=1).';
}

async function main() {
  // Before its file is read or written and before its port opens.
  const problem = startProblem(process.env);
  if (problem) throw new Error(problem);
  const port = Number(process.env.PASS_NFT_SIM_PORT || DEFAULT_PORT);
  if (!isWhole(port, 1, 65535)) throw new Error('PASS_NFT_SIM_PORT is not a port number');
  const stateFile = process.env.PASS_NFT_SIM_FILE || DEFAULT_STATE_FILE;
  const sim = await startSimLedger({
    port,
    stateFile,
    pilot: collectionOf(process.env),
    controls: controlsIn(process.env),
    token: tokenIn(process.env),
  });
  console.log('[pass-nft-sim] listening on ' + sim.url + ' (simulation, ledger ' + sim.ledger.state.latestLedger + ')');
  const stop = async (signal) => {
    console.log('[pass-nft-sim] ' + signal + ' received, stopping');
    await sim.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('[pass-nft-sim] failed to start: ' + error.message);
    process.exit(1);
  });
}
