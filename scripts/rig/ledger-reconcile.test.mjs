import test from 'node:test';
import assert from 'node:assert/strict';
import { tsImport } from 'tsx/esm/api';
import { Account, Asset, Keypair, Memo, MuxedAccount, Networks, Operation, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { commitmentChecks, decodeTransaction, depositProblem, depositRuleProblem, reconcileLedger, xlmText } from './ledger-reconcile.mjs';

// The server's own formulas, exactly as the CLI uses them.
const { summarizeFunding } = await tsImport('../../server/src/lib/funding.ts', import.meta.url);
const deps = { summarizeFunding, networkPassphrase: Networks.TESTNET };

const XLM = 10_000_000n;
const FEE = 100n;
const D = Keypair.random().publicKey(); // distribution
const HOST = Keypair.random().publicKey();
const GUEST = Keypair.random().publicKey();
const FRIENDBOT = Keypair.random().publicKey();
const STRANGER = Keypair.random().publicKey();
const MEMO = 'NG-ABCDEFGHJK';
const hash = (n) => String(n).padStart(64, '0');

const tx = (n, { source, memo = null, ops, successful = true }) => ({
  hash: hash(n),
  innerHash: null,
  source,
  successful,
  memo,
  feeCharged: FEE * BigInt(ops.length),
  feeAccount: source,
  ops: ops.map((op) => ({ native: true, source, ...op })),
});
const pay = (destination, xlm) => ({ type: 'payment', destination, amount: BigInt(xlm * 10) * XLM / 10n });
const create = (destination, xlm) => ({ type: 'createAccount', destination, amount: BigInt(xlm) * XLM });

/** Volunteer Night: 2 gifts of 3 XLM, funded with 6 XLM, one gift paid to an existing guest. */
function balancedLedger() {
  const event = {
    id: 'ev1', name: 'Volunteer Night', kind: 'QR event, POOL', ownerWallet: HOST, depositMemo: MEMO, poolSize: 2, amountAtomic: 3n * XLM,
    fundedAtomic: 6n * XLM, paidAtomic: 3n * XLM, refundedAtomic: 0n, spentAtomic: 3n * XLM, passHeldAtomic: 0n,
    deposits: [{ txHash: hash(1), source: HOST, amountAtomic: 6n * XLM }],
  };
  const jobs = [{ id: 'job-scan', eventId: 'ev1', sponsorType: 'QR_EVENT', recipient: GUEST, amountAtomic: 3n * XLM, txHash: hash(2), confirmed: true, claimKey: 'code-1' }];
  const claims = [{ key: 'code-1', eventId: 'ev1', kind: 'used ticket' }];
  const transactions = [
    tx(0, { source: FRIENDBOT, ops: [create(D, 10000)] }),
    tx(1, { source: HOST, memo: MEMO, ops: [pay(D, 6)] }),
    tx(2, { source: D, ops: [pay(GUEST, 3)] }),
  ];
  return { distribution: D, balance: 10003n * XLM - FEE, events: [event], jobs, claims, transactions };
}

const statuses = (report, id) => report.checks.filter((c) => c.id === id).map((c) => c.status);
const failures = (report) => report.checks.filter((c) => c.status === 'FAIL');

test('a balanced ledger passes every check, with the sheet the server would show', () => {
  const report = reconcileLedger(balancedLedger(), deps);
  assert.deepEqual(failures(report), []);
  assert.equal(report.ok, true);
  assert.equal(report.events[0].sheet.usdcGifts, 0, 'a rig that never used USDC');
  assert.equal(report.events[0].sheet.gifts, 1);
  const [{ sheet, identityHolds }] = report.events;
  assert.deepEqual(
    Object.fromEntries(['funded', 'paid', 'reserved', 'available', 'excess', 'refunded'].map((k) => [k, xlmText(sheet[k])])),
    { funded: '6 XLM', paid: '3 XLM', reserved: '0 XLM', available: '3 XLM', excess: '0 XLM', refunded: '0 XLM' },
  );
  assert.equal(identityHolds, true);
  assert.equal(report.account.floatIn, 10000n * XLM);
  assert.equal(report.account.fees, FEE);
  assert.equal(report.account.difference, 0n);
  assert.deepEqual(statuses(report, 'deposit'), ['PASS']);
  assert.deepEqual(statuses(report, 'payout'), ['PASS']);
});

test('a confirmed payout the ledger does not have fails', () => {
  const ledger = balancedLedger();
  ledger.transactions.pop();
  ledger.balance = 10003n * XLM;
  const report = reconcileLedger(ledger, deps);
  assert.equal(report.ok, false);
  assert.match(failures(report)[0].detail, /scan job-scan is not in the distribution account history/);
});

test('an outflow the database does not know fails, and shows in the balance difference', () => {
  const ledger = balancedLedger();
  ledger.transactions.push(tx(3, { source: D, ops: [pay(STRANGER, 1)] }));
  ledger.balance -= 1n * XLM + FEE;
  const report = reconcileLedger(ledger, deps);
  assert.deepEqual(statuses(report, 'outflow'), ['FAIL']);
  assert.match(report.checks.find((c) => c.id === 'outflow').detail, new RegExp('payment of 1 XLM to ' + STRANGER));
  assert.equal(report.account.difference, -1n * XLM);
  assert.deepEqual(statuses(report, 'balance'), ['FAIL']);
});

test('a deposit recorded with the wrong amount fails', () => {
  const ledger = balancedLedger();
  ledger.transactions[1] = tx(1, { source: HOST, memo: MEMO, ops: [pay(D, 5)] });
  ledger.balance -= 1n * XLM;
  const report = reconcileLedger(ledger, deps);
  assert.match(report.checks.find((c) => c.id === 'deposit').detail, /moved 5 XLM, recorded as 6 XLM/);
  assert.equal(report.account.difference, -1n * XLM);
  assert.equal(report.ok, false);
});

test('a deposit without the event memo fails', () => {
  const ledger = balancedLedger();
  ledger.transactions[1] = tx(1, { source: HOST, memo: 'NG-SOMEONEELS', ops: [pay(D, 6)] });
  const report = reconcileLedger(ledger, deps);
  assert.match(report.checks.find((c) => c.id === 'deposit').detail, /does not carry the event memo/);
});

test('a refund requested but not yet confirmed is a warning; once it lands everything passes', () => {
  const ledger = balancedLedger();
  ledger.events[0].refundedAtomic = 3n * XLM;
  ledger.jobs.push({ id: 'job-refund', eventId: 'ev1', sponsorType: 'REFUND', recipient: HOST, amountAtomic: 3n * XLM, txHash: null, confirmed: false });
  const pending = reconcileLedger(ledger, deps);
  assert.deepEqual(statuses(pending, 'refunds'), ['WARN']);
  assert.equal(pending.events[0].identityHolds, true);
  assert.equal(pending.events[0].sheet.refundRequested, 3n * XLM);
  assert.equal(pending.events[0].sheet.refundConfirmed, 0n);
  assert.equal(pending.account.difference, 0n, 'the refund is still in the account');
  assert.equal(pending.ok, true);

  Object.assign(ledger.jobs[1], { txHash: hash(4), confirmed: true });
  ledger.transactions.push(tx(4, { source: D, ops: [pay(HOST, 3)] }));
  ledger.balance -= 3n * XLM + FEE;
  const landed = reconcileLedger(ledger, deps);
  assert.deepEqual(statuses(landed, 'refunds'), ['PASS']);
  assert.deepEqual(failures(landed), []);
});

test('a refunded total that disagrees with the refund jobs fails', () => {
  const ledger = balancedLedger();
  ledger.events[0].refundedAtomic = 1n * XLM;
  assert.deepEqual(statuses(reconcileLedger(ledger, deps), 'refunds'), ['FAIL']);
});

test('an unrecorded incoming payment with one of our memos is information, not a failure', () => {
  const ledger = balancedLedger();
  ledger.transactions.push(tx(5, { source: HOST, memo: 'NG-ZZZZZZZZZZ', ops: [pay(D, 2)] }));
  ledger.balance += 2n * XLM;
  const report = reconcileLedger(ledger, deps);
  assert.deepEqual(statuses(report, 'unrecorded'), ['WARN']);
  assert.equal(report.account.unrecordedIn, 2n * XLM);
  assert.equal(report.account.difference, 0n);
  assert.equal(report.ok, true);
});

test('a payout on the ledger that the database has not confirmed yet is in flight, not unexplained', () => {
  const ledger = balancedLedger();
  ledger.jobs[0].confirmed = false;
  ledger.events[0].paidAtomic = 0n;
  const report = reconcileLedger(ledger, deps);
  assert.deepEqual(statuses(report, 'in-flight'), ['WARN']);
  assert.deepEqual(statuses(report, 'outflow'), []);
  assert.equal(report.account.difference, 0n);
});

test('a database total out of line with its rows fails, and so does a broken identity', () => {
  const ledger = balancedLedger();
  ledger.events[0].fundedAtomic = 7n * XLM;
  ledger.events[0].passHeldAtomic = 9n * XLM;
  const report = reconcileLedger(ledger, deps);
  assert.deepEqual(statuses(report, 'funded'), ['FAIL']);
  assert.deepEqual(statuses(report, 'identity'), ['FAIL']);
  assert.equal(report.account.difference, -1n * XLM);
});

test('failed transactions only cost fees, and the fees the account pays are counted', () => {
  const ledger = balancedLedger();
  ledger.transactions.push(tx(6, { source: D, successful: false, ops: [pay(GUEST, 3)] }));
  ledger.balance -= FEE;
  const report = reconcileLedger(ledger, deps);
  assert.equal(report.account.fees, 2n * FEE);
  assert.deepEqual(failures(report), []);
});

/** The second gift, delivered as USDC: the distribution account path-pays 3 XLM and the guest receives 0.75 USDC. */
function withUsdcGift(ledger, { delivered = 7_500_000n, recorded = { deliveredAsset: 'USDC', deliveredAmountAtomic: 7_500_000n } } = {}) {
  const guest2 = Keypair.random().publicKey();
  Object.assign(ledger.events[0], { paidAtomic: 6n * XLM, spentAtomic: 6n * XLM });
  ledger.jobs.push({ id: 'job-usdc', eventId: 'ev1', sponsorType: 'CLAIM_PASS', recipient: guest2, amountAtomic: 3n * XLM, txHash: hash(7), confirmed: true, claimKey: 'pass-1', ...recorded });
  ledger.claims.push({ key: 'pass-1', eventId: 'ev1', kind: 'redeemed pass' });
  ledger.transactions.push(tx(7, { source: D, ops: [{ type: 'pathPaymentStrictSend', destination: guest2, amount: 3n * XLM, deliveredAsset: 'USDC', delivered }] }));
  ledger.balance -= 3n * XLM + FEE;
  return guest2;
}

test('a USDC gift is a path payment of exactly the payout XLM: a known outflow, counted on the sheet', () => {
  const ledger = balancedLedger();
  withUsdcGift(ledger);
  const report = reconcileLedger(ledger, deps);
  assert.deepEqual(failures(report), []);
  assert.equal(report.events[0].sheet.usdcGifts, 1);
  assert.equal(report.events[0].sheet.gifts, 2);
  assert.equal(report.events[0].sheet.usdcDelivered, 7_500_000n);
  assert.match(report.checks.filter((c) => c.id === 'payout')[1].detail, /saved spot of 3 XLM as 0\.75 USDC/);
  assert.equal(report.account.difference, 0n);
});

test('a path payment spending a different XLM amount is not the payout: payout and outflow both fail', () => {
  const ledger = balancedLedger();
  const guest2 = withUsdcGift(ledger);
  ledger.transactions.at(-1).ops[0] = { type: 'pathPaymentStrictSend', source: D, destination: guest2, native: true, amount: 4n * XLM, deliveredAsset: 'USDC', delivered: 1n * XLM };
  ledger.balance -= 1n * XLM;
  const report = reconcileLedger(ledger, deps);
  assert.match(failures(report).find((c) => c.id === 'payout').detail, /does not pay 3 XLM/);
  assert.match(failures(report).find((c) => c.id === 'outflow').detail, /pathPaymentStrictSend of 4 XLM/);
});

test('a delivery recorded differently from the ledger fails: wrong asset or wrong USDC amount', () => {
  const wrongAsset = balancedLedger();
  wrongAsset.jobs[0].deliveredAsset = 'USDC';
  assert.match(failures(reconcileLedger(wrongAsset, deps))[0].detail, /recorded as delivered in USDC but the ledger delivered XLM/);

  const wrongAmount = balancedLedger();
  withUsdcGift(wrongAmount, { delivered: 7_000_000n });
  assert.match(failures(reconcileLedger(wrongAmount, deps))[0].detail, /recorded as 0\.75 USDC delivered but the ledger delivered 0\.7 USDC/);
});

test('a USDC gift without evidence of what arrived fails: no record, half a record, or a ledger result that cannot be read', () => {
  const failed = (options) => {
    const ledger = balancedLedger();
    withUsdcGift(ledger, options);
    const report = reconcileLedger(ledger, deps);
    assert.equal(report.ok, false);
    assert.deepEqual(failures(report).map((c) => c.id), ['delivered'], 'the money balances all the same');
    return { detail: failures(report)[0].detail, paid: report.checks.filter((c) => c.id === 'payout')[1].detail };
  };
  for (const recorded of [
    {},
    { deliveredAsset: null, deliveredAmountAtomic: null }, // as ledger-check.mjs hands over a payout without a record
    { deliveredAsset: 'USDC', deliveredAmountAtomic: null },
    { deliveredAsset: null, deliveredAmountAtomic: 7_500_000n },
  ]) assert.match(failed({ recorded }).detail, /saved spot job-usdc has no complete record of what was delivered, and the ledger delivered 0\.75 USDC$/);
  for (const recorded of [{}, { deliveredAsset: 'USDC', deliveredAmountAtomic: 7_500_000n }]) {
    const { detail, paid } = failed({ delivered: null, recorded });
    assert.match(detail, /saved spot job-usdc was paid as USDC, and the ledger result that says how much arrived cannot be read$/);
    assert.match(paid, /as an unknown amount of USDC/, 'and not as 0 USDC');
  }
  // A gift in XLM needs neither: its payment says itself what arrives.
  assert.deepEqual(failures(reconcileLedger(balancedLedger(), deps)), []);
});

test('an XLM fallback after a USDC request matches a plain payment', () => {
  const ledger = balancedLedger();
  Object.assign(ledger.jobs[0], { deliveredAsset: 'XLM', deliveredAmountAtomic: 3n * XLM });
  const report = reconcileLedger(ledger, deps);
  assert.deepEqual(failures(report), []);
  assert.equal(report.events[0].sheet.usdcGifts, 0);
});

test('decodes a real envelope: memo, fee payer, operations, and a muxed destination', () => {
  const host = Keypair.random();
  const muxed = new MuxedAccount(new Account(D, '0'), '7').accountId();
  const built = new TransactionBuilder(new Account(host.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: muxed, asset: Asset.native(), amount: '6' }))
    .addMemo(Memo.text(MEMO))
    .setTimeout(30)
    .build();
  built.sign(host);
  const record = {
    hash: built.hash().toString('hex'), successful: true, memo_type: 'text', memo: MEMO, fee_charged: '100',
    fee_account: host.publicKey(), envelope_xdr: built.toXDR(),
  };
  const decoded = decodeTransaction(record, Networks.TESTNET);
  assert.equal(decoded.memo, MEMO);
  assert.equal(decoded.feeAccount, host.publicKey());
  // The money goes to the account the muxed address names; the address as written is kept for the deposit rule.
  assert.deepEqual(decoded.ops, [{ type: 'payment', source: host.publicKey(), destination: D, native: true, amount: 6n * XLM, muxedDestination: muxed }]);
});

