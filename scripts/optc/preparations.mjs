// Rebuild public preparation identities independently of the server. A wallet
// refusal has no transaction on the ledger to decode. Never serialize the body.
//
// Every amount, fee, result and state the rows hold is checked, also where nothing else reads it: a column
// that says something its row's state cannot say makes the record contradict itself, and the case is refused.
//
// A conversion's own transaction is its row of kind CONVERSION in EventDepositAttempt (hash, sequence,
// time limit, fee); the deposits that fund from it are the rows of kind DEPOSIT linked to it by
// conversionId, each with its own state: PREPARED (released, not yet seen on the ledger), VERIFIED
// (counted for the project), FAILED (included, fee charged, nothing moved) or EXPIRED (proven never to
// land). rig.mjs reads them as conversion.attempts, oldest first.
import {
  Account,
  Asset,
  BASE_FEE,
  Memo,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { check, fmt, parse } from './common.mjs';

const MAX = 9223372036854775807n;
const MAX_FEE = 4294967295n;
const FEE = BigInt(BASE_FEE);
// The result the server gives a transaction that can never land, because another one of the same account used
// its sequence number (server/src/lib/deposit-attempt.ts).
const SEQUENCE_TAKEN = 'sequence_taken';
const ROW_STATES = ['PREPARED', 'VERIFIED', 'FAILED', 'EXPIRED'];
// The state of a conversion's own row for each state of the conversion. A quote has no row.
const OWN_STATE = {
  PREPARED: 'PREPARED',
  EXPIRED: 'EXPIRED',
  FAILED: 'FAILED',
  CONVERTED: 'VERIFIED',
  COMPLETE: 'VERIFIED',
  CLOSED: 'VERIFIED',
};

/** The conversion's own transaction: its row of kind CONVERSION, or null while it is only a quote. */
export const conversionRow = (a) => a.attempts.find((row) => row.kind === 'CONVERSION') ?? null;
/** The deposits that fund from the conversion: its linked rows of kind DEPOSIT, oldest first. */
export const depositRows = (a) => a.attempts.filter((row) => row.kind === 'DEPOSIT');

function quoteTerms(a, policy) {
  const estimate = a.estimatedSourceAtomic;
  // The recorded estimate and tolerance are checked against the maximum that was signed, and one maximum
  // fits many pairs of them. The copy's own tolerance (its settings, rig.mjs policyOf) is the measure:
  // with it, the maximum fixes the estimate to the stroop.
  check(Number.isInteger(policy?.toleranceBps), 'missing conversion policy');
  check(a.toleranceBps === policy.toleranceBps, "conversion tolerance is not this copy's setting");
  check(
    typeof estimate === 'bigint' &&
      estimate > 0n &&
      Number.isInteger(a.toleranceBps) &&
      a.toleranceBps >= 0 &&
      a.toleranceBps <= 10000 &&
      (estimate * (10000n + BigInt(a.toleranceBps)) + 9999n) / 10000n === a.sendMaxAtomic &&
      a.destAtomic > 0n &&
      a.networkFeeAtomic === FEE &&
      a.depositFeeAtomic === FEE && // the fee of the payment after it, from the same reading
      a.expiresAt > a.quotedAt,
    'conversion estimate, fee or quote terms mismatch'
  );
}

const empty = (value) => value === null || value === undefined;
const timed = (value) => value instanceof Date && Number.isFinite(+value);
const belongs = (f, event, row, route) =>
  ['CONVERSION', 'DEPOSIT'].includes(row.kind) &&
  row.route === route &&
  ROW_STATES.includes(row.state) &&
  row.eventId === event.id &&
  row.ownerWallet === f.identities.host &&
  row.network === f.networkPassphrase &&
  typeof row.txHash === 'string' &&
  /^[a-f0-9]{64}$/.test(row.txHash);

/**
 * What a state allows in the columns of a result: ledger, fee charged, result, time. The values themselves are
 * compared with the ledger where the state has any. `taken`: another transaction used the row's number.
 */
function resultColumns(row, taken) {
  const settled = row.state === 'VERIFIED' || row.state === 'FAILED';
  check(
    settled === !empty(row.ledger) &&
      (settled || empty(row.feeChargedAtomic)) &&
      (row.state === 'FAILED'
        ? !empty(row.feeChargedAtomic) && !empty(row.resultCode)
        : empty(row.resultCode) || (row.state === 'EXPIRED' && row.resultCode === SEQUENCE_TAKEN && taken)) &&
      (row.state === 'PREPARED' ? empty(row.resolvedAt) : timed(row.resolvedAt)),
    row.state + ' ' + row.kind.toLowerCase() + ' row holds a ledger, fee, result or time its state cannot have'
  );
}

/** The same for the conversion itself. */
function conversionColumns(a) {
  const open = a.state === 'QUOTED' || a.state === 'PREPARED';
  const settled = !open && a.state !== 'EXPIRED';
  const converted = settled && a.state !== 'FAILED';
  check(
    settled === !empty(a.ledger) &&
      settled === !empty(a.feeChargedAtomic) &&
      (converted ? !empty(a.actualSourceAtomic) : empty(a.actualSourceAtomic) || a.actualSourceAtomic === 0n) &&
      (a.state === 'FAILED') === !empty(a.failureCode) &&
      (open ? empty(a.resolvedAt) : timed(a.resolvedAt)),
    a.state + ' conversion holds a ledger, amount, fee, failure or time its state cannot have'
  );
}

function rowsOf(f, event, a) {
  check(Array.isArray(a.attempts), 'missing reservation rows');
  for (const row of a.attempts)
    check(belongs(f, event, row, 'USDC'), 'reservation row does not belong to its conversion');
  check(a.attempts.filter((row) => row.kind === 'CONVERSION').length <= 1, 'duplicate conversion identity');
  return { own: conversionRow(a), deposits: depositRows(a) };
}

function checkIdentity(f, row, operation, entry, deposit = false) {
  const { sequence, validUntil: until, feeAtomic } = row;
  check(
    typeof sequence === 'bigint' &&
      sequence > 0n &&
      sequence <= MAX &&
      until instanceof Date &&
      +until > 0 &&
      +until % 1000 === 0 &&
      typeof feeAtomic === 'bigint' &&
      feeAtomic > 0n &&
      feeAtomic <= MAX_FEE,
    'invalid preparation sequence or validity time'
  );
  const maxTime = +until / 1000;
  if (entry)
    check(
      entry.sequence === sequence && entry.maxTime === BigInt(maxTime),
      'ledger ' + entry.ledger + ' preparation sequence or validity mismatch'
    );
  const builder = new TransactionBuilder(new Account(f.identities.host, String(sequence - 1n)), {
    fee: String(feeAtomic),
    networkPassphrase: f.networkPassphrase,
  })
    .setTimebounds(0, maxTime)
    .addOperation(operation);
  if (deposit) builder.addMemo(Memo.text(f.memo));
  check(builder.build().hash().toString('hex') === row.txHash, 'preparation identity mismatch');
}

/** A deposit row is the one native payment of its amount to the distribution account; a linked one comes after its conversion. */
function checkPayment(f, row, entry, linked) {
  check(
    typeof row.amountAtomic === 'bigint' &&
      row.amountAtomic > 0n &&
      (!linked || row.sequence > linked.own.sequence) &&
      (!entry ||
        (entry.kind === 'deposits' &&
          (!linked || entry.ledger > linked.a.ledger) &&
          parse(entry.item.amount) === row.amountAtomic)),
    'deposit terms or sequence mismatch'
  );
  const op = Operation.payment({
    destination: f.identities.distribution,
    asset: Asset.native(),
    amount: fmt(row.amountAtomic),
  });
  checkIdentity(f, row, op, entry, true);
}

/**
 * The app's own rows, against the ledger and against each other: what each payment funded from, and what was
 * released and never used.
 *
 * latest is the newest ledger of all, { sequence, closedAt }: an empty ledger adds no header to the
 * ledger file, so the file alone cannot show that a ledger closed after a time limit.
 * policy is what the copy's settings say about a conversion, { toleranceBps, quoteSeconds }.
 */
export function checkConversions(f, event, entries, state, latest, policy) {
  const byHash = new Map(entries.map((e) => [e.hash, e]));
  const attempts = new Map(); // a conversion's transaction hash -> the conversion
  const linked = new Map(); // a linked deposit row's hash -> its conversion's transaction hash
  const unusedSwaps = new Set();
  const unusedDeposits = new Set();
  const failed = new Set();
  const issued = new Set();
  const unused = (hash) => !state.transactions[hash] && !state.submissions[hash];
  // The final database read can follow a saved closing checkpoint. Expiry
  // may have been proved by a later idle close or a competing transaction.
  check(Number.isFinite(Date.parse(latest?.closedAt)), 'missing newest ledger');
  const taken = (sequence) => entries.some((e) => e.item.from === 'host' && e.sequence === sequence);
  const expired = (sequence, until) => Date.parse(latest.closedAt) > +until || taken(sequence);
  // What was still due, from the event's own size and the deposits counted before a ledger.
  const required = BigInt(event.poolSize) * event.amountAtomic;
  const dueBefore = (ledger) =>
    event.deposits.reduce((due, d) => (d.ledger < ledger ? due - d.amountAtomic : due), required);
  const credited = (row) =>
    event.deposits.some(
      (d) => d.txHash === row.txHash && d.amountAtomic === row.amountAtomic && d.ledger === row.ledger
    );

  /** One deposit row and its payment, if it has one. `from` is the conversion it funds from, or null. */
  function deposit(row, from) {
    check(!issued.has(row.txHash), 'duplicate deposit identity');
    issued.add(row.txHash);
    const payment = byHash.get(row.txHash);
    if (row.state === 'FAILED') {
      // A failed deposit's result is stored under its XDR name (paymentUnderfunded).
      check(
        payment?.kind === 'deposits' &&
          (!from || payment.ledger > from.a.ledger) &&
          payment.item.result !== 'success' &&
          row.ledger === payment.ledger &&
          row.feeChargedAtomic === parse(payment.item.feeXlm) &&
          row.resultCode === payment.resultName,
        'failed deposit fee or result mismatch'
      );
      failed.add(row.txHash);
    }
    if (row.state === 'EXPIRED')
      check(
        unused(row.txHash) && expired(row.sequence, row.validUntil),
        'expired deposit was applied, repeated or still valid'
      );
    checkPayment(f, row, payment, from);
    // Counted: its payment is on the ledger and the project was credited with exactly it. The server records
    // no fee for it; a fee that is there all the same is the ledger's.
    if (row.state === 'VERIFIED')
      check(
        payment?.item.result === 'success' &&
          row.ledger === payment.ledger &&
          credited(row) &&
          (empty(row.feeChargedAtomic) || row.feeChargedAtomic === parse(payment.item.feeXlm)),
        "VERIFIED deposit row without the project's credit, or with another fee than the ledger's"
      );
    return payment;
  }

  for (const a of event.conversions) {
    check(
      a.ownerWallet === f.identities.host &&
        a.issuer === f.identities.issuer &&
        a.network === f.networkPassphrase,
      'conversion owner, issuer or network mismatch'
    );
    quoteTerms(a, policy);
    const { own, deposits } = rowsOf(f, event, a);
    if (!own) {
      check(
        ['QUOTED', 'EXPIRED'].includes(a.state) && !deposits.length,
        'conversion missing transaction identity'
      );
      continue;
    }
    check(!attempts.has(own.txHash), 'duplicate conversion identity');
    attempts.set(own.txHash, a);
    check(
      own.state === OWN_STATE[a.state] &&
        own.amountAtomic === a.destAtomic &&
        own.feeAtomic === a.networkFeeAtomic,
      'conversion row contradicts its conversion'
    );
    // The transaction's time limit is the guarantee that an expired quote cannot be converted: it ends
    // before the quote does (the server takes the last whole second before the quote's end).
    check(+own.validUntil < +a.expiresAt, "quote expires before its transaction's time limit");
    const entry = byHash.get(own.txHash);
    const op = Operation.pathPaymentStrictReceive({
      source: f.identities.host,
      destination: f.identities.host,
      sendAsset: new Asset('USDC', f.identities.issuer),
      sendMax: fmt(a.sendMaxAtomic),
      destAsset: Asset.native(),
      destAmount: fmt(a.destAtomic),
      path: [],
    });
    checkIdentity(f, own, op, entry);
    if (!entry) {
      check(
        (a.state === 'PREPARED' ||
          (a.state === 'EXPIRED' && expired(own.sequence, own.validUntil))) &&
          unused(own.txHash) &&
          !deposits.length,
        'stored conversion missing on ledger or invalid expiry'
      );
      unusedSwaps.add(own.txHash);
      continue;
    }
    const { item, ledger } = entry;
    check(
      entry.kind === 'swapAttempts' &&
        item.assetIn === 'USDC@rig' &&
        a.destAtomic === parse(item.exactOut) &&
        a.sendMaxAtomic === parse(item.maxIn),
      'ledger ' + ledger + ' conversion terms mismatch'
    );
    if (a.state === 'PREPARED') {
      check(!deposits.length, 'conversion is not ready for payment or a receipt');
      continue;
    }
    check(
      a.ledger === ledger &&
        a.feeChargedAtomic === parse(item.feeXlm) &&
        own.ledger === ledger &&
        own.feeChargedAtomic === a.feeChargedAtomic,
      'ledger ' + ledger + ' conversion fee or ledger mismatch'
    );
    if (item.result !== 'success') {
      // Horizon's name for the result, as the server stores it for a failed conversion.
      const code = entry.horizonName;
      check(
        a.state === 'FAILED' && a.failureCode === code && own.resultCode === code && !deposits.length,
        'ledger ' + ledger + ' failure mismatch'
      );
      continue;
    }
    check(
      ['CONVERTED', 'CLOSED', 'COMPLETE'].includes(a.state) &&
        a.actualSourceAtomic === parse(item.spent),
      'ledger ' + ledger + ' conversion state or actual spend mismatch'
    );
    let paying = null; // the deposit a second approval stands on: released, or counted
    let verified = 0;
    for (const row of deposits) {
      linked.set(row.txHash, own.txHash);
      const payment = deposit(row, { a, own });
      if (row.state === 'EXPIRED') unusedDeposits.add(own.txHash);
      if (row.state === 'EXPIRED' || row.state === 'FAILED') continue;
      check(!paying, 'duplicate deposit identity');
      paying = row;
      if (row.state === 'VERIFIED') {
        // The recording of a deposit completes the conversion it funds from, in the same transaction.
        check(a.state === 'COMPLETE', 'linked VERIFIED deposit while its conversion is not COMPLETE');
        verified++;
      } else if (!payment) {
        check(a.state === 'CONVERTED' && unused(row.txHash), 'missing issued deposit');
        unusedDeposits.add(own.txHash);
      }
    }
    // And the other way round: nothing but a counted deposit that funds from it completes a conversion.
    if (a.state === 'COMPLETE')
      check(verified === 1, 'conversion is COMPLETE without a linked VERIFIED deposit row');
  }
  let converted = false;
  for (const entry of entries) {
    if (entry.kind === 'swapAttempts') {
      check(attempts.has(entry.hash), 'conversion lacks server preparation');
      if (entry.item.result === 'success') converted = true;
    }
    if (converted && entry.kind === 'deposits' && entry.item.result !== 'success')
      check(failed.has(entry.hash), 'missing failed deposit history');
  }

  // Every other transaction the app released for this event: the deposits that name no conversion.
  const rows = event.depositAttempts;
  check(Array.isArray(rows), 'missing reservation rows');
  const named = (list) => list.map((row) => row.txHash).sort().join();
  check(
    named(rows.filter((row) => !empty(row.conversionId))) === named(event.conversions.flatMap((a) => a.attempts)),
    'a reservation row is linked to a conversion that is not of this event'
  );
  for (const row of rows.filter((r) => empty(r.conversionId))) {
    check(
      row.kind === 'DEPOSIT' && belongs(f, event, row, 'XLM'),
      'reservation row without a conversion is not a plain deposit of this event'
    );
    const payment = deposit(row, null);
    // A deposit the app releases while a conversion waits for it funds from that conversion, and says so.
    for (const a of payment ? event.conversions : [])
      check(
        !['CONVERTED', 'COMPLETE', 'CLOSED'].includes(a.state) ||
          a.ledger > payment.ledger ||
          depositRows(a).some((d) => d.state === 'VERIFIED' && d.ledger < payment.ledger),
        'ledger ' + payment.ledger + ' deposit released after a conversion is not linked to it'
      );
  }
  for (const row of rows)
    check(
      row.state === 'VERIFIED' || !event.deposits.some((d) => d.txHash === row.txHash),
      'credited deposit whose reservation is not VERIFIED'
    );

  // Last, what the columns of a result may hold at all in each state, and what each quote was for.
  for (const row of rows) resultColumns(row, taken(row.sequence));
  for (const a of event.conversions) {
    for (const row of a.attempts) resultColumns(row, taken(row.sequence));
    conversionColumns(a);
    // The server closes a converted attempt only when the event needs nothing more, or has ended.
    check(
      a.state !== 'CLOSED' || event.project.status === 'ENDED' || event.fundedAtomic >= required,
      'conversion is CLOSED while the event still needs its XLM'
    );
    check(+a.expiresAt - +a.quotedAt === policy.quoteSeconds * 1000, "the quote did not live as long as this copy's setting says");
    const landed = byHash.get(conversionRow(a)?.txHash)?.ledger;
    const dues = landed
      ? [dueBefore(landed)]
      : [f.opening.ledger + 1, ...event.deposits.map((d) => d.ledger + 1)].map(dueBefore);
    check(dues.includes(a.destAtomic), 'the quote is not for the XLM the event still needed');
  }
  return { attempts, linked, released: new Set([...attempts.keys(), ...issued]), unusedSwaps, unusedDeposits };
}
