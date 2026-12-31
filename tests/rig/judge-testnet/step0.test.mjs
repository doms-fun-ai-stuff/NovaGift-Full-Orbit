// Step 0 of the judge's journey on Stellar Testnet, against a made-up network that notes every request, and with files of its own.
// Nothing leaves this file: the network of this process is taken away before the module is even loaded.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { after, before, test } from 'node:test';
import { Asset, Keypair, TransactionBuilder, contract, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';

let stray = 0;
globalThis.fetch = async () => {
  stray += 1;
  throw new Error('no request leaves this test');
};
const { MARKET_REQUESTS, MOST_REQUESTS, MOST_REQUESTS_A_ROUND, STEP0, asker, lookBeforeTheRun, main, movedProblem, roundSoFar, step0Numbers, step0Problem, writeStep0 } = await import('./step0.mjs');
const { RIG_DIR, TESTNET_HORIZON, TESTNET_PASSPHRASE } = await import('../../../scripts/rig/lib/config.mjs');
const { TESTNET_ROUTER, TESTNET_RPC } = await import('../../../scripts/rehearsal/lib/judge-plan.mjs');
const { CIRCLE_TESTNET_USDC_ISSUER: ISSUER } = await import('../../../scripts/rehearsal/lib/payment-guard.mjs');

const NOW = Date.parse('2026-12-28T20:00:00.000Z');
const DISTRIBUTION = Keypair.random().publicKey();
const STRANGER = Keypair.random().publicKey();
const WEB = 'http://127.0.0.1:25173';
const MAIL = 'http://127.0.0.1:24025';
const [XLM_ID, USDC_ID] = [Asset.native(), new Asset('USDC', ISSUER)].map((asset) => asset.contractId(TESTNET_PASSPHRASE));

/** The router's answer to a simulated question, as the RPC sends it: the amounts of the way, in the bytes of the network. */
const amountsOut = (...amounts) => ({ latestLedger: 501, minResourceFee: '91000', events: [], results: [{ auth: [], xdr: xdr.ScVal.scvVec(amounts.map((one) => nativeToScVal(one, { type: 'i128' }))).toXDR('base64') }] });
const page = (...records) => ({ _embedded: { records } });
/** The pool of XLM and the test USDC as Horizon describes it. Without other reserves: Testnet's own of 28 December 2026, 9:01 PM Toronto. */
const pool = (xlm = '96739973.5584876', usdc = '152003449.4995204', change = {}) => ({
  id: '4cd1f6defba237eecbc5fefe259f89ebc4b5edd49116beb5536c4034fc48d63f', fee_bp: 30, type: 'constant_product',
  reserves: [{ asset: 'native', amount: xlm }, { asset: `USDC:${ISSUER}`, amount: usdc }], ...change,
});
const route = (brings, change = {}) => ({ source_asset_type: 'native', source_amount: '3.0000000', destination_asset_type: 'credit_alphanum4', destination_asset_code: 'USDC', destination_asset_issuer: ISSUER, destination_amount: brings, path: [], ...change });
/**
 * What places in the newest ledgers cost, for payments and for contract calls apart. Without other prices: Testnet's own answer of
 * 28 December 2026, 10:46 PM Toronto. By Horizon's fee_charged one in ten had paid 567699 stroops or more two minutes before.
 */
const places = (payment = '200', contractCall = '100') => {
  const upTo = (p90, more) => ({ max: '200', min: '100', mode: '100', ...Object.fromEntries([10, 20, 30, 40, 50, 60, 70, 80].map((n) => [`p${n}`, '100'])), p90, ...more });
  return {
    sorobanInclusionFee: upTo(contractCall, { p95: '100', p99: '200', transactionCount: '1421', ledgerCount: 50 }),
    inclusionFee: upTo(payment, { p95: '200', p99: '200', transactionCount: '92', ledgerCount: 10 }),
    latestLedger: 6498465,
  };
};
const account = (xlm) => ({ account_id: DISTRIBUTION, sequence: '4611686018427387905', balances: [{ asset_type: 'credit_alphanum4', asset_code: 'USDC', balance: '7.0000000' }, { asset_type: 'native', balance: xlm }] });

/** One path of Horizon's list for exactly 6 XLM: the direct one for this USDC, unless something else is said. */
const offer = (cost, change = {}) => ({ source_asset_type: 'credit_alphanum4', source_asset_code: 'USDC', source_asset_issuer: ISSUER, source_amount: cost, destination_asset_type: 'native', destination_amount: '6.0000000', path: [], ...change });
const detour = (cost) => offer(cost, { path: [{ asset_type: 'credit_alphanum4', asset_code: 'mZAR', asset_issuer: STRANGER }] });
/** The list as it was on Testnet on 28 December 2026: five cheaper detours, and not the direct route. The pool gives the price then. */
const HIDDEN = Object.freeze({ '/paths/strict-receive': page(...['0.6703147', '0.6834841', '0.6845973', '0.6868677', '0.6948403'].map(detour)) });

/** A world in which the run can succeed: what each address answers, by path, and the RPC by method (a swap by what goes in). */
const GOOD = Object.freeze({
  '/': { network_passphrase: TESTNET_PASSPHRASE },
  '/ledgers': page({ sequence: 500, closed_at: '2026-12-28T19:59:55Z' }),
  [`/accounts/${DISTRIBUTION}`]: account('9876.5432100'),
  '/paths/strict-receive': page(offer('9.5000001'), detour('0.1000000'), offer('9.4559159'), offer('0.2000000', { source_asset_issuer: STRANGER }), offer('0.3000000', { destination_amount: '5.0000000' })),
  '/liquidity_pools': page(pool()),
  '/paths/strict-send': page(route('0.7000000'), route('0.7345678'), route('9.0000000', { destination_asset_issuer: STRANGER })),
  getFeeStats: places(),
  getHealth: { status: 'healthy' },
  getNetwork: { passphrase: TESTNET_PASSPHRASE },
  getLatestLedger: { sequence: 501 },
  xlmIn: amountsOut(1_000_000_000n, 241_234_567n),
  usdcIn: amountsOut(50_000_000n, 199_999_999n),
  '/api/qr/settings': { network: 'testnet', studioUsdcFunding: true, usdcPayouts: true },
  '/health': { role: 'mail-sink', relay: { enabled: false } },
});

const callOf = (body) => TransactionBuilder.fromXDR(body.params.transaction, TESTNET_PASSPHRASE).operations[0].func.invokeContract();
/** What the table answers: a body, or a function that makes the response (or fails) itself. */
const answered = (body) => (typeof body === 'function' ? body() : new Response(JSON.stringify(body)));
const http = (status, body = {}) => () => new Response(JSON.stringify(body), { status });

/** A made-up network. It knows the addresses of its table and no other, and keeps every request. */
function network(change = {}) {
  const table = { ...GOOD, ...change };
  const asked = [];
  const read = async (url, init) => {
    const { origin, pathname, searchParams } = new URL(url);
    const body = init.body === undefined ? null : JSON.parse(init.body);
    asked.push({ origin, pathname, searchParams, method: init.method ?? 'GET', headers: init.headers ?? {}, redirect: init.redirect, signal: init.signal, body });
    if (origin === TESTNET_RPC) {
      const key = body.method !== 'simulateTransaction' ? body.method : scValToNative(callOf(body).args()[1])[0] === XLM_ID ? 'xlmIn' : 'usdcIn';
      const answer = table[key];
      return typeof answer === 'function' ? answer() : new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: answer }));
    }
    const known = { [TESTNET_HORIZON]: /^\/(ledgers|liquidity_pools|accounts\/\w+|paths\/strict-(send|receive))?$/, [WEB]: /^\/api\/qr\/settings$/, [MAIL]: /^\/health$/ }[origin];
    if (!known?.test(pathname) || !(pathname in table)) throw new Error(`${url} is not in the table`);
    return answered(table[pathname]);
  };
  return { read, asked };
}

