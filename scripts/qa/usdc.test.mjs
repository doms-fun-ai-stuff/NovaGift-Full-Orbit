import test from 'node:test';
import assert from 'node:assert/strict';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { configure } from './fixture.mjs';

// The server reads its configuration at import, so configure first (Testnet, captured mail).
configure(Keypair.random(), Keypair.random(), false);
process.env.DATABASE_URL ??= 'postgresql://qa@127.0.0.1:9/unused'; // never connected: these checks touch no database
const assets = await import('../../server/src/lib/payout-assets.ts');
const { deliveredFromResult, deliveryOf, failedOperationCode, serializePayout, storeSignedPayout } = await import(
  '../../server/src/lib/payout-reconcile.ts'
);
const { TtlCache } = await import('../../server/src/lib/ttl-cache.ts');
const { PAYOUT_ASSETS, minReceiveAtomic, planUsdcPayout, usdcAfterFailure, usdcOffer, usdcPayoutsEnabled, usdcTrustProblem, forgetQuotes } =
  assets;

const issuer = process.env.USDC_ISSUER;
const guest = Keypair.random().publicKey();
const usdcLine = (over = {}) => ({
  asset_type: 'credit_alphanum4',
  asset_code: 'USDC',
  asset_issuer: issuer,
  balance: '0.0000000',
  limit: '922337203685.4775807',
  buying_liabilities: '0.0000000',
  is_authorized: true,
  ...over,
});
const wallet = (...lines) => ({ balances: [{ asset_type: 'native', balance: '10.0000000' }, ...lines] });
// A QR payout of 3 XLM whose guest was promised at least 0.7425 USDC.
const asks = (over = {}) => ({
  recipient: guest,
  amount: '3',
  amountAtomic: '30000000',
  assetCode: 'XLM',
  claimId: 'code',
  sponsorType: 'QR_EVENT',
  requestedAsset: 'USDC',
  minReceiveAtomic: '7425000',
  ...over,
});

/** Answers the strict-send quote with this USDC amount (or no route), recording the reads. */
function market(destinationAmount, status = 200) {
  const seen = [];
  globalThis.fetch = async (url) => {
    seen.push(String(url));
    assert.match(String(url), /\/paths\/strict-send\?/);
    const records =
      destinationAmount === null
        ? []
        : [{ destination_asset_code: 'USDC', destination_asset_issuer: issuer, destination_amount: destinationAmount, path: [] }];
    return new Response(JSON.stringify({ _embedded: { records } }), { status, headers: { 'content-type': 'application/json' } });
  };
  forgetQuotes();
  return seen;
}

async function withSwitch(value, fn) {
  const before = process.env.USDC_PAYOUTS;
  process.env.USDC_PAYOUTS = value;
  try {
    return await fn();
  } finally {
    if (before === undefined) delete process.env.USDC_PAYOUTS;
    else process.env.USDC_PAYOUTS = before;
  }
}

test('USDC payouts are off unless the switch is exactly true', async () => {
  delete process.env.USDC_PAYOUTS;
  assert.equal(usdcPayoutsEnabled(), false);
  for (const value of ['false', 'TRUE', '1', 'yes']) assert.equal(await withSwitch(value, usdcPayoutsEnabled), false);
  assert.equal(await withSwitch('true', usdcPayoutsEnabled), true);
  assert.deepEqual(Object.keys(PAYOUT_ASSETS), ['USDC']); // one registry entry per asset besides XLM
  assert.equal(PAYOUT_ASSETS.USDC.issuer(), issuer);
});

test('the promised minimum is the quote less the slippage allowance, rounded down', () => {
  assert.equal(minReceiveAtomic(7500000n, 100), 7425000n);
  assert.equal(minReceiveAtomic(7500000n), 7425000n); // PAYOUT_SLIPPAGE_BPS defaults to 100
  assert.equal(minReceiveAtomic(1n, 100), 0n);
  assert.equal(minReceiveAtomic(10000000n, 1000), 9000000n);
});

test('a quote whose minimum rounds down to nothing is not offered', async () => {
  await withSwitch('true', async () => {
    // 1 XLM at 0.0000001 USDC per XLM: an estimate of one stroop, whose minimum after the allowance is zero.
    market('0.0000001');
    assert.deepEqual(await usdcOffer(wallet(usdcLine()), 10000000n), { asset: 'USDC', available: false, reason: 'no_path' });
    // Two stroops still promise one: the smallest quote that is an offer.
    market('0.0000002');
    const smallest = await usdcOffer(wallet(usdcLine()), 10000000n);
    assert.deepEqual([smallest.available, smallest.estimateAtomic, smallest.minReceiveAtomic], [true, '2', '1']);
  });
});

