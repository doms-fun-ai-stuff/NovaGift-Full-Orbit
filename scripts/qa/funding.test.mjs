import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Account,
  Asset,
  Keypair,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  DEPOSIT_SCAN_PAGE,
  HorizonUnavailableError,
  scanDeposits,
  computeFloat,
  generateDepositMemo,
  horizonGetWithLedger,
  summarizeFunding,
  verifyDeposit,
} from '../../server/src/lib/funding.ts';
import {
  PayoutWaitError,
  decideReconcile,
  feeFromStats,
  serializePayout,
  unknownOutcomeError,
} from '../../server/src/lib/payout-reconcile.ts';

const owner = Keypair.random();
const distribution = Keypair.random().publicKey();
const memo = 'NG-ABCDEFGH23';
const ctx = { networkPassphrase: Networks.TESTNET, distributionAddress: distribution, ownerWallet: owner.publicKey(), memo };

// A signed deposit and the Horizon record the network would keep for it.
function deposit({
  passphrase = Networks.TESTNET,
  source = owner,
  ops = [Operation.payment({ destination: distribution, asset: Asset.native(), amount: '6' })],
  txMemo = Memo.text(memo),
  successful = true,
} = {}) {
  const builder = new TransactionBuilder(new Account(source.publicKey(), '41'), { fee: '100', networkPassphrase: passphrase });
  for (const op of ops) builder.addOperation(op);
  const tx = builder.addMemo(txMemo).setTimeout(180).build();
  tx.sign(source);
  return { tx, record: { hash: tx.hash().toString('hex'), successful, ledger: 77, envelope_xdr: tx.toXDR() } };
}
const refusal = (record) => verifyDeposit(record, ctx).error;

test('verifyDeposit accepts an exact memo payment from the owner', () => {
  const { record } = deposit();
  assert.deepEqual(verifyDeposit(record, ctx), {
    ok: true,
    deposit: { txHash: record.hash, source: owner.publicKey(), amountAtomic: 60000000n, ledger: 77 },
  });
  const odd = deposit({ ops: [Operation.payment({ destination: distribution, asset: Asset.native(), amount: '6.0000001' })] });
  assert.equal(verifyDeposit(odd.record, ctx).deposit.amountAtomic, 60000001n);
});

// Whole results as XDR, without an operation: the fee, the code, nothing more.
const result = (code) => new xdr.TransactionResult({
  feeCharged: xdr.Int64.fromString('100'), result: code, ext: new xdr.TransactionResultExt(0),
}).toXDR('base64');
const WENT_THROUGH = result(xdr.TransactionResultResult.txSuccess([]));
const REFUSED = result(xdr.TransactionResultResult.txBadAuth());

test('verifyDeposit takes a record whose result contradicts it for no answer', () => {
  const { record } = deposit();
  assert.equal(verifyDeposit({ ...record, result_xdr: WENT_THROUGH }, ctx).ok, true);
  assert.equal(refusal({ ...record, successful: false, result_xdr: REFUSED }), 'deposit_failed');
  // A code that this library cannot read yet still says that the payment failed.
  assert.equal(refusal({ ...record, successful: false, result_xdr: 'AAAAAAAAAGT////uAAAAAA==' }), 'deposit_failed');
  // One operation's result of a kind that this library does not know: the code beside it is read all the same.
  const newer = Buffer.concat([Buffer.from(WENT_THROUGH, 'base64').subarray(0, 12), Buffer.from('000000010000000000000063', 'hex'), Buffer.alloc(4)]).toString('base64');
  assert.throws(() => xdr.TransactionResult.fromXDR(newer, 'base64'));
  assert.equal(verifyDeposit({ ...record, result_xdr: newer }, ctx).ok, true);
  for (const wrong of [
    { result_xdr: REFUSED }, { result_xdr: 'bad' }, { successful: false, result_xdr: WENT_THROUGH },
  ]) assert.throws(() => verifyDeposit({ ...record, ...wrong }, ctx), HorizonUnavailableError);
});

test('verifyDeposit keys a fee-bumped deposit by its inner hash', () => {
  const { tx } = deposit();
  const sponsor = Keypair.random();
  const bump = TransactionBuilder.buildFeeBumpTransaction(sponsor, '200', tx, Networks.TESTNET);
  bump.sign(sponsor);
  const record = { hash: bump.hash().toString('hex'), successful: true, ledger: 78, envelope_xdr: bump.toXDR() };
  const verdict = verifyDeposit(record, ctx);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.deposit.txHash, tx.hash().toString('hex'));
  assert.notEqual(verdict.deposit.txHash, record.hash);
  // Horizon also answers a lookup by the inner hash; that record is the same deposit.
  assert.equal(verifyDeposit({ ...record, hash: tx.hash().toString('hex') }, ctx).deposit.txHash, tx.hash().toString('hex'));
});

