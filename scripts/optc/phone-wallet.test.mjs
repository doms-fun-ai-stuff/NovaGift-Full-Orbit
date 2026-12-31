import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import { rigPorts } from '../rig/lib/config.mjs';
import { SIM_USDC_ISSUER } from '../rig/sim-horizon.mjs';
import { checkSimulated, ledgerOrigin, localFetch, makeWallet, modeOf, noProxy, offsetOf, usdcLine } from './phone-wallet.mjs';

const ISSUER = SIM_USDC_ISSUER;
const PASSPHRASE = Networks.TESTNET;
const PORT = rigPorts(7110).sim;
const ORIGIN = 'http://127.0.0.1:' + PORT;
const ENV = { RIG_PORT_OFFSET: '7110' };
const ASSETS = { simulated: true, usdc: { code: 'USDC', issuer: ISSUER } };
const ROOT = { network_passphrase: PASSPHRASE };
const HEALTH = { ok: true, role: 'sim-horizon', networkPassphrase: PASSPHRASE, usdcIssuer: ISSUER };
const PROXY_SETTINGS = ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NODE_USE_ENV_PROXY'];

/**
 * A simulated ledger small enough to read, behind a stand-in for fetch that answers the six addresses the tool
 * asks as the simulator does. Friendbot creates the account (with `grant` USDC where the walkthrough's grant is
 * on), change-trust adds the line. `redirects` names a path that answers with a redirect: the stand-in then
 * fails when it was told redirect: 'error', as fetch does, and counts the request as followed otherwise.
 * answerLost: the ledger applies the change-trust and its answer never arrives. readBackStatus: what the account
 * lookup answers once a change-trust was taken. made.keys counts the calls of newKey.
 */
function fakeLedger({
  assets = ASSETS, root = ROOT, health = HEALTH, xlm = '10000.0000000', grant = null, addLine = true,
  isAuthorized = { is_authorized: true }, redirects = null, submitStatus = 200, answerLost = false, readBackStatus = 200,
} = {}) {
  const requests = [];
  const followed = [];
  const accounts = new Map();
  const key = Keypair.random();
  const made = { keys: 0 };
  let taken = false;
  const usdc = (balance) => ({ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: ISSUER, balance, ...isAuthorized });
  const answer = (status, body = {}) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
  const fetchStandIn = async (url, init = {}) => {
    const { origin, pathname, searchParams } = new URL(url);
    const method = init.method ?? 'GET';
    requests.push({ method, url, origin, pathname, init });
    if (pathname === redirects) {
      if (init.redirect === 'error') throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
      followed.push(pathname);
    }
    if (method === 'GET' && pathname === '/__sim/assets') return answer(200, assets);
    if (method === 'GET' && pathname === '/') return answer(200, root);
    if (method === 'GET' && pathname === '/health') return answer(200, health);
    if (method === 'GET' && pathname === '/friendbot') {
      accounts.set(searchParams.get('addr'), { sequence: '42', balances: [...(grant ? [usdc(grant)] : []), { asset_type: 'native', balance: xlm }] });
      return answer(200, { hash: 'ab'.repeat(32) });
    }
    if (method === 'GET' && pathname.startsWith('/accounts/')) {
      if (taken && readBackStatus !== 200) return answer(readBackStatus);
      const account = accounts.get(decodeURIComponent(pathname.slice('/accounts/'.length)));
      return account ? answer(200, account) : answer(404);
    }
    if (method === 'POST' && pathname === '/transactions') {
      const envelope = new URLSearchParams(init.body).get('tx');
      if (submitStatus !== 200) return answer(submitStatus, { title: 'Transaction Failed', extras: { envelope_xdr: envelope } });
      const balances = accounts.get(TransactionBuilder.fromXDR(envelope, PASSPHRASE).source).balances;
      if (addLine && !balances.some((b) => b.asset_code === 'USDC')) balances.unshift(usdc('0.0000000'));
      taken = true;
      if (answerLost) throw new TypeError('fetch failed');
      return answer(200, { successful: true });
    }
    return answer(404);
  };
  const deps = { fetch: fetchStandIn, newKey: () => ((made.keys += 1), key), sleep: async () => {} };
  return { deps, requests, followed, made, key };
}
const refused = (promiseOrFn, pattern) => (typeof promiseOrFn === 'function' ? assert.throws(promiseOrFn, pattern) : assert.rejects(promiseOrFn, pattern));
/** What a run asked that creates something: a Friendbot call or anything that is not a GET. */
const creating = (requests) => requests.filter((r) => r.pathname === '/friendbot' || r.method !== 'GET').map((r) => r.method + ' ' + r.pathname);
const sentEnvelope = (requests) => new URLSearchParams(requests.find((r) => r.method === 'POST').init.body).get('tx');
/** How every run ends that stops after Friendbot created the account: the account by four and four characters, never whole. */
const UNUSABLE = /An account was created on the simulated ledger \(G[A-Z2-7]{3}…[A-Z2-7]{4}\), but it has no confirmed USDC line and no key was kept, so it must not be used\. Run the tool again for a fresh one\.$/;
const failure = (promise) => promise.then(() => null, (thrown) => thrown);

