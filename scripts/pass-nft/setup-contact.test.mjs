// node --test scripts/pass-nft/setup-contact.test.mjs
// The launcher of one step of the setup: the table of steps and what a step may send, the command line that is written
// for the chain tool, where the state folder and the send record may lie, and what the command ends with. No network,
// no sandbox, no run, no key: every folder here is a temporary one. (That the tool takes these command lines is tried
// in chain/setup-words.test.mjs, which needs the tool; the launcher as a whole is shown by its rehearsal, in a slot.)
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { LIMITS } from './reads-relay.mjs';
import {
  SETUP_LIMITS, checkSendRecord, checkStateHome, checkWitness, readCommandLine, setupStep, stateFileIn, takeLock, verdictOfStep, witnessOf,
} from './setup-contact.mjs';
import { FORMS, MOST_SETUP_SENDS, NETWORK_PASSPHRASE, STATE_DIR_INSIDE, STEPS, stepOf, toolWords, valuesOf } from './setup-steps.mjs';

process.umask(0o077);
let folder;
before(() => { folder = realpathSync(mkdtempSync(join(tmpdir(), 'setup-contact-test-'))); });
after(() => { rmSync(folder, { recursive: true, force: true }); });

const URL_INSIDE = 'http://127.0.0.1:41234';
const WASM = '/somewhere/first-contact.wasm';
const GOOD = { name: 'After Hours', symbol: 'AFTR', 'base-uri': 'https://novapass.invalid/after-hours/', 'budget-stroops': '100000000', 'max-fee-stroops': '55000000' };
const valuesFor = (name) => STEPS[name].takes.map((key) => GOOD[key]);
const privateFolder = (name) => {
  const made = join(folder, name);
  mkdirSync(made, { mode: 0o700 });
  return made;
};

test('importing the launcher started nothing', () => {
  assert.equal(typeof setupStep, 'function');
  assert.equal(process.exitCode, undefined);
  assert.equal(process.listenerCount('SIGHUP'), 0, 'its signal handlers come with a run and go with it');
});

// ------------------------------------------------------------------ the table of steps

test('three steps send, one transaction each, and only fund asks Friendbot', () => {
  const sending = Object.entries(STEPS).filter(([, step]) => step.sends > 0).map(([name]) => name);
  assert.deepEqual(sending, ['fund', 'upload', 'deploy']);
  assert.equal(Object.values(STEPS).reduce((sum, step) => sum + step.sends, 0), 3, 'the setup record\'s number');
  assert.ok(sending.every((name) => STEPS[name].sends === 1));
  assert.deepEqual(Object.entries(STEPS).filter(([, step]) => step.friendbot).map(([name]) => name), ['fund']);
});

test('each step that sends has its one place among the sends, and the record of a setup allows three', () => {
  assert.equal(MOST_SETUP_SENDS, 3);
  assert.deepEqual(Object.entries(STEPS).map(([name, step]) => [name, step.before]), [
    ['keys', undefined], ['plan', undefined], ['preflight', undefined], ['fund', 0], ['upload', 1], ['deploy', 2], ['status', undefined], ['reconcile', undefined],
  ]);
});

test('a step that speaks to no ledger sends nothing and asks nobody, so it needs no relay', () => {
  const offline = Object.entries(STEPS).filter(([, step]) => !step.rpc);
  assert.deepEqual(offline.map(([name]) => name), ['keys', 'plan', 'status']);
  assert.ok(offline.every(([, step]) => step.sends === 0 && step.friendbot === false));
});

test('the table cannot be changed by whoever loads it', () => {
  assert.ok(Object.isFrozen(STEPS) && Object.values(STEPS).every((step) => Object.isFrozen(step) && Object.isFrozen(step.takes)));
  assert.ok(Object.isFrozen(FORMS) && Object.isFrozen(SETUP_LIMITS));
  assert.throws(() => stepOf('mint'), /The steps are keys, plan, preflight, fund, upload, deploy, status, reconcile/);
  assert.throws(() => stepOf('constructor'), /The steps are/);
});