test('verifyDeposit refuses every deposit that is not exactly right', () => {
  const stranger = Keypair.random();
  const pay = (fields) => Operation.payment({ destination: distribution, asset: Asset.native(), amount: '6', ...fields });
  const cases = {
    deposit_failed: deposit({ successful: false }).record,
    deposit_wrong_network: deposit({ passphrase: Networks.PUBLIC }).record,
    deposit_bad_shape: deposit({ ops: [pay(), pay()] }).record,
    deposit_wrong_source: deposit({ source: stranger }).record,
    deposit_wrong_destination: deposit({ ops: [pay({ destination: stranger.publicKey() })] }).record,
    deposit_wrong_asset: deposit({ ops: [pay({ asset: new Asset('USDC', stranger.publicKey()) })] }).record,
    deposit_memo_mismatch: deposit({ txMemo: Memo.text('NG-ANOTHEREVT') }).record,
  };
  for (const [error, record] of Object.entries(cases)) assert.equal(refusal(record), error, error);

  assert.equal(refusal({ ...deposit().record, envelope_xdr: 'not-xdr' }), 'deposit_bad_shape');
  assert.equal(refusal(deposit({ ops: [Operation.createAccount({ destination: distribution, startingBalance: '6' })] }).record), 'deposit_bad_shape');
  assert.equal(refusal(deposit({ ops: [pay({ source: stranger.publicKey() })] }).record), 'deposit_wrong_source');
  assert.equal(refusal(deposit({ txMemo: Memo.none() }).record), 'deposit_memo_mismatch');
  assert.equal(refusal(deposit({ txMemo: Memo.id('42') }).record), 'deposit_memo_mismatch');
  // A record whose envelope does not hash to the recorded hash is not trusted.
  assert.equal(refusal({ ...deposit().record, hash: 'f'.repeat(64) }), 'deposit_wrong_network');
  assert.equal(verifyDeposit(deposit().record, { ...ctx, ownerWallet: null }).error, 'deposit_wrong_source');
  // An owner wallet that is the distribution account itself: paying itself adds nothing.
  const distributionKey = Keypair.random();
  const selfCtx = { ...ctx, ownerWallet: distributionKey.publicKey(), distributionAddress: distributionKey.publicKey() };
  const selfPay = deposit({
    source: distributionKey,
    ops: [Operation.payment({ destination: distributionKey.publicKey(), asset: Asset.native(), amount: '6' })],
  });
  assert.equal(verifyDeposit(selfPay.record, selfCtx).error, 'deposit_wrong_source');
});

test('reconcile decision table', () => {
  // S = 101 with a 1180 time bound. Only the checked reader can attest to a competing envelope.
  const entry = ([sequence, hash = 'other-' + sequence, innerHash = null, successful = true, envelopeVerified = false]) => ({
    hash,
    innerHash,
    envelopeVerified,
    sequence: BigInt(sequence),
    successful,
  });
  const facts = (fields) => ({
    record: null,
    txHash: 'ours',
    txSequence: 101n,
    maxTime: 1180,
    accountSequence: 101n,
    viewLedger: 500,
    viewLedgerCloseTime: null,
    history: [],
    ...fields,
    history: (fields.history ?? []).map(entry),
  });
  const table = [
    ['found and successful', { record: { successful: true } }, 'confirmed'],
    ['found and failed', { record: { successful: false } }, 'failed'],
    // The regression row: a used sequence plus a missing hash, read separately, proves nothing.
    ['used sequence, hash missing, no history', {}, 'pending'],
    ['used sequence, past the bound, no holder seen', { viewLedgerCloseTime: 2000 }, 'pending'],
    ['unverified holder could be our fee bump', { history: [[101]] }, 'pending'],
    ['another transaction holds our sequence', { history: [[101, 'other', null, true, true]] }, 'dead'],
    ['newer transactions only, slot not covered', { accountSequence: 105n, history: [[105], [104], [103], [102]] }, 'pending'],
    ['missing middle slot', { accountSequence: 105n, history: [[105], [100]], historyCoversSlot: true }, 'pending'],
    ['ours found through a fee bump', { history: [[101, 'bump', 'ours']] }, 'confirmed'],
    ['ours found failed in history', { history: [[101, 'ours', null, false]] }, 'failed'],
    ['unused, ledger closed at the bound', { accountSequence: 100n, viewLedgerCloseTime: 1180 }, 'pending'],
    ['unused, ledger closed after the bound', { accountSequence: 100n, viewLedgerCloseTime: 1181 }, 'dead'],
    ['unused, close time unknown', { accountSequence: 100n, viewLedgerCloseTime: null }, 'pending'],
    ['no time bound never expires', { accountSequence: 100n, maxTime: 0, viewLedgerCloseTime: 999999 }, 'pending'],
    ['stale account read, holder in history', { accountSequence: 100n, history: [[101, 'other', null, true, true]] }, 'dead'],
  ];
  for (const [name, fields, outcome] of table) assert.equal(decideReconcile(facts(fields)), outcome, name);
});