test('decodes a strict-send path payment: the XLM spent from the envelope, the USDC delivered from the result', () => {
  const distribution = Keypair.random();
  const usdc = new Asset('USDC', Keypair.random().publicKey());
  const built = new TransactionBuilder(new Account(distribution.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '3', destination: GUEST, destAsset: usdc, destMin: '0.7425', path: [] }))
    .setTimeout(30)
    .build();
  built.sign(distribution);
  const success = xdr.PathPaymentStrictSendResult.pathPaymentStrictSendSuccess(new xdr.PathPaymentStrictSendResultSuccess({
    offers: [],
    last: new xdr.SimplePaymentResult({ destination: Keypair.fromPublicKey(GUEST).xdrAccountId(), asset: usdc.toXDRObject(), amount: xdr.Int64.fromString('7500000') }),
  }));
  const result = new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString('100'),
    result: xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(xdr.OperationResultTr.pathPaymentStrictSend(success))]),
    ext: new xdr.TransactionResultExt(0),
  });
  const decoded = decodeTransaction({
    hash: built.hash().toString('hex'), successful: true, memo_type: 'none', fee_charged: '100',
    fee_account: distribution.publicKey(), envelope_xdr: built.toXDR(), result_xdr: result.toXDR('base64'),
  }, Networks.TESTNET);
  assert.deepEqual(decoded.ops, [{
    type: 'pathPaymentStrictSend', source: distribution.publicKey(), destination: GUEST, native: true, amount: 3n * XLM,
    deliveredAsset: 'USDC', delivered: 7_500_000n,
  }]);
});

