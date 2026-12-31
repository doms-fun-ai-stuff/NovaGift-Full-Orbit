import { isDeepStrictEqual } from 'node:util';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { Socket } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { Asset, Networks, Operation, StrKey, TransactionBuilder, Keypair, xdr } from '@stellar/stellar-sdk';
import { horizon, LIVE_HOST_FUNDING_REFUSED, liveHostFundingAllowed } from './fixture.mjs';

const { Horizon, Account } = createRequire(new URL('../../server/src/jobs/outbox.ts', import.meta.url))(
  '@stellar/stellar-sdk',
);
const originalFetch = globalThis.fetch;
const friendbot = 'https://friendbot.stellar.org';
const HEX64 = /^[0-9a-f]{64}$/;

export function stroops(v) {
  assert.match(v, /^\d+(\.\d{1,7})?$/);
  const [w, f = ''] = v.split('.');
  return BigInt(w) * 10000000n + BigInt(f.padEnd(7, '0'));
}
const xlm = (n) => (n / 10000000n).toString() + '.' + (n % 10000000n).toString().padStart(7, '0');
const memoOf = (tx) =>
  tx.memo.type === 'text' ? Buffer.from(tx.memo.value).toString('utf8') : tx.memo.type === 'none' ? null : '?';

// Verify the entire intent, including signature, before the worker can submit anything.
// A USDC payout is a strict-send path payment of exactly the gift's XLM whose
// destMin is exactly the minimum the guest was promised (minReceive, in stroops).
// A conversion of host funding from USDC (kind pathPaymentStrictReceive, approval 1) is a strict-receive path
// payment from an account to itself: the pinned issuer's USDC into exactly xlmAmount of XLM, for at most sendMax
// (USDC, in stroops), by the direct route only (an empty path), with no memo and no minimum of the other kind.
export function checkIntent(tx, from, to, xlmAmount, kind, memo = null, minReceive = null, sendMax = null) {
  assert.equal(tx.networkPassphrase, Networks.TESTNET);
  assert.equal(tx.source, from);
  assert.equal(tx.operations.length, 1);
  assert.equal(memoOf(tx), memo);
  assert.ok(BigInt(tx.fee) > 0n && BigInt(tx.fee) <= 10000n);
  assert.ok(Number(tx.timeBounds.maxTime) > 0);
  const op = tx.operations[0];
  assert.equal(op.source ?? from, from);
  assert.equal(op.type, kind);
  assert.equal(op.destination, to);
  if (kind === 'pathPaymentStrictReceive') {
    assert.equal(to, from);
    assert.equal(memo, null);
    assert.equal(minReceive, null);
    assert.ok(!op.sendAsset.isNative());
    assert.equal(op.sendAsset.code, 'USDC');
    assert.equal(op.sendAsset.issuer, process.env.USDC_ISSUER);
    assert.ok(op.destAsset.isNative());
    assert.equal(stroops(op.destAmount), stroops(xlmAmount));
    assert.match(String(sendMax), /^[1-9]\d{0,18}$/);
    assert.equal(stroops(op.sendMax), BigInt(sendMax));
    assert.equal(op.path.length, 0);
    return;
  }
  if (kind === 'pathPaymentStrictSend') {
    assert.ok(op.sendAsset.isNative());
    assert.equal(op.destAsset.code, 'USDC');
    assert.equal(op.destAsset.issuer, process.env.USDC_ISSUER);
    assert.equal(stroops(op.sendAmount), stroops(xlmAmount));
    assert.equal(stroops(op.destMin), BigInt(minReceive));
    // An account's exchange with itself (the organizer's setup purchase) goes by the direct route or not at all.
    if (to === from) assert.equal(op.path.length, 0);
    return;
  }
  if (kind === 'payment') assert.ok(op.asset.isNative());
  assert.equal(stroops(op.amount ?? op.startingBalance), stroops(xlmAmount));
}

/**
 * Which of a run's accounts are asked of Friendbot (on Testnet) or funded by the simulated ledger, by role. A live
 * run of host funding has its three (organizer, operator, guest) and no other; every other live run has the gift
 * trial's four; a simulated run has a fifth that only simulated steps use.
 */
export function fundedRoles(live, hostFundingRun) {
  if (live && hostFundingRun) return ['owner', 'operator', 'scanner'];
  return ['owner', 'operator', 'scanner', 'usdcGuest', ...(live ? [] : ['fickleGuest'])];
}

/**
 * Whether the server's price question for approval 1 (a strict-receive path request) is among the reads this run
 * expects. Simulated: only on a ledger made for host funding (sealed, or with a pinned issuer). On Testnet: only in
 * the host funding scenario's own run AND only when it holds the key of an approved procedure. Otherwise: no.
 */
export function conversionPriceQuestionExpected({ live, hostFundingRun, keyed, sealed, pinnedIssuer }) {
  return live ? hostFundingRun === true && keyed === true : sealed === true || pinnedIssuer === true;
}

/**
 * The terms of a quote that never change once it is given: what is converted, into how much, at what estimate and
 * maximum, with what allowance and fees, from when until when, and which attempt it is. What became of the quote
 * (its state, a hash, what was charged) is not among them: that may rightly move.
 */
export const QUOTE_TERMS = Object.freeze([
  'id',
  'simulated',
  'sourceAsset',
  'destAtomic',
  'estimatedSourceAtomic',
  'sendMaxAtomic',
  'toleranceBps',
  'networkFeeAtomic',
  'depositNetworkFeeAtomic',
  'quotedAt',
  'expiresAt',
]);

/** The names of the quote's terms that differ between the quote as first given and as given again ([]: none). */
export function changedQuoteTerms(original, again) {
  const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!record(original) || !record(again)) return ['attempt'];
  return QUOTE_TERMS.filter((name) => !(name in original) || !(name in again) || !isDeepStrictEqual(original[name], again[name]));
}

/**
 * What an answer to a quote's own key, asked again, carries that could be signed or that the first answer did not
 * carry ([]: nothing). A quote offers nothing to sign: no transaction, no address to send one to, no network name;
 * and the answer has no field, at its top or in its attempt, that the first answer did not have.
 */
export function signableIn(firstBody, againBody) {
  const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!record(firstBody) || !record(againBody)) return ['not an answer'];
  const never = ['xdr', 'horizonUrl', 'networkPassphrase', 'envelope', 'transaction'];
  const found = [];
  for (const [where, first, again] of [
    ['', firstBody, againBody],
    ['attempt.', record(firstBody.attempt) ? firstBody.attempt : {}, record(againBody.attempt) ? againBody.attempt : {}],
  ])
    for (const name of Object.keys(again)) if (never.includes(name) || !(name in first)) found.push(where + name);
  return found;
}

/**
 * The price question of approval 1 as it may be asked on Testnet: a read (GET, or no method named), and for exactly
 * the amount this run converts, written as Horizon amounts are. A run that named no such amount may ask no price.
 */
export function livePriceQuestion(method, destinationAmount, dueAtomic) {
  if (String(method ?? 'GET').toUpperCase() !== 'GET') return false;
  if (typeof dueAtomic !== 'bigint' || dueAtomic <= 0n) return false;
  if (typeof destinationAmount !== 'string' || !/^\d+(\.\d{1,7})?$/.test(destinationAmount)) return false;
  return stroops(destinationAmount) === dueAtomic;
}

/**
 * The ceiling on a conversion (approval 1 of host funding from USDC), held by the guard itself and not by whoever
 * announced the transaction: the most USDC, in stroops, that a strict-receive path payment may name as its maximum.
 * A run sets it once, when its network object is made; a conversion handed over in a run that set none, or one
 * above it, does not leave. Whatever maximum was announced and matched does not matter here.
 */
export function checkConversionCeiling(tx, ceilingAtomic) {
  assert.equal(tx.operations.length, 1);
  const op = tx.operations[0];
  assert.equal(op.type, 'pathPaymentStrictReceive');
  assert.equal(typeof ceilingAtomic, 'bigint', 'this run set no ceiling for a conversion');
  assert.ok(ceilingAtomic > 0n);
  assert.ok(stroops(op.sendMax) > 0n && stroops(op.sendMax) <= ceilingAtomic, 'a conversion above the ceiling of this run');
}

const OP_RESULTS = {
  payment: (code) => xdr.OperationResultTr.payment(xdr.PaymentResult[code]()),
  createAccount: (code) => xdr.OperationResultTr.createAccount(xdr.CreateAccountResult[code]()),
  pathPaymentStrictSend: (code) => xdr.OperationResultTr.pathPaymentStrictSend(xdr.PathPaymentStrictSendResult[code]()),
  pathPaymentStrictReceive: (code) => xdr.OperationResultTr.pathPaymentStrictReceive(xdr.PathPaymentStrictReceiveResult[code]()),
  changeTrust: (code) => xdr.OperationResultTr.changeTrust(xdr.ChangeTrustResult[code]()),
};
/** The result XDR the ledger records for a transaction whose one operation failed with this code. */
function failedResultXdr(op, fee, code) {
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString(String(fee)),
    result: xdr.TransactionResultResult.txFailed([xdr.OperationResult.opInner(OP_RESULTS[op.type](code))]),
    ext: new xdr.TransactionResultExt(0),
  }).toXDR('base64');
}

/**
 * The result XDR the ledger records for a strict-receive path payment that succeeded: no offers listed (the
 * simulated book has none to name), and the last payment, which says who received how much of which asset. That
 * is exactly the destination amount of the operation: a strict receive delivers it or fails.
 */
function receivedResultXdr(op, fee) {
  const success = xdr.PathPaymentStrictReceiveResult.pathPaymentStrictReceiveSuccess(
    new xdr.PathPaymentStrictReceiveResultSuccess({
      offers: [],
      last: new xdr.SimplePaymentResult({
        destination: Keypair.fromPublicKey(op.destination).xdrAccountId(),
        asset: op.destAsset.toXDRObject(),
        amount: xdr.Int64.fromString(stroops(op.destAmount).toString()),
      }),
    }),
  );
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString(String(fee)),
    result: xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(xdr.OperationResultTr.pathPaymentStrictReceive(success))]),
    ext: new xdr.TransactionResultExt(0),
  }).toXDR('base64');
}

const SENT_RESULTS = {
  payment: () => xdr.OperationResultTr.payment(xdr.PaymentResult.paymentSuccess()),
  createAccount: () => xdr.OperationResultTr.createAccount(xdr.CreateAccountResult.createAccountSuccess()),
  pathPaymentStrictSend: (op, delivered) =>
    xdr.OperationResultTr.pathPaymentStrictSend(
      xdr.PathPaymentStrictSendResult.pathPaymentStrictSendSuccess(
        new xdr.PathPaymentStrictSendResultSuccess({
          offers: [],
          last: new xdr.SimplePaymentResult({
            destination: Keypair.fromPublicKey(op.destination).xdrAccountId(),
            asset: op.destAsset.toXDRObject(),
            amount: xdr.Int64.fromString(delivered.toString()),
          }),
        }),
      ),
    ),
};

/** The result XDR of a payment that went through; that of a strict send also says how much arrived. */
function sentResultXdr(op, fee, delivered) {
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString(String(fee)),
    result: xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(SENT_RESULTS[op.type](op, delivered))]),
    ext: new xdr.TransactionResultExt(0),
  }).toXDR('base64');
}

async function get(url, allowMissing = false) {
  const res = await originalFetch(url, { redirect: 'error', signal: AbortSignal.timeout(35000) });
  if (allowMissing && res.status === 404) return null;
  if (!res.ok) throw Error('HTTP ' + res.status);
  return res.json();
}
// The same function under a name of its own: inside network() "get" is this one on Testnet and a refusal in simulation.
const liveGet = get;

/** Errors shaped like the SDK's axios errors, so the worker sees what real Horizon returns. */
function horizonError(status, transaction, operations) {
  const extras = transaction ? { result_codes: { transaction, ...(operations ? { operations } : {}) } } : {};
  return Object.assign(Error('Request failed with status code ' + status), {
    simulated: true,
    response: { status, data: { status, extras } },
  });
}
const timeout = (message) => Object.assign(Error(message), { simulated: true, response: { status: 504, data: {} } });
// What Horizon answers when Core already holds a transaction with this sequence number.
const tryAgainLater = () =>
  Object.assign(Error('qa_try_again_later'), {
    simulated: true,
    response: { status: 504, data: { status: 504, title: 'Timeout', extras: { error: 'TRY_AGAIN_LATER' } } },
  });
