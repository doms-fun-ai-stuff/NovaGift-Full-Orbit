// node --test scripts/pass-nft/reads-relay.test.mjs
// The reads-only relay against a stand-in for its one host: a server on this machine with a throwaway certificate and
// real TLS (tls-stand-in.mjs). No test here reaches a network. What they show: the script's calls pass, each at its
// place, and come back unchanged; every other thing is refused before it leaves the relay, with the stand-in's own
// count as the witness; and the first refusal or missing answer stops the run.
// Most tests give the relay a script that expects the very text they send, and send the run's ticket with it. So what
// refuses a call there is the rule that the test names, and not the script or the ticket.
// The last part is about the send mode, which has a list in the place of the script and a record of what was sent.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs, {
  appendFileSync, chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { openInsideListener } from './inside-listener.mjs';
import { SCRIPT_METHODS, TESTNET_PASSPHRASE, partOneScript } from './part-one-script.mjs';
import {
  LIMITS, READ_METHODS, ROOTS_FILE, RUN_LIMITS, SELF_NAMING, SEND_MODE_METHODS, TESTNET_FRIENDBOT, TESTNET_RPC, askSocket, checkCall,
  openReadsRelay, settingsRefused,
} from './reads-relay.mjs';
import { thisMachine, throwawayCertificate } from './tls-stand-in.mjs';

const NAME = 'rpc.stand-in.test';
const PLANTED = 'MARKER-that-must-be-in-no-log';
const TICKET = 'c5'.repeat(32); // the run's, in every test
const EMPTY_ANSWER = '{"jsonrpc":"2.0","id":1,"result":{}}';
process.umask(0o077); // as first-contact.mjs does before it opens the relay

let certificate;
let node; // the stand-in for the one host
let elsewhere; // a second server, which nothing may ever reach
let folder;
const seen = []; // every request that reached the stand-in
let gone = 0; // requests that ended at the stand-in before it had answered them
const elsewhereSeen = [];
let answerOf;
const open = []; // relays to close after each test

before(async () => {
  certificate = throwawayCertificate(NAME);
  node = https.createServer({ key: certificate.key, cert: certificate.cert }, (request, response) => {
    response.on('close', () => { if (!response.writableFinished) gone += 1; });
    const parts = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', () => {
      const bytes = Buffer.concat(parts);
      const got = { verb: request.method, path: request.url, headers: request.headers, bytes, body: bytes.toString('utf8') };
      seen.push(got);
      const { status, body, headers = {}, never = false } = answerOf(got);
      if (never) return;
      response.writeHead(status, headers);
      response.end(body);
    });
  });
  elsewhere = http.createServer((request, response) => { elsewhereSeen.push(request.url); response.end('{}'); });
  await Promise.all([node, elsewhere].map((server) => new Promise((ready) => { server.listen(0, '127.0.0.1', ready); })));
  folder = mkdtempSync(join(tmpdir(), 'reads-relay-test-'));
});
beforeEach(async () => {
  await Promise.all(open.splice(0).map((relay) => relay.close()));
  seen.length = 0;
  elsewhereSeen.length = 0;
  gone = 0;
  answerOf = () => ({ status: 200, body: EMPTY_ANSWER });
});
after(async () => {
  await Promise.all(open.map((relay) => relay.close()));
  for (const server of [node, elsewhere]) { server.closeAllConnections(); server.close(); }
  rmSync(folder, { recursive: true, force: true });
});

const call = (method, more = {}) => JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...more });
/** A script that expects these texts in this order, and wants nothing of the answers. */
const scriptOf = (texts) => ({ length: texts.length, expected: (index) => texts[index] ?? null, heard() {} });

let made = 0;
/**
 * A relay of its own for a test, with the stand-in as its one host unless the test says otherwise. `lines` is its log,
 * `kept` its second log, `stops` every word that onStop was called with. The script is one getHealth, or what is given.
 * Friendbot's host is the stand-in as well unless a test names another: no test can reach the real one by leaving it out.
 */
async function relayFor({
  host = NAME, trust = certificate.cert, roots, limits = {}, env = {}, script = [call('getHealth')], record, sends, target, friendbotTarget,
} = {}) {
  const socketFile = join(folder, `relay-${(made += 1)}.sock`);
  const lines = [];
  const kept = [];
  const stops = [];
  const standIn = { host, port: node.address().port, path: '/', lookup: thisMachine };
  const relay = await openReadsRelay({
    socketFile, phase: 'test', log: (line) => lines.push(line), record: record ?? ((line) => kept.push(line)),
    onStop: (word) => stops.push(word), ticket: TICKET, script: Array.isArray(script) ? scriptOf(script) : script, sends, env, trust, roots,
    target: target ?? standIn, friendbotTarget: friendbotTarget ?? standIn,
    limits: { ...LIMITS, ...limits },
  });
  open.push(relay);
  return { ...relay, socketFile, lines, kept, stops };
}

/** One request to the relay through its socket file, as the sandbox's adapter makes it. With `ticket` null it has none. */
const send = (socketFile, body, { verb = 'POST', path = '/', headers = {}, ticket = TICKET } = {}) =>
  new Promise((answered, failed) => {
    const all = { 'content-type': 'application/json', ...(ticket === null ? {} : { 'x-run-ticket': ticket }), ...headers };
    const request = http.request({ socketPath: socketFile, method: verb, path, headers: all }, (response) => {
      const parts = [];
      response.on('data', (part) => parts.push(part));
      response.on('end', () => answered({ status: response.statusCode, body: Buffer.concat(parts).toString('utf8') }));
    });
    request.on('error', failed);
    request.end(body);
  });

/**
 * Exactly these bytes on a connection of their own. Answers what came back until the connection was closed. `then` is
 * written when the first bytes of an answer are there; with `end` the caller hangs up after its bytes. Five seconds
 * without a byte end it from this side, so that a test fails and does not wait for ever.
 */
const raw = (socketFile, bytes, { then = null, end = false } = {}) =>
  new Promise((ended) => {
    let got = '';
    const connection = net.connect(socketFile, () => (end ? connection.end(bytes) : connection.write(bytes)));
    connection.setTimeout(5_000, () => { got += NOTHING_CAME; connection.destroy(); });
    connection.once('data', () => { if (then !== null) connection.write(then); });
    connection.on('data', (part) => { got += part; }).on('error', () => {}).on('close', () => ended(got));
  });
const TICKET_LINE = `X-Run-Ticket: ${TICKET}`;
/** What `raw` writes behind what it got when the relay did not close the connection itself. */
const NOTHING_CAME = ' (nothing for five seconds)';
/** The one framing that is taken, written by hand, with the lines of its head open to change. */
const plain = (body, { first = 'POST / HTTP/1.1', head = ['Host: relay', TICKET_LINE, `Content-Length: ${Buffer.byteLength(body)}`] } = {}) =>
  `${first}\r\n${head.map((line) => `${line}\r\n`).join('')}\r\n${body}`;

/** A line of the log without its time. */
const wordsOf = (line) => line.split(' ').slice(1).join(' ');
const lastWords = (lines) => wordsOf(lines.at(-1));
const until = async (holds, what) => {
  for (let turn = 0; turn < 500 && !holds(); turn += 1) await new Promise((later) => { setTimeout(later, 10); });
  assert.ok(holds(), `not in five seconds: ${what}`);
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** After a relay's first refusal: it was counted once and logged in these words, it stopped the run, and nothing was passed on. */
function refusedAtOnce(relay, words, what = words) {
  assert.equal(lastWords(relay.lines), `test ${words}`, what);
  assert.deepEqual(relay.counts, { passed: 0, refused: 1, unanswered: 0, cancelled: 0 }, what);
  assert.deepEqual(relay.stops, [words.split(' ').at(-1)], what);
  assert.equal(seen.length, 0, `${what}: it never reached the node`);
}

// ------------------------------------------------------------------ what passes

test('the six reads are the chain tool\'s six, and the one host and the one root file are the plan\'s', () => {
  const [, list] = /const READS = new Set\(\[([^\]]+)\]\)/.exec(readFileSync(new URL('./chain/keyless.mjs', import.meta.url), 'utf8'));
  const theTools = [...list.matchAll(/'([A-Za-z]+)'/g)].map(([, name]) => name);
  assert.equal(theTools.length, 6);
  assert.deepEqual([...READ_METHODS].sort(), theTools.sort());
  assert.ok(!READ_METHODS.includes('sendTransaction'));
  assert.deepEqual(TESTNET_RPC, { host: 'soroban-testnet.stellar.org', port: 443, path: '/' });
  assert.equal(ROOTS_FILE, '/etc/ssl/certs/ca-certificates.crt');
  assert.ok(Object.isFrozen(TESTNET_RPC) && Object.isFrozen(READ_METHODS) && Object.isFrozen(LIMITS));
});

test('each of the six passes to the one host, and its answer comes back byte for byte', async () => {
  const texts = READ_METHODS.map((method) => call(method, method === 'getHealth' ? {} : { params: { hash: 'ab'.repeat(32) } }));
  const relay = await relayFor({ script: texts });
  const odd = '{ "jsonrpc":"2.0", "id":1,\n  "result": { "status" : "healthy", "n": 1e3, "text": "\\u00e9" } }'; // not as this program would write it
  answerOf = () => ({ status: 200, body: odd, headers: { 'content-type': 'application/json', 'set-cookie': 'a=b', location: 'http://127.0.0.1:1/' } });
  for (const [index, method] of READ_METHODS.entries()) {
    assert.deepEqual(await send(relay.socketFile, texts[index]), { status: 200, body: odd }, method);
    assert.equal(lastWords(relay.lines), `test ${method} passed answered`);
  }
  assert.equal(seen.length, 6);
  for (const [index, got] of seen.entries()) {
    assert.equal(got.verb, 'POST');
    assert.equal(got.path, '/');
    assert.equal(got.headers.host, `${NAME}:${node.address().port}`);
    assert.equal(got.body, texts[index], 'the host receives what was sent, byte for byte');
  }
  assert.deepEqual(relay.counts, { passed: 6, refused: 0, unanswered: 0, cancelled: 0 });
  assert.deepEqual(relay.stops, []);
});

test('`params: null`, as the library writes a call without parameters, passes as it is', async () => {
  const text = '{"jsonrpc":"2.0","id":1,"method":"getNetwork","params":null}';
  const relay = await relayFor({ script: [text] });
  assert.equal((await send(relay.socketFile, text)).status, 200);
  assert.deepEqual(seen.map(({ body }) => body), [text]);
});

test('a Host header that names another host changes nothing about where a call goes', async () => {
  const relay = await relayFor();
  const answer = await send(relay.socketFile, call('getHealth'), { headers: { host: `127.0.0.1:${elsewhere.address().port}` } });
  assert.equal(answer.status, 200);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].headers.host, `${NAME}:${node.address().port}`);
  assert.equal(elsewhereSeen.length, 0);
});

test('none of the caller\'s headers is passed on: the node receives the relay\'s own, the same with every call', async () => {
  const text = call('getHealth');
  const callers = [
    {},
    // Its own word in the library's exact shape: digits a caller has chosen are the caller's text too.
    { 'user-agent': 'axios/901.902.903', 'x-client-name': 'js-stellar-sdk', 'x-client-version': '904.905.906' },
    {
      'user-agent': PLANTED, 'x-client-name': PLANTED, 'x-client-version': PLANTED, accept: `text/${PLANTED}`, 'content-type': `text/${PLANTED}`,
      authorization: `Bearer ${PLANTED}`, cookie: PLANTED, 'x-forwarded-for': '203.0.113.9', 'x-anything': PLANTED,
    },
  ];
  const relay = await relayFor({ script: callers.map(() => text) });
  for (const headers of callers) assert.equal((await send(relay.socketFile, text, { headers })).status, 200);
  assert.equal(seen.length, 3);
  for (const { headers } of seen) {
    // "connection" is the transport's own word about the connection, whichever it is; it is nobody's text.
    assert.deepEqual(Object.fromEntries(Object.entries(headers).filter(([name]) => name !== 'connection')), {
      accept: 'application/json', 'content-length': String(text.length), 'content-type': 'application/json',
      host: `${NAME}:${node.address().port}`,
      'user-agent': 'axios/1.22.0', 'x-client-name': 'js-stellar-sdk', 'x-client-version': '14.6.1',
    });
  }
});

test('the three names that the relay gives itself are those of the installed library', () => {
  const versionOf = (name) => JSON.parse(readFileSync(new URL(`../../node_modules/${name}/package.json`, import.meta.url), 'utf8')).version;
  assert.deepEqual({ ...SELF_NAMING }, {
    'user-agent': `axios/${versionOf('axios')}`, 'x-client-name': 'js-stellar-sdk', 'x-client-version': versionOf('@stellar/stellar-sdk'),
  });
  assert.ok(Object.isFrozen(SELF_NAMING));
});

// ------------------------------------------------------------------ whose calls it takes

test('without the run\'s ticket the relay does not open, and no socket file is made', async () => {
  const socketFile = join(folder, 'no-ticket.sock');
  for (const ticket of [undefined, null, '', TICKET.slice(1), `${TICKET}0`, TICKET.toUpperCase(), `${TICKET}\n`, 'x'.repeat(64), [TICKET], Buffer.from(TICKET)]) {
    await assert.rejects(openReadsRelay({ socketFile, phase: 'test', log: () => {}, env: {}, trust: certificate.cert, script: scriptOf([]), ticket }), /needs the ticket of the run/);
    assert.equal(lstatSync(socketFile, { throwIfNoEntry: false }), undefined);
  }
});

test('a request without the run\'s ticket or with another is refused, stops the run and never reaches the node', async () => {
  for (const [what, ticket] of [
    ['none', null], ['an empty one', ''], ['another of the same length', 'c6'.repeat(32)], ['one that differs in its last digit', `${TICKET.slice(0, -1)}6`],
    ['a digit too few', TICKET.slice(1)], ['a digit too many', `${TICKET}0`], ['its digits as capitals', TICKET.toUpperCase()],
  ]) {
    const relay = await relayFor();
    const answer = await send(relay.socketFile, call('getHealth'), { ticket });
    assert.equal(answer.status, 403, what);
    assert.deepEqual(JSON.parse(answer.body), { error: 'refused_by_the_relay', reason: 'not_the_runs_caller' }, what);
    refusedAtOnce(relay, '- refused not_the_runs_caller', what);
    assert.equal((await send(relay.socketFile, call('getHealth'))).status, 503, 'the right one after it comes too late');
    assert.equal(seen.length, 0, `${what}: nothing reached the node`);
  }
  const twice = await relayFor(); // node reads the two as one text, which is longer than the ticket
  assert.match(await raw(twice.socketFile, plain(call('getHealth'), { head: ['Host: relay', TICKET_LINE, TICKET_LINE, `Content-Length: ${call('getHealth').length}`] })), /^HTTP\/1\.1 403 /);
  refusedAtOnce(twice, '- refused not_the_runs_caller', 'the right one, twice');
});

test('a request without the ticket is refused before its body is waited for', async () => {
  const relay = await relayFor();
  const said = await raw(relay.socketFile, plain('', { head: ['Host: relay', 'Content-Length: 50'] })); // and no byte of the fifty comes
  assert.match(said, /^HTTP\/1\.1 403 /);
  assert.ok(!said.includes(NOTHING_CAME), 'and the relay closed the connection itself: it did not wait for the body');
  refusedAtOnce(relay, '- refused not_the_runs_caller');
});