// ---------------------------------------------------------------------------
// The independent lines: spending against payout jobs, and the deposit's shape
// ---------------------------------------------------------------------------

test('consistent data passes the spending, payout-job and deposit-shape lines', () => {
  const report = reconcileLedger(balancedLedger(), deps);
  assert.deepEqual(failures(report), []);
  assert.deepEqual(statuses(report, 'spending'), ['PASS']);
  assert.deepEqual(statuses(report, 'payout-job'), ['PASS']);
  assert.match(report.checks.find((c) => c.id === 'payout-job').detail, /1 used ticket; each with exactly one payout job \(1 confirmed, 0 in flight, 0 failed\)/);
  assert.match(report.checks.find((c) => c.id === 'deposit').detail, /one payment from the project owner, with the event memo/);
  const usdc = balancedLedger();
  withUsdcGift(usdc);
  assert.deepEqual(failures(reconcileLedger(usdc, deps)), [], 'a redeemed pass with its own job passes too');
});

test('fault: a consumed ticket with its spending recorded but no payout job fails', () => {
  const ledger = balancedLedger();
  // The reviewer's case: the ticket is used and the event's spending moved, but the job is gone (never confirmed, so paid stays right).
  ledger.jobs = [];
  ledger.events[0].paidAtomic = 0n;
  ledger.transactions.pop();
  ledger.balance += 3n * XLM + FEE;
  const report = reconcileLedger(ledger, deps);
  assert.equal(report.ok, false);
  assert.match(report.checks.find((c) => c.id === 'spending').detail, /recorded spending is 3 XLM, but its 0 payout job\(s\) total 0 XLM/);
  assert.match(failures(report).find((c) => c.id === 'payout-job').detail, /used ticket code-1 was consumed, but no payout job exists for it/);
  assert.deepEqual(failures(report).map((c) => c.id).sort(), ['payout-job', 'spending'], 'every other line still passes: only the new lines catch it');
});

test('fault: a deposit from someone other than the project owner fails, recorded or signed', () => {
  const recorded = balancedLedger();
  recorded.events[0].deposits[0].source = STRANGER;
  recorded.transactions[1] = tx(1, { source: STRANGER, memo: MEMO, ops: [pay(D, 6)] });
  const report = reconcileLedger(recorded, deps);
  assert.match(failures(report).find((c) => c.id === 'deposit').detail, new RegExp('is recorded as from ' + STRANGER + ', not from the project owner ' + HOST));
  assert.deepEqual(failures(report).map((c) => c.id), ['deposit']);

  const signed = balancedLedger();
  signed.transactions[1] = tx(1, { source: STRANGER, memo: MEMO, ops: [pay(D, 6)] });
  assert.match(failures(reconcileLedger(signed, deps))[0].detail, new RegExp('was signed by ' + STRANGER + ', but is recorded as from ' + HOST));
});