test('the relay stays open longer than a step may take, and a step has more calls than a first contact', () => {
  assert.ok(SETUP_LIMITS.seconds > 420 && SETUP_LIMITS.calls > LIMITS.calls);
  assert.equal(SETUP_LIMITS.callBytes, LIMITS.callBytes);
  assert.equal(SETUP_LIMITS.answerBytes, LIMITS.answerBytes);
});

// ------------------------------------------------------------------ a step's values

test('a step gets its own values, each in its form, in the table\'s order', () => {
  assert.deepEqual(valuesOf('keys', GOOD_FOR('keys')), ['After Hours', 'AFTR', 'https://novapass.invalid/after-hours/']);
  assert.deepEqual(valuesOf('fund', { 'budget-stroops': '100000000' }), ['100000000']);
  assert.deepEqual(valuesOf('status', {}), []);
  assert.deepEqual(valuesOf('reconcile', { name: undefined }), [], 'an option that was not given is no value');
});

/** Only the values that a step takes, from GOOD. */
function GOOD_FOR(name) {
  return Object.fromEntries(STEPS[name].takes.map((key) => [key, GOOD[key]]));
}

test('a value that is missing, out of its form or not the step\'s own stops the step', () => {
  assert.throws(() => valuesOf('fund', {}), /needs --budget-stroops in its form/);
  assert.throws(() => valuesOf('fund', { 'budget-stroops': '0' }), /needs --budget-stroops/);
  assert.throws(() => valuesOf('fund', { 'budget-stroops': '1e9' }), /needs --budget-stroops/);
  assert.throws(() => valuesOf('fund', { 'budget-stroops': 100000000 }), /needs --budget-stroops/, 'a number is no text');
  assert.throws(() => valuesOf('upload', { 'max-fee-stroops': '5', name: 'After Hours' }), /does not take --name/);
  assert.throws(() => valuesOf('status', { 'max-fee-stroops': '5' }), /does not take --max-fee-stroops/);
  assert.throws(() => valuesOf('keys', { ...GOOD_FOR('keys'), symbol: 'aftr' }), /needs --symbol/);
  assert.throws(() => valuesOf('keys', { ...GOOD_FOR('keys'), 'base-uri': 'http://novapass.invalid/a/' }), /needs --base-uri/);
  assert.throws(() => valuesOf('keys', { ...GOOD_FOR('keys'), 'base-uri': 'https://novapass.invalid/a/?x=1' }), /needs --base-uri/);
});

test('no value can be taken for an option: none begins with a dash, and none holds a line break', () => {
  for (const [key, form] of Object.entries(FORMS)) {
    assert.equal(form.test('--state'), false, key);
    assert.equal(form.test(`${GOOD[key]}\n--state`), false, key);
    assert.equal(form.test(GOOD[key]), true, key);
  }
  assert.ok(FORMS.name.test('NovaPass: After Hours'), 'a colon and a space are part of a name');
  assert.equal(FORMS.name.test('-After Hours'), false);
  assert.equal(FORMS.name.test('A'.repeat(41)), false);
});

// ------------------------------------------------------------------ the tool's command line

test('each step is one command of the tool, on the one state directory and the one network', () => {
  const state = ['--state', STATE_DIR_INSIDE];
  const at = { url: URL_INSIDE, wasm: WASM };
  assert.deepEqual(toolWords('keys', valuesFor('keys'), at), [
    'keys', ...state, '--network', 'testnet', '--passphrase', NETWORK_PASSPHRASE,
    '--base-uri', GOOD['base-uri'], '--name', 'After Hours', '--symbol', 'AFTR',
  ]);
  assert.deepEqual(toolWords('plan', valuesFor('plan'), at), ['plan', ...state, '--wasm', WASM, '--max-fee-stroops', '55000000']);
  assert.deepEqual(toolWords('preflight', valuesFor('preflight'), at), ['preflight', ...state, '--wasm', WASM, '--rpc-url', URL_INSIDE, '--max-fee-stroops', '55000000']);
  assert.deepEqual(toolWords('fund', valuesFor('fund'), at), [
    'fund', ...state, '--rpc-url', URL_INSIDE, '--friendbot-url', `${URL_INSIDE}/friendbot`, '--budget-stroops', '100000000',
  ]);
  assert.deepEqual(toolWords('upload', valuesFor('upload'), at), ['upload', ...state, '--wasm', WASM, '--rpc-url', URL_INSIDE, '--max-fee-stroops', '55000000']);
  assert.deepEqual(toolWords('deploy', valuesFor('deploy'), at), ['deploy', ...state, '--rpc-url', URL_INSIDE, '--max-fee-stroops', '55000000']);
  assert.deepEqual(toolWords('status', [], {}), ['status', ...state]);
  assert.deepEqual(toolWords('reconcile', [], at), ['status', ...state, '--reconcile', '--rpc-url', URL_INSIDE]);
  assert.equal(NETWORK_PASSPHRASE, 'Test SDF Network ; September 2015');
});

