// Pure reconciliation of NovaGift's money: the database's per-event ledger
// against the distribution account's history on the Stellar ledger. No I/O:
// scripts/rig/ledger-check.mjs gathers the inputs and prints the result.
//
// Every amount is a BigInt of stroops (1 XLM = 10,000,000). The server's own
// summarizeFunding (server/src/lib/funding.ts) is passed in, so reserved,
// available and excess come from the same formulas the API uses. Two checks do
// not lean on the application's own logic at all:
//   spending   each event's recorded spending equals the sum of its non-refund
//              payout jobs, and every consumed ticket, redeemed pass and claimed
//              emailed gift has exactly one payout job, with no job that belongs
//              to none of them;
//   deposits   each recorded deposit is, on the ledger, one native payment from
//              the project owner (also its recorded source) to the distribution
//              account, with the event memo and the recorded amount: the shape
//              verifyDeposit in server/src/lib/funding.ts requires.
//
// Every successful incoming XLM payment that is not a recorded deposit is sorted
// into one of four kinds:
//   operator float      sent by the account that created the distribution account
//                       (seen in its own history) or by an account the caller
//                       names as the operator's, without a project's memo: one
//                       total, account.floatIn;
//   uncounted-deposit   carries a project's memo and passes the deposit rule (one
//                       native payment from that project's owner): a deposit the
//                       application would accept but has not counted yet;
//   refused-deposit     carries a project's memo, but the deposit rule refuses it
//                       (wrong sender or shape, or a muxed address of the owner or
//                       of the distribution account, which the application refuses);
//   stray               anything else: no memo, or a memo that is no project's.
// The last three are credited to no project. Each is listed in account.unmatched
// and has its own WARN row with sender, amount and hash; their sum
// (account.unrecordedIn) is apart from float and stays in the expected balance.
// A payment here is any operation that delivers XLM to the account: a payment,
// a path payment of either kind whose destination asset is XLM, and an account
// merge into it (which moves everything the merged account held).
import { FeeBumpTransaction, MuxedAccount, StrKey, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { formatXlm, toStroops } from './lib/horizon.mjs';

const sum = (values) => values.reduce((total, value) => total + value, 0n);

/** Signed amount for a balance sheet: "3 XLM", "-0.00002 XLM". */
export const xlmText = (stroops) => (stroops < 0n ? '-' + formatXlm(-stroops) : formatXlm(stroops));

/** The same for any classic asset (7 decimals, like XLM): "0.75 USDC". */
const assetText = (stroops, code) => xlmText(stroops).replace(/ XLM$/, ' ' + code);

const isMuxed = (address) => Boolean(address) && StrKey.isValidMed25519PublicKey(address);

/** A muxed (M...) address names its base account (G...). */
function baseAccount(address) {
  if (!isMuxed(address)) return address ?? null;
  return MuxedAccount.fromAddress(address, '0').baseAccount().accountId();
}

/** { [key]: address } when the envelope writes the address muxed, else nothing. */
const muxedAs = (key, address) => (isMuxed(address) ? { [key]: address } : {});

/**
 * What the operation's source spends: a payment's amount, a starting balance, a strict send's send
 * amount, and for an account merge everything the account held (merged: from its result).
 */
function operationAmount(op, merged) {
  if (op.type === 'payment') return toStroops(op.amount);
  if (op.type === 'createAccount') return toStroops(op.startingBalance);
  if (op.type === 'pathPaymentStrictSend') return toStroops(op.sendAmount);
  if (op.type === 'accountMerge') return merged ?? 0n;
  return 0n;
}

function isNativeSpend(op) {
  if (op.type === 'createAccount' || op.type === 'accountMerge') return true;
  if (op.type === 'payment') return op.asset.isNative();
  if (op.type === 'pathPaymentStrictSend') return op.sendAsset.isNative();
  return false;
}

/** Operation results from a transaction's result XDR (inside a fee bump too); [] when unreadable. */
function operationResults(resultXdr) {
  try {
    const result = xdr.TransactionResult.fromXDR(resultXdr, 'base64').result();
    const inner = result.switch().name.startsWith('txFeeBump') ? result.innerResultPair().result().result() : result;
    return inner.results();
  } catch {
    return [];
  }
}

/** What a strict-send path payment delivered, read from its result (the envelope only holds the minimum). */
function strictSendDelivered(result) {
  try {
    const value = result.tr().value();
    return value.switch().name === 'pathPaymentStrictSendSuccess' ? BigInt(value.success().last().amount().toString()) : null;
  } catch {
    return null;
  }
}

/** What an account merge moved to its destination: everything the source held, read from its result. */
function mergedBalance(result) {
  try {
    const value = result.tr().value();
    return value.switch().name === 'accountMergeSuccess' ? BigInt(value.sourceAccountBalance().toString()) : null;
  } catch {
    return null;
  }
}

const assetName = (asset) => (asset.isNative() ? 'XLM' : asset.getCode());

/**
 * What an operation delivers to its destination when that is not simply its amount, as
 * { deliveredAsset, delivered } (delivered null when a result that holds it cannot be read):
 *   a strict-send path payment   what the result says was delivered (the envelope only holds a minimum);
 *   a strict-receive one         exactly destAmount, which the envelope names;
 *   an account merge             everything the source held, in XLM, which only the result holds.
 */
function deliveryOf(op, result) {
  if (op.type === 'pathPaymentStrictSend') return { deliveredAsset: assetName(op.destAsset), delivered: strictSendDelivered(result) };
  if (op.type === 'pathPaymentStrictReceive') return { deliveredAsset: assetName(op.destAsset), delivered: toStroops(op.destAmount) };
  if (op.type === 'accountMerge') return { deliveredAsset: 'XLM', delivered: mergedBalance(result) };
  return {};
}

/**
 * One Horizon transaction record as the reconciliation sees it, decoded from its
 * envelope so no per-transaction operations request is needed. For a fee-bump
 * the operations are the inner transaction's and innerHash is its hash.
 *
 * Every source and destination is the account (G...) the money leaves or reaches.
 * Where the envelope writes a muxed (M...) address, that address is kept beside
 * it as muxedSource or muxedDestination: the money moves all the same, but the
 * application's deposit rule compares addresses as written and refuses it.
 */
export function decodeTransaction(record, networkPassphrase) {
  const envelope = TransactionBuilder.fromXDR(record.envelope_xdr, networkPassphrase);
  const tx = envelope instanceof FeeBumpTransaction ? envelope.innerTransaction : envelope;
  const results = operationResults(record.result_xdr);
  return {
    hash: record.hash,
    innerHash: record.inner_transaction?.hash ?? null,
    // The (inner) transaction's own source: who signed for the deposit.
    source: baseAccount(tx.source),
    ...muxedAs('muxedSource', tx.source),
    successful: record.successful === true,
    // Only a text memo can be a project's; memoType says what else the transaction carries (none, id, hash, return).
    memo: record.memo_type === 'text' ? record.memo ?? null : null,
    memoType: record.memo_type ?? 'none',
    feeCharged: BigInt(record.fee_charged ?? 0),
    feeAccount: baseAccount(record.fee_account ?? tx.source),
    ops: tx.operations.map((op, index) => {
      const delivery = deliveryOf(op, results[index]);
      return {
        type: op.type,
        source: baseAccount(op.source ?? tx.source),
        destination: baseAccount(op.destination ?? null),
        native: isNativeSpend(op),
        amount: operationAmount(op, delivery.delivered),
        ...delivery,
        ...muxedAs('muxedSource', op.source ?? tx.source),
        ...muxedAs('muxedDestination', op.destination),
      };
    }),
  };
}

/** The asset and amount an operation delivered to its destination: what it names as delivered, else its own amount. */
const deliveredBy = (op) => ('delivered' in op ? { asset: op.deliveredAsset, amount: op.delivered } : { asset: 'XLM', amount: op.amount });

const row = (id, status, detail) => ({ id, status, detail });

function indexTransactions(transactions) {
  const byHash = new Map();
  for (const tx of transactions) {
    byHash.set(tx.hash, tx);
    if (tx.innerHash) byHash.set(tx.innerHash, tx);
  }
  return byHash;
}

/**
 * verifyDeposit compares addresses as the envelope writes them, so a muxed (M...) address of the
 * right account is not that account to it. These say so, for a transaction's signer, a payment's
 * source and a payment's destination that name the right account through a muxed address.
 */
const ONLY_THE_ACCOUNT = ', and the application accepts only the account itself';
const muxedSigner = (tx, owner) => 'was signed by the muxed address ' + tx.muxedSource + ' of the project owner ' + owner + ONLY_THE_ACCOUNT;
const muxedPayer = (op, owner) => 'pays from the muxed address ' + op.muxedSource + ' of the project owner ' + owner + ONLY_THE_ACCOUNT;
const muxedPayee = (op) => 'pays the muxed address ' + op.muxedDestination + ' of the distribution account' + ONLY_THE_ACCOUNT;

/**
 * Why a recorded deposit does not match the ledger, or null when it does: the
 * shape server/src/lib/funding.ts verifyDeposit accepts (exactly one operation,
 * a payment, from the project owner, native, to the distribution account, with
 * the event memo, none of them through a muxed address), the recorded source,
 * and the recorded amount.
 */
export function depositProblem(deposit, event, tx, distribution) {
  if (!tx) return 'is not in the distribution account history';
  if (!tx.successful) return 'failed on the ledger';
  if (tx.ops.length !== 1 || tx.ops[0].type !== 'payment') {
    return 'has ' + tx.ops.length + ' operation(s) (' + tx.ops.map((op) => op.type).join(', ') + '), not the single payment the application accepts';
  }
  const [op] = tx.ops;
  if (!event.ownerWallet) return 'belongs to a project with no owner wallet, and the application records deposits only from the owner';
  if (deposit.source !== event.ownerWallet) return 'is recorded as from ' + (deposit.source ?? 'nobody') + ', not from the project owner ' + event.ownerWallet;
  if (tx.source && tx.source !== deposit.source) return 'was signed by ' + tx.source + ', but is recorded as from ' + deposit.source;
  if (tx.muxedSource) return muxedSigner(tx, event.ownerWallet);
  if (op.source !== deposit.source) return 'pays from ' + op.source + ', but is recorded as from ' + deposit.source;
  if (op.muxedSource) return muxedPayer(op, event.ownerWallet);
  if (op.source === distribution) return 'is the distribution account paying itself';
  if (op.destination !== distribution) return 'pays ' + (op.destination ?? 'nobody') + ', not the distribution account';
  if (op.muxedDestination) return muxedPayee(op);
  if (!op.native) return 'is not in XLM';
  if (tx.memo !== event.depositMemo) return 'does not carry the event memo';
  return op.amount === deposit.amountAtomic ? null : 'moved ' + xlmText(op.amount) + ', recorded as ' + xlmText(deposit.amountAtomic);
}

/**
 * Why a transaction nobody recorded is not a deposit the application would accept for this event,
 * or null when it is one: the rule of verifyDeposit in server/src/lib/funding.ts (exactly one
 * operation, a native payment, signed and paid by the project owner, to the distribution account,
 * with the event memo; a muxed address of the owner or of the distribution account is refused).
 */
export function depositRuleProblem(event, tx, distribution) {
  if (!tx.successful) return 'failed on the ledger';
  if (tx.ops.length !== 1 || tx.ops[0].type !== 'payment') {
    return 'has ' + tx.ops.length + ' operation(s) (' + tx.ops.map((op) => op.type).join(', ') + '), not the single payment the application accepts';
  }
  const [op] = tx.ops;
  const owner = event.ownerWallet;
  if (!owner) return 'belongs to a project with no owner wallet, and the application records deposits only from the owner';
  if (tx.source !== owner) return 'was signed by ' + (tx.source ?? 'nobody') + ', not by the project owner ' + owner;
  if (tx.muxedSource) return muxedSigner(tx, owner);
  if (op.source !== owner) return 'pays from ' + (op.source ?? 'nobody') + ', not from the project owner ' + owner;
  if (op.muxedSource) return muxedPayer(op, owner);
  if (op.source === distribution) return 'is the distribution account paying itself';
  if (op.destination !== distribution) return 'pays ' + (op.destination ?? 'nobody') + ', not the distribution account';
  if (op.muxedDestination) return muxedPayee(op);
  if (!op.native) return 'is not in XLM';
  if (tx.memo !== event.depositMemo) return 'does not carry the event memo';
  return null;
}

const shortId = (id) => (id && id.length > 12 ? id.slice(0, 12) + '...' : id ?? '?');

/**
 * The commitments the event made against the payout jobs that exist, without the
 * application's own summary: recorded spending = its non-refund payout jobs, and
 * every consumed claim (a used ticket, a redeemed pass, a claimed emailed gift)
 * has exactly one payout job, keyed as the server keys it (claimId), with no
 * payout job that belongs to none. A failed job still holds its commitment until
 * the host retries it: a warning, not a failure.
 */
export function commitmentChecks(event, jobs, claims) {
  const name = event.name;
  const checks = [];
  const payouts = jobs.filter((job) => job.sponsorType !== 'REFUND');
  const committed = sum(payouts.map((job) => job.amountAtomic));
  checks.push(committed === event.spentAtomic
    ? row('spending', 'PASS', name + ': recorded spending ' + xlmText(event.spentAtomic) + ' equals its ' + payouts.length + ' payout job(s)')
    : row('spending', 'FAIL', name + ': recorded spending is ' + xlmText(event.spentAtomic) + ', but its ' + payouts.length + ' payout job(s) total ' + xlmText(committed)));
  const byKey = new Map();
  for (const job of payouts) byKey.set(job.claimKey, [...(byKey.get(job.claimKey) ?? []), job]);
  const keys = new Set(claims.map((claim) => claim.key));
  const problems = [];
  for (const claim of claims) {
    const found = byKey.get(claim.key) ?? [];
    if (found.length === 0) problems.push(row('payout-job', 'FAIL', name + ': ' + claim.kind + ' ' + shortId(claim.key) + ' was consumed, but no payout job exists for it'));
    else if (found.length > 1) problems.push(row('payout-job', 'FAIL', name + ': ' + claim.kind + ' ' + shortId(claim.key) + ' has ' + found.length + ' payout jobs: ' + found.map((job) => job.id).join(', ')));
  }
  for (const job of payouts.filter((j) => !keys.has(j.claimKey))) {
    problems.push(row('payout-job', 'FAIL', name + ': payout job ' + job.id + ' belongs to no used ticket, redeemed pass or claimed gift of this event'));
  }
  checks.push(...problems);
  if (!problems.length) {
    const confirmed = payouts.filter((job) => job.confirmed).length;
    const failed = payouts.filter((job) => !job.confirmed && job.failed).length;
    const counts = Object.entries(claims.reduce((m, c) => ({ ...m, [c.kind]: (m[c.kind] ?? 0) + 1 }), {})).map(([kind, n]) => n + ' ' + kind + (n === 1 ? '' : 's'));
    checks.push(row('payout-job', 'PASS', claims.length
      ? name + ': ' + counts.join(', ') + '; each with exactly one payout job (' + confirmed + ' confirmed, ' + (payouts.length - confirmed - failed) + ' in flight, ' + failed + ' failed)'
      : name + ': nothing consumed, and no payout job'));
  }
  for (const job of payouts.filter((j) => !j.confirmed && j.failed)) checks.push(row('payout-job', 'WARN', name + ': payout job ' + job.id + ' failed and holds its commitment until the host retries it'));
  return checks;
}

/**
 * The payout's operation: from the distribution account to its recipient,
 * spending exactly the payout's XLM. A USDC gift is a strict-send path payment
 * whose send amount is that XLM.
 */
const paysJob = (op, job, distribution) =>
  op.source === distribution &&
  op.destination === job.recipient &&
  op.native &&
  op.amount === job.amountAtomic &&
  ['payment', 'createAccount', 'pathPaymentStrictSend'].includes(op.type);

/** The confirmed payout's operation on the ledger as { op }, or { problem } when there is none. */
function matchPayout(job, tx, distribution) {
  if (!job.txHash) return { problem: 'is confirmed without a transaction hash' };
  if (!tx) return { problem: 'is not in the distribution account history' };
  if (!tx.successful) return { problem: 'failed on the ledger' };
  const op = tx.ops.find((candidate) => paysJob(candidate, job, distribution));
  return op ? { op } : { problem: 'does not pay ' + xlmText(job.amountAtomic) + ' to ' + job.recipient };
}

/**
 * Where the payout's recorded delivery (asset, amount) disagrees with the ledger, or null. A path payment's amount is only in
 * its result, and the worker always records what it read there: without either one nobody knows what the guest received.
 */
function deliveryProblem(job, op) {
  const onLedger = deliveredBy(op);
  if (op.type === 'pathPaymentStrictSend') {
    if (typeof onLedger.amount !== 'bigint') return 'was paid as ' + onLedger.asset + ', and the ledger result that says how much arrived cannot be read';
    if (!job.deliveredAsset || typeof job.deliveredAmountAtomic !== 'bigint') {
      return 'has no complete record of what was delivered, and the ledger delivered ' + assetText(onLedger.amount, onLedger.asset);
    }
  }
  if (job.deliveredAsset && job.deliveredAsset !== onLedger.asset) {
    return 'is recorded as delivered in ' + job.deliveredAsset + ' but the ledger delivered ' + onLedger.asset;
  }
  if (job.deliveredAmountAtomic !== null && job.deliveredAmountAtomic !== undefined && job.deliveredAmountAtomic !== onLedger.amount) {
    return 'is recorded as ' + assetText(job.deliveredAmountAtomic, onLedger.asset) + ' delivered but the ledger delivered ' + assetText(onLedger.amount ?? 0n, onLedger.asset);
  }
  return null;
}

const SPONSOR_LABEL = { QR_EVENT: 'scan', CLAIM_PASS: 'saved spot', GIFT: 'gift', REFUND: 'refund' };

/** Database side and chain side of one event, with its balance sheet. */
function reconcileEvent(event, jobs, chainByHash, ctx) {
  const name = event.name;
  const checks = [];
  const deposited = sum(event.deposits.map((d) => d.amountAtomic));
  const payouts = jobs.filter((job) => job.sponsorType !== 'REFUND');
  const refunds = jobs.filter((job) => job.sponsorType === 'REFUND');
  const paidConfirmed = sum(payouts.filter((job) => job.confirmed).map((job) => job.amountAtomic));
  const refundRequested = sum(refunds.map((job) => job.amountAtomic));
  const refundConfirmed = sum(refunds.filter((job) => job.confirmed).map((job) => job.amountAtomic));

  checks.push(deposited === event.fundedAtomic
    ? row('funded', 'PASS', name + ': ' + event.deposits.length + ' deposit(s) total ' + xlmText(deposited) + ', as recorded')
    : row('funded', 'FAIL', name + ': deposits total ' + xlmText(deposited) + ' but the event records ' + xlmText(event.fundedAtomic)));
  checks.push(paidConfirmed === event.paidAtomic
    ? row('paid', 'PASS', name + ': ' + payouts.filter((job) => job.confirmed).length + ' confirmed payout(s) total ' + xlmText(paidConfirmed) + ', as recorded')
    : row('paid', 'FAIL', name + ': confirmed payouts total ' + xlmText(paidConfirmed) + ' but the event records ' + xlmText(event.paidAtomic)));
  if (refundRequested !== event.refundedAtomic) {
    checks.push(row('refunds', 'FAIL', name + ': refunds requested total ' + xlmText(refundRequested) + ' but the event records ' + xlmText(event.refundedAtomic)));
  } else if (refundConfirmed !== refundRequested) {
    checks.push(row('refunds', 'WARN', name + ': ' + xlmText(refundRequested - refundConfirmed) + ' refund requested, not yet confirmed on the ledger'));
  } else if (refunds.length) {
    checks.push(row('refunds', 'PASS', name + ': ' + xlmText(refundConfirmed) + ' refunded and confirmed'));
  }

  const funding = ctx.summarizeFunding(
    {
      eventId: event.id,
      poolSize: event.poolSize,
      amountAtomic: event.amountAtomic,
      fundedAtomic: event.fundedAtomic,
      paidAtomic: event.paidAtomic,
      refundedAtomic: event.refundedAtomic,
      committedAtomic: event.spentAtomic,
      passHeldAtomic: event.passHeldAtomic,
      depositMemo: event.depositMemo,
      deposits: [],
    },
    { distributionAddress: null, networkPassphrase: ctx.networkPassphrase, float: null },
  );
  const sheet = {
    funded: BigInt(funding.fundedAtomic),
    paid: BigInt(funding.paidAtomic),
    reserved: BigInt(funding.reservedAtomic),
    available: BigInt(funding.availableAtomic),
    excess: BigInt(funding.excessAtomic),
    refunded: BigInt(funding.refundedAtomic),
    refundRequested,
    refundConfirmed,
  };
  const identityHolds = sheet.funded === sheet.paid + sheet.reserved + sheet.available + sheet.excess + sheet.refunded;
  checks.push(identityHolds
    ? row('identity', 'PASS', name + ': funded = paid + reserved + available + excess + refunded')
    : row('identity', 'FAIL', name + ': funded ' + xlmText(sheet.funded) + ' does not equal paid + reserved + available + excess + refunded'));

  for (const deposit of event.deposits) {
    const problem = depositProblem(deposit, event, chainByHash.get(deposit.txHash), ctx.distribution);
    checks.push(problem
      ? row('deposit', 'FAIL', name + ': deposit ' + deposit.txHash.slice(0, 12) + ' ' + problem)
      : row('deposit', 'PASS', name + ': deposit ' + deposit.txHash.slice(0, 12) + ' of ' + xlmText(deposit.amountAtomic) + ' is on the ledger: one payment from the project owner, with the event memo'));
  }
  if (ctx.claims) checks.push(...commitmentChecks(event, jobs, ctx.claims.filter((claim) => claim.eventId === event.id)));
  const usdc = { gifts: 0, amount: 0n };
  for (const job of jobs.filter((j) => j.confirmed)) {
    const label = SPONSOR_LABEL[job.sponsorType] ?? 'payout';
    const { op, problem } = matchPayout(job, chainByHash.get(job.txHash), ctx.distribution);
    if (problem) {
      checks.push(row('payout', 'FAIL', name + ': ' + label + ' ' + job.id + ' ' + problem));
      continue;
    }
    const delivered = deliveredBy(op);
    const as = delivered.asset === 'XLM' ? '' : ' as ' + (typeof delivered.amount === 'bigint' ? assetText(delivered.amount, delivered.asset) : 'an unknown amount of ' + delivered.asset);
    checks.push(row('payout', 'PASS', name + ': ' + label + ' of ' + xlmText(job.amountAtomic) + as + ' to ' + job.recipient + ' is on the ledger'));
    const mismatch = deliveryProblem(job, op);
    if (mismatch) checks.push(row('delivered', 'FAIL', name + ': ' + label + ' ' + job.id + ' ' + mismatch));
    if (job.sponsorType !== 'REFUND' && delivered.asset === 'USDC') {
      usdc.gifts += 1;
      usdc.amount += delivered.amount ?? 0n;
    }
  }
  sheet.gifts = payouts.filter((job) => job.confirmed).length;
  sheet.usdcGifts = usdc.gifts;
  sheet.usdcDelivered = usdc.amount;
  return { id: event.id, name, kind: event.kind, sheet, identityHolds, checks };
}

/**
 * Whose payments are the operator's float: the accounts the caller names, and whoever created the
 * distribution account (a createAccount operation in its own history: Friendbot, in every rig mode).
 */
function floatSenders(transactions, distribution, operators) {
  const senders = new Set(operators);
  for (const tx of transactions) {
    if (!tx.successful) continue;
    for (const op of tx.ops) if (op.type === 'createAccount' && op.destination === distribution && op.source) senders.add(op.source);
  }
  return senders;
}

/**
 * One incoming XLM payment that is neither a recorded deposit nor float, as account.unmatched lists
 * it ({ kind, hash, source, amount, memo, eventId?, reason? }), and its row's words.
 */
function creditedToNoProject(tx, op, amount, event, distribution) {
  const entry = { hash: tx.hash, source: op.source, amount, memo: tx.memo ?? null };
  const head = 'credited to no project: ' + xlmText(amount) + ' from ' + (op.source ?? 'an unknown sender') + ' in ' + tx.hash;
  if (!event) {
    const memo = tx.memo ? 'with memo ' + tx.memo + ", which is no project's" : tx.memoType && !['none', 'text'].includes(tx.memoType) ? 'with a memo of type ' + tx.memoType : 'with no memo';
    return { entry: { kind: 'stray', ...entry }, text: head + ', ' + memo };
  }
  const project = event.name + ' (' + tx.memo + ')';
  const reason = depositRuleProblem(event, tx, distribution);
  if (reason) {
    return { entry: { kind: 'refused-deposit', ...entry, eventId: event.id, reason }, text: head + ', under the memo of ' + project + ' but not a deposit the application accepts: it ' + reason };
  }
  return { entry: { kind: 'uncounted-deposit', ...entry, eventId: event.id }, text: head + ', a deposit for ' + project + ' that the application would accept but has not counted yet' };
}

/**
 * Sorts every successful movement of XLM into or out of the distribution
 * account, and totals the fees it paid (failed transactions charge fees too).
 */
function classifyChain(transactions, { distribution, events, jobs, operators }) {
  const depositHashes = new Set(events.flatMap((e) => e.deposits.map((d) => d.txHash)));
  const eventByMemo = new Map(events.filter((e) => e.depositMemo).map((e) => [e.depositMemo, e]));
  const floatFrom = floatSenders(transactions, distribution, operators);
  const jobByHash = new Map(jobs.filter((job) => job.txHash).map((job) => [job.txHash, job]));
  const matchedJobs = new Set();
  const totals = { floatIn: 0n, depositIn: 0n, fees: 0n, paidOut: 0n, refundOut: 0n };
  const unexplained = [];
  const unmatched = [];
  const inFlight = [];

  for (const tx of transactions) {
    if (tx.feeAccount === distribution) totals.fees += tx.feeCharged;
    if (!tx.successful) continue;
    for (const op of tx.ops) {
      if (op.source === distribution && op.destination !== distribution) {
        const job = jobByHash.get(tx.hash) ?? jobByHash.get(tx.innerHash);
        if (job && !matchedJobs.has(job.id) && paysJob(op, job, distribution)) {
          matchedJobs.add(job.id);
          if (!job.confirmed) inFlight.push({ hash: tx.hash, jobId: job.id, amount: op.amount });
          else if (job.sponsorType === 'REFUND') totals.refundOut += op.amount;
          else totals.paidOut += op.amount;
        } else {
          unexplained.push({ hash: tx.hash, type: op.type, destination: op.destination, amount: op.native ? op.amount : 0n });
        }
      } else if (op.destination === distribution && op.source !== distribution) {
        const received = deliveredBy(op);
        if (received.asset !== 'XLM' || received.amount === null) continue; // only XLM counts in this account's balance
        if (!('delivered' in op) && !op.native) continue; // a plain payment in another asset
        const recorded = depositHashes.has(tx.hash) || (tx.innerHash && depositHashes.has(tx.innerHash));
        // A project's memo is never taken for float, whoever sent it: it is a deposit not counted yet, or a refused one.
        const event = tx.memo ? eventByMemo.get(tx.memo) : undefined;
        if (recorded) totals.depositIn += received.amount;
        else if (!event && floatFrom.has(op.source)) totals.floatIn += received.amount;
        else unmatched.push(creditedToNoProject(tx, op, received.amount, event, distribution));
      }
    }
  }
  return { totals, unexplained, unmatched, inFlight, floatSenders: [...floatFrom].sort() };
}

/**
 * The whole reconciliation. Input:
 *   distribution     the distribution account (G...)
 *   balance          its native balance on the ledger, or null when it does not exist
 *   events           [{ id, name, kind, ownerWallet, depositMemo, poolSize, amountAtomic, fundedAtomic, paidAtomic,
 *                       refundedAtomic, spentAtomic, passHeldAtomic, deposits: [{ txHash, source, amountAtomic }] }]
 *   jobs             payout and refund jobs: [{ id, eventId, sponsorType, recipient, amountAtomic, txHash, confirmed,
 *                       failed, claimKey }] (claimKey: the ticket, pass or event the job pays for)
 *   claims           optional: every consumed claim, [{ key, eventId, kind }] (a used ticket's id, or a redeemed
 *                       pass's id); with it the spending and payout-job checks run
 *   transactions     the account's history, decoded with decodeTransaction
 *   operators        optional: accounts (G...) whose payments into the distribution account are the operator's
 *                       float, besides the account that created it
 * Returns per-event sheets, the account reconciliation and every check row. account.unmatched lists every
 * incoming XLM payment credited to no project, and account.unrecordedIn is their sum.
 */
export function reconcileLedger(input, { summarizeFunding, networkPassphrase }) {
  const { distribution, events, jobs, transactions } = input;
  const chainByHash = indexTransactions(transactions);
  const ctx = { summarizeFunding, networkPassphrase, distribution, claims: input.claims ?? null };
  const sheets = events.map((event) => reconcileEvent(event, jobs.filter((job) => job.eventId === event.id), chainByHash, ctx));

  const { totals, unexplained, unmatched: noProject, inFlight, floatSenders: floatFrom } = classifyChain(transactions, { distribution, events, jobs, operators: input.operators ?? [] });
  const unmatched = noProject.map((payment) => payment.entry);
  const funded = sum(events.map((e) => e.fundedAtomic));
  const paid = sum(events.map((e) => e.paidAtomic));
  const refundsConfirmed = sum(sheets.map((s) => s.sheet.refundConfirmed));
  const unrecordedIn = sum(unmatched.map((u) => u.amount));
  const inFlightOut = sum(inFlight.map((f) => f.amount));
  const balance = input.balance ?? 0n;
  const expected = totals.floatIn + funded - paid - refundsConfirmed - totals.fees + unrecordedIn - inFlightOut;
  const account = {
    distribution,
    balance,
    floatIn: totals.floatIn,
    floatSenders: floatFrom,
    funded,
    paid,
    refundsConfirmed,
    fees: totals.fees,
    unrecordedIn,
    inFlightOut,
    expected,
    difference: balance - expected,
    unexplained,
    unmatched,
    inFlight,
  };

  const accountChecks = [
    ...unexplained.map((u) =>
      row('outflow', 'FAIL', 'unexplained ' + u.type + ' of ' + xlmText(u.amount) + ' to ' + (u.destination ?? 'no destination') + ' in ' + u.hash.slice(0, 12))),
    ...noProject.map((payment) => row('unrecorded', 'WARN', payment.text)),
    ...inFlight.map((f) =>
      row('in-flight', 'WARN', 'payout ' + f.jobId + ' of ' + xlmText(f.amount) + ' is on the ledger but not yet confirmed in the database')),
    account.difference === 0n
      ? row('balance', 'PASS', 'ledger balance ' + xlmText(balance) + ' equals the expected ' + xlmText(expected))
      : row('balance', 'FAIL', 'ledger balance ' + xlmText(balance) + ' differs from the expected ' + xlmText(expected) + ' by ' + xlmText(account.difference)),
  ];
  const eventIds = new Set(events.map((e) => e.id));
  const strays = input.claims ? jobs.filter((job) => !eventIds.has(job.eventId)) : [];
  const strayChecks = strays.map((job) => row('payout-job', 'FAIL', 'payout job ' + job.id + ' (' + (SPONSOR_LABEL[job.sponsorType] ?? 'payout') + ' of ' + xlmText(job.amountAtomic) + ') belongs to no event'));
  const checks = [...sheets.flatMap((s) => s.checks), ...strayChecks, ...accountChecks];
  return { events: sheets, account, checks, ok: checks.every((c) => c.status !== 'FAIL') };
}