test('an offset must be given, and never the main copy', () => {
  refused(() => offsetOf({}), /Set RIG_PORT_OFFSET/);
  refused(() => offsetOf({ RIG_PORT_OFFSET: '' }), /Set RIG_PORT_OFFSET/);
  refused(() => offsetOf({ RIG_PORT_OFFSET: '0' }), /main copy/);
  refused(() => offsetOf({ RIG_PORT_OFFSET: 'abc' }), /whole number/);
  assert.equal(offsetOf({ RIG_PORT_OFFSET: '7110' }), 7110);
});

test('only the simulation: any other mode, in the arguments or in the shell, is refused', () => {
  assert.equal(modeOf([], {}), 'sim');
  assert.equal(modeOf(['--mode', 'sim'], { RIG_MODE: 'sim' }), 'sim');
  refused(() => modeOf(['--mode', 'testnet'], {}), /simulation only/);
  refused(() => modeOf([], { RIG_MODE: 'testnet' }), /simulation only/);
  refused(() => modeOf(['--mode', 'mainnet'], {}), /Unknown mode/);
  refused(() => modeOf(['--horizon', 'https://horizon.stellar.org'], {}), /Unknown argument "--horizon"/);
  refused(() => modeOf(['--mode', 'sim', 'extra'], {}), /Unknown argument "extra"/);
});

test('a shell that configures a proxy is refused, whichever of the seven settings it is', () => {
  noProxy({});
  noProxy({ HTTP_PROXY: '', https_proxy: '', NODE_USE_ENV_PROXY: '' });
  for (const name of PROXY_SETTINGS) {
    for (const value of ['http://proxy.example:3128', '0']) {
      refused(() => noProxy({ [name]: value }), new RegExp('configures a proxy \\(' + name + '\\).* Nothing was done\\.$'));
    }
  }
});

test('the ledger address is the simulated Horizon of that copy on 127.0.0.1', () => {
  assert.equal(ledgerOrigin(7110), ORIGIN);
});

test('a request goes to that one origin with redirect: "error" and a time limit, or it is not made', async () => {
  const seen = [];
  const ask = localFetch(ORIGIN, async (url, init) => (seen.push([url, init]), 'the answer'));
  assert.equal(await ask(ORIGIN + '/transactions', { method: 'POST', body: 'tx=x', redirect: 'follow' }), 'the answer');
  assert.equal(await ask(ORIGIN), 'the answer');
  assert.deepEqual(seen.map(([url, init]) => [url, init.method, init.body, init.redirect, init.signal instanceof AbortSignal]), [
    [ORIGIN + '/transactions', 'POST', 'tx=x', 'error', true],
    [ORIGIN, undefined, undefined, 'error', true],
  ]);
  const elsewhere = [
    'http://127.0.0.1:' + (PORT + 1) + '/friendbot',
    'https://127.0.0.1:' + PORT + '/friendbot',
    'http://localhost:' + PORT + '/friendbot',
    'http://[::1]:' + PORT + '/friendbot',
    'http://127.0.0.1:' + PORT + '@friendbot.stellar.org/',
    'https://horizon-testnet.stellar.org/transactions',
    '/transactions',
    '',
    new URL(ORIGIN + '/friendbot'),
  ];
  for (const url of elsewhere) await refused(ask(url), /not for the simulated ledger of this copy/);
  assert.equal(seen.length, 2);
});