test('the ticket is passed on to nobody, and it is in neither log', async () => {
  const relay = await relayFor();
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 200);
  assert.equal((await send(relay.socketFile, call('getHealth'), { ticket: `${TICKET}0` })).status, 403);
  await relay.close();
  assert.equal(seen.length, 1);
  assert.ok(!JSON.stringify([seen[0].headers, seen[0].path, seen[0].body]).includes(TICKET), 'not at the node');
  assert.ok(relay.lines.length > 0 && relay.kept.length > 0);
  assert.ok(![...relay.lines, ...relay.kept].join('\n').includes(TICKET), 'not in a log');
});

// ------------------------------------------------------------------ what one call has to be

test('a send, any other method, a batch and whatever is no single call are refused and never reach the host', async () => {
  const cases = [
    [call('sendTransaction', { params: { transaction: PLANTED } }), 'sendTransaction refused method'],
    [call(`get${PLANTED}`), 'other refused method'],
    [call('getEvents'), 'other refused method'],
    [JSON.stringify({ jsonrpc: '2.0', id: 1 }), 'other refused method'],
    [JSON.stringify({ jsonrpc: '2.0', id: 1, method: ['getHealth'] }), 'other refused method'],
    [`[${call('getHealth')}]`, '- refused batch'],
    [`[${call('getHealth')},${call('sendTransaction')}]`, '- refused batch'],
    ['[]', '- refused batch'],
    [`${call('getHealth')} ${call('sendTransaction')}`, '- refused not_json'],
    ['not json', '- refused not_json'],
    ['', '- refused not_json'],
    [Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]), '- refused not_json'], // not UTF-8
    ['null', '- refused not_a_call'],
    ['"getHealth"', '- refused not_a_call'],
    [call('getHealth', { extra: 1 }), 'getHealth refused member'],
    ['{"jsonrpc":"2.0","id":1,"method":"getHealth","__proto__":{"method":"sendTransaction"}}', 'getHealth refused member'],
    [JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'getHealth' }), 'getHealth refused version'],
    [JSON.stringify({ id: 1, method: 'getHealth' }), 'getHealth refused version'],
    [JSON.stringify({ jsonrpc: '2.0', method: 'getHealth' }), 'getHealth refused id'],
    [JSON.stringify({ jsonrpc: '2.0', id: { a: 1 }, method: 'getHealth' }), 'getHealth refused id'],
    [JSON.stringify({ jsonrpc: '2.0', id: 'x'.repeat(65), method: 'getHealth' }), 'getHealth refused id'],
    [call('getTransaction', { params: ['ab'] }), 'getTransaction refused params'],
    [call('getTransaction', { params: 'ab' }), 'getTransaction refused params'],
  ];
  for (const [body, words] of cases) {
    const relay = await relayFor({ script: [String(body)] });
    const answer = await send(relay.socketFile, body);
    assert.equal(answer.status, 403, words);
    assert.deepEqual(JSON.parse(answer.body), { error: 'refused_by_the_relay', reason: words.split(' ').at(-1) });
    refusedAtOnce(relay, words);
  }
});

test('another verb, another path and an address of another host in the request line are refused', async () => {
  const there = `http://127.0.0.1:${elsewhere.address().port}/`;
  for (const [options, status, words] of [
    [{ verb: 'GET' }, 405, '- refused not_a_post'],
    [{ verb: 'PUT' }, 405, '- refused not_a_post'],
    [{ path: '/friendbot?addr=G' }, 404, '- refused path'],
    [{ path: '//' }, 404, '- refused path'],
    [{ path: there }, 404, '- refused path'],
  ]) {
    const relay = await relayFor();
    const answer = await send(relay.socketFile, options.verb === 'GET' ? undefined : call('getHealth'), options);
    assert.equal(answer.status, status, words);
    refusedAtOnce(relay, words, JSON.stringify(options));
  }
  assert.equal(elsewhereSeen.length, 0);
});

test('a call above its size is refused whole, and the host is not asked', async () => {
  const large = call('simulateTransaction', { params: { transaction: 'A'.repeat(5_000) } });
  const small = call('simulateTransaction', { params: { transaction: 'A'.repeat(1_000) } });
  const relay = await relayFor({ limits: { callBytes: 2_000 }, script: [large] });
  assert.equal((await send(relay.socketFile, large)).status, 413);
  refusedAtOnce(relay, '- refused call_too_large');

  const other = await relayFor({ limits: { callBytes: 2_000 }, script: [small] });
  assert.equal((await send(other.socketFile, small)).status, 200, 'one within the size passes');
  assert.equal(seen.length, 1);
  assert.equal(LIMITS.callBytes, 256 * 1024);
});

test('a member written twice is refused, whichever of the two would count', async () => {
  // A reader that takes the first spelling and one that takes the last would see two different calls.
  for (const [text, words] of [
    ['{"jsonrpc":"2.0","id":1,"method":"sendTransaction","method":"getHealth"}', 'getHealth refused not_as_written'],
    ['{"jsonrpc":"2.0","id":1,"method":"getHealth","method":"sendTransaction"}', 'sendTransaction refused method'],
    ['{"jsonrpc":"2.0","id":1,"id":1,"method":"getHealth"}', 'getHealth refused not_as_written'],
    ['{"jsonrpc":"2.0","id":1,"method":"getTransaction","params":{"hash":"aa","hash":"bb"}}', 'getTransaction refused not_as_written'],
  ]) {
    const relay = await relayFor({ script: [text] });
    assert.equal((await send(relay.socketFile, text)).status, 403);
    refusedAtOnce(relay, words, text);
  }
});

test('a call that means the script\'s call and is written in other bytes is refused', async () => {
  const right = '{"jsonrpc":"2.0","id":1,"method":"getTransaction","params":{"hash":"aa"}}';
  for (const other of [
    '{"jsonrpc":"2.0", "id":1,"method":"getTransaction","params":{"hash":"aa"}}', // white space
    `${right}\n`,
    `\ufeff${right}`, // a byte order mark, which the reader drops
    '{"id":1,"jsonrpc":"2.0","method":"getTransaction","params":{"hash":"aa"}}', // another order
    '{"jsonrpc":"2.0","id":1.0,"method":"getTransaction","params":{"hash":"aa"}}', // another number
    '{"jsonrpc":"2.0","id":1,"method":"getTransaction","params":{"hash":"\\u0061a"}}', // an escaped letter
  ]) {
    const relay = await relayFor({ script: [right] });
    assert.equal((await send(relay.socketFile, other)).status, 403);
    refusedAtOnce(relay, 'getTransaction refused not_as_written', JSON.stringify(other));
  }
  const relay = await relayFor({ script: [right] });
  assert.equal((await send(relay.socketFile, right)).status, 200, 'the script\'s own bytes pass');
});

test('a call nested deeper than the script\'s is refused, and one nested without end does not harm the relay', async () => {
  const right = '{"jsonrpc":"2.0","id":1,"method":"getTransaction","params":{"hash":"aa"}}';
  const deeper = await relayFor({ script: [right] });
  assert.equal((await send(deeper.socketFile, '{"jsonrpc":"2.0","id":1,"method":"getTransaction","params":{"hash":["aa"]}}')).status, 403);
  refusedAtOnce(deeper, 'getTransaction refused not_in_the_script');

  const endless = await relayFor({ script: [right] });
  const depth = 100_000;
  const answer = await send(endless.socketFile, `{"jsonrpc":"2.0","id":1,"method":"getTransaction","params":{"hash":${'['.repeat(depth)}${']'.repeat(depth)}}}`);
  assert.equal(answer.status, 403);
  // Which of the three it is depends on how deep node's own reader and writer go.
  assert.match(lastWords(endless.lines), /refused (not_json|not_as_written|not_in_the_script)$/);
  assert.equal(endless.stops.length, 1);
  assert.equal(seen.length, 0, 'it never reached the node');
  assert.equal((await send(endless.socketFile, right)).status, 503, 'the relay is still there, and the run is stopped');
});

test('checkCall by itself: what it lets through is written from four members and nothing else', () => {
  assert.deepEqual(checkCall(Buffer.from('{"params":{"keys":["a"]},"method":"getLedgerEntries","id":"7","jsonrpc":"2.0"}')), {
    call: { jsonrpc: '2.0', id: '7', method: 'getLedgerEntries', params: { keys: ['a'] } },
    method: 'getLedgerEntries',
  });
  assert.deepEqual(Object.keys(checkCall(Buffer.from(call('getHealth'))).call), ['jsonrpc', 'id', 'method']);
  for (const method of READ_METHODS) assert.equal(checkCall(Buffer.from(call(method))).refused, undefined);
  for (const method of ['sendTransaction', 'getEvents', 'getFeeStats', 'getVersionInfo', 'getTransactions', 'getLedgers', 'gethealth', 'getHealth ', '']) {
    assert.equal(checkCall(Buffer.from(call(method))).refused, 'method', method);
  }
});

// ------------------------------------------------------------------ the script

test('without a script the relay does not open, and no socket file is made', async () => {
  const socketFile = join(folder, 'no-script.sock');
  for (const script of [undefined, null, {}, { length: 1 }, { ...scriptOf([]), length: undefined }, { ...scriptOf([]), heard: undefined }]) {
    await assert.rejects(openReadsRelay({ socketFile, phase: 'test', log: () => {}, env: {}, trust: certificate.cert, ticket: TICKET, script }), /needs the script of the run/);
    assert.equal(lstatSync(socketFile, { throwIfNoEntry: false }), undefined);
  }
});

test('the script\'s calls pass in their order, and there is no call after the last', async () => {
  const texts = SCRIPT_METHODS.map((method, index) => call(method, { params: { place: index } }));
  assert.equal(texts.length, 10);
  const relay = await relayFor({ script: texts });
  for (const text of texts) assert.equal((await send(relay.socketFile, text)).status, 200, text);
  assert.deepEqual(seen.map(({ body }) => body), texts);
  assert.equal((await send(relay.socketFile, texts.at(-1))).status, 403, 'the last one again would be an eleventh');
  assert.equal(lastWords(relay.lines), 'test simulateTransaction refused not_in_the_script');
  assert.equal(seen.length, 10, 'it never reached the node');
  assert.deepEqual(relay.counts, { passed: 10, refused: 1, unanswered: 0, cancelled: 0 });
  assert.deepEqual(relay.stops, ['not_in_the_script']);
});

test('a script that would answer beyond its own length is not asked there', async () => {
  const relay = await relayFor({ script: { length: 1, expected: () => call('getHealth'), heard() {} } });
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 200);
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 403);
  assert.equal(lastWords(relay.lines), 'test getHealth refused not_in_the_script');
  assert.equal(seen.length, 1, 'the second never reached the node');
});

test('a call of the script at another place is refused', async () => {
  const relay = await relayFor({ script: [call('getNetwork'), call('getHealth'), call('getLatestLedger')] });
  assert.equal((await send(relay.socketFile, call('getNetwork'))).status, 200);
  assert.equal((await send(relay.socketFile, call('getLatestLedger'))).status, 403);
  assert.equal(lastWords(relay.lines), 'test getLatestLedger refused not_in_the_script');
  assert.deepEqual(seen.map(({ body }) => body), [call('getNetwork')], 'it never reached the node');
  assert.deepEqual(relay.stops, ['not_in_the_script']);
});

test('the script hears each answer, byte for byte, before the caller has it', async () => {
  const order = [];
  const texts = [call('getHealth'), call('getNetwork')];
  const relay = await relayFor({ script: { ...scriptOf(texts), heard: (index, answer) => order.push(`heard ${index}: ${answer.toString('utf8')}`) } });
  const answers = ['{ "first" : "\\u00e9" }', '{"second":2}\n'];
  answerOf = () => ({ status: 200, body: answers[seen.length - 1] });
  for (const text of texts) order.push(`caller: ${(await send(relay.socketFile, text)).body}`);
  assert.deepEqual(order, [`heard 0: ${answers[0]}`, `caller: ${answers[0]}`, `heard 1: ${answers[1]}`, `caller: ${answers[1]}`]);
});

test('an answer that did not arrive whole or was no 200 is not given to the script', async () => {
  const heard = [];
  const relay = await relayFor({ script: { ...scriptOf([call('getHealth')]), heard: (index) => heard.push(index) } });
  answerOf = () => ({ status: 500, body: EMPTY_ANSWER });
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 502);
  assert.equal(seen.length, 1);
  assert.deepEqual(heard, []);
});

test('an answer that the script does not take stops the run: the caller still has it, and the next call never reaches the node', async () => {
  const texts = [call('getNetwork'), call('getHealth')];
  const relay = await relayFor({ script: { ...scriptOf(texts), heard: () => 'network_not_as_expected' } });
  assert.deepEqual(await send(relay.socketFile, texts[0]), { status: 200, body: EMPTY_ANSWER });
  assert.deepEqual(relay.lines.slice(-2).map(wordsOf), ['test getNetwork passed answered', 'test - stopped answer_not_as_expected']);
  assert.deepEqual(relay.stops, ['answer_not_as_expected']);
  assert.equal((await send(relay.socketFile, texts[1])).status, 503);
  assert.equal(lastWords(relay.lines), 'test - refused run_stopped');
  assert.equal(seen.length, 1, 'it never reached the node');
  assert.deepEqual(relay.counts, { passed: 1, refused: 1, unanswered: 0, cancelled: 0 });
  assert.deepEqual(relay.stops, ['answer_not_as_expected'], 'called once');
});

/** The real script, on made-up bytes, for protocol 30. Two of them made from the same bytes say the same. */
const madeUp = () => partOneScript({
  source: Buffer.alloc(32, 1), salt: Buffer.alloc(32, 2), program: Buffer.from('\0asm and no more'), protocol: '30',
});
/** What a node on Testnet answers to a getNetwork. */
const networkAnswer = (protocolVersion = 30) =>
  JSON.stringify({ jsonrpc: '2.0', id: 1, result: { passphrase: TESTNET_PASSPHRASE, protocolVersion } });
/** The stand-in as such a node: the expected network at calls one and five, and what `others` says at every other place. */
const onTestnet = (others = () => EMPTY_ANSWER) => () => {
  const index = seen.length - 1;
  return { status: 200, body: index === 0 || index === 4 ? networkAnswer() : others(index) };
};

test('the real script: its nine fixed calls pass in order, and the simulation is refused while the ledger\'s clock was not heard', async () => {
  answerOf = onTestnet();
  const relay = await relayFor({ script: madeUp() });
  const fixed = Array.from({ length: 9 }, (none, index) => madeUp().expected(index));
  for (const text of fixed) assert.equal((await send(relay.socketFile, text)).status, 200, text); // answers without a clock
  const other = madeUp();
  // A text for the simulation as it would be after a clock: the relay's own script has heard none, so it has no such text.
  other.heard(8, Buffer.from('{"jsonrpc":"2.0","id":1,"result":{"latestLedgerCloseTime":"1700000000"}}'));
  assert.equal(typeof other.expected(9), 'string');
  assert.equal((await send(relay.socketFile, other.expected(9))).status, 403);
  assert.equal(lastWords(relay.lines), 'test simulateTransaction refused not_in_the_script');
  assert.deepEqual(seen.map(({ body }) => body), fixed, 'the simulation never reached the node');
});

