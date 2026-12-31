// node --test scripts/pass-nft/first-contact.test.mjs
// What the launcher of the first contact does with files that are there already, and with the ones it makes itself, and
// what it ends with. And the listener that stands inside the sandbox between the tool's library and the relay, here
// against a stand-in for the relay. No network, no sandbox, no run: every file here is in a temporary folder. (The
// launcher as a whole is shown by its rehearsal, which needs a slot.)
import assert from 'node:assert/strict';
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { after, before, test } from 'node:test';
import { ROOT } from '../rig/lib/config.mjs';
import { firstContact, makeCopy, openRelayLog, removeCopy, takeRunName, verdictOf } from './first-contact.mjs';
import { openInsideListener } from './inside-listener.mjs';
import { LIMITS, askSocket } from './reads-relay.mjs';

const PROGRAM = Buffer.from('\0asm and no more');
const RUN = { revision: 'ab'.repeat(20), phase: 'part-one' };
process.umask(0o077); // as the launcher does before it makes anything

let folder;
before(() => { folder = mkdtempSync(join(tmpdir(), 'first-contact-test-')); });
after(() => { rmSync(folder, { recursive: true, force: true }); });

const isThere = (file) => lstatSync(file, { throwIfNoEntry: false }) !== undefined;
const same = (one, other) => one.dev === other.dev && one.ino === other.ino;

test('importing the launcher started nothing', () => {
  assert.equal(typeof firstContact, 'function');
  assert.equal(process.exitCode, undefined);
  assert.equal(process.listenerCount('SIGHUP'), 0, 'its signal handlers come with a run');
});

// ------------------------------------------------------------------ the run's name

test('the run\'s name: taken when it is free, held against a second start, and given back', async () => {
  const file = join(folder, 'free.sock');
  const name = await takeRunName(file);
  assert.ok(same(lstatSync(file), name.made));
  assert.equal(lstatSync(file).mode & 0o077, 0, 'no right for the group or for others');
  await assert.rejects(takeRunName(file), /^Error: A run of this checkout is going on\. Nothing is started$/);
  assert.ok(same(lstatSync(file), name.made), 'the first one\'s file is untouched');
  assert.equal(await askSocket(file), 'answered', 'and the first one still listens');
  await new Promise((closed) => { name.holder.close(closed); });
  assert.ok(!isThere(file));
});

test('a name on which somebody else listens stops the start, and the listener is untouched', async () => {
  const file = join(folder, 'live.sock');
  const listener = net.createServer((caller) => caller.destroy());
  await new Promise((ready) => { listener.listen(file, ready); });
  const found = lstatSync(file);
  await assert.rejects(takeRunName(file), /A run of this checkout is going on\. Nothing is started/);
  assert.ok(same(lstatSync(file), found));
  assert.equal(await askSocket(file), 'answered');
  await new Promise((closed) => { listener.close(closed); });
});

test('a killed run\'s socket file under the name stops the start, is named as that, and is still there', async () => {
  // Made here by moving a listener's file aside: closing the listener then removes the old name only.
  const file = join(folder, 'dead.sock');
  const moving = join(folder, 'dead-while-it-lived.sock');
  const listener = net.createServer();
  await new Promise((ready) => { listener.listen(moving, ready); });
  renameSync(moving, file);
  await new Promise((closed) => { listener.close(closed); });
  const found = lstatSync(file);
  await assert.rejects(takeRunName(file), /left in \.rig by a run that was killed\. It is not removed here\. Nothing is started/);
  assert.ok(lstatSync(file).isSocket() && same(lstatSync(file), found), 'it is still there');
});

test('a plain file under the name stops the start and is untouched', async () => {
  const file = join(folder, 'a-plain-file.sock');
  writeFileSync(file, 'somebody\'s file');
  await assert.rejects(takeRunName(file), /taken by something that is no socket\. Nothing is started/);
  assert.equal(readFileSync(file, 'utf8'), 'somebody\'s file');
});

