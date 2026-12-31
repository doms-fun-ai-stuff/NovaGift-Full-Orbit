#!/usr/bin/env node
/**
 * Simulated Horizon for the local rig (port 24080 by default).
 *
 * A small in-process ledger that speaks enough of Horizon's HTTP API for the
 * Stellar SDK, the browser and plain fetch to use it unchanged. It enforces
 * what the real ledger enforces for this app, so a bug that Testnet would
 * reject is rejected here too:
 * - a valid signature from every source account (signed for this network),
 * - the exact next sequence number (tx_bad_seq), time bounds (tx_too_early,
 *   tx_too_late) and a fee of at least 100 stroops per operation,
 * - balances: 1 XLM minimum balance, op_underfunded, createAccount needs at
 *   least 1 XLM (op_low_reserve) and a new address (op_already_exists),
 *   payment needs an existing destination (op_no_destination),
 * - fees are charged and the sequence consumed even when an operation fails,
 *   and a failed transaction is recorded with successful: false.
 * Resubmitting a transaction that is already in the ledger returns its
 * original response, as Horizon does.
 *
 * USDC, for guests who choose to receive it: change-trust adds or removes a
 * trustline (each costs a 0.5 XLM reserve; removing one that still holds a
 * balance fails with op_invalid_limit), accounts list non-native balances as
 * Horizon does, and a pathPaymentStrictSend from XLM to the sim's own USDC
 * converts at a fixed rate against a market of finite depth. Failures carry the
 * real result codes: op_no_destination, op_underfunded, op_too_few_offers (no
 * market for the asset or path, or not enough depth), op_under_dest_min,
 * op_no_trust, op_line_full. GET /paths/strict-send quotes the same market.
 *   GET  /__sim/assets   { simulated, usdc: { code, issuer, asset }, market }
 *   GET|POST /__sim/market {"usdcPerXlm"?: "0.25", "depth"?: "1000000"}   default 1 XLM = 0.25 USDC
 * The USDC issuer is fixed (SIM_USDC_ISSUER): a public key derived in memory from
 * a public constant, the same in every new ledger and after every reset. Nothing
 * ever signs for it and no key of it is stored: the engine moves its balances.
 * A ledger file from before that keeps the issuer it was created with.
 *
 * Studio's USDC funding converts by a strict-receive path payment, either way
 * between XLM and the sim's USDC, at the same market: GET /paths/strict-receive
 * lists the price, and pathPaymentStrictReceive spends it, rounded up, or fails
 * with Stellar's own result (all 13 codes are in the table; Horizon's names, so
 * a maximum that is too low is op_over_source_max). A depth of 0 removes the
 * market in both directions. Such a transaction and its records carry
 * "simulated": true, and its stored envelope keeps no signature.
 *   POST /__sim/market {"strictReceiveRate": {"usdc": "1.2060001", "xlm": "6"}}
 *                        a price that 7 decimals of usdcPerXlm cannot say; setting usdcPerXlm removes it
 *   POST /__sim/market {"detours": true|false}   as Testnet was on 28 December 2026: GET /paths/strict-receive lists five
 *                        cheaper routes from USDC into XLM through other assets and not the direct one, which is there all
 *                        the same. GET /liquidity_pools then shows a pool of XLM and the sim's USDC at the market's rate;
 *                        without detours there is none. The conversion itself is made at the market's rate either way.
 *   POST /__sim/trustline {"account": "G...", "frozen": true|false}   the account's USDC line loses or regains its authorization
 *   POST /__sim/signers {"account": "G...", "signers"?: [{"key": "G...", "weight": 0-255}], "thresholds"?: {"med_threshold": 0-255}}
 *                        what GET /accounts/G... lists from now on; without signers, the account's own key alone again.
 *                        Only the listing changes: a transaction is still judged by its source account's own key.
 *   GET  /__sim/path-requests   { simulated, counts: { "strict-receive": n, "strict-send": n } }
 *                        every GET /paths/... asked for, also the refused ones; POST {"reset": true} sets both to 0
 *   GET  /__sim/submissions     { simulated, counts: { <hash>: n } }   every POST /transactions by hash, repeats included
 *   POST /__sim/tick     the next ledger closes now: a held transaction goes into it (see the hold fault),
 *                        otherwise it is an empty ledger (closeIdle: counted, nothing appended to the ledger
 *                        file). Always exactly one ledger. Answers { simulated: true, released, ledger }:
 *                        released says whether a held transaction went in, ledger is that ledger as
 *                        GET /ledgers/N gives it.
 * The /__sim controls answer while the "offline" fault is on. With SIM_DEMO_USDC=1
 * in a copy whose STUDIO_USDC_FUNDING is true (demoUsdc), each account the sim's
 * Friendbot creates also holds 250 USDC, and /health says simulatedFriendbotUsdc.
 *   POST /__sim/demo-usdc {"on": true|false}   in such a copy only: false stops that grant for accounts made from
 *                        now on, so that a guest's new wallet has no USDC line, as on Testnet. Accounts that
 *                        exist keep what they hold. Not persisted: a restart follows the copy's settings again.
 *
 * Simplifications: payments in XLM only; path payments straight between XLM and
 * the sim's USDC (no intermediate hops, no claimed offers listed in the
 * result); no other operations (op_not_supported), no fee-bump transactions, no
 * surge pricing, no multisig; no offers, so liabilities and a line without
 * authorization arise only when a test or /__sim/trustline sets them, and are
 * then honoured everywhere; each transaction closes its own ledger, at once.
 *
 * Idle closes: run as a server (this file's command line, or docker/serve.mjs)
 * the simulator also closes an empty ledger every 5 seconds, as a real network
 * does, so that "a ledger closed after this transaction's time limit" can be
 * observed without anyone submitting anything. RIG_SIM_IDLE_CLOSES=0 turns that
 * off. Imported as a library (startSimHorizon without idleCloseMs, as the unit
 * tests do) it never closes a ledger on its own. While the hold fault holds a
 * transaction no empty ledger closes. A close time is the later of the clock
 * and the previous close time, so it never goes backwards, and a transaction's
 * time bounds are judged against the close time of the ledger it would enter.
 *
 * Empty ledgers are not stored one by one. The ledger file lists ledger 1 and
 * every ledger that holds a transaction; an empty close only moves a counter
 * and a close time (the newest empty ledger), kept in memory and in a small
 * file beside the ledger file (<name>.idle.json), so an idle simulator never
 * rewrites or grows the ledger file. An empty ledger answers like any other
 * (GET /ledgers/N, the ledger list, the root answer, Latest-Ledger). The newest
 * one reports its own close time; one further back reports a time on the
 * straight line between the recorded ledger before it and the next known close
 * after it (the next ledger with a transaction, or the newest empty one), so
 * close times never decrease as the number grows and none is later than the
 * newest close.
 *
 * The ledger number never goes back, also when the idle file is lost. With
 * idle closes on, the ledger file carries servedThrough, a ledger number that
 * no served one exceeds: it is set a day of 5-second ledgers ahead whenever the
 * ledger file is written anyway (at start, with each transaction) and renewed
 * when empty closes reach it, and the idle file is written at start, so its
 * absence later means it was lost. Started without it, the simulator continues
 * at servedThrough (the ledgers in between count as empty) and says so. GET /health (the rig's own, not Horizon's) says idleCloseMs,
 * latestLedger (the newest ledger) and ledger (the newest ledger that holds a
 * transaction, which like its transactions count moves only when one lands).
 *
 * Fault switches, for testing unknown outcomes:
 *   POST /__sim/faults {"fault": "<name>", "times"?: n}   GET /__sim/faults
 *   drop-before-apply  the next submission's connection is closed; nothing is applied
 *   apply-then-drop    the next submission is applied, then its connection is closed unanswered
 *   tx_bad_seq         the next submission is rejected with tx_bad_seq; nothing is applied
 *   hold               the next valid submission is accepted but answered 504 (timeout), and
 *                      applied at the next ledger close: the next submission or Friendbot
 *                      call, or HOLD_MS later. Meanwhile a submission with the same source
 *                      and sequence number gets a 504 carrying TRY_AGAIN_LATER, as Core
 *                      answers for a sequence number it already holds. Not persisted.
 *   rate-limit         the next submission gets HTTP 429 before application
 *   offline            every Horizon request is refused until "clear"
 *   clear              removes every fault
 *
 * State persists to .rig/sim-ledger.json (SIM_LEDGER_FILE overrides), and the
 * newest empty ledger to the .idle.json file beside it. Envelopes and keys are
 * never logged.
 */

import { createServer } from 'node:http';
import { requestCounter } from './lib/sim-requests.mjs';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  Account,
  Asset,
  FeeBumpTransaction,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';

const STROOPS_PER_XLM = 10_000_000n;
const BASE_FEE = 100n;
const BASE_RESERVE = 5_000_000n; // 0.5 XLM; an account with no subentries must keep 2 reserves
const MIN_BALANCE = 2n * BASE_RESERVE;
const FRIENDBOT_GRANT = '10000';
const DEMO_USDC_GRANT = '250';
const FRIENDBOT_FLOAT = 100_000_000_000n * STROOPS_PER_XLM;
const MAX_BODY_BYTES = 256 * 1024;
const PROTOCOL_VERSION = 23;
const DEFAULT_STATE_FILE = fileURLToPath(new URL('../../.rig/sim-ledger.json', import.meta.url));
const SUBMISSION_FAULTS = ['drop-before-apply', 'apply-then-drop', 'tx_bad_seq', 'hold', 'rate-limit'];
const HOLD_MS = 5_000; // about one ledger
/** How often an empty ledger closes when the simulator runs as a server: about what a real network takes. */
export const IDLE_CLOSE_MS = 5_000;
const MAX_IDLE_CLOSE_MS = 600_000;
/**
 * How many ledger numbers the ledger file reserves ahead for empty closes (servedThrough): a day of
 * 5-second ledgers, so that idling rewrites the ledger file about once a day and not at each close.
 */
const IDLE_RESERVE = 17_280;
const HISTORY_MAX_LIMIT = 200;
const MAX_TRUST_LIMIT = 9_223_372_036_854_775_807n; // int64 max: the default trustline limit
const DEFAULT_USDC_PER_XLM = 2_500_000n; // 0.25 USDC per XLM, in 7-decimal units
const DEFAULT_MARKET_DEPTH = 1_000_000n * STROOPS_PER_XLM; // USDC the market maker sells
const SIM_ACCOUNT_FLOAT = 10_000n * STROOPS_PER_XLM;
const AMOUNT_PATTERN = /^\d+(\.\d{1,7})?$/;
/** A Stellar amount above zero that fits 64 bits: plain digits, at most 7 decimals. */
const validPositive = (text) => typeof text === 'string' && /^(0|[1-9]\d{0,11})(\.\d{1,7})?$/.test(text) &&
  toStroops(text) > 0n && toStroops(text) <= MAX_TRUST_LIMIT;

/**
 * The simulated USDC's issuer: derived in memory from this public constant, so it is the same in every
 * new ledger and after every reset, and a page can be built for it before any ledger exists. It is an
 * account of the simulator only. Nothing signs for it, and its key is neither stored nor printed.
 */
export const SIM_USDC_ISSUER = Keypair.fromRawEd25519Seed(
  createHash('sha256').update('novagift rig: the simulated ledger\'s USDC issuer, version 1').digest(),
).publicKey();

// ---------------------------------------------------------------- amounts

