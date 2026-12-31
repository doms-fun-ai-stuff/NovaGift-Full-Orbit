// node --import tsx --test tests/rig/usdc/support/ledger-guard.test.mjs   (npm run test:usdc:support)
// What the guard in front of the journeys' browsers (tests/rig/support/ledger-guard.ts) takes a request for, with requests that
// are only stood in for. What it then lets through is the plan's to say (scripts/rehearsal/lib/judge-plan.test.mjs). No browser,
// no rig, no network, and no setting of a rig is read.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Account, Asset, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { TESTNET_RPC, judgePlan } from '../../../../scripts/rehearsal/lib/judge-plan.mjs';
import { CIRCLE_TESTNET_USDC_ISSUER } from '../../../../scripts/rehearsal/lib/payment-guard.mjs';
import { TESTNET_PASSPHRASE } from '../../../../scripts/rig/lib/config.mjs';
import { guardByPlan, guardLedger, kindOf, kindUnderPlan } from '../../support/ledger-guard.ts';

const request = (url, body = null, method = 'POST') => ({ url: () => url, method: () => method, postData: () => body });
const asks = (method) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} });
const HORIZON = 'https://horizon-testnet.stellar.org';

test('a request to an RPC whose body cannot be read is a kind of its own, and every other kind is what it was', () => {
  for (const [one, kind] of [
    [request(TESTNET_RPC + '/', asks('sendTransaction')), 'transaction'],
    [request(TESTNET_RPC + '/', asks('getTransaction')), null],
    [request(TESTNET_RPC + '/', ''), null],
    [request(TESTNET_RPC + '/', null), 'unreadable'],
    [request(TESTNET_RPC + '/', null, 'OPTIONS'), null],
    [request(HORIZON + '/transactions', null), 'transaction'],
    [request(HORIZON + '/transactions', 'tx=AAAA'), 'transaction'],
    [request(HORIZON + '/transactions?limit=1', null, 'GET'), null],
    [request('https://friendbot.stellar.org/?addr=G', null, 'GET'), 'faucet'],
    [request('http://127.0.0.1:4000/api/stellar/submit', null), 'own relay'],
  ]) assert.equal(kindOf(one), kind, `${one.method()} ${one.url()} ${one.postData()}`);
});

const WEB = 'http://127.0.0.1:26680';
const FRIENDBOT = 'https://friendbot.stellar.org/?addr=';
const rig = { mode: 'testnet', horizon: HORIZON, web: WEB };
/** One browser under a plan, stood in for: what its requests, their answers and its WebSockets meet. */
async function browserUnderPlan(over = {}, on_ = rig) {
  const lines = [];
  const plan = judgePlan({ mode: 'testnet', distribution: Keypair.random().publicKey(), leastUsdc: '18.5', leastXlmBack: '28', note: (line) => lines.push(line), ...over });
  guardByPlan(plan);
  let where = null;
  let guard = null;
  let sockets = null;
  const on = {};
  await guardLedger({
    route: async (matches, handler) => void ([where, guard] = [matches, handler]),
    routeWebSocket: async (matches, handler) => void (sockets = { matches, handler }),
    on: (event, handler) => void (on[event] = handler),
  }, on_, undefined, 'organizer');
  const quietly = (work) => { try { work(); } catch { /* outside a browser test there is no test to fail */ } };
  return {
    plan, lines,
    /** Whether the guard is asked about it at all, and what becomes of it. */
    sent: async (one) => {
      const did = [];
      if (!where.test(one.url())) return ['not asked about'];
      await guard({ request: () => one, abort: async () => void did.push('refused'), fallback: async () => void did.push('passed') }).catch(() => {});
      return did;
    },
    answered: (one, status) => quietly(() => on.response({ url: one.url, status: () => status, request: () => one })),
    failed: (one) => quietly(() => on.requestfailed(one)),
    socket: (url) => {
      if (!sockets.matches(new URL(url))) return 'not asked about';
      let closed = false;
      quietly(() => sockets.handler({ url: () => url, close: async () => { closed = true; } }));
      return closed ? 'closed' : 'left open';
    },
  };
}
/** The organizer's first transaction as the Swap page sends it: a line for the USDC of the run. */
function signedLine(wallet) {
  const tx = new TransactionBuilder(new Account(wallet.publicKey(), '1'), { fee: '1000', networkPassphrase: TESTNET_PASSPHRASE }).addOperation(Operation.changeTrust({ asset: new Asset('USDC', CIRCLE_TESTNET_USDC_ISSUER) })).setTimeout(120).build();
  tx.sign(wallet);
  return { hash: tx.hash().toString('hex'), body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params: { transaction: tx.toXDR() } }) };
}