test('no step\'s command line names a command that mints, and none is `verify`', () => {
  for (const name of Object.keys(STEPS)) {
    const [command] = toolWords(name, valuesFor(name), { url: URL_INSIDE, wasm: WASM });
    assert.ok(['keys', 'plan', 'preflight', 'fund', 'upload', 'deploy', 'status'].includes(command), name);
  }
});

test('a step that speaks to the ledger is given the listener inside the sandbox and no other address', () => {
  for (const url of [undefined, '', 'https://soroban-testnet.stellar.org', 'http://localhost:8000', 'http://127.0.0.1:8000/', 'http://127.0.0.1:8000/x', 'http://127.0.0.1']) {
    assert.throws(() => toolWords('deploy', valuesFor('deploy'), { url }), /needs the address of the listener inside the sandbox/, String(url));
  }
  assert.throws(() => toolWords('upload', valuesFor('upload'), { url: URL_INSIDE }), /needs the program file/);
});

test('the program inside checks the values again: a word out of its form, or one too many, writes no command line', () => {
  assert.throws(() => toolWords('fund', ['--state'], { url: URL_INSIDE }), /not in its form/);
  assert.throws(() => toolWords('fund', ['100000000', 'more'], { url: URL_INSIDE }), /takes 1 values/);
  assert.throws(() => toolWords('status', ['x'], {}), /takes 0 values/);
  assert.throws(() => toolWords('keys', ['After Hours', 'AFTR'], {}), /takes 3 values/);
});

// ------------------------------------------------------------------ the state folder and the send record

