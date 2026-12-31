// The independent review of the evidence (24 December 2026) reached 20 of 20 with made-up records. Each of its
// records is one test here, on this exporter's own fixture, and each is refused for its own reason. The rest are the
// neighbours of those records: every column, every figure on a page, every time that nobody had compared before.
//
// What stays true: records that agree in everything cannot be told from observed ones by comparing them. That a run
// happened rests on the run (README.md, "What the owner's checker does not check").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Asset, Keypair, Operation } from '@stellar/stellar-sdk';
import { digest, parse } from './common.mjs';
import { collectRun, run } from './export-evidence.mjs';
import { conversionRow, depositRows } from './preparations.mjs';
import { build, scenario } from './test-fixture.mjs';

/** Converted, funded, activated, Maya paid: the longest common way. Accepted as it is. */
async function paid(options = {}) {
  const s = await scenario(options);
  await s.swap();
  s.mark('ready');
  s.deposit();
  s.mark('funded');
  s.activate();
  s.payout(1);
  s.mark('paid');
  s.row();
  const [a] = s.event.conversions;
  return { s, a, own: conversionRow(a), deposit: depositRows(a)[0], job: s.snap.jobs[0], pass: null };
}
/** The same, with ticket 2 saved until its time runs out and the money sent back. */
async function refunded({ after = 6000 } = {}) {
  const x = await paid({ id: 'expire' });
  const { s } = x;
  s.save();
  s.close();
  const early = after < 5000;
  if (early) s.payout(); // before the clock was moved, and shown only after it
  s.snap.at = new Date(+s.snap.at + (early ? 6000 : after));
  s.mark('expired');
  if (!early) s.payout();
  s.mark('refunded');
  return { ...x, refund: s.snap.jobs.at(-1) };
}
/** Every record refused, one by one, each for its own reason and no other. */
function refuses(title, make, records) {
  for (const [name, [change, reason]] of Object.entries(records))
    test(title + ': ' + name, async () => {
      const x = await make();
      await change(x);
      assert.throws(x.s.row, reason);
    });
}

test('the records these tests start from are accepted', async () => {
  assert.equal((await paid()).s.row().credits.length, 1);
  assert.equal((await refunded()).s.row().refunds.length, 1);
});

// ------------------------------------------------------- 3. records that contradict each other