test('the real script: the simulation passes once the ninth answer carried the clock, only with that clock, and once', async () => {
  const withClock = '{"jsonrpc":"2.0","id":1,"result":{"latestLedgerCloseTime":"1700000000"}}';
  answerOf = onTestnet((index) => (index === 8 ? withClock : EMPTY_ANSWER));
  const simulationAt = (answer) => { const one = madeUp(); one.heard(8, Buffer.from(answer)); return one.expected(9); };
  const nine = async () => {
    const relay = await relayFor({ script: madeUp() });
    for (let index = 0; index < 9; index += 1) assert.equal((await send(relay.socketFile, madeUp().expected(index))).status, 200);
    return relay;
  };
  const right = await nine();
  const text = simulationAt(withClock);
  assert.equal((await send(right.socketFile, text)).status, 200);
  assert.equal(seen.length, 10);
  assert.equal(seen[9].body, text);
  assert.equal((await send(right.socketFile, text)).status, 403, 'a second simulation');
  assert.equal(seen.length, 10, 'it never reached the node');

  seen.length = 0;
  const late = await nine();
  assert.equal((await send(late.socketFile, simulationAt(withClock.replace('1700000000', '1700000001')))).status, 403);
  assert.equal(seen.length, 9, 'a simulation with another time limit never reached the node');
});

test('the real script: when the fifth answer names another protocol, the sixth call never reaches the node', async () => {
  const other = networkAnswer(29);
  answerOf = () => ({ status: 200, body: [networkAnswer(), EMPTY_ANSWER, EMPTY_ANSWER, EMPTY_ANSWER, other][seen.length - 1] });
  const relay = await relayFor({ script: madeUp() });
  for (let index = 0; index < 4; index += 1) assert.equal((await send(relay.socketFile, madeUp().expected(index))).status, 200);
  assert.deepEqual(relay.stops, []);
  assert.deepEqual(await send(relay.socketFile, madeUp().expected(4)), { status: 200, body: other }, 'the fifth answer is given back as it is');
  assert.deepEqual(relay.stops, ['answer_not_as_expected']);
  assert.equal((await send(relay.socketFile, madeUp().expected(5))).status, 503);
  assert.equal(seen.length, 5, 'the sixth never reached the node');
  assert.deepEqual(relay.counts, { passed: 5, refused: 1, unanswered: 0, cancelled: 0 });
});

// ------------------------------------------------------------------ one refusal, one missing answer: the run is over

test('after any one refusal the right call is refused too, and onStop was called once, with the first word', async () => {
  const right = call('getHealth');
  for (const [first, word] of [
    [(file) => send(file, right, { verb: 'PUT' }), 'not_a_post'],
    [(file) => send(file, right, { path: '/other' }), 'path'],
    [(file) => send(file, right, { ticket: null }), 'not_the_runs_caller'],
    [(file) => send(file, 'x'.repeat(3_000)), 'call_too_large'],
    [(file) => send(file, 'not json'), 'not_json'],
    [(file) => send(file, call('sendTransaction')), 'method'],
    [(file) => send(file, call('getHealth', { extra: 1 })), 'member'],
    [(file) => send(file, `${right} `), 'not_as_written'],
    [(file) => send(file, call('getNetwork')), 'not_in_the_script'],
    [(file) => raw(file, plain(right, { head: ['Host: relay'] })), 'no_length'],
    [(file) => raw(file, 'CONNECT elsewhere:443 HTTP/1.1\r\nHost: elsewhere\r\n\r\n'), 'connect'],
    [(file) => raw(file, 'no http at all\r\n\r\n'), 'not_http'],
  ]) {
    const relay = await relayFor({ limits: { callBytes: 2_000 } });
    await first(relay.socketFile);
    assert.deepEqual(relay.stops, [word]);
    const after = await send(relay.socketFile, right);
    assert.equal(after.status, 503, word);
    assert.deepEqual(JSON.parse(after.body), { error: 'refused_by_the_relay', reason: 'run_stopped' });
    assert.equal(lastWords(relay.lines), 'test - refused run_stopped', word);
    await send(relay.socketFile, call('sendTransaction')); // refused without being looked at: no method is named
    assert.equal(lastWords(relay.lines), 'test - refused run_stopped', word);
    assert.deepEqual(relay.counts, { passed: 0, refused: 3, unanswered: 0, cancelled: 0 }, word);
    assert.deepEqual(relay.stops, [word], 'called once');
  }
  assert.equal(seen.length, 0, 'nothing reached the node');
});

test('a redirect is reported and not followed, any status but 200 is no answer, and either stops the run', async () => {
  const cases = [301, 302, 307, 308].map((status) => ({ status, body: '', headers: { location: `http://127.0.0.1:${elsewhere.address().port}/` } }));
  for (const status of [204, 400, 429, 500, 503]) cases.push({ status, body: status === 204 ? '' : `{"error":"${PLANTED}"}` });
  for (const reply of cases) {
    seen.length = 0;
    answerOf = () => reply;
    const relay = await relayFor({ script: [call('getHealth'), call('getHealth')] });
    assert.deepEqual(await send(relay.socketFile, call('getHealth')), { status: 502, body: '{"error":"no_answer_through_the_relay"}' });
    assert.equal(lastWords(relay.lines), `test getHealth passed status_${reply.status}`);
    assert.deepEqual(relay.stops, [`status_${reply.status}`]);
    assert.equal((await send(relay.socketFile, call('getHealth'))).status, 503, 'the next call of the script is refused');
    assert.equal(lastWords(relay.lines), 'test - refused run_stopped');
    assert.equal(seen.length, 1, 'and never reached the node');
    assert.deepEqual(relay.counts, { passed: 0, refused: 1, unanswered: 1, cancelled: 0 });
  }
  assert.equal(elsewhereSeen.length, 0, 'nobody went where the redirect pointed');
});

test('an answer above its size and an answer that does not come in time are cut off, and either stops the run', async () => {
  for (const [reply, word] of [
    [{ status: 200, body: `{"big":"${'B'.repeat(5_000)}"}` }, 'answer_too_large'],
    [{ never: true }, 'no_answer_in_time'],
  ]) {
    seen.length = 0;
    answerOf = () => reply;
    const relay = await relayFor({ limits: { answerBytes: 1_000, answerMs: 400 }, script: [call('getHealth'), call('getHealth')] });
    assert.equal((await send(relay.socketFile, call('getHealth'))).status, 502);
    assert.equal(lastWords(relay.lines), `test getHealth passed ${word}`);
    assert.deepEqual(relay.stops, [word]);
    assert.equal((await send(relay.socketFile, call('getHealth'))).status, 503);
    assert.equal(seen.length, 1, 'the next call never reached the node');
  }
  assert.deepEqual([LIMITS.answerBytes, LIMITS.answerMs], [2 * 1024 * 1024, 15_000]);
});

test('two calls at once: the second is not in turn, and it never reaches the node', async () => {
  answerOf = () => ({ never: true });
  const relay = await relayFor({ script: [call('getHealth'), call('getNetwork')] });
  const first = send(relay.socketFile, call('getHealth')).catch(() => null); // cut off when the relay closes
  await until(() => seen.length === 1, 'the first call is at the node');
  const second = await send(relay.socketFile, call('getNetwork'));
  assert.equal(second.status, 409);
  assert.equal(lastWords(relay.lines), 'test - refused not_in_turn');
  assert.deepEqual(relay.stops, ['not_in_turn']);
  assert.equal(seen.length, 1);
  await relay.close();
  assert.equal(await first, null);
  assert.deepEqual(relay.counts, { passed: 0, refused: 1, unanswered: 0, cancelled: 1 });
});

test('the run\'s outer number of calls holds too, whatever the script expects', async () => {
  const relay = await relayFor({ limits: { calls: 2 }, script: Array(3).fill(call('getHealth')) });
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 200);
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 200);
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 429);
  assert.equal(lastWords(relay.lines), 'test getHealth refused calls_used_up');
  assert.equal(seen.length, 2, 'the third never reached the node');
  assert.equal(LIMITS.calls, 60);
});

// ------------------------------------------------------------------ one request on a connection, framed by its length

test('the plain framing, written by hand, passes: what the next tests change is what is refused', async () => {
  const relay = await relayFor();
  assert.match(await raw(relay.socketFile, plain(call('getHealth'))), /^HTTP\/1\.1 200 /);
  assert.equal(seen.length, 1);
  assert.equal(relay.counts.refused, 0);
});

test('a request framed in any other way than by its length is refused', async () => {
  const text = call('getHealth');
  const length = `Content-Length: ${text.length}`;
  const chunk = `${text.length.toString(16)}\r\n${text}\r\n0\r\n\r\n`;
  for (const [bytes, word] of [
    [plain(chunk, { head: ['Host: relay', 'Transfer-Encoding: chunked'] }), 'transfer_encoding'],
    [plain(text, { head: ['Host: relay', length, 'Expect: 100-continue'] }), 'expect'],
    [plain(text, { head: ['Host: relay', length, 'Expect: anything'] }), 'expect'],
    [plain(text, { head: ['Host: relay', length, 'Upgrade: websocket'] }), 'upgrade'],
    [plain(text, { head: ['Host: relay', length, 'Connection: upgrade'] }), 'upgrade'],
    [plain('', { head: ['Host: relay'] }), 'no_length'],
    [plain(text, { head: [length] }), 'no_host'],
    [plain(text, { first: 'POST / HTTP/1.0', head: ['Host: relay', length] }), 'http_version'],
  ]) {
    const relay = await relayFor();
    const said = await raw(relay.socketFile, bytes);
    assert.match(said, /^HTTP\/1\.1 400 /, 'one answer, and no "100 Continue" before it');
    refusedAtOnce(relay, `- refused ${word}`, bytes);
  }
});

test('a transfer encoding other than chunked is refused, by the relay or by node\'s own reader', async () => {
  for (const encoding of ['gzip', 'identity', 'chunked, gzip']) {
    const relay = await relayFor();
    await raw(relay.socketFile, plain(call('getHealth'), { head: ['Host: relay', `Transfer-Encoding: ${encoding}`] }));
    assert.match(relay.stops.join(), /^(transfer_encoding|not_http)$/, encoding);
    assert.equal(relay.counts.refused, 1, encoding);
    assert.equal(seen.length, 0, 'it never reached the node');
  }
});

test('CONNECT and an upgrade get no tunnel and no answer: the connection is cut off', async () => {
  const text = call('getHealth');
  for (const [bytes, word] of [
    ['CONNECT soroban-testnet.stellar.org:443 HTTP/1.1\r\nHost: soroban-testnet.stellar.org:443\r\n\r\n', 'connect'],
    [`CONNECT 127.0.0.1:${elsewhere.address().port} HTTP/1.1\r\nHost: x\r\n\r\nGET / HTTP/1.1\r\nHost: x\r\n\r\n`, 'connect'],
    ['GET / HTTP/1.1\r\nHost: relay\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n', 'upgrade'],
    [plain(text, { head: ['Host: relay', `Content-Length: ${text.length}`, 'Connection: Upgrade', 'Upgrade: h2c'] }), 'upgrade'],
  ]) {
    const relay = await relayFor();
    assert.equal(await raw(relay.socketFile, bytes), '');
    refusedAtOnce(relay, `- refused ${word}`, bytes);
  }
  assert.equal(elsewhereSeen.length, 0);
});

test('two requests written at once on one connection: neither reaches the node', async () => {
  const relay = await relayFor({ script: [call('getHealth'), call('getNetwork')] });
  const said = await raw(relay.socketFile, plain(call('getHealth')) + plain(call('getNetwork')));
  assert.deepEqual(relay.stops, ['second_request']);
  assert.equal(seen.length, 0);
  assert.equal(relay.counts.passed, 0);
  assert.ok(!said.includes('HTTP/1.1 200'), 'and neither gets an answer of the node\'s');
});

test('a second request on a connection whose first is still out is refused', async () => {
  answerOf = () => ({ never: true });
  const relay = await relayFor({ script: [call('getHealth'), call('getNetwork')] });
  const connection = net.connect(relay.socketFile);
  connection.on('error', () => {});
  connection.write(plain(call('getHealth')));
  await until(() => seen.length === 1, 'the first call is at the node');
  connection.write(plain(call('getNetwork')));
  await until(() => relay.stops.length === 1, 'the relay stopped the run');
  assert.deepEqual(relay.stops, ['second_request']);
  assert.equal(relay.counts.refused, 1);
  assert.equal(seen.length, 1, 'the second never reached the node');
  connection.destroy();
});

test('a second request on a connection whose first was answered is not passed on', async () => {
  const relay = await relayFor({ script: [call('getHealth'), call('getNetwork')] });
  const said = await raw(relay.socketFile, plain(call('getHealth')), { then: plain(call('getNetwork')) });
  assert.equal(said.match(/HTTP\/1\.1 /g).length, 1, 'one answer, and the relay closed the connection with it');
  assert.equal(seen.length, 1, 'the second never reached the node');
  assert.equal(relay.counts.passed, 1);
  // It comes too late to be read by anybody, or it is read in the moment of closing and refused.
  assert.ok(relay.counts.refused === 0 || relay.stops[0] === 'second_request');
});

test('what node\'s own reader rejects is counted, stops the run and gets no answer', async () => {
  const text = call('getHealth');
  const length = `Content-Length: ${text.length}`;
  for (const [what, bytes, options] of [
    ['no HTTP at all', '\x16\x03\x01 not http at all\r\n\r\n'],
    ['a verb that does not exist', plain(text, { first: 'FETCH / HTTP/1.1' })],
    ['a header without a colon', plain(text, { head: ['Host: relay', 'no colon here', length] })],
    ['two lengths', plain(text, { head: ['Host: relay', length, 'Content-Length: 5'] })],
    ['a length that is no number', plain(text, { head: ['Host: relay', 'Content-Length: +5'] })],
    ['a head above its size', plain(text, { head: ['Host: relay', length, `X-Long: ${'a'.repeat(9_000)}`] })],
    ['a caller that hangs up in the middle of its call', plain(text.slice(0, 9), { head: ['Host: relay', TICKET_LINE, length] }), { end: true }],
  ]) {
    const relay = await relayFor();
    assert.equal(await raw(relay.socketFile, bytes, options), '', what);
    refusedAtOnce(relay, '- refused not_http', what);
  }
});

test('a caller that hangs up in the middle of its call is counted once, also in the closing line', async () => {
  const text = call('getHealth');
  const relay = await relayFor();
  await raw(relay.socketFile, plain(text.slice(0, 9), { head: ['Host: relay', TICKET_LINE, `Content-Length: ${text.length}`] }), { end: true });
  assert.deepEqual(await relay.close(), { why: 'closed', listenerClosed: true });
  assert.deepEqual(relay.lines.slice(2).map(wordsOf), ['test - refused not_http', 'test - closed passed_0_refused_1_unanswered_0_cancelled_0']);
  assert.equal(seen.length, 0, 'it never reached the node');
});

test('a call whose connection ends in some other way while its body is waited for is refused and counted once', async () => {
  // Neither the caller's hang-up nor an error that node's reader reports: the connection is ended on this side, from
  // outside the relay, while the body is still to come. The relay's own handler is the one that counts it then.
  const { createServer } = http;
  let server;
  http.createServer = (...words) => { server = createServer(...words); return server; };
  let relay;
  try {
    relay = await relayFor();
  } finally {
    http.createServer = createServer;
  }
  server.on('request', (request) => request.socket.destroy()); // after the relay's own listener has taken the request
  const text = call('getHealth');
  assert.equal(await raw(relay.socketFile, plain(text.slice(0, 9), { head: ['Host: relay', TICKET_LINE, `Content-Length: ${text.length}`] })), '');
  await until(() => relay.counts.refused > 0, 'the call is counted');
  refusedAtOnce(relay, '- refused not_http');
  assert.deepEqual(await relay.close(), { why: 'closed', listenerClosed: true });
  assert.deepEqual(relay.lines.slice(2).map(wordsOf), ['test - refused not_http', 'test - closed passed_0_refused_1_unanswered_0_cancelled_0']);
});

