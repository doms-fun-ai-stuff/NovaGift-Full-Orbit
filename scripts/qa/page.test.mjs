// The page run of the host funding scenario (fixture.mjs, network.mjs, page.mjs): its own interlock; which of the two
// transactions a page may send some bytes are; and the gate a page's request to Horizon passes in this harness
// (browserSubmission, browserRead), on a sealed simulated ledger of its own. No browser is started here and nothing
// asks a network anything: scripts/qa/page-probe.mjs starts the browser, and the scenario itself is the page run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  guard,
  wallets,
  horizon,
  CIRCLE_TESTNET_USDC,
  LIVE_HOST_FUNDING_KEY,
  LIVE_HOST_FUNDING_WORD,
  HOST_FUNDING_PAGE_KEY,
  hostFundingPage,
  HOST_FUNDING_PAGE_REFUSAL_KEY,
  hostFundingPageRefusal,
  LIVE_HOST_FUNDING_PAGE_KEY,
  LIVE_HOST_FUNDING_PAGE_WORD,
  LIVE_HOST_FUNDING_PAGE_REFUSED,
  liveHostFundingPageAllowed,
  refuseLiveHostFundingPage,
  webPortOf,
} from './fixture.mjs';
import { network } from './network.mjs';
import { amountShown, BROWSER_RESOLVER_RULE, browserLaunchOptions, browserSandboxOn, MOST_PAGE_READS, MOST_WALLET_ASKS, pageTransactionKind, plantOrganizerKey, REDIRECT_STATUSES, refuseWebSocket, signedBytesDigest, soleTransactionOf, upstreamProblem, walletAsk, walletDoor } from './page.mjs';
import { findings, hostOf, onThisMachine, programOf, readPs, readSs } from './sockets.mjs';
import { horizonReader } from '../../server/src/lib/deposit-history.ts';
import { buildConversion } from '../../server/src/lib/studio-conversion-ledger.ts';

const NOWHERE = 'https://offline.invalid';
process.env.NETWORK_PASSPHRASE = Networks.TESTNET;
process.env.HORIZON_URL = NOWHERE;
process.env.USDC_ISSUER = CIRCLE_TESTNET_USDC;

const keys = wallets();
const announced = [];
const CEILING = 140000000n;
const net = network(false, keys, { sealed: true, simIssuer: CIRCLE_TESTNET_USDC, hostFundingRun: true, conversionCeiling: CEILING, beforeForward: (entry) => announced.push(entry) });
const owner = keys.owner.publicKey();
const pool = keys.pool.publicKey();
const DUE = 60000000n; // 6 XLM
const MAX = 132660000n; // 13.2 USDC at the book's 2.2, plus 0.5 per cent, rounded up
const hashOf = (tx) => tx.hash().toString('hex');

test.after(() => {
  process.env.HORIZON_URL = NOWHERE;
});

/** The conversion as the server builds it, on the account as the ledger shows it now, signed by the organizer. */
async function conversion(max = MAX) {
  const account = await horizonReader.account(owner);
  const tx = buildConversion(
    { ownerWallet: owner, issuer: CIRCLE_TESTNET_USDC, destAtomic: DUE, sendMaxAtomic: max, networkFeeAtomic: 100n, network: Networks.TESTNET, sequence: BigInt(account.sequence) + 1n, validUntil: new Date((Math.floor(net.now() / 1000) + 60) * 1000) },
    pool,
  );
  tx.sign(keys.owner);
  return tx;
}
const intentOf = (max = MAX) => [owner, owner, '6', 'pathPaymentStrictReceive', null, null, max.toString()];