/** "3.5" -> 35000000n, "-0.5" -> -5000000n. Exact: amounts never pass through floating point. */
export function toStroops(amount) {
  const text = String(amount);
  const negative = text.startsWith('-');
  const [whole, fraction = ''] = (negative ? text.slice(1) : text).split('.');
  const absolute = BigInt(whole) * STROOPS_PER_XLM + BigInt(fraction.padEnd(7, '0').slice(0, 7));
  return negative ? -absolute : absolute;
}

/** 35000000n -> "3.5000000", Horizon's balance format. */
export function formatStroops(stroops) {
  const value = BigInt(stroops);
  return (value / STROOPS_PER_XLM).toString() + '.' + (value % STROOPS_PER_XLM).toString().padStart(7, '0');
}

const isoSeconds = (date = new Date()) => date.toISOString().replace(/\.\d{3}Z$/, 'Z');
/** Unix seconds of an ISO time (NaN when there is none), and back. */
const unixSeconds = (iso) => Math.floor(Date.parse(iso) / 1000);
const isoAt = (seconds) => isoSeconds(new Date(seconds * 1000));
const sha256Hex = (text) => createHash('sha256').update(text).digest('hex');

// ---------------------------------------------------------------- assets and reserves

const assetKey = (asset) => asset.getCode() + ':' + asset.getIssuer();

/** Horizon's fields for an asset, optionally prefixed ("source_", "destination_"). */
function assetFields(asset, prefix = '') {
  if (asset.isNative()) return { [prefix + 'asset_type']: 'native' };
  return {
    [prefix + 'asset_type']: asset.getAssetType(),
    [prefix + 'asset_code']: asset.getCode(),
    [prefix + 'asset_issuer']: asset.getIssuer(),
  };
}

const trustlineCount = (account) => Object.keys(account.trustlines ?? {}).length;

/** Two base reserves for the account plus one per trustline. */
const minBalance = (account) => (2n + BigInt(trustlineCount(account))) * BASE_RESERVE;

// ---------------------------------------------------------------- state

function genesisState(networkPassphrase) {
  const friendbot = Keypair.random();
  const closedAt = isoSeconds();
  return {
    version: 1,
    networkPassphrase,
    // Sim-only key that funds Friendbot grants; it holds nothing on any real network.
    friendbotSecret: friendbot.secret(),
    ledgers: [{ sequence: 1, closedAt, successful: 0, failed: 0, operations: 0 }],
    accounts: {
      [friendbot.publicKey()]: { balance: FRIENDBOT_FLOAT.toString(), sequence: '4294967296', ledger: 1, modifiedAt: closedAt },
    },
    transactions: {},
  };
}

/**
 * The sim's own USDC: an issuer, and a market maker holding USDC it sells for
 * XLM at a fixed rate (its USDC balance is the market's depth). Sim-only
 * accounts with no keys: the engine moves their balances directly. Added once
 * to a ledger, including one saved before USDC existed. The issuer is the fixed
 * one (SIM_USDC_ISSUER); the market maker is the ledger's own.
 */
function ensureUsdcMarket(state) {
  if (state.usdc) return;
  const ledger = state.ledgers[state.ledgers.length - 1].sequence;
  const closedAt = isoSeconds();
  const issuer = SIM_USDC_ISSUER;
  const marketMaker = Keypair.random().publicKey();
  const newAccount = (extra = {}) => ({
    balance: SIM_ACCOUNT_FLOAT.toString(),
    sequence: (BigInt(ledger) << 32n).toString(),
    ledger,
    modifiedAt: closedAt,
    ...extra,
  });
  state.accounts[issuer] = newAccount();
  state.accounts[marketMaker] = newAccount({
    trustlines: { ['USDC:' + issuer]: { balance: DEFAULT_MARKET_DEPTH.toString(), limit: MAX_TRUST_LIMIT.toString(), ledger } },
  });
  state.usdc = { code: 'USDC', issuer, marketMaker, usdcPerXlm: DEFAULT_USDC_PER_XLM.toString() };
}

function loadState(file, networkPassphrase) {
  const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : genesisState(networkPassphrase);
  if (state.networkPassphrase !== networkPassphrase) {
    throw new Error('The saved simulated ledger belongs to another network passphrase; remove it to start over');
  }
  ensureUsdcMarket(state);
  return state;
}

function writePrivate(file, text) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + process.pid + '.tmp';
  writeFileSync(temp, text, { mode: 0o600 });
  renameSync(temp, file);
}

const saveState = (file, state) => writePrivate(file, JSON.stringify(state));

/**
 * Where the newest empty ledger is kept: a few bytes beside the ledger file, rewritten at each empty
 * close, so that the ledger file itself is written only when a transaction changes it.
 */
export const idleFileFor = (stateFile) => stateFile.replace(/\.json$/, '') + '.idle.json';

/** A ledger file's own name for itself: its Friendbot account (sim-only, public), the same for its whole life. */
const ledgerIdOf = (state) => Keypair.fromSecret(state.friendbotSecret).publicKey();

/** The saved newest empty ledger { sequence, closedAt }, or null when there is none or it belongs to another ledger. */
function loadIdle(file, ledgerId) {
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    const closed = unixSeconds(saved.closedAt);
    const valid = saved.ledger === ledgerId && Number.isSafeInteger(saved.sequence) && Number.isFinite(closed);
    return valid ? { sequence: saved.sequence, closedAt: isoAt(closed) } : null;
  } catch {
    return null;
  }
}

const saveIdle = (file, ledgerId, idle) => writePrivate(file, JSON.stringify({ ledger: ledgerId, sequence: idle.sequence, closedAt: idle.closedAt }));

const emptyLedger = (sequence, closedAt) => ({ sequence, closedAt, successful: 0, failed: 0, operations: 0 });

/**
 * When an empty ledger that is not the newest closed: on the straight line between the recorded
 * ledger before it and the next known close after it, in whole seconds (rounded down, so never
 * later than that next close).
 */
function emptyCloseTime(before, after, sequence) {
  const from = unixSeconds(before.closedAt);
  const to = unixSeconds(after.closedAt);
  if (!Number.isFinite(from) || to < from) return after.closedAt;
  return isoAt(from + Math.floor(((to - from) * (sequence - before.sequence)) / (after.sequence - before.sequence)));
}

// ---------------------------------------------------------------- result XDR

const TX_RESULT = {
  tx_too_early: 'txTooEarly',
  tx_too_late: 'txTooLate',
  tx_missing_operation: 'txMissingOperation',
  tx_bad_seq: 'txBadSeq',
  tx_bad_auth: 'txBadAuth',
  tx_insufficient_balance: 'txInsufficientBalance',
  tx_no_source_account: 'txNoAccount',
  tx_insufficient_fee: 'txInsufficientFee',
  tx_bad_auth_extra: 'txBadAuthExtra',
  tx_not_supported: 'txNotSupported',
};

/** Per Horizon operation type: the XDR result arm, its result type, and Horizon code to XDR constructor. */
export const SIM_OPERATION_RESULTS = {
  payment: ['payment', 'PaymentResult', {
    op_success: 'paymentSuccess',
    op_malformed: 'paymentMalformed',
    op_underfunded: 'paymentUnderfunded',
    op_no_destination: 'paymentNoDestination',
  }],
  create_account: ['createAccount', 'CreateAccountResult', {
    op_success: 'createAccountSuccess',
    op_malformed: 'createAccountMalformed',
    op_underfunded: 'createAccountUnderfunded',
    op_low_reserve: 'createAccountLowReserve',
    op_already_exists: 'createAccountAlreadyExist',
  }],
  change_trust: ['changeTrust', 'ChangeTrustResult', {
    op_success: 'changeTrustSuccess',
    op_malformed: 'changeTrustMalformed',
    op_no_issuer: 'changeTrustNoIssuer',
    op_invalid_limit: 'changeTrustInvalidLimit',
    op_low_reserve: 'changeTrustLowReserve',
    op_self_not_allowed: 'changeTrustSelfNotAllowed',
  }],
  // All 13 codes of the protocol, under Horizon's names. The simulator has no offers and every issuer
  // exists, so it never answers op_no_issuer or op_cross_self itself.
  path_payment_strict_receive: ['pathPaymentStrictReceive', 'PathPaymentStrictReceiveResult', {
    op_success: 'pathPaymentStrictReceiveSuccess',
    op_malformed: 'pathPaymentStrictReceiveMalformed',
    op_underfunded: 'pathPaymentStrictReceiveUnderfunded',
    op_src_no_trust: 'pathPaymentStrictReceiveSrcNoTrust',
    op_src_not_authorized: 'pathPaymentStrictReceiveSrcNotAuthorized',
    op_no_destination: 'pathPaymentStrictReceiveNoDestination',
    op_no_trust: 'pathPaymentStrictReceiveNoTrust',
    op_not_authorized: 'pathPaymentStrictReceiveNotAuthorized',
    op_line_full: 'pathPaymentStrictReceiveLineFull',
    op_no_issuer: 'pathPaymentStrictReceiveNoIssuer',
    op_too_few_offers: 'pathPaymentStrictReceiveTooFewOffers',
    op_cross_self: 'pathPaymentStrictReceiveOfferCrossSelf',
    op_over_source_max: 'pathPaymentStrictReceiveOverSendmax',
  }],
  path_payment_strict_send: ['pathPaymentStrictSend', 'PathPaymentStrictSendResult', {
    op_success: 'pathPaymentStrictSendSuccess',
    op_malformed: 'pathPaymentStrictSendMalformed',
    op_underfunded: 'pathPaymentStrictSendUnderfunded',
    op_src_no_trust: 'pathPaymentStrictSendSrcNoTrust',
    op_src_not_authorized: 'pathPaymentStrictSendSrcNotAuthorized',
    op_no_destination: 'pathPaymentStrictSendNoDestination',
    op_no_trust: 'pathPaymentStrictSendNoTrust',
    op_not_authorized: 'pathPaymentStrictSendNotAuthorized',
    op_line_full: 'pathPaymentStrictSendLineFull',
    op_no_issuer: 'pathPaymentStrictSendNoIssuer',
    op_too_few_offers: 'pathPaymentStrictSendTooFewOffers',
    op_cross_self: 'pathPaymentStrictSendOfferCrossSelf',
    op_under_dest_min: 'pathPaymentStrictSendUnderDestmin',
  }],
};

/** The asset an operation record names under a prefix ('' or 'source_'). */
const recordedAsset = (op, prefix = '') =>
  op[prefix + 'asset_type'] === 'native' ? Asset.native() : new Asset(op[prefix + 'asset_code'], op[prefix + 'asset_issuer']);

/** A successful path payment's result names what was delivered: destination, asset and amount. */
function pathPaymentSuccessXdr(op) {
  const asset = recordedAsset(op);
  const [arm, type] = SIM_OPERATION_RESULTS[op.type];
  return xdr[type][arm + 'Success'](
    new xdr[type + 'Success']({
      offers: [],
      last: new xdr.SimplePaymentResult({
        destination: Keypair.fromPublicKey(op.to).xdrAccountId(),
        asset: asset.toXDRObject(),
        amount: xdr.Int64.fromString(toStroops(op.amount).toString()),
      }),
    }),
  );
}

/** The result XDR of one recorded operation (its Horizon fields and its code). */
export function operationResultXdr(op) {
  if (op.code === 'op_no_source_account') return xdr.OperationResult.opNoAccount();
  if (op.code === 'op_not_supported') return xdr.OperationResult.opNotSupported();
  const [arm, resultType, constructors] = SIM_OPERATION_RESULTS[op.type];
  const pathPayment = op.type.startsWith('path_payment_strict_');
  let inner;
  if (pathPayment && op.code === 'op_success') inner = pathPaymentSuccessXdr(op);
  // "No issuer" names the asset whose issuer is missing: the first issued one of the two.
  else if (pathPayment && op.code === 'op_no_issuer') inner = xdr[resultType][constructors.op_no_issuer](recordedAsset(op, op.asset_type === 'native' ? 'source_' : '').toXDRObject());
  else inner = xdr[resultType][constructors[op.code]]();
  return xdr.OperationResult.opInner(xdr.OperationResultTr[arm](inner));
}

