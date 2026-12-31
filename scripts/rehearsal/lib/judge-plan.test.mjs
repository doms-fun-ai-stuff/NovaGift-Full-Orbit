// The judge's plan on its own, with transactions that are built and signed here and never sent (the keys are made up on the
// spot): what passes on Testnet and on the simulation, in which order and how often, and that one step beside it is refused
// before it leaves. tests/rig/support/ledger-guard.ts asks this plan in front of the journey's browsers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Account, Address, Asset, Keypair, Memo, Operation, TransactionBuilder, nativeToScVal } from '@stellar/stellar-sdk';
import { TESTNET_HORIZON, TESTNET_PASSPHRASE } from '../../rig/lib/config.mjs';
import { CIRCLE_TESTNET_USDC_ISSUER, PaymentRefused } from './payment-guard.mjs';
import { MAX_FEE_STROOPS } from './policy.mjs';
import { toStroops } from '../../rig/lib/horizon.mjs';
import { LEAST_USDC_FOR_THE_RUN, LEAST_XLM_BACK, MAX_SWAP_FEE_STROOPS, MOST_USDC, STEPS, SWAP_BACK_USDC, SWAP_XLM, TESTNET_ROUTER, TESTNET_RPC, TESTNET_RUN, judgePlan, untilStopped } from './judge-plan.mjs';

const [organizer, guest, distribution, stranger] = Array.from({ length: 4 }, () => Keypair.random());
const MEMO = 'NG-ABCDEFGH23';
const SIM = 'http://127.0.0.1:26691';
const usdc = new Asset('USDC', CIRCLE_TESTNET_USDC_ISSUER);
const FRIENDBOT = 'https://friendbot.stellar.org/?addr=';
/** What the read-only look before a run on Testnet hands the plan: the least each swap must promise. */
const GIVEN = { leastUsdc: '18.5', leastXlmBack: '28' };

let sequence = 1;
/** One signed transaction, as in the plan but for what a test changes. */
function signed(operation, { source = organizer, signer = source, memo = null, fee = '100', seconds = 120, passphrase = TESTNET_PASSPHRASE } = {}) {
  const maxTime = seconds === null ? 0 : Math.floor(Date.now() / 1000) + seconds;
  const builder = new TransactionBuilder(new Account(source.publicKey(), String((sequence += 1))), { fee, networkPassphrase: passphrase, timebounds: { minTime: 0, maxTime } });
  for (const one of [operation].flat()) builder.addOperation(one);
  if (memo) builder.addMemo(Memo.text(memo));
  const tx = builder.build();
  tx.sign(signer);
  return tx.toXDR();
}
const line = (asset = usdc, limit) => Operation.changeTrust({ asset, ...(limit === undefined ? {} : { limit }) });
const convert = (over = {}) => Operation.pathPaymentStrictReceive({ sendAsset: usdc, sendMax: '9.7161613', destination: organizer.publicKey(), destAsset: Asset.native(), destAmount: '6', path: [], ...over });
const deposit = (over = {}) => Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '6', ...over });
const contractOf = (asset) => asset.contractId(TESTNET_PASSPHRASE);
function swap({ amountIn = BigInt(SWAP_XLM) * 10_000_000n, least = 190_000_000n, path = [contractOf(Asset.native()), contractOf(usdc)], to = organizer.publicKey(), seconds = 180, contract = TESTNET_ROUTER, name = 'swap_exact_tokens_for_tokens' } = {}) {
  const args = [
    nativeToScVal(amountIn, { type: 'i128' }),
    nativeToScVal(least, { type: 'i128' }),
    nativeToScVal(path.map((id) => new Address(id))),
    new Address(to).toScVal(),
    nativeToScVal(BigInt(Math.floor(Date.now() / 1000) + seconds), { type: 'u64' }),
  ];
  return Operation.invokeContractFunction({ contract, function: name, args });
}
/** The same call the other way: exactly 5 USDC for XLM. */
const swapBack = (over = {}) => swap({ amountIn: BigInt(SWAP_BACK_USDC) * 10_000_000n, least: 290_000_000n, path: [contractOf(usdc), contractOf(Asset.native())], ...over });
const horizon = (xdr, role = 'organizer', base = TESTNET_HORIZON) => ({ role, url: base + '/transactions', body: new URLSearchParams({ tx: xdr }).toString(), memos: [MEMO] });
const rpc = (xdr, role = 'organizer') => ({ role, url: TESTNET_RPC + '/', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params: { transaction: xdr } }), memos: [MEMO] });
const refused = (work, why) => assert.throws(work, (error) => error instanceof PaymentRefused && why.test(error.message), String(why));