const FEE_P90 = '200'; // what the fake fee_stats reports, so a payout's fee proves it came from there

/**
 * How far behind this machine's clock the simulated network's clock starts, in seconds.
 *
 * The network's clock is what the harness's ledger closes its ledgers by and what the deposit
 * reservation's routes are given as the server's clock: the two agree, as a server and its network do. It
 * runs on with this machine's clock, and the harness lets time pass on it without waiting (wait): the
 * reservation's 15-second pace of looks at the ledger and its 120-second time limits add up to several
 * minutes in one run (462 seconds in the whole run as it stands). Everything else in the app stamps its
 * transactions by this machine's clock (a payout is valid for 180 seconds, a payment from a wallet outside
 * the app for 120), so the network's clock must not run ahead of this machine's by anything like that. It
 * therefore starts behind by about as much as a run lets pass, and stays inside the ten minutes by which
 * the app's own history reads allow a ledger's clock and the server's to disagree.
 */
export const NETWORK_LAG_SECONDS = 450;
// Past this the worker's payouts would soon be too late on the simulated ledger: the run stops with a plain reason instead.
const MOST_AHEAD_SECONDS = 120;

/** The simulated network's clock: this machine's, less the lag, plus the time the harness has let pass. */
function networkClock() {
  let passedMs = 0;
  return {
    now: () => Date.now() - NETWORK_LAG_SECONDS * 1000 + passedMs,
    /** Time passes at once. It never runs backwards. */
    advance(seconds) {
      if (!Number.isFinite(seconds) || seconds < 0) throw Error('Time on the network only moves forward');
      const passed = passedMs + Math.ceil(seconds * 1000);
      if (passed > (NETWORK_LAG_SECONDS + MOST_AHEAD_SECONDS) * 1000) {
        throw Error('The network clock would be more than ' + MOST_AHEAD_SECONDS + ' seconds ahead of this machine: let less time pass, or raise NETWORK_LAG_SECONDS');
      }
      passedMs = passed;
    },
  };
}

/**
 * An in-memory Stellar ledger that enforces sequence numbers, time bounds and
 * balances, keeps Horizon-shaped transaction records and serves the reads the
 * app makes over fetch: accounts (with the ledger they reflect), an account's
 * transactions newest or oldest first from a cursor, transactions by hash,
 * ledgers by number, the newest and the oldest ledger, the root answer and fee
 * stats.
 *
 * It has no timers: a ledger closes when a transaction is applied, or when the
 * harness says so (closeNext, pinCloseTime). Each transaction closes its own
 * ledger, at the time the network's clock shows (see NETWORK_LAG_SECONDS), and a
 * close time is never earlier than the one before. Paging tokens
 * are Horizon's: a ledger's is its number shifted left by 32 bits, and its one
 * transaction's follows it. This Horizon holds its network's whole history, as
 * the rig's simulator does (history_elder_ledger 1): the ledgers before its
 * first one are empty and nothing asks for them.
 */