test('payout fee is the p90 of recent fees, clamped to 100..10,000 stroops', () => {
  assert.equal(feeFromStats({ fee_charged: { p90: '250' } }), '250');
  assert.equal(feeFromStats({ fee_charged: { p90: '40' } }), '100');
  assert.equal(feeFromStats({ fee_charged: { p90: '99999' } }), '10000');
  assert.equal(feeFromStats({ fee_charged: { p90: 'n/a' } }), '100');
  assert.equal(feeFromStats(null), '100');
});

test('an unknown outcome waits uncounted until a minute after its time bound, then counts', () => {
  const maxTime = 1_000;
  const inside = unknownOutcomeError('qa_unknown', maxTime, (maxTime + 60) * 1000);
  assert.ok(inside instanceof PayoutWaitError);
  assert.equal(inside.retryAfterMs, 5000);
  const after = unknownOutcomeError('qa_unknown', maxTime, (maxTime + 61) * 1000);
  assert.ok(!(after instanceof PayoutWaitError));
  assert.equal(after.message, 'qa_unknown');
  assert.ok(!(unknownOutcomeError('qa_unknown', 0, 0) instanceof PayoutWaitError));
});

test('an account read without a usable Latest-Ledger header is not an answer', async () => {
  const saved = { fetch: globalThis.fetch, url: process.env.HORIZON_URL };
  process.env.HORIZON_URL = 'http://127.0.0.1:1';
  const reply = (headers) => async () => Response.json({ sequence: '7' }, { headers });
  try {
    globalThis.fetch = reply({ 'Latest-Ledger': '42' });
    assert.deepEqual(await horizonGetWithLedger('/accounts/G'), { body: { sequence: '7' }, latestLedger: 42 });
    for (const headers of [{}, { 'Latest-Ledger': 'soon' }, { 'Latest-Ledger': '0' }]) {
      globalThis.fetch = reply(headers);
      await assert.rejects(horizonGetWithLedger('/accounts/G'), HorizonUnavailableError);
    }
    globalThis.fetch = async () => Response.json({}, { status: 429 }); // the public rate limit
    await assert.rejects(horizonGetWithLedger('/accounts/G'), HorizonUnavailableError);
  } finally {
    globalThis.fetch = saved.fetch;
    process.env.HORIZON_URL = saved.url;
  }
});

test('summarizeFunding keeps funded = paid + reserved + available + excess', () => {
  const ctxNone = { distributionAddress: distribution, networkPassphrase: Networks.TESTNET, float: null };
  const at = (fields, context = ctxNone) =>
    summarizeFunding(
      {
        eventId: 'evt',
        poolSize: 2,
        amountAtomic: 30000000n,
        fundedAtomic: 0n,
        paidAtomic: 0n,
        refundedAtomic: 0n,
        committedAtomic: 0n,
        passHeldAtomic: 0n,
        depositMemo: memo,
        deposits: [],
        ...fields,
      },
      context,
    );
  const states = [
    {},
    { fundedAtomic: 20000000n },
    { fundedAtomic: 60000000n },
    { fundedAtomic: 60000000n, committedAtomic: 30000000n },
    { fundedAtomic: 60000000n, committedAtomic: 30000000n, paidAtomic: 30000000n, passHeldAtomic: 30000000n },
    { fundedAtomic: 60000000n, committedAtomic: 60000000n, paidAtomic: 60000000n },
    { fundedAtomic: 80000000n, committedAtomic: 30000000n, paidAtomic: 30000000n },
  ];
  for (const fields of states) {
    const f = at(fields);
    const sum =
      BigInt(f.paidAtomic) +
      BigInt(f.reservedAtomic) +
      BigInt(f.availableAtomic) +
      BigInt(f.excessAtomic) +
      BigInt(f.refundedAtomic);
    assert.equal(sum, BigInt(f.fundedAtomic), JSON.stringify(f));
  }
  const partial = at({ fundedAtomic: 20000000n });
  assert.deepEqual(
    [partial.shortfallAtomic, partial.isFullyFunded, partial.availableAtomic, partial.deposit.amountDueAtomic],
    ['40000000', false, '20000000', '40000000'],
  );
  const midway = at(states[4]);
  assert.deepEqual([midway.paidAtomic, midway.reservedAtomic, midway.availableAtomic], ['30000000', '30000000', '0']);
  const over = at(states[6]);
  assert.deepEqual([over.excessAtomic, over.isFullyFunded, over.shortfallAtomic], ['20000000', true, '0']);
  assert.equal(at({ poolSize: 0 }).isFullyFunded, false);
  assert.equal(at({}, { ...ctxNone, distributionAddress: null }).deposit, null);
});

