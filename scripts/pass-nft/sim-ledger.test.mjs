import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { KEEPSAKE_LEDGER_KIND } from '../rig/lib/config.mjs';
import { collectionOf, encodeSimTx, ensureCollection, isBaseUri, startProblem, startSimLedger } from './sim-ledger.mjs';

const address = () => Keypair.random().publicKey();
const NOW = 1_800_000_000; // unix seconds; the real time stands still, only /__sim/clock moves the ledger
const COLLECTION = 'after-hours-pilot';
const ISSUER = address();
const MAYA = address();
const NOOR = address();
const details = { issuer: ISSUER, baseUri: 'https://novapass.invalid/after-hours/', name: 'After Hours', symbol: 'AFTR' };

const dir = mkdtempSync(join(tmpdir(), 'ng-pass-nft-sim-'));
let files = 0;
let sim;
let stateFile;

test.beforeEach(async () => {
  stateFile = join(dir, 'ledger-' + (files += 1) + '.json');
  sim = await startSimLedger({ stateFile, clock: () => NOW * 1000, autoClose: false, controls: true });
  await post('/__sim/collections', { collection: COLLECTION, ...details });
});

test.afterEach(async () => {
  await sim?.close();
});

test.after(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function read(response) {
  const body = await response.json();
  assert.equal(body.simulated, true, 'every answer says it is simulated');
  assert.equal(typeof body.latestLedger, 'number');
  assert.equal(typeof body.latestLedgerCloseTime, 'number');
  return { status: response.status, body };
}
const get = async (path) => read(await fetch(sim.url + path));
const request = (path, body) =>
  fetch(sim.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const post = async (path, body = {}) => read(await request(path, body));

const mint = (over = {}) =>
  encodeSimTx({
    collection: COLLECTION,
    source: ISSUER,
    to: MAYA,
    tokenNumber: 1,
    minTime: NOW - 10, // room for the tests that let maxTime pass
    maxTime: NOW + 90,
    nonce: randomBytes(16).toString('hex'),
    ...over,
  });
const submit = async (tx) => (await post('/tx', { xdr: tx.xdr })).body;
const lookup = async (tx) => (await get('/tx/' + tx.hash)).body;
const tokenOf = async (number) => (await get('/collections/' + COLLECTION + '/tokens/' + number)).body;
const advance = async (advanceSeconds) => (await post('/__sim/clock', { advanceSeconds })).body;
const fault = (next, count, details = {}) => post('/__sim/faults', { next, count, ...details });
const state = async () => (await get('/__sim/state')).body;
const stalledCalls = async () => (await state()).faults.stalled;

/** Waits, for 5 seconds at most unless told otherwise, until this is true. */
async function until(what, holds, ms = 5_000) {
  const deadline = Date.now() + ms;
  while (!(await holds())) {
    assert.ok(Date.now() < deadline, 'waited in vain until ' + what);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Sends a mint, closes a ledger and returns what the ledger says about it. */
async function settle(tx) {
  assert.equal((await submit(tx)).status, 'PENDING');
  await advance(1);
  return lookup(tx);
}

// ---------------------------------------------------------------- reading

test('listens on loopback only and reports its health', async () => {
  assert.match(sim.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const { status, body } = await get('/health');
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.kind, KEEPSAKE_LEDGER_KIND);
});

test('a collection reads back as deployed, and an unknown one is a positive "does not exist"', async () => {
  const known = await get('/collections/' + COLLECTION);
  assert.equal(known.status, 200);
  const { exists, issuer, baseUri, name, symbol } = known.body;
  assert.deepEqual({ exists, issuer, baseUri, name, symbol }, { exists: true, ...details });

  // "constructor" is a valid name, and every JavaScript object has a property called that.
  for (const unknown of ['nobody-here', 'constructor']) {
    const answer = await get('/collections/' + unknown);
    assert.equal(answer.status, 200);
    assert.equal(answer.body.exists, false);
    assert.equal((await get('/collections/' + unknown + '/tokens/1')).status, 404);
  }
});

test('a number that was never issued has no owner and no address', async () => {
  const { issued, owner, uri } = await tokenOf(7);
  assert.deepEqual({ issued, owner, uri }, { issued: false, owner: null, uri: null });
  for (const bad of ['4294967296', '-1', '01', 'x']) {
    assert.equal((await get('/collections/' + COLLECTION + '/tokens/' + bad)).status, 400);
  }
});

test('unknown routes and malformed bodies are refused', async () => {
  assert.equal((await get('/nothing')).status, 404);
  assert.equal((await post('/__sim/nothing')).status, 404);
  assert.equal((await get('/tx/not-a-hash')).status, 400);
  const broken = await read(await fetch(sim.url + '/tx', { method: 'POST', body: '{' }));
  assert.equal(broken.status, 400);
});

// ---------------------------------------------------------------- deploying

test('deployment follows the rules of the contract constructor', async () => {
  const longest = 'https://a.invalid/' + 'x'.repeat(200 - 'https://a.invalid/'.length - 1) + '/';
  assert.equal(longest.length, 200);
  const goodUris = [
    longest,
    'https://example.invalid/',
    'https://example.invalid:8443/after-hours/',
    'https://example.invalid:1/',
    'https://example.invalid:65535/',
    'https://example.invalid:00080/', // five digits that make 80: the contract reads the number too
    'https://example.invalid/a>b@c/', // the printable characters on either side of the refused "?"
  ];
  for (const good of goodUris) assert.equal(isBaseUri(good), true, good);
  // The addresses the contract's own tests refuse (contracts/novapass-keepsake/src/test.rs), and a few more.
  const badUris = [
    '',
    '/',
    'http://example.invalid/after-hours/',
    'https:///',
    'https:///a/',
    'https://?/',
    'https://a@b/',
    'https://.invalid/after-hours/',
    'https://example.invalid/after-hours',
    'https://example.invalid/after hours/',
    'https://a:b:c/',
    'https://:8443/after-hours/',
    'https://example.invalid:/after-hours/',
    'https://example.invalid:80a/after-hours/',
    'https://example.invalid:abc:9/',
    'https://example.invalid:0/after-hours/',
    'https://example.invalid:65536/after-hours/',
    'https://example.invalid:123456/after-hours/',
    'https://example.invalid/after-hours?n=/',
    'https://example.invalid/#/',
    'https://example.invalid/after-hours/\n',
    longest.slice(0, -1) + 'x/',
    undefined,
  ];
  for (const baseUri of badUris) {
    const { status, body } = await post('/__sim/collections', { collection: 'other', ...details, baseUri });
    assert.equal(status, 400, String(baseUri));
    assert.equal(body.error, 'invalid_base_uri');
  }
  for (const wrong of [{ name: '' }, { name: 'N'.repeat(41) }, { symbol: '' }, { symbol: 'ABCDEFGHIJK' }]) {
    assert.equal((await post('/__sim/collections', { collection: 'other', ...details, ...wrong })).body.error, 'invalid_details');
  }
  assert.equal((await post('/__sim/collections', { collection: 'other', ...details, issuer: 'GNOBODY' })).status, 400);
  assert.equal((await post('/__sim/collections', { collection: 'No Capitals', ...details })).status, 400);
  assert.equal((await get('/collections/other')).body.exists, false);
});

test('deploying the same collection again changes nothing, and other details are refused', async () => {
  const again = await post('/__sim/collections', { collection: COLLECTION, ...details });
  assert.equal(again.status, 200);
  assert.equal(again.body.created, false);
  assert.equal((await post('/__sim/collections', { collection: COLLECTION, ...details, issuer: NOOR })).status, 409);
  assert.equal((await get('/collections/' + COLLECTION)).body.issuer, ISSUER);
});

// ---------------------------------------------------------------- the collection that the settings name

const PILOT = { collection: 'named-by-settings', issuer: ISSUER, baseUri: details.baseUri };
const saved = () => JSON.parse(readFileSync(stateFile, 'utf8'));

test('a collection that the settings name is deployed when it is missing, and is saved like every other', async () => {
  assert.equal(ensureCollection(sim.ledger, PILOT), true);
  const { exists, issuer, baseUri, name, symbol } = (await get('/collections/' + PILOT.collection)).body;
  assert.deepEqual({ exists, issuer, baseUri, name, symbol }, { exists: true, ...details });
  // The collection next to it was deployed through the control.
  assert.deepEqual(saved().collections[PILOT.collection], saved().collections[COLLECTION]);
  assert.deepEqual(saved().tokens[PILOT.collection], {});

  await sim.close();
  sim = await startSimLedger({ stateFile, clock: () => NOW * 1000, autoClose: false, controls: true });
  assert.equal((await get('/collections/' + PILOT.collection)).body.exists, true);
});

test('one that is there with the same issuer and base URI is left as it is, its tokens and its title too', async () => {
  ensureCollection(sim.ledger, PILOT);
  await settle(mint({ collection: PILOT.collection }));
  await post('/__sim/collections', { collection: 'another-title', ...details, name: 'Another title', symbol: 'OTHER' });
  const before = saved();
  assert.equal(before.tokens[PILOT.collection]['1'].owner, MAYA);
  assert.equal(ensureCollection(sim.ledger, PILOT), false);
  assert.equal(ensureCollection(sim.ledger, { ...PILOT, collection: 'another-title' }), false);
  assert.deepEqual(saved(), before);
  assert.deepEqual((await state()).collections, before.collections);
});

test('one that is there with another issuer or base URI is refused by the names of the settings, and nothing changes', async () => {
  ensureCollection(sim.ledger, PILOT);
  const before = saved();
  const baseUri = 'https://novapass.invalid/elsewhere/';
  for (const [other, names] of [
    [{ issuer: NOOR }, 'PASS_NFT_ISSUER'],
    [{ baseUri }, 'PASS_NFT_BASE_URI'],
    [{ issuer: NOOR, baseUri }, 'PASS_NFT_ISSUER and PASS_NFT_BASE_URI'],
  ]) {
    const message = 'the saved ledger holds this collection with another ' + names;
    assert.throws(() => ensureCollection(sim.ledger, { ...PILOT, ...other }), { message });
  }
  assert.deepEqual(saved(), before);
  assert.deepEqual((await state()).collections, before.collections);
});

test('the settings are held to the rules of the contract constructor, as the control is', async () => {
  for (const [wrong, code] of [
    [{ collection: 'No Capitals' }, 'invalid_collection'],
    [{ issuer: 'GNOBODY' }, 'invalid_address'],
    [{ baseUri: 'http://novapass.invalid/after-hours/' }, 'invalid_base_uri'],
  ]) {
    assert.throws(() => ensureCollection(sim.ledger, { ...PILOT, ...wrong }), { code });
  }
  assert.deepEqual(Object.keys((await state()).collections), [COLLECTION]);
});

test('the settings name a collection only when all three of them are there', () => {
  const all = { PASS_NFT_COLLECTION: PILOT.collection, PASS_NFT_ISSUER: PILOT.issuer, PASS_NFT_BASE_URI: PILOT.baseUri };
  assert.deepEqual(collectionOf({ ...all, PASS_NFT_SIM_PORT: '24090' }), PILOT);
  assert.equal(collectionOf({}), null);
  for (const name of Object.keys(all)) {
    for (const missing of [undefined, '']) assert.equal(collectionOf({ ...all, [name]: missing }), null, name);
  }
});

test('a stand-in that is given a collection knows it from its first answer, and one that cannot have it opens no port', async () => {
  const { port, url } = sim;
  const options = { stateFile, clock: () => NOW * 1000, autoClose: false, controls: true };
  await sim.close();
  const contradicting = { ...PILOT, collection: COLLECTION, issuer: NOOR };
  await assert.rejects(startSimLedger({ ...options, port, pilot: contradicting }), /PASS_NFT_ISSUER/);
  await assert.rejects(fetch(url + '/health'));
  sim = await startSimLedger({ ...options, pilot: PILOT });
  assert.equal((await get('/collections/' + PILOT.collection)).body.exists, true);
  assert.equal((await get('/collections/' + COLLECTION)).body.issuer, ISSUER);
});

const PROGRAM = fileURLToPath(new URL('./sim-ledger.mjs', import.meta.url));

/** The end of a program with these settings that cannot start: its exit code and all that it said. */
function programThatEnds(settings) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [PROGRAM], {
    encoding: 'utf8',
    timeout: 60_000,
    env: {
      PATH: process.env.PATH,
      PASS_NFT_SIM_PORT: String(sim.port), // taken by this test's own stand-in: a program that went on would end as well
      PASS_NFT_SIM_FILE: stateFile,
      ...settings,
    },
  });
  return { status, stdout, stderr, lines: stderr.split('\n').filter((line) => line.startsWith('[pass-nft-sim]')) };
}

test('the program ends with one line and exit code 1 when its settings contradict the saved ledger', () => {
  const { status, stdout, lines } = programThatEnds({
    PASS_NFT_COLLECTION: COLLECTION,
    PASS_NFT_ISSUER: ISSUER,
    PASS_NFT_BASE_URI: 'https://novapass.invalid/elsewhere/',
    PASS_NFT_SIM_CONTROLS: '1', // without them or a token it would not get as far as its file
  });
  assert.deepEqual(lines, ['[pass-nft-sim] failed to start: the saved ledger holds this collection with another PASS_NFT_BASE_URI']);
  assert.deepEqual([status, stdout], [1, '']);
  assert.equal(saved().collections[COLLECTION].baseUri, details.baseUri);
});

// ---------------------------------------------------------------- the controls and the token

/** The three first keys of every saved file. */
const MARK = {
  simulated: true,
  kind: 'novapass-keepsake-stand-in-ledger',
  note: 'A simulation on this computer. Nothing in this file is on a blockchain, and nothing in it is evidence of a transaction.',
};
const HEADER = 'x-pass-nft-sim-token';
/** Sends a mint with these headers. */
const sendWith = async (tx, headers) =>
  read(await fetch(sim.url + '/tx', { method: 'POST', headers, body: JSON.stringify({ xdr: tx.xdr }) }));

test('without its controls a stand-in answers each of them, and its state, as it answers an unknown route, and nothing changes', async () => {
  await settle(mint());
  await sim.close();
  sim = await startSimLedger({ stateFile, clock: () => NOW * 1000, autoClose: false }); // not asked for: they are off
  const before = readFileSync(stateFile, 'utf8');
  const unknown = await post('/nothing');
  assert.deepEqual([unknown.status, unknown.body.error], [404, 'not_found']);
  const asked = {
    collections: { collection: 'other', ...details },
    faults: { next: 'offline' },
    clock: { advanceSeconds: 5 },
    forget: { beforeLedger: 2 },
    transfer: { collection: COLLECTION, tokenNumber: 1, to: NOOR },
    issue: { collection: COLLECTION, tokenNumber: 2, to: NOOR },
    reset: {},
  };
  for (const [name, body] of Object.entries(asked)) assert.deepEqual(await post('/__sim/' + name, body), unknown, name);
  assert.deepEqual(await get('/__sim/state'), unknown);

  assert.equal(readFileSync(stateFile, 'utf8'), before);
  assert.equal((await tokenOf(1)).owner, MAYA);
  assert.equal((await tokenOf(2)).issued, false);
  assert.equal((await submit(mint({ tokenNumber: 3 }))).status, 'PENDING'); // the app's own calls are as ever
});

test('a stand-in with a token takes a transaction only with that token, and records nothing of any other', async () => {
  await sim.close();
  const tokenText = randomBytes(32).toString('hex');
  sim = await startSimLedger({ stateFile, clock: () => NOW * 1000, autoClose: false, controls: true, token: tokenText });
  await fault('reject'); // for the next send that is taken: a refused one must not use it up
  const before = { state: await state(), file: readFileSync(stateFile, 'utf8') };
  const tx = mint();
  const refused = { error: 'not_allowed', message: 'This stand-in takes transactions only from its own app.' };
  for (const headers of [
    {},
    { [HEADER]: '' },
    { [HEADER]: tokenText.slice(1) },
    { [HEADER]: tokenText + '0' },
    { [HEADER]: tokenText.slice(0, -1) + (tokenText.endsWith('0') ? '1' : '0') }, // the right length, and wrong at its end
    { authorization: tokenText },
  ]) {
    const { status, body } = await sendWith(tx, headers);
    assert.equal(status, 403);
    assert.deepEqual({ error: body.error, message: body.message }, refused);
    assert.equal(JSON.stringify(body).includes(tokenText), false);
  }
  assert.deepEqual({ state: await state(), file: readFileSync(stateFile, 'utf8') }, before);

  // Reads need no token.
  assert.equal((await get('/health')).status, 200);
  assert.equal((await get('/collections/' + COLLECTION)).body.exists, true);
  assert.equal((await tokenOf(1)).issued, false);
  assert.equal((await lookup(tx)).status, 'NOT_FOUND');

  assert.equal((await sendWith(tx, { [HEADER]: tokenText })).body.status, 'ERROR'); // the fault that was still waiting
  assert.equal((await sendWith(tx, { [HEADER]: tokenText })).body.status, 'PENDING');
  await advance(1);
  assert.equal((await lookup(tx)).status, 'SUCCESS');
  assert.equal(readFileSync(stateFile, 'utf8').includes(tokenText), false);
});

test('a stand-in without a token takes a transaction from everybody, also one that carries a token', async () => {
  const tx = mint();
  assert.equal((await sendWith(tx, {})).body.status, 'PENDING');
  assert.equal((await sendWith(tx, { [HEADER]: randomBytes(32).toString('hex') })).body.status, 'DUPLICATE');
});

test('a token of fewer than 32 characters is refused before anything is written, and never repeated', async () => {
  const other = { stateFile: join(dir, 'never-made.json'), clock: () => NOW * 1000, autoClose: false };
  const message = 'PASS_NFT_SIM_TOKEN must be at least 32 characters';
  for (const token of ['', 'a'.repeat(31), 42]) await assert.rejects(startSimLedger({ ...other, token }), { message });
  assert.equal(existsSync(other.stateFile), false);
  await (await startSimLedger({ ...other, token: 'a'.repeat(32) })).close();

  const short = 'known-to-nobody';
  const { status, stdout, stderr, lines } = programThatEnds({ PASS_NFT_SIM_TOKEN: short });
  assert.deepEqual([status, stdout, lines], [1, '', ['[pass-nft-sim] failed to start: ' + message]]);
  assert.equal(stderr.includes(short), false);
});

const NOT_OPEN_TO_ALL =
  'This stand-in starts only with its app\'s token (PASS_NFT_SIM_TOKEN) or, for the pilot\'s own tests, with its controls (PASS_NFT_SIM_CONTROLS=1).';

test('the program\'s settings have to hold a token or switch on its controls', () => {
  for (const settings of [
    {},
    { PASS_NFT_SIM_TOKEN: '' },
    { PASS_NFT_SIM_TOKEN: '  ' },
    { PASS_NFT_SIM_CONTROLS: '' },
    { PASS_NFT_SIM_CONTROLS: 'true' }, // another spelling is no switch
    { PASS_NFT_COLLECTION: COLLECTION, PASS_NFT_ISSUER: ISSUER, PASS_NFT_BASE_URI: details.baseUri },
  ]) {
    assert.equal(startProblem(settings), NOT_OPEN_TO_ALL, JSON.stringify(settings));
  }
  const tokenText = randomBytes(32).toString('hex');
  assert.equal(startProblem({ PASS_NFT_SIM_TOKEN: tokenText }), null);
  assert.equal(startProblem({ PASS_NFT_SIM_CONTROLS: '1' }), null);
  assert.equal(startProblem({ PASS_NFT_SIM_TOKEN: tokenText, PASS_NFT_SIM_CONTROLS: '1' }), null);
});

test('the program ends with one line and exit code 1 when it has neither, before it makes its file', () => {
  const file = join(dir, 'never-opened.json');
  const { status, stdout, lines } = programThatEnds({ PASS_NFT_SIM_FILE: file });
  assert.deepEqual([status, stdout, lines], [1, '', ['[pass-nft-sim] failed to start: ' + NOT_OPEN_TO_ALL]]);
  assert.equal(existsSync(file), false);
});

test('the program has its controls only with PASS_NFT_SIM_CONTROLS=1, asks for the token of its settings, and never prints it', async () => {
  const tokenText = randomBytes(32).toString('hex');
  const pilot = { PASS_NFT_COLLECTION: COLLECTION, PASS_NFT_ISSUER: ISSUER, PASS_NFT_BASE_URI: details.baseUri };
  await sim.close(); // the program gets its port, so get and post ask the program from here on
  for (const [settings, stateStatus, sendStatus] of [
    [{ ...pilot, PASS_NFT_SIM_TOKEN: tokenText }, 404, 403], // as the demo starts it
    [{ ...pilot, PASS_NFT_SIM_TOKEN: tokenText, PASS_NFT_SIM_CONTROLS: 'true' }, 404, 403], // another spelling is no switch
    [{ ...pilot, PASS_NFT_SIM_TOKEN: '', PASS_NFT_SIM_CONTROLS: '1' }, 200, 400], // as the pilot's harness does
  ]) {
    const file = join(dir, 'program.json'); // a ledger of its own, which holds only what the program puts there
    const env = { PATH: process.env.PATH, PASS_NFT_SIM_PORT: String(sim.port), PASS_NFT_SIM_FILE: file, ...settings };
    const program = spawn(process.execPath, [PROGRAM], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const ended = once(program, 'close');
    let output = '';
    for (const stream of [program.stdout, program.stderr]) stream.on('data', (chunk) => (output += chunk));
    try {
      await until('the program answers', () => fetch(sim.url + '/health').then(({ ok }) => ok, () => false), 60_000);
      assert.equal((await get('/collections/' + COLLECTION)).body.exists, true); // deployed without any control
      assert.equal((await get('/__sim/state')).status, stateStatus);
      assert.equal((await post('/tx', {})).status, sendStatus);
      assert.equal((await sendWith({ xdr: 'no transaction' }, { [HEADER]: tokenText })).body.error, 'invalid_xdr');
    } finally {
      program.kill('SIGTERM');
      await ended;
    }
    assert.match(output, /listening on http:\/\/127\.0\.0\.1:/);
    assert.equal(output.includes(tokenText), false);
  }
});

// ---------------------------------------------------------------- applying

test('a mint waits for the next ledger, is not found until then, and then issues the token', async () => {
  const tx = mint();
  const before = (await get('/health')).body.latestLedger;
  const answer = await submit(tx);
  assert.equal(answer.status, 'PENDING');
  assert.equal(answer.hash, tx.hash);
  assert.equal((await lookup(tx)).status, 'NOT_FOUND');
  assert.equal((await tokenOf(1)).issued, false);

  await advance(1);
  const found = await lookup(tx);
  assert.equal(found.status, 'SUCCESS');
  assert.equal(found.code, undefined);
  assert.equal(found.latestLedger, before + 1);
  assert.equal(found.latestLedgerCloseTime, NOW + 1);
  const { issued, owner, uri } = await tokenOf(1);
  assert.deepEqual({ issued, owner, uri }, { issued: true, owner: MAYA, uri: details.baseUri + '1' });
});

test('an outcome names its transaction and the ledger that transaction is in, however late it is read', async () => {
  const issues = mint();
  const fails = mint({ source: NOOR });
  await submit(issues);
  await submit(fails);
  const waiting = await lookup(issues);
  assert.deepEqual([waiting.ledger, waiting.closedAt, waiting.code], [undefined, undefined, undefined]);

  const { latestLedger } = await advance(1);
  await advance(100);
  for (const [tx, status, code] of [
    [issues, 'SUCCESS', undefined],
    [fails, 'FAILED', 'not_issuer'],
  ]) {
    const found = await lookup(tx);
    assert.deepEqual([found.status, found.code, found.hash], [status, code, tx.hash]);
    assert.deepEqual([found.ledger, found.closedAt], [latestLedger, NOW + 1]);
    assert.deepEqual([found.latestLedger, found.latestLedgerCloseTime], [latestLedger + 100, NOW + 101]);
  }
});

test('every answer about a transaction names the hash that was asked for, also when it is not found', async () => {
  const names = async (tx, status) => {
    const found = await lookup(tx);
    assert.deepEqual([found.status, found.hash], [status, tx.hash]);
  };
  const tx = mint();
  await names(tx, 'NOT_FOUND'); // never sent
  assert.equal((await submit(tx)).hash, tx.hash);
  await names(tx, 'NOT_FOUND'); // waiting
  assert.equal((await submit(tx)).hash, tx.hash); // a duplicate
  await advance(1);
  await names(tx, 'SUCCESS');

  const late = mint({ maxTime: NOW });
  assert.equal((await submit(late)).hash, late.hash); // an ERROR
  await names(late, 'NOT_FOUND');
  await post('/__sim/reset');
  await names(tx, 'NOT_FOUND'); // forgotten
});

test('every answer about a transaction says when the oldest remembered ledger closed: the first one, however late', async () => {
  const issues = mint();
  const fails = mint({ source: NOOR });
  await submit(issues);
  await submit(fails);
  assert.equal((await lookup(issues)).oldestLedgerCloseTime, NOW);
  for (const seconds of [1, 1_000]) {
    await advance(seconds);
    for (const [tx, status] of [
      [issues, 'SUCCESS'],
      [fails, 'FAILED'],
      [mint(), 'NOT_FOUND'],
    ]) {
      const found = await lookup(tx);
      assert.deepEqual([found.status, found.oldestLedgerCloseTime], [status, NOW]);
    }
  }
  await fault('wrong-tx');
  assert.equal((await lookup(issues)).oldestLedgerCloseTime, NOW);
});

test('the same bytes sent again are a duplicate, waiting or applied, and issue nothing twice', async () => {
  const tx = mint();
  await submit(tx);
  assert.equal((await submit(tx)).status, 'DUPLICATE');
  await advance(1);
  assert.equal((await submit(tx)).status, 'DUPLICATE');
  await advance(1);
  assert.equal((await lookup(tx)).status, 'SUCCESS');
  assert.equal(Object.keys((await state()).tokens[COLLECTION]).length, 1);
});

test('only the issuer of the collection can mint, and only in a collection that exists', async () => {
  for (const wrong of [{ source: NOOR }, { collection: 'nobody-here' }, { source: NOOR, tokenNumber: 0 }]) {
    const result = await settle(mint(wrong));
    assert.equal(result.status, 'FAILED');
    assert.equal(result.code, 'not_issuer'); // this rule comes before the number's
  }
  assert.equal((await tokenOf(1)).issued, false);
});

test('number 0 is never issued and the largest number can be', async () => {
  const zero = await settle(mint({ tokenNumber: 0 }));
  assert.deepEqual([zero.status, zero.code], ['FAILED', 'invalid_number']);
  assert.equal((await tokenOf(0)).issued, false);
  assert.equal((await settle(mint({ tokenNumber: 4_294_967_295 }))).status, 'SUCCESS');
  assert.equal((await tokenOf('4294967295')).owner, MAYA);
});

test('a number is issued once: of two mints in one ledger the first wins', async () => {
  const first = mint();
  const second = mint({ to: NOOR });
  await submit(first);
  await submit(second);
  await advance(1);
  assert.equal((await lookup(first)).status, 'SUCCESS');
  const refused = await lookup(second);
  assert.deepEqual([refused.status, refused.code], ['FAILED', 'already_issued']);
  assert.equal((await tokenOf(1)).owner, MAYA);
});

test('a number stays issued after its token has moved', async () => {
  await settle(mint());
  const moved = await post('/__sim/transfer', { collection: COLLECTION, tokenNumber: 1, to: NOOR });
  assert.equal(moved.status, 200);
  const after = await tokenOf(1);
  assert.deepEqual([after.issued, after.owner], [true, NOOR]);
  const again = await settle(mint());
  assert.deepEqual([again.status, again.code], ['FAILED', 'already_issued']);
  assert.equal((await tokenOf(1)).owner, NOOR);
});

test('a mint that is late is never applied and never known', async () => {
  const late = mint({ maxTime: NOW - 1 });
  assert.equal((await submit(late)).status, 'ERROR');
  assert.equal((await lookup(late)).status, 'NOT_FOUND');

  // Taken in time, but the next ledger closes after its latest valid time.
  const tooSlow = mint({ maxTime: NOW });
  assert.equal((await submit(tooSlow)).status, 'PENDING');
  await advance(1);
  const answer = await lookup(tooSlow);
  assert.equal(answer.status, 'NOT_FOUND');
  assert.ok(answer.latestLedgerCloseTime > NOW);
  assert.equal((await submit(tooSlow)).status, 'ERROR');
  assert.equal((await tokenOf(1)).issued, false);
});

test('a mint applies in a ledger that closes exactly at its latest valid time', async () => {
  assert.equal((await settle(mint({ maxTime: NOW + 1 }))).status, 'SUCCESS');
});

test('a mint that arrives before its earliest valid time is answered ERROR and not kept, and may be sent again', async () => {
  const early = mint({ minTime: NOW + 5 });
  const answer = await submit(early);
  assert.deepEqual([answer.status, answer.hash, answer.code], ['ERROR', early.hash, undefined]);
  await advance(4); // the newest ledger closed one second before the earliest valid time
  assert.equal((await submit(early)).status, 'ERROR');
  assert.deepEqual((await state()).transactions, {});
  assert.equal((await lookup(early)).status, 'NOT_FOUND');
  assert.equal((await tokenOf(1)).issued, false);

  await advance(1); // it closed exactly at that time
  assert.equal((await settle(early)).status, 'SUCCESS');
});

test('a mint is valid from the close time of the newest ledger on, as the server prepares it', async () => {
  const { latestLedgerCloseTime } = await advance(1_000);
  const found = await settle(mint({ minTime: latestLedgerCloseTime, maxTime: latestLedgerCloseTime + 90 }));
  assert.deepEqual([found.status, found.closedAt], ['SUCCESS', latestLedgerCloseTime + 1]);
});

test('a ledger that closes before the earliest valid time of a waiting mint never applies it', async () => {
  const tx = mint();
  await submit(tx);
  await sim.close();
  // Nobody can send such a mint, so it is put into the saved ledger by hand.
  const saved = JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.deepEqual(saved.pending, [tx.hash]);
  saved.transactions[tx.hash].minTime = NOW + 5;
  writeFileSync(stateFile, JSON.stringify(saved));
  sim = await startSimLedger({ stateFile, clock: () => NOW * 1000, autoClose: false, controls: true });
  await advance(4);
  assert.deepEqual([(await state()).pending, (await state()).transactions], [[], {}]);
  await advance(10);
  assert.equal((await lookup(tx)).status, 'NOT_FOUND');
  assert.equal((await tokenOf(1)).issued, false);
});

test('bytes that are not the canonical transaction are refused', async () => {
  const tx = mint();
  const fields = JSON.parse(Buffer.from(tx.xdr, 'base64').toString('utf8'));
  const pack = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)).toString('base64');
  const { v, ...rest } = fields;
  const { minTime, ...withoutMinTime } = fields;
  assert.equal(minTime, NOW - 10);
  const wrong = [
    undefined,
    'not base64 json',
    pack([]),
    pack({ ...fields, extra: 1 }),
    pack({ ...rest, v }), // another key order
    pack(rest),
    pack(JSON.stringify(fields, null, 1)),
    pack({ ...fields, v: 2 }),
    pack({ ...fields, network: 'Test SDF Network ; September 2015' }),
    pack({ ...fields, tokenNumber: 4_294_967_296 }),
    pack({ ...fields, tokenNumber: '1' }),
    pack({ ...fields, to: 'GNOBODY' }),
    pack({ ...fields, maxTime: null }),
    pack(withoutMinTime), // the earlier form of these bytes
    pack({ ...fields, minTime: 0 }),
    pack({ ...fields, minTime: String(minTime) }),
    pack({ ...fields, minTime: fields.maxTime }),
    pack({ ...fields, minTime: fields.maxTime + 1 }),
    pack({ ...fields, nonce: 'short' }),
    tx.xdr + '\n',
  ];
  for (const xdr of wrong) {
    const { status, body } = await post('/tx', { xdr });
    assert.equal(status, 400, String(xdr));
    assert.equal(body.error, 'invalid_xdr');
  }
  assert.deepEqual((await state()).transactions, {});
});

// ---------------------------------------------------------------- faults

test('drop-before-apply cuts the connection and never applies', async () => {
  await fault('drop-before-apply');
  const tx = mint();
  await assert.rejects(request('/tx', { xdr: tx.xdr }));
  await advance(1);
  assert.equal((await lookup(tx)).status, 'NOT_FOUND');
  assert.equal((await tokenOf(1)).issued, false);
  // Used up: the very same bytes can be sent again.
  assert.equal((await settle(tx)).status, 'SUCCESS');
});

test('apply-then-drop cuts the reply but the mint lands', async () => {
  await fault('apply-then-drop');
  const tx = mint();
  await assert.rejects(request('/tx', { xdr: tx.xdr }));
  await advance(1);
  assert.equal((await lookup(tx)).status, 'SUCCESS');
  assert.equal((await submit(tx)).status, 'DUPLICATE');
});

test('fail applies the mint as failed, as often as asked, and leaves the number free', async () => {
  await fault('fail', 2);
  for (let i = 0; i < 2; i += 1) {
    const result = await settle(mint());
    assert.deepEqual([result.status, result.code], ['FAILED', 'forced']);
  }
  assert.equal((await tokenOf(1)).issued, false);
  assert.equal((await settle(mint())).status, 'SUCCESS');
});

test('reject answers ERROR and never applies', async () => {
  await fault('reject');
  const tx = mint();
  const answer = await submit(tx);
  assert.deepEqual([answer.status, answer.hash], ['ERROR', tx.hash]);
  await advance(1);
  assert.equal((await lookup(tx)).status, 'NOT_FOUND');
  assert.equal((await tokenOf(1)).issued, false);
});

test('faults are used in the order they were set', async () => {
  await fault('reject');
  await fault('fail');
  assert.equal((await submit(mint())).status, 'ERROR');
  assert.equal((await settle(mint())).code, 'forced');
  assert.equal((await settle(mint())).status, 'SUCCESS');
});

test('hold keeps a mint waiting until clear', async () => {
  await fault('hold');
  const tx = mint();
  assert.equal((await settle(tx)).status, 'NOT_FOUND');
  assert.deepEqual((await state()).pending, [tx.hash]);
  await fault('clear');
  await advance(1);
  assert.equal((await lookup(tx)).status, 'SUCCESS');
});

test('a held mint still expires', async () => {
  await fault('hold');
  const tx = mint();
  await submit(tx);
  await advance(91);
  await fault('clear');
  await advance(1);
  assert.equal((await lookup(tx)).status, 'NOT_FOUND');
  assert.equal((await tokenOf(1)).issued, false);
});

test('offline cuts every route except the controls', async () => {
  await fault('offline');
  const tx = mint();
  await assert.rejects(get('/health'));
  await assert.rejects(get('/collections/' + COLLECTION));
  await assert.rejects(get('/tx/' + tx.hash));
  await assert.rejects(request('/tx', { xdr: tx.xdr }));
  assert.equal((await state()).faults.offline, true);
  await fault('clear');
  assert.equal((await get('/health')).body.ok, true);
  assert.deepEqual((await state()).transactions, {});
});

test('wrong-tx answers the next lookup with the outcome of another transaction, once', async () => {
  const tx = mint();
  for (const status of ['FAILED', 'SUCCESS']) {
    await fault('wrong-tx', undefined, { status });
    const wrong = await lookup(tx);
    assert.equal(wrong.status, status);
    assert.match(wrong.hash, /^[0-9a-f]{64}$/);
    assert.notEqual(wrong.hash, tx.hash);
    assert.deepEqual([wrong.ledger, wrong.closedAt], [wrong.latestLedger, wrong.latestLedgerCloseTime]);
    assert.equal((await lookup(tx)).status, 'NOT_FOUND'); // used up, and nothing was recorded
  }

  await settle(tx);
  await fault('wrong-tx'); // FAILED unless asked otherwise, also about a transaction that did succeed
  const { status, hash } = await lookup(tx);
  assert.equal(status, 'FAILED');
  assert.notEqual(hash, tx.hash);
  const right = await lookup(tx);
  assert.deepEqual([right.status, right.hash], ['SUCCESS', tx.hash]);
});

test('stall holds back the next call of the named kind only, longer than a lease unless told otherwise', async () => {
  const set = await fault('stall', undefined, { call: 'token' });
  assert.deepEqual(set.body.faults.stalls, [{ call: 'token', seconds: 35, left: 1 }]);

  let answered = false;
  const waiting = tokenOf(1).then((answer) => {
    answered = true;
    return answer;
  });
  await until('the call is stalled', async () => (await stalledCalls()).length === 1);
  assert.deepEqual(await stalledCalls(), ['token']);
  assert.equal((await get('/collections/' + COLLECTION)).body.exists, true); // another kind of call
  assert.equal((await tokenOf(2)).issued, false); // the same kind: the fault is used up
  assert.equal(answered, false);

  await fault('clear');
  assert.equal((await waiting).issued, false);
  assert.deepEqual(await stalledCalls(), []);
});

test('a stall ends by itself, for every kind of call', async () => {
  const tx = mint();
  const calls = {
    collection: () => get('/collections/' + COLLECTION),
    token: () => get('/collections/' + COLLECTION + '/tokens/1'),
    lookup: () => get('/tx/' + tx.hash),
    send: () => post('/tx', { xdr: tx.xdr }),
  };
  for (const call of Object.keys(calls)) await fault('stall', undefined, { call, seconds: 1 });
  const startedAt = performance.now();
  const took = await Promise.all(
    Object.values(calls).map(async (run) => {
      assert.equal((await run()).status, 200);
      return performance.now() - startedAt;
    })
  );
  for (const ms of took) assert.ok(ms >= 950, 'answered after ' + ms + ' ms');
});

test('a stalled send is carried out even when its sender has hung up: it arrives late', async () => {
  await fault('stall', undefined, { call: 'send' });
  const tx = mint();
  const sender = new AbortController();
  const sending = fetch(sim.url + '/tx', { method: 'POST', body: JSON.stringify({ xdr: tx.xdr }), signal: sender.signal });
  await until('the send is stalled', async () => (await stalledCalls()).length === 1);
  sender.abort();
  await assert.rejects(sending);
  assert.deepEqual((await state()).transactions, {});

  await fault('clear');
  await until('the send arrives', async () => (await state()).pending.length === 1);
  await advance(1);
  assert.equal((await lookup(tx)).status, 'SUCCESS');
});

test('a call that is stalled when the stand-in stops is never carried out', async () => {
  await fault('stall', undefined, { call: 'send' });
  const tx = mint();
  const sending = assert.rejects(request('/tx', { xdr: tx.xdr }));
  await until('the send is stalled', async () => (await stalledCalls()).length === 1);
  await sim.close();
  await sending;
  assert.deepEqual(JSON.parse(readFileSync(stateFile, 'utf8')).transactions, {});
  sim = await startSimLedger({ stateFile, clock: () => NOW * 1000, autoClose: false, controls: true });
  assert.equal((await lookup(tx)).status, 'NOT_FOUND');
});

test('an unknown fault or one with a bad detail is refused', async () => {
  const wrong = [
    {},
    { next: 'explode' },
    { next: 'fail', count: 0 },
    { next: 'fail', count: '2' },
    { next: 'wrong-tx', status: 'NOT_FOUND' },
    { next: 'stall' },
    { next: 'stall', call: 'health' },
    { next: 'stall', call: 'send', seconds: 0 },
    { next: 'stall', call: 'send', seconds: 301 },
  ];
  for (const body of wrong) assert.equal((await post('/__sim/faults', body)).status, 400, JSON.stringify(body));
  const none = { offline: false, hold: false, sends: [], lookups: [], stalls: [], stalled: [] };
  assert.deepEqual((await state()).faults, none);
});

// ---------------------------------------------------------------- clock, issue, reset

test('the clock closes one ledger per second and applies what was waiting to the first of them', async () => {
  const start = (await get('/health')).body;
  const tx = mint();
  await submit(tx);
  const moved = await advance(100); // past the latest valid time, but the mint was in time for the next ledger
  assert.equal(moved.closed, 100);
  assert.equal(moved.latestLedger, start.latestLedger + 100);
  assert.equal(moved.latestLedgerCloseTime, start.latestLedgerCloseTime + 100);
  assert.equal((await lookup(tx)).status, 'SUCCESS');
  for (const advanceSeconds of [0, -5, 1.5, '10', undefined]) {
    assert.equal((await post('/__sim/clock', { advanceSeconds })).status, 400);
  }
});

test('ledgers close by themselves every second when nobody moves the clock', async () => {
  let nowMs = NOW * 1000;
  const own = await startSimLedger({ stateFile: join(dir, 'own-clock.json'), clock: () => nowMs });
  try {
    const first = own.ledger.state.latestLedger;
    nowMs += 3_000;
    const deadline = Date.now() + 5_000;
    while (own.ledger.state.latestLedger < first + 3 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(own.ledger.state.latestLedger, first + 3);
    assert.equal(own.ledger.state.latestLedgerCloseTime, NOW + 3);
  } finally {
    await own.close();
  }
});

test('forget loses the ledgers before the given one: a mint that landed there is not found, and yet it is issued', async () => {
  const early = mint();
  const { ledger: earlyLedger } = await settle(early);
  await advance(10);
  const later = mint({ tokenNumber: 2 });
  const { ledger: laterLedger, closedAt: laterClosedAt } = await settle(later);
  await advance(100);

  // The ledger that is named is still remembered itself.
  await post('/__sim/forget', { beforeLedger: earlyLedger });
  assert.equal((await lookup(early)).status, 'SUCCESS');

  const { status, body } = await post('/__sim/forget', { beforeLedger: laterLedger });
  assert.equal(status, 200);
  assert.deepEqual([body.oldestLedger, body.oldestLedgerCloseTime], [laterLedger, laterClosedAt]);
  const forgotten = await lookup(early);
  assert.deepEqual([forgotten.status, forgotten.hash], ['NOT_FOUND', early.hash]);
  assert.deepEqual([forgotten.ledger, forgotten.closedAt, forgotten.code], [undefined, undefined, undefined]);
  assert.equal(forgotten.oldestLedgerCloseTime, laterClosedAt);
  const kept = await lookup(later);
  assert.deepEqual([kept.status, kept.oldestLedgerCloseTime], ['SUCCESS', laterClosedAt]);

  // Only the memory is gone, not what happened.
  assert.deepEqual([(await tokenOf(1)).issued, (await tokenOf(1)).owner], [true, MAYA]);
  assert.equal((await submit(early)).status, 'DUPLICATE');
});

test('forget stays as it is while ledgers close, over a reset and over a restart', async () => {
  const { latestLedger, latestLedgerCloseTime } = await advance(50);
  await post('/__sim/forget', { beforeLedger: latestLedger });
  const oldest = async () => (await lookup(mint())).oldestLedgerCloseTime;
  assert.equal(latestLedgerCloseTime, NOW + 50);
  assert.equal(await oldest(), NOW + 50);
  await advance(100);
  assert.equal(await oldest(), NOW + 50);
  await post('/__sim/reset');
  assert.equal(await oldest(), NOW + 50);
  await sim.close();
  sim = await startSimLedger({ stateFile, clock: () => NOW * 1000, autoClose: false, controls: true });
  assert.equal(await oldest(), NOW + 50);
});

test('forget is refused for a ledger that has not closed yet, one forgotten already, or no ledger number', async () => {
  const { latestLedger } = await advance(20);
  await post('/__sim/forget', { beforeLedger: 10 });
  for (const beforeLedger of [latestLedger + 1, 9, 0, -1, 10.5, '12', null, undefined]) {
    const { status, body } = await post('/__sim/forget', { beforeLedger });
    assert.deepEqual([status, body.error], [400, 'invalid_ledger'], String(beforeLedger));
  }
  assert.equal((await state()).oldestLedger, 10);
});

test('issue gives a number away without a transaction, once', async () => {
  const issued = await post('/__sim/issue', { collection: COLLECTION, tokenNumber: 1, to: NOOR });
  assert.equal(issued.status, 200);
  assert.equal((await tokenOf(1)).owner, NOOR);
  assert.equal((await post('/__sim/issue', { collection: COLLECTION, tokenNumber: 1, to: MAYA })).status, 409);
  assert.equal((await post('/__sim/issue', { collection: COLLECTION, tokenNumber: 0, to: MAYA })).status, 400);
  assert.equal((await post('/__sim/issue', { collection: 'nobody-here', tokenNumber: 2, to: MAYA })).status, 404);
  const refused = await settle(mint());
  assert.deepEqual([refused.status, refused.code], ['FAILED', 'already_issued']);
  assert.equal((await tokenOf(1)).owner, NOOR);
});

test('a token that was never issued cannot be moved', async () => {
  assert.equal((await post('/__sim/transfer', { collection: COLLECTION, tokenNumber: 1, to: NOOR })).status, 404);
  assert.equal((await post('/__sim/transfer', { collection: COLLECTION, tokenNumber: 1, to: 'GNOBODY' })).status, 400);
});

test('reset forgets collections, tokens and transactions, waiting ones too, and time goes on', async () => {
  const done = mint();
  await settle(done);
  const waiting = mint({ tokenNumber: 2 });
  await submit(waiting);
  const before = (await get('/health')).body.latestLedger;
  assert.equal((await post('/__sim/reset')).status, 200);
  await advance(1);

  assert.equal((await get('/collections/' + COLLECTION)).body.exists, false);
  assert.equal((await get('/collections/' + COLLECTION + '/tokens/1')).status, 404);
  for (const tx of [done, waiting]) assert.equal((await lookup(tx)).status, 'NOT_FOUND');
  assert.equal((await get('/health')).body.latestLedger, before + 1);

  await post('/__sim/collections', { collection: COLLECTION, ...details });
  assert.equal((await tokenOf(1)).issued, false);
});

// ---------------------------------------------------------------- state

test('the state survives a restart: tokens, waiting mints, the clock and the ledger counter', async () => {
  await settle(mint());
  const waiting = mint({ tokenNumber: 2, to: NOOR });
  await submit(waiting);
  await fault('hold');
  const before = (await get('/health')).body;
  await sim.close();

  sim = await startSimLedger({ stateFile, clock: () => NOW * 1000, autoClose: false, controls: true });
  const after = (await get('/health')).body;
  assert.equal(after.latestLedger, before.latestLedger);
  assert.equal(after.latestLedgerCloseTime, before.latestLedgerCloseTime);
  assert.equal((await tokenOf(1)).owner, MAYA);
  assert.equal((await state()).faults.hold, false); // faults are not kept
  await advance(1);
  assert.equal((await lookup(waiting)).status, 'SUCCESS');
});

test('a state file of the earlier format is refused: its transactions have no close time', async () => {
  const old = join(dir, 'version-1.json');
  writeFileSync(old, JSON.stringify({ ...JSON.parse(readFileSync(stateFile, 'utf8')), version: 1 }));
  await assert.rejects(startSimLedger({ stateFile: old }), /another format/);
});

test('a state file from before the control forget remembers everything', async () => {
  const tx = mint();
  await settle(tx);
  await sim.close();
  const { oldestLedger, ...earlier } = JSON.parse(readFileSync(stateFile, 'utf8'));
  assert.equal(oldestLedger, 1);
  writeFileSync(stateFile, JSON.stringify(earlier));
  sim = await startSimLedger({ stateFile, clock: () => NOW * 1000, autoClose: false, controls: true });
  const found = await lookup(tx);
  assert.deepEqual([found.status, found.oldestLedgerCloseTime], ['SUCCESS', NOW]);
});

test('the saved file says first of all what it is, with the kind that rig:reset asks for', () => {
  assert.equal(MARK.kind, KEEPSAKE_LEDGER_KIND);
  assert.deepEqual(Object.entries(saved()).slice(0, 3), Object.entries(MARK));
});

test('a state file without the mark, or with other words in it, is taken, and is saved with the mark at its top', async () => {
  const tx = mint();
  await settle(tx);
  await sim.close();
  const { simulated, kind, note, ...earlier } = saved();
  assert.deepEqual({ simulated, kind, note }, MARK);
  for (const words of [{}, { simulated: false, note: 'Something else.' }]) {
    writeFileSync(stateFile, JSON.stringify({ ...earlier, ...words }));
    sim = await startSimLedger({ stateFile, clock: () => NOW * 1000, autoClose: false, controls: true });
    assert.equal((await lookup(tx)).status, 'SUCCESS');
    assert.deepEqual(Object.entries(saved()).slice(0, 3), Object.entries(MARK));
    assert.deepEqual(saved(), { ...MARK, ...earlier }); // and nothing else is changed by it
    await sim.close();
  }
});

test('the state file is whole after every change and no temporary file stays behind', async () => {
  const tx = mint();
  await submit(tx);
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).transactions[tx.hash].status, 'PENDING');
  await advance(1);
  assert.equal(JSON.parse(readFileSync(stateFile, 'utf8')).tokens[COLLECTION]['1'].owner, MAYA);
  assert.deepEqual(readdirSync(dir).filter((name) => name.endsWith('.tmp')), []);
});

test('the state counts what the app asked for, without health checks and controls', async () => {
  await get('/health');
  await get('/collections/' + COLLECTION);
  await submit(mint());
  assert.deepEqual((await state()).calls, { reads: 1, sends: 1 });
});