test('fault: a two-operation deposit whose payments add up to the amount fails', () => {
  const ledger = balancedLedger();
  ledger.transactions[1] = tx(1, { source: HOST, memo: MEMO, ops: [pay(D, 5), pay(D, 1)] });
  // The host pays the second operation's fee, so the distribution account's balance is unchanged.
  const report = reconcileLedger(ledger, deps);
  assert.equal(report.ok, false);
  assert.match(failures(report).find((c) => c.id === 'deposit').detail, /has 2 operation\(s\) \(payment, payment\), not the single payment the application accepts/);
  assert.deepEqual(failures(report).map((c) => c.id), ['deposit'], 'the sums still match: only the shape line catches it');
});

test('a payout job that belongs to no claim, a claim with two jobs, and a job for no event each fail; a failed job only warns', () => {
  const orphan = balancedLedger();
  orphan.jobs[0].claimKey = 'code-unknown';
  const lines = failures(reconcileLedger(orphan, deps)).map((c) => c.detail);
  assert.ok(lines.some((d) => /payout job job-scan belongs to no used ticket, redeemed pass or claimed gift/.test(d)), lines.join('\n'));
  assert.ok(lines.some((d) => /code-1 was consumed, but no payout job exists/.test(d)));

  const twice = balancedLedger();
  twice.jobs.push({ ...twice.jobs[0], id: 'job-scan-2', txHash: null, confirmed: false });
  twice.events[0].spentAtomic = 6n * XLM;
  assert.match(failures(reconcileLedger(twice, deps)).find((c) => c.id === 'payout-job').detail, /code-1 has 2 payout jobs: job-scan, job-scan-2/);

  const stray = balancedLedger();
  stray.jobs.push({ id: 'job-stray', eventId: 'ev-gone', sponsorType: 'QR_EVENT', recipient: GUEST, amountAtomic: 1n * XLM, txHash: null, confirmed: false, claimKey: 'x' });
  assert.match(failures(reconcileLedger(stray, deps)).find((c) => c.id === 'payout-job').detail, /payout job job-stray \(scan of 1 XLM\) belongs to no event/);

  const failed = balancedLedger();
  Object.assign(failed.jobs[0], { confirmed: false, failed: true, txHash: null });
  failed.events[0].paidAtomic = 0n;
  failed.transactions.pop();
  failed.balance += 3n * XLM + FEE;
  const report = reconcileLedger(failed, deps);
  assert.deepEqual(failures(report), []);
  assert.deepEqual(statuses(report, 'payout-job'), ['PASS', 'WARN']);
});

test('without a claims list (an older caller) the spending and payout-job lines are not run', () => {
  const ledger = balancedLedger();
  delete ledger.claims;
  const report = reconcileLedger(ledger, deps);
  assert.deepEqual(statuses(report, 'spending'), []);
  assert.deepEqual(statuses(report, 'payout-job'), []);
  assert.equal(report.ok, true);
});

test('the deposit shape rules one by one, from the server\'s verifyDeposit', () => {
  const event = { depositMemo: MEMO, ownerWallet: HOST };
  const deposit = { source: HOST, amountAtomic: 6n * XLM };
  const ok = tx(1, { source: HOST, memo: MEMO, ops: [pay(D, 6)] });
  assert.equal(depositProblem(deposit, event, ok, D), null);
  assert.match(depositProblem(deposit, event, tx(1, { source: HOST, memo: MEMO, ops: [create(D, 6)] }), D), /not the single payment/);
  assert.match(depositProblem(deposit, { ...event, ownerWallet: null }, ok, D), /no owner wallet/);
  assert.match(depositProblem(deposit, event, tx(1, { source: HOST, memo: MEMO, ops: [{ ...pay(D, 6), native: false }] }), D), /is not in XLM/);
  assert.match(depositProblem(deposit, event, tx(1, { source: HOST, memo: MEMO, ops: [pay(STRANGER, 6)] }), D), /not the distribution account/);
  const opFromStranger = tx(1, { source: HOST, memo: MEMO, ops: [pay(D, 6)] });
  opFromStranger.ops[0].source = STRANGER;
  assert.match(depositProblem(deposit, event, opFromStranger, D), new RegExp('pays from ' + STRANGER));
  assert.match(depositProblem(deposit, event, tx(1, { source: HOST, memo: 'NG-OTHEROTHER', ops: [pay(D, 6)] }), D), /does not carry the event memo/);
  assert.deepEqual(commitmentChecks({ name: 'x', spentAtomic: 0n }, [], []).map((c) => c.status + ' ' + c.detail), ['PASS x: recorded spending 0 XLM equals its 0 payout job(s)', 'PASS x: nothing consumed, and no payout job']);
});

// ---------------------------------------------------------------------------
// Payments credited to no project (acceptance check C-13)
// ---------------------------------------------------------------------------

const OPERATOR = Keypair.random().publicKey();
const noProject = (report) => report.checks.filter((c) => c.id === 'unrecorded');

test('a clean run names no payment credited to no project', () => {
  const report = reconcileLedger(balancedLedger(), deps);
  assert.deepEqual(report.account.unmatched, []);
  assert.equal(report.account.unrecordedIn, 0n);
  assert.deepEqual(noProject(report), []);
  assert.equal(report.account.floatIn, 10000n * XLM, 'what the account was created with is the operator\'s float');
  assert.deepEqual(report.account.floatSenders, [FRIENDBOT]);
});