test('a length and a transfer encoding together are refused', async () => {
  const text = call('getHealth');
  const relay = await relayFor();
  await raw(relay.socketFile, plain(text, { head: ['Host: relay', `Content-Length: ${text.length}`, 'Transfer-Encoding: chunked'] }));
  assert.match(relay.stops.join(), /^(transfer_encoding|not_http)$/);
  assert.equal(relay.counts.refused, 1);
  assert.equal(seen.length, 0, 'it never reached the node');
});

test('a connection that is only opened and closed, as a start asks whether somebody listens, is no request', async () => {
  const relay = await relayFor();
  for (let turn = 0; turn < 3; turn += 1) assert.equal(await askSocket(relay.socketFile), 'answered');
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 200);
  assert.deepEqual(relay.counts, { passed: 1, refused: 0, unanswered: 0, cancelled: 0 });
  assert.deepEqual(relay.stops, []);
});

test('a fifth connection at once is refused and stops the run', async () => {
  const relay = await relayFor();
  const idle = Array.from({ length: 4 }, () => net.connect(relay.socketFile).on('error', () => {}));
  await Promise.all(idle.map((connection) => new Promise((ready) => { connection.once('connect', ready); })));
  assert.equal(await raw(relay.socketFile, ''), '');
  refusedAtOnce(relay, '- refused too_many_connections');
  for (const connection of idle) connection.destroy();
});

// ------------------------------------------------------------------ whom the relay trusts

/** A root file of the test's own, with this user as the owner it is to have. */
function rootsFile(name, content, mode = 0o600) {
  const file = join(folder, name);
  writeFileSync(file, content);
  chmodSync(file, mode);
  return { file, sha256: sha256(content), owner: process.getuid() };
}
const noFileMade = async (options, why) => {
  const next = join(folder, `relay-${made + 1}.sock`);
  await assert.rejects(relayFor({ trust: null, ...options }), why);
  assert.equal(lstatSync(next, { throwIfNoEntry: false }), undefined, 'no socket file was made');
};

test('the root file is what the relay trusts: a host that an authority in it vouches for is asked', async () => {
  const other = throwawayCertificate('another-authority.test');
  const roots = rootsFile('two-authorities.crt', Buffer.concat([other.cert, certificate.cert]));
  const relay = await relayFor({ trust: null, roots });
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 200);
  assert.equal(seen.length, 1);
  assert.equal(wordsOf(relay.lines[0]), `test - roots sha256_${roots.sha256}`, 'its first line names the file by its digest');
});

test('a certificate that no authority in the root file vouches for is refused before the call is sent', async () => {
  const roots = rootsFile('another-authority.crt', throwawayCertificate('another-authority.test').cert);
  const relay = await relayFor({ trust: null, roots });
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 502);
  assert.equal(lastWords(relay.lines), 'test getHealth passed certificate_refused');
  assert.deepEqual(relay.stops, ['certificate_refused']);
  assert.equal(seen.length, 0, 'the stand-in never saw the call');
});

test('a certificate for another name is refused before the call is sent', async () => {
  const relay = await relayFor({ host: 'another.stand-in.test' }); // the same server and a certificate that IS trusted here
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 502);
  assert.equal(lastWords(relay.lines), 'test getHealth passed certificate_refused');
  assert.equal(seen.length, 0);
});

test('with a digest that is not the root file\'s, or none, the relay does not open', async () => {
  const roots = rootsFile('right.crt', certificate.cert);
  await noFileMade({ roots: { ...roots, sha256: '0'.repeat(64) } }, /not the one whose SHA-256 was given/);
  for (const given of [undefined, '', 'x'.repeat(64), roots.sha256.toUpperCase(), roots.sha256.slice(1)]) {
    await noFileMade({ roots: { ...roots, sha256: given } }, /needs the SHA-256 of the root file/);
  }
  await noFileMade({ roots: undefined }, /needs the SHA-256 of the root file/);
});

test('a root file that is a link, that others can write, that is no plain file or that is above 1 MB is not taken', async () => {
  const roots = rootsFile('plain.crt', certificate.cert);
  const link = join(folder, 'link.crt');
  symlinkSync(roots.file, link);
  await noFileMade({ roots: { ...roots, file: link } }, /is a link or cannot be opened/);
  await noFileMade({ roots: { ...roots, file: join(folder, 'missing.crt') } }, /is a link or cannot be opened/);
  await noFileMade({ roots: { ...roots, file: folder } }, /no plain file of the system's own/);
  await noFileMade({ roots: rootsFile('group.crt', certificate.cert, 0o620) }, /others can write it/);
  await noFileMade({ roots: rootsFile('others.crt', certificate.cert, 0o602) }, /others can write it/);
  await noFileMade({ roots: rootsFile('large.crt', Buffer.alloc(1024 * 1024 + 1, 10)) }, /above 1 MB/);
});

test('a root file that is not root\'s is not taken when nobody says otherwise', { skip: process.getuid() === 0 && 'this test runs as root' }, async () => {
  const { file, sha256: digest } = rootsFile('mine.crt', certificate.cert);
  await noFileMade({ roots: { file, sha256: digest } }, /no plain file of the system's own/);
});

test('authorities that the caller gives are named as that in the log', async () => {
  const relay = await relayFor();
  assert.equal(wordsOf(relay.lines[0]), 'test - roots given_by_the_caller');
});

test('beside the caller\'s authorities the root file is read and checked all the same, and only the caller\'s are trusted', async () => {
  const roots = rootsFile('beside-the-callers.crt', throwawayCertificate('another-authority.test').cert); // it vouches for nobody here
  const trust = certificate.cert;
  await noFileMade({ trust, roots: { ...roots, sha256: '0'.repeat(64) } }, /not the one whose SHA-256 was given/);
  await noFileMade({ trust, roots: { ...roots, sha256: undefined } }, /needs the SHA-256 of the root file/);
  await noFileMade({ trust, roots: { ...roots, file: join(folder, 'missing-beside.crt') } }, /is a link or cannot be opened/);
  assert.equal(seen.length, 0);

  const relay = await relayFor({ trust, roots });
  assert.equal(wordsOf(relay.lines[0]), `test - roots sha256_${roots.sha256}_checked_and_the_callers_trust_used`);
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 200);
  assert.equal(seen.length, 1, 'the stand-in was reached, for which the root file does not vouch');

  // The other way round: the root file vouches for the stand-in and the caller's authority does not. It is not asked.
  const vouching = rootsFile('vouches-for-the-stand-in.crt', certificate.cert);
  const other = await relayFor({ trust: throwawayCertificate('another-authority.test').cert, roots: vouching });
  assert.equal(wordsOf(other.lines[0]), `test - roots sha256_${vouching.sha256}_checked_and_the_callers_trust_used`);
  assert.equal((await send(other.socketFile, call('getHealth'))).status, 502);
  assert.equal(lastWords(other.lines), 'test getHealth passed certificate_refused');
  assert.equal(seen.length, 1, 'the stand-in did not see that call: the root file\'s word counts for nothing beside the caller\'s');
});

test('a root file that holds no certificate, or one that node cannot read, does not open the relay', async () => {
  const block = (bytes) => `-----BEGIN CERTIFICATE-----\n${bytes.toString('base64')}\n-----END CERTIFICATE-----\n`;
  const noCertificate = block(Buffer.alloc(300, 7)); // the frame of one, and bytes inside that are none
  await noFileMade({ roots: rootsFile('nothing.crt', Buffer.from('authorities: none\n')) }, /holds no certificate/);
  await noFileMade({ roots: rootsFile('empty.crt', Buffer.alloc(0)) }, /holds no certificate/);
  await noFileMade({ roots: rootsFile('unreadable.crt', Buffer.from(noCertificate)) }, /node cannot read/);
  // One that is right does not carry one that is not: every block has to be read.
  await noFileMade({ roots: rootsFile('one-of-two.crt', Buffer.concat([certificate.cert, Buffer.from(noCertificate)])) }, /node cannot read/);
  assert.equal(seen.length, 0);
});

test('with a proxy or trust setting in the environment the relay does not start', async () => {
  const names = [
    'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'NODE_USE_ENV_PROXY', 'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS',
    'NODE_TLS_REJECT_UNAUTHORIZED', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_USE_SYSTEM_CA', 'OPENSSL_CONF',
  ];
  assert.equal(names.length, 12);
  for (const name of [...names, ...names.map((one) => one.toLowerCase())]) {
    assert.deepEqual(settingsRefused({ [name]: 'x' }), [name.toUpperCase()]);
    const last = made;
    await assert.rejects(relayFor({ env: { PATH: '/usr/bin', [name]: 'http://127.0.0.1:9' } }), /does not start/, name);
    assert.equal(lstatSync(join(folder, `relay-${last + 1}.sock`), { throwIfNoEntry: false }), undefined, 'no socket file was made');
  }
  assert.deepEqual(settingsRefused({ PATH: '/usr/bin', HOME: '/home/x', HTTPS_PROXY: '' }), []);
});

// ------------------------------------------------------------------ the two logs

test('the log: five words a line, from fixed lists, and nothing of a call or an answer in either log', async () => {
  answerOf = () => ({ status: 200, body: `{"result":"${PLANTED}"}` });
  const planted = JSON.stringify({ jsonrpc: '2.0', id: PLANTED, method: 'getTransaction', params: { hash: PLANTED } });
  const first = await relayFor({ script: [planted] });
  assert.equal((await send(first.socketFile, planted, { headers: { 'x-anything': PLANTED } })).status, 200);
  await send(first.socketFile, JSON.stringify({ jsonrpc: '2.0', id: 1, method: PLANTED, params: { [PLANTED]: PLANTED } }));
  const second = await relayFor();
  await send(second.socketFile, call('getHealth'), { path: `/${PLANTED}`, headers: { 'x-anything': PLANTED } });
  const third = await relayFor();
  await send(third.socketFile, PLANTED);
  for (const relay of [first, second, third]) await relay.close();

  assert.deepEqual(first.lines.map(wordsOf), [
    'test - roots given_by_the_caller',
    `test - opened ${NAME}:${node.address().port}`,
    'test getTransaction passed answered',
    'test other refused method',
    'test - closed passed_1_refused_1_unanswered_0_cancelled_0',
  ]);
  const shape = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z test (-|other|sendTransaction|get[A-Za-z]+|simulateTransaction) (roots|opened|passed|refused|stopped|closed) [A-Za-z0-9_.:-]+$/;
  for (const { lines } of [first, second, third]) for (const line of lines) assert.match(line, shape);
  const everything = [first, second, third].flatMap(({ lines, kept }) => [...lines, ...kept]).join('\n');
  assert.ok(!everything.includes(PLANTED) && !everything.includes('MARKER'));
});

test('the second log: every line of the first, and for each call passed on the digests of what the node received and said', async () => {
  const texts = [call('getHealth'), call('simulateTransaction', { params: { transaction: PLANTED } })];
  const answers = [EMPTY_ANSWER, `{"result":"${PLANTED}", "more": "\u00e9"}`];
  answerOf = () => ({ status: 200, body: answers[seen.length - 1] });
  const relay = await relayFor({ script: texts });
  for (const text of texts) await send(relay.socketFile, text);
  await relay.close();
  assert.equal(seen.length, 2);
  const digests = relay.kept.filter((line) => / (sent|heard) /.test(line));
  assert.deepEqual(digests.map(wordsOf), ['getHealth', 'simulateTransaction'].flatMap((method, index) => [
    `test ${method} sent sha256_${sha256(seen[index].bytes)}_bytes_${seen[index].bytes.length}`,
    `test ${method} heard sha256_${sha256(answers[index])}_bytes_${Buffer.byteLength(answers[index])}`,
  ]));
  assert.deepEqual(relay.kept.filter((line) => !digests.includes(line)), relay.lines, 'the other lines are the log\'s own, in its order');
  assert.ok(!relay.lines.some((line) => line.includes('sha256_')), 'and the first log has no digest');
  assert.ok(!relay.kept.join('\n').includes(PLANTED));
});

test('an answer that did not arrive whole has no digest in the second log', async () => {
  answerOf = () => ({ status: 500, body: '{}' });
  const relay = await relayFor();
  await send(relay.socketFile, call('getHealth'));
  assert.equal(seen.length, 1);
  assert.equal(relay.kept.filter((line) => / sent /.test(line)).length, 1);
  assert.equal(relay.kept.filter((line) => / heard /.test(line)).length, 0);
});

test('a call whose digest cannot be written down is not sent, and the run is stopped', async () => {
  const relay = await relayFor({ record: (line) => { if (/ sent /.test(line)) throw new Error('the disk is full'); } });
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 500);
  refusedAtOnce(relay, 'getHealth refused not_recorded');
  assert.deepEqual(relay.evidence, { failed: 1 });
});

test('a closing line that the second log did not take is counted as that, and closing answers and counts as ever', async () => {
  const relay = await relayFor({ record: (line) => { if (/ closed /.test(line)) throw new Error('the disk is full'); } });
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 200);
  assert.deepEqual(relay.evidence, { failed: 0 });
  assert.deepEqual(await relay.close(), { why: 'closed', listenerClosed: true });
  assert.deepEqual(relay.evidence, { failed: 1 });
  assert.deepEqual(relay.counts, { passed: 1, refused: 0, unanswered: 0, cancelled: 0 });
  assert.equal(lastWords(relay.lines), 'test - closed passed_1_refused_0_unanswered_0_cancelled_0');
});

test('what the second log did not take after the run was stopped is counted too', async () => {
  let full = false; // from the line after the first refusal on
  const relay = await relayFor({ record: (line) => { if (full) throw new Error('the disk is full'); full = / refused /.test(line); } });
  assert.equal((await send(relay.socketFile, call('sendTransaction'))).status, 403);
  assert.deepEqual(relay.stops, ['method']);
  assert.deepEqual(relay.evidence, { failed: 0 }, 'the first refusal was written down');
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 503);
  assert.deepEqual(relay.evidence, { failed: 1 });
  assert.deepEqual(await relay.close(), { why: 'closed', listenerClosed: true });
  assert.deepEqual(relay.evidence, { failed: 2 }, 'the closing line among them');
  assert.deepEqual(relay.counts, { passed: 0, refused: 2, unanswered: 0, cancelled: 0 });
  assert.deepEqual(relay.stops, ['method'], 'and the run was stopped once');
  assert.equal(seen.length, 0, 'nothing reached the node');
});

// ------------------------------------------------------------------ opening and closing

test('closing cancels a call that is still out at the node, and counts it before the counts are said', async () => {
  answerOf = () => ({ never: true });
  const relay = await relayFor();
  const caller = send(relay.socketFile, call('getHealth')).catch(() => null);
  await until(() => seen.length === 1, 'the call is at the node');
  assert.equal(gone, 0);
  assert.deepEqual(await relay.close(), { why: 'closed', listenerClosed: true });
  assert.deepEqual(relay.lines.slice(2).map(wordsOf), [
    'test getHealth passed cancelled',
    'test - closed passed_0_refused_0_unanswered_0_cancelled_1',
  ]);
  assert.deepEqual(relay.counts, { passed: 0, refused: 0, unanswered: 0, cancelled: 1 });
  assert.equal(await caller, null, 'the caller got no answer');
  await until(() => gone === 1, 'the stand-in saw the request end');
  assert.deepEqual(relay.stops, [], 'closing is no stop of the run');
});

