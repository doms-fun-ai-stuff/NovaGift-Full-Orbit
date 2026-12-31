// node --test scripts/pass-nft/outside.test.mjs
// What can be tried of outside.mjs without starting anything: that loading it does nothing, and that `run testnet`
// stops at a missing or misspelled option, at options that do not fit together, and at its own start, before it
// touches anything. No Docker, no sandbox, no relay. (The run itself is shown by its rehearsal, testnet-rehearsal.mjs,
// in a slot; the account's own arithmetic by mint-account.test.mjs.) Also the two parts of the database's handling
// that need no Docker: the question of how a database server answers a name (askedAs), asked here of a socket of the
// test's own that answers as PostgreSQL does, and the clearing of the socket file's folders, on folders of the test's own.
// And three pure parts of the container's handling: the reading and comparing of its mounts as Docker lists them, the
// waiting for the sandbox's end, and the reading of Docker's answer after the stop.
// And the two rules about the tracked picture that only look at files, on made-up checkouts of the test's own: what the
// first run accepts in the three folders, and where `run paint` paints nothing.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { PICTURE, RECORD } from './artwork-record.mjs';

const environment = { ...process.env };
const mask = process.umask();
const { askedAs, clearFolders, clearable, dbFolders, endOf, firstRunProblem, mountsAre, mountsOf, notStopped, paintProblem, runTestnet } = await import('./outside.mjs');
const scratch = mkdtempSync(join(tmpdir(), 'outside-test-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** A journey's line. */
const GOOD = Object.freeze({
  approval: 'a test, no network',
  revision: 'a'.repeat(40),
  'roots-sha256': 'b'.repeat(64),
  'relay-log': '/nowhere/relay.log',
  'send-record': '/nowhere/sends/record',
  sends: '10',
  mints: '1',
  again: '18',
  'state-home': '/nowhere/state',
  'max-fee-stroops': '30000000',
  'state-sha256': 'c'.repeat(64),
  'record-sha256': 'new',
  account: '/nowhere/sends/account',
  'account-sha256': 'new',
  'budget-stroops': '100000000',
  'setup-charged-stroops': '15620200',
  attempt: '1',
  settle: 'none',
  'expect-hash': 'none',
});
/** The line of the run that only reads. */
const READING = Object.freeze({ ...GOOD, mints: '0', attempt: '0', settle: '1=27000000', 'expect-hash': 'd'.repeat(64) });

const nothingChanged = () => {
  assert.deepEqual({ ...process.env }, environment, 'the environment is as it was');
  assert.equal(process.umask(), mask);
  assert.equal(process.exitCode, undefined);
  assert.equal(process.listenerCount('SIGHUP'), 0, 'its signal handlers come with a run'); // node's test runner may have the other two
};

test('loading the file reads no command line and changes nothing', () => {
  assert.equal(typeof runTestnet, 'function');
  nothingChanged();
});

test('an option that is missing or not in its form stops the run by its name', async () => {
  const wrong = {
    approval: [undefined, '', 'ab', '-x is an option', 'with "quotes"', `a${'b'.repeat(120)}`],
    revision: [undefined, 'abc', 'A'.repeat(40), 'a'.repeat(41)],
    'roots-sha256': [undefined, 'b'.repeat(63)],
    'relay-log': [undefined, 'relay.log', '/nowhere/../relay.log'],
    'send-record': [undefined, 'record'],
    sends: [undefined, '0', '11', '20', '3.0', ' 3'],
    // One journey is one transaction: no line allows a second.
    mints: [undefined, '2', '3', '4', '10', '-1', '1.0'],
    again: [undefined, '21', '-1', '1.5', '018', ' 3'],
    'state-sha256': [undefined, 'new', 'c'.repeat(63), 'C'.repeat(64)],
    'record-sha256': [undefined, 'NEW', 'c'.repeat(63), 'none'],
    'state-home': [undefined, 'state'],
    'max-fee-stroops': [undefined, '0', '1000000001', '-5', '1e6'],
    // The account lies beside the send record, under a name of its own.
    account: [undefined, 'account', '/elsewhere/account', '/nowhere/sends/../sends/account', '/nowhere/sends/record', '/nowhere/sends/record.lock', '/nowhere/sends/.account'],
    'account-sha256': [undefined, 'NEW', 'c'.repeat(63), 'none'],
    'budget-stroops': [undefined, '0', '01', '-1', '1e8', '100000000000'],
    'setup-charged-stroops': [undefined, '01', '-1', '1.5', ''],
    // 0 is the run that only reads, and this is a journey's line.
    attempt: [undefined, '0', '11', '-1', '1.0', '01'],
    settle: [undefined, '', 'None', '1=x', '1=1,1=2', '11=1', '0=5', '1=01', '1=5,'],
    // A journey's line names no transaction to find.
    'expect-hash': [undefined, 'NONE', 'd'.repeat(63), 'D'.repeat(64), 'd'.repeat(64)],
  };
  for (const [name, values] of Object.entries(wrong)) {
    for (const value of values) {
      await assert.rejects(runTestnet({ ...GOOD, [name]: value }), (error) => {
        assert.match(error.message, new RegExp(`^--${name} is .+\\. Nothing is started$`), `${name}: ${JSON.stringify(value)}`);
        return true;
      });
    }
  }
  nothingChanged();
});

test('options that do not fit together stop the run before anything is touched', async () => {
  // The run that only reads has attempt 0, and attempt 0 is the run that only reads.
  await assert.rejects(runTestnet({ ...READING, attempt: '1' }), /^Error: --attempt is 0 exactly for the run that only reads \(--mints 0\), and a journey has its number\. Nothing is started$/);
  await assert.rejects(runTestnet({ ...GOOD, attempt: '0' }), /^Error: --attempt is 0 exactly for the run that only reads/);
  await assert.rejects(runTestnet({ ...GOOD, 'expect-hash': 'd'.repeat(64) }), /^Error: --expect-hash is a transaction's hash only for the run that only reads, and the word none for a journey\. Nothing is started$/);
  // An amount in its form and above what an amount can be here.
  await assert.rejects(runTestnet({ ...GOOD, 'budget-stroops': '99999999999' }), /^Error: An amount is above what an amount of stroops can be here\. Nothing is started$/);
  assert.equal(lstatSync('/nowhere', { throwIfNoEntry: false }), undefined);
  nothingChanged();
});

test('with every option in its form it is this process\'s own start that is asked next, and refused here', async () => {
  // A test runs with more in its environment than PATH and HOME. That is what the check is for. Before the relay has
  // its send mode (RUN_LIMITS), the run stops there instead.
  for (const line of [GOOD, READING, { ...READING, settle: 'none', 'expect-hash': 'none' }]) {
    await assert.rejects(runTestnet(line), /(?:The environment holds more, or less, than PATH and HOME|node was started with options of its own|has no limits for a long run).*Nothing is started$/s);
  }
  assert.equal(lstatSync('/nowhere', { throwIfNoEntry: false }), undefined);
  nothingChanged();
});

// ------------------------------------------------------------------- how a database server answers a name (askedAs)

/** One message of PostgreSQL's protocol: its letter, its length (which counts itself), its body. */
const message = (letter, body) => {
  const head = Buffer.alloc(5);
  head.write(letter, 0, 'latin1');
  head.writeInt32BE(4 + body.length, 1);
  return Buffer.concat([head, body]);
};
const number = (value) => {
  const four = Buffer.alloc(4);
  four.writeInt32BE(value);
  return four;
};
const ANSWERS = {
  in: [message('R', number(0))],
  scram: [message('R', Buffer.concat([number(10), Buffer.from('SCRAM-SHA-256\0\0')]))],
  cleartext: [message('R', number(3))],
  peerFailed: [message('E', Buffer.from('SFATAL\0VFATAL\0C28000\0MPeer authentication failed for user "postgres"\0Fauth.c\0\0'))],
  noRule: [message('E', Buffer.from('SFATAL\0VFATAL\0C28000\0Mno pg_hba.conf entry\0\0'))],
  wrongPassword: [message('E', Buffer.from('SFATAL\0C28P01\0Mpassword authentication failed\0\0'))],
  noCode: [message('E', Buffer.from('SFATAL\0Msomething\0\0'))],
  other: [message('N', Buffer.from('SNOTICE\0\0'))],
  tooLong: [Buffer.concat([Buffer.from('R'), number(70_000), number(0)])],
};
// The same refusal in pieces: its first three bytes, the rest of its head and half its body, and the rest.
ANSWERS.inPieces = [ANSWERS.peerFailed[0].subarray(0, 3), ANSWERS.peerFailed[0].subarray(3, 30), ANSWERS.peerFailed[0].subarray(30)];

/** A socket of the test's own that reads one whole first message and answers with `parts`, or closes at once for null. */
async function answering(name, parts) {
  const file = join(scratch, name);
  const got = [];
  const server = net.createServer((call) => {
    let heard = Buffer.alloc(0);
    let answered = false;
    call.on('error', () => {});
    call.on('data', async (part) => {
      heard = Buffer.concat([heard, part]);
      if (answered || heard.length < 4 || heard.length < heard.readInt32BE(0)) return;
      answered = true;
      got.push(heard);
      if (parts === null) {
        call.destroy();
        return;
      }
      for (const piece of parts) {
        call.write(piece);
        await new Promise((next) => setTimeout(next, 20));
      }
    });
  });
  await new Promise((ready, failed) => server.once('error', failed).listen(file, ready));
  return { file, got, close: () => new Promise((closed) => server.close(closed)) };
}

test('askedAs sends the first message of the protocol with the name, and nothing after it', async () => {
  const server = await answering('first.sock', ANSWERS.scram);
  try {
    assert.equal(await askedAs(server.file, 'rig_role'), 'proof:10');
    assert.equal(server.got.length, 1);
    const [hello] = server.got;
    assert.equal(hello.readInt32BE(0), hello.length, 'its length counts the whole message');
    assert.equal(hello.readInt32BE(4), 196608, 'protocol 3.0');
    assert.equal(hello.subarray(8).toString('latin1'), 'user\0rig_role\0database\0postgres\0\0');
  } finally {
    await server.close();
  }
});

test('askedAs says how the server decided: in, a proof first, or refused with its code', async () => {
  const expected = {
    in: 'in', scram: 'proof:10', cleartext: 'proof:3', peerFailed: 'refused:28000', noRule: 'refused:28000', wrongPassword: 'refused:28P01',
    inPieces: 'refused:28000', noCode: 'refused:no code', other: 'an answer of no known form', tooLong: 'an answer of no known form',
  };
  assert.deepEqual(Object.keys(expected).sort(), Object.keys(ANSWERS).sort(), 'every answer here is tried');
  for (const [name, answer] of Object.entries(expected)) {
    const server = await answering(`${name}.sock`, ANSWERS[name]);
    try {
      assert.equal(await askedAs(server.file, 'postgres'), answer, name);
    } finally {
      await server.close();
    }
  }
});

test('askedAs answers in words when nobody answers as a database does', async () => {
  assert.equal(await askedAs(join(scratch, 'nobody.sock'), 'postgres'), 'no connection (ENOENT)');
  const closing = await answering('closing.sock', null);
  try {
    // Either word says that no answer came: which one depends on how the kernel reports the other side's leaving.
    assert.match(await askedAs(closing.file, 'postgres'), /^(?:closed without an answer|no connection \(ECONNRESET\))$/);
  } finally {
    await closing.close();
  }
  nothingChanged();
});

// --------------------------------------------------------------------- the folders of the database's socket file

/** The two folders as `outside.mjs` makes them, under a name of this test; `socket` and `lock` as plain files or not at all. */
function folders(name, { parentMode = 0o700, folderMode = 0o777, lock = true } = {}) {
  const parent = join(scratch, name);
  const folder = join(parent, 's');
  mkdirSync(folder, { recursive: true });
  chmodSync(parent, parentMode);
  chmodSync(folder, folderMode);
  const socket = join(folder, '.s.PGSQL.5432');
  if (lock) writeFileSync(`${socket}.lock`, '1\n', { mode: 0o600 });
  return { parent, folder, socket };
}
const gone = (path) => lstatSync(path, { throwIfNoEntry: false }) === undefined;

test('the folder of the socket file is named by the owner value, beside the checkout, with the socket\'s own name in it', () => {
  const { parent, folder, socket } = dbFolders('0123456789abcdef0123456789abcdef');
  assert.match(parent, /\/\.pass-nft-db-0123456789abcdef$/);
  assert.equal(folder, join(parent, 's'));
  assert.equal(socket, join(folder, '.s.PGSQL.5432'));
});

test('clearing removes a real socket, its lock file and the two folders, and nothing is left', async () => {
  const made = folders('whole');
  // A socket as a server leaves it: the name stays when the listener is ended without being closed by name.
  const server = net.createServer();
  await new Promise((ready, failed) => server.once('error', failed).listen(made.socket, ready));
  assert.ok(lstatSync(made.socket).isSocket());
  assert.deepEqual(clearable(made), [made.parent, made.folder]);
  clearFolders(made);
  assert.ok(gone(made.parent));
  await new Promise((closed) => server.close(closed)); // its name is gone already, which closing does not mind
  assert.ok(gone(made.parent));
});

test('nothing there is nothing to clear, and a parent alone goes', () => {
  const absent = { parent: join(scratch, 'absent'), folder: join(scratch, 'absent', 's'), socket: join(scratch, 'absent', 's', '.s.PGSQL.5432') };
  assert.deepEqual(clearable(absent), []);
  clearFolders(absent);
  const alone = { ...absent, parent: join(scratch, 'alone'), folder: join(scratch, 'alone', 's'), socket: join(scratch, 'alone', 's', '.s.PGSQL.5432') };
  mkdirSync(alone.parent, { mode: 0o700 });
  chmodSync(alone.parent, 0o700);
  assert.deepEqual(clearable(alone), [alone.parent]);
  clearFolders(alone);
  assert.ok(gone(alone.parent));
});

test('a folder that is not as this file makes it, or a name that holds something else, is refused before anything goes', () => {
  for (const [name, how, why] of [
    ['open-parent', { parentMode: 0o755 }, /is no real folder of this user's own with mode 700\. It is left as it is$/],
    ['shut-folder', { folderMode: 0o700 }, /is no real folder of this user's own with mode 777\. It is left as it is$/],
  ]) {
    const made = folders(name, how);
    assert.throws(() => clearable(made), why, name);
    assert.throws(() => clearFolders(made), why, name);
    assert.ok(!gone(`${made.socket}.lock`), 'its lock file is still there');
  }
  const plain = folders('plain-file');
  writeFileSync(plain.socket, 'no socket');
  assert.throws(() => clearFolders(plain), /is no socket and no plain file\. It is left as it is$/);
  assert.ok(!gone(plain.socket) && !gone(`${plain.socket}.lock`));
  const lockFolder = folders('lock-folder', { lock: false });
  mkdirSync(`${lockFolder.socket}.lock`);
  assert.throws(() => clearFolders(lockFolder), /is no socket and no plain file/);
  assert.ok(!gone(`${lockFolder.socket}.lock`));
});

test('something else in the folders is left where it is, and the clearing fails', () => {
  const inner = folders('else-inner');
  writeFileSync(join(inner.folder, 'kept.txt'), 'somebody else\'s');
  assert.throws(() => clearFolders(inner), /could not be cleared \(ENOTEMPTY\): it holds something else, which is left as it is.*The ownership record is not changed/s);
  assert.ok(!gone(join(inner.folder, 'kept.txt')) && !gone(inner.parent));
  const outer = folders('else-outer');
  writeFileSync(join(outer.parent, 'kept.txt'), 'somebody else\'s');
  assert.throws(() => clearFolders(outer), /could not be cleared \(ENOTEMPTY\)/);
  assert.ok(!gone(join(outer.parent, 'kept.txt')) && gone(outer.folder), 'the inner folder went, the outer one and the file stay');
  nothingChanged();
});

// ------------------------------------------------------------------------------------------ the container's mounts

const SOCKETS = '/var/run/postgresql';
const DATA = '/var/lib/postgresql/data';
const VOLUME = 'c'.repeat(64);
const FOLDER = '/home/somebody/work/.pass-nft-db-0123456789abcdef/s';
/** Docker's own JSON of two mounts, as `docker container inspect --format '{{json .Mounts}}'` gives it. */
const listed = (...mounts) => JSON.stringify(mounts);
const bindAt = (to, from = FOLDER) => ({ Type: 'bind', Source: from, Destination: to, Mode: '', RW: true, Propagation: 'rprivate' });
const volumeAt = (to, name = VOLUME) => ({ Type: 'volume', Name: name, Source: `/var/lib/docker/volumes/${name}/_data`, Destination: to, Driver: 'local', Mode: 'z', RW: true, Propagation: '' });
const WANTED = [{ type: 'bind', from: FOLDER, to: SOCKETS }, { type: 'volume', from: VOLUME, to: DATA }];

test('the mounts are read from Docker\'s own list: a volume by its name, a folder by its source, nothing cut or joined', () => {
  assert.deepEqual(mountsOf(listed(bindAt(SOCKETS), volumeAt(DATA))), WANTED);
  assert.deepEqual(mountsOf('[]'), []);
  assert.deepEqual(mountsOf('null'), [], 'Docker\'s word for no mounts at all');
  assert.deepEqual(mountsOf(listed(bindAt(`${SOCKETS} `))), [{ type: 'bind', from: FOLDER, to: `${SOCKETS} ` }], 'a space at the end stays');
  for (const other of ['{}', '"text"', '7', listed({ Type: 'bind', Source: FOLDER }), listed({ Type: 'volume', Source: '/x', Destination: DATA }), listed(null), listed({ Type: 'bind', Source: 7, Destination: SOCKETS })]) {
    assert.throws(() => mountsOf(other), /no list|no type, no source or no destination/, other);
  }
  assert.throws(() => mountsOf('bind=/a>/b volume=c>/d'), SyntaxError, 'the earlier, joined form is no answer');
});

test('exactly the two mounts, in either order, and nothing that only looks like them', () => {
  const are = (...mounts) => mountsAre(mountsOf(listed(...mounts)), WANTED);
  assert.equal(are(bindAt(SOCKETS), volumeAt(DATA)), true);
  assert.equal(are(volumeAt(DATA), bindAt(SOCKETS)), true, 'the order is Docker\'s');
  // The fault of the joined form: a destination that differs by a space at its end compared equal.
  assert.equal(are(bindAt(`${SOCKETS} `), volumeAt(DATA)), false);
  assert.equal(are(bindAt(SOCKETS), volumeAt(`${DATA} `)), false);
  assert.equal(are(bindAt(SOCKETS, `${FOLDER} `), volumeAt(DATA)), false);
  assert.equal(are(bindAt(SOCKETS), volumeAt(DATA, `${VOLUME} `)), false);
  assert.equal(are(bindAt(SOCKETS), volumeAt(DATA), bindAt('/host', '/')), false, 'a third mount');
  assert.equal(are(bindAt(SOCKETS), volumeAt(DATA), volumeAt(DATA)), false, 'one of them twice');
  assert.equal(are(volumeAt(DATA)), false, 'the volume alone is not this layout');
  assert.equal(are(volumeAt(DATA), volumeAt(DATA)), false, 'two of one for one of each');
  assert.equal(are(bindAt(DATA), volumeAt(SOCKETS)), false, 'the two destinations changed over');
  assert.equal(are(bindAt(SOCKETS), bindAt(DATA, VOLUME)), false, 'a folder where the volume belongs');
  assert.equal(are(bindAt(SOCKETS), volumeAt(DATA, 'd'.repeat(64))), false, 'another volume');
  assert.equal(are(), false);
  // The earlier layout, the volume alone, is its own list of one.
  assert.equal(mountsAre(mountsOf(listed(volumeAt(DATA))), [WANTED[1]]), true);
  assert.equal(mountsAre(mountsOf(listed(volumeAt(DATA), bindAt(SOCKETS))), [WANTED[1]]), false);
  assert.equal(mountsAre([], []), true);
});

// ------------------------------------------------------------------------------------------ the sandbox's end

test('an error of the child is noted and is not its end: the end is told when it is closed, and never as 0 after an error', async () => {
  const told = async (events) => {
    const child = new EventEmitter();
    const notes = [];
    let answer;
    endOf(child, (error) => notes.push(error.code)).then((code) => { answer = code; });
    const seen = [];
    for (const [name, value] of events) {
      child.emit(name, value);
      await new Promise((go) => { setImmediate(go); });
      seen.push(answer);
    }
    return { answer, notes, seen };
  };
  const failedKill = Object.assign(new Error('kill EPERM'), { code: 'EPERM', syscall: 'kill' });
  // A signal that did not reach it: it still lives, so nothing is answered until it is closed.
  assert.deepEqual(await told([['error', failedKill]]), { answer: undefined, notes: ['EPERM'], seen: [undefined] });
  assert.deepEqual(await told([['error', failedKill], ['close', 0]]), { answer: 1, notes: ['EPERM'], seen: [undefined, 1] });
  assert.deepEqual(await told([['error', failedKill], ['error', failedKill], ['close', 7]]), { answer: 7, notes: ['EPERM', 'EPERM'], seen: [undefined, undefined, 7] });
  // A start that failed: Node closes it with a number below zero.
  assert.equal((await told([['error', Object.assign(new Error('spawn'), { code: 'ENOENT' })], ['close', -2]])).answer, 1);
  assert.equal((await told([['error', failedKill], ['close', null]])).answer, 1);
  // No error: the status it ended with, and 1 for one that a signal ended. "exit" alone is not the end.
  assert.deepEqual(await told([['exit', 0]]), { answer: undefined, notes: [], seen: [undefined] });
  assert.equal((await told([['exit', 0], ['close', 0]])).answer, 0);
  assert.equal((await told([['close', 3]])).answer, 3);
  assert.equal((await told([['close', null]])).answer, 1);
});

test('with real processes: one that cannot be started is closed and answers 1, one that ends answers its status, one that is killed answers 1', { timeout: 20_000 }, async () => {
  const none = join(scratch, 'no-such-program');
  for (const stdio of ['inherit', ['pipe', 'inherit', 'inherit']]) {
    const notes = [];
    const child = spawn(none, [], { stdio });
    child.stdin?.on('error', () => {}).end('a ticket');
    assert.equal(await endOf(child, (error) => notes.push(`${error.code} ${error.syscall}`)), 1);
    assert.deepEqual(notes, [`ENOENT spawn ${none}`]);
  }
  const node = (code) => spawn(process.execPath, ['-e', code], { stdio: ['pipe', 'ignore', 'ignore'] });
  const never = () => assert.fail('no error is told of these');
  assert.equal(await endOf(node('process.exit(5)'), never), 5);
  assert.equal(await endOf(node('process.exit(0)'), never), 0);
  const waiting = node('setInterval(() => {}, 1000)');
  const ended = endOf(waiting, never);
  waiting.kill('SIGKILL');
  assert.equal(await ended, 1);
  nothingChanged();
});

// ------------------------------------------------------------------------------- the first run and the tracked picture

const IMAGE = Buffer.from('a small file that stands for the picture');
const IMAGE_RECORD = { file: PICTURE, sha256: createHash('sha256').update(IMAGE).digest('hex'), bytes: IMAGE.length };
/** What a checkout with the tracked picture holds: the record and the picture. */
const TRACKED = { [RECORD]: JSON.stringify(IMAGE_RECORD), [PICTURE]: IMAGE };
const PICTURES = dirname(PICTURE); // public/pass-nft

/** A made-up checkout under a name of this test, with these files in it. */
function checkout(name, files = {}) {
  const root = join(scratch, name);
  mkdirSync(root);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}
const refused = (name, what) => `${name} ${what}, and this checkout has no ownership record yet`;

test('a first run finds the three folders absent or empty, or public/pass-nft with exactly the recorded picture', () => {
  assert.equal(firstRunProblem(checkout('first-absent')), null);
  const empty = checkout('first-empty');
  for (const name of ['.rig', 'test-results/pass-nft', PICTURES]) mkdirSync(join(empty, name), { recursive: true });
  assert.equal(firstRunProblem(empty), null);

  const tracked = checkout('first-tracked', TRACKED);
  assert.equal(firstRunProblem(tracked), null);
  for (const name of ['.rig', 'test-results/pass-nft']) mkdirSync(join(tracked, name), { recursive: true });
  assert.equal(firstRunProblem(tracked), null, 'with the two other folders there and empty');
  assert.deepEqual(readFileSync(join(tracked, PICTURE)), IMAGE, 'it only looked');
});

test('any other picture, and a picture without its record, stops the first run, and the line says what was found', () => {
  const sameLength = Buffer.from(IMAGE);
  sameLength[0] ^= 1;
  const other = `holds another picture than the recorded one (${RECORD})`;
  const noRecord = `holds a picture, and the tracked record of it (${RECORD}) is missing or not in its form`;
  for (const [name, files, what] of [
    ['same-length', { ...TRACKED, [PICTURE]: sameLength }, other],
    ['longer', { ...TRACKED, [PICTURE]: Buffer.concat([IMAGE, Buffer.from('!')]) }, other],
    ['no-bytes', { ...TRACKED, [PICTURE]: '' }, other],
    // The hash is right and the byte count is not: the record does not fit this file.
    ['wrong-count', { ...TRACKED, [RECORD]: JSON.stringify({ ...IMAGE_RECORD, bytes: IMAGE.length + 1 }) }, other],
    ['no-record', { [PICTURE]: IMAGE }, noRecord],
    ['bad-record', { ...TRACKED, [RECORD]: 'not json' }, noRecord],
    // A record of any other file is no record of this one.
    ['other-file', { ...TRACKED, [RECORD]: JSON.stringify({ ...IMAGE_RECORD, file: `${PICTURES}/another.png` }) }, noRecord],
  ]) {
    assert.equal(firstRunProblem(checkout(`first-${name}`, files)), refused(PICTURES, what), name);
  }
});

test('nothing may lie beside the recorded picture or in its place: a second file, another name, a link, a folder', () => {
  const beside = (...names) => ({ ...TRACKED, ...Object.fromEntries(names.map((name) => [`${PICTURES}/${name}`, IMAGE])) });
  const more = 'holds something else than the tracked picture';
  assert.equal(firstRunProblem(checkout('beside-one', beside('notes.txt'))), refused(PICTURES, `${more} ("notes.txt")`));
  assert.equal(firstRunProblem(checkout('beside-hidden', beside('.hidden'))), refused(PICTURES, `${more} (".hidden")`));
  assert.match(firstRunProblem(checkout('beside-five', beside('1', '2', '3', '4', '5'))), / than the tracked picture \("\d", "\d", "\d" and 2 more\), and /);
  assert.equal(firstRunProblem(checkout('another-name', { [RECORD]: TRACKED[RECORD], [`${PICTURES}/another.png`]: IMAGE })), refused(PICTURES, `${more} ("another.png")`));

  const noFile = refused(PICTURES, 'holds a link or no plain file under the picture\'s name');
  // The link leads to the very bytes that the record names.
  const linked = checkout('picture-linked', { [RECORD]: TRACKED[RECORD], 'elsewhere.png': IMAGE });
  mkdirSync(join(linked, PICTURES), { recursive: true });
  symlinkSync(join(linked, 'elsewhere.png'), join(linked, PICTURE));
  assert.equal(firstRunProblem(linked), noFile);
  const folder = checkout('picture-folder', { [RECORD]: TRACKED[RECORD] });
  mkdirSync(join(folder, PICTURE), { recursive: true });
  assert.equal(firstRunProblem(folder), noFile);

  // The folder itself as a link to one that holds exactly the recorded picture.
  const folderLinked = checkout('pictures-linked', { [RECORD]: TRACKED[RECORD], 'elsewhere/after-hours-midnight-vinyl.png': IMAGE });
  mkdirSync(join(folderLinked, 'public'));
  symlinkSync(join(folderLinked, 'elsewhere'), join(folderLinked, PICTURES));
  assert.equal(firstRunProblem(folderLinked), refused(PICTURES, 'is no empty folder'));
});

test('the two other folders keep their rule: what they hold stops the first run, also beside the recorded picture', () => {
  for (const [name, path] of [['.rig', '.rig/pass-nft-artwork.json'], ['test-results/pass-nft', 'test-results/pass-nft/checks.json']]) {
    const files = { ...TRACKED, [path]: '{}' };
    assert.equal(firstRunProblem(checkout(`holds-${name.replace('/', '-')}`, files)), refused(name, 'is no empty folder'));
  }
});

test('run paint has nothing to paint where the picture is the recorded one, and only there', () => {
  const tracked = checkout('paint-tracked', TRACKED);
  assert.match(paintProblem(tracked), /^The public picture here is already the one that is recorded under version control \(scripts\/pass-nft\/artwork-record\.json\)\. Nothing was painted: a new artwork is a new picture and a new record, in commits of their own$/);
  assert.deepEqual(readFileSync(join(tracked, PICTURE)), IMAGE);
  assert.equal(paintProblem(checkout('paint-none', { [RECORD]: TRACKED[RECORD] })), null, 'no picture');
  assert.equal(paintProblem(checkout('paint-other', { ...TRACKED, [PICTURE]: 'another picture' })), null, 'another picture');
  assert.equal(paintProblem(checkout('paint-no-record', { [PICTURE]: IMAGE })), null, 'no tracked record');
  nothingChanged();
});

// ------------------------------------------------------------------------------------------ after the stop

test('the stop is believed only of the very container that was accepted: there, and not running', () => {
  const id = 'e'.repeat(64);
  const other = 'f'.repeat(64);
  assert.equal(notStopped(id, `${id} false`), null);
  assert.match(notStopped(id, `${id} true`), /still says that it runs/);
  assert.match(notStopped(id, null), /has no container of that id any more, so nothing says that it was stopped/);
  assert.match(notStopped(id, `${other} false`), /did not answer about that container/, 'another container that does not run');
  for (const answer of ['', 'false', id, `${id} false extra`, `${id}  false`, `${id} False`, `${id.slice(0, 12)} false`, `${id} false\n${other} false`]) {
    assert.match(notStopped(id, answer), /did not answer about that container, or not in the form asked for/, JSON.stringify(answer));
  }
});