test('the judged case: a project\'s memo from the wrong sender and no memo from the organizer are named; no memo from the operator is float', () => {
  const ledger = balancedLedger();
  ledger.transactions.push(
    tx(10, { source: STRANGER, memo: MEMO, ops: [pay(D, 4)] }),
    tx(11, { source: HOST, ops: [pay(D, 5)] }),
    tx(12, { source: OPERATOR, ops: [pay(D, 7)] }),
  );
  ledger.balance += 16n * XLM;
  const report = reconcileLedger({ ...ledger, operators: [OPERATOR] }, deps);

  assert.deepEqual(report.account.unmatched, [
    { kind: 'refused-deposit', hash: hash(10), source: STRANGER, amount: 4n * XLM, memo: MEMO, eventId: 'ev1', reason: 'was signed by ' + STRANGER + ', not by the project owner ' + HOST },
    { kind: 'stray', hash: hash(11), source: HOST, amount: 5n * XLM, memo: null },
  ]);
  // Two named rows, each with its sender, amount and whole hash; warnings, so the exit code rule is unchanged.
  const rows = noProject(report);
  assert.deepEqual(rows.map((r) => r.status), ['WARN', 'WARN']);
  assert.equal(rows[0].detail, 'credited to no project: 4 XLM from ' + STRANGER + ' in ' + hash(10) + ', under the memo of Volunteer Night (' + MEMO + ') but not a deposit the application accepts: it was signed by ' + STRANGER + ', not by the project owner ' + HOST);
  assert.equal(rows[1].detail, 'credited to no project: 5 XLM from ' + HOST + ' in ' + hash(11) + ', with no memo');
  assert.equal(report.ok, true);
  // One float total: what the account was created with and what the operator's account sent.
  assert.equal(report.account.floatIn, 10007n * XLM);
  assert.deepEqual(report.account.floatSenders, [FRIENDBOT, OPERATOR].sort());
  // Their sum is apart from float and stays in the expected balance, which agrees to the last stroop.
  assert.equal(report.account.unrecordedIn, 9n * XLM);
  assert.equal(report.account.expected, 10019n * XLM - FEE);
  assert.equal(report.account.balance, report.account.expected);
  assert.equal(report.account.difference, 0n);
  assert.deepEqual(statuses(report, 'balance'), ['PASS']);

  // One stroop missing from the account still fails the balance.
  const short = reconcileLedger({ ...ledger, operators: [OPERATOR], balance: ledger.balance - 1n }, deps);
  assert.deepEqual(statuses(short, 'balance'), ['FAIL']);
  assert.equal(short.account.difference, -1n);

  // An account nobody named as the operator's is not float: its payment is named too.
  const unnamed = reconcileLedger(ledger, deps);
  assert.equal(unnamed.account.floatIn, 10000n * XLM);
  assert.deepEqual(unnamed.account.unmatched.map((u) => [u.kind, u.source, u.amount]), [['refused-deposit', STRANGER, 4n * XLM], ['stray', HOST, 5n * XLM], ['stray', OPERATOR, 7n * XLM]]);
  assert.equal(unnamed.account.unrecordedIn, 16n * XLM);
  assert.equal(unnamed.account.difference, 0n);
});

test('a valid deposit that is not counted yet is named with its project', () => {
  const ledger = balancedLedger();
  ledger.transactions.push(tx(13, { source: HOST, memo: MEMO, ops: [pay(D, 2)] }));
  ledger.balance += 2n * XLM;
  const report = reconcileLedger(ledger, deps);
  assert.deepEqual(report.account.unmatched, [{ kind: 'uncounted-deposit', hash: hash(13), source: HOST, amount: 2n * XLM, memo: MEMO, eventId: 'ev1' }]);
  const rows = noProject(report);
  assert.deepEqual(rows.map((r) => r.status), ['WARN']);
  assert.equal(rows[0].detail, 'credited to no project: 2 XLM from ' + HOST + ' in ' + hash(13) + ', a deposit for Volunteer Night (' + MEMO + ') that the application would accept but has not counted yet');
  assert.equal(report.account.unrecordedIn, 2n * XLM);
  assert.equal(report.account.difference, 0n);
  assert.equal(report.ok, true);
  // Once it is recorded it is the event's money, and no row is left.
  ledger.events[0].deposits.push({ txHash: hash(13), source: HOST, amountAtomic: 2n * XLM });
  ledger.events[0].fundedAtomic += 2n * XLM;
  const counted = reconcileLedger(ledger, deps);
  assert.deepEqual(counted.account.unmatched, []);
  assert.equal(counted.account.difference, 0n);
  assert.deepEqual(failures(counted), []);
});

test('a payment under a memo of NovaGift\'s shape that matches no project is a stray payment, named with its memo', () => {
  const ledger = balancedLedger();
  ledger.transactions.push(tx(14, { source: HOST, memo: 'NG-ZZZZZZZZZZ', ops: [pay(D, 2)] }), tx(15, { source: STRANGER, memo: 'thank you', ops: [pay(D, 1)] }));
  ledger.balance += 3n * XLM;
  const report = reconcileLedger(ledger, deps);
  assert.deepEqual(report.account.unmatched, [
    { kind: 'stray', hash: hash(14), source: HOST, amount: 2n * XLM, memo: 'NG-ZZZZZZZZZZ' },
    { kind: 'stray', hash: hash(15), source: STRANGER, amount: 1n * XLM, memo: 'thank you' },
  ]);
  assert.deepEqual(noProject(report).map((r) => r.detail), [
    'credited to no project: 2 XLM from ' + HOST + ' in ' + hash(14) + ', with memo NG-ZZZZZZZZZZ, which is no project\'s',
    'credited to no project: 1 XLM from ' + STRANGER + ' in ' + hash(15) + ', with memo thank you, which is no project\'s',
  ]);
  assert.equal(report.account.floatIn, 10000n * XLM, 'neither is float');
  assert.equal(report.account.difference, 0n);
});

test('float is what the account\'s creator and the named operators send without a project\'s memo; a project\'s memo is always named', () => {
  const ledger = balancedLedger();
  ledger.transactions.push(
    tx(20, { source: FRIENDBOT, ops: [pay(D, 50)] }), // a later top-up by the account that created it
    tx(21, { source: OPERATOR, memo: 'float for December', ops: [pay(D, 20)] }), // the operator's own note
    tx(22, { source: OPERATOR, memo: MEMO, ops: [pay(D, 6)] }), // the operator paying under a project's memo: not a deposit, and not float
  );
  ledger.balance += 76n * XLM;
  const report = reconcileLedger({ ...ledger, operators: [OPERATOR] }, deps);
  assert.equal(report.account.floatIn, 10070n * XLM);
  assert.deepEqual(report.account.unmatched.map((u) => [u.kind, u.hash, u.eventId]), [['refused-deposit', hash(22), 'ev1']]);
  assert.equal(report.account.difference, 0n);
  // The operator who is also the project's owner: a valid deposit not counted yet is named, never taken for float.
  const owned = balancedLedger();
  owned.transactions.push(tx(23, { source: HOST, memo: MEMO, ops: [pay(D, 3)] }), tx(24, { source: HOST, ops: [pay(D, 9)] }));
  owned.balance += 12n * XLM;
  const ownerOperates = reconcileLedger({ ...owned, operators: [HOST] }, deps);
  assert.deepEqual(ownerOperates.account.unmatched.map((u) => [u.kind, u.hash]), [['uncounted-deposit', hash(23)]]);
  assert.equal(ownerOperates.account.floatIn, 10009n * XLM);
  assert.equal(ownerOperates.account.difference, 0n);
});