test('only an authorized trustline to the pinned issuer with room can receive USDC', () => {
  assert.equal(usdcTrustProblem(null, issuer), 'no_account');
  assert.equal(usdcTrustProblem(wallet(), issuer), 'no_trustline');
  assert.equal(usdcTrustProblem(wallet(usdcLine({ asset_issuer: Keypair.random().publicKey() })), issuer), 'no_trustline');
  assert.equal(usdcTrustProblem(wallet(usdcLine({ is_authorized: false })), issuer), 'not_authorized');
  const nearlyFull = usdcLine({ balance: '9.0000000', limit: '10.0000000', buying_liabilities: '0.5000000' });
  assert.equal(usdcTrustProblem(wallet(nearlyFull), issuer, 4000000n), null);
  assert.equal(usdcTrustProblem(wallet(nearlyFull), issuer, 6000000n), 'line_full');
  assert.equal(usdcTrustProblem(wallet(usdcLine()), issuer, 7425000n), null);
});

test('with the switch off the worker never builds a path payment', async () => {
  const seen = market('0.7500000');
  const plan = await withSwitch('false', () => planUsdcPayout(asks(), wallet(usdcLine())));
  assert.equal(plan.kind, 'fallback');
  assert.equal(plan.payload.fallbackReason, 'disabled');
  assert.equal(seen.length, 0);
});

test('the worker signs exactly the gift XLM with destMin equal to the promise, or falls back', async () => {
  await withSwitch('true', async () => {
    market('0.7500000');
    const pay = await planUsdcPayout(asks(), wallet(usdcLine()));
    assert.equal(pay.kind, 'pay');
    const op = pay.operation.body().pathPaymentStrictSendOp();
    assert.equal(op.sendAsset().switch().name, 'assetTypeNative');
    assert.equal(op.sendAmount().toString(), '30000000');
    assert.equal(op.destMin().toString(), '7425000');
    assert.equal(op.destAsset().alphaNum4().assetCode().toString().replace(/\0+$/, ''), 'USDC');

    // A missing trustline pays in XLM at once, without asking Horizon for a quote.
    const quietly = market('0.7500000');
    const untrusted = await planUsdcPayout(asks(), wallet());
    assert.deepEqual([untrusted.kind, untrusted.payload.fallbackReason, quietly.length], ['fallback', 'no_trustline', 0]);

    // A market under the promise is re-quoted; the third try pays in XLM.
    market('0.7000000');
    const first = await planUsdcPayout(asks(), wallet(usdcLine()));
    assert.deepEqual([first.kind, first.message, first.payload.usdcTries], ['wait', 'usdc_under_minimum', 1]);
    market('0.7000000');
    const last = await planUsdcPayout(asks({ usdcTries: 2 }), wallet(usdcLine()));
    assert.deepEqual([last.kind, last.payload.fallbackReason, last.payload.usdcTries], ['fallback', 'under_minimum', 3]);

    // No route at all is final; Horizon trouble counts a try.
    market(null);
    assert.equal((await planUsdcPayout(asks(), wallet(usdcLine()))).payload.fallbackReason, 'no_path');
    market('0.7500000', 503);
    const down = await planUsdcPayout(asks(), wallet(usdcLine()));
    assert.deepEqual([down.kind, down.message], ['wait', 'usdc_unavailable']);

    // A payout without a recorded promise, or asking for an asset outside the registry, is never paid that way.
    assert.equal((await planUsdcPayout(asks({ minReceiveAtomic: undefined }), wallet(usdcLine()))).payload.fallbackReason, 'disabled');
    assert.equal((await planUsdcPayout(asks({ requestedAsset: 'BTC' }), wallet(usdcLine()))).payload.fallbackReason, 'disabled');
  });
});