test('a call that is still being read when the closing begins is refused, counted once and not sent, whether its body comes or not', async () => {
  // The moment between a call's head and its body cannot be met from outside. So this test takes hold of the relay's
  // own server as it is made, and begins the closing right after the relay has taken the head.
  const text = call('getHealth');
  for (const [what, bytes] of [
    ['the body in the same write as the head: it arrives when the closing has begun', plain(text)],
    ['a body of which the rest never comes', plain(text.slice(0, 9), { head: ['Host: relay', TICKET_LINE, `Content-Length: ${text.length}`] })],
  ]) {
    const { createServer } = http;
    let server;
    http.createServer = (...words) => { server = createServer(...words); return server; };
    let relay;
    try {
      relay = await relayFor();
    } finally {
      http.createServer = createServer;
    }
    let closing;
    server.on('request', () => { closing ??= relay.close(); });
    assert.equal(await raw(relay.socketFile, bytes), '', what);
    assert.deepEqual(await closing, { why: 'closed', listenerClosed: true }, what);
    assert.equal(seen.length, 0, `${what}: it never reached the node`);
    assert.deepEqual(relay.lines.slice(2).map(wordsOf), ['test - refused closing', 'test - closed passed_0_refused_1_unanswered_0_cancelled_0'], what);
    assert.deepEqual(relay.stops, ['closing'], `${what}: a call lost at the closing is a refusal like any other`);
  }
});

test('the socket file is the user\'s alone, and it is gone after closing', async () => {
  const relay = await relayFor();
  const found = lstatSync(relay.socketFile);
  assert.ok(found.isSocket());
  assert.equal(found.mode & 0o077, 0, 'no right for the group or for others');
  assert.deepEqual(await relay.close(), { why: 'closed', listenerClosed: true });
  assert.deepEqual(await relay.close(), { why: 'closed', listenerClosed: true }); // twice is once
  assert.equal(lstatSync(relay.socketFile, { throwIfNoEntry: false }), undefined);
  await assert.rejects(send(relay.socketFile, call('getHealth')), /ENOENT/);
});

/** A start on this name that has everything else it needs. */
const startOn = (socketFile) =>
  openReadsRelay({
    socketFile, phase: 'test', log: () => {}, env: {}, ticket: TICKET, script: scriptOf([]), trust: certificate.cert,
    target: { host: NAME, port: 1, path: '/' },
  });

test('one relay to a name: a second does not start, and the first is untouched by it', async () => {
  const relay = await relayFor();
  await assert.rejects(startOn(relay.socketFile), /A relay of this checkout is at work/);
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 200);
  assert.deepEqual(relay.stops, []);
});

test('a relay whose socket name no longer holds its own socket says that its listener was not closed', async () => {
  // Closing the listener removes whatever is under the name, so it is left. A caller must not take that for a closing.
  const moved = await relayFor();
  const aside = join(folder, 'moved-aside.sock');
  renameSync(moved.socketFile, aside);
  assert.deepEqual(await moved.close(), { why: 'closed', listenerClosed: false });
  assert.ok(lstatSync(aside).isSocket(), 'and what was moved aside is still there');
});

test('a plain file under the name stops the start and is untouched', async () => {
  const taken = join(folder, 'a-plain-file.sock');
  writeFileSync(taken, 'somebody\'s file');
  await assert.rejects(startOn(taken), /taken by something that is no socket/);
  assert.equal(readFileSync(taken, 'utf8'), 'somebody\'s file');
});

test('a killed run\'s socket file under the name stops the start and is not removed', async () => {
  // Made here by moving a listener's file aside: closing the listener then removes the old name only.
  const dead = join(folder, 'dead.sock');
  const moving = join(folder, 'dead-while-it-lived.sock');
  const listener = net.createServer();
  await new Promise((ready) => { listener.listen(moving, ready); });
  renameSync(moving, dead);
  await new Promise((closed) => { listener.close(closed); });
  assert.ok(lstatSync(dead).isSocket());
  await assert.rejects(startOn(dead), /left in \.rig by a run that was killed/);
  assert.ok(lstatSync(dead).isSocket(), 'it is still there');
});

test('it closes itself by its clock', async () => {
  const relay = await relayFor({ limits: { seconds: 1 } });
  await until(() => lstatSync(relay.socketFile, { throwIfNoEntry: false }) === undefined, 'the socket file is gone');
  await until(() => / closed_by_its_clock /.test(relay.lines.at(-1)), 'the closing line is written');
  assert.equal(lastWords(relay.lines), 'test - closed_by_its_clock passed_0_refused_0_unanswered_0_cancelled_0');
  assert.equal(LIMITS.seconds, 300);
});

test('it needs a plain phase name', async () => {
  for (const phase of [undefined, '', 'Part One', `x ${PLANTED}`, 'a'.repeat(30)]) {
    await assert.rejects(openReadsRelay({ socketFile: join(folder, 'never.sock'), phase, log: () => {}, env: {}, ticket: TICKET, script: scriptOf([]), trust: certificate.cert }), /needs a phase name/);
  }
});

// ------------------------------------------------------------------ the send mode: a list in the place of the script

const sendCall = (transaction = 'AAAA') => call('sendTransaction', { params: { transaction } });
/** A new folder that is closed to everybody else, and in it the whole path of a send record that is not there yet. */
const recordIn = () => join(mkdtempSync(join(folder, 'sends-')), 'sends.record');
/** A relay in the send mode, on a record of its own unless the test names one. What else is given goes to relayFor. */
async function sendingRelay({ file = recordIn(), most = 3, run, before, again, protocol, friendbotEver = false, friendbot, ...more } = {}) {
  const relay = await relayFor({ script: null, sends: { file, most, run, before, again, protocol, friendbotEver, friendbot }, ...more });
  return { ...relay, file };
}
const BEGUN = 'send-record 1 most 3 friendbot 0'; // the first line that sendingRelay's own settings give
/** The lines of a send record without their times. (The first has none.) */
const recorded = (file) => {
  const lines = readFileSync(file, 'utf8').split('\n');
  assert.equal(lines.pop(), '', 'its last line has its end');
  return lines.map((line, index) => (index === 0 ? line : wordsOf(line)));
};
const sendLine = (number, body) => `send ${number} sha256_${sha256(body)}_bytes_${Buffer.byteLength(body)}`;
const againLine = (number, pass) => `again ${number} ${pass}`;
const reasonOf = ({ body }) => JSON.parse(body).reason;
const ACCOUNT = `G${'B7'.repeat(27)}C`; // an address in its form, and nobody's
const FRIENDBOT_BEGUN = 'send-record 1 most 3 friendbot 1';
/** Friendbot's one request as inside-listener.mjs makes it: a GET with that listener's own headers and an empty body. */
const askFriendbot = (relay, { address = ACCOUNT, path = `/friendbot?addr=${address}`, verb = 'GET', ticket = TICKET, body = '' } = {}) =>
  send(relay.socketFile, body, { verb, path, ticket, headers: { host: 'relay', 'content-length': String(body.length) } });