test('only what answers as this checkout\'s simulator passes: its mark, its own USDC issuer, its passphrase', () => {
  assert.deepEqual(checkSimulated(ASSETS, ROOT, HEALTH), { issuer: SIM_USDC_ISSUER, passphrase: PASSPHRASE });
  const other = Keypair.random().publicKey();
  const notTheSimulation = [
    [null, HEALTH], [{}, HEALTH], [{ simulated: false, usdc: ASSETS.usdc }, HEALTH], [{ simulated: 'true', usdc: ASSETS.usdc }, HEALTH],
    [{ simulated: true }, HEALTH], [{ simulated: true, usdc: { code: 'EURC', issuer: ISSUER } }, HEALTH],
    [ASSETS, null], [ASSETS, {}], [ASSETS, { ...HEALTH, role: 'horizon' }],
  ];
  for (const [assets, health] of notTheSimulation) refused(() => checkSimulated(assets, ROOT, health), /does not say it is the local simulation/);
  const anotherIssuer = [
    [{ simulated: true, usdc: { code: 'USDC', issuer: other } }, { ...HEALTH, usdcIssuer: other }],
    [{ simulated: true, usdc: { code: 'USDC', issuer: other } }, HEALTH],
    [{ simulated: true, usdc: { code: 'USDC', issuer: 'GNOPE' } }, HEALTH],
    [{ simulated: true, usdc: { code: 'USDC' } }, HEALTH],
    [ASSETS, { ...HEALTH, usdcIssuer: other }],
    [ASSETS, { ok: true, role: 'sim-horizon', networkPassphrase: PASSPHRASE }],
  ];
  for (const [assets, health] of anotherIssuer) refused(() => checkSimulated(assets, ROOT, health), /another USDC issuer.*Reset that simulated copy.* Nothing was done\.$/);
  const passphrases = [
    [null, HEALTH], [{}, HEALTH], [{ network_passphrase: '' }, HEALTH], [{ network_passphrase: Networks.PUBLIC }, HEALTH],
    [{ network_passphrase: Networks.FUTURENET }, HEALTH], [{ network_passphrase: 'Standalone Network ; February 2017' }, HEALTH],
    [ROOT, { ...HEALTH, networkPassphrase: Networks.PUBLIC }], [ROOT, { ok: true, role: 'sim-horizon', usdcIssuer: ISSUER }],
  ];
  for (const [root, health] of passphrases) refused(() => checkSimulated(ASSETS, root, health), /does not name the simulator's network passphrase/);
});

test('only a line of the right issuer that the ledger calls authorized counts', () => {
  const line = { asset_code: 'USDC', asset_issuer: ISSUER, balance: '0.0000000', is_authorized: true };
  assert.equal(usdcLine({ balances: [{ asset_type: 'native', balance: '1.0000000' }, line] }, ISSUER), line);
  for (const is_authorized of [false, undefined, null, 'true', 1]) {
    assert.equal(usdcLine({ balances: [{ ...line, is_authorized }] }, ISSUER), null);
  }
  assert.equal(usdcLine({ balances: [{ asset_code: 'USDC', asset_issuer: ISSUER, balance: '0.0000000' }] }, ISSUER), null);
  assert.equal(usdcLine({ balances: [{ ...line, asset_issuer: Keypair.random().publicKey() }] }, ISSUER), null);
  assert.equal(usdcLine(null, ISSUER), null);
});

test('nothing is created when a refusal applies: newKey is never called, no Friendbot call, no transaction', async () => {
  const other = Keypair.random().publicKey();
  const cases = [
    [{ env: {} }, /Set RIG_PORT_OFFSET/],
    [{ env: { RIG_PORT_OFFSET: '0' } }, /main copy/],
    [{ env: { ...ENV, RIG_MODE: 'testnet' } }, /simulation only/],
    [{ env: ENV, argv: ['--mode', 'testnet'] }, /simulation only/],
    [{ env: ENV, ledger: { assets: { simulated: false } } }, /does not say it is the local simulation/],
    [{ env: ENV, ledger: { health: { ...HEALTH, role: 'horizon' } } }, /does not say it is the local simulation/],
    // An older simulated ledger keeps the issuer it was created with, and says so in both places.
    [{ env: ENV, ledger: { assets: { simulated: true, usdc: { code: 'USDC', issuer: other } }, health: { ...HEALTH, usdcIssuer: other } } }, /Reset that simulated copy/],
    [{ env: ENV, ledger: { health: { ...HEALTH, usdcIssuer: other } } }, /Reset that simulated copy/],
    [{ env: ENV, ledger: { root: { network_passphrase: Networks.PUBLIC } } }, /does not name the simulator's network passphrase/],
    [{ env: ENV, ledger: { root: { network_passphrase: 'Standalone Network ; February 2017' } } }, /does not name the simulator's network passphrase/],
    [{ env: ENV, ledger: { health: { ...HEALTH, networkPassphrase: Networks.PUBLIC } } }, /does not name the simulator's network passphrase/],
    [{ env: ENV, ledger: { redirects: '/__sim/assets' } }, /No simulated ledger answers at RIG_PORT_OFFSET=7110/],
    [{ env: ENV, ledger: { redirects: '/' } }, /No simulated ledger answers at RIG_PORT_OFFSET=7110/],
    [{ env: ENV, ledger: { redirects: '/health' } }, /No simulated ledger answers at RIG_PORT_OFFSET=7110/],
  ];
  for (const [{ env, argv = [], ledger }, pattern] of cases) {
    const { deps, requests, followed, made } = fakeLedger(ledger);
    await refused(makeWallet({ env, argv, deps }), pattern);
    assert.equal(made.keys, 0);
    assert.deepEqual(creating(requests), []);
    assert.deepEqual(followed, []);
    for (const request of requests) assert.equal(request.origin, ORIGIN);
  }
});

test('with a proxy in the shell nothing is asked of anybody and no key is made', async () => {
  for (const name of PROXY_SETTINGS) {
    const { deps, requests, made } = fakeLedger();
    await refused(makeWallet({ env: { ...ENV, [name]: 'http://proxy.example:3128' }, deps }), /configures a proxy .* Nothing was done\.$/);
    assert.equal(made.keys, 0);
    assert.deepEqual(requests, []);
  }
});

test('a rig that is not running is said plainly, and nothing is created', async () => {
  const { deps, made } = fakeLedger();
  let asked = 0;
  deps.fetch = async () => {
    asked += 1;
    throw new TypeError('fetch failed');
  };
  await refused(makeWallet({ env: ENV, deps }), /No simulated ledger answers at RIG_PORT_OFFSET=7110 \(fetch failed\).* Nothing was done\.$/);
  assert.equal(asked, 1);
  assert.equal(made.keys, 0);
});

test('one account, one change-trust for the simulator\'s USDC, the public address printed and no key', async () => {
  const { deps, requests, followed, made, key } = fakeLedger();
  const lines = await makeWallet({ env: ENV, deps });
  assert.equal(made.keys, 1);
  const account = '/accounts/' + key.publicKey();
  assert.deepEqual(requests.map((r) => r.method + ' ' + r.pathname), [
    'GET /__sim/assets', 'GET /', 'GET /health', 'GET /friendbot', 'GET ' + account, 'POST /transactions', 'GET ' + account,
  ]);
  for (const request of requests) {
    assert.equal(request.origin, ORIGIN);
    assert.equal(request.init.redirect, 'error');
    assert.ok(request.init.signal instanceof AbortSignal);
  }
  assert.deepEqual(followed, []);
  assert.equal(requests[3].url, ORIGIN + '/friendbot?addr=' + key.publicKey());

  // The submission: one POST to this origin, form-encoded, carrying exactly the signed change-trust.
  const posts = requests.filter((r) => r.method === 'POST');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, ORIGIN + '/transactions');
  assert.equal(posts[0].init.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(typeof posts[0].init.body, 'string');
  const form = new URLSearchParams(posts[0].init.body);
  assert.deepEqual([...form.keys()], ['tx']);
  const tx = TransactionBuilder.fromXDR(form.get('tx'), PASSPHRASE);
  assert.deepEqual(
    [tx.source, tx.sequence, tx.fee, tx.operations.map((op) => [op.type, op.source, op.line.code, op.line.issuer])],
    [key.publicKey(), '43', '100', [['changeTrust', undefined, 'USDC', SIM_USDC_ISSUER]]],
  );
  assert.equal(tx.signatures.length, 1);
  assert.ok(key.verify(tx.hash(), tx.signatures[0].signature()));

  assert.equal(lines[1], key.publicKey());
  const printed = lines.join('\n');
  assert.ok(!printed.includes(key.secret()));
  assert.doesNotMatch(printed, /\bS[A-Z2-7]{55}\b/); // no secret seed of any account
  assert.ok(!printed.includes(form.get('tx')));
  assert.match(printed, /RIG_PORT_OFFSET=7110/);
  assert.match(printed, /10000 XLM and an authorized USDC line holding 0 USDC/);
});

test('the printed balances are the ledger\'s own: 0 USDC on a plain copy, 250 USDC where the walkthrough\'s grant is on', async () => {
  const cases = [
    [{}, 'It holds 10000 XLM and an authorized USDC line holding 0 USDC,'],
    [{ grant: '250.0000000' }, 'It holds 10000 XLM and an authorized USDC line holding 250 USDC,'],
    [{ grant: '250.0000000', xlm: '9999.9999900' }, 'It holds 9999.99999 XLM and an authorized USDC line holding 250 USDC,'],
    [{ grant: '12.3400000', xlm: '9999.5000000' }, 'It holds 9999.5 XLM and an authorized USDC line holding 12.34 USDC,'],
  ];
  for (const [ledger, words] of cases) {
    const { deps, requests, made } = fakeLedger(ledger);
    const lines = await makeWallet({ env: ENV, deps });
    assert.ok(lines[2].startsWith(words), lines[2]);
    assert.doesNotMatch(lines.join('\n'), /no USDC yet/);
    assert.equal(made.keys, 1);
    assert.equal(requests.filter((r) => r.method === 'POST').length, 1);
  }
});

test('an address whose line the ledger does not show, or does not call authorized, is never handed out', async () => {
  const ledgers = [
    { addLine: false },
    { isAuthorized: {} },
    { isAuthorized: { is_authorized: false } },
    { grant: '250.0000000', isAuthorized: { is_authorized: false } },
    { grant: '250.0000000', isAuthorized: {} },
    { readBackStatus: 404 },
  ];
  for (const ledger of ledgers) {
    const { deps, key } = fakeLedger(ledger);
    const error = await failure(makeWallet({ env: ENV, deps }));
    assert.match(String(error?.message), /^The ledger does not show an authorized USDC line on the new account\. An account was created/);
    assert.match(error.message, UNUSABLE);
    assert.ok(!error.message.includes(key.publicKey()));
  }
});

test('a ledger that cannot be read after the change-trust gives no address, and the account is said to exist', async () => {
  const { deps, requests, made, key } = fakeLedger({ readBackStatus: 500 });
  const error = await failure(makeWallet({ env: ENV, deps }));
  assert.match(String(error?.message), /^The simulated ledger could not be read after the change-trust \(Horizon account lookup answered HTTP 500\)\. An account was created/);
  assert.match(error.message, UNUSABLE);
  assert.doesNotMatch(error.message, /No wallet was made|Nothing was done/);
  assert.ok(!error.message.includes(key.publicKey()));
  assert.ok(!error.message.includes(sentEnvelope(requests)));
  assert.equal(made.keys, 1);
  assert.deepEqual(creating(requests), ['GET /friendbot', 'POST /transactions']);
});

test('a redirect from Friendbot is not followed: no transaction and no wallet', async () => {
  const { deps, requests, followed, made } = fakeLedger({ redirects: '/friendbot' });
  const error = await failure(makeWallet({ env: ENV, deps }));
  assert.match(String(error?.message), /Friendbot failed after 3 attempts/);
  assert.doesNotMatch(error.message, /An account was created/); // none was
  assert.equal(made.keys, 1);
  assert.deepEqual(followed, []);
  assert.deepEqual(creating(requests), ['GET /friendbot', 'GET /friendbot', 'GET /friendbot']);
  for (const request of requests) assert.deepEqual([request.origin, request.init.redirect], [ORIGIN, 'error']);
});

test('once the account exists, a submission that is refused, redirected or not answered says what is true, and never the envelope', async () => {
  const unanswered = /^The simulated ledger did not answer the change-trust \(a redirect is never followed\), so the USDC line may or may not have been added\. An account was created/;
  const cases = [
    [{ redirects: '/transactions' }, unanswered],
    // Uncertain: the ledger added the line and its answer was lost. The tool cannot know, and does not say "no".
    [{ answerLost: true }, unanswered],
    [{ submitStatus: 400 }, /^The simulated ledger did not take the change-trust \(HTTP 400\)\. An account was created/],
    [{ submitStatus: 302 }, /^The simulated ledger did not take the change-trust \(HTTP 302\)\. An account was created/],
    [{ submitStatus: 504 }, /^The simulated ledger did not answer the change-trust in time \(HTTP 504\), so the USDC line may or may not have been added\. An account was created/],
  ];
  for (const [ledger, pattern] of cases) {
    const { deps, requests, followed, made, key } = fakeLedger(ledger);
    const error = await failure(makeWallet({ env: ENV, deps }));
    assert.match(String(error?.message), pattern);
    assert.match(error.message, UNUSABLE);
    assert.doesNotMatch(error.message, /No wallet was made|Nothing was done/);
    assert.ok(error.message.includes('(' + key.publicKey().slice(0, 4) + '…' + key.publicKey().slice(-4) + ')'));
    assert.ok(!error.message.includes(sentEnvelope(requests)));
    assert.ok(!error.message.includes(key.publicKey()));
    assert.ok(!error.message.includes(key.secret()));
    assert.doesNotMatch(error.message, /\bS[A-Z2-7]{55}\b/);
    assert.equal(made.keys, 1);
    assert.deepEqual(followed, []);
    assert.deepEqual(creating(requests), ['GET /friendbot', 'POST /transactions']);
    assert.equal(requests.at(-1).method, 'POST'); // nothing is read, and nothing printed, after a failed submission
  }
});