test('the page run is chosen by its own setting; on Testnet it needs a second key and word beside the first, and the argument check refuses it without them', () => {
  assert.equal(hostFundingPage({}), false);
  assert.equal(hostFundingPage({ [HOST_FUNDING_PAGE_KEY]: '1' }), true);
  for (const other of ['true', 'yes', '01', ' 1', '']) assert.equal(hostFundingPage({ [HOST_FUNDING_PAGE_KEY]: other }), false, JSON.stringify(other));
  // The refusal rehearsal is chosen by its own setting, exactly 'ceiling'.
  assert.equal(hostFundingPageRefusal({}), false);
  assert.equal(hostFundingPageRefusal({ [HOST_FUNDING_PAGE_REFUSAL_KEY]: 'ceiling' }), true);
  for (const other of ['1', 'true', 'Ceiling', '']) assert.equal(hostFundingPageRefusal({ [HOST_FUNDING_PAGE_REFUSAL_KEY]: other }), false, JSON.stringify(other));
  const first = { [LIVE_HOST_FUNDING_KEY]: LIVE_HOST_FUNDING_WORD };
  const second = { [LIVE_HOST_FUNDING_PAGE_KEY]: LIVE_HOST_FUNDING_PAGE_WORD };
  assert.equal(liveHostFundingPageAllowed({ ...first, ...second }), true);
  assert.equal(liveHostFundingPageAllowed(first), false); // the key of the harness run of 28 December starts no page run
  assert.equal(liveHostFundingPageAllowed(second), false); // and the second alone starts nothing
  assert.equal(liveHostFundingPageAllowed({ ...first, [LIVE_HOST_FUNDING_PAGE_KEY]: LIVE_HOST_FUNDING_WORD }), false); // each key has its own word
  assert.equal(liveHostFundingPageAllowed({}), false);
  const chosen = { [HOST_FUNDING_PAGE_KEY]: '1' };
  const live = ['--testnet', '--only', 'hostusdc'];
  assert.throws(() => refuseLiveHostFundingPage(live, { ...chosen, ...first }), { message: LIVE_HOST_FUNDING_PAGE_REFUSED });
  assert.throws(() => refuseLiveHostFundingPage(['--only', 'hostusdc', '--testnet'], { ...chosen, ...second }), { message: LIVE_HOST_FUNDING_PAGE_REFUSED });
  assert.doesNotThrow(() => refuseLiveHostFundingPage(live, { ...chosen, ...first, ...second }));
  assert.doesNotThrow(() => refuseLiveHostFundingPage(['--only', 'hostusdc'], chosen)); // on the simulated ledger the setting is all it needs
  assert.doesNotThrow(() => refuseLiveHostFundingPage(live, first)); // not chosen: this check has nothing to say
  // And the harness's argument check says the same before anything exists.
  assert.throws(() => guard(live, { ...chosen, ...first }), { message: LIVE_HOST_FUNDING_PAGE_REFUSED });
});

test("the page's own address: 5173 unless a loopback port from 1000 to 65535 is named", () => {
  assert.equal(webPortOf({}), 5173);
  assert.equal(webPortOf({ NOVAGIFT_QA_WEB_PORT: '' }), 5173);
  assert.equal(webPortOf({ NOVAGIFT_QA_WEB_PORT: '27173' }), 27173);
  assert.equal(webPortOf({ NOVAGIFT_QA_WEB_PORT: '65535' }), 65535);
  for (const bad of ['80', '999', '65536', '70000', '0123', '5173 ', 'abc', '-5173', '51.73', '127.0.0.1:5173']) assert.throws(() => webPortOf({ NOVAGIFT_QA_WEB_PORT: bad }), /not a port number/, bad);
});

test('which of the two transactions a page may send some bytes are', () => {
  const build = (operations, sign = true) => {
    const builder = new TransactionBuilder(new Account(owner, '7'), { fee: '100', networkPassphrase: Networks.TESTNET }).setTimeout(60);
    for (const operation of [operations].flat()) builder.addOperation(operation);
    const tx = builder.build();
    if (sign) tx.sign(keys.owner);
    return tx.toXDR();
  };
  const usdc = new Asset('USDC', CIRCLE_TESTNET_USDC);
  const swap = Operation.pathPaymentStrictReceive({ sendAsset: usdc, sendMax: '13.266', destination: owner, destAsset: Asset.native(), destAmount: '6', path: [] });
  const pay = Operation.payment({ destination: pool, asset: Asset.native(), amount: '6' });
  assert.equal(pageTransactionKind(build(swap)), 'conversion');
  assert.equal(pageTransactionKind(build(pay)), 'deposit');
  assert.equal(pageTransactionKind(build(Operation.changeTrust({ asset: usdc }))), null);
  assert.equal(pageTransactionKind(build(Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '10', destination: owner, destAsset: usdc, destMin: '1', path: [] }))), null);
  assert.equal(pageTransactionKind(build([swap, pay])), null);
  for (const nothing of ['', 'AAAA', null, undefined]) assert.equal(pageTransactionKind(nothing), null);
});