/** TransactionResult XDR for a transaction-level code, or for per-operation codes. */
function resultXdr(fee, txCode, operations = []) {
  let result;
  if (txCode === 'tx_success' || txCode === 'tx_failed') {
    const results = operations.map(operationResultXdr);
    result = txCode === 'tx_success' ? xdr.TransactionResultResult.txSuccess(results) : xdr.TransactionResultResult.txFailed(results);
  } else {
    result = xdr.TransactionResultResult[TX_RESULT[txCode]]();
  }
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString(fee.toString()),
    result,
    ext: new xdr.TransactionResultExt(0),
  }).toXDR('base64');
}

// ---------------------------------------------------------------- ledger engine

/** XLM an account can spend: its balance less its minimum balance and what its offers may still sell. */
const spendableXlm = (account) => BigInt(account.balance) - minBalance(account) - BigInt(account.sellingLiabilities ?? 0);
/** What a trustline must have room for: its balance and what its offers may still buy. */
const committedLimit = (line) => BigInt(line.balance) + BigInt(line.buyingLiabilities ?? 0);
const isAsset = (value) => typeof value?.isNative === 'function';

/**
 * Horizon's operation record fields. A strict-send record's amount is what the
 * destination received (outcome.delivered), as Horizon reports it.
 */
function describeOperation(op, source, outcome = {}) {
  if (op.type === 'payment') {
    return { type: 'payment', type_i: 1, source, asset_type: 'native', from: source, to: op.destination, amount: op.amount };
  }
  if (op.type === 'createAccount') {
    return { type: 'create_account', type_i: 0, source, funder: source, account: op.destination, starting_balance: op.startingBalance };
  }
  if (op.type === 'changeTrust' && isAsset(op.line) && !op.line.isNative()) {
    return { type: 'change_trust', type_i: 6, source, ...assetFields(op.line), limit: op.limit, trustee: op.line.getIssuer(), trustor: source };
  }
  if (op.type === 'pathPaymentStrictReceive') {
    // amount is what the destination receives (fixed); source_amount what the source really spent (outcome.spent).
    return {
      type: 'path_payment_strict_receive',
      type_i: 2,
      simulated: true,
      source,
      from: source,
      to: op.destination,
      ...assetFields(op.destAsset),
      amount: op.destAmount,
      path: op.path.map((asset) => assetFields(asset)),
      ...assetFields(op.sendAsset, 'source_'),
      source_amount: formatStroops(outcome.spent ?? 0n),
      source_max: op.sendMax,
    };
  }
  if (op.type === 'pathPaymentStrictSend') {
    return {
      type: 'path_payment_strict_send',
      type_i: 13,
      source,
      ...assetFields(op.destAsset),
      from: source,
      to: op.destination,
      amount: formatStroops(outcome.delivered ?? 0n),
      path: op.path.map((asset) => assetFields(asset)),
      source_amount: op.sendAmount,
      destination_min: op.destMin,
      ...assetFields(op.sendAsset, 'source_'),
    };
  }
  return { type: op.type.replace(/[A-Z]/g, (c) => '_' + c.toLowerCase()), type_i: -1, source };
}

function memoFields(memo) {
  if (memo.type === 'none') return { memo_type: 'none' };
  if (memo.type === 'text') {
    const bytes = Buffer.isBuffer(memo.value) ? memo.value : Buffer.from(memo.value, 'utf8');
    return { memo_type: 'text', memo: bytes.toString('utf8'), memo_bytes: bytes.toString('base64') };
  }
  if (memo.type === 'id') return { memo_type: 'id', memo: memo.value };
  return { memo_type: memo.type, memo: Buffer.from(memo.value).toString('base64') };
}

export class SimLedger {
  /**
   * state.ledgers lists ledger 1 and every ledger that holds a transaction. Options: now, the clock in
   * milliseconds; idle, the newest empty ledger { sequence, closedAt } saved by an earlier run (null
   * when its file is not there); persistIdle, which saves it; reserve, how many ledger numbers
   * state.servedThrough is kept ahead for empty closes (0: this ledger closes none of its own);
   * demoUsdc, whether each account its Friendbot creates also holds DEMO_USDC_GRANT of its USDC.
   */
  constructor(state, persist, { now = () => Date.now(), idle = null, persistIdle = () => {}, reserve = 0, demoUsdc = false } = {}) {
    this.state = state;
    // Counters the rig's tooling reads: every submission by hash, and every price request by kind.
    state.submissions ??= {};
    state.pathRequests ??= { 'strict-receive': 0, 'strict-send': 0 };
    this.demoFunder = demoUsdc ? Keypair.fromSecret(state.friendbotSecret).publicKey() : null;
    // Whether that funder still gives its USDC: POST /__sim/demo-usdc stops it for accounts made afterwards.
    this.grantsDemoUsdc = demoUsdc;
    this.persist = persist;
    this.now = now;
    this.persistIdle = persistIdle;
    this.reserve = reserve;
    // The newest empty ledger, while it is newer than every recorded one; null otherwise.
    this.idle = null;
    this.idleFileLost = false;
    const recorded = this.recorded.sequence;
    const servedThrough = Number.isSafeInteger(state.servedThrough) ? state.servedThrough : 0;
    if (idle) {
      // The idle file says exactly how far the empty ledgers went (not past the last transaction, when it is older).
      if (idle.sequence > recorded) this.idle = { sequence: idle.sequence, closedAt: idle.closedAt };
    } else if (servedThrough > recorded) {
      // The idle file is gone, so how far they went is not known. Never below a number that may have been
      // served: a reader that stored its position there would miss whatever landed underneath it.
      this.idleFileLost = true;
      this.idle = { sequence: servedThrough, closedAt: isoAt(this.nextCloseSeconds()) };
    }
  }

  /**
   * Once, when the simulator starts: saves the ledger file, with the ledger numbers reserved for empty
   * closes when it closes any, and makes sure the idle file is there, so that its absence at a later
   * start means it was lost.
   */
  begin() {
    const newest = this.latest;
    if (this.reserve) this.state.servedThrough = newest.sequence + this.reserve;
    this.persist(this.state);
    if (this.reserve || this.idleFileLost) this.persistIdle({ sequence: newest.sequence, closedAt: newest.closedAt });
  }

  /** The newest ledger that holds a transaction (ledger 1 before any). */
  get recorded() {
    return this.state.ledgers[this.state.ledgers.length - 1];
  }

  /** The newest ledger, empty or not. */
  get latest() {
    return this.idle ? emptyLedger(this.idle.sequence, this.idle.closedAt) : this.recorded;
  }

  /** When the next ledger closes, in Unix seconds: the clock, or the previous close time when the clock is behind it. */
  nextCloseSeconds() {
    const clock = Math.floor(this.now() / 1000);
    const previous = unixSeconds(this.latest.closedAt);
    return Number.isFinite(previous) && previous > clock ? previous : clock;
  }

  /**
   * An empty ledger closes: the counter and the close time move, and nothing is appended anywhere.
   * It is saved before it counts, so a ledger number that was ever served survives a restart; and the
   * ledger file reserves the numbers first (about once a day of idling), so it survives the idle file.
   */
  closeIdle() {
    const idle = { sequence: this.latest.sequence + 1, closedAt: isoAt(this.nextCloseSeconds()) };
    if (this.reserve && idle.sequence > (this.state.servedThrough ?? 0)) {
      this.state.servedThrough = idle.sequence + this.reserve;
      this.persist(this.state);
    }
    this.persistIdle(idle);
    this.idle = idle;
    return idle;
  }