/** A plan whose two wallets have asked the faucet; `upTo` steps have been sent. */
function testnet(upTo = 0, over = {}) {
  const plan = judgePlan({ mode: 'testnet', distribution: distribution.publicKey(), ...GIVEN, ...over });
  plan.faucet({ role: 'organizer', url: FRIENDBOT + organizer.publicKey() });
  plan.faucet({ role: 'guest-1', url: FRIENDBOT + guest.publicKey() });
  const all = [
    rpc(signed(line())), rpc(signed(swap(), { fee: '215000' })), rpc(signed(swapBack(), { fee: '215000' })),
    horizon(signed(convert())), horizon(signed(deposit(), { memo: MEMO })), horizon(signed(line(), { source: guest }), 'guest-1'),
  ];
  for (const request of all.slice(0, upTo)) plan.allow(request);
  return { plan, all };
}

test('Testnet: six transactions of the browsers in their order and two faucet requests, and nothing after them', () => {
  const { plan, all } = testnet();
  assert.deepEqual(all.map((request) => plan.allow(request).step), ['line', 'swap', 'swap-back', 'convert', 'deposit', 'guest-line']);
  const report = plan.report();
  assert.deepEqual([report.sent.length, report.faucet.length, report.stopped], [TESTNET_RUN.byTheBrowsers, TESTNET_RUN.faucet, null]);
  assert.equal(TESTNET_RUN.byTheBrowsers + TESTNET_RUN.byNovaGift, TESTNET_RUN.transactions);
  assert.equal(TESTNET_RUN.byTheBrowsers, STEPS.testnet.length);
  assert.equal(TESTNET_RUN.byTheBrowsers + TESTNET_RUN.byNovaGiftAtMost, TESTNET_RUN.transactionsAtMost);
  const fees = (transactions) => toStroops(TESTNET_RUN[transactions === TESTNET_RUN.transactions ? 'feesAtMostAsPlannedXlm' : 'feesAtMostXlm']) === 2n * MAX_SWAP_FEE_STROOPS + BigInt(transactions - 2) * MAX_FEE_STROOPS;
  assert.ok(fees(TESTNET_RUN.transactions) && fees(TESTNET_RUN.transactionsAtMost), 'the most in fees, as planned and at the worst');
  assert.deepEqual([report.sent[1].leastUsdcAtomic, report.sent[2].leastXlmAtomic, report.sent[3].mostUsdcAtomic], ['190000000', '290000000', '97161613']);
  assert.deepEqual([report.sent[1].does, report.sent[2].does], ['swaps exactly 100 XLM for USDC', 'swaps exactly 5 USDC back for XLM']);
  assert.deepEqual([report.sent[1].feeBidStroops, report.sent[3].feeBidStroops], ['215000', '100']);
  assert.deepEqual(report.given, { swapXlm: '100', swapBackUsdc: '5', leastUsdc: '18.5', leastXlmBack: '28', mostUsdc: '12' });
  assert.equal(new Set(report.sent.map(({ hash }) => hash)).size, 6);
  refused(() => plan.allow(horizon(signed(deposit(), { memo: MEMO }))), /everything that was planned has been sent/);
  assert.match(plan.stopped(), /everything that was planned/);
});