test("a transaction the page hands to Horizon passes the gate of this harness's own submissions, must be the one the server reserved, and passes once", async () => {
  await net.setup();
  await net.ownTrustline(keys.owner);
  await net.exchange('page-test-buys-usdc', [owner, owner, '10', 'pathPaymentStrictSend', null, '217800000'], async () => {
    const tx = new TransactionBuilder(await net.server.loadAccount(owner), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.pathPaymentStrictSend({ sendAsset: Asset.native(), sendAmount: '10', destination: owner, destAsset: new Asset('USDC', CIRCLE_TESTNET_USDC), destMin: '21.78', path: [] }))
      .setTimeout(120)
      .build();
    tx.sign(keys.owner);
    return (await net.server.submitTransaction(tx)).hash;
  });

  // Announced, reserved, handed over by "the page": checked, counted, written down, applied; the answer is Horizon's.
  const tx = await conversion();
  const forwarded = net.forwarded();
  const done = await net.exchange('page-test-conversion', intentOf(), async () => {
    const { hash, answer } = net.browserSubmission(tx.toXDR(), { reservedHash: hashOf(tx) });
    assert.equal(hash, hashOf(tx));
    assert.equal(answer.status, 200);
    assert.doesNotThrow(() => JSON.stringify(answer.body)); // it goes to the page as text
    return hash;
  });
  assert.equal(done.usdcSpentAtomic, 132000000n);
  assert.equal(net.forwarded(), forwarded + 1);
  // Written down before it left: count, kind, hash, source, destination, WHO CARRIES IT (the harness, for the page) and the digest of the page's signed bytes.
  assert.deepEqual(announced.at(-1), { n: forwarded + 1, kind: 'pathPaymentStrictReceive', hash: hashOf(tx), source: owner, to: owner, carrier: 'this harness, for the page', envelopeSha256: signedBytesDigest(tx.toEnvelope().toXDR('base64')) });
  assert.deepEqual(net.submissions.at(-1), { hash: hashOf(tx), to: owner, fault: null });

  // THE SAME BYTES A SECOND TIME: the permission was consumed before the first left. Nothing is counted or applied.
  const usdcAfter = await net.usdcBalance(owner);
  assert.throws(() => net.browserSubmission(tx.toXDR(), { reservedHash: hashOf(tx) }), /unexpected transaction/);
  assert.equal(net.forwarded(), forwarded + 1);
  assert.equal(await net.usdcBalance(owner), usdcAfter);

  // From here the guard has refused something (the run it belongs to would fail): each further refusal on its own.
  const refuse = async (label, intent, bytes, reservedHash, why) => {
    await assert.rejects(net.exchange(label, intent, async () => net.browserSubmission(bytes, { reservedHash }).hash), why);
    net.abandonAnnounced();
    assert.equal(net.forwarded(), forwarded + 1, label + ': nothing was counted');
    assert.equal(await net.usdcBalance(owner), usdcAfter, label + ': nothing was applied');
  };
  const second = await conversion();
  // Announced and right in itself, but NOT the transaction the server reserved (another hash was written into the record).
  await refuse('page-test-other-hash', intentOf(), second.toXDR(), hashOf(tx), /the page submits the transaction the server reserved, and no other/);
  // No reserved hash at all.
  await refuse('page-test-no-hash', intentOf(), second.toXDR(), undefined, /did not match the regular expression/);
  // Announced with another maximum than the transaction's.
  await refuse('page-test-wrong-maximum', intentOf(MAX - 1n), second.toXDR(), hashOf(second), /unexpected transaction/);
  // Above the run's ceiling, announced and matching: the guard's own ceiling refuses it.
  const above = await conversion(CEILING + 1n);
  await refuse('page-test-above-the-ceiling', intentOf(CEILING + 1n), above.toXDR(), hashOf(above), /above the ceiling of this run/);
  // Signed by another key than its source's.
  const account = await horizonReader.account(owner);
  const forged = buildConversion(
    { ownerWallet: owner, issuer: CIRCLE_TESTNET_USDC, destAtomic: DUE, sendMaxAtomic: MAX, networkFeeAtomic: 100n, network: Networks.TESTNET, sequence: BigInt(account.sequence) + 1n, validUntil: new Date((Math.floor(net.now() / 1000) + 60) * 1000) },
    pool,
  );
  forged.sign(Keypair.random());
  await refuse('page-test-forged', intentOf(), forged.toXDR(), hashOf(forged), /The expression evaluated to a falsy value|false == true|verify/); // Node's words, by its version
  // Something that is no transaction, and a transaction nobody announced.
  assert.throws(() => net.browserSubmission('AAAA', { reservedHash: hashOf(tx) }));
  const unannounced = new TransactionBuilder(await net.server.loadAccount(owner), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: pool, asset: Asset.native(), amount: '6' }))
    .addMemo(Memo.text('NG-ABCDEFGH23'))
    .setTimeout(60)
    .build();
  unannounced.sign(keys.owner);
  assert.throws(() => net.browserSubmission(unannounced.toXDR(), { reservedHash: hashOf(unannounced) }), /unexpected transaction/);
  assert.equal(net.forwarded(), forwarded + 1);
});