  /** Ledger number sequence as { sequence, closedAt, successful, failed, operations }, or null when none has closed with it. */
  ledgerAt(sequence) {
    const ledgers = this.state.ledgers;
    if (!Number.isSafeInteger(sequence) || sequence < ledgers[0].sequence || sequence > this.latest.sequence) return null;
    // The first recorded ledger at or after it.
    let low = 0;
    let high = ledgers.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (ledgers[middle].sequence < sequence) low = middle + 1;
      else high = middle;
    }
    if (ledgers[low]?.sequence === sequence) return ledgers[low];
    // Not recorded, so empty: between the recorded ledger before it and the next known close.
    return emptyLedger(sequence, emptyCloseTime(ledgers[low - 1], ledgers[low] ?? this.idle, sequence));
  }

  /** Up to limit ledgers, newest first or oldest first. */
  ledgerPage(descending, limit) {
    const first = this.state.ledgers[0].sequence;
    const last = this.latest.sequence;
    const page = [];
    for (let i = 0; i < limit && first + i <= last; i += 1) page.push(this.ledgerAt(descending ? last - i : first + i));
    return page;
  }

  account(id) {
    return this.state.accounts[id] ?? null;
  }

  transaction(hash) {
    return this.state.transactions[hash] ?? null;
  }

  /** The transaction in a base64 envelope, or null when it does not decode under this network. */
  decode(envelopeXdr) {
    try {
      return TransactionBuilder.fromXDR(envelopeXdr, this.state.networkPassphrase);
    } catch {
      return null;
    }
  }

  /** Decodes and applies a signed envelope, as one submission. Returns malformed, rejected (not in a ledger) or included. */
  submit(envelopeXdr) {
    const tx = this.decode(envelopeXdr);
    if (tx) this.countSubmission(tx);
    return this.include(tx);
  }

  /** One more submission of this transaction, whatever becomes of it. */
  countSubmission(tx) {
    const hash = tx.hash().toString('hex');
    this.state.submissions[hash] = (this.state.submissions[hash] ?? 0) + 1;
    this.persist(this.state);
  }

  /** Applies a decoded transaction without counting a submission: a held one going in is not submitted again. */
  include(tx) {
    if (!tx) return { kind: 'malformed' };
    if (tx instanceof FeeBumpTransaction) return { kind: 'rejected', tx, code: 'tx_not_supported' };
    const known = this.transaction(tx.hash().toString('hex'));
    if (known) return { kind: 'included', record: known };
    // The clock is read once: the time the transaction's bounds are judged by is the time its ledger closes at.
    const closeSeconds = this.nextCloseSeconds();
    const code = this.rejectionCode(tx, closeSeconds);
    if (code) return { kind: 'rejected', tx, code };
    return { kind: 'included', record: this.apply(tx, closeSeconds) };
  }

  /**
   * Checks a transaction must pass before it can enter a ledger at all. Its time bounds are judged
   * against closeSeconds, the close time of the ledger it would enter.
   */
  rejectionCode(tx, closeSeconds = this.nextCloseSeconds()) {
    const source = this.account(tx.source);
    const now = BigInt(closeSeconds);
    const minTime = BigInt(tx.timeBounds?.minTime ?? 0);
    const maxTime = BigInt(tx.timeBounds?.maxTime ?? 0);
    if (tx.operations.length === 0) return 'tx_missing_operation';
    if (!source) return 'tx_no_source_account';
    if (now < minTime) return 'tx_too_early';
    if (maxTime !== 0n && now > maxTime) return 'tx_too_late';
    if (BigInt(tx.fee) < BASE_FEE * BigInt(tx.operations.length)) return 'tx_insufficient_fee';
    if (BigInt(tx.sequence) !== BigInt(source.sequence) + 1n) return 'tx_bad_seq';
    const auth = this.signatureCode(tx);
    if (auth) return auth;
    if (spendableXlm(source) < BigInt(tx.fee)) return 'tx_insufficient_balance';
    return null;
  }

  /** Every source account must have signed with its master key, and no signature may go unused. */
  signatureCode(tx) {
    const hash = tx.hash();
    const signers = new Set([tx.source, ...tx.operations.map((op) => op.source).filter(Boolean)]);
    const used = new Set();
    for (const signer of signers) {
      const key = Keypair.fromPublicKey(signer);
      const index = tx.signatures.findIndex(
        (sig, i) => !used.has(i) && sig.hint().equals(key.signatureHint()) && key.verify(hash, sig.signature())
      );
      if (index === -1) return 'tx_bad_auth';
      used.add(index);
    }
    return used.size === tx.signatures.length ? null : 'tx_bad_auth_extra';
  }

  /** Closes a ledger with this transaction: charges the fee, consumes the sequence, then runs the operations all-or-nothing. */
  apply(tx, closeSeconds = this.nextCloseSeconds()) {
    const hash = tx.hash().toString('hex');
    const sequence = this.latest.sequence + 1;
    const closedAt = isoAt(closeSeconds);
    const fee = BASE_FEE * BigInt(tx.operations.length);
    const source = this.account(tx.source);
    source.balance = (BigInt(source.balance) - fee).toString();
    source.sequence = tx.sequence;
    Object.assign(source, { ledger: sequence, modifiedAt: closedAt });

    const draft = new Map();
    const operations = tx.operations.map((op) => {
      const opSource = op.source ?? tx.source;
      const outcome = {};
      const code = this.applyOperation(op, opSource, draft, sequence, outcome);
      return { ...describeOperation(op, opSource, outcome), code };
    });
    const successful = operations.every((op) => op.code === 'op_success');
    if (successful) {
      for (const [id, account] of draft) this.state.accounts[id] = { ...account, ledger: sequence, modifiedAt: closedAt };
    } else {
      // Nothing was delivered, and nothing spent, by a transaction that failed as a whole.
      for (const op of operations) if (op.type === 'path_payment_strict_send') op.amount = formatStroops(0n);
      for (const op of operations) if (op.type === 'path_payment_strict_receive') op.source_amount = formatStroops(0n);
    }

    // A simulated conversion keeps its body, which is what its hash is made of, and no signature.
    const simulatedConversion = operations.some((op) => op.type === 'path_payment_strict_receive');
    const envelope = tx.toEnvelope();
    if (simulatedConversion) envelope.value().signatures([]);
    const record = {
      ...(simulatedConversion || tx.source === this.demoFunder ? { simulated: true } : {}),
      hash,
      ledger: sequence,
      createdAt: closedAt,
      successful,
      sourceAccount: tx.source,
      sourceAccountSequence: tx.sequence,
      feeCharged: fee.toString(),
      maxFee: tx.fee,
      envelopeXdr: envelope.toXDR('base64'),
      resultXdr: resultXdr(fee, successful ? 'tx_success' : 'tx_failed', operations),
      ...memoFields(tx.memo),
      signatures: simulatedConversion ? [] : tx.signatures.map((sig) => sig.signature().toString('base64')),
      minTime: String(tx.timeBounds?.minTime ?? 0),
      maxTime: String(tx.timeBounds?.maxTime ?? 0),
      operations,
    };
    this.state.transactions[hash] = record;
    this.state.ledgers.push({
      sequence,
      closedAt,
      successful: successful ? 1 : 0,
      failed: successful ? 0 : 1,
      operations: operations.length,
    });
    // The newest ledger is a recorded one again; the empty ones before it are the gap in the list.
    this.idle = null;
    // Written with the transaction: the empty closes that follow need no write of their own for a day.
    if (this.reserve) this.state.servedThrough = sequence + this.reserve;
    this.persist(this.state);
    return record;
  }

  /** An account as the operation in progress sees it: its draft, else a copy of the saved one. */
  reader(draft) {
    return (id) => {
      if (draft.has(id)) return draft.get(id);
      const saved = this.state.accounts[id];
      return saved ? { ...saved, trustlines: { ...saved.trustlines } } : null;
    };
  }

  /**
   * Applies one operation to the draft (copy-on-write) and returns its result
   * code; a strict-send path payment also reports outcome.delivered.
   */
  applyOperation(op, sourceId, draft, ledgerSequence, outcome) {
    const read = this.reader(draft);
    const source = read(sourceId);
    if (!source) return 'op_no_source_account';
    const available = spendableXlm(source);

    if (op.type === 'payment') {
      if (!op.asset.isNative()) return 'op_not_supported';
      const amount = toStroops(op.amount);
      if (amount <= 0n) return 'op_malformed';
      const destination = read(op.destination);
      if (!destination) return 'op_no_destination';
      if (op.destination === sourceId) return 'op_success';
      if (available < amount) return 'op_underfunded';
      draft.set(sourceId, { ...source, balance: (BigInt(source.balance) - amount).toString() });
      draft.set(op.destination, { ...destination, balance: (BigInt(destination.balance) + amount).toString() });
      return 'op_success';
    }

    if (op.type === 'createAccount') {
      const startingBalance = toStroops(op.startingBalance);
      if (startingBalance < 0n) return 'op_malformed';
      if (read(op.destination)) return 'op_already_exists';
      if (startingBalance < MIN_BALANCE) return 'op_low_reserve';
      if (available < startingBalance) return 'op_underfunded';
      draft.set(sourceId, { ...source, balance: (BigInt(source.balance) - startingBalance).toString() });
      // A new account's sequence starts at its creation ledger shifted 32 bits, as on the real network.
      const created = { balance: startingBalance.toString(), sequence: (BigInt(ledgerSequence) << 32n).toString() };
      // The walkthrough's grant: part of the account as the sim's Friendbot creates it, so a repeated
      // Friendbot call (the account exists) or anybody else's createAccount can never mint USDC.
      if (this.grantsDemoUsdc && sourceId === this.demoFunder) {
        created.trustlines = { [this.usdcKey()]: { balance: toStroops(DEMO_USDC_GRANT).toString(), limit: MAX_TRUST_LIMIT.toString(), ledger: ledgerSequence } };
      }
      draft.set(op.destination, created);
      return 'op_success';
    }

    if (op.type === 'changeTrust') return this.changeTrust(op, sourceId, source, draft, ledgerSequence);
    if (op.type === 'pathPaymentStrictSend') return this.pathPaymentStrictSend(op, sourceId, source, draft, outcome);
    if (op.type === 'pathPaymentStrictReceive') return this.pathPaymentStrictReceive(op, sourceId, source, draft, outcome);
    return 'op_not_supported';
  }

  /** Adds, changes or removes a trustline. A new line needs one more 0.5 XLM reserve. */
  changeTrust(op, sourceId, source, draft, ledgerSequence) {
    if (!isAsset(op.line)) return 'op_not_supported'; // liquidity pool shares
    if (op.line.isNative()) return 'op_malformed';
    if (op.line.getIssuer() === sourceId) return 'op_self_not_allowed';
    const key = assetKey(op.line);
    const limit = toStroops(op.limit);
    if (limit < 0n) return 'op_malformed';
    const trustlines = { ...source.trustlines };
    const existing = trustlines[key];
    // A limit below what the line holds, or is still committed to buy, is an invalid limit: so is removing such a line.
    if (existing && limit < committedLimit(existing)) return 'op_invalid_limit';
    if (limit === 0n) {
      // Removing a line that does not exist is an invalid limit too.
      if (!existing) return 'op_invalid_limit';
      delete trustlines[key];
    } else if (existing) {
      trustlines[key] = { ...existing, limit: limit.toString(), ledger: ledgerSequence };
    } else {
      if (!this.reader(draft)(op.line.getIssuer())) return 'op_no_issuer';
      trustlines[key] = { balance: '0', limit: limit.toString(), ledger: ledgerSequence };
      if (spendableXlm({ ...source, trustlines }) < 0n) return 'op_low_reserve';
    }
    draft.set(sourceId, { ...source, trustlines });
    return 'op_success';
  }

  /**
   * Spends exactly sendAmount of XLM and delivers XLM, or the sim's USDC at the
   * market rate, failing with the codes Core uses in the order Core checks them.
   */
  pathPaymentStrictSend(op, sourceId, source, draft, outcome) {
    if (!op.sendAsset.isNative()) return source.trustlines?.[assetKey(op.sendAsset)] ? 'op_too_few_offers' : 'op_src_no_trust';
    const send = toStroops(op.sendAmount);
    const destMin = toStroops(op.destMin);
    if (send <= 0n || destMin <= 0n) return 'op_malformed';
    const read = this.reader(draft);
    if (!read(op.destination)) return 'op_no_destination';
    if (spendableXlm(source) < send) return 'op_underfunded';
    const delivered = op.path.length === 0 ? this.convert(send, op.destAsset, read) : null;
    if (delivered === null) return 'op_too_few_offers';
    if (delivered < destMin) return 'op_under_dest_min';
    const destination = read(op.destination);
    const line = op.destAsset.isNative() ? null : destination.trustlines?.[assetKey(op.destAsset)];
    if (!op.destAsset.isNative() && !line) return 'op_no_trust';
    if (line?.frozen) return 'op_not_authorized';
    if (line && committedLimit(line) + delivered > BigInt(line.limit)) return 'op_line_full';

    draft.set(sourceId, { ...source, balance: (BigInt(source.balance) - send).toString() });
    if (op.destAsset.isNative()) {
      const receiver = read(op.destination);
      draft.set(op.destination, { ...receiver, balance: (BigInt(receiver.balance) + send).toString() });
    } else {
      this.fillAtMarket(read, draft, send, delivered);
      const receiver = read(op.destination);
      const key = assetKey(op.destAsset);
      const credited = { ...receiver.trustlines[key], balance: (BigInt(receiver.trustlines[key].balance) + delivered).toString() };
      draft.set(op.destination, { ...receiver, trustlines: { ...receiver.trustlines, [key]: credited } });
    }
    outcome.delivered = delivered;
    return 'op_success';
  }

  /**
   * What receiving exactly amount of destAsset costs in sendAsset, between XLM and the sim's USDC, or
   * null when the market cannot fill it. The cost is rounded UP, as a strict receive is. The price list
   * (GET /paths/strict-receive) and the operation share this one calculation.
   */
  cost(sendAsset, destAsset, amount, read = this.reader(new Map())) {
    const buyXlm = destAsset.isNative() && this.isSimUsdc(sendAsset);
    if (!buyXlm && !(sendAsset.isNative() && this.isSimUsdc(destAsset))) return null;
    const market = this.state.usdc;
    const ratio = market.strictReceiveRate;
    const usdc = ratio ? toStroops(ratio.usdc) : BigInt(market.usdcPerXlm);
    const xlm = ratio ? toStroops(ratio.xlm) : STROOPS_PER_XLM;
    const [numerator, denominator] = buyXlm ? [usdc, xlm] : [xlm, usdc];
    const cost = (amount * numerator + denominator - 1n) / denominator;
    const maker = read(market.marketMaker);
    const stock = maker?.trustlines?.[this.usdcKey()];
    if (cost <= 0n || cost > MAX_TRUST_LIMIT || !stock || stock.frozen || market.disabled) return null;
    if (buyXlm) {
      // The maker pays out XLM it can spend and takes USDC its line has room for.
      if (amount > spendableXlm(maker) || committedLimit(stock) + cost > BigInt(stock.limit)) return null;
    } else if (amount > BigInt(stock.balance) - BigInt(stock.sellingLiabilities ?? 0) || BigInt(maker.balance) + cost > MAX_TRUST_LIMIT) {
      return null;
    }
    return cost;
  }

  /**
   * Delivers exactly destAmount, of XLM for the sim's USDC or the other way round, and spends what
   * that costs at the market, at most sendMax. Fails with the codes Core uses.
   */
  pathPaymentStrictReceive(op, sourceId, source, draft, outcome) {
    const read = this.reader(draft);
    const amount = toStroops(op.destAmount);
    const max = toStroops(op.sendMax);
    if (amount <= 0n || max <= 0n) return 'op_malformed';
    const destination = read(op.destination);
    if (!destination) return 'op_no_destination';
    const spent = op.path.length ? null : this.cost(op.sendAsset, op.destAsset, amount, read);
    if (spent === null) return 'op_too_few_offers';
    if (spent > max) return 'op_over_source_max';
    const buyXlm = op.destAsset.isNative();
    const key = this.usdcKey();
    // The one USDC line involved: the source's when it pays in USDC, the destination's when it is paid in USDC.
    const line = (buyXlm ? source : destination).trustlines?.[key];
    if (!line) return buyXlm ? 'op_src_no_trust' : 'op_no_trust';
    if (line.frozen) return buyXlm ? 'op_src_not_authorized' : 'op_not_authorized';
    if (buyXlm) {
      if (BigInt(line.balance) - BigInt(line.sellingLiabilities ?? 0) < spent) return 'op_underfunded';
      if (BigInt(destination.balance) + amount > MAX_TRUST_LIMIT) return 'op_line_full';
    } else {
      if (spendableXlm(source) < spent) return 'op_underfunded';
      if (committedLimit(line) + amount > BigInt(line.limit)) return 'op_line_full';
    }
    // Each leg reads the draft again: the source and the destination may be one account.
    const moveXlm = (id, change) => {
      const account = read(id);
      draft.set(id, { ...account, balance: (BigInt(account.balance) + change).toString() });
    };
    const moveUsdc = (id, change) => {
      const account = read(id);
      const previous = account.trustlines[key];
      const next = { ...previous, balance: (BigInt(previous.balance) + change).toString(), ledger: this.latest.sequence + 1 };
      draft.set(id, { ...account, trustlines: { ...account.trustlines, [key]: next } });
    };
    moveXlm(buyXlm ? op.destination : sourceId, buyXlm ? amount : -spent);
    moveUsdc(buyXlm ? sourceId : op.destination, buyXlm ? -spent : amount);
    this.fillAtMarket(read, draft, buyXlm ? -amount : spent, buyXlm ? -spent : amount);
    outcome.spent = spent;
    return 'op_success';
  }

  /** What sending XLM delivers in destAsset, or null when no market can fill it (too few offers). */
  convert(send, destAsset, read = this.reader(new Map())) {
    if (destAsset.isNative()) return send;
    if (!this.isSimUsdc(destAsset)) return null;
    const delivered = (send * BigInt(this.state.usdc.usdcPerXlm)) / STROOPS_PER_XLM;
    const stock = read(this.state.usdc.marketMaker)?.trustlines?.[this.usdcKey()];
    return stock && !stock.frozen && delivered > 0n && delivered <= BigInt(stock.balance) - BigInt(stock.sellingLiabilities ?? 0) ? delivered : null;
  }

  /** The market maker takes the XLM and hands over the USDC (both negative when it buys USDC for XLM). */
  fillAtMarket(read, draft, send, delivered) {
    const maker = read(this.state.usdc.marketMaker);
    const key = this.usdcKey();
    const stock = { ...maker.trustlines[key], balance: (BigInt(maker.trustlines[key].balance) - delivered).toString() };
    draft.set(this.state.usdc.marketMaker, {
      ...maker,
      balance: (BigInt(maker.balance) + send).toString(),
      trustlines: { ...maker.trustlines, [key]: stock },
    });
  }

  usdcKey() {
    return 'USDC:' + this.state.usdc.issuer;
  }

  isSimUsdc(asset) {
    return !asset.isNative() && asset.getCode() === 'USDC' && asset.getIssuer() === this.state.usdc.issuer;
  }

  /** USDC the market maker still sells: its USDC balance. */
  marketDepth(read = this.reader(new Map())) {
    return BigInt(read(this.state.usdc.marketMaker).trustlines[this.usdcKey()].balance);
  }

  market() {
    return {
      usdcPerXlm: formatStroops(this.state.usdc.usdcPerXlm),
      depth: formatStroops(this.marketDepth()),
      marketMaker: this.state.usdc.marketMaker,
      ...(this.state.usdc.strictReceiveRate ? { strictReceiveRate: this.state.usdc.strictReceiveRate } : {}),
      ...(this.state.usdc.detours ? { detours: true } : {}),
    };
  }

  /**
   * Sets the rate and, when given, the depth. strictReceiveRate { usdc, xlm } is a price for strict
   * receive that usdcPerXlm cannot say in 7 decimals (that much USDC for that much XLM); setting
   * usdcPerXlm removes it. Returns a { field, reason } problem or null.
   */
  setMarket({ usdcPerXlm, depth, strictReceiveRate, detours } = {}) {
    if (detours !== undefined && typeof detours !== 'boolean') return { field: 'detours', reason: 'must be true or false' };
    if (strictReceiveRate !== undefined && (usdcPerXlm !== undefined || !validPositive(strictReceiveRate?.usdc) || !validPositive(strictReceiveRate?.xlm))) {
      return { field: 'strictReceiveRate', reason: 'must be one positive usdc and xlm amount, given without usdcPerXlm' };
    }
    for (const [field, value] of [['usdcPerXlm', usdcPerXlm], ['depth', depth]]) {
      if (value !== undefined && !AMOUNT_PATTERN.test(String(value))) return { field, reason: 'must be an amount with at most 7 decimals' };
    }
    if (usdcPerXlm !== undefined && toStroops(usdcPerXlm) === 0n) return { field: 'usdcPerXlm', reason: 'must be above zero' };
    if (usdcPerXlm !== undefined) {
      this.state.usdc.usdcPerXlm = toStroops(usdcPerXlm).toString();
      delete this.state.usdc.strictReceiveRate;
    }
    if (strictReceiveRate) this.state.usdc.strictReceiveRate = { usdc: strictReceiveRate.usdc, xlm: strictReceiveRate.xlm };
    if (detours === true) this.state.usdc.detours = true;
    else if (detours === false) delete this.state.usdc.detours;
    if (depth !== undefined) {
      const maker = this.state.accounts[this.state.usdc.marketMaker];
      // A depth of 0 is the deliberate "no market": no offers in either direction. A maker that merely ran
      // out of USDC still buys USDC for XLM.
      if (toStroops(depth) === 0n) this.state.usdc.disabled = true;
      else delete this.state.usdc.disabled;
      maker.trustlines[this.usdcKey()].balance = toStroops(depth).toString();
    }
    this.persist(this.state);
    return null;
  }

  /** Creates and funds an account from the sim's Friendbot key through a real signed transaction. */
  friendbot(address) {
    const funder = Keypair.fromSecret(this.state.friendbotSecret);
    const tx = new TransactionBuilder(new Account(funder.publicKey(), this.account(funder.publicKey()).sequence), {
      fee: BASE_FEE.toString(),
      networkPassphrase: this.state.networkPassphrase,
    })
      .addOperation(Operation.createAccount({ destination: address, startingBalance: FRIENDBOT_GRANT }))
      // 30 seconds by the ledger's own time (setTimeout would read the machine clock).
      .setTimebounds(0, this.nextCloseSeconds() + 30)
      .build();
    tx.sign(funder);
    return this.submit(tx.toEnvelope().toXDR('base64'));
  }
}

