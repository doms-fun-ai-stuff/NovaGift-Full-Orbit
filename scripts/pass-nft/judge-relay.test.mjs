// node --test scripts/pass-nft/judge-relay.test.mjs
// The judge's relay (judge-relay.mjs) by itself. No network: what stands in Testnet's place is a plain http server on
// 127.0.0.1, and every file is in a temporary folder that the test removes. The transactions are real ones, signed with
// keys that are made here and written nowhere. That the real hosts answer, and that their certificates are verified, is
// not shown here.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Account, Asset, Keypair, Networks, Operation, StrKey, Transaction, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import {
  MOST_REPEATS, RELAY_KIND, RELAY_LIMITS, SETUP_RECORD, checkPrivateFolder, lockOf, openJudgeRelay, readSendRecord, recordHomeOf,
  relayProgramSettings, writeSendRecord,
} from './judge-relay.mjs';
import { TESTNET_FRIENDBOT, TESTNET_RPC } from './reads-relay.mjs';
import { plannedOperations } from './testnet-settings.mjs';

const EMPTY = '{"jsonrpc":"2.0","id":1,"result":{}}';
const call = (method, params = {}) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
const network = (protocolVersion) => JSON.stringify({ jsonrpc: '2.0', id: 1, result: { passphrase: 'a test', protocolVersion } });
/** The word in an error of the relay's. */
const wordOf = ({ body }) => JSON.parse(body).error?.message.replace('keepsake relay: ', '');

/** The account whose transactions the relays here may pass, the address that the faucet may fund, and somebody else. */
const [ISSUER, FUNDED, STRANGER] = [Keypair.random(), Keypair.random(), Keypair.random()];
const [COLLECTION, OTHER_CONTRACT] = [1, 2].map(() => StrKey.encodeContract(randomBytes(32)));
/** What the program is opened for, and the same with an address for the faucet, which most of the tests take. */
const MINTS = { signers: [ISSUER.publicKey()], friendbot: null, step: null, contract: COLLECTION, call: 'mint', mayRepeat: true };
const INTENDED = { ...MINTS, friendbot: FUNDED.publicKey() };
const callOf = (name, { contract = COLLECTION, ...more } = {}) => Operation.invokeContractFunction({ contract, function: name, args: [], ...more });

/** What an opening for one step of the setup is told. `sender` is the account whose transactions it may pass. */
const forStep = (step, { sender = ISSUER, mayRepeat = false } = {}) =>
  ({ signers: [sender.publicKey()], friendbot: null, step, contract: null, call: null, mayRepeat });
/** The operations of each step in the form that the chain tool gives them, made as the reader of a finished setup expects them. */
const PLAN = {
  settings: {
    issuer: ISSUER.publicKey(), wasmSha256: 'b'.repeat(64), salt: 'c'.repeat(64), baseUri: 'https://example.org/', name: 'A name', symbol: 'SYMBOL',
  },
  recipient: STRANGER.publicKey(),
};
const operationsOf = (step) => plannedOperations(step, PLAN, { budgetStroops: 100_000_000, wasm: Buffer.from('a program') });

let sequence = 0;
/** A transaction as text, each time another one. It bids `fee` stroops for each of its operations. */
function transactionOf({ source = ISSUER, signers = [source], fee = 200, operations = [callOf('mint')], networkPassphrase = Networks.TESTNET } = {}) {
  const builder = new TransactionBuilder(new Account(source.publicKey(), String((sequence += 1))), { fee: String(fee), networkPassphrase });
  for (const operation of operations) builder.addOperation(operation);
  const transaction = builder.setTimeout(0).build();
  for (const signer of signers) transaction.sign(signer);
  return transaction.toXDR();
}
const [T1, T2, T3, T4] = [1, 2, 3, 4].map(() => transactionOf());
/** The same envelope with something in it changed after it was signed. */
const changed = (transaction, change) => {
  const envelope = xdr.TransactionEnvelope.fromXDR(transaction, 'base64');
  change(envelope.v1());
  return envelope.toXDR('base64');
};
/** A record that is there and holds nothing, as the setup makes one. */
const makeEmpty = (file) => writeFileSync(file, '{"version":1,"friendbot":false,"sent":[]}\n', { mode: 0o600 });

/** A private folder for one test. */
function folderFor(t) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'ng-judge-relay-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** What stands in Testnet's place: every request that reached it, and the answer that `answer` gives. */
async function standIn(t, answer = () => ({})) {
  const got = [];
  const server = http.createServer((request, response) => {
    const parts = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      const one = { method: request.method, path: request.url, headers: request.headers, body: Buffer.concat(parts).toString('utf8') };
      got.push(one);
      const { status = 200, body = EMPTY, headers = {}, never = false } = answer(one);
      if (never) return;
      response.writeHead(status, headers);
      response.end(body);
    });
  });
  await new Promise((ready) => { server.listen(0, '127.0.0.1', ready); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = server.address();
  const upstream = { tls: false, rpc: { host: '127.0.0.1', port, path: '/' }, friendbot: { host: '127.0.0.1', port, path: '/friendbot' } };
  return { got, upstream };
}

/** A relay in front of a stand-in, with a send record in a folder of its own, for the issuer's transactions. */
async function relayFor(t, { answer, intended = INTENDED, ...options } = {}) {
  const { got, upstream } = await standIn(t, answer);
  const sendRecord = options.sendRecord ?? join(folderFor(t), 'sends.json');
  const relay = await openJudgeRelay({ ...upstream, ...options, intended, sendRecord });
  t.after(() => relay.close());
  return { relay, got, sendRecord, upstream };
}

/** One request to the relay, as it is given here. */
function ask({ url }, { method = 'POST', path = '/', headers = {}, body = '' } = {}) {
  return new Promise((answered, failed) => {
    const given = { ...(method === 'POST' ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}), ...headers };
    const request = http.request({ host: '127.0.0.1', port: new URL(url).port, path, method, agent: false, headers: given }, (response) => {
      const parts = [];
      response.on('data', (part) => parts.push(part));
      response.on('end', () => answered({ status: response.statusCode, body: Buffer.concat(parts).toString('utf8') }));
    });
    request.on('error', failed);
    request.end(body);
  });
}
const askFriendbot = (relay, address = FUNDED.publicKey()) => ask(relay, { method: 'GET', path: `/friendbot?addr=${address}` });
/** One send of a transaction. */
const send = (relay, transaction, id = 1) => ask(relay, { body: JSON.stringify({ jsonrpc: '2.0', id, method: 'sendTransaction', params: { transaction } }) });
/** The entries of a record, each as the place in `texts` of the one whose hash it holds and how often that was sent. */
const entriesOf = (file, texts) => {
  const hashes = texts.map((transaction) => createHash('sha256').update(JSON.stringify({ transaction })).digest('hex'));
  return readSendRecord(file).sent.map(({ sha256, times }) => [hashes.indexOf(sha256) + 1, times]);
};