test("a read the page makes of Horizon: one of the application's expected reads, never a price question, never another address", async () => {
  const refusedBefore = net.outbound().refused.length;
  const readsBefore = net.pageReads().length;
  const account = await net.browserRead(horizon + '/accounts/' + owner);
  assert.equal(account.status, 200);
  assert.equal(JSON.parse(account.body).account_id, owner);
  assert.match(String(account.headers['latest-ledger']), /^\d+$/);
  const root = await net.browserRead(horizon + '/');
  assert.equal(JSON.parse(root.body).network_passphrase, Networks.TESTNET);
  assert.deepEqual(net.pageReads().slice(readsBefore), ['account', 'root']);
  const price = horizon + '/paths/strict-receive?source_assets=USDC%3A' + CIRCLE_TESTNET_USDC + '&destination_amount=6.0000000&destination_asset_type=native';
  await assert.rejects(net.browserRead(price), /Unexpected request/);
  await assert.rejects(net.browserRead(horizon + '/paths/strict-send?source_asset_type=native&source_amount=10&destination_assets=USDC%3A' + CIRCLE_TESTNET_USDC), /Unexpected request/);
  await assert.rejects(net.browserRead(horizon + '/accounts/' + owner + '/payments'), /Unexpected request/);
  await assert.rejects(net.browserRead(horizon + '/accounts/' + Keypair.random().publicKey()), /Unexpected request/);
  await assert.rejects(net.browserRead('https://horizon.stellar.org/accounts/' + owner), /Unexpected request/);
  await assert.rejects(net.browserRead(NOWHERE + '/'), /Unexpected request/);
  assert.equal(net.outbound().refused.length - refusedBefore, 6); // each refusal is noted, like any refused request
  assert.deepEqual(net.pageReads().slice(readsBefore), ['account', 'root']);
});

test("the browser's own sandbox is on unless the run is inside a box, and never left to the test runner's default", () => {
  assert.equal(browserSandboxOn({}), true);
  assert.equal(browserSandboxOn({ NOVAGIFT_QA_CHROMIUM_NO_SANDBOX: '1' }), false);
  for (const other of ['0', 'true', 'yes', '', ' 1']) assert.equal(browserSandboxOn({ NOVAGIFT_QA_CHROMIUM_NO_SANDBOX: other }), true, JSON.stringify(other));
  assert.deepEqual([...REDIRECT_STATUSES], [301, 302, 303, 307, 308]); // 304 is no redirect and is not among them
});