test('the simulation: the conversion, the deposit and the guest\'s line, on the rig\'s own ledger with its own USDC', () => {
  const issuer = Keypair.random().publicKey();
  const own = new Asset('USDC', issuer);
  const plan = judgePlan({ mode: 'sim', horizon: SIM, issuer, distribution: distribution.publicKey() });
  plan.faucet({ role: 'organizer', url: `${SIM}/friendbot?addr=${organizer.publicKey()}` });
  plan.faucet({ role: 'guest-1', url: `${SIM}/friendbot?addr=${guest.publicKey()}` });
  const send = (xdr, role) => plan.allow(horizon(xdr, role, SIM)).step;
  assert.equal(send(signed(convert({ sendAsset: own, sendMax: '1.5075' }))), 'convert');
  assert.equal(send(signed(deposit(), { memo: MEMO })), 'deposit');
  assert.equal(send(signed(line(own), { source: guest }), 'guest-1'), 'guest-line');
  assert.deepEqual(plan.report().sent.map(({ step }) => step), STEPS.sim.map(([, step]) => step));
  // Nothing of the simulation may reach Testnet, and no Soroban call is planned there.
  const other = judgePlan({ mode: 'sim', horizon: SIM, issuer, distribution: distribution.publicKey() });
  other.faucet({ role: 'organizer', url: `${SIM}/friendbot?addr=${organizer.publicKey()}` });
  refused(() => other.allow(horizon(signed(convert({ sendAsset: own, sendMax: '1.5' })))), /goes to horizon-testnet\.stellar\.org\/transactions, not to the ledger of this run/);
});

test('the same signed bytes once more are the same transaction; other bytes for the same step are not', () => {
  const { plan, all } = testnet(4);
  assert.deepEqual([plan.allow(all[3]).again, plan.allow(all[3]).step, plan.report().sent.length], [true, 'convert', 4]);
  assert.equal(plan.allow(all[1]).again, true, 'also the swap, with its larger fee');
  // Counted and written down, each time: three in all, of two transactions.
  assert.deepEqual(plan.report().sentAgain.map(({ step, hash }) => [step, hash]), [['convert', plan.report().sent[3].hash], ['convert', plan.report().sent[3].hash], ['swap', plan.report().sent[1].hash]]);
  refused(() => plan.allow(horizon(signed(convert()))), /it is a pathPaymentStrictReceive, not a payment/);
});