test('it listens on 127.0.0.1 and passes a call on, written as it was checked, with nothing of the caller\'s headers', async (t) => {
  const { relay, got } = await relayFor(t);
  assert.match(relay.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const answer = await ask(relay, { body: call('getHealth'), headers: { 'x-from-the-caller': 'something' } });
  assert.deepEqual(answer, { status: 200, body: EMPTY });
  assert.equal(got.length, 1);
  assert.deepEqual([got[0].method, got[0].path, got[0].body], ['POST', '/', call('getHealth')]);
  assert.equal(got[0].headers['x-from-the-caller'], undefined);
  assert.deepEqual(relay.counts(), { passed: 1, refused: 0, unanswered: 0, sends: 0, repeats: 0, friendbot: 0, why: [], stopped: false });
});

test('a send is in the record, on the disk and for this user alone, before it arrives; the fourth is refused and does not leave', async (t) => {
  const sendRecord = join(folderFor(t), 'sends.json');
  const seen = [];
  const { relay, got } = await relayFor(t, { sendRecord, answer: () => { seen.push(readSendRecord(sendRecord).sends); return {}; } });
  for (const transaction of [T1, T2, T3]) assert.equal((await send(relay, transaction)).body, EMPTY);
  assert.deepEqual(seen, [1, 2, 3], 'counted when it arrived');
  assert.equal(statSync(sendRecord).mode & 0o7777, 0o600);

  const fourth = await send(relay, T4);
  assert.equal(fourth.status, 200);
  assert.deepEqual(JSON.parse(fourth.body), { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'keepsake relay: send_budget_spent' } });
  assert.equal(got.length, 3);
  const { sends, friendbot } = readSendRecord(sendRecord);
  assert.deepEqual([sends, friendbot], [3, false]);
  assert.equal((await ask(relay, { body: call('getHealth') })).status, 200, 'reads still pass');
});

test('the same bytes twice use one place and different bytes use two; the record holds hashes, times, counts and bids, never the bytes', async (t) => {
  const sendRecord = join(folderFor(t), 'sends.json');
  const seen = [];
  const answer = () => { seen.push(entriesOf(sendRecord, [T1, T2])); return {}; };
  const { relay, got } = await relayFor(t, { sendRecord, answer });
  const began = Date.now();
  assert.equal((await send(relay, T1)).body, EMPTY);
  const [{ first }] = readSendRecord(sendRecord).sent;
  assert.ok(Date.parse(first) >= began && Date.parse(first) <= Date.now(), 'the time of the first send');
  assert.equal((await send(relay, T1, 'another id of the caller\'s')).status, 200);
  assert.equal(readSendRecord(sendRecord).sends, 1);
  assert.equal((await send(relay, T2)).body, EMPTY);
  assert.equal(readSendRecord(sendRecord).sends, 2);

  // Each send, a repeat too, was in the record when it arrived.
  assert.deepEqual(seen, [[[1, 1]], [[1, 2]], [[1, 2], [2, 1]]]);
  assert.equal(got.length, 3);
  assert.equal(readSendRecord(sendRecord).sent[0].first, first, 'a repeat leaves it as it was');
  const { sends, repeats } = relay.counts();
  assert.deepEqual([sends, repeats], [2, 1]);
  const text = readFileSync(sendRecord, 'utf8');
  assert.deepEqual(Object.keys(JSON.parse(text)), ['version', 'friendbot', 'sent']);
  assert.deepEqual(Object.keys(JSON.parse(text).sent[0]), ['sha256', 'first', 'times', 'bidStroops']);
  // Of the bytes in every place of theirs, their signature too, and of the account.
  const pieces = [T1, T2].flatMap((transaction) => transaction.match(/.{12}/g));
  for (const piece of [...pieces, ISSUER.publicKey()]) assert.equal(text.includes(piece), false);
});

test('when the places are used up a new transaction is refused before anything leaves, and a repeat of a recorded one still passes', async (t) => {
  const { relay, got, sendRecord } = await relayFor(t, { mostSends: 2 });
  await send(relay, T1);
  await send(relay, T2);
  assert.equal(wordOf(await send(relay, T3)), 'send_budget_spent');
  assert.equal(got.length, 2);
  assert.equal((await send(relay, T1)).body, EMPTY);
  assert.equal(wordOf(await send(relay, T3)), 'send_budget_spent', 'a repeat gives no place back');
  assert.deepEqual(entriesOf(sendRecord, [T1, T2, T3]), [[1, 2], [2, 1]]);
  assert.equal(got.length, 3);
});

test('one transaction is sent again 20 times at most: the 21st repeat is refused, and another transaction is not touched by that', async (t) => {
  const { relay, got, sendRecord } = await relayFor(t);
  assert.equal(MOST_REPEATS, 20);
  for (let time = 0; time <= 20; time += 1) assert.equal((await send(relay, T1)).body, EMPTY, `after ${time}`);
  assert.equal(got.length, 21);
  for (let more = 0; more < 2; more += 1) assert.equal(wordOf(await send(relay, T1)), 'repeats_spent');
  assert.equal(got.length, 21);
  assert.equal((await send(relay, T2)).body, EMPTY);
  assert.deepEqual(entriesOf(sendRecord, [T1, T2]), [[1, 21], [2, 1]]);
});

test('what one relay wrote is honoured by the next one on the same file: the places, the repeats and the faucet', async (t) => {
  const sendRecord = join(folderFor(t), 'mints.json');
  const first = await relayFor(t, { sendRecord, mostSends: 2 });
  for (let time = 0; time < 20; time += 1) await send(first.relay, T1);
  await askFriendbot(first.relay);
  await first.relay.close();

  const second = await relayFor(t, { sendRecord, mostSends: 2 });
  assert.equal((await send(second.relay, T1)).body, EMPTY, 'its twentieth repeat');
  assert.equal(wordOf(await send(second.relay, T1)), 'repeats_spent');
  assert.equal((await send(second.relay, T2)).body, EMPTY);
  assert.equal(wordOf(await send(second.relay, T3)), 'send_budget_spent');
  assert.equal(wordOf(await askFriendbot(second.relay)), 'friendbot_asked_already');
  assert.equal(second.got.length, 2);
  await second.relay.close();

  // Fifty transactions, each with all of its repeats and the highest bid there can be, are still a record that the next relay reads.
  const most = { first: '2026-01-01T00:00:00.000Z', times: 21, bidStroops: 0xffff_ffff };
  const whole = Array.from({ length: 50 }, (_, at) => ({ sha256: at.toString(16).padStart(64, '0'), ...most }));
  writeFileSync(sendRecord, JSON.stringify({ version: 1, friendbot: true, sent: whole }));
  const third = await relayFor(t, { sendRecord, mostSends: 50 });
  assert.equal(wordOf(await send(third.relay, T3)), 'send_budget_spent');
  assert.equal(third.got.length, 0);
});