test('every incoming operation is sorted: two payments in one transaction, a path payment that delivers XLM, a memo that is not text', () => {
  const ledger = balancedLedger();
  const idMemo = { ...tx(32, { source: STRANGER, ops: [pay(D, 1)] }), memoType: 'id' };
  ledger.transactions.push(
    tx(30, { source: HOST, memo: MEMO, ops: [pay(D, 1), pay(D, 2)] }),
    tx(31, { source: STRANGER, ops: [{ type: 'pathPaymentStrictSend', destination: D, amount: 8n * XLM, deliveredAsset: 'XLM', delivered: 3n * XLM }] }),
    idMemo,
    tx(33, { source: STRANGER, ops: [{ type: 'pathPaymentStrictSend', destination: D, amount: 8n * XLM, deliveredAsset: 'USDC', delivered: 3n * XLM }] }), // USDC is not this account's XLM
    tx(34, { source: STRANGER, successful: false, ops: [pay(D, 99)] }), // a failed payment moved nothing
  );
  ledger.balance += 7n * XLM;
  const report = reconcileLedger(ledger, deps);
  const reason = 'has 2 operation(s) (payment, payment), not the single payment the application accepts';
  assert.deepEqual(report.account.unmatched, [
    { kind: 'refused-deposit', hash: hash(30), source: HOST, amount: 1n * XLM, memo: MEMO, eventId: 'ev1', reason },
    { kind: 'refused-deposit', hash: hash(30), source: HOST, amount: 2n * XLM, memo: MEMO, eventId: 'ev1', reason },
    { kind: 'stray', hash: hash(31), source: STRANGER, amount: 3n * XLM, memo: null },
    { kind: 'stray', hash: hash(32), source: STRANGER, amount: 1n * XLM, memo: null },
  ]);
  assert.match(noProject(report)[3].detail, /, with a memo of type id$/);
  assert.equal(report.account.unrecordedIn, 7n * XLM);
  assert.equal(report.account.difference, 0n);
});

test('the sender is the account the money left: the operation\'s source, not who signed the transaction', () => {
  const ledger = balancedLedger();
  const signedByOperator = tx(40, { source: OPERATOR, ops: [pay(D, 5)] });
  signedByOperator.ops[0].source = STRANGER; // the operator's transaction moving a stranger's money
  const paidByOperator = tx(41, { source: STRANGER, ops: [pay(D, 6)] });
  paidByOperator.ops[0].source = OPERATOR;
  ledger.transactions.push(signedByOperator, paidByOperator);
  ledger.balance += 11n * XLM;
  const report = reconcileLedger({ ...ledger, operators: [OPERATOR] }, deps);
  assert.deepEqual(report.account.unmatched, [{ kind: 'stray', hash: hash(40), source: STRANGER, amount: 5n * XLM, memo: null }]);
  assert.equal(report.account.floatIn, 10006n * XLM);
  assert.equal(report.account.difference, 0n);
});

test('the deposit rule for a payment nobody recorded, rule by rule, as the server\'s verifyDeposit decides it', () => {
  const event = { depositMemo: MEMO, ownerWallet: HOST };
  const ok = tx(1, { source: HOST, memo: MEMO, ops: [pay(D, 6)] });
  assert.equal(depositRuleProblem(event, ok, D), null);
  assert.match(depositRuleProblem(event, { ...ok, successful: false }, D), /failed on the ledger/);
  assert.match(depositRuleProblem(event, tx(1, { source: HOST, memo: MEMO, ops: [create(D, 6)] }), D), /has 1 operation\(s\) \(createAccount\), not the single payment/);
  assert.match(depositRuleProblem({ ...event, ownerWallet: null }, ok, D), /no owner wallet/);
  assert.equal(depositRuleProblem(event, tx(1, { source: STRANGER, memo: MEMO, ops: [pay(D, 6)] }), D), 'was signed by ' + STRANGER + ', not by the project owner ' + HOST);
  const opFromStranger = tx(1, { source: HOST, memo: MEMO, ops: [pay(D, 6)] });
  opFromStranger.ops[0].source = STRANGER;
  assert.equal(depositRuleProblem(event, opFromStranger, D), 'pays from ' + STRANGER + ', not from the project owner ' + HOST);
  assert.match(depositRuleProblem({ ...event, ownerWallet: D }, tx(1, { source: D, memo: MEMO, ops: [pay(D, 6)] }), D), /distribution account paying itself/);
  assert.match(depositRuleProblem(event, tx(1, { source: HOST, memo: MEMO, ops: [pay(STRANGER, 6)] }), D), /not the distribution account/);
  assert.match(depositRuleProblem(event, tx(1, { source: HOST, memo: MEMO, ops: [{ ...pay(D, 6), native: false }] }), D), /is not in XLM/);
  assert.match(depositRuleProblem(event, tx(1, { source: HOST, memo: 'NG-OTHEROTHER', ops: [pay(D, 6)] }), D), /does not carry the event memo/);
});

test('a decoded transaction says who signed it, where each operation\'s money comes from, and what kind of memo it carries', () => {
  const host = Keypair.random();
  const payer = Keypair.random();
  const built = new TransactionBuilder(new Account(host.publicKey(), '1'), { fee: '200', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: D, asset: Asset.native(), amount: '6' }))
    .addOperation(Operation.payment({ destination: D, asset: Asset.native(), amount: '1', source: payer.publicKey() }))
    .addMemo(Memo.id('42'))
    .setTimeout(30)
    .build();
  built.sign(host);
  built.sign(payer);
  const decoded = decodeTransaction({ hash: built.hash().toString('hex'), successful: true, memo_type: 'id', memo: '42', fee_charged: '200', fee_account: host.publicKey(), envelope_xdr: built.toXDR() }, Networks.TESTNET);
  assert.equal(decoded.source, host.publicKey());
  assert.deepEqual(decoded.ops.map((op) => op.source), [host.publicKey(), payer.publicKey()]);
  assert.deepEqual([decoded.memo, decoded.memoType], [null, 'id'], 'only a text memo can be a project\'s');
  const none = new TransactionBuilder(new Account(host.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: D, asset: Asset.native(), amount: '6' })).setTimeout(30).build();
  assert.equal(decodeTransaction({ hash: none.hash().toString('hex'), successful: true, memo_type: 'none', fee_charged: '100', envelope_xdr: none.toXDR() }, Networks.TESTNET).memoType, 'none');
});

// ---------------------------------------------------------------------------
// XLM that arrives without a payment operation (a real network only: the simulator refuses both)
// ---------------------------------------------------------------------------

/** A strict-receive path payment as decoded: the destination gets exactly what the envelope names. */
const strictReceive = (destination, xlm, asset = 'XLM') => ({ type: 'pathPaymentStrictReceive', destination, native: false, amount: 0n, deliveredAsset: asset, delivered: BigInt(xlm) * XLM });
/** An account merge as decoded: everything the source held arrives, and its result says how much. */
const merge = (destination, xlm) => ({ type: 'accountMerge', destination, native: true, amount: BigInt(xlm) * XLM, deliveredAsset: 'XLM', delivered: BigInt(xlm) * XLM });