function simLedger(clock, { usdcIssuer: pinnedIssuer = null } = {}) {
  const accounts = new Map(); // id -> { balance, seq }
  const txs = new Map(); // hash -> Horizon transaction record
  const applied = []; // { record, participants } in ledger order
  const closeTimes = new Map(); // ledger -> unix seconds
  const firstLedger = 6000000;
  let ledger = firstLedger;
  let held = null; // { signed, consume }: accepted by the network, applied at the next ledger close
  let staleReads = 0;
  let lagFrom = null; // a ledger number: hash and history reads come from a Horizon that has not taken in that ledger or any after it
  const trustlines = new Map(); // account -> { balance, limit, authorized } for the sim USDC issuer
  // A sim-only issuer that holds nothing anywhere real; or the issuer the caller pins, of which this ledger knows the
  // public key and nothing else (host funding from USDC: the server's Testnet path accepts Circle's Testnet USDC only).
  const usdcIssuer = pinnedIssuer ?? Keypair.random().publicKey();
  // USDC per XLM, the USDC the book can deliver for XLM, and the XLM it can deliver for USDC (a strict receive).
  let market = { rate: '2.2', depth: stroops('1000000'), xlmDepth: stroops('1000000') };
  const operations = new Map(); // hash -> Horizon-shaped operation records
  const networkSeconds = () => Math.floor(clock.now() / 1000);
  closeTimes.set(ledger, networkSeconds());
  const lastClose = () => closeTimes.get(ledger);
  const nextCloseTime = () => Math.max(networkSeconds(), lastClose());
  /** A ledger's own paging token, and that of the one transaction in it (Horizon: ledger, then the place in it). */
  const ledgerToken = (l) => String(BigInt(l) << 32n);
  const pagingToken = (l) => String((BigInt(l) << 32n) | (1n << 12n));
  const ledgerOf = (n) => ({
    id: String(n),
    paging_token: ledgerToken(n),
    sequence: n,
    closed_at: new Date(closeTimes.get(n) * 1000).toISOString(),
  });

  function closeLedger(at = nextCloseTime()) {
    ledger += 1;
    closeTimes.set(ledger, at);
  }

  function record(fields, participants) {
    const rec = {
      id: fields.hash,
      paging_token: pagingToken(ledger),
      ledger,
      created_at: new Date(lastClose() * 1000).toISOString(),
      fee_account: fields.source_account,
      ...fields,
    };
    txs.set(rec.hash, rec);
    applied.push({ record: rec, participants: new Set(participants) });
    return rec;
  }

  function close(signed, successful, failure = null, delivered = null, spent = null) {
    closeLedger();
    const op = signed.operations[0];
    const hash = signed.hash().toString('hex');
    if (op.type === 'pathPaymentStrictReceive') {
      // Horizon's operation record of a strict-receive payment: amount is what arrives (fixed by the operation),
      // source_amount what the source really spent (nothing, when the transaction failed), source_max its limit.
      const source = op.source ?? signed.source;
      operations.set(hash, [
        {
          type: 'path_payment_strict_receive',
          type_i: 2,
          transaction_hash: hash,
          transaction_successful: successful,
          source_account: source,
          from: source,
          to: op.destination,
          asset_type: 'native',
          amount: op.destAmount,
          path: [],
          source_asset_type: 'credit_alphanum4',
          source_asset_code: op.sendAsset.code,
          source_asset_issuer: op.sendAsset.issuer,
          source_amount: spent === null ? '0.0000000' : xlm(spent),
          source_max: op.sendMax,
        },
      ]);
    }
    if (op.type === 'pathPaymentStrictSend') {
      operations.set(hash, [
        {
          type: 'path_payment_strict_send',
          transaction_hash: hash,
          transaction_successful: successful,
          source_amount: op.sendAmount,
          amount: delivered === null ? '0.0000000' : xlm(delivered),
          to: op.destination,
        },
      ]);
    }
    const rec = record(
      {
        hash,
        successful,
        // Every record names its result, as the network's do: what failed, or what arrived.
        ...(failure
          ? { result_xdr: failedResultXdr(op, signed.fee, failure) }
          : op.type === 'pathPaymentStrictReceive'
            ? { result_xdr: receivedResultXdr(op, signed.fee) }
            : op.type in SENT_RESULTS
              ? { result_xdr: sentResultXdr(op, signed.fee, delivered) }
              : {}),
        envelope_xdr: signed.toXDR(),
        memo_type: signed.memo.type,
        ...(signed.memo.type === 'text' ? { memo: memoOf(signed) } : {}),
        source_account: signed.source,
        source_account_sequence: String(signed.sequence),
        fee_charged: String(signed.fee),
      },
      [signed.source, op.destination],
    );
    // The whole record: the network's answer to a submission identifies the transaction (source, sequence, envelope).
    return rec;
  }

  // Validate and apply one signed payment or createAccount the way Stellar Core would.
  function applyNow(signed, { failOnLedger = false } = {}) {
    const src = accounts.get(signed.source);
    if (!src) throw horizonError(400, 'tx_no_source_account');
    if (BigInt(signed.sequence) !== src.seq + 1n) throw horizonError(400, 'tx_bad_seq');
    const maxTime = Number(signed.timeBounds?.maxTime ?? 0);
    if (maxTime && maxTime < nextCloseTime()) throw horizonError(400, 'tx_too_late');
    const op = signed.operations[0];
    if (op.type === 'pathPaymentStrictSend') return applyPathPayment(signed, src, failOnLedger);
    if (op.type === 'pathPaymentStrictReceive') return applyStrictReceive(signed, src, failOnLedger);
    if (op.type === 'changeTrust') return applyChangeTrust(signed, src, failOnLedger);
    const amount = stroops(op.amount ?? op.startingBalance);
    const fee = BigInt(signed.fee);
    const dest = accounts.get(op.destination);
    const ok =
      !failOnLedger &&
      src.balance - fee - amount >= 10000000n &&
      (op.type === 'payment' ? Boolean(dest) : !dest && amount >= 10000000n);
    // A transaction included but failed still uses its sequence number and pays its fee.
    src.seq += 1n;
    src.balance -= fee;
    if (!ok) {
      close(signed, false, op.type === 'payment' ? 'paymentUnderfunded' : 'createAccountUnderfunded');
      throw horizonError(400, 'tx_failed', ['op_underfunded']);
    }
    src.balance -= amount;
    if (dest) dest.balance += amount;
    else accounts.set(op.destination, { balance: amount, seq: BigInt(ledger) << 32n });
    return close(signed, true);
  }

  // XLM to USDC at the market's fixed rate, or null when the book cannot deliver it.
  function convert(sendAtomic) {
    const delivered = (sendAtomic * stroops(market.rate)) / 10000000n;
    return delivered > 0n && delivered <= market.depth ? delivered : null;
  }

  const PATH_FAILURES = {
    pathPaymentStrictSendNoDestination: 'op_no_destination',
    pathPaymentStrictSendNoTrust: 'op_no_trust',
    pathPaymentStrictSendTooFewOffers: 'op_too_few_offers',
    pathPaymentStrictSendUnderDestmin: 'op_under_dest_min',
    pathPaymentStrictSendLineFull: 'op_line_full',
    pathPaymentStrictSendUnderfunded: 'op_underfunded',
  };

  /** A strict-send path payment from XLM into the sim USDC, with the ledger's own failure results. */
  function applyPathPayment(signed, src, failOnLedger) {
    const op = signed.operations[0];
    const send = stroops(op.sendAmount);
    const fee = BigInt(signed.fee);
    const line = trustlines.get(op.destination);
    const delivered = convert(send);
    const failure = failOnLedger
      ? 'pathPaymentStrictSendUnderfunded'
      : !accounts.has(op.destination)
        ? 'pathPaymentStrictSendNoDestination'
        : op.destAsset.issuer !== usdcIssuer || !line
          ? 'pathPaymentStrictSendNoTrust'
          : delivered === null
            ? 'pathPaymentStrictSendTooFewOffers'
            : delivered < stroops(op.destMin)
              ? 'pathPaymentStrictSendUnderDestmin'
              : line.limit - line.balance < delivered
                ? 'pathPaymentStrictSendLineFull'
                : src.balance - fee - send < 10000000n
                  ? 'pathPaymentStrictSendUnderfunded'
                  : null;
    src.seq += 1n;
    src.balance -= fee;
    if (failure) {
      close(signed, false, failure);
      throw horizonError(400, 'tx_failed', [PATH_FAILURES[failure]]);
    }
    src.balance -= send;
    line.balance += delivered;
    return close(signed, true, null, delivered);
  }

  /**
   * What receiving exactly this much XLM costs in the sim USDC at the market's fixed rate, rounded up as a strict
   * receive is; null when the book cannot fill it. The price list (strictReceivePaths) and the operation
   * (applyStrictReceive) share this one calculation, so a quote and its conversion differ only when the market moved.
   */
  function receiveCost(wanted) {
    const cost = (wanted * stroops(market.rate) + 9999999n) / 10000000n;
    return wanted > 0n && cost > 0n && wanted <= market.xlmDepth ? cost : null;
  }

  const RECEIVE_FAILURES = {
    pathPaymentStrictReceiveNoDestination: 'op_no_destination',
    pathPaymentStrictReceiveTooFewOffers: 'op_too_few_offers',
    pathPaymentStrictReceiveOverSendmax: 'op_over_source_max',
    pathPaymentStrictReceiveSrcNoTrust: 'op_src_no_trust',
    pathPaymentStrictReceiveSrcNotAuthorized: 'op_src_not_authorized',
    pathPaymentStrictReceiveUnderfunded: 'op_underfunded',
  };

  /**
   * A strict-receive path payment from the sim USDC into exactly so much XLM (the conversion of host funding from
   * USDC), by the direct route only, with the ledger's own failure results in Core's order. The destination may be
   * the source itself: the account then pays USDC and receives XLM. Any other pair of assets, or a path with an
   * asset in between, finds no offers here.
   */
  function applyStrictReceive(signed, src, failOnLedger) {
    const op = signed.operations[0];
    const source = op.source ?? signed.source;
    const wanted = stroops(op.destAmount);
    const most = stroops(op.sendMax);
    const fee = BigInt(signed.fee);
    const line = trustlines.get(source);
    const dest = accounts.get(op.destination);
    const direct =
      op.path.length === 0 && op.destAsset.isNative() && !op.sendAsset.isNative() && op.sendAsset.code === 'USDC' && op.sendAsset.issuer === usdcIssuer;
    const cost = direct ? receiveCost(wanted) : null;
    const failure = failOnLedger
      ? 'pathPaymentStrictReceiveUnderfunded'
      : !dest
        ? 'pathPaymentStrictReceiveNoDestination'
        : cost === null
          ? 'pathPaymentStrictReceiveTooFewOffers'
          : cost > most
            ? 'pathPaymentStrictReceiveOverSendmax'
            : !line
              ? 'pathPaymentStrictReceiveSrcNoTrust'
              : !line.authorized
                ? 'pathPaymentStrictReceiveSrcNotAuthorized'
                : line.balance < cost
                  ? 'pathPaymentStrictReceiveUnderfunded'
                  : null;
    // Included and failed, it still uses its sequence number and pays its fee; it spends no USDC and delivers nothing.
    src.seq += 1n;
    src.balance -= fee;
    if (failure) {
      close(signed, false, failure);
      throw horizonError(400, 'tx_failed', [RECEIVE_FAILURES[failure]]);
    }
    line.balance -= cost;
    dest.balance += wanted;
    return close(signed, true, null, null, cost);
  }

  const TRUST_FAILURES = {
    changeTrustNoIssuer: 'op_no_issuer',
    changeTrustInvalidLimit: 'op_invalid_limit',
    changeTrustLowReserve: 'op_low_reserve',
  };

  /**
   * An account's own change-trust for the sim USDC: the line is made (authorized, empty), or its limit is changed,
   * never under what it holds; a limit of zero removes an empty line. A new line needs half an XLM more than the
   * account's own minimum. Any other asset has no issuer on this ledger.
   */
  function applyChangeTrust(signed, src, failOnLedger) {
    const op = signed.operations[0];
    const account = op.source ?? signed.source;
    const fee = BigInt(signed.fee);
    const limit = stroops(op.limit);
    const line = trustlines.get(account);
    const failure = failOnLedger
      ? 'changeTrustLowReserve'
      : op.line?.code !== 'USDC' || op.line?.issuer !== usdcIssuer
        ? 'changeTrustNoIssuer'
        : limit < (line?.balance ?? 0n) || (limit === 0n && !line)
          ? 'changeTrustInvalidLimit'
          : !line && src.balance - fee < 15000000n
            ? 'changeTrustLowReserve'
            : null;
    src.seq += 1n;
    src.balance -= fee;
    if (failure) {
      close(signed, false, failure);
      throw horizonError(400, 'tx_failed', [TRUST_FAILURES[failure]]);
    }
    if (limit === 0n) trustlines.delete(account);
    else trustlines.set(account, { balance: 0n, authorized: true, ...line, limit });
    return close(signed, true);
  }

  /** The next ledger closes: a held transaction goes in now (or the ledger closes empty). */
  function closeNext() {
    if (!held) return closeLedger();
    const { signed, consume } = held;
    held = null;
    applyNow(signed);
    consume();
  }

  function apply(signed, options) {
    if (held?.signed.source === signed.source && held.signed.sequence === signed.sequence) throw tryAgainLater();
    if (held) closeNext();
    return applyNow(signed, options);
  }

  /** Accepts a transaction that the network applies only at the next ledger close. */
  function hold(signed, consume) {
    const src = accounts.get(signed.source);
    if (!src || BigInt(signed.sequence) !== src.seq + 1n) throw horizonError(400, 'tx_bad_seq');
    held = { signed, consume };
  }

  /** Another transaction from this account takes its next sequence number (and pays its fee). */
  function foreign(source, signer) {
    const src = accounts.get(source);
    src.seq += 1n;
    src.balance -= 100n;
    closeLedger();
    // A real transaction from the same account at that sequence, with its envelope, as the network would list it:
    // the payout worker accepts "another transaction took our sequence" only from an envelope the account has signed.
    const other = new TransactionBuilder(new Account(source, (src.seq - 1n).toString()), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.bumpSequence({ bumpTo: src.seq.toString() }))
      .setTimeout(0)
      .build();
    assert.equal(other.sequence, src.seq.toString());
    other.sign(signer);
    record(
      {
        hash: other.hash().toString('hex'),
        successful: true,
        envelope_xdr: other.toXDR(),
        memo_type: 'none',
        source_account: source,
        source_account_sequence: src.seq.toString(),
        fee_charged: '100',
      },
      [source],
    );
  }

  // The newest ledger a hash or history read shows. A read hit by the stale-history fault sees the ledger
  // before the latest one; a Horizon that lags (lagFrom) shows nothing from that ledger on, however many close.
  function view() {
    const taken = lagFrom === null ? ledger : Math.min(ledger, lagFrom - 1);
    if (staleReads === 0) return taken;
    staleReads -= 1;
    return Math.min(taken, ledger - 1);
  }

  return {
    apply,
    hold,
    foreign,
    closeNext,
    fund: (id, amount) => accounts.set(id, { balance: amount, seq: BigInt(ledger) << 32n }),
    balance: (id) => accounts.get(id)?.balance ?? 0n,
    exists: (id) => accounts.has(id),
    sequence: (id) => accounts.get(id).seq,
    /** Closes an empty ledger at `seconds` (later ledgers close no earlier). */
    pinCloseTime: (seconds) => closeLedger(Math.max(seconds, lastClose())),
    setStaleReads: (n) => (staleReads = n),
    /** Hash and history reads stop before this ledger (null: they show everything again). The account, the ledgers and the root stay current. */
    lagFrom: (sequence) => (lagFrom = sequence),
    receipt: (hash) => txs.get(hash) ?? null,
    usdcIssuer,
    /** line overrides the new trustline's fields, for a line that is full ({ limit }) or not authorized ({ authorized: false }). */
    trust: (id, line = {}) => trustlines.set(id, { balance: 0n, limit: stroops('922337203685'), authorized: true, ...line }),
    untrust: (id) => trustlines.delete(id),
    setMarket: (next) => (market = { ...market, ...next }),
    usdcBalance: (id) => trustlines.get(id)?.balance ?? 0n,
    /** How many successful USDC path payments this ledger has delivered to the account. */
    usdcCredits: (id) =>
      [...operations.values()].flat().filter((r) => r.type === 'path_payment_strict_send' && r.to === id && r.transaction_successful).length,
    operationsOf: (hash) => (operations.has(hash) ? { _embedded: { records: operations.get(hash) } } : null),
    strictSendPaths(params) {
      const amount = params.get('source_amount');
      const delivered = convert(stroops(amount));
      const records =
        delivered === null || params.get('destination_assets') !== 'USDC:' + usdcIssuer
          ? []
          : [
              {
                source_asset_type: 'native',
                source_amount: amount,
                destination_asset_type: 'credit_alphanum4',
                destination_asset_code: 'USDC',
                destination_asset_issuer: usdcIssuer,
                destination_amount: xlm(delivered),
                path: [],
              },
            ];
      return { _embedded: { records } };
    },
    /**
     * GET /paths/strict-receive: what receiving exactly destination_amount of XLM costs in this ledger's USDC, as
     * the one direct route (an empty path) or as no route at all.
     */
    strictReceivePaths(params) {
      const wanted = stroops(params.get('destination_amount'));
      const cost =
        params.get('source_assets') === 'USDC:' + usdcIssuer && params.get('destination_asset_type') === 'native' ? receiveCost(wanted) : null;
      const records =
        cost === null
          ? []
          : [
              {
                source_asset_type: 'credit_alphanum4',
                source_asset_code: 'USDC',
                source_asset_issuer: usdcIssuer,
                source_amount: xlm(cost),
                destination_asset_type: 'native',
                destination_amount: xlm(wanted),
                path: [],
              },
            ];
      return { _embedded: { records } };
    },
    transaction(hash) {
      const visible = view();
      const rec = txs.get(hash);
      return rec && rec.ledger <= visible ? rec : null;
    },
    ledgerRecord: (n) => (closeTimes.has(n) ? ledgerOf(n) : null),
    latestLedger: () => ledger,
    /** The newest ledger's number and the Unix second it closed at. */
    newestLedger: () => ({ sequence: ledger, closedAt: lastClose() }),
    /** GET /ledgers?order=desc|asc&limit=1: the newest ledger, or the oldest one this Horizon holds. */
    ledgerListing: (order) => ({ _embedded: { records: [ledgerOf(order === 'desc' ? ledger : firstLedger)] } }),
    /** GET /: what this Horizon's history holds. */
    root: () => ({
      horizon_version: 'novagift-qa',
      network_passphrase: Networks.TESTNET,
      history_latest_ledger: ledger,
      history_elder_ledger: 1,
      core_latest_ledger: ledger,
    }),
    /**
     * GET /accounts/:id/transactions: successful ones unless include_failed=true, oldest or newest first,
     * after (asc) or before (desc) the cursor, at most limit. null (404) for an account that does not exist.
     */
    accountTransactions(id, params) {
      if (!accounts.has(id)) return null;
      const visible = view();
      const cursor = params.get('cursor');
      const limit = Number(params.get('limit'));
      const ascending = params.get('order') === 'asc';
      const withFailed = params.get('include_failed') === 'true';
      const inOrder = applied
        .filter(({ record: r, participants }) => participants.has(id) && r.ledger <= visible && (withFailed || r.successful))
        .map(({ record: r }) => r);
      if (!ascending) inOrder.reverse();
      const records = inOrder
        .filter((r) => cursor === null || (ascending ? BigInt(r.paging_token) > BigInt(cursor) : BigInt(r.paging_token) < BigInt(cursor)))
        .slice(0, limit);
      return { _embedded: { records } };
    },
    account(id) {
      const a = accounts.get(id);
      if (!a) return null;
      return {
        id,
        account_id: id,
        sequence: a.seq.toString(),
        subentry_count: 0,
        num_sponsoring: 0,
        num_sponsored: 0,
        balances: [
          { asset_type: 'native', balance: xlm(a.balance), buying_liabilities: '0.0000000', selling_liabilities: '0.0000000' },
          ...(trustlines.has(id)
            ? [
                {
                  asset_type: 'credit_alphanum4',
                  asset_code: 'USDC',
                  asset_issuer: usdcIssuer,
                  balance: xlm(trustlines.get(id).balance),
                  limit: xlm(trustlines.get(id).limit),
                  buying_liabilities: '0.0000000',
                  selling_liabilities: '0.0000000',
                  is_authorized: trustlines.get(id).authorized,
                },
              ]
            : []),
        ],
        data: {},
      };
    },
  };
}

/**
 * The recipient's own trustline, checked before it is sent as a payout is (checkIntent): this network, that
 * account as the source, one change-trust for USDC of the pinned issuer and nothing else, no memo, the fixed
 * fee of 100 stroops, a time limit still ahead, and that account's one valid signature.
 */
/** THE SIGNED BYTES of a transaction as one figure: SHA-256 of its envelope (the XDR bytes; from the base64 text Horizon keeps as envelope_xdr: decode, then hash). A hash of a transaction does not cover its signatures; this does. */
export const envelopeDigest = (envelopeBase64) => createHash('sha256').update(Buffer.from(String(envelopeBase64), 'base64')).digest('hex');

/**
 * ON TESTNET NO CLIENT OF THE SDK FOLLOWS A REDIRECT, whoever made it and whichever of these it is asked first: the
 * worker's, this harness's own, and the application's wallet route (server/src/routes/wallet.ts, whose reader is its
 * own Horizon.Server). Each of the class's methods that asks Horizon something first tells its own client to follow
 * none (maxRedirects 0), and then does what it did. Applied to the class once; returns the names it covered.
 */