// ------------------------------------------------------------------ the program's copy

test('the copy: a new file of this user\'s alone with the program\'s bytes, and gone when it was removed', () => {
  const file = join(folder, 'copy.wasm');
  const copy = makeCopy(PROGRAM, file);
  assert.ok(readFileSync(file).equals(PROGRAM));
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
  assert.ok(same(lstatSync(file), copy));
  removeCopy(copy, file);
  assert.ok(!isThere(file));
});

test('a copy that another run left is not written over: the start stops and its content is unchanged', () => {
  const file = join(folder, 'left.wasm');
  writeFileSync(file, 'another run\'s copy');
  const found = lstatSync(file);
  assert.throws(() => makeCopy(PROGRAM, file), /A copy of the program is left in \.rig by another run\. It is not removed here\. Nothing is started/);
  assert.equal(readFileSync(file, 'utf8'), 'another run\'s copy');
  assert.ok(same(lstatSync(file), found));
});

test('a link under the copy\'s name is not followed: what it points at is neither made nor changed', () => {
  const file = join(folder, 'link.wasm');
  const target = join(folder, 'behind-the-link');
  symlinkSync(target, file);
  assert.throws(() => makeCopy(PROGRAM, file), /left in \.rig by another run/);
  assert.ok(!isThere(target));
  assert.ok(lstatSync(file).isSymbolicLink());
});

test('a copy whose name holds another file by now is not removed, and the error says so', () => {
  const file = join(folder, 'replaced.wasm');
  const copy = makeCopy(PROGRAM, file);
  const other = join(folder, 'somebody-else.wasm');
  writeFileSync(other, 'somebody else\'s file');
  renameSync(other, file); // in one step, as another program would put its file there
  assert.throws(() => removeCopy(copy, file), /its name no longer holds the file this run made, and what is there is left as it is/);
  assert.equal(readFileSync(file, 'utf8'), 'somebody else\'s file');
});

test('a copy whose name holds a link to it by now is not removed either', () => {
  const file = join(folder, 'linked.wasm');
  const copy = makeCopy(PROGRAM, file);
  const aside = join(folder, 'linked-aside.wasm');
  renameSync(file, aside);
  symlinkSync(aside, file);
  assert.throws(() => removeCopy(copy, file), /no longer holds the file this run made/);
  assert.ok(lstatSync(file).isSymbolicLink());
  assert.ok(readFileSync(aside).equals(PROGRAM));
});

test('a copy that is gone already is said to be gone', () => {
  const file = join(folder, 'gone.wasm');
  const copy = makeCopy(PROGRAM, file);
  rmSync(file);
  assert.throws(() => removeCopy(copy, file), /it was gone already/);
});

// ------------------------------------------------------------------ the relay's own log