test('XLM arriving by a strict-receive path payment or an account merge is named like any other payment credited to no project', () => {
  const ledger = balancedLedger();
  ledger.transactions.push(
    tx(50, { source: STRANGER, ops: [strictReceive(D, 3)] }),
    tx(51, { source: STRANGER, ops: [merge(D, 12)] }),
    tx(52, { source: HOST, memo: MEMO, ops: [merge(D, 2)] }), // under the project's memo: not the single payment the application accepts
    tx(53, { source: OPERATOR, ops: [strictReceive(D, 4)] }), // from the operator's account: float
    tx(54, { source: STRANGER, ops: [strictReceive(D, 9, 'USDC')] }), // another asset is not this account's XLM
    tx(55, { source: STRANGER, successful: false, ops: [merge(D, 99)] }), // a failed transaction moved nothing
  );
  ledger.balance += 21n * XLM;
  const report = reconcileLedger({ ...ledger, operators: [OPERATOR] }, deps);
  assert.deepEqual(report.account.unmatched, [
    { kind: 'stray', hash: hash(50), source: STRANGER, amount: 3n * XLM, memo: null },
    { kind: 'stray', hash: hash(51), source: STRANGER, amount: 12n * XLM, memo: null },
    { kind: 'refused-deposit', hash: hash(52), source: HOST, amount: 2n * XLM, memo: MEMO, eventId: 'ev1', reason: 'has 1 operation(s) (accountMerge), not the single payment the application accepts' },
  ]);
  assert.deepEqual(noProject(report).map((r) => [r.status, r.detail.split(',')[0]]), [
    ['WARN', 'credited to no project: 3 XLM from ' + STRANGER + ' in ' + hash(50)],
    ['WARN', 'credited to no project: 12 XLM from ' + STRANGER + ' in ' + hash(51)],
    ['WARN', 'credited to no project: 2 XLM from ' + HOST + ' in ' + hash(52)],
  ]);
  assert.equal(report.account.floatIn, 10004n * XLM);
  assert.equal(report.account.unrecordedIn, 17n * XLM);
  assert.equal(report.account.difference, 0n, 'every stroop that arrived is accounted for');
  assert.deepEqual(statuses(report, 'balance'), ['PASS']);
  assert.deepEqual(failures(report), []);
});

test('decodes XLM arriving by a strict-receive path payment (the envelope names the amount) and by an account merge (its result does)', () => {
  const sender = Keypair.random();
  const usdc = new Asset('USDC', Keypair.random().publicKey());
  const built = new TransactionBuilder(new Account(sender.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: usdc, sendMax: '5', destination: D, destAsset: Asset.native(), destAmount: '3', path: [] }))
    .addOperation(Operation.accountMerge({ destination: D }))
    .addOperation(Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '5', destination: GUEST, destAsset: usdc, destAmount: '0.75', path: [] }))
    .setTimeout(30)
    .build();
  built.sign(sender);
  const received = (asset, stroops) => xdr.OperationResult.opInner(xdr.OperationResultTr.pathPaymentStrictReceive(
    xdr.PathPaymentStrictReceiveResult.pathPaymentStrictReceiveSuccess(new xdr.PathPaymentStrictReceiveResultSuccess({
      offers: [],
      last: new xdr.SimplePaymentResult({ destination: Keypair.fromPublicKey(D).xdrAccountId(), asset: asset.toXDRObject(), amount: xdr.Int64.fromString(stroops) }),
    })),
  ));
  const result = new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString('300'),
    result: xdr.TransactionResultResult.txSuccess([
      received(Asset.native(), '30000000'),
      xdr.OperationResult.opInner(xdr.OperationResultTr.accountMerge(xdr.AccountMergeResult.accountMergeSuccess(xdr.Int64.fromString('120000000')))),
      received(usdc, '7500000'),
    ]),
    ext: new xdr.TransactionResultExt(0),
  });
  const record = {
    hash: built.hash().toString('hex'), successful: true, memo_type: 'none', fee_charged: '300',
    fee_account: sender.publicKey(), envelope_xdr: built.toXDR(), result_xdr: result.toXDR('base64'),
  };
  const decoded = decodeTransaction(record, Networks.TESTNET);
  assert.deepEqual(decoded.ops.map((op) => [op.type, op.destination, op.deliveredAsset, op.delivered]), [
    ['pathPaymentStrictReceive', D, 'XLM', 3n * XLM],
    ['accountMerge', D, 'XLM', 12n * XLM],
    ['pathPaymentStrictReceive', GUEST, 'USDC', 7_500_000n],
  ]);
  assert.deepEqual(decoded.ops.map((op) => op.source), [sender.publicKey(), sender.publicKey(), sender.publicKey()]);
  // A merge moves everything its source held: that is what the source spent, in XLM.
  assert.deepEqual([decoded.ops[1].native, decoded.ops[1].amount], [true, 12n * XLM]);
  // Without a readable result the merged amount is not known, and is not guessed.
  assert.equal(decodeTransaction({ ...record, result_xdr: undefined }, Networks.TESTNET).ops[1].delivered, null);

  // The reconciliation names both, and the balance agrees to the last stroop.
  const ledger = balancedLedger();
  ledger.transactions.push(decoded);
  ledger.balance += 15n * XLM;
  const report = reconcileLedger(ledger, deps);
  assert.deepEqual(report.account.unmatched.map((u) => [u.kind, u.hash, u.source, u.amount]), [
    ['stray', record.hash, sender.publicKey(), 3n * XLM],
    ['stray', record.hash, sender.publicKey(), 12n * XLM],
  ]);
  assert.equal(report.account.difference, 0n);
  assert.deepEqual(failures(report), []);
});

// ---------------------------------------------------------------------------
// Muxed (M...) addresses: the money reaches the account they name, but the application's deposit rule refuses them
// ---------------------------------------------------------------------------

const muxedAddress = (account, id) => new MuxedAccount(new Account(account, '0'), id).accountId();
const ONLY_THE_ACCOUNT = ', and the application accepts only the account itself';

/** A payment under the project's memo in a real envelope, as Horizon returns the transaction. */
function depositRecord({ from = HOST, payFrom, to = D, amount = '2' }) {
  const source = from.startsWith('M') ? MuxedAccount.fromAddress(from, '1') : new Account(from, '1');
  const built = new TransactionBuilder(source, { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: to, asset: Asset.native(), amount, ...(payFrom ? { source: payFrom } : {}) }))
    .addMemo(Memo.text(MEMO))
    .setTimeout(30)
    .build();
  return { hash: built.hash().toString('hex'), successful: true, memo_type: 'text', memo: MEMO, fee_charged: '100', fee_account: HOST, ledger: 9, envelope_xdr: built.toXDR() };
}
/** The same, decoded as the check decodes it. */
const decodedDeposit = (shape) => decodeTransaction(depositRecord(shape), Networks.TESTNET);