const look = async (change = {}, given = {}) => {
  const net = network(change);
  const heard = [];
  const found = await lookBeforeTheRun({
    read: net.read, now: () => NOW, horizon: TESTNET_HORIZON, rpc: TESTNET_RPC, issuer: ISSUER, distribution: DISTRIBUTION, copy: { web: WEB, mail: MAIL },
    quoteSeconds: { value: '90', from: 'the settings file of the copy' }, toleranceBps: 50, mostDistributionXlm: '10000', say: (line) => heard.push(line), ...given,
  });
  return { found, heard, asked: net.asked };
};

let dir = '';
before(() => {
  dir = mkdtempSync(join(tmpdir(), 'judge-step0-'));
});
after(() => rmSync(dir, { recursive: true, force: true }));

test('when everything holds it says GO, with exact numbers', async () => {
  const { found, heard } = await look();
  assert.deepEqual(found.problems, []);
  assert.equal(found.verdict, 'GO');
  assert.equal(found.schema, 1);
  assert.equal(found.at, '2026-12-28T20:00:00.000Z');
  assert.deepEqual(found.given, { swapXlm: '100', swapBackUsdc: '5', dueXlm: '6', mostUsdc: '12', leastUsdcNeeded: '18.2', toleranceBps: 50, mostDistributionXlm: '10000' });
  assert.deepEqual(found.numbers, {
    // 95 percent of 241234567 stroops is 229172838.65, and of 199999999 it is 189999999.05: both are rounded down.
    quotedUsdcFor100Xlm: '24.1234567', leastUsdc: '22.9172838', quotedXlmFor5Usdc: '19.9999999', leastXlmBack: '18.9999999',
    // The cheapest direct offer of exactly 6 XLM for this USDC, and half a percent more, rounded up as the server does it.
    conversionEstimateUsdc: '9.4559159', conversionMaxUsdc: '9.5031955',
    giftUsdcFor3Xlm: '0.7345678', placeP90Stroops: '200', contractPlaceP90Stroops: '100', quoteSeconds: 90, quoteSecondsFrom: 'the settings file of the copy',
  });
  assert.deepEqual(found.distribution, { account: DISTRIBUTION, xlm: '9876.5432100', sequence: '4611686018427387905' });
  assert.deepEqual(found.ledgers, { horizon: 500, rpc: 501 });
  assert.equal(heard.length, 13, 'one line about each check');
  assert.ok(heard.every((line) => !/PROBLEM/.test(line)));
});

test('it only reads: GET to Horizon and to this machine, five methods of the RPC, one after another and each once', async () => {
  const { found, asked } = await look();
  const outside = asked.filter(({ origin }) => origin === TESTNET_HORIZON || origin === TESTNET_RPC);
  assert.equal(outside.length, 11);
  assert.ok(outside.length <= MOST_REQUESTS && MOST_REQUESTS === 14);
  for (const one of asked) {
    assert.equal(one.redirect, 'error', one.pathname);
    assert.ok(one.signal instanceof AbortSignal, 'every request has an end');
    assert.deepEqual(Object.keys(one.headers).filter((name) => !['accept', 'content-type'].includes(name)), [], 'no header names this project');
    if (one.origin === TESTNET_RPC) assert.ok(one.method === 'POST' && ['getFeeStats', 'getHealth', 'getNetwork', 'getLatestLedger', 'simulateTransaction'].includes(one.body.method), one.body.method);
    else assert.ok(one.method === 'GET' && one.body === null, one.pathname);
  }
  assert.deepEqual(found.requests.map(({ to, what, status }) => [to, what, status]), [
    ['horizon', '/', 200], ['horizon', '/ledgers', 200], ['rpc', 'getFeeStats', 200], ['horizon', `/accounts/${DISTRIBUTION}`, 200],
    ['horizon', '/paths/strict-receive', 200], ['horizon', '/paths/strict-send', 200],
    ['rpc', 'getHealth', 200], ['rpc', 'getNetwork', 200], ['rpc', 'getLatestLedger', 200], ['rpc', 'simulateTransaction', 200], ['rpc', 'simulateTransaction', 200],
    ['copy', '/api/qr/settings', 200], ['copy', '/health', 200],
  ]);
  assert.ok(found.requests.every(({ ms }) => ms === 0));
});

test('the prices are asked for as the server, the worker and the Swap page ask for them', async () => {
  const { asked } = await look();
  const query = (path) => Object.fromEntries(asked.find(({ pathname }) => pathname === path).searchParams);
  assert.deepEqual(query('/paths/strict-receive'), { source_assets: `USDC:${ISSUER}`, destination_amount: '6.0000000', destination_asset_type: 'native' });
  assert.deepEqual(query('/paths/strict-send'), { source_asset_type: 'native', source_amount: '3', destination_assets: `USDC:${ISSUER}` });

  // The arguments as the SDK's contract client makes them from the router's own description, which src/lib/soroswap.ts gives it.
  const { scSpecTypeI128: i128, scSpecTypeAddress: address, scSpecTypeVec: vec } = { scSpecTypeI128: xdr.ScSpecTypeDef.scSpecTypeI128(), scSpecTypeAddress: xdr.ScSpecTypeDef.scSpecTypeAddress(), scSpecTypeVec: (elementType) => xdr.ScSpecTypeDef.scSpecTypeVec(new xdr.ScSpecTypeVec({ elementType })) };
  const inputs = [['amount_in', i128], ['path', vec(address)]].map(([name, type]) => new xdr.ScSpecFunctionInputV0({ doc: '', name, type }));
  const spec = new contract.Spec([xdr.ScSpecEntry.scSpecEntryFunctionV0(new xdr.ScSpecFunctionV0({ doc: '', name: 'router_get_amounts_out', inputs, outputs: [vec(i128)] }))]);
  const wanted = [{ amount_in: 1_000_000_000n, path: [XLM_ID, USDC_ID] }, { amount_in: 50_000_000n, path: [USDC_ID, XLM_ID] }];
  const simulated = asked.filter(({ body }) => body?.method === 'simulateTransaction').map(({ body }) => body);
  assert.equal(simulated.length, 2);
  for (const [i, body] of simulated.entries()) {
    const tx = TransactionBuilder.fromXDR(body.params.transaction, TESTNET_PASSPHRASE);
    assert.deepEqual([tx.source, tx.signatures.length, tx.operations.length], [DISTRIBUTION, 0, 1], 'unsigned: nobody could send it');
    const call = callOf(body);
    assert.equal(scValToNative(xdr.ScVal.scvAddress(call.contractAddress())), TESTNET_ROUTER);
    assert.equal(call.functionName().toString(), 'router_get_amounts_out');
    assert.deepEqual(call.args().map((arg) => arg.toXDR('base64')), spec.funcArgsToScVals('router_get_amounts_out', wanted[i]).map((arg) => arg.toXDR('base64')));
  }
});