test("the outer look: which of the run's programs listens beyond this machine or is connected off it, read from the system's own lists", () => {
  const ps = ['    1     0 systemd', '  500     1 node', '  510   500 node', '  511   510 esbuild', '  520   500 headless_shell', '  521   520 headless_shell', '  530   500 setsid', '  900     1 sshd'].join('\n');
  const programs = readPs(ps);
  const pids = { harness: 500, developmentServer: 510 };
  assert.equal(programOf(500, programs, pids), 'this harness');
  assert.equal(programOf(510, programs, pids), 'the development server');
  assert.equal(programOf(511, programs, pids), 'the development server'); // its child
  assert.equal(programOf(520, programs, pids), 'the browser');
  assert.equal(programOf(521, programs, pids), 'the browser'); // a process the browser started
  assert.equal(programOf(530, programs, pids), 'another child of this harness (setsid)');
  assert.equal(programOf(900, programs, pids), null); // nothing of this run
  assert.equal(programOf(77777, programs, pids), null);

  assert.deepEqual(hostOf('127.0.0.1:27173'), { host: '127.0.0.1', port: '27173' });
  assert.deepEqual(hostOf('[::1]:27173'), { host: '::1', port: '27173' });
  assert.deepEqual(hostOf('*:27173'), { host: '*', port: '27173' });
  assert.deepEqual(hostOf('0.0.0.0:*'), { host: '0.0.0.0', port: '*' });
  assert.deepEqual(hostOf('10.0.0.2%eth0:443'), { host: '10.0.0.2', port: '443' });
  for (const here of ['127.0.0.1', '127.9.9.9', '::1', '::ffff:127.0.0.1']) assert.equal(onThisMachine(here), true, here);
  for (const there of ['10.0.0.2', '172.17.0.1', '18.66.1.1', '0.0.0.0', '*', '::', '2600:1f18::1', '']) assert.equal(onThisMachine(there), false, there);

  const quiet = [
    'tcp   LISTEN 0      511        127.0.0.1:27173      0.0.0.0:*    users:(("node",pid=510,fd=23))',
    'tcp   LISTEN 0      511        127.0.0.1:40001      0.0.0.0:*    users:(("node",pid=500,fd=31))',
    'tcp   ESTAB  0      0          127.0.0.1:27173    127.0.0.1:51000 users:(("node",pid=510,fd=30))',
    'tcp   ESTAB  0      0          127.0.0.1:51000    127.0.0.1:27173 users:(("headless_shell",pid=521,fd=40))',
    'tcp   ESTAB  0      0              [::1]:51002        [::1]:40001 users:(("node",pid=510,fd=33))',
    'tcp   LISTEN 0      128          0.0.0.0:22         0.0.0.0:*    users:(("sshd",pid=900,fd=3))',
    'tcp   ESTAB  0      0           10.0.0.5:22       203.0.113.9:50000 users:(("sshd",pid=900,fd=4))',
  ].join('\n');
  assert.equal(readSs(quiet).length, 7);
  assert.deepEqual(findings(quiet, ps, pids), { found: [], own: 5, unattributed: 0 }); // five sockets are the run's; what is another program's is not its business

  const loud = [
    quiet,
    'tcp   ESTAB  0      0           10.0.0.5:52000   18.66.1.1:443   users:(("headless_shell",pid=521,fd=41))',
    'tcp   ESTAB  0      0           10.0.0.5:52001   18.66.1.2:443   users:(("node",pid=500,fd=35))',
    'tcp   ESTAB  0      0           10.0.0.5:52002   104.16.1.1:443  users:(("node",pid=511,fd=9))',
    'tcp   LISTEN 0      511                *:27174            *:*    users:(("node",pid=510,fd=24))',
    'udp   UNCONN 0      0            0.0.0.0:5353       0.0.0.0:*    users:(("headless_shell",pid=520,fd=50))',
    'something ss printed that this cannot read users:(("node",pid=500,fd=1))',
    'tcp   ESTAB  0      0           10.0.0.5:52009   18.66.1.9:443', // no program is named for it: it can be given to none, and is counted
  ].join('\n');
  assert.equal(findings(loud, ps, pids).unattributed, 1);
  assert.deepEqual(findings(loud, ps, pids).found, [
    { program: 'the browser', kind: 'connected off this machine', what: 'tcp 18.66.1.1:443' },
    { program: 'this harness', kind: 'connected off this machine', what: 'tcp 18.66.1.2:443' },
    { program: 'the development server', kind: 'connected off this machine', what: 'tcp 104.16.1.1:443' },
    { program: 'the development server', kind: 'listens beyond this machine', what: 'tcp *:27174' },
    { program: 'the browser', kind: 'listens beyond this machine', what: 'udp 0.0.0.0:5353' },
    { program: 'this harness', kind: 'unread', what: 'something ss printed that this cannot read users:(("node",pid=500,fd=1))' },
  ]);
});