test('the worker never substitutes another USDC for the one the minimum was quoted in', async () => {
  await withSwitch('true', async () => {
    // Queued before the issuer was stored with the promise: planned exactly as before, a path payment in the configured USDC.
    let seen = market('0.7500000');
    const legacy = await planUsdcPayout(asks(), wallet(usdcLine()));
    assert.equal(legacy.kind, 'pay');
    assert.equal(seen.length, 1);
    // Quoted in the USDC that is configured now: the same payment.
    seen = market('0.7500000');
    const same = await planUsdcPayout(asks({ requestedIssuer: issuer }), wallet(usdcLine()));
    assert.equal(same.kind, 'pay');
    assert.equal(same.operation.toXDR('base64'), legacy.operation.toXDR('base64'));
    assert.equal(seen.length, 1);
    // Quoted in another issuer's USDC (the setting changed before the payout) for a wallet that trusts both, at a
    // price that would meet the minimum: XLM with the reason, and no quote is even asked for.
    const other = Keypair.random().publicKey();
    seen = market('0.7500000');
    const changed = await planUsdcPayout(asks({ requestedIssuer: other }), wallet(usdcLine(), usdcLine({ asset_issuer: other })));
    assert.deepEqual([changed.kind, changed.payload.fallbackReason, changed.payload.requestedIssuer], ['fallback', 'issuer_changed', other]);
    assert.equal(seen.length, 0);
  });
});

test('a failed path payment is re-quoted, paid in XLM, or left to the usual rules', () => {
  const table = [
    ['pathPaymentStrictSendUnderDestmin', 0, 1, undefined],
    ['pathPaymentStrictSendUnderDestmin', 2, 3, 'under_minimum'],
    ['pathPaymentStrictSendTooFewOffers', 0, 1, undefined],
    ['pathPaymentStrictSendTooFewOffers', 2, 3, 'too_few_offers'],
    ['pathPaymentStrictSendOfferCrossSelf', 2, 3, 'too_few_offers'],
    ['pathPaymentStrictSendNoTrust', 0, 0, 'no_trustline'],
    ['pathPaymentStrictSendNoDestination', 0, 0, 'no_account'],
    ['pathPaymentStrictSendLineFull', 0, 0, 'line_full'],
    ['pathPaymentStrictSendNotAuthorized', 0, 0, 'not_authorized'],
    ['pathPaymentStrictSendNoIssuer', 0, 0, 'no_path'],
  ];
  for (const [code, tries, nextTries, reason] of table) {
    const next = usdcAfterFailure(asks({ usdcTries: tries }), code);
    assert.deepEqual([next.usdcTries, next.fallbackReason], [nextTries, reason], code);
  }
  assert.equal(usdcAfterFailure(asks(), 'pathPaymentStrictSendUnderfunded'), null);
  assert.equal(usdcAfterFailure(asks(), 'paymentUnderfunded'), null);
  assert.equal(usdcAfterFailure(asks(), null), null);
});

test('the failing operation is read from the result the ledger recorded', () => {
  const failed = (tr) =>
    new xdr.TransactionResult({
      feeCharged: xdr.Int64.fromString('100'),
      result: xdr.TransactionResultResult.txFailed([xdr.OperationResult.opInner(tr)]),
      ext: new xdr.TransactionResultExt(0),
    }).toXDR('base64');
  const underMin = xdr.OperationResultTr.pathPaymentStrictSend(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendUnderDestmin());
  assert.equal(failedOperationCode(failed(underMin)), 'pathPaymentStrictSendUnderDestmin');
  const underfunded = xdr.OperationResultTr.payment(xdr.PaymentResult.paymentUnderfunded());
  assert.equal(failedOperationCode(failed(underfunded)), 'paymentUnderfunded');
  const late = new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString('100'),
    result: xdr.TransactionResultResult.txTooLate(),
    ext: new xdr.TransactionResultExt(0),
  }).toXDR('base64');
  assert.equal(failedOperationCode(late), null);
  assert.equal(failedOperationCode(undefined), null);
  assert.equal(failedOperationCode('not xdr'), null);
});