test('under a project\'s memo, a payment from a muxed address of the owner or to a muxed address of the distribution account is a refused deposit, as the application refuses it', () => {
  const [muxedHost, muxedD] = [muxedAddress(HOST, '5'), muxedAddress(D, '7')];
  const signedMuxed = decodedDeposit({ from: muxedHost, amount: '2' });
  const paidFromMuxed = decodedDeposit({ payFrom: muxedHost, amount: '3' });
  const paidToMuxed = decodedDeposit({ to: muxedD, amount: '4' });
  const plain = decodedDeposit({ amount: '1' });

  // Decoded: the account each address names, and the address itself where it was written muxed.
  assert.deepEqual([signedMuxed.source, signedMuxed.muxedSource], [HOST, muxedHost]);
  assert.deepEqual([signedMuxed.ops[0].source, signedMuxed.ops[0].muxedSource], [HOST, muxedHost], 'an operation without a source of its own has the transaction\'s');
  assert.deepEqual([paidFromMuxed.source, paidFromMuxed.muxedSource, paidFromMuxed.ops[0].source, paidFromMuxed.ops[0].muxedSource], [HOST, undefined, HOST, muxedHost]);
  assert.deepEqual([paidToMuxed.ops[0].destination, paidToMuxed.ops[0].muxedDestination], [D, muxedD]);
  assert.deepEqual(Object.keys(plain).filter((key) => key.startsWith('muxed')).concat(Object.keys(plain.ops[0]).filter((key) => key.startsWith('muxed'))), [], 'plain addresses add nothing');

  const ledger = balancedLedger();
  ledger.transactions.push(signedMuxed, paidFromMuxed, paidToMuxed, plain);
  ledger.balance += 10n * XLM;
  const report = reconcileLedger(ledger, deps);
  assert.deepEqual(report.account.unmatched, [
    { kind: 'refused-deposit', hash: signedMuxed.hash, source: HOST, amount: 2n * XLM, memo: MEMO, eventId: 'ev1', reason: 'was signed by the muxed address ' + muxedHost + ' of the project owner ' + HOST + ONLY_THE_ACCOUNT },
    { kind: 'refused-deposit', hash: paidFromMuxed.hash, source: HOST, amount: 3n * XLM, memo: MEMO, eventId: 'ev1', reason: 'pays from the muxed address ' + muxedHost + ' of the project owner ' + HOST + ONLY_THE_ACCOUNT },
    { kind: 'refused-deposit', hash: paidToMuxed.hash, source: HOST, amount: 4n * XLM, memo: MEMO, eventId: 'ev1', reason: 'pays the muxed address ' + muxedD + ' of the distribution account' + ONLY_THE_ACCOUNT },
    { kind: 'uncounted-deposit', hash: plain.hash, source: HOST, amount: 1n * XLM, memo: MEMO, eventId: 'ev1' },
  ]);
  assert.equal(noProject(report)[2].detail, 'credited to no project: 4 XLM from ' + HOST + ' in ' + paidToMuxed.hash + ', under the memo of Volunteer Night (' + MEMO + ') but not a deposit the application accepts: it pays the muxed address ' + muxedD + ' of the distribution account' + ONLY_THE_ACCOUNT);
  // The XLM did arrive in the account, whatever the address was written as.
  assert.equal(report.account.unrecordedIn, 10n * XLM);
  assert.equal(report.account.difference, 0n);
  assert.deepEqual(failures(report), []);
});

test('the server\'s own verifyDeposit refuses the same muxed payments the money check calls refused, and accepts the one it calls uncounted', async () => {
  const { verifyDeposit } = await tsImport('../../server/src/lib/funding.ts', import.meta.url);
  const [muxedHost, muxedD] = [muxedAddress(HOST, '5'), muxedAddress(D, '7')];
  const event = { depositMemo: MEMO, ownerWallet: HOST };
  const context = { networkPassphrase: Networks.TESTNET, ownerWallet: HOST, distributionAddress: D, memo: MEMO };
  for (const [name, shape, error] of [
    ['signed from a muxed address of the owner', { from: muxedHost }, 'deposit_wrong_source'],
    ['paid from a muxed address of the owner', { payFrom: muxedHost }, 'deposit_wrong_source'],
    ['paid to a muxed address of the distribution account', { to: muxedD }, 'deposit_wrong_destination'],
    ['plain addresses', {}, null],
  ]) {
    const record = depositRecord(shape);
    const verdict = verifyDeposit(record, context);
    assert.equal(verdict.ok ? null : verdict.error, error, name + ': the application');
    assert.equal(depositRuleProblem(event, decodeTransaction(record, Networks.TESTNET), D) === null, error === null, name + ': the money check');
  }
});

test('a muxed address of somebody else is named by its account, and a recorded deposit with a muxed address fails its row', () => {
  const event = { depositMemo: MEMO, ownerWallet: HOST };
  const [muxedHost, muxedD, muxedStranger] = [muxedAddress(HOST, '5'), muxedAddress(D, '7'), muxedAddress(STRANGER, '9')];
  // Not the owner at all: the plain reason, with the account.
  assert.equal(depositRuleProblem(event, { ...tx(1, { source: STRANGER, memo: MEMO, ops: [pay(D, 6)] }), muxedSource: muxedStranger }, D), 'was signed by ' + STRANGER + ', not by the project owner ' + HOST);
  assert.match(depositRuleProblem(event, tx(1, { source: HOST, memo: MEMO, ops: [{ ...pay(STRANGER, 6), muxedDestination: muxedStranger }] }), D), /not the distribution account$/);

  // A recorded deposit: the application can only have recorded one with plain addresses.
  const deposit = { txHash: hash(1), source: HOST, amountAtomic: 6n * XLM };
  const owner = { ...event, ownerWallet: HOST };
  assert.equal(depositProblem(deposit, owner, tx(1, { source: HOST, memo: MEMO, ops: [pay(D, 6)] }), D), null);
  assert.equal(depositProblem(deposit, owner, { ...tx(1, { source: HOST, memo: MEMO, ops: [pay(D, 6)] }), muxedSource: muxedHost }, D), 'was signed by the muxed address ' + muxedHost + ' of the project owner ' + HOST + ONLY_THE_ACCOUNT);
  assert.equal(depositProblem(deposit, owner, tx(1, { source: HOST, memo: MEMO, ops: [{ ...pay(D, 6), muxedSource: muxedHost }] }), D), 'pays from the muxed address ' + muxedHost + ' of the project owner ' + HOST + ONLY_THE_ACCOUNT);
  assert.equal(depositProblem(deposit, owner, tx(1, { source: HOST, memo: MEMO, ops: [{ ...pay(D, 6), muxedDestination: muxedD }] }), D), 'pays the muxed address ' + muxedD + ' of the distribution account' + ONLY_THE_ACCOUNT);
  const ledger = balancedLedger();
  ledger.transactions[1].ops[0].muxedDestination = muxedD;
  const report = reconcileLedger(ledger, deps);
  assert.deepEqual(statuses(report, 'deposit'), ['FAIL']);
  assert.equal(report.account.difference, 0n, 'the money is in the account all the same');
});