test('the state folder is a private folder of this user\'s own, named by its whole real path', () => {
  const home = privateFolder('state-good');
  assert.equal(checkStateHome(home, privateFolder('a-checkout-elsewhere')), home);
  assert.throws(() => checkStateHome('state', folder), /whole path of a folder/);
  assert.throws(() => checkStateHome(`${home}/`, folder), /whole path of a folder/);
  assert.throws(() => checkStateHome(join(folder, 'missing'), folder), /not a real folder of this user's own with mode 700/);
  const open = privateFolder('state-open');
  chmodSync(open, 0o750);
  assert.throws(() => checkStateHome(open, folder), /mode 700/);
  const link = join(folder, 'state-link');
  symlinkSync(home, link);
  assert.throws(() => checkStateHome(link, folder), /not a real folder/, 'a link to a good folder is no folder');
  const inner = join(privateFolder('state-outer'), 'inner');
  mkdirSync(inner, { mode: 0o700 });
  symlinkSync(join(folder, 'state-outer'), join(folder, 'outer-link'));
  assert.throws(() => checkStateHome(join(folder, 'outer-link', 'inner'), folder), /not named by its whole real path/);
});

test('the state folder is no part of the checkout, which the sandbox shows whole', () => {
  const checkout = privateFolder('checkout');
  const inside = join(checkout, 'state');
  mkdirSync(inside, { mode: 0o700 });
  assert.throws(() => checkStateHome(inside, checkout), /lies in this checkout/);
  assert.throws(() => checkStateHome(checkout, checkout), /lies in this checkout/);
});

test('the send record lies in a private folder that the sandbox cannot see', () => {
  const checkout = privateFolder('checkout-2');
  const home = privateFolder('state-2');
  const counts = privateFolder('counts');
  assert.equal(checkSendRecord(join(counts, 'setup.record'), home, checkout), join(counts, 'setup.record'), 'the file itself need not exist yet');
  assert.throws(() => checkSendRecord('setup.record', home, checkout), /whole path of a file/);
  assert.throws(() => checkSendRecord(join(home, 'setup.record'), home, checkout), /in or around the state folder/);
  mkdirSync(join(home, 'deeper'), { mode: 0o700 });
  assert.throws(() => checkSendRecord(join(home, 'deeper', 'setup.record'), home, checkout), /in or around the state folder/);
  const around = privateFolder('around');
  const nested = join(around, 'state');
  mkdirSync(nested, { mode: 0o700 });
  assert.throws(() => checkSendRecord(join(around, 'setup.record'), nested, checkout), /in or around the state folder/, 'a folder that holds the state folder');
  mkdirSync(join(checkout, 'counts'), { mode: 0o700 });
  assert.throws(() => checkSendRecord(join(checkout, 'counts', 'setup.record'), home, checkout), /lies in this checkout/);
  const open = privateFolder('counts-open');
  chmodSync(open, 0o755);
  assert.throws(() => checkSendRecord(join(open, 'setup.record'), home, checkout), /mode 700/);
  assert.throws(() => checkSendRecord(join(folder, 'no-such-folder', 'setup.record'), home, checkout), /not a real folder/);
});

// ------------------------------------------------------------------ what the command ends with

const PLANNED = { code: 0, asked: false, withRelay: true, stoppedBy: null, counts: { passed: 7, refused: 0, unanswered: 0, cancelled: 0 }, unrecorded: 0, tidied: true };

test('the command ends with 0 only when every part of the run was as planned, and names each thing that was not', () => {
  assert.deepEqual(verdictOfStep(PLANNED), { code: 0, why: [] });
  const not = (change, what, code = 1) => {
    const verdict = verdictOfStep({ ...PLANNED, ...change });
    assert.equal(verdict.code, code, what);
    assert.ok(verdict.why.includes(what), `${what}: ${verdict.why.join('; ')}`);
  };
  not({ code: 2 }, 'the sandbox did not end with 0', 2);
  not({ code: 3 }, 'the sandbox did not end with 0', 3);
  not({ code: null }, 'the sandbox did not end with 0');
  not({ asked: true }, 'the sandbox, or this command, was asked to end');
  not({ tidied: false }, 'the tidying was not complete');
  not({ stoppedBy: 'send_budget_spent' }, 'the relay stopped the run');
  not({ counts: { ...PLANNED.counts, refused: 1 } }, 'the relay refused something');
  not({ counts: { ...PLANNED.counts, unanswered: 1 } }, 'a call was not answered');
  not({ counts: { ...PLANNED.counts, cancelled: 1 } }, 'a call was still out when the relay closed');
  not({ unrecorded: 2 }, 'a line of the relay\'s own log was not written');
  not({ counts: undefined }, 'the relay refused something');
  not({ withRelay: undefined }, 'it is not known whether a relay was open');
  assert.deepEqual(verdictOfStep({}).code, 1, 'nothing known is nothing held');
});

test('a step that sent what it was to send and then heard a refusal does not end with 0, whatever the tool said', () => {
  const verdict = verdictOfStep({ ...PLANNED, code: 0, stoppedBy: 'send_not_in_this_run', counts: { passed: 9, refused: 1, unanswered: 0, cancelled: 0 } });
  assert.equal(verdict.code, 1);
  assert.deepEqual(verdict.why, ['the relay stopped the run', 'the relay refused something']);
});

test('a step without a relay is judged by the sandbox and the tidying alone, and a relay\'s counts are not asked for', () => {
  assert.deepEqual(verdictOfStep({ code: 0, asked: false, withRelay: false, tidied: true }), { code: 0, why: [] });
  assert.equal(verdictOfStep({ code: 2, asked: false, withRelay: false, tidied: true }).code, 2);
  assert.deepEqual(verdictOfStep({ code: 0, asked: true, withRelay: false, tidied: true }).why, ['the sandbox, or this command, was asked to end']);
});

// ------------------------------------------------------------------ no run begins

const RUN = { approval: 'a test, no network', revision: 'ab'.repeat(20), stateSha256: 'ef'.repeat(32), recordSha256: 'new' };

test('without a step, an approval, a whole revision or the step\'s values no run begins', async () => {
  const home = privateFolder('state-3');
  await assert.rejects(setupStep({ ...RUN, step: 'mint', stateHome: home }), /The steps are/);
  await assert.rejects(setupStep({ ...RUN, step: 'status', approval: 'x', stateHome: home }), /--approval is the reference/);
  await assert.rejects(setupStep({ ...RUN, step: 'status', revision: 'abc', stateHome: home }), /--revision is the reviewed commit/);
  await assert.rejects(setupStep({ ...RUN, step: 'fund', stateHome: home }), /needs --budget-stroops/);
  await assert.rejects(setupStep({ ...RUN, step: 'status', stateHome: home, name: 'After Hours' }), /does not take --name/);
  await assert.rejects(setupStep({ ...RUN, step: 'deploy', stateHome: home, 'max-fee-stroops': '5', wasm: '/x.wasm' }), /does not take --wasm/);
  await assert.rejects(setupStep({ ...RUN, step: 'upload', stateHome: home, 'max-fee-stroops': '5' }), /needs --wasm/);
  assert.equal(process.listenerCount('SIGTERM'), 0, 'nothing was begun');
});

test('a step that speaks to the ledger needs the roots\' digest, a relay log, and the send record\'s number', async () => {
  const home = privateFolder('state-4');
  const good = { ...RUN, step: 'reconcile', stateHome: home, rootsSha256: 'cd'.repeat(32), relayLog: join(folder, 'relay.log'), sendRecord: join(folder, 'counts-4', 'setup.record'), sends: '3' };
  await assert.rejects(setupStep({ ...good, rootsSha256: undefined }), /--roots-sha256/);
  await assert.rejects(setupStep({ ...good, relayLog: 'relay.log' }), /--relay-log is the whole path/);
  for (const sends of [undefined, '0', '4', '20', '3.5', 3]) await assert.rejects(setupStep({ ...good, sends }), /--sends is the most transactions the send record allows, 1 to 3/, String(sends));
});

test('a step that speaks to no ledger takes no relay log, no roots\' digest and no number of sends', async () => {
  const home = privateFolder('state-5');
  for (const more of [{ sends: '3' }, { relayLog: join(folder, 'r.log') }, { rootsSha256: 'cd'.repeat(32) }]) {
    await assert.rejects(setupStep({ ...RUN, step: 'status', stateHome: home, ...more }), /speaks to no ledger/);
  }
});

test('every step needs both witness words, each 64 digits or the word new', async () => {
  const home = privateFolder('state-7');
  const run = { ...RUN, step: 'status', stateHome: home };
  for (const word of [undefined, '', 'NEW', 'none', 'ef'.repeat(31), 'EF'.repeat(32), `${'ef'.repeat(32)} `]) {
    await assert.rejects(setupStep({ ...run, stateSha256: word }), /--state-sha256 and --record-sha256 are what the witness last took/, String(word));
    await assert.rejects(setupStep({ ...run, recordSha256: word }), /--state-sha256 and --record-sha256 are what the witness last took/, String(word));
  }
});

// ------------------------------------------------------------------ the witness and the lock

const sumOf = (text) => createHash('sha256').update(text).digest('hex');
/** A state folder with its state file and a folder for the send record, as a setup has them after `keys`. */
function histories(name, { state = '{"a":1}\n', record = null } = {}) {
  const stateHome = privateFolder(`state-${name}`);
  const counts = privateFolder(`counts-${name}`);
  const sendRecord = join(counts, 'setup.record');
  if (state !== null) {
    mkdirSync(join(stateHome, 'chain'), { mode: 0o700 });
    writeFileSync(stateFileIn(stateHome), state, { mode: 0o600 });
  }
  if (record !== null) writeFileSync(sendRecord, record, { mode: 0o600 });
  return { stateHome, sendRecord, lock: `${sendRecord}.lock` };
}

test('what a witness takes of a file: the word new when it is not there, otherwise the SHA-256 of its bytes', () => {
  const { stateHome, sendRecord } = histories('w1', { state: 'one\n' });
  assert.equal(stateFileIn(stateHome), join(stateHome, 'chain', 'state.json'));
  assert.equal(witnessOf(stateFileIn(stateHome)), sumOf('one\n'));
  assert.equal(witnessOf(sendRecord), 'new');
  assert.equal(witnessOf(join(stateHome, 'no-folder', 'state.json')), 'new', 'no folder, no file');
  writeFileSync(sendRecord, '');
  assert.equal(witnessOf(sendRecord), sumOf(''), 'an empty file is there');
});

test('a link, a folder or another thing under the name is not witnessed, and no error names a path', () => {
  const { stateHome, sendRecord } = histories('w2');
  symlinkSync(stateFileIn(stateHome), sendRecord);
  assert.throws(() => witnessOf(sendRecord), /it is a link or cannot be opened \(ELOOP\)/);
  rmSync(sendRecord);
  mkdirSync(sendRecord);
  assert.throws(() => witnessOf(sendRecord), /it is no plain file of this user's own, or too large|it is a link or cannot be opened/);
  const linked = join(folder, 'linked-chain');
  symlinkSync(join(stateHome, 'chain'), linked);
  assert.throws(() => witnessOf(join(linked, 'state.json')), /what should be its folder is a link or no folder/);
  for (const attempt of [() => witnessOf(sendRecord), () => witnessOf(join(linked, 'state.json'))]) {
    assert.throws(attempt, (error) => !error.message.includes(folder));
  }
});

test('keys begins the setup: both words are new, and both folders hold nothing but this run\'s lock', () => {
  const fresh = histories('k1', { state: null });
  writeFileSync(fresh.lock, '1\n');
  const keys = { name: 'keys', ...fresh, stateSha256: 'new', recordSha256: 'new' };
  checkWitness(keys);
  assert.throws(() => checkWitness({ ...keys, stateSha256: 'ab'.repeat(32) }), /The step keys begins the setup: both witness words are `new`/);
  assert.throws(() => checkWitness({ ...keys, recordSha256: 'ab'.repeat(32) }), /both witness words are `new`/);
  writeFileSync(join(fresh.stateHome, 'issuer.key'), 'x');
  assert.throws(() => checkWitness(keys), /holds something already/);
  rmSync(join(fresh.stateHome, 'issuer.key'));
  writeFileSync(join(fresh.sendRecord, '..', 'old.record'), 'x');
  assert.throws(() => checkWitness(keys), /holds something already/);
});

test('every other step goes on from the two histories exactly as their witness took them', () => {
  const state = '{"actions":[]}\n';
  const record = 'send-record 1 most 3 friendbot 1\n';
  const kept = histories('s1', { state, record });
  const step = { name: 'upload', ...kept, stateSha256: sumOf(state), recordSha256: sumOf(record) };
  checkWitness(step);
  // A state that was put back, a record that was changed, and either of them missing.
  assert.throws(() => checkWitness({ ...step, stateSha256: sumOf('{"actions":[1]}\n') }), /The state file is not the bytes that its witness took: its SHA-256 is another\. Nothing is started/);
  assert.throws(() => checkWitness({ ...step, recordSha256: sumOf('x') }), /The send record is not the bytes that its witness took/);
  assert.throws(() => checkWitness({ ...step, recordSha256: 'new' }), /The send record is there, and its witness says that it is not there yet/);
  assert.throws(() => checkWitness({ ...step, stateSha256: 'new' }), /The step upload goes on from a state: only keys takes the word `new` for it/);
  rmSync(kept.sendRecord);
  assert.throws(() => checkWitness(step), /The send record is not there\. Nothing is started/);
  checkWitness({ ...step, recordSha256: 'new' }); // before the first relay was opened there is no record yet
  rmSync(stateFileIn(kept.stateHome));
  assert.throws(() => checkWitness({ ...step, recordSha256: 'new' }), /The state file is not there/);
  // No message says the sum that was found: the witness takes it by its own reading.
  writeFileSync(stateFileIn(kept.stateHome), 'other');
  assert.throws(() => checkWitness({ ...step, recordSha256: 'new' }), (error) => !error.message.includes(sumOf('other')));
});

test('the lock is made once: a second step stops at it, and only the run that made it removes it', () => {
  const { lock } = histories('l1');
  const unlock = takeLock(lock);
  assert.match(readFileSync(lock, 'utf8'), new RegExp(`^${process.pid} \\d{4}-\\d{2}-\\d{2}T[0-9:.]+Z [0-9a-f]{16}\\n$`));
  assert.throws(() => takeLock(lock), /The setup's lock is there: a step of the setup runs now, from this checkout or another, or one ended without tidying\..*Nothing is started/);
  assert.ok(existsSync(lock), 'the refused step left it');
  unlock();
  assert.ok(!existsSync(lock));
  // A lock that is no longer the file this run made is left as it is.
  const again = takeLock(lock);
  rmSync(lock);
  writeFileSync(lock, 'somebody else\n');
  assert.throws(again, /not the file that this run made, and is left as it is/);
  assert.equal(readFileSync(lock, 'utf8'), 'somebody else\n');
  rmSync(lock);
  assert.throws(again, /not the file that this run made/);
});

// ------------------------------------------------------------------ the command line

test('the command line gives each option to its place, and the step\'s own values with it', () => {
  const words = [
    '--step', 'fund', '--approval', 'a test, no network', '--revision', 'ab'.repeat(20), '--state-home', '/somewhere/state',
    '--send-record', '/somewhere/counts/setup.record', '--state-sha256', 'ef'.repeat(32), '--record-sha256', 'new',
    '--roots-sha256', 'cd'.repeat(32), '--relay-log', '/somewhere/fund.relay.log', '--sends', '3', '--budget-stroops', '100000000',
  ];
  assert.deepEqual(readCommandLine(words), {
    step: 'fund', approval: 'a test, no network', revision: 'ab'.repeat(20), stateHome: '/somewhere/state', wasm: undefined,
    rootsSha256: 'cd'.repeat(32), relayLog: '/somewhere/fund.relay.log', sendRecord: '/somewhere/counts/setup.record', sends: '3',
    stateSha256: 'ef'.repeat(32), recordSha256: 'new', 'budget-stroops': '100000000',
  });
});

test('an option twice, an option that is not one, a word without an option, a missing value or no step: no run begins', () => {
  const words = ['--step', 'status', '--approval', 'a test, no network', '--revision', 'ab'.repeat(20)];
  readCommandLine(words);
  assert.throws(() => readCommandLine([...words, '--step', 'fund']), /--step is given more than once\. Nothing is started/);
  assert.throws(() => readCommandLine([...words, '--approval=another']), /--approval is given more than once/);
  assert.throws(() => readCommandLine([...words, '--patience-ms', '1000']), /The command line is not as the head of this file says/);
  assert.throws(() => readCommandLine([...words, '--rehearsal-patience-ms=1000']), /The command line is not as the head of this file says/);
  assert.throws(() => readCommandLine([...words, 'fund']), /The command line is not as the head of this file says/);
  assert.throws(() => readCommandLine([...words, '--sends']), /The command line is not as the head of this file says/);
  assert.throws(() => readCommandLine(words.slice(2)), /--step is one of keys, plan, preflight, fund, upload, deploy, status, reconcile/);
  assert.throws(() => readCommandLine(['--step', 'mint']), /--step is one of/);
});

test('a test\'s own environment is not the one a run starts from: the start is refused before anything is touched', async () => {
  const home = privateFolder('state-6');
  await assert.rejects(setupStep({ ...RUN, step: 'status', stateHome: home }), /Nothing is started/);
  assert.equal(process.listenerCount('SIGTERM'), 0);
});