const COLUMNS = /a ledger, fee, result or time its state cannot have/;
const CONVERSION = /a ledger, amount, fee, failure or time its state cannot have/;
refuses('a completed conversion', paid, {
  'with a failure code': [({ a }) => (a.failureCode = 'op_over_source_max'), CONVERSION],
  'without the time it was settled': [({ a }) => (a.resolvedAt = null), CONVERSION],
  'with another fee for the payment after it': [({ a }) => (a.depositFeeAtomic = 999n), /estimate, fee or quote terms/],
  'with a failed result on its own reservation': [({ own }) => (own.resultCode = 'op_underfunded'), COLUMNS],
  'with a reservation that was never settled': [({ own }) => (own.resolvedAt = null), COLUMNS],
  'with a deposit reservation of another fee': [({ deposit }) => (deposit.feeChargedAtomic = 999n), /another fee than the ledger's/],
  'with a failed result on the deposit reservation': [({ deposit }) => (deposit.resultCode = 'paymentUnderfunded'), COLUMNS],
  'with a deposit reservation on another ledger': [({ deposit }) => deposit.ledger++, /VERIFIED deposit row/],
});
test('a fee on a VERIFIED deposit reservation that is the ledger\'s is no contradiction', async () => {
  const { s, deposit } = await paid();
  deposit.feeChargedAtomic = 100n;
  assert.equal(s.row().fundedXlm, '6.0000000');
});

async function waiting() {
  const s = await scenario();
  await s.swap();
  s.mark('ready');
  const [a] = s.event.conversions;
  return { s, a, own: conversionRow(a), released: s.prepareDeposit(a) };
}
refuses('a reservation that waits', waiting, {
  'with a fee charged': [({ released }) => (released.feeChargedAtomic = 100n), COLUMNS],
  'with a result': [({ released }) => (released.resultCode = 'sequence_taken'), COLUMNS],
  'with a ledger': [({ released }) => (released.ledger = 9), COLUMNS],
  'with the time it was settled': [({ released }) => (released.resolvedAt = new Date()), COLUMNS],
});
test('a quote nobody approved may hold nothing of a result', async () => {
  for (const [field, value] of [
    ['ledger', 5],
    ['actualSourceAtomic', 1n],
    ['feeChargedAtomic', 100n],
    ['failureCode', 'op_no_trust'],
    ['resolvedAt', new Date()],
  ]) {
    const s = await scenario();
    const a = await s.quote();
    s.row();
    a[field] = value;
    assert.throws(s.row, CONVERSION, field);
  }
});
test('sequence_taken is only possible once another transaction has used the number', async () => {
  const s = await scenario();
  const a = await s.quote();
  s.prepareSwap(a);
  s.mark('declined-swap');
  const own = conversionRow(a);
  const latest = { sequence: s.ledger.latest.sequence, closedAt: new Date(+own.validUntil + 1000).toISOString() };
  Object.defineProperty(s.snap, 'latest', { value: latest });
  Object.assign(a, { state: 'EXPIRED', resolvedAt: new Date() });
  Object.assign(own, { state: 'EXPIRED', resolvedAt: new Date() });
  assert.equal(s.row().swapAttempts.length, 0);
  own.resultCode = 'sequence_taken';
  assert.throws(s.row, COLUMNS);
});

test('a credited deposit whose reservation still waits, on a conversion that is not complete (deposit-restart)', async () => {
  const { s, a, deposit } = await paid({ id: 'deposit-restart' });
  a.state = 'CONVERTED';
  Object.assign(deposit, { state: 'PREPARED', ledger: null, resolvedAt: null });
  assert.throws(s.row, /credited deposit whose reservation is not VERIFIED/);
});
test('a deposit the app made after a conversion, without its link (partial)', async () => {
  const lost = async (change) => {
    const x = await paid({ id: 'partial', prior: '0' });
    x.a.state = 'CONVERTED';
    change(x);
    return x.s;
  };
  // The reservation is gone: the page sent a payment nobody reserved.
  assert.throws((await lost(({ a }) => a.attempts.pop())).row, /without an approval|no reservation/);
  // It is there, and names no conversion.
  const plain = await lost(({ a, s }) => {
    const row = a.attempts.pop();
    Object.assign(row, { conversionId: null, route: 'XLM' });
    Object.defineProperty(s.event, 'depositAttempts', { get: () => [...a.attempts, row] });
  });
  assert.throws(plain.row, /deposit released after a conversion is not linked to it/);
  // It names a conversion, and that conversion does not know it.
  const orphan = await lost(({ a, s }) => {
    const row = a.attempts.pop();
    Object.defineProperty(s.event, 'depositAttempts', { get: () => [...a.attempts, row] });
  });
  assert.throws(orphan.row, /linked to a conversion that is not of this event/);
});

refuses('a paid gift', paid, {
  'whose job names two amounts': [({ job }) => (job.payload.amount = '9'), /two different amounts/],
  'whose job delivered another amount': [({ job }) => (job.payload.deliveredAmountAtomic = '1'), /destination or amount/],
  'whose job delivered another asset': [({ job }) => (job.payload.deliveredAsset = 'USDC'), /destination or amount/],
  'whose job does not say what it delivered': [({ job }) => delete job.payload.deliveredAsset, /destination or amount/],
  'whose job asked for USDC': [({ job }) => (job.payload.requestedAsset = 'USDC'), /another asset/],
  'whose job has the key of another claim': [({ job }) => (job.dedupeKey = 'qr_payout:internal-2'), /key of another claim/],
  'whose job still holds an error': [({ job }) => (job.lastError = 'anything'), /payout times or error/],
  'whose job was confirmed before its ledger': [({ job }) => (job.confirmedAt = new Date(1)), /payout times or error/],
  'whose job was sent after its ledger': [({ job }) => (job.submittedAt = new Date(+job.submittedAt + 5000)), /payout times or error/],
  'whose job was never sent': [({ job }) => (job.submittedAt = null), /payout times or error/],
});

const hour = 3_600_000;
const SETTLED = /was settled before its ledger or after this reading/;
refuses('a stored time that cannot be', paid, {
  'a conversion settled in 1970': [({ a }) => (a.resolvedAt = new Date(1)), SETTLED],
  'a conversion settled before the ledger of its deposit': [({ a }) => (a.resolvedAt = new Date(+a.resolvedAt - hour)), SETTLED],
  'a conversion settled after the reading': [({ a }) => (a.resolvedAt = new Date(+a.resolvedAt + hour)), SETTLED],
  "the conversion's reservation settled before its ledger": [({ own }) => (own.resolvedAt = new Date(+own.resolvedAt - hour)), SETTLED],
  'the reservation of the deposit settled after the reading': [({ deposit }) => (deposit.resolvedAt = new Date(+deposit.resolvedAt + hour)), SETTLED],
  'a quote older than the case': [
    ({ a }) => Object.assign(a, { quotedAt: new Date(+a.quotedAt - hour), expiresAt: new Date(+a.expiresAt - hour) }),
    /quote expires before|older than this case/,
  ],
  'a deposit counted before its ledger': [({ s }) => (s.event.deposits[0].createdAt = new Date(1)), /deposit was counted before its ledger/],
  'a deposit counted after the reading': [({ s }) => (s.event.deposits[0].createdAt = new Date(Date.now() + hour)), /deposit was counted before its ledger or after/],
  'a payment signed before the case': [({ job }) => (job.submittedAt = new Date(+job.submittedAt - hour)), /from before this case/],
  'a payment finished after the reading': [({ job }) => (job.processedAt = new Date(+job.processedAt + hour)), /after this reading/],
});
test("a time by the copy's own clock counts as well, once the clock was moved", async () => {
  const { s, a } = await refunded();
  a.resolvedAt = new Date(+a.resolvedAt + s.snap.offsetMs);
  assert.equal(s.row().refunds.length, 1);
  a.resolvedAt = new Date(+a.resolvedAt + s.snap.offsetMs + hour);
  assert.throws(s.row, SETTLED);
});
refuses('a ticket nobody used', paid, {
  'held although no spot is saved': [({ s }) => (s.event.codes[1].status = 'RESERVED'), /held by no saved spot/],
  'with a payment': [({ s, job }) => (s.event.codes[1].claimTxHash = job.txHash), /though nobody used it/],
  'in a state no server gives it': [({ s }) => (s.event.codes[1].status = 'EXPIRED'), /held by no saved spot/],
});

test('a saved spot nobody collected names no guest and no payment', async () => {
  for (const field of ['claimTxHash', 'walletAddress']) {
    const { s, refund } = await refunded();
    s.event.project.claimPasses[0][field] = field === 'claimTxHash' ? refund.txHash : s.f.identities.maya;
    assert.throws(s.row, /saved spot names a guest or a payment/);
  }
});

// ------------------------------------------------------- 5. attempts and times

const again = ({ s }, hash) => (s.snap.state.submissions[hash] = 2);
refuses('one submission too many', paid, {
  'of a payout (repeat)': [(x) => again(x, x.job.txHash), /was sent more than once/],
  'of a conversion, with its step but without the page': [
    (x) => {
      again(x, x.own.txHash);
      x.s.trace.splice(2, 0, { name: 'swap', t: x.s.trace[1].t, seen: 'api' });
      x.s.pages((record) => {
        record.handed[x.own.txHash] = 1;
      });
    },
    /another number of times than the page sent it/,
  ],
});
test('one submission too many: of a refund (expire)', async () => {
  const x = await refunded();
  again(x, x.refund.txHash);
  assert.throws(x.s.row, /was sent more than once/);
});
test('a refund that settled before the saved ticket had run out, although it has by the close', async () => {
  const { s } = await refunded({ after: 0 });
  assert.throws(s.row, /refund was sent before the saved ticket/);
});
test('a refund is timed by the copy\'s clock, and the recorded clock must end where the copy\'s is', async () => {
  const { s } = await refunded();
  s.pages((record) => {
    record.clock = [];
  });
  assert.throws(s.row, /recorded clock is not the copy's/);
  // A move belongs between two checkpoints of its own case: not after the close, not before the opening, and not before
  // the checkpoint of the active event, which read the clock as well.
  const opened = Date.parse(s.f.opening.at) - s.f.opening.offsetMs;
  for (const [t, reason] of [
    [opened + 3_600_000, /outside the case/],
    [opened - 1, /outside the case/],
    [opened + 1, /not the copy's at a checkpoint/],
  ]) {
    s.pages((record) => {
      record.clock[0].t = t;
    });
    assert.throws(s.row, reason);
  }
});
test('a quote called expired before its time (stale)', async () => {
  const s = await scenario({ id: 'stale' });
  const a = await s.quote();
  s.mark('expired');
  Object.assign(a, { state: 'EXPIRED', resolvedAt: new Date() }); // superseded, not run out
  assert.throws(s.row, /called expired before its time/);
  Object.assign(a, { state: 'QUOTED', resolvedAt: null });
  assert.throws(s.row, /expired contradicts/);
  Object.assign(a, { state: 'EXPIRED', resolvedAt: new Date() });
  s.trace.pop();
  s.snap.at = new Date(+a.expiresAt + 1);
  s.mark('expired');
  const saved = s.result();
  assert.equal(saved.row.swapAttempts.length, 0);
  // A runner sets the clock back when its case is over, and the export and the last look come after that.
  s.snap.at = new Date();
  assert.equal(s.result(saved).fingerprint, saved.fingerprint);
});
test('a held gift whose ticket anybody could collect (hold)', async () => {
  const { s } = await paid({ id: 'hold' });
  s.save();
  s.row();
  s.event.codes[1].status = 'ACTIVE';
  assert.throws(s.row, /held ticket is not reserved/);
});

const usdcToXlm = (s) =>
  Operation.pathPaymentStrictReceive({ sendAsset: s.asset, sendMax: '5', destination: s.host.publicKey(), destAsset: Asset.native(), destAmount: '1', path: [] });
test('nothing of the case may move after its close', async () => {
  const later = {
    'a payment by the organizer': (s) => s.submit(s.host, s.payment(s.f.identities.distribution, '1'), s.f.memo),
    'a conversion by the organizer': (s) => s.submit(s.host, usdcToXlm(s)),
    'a second gift to Maya': (s) => s.submit(s.distribution, s.payment(s.f.identities.maya, '3')),
    'a payment to the organizer': (s) => s.submit(s.distribution, s.payment(s.host.publicKey(), '3')),
  };
  for (const [what, act] of Object.entries(later)) {
    const { s } = await paid();
    const saved = s.result();
    s.result(saved);
    act(s);
    assert.throws(() => s.result(saved), /transaction of this case after its close/, what);
  }
  const { s, job } = await paid();
  const saved = s.result();
  // The account that pays the gifts belongs to every event of the copy.
  s.submit(s.distribution, s.payment(s.maker, '3'));
  s.result(saved);
  again({ s }, job.txHash);
  assert.throws(() => s.result(saved), /sent again after its close/);
});

// ------------------------------------------------------- 2. nothing used twice

test('one run\'s records exported again under the name of another case (repeat)', async () => {
  const s = await scenario();
  s.deposit();
  s.mark('funded');
  const first = s.result();
  s.f.case = s.ctx.id = 'repeat';
  const second = s.result();
  const { observed, blocked, provenance } = await collectRun(build, (id) => ({ maya: first, repeat: second })[id]);
  assert.deepEqual(observed.cases.map((c) => c.id), ['maya']);
  assert.match(blocked.find((b) => b.id === 'repeat').reason, /also included in another case/);
  // And across separate exports the runner compares what the provenance names (tests/rig/usdc/support/join.mjs).
  const identity = (r) => r.provenance.identity;
  assert.deepEqual(identity(first), identity(second));
  assert.ok(provenance && Object.values(identity(first)).flat().every((v) => /^[0-9a-f]{24}$/.test(v)));
  assert.notEqual(identity(first).run, identity((await paid()).s.result()).run);
});

// ------------------------------------------------------- 4. the screens against the settlement

const page = (change) => ({ s, ...x }) => s.pages((record) => change(record, { s, ...x }));
const receipt = (of, change) => page((record) => change(record.receipts.find((r) => r.of === of), record));
refuses('a receipt on a page', paid, {
  'with its hash cut short, and another amount': [
    receipt('conversion', (r) => Object.assign(r, { tx: r.tx.slice(0, 20), spentUsdc: '9' })),
    /no complete transaction hash/,
  ],
  'without a hash': [receipt('gift', (r) => (r.tx = null)), /no complete transaction hash/],
  'of a transaction nobody sent': [receipt('conversion', (r) => (r.tx = '0'.repeat(64))), /no such transaction/],
  'with another amount spent': [receipt('conversion', (r) => (r.spentUsdc = '9')), /says something else/],
  'with another amount received': [receipt('conversion', (r) => (r.amountXlm = '6.0000001')), /says something else/],
  'with another fee': [receipt('conversion', (r) => (r.feeXlm = '0.0002')), /says something else/],
  'without the amount': [receipt('conversion', (r) => (r.spentUsdc = '')), /missing on the page/],
  'for another gift': [receipt('gift', (r) => (r.amountXlm = '2')), /says something else/],
  'for another address': [receipt('gift', (r) => (r.to = 'GAAA…AAAA')), /says something else/],
  'on the page of another guest': [receipt('gift', (r) => (r.page = 'guest-2')), /says something else/],
  'with another amount deposited': [receipt('deposit', (r) => (r.amountXlm = '5')), /says something else/],
  'of the conversion, never read': [page((r) => void (r.receipts = r.receipts.filter((x) => x.of !== 'conversion'))), /has no receipt on a page/],
  'of the gift, never read': [page((r) => void (r.receipts = r.receipts.filter((x) => x.of !== 'gift'))), /has no receipt on a page/],
});
refuses('a quote on the page', paid, {
  'with another estimate': [page((r) => (r.quotes[0].estimateUsdc = '1')), /not the one the server made/],
  'with another maximum': [page((r) => (r.quotes[0].maxUsdc = '1.3')), /not the one the server made/],
  'with another fee': [page((r) => (r.quotes[0].depositFeeXlm = '0.1')), /not the one the server made/],
  'never read': [page((r) => void (r.quotes = [])), /was not read from a page/],
  'shown twice as one': [page((r) => void r.quotes.push(r.quotes[0])), /not the one the server made/],
});
const inWindow = (kind, change) => page((record) => change(record.wallet.find((w) => w.kind === kind), record));
const SIGNED = /window does not say what was signed/;
refuses('the wallet\'s window', paid, {
  'with another maximum': [inWindow('conversion', (w) => (w.maxUsdc = '9')), SIGNED],
  'with another amount to receive': [inWindow('conversion', (w) => (w.amountXlm = '5')), SIGNED],
  'with another account': [inWindow('conversion', (w) => (w.from = w.from.slice(1) + 'A')), SIGNED],
  'with another amount to pay': [inWindow('payment', (w) => (w.amountXlm = '7')), SIGNED],
  'with another fee': [inWindow('payment', (w) => (w.feeXlm = '1')), SIGNED],
  'with another receiver': [inWindow('payment', (w) => (w.to = w.from)), SIGNED],
  'with another memo': [inWindow('payment', (w) => (w.memo = 'NG-OTHER')), SIGNED],
  'that nobody read': [page((r) => void r.wallet.pop()), /was not read/],
  'that was declined, and the transaction sent': [inWindow('payment', (w) => (w.answer = 'declined')), /declined transaction was sent/],
  'for a transaction the app never released': [inWindow('payment', (w) => (w.tx = '1'.repeat(64))), /never released/],
});
test('an approval that never reached the ledger, and a transaction nobody approved', async () => {
  const { s, own } = await paid();
  s.pages((r) => void delete r.handed[own.txHash]);
  assert.throws(s.row, /approved transaction was never sent/);
  s.pages((r) => void (r.handed['2'.repeat(64)] = 1));
  assert.throws(s.row, /sent without an approval/);
});
const END = /event's page/;
refuses('the event\'s page at the end', refunded, {
  'without a payout': [page((r) => void r.eventPage.payouts.pop()), END],
  'with a payout of another amount': [page((r) => (r.eventPage.payouts[0].amountXlm = '4')), END],
  'with a payout that still waits': [page((r) => (r.eventPage.payouts[0].status = 'queued')), END],
  'with a payout to somebody else': [page((r) => (r.eventPage.payouts[0].to = 'GAAA…AAAA')), END],
  'without the deposit': [page((r) => void (r.eventPage.deposits = [])), END],
  'with a deposit in another ledger': [page((r) => r.eventPage.deposits[0].ledger++), END],
  'without the refund': [page((r) => (r.eventPage.refund = null)), END],
  'with another refund': [page((r) => (r.eventPage.refund.amountXlm = '1')), END],
  'with another budget': [page((r) => (r.eventPage.budget.paidXlm = '6')), /gift budget .* paidXlm/],
  'without a budget': [page((r) => (r.eventPage.budget = null)), /gift budget is incomplete/],
  'not read at all': [page((r) => (r.eventPage = null)), /was not read at the end/],
});

test('another event than the one that was typed in, with the same money (direct, decline)', async () => {
  // One ticket of 6 XLM instead of two of 3.
  const s = await scenario({ id: 'direct', pool: 1 });
  s.event.amountAtomic = parse('6');
  s.deposit();
  s.mark('funded');
  s.pages((r) => void (r.event = { gifts: 2, giftXlm: '3' }));
  assert.throws(s.row, /not the one that was typed in/);
  // A quote for 60 XLM where the event needs 6: refused by the event's own size, whatever the page says.
  const t = await scenario({ id: 'decline' });
  t.prepareSwap(await t.quote('60'));
  t.mark('declined-swap');
  assert.throws(t.row, /not for the XLM the event still needed/);
});

// ------------------------------------------------------- 6. the thank-you

async function thanked() {
  const x = await paid();
  const reply = x.s.thank();
  x.s.openThanks(reply);
  x.s.row();
  return { ...x, reply };
}
refuses('a thank-you', thanked, {
  'of 1970, read in 1970': [({ reply }) => Object.assign(reply, { at: new Date(1), readAt: new Date(2) }), /older than the confirmed payment/],
  'written before the payment was confirmed': [({ reply, job }) => (reply.at = new Date(+job.confirmedAt)), /older than the confirmed payment/],
  'sent by nobody\'s page': [page((r) => void (r.thanks.sent = [])), /not the ones the pages sent/],
  'sent by another guest\'s page': [page((r) => (r.thanks.sent[0].by = 'guest-2')), /not sent by its own guest's page/],
  'sent at another time': [page((r) => Object.assign(r.thanks.sent[0], { t: 5, until: 6 })), /not sent by its own guest's page/],
  'the server only knew already': [page((r) => (r.thanks.sent[0].created = false)), /not the ones the pages sent/],
  'read, and never opened': [page((r) => void (r.thanks.opened = [])), /the host never opened/],
  'read, and another message opened': [page((r) => (r.thanks.opened[0].alert = 'alert-9')), /the host never opened/],
  'read at another time than it was opened': [page((r) => Object.assign(r.thanks.opened[0], { t: 5, until: 6 })), /the host never opened/],
  'read because all were marked as read': [page((r) => (r.thanks.markedAllRead = 1)), /marked as read, so none counts as opened/],
});

// ------------------------------------------------------- 8. what the network showed

const QUOTE = { method: 'POST', path: '/api/qr/projects/<id>/funding/conversions/quote' };
async function refusal(id, name, requests, stored) {
  const s = await scenario({ id });
  if (stored) s.event.quoteReplies.push({ errorCode: stored });
  s.mark(name, { requests });
  s.trace[0].seen = 'screen';
  return s;
}
test('a refusal the page showed, without any request (wrong-issuer, fee-floor)', async () => {
  assert.throws((await refusal('wrong-issuer', 'blocked-issuer', [])).row, /no request for a quote was refused for its issuer/);
  assert.throws((await refusal('fee-floor', 'blocked-fee', [])).row, /no request for a quote was refused for the fees|blocked-fee/);
  const s = await scenario({ id: 'no-liquidity' });
  await s.control('market', { depth: '0' });
  await s.quote();
  s.row();
  s.pages((r) => (r.network[0].requests = []));
  assert.throws(s.row, /answered with no route/);
});
test('a refusal for another reason, or none at all, under the name of this one', async () => {
  const of = (status, error) => [{ ...QUOTE, status, error }];
  assert.throws((await refusal('wrong-issuer', 'blocked-issuer', of(422, 'insufficient_fee_balance'))).row, /refused for its issuer/);
  assert.throws((await refusal('wrong-issuer', 'blocked-issuer', of(201, null))).row, /refused for its issuer/);
  assert.throws((await refusal('wrong-issuer', 'blocked-issuer', of(422, 'wrong_issuer'), 'insufficient_fee_balance')).row, /stored a refusal the trace does not mention/);
  const s = await refusal('wrong-issuer', 'blocked-issuer', of(422, 'wrong_issuer'));
  assert.deepEqual(s.result().provenance.pages.network, {
    'blocked-issuer': [{ requests: { 'POST /api/qr/projects/<id>/funding/conversions/quote 422 wrong_issuer': 1 }, askedTheWallet: 0, sentToTheLedger: 0 }],
  });
});
test('a second account that was let in, or was asked to pay (wallet-switch)', async () => {
  const project = { method: 'GET', path: '/api/qr/projects/<id>', error: null };
  const make = async (requests) => {
    const s = await scenario({ id: 'wallet-switch' });
    await s.quote();
    s.mark('account-changed', { requests });
    return s;
  };
  (await make([{ ...project, status: 403 }])).row();
  assert.throws((await make([{ ...project, status: 200 }])).row, /did not refuse the event to the other account/);
  const asked = await make([{ ...project, status: 403 }]);
  asked.pages((r) => (r.network[1].asked = 1));
  assert.throws(asked.row, /or its wallet was asked/);
});
test('a step declined with nothing to decline, and a page that never read the funding again', async () => {
  const s = await scenario({ id: 'decline' });
  s.prepareSwap(await s.quote());
  s.mark('declined-swap');
  s.row();
  s.pages((r) => void Object.assign(r, { wallet: [], asked: { conversions: 0, payments: 0, other: 0 } }));
  assert.throws(s.row, /no request was declined|no window of the wallet asked about/);
  const t = await scenario({ id: 'leave' });
  await t.swap();
  t.mark('ready');
  t.mark('resume', { requests: [] });
  assert.throws(t.row, /did not read the event's funding again/);
  // A quote runs out in the funding, a saved ticket in the list of saved tickets: the one reading is not the other.
  const { s: spot } = await refunded();
  spot.row();
  spot.pages((r) => (r.network.find((step) => step.name === 'expired').requests = [{ method: 'GET', path: '/api/qr/projects/<id>/funding', status: 200, error: null }]));
  assert.throws(spot.row, /did not read again what ran out/);
});
test('steps that add up to other counts than the case, and a success that names an error', async () => {
  const { s } = await paid();
  for (const count of ['asked', 'handed']) {
    s.pages((r) => (r.network.at(-1)[count] += 1));
    assert.throws(s.row, /counts of the steps are not those of the case|another number of transactions by then/);
  }
  s.pages((r) => (r.network.find((step) => step.name === 'active').requests[0].error = 'forbidden'));
  assert.throws(s.row, /not in its short form/);
});
test('an activation the page never asked for, or asked for twice', async () => {
  const { s } = await paid();
  s.pages((r) => (r.network.find((step) => step.name === 'active').requests = []));
  assert.throws(s.row, /not activated as often as the page asked/);
  s.pages((r) => {
    const step = r.network.find((x) => x.name === 'active');
    step.requests.push(step.requests[0]);
  });
  assert.throws(s.row, /not activated as often as the page asked/);
});

// ------------------------------------------------------- the record itself

test('a part of the pages\' record that is missing, or one nobody knows, refuses the case', async () => {
  const { s } = await thanked();
  const parts = Object.keys(s.browser());
  assert.ok(parts.length > 9);
  for (const part of parts) {
    s.pages((r) => void delete r[part]);
    assert.throws(s.row, /browser record/, part);
  }
  s.pages((r) => (r.expected = 1));
  assert.throws(s.row, /has other fields/);
  s.pages((r) => (r.receipts[0].note = 'fine'));
  assert.throws(s.row, /has other fields/);
  s.pages((r) => void r.network.pop());
  assert.throws(s.row, /do not follow the milestones/);
  s.pages((r) => (r.network[0].requests = [{ method: 'GET', path: '/api/qr/projects/cmabc123?token=x', status: 200, error: null }]));
  assert.throws(s.row, /not in its short form/);
});

// ------------------------------------------------------- 5. the last look before a rig is wiped

test('--after: the case is what it was at its close, and the ledger has nothing new at all', async () => {
  const look = async (between) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'optc-after-')));
    const said = [console.log, console.error];
    console.log = console.error = () => {};
    try {
      const s = await scenario({ id: 'direct' });
      s.deposit();
      s.mark('funded');
      const folder = join(dir, 'direct');
      mkdirSync(folder);
      const put = (name, value) => writeFileSync(join(folder, name), JSON.stringify(value));
      put('fixture.json', s.f);
      writeFileSync(join(folder, 'milestones.jsonl'), s.trace.map((m) => JSON.stringify(m) + '\n').join(''));
      put('browser.json', s.browser());
      const at = (action) => run({ dir, offset: s.ctx.offset, build, [action]: 'direct' }, { sample: async () => s.snap });
      await at('close');
      await between({ s, put });
      await at('after');
      return JSON.parse(readFileSync(join(folder, 'after.json'), 'utf8'));
    } finally {
      [console.log, console.error] = said;
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const quiet = await look(({ s }) => {
    s.ledger.closeIdle();
    s.ledger.closeIdle();
    s.snap.at = new Date(Date.now() + 5000); // the clock may be set after the close
  });
  assert.deepEqual([Object.keys(quiet).sort().join(), quiet.ledger], ['at,closedAt,fingerprint,ledger', 4]);
  await assert.rejects(look(({ s }) => void s.submit(s.host, s.payment(s.f.identities.distribution, '1'))), /after its close/);
  // Not of this case, and still something new on a copy that belongs to this case alone.
  await assert.rejects(look(({ s }) => void s.submit(s.distribution, s.payment(s.maker, '1'))), /something new since this case closed/);
  await assert.rejects(look(({ s }) => void (s.snap.state.submissions['3'.repeat(64)] = 1)), /something new since this case closed/);
  await assert.rejects(look(({ s }) => void (s.event.fundedAtomic += 1n)), /funded|principal|deposit/);
  // Read fresh, and not only compared through the row: a price request, a time, a spendable balance, the bell.
  const MOVED = /changed since this case closed: settled/;
  await assert.rejects(look(({ s }) => s.request('/paths/strict-receive')), /changed since this case closed: pathRequests/);
  await assert.rejects(look(({ s }) => void (s.event.depositAttempts[0].resolvedAt = new Date(+s.event.depositAttempts[0].resolvedAt + 1))), MOVED);
  await assert.rejects(look(({ s }) => void (s.snap.thanks.visible += 1)), /thank-you that this event does not explain/);
  await assert.rejects(look(({ s }) => void (s.event.deposits[0].createdAt = new Date(+s.event.deposits[0].createdAt + 1))), MOVED);
  await assert.rejects(look(({ s, put }) => put('browser.json', { ...s.browser(), quotes: [{}] })), /browser record|changed/);
  assert.ok(Keypair.random());
});

// ------------------------------------------------------- the second review, of the same day

test('a deposit whose notice names its hash and no amount is a genuine one (deposit-restart, a second tab)', async () => {
  const { s, own } = await paid();
  const notice = (r) => r.receipts.find((x) => x.of === 'deposit');
  s.pages((r) => (notice(r).amountXlm = null));
  s.row();
  // It is looked up by its hash, so that must be a verified deposit of this event.
  s.pages((r) => Object.assign(notice(r), { tx: own.txHash }));
  assert.throws(s.row, /names no such transaction on the ledger/);
  s.pages((r) => (r.receipts.find((x) => x.of === 'conversion').amountXlm = null));
  assert.throws(s.row, /amount/);
});

test('a row says which export, which rig, which commit, every ticket and every setup payment it rests on', async () => {
  const s = await scenario({ prior: '6', id: 'already-funded' });
  s.activate();
  const made = s.result();
  const { row, build: commit, close, setupDeposits, identity } = made.provenance;
  assert.deepEqual([row, commit, close], [digest(made.row), build, made.fingerprint]);
  assert.equal(setupDeposits.length, s.event.deposits.length);
  assert.ok(setupDeposits.length > 0 && made.row.deposits.length === 0);
  assert.equal(identity.tickets.length, s.event.poolSize);
  // The setup payment of this case is the deposit of another: one of the two rows is not true.
  const other = (await paid({ id: 'maya' })).s.result();
  other.row.deposits[0].tx = setupDeposits[0];
  const { observed, blocked } = await collectRun(build, async (id) => ({ maya: other, 'already-funded': made })[id] ?? null);
  assert.deepEqual(observed.cases.map((c) => c.id).length, 1);
  assert.match(blocked.find((b) => b.status === 'blocked').reason, /transaction also included in another case/);
});

test('a converted event that a second, plain payment funded instead of the linked one (partial, CLOSED)', async () => {
  const { s, a, deposit } = await paid({ id: 'partial', prior: '0' });
  a.state = 'CLOSED';
  assert.throws(s.row, /conversion/);
  Object.assign(deposit, { conversionId: null, route: 'XLM' });
  a.attempts = a.attempts.filter((row) => row !== deposit);
  const rows = [...a.attempts, deposit];
  Object.defineProperty(s.event, 'depositAttempts', { value: rows });
  assert.throws(s.row, /conversion/);
  const t = await scenario({ id: 'leave' });
  await t.swap();
  t.mark('ready');
  t.row();
  t.event.conversions[0].state = 'CLOSED';
  assert.throws(t.row, /CLOSED while the event still needs its XLM/);
});

test('every released transaction was asked about in the wallet, and what still waits was declined last', async () => {
  const s = await scenario({ id: 'direct' });
  s.deposit();
  s.mark('funded');
  s.row();
  const before = s.browser();
  const extra = s.prepareDeposit({ destAtomic: 60000000n, attempts: [] });
  Object.assign(extra, { eventId: s.event.id, conversionId: null, route: 'XLM' });
  const rows = [...s.event.depositAttempts, extra];
  Object.defineProperty(s.event, 'depositAttempts', { value: rows });
  s.pages((r) => Object.assign(r, before));
  assert.throws(s.row, /no window of the wallet asked about/);
  // Answered with yes, and neither sent nor settled.
  const t = await scenario({ id: 'decline' });
  t.prepareSwap(await t.quote());
  t.mark('declined-swap');
  t.row();
  t.pages((r) => (r.wallet[0].answer = 'approved'));
  assert.throws(t.row, /approved still waits at the end/);
});
refuses("the wallet's window, once more", paid, {
  'of a kind nobody knows': [inWindow('payment', (w, r) => ((w.kind = 'other'), (r.asked.payments = 0), (r.asked.other = 0))), /window is not told apart/],
});

const LATE = /quote is older than this case, or newer than its conversion/;
refuses('a time out of its order', paid, {
  'a quote made after its own conversion': [({ a }) => ((a.quotedAt = new Date(+a.quotedAt + hour)), (a.expiresAt = new Date(+a.expiresAt + hour))), LATE],
  'a payout confirmed before it was signed, in the second of its ledger': [
    ({ s, job }) => {
      const closed = Date.parse(s.ledger.latest.closedAt);
      Object.assign(job, { confirmedAt: new Date(closed), submittedAt: new Date(closed + 1), processedAt: new Date(closed + 1) });
    },
    /payout times or error contradict its confirmation/,
  ],
  'a milestone from before the opening': [({ s }) => (s.trace[0].t -= hour), /before the opening or after the close/],
  'a milestone from after the close': [({ s }) => (s.trace.at(-1).t += hour), /before the opening or after the close/],
});
test('a gift collected after the end counts only with the saved spot, and only while that lasts (return)', async () => {
  const s = await scenario({ id: 'return' });
  s.deposit();
  s.mark('funded');
  s.activate();
  s.payout(1);
  s.mark('paid');
  s.save();
  s.close();
  s.payout(2);
  s.mark('paid');
  s.row();

  for (const swept of [false, true]) {
    const t = await scenario({ id: 'return' });
    t.deposit();
    t.mark('funded');
    t.activate();
    t.payout(1);
    t.mark('paid');
    t.save();
    t.close();
    const [pass] = t.event.project.claimPasses;
    t.snap.at = new Date(+pass.expiresAt + 1);
    if (swept) {
      // The server gave the ticket back, and somebody collected it as an ordinary one of an event that has ended.
      Object.assign(pass, { status: 'EXPIRED', qrCodeId: null });
      Object.assign(t.event.codes[1], { claimPass: null, status: 'ACTIVE' });
    }
    t.payout(2);
    t.mark('paid');
    assert.throws(t.row, swept ? /paid contradicts/ : /collected after its time/);
  }
});

refuses('the count of what the page sent', paid, {
  'before the step that sent it': [
    page((r) => {
      r.network.find((x) => x.name === 'swap').handed -= 1;
      r.network.at(-1).handed += 1;
    }),
    /swap: the page sent another number of transactions by then/,
  ],
});
const all = { method: 'POST', path: '/api/notifications/mark-all-read', status: 200, error: null };
refuses('a thank-you, once more', thanked, {
  'sent by an account and not by a guest of the case': [page((r, { s }) => (r.thanks.sent[0].by = s.f.identities.maya)), /sent by nobody of this case/],
  'refused, under the address of an account': [
    page((r, { s }) => void r.thanks.sent.push({ ...r.thanks.sent[0], by: s.f.identities.host, status: 400, created: false })),
    /sent by nobody of this case/,
  ],
  'saved, with an answer that says no': [page((r) => (r.thanks.sent[0].status = 201)), /saved without an answer/],
  'opened before it was sent': [page((r) => (r.thanks.opened[0].t = r.thanks.sent[0].t - 1)), /opened before it was sent/],
  'and all messages marked as read, uncounted': [page((r) => void r.network.at(-1).requests.push(all)), /marked all messages as read/],
});

test("the opening's own figures agree: the host's balance and what of it can be spent (fee-floor)", async () => {
  const s = await scenario();
  s.deposit();
  s.mark('funded');
  s.row();
  s.f.opening.spendableAtomic = String(BigInt(s.f.opening.spendableAtomic) + 1n);
  assert.throws(s.row, /what can be spent of it disagree/);
});

test('no public address in a row or its provenance', async () => {
  const made = (await paid({ id: 'maya' })).s.result();
  const read = async (id) => (id === 'maya' ? made : null);
  assert.equal((await collectRun(build, read)).observed.cases.length, 1);
  made.provenance.pages.replies = { sentByTheGuestsPage: [Keypair.random().publicKey() + ' 400, not saved again'] };
  const { observed, blocked } = await collectRun(build, read);
  assert.deepEqual([observed.cases.length, blocked.find((b) => b.id === 'maya').reason], [0, 'private evidence refused']);
});