test('refunds leave the identity exact and shrink what can still be spent', () => {
  // A STANDARD ledger: one row, poolSize 1, amount = the 9 XLM total of three 3 XLM gifts.
  const gifts = (fields) =>
    summarizeFunding(
      {
        eventId: 'standard',
        poolSize: 1,
        amountAtomic: 90000000n,
        fundedAtomic: 90000000n,
        paidAtomic: 0n,
        refundedAtomic: 0n,
        committedAtomic: 0n,
        passHeldAtomic: 0n,
        depositMemo: memo,
        deposits: [],
        ...fields,
      },
      { distributionAddress: distribution, networkPassphrase: Networks.TESTNET, float: null },
    );
  const pick = (f) => ['paid', 'reserved', 'available', 'excess', 'refunded'].map((k) => f[k + 'Atomic']);
  const identity = (f) =>
    pick(f).reduce((sum, v) => sum + BigInt(v), 0n) === BigInt(f.fundedAtomic);

  const sent = gifts({ passHeldAtomic: 90000000n });
  assert.deepEqual(pick(sent), ['0', '90000000', '0', '0', '0']);
  // Two gifts paid, the third expired: its 3 XLM is available again.
  const expired = gifts({ committedAtomic: 60000000n, paidAtomic: 60000000n });
  assert.deepEqual(pick(expired), ['60000000', '0', '30000000', '0', '0']);
  // The host takes it back: refunded, and no longer available to spend.
  const refunded = gifts({ committedAtomic: 60000000n, paidAtomic: 60000000n, refundedAtomic: 30000000n });
  assert.deepEqual(pick(refunded), ['60000000', '0', '0', '0', '30000000']);
  // An overpayment is excess until refunded; refunding it leaves the gifts untouched.
  const over = gifts({ fundedAtomic: 120000000n, passHeldAtomic: 90000000n });
  assert.deepEqual(pick(over), ['0', '90000000', '0', '30000000', '0']);
  const overRefunded = gifts({ fundedAtomic: 120000000n, passHeldAtomic: 90000000n, refundedAtomic: 30000000n });
  assert.deepEqual(pick(overRefunded), ['0', '90000000', '0', '0', '30000000']);
  for (const f of [sent, expired, refunded, over, overRefunded]) assert.ok(identity(f), JSON.stringify(pick(f)));
  // What is due is measured against what the ledger may still spend: a refund makes that amount due again.
  assert.deepEqual([refunded.shortfallAtomic, refunded.isFullyFunded, refunded.deposit.amountDueAtomic], ['30000000', false, '30000000']);
  const refundedBeforeSending = gifts({ refundedAtomic: 30000000n });
  assert.deepEqual([refundedBeforeSending.shortfallAtomic, refundedBeforeSending.isFullyFunded], ['30000000', false]);
  assert.ok(identity(refundedBeforeSending));
  assert.equal(gifts().isFullyFunded, true);
});

test('payouts say what they pay for', () => {
  const job = (payload) => ({ id: 'job', payload, txXdr: null, txHash: null, confirmedAt: null, failedAt: null });
  const base = { recipient: 'G', amount: '3', amountAtomic: '30000000', assetCode: 'XLM', projectId: 'p' };
  const gift = serializePayout(job({ ...base, claimId: 'pass', sponsorType: 'GIFT', recipientId: 'r1' }), Networks.TESTNET);
  assert.deepEqual([gift.kind, gift.recipientId, gift.codeId], ['GIFT', 'r1', null]);
  const refund = serializePayout(job({ ...base, claimId: 'event', sponsorType: 'REFUND' }), Networks.TESTNET);
  assert.deepEqual([refund.kind, refund.recipientId, refund.amountAtomic], ['REFUND', null, '30000000']);
  const scan = serializePayout(job({ ...base, claimId: 'code', sponsorType: 'QR_EVENT' }), Networks.TESTNET);
  assert.deepEqual([scan.kind, scan.codeId], ['QR', 'code']);
});