const timedOut = () => {
  throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
};
const redirected = () => {
  throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') }); // what fetch does when it was told redirect: 'error'
};
const ACCOUNT = `/accounts/${DISTRIBUTION}`;
/** What is wrong, the change that makes it so, and the one sentence that has to name it. */
const FAULTS = [
  ['Horizon of another network', { '/': { network_passphrase: 'Public Global Stellar Network ; September 2015' } }, /Horizon does not serve Stellar Testnet/],
  ['a ledger that lags', { '/ledgers': page({ sequence: 500, closed_at: '2026-12-28T19:58:59Z' }) }, /newest ledger of Horizon closed 61 seconds ago/],
  ['a clock that is wrong', { '/ledgers': page({ sequence: 500, closed_at: '2026-12-28T20:01:01Z' }) }, /61 seconds in the future: the clock of this machine is wrong/],
  ['no ledger at all', { '/ledgers': page() }, /the newest ledger: the answer could not be understood/],
  ['places for payments that are dear', { getFeeStats: places('1001') }, /the network is busy: for a place in a ledger 90 in 100 payments paid at most 1001 stroops, and 90 in 100 contract calls at most 100, and the run starts up to 1000/],
  ['places for contract calls that are dear', { getFeeStats: places('100', '1001') }, /the network is busy: .* 90 in 100 contract calls at most 1001, and the run starts up to 1000/],
  ['no word on the places for contract calls', { getFeeStats: { ...places(), sorobanInclusionFee: undefined } }, /did not say what a place in a ledger costs/],
  ['a price for places that is no number', { getFeeStats: places('-1', '100') }, /did not say what a place in a ledger costs/],
  ['an RPC that does not know the question', { getFeeStats: undefined }, /the Soroban RPC refused getFeeStats/],
  ['a distribution account that is nearly empty', { [ACCOUNT]: account('1.0999999') }, /holds 1\.0999999 XLM, and under 1\.1 it cannot pay the fees/],
  ['another account than the one asked for', { [ACCOUNT]: { ...account('100.0000000'), account_id: STRANGER } }, /did not describe the distribution account/, ['swap', 'swap']],
  ['the account cannot be read', { [ACCOUNT]: http(500) }, /Horizon \(\/accounts\/G\w+\) answered HTTP 500/, ['swap', 'swap']],
  ['no account', { [ACCOUNT]: http(404) }, /answered HTTP 404/, ['swap', 'swap']],
  ['no pool between the two', { ...HIDDEN, '/liquidity_pools': page() }, /nobody on the public ledger sells 6 XLM for the test USDC directly: no such route is listed, and there is no pool of the two/],
  ["a pool of another issuer's USDC", { ...HIDDEN, '/liquidity_pools': page(pool('100.0000000', '100.0000000', { reserves: [{ asset: 'native', amount: '100.0000000' }, { asset: `USDC:${STRANGER}`, amount: '100.0000000' }] })) }, /did not describe the one pool/],
  ['two pools', { ...HIDDEN, '/liquidity_pools': page(pool(), pool()) }, /did not describe the one pool/],
  ['a pool with another fee', { ...HIDDEN, '/liquidity_pools': page(pool(undefined, undefined, { fee_bp: 100 })) }, /did not describe the one pool/],
  ['a pool that holds no more than the amount due', { ...HIDDEN, '/liquidity_pools': page(pool('6.0000000', '100.0000000')) }, /holds too little to give 6 XLM/],
  ['a pool without USDC', { ...HIDDEN, '/liquidity_pools': page(pool('100.0000000', '0.0000000')) }, /holds too little to give 6 XLM/],
  ['a pool that could not take the payment in', { ...HIDDEN, '/liquidity_pools': page(pool('66.0000000', '838259062966.6555588')) }, /could not take the payment in/],
  ['a pool that does not answer', { ...HIDDEN, '/liquidity_pools': http(503) }, /Horizon \(\/liquidity_pools\) answered HTTP 503/],
  ['a reserve that is no amount on the ledger', { ...HIDDEN, '/liquidity_pools': page(pool('922337203685.4775808')) }, /did not describe the one pool/],
  // The app asks the list first. Without it there is no price, however well the pool would answer.
  ['a list that does not answer', { '/paths/strict-receive': http(503) }, /Horizon \(\/paths\/strict-receive\) answered HTTP 503/],
  ['a list that takes longer than the app waits', { '/paths/strict-receive': timedOut }, /Horizon \(\/paths\/strict-receive\) did not answer within 8 seconds/],
  ['a list with something in it that is no path', { '/paths/strict-receive': page(detour('0.7000000'), { source_amount: '1.0000000' }) }, /Horizon listed a route that cannot be read, so whether there is a direct one is not known/],
  ['a list with an amount that is a number', { '/paths/strict-receive': page(detour(1)) }, /a route that cannot be read/],
  // 11.9402986 and half a percent is 12.0000001, one stroop too many; the server's own rounding decides it.
  ['a conversion that may cost too much', { '/paths/strict-receive': page(offer('11.9402986')) }, /may cost up to 12\.0000001 USDC, more than the 12 of this run/],
  ['a pool that may cost too much', { ...HIDDEN, '/liquidity_pools': page(pool('1000000.0000000', '1984067.7128889')) }, /may cost up to 12\.0000001 USDC, more than the 12 of this run/],
  ['no way for the gift', { '/paths/strict-send': page(route('5.0000000', { destination_asset_issuer: STRANGER }), route('0.0000000')) }, /no route from 3 XLM to the test USDC now, so the gift would arrive as XLM/],
  ['an RPC that is not healthy', { getHealth: { status: 'catching up' } }, /the Soroban RPC does not say that it is healthy/],
  ['an RPC that refuses', { getHealth: () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32603, message: 'latency' } })) }, /the Soroban RPC refused getHealth/],
  ['an RPC of another network', { getNetwork: { passphrase: 'Test SDF Future Network ; October 2022' } }, /the Soroban RPC does not serve Stellar Testnet/],
  ['an RPC without a ledger', { getLatestLedger: {} }, /did not say which ledger is the newest/],
  ['an RPC that lags behind Horizon', { getLatestLedger: { sequence: 487 } }, /the Soroban RPC is 13 ledgers behind Horizon, so its prices are old/],
  ['a way back that brings next to nothing', { usdcIn: amountsOut(50_000_000n, 10_526_315n) }, /5 USDC are quoted at 1\.0526315 XLM, of which 95 percent, 0\.9999999, are counted on, and with less than 1 that swap could cost as much as it brings/],
  ['a swap that fails', { xlmIn: { latestLedger: 501, error: 'HostError: Error(Contract, #509)\n\nEvent log: a page of it' } }, /^Soroswap has no price for 100 XLM into USDC: HostError: Error\(Contract, #509\)$/],
  ['a pool that is archived', { xlmIn: { ...GOOD.xlmIn, restorePreamble: { minResourceFee: '1', transactionData: '' } } }, /has no price for 100 XLM into USDC/],
  // 95 percent of 19.1578947 USDC is 18.19999996: one stroop less than it takes.
  ['a swap that brings too little', { xlmIn: amountsOut(1_000_000_000n, 191_578_947n) }, /100 XLM are quoted at 19\.1578947 USDC, of which 95 percent, 18\.1999999, are counted on, and the run needs 18\.2/],
  ['one amount alone, which is the one asked about', { xlmIn: amountsOut(1_000_000_000n) }, /Soroswap's answer about 100 XLM into USDC is not the amount asked about and one paid out/],
  ['three amounts', { xlmIn: amountsOut(1_000_000_000n, 5n, 241_234_567n) }, /is not the amount asked about and one paid out/],
  ['an answer about another amount', { xlmIn: amountsOut(999_999_999n, 241_234_567n) }, /is not the amount asked about and one paid out/],
  ['nothing for the way back', { usdcIn: amountsOut(50_000_000n, 0n) }, /would pay nothing for 5 USDC back into XLM/],
  ['no amounts for the way back', { usdcIn: { latestLedger: 501, results: [] } }, /has no price for 5 USDC back into XLM/],
  ['no copy', { '/api/qr/settings': () => { throw new TypeError('fetch failed'); } }, /no copy answers/],
  ['a copy of the simulation', { '/api/qr/settings': { ...GOOD['/api/qr/settings'], network: 'simulated' } }, /not on Stellar Testnet/],
  ['a copy without USDC funding', { '/api/qr/settings': { ...GOOD['/api/qr/settings'], studioUsdcFunding: false } }, /does not offer paying an event from USDC/],
  ['a copy without USDC for guests', { '/api/qr/settings': { ...GOOD['/api/qr/settings'], usdcPayouts: false } }, /does not offer guests USDC/],
  ['no inbox', { '/health': http(502) }, /the local inbox does not answer/],
  ['an inbox that forwards', { '/health': { role: 'mail-sink', relay: { enabled: true } } }, /forwards mail to a real one/],
  ['a redirect that the server only answers', { '/ledgers': http(307) }, /Horizon \(\/ledgers\) answered HTTP 307/],
  ['a redirect that fetch refused', { '/ledgers': redirected }, /Horizon \(\/ledgers\) answered with a redirect, and none is followed/],
  ['a request without an answer', { '/ledgers': timedOut }, /Horizon \(\/ledgers\) did not answer within 15 seconds/],
  ['an RPC without an answer', { getNetwork: timedOut }, /the Soroban RPC \(getNetwork\) did not answer within 15 seconds/],
  ['an address that is not there', { '/ledgers': () => { throw new TypeError('fetch failed'); } }, /could not be reached/],
  ['a page instead of numbers', { '/ledgers': () => new Response('<html>Busy</html>') }, /answered something that is not JSON/],
];

test('one thing that is wrong says STOP and is named, and the other checks are still made', async (t) => {
  for (const [what, change, sentence, alsoNamed = []] of FAULTS) {
    await t.test(what, async () => {
      const { found, heard, asked } = await look(change);
      assert.equal(found.verdict, 'STOP');
      assert.equal(found.problems.length, 1 + alsoNamed.length, found.problems.join('\n'));
      assert.match(found.problems[0], sentence);
      alsoNamed.forEach((word, i) => assert.match(found.problems[i + 1], new RegExp(`the ${word} of .* was not asked about: the question needs the distribution account`)));
      assert.equal(heard.length, 13, 'every check was made');
      const more = asked.some(({ pathname }) => pathname === '/liquidity_pools') ? 1 : 0;
      assert.equal(more, '/liquidity_pools' in change ? 1 : 0, 'the pool is asked only when the list names no direct route');
      assert.equal(asked.length, (alsoNamed.length ? 11 : 13) + more, 'nothing was asked twice, and nothing left out');
      assert.equal(heard.filter((line) => /PROBLEM/.test(line)).length, found.problems.length);
    });
  }
});

test("the conversion's price is taken from where the app takes it: the list, and only when that names no direct route the pool", async () => {
  const waits = new Map();
  const { timeout } = AbortSignal;
  AbortSignal.timeout = (ms) => {
    const signal = timeout.call(AbortSignal, ms);
    waits.set(signal, ms);
    return signal;
  };
  try {
    const { found, heard, asked } = await look(HIDDEN);
    assert.deepEqual([found.verdict, found.problems], ['GO', []]);
    // Testnet's own reserves of 28 December 2026: 6 XLM for 9.4559159 USDC, half a percent more at most.
    assert.deepEqual([found.numbers.conversionEstimateUsdc, found.numbers.conversionMaxUsdc], ['9.4559159', '9.5031955']);
    assert.ok(heard.includes('the conversion of USDC into 6 XLM: about 9.4559159 USDC, at most 9.5031955, by the pool of the two, because Horizon does not list the direct route'));
    const outside = asked.filter(({ origin }) => origin === TESTNET_HORIZON || origin === TESTNET_RPC);
    assert.deepEqual([outside.length, found.round.toTestnet], [12, 12]);
    assert.deepEqual(outside.slice(4, 7).map(({ pathname }) => pathname), ['/paths/strict-receive', '/liquidity_pools', '/paths/strict-send']);
    assert.deepEqual(Object.fromEntries(outside[5].searchParams), { reserves: `native,USDC:${ISSUER}` });
    assert.deepEqual(outside.map(({ signal }) => waits.get(signal)), outside.map(({ pathname }) => (['/paths/strict-receive', '/liquidity_pools'].includes(pathname) ? 8_000 : 15_000)), 'the app waits eight seconds for these two');
  } finally {
    AbortSignal.timeout = timeout;
  }
  // The list wins when both could answer, also when the pool is cheaper or is not there.
  for (const other of [pool('1000000.0000000', '1.0000000'), null]) {
    const { found, asked } = await look({ '/paths/strict-receive': page(detour('0.7000000'), offer('9.0000000')), '/liquidity_pools': page(...(other ? [other] : [])) });
    assert.deepEqual([found.numbers.conversionMaxUsdc, asked.some(({ pathname }) => pathname === '/liquidity_pools')], ['9.0450000', false]);
  }
  // XLM that names a code or an issuer is no XLM: such a record is not the direct route, beside a true one and alone.
  for (const wrong of [{ destination_asset_code: 'EUR' }, { destination_asset_issuer: STRANGER }, { destination_asset_code: null }]) {
    const beside = await look({ '/paths/strict-receive': page(offer('1.0000000', wrong), offer('9.0000000')) });
    assert.deepEqual([beside.found.verdict, beside.found.numbers.conversionMaxUsdc], ['GO', '9.0450000']);
    const alone = await look({ '/paths/strict-receive': page(offer('1.0000000', wrong)) });
    assert.deepEqual([alone.found.verdict, alone.found.numbers.conversionMaxUsdc], ['GO', '9.5031955'], 'then the pool is asked, as by the app');
    const nobody = await look({ '/paths/strict-receive': page(offer('1.0000000', wrong)), '/liquidity_pools': page() });
    assert.deepEqual([nobody.found.verdict, nobody.found.numbers.conversionMaxUsdc], ['STOP', null]);
  }
  // Half a percent more than the largest amount there is, is no amount, and is not written down as one.
  const beyond = await look({ '/paths/strict-receive': page(offer('922337203685.4775807')) });
  assert.deepEqual([beyond.found.verdict, beyond.found.numbers.conversionEstimateUsdc, beyond.found.numbers.conversionMaxUsdc], ['STOP', null, null]);
  assert.match(beyond.found.problems[0], /more than an amount on the ledger can be/);
  // A price that comes out even is not rounded, and the largest that fits beside the reserve is read.
  const even = await look({ ...HIDDEN, '/liquidity_pools': page(pool('12.0000000', '0.9970000')) });
  assert.equal(even.found.numbers.conversionEstimateUsdc, '1.0000000');
  const largest = await look({ ...HIDDEN, '/liquidity_pools': page(pool('66.0000000', '838259062966.6555587')) });
  assert.equal(largest.found.numbers.conversionEstimateUsdc, '84078140718.8220220');
});

test('a place in a ledger may cost as much as the Swap page offers for one, and what is said names both kinds', async () => {
  const { found, heard } = await look({ getFeeStats: places('1000', '1000') });
  assert.deepEqual([found.verdict, found.numbers.placeP90Stroops, found.numbers.contractPlaceP90Stroops], ['GO', '1000', '1000']);
  assert.ok(heard.includes('the network fees: for a place in a ledger 90 in 100 payments paid at most 1000 stroops, and 90 in 100 contract calls at most 1000'));
});

test('a number that is the problem is in the answer, and one that was not read is null', async () => {
  const { found } = await look({ xlmIn: amountsOut(1_000_000_000n, 191_578_947n), getFeeStats: http(503), [ACCOUNT]: account('1.0000000') });
  assert.equal(found.problems.length, 3);
  assert.deepEqual([found.numbers.leastUsdc, found.numbers.quotedUsdcFor100Xlm, found.numbers.placeP90Stroops, found.distribution.xlm], ['18.1999999', '19.1578947', null, '1.0000000']);
  assert.equal(found.requests.find(({ what }) => what === 'getFeeStats').status, 503);
});

test('what the distribution account may hold at most is counted to the last stroop', async () => {
  assert.equal((await look({}, { mostDistributionXlm: '9876.54321' })).found.verdict, 'GO');
  const { found } = await look({}, { mostDistributionXlm: '9876.5432099' });
  assert.deepEqual(found.problems, ['the distribution account holds 9876.54321 XLM, more than the 9876.5432099 that it may hold for this run']);
  assert.equal(found.given.mostDistributionXlm, '9876.5432099');
});

test('a quote has to hold 90 seconds, and the file says who said so', async () => {
  for (const value of ['30', 30, '89', undefined, 'ninety', '']) {
    const { found } = await look({}, { quoteSeconds: { value, from: 'the settings file' } });
    assert.equal(found.verdict, 'STOP', String(value));
    assert.match(found.problems.join(), /a quote of the copy holds .* seconds, and the journey is made for 90/);
  }
  assert.equal((await look({}, { quoteSeconds: { value: 90, from: 'the copy' } })).found.numbers.quoteSecondsFrom, 'the copy');
});

test('a copy that is open to other machines is not even asked', async () => {
  const { found, asked } = await look({}, { copy: { web: 'http://192.168.1.20:25173', mail: MAIL } });
  assert.match(found.problems.join(), /open to other machines/);
  assert.equal(asked.length, 11);
});

test('it makes no fifteenth request to Testnet, whoever asks for one', async () => {
  let made = 0;
  const { json, requests } = asker({ now: () => NOW, read: async () => new Response(`{"n":${(made += 1)}}`) });
  for (let i = 0; i < MOST_REQUESTS; i += 1) await json('horizon', '/', TESTNET_HORIZON);
  await assert.rejects(json('rpc', 'getHealth', TESTNET_RPC), /getHealth was not asked: this look may make 14 requests/);
  assert.deepEqual([made, requests.length], [14, 14]);
});

test('it does not start without being told how to read, the time, and which account', async () => {
  const net = network();
  const given = { read: net.read, now: () => NOW, horizon: TESTNET_HORIZON, rpc: TESTNET_RPC, issuer: ISSUER, distribution: DISTRIBUTION, copy: { web: WEB, mail: MAIL }, quoteSeconds: { value: 90, from: '' }, toleranceBps: 50 };
  const secret = Keypair.random().secret();
  for (const change of [{ read: undefined }, { now: undefined }, { distribution: undefined }, { distribution: secret }, { toleranceBps: NaN }, { mostDistributionXlm: 'much' }, { mostDistributionXlm: undefined }, { mostDistributionXlm: null }]) {
    await assert.rejects(lookBeforeTheRun({ ...given, ...change }), (error) => !error.message.includes(secret));
  }
  assert.equal(net.asked.length, 0);
});

test('the file is this user\'s alone, whole, and gives the journey its numbers', async () => {
  const path = join(dir, 'rig', 'step0.json');
  const { found } = await look();
  writeStep0({ ...found, verdict: 'STOP' }, path);
  writeStep0(found, path); // a second look takes the place of the first
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, 'rig')).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(join(dir, 'rig')), ['step0.json'], 'no half-written file is left');
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), found);
  assert.equal(step0Problem({ path, now: NOW + 1000, distribution: DISTRIBUTION }), null);
  assert.deepEqual(step0Numbers(path), { leastUsdc: '22.9172838', leastXlmBack: '18.9999999', distribution: { account: DISTRIBUTION, xlm: '9876.5432100', sequence: '4611686018427387905' }, at: '2026-12-28T20:00:00.000Z' });
  assert.equal(relative(RIG_DIR, STEP0), 'judge-testnet-step0.json', 'beside the note that the journey was started');
});