test('one step beside the plan is refused before it leaves, and after a refusal nothing passes', () => {
  const pays = 'the deposit';
  const cases = [
    // [how many steps came before, the request, why it is refused]
    [0, () => rpc(signed(line(new Asset('USDC', stranger.publicKey())))), /not for the USDC of this run/],
    [0, () => rpc(signed(line(usdc, '0'))), /removes the line/],
    [0, () => rpc(signed(swap())), /is a invokeHostFunction, not a USDC line/],
    [0, () => horizon(signed(line())), /takes another way to the ledger/],
    [0, () => horizon(signed(line(), { source: guest }), 'guest-1'), /next one planned is "line" of organizer/],
    [0, () => rpc(signed(line(), { fee: '10001' })), /fee of 10001 stroops/],
    [0, () => rpc(signed(line(), { seconds: null })), /no upper time limit/],
    [0, () => rpc(signed(line(), { seconds: -5 })), /time limit is past/],
    [0, () => rpc(signed(line(), { seconds: 400 })), /more than 300 seconds ahead/],
    [0, () => rpc(signed(line(), { signer: stranger })), /not signed for Testnet by its source/],
    [0, () => rpc(signed(line(), { passphrase: 'Public Global Stellar Network ; September 2015' })), /not signed for Testnet/],
    [0, () => rpc(signed(line(), { source: stranger })), /not the wallet of this browser/],
    [0, () => rpc(signed([line(), line()], { fee: '100' })), /holds 2 operations/],
    [1, () => rpc(signed(swap({ amountIn: BigInt(SWAP_XLM) * 10_000_000n + 1n }))), /not exactly 100 XLM/],
    [1, () => rpc(signed(swap({ least: 0n }))), /accepts 0 stroops of USDC in return, less than the 18\.5 of this run/],
    [1, () => rpc(signed(swap({ least: 184_999_999n }))), /accepts 184999999 stroops of USDC in return, less than the 18\.5 of this run/],
    [1, () => rpc(signed(swapBack())), /not exactly 100 XLM/],
    [1, () => rpc(signed(swap({ seconds: -5 }))), /deadline is past/],
    [1, () => rpc(signed(swap({ to: stranger.publicKey() }))), /goes to another account/],
    [1, () => rpc(signed(swap({ path: [contractOf(Asset.native()), contractOf(new Asset('USDC', stranger.publicKey()))] }))), /not XLM for the USDC of this run/],
    [1, () => rpc(signed(swap({ contract: contractOf(usdc) }))), /another contract than Soroswap/],
    [1, () => rpc(signed(swap({ name: 'swap_tokens_for_exact_tokens' }))), /not the swap of an exact amount/],
    [1, () => rpc(signed(swap({ seconds: 900 }))), /deadline is too far ahead/],
    [1, () => rpc(signed(swap(), { fee: '5000001' })), /fee of 5000001 stroops/],
    [2, () => rpc(signed(swap())), /not exactly 5 USDC/],
    [2, () => rpc(signed(swapBack({ amountIn: 50_000_001n }))), /not exactly 5 USDC/],
    [2, () => rpc(signed(swapBack({ least: 279_999_999n }))), /accepts 279999999 stroops of XLM in return, less than the 28 of this run/],
    [2, () => rpc(signed(swapBack({ path: [contractOf(Asset.native()), contractOf(usdc)] }))), /not the USDC of this run for XLM/],
    [2, () => rpc(signed(swapBack({ path: [contractOf(new Asset('USDC', stranger.publicKey())), contractOf(Asset.native())] }))), /not the USDC of this run for XLM/],
    [2, () => rpc(signed(swapBack({ to: stranger.publicKey() }))), /goes to another account/],
    [2, () => rpc(signed(swapBack({ name: 'swap_tokens_for_exact_tokens' }))), /not the swap of an exact amount/],
    [2, () => rpc(signed(swapBack({ seconds: 900 }))), /deadline is too far ahead/],
    [2, () => rpc(signed(swapBack(), { fee: '5000001' })), /fee of 5000001 stroops/],
    [2, () => horizon(signed(swapBack())), /takes another way to the ledger/],
    [2, () => horizon(signed(convert())), /takes another way to the ledger/],
    [3, () => horizon(signed(convert({ destAmount: '6.0000001' }))), /not give exactly 6 XLM/],
    [3, () => horizon(signed(convert({ sendMax: '12.0000001' }))), /more than the 12 of this run/],
    [3, () => horizon(signed(convert({ destination: stranger.publicKey() }))), /goes to another account/],
    [3, () => horizon(signed(convert({ sendAsset: new Asset('USDC', stranger.publicKey()) }))), /not pay with the USDC of this run/],
    [3, () => horizon(signed(convert(), { memo: MEMO })), /carries a memo/],
    [4, () => horizon(signed(deposit({ amount: '6.0000001' }), { memo: MEMO })), /not pay exactly 6 XLM/],
    [4, () => horizon(signed(deposit({ asset: usdc }), { memo: MEMO })), /not pay exactly 6 XLM/],
    [4, () => horizon(signed(deposit({ destination: stranger.publicKey() }), { memo: MEMO })), /distribution account/],
    [4, () => horizon(signed(deposit(), { memo: 'NG-JKLMNPQR45' })), /memo belongs to no event/],
    [4, () => horizon(signed(deposit())), /memo belongs to no event/],
    [5, () => horizon(signed(deposit(), { memo: MEMO })), /next one planned is "guest-line" of guest-1/],
    [5, () => horizon(signed(line(), { source: stranger }), 'guest-2'), /guest-2 has no wallet in this plan/],
    [5, () => ({ role: 'guest-1', url: TESTNET_RPC, body: '[]' }), /not one plain sendTransaction/],
    [5, () => ({ role: 'guest-1', url: TESTNET_HORIZON + '/transactions_async', body: '' }), /not to the ledger of this run/],
    [5, () => ({ role: 'guest-1', url: TESTNET_HORIZON + '/transactions', body: 'tx=abc' }), /its bytes are no transaction/],
  ];
  for (const [upTo, request, why] of cases) {
    const { plan, all } = testnet(upTo);
    refused(() => plan.allow(request()), why);
    refused(() => plan.allow(all[upTo]), /the run was stopped/, pays);
    assert.equal(plan.report().sent.length, upTo, 'nothing was counted for it');
  }
});