// ---------------------------------------------------------------- Horizon JSON

const pagingToken = (ledger, opIndex = 0) => ((BigInt(ledger) << 32n) | (1n << 12n) | BigInt(opIndex)).toString();

/** A trustline as Horizon lists it in an account's balances (authorized unless /__sim/trustline froze it). */
function trustlineJson(key, line) {
  const [code, issuer] = key.split(':');
  return {
    balance: formatStroops(line.balance),
    limit: formatStroops(line.limit),
    buying_liabilities: formatStroops(line.buyingLiabilities ?? 0),
    selling_liabilities: formatStroops(line.sellingLiabilities ?? 0),
    last_modified_ledger: line.ledger,
    is_authorized: !line.frozen,
    is_authorized_to_maintain_liabilities: !line.frozen,
    asset_type: code.length <= 4 ? 'credit_alphanum4' : 'credit_alphanum12',
    asset_code: code,
    asset_issuer: issuer,
  };
}

const NO_THRESHOLDS = { low_threshold: 0, med_threshold: 0, high_threshold: 0 };
const isWeight = (value) => Number.isInteger(value) && value >= 0 && value <= 255;

function accountJson(base, id, account) {
  const link = (path) => ({ href: base + '/accounts/' + id + path });
  return {
    _links: {
      self: link(''),
      transactions: { ...link('/transactions{?cursor,limit,order}'), templated: true },
      operations: { ...link('/operations{?cursor,limit,order}'), templated: true },
      payments: { ...link('/payments{?cursor,limit,order}'), templated: true },
      effects: { ...link('/effects{?cursor,limit,order}'), templated: true },
      offers: { ...link('/offers{?cursor,limit,order}'), templated: true },
      trades: { ...link('/trades{?cursor,limit,order}'), templated: true },
      data: { ...link('/data/{key}'), templated: true },
    },
    id,
    account_id: id,
    sequence: account.sequence,
    subentry_count: trustlineCount(account),
    last_modified_ledger: account.ledger,
    last_modified_time: account.modifiedAt,
    thresholds: { ...NO_THRESHOLDS, ...account.thresholds },
    flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false },
    // Horizon lists trustlines first and the native balance last.
    balances: [
      ...Object.entries(account.trustlines ?? {}).map(([key, line]) => trustlineJson(key, line)),
      { balance: formatStroops(account.balance), buying_liabilities: '0.0000000', selling_liabilities: formatStroops(account.sellingLiabilities ?? 0), asset_type: 'native' },
    ],
    signers: (account.signers ?? [{ weight: 1, key: id }]).map(({ weight, key }) => ({ weight, key, type: 'ed25519_public_key' })),
    data: {},
    num_sponsoring: 0,
    num_sponsored: 0,
    paging_token: id,
  };
}

function transactionJson(base, record) {
  const token = pagingToken(record.ledger);
  const self = { href: base + '/transactions/' + record.hash };
  const json = {
    ...(record.simulated ? { simulated: true } : {}),
    _links: {
      self,
      account: { href: base + '/accounts/' + record.sourceAccount },
      ledger: { href: base + '/ledgers/' + record.ledger },
      operations: { href: self.href + '/operations{?cursor,limit,order}', templated: true },
      effects: { href: self.href + '/effects{?cursor,limit,order}', templated: true },
      precedes: { href: base + '/transactions?order=asc&cursor=' + token },
      succeeds: { href: base + '/transactions?order=desc&cursor=' + token },
      transaction: self,
    },
    id: record.hash,
    paging_token: token,
    successful: record.successful,
    hash: record.hash,
    ledger: record.ledger,
    created_at: record.createdAt,
    source_account: record.sourceAccount,
    source_account_sequence: record.sourceAccountSequence,
    fee_account: record.sourceAccount,
    fee_charged: record.feeCharged,
    max_fee: record.maxFee,
    operation_count: record.operations.length,
    envelope_xdr: record.envelopeXdr,
    result_xdr: record.resultXdr,
    memo_type: record.memo_type,
    signatures: record.signatures,
    valid_after: isoSeconds(new Date(Number(record.minTime) * 1000)),
    preconditions: { timebounds: { min_time: record.minTime, max_time: record.maxTime } },
  };
  if (record.memo !== undefined) json.memo = record.memo;
  if (record.memo_bytes !== undefined) json.memo_bytes = record.memo_bytes;
  if (record.maxTime !== '0') json.valid_before = isoSeconds(new Date(Number(record.maxTime) * 1000));
  return json;
}