test('under a plan such a request never leaves, and it stops the plan; a question to the RPC passes', async () => {
  const { plan, sent } = await browserUnderPlan();
  assert.deepEqual(await sent(request(TESTNET_RPC + '/', asks('getLedgerEntries'))), ['passed']);
  assert.equal(plan.stopped(), null);
  assert.deepEqual(await sent(request(TESTNET_RPC + '/', null)), ['refused']);
  assert.match(plan.stopped(), /soroban-testnet\.stellar\.org.*cannot be read/);
  assert.throws(() => plan.goOn('Claim 3 XLM as USDC'), /is not pressed/);
});

test('under a plan every request that leaves this copy is looked at, wherever it goes', async () => {
  for (const [one, kind] of [
    [request(HORIZON + '/accounts/G', null, 'GET'), 'read'],
    [request(TESTNET_RPC + '/', asks('simulateTransaction')), 'read'],
    [request(TESTNET_RPC + '/', asks('sendTransaction')), 'transaction'],
    [request(TESTNET_RPC + '/', '[' + asks('getHealth') + ']'), 'unlisted'],
    [request(TESTNET_RPC + '/', 'not JSON'), 'unlisted'],
    [request('https://horizon.stellar.org/accounts/G', null, 'GET'), 'elsewhere'],
    [request('https://horizon.stellar.org/transactions', 'tx=AAAA'), 'transaction'], // the plan then says that it is another ledger
    [request('https://ledger.example/send', 'AAAA'), 'unlisted'],
    [request('https://ledger.example/send', 'AAAA', 'PUT'), 'unlisted'],
    [request(HORIZON + '/anything', 'AAAA', 'PUT'), 'unlisted'],
    [request(WEB + '/api/stellar/submit', 'AAAA'), 'own relay'],
  ]) assert.equal(kindUnderPlan(one, rig), kind, `${one.method()} ${one.url()} ${one.postData()}`);

  const { plan, sent } = await browserUnderPlan();
  // The app itself: its pages, its files and its own API are not the guard's business.
  for (const path of ['/', '/src/main.tsx', '/api/qr/settings']) assert.deepEqual(await sent(request(WEB + path, null, 'GET')), ['not asked about']);
  assert.deepEqual(await sent(request(WEB + '/api/qr/events', '{}')), ['not asked about']);
  // An address that only begins like this copy's own is another place.
  assert.deepEqual(await sent(request('http://127.0.0.1:2668/x', null, 'GET')), ['refused']);  assert.deepEqual(await sent(request('https://fonts.example/a.woff2', null, 'GET')), ['refused'], 'a file from elsewhere does not come');
  assert.equal(plan.stopped(), null, 'and that alone stops nothing');
  assert.deepEqual(await sent(request(HORIZON + '/accounts/G', null, 'GET')), ['passed']);
  assert.deepEqual(await sent(request('https://ledger.example/send', 'AAAA')), ['refused']);
  assert.match(plan.stopped(), /a page sends a POST to ledger\.example, which is not in the plan/);
  // After a stop nobody outside is asked anything more, and the copy's own pages go on.
  assert.deepEqual([await sent(request(HORIZON + '/accounts/G', null, 'GET')), await sent(request(TESTNET_RPC + '/', asks('getTransaction'))), await sent(request(WEB + '/api/qr/settings', null, 'GET'))], [['refused'], ['refused'], ['not asked about']]);
});

test('a redirect, a "too many requests" and a WebSocket to elsewhere stop the plan', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    const { plan, answered } = await browserUnderPlan();
    answered(request(HORIZON + '/transactions', 'tx=AAAA'), status);
    assert.match(plan.stopped(), new RegExp(`horizon-testnet\\.stellar\\.org answered a page with a redirect \\(HTTP ${status}\\)`));
    assert.throws(() => plan.goOn('Fund event'), /is not pressed/);
  }
  for (const [url, who] of [[HORIZON + '/accounts/G', /^Horizon answered a page with HTTP 429/], [TESTNET_RPC + '/', /^soroban-testnet\.stellar\.org answered a page with HTTP 429/], [FRIENDBOT + 'G', /^friendbot\.stellar\.org answered a page with HTTP 429/]]) {
    const { plan, answered } = await browserUnderPlan();
    answered(request(url, null, 'GET'), 429);
    assert.match(plan.stopped(), who);
  }
  const calm = await browserUnderPlan();
  for (const [url, status] of [[WEB + '/x', 302], [WEB + '/x', 429], [HORIZON + '/accounts/G', 404], [HORIZON + '/accounts/G', 500], [HORIZON + '/x', 304]]) calm.answered(request(url, null, 'GET'), status);
  assert.equal(calm.socket('ws://127.0.0.1:26680/'), 'not asked about');
  assert.equal(calm.plan.stopped(), null);
  assert.equal(calm.socket('wss://ledger.example/stream'), 'closed');
  assert.match(calm.plan.stopped(), /opens a WebSocket to ledger\.example/);
});