test('the count holds across openings, also for a send that had no answer, and two at once are counted one after the other', async (t) => {
  const sendRecord = join(folderFor(t), 'sends.json');
  const first = await relayFor(t, { sendRecord, answer: () => ({ status: 500 }) });
  const lost = await send(first.relay, T1);
  assert.deepEqual([lost.status, wordOf(lost)], [502, 'no_answer_from_testnet']);
  assert.equal(first.relay.counts().unanswered, 1);
  await first.relay.close();

  const second = await relayFor(t, { sendRecord });
  const answers = await Promise.all([T2, T3, T4].map((transaction) => send(second.relay, transaction)));
  assert.equal(second.got.length, 2);
  assert.equal(answers.filter((answer) => wordOf(answer) === 'send_budget_spent').length, 1);
  assert.equal(readSendRecord(sendRecord).sends, 3);
});

test('a record that says less than before, or cannot be read, lets nothing be sent', async (t) => {
  const { relay, got, sendRecord } = await relayFor(t);
  await send(relay, T1);
  await send(relay, T1);
  const held = readFileSync(sendRecord, 'utf8');
  const { sent: [one] } = readSendRecord(sendRecord);
  const less = [
    [], // the transaction is gone
    [{ ...one, times: 1 }], // its repeat is
    [{ ...one, sha256: '0'.repeat(64) }], // another one stands in its place
  ];
  for (const sent of less) {
    writeFileSync(sendRecord, JSON.stringify({ version: 1, friendbot: false, sent }));
    for (const transaction of [T1, T2]) assert.equal(wordOf(await send(relay, transaction)), 'send_record_changed');
    assert.equal(wordOf(await askFriendbot(relay)), 'send_record_changed');
    assert.equal(wordOf(await ask(relay, { method: 'GET', path: '/health' })), 'send_record_changed');
  }
  rmSync(sendRecord);
  assert.equal(wordOf(await send(relay, T2)), 'send_record_changed');
  writeFileSync(sendRecord, 'not a record', { mode: 0o600 });
  assert.equal(wordOf(await send(relay, T2)), 'send_record_failed');
  assert.equal(got.length, 2);
  writeFileSync(sendRecord, held);
  assert.equal((await send(relay, T2)).body, EMPTY, 'as it was, it is believed again');
});

test('with mostSends 0 nothing can be sent, the faucet is out of reach, and no record is made', async (t) => {
  const { relay, got, sendRecord } = await relayFor(t, { mostSends: 0 });
  assert.equal(wordOf(await send(relay, T1)), 'send_budget_spent');
  assert.equal(wordOf(await askFriendbot(relay)), 'friendbot_not_in_this_run');
  assert.equal(got.length, 0);
  assert.equal(existsSync(sendRecord), false);
  assert.equal((await ask(relay, { body: call('getLedgerEntries', { keys: [] }) })).status, 200);

  // Nor can what is in the record already be sent again by it.
  const sender = await relayFor(t);
  await send(sender.relay, T1);
  const reader = await relayFor(t, { mostSends: 0, sendRecord: sender.sendRecord, intended: null }); // it needs no purpose
  assert.equal(wordOf(await send(reader.relay, T1)), 'send_budget_spent');
  assert.equal(reader.got.length, 0);
});

test('Friendbot is asked once in the life of a record, which says so before the request arrives', async (t) => {
  const sendRecord = join(folderFor(t), 'sends.json');
  const address = FUNDED.publicKey();
  const seen = [];
  const answer = () => { seen.push(readSendRecord(sendRecord).friendbot); return { status: 400, body: '{"detail":"not now"}' }; };
  const first = await relayFor(t, { sendRecord, answer });
  assert.deepEqual(await askFriendbot(first.relay, address), { status: 400, body: '{"detail":"not now"}' }, 'its own answer, whatever it is');
  assert.deepEqual(first.got.map(({ method, path, body }) => [method, path, body]), [['GET', `/friendbot?addr=${address}`, '']]);
  assert.deepEqual(seen, [true]);
  assert.equal(wordOf(await askFriendbot(first.relay, address)), 'friendbot_asked_already');
  await first.relay.close();

  const second = await relayFor(t, { sendRecord });
  assert.equal(wordOf(await askFriendbot(second.relay)), 'friendbot_asked_already');
  assert.equal(second.got.length, 0);
  assert.deepEqual(readSendRecord(sendRecord), { sends: 0, friendbot: true, sent: [] });
});

test('with mayAskFriendbot false every request for it is refused, and nothing is written down', async (t) => {
  const { relay, got, sendRecord } = await relayFor(t, { mayAskFriendbot: false });
  assert.equal(wordOf(await askFriendbot(relay)), 'friendbot_not_in_this_run');
  assert.equal(got.length, 0);
  assert.equal(existsSync(sendRecord), false);
});