/**
 * Fields of a recorded operation that an operation record does not carry as they are: Horizon
 * reports the result code on the transaction, and the source as source_account (set below).
 */
const NOT_OPERATION_FIELDS = new Set(['code', 'source']);

function operationJson(base, record, op, index) {
  const id = pagingToken(record.ledger, index + 1);
  const fields = Object.fromEntries(Object.entries(op).filter(([key]) => !NOT_OPERATION_FIELDS.has(key)));
  const source = op.source;
  return {
    _links: {
      self: { href: base + '/operations/' + id },
      transaction: { href: base + '/transactions/' + record.hash },
      effects: { href: base + '/operations/' + id + '/effects' },
      succeeds: { href: base + '/effects?order=desc&cursor=' + id },
      precedes: { href: base + '/effects?order=asc&cursor=' + id },
    },
    id,
    paging_token: id,
    transaction_successful: record.successful,
    source_account: source,
    created_at: record.createdAt,
    transaction_hash: record.hash,
    ...fields,
  };
}

function ledgerJson(base, ledger) {
  const hash = sha256Hex('novagift-sim-ledger:' + ledger.sequence);
  return {
    _links: { self: { href: base + '/ledgers/' + ledger.sequence } },
    id: hash,
    // A ledger's own token: its number shifted left by 32 bits, before every transaction in it, as on Horizon.
    paging_token: (BigInt(ledger.sequence) << 32n).toString(),
    hash,
    prev_hash: ledger.sequence > 1 ? sha256Hex('novagift-sim-ledger:' + (ledger.sequence - 1)) : '',
    sequence: ledger.sequence,
    successful_transaction_count: ledger.successful,
    failed_transaction_count: ledger.failed,
    operation_count: ledger.operations,
    tx_set_operation_count: ledger.operations,
    closed_at: ledger.closedAt,
    base_fee_in_stroops: Number(BASE_FEE),
    base_reserve_in_stroops: Number(BASE_RESERVE),
    max_tx_set_size: 1000,
    protocol_version: PROTOCOL_VERSION,
  };
}

const collection = (selfHref, records) => ({
  _links: { self: { href: selfHref }, next: { href: selfHref }, prev: { href: selfHref } },
  _embedded: { records },
});

function feeStatsJson(ledger) {
  const fee = BASE_FEE.toString();
  const distribution = Object.fromEntries(
    ['max', 'min', 'mode', 'p10', 'p20', 'p30', 'p40', 'p50', 'p60', 'p70', 'p80', 'p90', 'p95', 'p99'].map((k) => [k, fee])
  );
  return {
    last_ledger: String(ledger.sequence),
    last_ledger_base_fee: fee,
    ledger_capacity_usage: '0.00',
    fee_charged: distribution,
    max_fee: distribution,
  };
}

// ---------------------------------------------------------------- HTTP errors (Horizon problem documents)

const PROBLEM = 'https://stellar.org/horizon-errors/';

function notFound() {
  return {
    status: 404,
    body: {
      type: PROBLEM + 'not_found',
      title: 'Resource Missing',
      status: 404,
      detail: 'The resource at the url requested was not found.  This usually occurs for one of two reasons:  The url requested is not valid, or no data in our database could be found with the parameters provided.',
    },
  };
}

function badRequest(field, reason) {
  return {
    status: 400,
    body: {
      type: PROBLEM + 'bad_request',
      title: 'Bad Request',
      status: 400,
      detail: 'The request you sent was invalid in some way.',
      extras: { invalid_field: field, reason },
    },
  };
}

function transactionMalformed(envelopeXdr) {
  return {
    status: 400,
    body: {
      type: PROBLEM + 'transaction_malformed',
      title: 'Transaction Malformed',
      status: 400,
      detail: 'Horizon could not decode the transaction envelope in this request. A transaction should be an XDR TransactionEnvelope struct encoded using base64.',
      extras: { envelope_xdr: envelopeXdr },
    },
  };
}

function transactionFailed(envelopeXdr, resultXdrValue, resultCodes) {
  return {
    status: 400,
    body: {
      type: PROBLEM + 'transaction_failed',
      title: 'Transaction Failed',
      status: 400,
      detail: 'The transaction failed when submitted to the stellar network. The extras.result_codes field on this response contains further details.  Descriptions of each code can be found at: https://developers.stellar.org/docs/data/apis/horizon/api-reference/errors/result-codes/transactions',
      extras: { envelope_xdr: envelopeXdr, result_codes: resultCodes, result_xdr: resultXdrValue },
    },
  };
}

/** Horizon's answer when a submission did not finish in time; extras name Core's verdict when known. */
function submissionTimeout(extras) {
  return {
    status: 504,
    body: {
      type: PROBLEM + 'timeout',
      title: 'Timeout',
      status: 504,
      detail: 'Your request timed out before completing. Please try your request again.',
      ...(extras ? { extras } : {}),
    },
  };
}

/** The HTTP reply Horizon gives for a submission outcome. */
function submissionReply(base, outcome, envelopeXdr) {
  if (outcome.kind === 'malformed') return transactionMalformed(envelopeXdr);
  if (outcome.kind === 'rejected') {
    const fee = BASE_FEE * BigInt(Math.max(outcome.tx.operations?.length ?? 1, 1));
    return transactionFailed(envelopeXdr, resultXdr(fee, outcome.code), { transaction: outcome.code });
  }
  const { record } = outcome;
  if (record.successful) return { status: 200, body: transactionJson(base, record) };
  const failure = transactionFailed(record.envelopeXdr, record.resultXdr, {
    transaction: 'tx_failed',
    operations: record.operations.map((op) => op.code),
  });
  if (record.simulated) failure.body.simulated = true;
  return failure;
}

// ---------------------------------------------------------------- HTTP server

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** The SDK posts form-encoded "tx=..."; plain fetch callers may post JSON {"tx": "..."}. */
function envelopeFrom(req, body) {
  if ((req.headers['content-type'] ?? '').includes('application/json')) {
    try {
      return JSON.parse(body).tx ?? null;
    } catch {
      return null;
    }
  }
  return new URLSearchParams(body).get('tx');
}

function setCors(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] ?? 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '600');
}