test('the relay\'s log: a new file of this user\'s alone, whose first line names the revision and the phase', () => {
  const file = join(folder, 'relay.log');
  const log = openRelayLog(file, RUN);
  assert.equal(lstatSync(file).mode & 0o777, 0o600);
  assert.equal(readFileSync(file, 'utf8'), `revision ${RUN.revision} phase part-one\n`);
  log.write('a line');
  log.write('another');
  assert.equal(readFileSync(file, 'utf8'), `revision ${RUN.revision} phase part-one\na line\nanother\n`, 'each line is there at once');
  log.close();
  log.close(); // twice is once
  assert.throws(() => log.write('too late'), /The relay's log is closed/);
  assert.equal(readFileSync(file, 'utf8').split('\n').length, 4, 'and it is kept: nothing removes it');
});

test('a file that exists under the relay log\'s name stops the start and is unchanged', () => {
  const file = join(folder, 'evidence.log');
  writeFileSync(file, 'an earlier run\'s evidence\n');
  const second = join(folder, 'evidence-second-name.log');
  linkSync(file, second);
  for (const name of [file, second]) {
    assert.throws(() => openRelayLog(name, RUN), /The file of --relay-log exists\. It is not written over\. Nothing is started/);
    assert.equal(readFileSync(name, 'utf8'), 'an earlier run\'s evidence\n');
  }
  const link = join(folder, 'link.log');
  symlinkSync(join(folder, 'never-made.log'), link);
  assert.throws(() => openRelayLog(link, RUN), /exists\. It is not written over/);
  assert.ok(!isThere(join(folder, 'never-made.log')));
});

test('the relay\'s log lies in a real folder of this user\'s own that nobody else can write in, or nothing is made', () => {
  const own = join(folder, 'own');
  mkdirSync(own);
  const link = join(folder, 'link-to-own');
  symlinkSync(own, link);
  assert.throws(() => openRelayLog(join(link, 'relay.log'), RUN), /is not a real folder of this user's own/);
  assert.ok(!isThere(join(own, 'relay.log')));

  const shared = join(folder, 'shared');
  mkdirSync(shared);
  chmodSync(shared, 0o770);
  assert.throws(() => openRelayLog(join(shared, 'relay.log'), RUN), /others can write in it/);
  assert.ok(!isThere(join(shared, 'relay.log')));

  assert.throws(() => openRelayLog(join(folder, 'missing', 'relay.log'), RUN), /it is missing/);
});

test('the relay\'s log does not lie in this checkout, where the sandbox can see it', () => {
  const file = join(ROOT, 'scripts', 'pass-nft', 'relay-log-that-is-never-made.log');
  assert.throws(() => openRelayLog(file, RUN), /--relay-log lies in this checkout, which the sandbox can see\. Nothing is started/);
  assert.ok(!isThere(file));
});

test('the relay\'s log is named by its whole path', () => {
  const file = join(folder, 'whole-path.log');
  for (const name of [undefined, '', 'relay.log', relative(process.cwd(), file), `${folder}/../${file}`, `${folder}/./whole-path.log`, `${folder}/`]) {
    assert.throws(() => openRelayLog(name, RUN), /--relay-log is the whole path of a new file\. Nothing is started/, String(name));
  }
  assert.ok(!isThere(file));
});

// ------------------------------------------------------------------ what the command ends with

test('the command ends with 0 only when every part of the run was as planned, and names each thing that was not', () => {
  const good = {
    code: 0, asked: false, stoppedBy: null, counts: { passed: 10, refused: 0, unanswered: 0, cancelled: 0 }, calls: 10, unrecorded: 0, tidied: true,
  };
  const counted = (other) => ({ counts: { ...good.counts, ...other } });
  const [ended, asked, stopped, passed, refused, unanswered, cancelled, unrecorded, untidy] = [
    'the sandbox did not end with 0',
    'the sandbox, or this command, was asked to end',
    'the relay stopped the run',
    'not exactly the script\'s calls were passed on and answered',
    'the relay refused something',
    'a call was not answered',
    'a call was still out when the relay closed',
    'a line of the relay\'s own log was not written',
    'the tidying was not complete',
  ];
  assert.deepEqual(verdictOf(good), { code: 0, why: [] });
  for (const [what, other, code, why] of [
    ['the sandbox ended with 0 and nine calls passed', counted({ passed: 9 }), 1, [passed]],
    ['eleven passed', counted({ passed: 11 }), 1, [passed]],
    ['ten passed and one was refused', counted({ refused: 1 }), 1, [refused]],
    ['ten passed and one was not answered', counted({ unanswered: 1 }), 1, [unanswered]],
    ['ten passed and one was cancelled', counted({ cancelled: 1 }), 1, [cancelled]],
    ['nine passed and one was cancelled', counted({ passed: 9, cancelled: 1 }), 1, [passed, cancelled]],
    ['the relay stopped it', { stoppedBy: 'answer_not_as_expected' }, 1, [stopped]],
    ['it was asked to end', { asked: true }, 1, [asked]],
    ['something was left', { tidied: false }, 1, [untidy]],
    ['a line of the evidence is missing', { unrecorded: 1 }, 1, [unrecorded]],
    ['the mode ended with 1', { code: 1 }, 1, [ended]],
    ['the mode ended with 2', { code: 2 }, 2, [ended]],
    ['the mode ended with 2, the relay stopped it and something was left', { code: 2, stoppedBy: 'method', tidied: false }, 2, [ended, stopped, untidy]],
    ['the relay was never open', { counts: undefined, unrecorded: undefined }, 1, [passed, refused, unanswered, cancelled, unrecorded]],
    ['there was no script', { calls: null }, 1, [passed]],
    ['the sandbox gave no code', { code: null }, 1, [ended]],
  ]) {
    assert.deepEqual(verdictOf({ ...good, ...other }), { code, why }, what);
  }
  assert.equal(verdictOf({}).code, 1);
  assert.equal(verdictOf({}).why.length, 9, 'what is not said is not held');
});

// ------------------------------------------------------------------ the listener inside the sandbox

const TICKET = 'c5'.repeat(32);
const PLANTED = 'MARKER-that-must-not-go-on';
const later = () => new Promise((go) => { setTimeout(go, 10); });
const until = async (holds, what) => {
  for (let turn = 0; turn < 500 && !holds(); turn += 1) await later();
  assert.ok(holds(), `not in five seconds: ${what}`);
};

let standIns = 0;
/**
 * The listener in front of a stand-in for the relay, on a socket file of its own. `seen` is every request that arrived
 * whole at the stand-in, `requestsOn` every connection to it with the number of requests it brought. `answer` is what
 * the stand-in does with a request that has arrived. Both are closed when the test ends.
 */
async function listenerFor(t, answer = (request, response) => response.end('{}')) {
  const socketFile = join(folder, `relay-stand-in-${(standIns += 1)}.sock`);
  const seen = [];
  const requestsOn = new Map();
  const standIn = http.createServer((request, response) => {
    requestsOn.set(request.socket, requestsOn.get(request.socket) + 1);
    const parts = [];
    request.on('error', () => {}).on('data', (part) => parts.push(part)).on('end', () => {
      seen.push({ verb: request.method, path: request.url, headers: request.headers, body: Buffer.concat(parts) });
      answer(request, response, seen.length - 1);
    });
  });
  standIn.on('connection', (socket) => requestsOn.set(socket, 0));
  t.after(() => new Promise((closed) => { standIn.close(closed); standIn.closeAllConnections(); }));
  await new Promise((ready) => { standIn.listen(socketFile, ready); });
  const listener = await openInsideListener({ socketFile, ticket: TICKET, limits: { ...LIMITS, callBytes: 64, answerBytes: 256 } });
  t.after(() => listener.close());
  return { ...listener, seen, requestsOn };
}

/**
 * One request to the listener, as the tool's library makes it. Answers what the library has of it in the end: status,
 * content type, connection and body, each null when it did not come, and the code of the error, or null.
 */
const asLibrary = (url, { verb = 'POST', path = '/', headers = {}, body = 'a call' } = {}) =>
  new Promise((told) => {
    const has = { status: null, type: null, connection: null, body: null, error: null };
    const failed = (error) => { has.error = error.code ?? error.message; told(has); };
    const request = http.request(url, { agent: false, method: verb, path, headers }, (response) => {
      Object.assign(has, { status: response.statusCode, type: response.headers['content-type'], connection: response.headers.connection });
      const parts = [];
      response.on('error', failed).on('data', (part) => parts.push(part)).on('end', () => { has.body = Buffer.concat(parts); told(has); });
    });
    request.on('error', failed);
    request.setTimeout(5_000, () => request.destroy(new Error('nothing for five seconds')));
    request.end(body);
  });
/** What the library has of a request whose connection was cut before any answer. */
const CUT_OFF = { status: null, type: null, connection: null, body: null, error: 'ECONNRESET' };

test('a call goes on with its own verb, path and bytes and with no header of the library\'s, and its answer comes back as it is', async (t) => {
  // Bytes that no reader would write again as they are: white space, an escaped letter, a zero, and one that is no UTF-8.
  const calls = [
    { verb: 'POST', path: '/', body: Buffer.from('{ "method" : "\\u0061" }\n') },
    { verb: 'PUT', path: '/other?x=1', body: Buffer.from([0x7b, 0x00, 0xff, 0x0d, 0x0a, 0x7d]) },
  ];
  const answers = [
    { status: 200, body: Buffer.from('{ "result" : "\\u00e9" }\n') },
    { status: 403, body: Buffer.from([0x7b, 0xff, 0x00, 0x7d]) },
  ];
  const { url, seen } = await listenerFor(t, (request, response, index) => {
    response.writeHead(answers[index].status, { 'content-type': 'application/of-the-relay' });
    response.end(answers[index].body);
  });
  const planted = {
    'user-agent': PLANTED, authorization: `Bearer ${PLANTED}`, 'x-anything': PLANTED, 'content-type': `text/${PLANTED}`, 'x-run-ticket': PLANTED,
  };
  for (const [index, { verb, path, body }] of calls.entries()) {
    const has = await asLibrary(url, { verb, path, headers: planted, body });
    assert.deepEqual(has, { ...answers[index], type: 'application/of-the-relay', connection: 'close', error: null });
    assert.equal(seen.length, index + 1);
    const got = seen[index];
    assert.deepEqual([got.verb, got.path], [verb, path]);
    assert.ok(got.body.equals(body), 'the body, byte for byte');
    // "connection" is the transport's own word about the connection, and nobody's text.
    assert.deepEqual(Object.fromEntries(Object.entries(got.headers).filter(([name]) => name !== 'connection')), {
      host: 'relay', 'content-type': 'application/json', 'content-length': String(body.length), 'x-run-ticket': TICKET,
    });
    assert.ok(!JSON.stringify([got.verb, got.path, got.headers, got.body.toString('latin1')]).includes(PLANTED));
  }
});

test('each request of the library is one request on a new connection to the relay', async (t) => {
  const { url, seen, requestsOn } = await listenerFor(t);
  for (const body of ['first', 'second']) assert.equal((await asLibrary(url, { body })).status, 200);
  assert.deepEqual(seen.map(({ body }) => body.toString('utf8')), ['first', 'second']);
  assert.deepEqual([...requestsOn.values()], [1, 1], 'two connections, with one request on each');
});

test('a call above its size gets 413 and does not go on, and one of just that size does', async (t) => {
  const { url, seen, requestsOn } = await listenerFor(t);
  assert.deepEqual(await asLibrary(url, { body: 'x'.repeat(65) }), {
    status: 413, type: 'application/json', connection: 'close', body: Buffer.from('{"error":"call_too_large"}'), error: null,
  });
  assert.equal(requestsOn.size, 0, 'the relay was not even connected to');
  assert.equal((await asLibrary(url, { body: 'x'.repeat(64) })).status, 200);
  assert.deepEqual(seen.map(({ body }) => body.length), [64]);
  assert.deepEqual([...requestsOn.values()], [1]);
});

test('when the relay hangs up without an answer, or in the middle of one, the library gets no status and its connection is cut', async (t) => {
  const hangsUp = [
    (request) => request.socket.destroy(),
    (request, response) => {
      response.writeHead(200, { 'content-type': 'application/json', 'content-length': 100 });
      response.write('{"half":', () => request.socket.destroy());
    },
  ];
  const { url, seen } = await listenerFor(t, (request, response, index) => hangsUp[index](request, response));
  for (const [index, what] of ['without an answer', 'in the middle of one'].entries()) {
    assert.deepEqual(await asLibrary(url), CUT_OFF, what);
    assert.equal(seen.length, index + 1, `${what}: the call had reached the relay, once`);
  }
});

test('an answer above its size is cut off and the library gets no status of it, and one of just that size comes back whole', async (t) => {
  // The listener writes nothing to the library before the relay's answer is there whole. So there is no status either.
  const { url, seen } = await listenerFor(t, (request, response, index) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('B'.repeat(index === 0 ? 257 : 256));
  });
  assert.deepEqual(await asLibrary(url), CUT_OFF);
  assert.equal(seen.length, 1, 'the call had reached the relay, once');
  assert.deepEqual(await asLibrary(url), {
    status: 200, type: 'application/json', connection: 'close', body: Buffer.from('B'.repeat(256)), error: null,
  });
});

test('when the library hangs up in the middle of its call, nothing goes on', async (t) => {
  const { url, seen, requestsOn } = await listenerFor(t);
  const half = 'POST / HTTP/1.1\r\nHost: anywhere\r\nContent-Length: 40\r\n\r\n{"half":';
  for (const [what, hangUp] of [
    ['it ends its side of the connection', (connection) => connection.end()],
    ['it is gone altogether', (connection) => connection.destroy()],
  ]) {
    // In the first case the connection closes only when the listener has seen the end of it and has closed its own side.
    await new Promise((over) => {
      const connection = net.connect(Number(new URL(url).port), '127.0.0.1', () => connection.write(half, () => hangUp(connection)));
      connection.setTimeout(5_000, () => connection.destroy());
      connection.on('error', () => {}).on('close', over).resume();
    });
    for (let turn = 0; turn < 30 && requestsOn.size === 0; turn += 1) await later();
    assert.equal(requestsOn.size, 0, `${what}: the relay was not even connected to`);
  }
  assert.equal((await asLibrary(url, { body: 'a whole call' })).status, 200, 'and the listener is still there');
  assert.deepEqual(seen.map(({ body }) => body.toString('utf8')), ['a whole call']);
  assert.deepEqual([...requestsOn.values()], [1], 'what reached the relay is that one alone');
});

test('the listener is on this machine alone, and closing it ends a call that is still out and takes no other', async (t) => {
  const { url, close, seen } = await listenerFor(t, () => {}); // the relay's answer never comes
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
  const caller = asLibrary(url);
  await until(() => seen.length === 1, 'the call is at the relay');
  await close();
  assert.deepEqual(await caller, CUT_OFF);
  assert.deepEqual(await asLibrary(url), { ...CUT_OFF, error: 'ECONNREFUSED' });
  assert.equal(seen.length, 1);
});

// ------------------------------------------------------------------ the words

test('without the root file\'s digest or a relay log no run begins', async () => {
  const words = {
    approval: 'a reference', revision: RUN.revision, wasm: join(folder, 'no-such.wasm'), protocol: '30', maxFeeStroops: '10900000',
    rootsSha256: 'ab'.repeat(32), relayLog: join(folder, 'never.log'),
  };
  for (const rootsSha256 of [undefined, '', 'ab', 'AB'.repeat(32), `${'ab'.repeat(32)} `]) {
    await assert.rejects(firstContact({ ...words, rootsSha256 }), /--roots-sha256 is the SHA-256 of this system's root file.*Nothing is started/);
    // The rehearsal, whose relay is given another authority to trust, has to give the digest all the same.
    await assert.rejects(firstContact({ ...words, rootsSha256 }, { trust: 'a certificate' }), /--roots-sha256 is the SHA-256 of this system's root file.*Nothing is started/);
  }
  for (const relayLog of [undefined, '']) {
    await assert.rejects(firstContact({ ...words, relayLog }), /--relay-log is the whole path of a new file\. Nothing is started/);
  }
  assert.ok(!isThere(words.relayLog));
});