export function sdkFollowsNoRedirect(proto, names = ['loadAccount', 'fetchBaseFee', 'feeStats', 'fetchTimebounds', 'submitTransaction', 'submitAsyncTransaction']) {
  const covered = [];
  for (const name of names) {
    const original = proto[name];
    if (typeof original !== 'function') continue;
    proto[name] = function (...args) {
      this.httpClient.defaults.maxRedirects = 0;
      return original.apply(this, args);
    };
    covered.push(name);
  }
  return covered;
}

/**
 * THE RELAY of the page run: hands Horizon ONE signed transaction for a page, by the SDK's own client, and says what
 * Horizon answered. server: a Horizon.Server at Horizon's address. submit: the SDK's own submitTransaction (the
 * original, not this harness's gate: the caller has passed the gate). envelopeXdr: the page's signed bytes, base64.
 * - the client is told to follow no redirect, and that is looked at;
 * - THE BYTES ARE NOT REBUILT: the transaction read from the page's bytes must write back to those very bytes, and
 *   must have the hash that was admitted; it is never signed again;
 * - an answer of Horizon comes back as { status, body } (200, or its own refusal with its status); a redirect, a
 *   timeout or a broken connection throws: no answer came, and the outcome is not known.
 */
export async function carryOnce(server, submit, envelopeXdr, hash) {
  assert.equal(typeof envelopeXdr, 'string');
  const signed = TransactionBuilder.fromXDR(envelopeXdr, Networks.TESTNET);
  assert.ok(!('innerTransaction' in signed), 'no fee bump');
  assert.equal(signed.hash().toString('hex'), hash, 'what is carried is what was admitted');
  assert.equal(signed.toEnvelope().toXDR('base64'), envelopeXdr, "what is carried is the page's own bytes, not a rebuilt transaction");
  server.httpClient.defaults.maxRedirects = 0;
  assert.equal(server.httpClient.defaults.maxRedirects, 0);
  try {
    // (The page made its own memo check before it asked; the SDK's is skipped here as the page skips it: no read is added.)
    return { status: 200, body: await submit.call(server, signed, { skipMemoRequiredCheck: true }) };
  } catch (e) {
    const status = e?.response?.status;
    if (Number.isInteger(status) && !(status >= 300 && status < 400) && status < 500) return { status, body: e.response.data ?? {} };
    throw e;
  }
}

export function checkTrustline(tx, account) {
  assert.equal(tx.networkPassphrase, Networks.TESTNET);
  assert.equal(tx.source, account);
  assert.equal(tx.operations.length, 1);
  assert.equal(memoOf(tx), null);
  assert.equal(tx.fee, '100');
  assert.ok(Number(tx.timeBounds.maxTime) > Math.floor(Date.now() / 1000));
  const op = tx.operations[0];
  assert.equal(op.source ?? account, account);
  assert.equal(op.type, 'changeTrust');
  assert.deepEqual([op.line.code, op.line.issuer], ['USDC', process.env.USDC_ISSUER]);
  assert.equal(tx.signatures.length, 1);
  assert.ok(Keypair.fromPublicKey(account).verify(tx.hash(), tx.signatures[0].signature()));
}

/**
 * options.submissionCeiling: the most transactions this run may hand to the network, every retry and the
 * trustline counted; one more is refused before it is forwarded, and the run fails (null: no ceiling).
 * options.beforeForward: called with { n, kind, hash, source, to } right before a transaction is handed to the
 * network, so that its hash can be written down first.
 * options.simIssuer: the issuer of the simulated ledger's USDC (simulation only; default: one made for this run).
 * options.sealed: a simulation that is given Horizon Testnet's real address as HORIZON_URL and from which nothing can
 * reach it (simulation only; host funding from USDC, whose server code accepts that one address and no other). Every
 * way out of this process that the app or the SDK has is closed first, each closure is looked at, and only then is
 * the address set: see "A sealed simulation" below. Whatever is refused is noted (outbound().refused) and fails a run
 * that asks for none.
 */