test('the faucet\'s answer reaches the plan: after one that failed the same account may be asked for once more, and no third time', async () => {
  const wallet = Keypair.random().publicKey();
  for (const fails of [(browser, one) => browser.failed(one), (browser, one) => browser.answered(one, 503)]) {
    const browser = await browserUnderPlan();
    const ask = () => request(FRIENDBOT + wallet, null, 'GET');
    const first = ask();
    assert.deepEqual(await browser.sent(first), ['passed']);
    assert.deepEqual(await browser.sent(ask()), ['refused'], 'while it is not answered');
    browser.failed(ask()); // the refused one is reported as failed too: it is nobody's answer
    assert.equal(browser.plan.faucetFailedOnce('organizer'), false);
    fails(browser, first);
    assert.equal(browser.plan.faucetFailedOnce('organizer'), true);
    const second = ask();
    assert.deepEqual(await browser.sent(second), ['passed']);
    fails(browser, second);
    assert.deepEqual(await browser.sent(ask()), ['refused']);
    assert.equal(browser.plan.stopped(), null);
  }
  const well = await browserUnderPlan();
  const one = request(FRIENDBOT + wallet, null, 'GET');
  await well.sent(one);
  well.answered(one, 200);
  assert.deepEqual([well.plan.faucetFailedOnce('organizer'), await well.sent(request(FRIENDBOT + wallet, null, 'GET'))], [false, ['refused']]);
});

test('the rehearsal of a faucet that fails belongs to the simulation: on Testnet the same setting changes nothing', async () => {
  const wallet = Keypair.random().publicKey();
  const before = process.env.RIG_JUDGE_FAUCET_FAILS;
  process.env.RIG_JUDGE_FAUCET_FAILS = '1';
  try {
    const sim = { mode: 'sim', horizon: 'http://127.0.0.1:26691', web: WEB };
    const here = await browserUnderPlan({ mode: 'sim', horizon: sim.horizon, issuer: Keypair.random().publicKey() }, sim);
    const ask = () => request(`${sim.horizon}/friendbot?addr=${wallet}`, null, 'GET');
    const first = ask();
    assert.deepEqual(await here.sent(first), ['refused'], 'the first request does not get there');
    here.failed(first);
    assert.equal(here.plan.faucetFailedOnce('organizer'), true);
    assert.deepEqual([await here.sent(ask()), await here.sent(ask())], [['passed'], ['refused']], 'the one further request does, and no third');
    const there = await browserUnderPlan();
    assert.deepEqual(await there.sent(request(FRIENDBOT + wallet, null, 'GET')), ['passed']);
  } finally {
    if (before === undefined) delete process.env.RIG_JUDGE_FAUCET_FAILS;
    else process.env.RIG_JUDGE_FAUCET_FAILS = before;
  }
});

test('a transaction is written down before it leaves, and what was answered after it', async () => {
  const wallet = Keypair.random();
  const { plan, lines, sent, answered, failed } = await browserUnderPlan();
  await sent(request(FRIENDBOT + wallet.publicKey(), null, 'GET'));
  const { hash, body } = signedLine(wallet);
  const one = request(TESTNET_RPC + '/', body);
  assert.deepEqual(await sent(one), ['passed']);
  assert.deepEqual(lines.map(({ what, hash: about }) => [what, about ?? null]), [['faucet', null], ['send', hash]]);
  answered(one, 200);
  const again = request(TESTNET_RPC + '/', body);
  assert.deepEqual(await sent(again), ['passed'], 'the same bytes are the same transaction');
  failed(again);
  assert.deepEqual(lines.slice(2).map(({ what, status }) => [what, status ?? null]), [['answered', 200], ['the same bytes again', null], ['no answer', null]]);
  const report = plan.report();
  assert.deepEqual([report.sent.length, report.sent[0].hash, report.sent[0].answers, report.sentAgain.length], [1, hash, [200, null], 1]);
});

test('without a plan it is refused as well, after everything that was decided before it', () => {
  const [, without] = readFileSync(new URL('../../support/ledger-guard.ts', import.meta.url), 'utf8').split('export async function guardLedger(');
  const order = ["kind === null", "kind === 'faucet'", "kind === 'own relay'", "kind === 'unreadable'", 'allowPayment('].map((step) => without.indexOf(step));
  assert.ok(order.every((at) => at > 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(without, /if \(kind === 'unreadable'\) \{\n\s*await route\.abort\(\);\n\s*return refused\(rig, unreadable\(request\)\);/);
});