test('payouts say what was asked for and what was delivered', () => {
  const job = (payload) => ({ id: 'job', payload, txXdr: null, txHash: null, confirmedAt: null, failedAt: null });
  const old = serializePayout(job({ ...asks(), requestedAsset: undefined, minReceiveAtomic: undefined }), Networks.TESTNET);
  assert.deepEqual(
    [old.requestedAsset, old.deliveredAsset, old.deliveredAmountAtomic, old.minReceiveAtomic, old.fallbackReason],
    [null, null, null, null, null],
  );
  const delivered = serializePayout(job({ ...asks(), deliveredAsset: 'USDC', deliveredAmountAtomic: '7500000' }), Networks.TESTNET);
  assert.deepEqual(
    [delivered.amountAtomic, delivered.requestedAsset, delivered.deliveredAsset, delivered.deliveredAmountAtomic, delivered.minReceiveAtomic],
    ['30000000', 'USDC', 'USDC', '7500000', '7425000'],
  );
  const fellBack = serializePayout(
    job({ ...asks({ fallbackReason: 'no_trustline' }), deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000' }),
    Networks.TESTNET,
  );
  assert.deepEqual([fellBack.deliveredAsset, fellBack.fallbackReason], ['XLM', 'no_trustline']);
});

/** The result XDR of a successful strict-send path payment that delivered this many USDC stroops. */
function pathPaymentSuccess(deliveredAtomic) {
  const success = new xdr.PathPaymentStrictSendResultSuccess({
    offers: [],
    last: new xdr.SimplePaymentResult({
      destination: Keypair.random().xdrAccountId(),
      asset: new Asset('USDC', issuer).toXDRObject(),
      amount: xdr.Int64.fromString(String(deliveredAtomic)),
    }),
  });
  const tr = xdr.OperationResultTr.pathPaymentStrictSend(xdr.PathPaymentStrictSendResult.pathPaymentStrictSendSuccess(success));
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString('100'),
    result: xdr.TransactionResultResult.txSuccess([xdr.OperationResult.opInner(tr)]),
    ext: new xdr.TransactionResultExt(0),
  }).toXDR('base64');
}

test('a landed path payment reads its delivered amount from the transaction result when the operation record lacks it', async () => {
  assert.equal(deliveredFromResult(pathPaymentSuccess(66496296n)), 66496296n);
  assert.equal(deliveredFromResult(undefined), null);
  assert.equal(deliveredFromResult('not xdr'), null);
  const source = Keypair.random();
  const signed = new TransactionBuilder(new Account(source.publicKey(), '7'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(
      Operation.pathPaymentStrictSend({
        sendAsset: Asset.native(),
        sendAmount: '3',
        destination: guest,
        destAsset: new Asset('USDC', issuer),
        destMin: '0.7425',
      }),
    )
    .setTimeout(180)
    .build();
  signed.sign(source);
  const hash = signed.hash().toString('hex');
  const original = globalThis.fetch;
  globalThis.fetch = async (url) =>
    String(url).endsWith('/operations')
      ? Response.json({ _embedded: { records: [{ type: 'path_payment_strict_send' }] } }) // no amount
      : Response.json({ hash, successful: true, result_xdr: pathPaymentSuccess(7500000n) });
  try {
    assert.deepEqual(await deliveryOf(signed.toXDR(), hash, Networks.TESTNET), { deliveredAsset: 'USDC', deliveredAmountAtomic: '7500000' });
  } finally {
    globalThis.fetch = original;
  }
});

test('changed payout terms are stored in the same compare-and-set as the signed bytes', async () => {
  const calls = [];
  const db = { outbox: { updateMany: async (args) => (calls.push(args), { count: 1 }) } };
  await storeSignedPayout(db, 'job-1', 'xdr', 'hash', asks({ fallbackReason: 'no_trustline' }));
  await storeSignedPayout(db, 'job-1', 'xdr', 'hash');
  // The bytes go only onto a job that is unsigned and not yet confirmed; with a worker id, only under that worker's lock.
  assert.deepEqual(calls[0].where, { id: 'job-1', txXdr: null, confirmedAt: null, lockedBy: undefined });
  await storeSignedPayout(db, 'job-1', 'xdr', 'hash', undefined, 'worker-1');
  assert.deepEqual(calls[2].where, { id: 'job-1', txXdr: null, confirmedAt: null, lockedBy: 'worker-1' });
  assert.equal(calls[0].data.payload.fallbackReason, 'no_trustline');
  assert.ok(!('payload' in calls[1].data));
  const lost = { outbox: { updateMany: async () => ({ count: 0 }) } };
  await assert.rejects(storeSignedPayout(lost, 'job-1', 'xdr', 'hash', asks()), /payout_xdr_conflict/);
});

test('caches expire and never hold more than their cap', () => {
  const cache = new TtlCache(1000, 2);
  cache.set('a', 1, 0);
  cache.set('b', null, 0);
  assert.equal(cache.get('b', 10), null); // a cached null is a hit, not a miss
  cache.set('c', 3, 0);
  assert.deepEqual([cache.size, cache.get('a', 10), cache.get('c', 10)], [2, undefined, 3]); // the oldest went first
  assert.equal(cache.get('c', 1000), undefined); // expired
});