/** A second stand-in for one test, with the same certificate: what reached it, and the target that leads there. `answer` may wait. */
async function anotherStandIn(t, answer = () => ({})) {
  const got = [];
  const server = https.createServer({ key: certificate.key, cert: certificate.cert }, (request, response) => {
    const parts = [];
    request.on('data', (part) => parts.push(part));
    request.on('end', async () => {
      const one = { verb: request.method, path: request.url, headers: request.headers, body: Buffer.concat(parts).toString('utf8') };
      got.push(one);
      const { status = 200, body = EMPTY_ANSWER, headers = {}, never = false } = await answer(one);
      if (never) return;
      response.writeHead(status, headers);
      response.end(body);
    });
  });
  await new Promise((ready) => { server.listen(0, '127.0.0.1', ready); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { got, target: { host: NAME, port: server.address().port, path: '/', lookup: thisMachine } };
}

test('the send mode\'s list is five reads and the send, without getLatestLedger; its second host and a long run\'s limits are fixed', () => {
  assert.deepEqual([...SEND_MODE_METHODS], ['getHealth', 'getNetwork', 'getLedgerEntries', 'getTransaction', 'simulateTransaction', 'sendTransaction']);
  assert.deepEqual(TESTNET_FRIENDBOT, { host: 'friendbot.stellar.org', port: 443, path: '/' });
  assert.deepEqual(RUN_LIMITS, { ...LIMITS, calls: 2000, seconds: 1800, connections: 16, friendbotMs: 25_000 });
  assert.deepEqual(Object.keys(LIMITS), ['callBytes', 'answerBytes', 'calls', 'answerMs', 'seconds'], 'the first contact\'s are as they were');
  for (const fixed of [SEND_MODE_METHODS, TESTNET_FRIENDBOT, RUN_LIMITS]) assert.ok(Object.isFrozen(fixed));
});

test('checkCall takes the list it is given, and the six reads when it is given none', () => {
  const text = Buffer.from(sendCall());
  assert.deepEqual(checkCall(text, SEND_MODE_METHODS), { call: JSON.parse(sendCall()), method: 'sendTransaction' });
  assert.deepEqual(checkCall(text), { refused: 'method', method: 'sendTransaction' });
  assert.deepEqual(checkCall(Buffer.from(call('getLatestLedger')), SEND_MODE_METHODS), { refused: 'method', method: 'getLatestLedger' });
  assert.equal(checkCall(Buffer.from(call('getLatestLedger'))).refused, undefined);
});

test('without `sends` a send is refused as ever, and so is Friendbot\'s request', async () => {
  const relay = await relayFor({ script: [sendCall()] });
  assert.equal((await send(relay.socketFile, sendCall())).status, 403);
  refusedAtOnce(relay, 'sendTransaction refused method');
  const other = await relayFor();
  assert.equal((await askFriendbot(other)).status, 405);
  refusedAtOnce(other, '- refused not_a_post');
});

test('in the send mode each of the six methods passes, in any order and more than once, and its answer comes back byte for byte', async () => {
  const relay = await sendingRelay();
  const odd = '{ "jsonrpc":"2.0", "id":1,\n  "error": { "n": 1e3, "text": "\\u00e9" } }'; // and nobody judges what it says
  answerOf = () => ({ status: 200, body: odd });
  const texts = [...SEND_MODE_METHODS].reverse().concat('getHealth', 'getHealth')
    .map((method) => call(method, method === 'getHealth' ? {} : { params: { hash: 'ab'.repeat(32) } }));
  for (const text of texts) assert.deepEqual(await send(relay.socketFile, text), { status: 200, body: odd }, text);
  assert.deepEqual(seen.map(({ body }) => body), texts);
  assert.deepEqual(relay.counts, { passed: 8, refused: 0, unanswered: 0, cancelled: 0 });
  assert.deepEqual(relay.stops, []);
  assert.deepEqual(recorded(relay.file), [BEGUN, sendLine(1, texts[0])], 'the send is counted and the reads are not');
});

test('in the send mode getLatestLedger and a method that is not on the list are refused and stop the run', async () => {
  for (const [method, words] of [
    ['getLatestLedger', 'getLatestLedger refused method'], ['getEvents', 'other refused method'], ['sendTransactions', 'other refused method'],
  ]) {
    const relay = await sendingRelay();
    const answer = await send(relay.socketFile, call(method));
    assert.deepEqual([answer.status, reasonOf(answer)], [403, 'method'], method);
    refusedAtOnce(relay, words, method);
    assert.equal((await send(relay.socketFile, call('getHealth'))).status, 503, 'the right one after it comes too late');
    assert.equal(seen.length, 0, `${method}: nothing reached the node`);
  }
});

test('in the send mode every check that needs no script holds, and a send that fails one is not in the record', async () => {
  const text = sendCall();
  for (const [words, status, body, options] of [
    ['getHealth refused not_as_written', 403, call('getHealth').replace(',', ', ')], // an extra space
    ['sendTransaction refused not_as_written', 403, text.replace(',', ', ')],
    ['sendTransaction refused not_as_written', 403, `${text}\n`],
    ['sendTransaction refused member', 403, call('sendTransaction', { extra: 1 })],
    ['sendTransaction refused id', 403, call('sendTransaction', { id: { a: 1 } })],
    ['sendTransaction refused version', 403, call('sendTransaction', { jsonrpc: '1.0' })],
    ['sendTransaction refused params', 403, call('sendTransaction', { params: ['AAAA'] })],
    ['- refused batch', 403, `[${text}]`],
    ['- refused call_too_large', 413, sendCall('A'.repeat(3_000))],
    ['- refused not_the_runs_caller', 403, text, { ticket: null }],
    ['- refused path', 404, text, { path: '/other' }],
    ['- refused not_a_post', 405, text, { verb: 'PUT' }],
  ]) {
    const relay = await sendingRelay({ limits: { callBytes: 2_000 } });
    assert.equal((await send(relay.socketFile, body, options)).status, status, words);
    refusedAtOnce(relay, words);
    assert.deepEqual(recorded(relay.file), [BEGUN], words);
  }
  const unframed = await sendingRelay();
  assert.match(await raw(unframed.socketFile, plain('', { head: ['Host: relay', TICKET_LINE] })), /^HTTP\/1\.1 400 /);
  refusedAtOnce(unframed, '- refused no_length');
  const twice = await sendingRelay();
  assert.ok(!(await raw(twice.socketFile, plain(text) + plain(text))).includes('HTTP/1.1 200'), 'two on one connection');
  assert.deepEqual(twice.stops, ['second_request']);
  assert.deepEqual(recorded(twice.file), [BEGUN]);
  assert.equal(seen.length, 0, 'nothing reached the node');
});

test('in the send mode the run\'s outer number of calls holds, and a send above it is not in the record', async () => {
  const relay = await sendingRelay({ limits: { calls: 2 } });
  for (let turn = 0; turn < 2; turn += 1) assert.equal((await send(relay.socketFile, call('getHealth'))).status, 200);
  assert.equal((await send(relay.socketFile, sendCall())).status, 429);
  assert.equal(lastWords(relay.lines), 'test sendTransaction refused calls_used_up');
  assert.equal(seen.length, 2);
  assert.deepEqual(recorded(relay.file), [BEGUN]);
});

test('in the send mode two calls may be out at once: both pass, each has its own answer, and two sends are counted one after the other', async (t) => {
  // The stand-in answers nobody before two calls are with it. A relay that took one at a time would never bring the second.
  let release;
  let both;
  const again = () => { both = new Promise((go) => { release = go; }); }; // before each pair
  const rpc = await anotherStandIn(t, async ({ body }) => {
    if (rpc.got.length % 2 === 0) release();
    await both;
    return { body: JSON.stringify({ asked: JSON.parse(body) }) };
  });
  const relay = await sendingRelay({ target: rpc.target, limits: { answerMs: 4_000 } });
  for (const pair of [[call('getHealth'), call('getNetwork')], [sendCall('AAAA'), sendCall('BBBB')]]) {
    again();
    const answers = await Promise.all(pair.map((text) => send(relay.socketFile, text)));
    assert.deepEqual(answers, pair.map((text) => ({ status: 200, body: `{"asked":${text}}` })));
  }
  assert.equal(rpc.got.length, 4);
  assert.deepEqual(relay.counts, { passed: 4, refused: 0, unanswered: 0, cancelled: 0 });
  assert.deepEqual(relay.stops, []);
  const [begun, ...counted] = recorded(relay.file);
  assert.equal(begun, BEGUN);
  // Which of the two came first is the system's to say. The numbers have no gap, and each send is there once.
  assert.deepEqual(counted.map((line) => line.split(' ')[1]), ['1', '2']);
  assert.deepEqual(counted.map((line) => line.split(' ')[2]).sort(), [sendCall('AAAA'), sendCall('BBBB')].map((text) => sendLine(1, text).split(' ')[2]).sort());
});

// ------------------------------------------------------------------ the send record

test('a send passes once its line is in the record: the line is there when the call arrives at the node', async () => {
  const relay = await sendingRelay();
  assert.deepEqual(recorded(relay.file), [BEGUN], 'the record is begun when the relay opens');
  const { mode } = lstatSync(relay.file);
  assert.equal(mode & 0o7777, 0o600);
  const text = sendCall();
  let then = null;
  answerOf = () => { then = readFileSync(relay.file, 'utf8'); return { status: 200, body: EMPTY_ANSWER }; };
  assert.deepEqual(await send(relay.socketFile, text), { status: 200, body: EMPTY_ANSWER });
  assert.deepEqual(seen.map(({ body }) => body), [text]);
  assert.deepEqual(recorded(relay.file), [BEGUN, sendLine(1, text)]);
  assert.equal(then, readFileSync(relay.file, 'utf8'), 'and it was all there before the node was asked');
});

test('the send above the number is refused, not forwarded, and stops the run; the same bytes a second time count again', async () => {
  const relay = await sendingRelay({ most: 2 });
  const text = sendCall();
  for (let turn = 0; turn < 2; turn += 1) assert.equal((await send(relay.socketFile, text)).status, 200);
  const answer = await send(relay.socketFile, text);
  assert.deepEqual([answer.status, reasonOf(answer)], [403, 'send_budget_spent']);
  assert.equal(lastWords(relay.lines), 'test sendTransaction refused send_budget_spent');
  assert.deepEqual(relay.stops, ['send_budget_spent']);
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 503);
  assert.equal(seen.length, 2, 'the third never reached the node');
  assert.deepEqual(relay.counts, { passed: 2, refused: 2, unanswered: 0, cancelled: 0 });
  assert.deepEqual(recorded(relay.file), ['send-record 1 most 2 friendbot 0', sendLine(1, text), sendLine(2, text)]);
});

test('the log of the send mode: the record at opening, each counted send before it is sent, and the count before the closing line', async () => {
  const relay = await sendingRelay({ most: 2, run: 1 });
  const text = sendCall(PLANTED);
  assert.equal((await send(relay.socketFile, text)).status, 200);
  assert.deepEqual(await relay.close(), { why: 'closed', listenerClosed: true });
  assert.deepEqual(relay.lines.map(wordsOf), [
    'test - roots given_by_the_caller',
    `test - opened ${NAME}:${node.address().port}`,
    'test - sends most_2_counted_0_run_1_friendbot_0',
    'test sendTransaction counted send_1_of_2',
    'test sendTransaction passed answered',
    'test - sends counted_1_of_2',
    'test - closed passed_1_refused_0_unanswered_0_cancelled_0',
  ]);
  assert.deepEqual(relay.kept.slice(3, 7).map(wordsOf), [
    'test sendTransaction counted send_1_of_2',
    `test sendTransaction sent sha256_${sha256(text)}_bytes_${text.length}`,
    `test sendTransaction heard sha256_${sha256(EMPTY_ANSWER)}_bytes_${EMPTY_ANSWER.length}`,
    'test sendTransaction passed answered',
  ]);
  for (const line of [...relay.lines, ...relay.kept]) assert.equal(line.split(' ').length, 5, line);
  assert.ok(![...relay.lines, ...relay.kept, readFileSync(relay.file, 'utf8')].join('\n').includes(PLANTED));
});

test('a second relay on the same record goes on from the counted sends', async () => {
  const file = recordIn();
  const texts = ['AAAA', 'BBBB', 'CCCC'].map((transaction) => sendCall(transaction));
  const first = await sendingRelay({ file });
  for (const text of texts.slice(0, 2)) assert.equal((await send(first.socketFile, text)).status, 200);
  await first.close();
  const second = await sendingRelay({ file });
  assert.equal(wordsOf(second.lines[2]), 'test - sends most_3_counted_2_run_any_friendbot_0');
  assert.equal((await send(second.socketFile, texts[2])).status, 200);
  assert.deepEqual(recorded(file), [BEGUN, ...texts.map((text, index) => sendLine(index + 1, text))], 'and opening it again wrote nothing');
  await second.close();
  const third = await sendingRelay({ file });
  assert.equal(reasonOf(await send(third.socketFile, texts[2])), 'send_budget_spent');
  assert.equal(seen.length, 3, 'the fourth never reached the node');
});

test('the number of sends can be lowered, down to those counted, and never raised', async () => {
  const file = recordIn();
  const first = await sendingRelay({ file });
  for (let turn = 0; turn < 2; turn += 1) assert.equal((await send(first.socketFile, sendCall())).status, 200);
  await first.close();
  await recordUntouched({ file, most: 4, friendbotEver: false }, /The number of sends can only be lowered/);
  await recordUntouched({ file, most: 1, friendbotEver: false }, /cannot be below those already counted/);
  const lowered = await sendingRelay({ file, most: 2 });
  assert.equal(wordsOf(lowered.lines[2]), 'test - sends most_2_counted_2_run_any_friendbot_0');
  const lines = [BEGUN, sendLine(1, sendCall()), sendLine(2, sendCall()), 'lowered 2'];
  assert.deepEqual(recorded(file), lines);
  assert.equal(reasonOf(await send(lowered.socketFile, sendCall())), 'send_budget_spent');
  assert.equal(seen.length, 2, 'the third never reached the node');
  await lowered.close();
  await recordUntouched({ file, most: 3, friendbotEver: false }, /The number of sends can only be lowered/); // the first line's own number
  await sendingRelay({ file, most: 2 });
  assert.deepEqual(recorded(file), lines, 'the number in force once more writes nothing');
});

test('an opening with `run` 0 refuses the first send and leaves the record byte for byte as it was; its reads pass', async () => {
  const file = recordIn();
  const earlier = await sendingRelay({ file });
  assert.equal((await send(earlier.socketFile, sendCall())).status, 200);
  await earlier.close();
  const held = readFileSync(file, 'utf8');
  const relay = await sendingRelay({ file, run: 0 });
  assert.equal(wordsOf(relay.lines[2]), 'test - sends most_3_counted_1_run_0_friendbot_0');
  assert.equal((await send(relay.socketFile, call('getHealth'))).status, 200);
  const answer = await send(relay.socketFile, sendCall());
  assert.deepEqual([answer.status, reasonOf(answer)], [403, 'send_not_in_this_run']);
  assert.equal(lastWords(relay.lines), 'test sendTransaction refused send_not_in_this_run');
  assert.deepEqual(relay.stops, ['send_not_in_this_run']);
  assert.deepEqual(seen.map(({ body }) => body), [sendCall(), call('getHealth')], 'the second send never reached the node');
  assert.equal(readFileSync(file, 'utf8'), held);
});

test('an opening with `run` 1 passes one send and refuses the second while the record still has room', async () => {
  const relay = await sendingRelay({ run: 1 });
  assert.equal((await send(relay.socketFile, sendCall('AAAA'))).status, 200);
  assert.equal(reasonOf(await send(relay.socketFile, sendCall('BBBB'))), 'send_not_in_this_run');
  assert.deepEqual(relay.stops, ['send_not_in_this_run']);
  assert.equal(seen.length, 1);
  assert.deepEqual(recorded(relay.file), [BEGUN, sendLine(1, sendCall('AAAA'))]);
  await relay.close();
  assert.equal(wordsOf(relay.lines.at(-2)), 'test - sends counted_1_of_3');
  const next = await sendingRelay({ file: relay.file, run: 1 }); // the bound is each opening's own
  assert.equal((await send(next.socketFile, sendCall('BBBB'))).status, 200);
  assert.equal(recorded(relay.file).length, 3);
});

test('an opening with `before` opens only on a record that counts exactly that many sends, and begins one only for a run after none', async () => {
  const file = recordIn();
  const bound = { file, most: 3, run: 1, friendbotEver: false };
  // No record: a run that comes after counted sends does not begin one.
  await recordUntouched({ ...bound, before: 1 }, /There is no send record, and this run is the one after exactly 1 counted sends/);
  assert.deepEqual(readdirSync(dirname(file)), []);
  const first = await sendingRelay({ file, run: 1, before: 0 });
  assert.deepEqual(recorded(file), [BEGUN], 'the run after none begins the record');
  assert.equal((await send(first.socketFile, sendCall('AAAA'))).status, 200);
  await first.close();
  // One send is counted. The run after none does not open a second time, and the run after two not yet.
  await recordUntouched({ ...bound, before: 0 }, /The send record counts 1 sends, and this run is the one after exactly 0/);
  await recordUntouched({ ...bound, before: 2 }, /The send record counts 1 sends, and this run is the one after exactly 2/);
  const second = await sendingRelay({ file, run: 1, before: 1 });
  assert.equal((await send(second.socketFile, sendCall('BBBB'))).status, 200);
  await second.close();
  // A state that was put back cannot use the next run's place: the run after one does not open on two.
  await recordUntouched({ ...bound, before: 1 }, /The send record counts 2 sends, and this run is the one after exactly 1/);
  assert.deepEqual(recorded(file), [BEGUN, sendLine(1, sendCall('AAAA')), sendLine(2, sendCall('BBBB'))]);
  // An opening that names no place is held to none: a run that only reads opens whatever the record counts.
  const reading = await sendingRelay({ file, run: 0 });
  assert.equal(reasonOf(await send(reading.socketFile, sendCall('CCCC'))), 'send_not_in_this_run');
  await reading.close();
});

test('with `again` the very bytes of a counted send pass again as no new send: bounded for each send, each with its line before it leaves', async () => {
  const relay = await sendingRelay({ again: 2 });
  const [first, other] = [sendCall('AAAA'), sendCall('BBBB')];
  for (const body of [first, first, other, first]) assert.equal((await send(relay.socketFile, body)).status, 200);
  // Two sends are counted, of three that the record allows: the first went three times and is one send.
  assert.deepEqual(recorded(relay.file), [BEGUN, sendLine(1, first), againLine(1, 1), sendLine(2, other), againLine(1, 2)]);
  assert.deepEqual(seen.map(({ body }) => body), [first, first, other, first], 'each of them left, as it came');
  assert.ok(relay.lines.some((line) => wordsOf(line) === 'test sendTransaction counted send_1_again_2_of_2'), 'the pass is in the log by its numbers');
  // One more pass of the first is one too many. It does not leave, and the run is stopped by it.
  assert.equal(reasonOf(await send(relay.socketFile, first)), 'send_repeated_too_often');
  assert.deepEqual(relay.stops, ['send_repeated_too_often']);
  assert.equal(seen.length, 4);
  assert.equal(recorded(relay.file).length, 5);
});

test('the passes of a send count over the record\'s whole life; they are no part of a run\'s own sends, and a run that sends nothing passes none', async () => {
  const file = recordIn();
  const [first, other] = [sendCall('AAAA'), sendCall('BBBB')];
  const one = await sendingRelay({ file, again: 1 });
  assert.equal((await send(one.socketFile, first)).status, 200);
  assert.equal((await send(one.socketFile, first)).status, 200);
  await one.close();
  // The next opening knows both lines: the one further pass is used.
  const two = await sendingRelay({ file, again: 1 });
  assert.equal(reasonOf(await send(two.socketFile, first)), 'send_repeated_too_often');
  await two.close();
  // An opening that allows one more goes on from the same count. The pass does not use this run's one send.
  const three = await sendingRelay({ file, again: 2, run: 1 });
  assert.equal((await send(three.socketFile, first)).status, 200);
  assert.equal((await send(three.socketFile, other)).status, 200);
  assert.equal(reasonOf(await send(three.socketFile, sendCall('CCCC'))), 'send_not_in_this_run');
  await three.close();
  const reading = await sendingRelay({ file, again: 5, run: 0 });
  assert.equal(reasonOf(await send(reading.socketFile, other)), 'send_not_in_this_run');
  await reading.close();
  assert.deepEqual(recorded(file), [BEGUN, sendLine(1, first), againLine(1, 1), againLine(1, 2), sendLine(2, other)]);
  assert.equal(seen.length, 4);
  // Where every send counts (the setup), a record with a further pass in it is another kind of run's.
  await recordUntouched({ file, most: 3, friendbotEver: false }, /The send record holds further passes of a send, and this opening counts every send/);
});

test('with `again` 0 the bytes of a counted send do not pass a second time, and without `again` they count as the next send', async () => {
  const strict = await sendingRelay({ again: 0 });
  assert.equal((await send(strict.socketFile, sendCall())).status, 200);
  assert.equal(reasonOf(await send(strict.socketFile, sendCall())), 'send_repeated_too_often');
  assert.deepEqual(recorded(strict.file), [BEGUN, sendLine(1, sendCall())]);
  const counting = await sendingRelay();
  assert.equal((await send(counting.socketFile, sendCall())).status, 200);
  assert.equal((await send(counting.socketFile, sendCall())).status, 200);
  assert.deepEqual(recorded(counting.file), [BEGUN, sendLine(1, sendCall()), sendLine(2, sendCall())]);
});

test('the send mode with a protocol: every answer to getNetwork has to report it, or the run is stopped before the next call', async () => {
  for (const said of [30, '30']) {
    answerOf = () => ({ status: 200, body: networkAnswer(said) });
    const relay = await sendingRelay({ protocol: 30 });
    assert.equal((await send(relay.socketFile, call('getNetwork'))).status, 200);
    assert.equal((await send(relay.socketFile, call('getNetwork'))).status, 200); // asked again, by whoever: judged again
    assert.equal((await send(relay.socketFile, sendCall())).status, 200);
    assert.deepEqual(relay.stops, []);
    await relay.close();
  }
  const noResult = '{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"no"}}';
  // Each of these says "30" to a reader that takes the last of two members, or that makes a number first.
  const written = (member) => `{"jsonrpc":"2.0","id":1,"result":{"passphrase":"${TESTNET_PASSPHRASE}",${member}}}`;
  const twoThings = [
    written('"protocolVersion":31,"protocolVersion":30'),
    written('"protocolVersion":"31","protocolVersion":"30"'),
    `{"jsonrpc":"2.0","id":1,"result":{"passphrase":"${TESTNET_PASSPHRASE}","protocolVersion":31},"result":{"passphrase":"${TESTNET_PASSPHRASE}","protocolVersion":30}}`,
    written('"protocolVersion":30.0000000000000001'),
    written('"protocolVersion":30.0'),
    written('"protocolVersion":3e1'),
    written('"protocolVersion":"30.0"'),
    written('"protocolVersion":030'),
    written('"protocol\\u0056ersion":30'),
    written('"inner":{"protocolVersion":31},"protocolVersion":30'),
    `{"jsonrpc":"2.0","id":1,"error":null,"result":{"passphrase":"${TESTNET_PASSPHRASE}","protocolVersion":30}}`,
    `{"jsonrpc":"2.0","id":2,"result":{"passphrase":"${TESTNET_PASSPHRASE}","protocolVersion":30}}`,
  ];
  // The reviewer's two. A name written with an escape counts as the name it reads as, wherever it stands; the value
  // that counts is the token of the result's own member; and the id is asked as it is written.
  const escaped = [
    written('"protocol\\u0056ersion":30.0000000000000001,"inner":{"protocolVersion":30}'),
    written('"protocolVersion":30,"inner":{"protocol\\u0056ersion":31}'),
    written('"protocolVersion":30,"list":[{"protocolVersion":30}]'),
    written('"protocolVersion":"\\u0033\\u0030"'),
    `{"jsonrpc":"2.0","id":1,"protocolVersion":30,"result":{"passphrase":"${TESTNET_PASSPHRASE}"}}`,
    `{"jsonrpc":"2.0","id":1.0000000000000001,"result":{"passphrase":"${TESTNET_PASSPHRASE}","protocolVersion":30}}`,
    `{"jsonrpc":"2.0","id":1.0,"result":{"passphrase":"${TESTNET_PASSPHRASE}","protocolVersion":30}}`,
    `{"jsonrpc":"2.0","id":"1","result":{"passphrase":"${TESTNET_PASSPHRASE}","protocolVersion":30}}`,
    `{"jsonrpc":"2\\u002e0","id":1,"result":{"passphrase":"${TESTNET_PASSPHRASE}","protocolVersion":30}}`,
    `\ufeff${networkAnswer()}`,
  ];
  // A byte that is no UTF-8, as the bytes themselves. A reader that replaces it reads a right answer.
  const noUtf8 = Buffer.concat([Buffer.from(`{"jsonrpc":"2.0","id":1,"result":{"passphrase":"${TESTNET_PASSPHRASE}","protocolVersion":30,"more":"`), Buffer.from([0xff]), Buffer.from('"}}')]);
  assert.equal(JSON.parse(twoThings[0]).result.protocolVersion, 30, 'a reader that takes the last member reads 30 here');
  assert.equal(JSON.parse(twoThings[3]).result.protocolVersion, 30, 'and a reader that makes a number first reads 30 here');
  assert.equal(JSON.parse(escaped[0]).result.protocolVersion, 30, 'and here, with the escape resolved and a number made');
  assert.equal(JSON.parse(escaped[1]).result.protocolVersion, 30, 'and here, where the other protocol is deeper inside');
  assert.equal(JSON.parse(escaped[5]).id, 1, 'and here the id reads as 1');
  assert.equal(JSON.parse(noUtf8.toString('utf8')).result.protocolVersion, 30, 'and here, once the byte is replaced');
  for (const body of [networkAnswer(31), networkAnswer('031'), networkAnswer([30]), networkAnswer(null), networkAnswer(30.5), noResult, 'no JSON at all', ...twoThings, ...escaped, noUtf8]) {
    seen.length = 0;
    let asked = 0;
    // The first answer is as planned. It is the later one that says something else.
    answerOf = () => ({ status: 200, body: (asked += 1) === 1 ? networkAnswer() : body });
    const relay = await sendingRelay({ protocol: 30 });
    assert.equal((await send(relay.socketFile, call('getNetwork'))).status, 200);
    // The caller still gets the answer. The run is stopped by it, and the send that comes next does not leave.
    assert.deepEqual(await send(relay.socketFile, call('getNetwork')), { status: 200, body: body.toString('utf8') }, body);
    assert.deepEqual(relay.stops, ['answer_not_as_expected'], body);
    assert.deepEqual(relay.lines.slice(-2).map(wordsOf), ['test getNetwork passed answered', 'test - stopped answer_not_as_expected']);
    assert.equal(reasonOf(await send(relay.socketFile, sendCall())), 'run_stopped');
    assert.equal(seen.length, 2, 'only the two questions reached the node');
    assert.deepEqual(recorded(relay.file), [BEGUN], 'and no send was counted');
    await relay.close();
  }
  // A right answer stays right however it is spaced, ordered or typed, with members beside it whose names only resemble.
  const spaced = (protocol) => ` {\n "result" : { "friendbotUrl" : "https://friendbot.stellar.org/" , "protocolVersion" : ${protocol} , "passphrase" : "${TESTNET_PASSPHRASE}" , "inner" : { "protocol" : [ 31 , { "version" : 31 , "ProtocolVersion" : 31 } ] } } ,\t"id" : 1 , "jsonrpc" : "2.0" }\r\n`;
  for (const body of [networkAnswer('30'), spaced('30'), spaced('"30"')]) {
    answerOf = () => ({ status: 200, body });
    const relay = await sendingRelay({ protocol: 30 });
    assert.equal((await send(relay.socketFile, call('getNetwork'))).status, 200);
    assert.equal((await send(relay.socketFile, call('getNetwork'))).status, 200);
    assert.deepEqual(relay.stops, [], body);
    await relay.close();
  }
  // An opening that names no protocol judges no answer.
  answerOf = () => ({ status: 200, body: networkAnswer(31) });
  const free = await sendingRelay();
  assert.equal((await send(free.socketFile, call('getNetwork'))).status, 200);
  assert.equal((await send(free.socketFile, sendCall())).status, 200);
  assert.deepEqual(free.stops, []);
});

test('a send that was forwarded is spent, whether or not an answer comes, and a missing one stops the run', async () => {
  for (const [reply, word] of [[{ status: 500, body: '{}' }, 'status_500'], [{ never: true }, 'no_answer_in_time']]) {
    seen.length = 0;
    answerOf = () => reply;
    const relay = await sendingRelay({ limits: { answerMs: 400 } });
    assert.deepEqual(await send(relay.socketFile, sendCall()), { status: 502, body: '{"error":"no_answer_through_the_relay"}' });
    assert.deepEqual(relay.stops, [word]);
    assert.equal((await send(relay.socketFile, sendCall())).status, 503);
    assert.equal(seen.length, 1);
    await relay.close();
    const next = await sendingRelay({ file: relay.file });
    assert.equal(wordsOf(next.lines[2]), 'test - sends most_3_counted_1_run_any_friendbot_0', word);
  }
});

/** An opening that is refused: no socket file is made, and the record's folder holds byte for byte what it held. */
async function recordUntouched(sends, why) {
  const place = dirname(sends.file);
  const holding = () => {
    if (!lstatSync(place, { throwIfNoEntry: false })) return null;
    return readdirSync(place).map((name) => {
      const is = lstatSync(join(place, name));
      return [name, is.mode, is.ino, is.isFile() ? readFileSync(join(place, name), 'latin1') : null];
    });
  };
  const was = holding();
  await noFileMade({ trust: certificate.cert, script: null, sends }, why);
  assert.deepEqual(holding(), was, String(why));
}
/** A send record that a test wrote by hand. */
const recordOf = (content, mode = 0o600) => {
  const file = recordIn();
  writeFileSync(file, content);
  chmodSync(file, mode);
  return file;
};

test('a record with one line out of its form or its place does not open the relay, and nothing is changed', async () => {
  const at = '2026-12-28T04:00:00.000Z';
  const head = 'send-record 1 most 3 friendbot 1\n';
  const one = (number) => `${at} send ${number} sha256_${sha256('a body')}_bytes_6\n`;
  const asked = `${at} friendbot ${ACCOUNT}\n`;
  const right = `${head}${one(1)}${asked}${at} lowered 2\n${one(2)}`;
  const relay = await sendingRelay({ file: recordOf(right), most: 2, friendbotEver: true });
  assert.equal(wordsOf(relay.lines[2]), 'test - sends most_2_counted_2_run_any_friendbot_0', 'what these lines are when they are right');

  for (const [what, content] of [
    ['nothing at all', ''],
    ['another first line', `${one(1)}`],
    ['another version', head.replace('record 1', 'record 2')],
    ['a first number that no record begins with', head.replace('most 3', 'most 21')],
    ['a first number of none', head.replace('most 3', 'most 0')],
    ['a line of something else', `${head}hello\n`],
    ['an empty line', `${head}\n${one(1)}`],
    ['a last line without its end', right.slice(0, -1)],
    ['half a line', right.slice(0, -20)],
    ['line ends of another system', right.replaceAll('\n', '\r\n')],
    ['a line without its time', `${head}${one(1).slice(at.length + 1)}`],
    ['a time in another form', `${head}${one(1).replace('T', ' ')}`],
    ['a digest too short', `${head}${one(1).replace(sha256('a body'), sha256('a body').slice(1))}`],
    ['sends that begin with two', `${head}${one(2)}`],
    ['a gap in the numbers', `${head}${one(1)}${one(3)}`],
    ['a number twice', `${head}${one(1)}${one(1)}`],
    ['more sends than the first line allows', `${head}${[1, 2, 3, 4].map(one).join('')}`],
    ['more sends than a lowered number allows', `${head}${one(1)}${at} lowered 1\n${one(2)}`],
    ['a second Friendbot line', `${head}${asked}${asked}`],
    ['a Friendbot line where there may be none', `${head.replace('friendbot 1', 'friendbot 0')}${asked}`],
    ['an address that is none', `${head}${asked.toLowerCase()}`],
    ['a number that is not lower', `${head}${at} lowered 3\n`],
    ['a number below the sends', `${head}${one(1)}${one(2)}${at} lowered 1\n`],
    ['a letter that is no ASCII', `${head}${one(1).replace('send', 's\u00e9nd')}`],
    ['a further pass of a send that is not counted', `${head}${at} again 1 1\n`],
    ['a further pass of a later send', `${head}${one(1)}${at} again 2 1\n`],
    ['further passes that begin with two', `${head}${one(1)}${at} again 1 2\n`],
    ['a further pass twice', `${head}${one(1)}${at} again 1 1\n${at} again 1 1\n`],
    ['a further pass with a word too many', `${head}${one(1)}${at} again 1 1 1\n`],
    ['more further passes than any opening allows', `${head}${one(1)}${Array.from({ length: 21 }, (_, pass) => `${at} again 1 ${pass + 1}\n`).join('')}`],
    ['more than 64 KB', `${head}${'x'.repeat(64 * 1024)}\n`],
  ]) {
    await recordUntouched({ file: recordOf(content), most: 3, friendbotEver: true }, /The send record is not in its form/)
      .catch((error) => { throw new Error(`${what}: ${error.message}`, { cause: error }); });
  }
  assert.equal(seen.length, 0);
});

test('a record that others may read, that is a link or no plain file, or whose folder is not closed does not open the relay', async () => {
  const content = `${BEGUN}\n`;
  const sends = (file) => ({ file, most: 3, friendbotEver: false });
  for (const mode of [0o644, 0o640, 0o602, 0o700, 0o400]) await recordUntouched(sends(recordOf(content, mode)), /no plain file of this user's own with mode 600/);

  const link = recordIn();
  symlinkSync(recordOf(content), link);
  await recordUntouched(sends(link), /The send record is a link or cannot be opened/);
  const nowhere = recordIn();
  const target = recordIn();
  symlinkSync(target, nowhere); // to a name that holds nothing: the relay does not begin a record there
  await recordUntouched(sends(nowhere), /The send record is a link or cannot be opened/);
  assert.equal(lstatSync(target, { throwIfNoEntry: false }), undefined);
  const directory = recordIn();
  mkdirSync(directory, { mode: 0o600 });
  await recordUntouched(sends(directory), /The send record (is no plain file|is a link or cannot be opened)/);

  for (const mode of [0o755, 0o750, 0o701]) {
    const fresh = recordIn(); // no record yet: none is begun in a folder like this
    chmodSync(dirname(fresh), mode);
    await recordUntouched(sends(fresh), /The folder of the send record is no real folder/);
  }
  const real = dirname(recordOf(content));
  symlinkSync(real, `${real}-link`);
  await recordUntouched(sends(join(`${real}-link`, 'sends.record')), /The folder of the send record is no real folder/);
  await recordUntouched(sends(join(folder, 'no-such-folder', 'sends.record')), /The folder of the send record is no real folder/);
});

test('a record that somebody else changed between two sends is noticed: nothing is written, nothing is forwarded, the run is stopped', async () => {
  const contentOf = (file) => (lstatSync(file, { throwIfNoEntry: false }) ? readFileSync(file, 'utf8') : null);
  for (const [what, change] of [
    ['a line was added, even one in its form', (file) => appendFileSync(file, `${new Date().toISOString()} ${sendLine(2, 'another writer\'s')}\n`)],
    ['others may read it', (file) => chmodSync(file, 0o644)],
    ['another file with the same bytes is in its place', (file) => {
      writeFileSync(`${file}.new`, readFileSync(file), { mode: 0o600 });
      renameSync(`${file}.new`, file);
    }],
    ['a link to it is in its place', (file) => { renameSync(file, `${file}.moved`); symlinkSync(`${file}.moved`, file); }],
    ['it is gone', (file) => rmSync(file)],
  ]) {
    seen.length = 0;
    const relay = await sendingRelay();
    assert.equal((await send(relay.socketFile, sendCall('AAAA'))).status, 200, what);
    change(relay.file);
    const changed = contentOf(relay.file);
    const answer = await send(relay.socketFile, sendCall('BBBB'));
    assert.deepEqual([answer.status, reasonOf(answer)], [500, 'send_record_changed'], what);
    assert.equal(lastWords(relay.lines), 'test sendTransaction refused send_record_changed', what);
    assert.deepEqual(relay.stops, ['send_record_changed'], what);
    assert.equal(seen.length, 1, `${what}: the second never reached the node`);
    assert.equal(contentOf(relay.file), changed, what);
  }
});

test('two relays on one record: the one that did not see the other\'s send passes none', async () => {
  const one = await sendingRelay();
  const other = await sendingRelay({ file: one.file });
  assert.equal((await send(one.socketFile, sendCall('AAAA'))).status, 200);
  assert.equal(reasonOf(await send(other.socketFile, sendCall('BBBB'))), 'send_record_changed');
  assert.equal(seen.length, 1);
  assert.deepEqual(recorded(one.file), [BEGUN, sendLine(1, sendCall('AAAA'))]);
});

/** Puts another function in the place of one of node:fs's, for the relay's module too, for as long as `work` lasts. */
async function withFs(name, instead, work) {
  const own = fs[name];
  fs[name] = instead;
  syncBuiltinESMExports(); // what a module has imported by name is changed by this
  try {
    return await work();
  } finally {
    fs[name] = own;
    syncBuiltinESMExports();
  }
}

test('a send whose line could not be written or synced whole is not forwarded, and the run is stopped', async () => {
  const text = sendCall();
  const { writeSync } = fs;
  const isTheLine = (bytes) => Buffer.isBuffer(bytes) && bytes.includes(' send 1 ');
  const diskFull = () => { throw Object.assign(new Error('the disk is full'), { code: 'ENOSPC' }); };
  for (const [what, name, instead, nextCounts] of [
    ['nothing of it was written', 'writeSync', (handle, bytes, ...more) => (isTheLine(bytes) ? diskFull() : writeSync(handle, bytes, ...more)), 0],
    ['a part of it was written', 'writeSync', (handle, bytes, ...more) => (isTheLine(bytes) ? writeSync(handle, bytes, 0, 40) : writeSync(handle, bytes, ...more)), null],
    ['it was written and not synced', 'fsyncSync', diskFull, 1],
  ]) {
    const relay = await sendingRelay();
    const answer = await withFs(name, instead, () => send(relay.socketFile, text));
    assert.deepEqual([answer.status, reasonOf(answer)], [500, 'send_record_failed'], what);
    refusedAtOnce(relay, 'sendTransaction refused send_record_failed', what);
    assert.equal((await send(relay.socketFile, text)).status, 503, `${what}: there is no second attempt`);
    assert.equal(seen.length, 0, `${what}: nothing reached the node`);
    await relay.close();
    // The next opening never counts fewer than were sent: it counts none, or one that never left, or does not open.
    if (nextCounts === null) await recordUntouched({ file: relay.file, most: 3, friendbotEver: false }, /The send record is not in its form/);
    else assert.equal(wordsOf((await sendingRelay({ file: relay.file })).lines[2]), `test - sends most_3_counted_${nextCounts}_run_any_friendbot_0`, what);
  }
});

test('a send whose "counted" line the second log did not take is spent and not forwarded', async () => {
  const relay = await sendingRelay({ record: (line) => { if (/ counted /.test(line)) throw new Error('the disk is full'); } });
  assert.equal((await send(relay.socketFile, sendCall())).status, 503);
  assert.deepEqual(relay.stops, ['not_recorded']);
  assert.deepEqual(relay.evidence, { failed: 1 });
  assert.equal(seen.length, 0, 'it never reached the node');
  assert.deepEqual(recorded(relay.file), [BEGUN, sendLine(1, sendCall())]);
});

test('`sends` beside a script, or with a setting out of its form, does not open the relay, and no record is begun', async () => {
  const right = { file: recordIn(), most: 3, friendbotEver: false };
  const trust = certificate.cert;
  await noFileMade({ trust, sends: right }, /the script of a run or its sends, not both/); // relayFor gives a script of its own
  for (const [sends, why] of [
    [{}, /needs the whole path of its file/],
    [{ ...right, file: undefined }, /needs the whole path of its file/],
    [{ ...right, file: 'sends.record' }, /needs the whole path of its file/],
    [{ ...right, file: `${dirname(right.file)}/../sends.record` }, /needs the whole path of its file/],
    [{ ...right, file: `${right.file}/` }, /needs the whole path of its file/],
    ...[undefined, null, 0, 21, 1.5, -1, '3'].map((most) => [{ ...right, most }, /a whole number from 1 to 20/]),
    ...[null, 21, 0.5, -1, '0'].map((run) => [{ ...right, run }, /a whole number from 0 to 20/]),
    ...[null, 20, 0.5, -1, '0'].map((before) => [{ ...right, before }, /counted before this run is a whole number from 0 to 19/]),
    ...[null, 21, 0.5, -1, '0'].map((again) => [{ ...right, again }, /further passes of one send's bytes is a whole number from 0 to 20/]),
    ...[null, 0, 1000, 30.5, '30'].map((protocol) => [{ ...right, protocol }, /The protocol that the run is for is a whole number from 1 to 999/]),
    ...[undefined, null, 1, 'true'].map((friendbotEver) => [{ ...right, friendbotEver }, /is true or false/]),
    ...[null, 1, 'true'].map((friendbot) => [{ ...right, friendbot }, /is true or false/]),
    [{ ...right, friendbot: true }, /cannot be asked in this run when the send record may never hold it/],
    [{ ...right, runs: 0 }, /a member that the relay does not know/], // a misspelled bound is not taken for no bound
  ]) await noFileMade({ trust, script: null, sends }, why);
  // What is wrong elsewhere is found before the record is begun.
  await noFileMade({ trust, script: null, sends: right, env: { HTTPS_PROXY: 'http://127.0.0.1:9' } }, /does not start/);
  await noFileMade({ script: null, sends: right, roots: undefined }, /needs the SHA-256 of the root file/);
  assert.deepEqual(readdirSync(dirname(right.file)), []);
});

// ------------------------------------------------------------------ Friendbot's one request

test('Friendbot is asked once: its line is in the record first, its host gets the address and nothing of the caller\'s, a second request is refused', async (t) => {
  let then = null;
  const friendbot = await anotherStandIn(t, () => { then = recorded(relay.file); return { body: '{"successful":true}' }; });
  const relay = await sendingRelay({ friendbotEver: true, friendbot: true, friendbotTarget: friendbot.target });
  assert.equal(wordsOf(relay.lines[2]), 'test - sends most_3_counted_0_run_any_friendbot_1');
  assert.deepEqual(await askFriendbot(relay), { status: 200, body: '{"successful":true}' });
  assert.deepEqual(then, [FRIENDBOT_BEGUN, `friendbot ${ACCOUNT}`], 'the line was there when the request arrived');
  assert.equal(friendbot.got.length, 1);
  const [{ verb, path, headers, body }] = friendbot.got;
  assert.deepEqual([verb, path, body], ['GET', `/?addr=${ACCOUNT}`, '']);
  assert.deepEqual(Object.fromEntries(Object.entries(headers).filter(([name]) => name !== 'connection')), {
    accept: 'application/json', host: `${NAME}:${friendbot.target.port}`,
    'user-agent': 'axios/1.22.0', 'x-client-name': 'js-stellar-sdk', 'x-client-version': '14.6.1',
  }, 'no content type, no length, no ticket');
  assert.equal(lastWords(relay.lines), 'test friendbot passed answered');
  assert.deepEqual(relay.kept.slice(3).map(wordsOf), [
    'test friendbot counted friendbot_asked_once', // after its line is in the record, and before it leaves
    `test friendbot sent sha256_${sha256(`addr=${ACCOUNT}`)}_bytes_61`,
    `test friendbot heard sha256_${sha256('{"successful":true}')}_bytes_19`,
    'test friendbot passed answered',
  ]);
  assert.ok(![...relay.lines, ...relay.kept].join('\n').includes(ACCOUNT), 'the address is in neither log');

  assert.equal((await send(relay.socketFile, sendCall())).status, 200, 'the run goes on');
  const lines = [FRIENDBOT_BEGUN, `friendbot ${ACCOUNT}`, sendLine(1, sendCall())];
  assert.deepEqual(recorded(relay.file), lines);
  const again = await askFriendbot(relay);
  assert.deepEqual([again.status, reasonOf(again)], [403, 'friendbot_asked_already']);
  assert.equal(lastWords(relay.lines), 'test friendbot refused friendbot_asked_already');
  assert.deepEqual(relay.stops, ['friendbot_asked_already']);
  await relay.close();
  const next = await sendingRelay({ file: relay.file, friendbotEver: true, friendbot: true, friendbotTarget: friendbot.target });
  assert.equal(reasonOf(await askFriendbot(next)), 'friendbot_asked_already', 'nor by a later relay on this record');
  assert.equal(friendbot.got.length, 1, 'Friendbot was asked once');
  assert.deepEqual(recorded(relay.file), lines);
  assert.deepEqual(seen.map((one) => one.body), [sendCall()], 'and the node saw the send and nothing of this');
});

test('an opening that may not ask Friendbot refuses the request and writes nothing, and a later one that may passes it once', async (t) => {
  const friendbot = await anotherStandIn(t);
  const file = recordIn();
  for (const given of [undefined, false]) {
    const relay = await sendingRelay({ file, friendbotEver: true, friendbot: given, friendbotTarget: friendbot.target });
    assert.equal(wordsOf(relay.lines[2]), 'test - sends most_3_counted_0_run_any_friendbot_0');
    const answer = await askFriendbot(relay);
    assert.deepEqual([answer.status, reasonOf(answer)], [403, 'friendbot_not_in_this_run']);
    refusedAtOnce(relay, 'friendbot refused friendbot_not_in_this_run');
    assert.deepEqual(recorded(file), [FRIENDBOT_BEGUN]);
    await relay.close();
  }
  const never = await sendingRelay({ friendbotTarget: friendbot.target }); // a record that may never hold it
  assert.equal(reasonOf(await askFriendbot(never)), 'friendbot_not_in_this_run');
  assert.deepEqual(recorded(never.file), [BEGUN]);
  assert.equal(friendbot.got.length, 0);

  const later = await sendingRelay({ file, friendbotEver: true, friendbot: true, friendbotTarget: friendbot.target });
  assert.equal((await askFriendbot(later)).status, 200);
  assert.equal(reasonOf(await askFriendbot(later)), 'friendbot_asked_already');
  assert.equal(friendbot.got.length, 1);
  assert.deepEqual(recorded(file), [FRIENDBOT_BEGUN, `friendbot ${ACCOUNT}`]);
});

test('whether a record may ever hold Friendbot\'s line is said when it is begun: another word later does not open the relay', async () => {
  for (const [begun, later] of [[true, false], [false, true]]) {
    const relay = await sendingRelay({ friendbotEver: begun });
    await relay.close();
    await recordUntouched({ file: relay.file, most: 3, friendbotEver: later }, /The send record was made with another word on Friendbot/);
    if (later) await recordUntouched({ file: relay.file, most: 3, friendbotEver: true, friendbot: true }, /made with another word on Friendbot/);
  }
  const file = recordIn();
  await recordUntouched({ file, most: 3, friendbotEver: false, friendbot: true }, /cannot be asked in this run/); // and no record is begun
});

test('a request that is not exactly Friendbot\'s is refused, nothing is written and nobody is asked', async (t) => {
  const friendbot = await anotherStandIn(t);
  const cases = [
    ACCOUNT.slice(0, -1), `${ACCOUNT}A`, ACCOUNT.toLowerCase(), `${ACCOUNT.slice(0, -1)}1`, `M${ACCOUNT.slice(1)}`, '', `${ACCOUNT}&addr=${ACCOUNT}`, `${ACCOUNT}%0A`,
  ].map((address) => [{ address }, 405, '- refused not_a_post']);
  cases.push(
    [{ path: `//friendbot?addr=${ACCOUNT}` }, 405, '- refused not_a_post'],
    [{ path: `/friendbot/?addr=${ACCOUNT}` }, 405, '- refused not_a_post'],
    [{ path: `/?addr=${ACCOUNT}` }, 405, '- refused not_a_post'],
    [{ verb: 'POST' }, 404, '- refused path'],
    [{ ticket: null }, 403, '- refused not_the_runs_caller'],
    [{ body: 'x' }, 400, 'friendbot refused with_a_body'],
  );
  for (const [request, status, words] of cases) {
    const relay = await sendingRelay({ friendbotEver: true, friendbot: true, friendbotTarget: friendbot.target });
    assert.equal((await askFriendbot(relay, request)).status, status, JSON.stringify(request));
    refusedAtOnce(relay, words, JSON.stringify(request));
    assert.deepEqual(recorded(relay.file), [FRIENDBOT_BEGUN]);
  }
  assert.equal(friendbot.got.length, 0);
});

test('Friendbot\'s answer comes back with its own status and body, whatever they are, and the run goes on', async (t) => {
  for (const [status, body] of [[400, '{"status":400,"detail":"createAccountAlreadyExist"}'], [500, ''], [302, 'elsewhere']]) {
    const friendbot = await anotherStandIn(t, () => ({ status, body, headers: { location: `http://127.0.0.1:${elsewhere.address().port}/` } }));
    const relay = await sendingRelay({ friendbotEver: true, friendbot: true, friendbotTarget: friendbot.target });
    assert.deepEqual(await askFriendbot(relay), { status, body });
    assert.equal(lastWords(relay.lines), 'test friendbot passed answered');
    assert.equal((await send(relay.socketFile, call('getHealth'))).status, 200);
    assert.deepEqual(relay.counts, { passed: 2, refused: 0, unanswered: 0, cancelled: 0 });
    assert.deepEqual(relay.stops, []);
  }
  assert.equal(elsewhereSeen.length, 0, 'nobody went where the redirect pointed');
});

test('no answer from Friendbot is counted and logged as that and does not stop the run, and it was asked all the same', async (t) => {
  const nobody = net.createServer();
  await new Promise((ready) => { nobody.listen(0, '127.0.0.1', ready); });
  const { port } = nobody.address();
  await new Promise((closed) => { nobody.close(closed); });
  for (const [word, target] of [
    ['no_answer_in_time', (await anotherStandIn(t, () => ({ never: true }))).target],
    ['not_reached', { host: NAME, port, path: '/', lookup: thisMachine }],
    ['answer_too_large', (await anotherStandIn(t, () => ({ body: 'B'.repeat(256 * 1024 + 1) }))).target],
  ]) {
    seen.length = 0;
    const relay = await sendingRelay({ friendbotEver: true, friendbot: true, friendbotTarget: target, limits: { friendbotMs: 1_000 } });
    assert.deepEqual(await askFriendbot(relay), { status: 504, body: '{"error":"no_answer_from_friendbot"}' }, word);
    assert.equal(lastWords(relay.lines), `test friendbot passed ${word}`);
    assert.deepEqual(relay.counts, { passed: 0, refused: 0, unanswered: 1, cancelled: 0 }, word);
    assert.deepEqual(relay.stops, [], `${word}: the run is not stopped`);
    assert.deepEqual(recorded(relay.file), [FRIENDBOT_BEGUN, `friendbot ${ACCOUNT}`], word);
    assert.equal((await send(relay.socketFile, call('getLedgerEntries'))).status, 200, 'the caller reads the account');
    assert.equal(seen.length, 1);
    assert.equal(reasonOf(await askFriendbot(relay)), 'friendbot_asked_already', `${word}: asked is asked`);
  }
});

test('Friendbot has its own time to answer, which is not the time of a call', async (t) => {
  const slow = async () => { await new Promise((later) => { setTimeout(later, 900); }); return {}; };
  const friendbot = await anotherStandIn(t, slow);
  for (const limits of [{ answerMs: 300 }, { answerMs: 300, friendbotMs: 20_000 }]) { // 25 seconds where no number is given
    const relay = await sendingRelay({ friendbotEver: true, friendbot: true, friendbotTarget: friendbot.target, limits });
    assert.equal((await askFriendbot(relay)).status, 200);
  }
  assert.equal(friendbot.got.length, 2);
});

test('through the listener inside the sandbox Friendbot\'s request and a send arrive as the relay takes them', async (t) => {
  const friendbot = await anotherStandIn(t, () => ({ status: 400, body: '{"status":400}' }));
  const relay = await sendingRelay({ friendbotEver: true, friendbot: true, friendbotTarget: friendbot.target });
  const listener = await openInsideListener({ socketFile: relay.socketFile, ticket: TICKET });
  t.after(() => listener.close());
  const said = await fetch(`${listener.url}/friendbot?addr=${ACCOUNT}`);
  assert.deepEqual([said.status, await said.text()], [400, '{"status":400}']);
  const answer = await fetch(`${listener.url}/`, { method: 'POST', body: sendCall() });
  assert.deepEqual([answer.status, await answer.text()], [200, EMPTY_ANSWER]);
  assert.deepEqual(recorded(relay.file), [FRIENDBOT_BEGUN, `friendbot ${ACCOUNT}`, sendLine(1, sendCall())]);
  assert.deepEqual(relay.stops, []);
});

// ------------------------------------------------------------------ connections at once

/** So many connections to a relay on which nothing is said. */
const idleOn = async (relay, count) => {
  const idle = Array.from({ length: count }, () => net.connect(relay.socketFile).on('error', () => {}));
  await Promise.all(idle.map((connection) => new Promise((ready) => { connection.once('connect', ready); })));
  return idle;
};

test('a long run\'s limits allow a fifth connection at once and refuse a seventeenth; the first contact\'s still refuse the fifth', async () => {
  const long = await relayFor({ limits: RUN_LIMITS });
  const four = await idleOn(long, 4);
  assert.equal((await send(long.socketFile, call('getHealth'))).status, 200, 'the fifth is taken, and its call passes');
  assert.deepEqual(long.stops, []);
  for (const connection of four) connection.destroy();
  seen.length = 0;
  for (const [limits, most] of [[RUN_LIMITS, 16], [LIMITS, 4]]) {
    const relay = await relayFor({ limits });
    const idle = await idleOn(relay, most);
    assert.equal(relay.counts.refused, 0, `${most} are taken`);
    assert.equal(await raw(relay.socketFile, ''), '');
    refusedAtOnce(relay, '- refused too_many_connections', `one more than ${most}`);
    for (const connection of idle) connection.destroy();
  }
});