test('the journey may not start from a look that is missing, says STOP, is old, or is not this one', async () => {
  const path = join(dir, 'found.json');
  const { found } = await look();
  const says = (change = {}, given = {}) => {
    writeStep0({ ...found, ...change }, path);
    return step0Problem({ path, now: NOW + 1000, distribution: DISTRIBUTION, ...given });
  };
  assert.equal(says(), null);
  assert.equal(says({}, { now: NOW + 5 * 60_000 }), null, 'five minutes are allowed');
  assert.match(step0Problem({ path: join(dir, 'none.json'), now: NOW, distribution: DISTRIBUTION }), /nobody looked at the ledger first/);
  assert.match(says({ schema: 2 }), /another version/);
  assert.match(says({ verdict: 'STOP', problems: ['the network is busy'] }), /step 0 said STOP: the network is busy/);
  assert.match(says({ problems: ['the network is busy'] }), /STOP/, 'a GO with a problem is no GO');
  assert.match(says({ problems: undefined }), /STOP/);
  assert.match(says({}, { now: NOW + 6 * 60_000 }), /looked 360 seconds ago/);
  assert.match(says({}, { now: NOW - 1 }), /from the future/);
  assert.match(says({ at: 'today' }), /does not say when/);
  assert.match(says({}, { distribution: STRANGER }), /another distribution account/);
  assert.match(says({}, { distribution: undefined }), /another distribution account/);
  for (const [name, value] of [['leastUsdc', '22.9'], ['leastXlmBack', null], ['quotedUsdcFor100Xlm', 24.1234567], ['conversionMaxUsdc', undefined], ['giftUsdcFor3Xlm', '-1.0000000'], ['placeP90Stroops', ''], ['contractPlaceP90Stroops', null], ['quoteSeconds', 30]]) {
    assert.match(says({ numbers: { ...found.numbers, [name]: value } }), new RegExp(`no usable number for ${name}`));
  }
  for (const [name, value] of [['xlm', '1'], ['sequence', '1e9'], ['sequence', null]]) {
    assert.match(says({ distribution: { ...found.distribution, [name]: value } }), new RegExp(`no usable number for ${name}`));
  }
  assert.match(says({ numbers: undefined }), /no usable number/);
  for (const text of ['', '{"schema":1', 'null']) {
    writeFileSync(path, text);
    assert.match(step0Problem({ path, now: NOW, distribution: DISTRIBUTION }), /cannot be read|another version/);
  }
});