test("the browser's start: nothing left to the test runner's defaults, no name it can look up, and no address but this machine's", () => {
  const options = browserLaunchOptions({ baseURL: 'http://127.0.0.1:27173', home: '/tmp/x/home', tmp: '/tmp/x/tmp', env: {} });
  assert.deepEqual([options.chromiumSandbox, options.handleSIGINT, options.handleSIGTERM, options.handleSIGHUP, options.serviceWorkers, options.acceptDownloads], [true, false, false, false, 'block', false]);
  assert.equal(browserLaunchOptions({ baseURL: 'http://127.0.0.1:27173', home: '/h', tmp: '/t', env: { NOVAGIFT_QA_CHROMIUM_NO_SANDBOX: '1' } }).chromiumSandbox, false);
  assert.deepEqual(options.args, [BROWSER_RESOLVER_RULE]);
  assert.equal(BROWSER_RESOLVER_RULE, '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'); // Horizon's name is NOT excepted: the browser reaches no network
  assert.deepEqual(Object.keys(options.env).sort(), ['HOME', 'PATH', 'TMPDIR']); // nothing of this process's environment
  assert.deepEqual([MOST_WALLET_ASKS, MOST_PAGE_READS], [6, 12]);
});

test("a page's post to Horizon: one form field, tx, holding one envelope, and nothing else", () => {
  const form = 'application/x-www-form-urlencoded';
  assert.equal(soleTransactionOf('tx=AAAA%2Bbb%2F0%3D', form), 'AAAA+bb/0=');
  assert.equal(soleTransactionOf('tx=AAAA', form + '; charset=UTF-8'), 'AAAA');
  for (const [body, type] of [
    ['tx=AAAA&tx=BBBB', form], // a second tx
    ['tx=AAAA&memo=x', form], // a second field
    ['other=1&tx=AAAA', form],
    ['TX=AAAA', form], // another name
    ['tx=', form],
    ['', form],
    [null, form],
    ['tx=AAAA+BBBB', form], // an unencoded plus is a space: not an envelope
    ['tx=AA%0ABB', form],
    ['tx=AAAA', 'application/json'],
    ['tx=AAAA', 'text/plain'],
    ['tx=AAAA', undefined],
    ['{"tx":"AAAA"}', form],
  ])
    assert.throws(() => soleTransactionOf(body, type), assert.AssertionError, JSON.stringify([body, type]));
});

test('an amount as the page shows it is read whole and exactly, or not at all', () => {
  assert.deepEqual(amountShown('6 XLM'), { atomic: '60000000', code: 'XLM' });
  assert.deepEqual(amountShown(' 6 XLM '), { atomic: '60000000', code: 'XLM' });
  assert.deepEqual(amountShown('9.6678222 USDC'), { atomic: '96678222', code: 'USDC' });
  assert.deepEqual(amountShown('13.2660000 USDC'), { atomic: '132660000', code: 'USDC' });
  assert.deepEqual(amountShown('0.00001 XLM'), { atomic: '100', code: 'XLM' });
  for (const not of ['6', 'XLM', '6XLM', '6  XLM', 'about 6 XLM', '6 XLM due', '16 XLM\n6 XLM', '6.00000001 XLM', '06 XLM', '6,0 XLM', '-6 XLM', '6 xlm', '6 EURC', '', null, undefined, '—']) assert.equal(amountShown(not), null, JSON.stringify(not));
  // What a match "somewhere in the text" would have let through, and this does not:
  assert.notDeepEqual(amountShown('16 XLM'), { atomic: '60000000', code: 'XLM' });
  assert.notDeepEqual(amountShown('6.5 XLM'), { atomic: '60000000', code: 'XLM' });
});

