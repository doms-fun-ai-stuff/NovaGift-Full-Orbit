// The live session file on its own: what may start, what never starts again, and what a part may still pay. No network;
// every session here lives in a temporary folder.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { COMMAND_LOCK, FAUCET_CAP, SESSION_PATH, finishParts, holdFolder, openSession, readSession, recordRotation, startParts, startProblem, stopSession, takeAllowance, takeFaucet, usedUp } from './live-session.mjs';

const ACCOUNTS = { host: 'GHOST', distribution: 'GDIST', guestA: 'GA', guestB: 'GB' };
const DAY = { date: '2099-01-01', commit: 'abc', offset: 2000, accounts: ACCOUNTS };
const TWO = [{ part: 'round-trip', xlm: 2 }];
const SIX = [{ part: 'open-and-track', xlm: 6 }];

function inFolder(work) {
  const dir = mkdtempSync(join(tmpdir(), 'live-session-'));
  try {
    return work(join(dir, '.rig', 'live-session.json'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const startable = (session, over = {}) => startProblem(session, { ...DAY, parts: ['open-and-track'], ...over });

test('the session lives in .rig, which git ignores, and only its owner can read it', () =>
  inFolder((path) => {
    assert.match(SESSION_PATH, /\.rig\/live-session\.json$/);
    openSession(path, DAY);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepEqual([existsSync(path + '.lock'), existsSync(path + '.next')], [false, false]);
  }));

test('a part with any mark is refused, whatever became of it, and after a bad one every other part is refused too', () => {
  for (const result of ['passed', 'failed', 'interrupted', 'running']) {
    inFolder((path) => {
      openSession(path, DAY);
      startParts(path, TWO);
      if (result !== 'running') finishParts(path, ['round-trip'], result);
      const session = readSession(path);
      assert.match(startable(session, { parts: ['round-trip'] }), new RegExp(`round-trip was started already \\(${result}\\)`));
      assert.throws(() => startParts(path, TWO), /started already/);
      if (result === 'passed') assert.equal(startable(session), null);
      else assert.match(startable(session), new RegExp(`round-trip is ${result} in the session of this folder`));
    });
  }
});

test('the first result stays: an interrupted part does not become a passed one', () =>
  inFolder((path) => {
    openSession(path, DAY);
    startParts(path, TWO);
    finishParts(path, ['round-trip'], 'interrupted');
    finishParts(path, ['round-trip'], 'passed');
    assert.equal(readSession(path).parts['round-trip'].result, 'interrupted');
  }));

test('another date, offset or key is refused, and so is a session that was stopped', () =>
  inFolder((path) => {
    openSession(path, DAY);
    const session = readSession(path);
    assert.equal(startable(session), null);
    assert.match(startable(session, { date: '2099-01-02' }), /session of 2099-01-01, not of 2099-01-02/);
    assert.match(startable(session, { offset: 6300 }), /RIG_PORT_OFFSET=2000, not on 6300/);
    assert.match(startable(session, { accounts: { ...ACCOUNTS, guestA: 'GX' } }), /wallets of this folder are not the ones/);
    stopSession(path, 'Horizon answered with HTTP 429');
    stopSession(path, 'a later reason');
    assert.match(startable(readSession(path)), /the session was stopped: Horizon answered with HTTP 429\. .*reading only.*new folder/);
  }));

test('a refusal by the ledger is written down on its own, also when something else stopped the session before', () => {
  for (const [first, ledger, silent] of [['the ledger', true, 'the ledger'], ['a payment too many', false, 'a later refusal']]) {
    inFolder((path) => {
      stopSession(path, 'no session yet', { ledger: true });
      assert.equal(existsSync(path), false, 'and none begins with it');
      openSession(path, DAY);
      stopSession(path, first, { ledger });
      if (!ledger) assert.equal(readSession(path).ledgerSilent, undefined);
      stopSession(path, 'a later refusal', { ledger: true });
      assert.deepEqual([readSession(path).stopped.reason, readSession(path).ledgerSilent], [first, silent]);
    });
  }
});

test('a folder is used up by a stop and by every part that did not pass', () =>
  inFolder((path) => {
    assert.equal(usedUp(readSession(path)), false);
    openSession(path, DAY);
    assert.equal(usedUp(readSession(path)), false);
    startParts(path, TWO);
    assert.equal(usedUp(readSession(path)), true, 'a part under way');
    finishParts(path, ['round-trip'], 'passed');
    assert.equal(usedUp(readSession(path)), false);
    stopSession(path, 'anything');
    assert.equal(usedUp(readSession(path)), true);
  }));

test('one live command holds the folder; another is refused, and only the owner gives it back', () =>
  inFolder((session) => {
    assert.match(COMMAND_LOCK, /\.rig\/live-command\.lock$/);
    const path = join(session, '..', 'live-command.lock');
    const release = holdFolder(path);
    assert.deepEqual([JSON.parse(readFileSync(path, 'utf8')).pid, statSync(path).mode & 0o777], [process.pid, 0o600]);
    assert.throws(() => holdFolder(path), new RegExp(`another live command \\(process ${process.pid}\\) runs in this folder`));
    // Somebody else's lock in its place is not removed.
    writeFileSync(path, JSON.stringify({ pid: 2 ** 30, at: 'x' }));
    release();
    assert.equal(existsSync(path), true);
    assert.throws(() => holdFolder(path), /an earlier live command \(process 1073741824\) ended without giving this folder back/);
    writeFileSync(path, '');
    assert.throws(() => holdFolder(path), /an earlier live command ended without/);
    rmSync(path);
    holdFolder(path)();
    assert.equal(existsSync(path), false);
  }));

test('guest B gets a fresh key once, and no other key may change with it', () =>
  inFolder((path) => {
    openSession(path, DAY);
    recordRotation(path, ACCOUNTS); // the key was still unused: nothing changed
    assert.equal(readSession(path).guestBRotated, null);
    assert.throws(() => recordRotation(path, { ...ACCOUNTS, guestA: 'GX' }), /another key than guest B's/);
    recordRotation(path, { ...ACCOUNTS, guestB: 'GB2' });
    assert.deepEqual([readSession(path).guestBRotated.from, readSession(path).accounts.guestB], ['GB', 'GB2']);
    assert.throws(() => recordRotation(path, { ...ACCOUNTS, guestB: 'GB3' }), /for a second time/);
  }));

test('an amount is taken before it is sent, once for each hash, to the last stroop and not one further', () =>
  inFolder((path) => {
    openSession(path, DAY);
    assert.throws(() => takeAllowance(path, 'open-and-track', { hash: 'h0', stroops: 1n }), /not started in the live session/);
    startParts(path, SIX);
    assert.deepEqual(takeAllowance(path, 'open-and-track', { hash: 'h1', stroops: 59_999_999n }), { again: false, left: 1n });
    assert.deepEqual(takeAllowance(path, 'open-and-track', { hash: 'h1', stroops: 59_999_999n }), { again: true, left: 1n });
    assert.throws(() => takeAllowance(path, 'open-and-track', { hash: 'h2', stroops: 2n }), /2 stroops is more than the 1 stroops/);
    assert.deepEqual(takeAllowance(path, 'open-and-track', { hash: 'h3', stroops: 1n }), { again: false, left: 0n });
    assert.equal(readSession(path).parts['open-and-track'].takenStroops, '60000000');
    finishParts(path, ['open-and-track'], 'passed');
    assert.throws(() => takeAllowance(path, 'open-and-track', { hash: 'h1', stroops: 1n }), /is passed in the live session, so it may not pay/);
  }));

test('the faucet makes twelve accounts in a session, the wallet scripts\' own counted, and refuses the thirteenth', () =>
  inFolder((path) => {
    openSession(path, { ...DAY, faucet: ['F1', 'F2', 'F3', 'F4', 'F5', 'F6'] });
    for (let i = 7; i <= FAUCET_CAP; i += 1) assert.equal(takeFaucet(path, 'F' + i, 'a test'), i);
    assert.equal(takeFaucet(path, 'F12', 'a test'), 12, 'asking again for the same account is no new one');
    assert.throws(() => takeFaucet(path, 'F13', 'a test'), /account 13 of the 12/);
    assert.equal(readSession(path).faucet.length, 12);
  }));

test('a file that cannot be read, or a lock left behind, starts nothing', () =>
  inFolder((path) => {
    openSession(path, DAY);
    writeFileSync(path + '.lock', '');
    assert.throws(() => startParts(path, TWO), /locked by a process that did not finish/);
    rmSync(path + '.lock');
    assert.deepEqual(readSession(path).parts, {});
    writeFileSync(path, '{ half');
    assert.throws(() => openSession(path, DAY), /cannot be read/);
    assert.equal(readFileSync(path, 'utf8'), '{ half', 'what is there stays for whoever examines it');
  }));