test('a stopped run is said before a press that makes somebody pay, also when it was stopped by something else than a transaction', () => {
  const { plan, all } = testnet(4);
  assert.doesNotThrow(() => plan.goOn('Claim 3 XLM'));
  refused(() => plan.allow(horizon(signed(deposit({ amount: '7' }), { memo: MEMO }))), /not pay exactly 6 XLM/);
  refused(() => plan.goOn('Claim 3 XLM'), /^Refused before it reached the ledger: "Claim 3 XLM" is not pressed: the run was stopped \(.*not pay exactly 6 XLM/);
  const busy = testnet(5).plan;
  busy.stop('Horizon answered a page with HTTP 429');
  refused(() => busy.goOn('Send 3 XLM back'), /is not pressed: the run was stopped \(Horizon answered a page with HTTP 429\)/);
  assert.equal(plan.report().sent.length, 4);
  refused(() => plan.allow(all[4]), /the run was stopped/);
});

test('the faucet: one account for each planned wallet; asking again for the same one is turned away, another one is refused', () => {
  const fresh = () => judgePlan({ mode: 'testnet', distribution: distribution.publicKey(), ...GIVEN });
  const plan = fresh();
  assert.equal(plan.faucet({ role: 'organizer', url: FRIENDBOT + organizer.publicKey() }), true);
  assert.equal(plan.faucet({ role: 'organizer', url: FRIENDBOT + organizer.publicKey() }), false, 'a page asks once more while its account is not to be seen yet');
  assert.deepEqual([plan.stopped(), plan.report().faucetTurnedAway, plan.account('organizer')], [null, ['organizer'], organizer.publicKey()]);
  // The faucet answered well: asking again is still turned away.
  plan.faucetAnswered({ role: 'organizer', ok: true });
  assert.equal(plan.faucet({ role: 'organizer', url: FRIENDBOT + organizer.publicKey() }), false);
  assert.deepEqual(plan.report().faucet, [{ role: 'organizer', account: organizer.publicKey(), asked: 1, answers: [true] }]);
  refused(() => plan.faucet({ role: 'organizer', url: FRIENDBOT + stranger.publicKey() }), /second account/);
  refused(() => fresh().faucet({ role: 'guest-2', url: FRIENDBOT + stranger.publicKey() }), /planned without a wallet/);
  refused(() => fresh().faucet({ role: 'organizer', url: `https://faucet.example.org/?addr=${organizer.publicKey()}` }), /not the one of this run/);
  refused(() => fresh().faucet({ role: 'organizer', url: FRIENDBOT }), /for no account/);
  // Without its faucet request a browser has no wallet it may sign with.
  refused(() => fresh().allow(rpc(signed(line()))), /organizer has no wallet in this plan/);
});

test('the faucet\'s answer failed: one more request for the same account passes, and no third', () => {
  const ask = (plan, who = organizer) => plan.faucet({ role: 'organizer', url: FRIENDBOT + who.publicKey() });
  const plan = judgePlan({ mode: 'testnet', distribution: distribution.publicKey(), ...GIVEN });
  plan.faucetAnswered({ role: 'organizer', ok: false }); // of nothing that was asked: it counts for nothing
  assert.equal(ask(plan), true);
  assert.equal(plan.faucetFailedOnce('organizer'), false, 'not before the answer is known');
  assert.equal(ask(plan), false, 'while the first is unanswered a repeat is turned away');
  plan.faucetAnswered({ role: 'organizer', ok: false });
  assert.equal(plan.faucetFailedOnce('organizer'), true);
  refused(() => ask(plan, stranger), /second account/, 'also after a failed answer: the one further request is for the same account');
  // That refusal stopped the plan it was asked of: a new one for the rest.
  const again = judgePlan({ mode: 'testnet', distribution: distribution.publicKey(), ...GIVEN });
  ask(again);
  again.faucetAnswered({ role: 'organizer', ok: false });
  assert.equal(ask(again), true, 'the one further request');
  assert.equal(again.faucetFailedOnce('organizer'), false);
  assert.equal(ask(again), false, 'no third while the second is unanswered');
  again.faucetAnswered({ role: 'organizer', ok: false });
  assert.equal(ask(again), false, 'and none after the second failed too');
  again.faucetAnswered({ role: 'organizer', ok: true }); // a third answer belongs to no request
  assert.deepEqual(again.report().faucet, [{ role: 'organizer', account: organizer.publicKey(), asked: 2, answers: [false, false] }]);
  assert.deepEqual([again.report().faucetTurnedAway, again.stopped()], [['organizer', 'organizer'], null]);
  assert.equal(TESTNET_RUN.faucetAtMost, 2 * TESTNET_RUN.faucet);
});

test('a line is written before anything leaves; when it cannot be written, nothing leaves and the run is stopped', () => {
  const lines = [];
  const { plan, all } = testnet(0, { note: (line) => lines.push(line) });
  plan.allow(all[0]);
  plan.allow(all[0]);
  assert.deepEqual(lines.map(({ what, step, role, ask }) => [what, step ?? ask, role]), [['faucet', 1, 'organizer'], ['faucet', 1, 'guest-1'], ['send', 'line', 'organizer'], ['the same bytes again', 'line', 'organizer']]);
  assert.deepEqual([lines[2].hash, lines[2].by, lines[2].account], [plan.report().sent[0].hash, 'the Soroban RPC', organizer.publicKey()]);
  assert.ok(lines.every(({ at }) => !Number.isNaN(Date.parse(at))));
  refused(() => plan.allow(horizon(signed(convert()))), /takes another way|next one planned|not exactly/);
  assert.deepEqual([lines.at(-1).what, plan.report().sent.length], ['stopped', 1]);
  // The disk is full, or the file is gone: the transaction is refused and not counted, and so is a faucet request.
  let full = false;
  const reason = Object.assign(new Error("ENOSPC: no space left on device, write '/home/somebody/novagift/.rig/sent.jsonl'"), { code: 'ENOSPC' });
  const broken = testnet(1, { note: () => { if (full) throw reason; } });
  full = true;
  refused(() => broken.plan.allow(broken.all[1]), /could not be written down before it left \(ENOSPC\)/);
  assert.doesNotMatch(JSON.stringify(broken.plan.report()), /home|somebody/, 'the reason is kept, and no folder of this machine');
  assert.deepEqual([broken.plan.report().sent.length, /could not be written down/.test(broken.plan.stopped())], [1, true]);
  const unwritten = judgePlan({ mode: 'testnet', distribution: distribution.publicKey(), ...GIVEN, note: () => { throw new Error('no space left on /home/somebody'); } });
  refused(() => unwritten.faucet({ role: 'organizer', url: FRIENDBOT + organizer.publicKey() }), /could not be written down before it left \(no reason given\)/);
  assert.equal(unwritten.account('organizer'), null);
});

test('a stop ends the work under way in that moment, whatever it is waiting for; without one the work ends by itself', async () => {
  const quick = { everyMs: 5 };
  const { plan } = testnet(1);
  assert.equal(await untilStopped(plan, async () => 'played', quick), 'played');
  await assert.rejects(untilStopped(plan, async () => { throw new Error('the page says something else'); }, quick), /the page says something else/);
  let given = null;
  const waiting = untilStopped(plan, () => new Promise((_, fail) => { given = fail; }), quick); // a wait of minutes
  plan.stop('Horizon answered a page with HTTP 429');
  await assert.rejects(waiting, /^Error: the run was stopped: Horizon answered a page with HTTP 429$/);
  given(new Error('the browser was closed')); // what the work says afterwards is nobody's error
  await new Promise((done) => setTimeout(done, 20));
});

test('once the runner is told to stop nothing passes, from that moment', () => {
  let word = null;
  const { plan, all } = testnet(1, { halted: () => word });
  assert.equal(plan.stopped(), null);
  word = 'the runner was told to stop';
  refused(() => plan.allow(all[1]), /the run was stopped \(the runner was told to stop\)/);
  refused(() => plan.goOn('Swap XLM for USDC'), /is not pressed: the run was stopped \(the runner was told to stop\)/);
  word = null;
  assert.equal(plan.stopped(), 'the runner was told to stop', 'and it stays stopped');
  assert.equal(plan.report().sent.length, 1);
  const waiting = testnet(0, { halted: () => word }).plan;
  word = 'the runner was told to stop';
  assert.equal(waiting.stopped(), word, 'also for whoever only asks');
});

test('the plan on Testnet knows one ledger, one USDC and one amount to swap; what a run stops stays stopped', () => {
  assert.throws(() => judgePlan({ mode: 'testnet', horizon: SIM, distribution: distribution.publicKey(), ...GIVEN }), /one ledger and one USDC/);
  assert.throws(() => judgePlan({ mode: 'testnet', issuer: stranger.publicKey(), distribution: distribution.publicKey(), ...GIVEN }), /one ledger and one USDC/);
  assert.throws(() => judgePlan({ mode: 'mainnet', distribution: distribution.publicKey() }), /no plan for the mode/);
  assert.throws(() => judgePlan({ mode: 'testnet', distribution: 'nobody', ...GIVEN }), /needs the distribution account/);
  // The least each swap must promise comes from the read-only look before the run: without it there is no plan.
  assert.throws(() => judgePlan({ mode: 'testnet', distribution: distribution.publicKey() }), /needs leastUsdc/);
  assert.throws(() => judgePlan({ mode: 'testnet', distribution: distribution.publicKey(), leastUsdc: '18.5' }), /needs leastXlmBack/);
  assert.throws(() => judgePlan({ mode: 'testnet', distribution: distribution.publicKey(), leastUsdc: '18.5', leastXlmBack: '0' }), /needs leastXlmBack/);
  assert.throws(() => judgePlan({ mode: 'testnet', distribution: distribution.publicKey(), leastUsdc: 18.5, leastXlmBack: '28' }), /needs leastUsdc/);
  assert.throws(() => judgePlan({ mode: 'testnet', distribution: distribution.publicKey(), leastUsdc: '18.1999999', leastXlmBack: '28' }), /at least 18\.2 USDC, and the run was given 18\.1999999/);
  assert.throws(() => judgePlan({ mode: 'testnet', distribution: distribution.publicKey(), leastUsdc: '18.5', leastXlmBack: '0.9999999' }), /at least 1 XLM, and the run was given 0\.9999999/);
  assert.deepEqual([LEAST_USDC_FOR_THE_RUN, LEAST_XLM_BACK], ['18.2', '1']);
  const plan = judgePlan({ mode: 'testnet', distribution: distribution.publicKey(), swapXlm: '40', ...GIVEN });
  plan.faucet({ role: 'organizer', url: FRIENDBOT + organizer.publicKey() });
  plan.allow(rpc(signed(line())));
  assert.equal(plan.allow(rpc(signed(swap({ amountIn: 400_000_000n })))).does, 'swaps exactly 40 XLM for USDC');
  plan.stop('Horizon answered a page with HTTP 429');
  refused(() => plan.allow(horizon(signed(convert()))), /stopped \(Horizon answered a page with HTTP 429\)/);
  assert.deepEqual(MOST_USDC, { testnet: '12', sim: '2' });
});