test("the organizer's key is put into a top document of the application's exact origin, and into nothing else", () => {
  const key = 'S' + 'A'.repeat(55);
  const origin = 'http://127.0.0.1:27173';
  const kept = (g) => {
    const stored = [];
    const before = { window: globalThis.window };
    const top = {};
    const self = g.framed ? {} : top;
    Object.assign(self, { top, self, location: { origin: g.origin }, localStorage: g.noStorage ? { setItem() { throw Error('no storage'); } } : { setItem: (name, value) => stored.push([name, value]) } });
    globalThis.window = self;
    try {
      plantOrganizerKey({ key, origin });
    } finally {
      globalThis.window = before.window;
    }
    return stored;
  };
  assert.deepEqual(kept({ origin }), [['novagift_dev_wallet_secret', key]]);
  assert.deepEqual(kept({ origin, framed: true }), []); // a frame, even of the same origin
  for (const other of ['http://127.0.0.1:27174', 'http://localhost:27173', 'https://127.0.0.1:27173', 'https://horizon-testnet.stellar.org', 'null', 'chrome-error://chromewebdata']) assert.deepEqual(kept({ origin: other }), [], other);
  assert.deepEqual(kept({ origin, noStorage: true }), []); // and a document without storage is passed over quietly
});

test("at the application's door: a page may ask what the organizer's wallet holds, and about no other wallet, however the path is written", () => {
  const owner = 'G' + 'A'.repeat(55);
  const other = 'G' + 'B'.repeat(55);
  assert.equal(walletAsk('GET', '/api/wallet/balances/' + owner, owner), 'the-organizer');
  assert.equal(walletAsk('GET', '/api/wallet/balances/' + owner + '?x=1', owner), 'the-organizer');
  // ONE WRITING is let in. Every other that Express would route the same is refused, for the organizer's own account too.
  for (const [method, url] of [
    ['GET', '/api/wallet/balances/' + owner + '/'],
    ['GET', '/API/Wallet/Balances/' + owner],
    ['GET', '/api/wallet/balances/' + owner.toLowerCase()],
    ['GET', '/api//wallet/balances/' + owner],
    ['GET', '/api/%77allet/balances/' + owner],
    ['GET', '/api/wallet/balances/' + other],
    ['GET', '/api/wallet/balances/' + other + '/'], // the trailing slash that escaped the first form of this check
    ['GET', '/API/WALLET/BALANCES/' + other],
    ['GET', '/api/%77allet/balances/' + other],
    ['GET', '/api//wallet//balances/' + other],
    ['GET', '/api/wallet/balances/' + owner + '/more'],
    ['GET', '/api/wallet/balances'],
    ['GET', '/api/wallet'],
    ['GET', '/api/wallet/anything-else'],
    ['POST', '/api/wallet/balances/' + owner],
    ['DELETE', '/api/wallet/balances/' + owner],
    ['GET', '/api/wallet/balances/%E0%A4%A'], // cannot be decoded
    ['GET', '/x/../api/wallet/balances/' + other],
  ])
    assert.equal(walletAsk(method, url, owner), 'refused', method + ' ' + url);
  for (const url of ['/api/qr/projects/abc', '/auth/session', '/', '/api/walletx', '/studio/projects/abc']) assert.equal(walletAsk('GET', url, owner), 'not-wallet', url);
});