test('a method outside the list, a batch, what is no call, an oversized body and an unknown path are refused, and nothing leaves', async (t) => {
  const { relay, got, sendRecord } = await relayFor(t);
  const refused = [
    [{ body: call('getLatestLedger') }, 400, 'method'],
    [{ body: call('getEvents') }, 400, 'method'],
    [{ body: `[${call('getHealth')}]` }, 400, 'batch'],
    [{ body: 'not json' }, 400, 'not_json'],
    [{ body: '"getHealth"' }, 400, 'not_a_call'],
    [{ body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', more: 1 }) }, 400, 'member'],
    [{ body: call('sendTransaction', { transaction: 'A'.repeat(RELAY_LIMITS.callBytes) }) }, 413, 'call_too_large'],
    [{ path: '/other', body: call('getHealth') }, 404, 'path'],
    [{ path: '/?a=1', body: call('getHealth') }, 404, 'path'],
    [{ method: 'GET' }, 404, 'path'],
    [{ method: 'GET', path: '/friendbot' }, 404, 'path'],
    [{ method: 'POST', path: `/friendbot?addr=${Keypair.random().publicKey()}` }, 404, 'path'],
  ];
  for (const [request, status, word] of refused) {
    const answer = await ask(relay, request);
    assert.deepEqual([answer.status, wordOf(answer)], [status, word]);
  }
  assert.equal(got.length, 0);
  assert.equal(existsSync(sendRecord), false, 'none of them was counted');
  assert.equal(relay.counts().refused, refused.length);
});

test('an address that is no public key does not reach Friendbot and does not use its one request up', async (t) => {
  const { relay, got, sendRecord } = await relayFor(t);
  const good = Keypair.random().publicKey();
  const otherLast = `${good.slice(0, -1)}${good.endsWith('A') ? 'B' : 'A'}`; // its checksum is wrong now
  assert.equal(wordOf(await askFriendbot(relay, otherLast)), 'not_a_public_key');
  for (const address of [good.toLowerCase(), good.slice(1), `${good}&more=1`]) {
    assert.equal(wordOf(await askFriendbot(relay, address)), 'path');
  }
  assert.equal(got.length, 0);
  assert.equal(existsSync(sendRecord), false);
});

test('a request that a page in a browser could make, or for another host than this address, is refused', async (t) => {
  const { relay, got } = await relayFor(t);
  for (const headers of [{ origin: 'https://example.org' }, { host: 'example.org' }, { host: 'localhost' }]) {
    assert.equal(wordOf(await ask(relay, { body: call('getHealth'), headers })), 'not_a_program_of_this_computer');
  }
  assert.equal(got.length, 0);
});

test('a redirect is not followed, and an answer that is too late or too large is none', async (t) => {
  const elsewhere = await standIn(t);
  const { port } = elsewhere.upstream.rpc;
  const cases = [
    [{ status: 302, headers: { location: `http://127.0.0.1:${port}/` } }, {}],
    [{ never: true }, { answerMs: 50 }],
    [{ body: 'A'.repeat(200) }, { answerBytes: 100 }],
  ];
  for (const [answer, limits] of cases) {
    const { relay, got } = await relayFor(t, { answer: () => answer, limits: { ...RELAY_LIMITS, ...limits } });
    const heard = await ask(relay, { body: call('getHealth') });
    assert.deepEqual([heard.status, wordOf(heard)], [502, 'no_answer_from_testnet']);
    assert.equal(got.length, 1);
  }
  assert.equal(elsewhere.got.length, 0);
});

test('an answer that names another protocol than 30 is given back, and nothing passes after it', async (t) => {
  for (const [answer, ends] of [[network(30), false], [network('30'), false], [network(31), true], [network(29), true]]) {
    const { relay, got } = await relayFor(t, { answer: () => ({ body: answer }) });
    assert.deepEqual(await ask(relay, { body: call('getNetwork') }), { status: 200, body: answer });
    const next = await ask(relay, { body: call('getHealth') });
    assert.equal(next.status, ends ? 503 : 200);
    assert.equal(relay.counts().stopped, ends);
    assert.equal(got.length, ends ? 1 : 2);
    assert.equal((await ask(relay, { method: 'GET', path: '/health' })).status, ends ? 503 : 200);
  }
  // An error reports no protocol, so it ends nothing.
  const error = '{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"internal error"}}';
  const { relay } = await relayFor(t, { answer: () => ({ body: error }) });
  assert.equal((await ask(relay, { body: call('getNetwork') })).body, error);
  assert.equal(relay.counts().stopped, false);
});

test('/health says what this is, what was sent and what that can cost, and asks nobody', async (t) => {
  const { relay, got } = await relayFor(t, { mostSends: 5, mostBidStroops: 1000 });
  const health = async () => JSON.parse((await ask(relay, { method: 'GET', path: '/health' })).body);
  assert.deepEqual(await health(), { ok: true, kind: RELAY_KIND, sends: { used: 0, most: 5 }, bids: { used: 0, most: 1000 } });
  assert.equal(got.length, 0);
  for (const transaction of [T1, T1, T1]) await send(relay, transaction);
  const once = { ok: true, kind: 'novapass-keepsake-testnet-relay', sends: { used: 1, most: 5 }, bids: { used: 200, most: 1000 } };
  assert.deepEqual(await health(), once, 'transactions, not calls');
  await send(relay, T2);
  const { sends, bids } = await health();
  assert.deepEqual([sends, bids], [{ used: 2, most: 5 }, { used: 400, most: 1000 }]);
  assert.equal(got.length, 4);
  assert.equal((await ask(relay, { method: 'POST', path: '/health', body: '{}' })).status, 404);
});

test('it opens for Testnet\'s two hosts over TLS and, without TLS, for this computer alone', async (t) => {
  const sendRecord = join(folderFor(t), 'sends.json');
  const here = { host: '127.0.0.1', port: 9, path: '/' };
  const others = [
    { rpc: { ...TESTNET_RPC, host: 'example.org' } },
    { rpc: { ...TESTNET_RPC, port: 8443 } },
    { friendbot: { ...TESTNET_FRIENDBOT, host: 'example.org' } },
    { rpc: here, friendbot: here },
    { tls: false },
    { tls: false, rpc: here },
  ];
  for (const other of others) await assert.rejects(openJudgeRelay({ sendRecord, intended: INTENDED, ...other }), /two hosts over TLS and to nothing else/);
  // Opening asks nobody, so the real form can be opened here too.
  const relay = await openJudgeRelay({ sendRecord, intended: INTENDED });
  await relay.close();
  await relay.close(); // safe to call twice
  await assert.rejects(ask(relay, { body: call('getHealth') }), 'nobody listens any more');
});

test('a number of sends, a folder or a record out of its form does not open it', async (t) => {
  const folder = folderFor(t);
  const { upstream } = await standIn(t);
  const open = (sendRecord, more = {}) => openJudgeRelay({ ...upstream, sendRecord, intended: INTENDED, ...more });
  for (const mostSends of [-1, 51, 1.5, '3', null]) await assert.rejects(open(join(folder, 'a.json'), { mostSends }), /whole number from 0 to 50/);
  for (const mostBidStroops of [-1, 1.5, '3', Number.NaN]) await assert.rejects(open(join(folder, 'a.json'), { mostBidStroops }), /whole number of stroops/);
  for (const recordMustBeThere of ['true', 1, null]) await assert.rejects(open(join(folder, 'a.json'), { recordMustBeThere }), /true or false/);
  await assert.rejects(open('a.json'), /whole path/);
  await assert.rejects(open(join(folder, 'none', 'a.json')), /is not there/);

  const others = join(folder, 'others');
  mkdirSync(others);
  chmodSync(others, 0o755);
  await assert.rejects(open(join(others, 'a.json')), /no real folder of this user's own with mode 700/);
  symlinkSync(folder, join(folder, 'link'));
  assert.throws(() => checkPrivateFolder(join(folder, 'link'), 'It'), /no real folder/);
  assert.equal(checkPrivateFolder(join(folder, 'nothing'), 'It'), false);
  assert.equal(checkPrivateFolder(folder, 'It'), true);

  const one = { sha256: 'a'.repeat(64), first: '2026-01-01T00:00:00.000Z', times: 1, bidStroops: 200 };
  const holding = (...sent) => JSON.stringify({ version: 1, friendbot: false, sent });
  const right = join(folder, 'right.json');
  writeFileSync(right, holding(one), { mode: 0o600 });
  assert.deepEqual(readSendRecord(right), { sends: 1, friendbot: false, sent: [one] });
  const bad = [
    '', '[]', 'null', '{"version":2,"friendbot":false,"sent":[]}', '{"version":1,"sent":[]}', '{"version":1,"friendbot":false}',
    '{"version":1,"friendbot":false,"sends":1}', '{"version":1,"friendbot":false,"sent":{}}',
    holding(null), holding(one, one), holding({ ...one, sha256: 'A'.repeat(64) }), holding({ ...one, sha256: ['a'.repeat(64)] }),
    holding({ ...one, first: 'yesterday' }), holding({ ...one, first: '2026-13-01T00:00:00.000Z' }),
    holding({ ...one, times: 0 }), holding({ ...one, times: 22 }), holding({ ...one, times: '1' }),
    holding({ ...one, bidStroops: undefined }), holding({ ...one, bidStroops: 0 }), holding({ ...one, bidStroops: 1.5 }),
    holding({ ...one, bidStroops: '200' }), holding({ ...one, bidStroops: 2 ** 32 }),
    holding(...Array.from({ length: 51 }, (_, at) => ({ ...one, sha256: at.toString(16).padStart(64, '0') }))),
  ];
  for (const [index, words] of bad.entries()) {
    const file = join(folder, `bad-${index}.json`);
    writeFileSync(file, words, { mode: 0o600 });
    await assert.rejects(open(file), /not in its form/);
    assert.equal(readFileSync(file, 'utf8'), words);
  }
  const open644 = join(folder, 'open.json');
  writeFileSync(open644, holding());
  chmodSync(open644, 0o644);
  await assert.rejects(open(open644), /no plain file of this user's own with mode 600/);
  symlinkSync(open644, join(folder, 'linked.json'));
  await assert.rejects(open(join(folder, 'linked.json')), /is a link or cannot be opened/);
});

// ---------------------------------------------------------------- what an opening was made for

test('only a transaction of the named account, signed by it for Testnet, passes: anything else is not counted and does not leave', async (t) => {
  const { relay, got, sendRecord } = await relayFor(t);
  const inner = new Transaction(T1, Networks.TESTNET);
  const wrapped = TransactionBuilder.buildFeeBumpTransaction(ISSUER, '400', inner, Networks.TESTNET);
  wrapped.sign(ISSUER);
  const refused = {
    'another account\'s own, signed as it should be': { transaction: transactionOf({ source: STRANGER }) },
    'the account\'s, signed by somebody else': { transaction: transactionOf({ signers: [STRANGER] }) },
    'not signed': { transaction: transactionOf({ signers: [] }) },
    'signed for another network': { transaction: transactionOf({ networkPassphrase: Networks.PUBLIC }) },
    'its fee changed after it was signed': { transaction: changed(T1, (envelope) => envelope.tx().fee(201)) },
    'one signature more': { transaction: transactionOf({ signers: [ISSUER, STRANGER] }) },
    'the same signature twice': { transaction: transactionOf({ signers: [ISSUER, ISSUER] }) },
    'another hint on its signature': { transaction: changed(T1, (envelope) => envelope.signatures()[0].hint(Buffer.alloc(4))) },
    'wrapped to raise its fee': { transaction: wrapped.toXDR() },
    'no fee at all': { transaction: transactionOf({ fee: 0 }) },
    'spelled with a line end': { transaction: `${T1}\n` },
    'with another parameter': { transaction: T1, more: 1 },
    'no transaction': { transaction: 'T1' },
    'no text': { transaction: [T1] },
    'no parameters': {},
  };
  const word = { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'keepsake relay: not_an_intended_transaction' } };
  for (const [what, params] of Object.entries(refused)) {
    const answer = await ask(relay, { body: call('sendTransaction', params) });
    assert.deepEqual([answer.status, JSON.parse(answer.body)], [200, word], what);
  }
  assert.equal(wordOf(await ask(relay, { body: '{"jsonrpc":"2.0","id":1,"method":"sendTransaction"}' })), 'not_an_intended_transaction');
  assert.equal(got.length, 0);
  assert.equal(existsSync(sendRecord), false, 'none of them used up a place');
  assert.deepEqual(relay.counts().why, ['not_an_intended_transaction']);

  for (const transaction of [T1, T2, T3]) assert.equal((await send(relay, transaction)).body, EMPTY, 'all three places are still there');
  assert.equal(got.length, 3);
});

test('for the keepsakes, one call of `mint` on the named collection passes and nothing else that the issuer signed', async (t) => {
  const { relay, got, sendRecord } = await relayFor(t, { intended: MINTS });
  const account = { destination: STRANGER.publicKey(), startingBalance: '1' };
  const refused = {
    'another contract': [callOf('mint', { contract: OTHER_CONTRACT })],
    'another function': [callOf('transfer')],
    'two calls': [callOf('mint'), callOf('mint')],
    'a call for another account': [callOf('mint', { source: STRANGER.publicKey() })],
    'the program of a contract': [Operation.uploadContractWasm({ wasm: Buffer.from('a program') })],
    'a payment into a new account': [Operation.createAccount(account)],
  };
  for (const [what, operations] of Object.entries(refused)) {
    assert.equal(wordOf(await send(relay, transactionOf({ operations }))), 'not_an_intended_transaction', what);
  }
  assert.equal(got.length, 0);
  assert.equal(existsSync(sendRecord), false);
  assert.equal((await send(relay, transactionOf())).body, EMPTY);
  assert.equal(readSendRecord(sendRecord).sends, 1);
  assert.equal(wordOf(await askFriendbot(relay)), 'friendbot_not_in_this_run', 'no address is named for the faucet');
});

test('Friendbot is asked for the named address alone: another one is refused before it is counted, and the named one still has its request', async (t) => {
  const { relay, got, sendRecord } = await relayFor(t);
  const other = await askFriendbot(relay, STRANGER.publicKey());
  assert.deepEqual([other.status, wordOf(other)], [403, 'friendbot_for_another_address']);
  assert.equal(got.length, 0);
  assert.equal(existsSync(sendRecord), false);
  assert.equal((await askFriendbot(relay)).status, 200);
  assert.deepEqual(got.map(({ path }) => path), [`/friendbot?addr=${FUNDED.publicKey()}`]);
  assert.equal(readSendRecord(sendRecord).friendbot, true);
});

test('a relay that may send does not open without being told for whom, and what it was told cannot be changed afterwards', async (t) => {
  const sendRecord = join(folderFor(t), 'sends.json');
  const { upstream } = await standIn(t);
  const wrong = [
    null, undefined, {}, { ...INTENDED, signers: [] }, { ...INTENDED, signers: ISSUER.publicKey() }, { ...INTENDED, signers: ['G'] },
    { ...INTENDED, friendbot: undefined }, { ...INTENDED, friendbot: 'G' }, { ...MINTS, contract: ISSUER.publicKey() }, { ...MINTS, contract: undefined },
    { ...MINTS, contract: null }, { ...MINTS, call: null }, { ...MINTS, call: '' }, { ...MINTS, call: ['mint'] },
  ];
  for (const intended of wrong) await assert.rejects(openJudgeRelay({ ...upstream, sendRecord, intended }), /has to be told whose transactions/);

  const intended = { ...INTENDED, signers: [ISSUER.publicKey()] };
  const { relay, got } = await relayFor(t, { sendRecord, intended });
  intended.signers.push(STRANGER.publicKey());
  intended.friendbot = STRANGER.publicKey();
  assert.equal(wordOf(await send(relay, transactionOf({ source: STRANGER }))), 'not_an_intended_transaction');
  assert.equal(wordOf(await askFriendbot(relay, STRANGER.publicKey())), 'friendbot_for_another_address');
  assert.equal(got.length, 0);
});

// ---------------------------------------------------------------- the steps of the setup

test('a transaction that is recorded from an earlier step does not leave in the opening for the next one, not even as its first', async (t) => {
  const sendRecord = join(folderFor(t), 'sends.json');
  const [upload, deploy] = ['upload', 'deploy'].map((step) => transactionOf({ operations: operationsOf(step) }));
  const first = await relayFor(t, { sendRecord, intended: forStep('upload') });
  assert.equal((await send(first.relay, upload)).body, EMPTY);
  await first.relay.close();

  const held = readFileSync(sendRecord, 'utf8');
  const next = await relayFor(t, { sendRecord, intended: forStep('deploy') });
  const again = await send(next.relay, upload); // the very first thing that this opening is asked
  assert.deepEqual([again.status, wordOf(again)], [200, 'not_an_intended_transaction']);
  assert.equal(next.got.length, 0);
  assert.equal(readFileSync(sendRecord, 'utf8'), held);
  assert.equal((await send(next.relay, deploy)).body, EMPTY);
  assert.equal(wordOf(await send(next.relay, upload)), 'not_an_intended_transaction');
  assert.deepEqual(entriesOf(sendRecord, [upload, deploy]), [[1, 1], [2, 1]]);
  assert.deepEqual(next.got.map(({ body }) => JSON.parse(body).params.transaction), [deploy]);
});

test('an opening for one step passes the form of that step alone: no other step, no call of a contract, and nothing beside it', async (t) => {
  const [[create], [upload], [deploy]] = ['fund', 'upload', 'deploy'].map(operationsOf);
  const forAnother = (operation) => {
    const copy = xdr.Operation.fromXDR(operation.toXDR());
    copy.sourceAccount(callOf('mint', { source: STRANGER.publicKey() }).sourceAccount());
    return copy;
  };
  const authorized = (operation, entries) => {
    const copy = xdr.Operation.fromXDR(operation.toXDR());
    copy.body().invokeHostFunctionOp().auth(entries);
    return copy;
  };
  const [entry] = deploy.body().invokeHostFunctionOp().auth();
  const forms = {
    fund: [create, create], upload: [upload], deploy: [deploy], 'a call of a contract': [callOf('mint')],
    'one new account': [create], 'three new accounts': [create, create, create], 'a new account and an upload': [create, upload],
    'new accounts paid by another account': [create, forAnother(create)],
    'a payment': [1, 2].map(() => Operation.payment({ destination: STRANGER.publicKey(), asset: Asset.native(), amount: '1' })),
    'two uploads': [upload, upload], 'an upload for another account': [forAnother(upload)],
    'an upload with an authorization': [authorized(upload, [entry])], 'an upload and a creation': [upload, deploy],
    'two creations': [deploy, deploy], 'a creation for another account': [forAnother(deploy)],
    'a creation without its authorization': [authorized(deploy, [])], 'a creation with two': [authorized(deploy, [entry, entry])],
  };
  // The new accounts are paid by the account that the faucet funded. The other two steps are the issuer's.
  for (const [step, sender, other] of [['fund', FUNDED, ISSUER], ['upload', ISSUER, FUNDED], ['deploy', ISSUER, FUNDED]]) {
    const { relay, got, sendRecord } = await relayFor(t, { intended: forStep(step, { sender }) });
    const refused = [['the same, by the other account', transactionOf({ source: other, operations: forms[step] })]];
    for (const [what, operations] of Object.entries(forms)) if (what !== step) refused.push([what, transactionOf({ source: sender, operations })]);
    for (const [what, transaction] of refused) {
      assert.equal(wordOf(await send(relay, transaction)), 'not_an_intended_transaction', `${what}, for ${step}`);
    }
    assert.equal(got.length, 0);
    assert.equal(existsSync(sendRecord), false);
    assert.equal((await send(relay, transactionOf({ source: sender, operations: forms[step] }))).body, EMPTY, step);
    assert.equal(readSendRecord(sendRecord).sends, 1);
  }
});

test('with mayRepeat false nothing that is recorded leaves again and its entry stays, also after no answer; with true it passes', async (t) => {
  const sendRecord = join(folderFor(t), 'sends.json');
  const deploy = transactionOf({ operations: operationsOf('deploy') });
  const first = await relayFor(t, { sendRecord, intended: forStep('deploy'), answer: () => ({ status: 500 }) });
  assert.equal(wordOf(await send(first.relay, deploy)), 'no_answer_from_testnet');
  const held = readFileSync(sendRecord, 'utf8');
  const once = await relayFor(t, { sendRecord, intended: forStep('deploy'), mostSends: 1 });
  for (const { relay } of [first, once]) {
    const again = await send(relay, deploy);
    assert.deepEqual([again.status, wordOf(again)], [200, 'repeat_not_allowed']);
    assert.equal(relay.counts().repeats, 0);
  }
  assert.equal(readFileSync(sendRecord, 'utf8'), held);
  assert.deepEqual([first.got.length, once.got.length], [1, 0]);

  const repeating = await relayFor(t, { sendRecord, intended: forStep('deploy', { mayRepeat: true }), mostSends: 1 });
  assert.equal((await send(repeating.relay, deploy)).body, EMPTY);
  assert.deepEqual(entriesOf(sendRecord, [deploy]), [[1, 2]]);
  assert.equal(repeating.relay.counts().repeats, 1);
});

test('without its step or its word on repeats, with a step and a contract, or with neither of the two, it does not open', async (t) => {
  const folder = folderFor(t);
  const { upstream } = await standIn(t);
  const open = (intended) => openJudgeRelay({ ...upstream, sendRecord: join(folder, 'sends.json'), intended });
  const without = (name, from) => Object.fromEntries(Object.entries(from).filter(([key]) => key !== name));
  const wrong = [
    without('step', MINTS), without('step', forStep('upload')), without('mayRepeat', MINTS), without('mayRepeat', forStep('upload')),
    { ...MINTS, step: 'deploy' }, { ...forStep('deploy'), contract: COLLECTION }, { ...forStep('deploy'), call: 'mint' },
    { ...forStep('deploy'), step: null },
    ...['', 'mint', 'toString', ['fund'], true].map((step) => ({ ...forStep('fund'), step })),
    ...['false', 0, null].map((mayRepeat) => ({ ...forStep('fund'), mayRepeat })),
  ];
  for (const intended of wrong) await assert.rejects(open(intended), /has to be told whose transactions/, JSON.stringify(intended));
  for (const intended of [MINTS, ...['fund', 'upload', 'deploy'].map((step) => forStep(step))]) await (await open(intended)).close();
});

// ---------------------------------------------------------------- the bids

test('a transaction\'s bid is in the record before it arrives, and a new one that takes the sum above the bound is refused, also by the next relay', async (t) => {
  const sendRecord = join(folderFor(t), 'mints.json');
  const seen = [];
  const answer = () => { seen.push(readSendRecord(sendRecord).sent.map(({ bidStroops }) => bidStroops)); return {}; };
  const options = { sendRecord, mostSends: 10, mostBidStroops: 1000 };
  // Its two operations bid 300 each. What counts is the whole envelope's fee.
  const two = await relayFor(t, { ...options, answer, intended: forStep('fund', { mayRepeat: true }) });
  const costly = transactionOf({ fee: 300, operations: operationsOf('fund') });
  assert.equal((await send(two.relay, costly)).body, EMPTY);
  assert.deepEqual(seen, [[600]]);
  assert.equal((await send(two.relay, costly)).body, EMPTY, 'a repeat adds nothing');
  await two.relay.close();

  const first = await relayFor(t, { ...options, answer });
  const above = await send(first.relay, transactionOf({ fee: 401 }));
  assert.deepEqual([above.status, wordOf(above)], [200, 'bid_budget_spent']);
  assert.equal(readSendRecord(sendRecord).sends, 1, 'it is not counted');
  const last = transactionOf({ fee: 400 });
  assert.equal((await send(first.relay, last)).body, EMPTY, 'exactly up to the bound');
  assert.deepEqual(seen, [[600], [600], [600, 400]]);
  assert.equal(wordOf(await send(first.relay, transactionOf({ fee: 100 }))), 'bid_budget_spent');
  await first.relay.close();

  const second = await relayFor(t, options);
  assert.equal(wordOf(await send(second.relay, transactionOf({ fee: 100 }))), 'bid_budget_spent');
  assert.equal((await send(second.relay, last)).body, EMPTY);
  assert.equal(second.got.length, 1);
});

// ---------------------------------------------------------------- a record that is not there

test('with recordMustBeThere a record that is not there opens no relay, not even for reading, and none is made', async (t) => {
  const folder = folderFor(t);
  const sendRecord = join(folder, 'mints.json');
  const { upstream } = await standIn(t);
  const open = (mostSends) => openJudgeRelay({ ...upstream, sendRecord, recordMustBeThere: true, mostSends, intended: INTENDED });
  for (const mostSends of [0, 3]) await assert.rejects(open(mostSends), /^Error: The send record is not there/);
  assert.deepEqual(readdirSync(folder), []);
  makeEmpty(sendRecord);
  await (await open(3)).close();
});

test('a record that was there with nothing in it and is gone lets nothing be sent, not the first transaction either, and is not made again', async (t) => {
  for (const recordMustBeThere of [true, false]) {
    const sendRecord = join(folderFor(t), 'mints.json');
    makeEmpty(sendRecord);
    const { relay, got } = await relayFor(t, { sendRecord, recordMustBeThere });
    rmSync(sendRecord);
    assert.equal(wordOf(await send(relay, T1)), 'send_record_changed');
    assert.equal(wordOf(await askFriendbot(relay)), 'send_record_changed');
    const health = await ask(relay, { method: 'GET', path: '/health' });
    assert.deepEqual([health.status, wordOf(health)], [500, 'send_record_changed']);
    assert.equal(got.length, 0);
    assert.equal(existsSync(sendRecord), false);
    makeEmpty(sendRecord);
    assert.equal((await send(relay, T1)).body, EMPTY, 'put back, it is believed again');
  }
});

// ---------------------------------------------------------------- several processes, and what lies in the folder

test('while a record is locked nothing is counted and nothing leaves, and nobody but a person takes the lock away, however old it is', async (t) => {
  const { relay, got, sendRecord, upstream } = await relayFor(t);
  const lock = lockOf(sendRecord);
  writeFileSync(lock, '');
  utimesSync(lock, 0, 0);
  for (let time = 0; time < 2; time += 1) {
    assert.equal(wordOf(await send(relay, T1)), 'send_record_locked');
    assert.equal(wordOf(await askFriendbot(relay)), 'send_record_locked');
  }
  assert.equal(got.length, 0);
  assert.equal(existsSync(sendRecord), false);
  assert.equal(existsSync(lock), true);
  assert.equal((await ask(relay, { body: call('getHealth') })).status, 200, 'reads still pass');
  await assert.rejects(openJudgeRelay({ ...upstream, sendRecord, intended: INTENDED }), /locked by the file sends\.json\.lock beside it/);
  await (await openJudgeRelay({ ...upstream, sendRecord, mostSends: 0 })).close(); // one that sends nothing needs no lock

  rmSync(lock);
  assert.equal((await send(relay, T1)).body, EMPTY);
  assert.equal(existsSync(lock), false, 'its own lock is gone after each count');
});

test('the lock is held while a send is counted and is gone before the send arrives; a count that failed leaves none either', async (t) => {
  const folder = folderFor(t);
  const sendRecord = join(folder, 'sends.json');
  const seen = [];
  const { relay } = await relayFor(t, { sendRecord, answer: () => { seen.push(readdirSync(folder)); return {}; } });
  await send(relay, T1);
  assert.deepEqual(seen, [['sends.json']]);
  writeFileSync(sendRecord, 'not a record');
  assert.equal(wordOf(await send(relay, T2)), 'send_record_failed');
  assert.deepEqual(readdirSync(folder), ['sends.json']);
});

test('two relays in two processes on one record together pass no more than it allows, however their sends meet', async (t) => {
  const sendRecord = join(folderFor(t), 'mints.json');
  makeEmpty(sendRecord);
  const { got, upstream } = await standIn(t);
  const options = { ...upstream, sendRecord, recordMustBeThere: true, mostSends: 10, intended: MINTS };
  const program = `
    import { openJudgeRelay } from ${JSON.stringify(new URL('./judge-relay.mjs', import.meta.url).href)};
    console.log((await openJudgeRelay(JSON.parse(process.env.RELAY_OPTIONS))).url);
  `;
  const relays = await Promise.all([1, 2].map(async () => {
    const env = { ...process.env, RELAY_OPTIONS: JSON.stringify(options) };
    const child = spawn(process.execPath, ['--input-type=module', '-e', program], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    t.after(() => child.kill());
    const url = await new Promise((ready, failed) => {
      child.stdout.once('data', (line) => ready(String(line).trim()));
      child.once('exit', () => failed(new Error('a relay ended before it listened')));
    });
    return { url };
  }));
  // Twenty transactions for ten places, all at once. One that met the other relay's lock is sent again, to either of them.
  let waiting = Array.from({ length: 20 }, () => transactionOf());
  const outcomes = { passed: 0, send_budget_spent: 0 };
  for (let round = 0; waiting.length > 0; round += 1) {
    assert.ok(round < 500, 'the lock is held for moments');
    const heard = await Promise.all(waiting.map((transaction, at) => send(relays[(at + round) % 2], transaction)));
    const words = heard.map((answer) => wordOf(answer) ?? 'passed');
    waiting = waiting.filter((_, at) => words[at] === 'send_record_locked');
    for (const word of words) if (word !== 'send_record_locked') outcomes[word] = (outcomes[word] ?? 0) + 1;
  }
  assert.deepEqual(outcomes, { passed: 10, send_budget_spent: 10 });
  assert.equal(got.length, 10);
  // Every transaction that arrived is in the record.
  const arrived = got.map(({ body }) => createHash('sha256').update(JSON.stringify(JSON.parse(body).params)).digest('hex'));
  assert.deepEqual(readSendRecord(sendRecord).sent.map(({ sha256 }) => sha256).sort(), arrived.sort());
});

test('a file or a link that somebody prepared beside the record is neither written nor followed, and a write that fails leaves nothing behind', async (t) => {
  const folder = folderFor(t);
  const elsewhere = join(folderFor(t), 'elsewhere');
  writeFileSync(elsewhere, 'somebody else\'s');
  for (const [name, prepare] of [['file', (path) => writeFileSync(path, 'prepared')], ['link', (path) => symlinkSync(elsewhere, path)]]) {
    const sendRecord = join(folder, `${name}.json`);
    prepare(`${sendRecord}.next`);
    const { relay } = await relayFor(t, { sendRecord });
    assert.equal((await send(relay, T1)).body, EMPTY, name);
    assert.equal(readSendRecord(sendRecord).sends, 1);
    assert.equal(readFileSync(`${sendRecord}.next`, 'utf8'), name === 'file' ? 'prepared' : 'somebody else\'s');
  }
  assert.deepEqual(readdirSync(folder).sort(), ['file.json', 'file.json.next', 'link.json', 'link.json.next'], 'no file of the relay\'s own is left');
  assert.equal(statSync(join(folder, 'file.json')).mode & 0o7777, 0o600);

  // A file cannot take the name of a folder, so this write fails at its last step.
  const other = folderFor(t);
  mkdirSync(join(other, 'a-folder.json'));
  assert.throws(() => writeSendRecord(join(other, 'a-folder.json'), { friendbot: false, sent: [] }));
  assert.deepEqual(readdirSync(other), ['a-folder.json']);
});

// ---------------------------------------------------------------- the program

const PROGRAM_SETTINGS = {
  KEEPSAKE_RELAY_PORT: '24095', KEEPSAKE_RELAY_SEND_RECORD: '.rig/keepsake-testnet/mints.json', KEEPSAKE_RELAY_MOST_SENDS: '10',
  KEEPSAKE_RELAY_ISSUER: ISSUER.publicKey(), KEEPSAKE_RELAY_COLLECTION: COLLECTION, KEEPSAKE_RELAY_MINTS_STROOPS: '1000000000',
};

test('the program\'s settings: a port, a record of its own in this checkout\'s folder, two limits, the issuer and the collection', () => {
  const root = '/a/checkout';
  const right = {
    port: 24095, sendRecord: join(recordHomeOf(root), 'mints.json'), recordMustBeThere: true, mostSends: 10, mostBidStroops: 1_000_000_000,
    mayAskFriendbot: false, intended: MINTS,
  };
  assert.deepEqual(relayProgramSettings(PROGRAM_SETTINGS, root), right);
  assert.deepEqual(relayProgramSettings({ ...PROGRAM_SETTINGS, KEEPSAKE_RELAY_SEND_RECORD: right.sendRecord }, root), right, 'the whole path is the same');
  const wrong = {
    KEEPSAKE_RELAY_PORT: [undefined, '', '0', '1023', '65536', '80a', ' 24095', '-1'],
    KEEPSAKE_RELAY_SEND_RECORD: [
      undefined, '', '/tmp/mints.json', 'mints.json', '.rig/mints.json', '.rig/keepsake-testnet', '.rig/keepsake-testnet/deeper/mints.json',
      '.rig/keepsake-testnet/../mints.json', '.rig/keepsake-testnet/mints', `.rig/keepsake-testnet/${SETUP_RECORD}`,
    ],
    KEEPSAKE_RELAY_MOST_SENDS: [undefined, '', '0', '51', '1.5', 'many'],
    KEEPSAKE_RELAY_ISSUER: [undefined, '', 'G', COLLECTION, ISSUER.publicKey().toLowerCase(), `${ISSUER.publicKey()} `],
    KEEPSAKE_RELAY_COLLECTION: [undefined, '', 'C', ISSUER.publicKey(), COLLECTION.toLowerCase(), ` ${COLLECTION}`],
    KEEPSAKE_RELAY_MINTS_STROOPS: [undefined, '', '0', '-1', '1000000001', '10000000000', '1.5', '1e9', 'much'],
  };
  assert.deepEqual(Object.keys(wrong), Object.keys(PROGRAM_SETTINGS));
  for (const [name, values] of Object.entries(wrong)) {
    for (const value of values) {
      const { problem, ...rest } = relayProgramSettings({ ...PROGRAM_SETTINGS, [name]: value }, root);
      assert.match(problem ?? '', new RegExp(`^${name} .+\\.$`), `${name} as ${value}`);
      if (/^\S{5,}$/.test(value ?? '') && !name.endsWith('SEND_RECORD')) assert.equal(problem.includes(value), false, 'the value is not repeated');
      assert.deepEqual(rest, {});
    }
  }
});

test('the program ends with 1 and one sentence when a setting is missing and when its record is not there', () => {
  const run = (settings) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL('./judge-relay.mjs', import.meta.url))], {
      env: settings, encoding: 'utf8', timeout: 60_000,
    });
    return { status, stdout, stderr };
  };
  const missing = run({ ...PROGRAM_SETTINGS, KEEPSAKE_RELAY_ISSUER: undefined }); // it is not in the environment then
  assert.deepEqual([missing.status, missing.stdout], [1, '']);
  assert.match(missing.stderr, /^keepsake relay: KEEPSAKE_RELAY_ISSUER has to be .+\.\n$/);
  // A name that nobody made in this checkout's folder, whether or not the folder itself is there.
  const record = `.rig/keepsake-testnet/mints-${randomBytes(16).toString('hex')}.json`;
  const none = run({ ...PROGRAM_SETTINGS, KEEPSAKE_RELAY_SEND_RECORD: record });
  assert.deepEqual([none.status, none.stdout], [1, '']);
  assert.match(none.stderr, /^keepsake relay: The .*send record is not there.*\.\n$/);
  assert.equal(existsSync(fileURLToPath(new URL(`../../${record}`, import.meta.url))), false);
});