test('float subtracts what events are owed and the base reserve', () => {
  const account = {
    sequence: '1',
    subentry_count: 1,
    num_sponsoring: 1,
    num_sponsored: 0,
    balances: [{ asset_type: 'native', balance: '13.0000000' }],
  };
  // (2 + 1 subentry + 1 sponsoring) x 0.5 XLM = 2 XLM reserve.
  assert.deepEqual(computeFloat(account, 80000000n), {
    balanceAtomic: '130000000',
    reserveAtomic: '20000000',
    liabilitiesAtomic: '80000000',
    feeFloatAtomic: '30000000',
  });
  assert.equal(computeFloat(null, 0n).reserveAtomic, '0');
});

test('deposit memos fit MEMO_TEXT and avoid look-alike characters', () => {
  const memos = new Set(Array.from({ length: 200 }, generateDepositMemo));
  assert.equal(memos.size, 200);
  for (const m of memos) assert.match(m, /^NG-[A-HJ-NP-Z2-9]{10}$/);
});

test('the deposit scan finds unposted deposits in one read, records each once and refuses the rest', async () => {
  const recorded = new Map();
  let funded = 0n;
  const tx = {
    $queryRaw: async () => [],
    eventDeposit: {
      findUnique: async ({ where }) => recorded.get(where.txHash) ?? null,
      create: async ({ data }) => {
        const row = { ...data, createdAt: new Date() };
        recorded.set(data.txHash, row);
        return row;
      },
    },
    qrEvent: { update: async ({ data }) => (funded += data.fundedAtomic.increment) },
  };
  const db = { $transaction: (fn) => fn(tx), eventDeposit: tx.eventDeposit };
  const since = new Date('2026-12-19T12:00:00Z');
  const at = (minutes) => new Date(since.getTime() + minutes * 60_000).toISOString();
  const pay = (amount) => [Operation.payment({ destination: distribution, asset: Asset.native(), amount })];
  const mine = deposit(); // 6 XLM from the owner with the memo, never posted
  const stranger = deposit({ source: Keypair.random(), ops: pay('5') }); // someone else, the same memo
  const otherMemo = deposit({ txMemo: Memo.text('NG-OTHERMEMO2'), ops: pay('3') });
  const failed = deposit({ ops: pay('2'), successful: false });
  const old = deposit({ ops: pay('1') }); // from before the project existed: outside the window
  const history = [
    { ...mine.record, created_at: at(5) }, // no memo fields: read from the envelope
    { ...stranger.record, created_at: at(4), memo_type: 'text', memo },
    { ...otherMemo.record, created_at: at(3), memo_type: 'text', memo: 'NG-OTHERMEMO2' },
    { ...failed.record, created_at: at(2) },
    { ...old.record, created_at: at(-60) },
  ];
  const original = globalThis.fetch;
  const reads = [];
  globalThis.fetch = async (url) => {
    reads.push(String(url));
    return Response.json({ _embedded: { records: history } });
  };
  try {
    const input = { eventId: 'event-1', memo, ownerWallet: owner.publicKey(), since, distributionAddress: distribution };
    assert.deepEqual(await scanDeposits(db, input), { recorded: 1, found: 2, refused: 1, complete: true });
    assert.equal(funded, 60000000n);
    assert.equal(reads.length, 1); // one bounded page, no lookup per transaction
    assert.ok(reads[0].endsWith('/accounts/' + distribution + '/transactions?order=desc&limit=200&include_failed=true'));
    assert.deepEqual(await scanDeposits(db, input), { recorded: 0, found: 2, refused: 1, complete: true });
    assert.equal(funded, 60000000n); // recorded exactly once
    // A full page that never reaches back to the project's creation cannot vouch for older history.
    const full = Array.from({ length: DEPOSIT_SCAN_PAGE }, () => ({ ...otherMemo.record, created_at: at(10) }));
    globalThis.fetch = async () => Response.json({ _embedded: { records: full } });
    assert.equal((await scanDeposits(db, input)).complete, false);
    // Horizon trouble, a 429 included, records nothing.
    globalThis.fetch = async () => new Response('slow down', { status: 429 });
    await assert.rejects(scanDeposits(db, input), HorizonUnavailableError);
    assert.equal(recorded.size, 1);
  } finally {
    globalThis.fetch = original;
  }
});