test('the command asks nothing unless it was asked for by name, and loading it asks nothing', async () => {
  const net = network();
  for (const env of [{}, { RIG_JUDGE_TESTNET_STEP0: '' }, { RIG_JUDGE_TESTNET_STEP0: 'true' }, { RIG_JUDGE_TESTNET: '1' }]) {
    const lines = [];
    assert.equal(await main({ env, read: net.read, print: (line) => lines.push(line) }), 2);
    assert.match(lines.join('\n'), /only with RIG_JUDGE_TESTNET_STEP0=1.*Nothing was sent/);
  }
  assert.equal(net.asked.length, 0);
  assert.equal(stray, 0, 'this process asked the network for nothing, from the first line on');
});

test('all looks of one copy together make at most twenty requests to Testnet: a whole one, a shorter one, and no third', async () => {
  const path = join(dir, 'round', 'step0.json');
  const lines = [];
  let clock = NOW;
  const command = async (change = {}, distribution = DISTRIBUTION) => {
    const net = network(change);
    lines.length = 0;
    const own = () => ({ distribution, copy: { web: WEB, mail: MAIL }, quoteSeconds: { value: '90', from: 'the settings file' }, toleranceBps: 50, mostDistributionXlm: '10000' });
    const code = await main({ env: { RIG_JUDGE_TESTNET_STEP0: '1', RIG_JUDGE_MOST_DISTRIBUTION_XLM: '10000' }, read: net.read, print: (line) => lines.push(line), own, path, now: () => clock });
    return { code, toTestnet: net.asked.filter(({ origin }) => [TESTNET_HORIZON, TESTNET_RPC].includes(origin)), said: lines.join('\n'), kept: JSON.parse(readFileSync(path, 'utf8')) };
  };
  const first = await command({ xlmIn: amountsOut(1_000_000_000n, 100_000_000n) }); // the pool gives too little
  assert.deepEqual([first.code, first.toTestnet.length, first.kept.verdict, first.kept.round.toTestnet, first.kept.round.settled.length], [1, 11, 'STOP', 11, 2]);
  clock += 60_000;
  const second = await command({ '/ledgers': page({ sequence: 512, closed_at: new Date(clock - 5_000).toISOString() }) });
  assert.deepEqual([second.code, second.kept.verdict, second.kept.round], [0, 'GO', { looks: 2, toTestnet: 20, settled: first.kept.round.settled, settledAt: first.kept.at }]);
  assert.deepEqual(second.toTestnet.map(({ pathname, body }) => body?.method ?? pathname), ['/ledgers', 'getFeeStats', `/accounts/${DISTRIBUTION}`, '/paths/strict-receive', '/paths/strict-send', 'getHealth', 'getLatestLedger', 'simulateTransaction', 'simulateTransaction'], 'everything that can have changed, and only that');
  assert.match(second.said, /the network of Horizon: as an earlier look/);
  assert.equal(step0Problem({ path, now: clock, distribution: DISTRIBUTION }), null, 'and the journey may start from it');
  const third = await command();
  assert.deepEqual([third.code, third.toTestnet.length], [2, 0]);
  assert.match(third.said, /have made 20 requests to Stellar Testnet, another one needs 9, and 20 are allowed before a run: this copy's turn is over\. Nothing was sent/);
  assert.equal(third.kept.round.toTestnet, 20, 'what the second found is still there');
  assert.equal(MOST_REQUESTS_A_ROUND, 20);

  // A first look that had to ask the pool as well has made twelve, and leaves too few for another one.
  rmSync(path);
  const longer = await command({ ...HIDDEN, xlmIn: amountsOut(1_000_000_000n, 100_000_000n) });
  assert.deepEqual([longer.code, longer.toTestnet.length, longer.kept.round.toTestnet], [1, 12, 12]);
  const refused = await command();
  assert.deepEqual([refused.code, refused.toTestnet.length], [2, 0]);
  assert.match(refused.said, /have made 12 requests to Stellar Testnet, another one needs 9, and 20 are allowed/);
  // A second look that comes to the pool with nine left does not make a tenth request, and is no GO.
  rmSync(path);
  await command({ xlmIn: amountsOut(1_000_000_000n, 100_000_000n) });
  const short = await command(HIDDEN);
  assert.deepEqual([short.code, short.toTestnet.length, short.kept.verdict, short.kept.round.toTestnet], [1, 9, 'STOP', 20]);
  assert.match(short.said, /this look may make 9 requests to Stellar Testnet and has made them/);
});

test('what was not found well, or long ago, is asked again; what cannot be counted is not guessed; and there is one look at a time', async () => {
  const path = join(dir, 'count', 'step0.json');
  const own = (distribution = DISTRIBUTION) => () => ({ distribution, copy: { web: WEB, mail: MAIL }, quoteSeconds: { value: '90', from: 'the settings file' }, toleranceBps: 50, mostDistributionXlm: '10000' });
  const command = async (net, more = {}) => {
    const lines = [];
    const code = await main({ env: { RIG_JUDGE_TESTNET_STEP0: '1', RIG_JUDGE_MOST_DISTRIBUTION_XLM: '10000' }, read: net.read, print: (line) => lines.push(line), own: own(), path, now: () => NOW, ...more });
    return [code, lines.join('\n')];
  };
  const soFar = (now = NOW) => roundSoFar({ path, distribution: DISTRIBUTION, now });
  // A network that was not found well has to be asked again, and then a second look is one request too long.
  await command(network({ getNetwork: { passphrase: 'another network' } }));
  assert.deepEqual(soFar(), { looks: 1, toTestnet: 11, settled: ['the network of Horizon'], settledAt: '2026-12-28T20:00:00.000Z' });
  const refused = network();
  assert.match((await command(refused))[1], /another one needs 10, and 20 are allowed/);
  assert.equal(refused.asked.length, 0);

  // Health can change: it is asked in every look, and what the first one found of it does not count.
  rmSync(path);
  await command(network({ getHealth: { status: 'unhealthy' } }));
  assert.equal(soFar().settled.length, 2);
  const again = network();
  assert.equal((await command(again))[0], 0);
  assert.ok(again.asked.some(({ body }) => body?.method === 'getHealth'));
  assert.equal(soFar().toTestnet, 20);
  // After an hour, or when the clock was turned back, nothing of an earlier look counts any more.
  assert.deepEqual([soFar(NOW + 60 * 60_000).settled.length, soFar(NOW + 60 * 60_000 + 1).settled.length, soFar(NOW - 1).settled.length], [2, 0, 0]);

  // A look that is ended halfway has used what it could have asked, and is no GO.
  rmSync(path);
  let during = null;
  const slow = network();
  const beside = [];
  await command({ read: async (...request) => {
    if (!during) {
      during = JSON.parse(readFileSync(path, 'utf8'));
      const second = network();
      beside.push(await command(second), second.asked.length); // a second look while the first is under way
    }
    return slow.read(...request);
  } });
  assert.deepEqual([during.verdict, during.round.toTestnet], ['STOP', 12], 'the pool as well, which this one did not come to');
  assert.deepEqual([beside[0][0], beside[1]], [2, 0]);
  assert.match(beside[0][1], /another look is under way, or was killed.*Nothing was sent/);
  assert.deepEqual(readdirSync(join(dir, 'count')), ['step0.json'], 'and afterwards nothing keeps the next one out');
  writeStep0(during, path);
  assert.match(step0Problem({ path, now: NOW, distribution: DISTRIBUTION }), /step 0 said STOP: the look was not finished/);

  const round = { looks: 1, toTestnet: 3, settled: [], settledAt: '2026-12-28T20:00:00.000Z' };
  for (const [text, why] of [['{"schema":1', /cannot be read, so its requests cannot be counted/], ['{"schema":1}', /does not say what it asked/], ...[{ settled: ['the weather'] }, { settledAt: 'today' }, { toTestnet: -1 }].map((change) => [JSON.stringify({ round: { ...round, ...change } }), /does not say what it asked/])]) {
    writeFileSync(path, text);
    const net = network();
    const [code, said] = await command(net);
    assert.deepEqual([code, net.asked.length], [2, 0]);
    assert.match(said, why);
  }
  writeStep0(during, path);
  const other = network();
  const [code, said] = await command(other, { own: own(STRANGER) });
  assert.deepEqual([code, other.asked.length], [2, 0]);
  assert.match(said, /at another distribution account\. Use another copy/);
});

test('without a number for what the payout account may hold there is no look, and no journey', async () => {
  const path = join(dir, 'bound', 'step0.json');
  for (const given of [undefined, '', 'much', '-1', '1e4']) {
    const net = network();
    const lines = [];
    assert.equal(await main({ env: { RIG_JUDGE_TESTNET_STEP0: '1', RIG_JUDGE_MOST_DISTRIBUTION_XLM: given }, read: net.read, print: (line) => lines.push(line), own: () => assert.fail('not even the settings are read'), path }), 2);
    assert.match(lines.join(), /RIG_JUDGE_MOST_DISTRIBUTION_XLM has to say the most XLM.*holds 10000\. Nothing was sent/);
    assert.equal(net.asked.length, 0);
  }
  const { found } = await look();
  writeStep0({ ...found, given: { ...found.given, mostDistributionXlm: null } }, path);
  assert.match(step0Problem({ path, now: NOW, distribution: DISTRIBUTION }), /does not say how much the distribution account may hold/);
});

test('right before the journey the payout account has to be as the look saw it: its balance, and the count of what it sent', async () => {
  const { found } = await look();
  const seen = { distribution: found.distribution };
  const now = (change) => movedProblem(seen, { ...account('9876.5432100'), ...change });
  assert.equal(now({}), null);
  assert.match(now({ balances: [{ asset_type: 'native', balance: '9876.5432099' }] }), /held 9876\.5432100 XLM at sequence number 4611686018427387905 when step 0 looked, and holds 9876\.5432099 at 4611686018427387905 now: something else pays from it or into it/);
  assert.match(now({ sequence: '4611686018427387906' }), /holds 9876\.5432100 at 4611686018427387906 now/, 'money in and out of the same size is seen as well');
  assert.match(now({ account_id: STRANGER }), /is not the one that step 0 looked at/);
  assert.match(movedProblem(seen, null), /holds nothing at none now/);
});

test('the market alone: three requests or four without a wallet, an answer for each, and nothing is written', async () => {
  const command = async (change = {}) => {
    const net = network(change);
    const lines = [];
    const path = join(dir, 'market', 'step0.json');
    const code = await main({ args: ['--market'], env: { RIG_JUDGE_TESTNET_STEP0: '1' }, read: net.read, print: (line) => lines.push(line), own: () => assert.fail('no copy is needed'), path, now: () => NOW });
    assert.deepEqual([net.asked.length, MARKET_REQUESTS], ['/liquidity_pools' in change ? 4 : 3, 4]);
    assert.throws(() => statSync(path), /ENOENT/, 'it is no GO');
    return { code, said: lines.join('\n'), asked: net.asked };
  };
  const { code, said, asked } = await command();
  assert.equal(code, 0);
  assert.match(said, /24\.1234567 USDC, counted on 22\.9172838[^]*THE MARKET: ENOUGH\nMarket estimate only\. No permission to start\.$/);
  assert.deepEqual(asked.map(({ body, pathname }) => body?.method ?? pathname), ['simulateTransaction', 'simulateTransaction', '/paths/strict-receive']);
  for (const { body } of asked.slice(0, 2)) assert.equal(TransactionBuilder.fromXDR(body.params.transaction, TESTNET_PASSPHRASE).source, contract.NULL_ACCOUNT, 'asked in nobody\'s name, as the Swap page asks');
  // A price that does not do, and an answer that is not known, are two things. The first is said also when both are there.
  for (const [change, verdict, exit, why] of [
    [{ xlmIn: amountsOut(1_000_000_000n, 191_578_947n) }, 'NOT ENOUGH', 1, /100 XLM are quoted at 19\.1578947 USDC, of which 95 percent, 18\.1999999, are counted on, and the run needs 18\.2/],
    [{ usdcIn: amountsOut(50_000_000n, 0n) }, 'NOT ENOUGH', 1, /would pay nothing for 5 USDC back/],
    [{ '/paths/strict-receive': page(offer('11.9402986')) }, 'NOT ENOUGH', 1, /may cost up to 12\.0000001 USDC/],
    [{ ...HIDDEN, '/liquidity_pools': page(pool('1000000.0000000', '1984067.7128889')) }, 'NOT ENOUGH', 1, /may cost up to 12\.0000001 USDC/],
    // The app would say "no route": both answers came, and nobody sells directly.
    [{ ...HIDDEN, '/liquidity_pools': page() }, 'NOT ENOUGH', 1, /nobody on the public ledger sells 6 XLM for the test USDC directly/],
    [{ ...HIDDEN, '/liquidity_pools': http(503) }, 'NOT KNOWN', 4, /answered HTTP 503/],
    [{ '/paths/strict-receive': http(503) }, 'NOT KNOWN', 4, /answered HTTP 503/],
    [{ xlmIn: { latestLedger: 501, error: 'HostError: no pair' } }, 'NOT KNOWN', 4, /Soroswap has no price for 100 XLM into USDC: HostError: no pair/],
    [{ xlmIn: amountsOut(1_000_000_000n) }, 'NOT KNOWN', 4, /is not the amount asked about and one paid out/],
    [{ xlmIn: amountsOut(1_000_000_000n, 191_578_947n), '/paths/strict-receive': http(503) }, 'NOT ENOUGH', 1, /18\.1999999[^]*HTTP 503/],
  ]) {
    const bad = await command(change);
    assert.equal(bad.code, exit);
    assert.match(bad.said, why);
    assert.match(bad.said, new RegExp(`^THE MARKET: ${verdict}$`, 'm'));
    assert.match(bad.said, /\nMarket estimate only\. No permission to start\.$/);
  }
  assert.equal(await main({ args: ['--market'], env: {}, read: () => assert.fail('nothing is asked'), print: () => {} }), 2, 'it asks Testnet, so it has to be asked for by name');
  // Behind a look its requests would be counted by nobody: eleven, four and nine would be a GO after twenty-four.
  const path = join(dir, 'market-after', 'step0.json');
  const env = { RIG_JUDGE_TESTNET_STEP0: '1', RIG_JUDGE_MOST_DISTRIBUTION_XLM: '10000' };
  const own = () => ({ distribution: DISTRIBUTION, copy: { web: WEB, mail: MAIL }, quoteSeconds: { value: '90', from: 'the settings file' }, toleranceBps: 50, mostDistributionXlm: '10000' });
  const first = network({ getHealth: { status: 'unhealthy' } });
  assert.deepEqual([await main({ env, read: first.read, print: () => {}, own, path, now: () => NOW }), JSON.parse(readFileSync(path, 'utf8')).round.toTestnet], [1, 11]);
  const words = [];
  const market = () => main({ args: ['--market'], env, read: () => assert.fail('nothing is asked'), print: (line) => words.push(line), path, now: () => NOW });
  assert.equal(await market(), 2);
  assert.match(words.join('\n'), /^\[step 0\] not started: --market is the look before there is a copy, and a look was made from this folder already\. Nothing was sent\.$/);
  rmSync(path);
  writeFileSync(`${path}.lock`, '');
  assert.equal(await market(), 2, 'nor beside a look that is under way');
  for (const args of [['--markt'], ['--market', '--market'], ['market']]) {
    const words = [];
    assert.equal(await main({ args, env: { RIG_JUDGE_TESTNET_STEP0: '1', RIG_JUDGE_MOST_DISTRIBUTION_XLM: '10000' }, read: () => assert.fail('nothing is asked'), print: (line) => words.push(line), own: () => assert.fail('and nothing is read') }), 2, args.join(' '));
    assert.deepEqual(words, [`[step 0] not started: it knows --market and no other argument (${args.join(' ')}). Nothing was sent.`]);
  }
});

test('what was asked for this run before there was a copy belongs to the same twenty', async () => {
  const path = join(dir, 'before', 'step0.json');
  const own = () => ({ distribution: DISTRIBUTION, copy: { web: WEB, mail: MAIL }, quoteSeconds: { value: '90', from: 'the settings file' }, toleranceBps: 50, mostDistributionXlm: '10000' });
  const command = async (reads, change = {}) => {
    const net = network(change);
    const lines = [];
    const code = await main({ env: { RIG_JUDGE_TESTNET_STEP0: '1', RIG_JUDGE_MOST_DISTRIBUTION_XLM: '10000', ...(reads === undefined ? {} : { RIG_JUDGE_READS_BEFORE: reads }) }, read: net.read, print: (line) => lines.push(line), own, path, now: () => NOW });
    return [code, net.asked.filter(({ origin }) => origin !== WEB && origin !== MAIL).length, lines.join('\n')];
  };
  assert.deepEqual((await command('3', { getHealth: { status: 'unhealthy' } })).slice(0, 2), [1, 11]);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).round.toTestnet, 14);
  const [code, asked, said] = await command('3');
  assert.deepEqual([code, asked], [2, 0]);
  assert.match(said, /have made 14 requests to Stellar Testnet, another one needs 9, and 20 are allowed/);
  rmSync(path);
  assert.deepEqual((await command('10')).slice(0, 2), [2, 0], 'and too many before it leave no look at all');
  for (const wrong of ['-1', 'three', '', '100']) assert.match((await command(wrong))[2], /RIG_JUDGE_READS_BEFORE has to be the number/);
});