export function network(
  live,
  keys,
  {
    submissionCeiling = null,
    beforeForward = null,
    beforeFunding = null,
    mayProceed = null,
    simIssuer = null,
    sealed = false,
    localSocket = null,
    // Host funding from USDC. conversionCeiling: the most USDC (stroops, a bigint) a conversion may name as its
    // maximum; without it no conversion leaves. hostFundingRun: this is that scenario's run: on Testnet (and only
    // with the key of an approved procedure) the server's own price question for approval 1 is let through, and
    // Friendbot is asked for the scenario's three accounts and no other.
    conversionCeiling = null,
    hostFundingRun = false,
    // conversionDue: the one amount of XLM (stroops, a bigint) that a conversion of this run delivers. On Testnet
    // the price of no other amount may be asked, by the server or by this harness.
    conversionDue = null,
    // stopOnUnresolved: after a submission whose outcome is NOT KNOWN (it was handed over and no answer of the network
    // came back: a timeout, a broken connection, a server error) NOTHING MORE is forwarded: not the same signed
    // bytes again, not anything else. What follows is read only. On Testnet always (the default); on the simulated
    // ledger only where a test asks for it (its scenarios show the worker's own recovery from such faults).
    stopOnUnresolved = null,
  } = {},
) {
  // Never on a real network: a sealed run is the simulated ledger's, and so is a ledger with a USDC issuer of the caller's choice.
  assert.ok(!(live && (sealed || simIssuer !== null)), LIVE_HOST_FUNDING_REFUSED);
  assert.ok(simIssuer === null || StrKey.isValidEd25519PublicKey(simIssuer));
  let forwarded = 0;
  let halted = null; // why nothing more may be handed to the network (an interruption, a record that could not be written)
  // Asked afresh at every gate, whenever this object was made: the caller's own reason to stop (an interruption
  // that came before this object existed is not known to halt(), but it is known to the caller).
  const stopped = () => halted ?? mayProceed?.() ?? null;
  const stopsOnUnresolved = stopOnUnresolved ?? live;
  const unresolved = []; // the hashes handed over whose outcome was not learnt from the answer
  /** Called with what a submission threw. The network's own refusal (400 with its result code) is an outcome; anything else is not. */
  function noteUnresolved(error, hashHex) {
    if (!stopsOnUnresolved) return;
    if (error?.response?.status === 400 && typeof error.response.data?.extras?.result_codes?.transaction === 'string') return;
    unresolved.push(hashHex);
    halted ??= 'the outcome of a submission is not known (' + hashHex.slice(0, 12) + '): what follows is read only';
  }
  function aboutToForward(entry, signed, carrier = 'this process') {
    assert.ok(stopped() === null, 'nothing more is forwarded: ' + stopped());
    assert.ok(submissionCeiling === null || forwarded < submissionCeiling, 'submission ceiling reached: nothing more is forwarded');
    // Written down first: its count, kind, hash, WHO CARRIES IT and THE DIGEST OF ITS SIGNED BYTES. If that fails,
    // the transaction does not leave, and nothing after it will.
    try {
      beforeForward?.({ n: forwarded + 1, ...entry, carrier, envelopeSha256: envelopeDigest(signed.toEnvelope().toXDR('base64')) });
    } catch (error) {
      halted = error?.haltReason ?? 'the record could not be written';
      assert.fail('nothing more is forwarded: ' + halted);
    }
    forwarded += 1;
  }
  /** On Testnet the SDK's own transport follows no redirect: the request goes to Horizon's address or nowhere. */
  function noRedirects(server) {
    server.httpClient.defaults.maxRedirects = 0;
    assert.equal(server.httpClient.defaults.maxRedirects, 0);
  }
  const messages = [],
    receipts = [],
    submissions = [],
    faults = [];
  const sentLate = new Set(); // hashes the harness sends past their limit on purpose (expectTooLate)
  let expected = [],
    refused = false,
    offline = false,
    rejected = 0;
  const id = (k) => keys[k].publicKey();
  const [owner, operator, scanner, pool, guest, giftee, usdcGuest, fickleGuest] = [
    'owner',
    'operator',
    'scanner',
    'pool',
    'pass',
    'giftee',
    'usdcGuest',
    'fickleGuest',
  ].map(id);
  const allowed = new Set([owner, operator, scanner, pool, guest, giftee, usdcGuest, fickleGuest]);
  const mailboxes = new Set([
    'pass@example.invalid',
    'gift@example.invalid',
    'invite@example.invalid',
    'revoked@example.invalid',
    'ana@example.invalid',
    'ben@example.invalid',
    'cy@example.invalid',
    'usdc-pass@example.invalid',
    'usdc-gift@example.invalid',
  ]);
  const clock = live ? null : networkClock();
  /** The network's clock in milliseconds: the simulated one, or on Testnet this machine's. */
  const now = () => (live ? Date.now() : clock.now());
  const reads = []; // every Horizon read the app made, in order: "<what> <which>"
  const sim = live ? null : simLedger(clock, { usdcIssuer: simIssuer });
  // USDC payouts pay in the pinned issuer's USDC: Circle's on Testnet, a sim-only issuer here.
  if (!live) process.env.USDC_ISSUER = sim.usdcIssuer;

  // Every request this run refused to serve or to let out, in order: { via, method, to } with the address and the
  // path only (never a query, a body or a header). The app often catches the refusal and carries on with "the ledger
  // could not be read", so the note is what makes a refused request visible: outbound().refused.
  const refusedRequests = [];
  // The page run of host funding: which Horizon reads the page made (browserRead), by kind, in order.
  const pageReads = [];
  // And which admitted transactions this harness has carried to Horizon for the page (browserCarry): each once.
  const carriedForThePage = new Set();
  let acknowledgedRefusals = 0; // refusals a unit test caused on purpose and named exactly (acknowledgeRefused)
  const addressOf = (target) => {
    try {
      const u = target instanceof URL ? target : new URL(String(target));
      return u.origin + u.pathname;
    } catch {
      return 'an address that could not be read';
    }
  };
  /** Notes a request that is not served and returns the error to throw for it. */
  function unexpected(via, to, method = 'GET') {
    refusedRequests.push({ via, method: String(method ?? 'GET').toUpperCase(), to });
    return Error('Unexpected request');
  }
  // The harness's own reads of a real network (Horizon, Friendbot) exist on Testnet only. In simulation every caller
  // below answers from the simulated ledger before it gets here; were one to get here, it is refused and noted.
  const get = live
    ? liveGet
    : async (url) => {
        throw unexpected('the harness itself', addressOf(url));
      };

  // The history queries the app sends. The payout reconciler and the deposit scan: newest first, failed
  // included, an optional cursor. The deposit reservation: successful only, newest first (its first look)
  // or oldest first from a cursor (every later look), up to 200 a page.
  const historyQuery = (params) =>
    ['asc', 'desc'].includes(params.get('order')) &&
    /^([1-9]\d?|1\d\d|200)$/.test(params.get('limit') ?? '') &&
    (!params.has('include_failed') || params.get('include_failed') === 'true') &&
    (!params.has('cursor') || /^(0|[1-9]\d{0,18})$/.test(params.get('cursor'))) &&
    [...params.keys()].every((k) => ['order', 'limit', 'include_failed', 'cursor'].includes(k));

  // The one ledger at either end of the history: the newest (what the reservation judges a time limit by)
  // or the oldest (asked only of a Horizon whose history does not start at the network's first ledger).
  const ledgerEnd = (params) =>
    ['asc', 'desc'].includes(params.get('order')) && params.get('limit') === '1' && [...params.keys()].length === 2;

  // The quote the app asks for: XLM in, the pinned USDC out.
  const strictSendQuery = (params) =>
    params.get('source_asset_type') === 'native' &&
    /^\d+(\.\d{1,7})?$/.test(params.get('source_amount') ?? '') &&
    params.get('destination_assets') === 'USDC:' + process.env.USDC_ISSUER &&
    [...params.keys()].length === 3;

  // The price the app asks for when a host funds from USDC: the pinned USDC in, exactly so much XLM out.
  const strictReceiveQuery = (params) =>
    params.get('source_assets') === 'USDC:' + process.env.USDC_ISSUER &&
    /^\d+(\.\d{1,7})?$/.test(params.get('destination_amount') ?? '') &&
    params.get('destination_asset_type') === 'native' &&
    [...params.keys()].length === 3;

  // Only these Horizon reads are expected from the app; anything else is a bug.
  // `check`: only say which of the expected reads this is (or refuse it, noted like any other), and serve nothing.
  function horizonRead(u, options, check = false) {
    // On Testnet the app only ever READS through here (its submissions go through the SDK's client and the guard).
    if (live && String(options.method ?? 'GET').toUpperCase() !== 'GET') throw unexpected('fetch', addressOf(u), options.method);
    // In a sealed simulation the app only ever reads: anything that is not a GET is not served.
    if (sealed && String(options.method ?? 'GET').toUpperCase() !== 'GET') throw unexpected('fetch', addressOf(u), options.method);
    const [, kind, key, sub, ...rest] = u.pathname.split('/');
    const accountKey = kind === 'accounts' && allowed.has(key);
    const txKey = kind === 'transactions' && HEX64.test(key ?? '');
    const routes = [
      ['root', u.pathname === '/' && !u.search],
      ['ledger-end', kind === 'ledgers' && !key && ledgerEnd(u.searchParams)],
      ['account', accountKey && !sub && !u.search],
      ['history', accountKey && sub === 'transactions' && historyQuery(u.searchParams)],
      ['transaction', txKey && !sub && !u.search],
      ['operations', txKey && sub === 'operations' && !u.search],
      ['ledger', kind === 'ledgers' && /^\d+$/.test(key ?? '') && !sub && !u.search],
      ['fees', kind === 'fee_stats' && !key && !u.search],
      ['paths', kind === 'paths' && key === 'strict-send' && !sub && strictSendQuery(u.searchParams)],
      // The price question of approval 1 (host funding from USDC), in the one form the server asks it (the pinned
      // USDC as the only source asset, native as the destination, an amount, and nothing else). Expected only: on a
      // simulated ledger made for that scenario (sealed, or with a pinned issuer); and on Testnet in that scenario's
      // run when it was started with the key of an approved procedure. In every other run, live or simulated, it
      // is not among the expected reads and is refused, exactly as before.
      [
        'paths-receive',
        conversionPriceQuestionExpected({ live, hostFundingRun, keyed: liveHostFundingAllowed(), sealed, pinnedIssuer: simIssuer !== null }) &&
          kind === 'paths' &&
          key === 'strict-receive' &&
          !sub &&
          strictReceiveQuery(u.searchParams) &&
          // On Testnet, more narrowly still: a read (GET) and nothing else, for exactly the amount this run converts.
          (!live || livePriceQuestion(options.method, u.searchParams.get('destination_amount'), conversionDue)),
      ],
      // What the server asks when that list names no direct route: the pool of XLM and the pinned USDC itself. Only on a simulated
      // ledger made for the scenario. This harness has never asked it on Testnet, and there it is refused like any other read.
      [
        'pool',
        !live &&
          conversionPriceQuestionExpected({ live, hostFundingRun, keyed: false, sealed, pinnedIssuer: simIssuer !== null }) &&
          kind === 'liquidity_pools' &&
          !key &&
          u.search === '?' + new URLSearchParams({ reserves: 'native,USDC:' + process.env.USDC_ISSUER }),
      ],
    ];
    const route = rest.length > 0 ? null : (routes.find(([, asked]) => asked)?.[0] ?? null);
    if (!route) throw unexpected('fetch', addressOf(u), options.method);
    if (check) return route;
    // Noted when it is asked, whatever the answer: the reservation's budget of reads is counted here.
    reads.push(kind === 'accounts' || kind === 'transactions' || (kind === 'ledgers' && key) ? route + ' ' + key : route);
    if (offline) throw Error('qa_horizon_offline');
    if (live) return originalFetch(u, { signal: options.signal, redirect: 'error' });
    const found = {
      operations: () => sim.operationsOf(key),
      paths: () => sim.strictSendPaths(u.searchParams),
      'paths-receive': () => sim.strictReceivePaths(u.searchParams),
      pool: () => ({ _embedded: { records: [] } }), // this ledger's market is a book and no pool
      account: () => sim.account(key),
      history: () => sim.accountTransactions(key, u.searchParams),
      transaction: () => sim.transaction(key),
      ledger: () => sim.ledgerRecord(Number(key)),
      'ledger-end': () => sim.ledgerListing(u.searchParams.get('order')),
      root: () => sim.root(),
      fees: () => ({ last_ledger_base_fee: '100', fee_charged: { p90: FEE_P90 } }),
    }[route]();
    // Horizon names the ledger an account answer reflects; nothing else carries it.
    const headers = route === 'account' ? { 'Latest-Ledger': String(sim.latestLedger()) } : {};
    return found ? Response.json(found, { headers }) : Response.json({ status: 404 }, { status: 404, headers });
  }

  // Intercept the serialized request after Resend renders the real email template.
  globalThis.fetch = async (url, options = {}) => {
    const u = new URL(String(url));
    if (u.origin === 'https://mail.invalid' && u.pathname === '/emails' && options.method === 'POST') {
      const body = JSON.parse(options.body);
      const to = [body.to].flat();
      if (to.length === 1 && to[0] === 'reject@example.invalid') {
        rejected++;
        return Response.json(
          { message: 'Deliberate QA refusal', name: 'validation_error', statusCode: 422 },
          { status: 422 },
        );
      }
      if (to.length !== 1 || !mailboxes.has(to[0]) || !body.html) throw Error('Wrong recipient or empty mail');
      messages.push({ ...body, to: to[0] });
      return Response.json({ id: 'capture-' + messages.length });
    }
    if (u.origin === new URL(process.env.HORIZON_URL).origin) return horizonRead(u, options);
    throw unexpected('fetch', addressOf(u), options.method);
  };
  const harnessFetch = globalThis.fetch;

  const proto = Horizon.Server.prototype;
  // On Testnet: no client of the SDK in this process follows a redirect, the wallet route's own reader included.
  const noRedirectFor = live ? sdkFollowsNoRedirect(proto) : [];
  const submit = proto.submitTransaction;
  if (!live) {
    proto.loadAccount = async (account) => {
      if (!sim.exists(account)) throw Object.assign(Error('Not found'), { response: { status: 404 } });
      // With the account's balances, as Horizon's own answer carries them: the application's wallet route
      // (server/src/routes/wallet.ts) reads them from this answer when a page asks what a wallet holds.
      return Object.assign(new Account(account, sim.sequence(account).toString()), { balances: sim.account(account)?.balances ?? [] });
    };
    proto.fetchBaseFee = async () => 100;
  }

  /**
   * Simulated network faults, consumed one per submission. A fault is a name or
   * { mode, staleReads }: after the send, the next staleReads hash and
   * account-history reads come from a Horizon server one ledger behind.
   */
  function simulate(signed, fault, consume) {
    const { mode, staleReads = 0 } = typeof fault === 'string' || !fault ? { mode: fault } : fault;
    if (mode === 'drop-then-timeout') throw timeout('qa_transport_interrupted');
    if (mode === 'hold') {
      sim.hold(signed, consume);
      throw timeout('qa_held_by_network');
    }
    if (mode === 'tx_bad_seq') sim.foreign(signed.source, Object.values(keys).find((k) => k.publicKey() === signed.source)); // another transaction takes our sequence number
    const result = sim.apply(signed, { failOnLedger: mode === 'fail-on-ledger' });
    consume();
    sim.setStaleReads(staleReads);
    if (mode === 'apply-then-timeout') throw timeout('qa_timeout_after_apply');
    return result;
  }

  /**
   * What is settled about a signed transaction BEFORE it leaves, whoever hands it to the network (this process's own
   * client below, or the page in a browser this harness drives: browserSubmission): it matches an intent that was
   * announced; a conversion is under the run's ceiling; it is inside its time limit; it carries one signature, its
   * source's. Returns the intent, the hash, whether it was announced as too late, and how to consume the intent.
   */
  function admit(signed) {
    const index = expected.findIndex((intent) => {
      try {
        checkIntent(signed, ...intent);
        return true;
      } catch {
        return false;
      }
    });
    assert.ok(index >= 0, 'unexpected transaction');
    const intent = expected[index];
    const [from, to] = intent;
    // A conversion is held to the run's own ceiling here, whatever maximum was announced for it.
    if (intent[3] === 'pathPaymentStrictReceive') checkConversionCeiling(signed, conversionCeiling);
    // Nothing is sent past its time limit, by the clock that set the limit: a payout from the distribution
    // account is stamped by this machine's clock (the worker's), a host's payment by the server's, which the
    // reservation is given as the network's. The one exception is a send the harness announced (expectTooLate).
    const hashHex = signed.hash().toString('hex');
    const late = sentLate.delete(hashHex);
    const stampedNow = live || from === pool ? Date.now() : now();
    assert.equal(Number(signed.timeBounds.maxTime) > Math.floor(stampedNow / 1000), !late);
    assert.equal(signed.signatures.length, 1);
    assert.ok(Keypair.fromPublicKey(from).verify(signed.hash(), signed.signatures[0].signature()));
    const consume = () => expected.splice(expected.indexOf(intent), 1);
    return { intent, from, to, hashHex, late, consume };
  }

  proto.submitTransaction = async function (tx, ...args) {
    try {
      const signed = TransactionBuilder.fromXDR(tx.toXDR(), Networks.TESTNET);
      const { intent, from, to, hashHex, late, consume } = admit(signed);
      if (late) {
        // The network must refuse it; were it applied, the run fails here.
        assert.ok(!live);
        submissions.push({ hash: hashHex, to, fault: 'past-its-limit' });
        let answer;
        try {
          sim.apply(signed);
        } catch (e) {
          answer = e;
        }
        assert.equal(answer?.response?.data?.extras?.result_codes?.transaction, 'tx_too_late');
        throw answer;
      }
      // The count is checked and the hash handed to the record before anything leaves; a refusal here fails the run.
      aboutToForward({ kind: intent[3], hash: hashHex, source: from, to }, signed);
      const fault = live ? undefined : faults.shift();
      submissions.push({ hash: hashHex, to, fault: fault?.mode ?? fault ?? null });
      if (!live) {
        try {
          return simulate(signed, fault, consume);
        } catch (e) {
          noteUnresolved(e, hashHex);
          throw e;
        }
      }
      assert.equal(new URL(this.serverURL.toString()).origin, horizon);
      noRedirects(this);
      let result;
      try {
        result = await submit.call(this, tx, ...args);
      } catch (e) {
        noteUnresolved(e, hashHex); // B1: an outcome that is not known stops every later dispatch
        throw e;
      }
      consume();
      return result;
    } catch (e) {
      if (e instanceof assert.AssertionError) refused = true;
      throw e;
    }
  };

  // ---- A sealed simulation -----------------------------------------------------------------------------------
  // The server's Testnet path for host funding from USDC accepts one Horizon address, the real one, so this process
  // must be given it; and nothing may reach it. What can send a request from this process, and how each is closed:
  //   1. fetch (every Horizon read of the app, the conversion's own reads, Resend): replaced above. In simulation it
  //      answers the listed reads from the simulated ledger and the mail from memory, and throws for everything else;
  //      the one line that calls the real fetch is behind "if (live)".
  //   2. the SDK's Horizon.Server (the worker's submission, routes/wallet.ts, this harness): loadAccount, fetchBaseFee
  //      and submitTransaction are replaced above and never touch a transport in simulation; here EVERY other method
  //      of the class is replaced by a refusal, whatever it is called, so none is left that could build a request.
  //   3. the SDK's transport (axios: Horizon, Soroban RPC, federation, stellar.toml): the default adapter is replaced
  //      by a refusal, and every client the SDK makes afterwards inherits it (looked at on a probe and on this
  //      harness's own client before the address is set).
  //   4. anything else in this process that opens a socket: a connection to anything but this machine itself BY
  //      NUMBER (127.0.0.1, ::1), or by file to anything but the database's own socket file when the run was given
  //      one (options.localSocket), is refused before a name is looked up. PostgreSQL and the routes under test are
  //      on loopback; docker is a child process and is not reached by this.
  // Each refusal is noted (outbound().refused). The address is set last, after each closure has been looked at; if
  // one is not in place this throws and HORIZON_URL stays what it was (an address that resolves nowhere).
  let doors = null;
  if (sealed) {
    const simulated = new Set(['constructor', 'loadAccount', 'fetchBaseFee', 'submitTransaction']);
    const sealedMethods = new Map();
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (simulated.has(name) || typeof Object.getOwnPropertyDescriptor(proto, name).value !== 'function') continue;
      const refuse = function () {
        throw unexpected('the SDK (Horizon.Server.' + name + ')', addressOf(String(this?.serverURL ?? '')));
      };
      proto[name] = refuse;
      sealedMethods.set(name, refuse);
    }
    // The very axios the SDK uses: resolved from the SDK's own place, as the SDK resolves it.
    const fromServer = createRequire(new URL('../../server/src/jobs/outbox.ts', import.meta.url));
    const axios = createRequire(fromServer.resolve('@stellar/stellar-sdk'))('axios');
    const sealedAdapter = async (config) => {
      throw unexpected('the SDK transport (axios)', addressOf(String(config?.baseURL ?? '') + String(config?.url ?? '')), config?.method);
    };
    axios.defaults.adapter = sealedAdapter;
    // This machine itself, by NUMBER only: a name (also "localhost") is not what it resolves to. And of all socket
    // files exactly one: the database's own, when the run was given one (options.localSocket).
    const LOCAL_HOSTS = new Set(['127.0.0.1', '::1']);
    const connect = Socket.prototype.connect;
    const sealedConnect = function (...args) {
      // connect(options), connect(port, host), connect(path), or Node's own already-normalized [options, callback].
      const first = Array.isArray(args[0]) ? args[0][0] : args[0];
      const target =
        first !== null && typeof first === 'object'
          ? first
          : typeof first === 'string' && !/^\d+$/.test(first)
            ? { path: first }
            : { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
      const byFile = typeof target.path === 'string';
      const local = byFile ? localSocket !== null && target.path === localSocket : LOCAL_HOSTS.has(String(target.host ?? '').toLowerCase());
      if (!local) throw unexpected('a socket', byFile ? "a socket file that is not this run's database" : String(target.host) + ':' + String(target.port), 'CONNECT');
      return connect.apply(this, args);
    };
    Socket.prototype.connect = sealedConnect;
    // Looked at, not assumed. The probe is made for an address that resolves nowhere, and making it asks nothing.
    const probe = new Horizon.Server('https://sealed.invalid');
    const closed = () =>
      globalThis.fetch === harnessFetch &&
      Socket.prototype.connect === sealedConnect &&
      axios.defaults.adapter === sealedAdapter &&
      probe.httpClient.defaults.adapter === sealedAdapter &&
      sealedMethods.size > 0 &&
      [...sealedMethods].every(([name, refuse]) => proto[name] === refuse) &&
      proto.submitTransaction !== submit;
    assert.ok(closed(), 'a way out of this process is not closed: Horizon Testnet\'s address is not set');
    process.env.HORIZON_URL = horizon;
    doors = { closed, sealedAdapter, methods: [...sealedMethods.keys()] };
  }

  // The harness's own SDK client (the host's and the operator's transactions are built and sent with it).
  const ownServer = new Horizon.Server(process.env.HORIZON_URL);
  if (live) noRedirects(ownServer);
  if (sealed && ownServer.httpClient.defaults.adapter !== doors.sealedAdapter) {
    // A client made after the seal that did not inherit it: the address is taken back and the run does not start.
    process.env.HORIZON_URL = 'https://offline.invalid';
    assert.fail('the SDK client of this harness did not inherit the sealed transport');
  }

  async function balance(account) {
    if (!live) return sim.balance(account);
    const acct = await get(horizon + '/accounts/' + account, true);
    if (!acct) return 0n;
    assert.equal(acct.account_id, account);
    return stroops(acct.balances.find((b) => b.asset_type === 'native').balance);
  }

  async function usdcBalance(account) {
    if (!live) return sim.usdcBalance(account);
    const acct = await get(horizon + '/accounts/' + account, true);
    const line = acct?.balances.find((b) => b.asset_code === 'USDC' && b.asset_issuer === process.env.USDC_ISSUER);
    return line ? stroops(line.balance) : 0n;
  }

  // The USDC a confirmed path payment delivered, from the ledger's operation record.
  async function deliveredUsdc(hash) {
    const page = live ? await get(horizon + '/transactions/' + hash + '/operations') : sim.operationsOf(hash);
    const op = page._embedded.records.find((r) => r.type === 'path_payment_strict_send');
    return stroops(op.amount);
  }

  /** The account's sequence number as the ledger holds it now: it moves by one with every transaction the account sends. */
  async function sequenceOf(account) {
    if (!live) return sim.sequence(account);
    const acct = await get(horizon + '/accounts/' + account);
    assert.equal(acct.account_id, account);
    return BigInt(acct.sequence);
  }

  /**
   * Every transaction this account has sent, oldest first, failed ones included, from the ledger's own list:
   * { hash, successful, ledger, feeChargedStroops }. One page of 200, and never a longer history than that.
   */
  async function sentBy(account) {
    const query = 'order=asc&limit=200&include_failed=true';
    const page = live
      ? await get(horizon + '/accounts/' + account + '/transactions?' + query)
      : sim.accountTransactions(account, new URLSearchParams(query));
    const records = page._embedded.records;
    assert.ok(records.length < 200, 'more transactions than one page holds');
    return records
      .filter((r) => r.source_account === account)
      .map((r) => {
        // What the ledger says, or nothing: a record without an actual yes or no is not read as a failure.
        assert.equal(typeof r.successful, 'boolean');
        return { hash: r.hash, successful: r.successful, ledger: r.ledger, feeChargedStroops: String(r.fee_charged) };
      });
  }

  /** How many successful path payments in the pinned USDC the ledger shows arriving at this account. */
  async function usdcCredits(account) {
    if (!live) return sim.usdcCredits(account);
    const page = await get(horizon + '/accounts/' + account + '/payments?order=asc&limit=200');
    const records = page._embedded.records;
    assert.ok(records.length < 200, 'more payments than one page holds');
    return records.filter(
      (r) =>
        r.type === 'path_payment_strict_send' &&
        r.to === account &&
        r.transaction_successful === true &&
        r.asset_code === 'USDC' &&
        r.asset_issuer === process.env.USDC_ISSUER,
    ).length;
  }

  async function receiptOf(hash) {
    if (!live) return sim.receipt(hash);
    for (let i = 0; i < 8; i++) {
      const receipt = await get(horizon + '/transactions/' + hash, true);
      if (receipt) return receipt;
      await pause(1000);
    }
    return null;
  }

  /**
   * A transaction's outcome from its own record on the ledger: { ledger, successful, feeChargedStroops }. null when
   * the record cannot be read, is of another hash, or does not hold an actual yes or no, a positive whole ledger
   * number and a fee: then there is no outcome (a missing answer is never taken for "failed").
   */
  async function feeOf(hash) {
    const receipt = await receiptOf(hash);
    if (!receipt || receipt.hash !== hash) return null;
    if (typeof receipt.successful !== 'boolean' || !Number.isInteger(receipt.ledger) || receipt.ledger <= 0) return null;
    if (!/^[0-9]+$/.test(String(receipt.fee_charged))) return null;
    // THE BID, read independently of whoever built the transaction: from the envelope the ledger itself keeps.
    // And THE SIGNED BYTES as the ledger keeps them, as one figure (envelopeDigest): what was written down before the
    // transaction left can be held against it.
    let feeBidStroops = null;
    let envelopeSha256 = null;
    try {
      const kept = TransactionBuilder.fromXDR(receipt.envelope_xdr, Networks.TESTNET);
      if (kept.hash().toString('hex') === hash) {
        feeBidStroops = String(kept.fee);
        envelopeSha256 = envelopeDigest(receipt.envelope_xdr);
      }
    } catch {
      feeBidStroops = null;
    }
    return { ledger: receipt.ledger, successful: receipt.successful, feeChargedStroops: String(receipt.fee_charged), feeBidStroops, envelopeSha256 };
  }

  /**
   * What the ledger itself records of a path payment, as public figures for the written record: who sent it to
   * whom, the XLM sent, the minimum it carried (destMin), the asset with its issuer, and what was delivered.
   * Read from the envelope the ledger keeps and from its operation record; the envelope itself is not returned.
   */
  async function ledgerPayment(hash) {
    const receipt = await receiptOf(hash);
    assert.equal(receipt?.successful, true);
    const tx = TransactionBuilder.fromXDR(receipt.envelope_xdr, Networks.TESTNET);
    assert.equal(tx.hash().toString('hex'), hash);
    assert.equal(tx.operations.length, 1);
    const op = tx.operations[0];
    assert.equal(op.type, 'pathPaymentStrictSend');
    return {
      ledger: receipt.ledger,
      source: tx.source,
      destination: op.destination,
      sendAsset: op.sendAsset.isNative() ? 'XLM' : op.sendAsset.code + ':' + op.sendAsset.issuer,
      sendAtomic: stroops(op.sendAmount).toString(),
      destMinAtomic: stroops(op.destMin).toString(),
      destAsset: op.destAsset.code + ':' + op.destAsset.issuer,
      deliveredAtomic: (await deliveredUsdc(hash)).toString(),
    };
  }

  async function setup() {
    if (live) assert.equal((await get(horizon)).network_passphrase, Networks.TESTNET);
    // A live run of host funding has three accounts of its own (organizer, operator, guest) and asks for no other:
    // the gift trial's recipient is not part of it. Every other run: as before.
    const liveHostFundingRun = live && hostFundingRun;
    const byRole = { owner, operator, scanner, usdcGuest, fickleGuest };
    for (const account of fundedRoles(live, hostFundingRun).map((role) => byRole[role])) {
      // Said before it is asked: from the first of these requests on, a Testnet run has used its trial.
      assert.ok(stopped() === null, 'nothing more is asked of the network: ' + stopped());
      beforeFunding?.(account);
      if (live) await get(friendbot + '/?addr=' + account);
      else sim.fund(account, stroops('10000'));
      // Horizon can index a just-funded account a moment after Friendbot answers.
      let funded = await balance(account);
      for (let i = 0; live && funded <= stroops('9') && i < 10; i++) {
        await pause(1000);
        funded = await balance(account);
      }
      assert.ok(funded > stroops('9'), 'Friendbot funded the wallet');
    }
    for (const absent of [pool, guest, giftee, ...(liveHostFundingRun ? [usdcGuest] : [])]) assert.equal(await balance(absent), 0n);
  }

  /**
   * Expect a set of payments [from, to, xlm, kind, memo?], run `send` (which
   * returns their hashes in the same order), then prove each one landed once:
   * the guard saw it, the ledger record matches the intent, and every
   * destination balance moved by exactly the expected amount.
   */
  async function transfer(label, intents, send) {
    assert.equal(expected.length, 0);
    for (const [from, to] of intents) assert.ok(allowed.has(from) && allowed.has(to));
    const destinations = [...new Set(intents.map(([, to]) => to))];
    const before = new Map(await Promise.all(destinations.map(async (to) => [to, await balance(to)])));
    const usdcBefore = new Map(await Promise.all(destinations.map(async (to) => [to, await usdcBalance(to)])));
    const usdcDelivered = new Map(destinations.map((to) => [to, 0n]));
    expected = [...intents];
    const hashes = [await send()].flat();
    assert.equal(expected.length, 0);
    assert.equal(refused, false);
    assert.equal(hashes.length, intents.length);
    for (const [k, intent] of intents.entries()) {
      const hash = hashes[k];
      assert.match(hash, HEX64);
      const receipt = await receiptOf(hash);
      assert.equal(receipt?.successful, true);
      assert.equal(receipt.hash, hash);
      const tx = TransactionBuilder.fromXDR(receipt.envelope_xdr, Networks.TESTNET);
      assert.equal(tx.hash().toString('hex'), hash);
      checkIntent(tx, ...intent);
      const [, to, , kind, , minReceive] = intent;
      if (kind === 'pathPaymentStrictSend') {
        const delivered = await deliveredUsdc(hash);
        assert.ok(delivered >= BigInt(minReceive), 'at least the promised minimum');
        usdcDelivered.set(to, usdcDelivered.get(to) + delivered);
      }
      if (live) receipts.push({ label: intents.length > 1 ? label + '-' + (k + 1) : label, hash, ledger: receipt.ledger, xlm: intent[2] });
    }
    for (const to of destinations) {
      const due = intents
        .filter(([, t, , kind]) => t === to && kind !== 'pathPaymentStrictSend')
        .reduce((sum, [, , amount]) => sum + stroops(amount), 0n);
      assert.equal((await balance(to)) - before.get(to), due);
      assert.equal((await usdcBalance(to)) - usdcBefore.get(to), usdcDelivered.get(to));
    }
  }

  /**
   * The guest adds a USDC trustline: a real changeTrust on Testnet (the guest's own transaction). In the
   * simulation `line` may shape it: { limit } in USDC stroops, { authorized: false }.
   */
  async function trust(keypair, line) {
    if (!live) return sim.trust(keypair.publicKey(), line);
    assert.equal(line, undefined);
    const server = new Horizon.Server(horizon);
    noRedirects(server);
    const tx = new TransactionBuilder(await server.loadAccount(keypair.publicKey()), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    })
      .addOperation(Operation.changeTrust({ asset: new Asset('USDC', process.env.USDC_ISSUER) }))
      .setTimeout(60)
      .build();
    tx.sign(keypair);
    // Not a payout, so not among the announced payments; checked on its own terms, counted and written down first.
    const signed = TransactionBuilder.fromXDR(tx.toXDR(), Networks.TESTNET);
    checkTrustline(signed, keypair.publicKey());
    const hashHex = signed.hash().toString('hex');
    aboutToForward({ kind: 'changeTrust', hash: hashHex, source: keypair.publicKey(), to: null }, signed);
    assert.equal(new URL(server.serverURL.toString()).origin, horizon);
    noRedirects(server);
    const result = await submit.call(server, tx);
    assert.equal(result.hash, hashHex);
    receipts.push({ label: 'usdc-trustline', hash: result.hash, ledger: result.ledger, xlm: '0' });
  }

  // ---- Host funding from USDC -------------------------------------------------------------------------------
  // The organizer's own transactions that are not a payment from one account to another: the trustline, and the two
  // exchanges of an account with itself (the setup purchase of USDC, and approval 1). On the simulated ledger always;
  // on Testnet only in a run that was started with the key of an approved procedure (fixture.mjs,
  // LIVE_HOST_FUNDING_KEY): without it each of the three refuses at its first line.
  const liveHostFunding = () => assert.ok(!live || liveHostFundingAllowed(), LIVE_HOST_FUNDING_REFUSED);

  /**
   * An account's own trustline for the pinned USDC, as a transaction on the simulated ledger (the recipient's trust()
   * above sets a line directly in simulation; this one is built, signed, checked and applied as a wallet's is). Not a
   * payment, so not among the announced ones: checked on its own terms (checkTrustline), counted against the ceiling
   * and written down before it is applied. Returns its hash.
   */
  async function ownTrustline(keypair) {
    liveHostFunding();
    const account = keypair.publicKey();
    assert.ok(allowed.has(account));
    assert.equal(expected.length, 0);
    const tx = new TransactionBuilder(await ownServer.loadAccount(account), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.changeTrust({ asset: new Asset('USDC', process.env.USDC_ISSUER) }))
      .setTimeout(60)
      .build();
    tx.sign(keypair);
    const signed = TransactionBuilder.fromXDR(tx.toXDR(), Networks.TESTNET);
    const hashHex = signed.hash().toString('hex');
    try {
      checkTrustline(signed, account);
      aboutToForward({ kind: 'changeTrust', hash: hashHex, source: account, to: null }, signed);
    } catch (e) {
      if (e instanceof assert.AssertionError) refused = true;
      throw e;
    }
    if (live) {
      // As the recipient's trustline of the gift trial: to Horizon Testnet's own address, no redirect followed, once.
      assert.equal(new URL(ownServer.serverURL.toString()).origin, horizon);
      noRedirects(ownServer);
      let result;
      try {
        result = await submit.call(ownServer, tx);
      } catch (e) {
        noteUnresolved(e, hashHex);
        throw e;
      }
      assert.equal(result.hash, hashHex);
      receipts.push({ label: 'organizer-trustline', hash: result.hash, ledger: result.ledger, xlm: '0' });
    } else {
      submissions.push({ hash: hashHex, to: null, fault: null });
      const applied = sim.apply(signed);
      assert.equal(applied.hash, hashHex);
    }
    // Read back from the ledger: the transaction succeeded, and the account now holds an empty, authorized line.
    assert.equal((await receiptOf(hashHex))?.successful, true);
    const held = live ? await get(horizon + '/accounts/' + account) : sim.account(account);
    const line = held.balances.find((b) => b.asset_code === 'USDC' && b.asset_issuer === process.env.USDC_ISSUER);
    assert.deepEqual([line?.balance, line?.is_authorized], ['0.0000000', true]);
    return hashHex;
  }

  /**
   * What the ledger itself records of a conversion (a strict-receive path payment), as public figures: from its
   * envelope who paid whom, in which asset, at most how much, for exactly how much XLM and by which route; from its
   * result what arrived and where; from its operation record what was really spent. The envelope is not returned.
   */
  async function ledgerConversion(hash) {
    liveHostFunding();
    const receipt = await receiptOf(hash);
    assert.equal(receipt?.successful, true);
    const tx = TransactionBuilder.fromXDR(receipt.envelope_xdr, Networks.TESTNET);
    assert.equal(tx.hash().toString('hex'), hash);
    assert.equal(tx.operations.length, 1);
    const op = tx.operations[0];
    assert.equal(op.type, 'pathPaymentStrictReceive');
    const result = xdr.TransactionResult.fromXDR(receipt.result_xdr, 'base64').result();
    assert.equal(result.switch().name, 'txSuccess');
    assert.equal(result.results().length, 1);
    const last = result.results()[0].tr().pathPaymentStrictReceiveResult().success().last();
    const records = (live ? await get(horizon + '/transactions/' + hash + '/operations') : sim.operationsOf(hash))._embedded.records;
    assert.equal(records.length, 1);
    const [record] = records;
    assert.deepEqual(
      [record.type, record.transaction_hash, record.transaction_successful, record.from, record.to],
      ['path_payment_strict_receive', hash, true, op.source ?? tx.source, op.destination],
    );
    return {
      ledger: receipt.ledger,
      source: tx.source,
      destination: op.destination,
      sendAsset: op.sendAsset.isNative() ? 'XLM' : op.sendAsset.code + ':' + op.sendAsset.issuer,
      sendMaxAtomic: stroops(op.sendMax).toString(),
      destAsset: op.destAsset.isNative() ? 'XLM' : op.destAsset.code + ':' + op.destAsset.issuer,
      destAtomic: stroops(op.destAmount).toString(),
      pathLength: op.path.length,
      receivedBy: StrKey.encodeEd25519PublicKey(last.destination().ed25519()),
      receivedAsset: last.asset().switch().name === 'assetTypeNative' ? 'XLM' : 'not XLM',
      receivedAtomic: last.amount().toString(),
      spentAtomic: stroops(record.source_amount).toString(),
      feeChargedStroops: String(receipt.fee_charged),
    };
  }

  /**
   * An account's exchange with itself: ONE path payment whose source and destination are the same account, expected
   * as [account, account, xlm, kind, null, minReceive, sendMax] and checked by the same guard as every submission.
   *   pathPaymentStrictSend     exactly xlm XLM for at least minReceive of the pinned USDC (the setup purchase);
   *   pathPaymentStrictReceive  the pinned USDC, at most sendMax, for exactly xlm XLM (approval 1).
   * Runs `send` (which returns the hash), then proves it from the ledger: the guard saw it, the record is that very
   * transaction and succeeded, it is the ONE transaction of the account that succeeded meanwhile, and the account's
   * two balances moved by exactly what the ledger says and by nothing else: the XLM by the amount and by every fee
   * the ledger charged the account meanwhile, the USDC by what was delivered or spent. A transaction that failed on
   * the ledger before the one that landed (a price that moved past the maximum) is a transaction too: its fee is
   * counted and it is returned under failedFirst, never hidden. Returns the figures.
   */
  async function exchange(label, intent, send) {
    liveHostFunding();
    assert.equal(typeof label, 'string');
    assert.equal(expected.length, 0);
    const [account, to, amount, kind, , minReceive = null, sendMax = null] = intent;
    assert.ok(allowed.has(account) && to === account);
    assert.ok(kind === 'pathPaymentStrictSend' || kind === 'pathPaymentStrictReceive');
    const before = { xlmAtomic: await balance(account), usdcAtomic: await usdcBalance(account) };
    const sentBefore = (await sentBy(account)).length;
    expected = [intent];
    const hash = await send();
    assert.equal(expected.length, 0);
    assert.equal(refused, false);
    assert.match(hash, HEX64);
    const receipt = await receiptOf(hash);
    assert.equal(receipt?.successful, true);
    assert.equal(receipt.hash, hash);
    const tx = TransactionBuilder.fromXDR(receipt.envelope_xdr, Networks.TESTNET);
    assert.equal(tx.hash().toString('hex'), hash);
    checkIntent(tx, ...intent);
    assert.match(String(receipt.fee_charged), /^[1-9][0-9]*$/);
    const fee = BigInt(receipt.fee_charged);
    // Everything the account sent meanwhile, from the ledger's own list with failed ones included.
    const sent = (await sentBy(account)).slice(sentBefore);
    assert.deepEqual(sent.filter((t) => t.successful).map((t) => t.hash), [hash]);
    const failedFirst = sent.filter((t) => !t.successful);
    const fees = sent.reduce((sum, t) => sum + BigInt(t.feeChargedStroops), 0n);
    const after = { xlmAtomic: await balance(account), usdcAtomic: await usdcBalance(account) };
    const figures = { hash, ledger: receipt.ledger, feeChargedStroops: fee.toString(), failedFirst, before, after };
    if (live) receipts.push({ label, hash, ledger: receipt.ledger, xlm: amount });
    if (kind === 'pathPaymentStrictSend') {
      const delivered = await deliveredUsdc(hash);
      assert.ok(delivered >= BigInt(minReceive), 'at least the minimum');
      assert.equal(after.xlmAtomic - before.xlmAtomic, -(stroops(amount) + fees));
      assert.equal(after.usdcAtomic - before.usdcAtomic, delivered);
      return { ...figures, xlmSpentAtomic: stroops(amount), usdcBoughtAtomic: delivered };
    }
    checkConversionCeiling(tx, conversionCeiling); // and once more on what the ledger holds
    const onLedger = await ledgerConversion(hash);
    const spent = BigInt(onLedger.spentAtomic);
    assert.deepEqual([onLedger.source, onLedger.destination, onLedger.receivedBy], [account, account, account]);
    assert.deepEqual([onLedger.receivedAsset, onLedger.receivedAtomic], ['XLM', stroops(amount).toString()]);
    assert.ok(spent > 0n && spent <= BigInt(sendMax), 'no more than the maximum');
    assert.equal(after.xlmAtomic - before.xlmAtomic, stroops(amount) - fees);
    assert.equal(before.usdcAtomic - after.usdcAtomic, spent);
    return { ...figures, xlmReceivedAtomic: stroops(amount), usdcSpentAtomic: spent, onLedger };
  }

  return {
    setup,
    transfer,
    ownTrustline,
    exchange,
    ledgerConversion,
    /**
     * For this harness's own unit tests of the guard: after a submission the guard REFUSED, the intent that was
     * announced for it stays announced. This forgets it, so that a second refusal can be shown on the same object.
     * Only once the guard has refused something: the run's final verification then fails whatever follows.
     */
    abandonAnnounced: () => {
      assert.equal(refused, true);
      expected = [];
    },
    /**
     * THE PAGE RUN of host funding: a transaction that the PAGE, in a browser this harness drives, is about to hand
     * to Horizon itself. The browser's request is held; its signed bytes come here and are settled exactly as a
     * submission of this process is (admit: an announced intent, the ceiling, the time limit, one signature of its
     * source), and further: it must be the very transaction the server reserved (`reservedHash`, written into the
     * record before the page could sign it; a hash covers the sequence number, the fee, the time limit, the memo and
     * every amount). The submission is counted and written down, and its permission is CONSUMED, before anything
     * leaves: the same bytes a second time are an unexpected transaction, also when the first outcome was never
     * learnt. Returns { hash, answer }: on the simulated ledger answer is what Horizon would answer, and the caller
     * hands that to the page; on Testnet answer is null and the caller has this harness CARRY the admitted
     * transaction to Horizon (browserCarry, below) and hands the page Horizon's answer. The browser's own request
     * never leaves in either case: a redirect cannot be followed by a request that is never sent.
     * A refusal throws, marks the run refused, and the caller aborts the request.
     */
    browserSubmission: (envelopeXdr, { reservedHash } = {}) => {
      try {
        assert.ok(hostFundingRun, 'a page submits in the host funding scenario only');
        if (live) liveHostFunding();
        assert.equal(typeof envelopeXdr, 'string');
        assert.match(String(reservedHash), HEX64);
        const signed = TransactionBuilder.fromXDR(envelopeXdr, Networks.TESTNET);
        assert.ok(!('innerTransaction' in signed), 'no fee bump');
        const { intent, from, to, hashHex, late, consume } = admit(signed);
        assert.equal(late, false);
        assert.equal(hashHex, reservedHash, 'the page submits the transaction the server reserved, and no other');
        assert.equal(signed.toEnvelope().toXDR('base64'), envelopeXdr, "the page's bytes are one transaction and nothing beside it");
        aboutToForward({ kind: intent[3], hash: hashHex, source: from, to }, signed, 'this harness, for the page');
        submissions.push({ hash: hashHex, to, fault: null });
        consume();
        if (live) return { hash: hashHex, answer: null };
        try {
          return { hash: hashHex, answer: { status: 200, body: sim.apply(signed) } };
        } catch (e) {
          if (Number.isInteger(e?.response?.status)) return { hash: hashHex, answer: { status: e.response.status, body: e.response.data ?? {} } };
          throw e;
        }
      } catch (e) {
        if (e instanceof assert.AssertionError) refused = true;
        throw e;
      }
    },
    /**
     * THE PAGE RUN ON TESTNET: carries to Horizon the ONE transaction that browserSubmission has just admitted for
     * the page (counted, written down, its permission consumed), by the very means every submission of this process
     * took on 28 December at 1:18 PM: the SDK's own client at Horizon Testnet's address, which follows no redirect
     * (noRedirects). Each admitted hash is carried once. Returns what Horizon answered, { status, body }, for the
     * caller to hand to the page; an answer that never came (a timeout, a redirect, a broken connection) throws, the
     * caller aborts the page's request, and the outcome is unknown until the ledger is read.
     */
    browserCarry: async (envelopeXdr, hash) => {
      assert.ok(live && hostFundingRun, 'a transaction is carried for a page on Testnet in the host funding scenario only');
      liveHostFunding();
      assert.match(String(hash), HEX64);
      assert.ok(submissions.some((one) => one.hash === hash), 'only a transaction that was admitted is carried');
      assert.ok(!carriedForThePage.has(hash), 'an admitted transaction is carried once');
      carriedForThePage.add(hash);
      // The halt is looked at once more, here, after the admission: an interruption in between leaves it unsent.
      assert.ok(stopped() === null, 'nothing more is forwarded: ' + stopped());
      assert.equal(new URL(ownServer.serverURL.toString()).origin, horizon);
      try {
        return await carryOnce(ownServer, submit, envelopeXdr, hash);
      } catch (e) {
        noteUnresolved(e, hash); // no answer came: the outcome is not known, and nothing more is forwarded
        throw e;
      }
    },
    /**
     * THE PAGE RUN: a READ the page is about to make of Horizon. It must be one of the reads this harness expects of
     * the application (the same list, without the two price questions, which no page asks); anything else is refused
     * and noted like any refused request. The read is then made HERE, by this harness's own reader (on Testnet: its
     * request to Horizon's address, which follows no redirect; on the simulated ledger: that ledger), and the answer
     * is returned for the caller to hand to the page: { status, headers, body }. The browser's own request never
     * leaves. After an interruption nothing more is read for a page.
     */
    browserRead: async (url) => {
      assert.ok(hostFundingRun, 'a page reads Horizon in the host funding scenario only');
      const u = new URL(String(url));
      if (u.origin !== new URL(process.env.HORIZON_URL).origin) throw unexpected('the page', addressOf(u));
      const route = horizonRead(u, { method: 'GET' }, true);
      if (route === 'paths' || route === 'paths-receive' || route === 'pool') throw unexpected('the page', addressOf(u));
      assert.ok(stopped() === null, 'nothing more is read for the page: ' + stopped());
      pageReads.push(route);
      const res = await horizonRead(u, { method: 'GET', signal: AbortSignal.timeout(35000) });
      return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: await res.text() };
    },
    /** THE PAGE RUN: which reads the page made of Horizon, by kind, in order. */
    pageReads: () => [...pageReads],
    /**
     * What the market gives now for exactly this much XLM, in USDC of the pinned issuer by the direct route only (an
     * empty path), in stroops: the best such answer of Horizon's strict-send question (on Testnet a read by this
     * harness itself, of Horizon Testnet's own address; in simulation the simulated book's). 0n when there is none.
     */
    /**
     * What exactly this much XLM costs now in USDC of the pinned issuer by the direct route only, in stroops: the
     * cheapest such answer to the very question the server asks for approval 1 (on Testnet a read by this harness
     * itself; in simulation the simulated book's). 0n when there is none.
     */
    usdcCostOf: async (xlmAmount) => {
      const wanted = stroops(String(xlmAmount));
      // On Testnet this question is the harness's own copy of the server's: only in the host funding run that holds
      // the key, and only for the amount this run converts.
      if (live) assert.ok(hostFundingRun && liveHostFundingAllowed() && livePriceQuestion('GET', xlm(wanted), conversionDue), LIVE_HOST_FUNDING_REFUSED);
      const query = new URLSearchParams({ source_assets: 'USDC:' + process.env.USDC_ISSUER, destination_amount: xlm(wanted), destination_asset_type: 'native' });
      const page = live ? await get(horizon + '/paths/strict-receive?' + query) : sim.strictReceivePaths(query);
      let cheapest = 0n;
      for (const r of page._embedded.records) {
        if (r.source_asset_type !== 'credit_alphanum4' || r.source_asset_code !== 'USDC' || r.source_asset_issuer !== process.env.USDC_ISSUER) continue;
        if (r.destination_asset_type !== 'native' || !Array.isArray(r.path) || r.path.length !== 0 || stroops(r.destination_amount) !== wanted) continue;
        const cost = stroops(r.source_amount);
        if (cost > 0n && (cheapest === 0n || cost < cheapest)) cheapest = cost;
      }
      return cheapest;
    },
    usdcFor: async (xlmAmount) => {
      // On Testnet: only in the host funding run that holds the key (the setup purchase's question).
      if (live) assert.ok(hostFundingRun && liveHostFundingAllowed(), LIVE_HOST_FUNDING_REFUSED);
      const query = new URLSearchParams({ source_asset_type: 'native', source_amount: String(xlmAmount), destination_assets: 'USDC:' + process.env.USDC_ISSUER });
      const page = live ? await get(horizon + '/paths/strict-send?' + query) : sim.strictSendPaths(query);
      let best = 0n;
      for (const r of page._embedded.records) {
        if (r.destination_asset_code !== 'USDC' || r.destination_asset_issuer !== process.env.USDC_ISSUER || r.source_asset_type !== 'native') continue;
        if (!Array.isArray(r.path) || r.path.length !== 0 || stroops(r.source_amount) !== stroops(String(xlmAmount))) continue;
        if (stroops(r.destination_amount) > best) best = stroops(r.destination_amount);
      }
      return best;
    },
    /**
     * What this run let out and what it refused: sealed (whether this is a sealed simulation), horizonUrl (the
     * address the server is given), closed (every closure of a sealed simulation is still in place, looked at now;
     * null when it is not sealed), sealedSdkMethods (the SDK methods replaced by a refusal) and refused (every
     * request that was not served, in order: { via, method, to }). A run that expects none compares refused with [].
     */
    outbound: () => ({
      sealed,
      horizonUrl: process.env.HORIZON_URL,
      closed: doors ? doors.closed() : null,
      sealedSdkMethods: doors ? [...doors.methods] : [],
      refused: refusedRequests.map((r) => ({ ...r })),
      acknowledged: acknowledgedRefusals,
    }),
    /**
     * For this harness's own unit tests of the seal, which cause refusals on purpose. Takes the refusals noted so far
     * out of what the final verification looks at ONLY when they are exactly the ones named: the same number, order,
     * way, method and address. Anything else throws and takes nothing. What was taken stays counted
     * (outbound().acknowledged), and a scenario's run requires that count to be 0: no run can pass by this.
     */
    acknowledgeRefused: (named) => {
      assert.ok(Array.isArray(named) && named.length > 0);
      assert.deepEqual(refusedRequests.map((r) => ({ ...r })), named);
      acknowledgedRefusals += refusedRequests.length;
      refusedRequests.length = 0;
    },
    balance,
    usdcBalance,
    deliveredUsdc,
    sequenceOf,
    sentBy,
    usdcCredits,
    feeOf,
    ledgerPayment,
    trust,
    /** Remove a trustline, as a guest might between claim and payout (simulation only). */
    untrust: (publicKey) => {
      assert.ok(!live);
      sim.untrust(publicKey);
    },
    /** Move the fixed XLM to USDC market: { rate } in USDC per XLM, { depth } in USDC stroops (simulation only). */
    setMarket: (next) => {
      assert.ok(!live);
      sim.setMarket(next);
    },
    messages,
    receipts,
    submissions,
    /** How many transactions have been handed to the network (or to the simulated one) so far. */
    forwarded: () => forwarded,
    /** On Testnet: the methods of the SDK's Horizon client that were told to follow no redirect, for every client of this process. */
    noRedirectFor: () => [...noRedirectFor],
    /** The hashes that were handed over and whose outcome the answer did not tell (stopOnUnresolved): after the first, nothing more is forwarded. */
    unresolved: () => [...unresolved],
    /** From now on nothing more is handed to the network, and no funding is asked for: every later attempt is refused and fails the run. */
    halt: (why) => {
      halted ??= String(why);
    },
    rejected: () => rejected,
    server: ownServer,
    /** Queue simulated faults for the next submissions (simulation only). */
    fault: (...modes) => {
      assert.ok(!live);
      faults.push(...modes);
    },
    /** Make every Horizon read fail, as if the network were unreachable (simulation only). */
    setOffline: (value) => {
      assert.ok(!live);
      offline = value;
    },
    /** The network's clock in milliseconds (the simulated network's own; on Testnet this machine's). */
    now,
    /**
     * Lets time pass on the network: at once on the simulated ledger, whose clock moves on (and with it
     * the reservation's, which is given the same clock); on Testnet by really waiting.
     */
    wait: async (seconds) => {
      if (live) await pause(seconds * 1000);
      else clock.advance(seconds);
    },
    /**
     * Every Horizon read the app has made, in order: 'transaction <hash>', 'operations <hash>',
     * 'account <id>', 'history <id>', 'ledger <number>', 'ledger-end', 'root', 'fees', 'paths' (a strict-send
     * price) and, in simulation, 'paths-receive' (the strict-receive price of host funding from USDC). A check
     * takes its length before a request and reads what was added. The harness's own reads are not in it.
     */
    reads,
    /**
     * A Horizon that lags (simulation only): from now on a transaction's hash and an account's history show
     * nothing from this ledger on, while the account itself, the ledgers and the root are answered from the
     * present. null: it has caught up.
     */
    lagFrom: (sequence) => {
      assert.ok(!live);
      sim.lagFrom(sequence);
    },
    /**
     * Announces that the harness is about to send this transaction past its time limit, as a wallet might
     * send a payment the host had left unsigned (simulation only). The send is then let through to the
     * ledger, which must refuse it with tx_too_late.
     */
    expectTooLate: (tx) => {
      assert.ok(!live);
      sentLate.add(tx.hash().toString('hex'));
    },
    /** Close an empty ledger at `seconds`, as if the network moved on (simulation only). */
    pinCloseTime: (seconds) => {
      assert.ok(!live);
      sim.pinCloseTime(seconds);
    },
    /** Close the next ledger, applying a held transaction if there is one (simulation only). */
    closeLedger: () => {
      assert.ok(!live);
      sim.closeNext();
    },
    /** The newest ledger: { sequence, closedAt } with closedAt in Unix seconds (simulation only). */
    newestLedger: () => {
      assert.ok(!live);
      return sim.newestLedger();
    },
    verify: () => {
      assert.equal(refused, false);
      assert.equal(expected.length, 0);
      assert.equal(faults.length, 0);
      // A run on Testnet ends with no request refused by the harness's reader: a read that was not expected is a
      // fault of the run, also where the app carried on after it.
      if (live) assert.deepEqual(refusedRequests, [], 'a request was refused by the reader in a run on Testnet');
      // A sealed simulation ends with every closure still in place and with no request refused on its way out.
      if (sealed) {
        assert.ok(doors && doors.closed(), 'a closure of the sealed simulation is no longer in place');
        assert.deepEqual(refusedRequests, [], 'a request was refused on its way out of a sealed simulation');
      }
    },
  };
}