test("the door counts: six asks for the organizer's wallet are let in, the seventh is refused; so is one after a halt; nothing else is counted", () => {
  const owner = 'G' + 'A'.repeat(55);
  const other = 'G' + 'B'.repeat(55);
  const door = walletDoor(owner);
  assert.equal(door.decide('GET', '/api/qr/projects/abc', false), null);
  assert.equal(door.asked(), 0);
  for (let i = 1; i <= MOST_WALLET_ASKS; i++) {
    assert.equal(door.decide('GET', '/api/wallet/balances/' + owner, false), true);
    assert.equal(door.asked(), i);
  }
  assert.match(door.decide('GET', '/api/wallet/balances/' + owner, false), /more often than this run allows \(6\)/);
  assert.match(door.decide('GET', '/api/wallet/balances/' + other, false), /not the organizer's/);
  assert.match(door.decide('GET', '/api/wallet/balances/' + other + '/', false), /not the organizer's/);
  assert.equal(door.asked(), 6); // a refusal is not counted as an ask
  const halted = walletDoor(owner);
  assert.match(halted.decide('GET', '/api/wallet/balances/' + owner, true), /after a halt/);
  assert.equal(halted.asked(), 0);
  assert.equal(walletDoor(owner, 1).decide('GET', '/api/wallet/balances/' + owner), true);
});

test('the browser may be connected to its own page only: another port of this machine is a finding of the outer look', () => {
  const ps = ['  500     1 node', '  510   500 node', '  520   500 headless_shell'].join('\n');
  const pids = { harness: 500, developmentServer: 510, pagePort: '27173' };
  const own = 'tcp   ESTAB  0      0          127.0.0.1:51000    127.0.0.1:27173 users:(("headless_shell",pid=520,fd=40))';
  assert.deepEqual(findings(own, ps, pids).found, []);
  const elsewhere = 'tcp   ESTAB  0      0          127.0.0.1:51001    127.0.0.1:5432 users:(("headless_shell",pid=520,fd=41))';
  assert.deepEqual(findings(elsewhere, ps, pids).found, [{ program: 'the browser', kind: 'connected on this machine where it may not be', what: 'tcp 127.0.0.1:5432' }]);
  // In the page run the browser may hold NO connection on this machine either (pagePort null): its own page's port is a finding too.
  assert.deepEqual(findings(own, ps, { ...pids, pagePort: null }).found, [{ program: 'the browser', kind: 'connected on this machine where it may not be', what: 'tcp 127.0.0.1:27173' }]);
  // And where no port is said at all, nothing on this machine is judged.
  assert.deepEqual(findings(elsewhere, ps, { harness: 500, developmentServer: 510 }).found, []);
  // The harness and the development server talk to each other and to the database on this machine: not a finding.
  const harness = 'tcp   ESTAB  0      0          127.0.0.1:51002    127.0.0.1:40001 users:(("node",pid=510,fd=33))';
  assert.deepEqual(findings(harness, ps, pids).found, []);
  assert.match(signedBytesDigest('AAAA'), /^[0-9a-f]{64}$/);
  assert.equal(upstreamProblem({ status: 200, body: { hash: 'x' } }, 'x'), null);
});

test('a WebSocket the page opens is never connected: its own origin is closed and counted, any other address is closed and noted', () => {
  const origin = 'http://127.0.0.1:27173';
  const tried = (url) => {
    const did = [];
    const problems = [];
    const ws = { url: () => url, close: (how) => did.push(['close', how.code]), connectToServer: () => did.push(['connect']) };
    return [refuseWebSocket(ws, origin, problems), did, problems];
  };
  assert.deepEqual(tried('ws://127.0.0.1:27173/?token=abc'), ['own', [['close', 1001]], []]);
  for (const url of ['ws://127.0.0.1:27174/', 'ws://127.0.0.1:5432/', 'ws://localhost:27173/', 'wss://127.0.0.1:27173/', 'wss://horizon-testnet.stellar.org/x', 'not an address']) {
    const [where, did, problems] = tried(url);
    assert.deepEqual([where, did, problems.length], ['elsewhere', [['close', 1008]], 1], url);
    assert.match(problems[0], /^a WebSocket to another address than the page's own was refused: /);
  }
});