function send(res, { status, body, headers = {} }) {
  const type = status >= 400 ? 'application/problem+json; charset=utf-8' : 'application/hal+json; charset=utf-8';
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

function createFaults() {
  const cleared = () => ({ offline: false, 'drop-before-apply': 0, 'apply-then-drop': 0, tx_bad_seq: 0, hold: 0, 'rate-limit': 0 });
  let faults = cleared();
  return {
    snapshot: () => ({ ...faults }),
    get offline() {
      return faults.offline;
    },
    /** Returns false for an unknown fault name or a bad count. */
    set(name, times = 1) {
      if (name === 'clear') faults = cleared();
      else if (name === 'offline') faults.offline = true;
      else if (SUBMISSION_FAULTS.includes(name) && Number.isInteger(times) && times > 0) faults[name] += times;
      else return false;
      return true;
    },
    /** The submission fault to apply now, if any (each use consumes one). */
    take() {
      const name = SUBMISSION_FAULTS.find((n) => faults[n] > 0);
      if (name) faults[name] -= 1;
      return name ?? null;
    },
  };
}

/**
 * RIG_SIM_IDLE_CLOSES: how often an empty ledger closes when the simulator runs as a server. On (every
 * 5 seconds) unless the variable is 0, which turns idle closes off; anything else is refused.
 */
export function idleCloseMsFromEnv(env = process.env) {
  const setting = env.RIG_SIM_IDLE_CLOSES ?? '';
  if (setting === '' || setting === '1') return IDLE_CLOSE_MS;
  if (setting === '0') return 0;
  throw new Error('RIG_SIM_IDLE_CLOSES must be 1 (an empty ledger closes every 5 seconds: the default) or 0 (never)');
}

/** Calls fn every ms without keeping the process alive for it; returns what stops it. */
function every(fn, ms) {
  const timer = setInterval(fn, ms);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Starts the simulated Horizon. Resolves { url, port, ledger, close() }.
 * port 0 picks a free port (tests); host stays on loopback.
 * idleCloseMs: an empty ledger closes this often (0, the default, never: a library user such as a
 * unit test closes ledgers only with its own transactions). now and schedule are the clock and the
 * interval, for tests. demoUsdc: the walkthrough's USDC grant (see SimLedger).
 */
export async function startSimHorizon({
  port = 0,
  host = '127.0.0.1',
  stateFile = DEFAULT_STATE_FILE,
  networkPassphrase = Networks.TESTNET,
  submissionDelayMs = 0,
  idleCloseMs = 0,
  now = () => Date.now(),
  schedule = every,
  demoUsdc = false,
} = {}) {
  if (networkPassphrase === Networks.PUBLIC) throw new Error('The simulated Horizon never uses the public network passphrase');
  if (!Number.isSafeInteger(submissionDelayMs) || submissionDelayMs < 0 || submissionDelayMs > 30_000)
    throw new Error('SIM_SUBMISSION_DELAY_MS must be an integer from 0 to 30000');
  if (!Number.isSafeInteger(idleCloseMs) || idleCloseMs < 0 || idleCloseMs > MAX_IDLE_CLOSE_MS)
    throw new Error('The idle close interval must be an integer from 0 (no idle closes) to ' + MAX_IDLE_CLOSE_MS + ' milliseconds');
  const state = loadState(stateFile, networkPassphrase);
  const idleFile = idleFileFor(stateFile);
  const ledgerId = ledgerIdOf(state);
  const recordedAtStart = state.ledgers[state.ledgers.length - 1].sequence;
  const ledger = new SimLedger(state, (saved) => saveState(stateFile, saved), {
    now,
    idle: loadIdle(idleFile, ledgerId),
    persistIdle: (idle) => saveIdle(idleFile, ledgerId, idle),
    reserve: idleCloseMs > 0 ? IDLE_RESERVE : 0,
    demoUsdc,
  });
  if (ledger.idleFileLost) {
    console.error('[sim-horizon] the idle file beside the ledger file is missing: continuing at ledger ' + ledger.latest.sequence +
      ', which no served ledger number exceeds (the ledger file ends at ' + recordedAtStart + '; the ledgers between count as empty)');
  }
  if (state.usdc.issuer !== SIM_USDC_ISSUER) {
    console.error('[sim-horizon] this ledger file is from before the fixed USDC issuer and keeps its own (' + state.usdc.issuer +
      '); a new ledger (npm run rig:reset -- --yes) has the fixed one');
  }
  ledger.begin();
  const { route, record, dispose } = createSimRouter(ledger, submissionDelayMs, { idleCloseMs, schedule });

  const server = createServer((req, res) => {
    setCors(req, res);
    const url = new URL(req.url ?? '/', 'http://' + host);
    record(req.method, url.pathname.split('/').filter(Boolean), req.headers);
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end();
      return;
    }
    route(req, res, url).catch((error) => {
      if (res.headersSent || req.socket.destroyed) return;
      send(res, error.status === 413 ? badRequest('body', 'request too large') : badRequest('request', 'could not be processed'));
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', (error) => {
      dispose();
      reject(error);
    });
    server.listen(port, host, resolve);
  });
  const actualPort = server.address().port;
  return {
    url: 'http://' + host + ':' + actualPort,
    port: actualPort,
    ledger,
    close: () =>
      new Promise((resolve) => {
        dispose();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/**
 * The simulator's request handler over one ledger: { route(req, res, url), record(method, parts, headers), dispose() }. startSimHorizon
 * puts it behind an HTTP server; lib/conversion-fixture.mjs calls it in memory, so tests without a port
 * run the same code. idleCloseMs and schedule: the idle closes, as in startSimHorizon (dispose stops them).
 */
export function createSimRouter(ledger, submissionDelayMs = 0, { idleCloseMs = 0, schedule = every } = {}) {
  const networkPassphrase = ledger.state.networkPassphrase;
  // Every GET /paths/... asked for, by kind: kept in the ledger's state, so a restart does not lose the count.
  const counts = ledger.state.pathRequests;
  const faults = createFaults();
  const startedAt = new Date().toISOString();

  function health() {
    const latest = ledger.latest;
    return {
      ok: true,
      role: 'sim-horizon',
      startedAt,
      lastTickAt: latest.sequence > 1 ? new Date(latest.closedAt).toISOString() : null,
      networkPassphrase,
      // The newest ledger that holds a transaction: like the two counts below it moves only when a
      // transaction lands, never with an empty close. latestLedger is the newest ledger of all.
      ledger: ledger.recorded.sequence,
      latestLedger: latest.sequence,
      idleCloseMs,
      accounts: Object.keys(ledger.state.accounts).length,
      transactions: Object.keys(ledger.state.transactions).length,
      usdcIssuer: ledger.state.usdc.issuer,
      ...(ledger.grantsDemoUsdc ? { simulatedFriendbotUsdc: DEMO_USDC_GRANT } : {}),
      ...(submissionDelayMs ? { submissionDelayMs } : {}),
      faults: faults.snapshot(),
    };
  }

  /** "native" or "CODE:ISSUER", comma-separated; null when any entry is not an asset. */
  function parseAssets(list) {
    try {
      return list.split(',').map((item) => (item === 'native' ? Asset.native() : new Asset(...item.split(':'))));
    } catch {
      return null;
    }
  }

  /** GET /paths/strict-send: what sending an amount of XLM delivers in each destination asset. */
  function strictSendPaths(base, url) {
    const params = url.searchParams;
    const amount = params.get('source_amount') ?? '';
    if (!AMOUNT_PATTERN.test(amount) || toStroops(amount) === 0n) return badRequest('source_amount', 'must be a positive amount with at most 7 decimals');
    const assetList = params.get('destination_assets');
    const accountId = params.get('destination_account');
    if (Boolean(assetList) === Boolean(accountId)) {
      return badRequest('destination_assets', 'exactly one of destination_assets or destination_account is required');
    }
    let destinations;
    if (assetList) {
      destinations = parseAssets(assetList);
      if (!destinations) return badRequest('destination_assets', 'each entry must be native or CODE:ISSUER');
    } else {
      const account = ledger.account(accountId);
      if (!account) return notFound();
      destinations = [Asset.native(), ...Object.keys(account.trustlines ?? {}).map((key) => new Asset(...key.split(':')))];
    }
    const send = toStroops(amount);
    // The sim's market only buys from XLM; other source assets have no path.
    const records = params.get('source_asset_type') !== 'native' ? [] : destinations.flatMap((asset) => {
      const delivered = ledger.convert(send, asset);
      if (delivered === null) return [];
      return [{
        source_asset_type: 'native',
        source_amount: formatStroops(send),
        ...assetFields(asset, 'destination_'),
        destination_amount: formatStroops(delivered),
        path: [],
      }];
    });
    return { status: 200, body: collection(base + url.pathname + url.search, records) };
  }

  /**
   * GET /paths/strict-receive: what receiving an amount of the destination asset costs in each source
   * asset (source_assets, or the assets source_account holds), as the SDK's strictReceivePaths asks.
   */
  function strictReceivePaths(base, url) {
    const params = url.searchParams;
    const amount = params.get('destination_amount');
    if (!validPositive(amount)) return badRequest('destination_amount', 'must be a positive amount with at most 7 decimals');
    if (params.has('source_account') === params.has('source_assets')) {
      return badRequest('source_assets', 'exactly one of source_assets or source_account is required');
    }
    let sources;
    if (params.has('source_account')) {
      const account = ledger.account(params.get('source_account'));
      if (!account) return notFound();
      sources = [Asset.native(), ...Object.keys(account.trustlines ?? {}).map((key) => new Asset(...key.split(':')))];
    } else {
      const list = params.get('source_assets');
      sources = parseAssets(list);
      if (!sources || sources.map((asset) => (asset.isNative() ? 'native' : assetKey(asset))).join(',') !== list) {
        return badRequest('source_assets', 'each entry must be native or CODE:ISSUER');
      }
    }
    const type = params.get('destination_asset_type');
    let destination;
    try {
      destination = type === 'native' ? Asset.native() : new Asset(params.get('destination_asset_code'), params.get('destination_asset_issuer'));
      if (type !== destination.getAssetType() || (type === 'native' && (params.has('destination_asset_issuer') || params.has('destination_asset_code')))) {
        return badRequest('destination_asset_type', 'does not match the asset code and issuer given');
      }
    } catch {
      return badRequest('destination_asset_type', 'is not an asset');
    }
    const receive = toStroops(amount);
    const records = sources.flatMap((asset) => {
      const cost = ledger.cost(asset, destination, receive);
      if (cost === null) return [];
      const route = (source, path) => ({
        simulated: true,
        ...assetFields(asset, 'source_'),
        source_amount: formatStroops(source),
        ...assetFields(destination, 'destination_'),
        destination_amount: formatStroops(receive),
        path,
      });
      // Horizon keeps its five cheapest routes for each asset: with five cheaper detours the direct one is not listed.
      if (ledger.state.usdc.detours && destination.isNative()) {
        return Array.from({ length: 5 }, (_, n) => route((cost * BigInt(80 + n)) / 1000n + 1n, [{ asset_type: 'credit_alphanum4', asset_code: 'DTR' + (n + 1), asset_issuer: ledger.state.usdc.issuer }]));
      }
      return [route(cost, [])];
    });
    return { status: 200, body: { simulated: true, ...collection(base + url.pathname + url.search, records) } };
  }

  /**
   * GET /liquidity_pools?reserves=native,USDC:<the sim's issuer>: the pool of the two, with detours on and a market to stand for;
   * else none, because the sim's market is a maker and no pool. Its reserves are in the market's own rate, so with a pool's fee
   * its price lies 0.3 percent above what the conversion then costs: the ledger does as well or better than the pool.
   */
  function liquidityPools(base, url) {
    const { usdc } = ledger.state;
    const asked = url.searchParams.get('reserves');
    if (!asked || [...url.searchParams.keys()].length !== 1) return badRequest('reserves', 'the simulator answers for one pair of reserves and nothing else');
    const held = 1_000_000n * STROOPS_PER_XLM;
    const there = usdc.detours && asked === 'native,' + ledger.usdcKey() && ledger.cost(new Asset(usdc.code, usdc.issuer), Asset.native(), STROOPS_PER_XLM) !== null;
    const ratio = usdc.strictReceiveRate ? [toStroops(usdc.strictReceiveRate.usdc), toStroops(usdc.strictReceiveRate.xlm)] : [BigInt(usdc.usdcPerXlm), STROOPS_PER_XLM];
    const records = !there ? [] : [{
      simulated: true, id: '5'.repeat(64), paging_token: '5'.repeat(64), fee_bp: 30, type: 'constant_product', total_trustlines: '1', total_shares: formatStroops(held),
      reserves: [{ asset: 'native', amount: formatStroops(held) }, { asset: ledger.usdcKey(), amount: formatStroops((held * ratio[0]) / ratio[1]) }],
    }];
    return { status: 200, body: { simulated: true, ...collection(base + url.pathname + url.search, records) } };
  }

  /** The sim's control endpoints for assets and the market (answer even while "offline"). */
  async function simAssetsOrMarket(req, parts) {
    if (parts[1] === 'assets' && req.method === 'GET') {
      const { code, issuer } = ledger.state.usdc;
      return { status: 200, body: { simulated: true, usdc: { code, issuer, asset: code + ':' + issuer }, market: ledger.market() } };
    }
    if (parts[1] === 'market' && req.method === 'POST') {
      let body;
      try {
        body = JSON.parse((await readBody(req)) || '{}');
      } catch {
        return badRequest('body', 'must be JSON');
      }
      const problem = ledger.setMarket(body);
      if (problem) return badRequest(problem.field, problem.reason);
    }
    return parts[1] === 'market' ? { status: 200, body: { market: ledger.market() } } : notFound();
  }

  // A held transaction: accepted, not yet in a ledger.
  let held = null;

  /** The next ledger closes: a held transaction goes in first. Returns whether one went into a ledger. */
  function releaseHeld() {
    if (!held) return false;
    const { envelopeXdr, timer } = held;
    clearTimeout(timer);
    held = null;
    // It was counted as a submission when it arrived; going in is not another one.
    return ledger.include(ledger.decode(envelopeXdr)).kind === 'included';
  }

  function hold(tx, envelopeXdr) {
    const code = ledger.rejectionCode(tx);
    if (code) return submissionReply(null, { kind: 'rejected', tx, code }, envelopeXdr);
    const timer = setTimeout(releaseHeld, HOLD_MS);
    timer.unref();
    held = { envelopeXdr, source: tx.source, sequence: tx.sequence, timer };
    return submissionTimeout();
  }

  /** One interval has passed: an empty ledger closes, unless a held transaction is waiting for the next one. */
  let idleProblem = null;
  function idleClose() {
    if (held) return;
    try {
      ledger.closeIdle();
      idleProblem = null;
    } catch (error) {
      // Not saved, so not closed: the ledger stays where it was. Said once, not at every interval.
      const problem = error.code ?? error.message;
      if (problem !== idleProblem) console.error('[sim-horizon] an empty ledger could not close: ' + problem);
      idleProblem = problem;
    }
  }
  const stopIdleCloses = idleCloseMs > 0 ? schedule(idleClose, idleCloseMs) : () => {};

  async function submitTransaction(req, res, base) {
    const envelopeXdr = envelopeFrom(req, await readBody(req));
    if (!envelopeXdr) return send(res, badRequest('tx', 'Missing the signed transaction envelope'));
    const decoded = ledger.decode(envelopeXdr);
    if (decoded) ledger.countSubmission(decoded);
    if (held && decoded?.source === held.source && decoded?.sequence === held.sequence) {
      return send(res, submissionTimeout({ result: 'TRY_AGAIN_LATER' }));
    }
    releaseHeld();
    const fault = faults.take();
    if (fault === 'rate-limit')
      return send(res, { status: 429, body: { title: 'Too Many Requests' }, headers: { 'Retry-After': '5' } });
    // Delay ledger application itself. A disconnected caller cannot cancel a submitted transfer.
    if (submissionDelayMs) await new Promise((resolve) => setTimeout(resolve, submissionDelayMs));
    if (fault === 'hold' && decoded && !(decoded instanceof FeeBumpTransaction)) return send(res, hold(decoded, envelopeXdr));
    if (fault === 'drop-before-apply') return req.socket.destroy();
    if (fault === 'tx_bad_seq') {
      const tx = ledger.decode(envelopeXdr);
      return send(res, submissionReply(base, tx ? { kind: 'rejected', tx, code: 'tx_bad_seq' } : { kind: 'malformed' }, envelopeXdr));
    }
    const outcome = ledger.include(decoded);
    if (fault === 'apply-then-drop') return req.socket.destroy();
    return send(res, submissionReply(base, outcome, envelopeXdr));
  }

  /** GET /accounts/:id/transactions with order, limit, cursor and include_failed, as Horizon pages it. */
  function accountTransactions(base, url, id) {
    if (!ledger.account(id)) return notFound();
    const params = url.searchParams;
    const limit = Math.min(Math.max(Number(params.get('limit')) || 10, 1), HISTORY_MAX_LIMIT);
    const descending = params.get('order') === 'desc';
    const includeFailed = params.get('include_failed') === 'true';
    const cursor = params.get('cursor');
    const involves = (record) =>
      record.sourceAccount === id || record.operations.some((op) => op.to === id || op.account === id || op.source === id);
    const records = Object.values(ledger.state.transactions)
      .filter((record) => involves(record) && (includeFailed || record.successful))
      .sort((a, b) => (descending ? b.ledger - a.ledger : a.ledger - b.ledger))
      .filter((record) => {
        if (cursor === null) return true;
        const token = BigInt(pagingToken(record.ledger));
        return descending ? token < BigInt(cursor) : token > BigInt(cursor);
      })
      .slice(0, limit)
      .map((record) => transactionJson(base, record));
    return { status: 200, body: collection(base + url.pathname + url.search, records) };
  }

  function root(base) {
    const latest = ledger.latest;
    return {
      _links: { self: { href: base + '/' } },
      horizon_version: 'novagift-sim-1',
      core_version: 'novagift-sim-1',
      ingest_latest_ledger: latest.sequence,
      history_latest_ledger: latest.sequence,
      history_latest_ledger_closed_at: latest.closedAt,
      history_elder_ledger: 1,
      core_latest_ledger: latest.sequence,
      network_passphrase: networkPassphrase,
      current_protocol_version: PROTOCOL_VERSION,
      supported_protocol_version: PROTOCOL_VERSION,
      core_supported_protocol_version: PROTOCOL_VERSION,
    };
  }

  /** Read-only Horizon resources. */
  function get(base, url, parts) {
    if (parts.length === 0) return { status: 200, body: root(base) };
    if (parts[0] === 'friendbot' && parts.length === 1) {
      const address = url.searchParams.get('addr') ?? '';
      if (!StrKey.isValidEd25519PublicKey(address)) return badRequest('addr', 'addr must be a G... account address');
      releaseHeld();
      return submissionReply(base, ledger.friendbot(address), '');
    }
    if (parts[0] === 'accounts' && parts.length === 2) {
      // Latest-Ledger names the ledger this answer reflects, as Horizon sends it on account resources.
      const headers = { 'Latest-Ledger': String(ledger.latest.sequence) };
      const account = ledger.account(parts[1]);
      return account ? { status: 200, body: accountJson(base, parts[1], account), headers } : { ...notFound(), headers };
    }
    if (parts[0] === 'accounts' && parts.length === 3 && parts[2] === 'transactions') {
      return accountTransactions(base, url, parts[1]);
    }
    if (parts[0] === 'transactions' && (parts.length === 2 || (parts.length === 3 && parts[2] === 'operations'))) {
      const record = ledger.transaction(parts[1].toLowerCase());
      if (!record) return notFound();
      if (parts.length === 2) return { status: 200, body: transactionJson(base, record) };
      const ops = record.operations.map((op, i) => operationJson(base, record, op, i));
      return { status: 200, body: collection(base + url.pathname, ops) };
    }
    if (url.pathname === '/fee_stats') return { status: 200, body: feeStatsJson(ledger.latest) };
    if (parts[0] === 'paths' && parts[1] === 'strict-send' && parts.length === 2) return strictSendPaths(base, url);
    if (parts[0] === 'paths' && parts[1] === 'strict-receive' && parts.length === 2) return strictReceivePaths(base, url);
    if (parts[0] === 'liquidity_pools' && parts.length === 1) return liquidityPools(base, url);
    if (parts[0] === 'ledgers' && parts.length === 1) {
      const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 10, 1), 200);
      const records = ledger.ledgerPage(url.searchParams.get('order') === 'desc', limit).map((l) => ledgerJson(base, l));
      return { status: 200, body: collection(base + url.pathname + url.search, records) };
    }
    if (parts[0] === 'ledgers' && parts.length === 2) {
      const found = ledger.ledgerAt(Number(parts[1]));
      return found ? { status: 200, body: ledgerJson(base, found) } : notFound();
    }
    return notFound();
  }

  /** The other /__sim controls: the counters, a trustline's authorization, an account's signers, the walkthrough's grant and the tick (see the file's header). */
  async function simControl(req, base, parts) {
    const name = parts.length === 2 ? parts[1] : null;
    if (name === 'submissions' && req.method === 'GET') return { status: 200, body: { simulated: true, counts: ledger.state.submissions } };
    if (name === 'path-requests' && req.method === 'GET') return { status: 200, body: { simulated: true, counts } };
    if (req.method !== 'POST' || !['tick', 'trustline', 'signers', 'demo-usdc', 'path-requests'].includes(name)) return notFound();
    let input;
    try {
      input = JSON.parse((await readBody(req)) || '{}');
    } catch {
      return badRequest('body', 'must be JSON');
    }
    if (name === 'tick') {
      // The next ledger closes now. A held transaction goes into it; without one, or when the ledger
      // refuses the held one after all, it is an empty ledger. Either way exactly one ledger closes.
      const released = releaseHeld();
      if (!released) ledger.closeIdle();
      return { status: 200, body: { simulated: true, released, ledger: ledgerJson(base, ledger.latest) } };
    }
    if (name === 'trustline') {
      const line = ledger.account(input?.account)?.trustlines?.[ledger.usdcKey()];
      if (!line || typeof input.frozen !== 'boolean') return badRequest('trustline', 'needs an account that holds the simulated USDC, and frozen: true or false');
      if (input.frozen) line.frozen = true;
      else delete line.frozen;
      ledger.persist(ledger.state);
      return { status: 200, body: { simulated: true, frozen: input.frozen } };
    }
    if (name === 'signers') {
      const account = ledger.account(input?.account);
      const { signers, thresholds = {} } = input ?? {};
      const listed = signers === undefined || (Array.isArray(signers) && signers.every((s) => StrKey.isValidEd25519PublicKey(s?.key) && isWeight(s.weight)));
      if (!account || !listed || !Object.entries(thresholds ?? {}).every(([kind, value]) => kind in NO_THRESHOLDS && isWeight(value))) {
        return badRequest('signers', 'needs an existing account, signers as [{ key, weight }] and thresholds by Horizon\'s names, each from 0 to 255');
      }
      delete account.signers;
      delete account.thresholds;
      if (signers) Object.assign(account, { signers: signers.map(({ key, weight }) => ({ key, weight })), thresholds: { ...thresholds } });
      ledger.persist(ledger.state);
      return { status: 200, body: { simulated: true, signers: signers?.length ?? 1 } };
    }
    if (name === 'demo-usdc') {
      // The copy's own settings decide whether there is a grant at all: this can only stop it, and take it up again.
      if (!ledger.demoFunder || typeof input?.on !== 'boolean') return badRequest('demo-usdc', 'needs a copy started with the walkthrough\'s USDC grant, and on: true or false');
      ledger.grantsDemoUsdc = input.on;
      return { status: 200, body: { simulated: true, on: input.on } };
    }
    if (input?.reset !== true) return badRequest('reset', 'must be true');
    ledger.state.pathReset = (ledger.state.pathReset ?? 0) + 1;
    counts['strict-send'] = 0;
    counts['strict-receive'] = 0;
    ledger.persist(ledger.state);
    return { status: 200, body: { simulated: true, counts } };
  }

  const requests = requestCounter();

  async function route(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean);
    const base = 'http://' + req.headers.host;
    if (url.pathname === '/__sim/requests') {
      if (req.method === 'POST') {
        const body = JSON.parse((await readBody(req)) || '{}');
        if (body?.reset !== true) return send(res, badRequest('reset', 'expected true'));
        requests.reset();
      } else if (req.method !== 'GET') return send(res, notFound());
      return send(res, { status: 200, body: requests.snapshot() });
    }
    if (req.method === 'GET' && url.pathname === '/health') return send(res, { status: 200, body: health() });
    if (parts[0] === '__sim' && parts[1] === 'faults' && parts.length === 2) {
      if (req.method === 'POST') {
        const { fault, times } = JSON.parse((await readBody(req)) || '{}');
        if (!faults.set(fault, times ?? 1)) return send(res, badRequest('fault', 'unknown fault or times'));
      }
      return send(res, { status: 200, body: { faults: faults.snapshot() } });
    }
    if (parts[0] === '__sim' && ['assets', 'market'].includes(parts[1]) && parts.length === 2) {
      return send(res, await simAssetsOrMarket(req, parts));
    }
    if (parts[0] === '__sim') return send(res, await simControl(req, base, parts));
    if (req.method === 'GET' && parts[0] === 'paths' && parts.length === 2 && Object.hasOwn(counts, parts[1])) {
      // Counted when it is asked for, whatever the answer: a refused or unanswered request was still made.
      counts[parts[1]] += 1;
      ledger.persist(ledger.state);
    }
    if (faults.offline) return req.socket.destroy();
    if (req.method === 'POST' && url.pathname === '/transactions') return submitTransaction(req, res, base);
    return send(res, req.method === 'GET' ? get(base, url, parts) : notFound());
  }

  return {
    route,
    /** Counts one request that reached the server, preflights included (GET /__sim/requests). */
    record: requests.record,
    dispose() {
      stopIdleCloses();
      if (held) clearTimeout(held.timer);
    },
  };
}

// ---------------------------------------------------------------- CLI

/**
 * The USDC grant of npm run demo and the walkthrough (SimLedger's demoUsdc): only in a simulated copy whose own settings
 * switch Studio's USDC funding on and ask for it with SIM_DEMO_USDC=1 (the rig writes all three).
 */
export function demoUsdcFromEnv(env = process.env) {
  return env.RIG_MODE === 'sim' && env.STUDIO_USDC_FUNDING === 'true' && env.SIM_DEMO_USDC === '1';
}

async function main() {
  const idleCloseMs = idleCloseMsFromEnv(process.env);
  const sim = await startSimHorizon({
    port: Number(process.env.SIM_HORIZON_PORT || 24080),
    stateFile: process.env.SIM_LEDGER_FILE || DEFAULT_STATE_FILE,
    submissionDelayMs: Number(process.env.SIM_SUBMISSION_DELAY_MS || 0),
    networkPassphrase: process.env.NETWORK_PASSPHRASE || Networks.TESTNET,
    idleCloseMs,
    demoUsdc: demoUsdcFromEnv(process.env),
  });
  const idle = idleCloseMs ? 'an empty ledger closes every ' + idleCloseMs / 1000 + ' s' : 'no idle closes: RIG_SIM_IDLE_CLOSES=0';
  console.log('[sim-horizon] listening on ' + sim.url + ' (ledger ' + sim.ledger.latest.sequence + '; ' + idle + ')');
  const stop = async (signal) => {
    console.log('[sim-horizon] ' + signal + ' received, stopping');
    await sim.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('[sim-horizon] failed to start: ' + error.message);
    process.exit(1);
  });
}
