import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { RIG_DIR, ROOT } from './config.mjs';
import { createWalletsFile, readWalletsFile, replaceWalletKey } from './wallets-file.mjs';

test('the wallets file is private, exclusive, and its public view holds no secret', (t) => {
  const dir = join(RIG_DIR, `unit-${randomBytes(4).toString('hex')}`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'wallets.json');
  const view = createWalletsFile(path, 123);

  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.deepEqual(Object.keys(view.wallets), ['host', 'distribution', 'guestA', 'guestB', 'webAuth']);
  assert.doesNotMatch(JSON.stringify(view), /"secret"|"S[A-Z2-7]{55}"/);
  assert.equal(readWalletsFile(path).createdLedger, 123);
  const before = readFileSync(path, 'utf8');
  assert.throws(() => createWalletsFile(path, 456));
  assert.equal(readFileSync(path, 'utf8'), before);
});

test('a damaged file is named, and nothing of its content is quoted: it holds keys', (t) => {
  const dir = join(RIG_DIR, `unit-${randomBytes(4).toString('hex')}`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'wallets.json');
  createWalletsFile(path, 7);
  const whole = readFileSync(path, 'utf8');
  const { secret } = readWalletsFile(path).wallets.host;
  // Broken right behind a key, where the words of a failed JSON.parse would show a piece of it.
  for (const text of [whole.replace(`"${secret}"`, `"${secret}" x`), whole.slice(0, whole.indexOf(secret) + 20), '', 'null']) {
    writeFileSync(path, text);
    assert.throws(() => readWalletsFile(path), ({ message }) => /wallets\.json cannot be read|not for Testnet/.test(message) && !message.includes(secret.slice(0, 8)) && !message.includes(ROOT));
  }
});

test('replacing guest B keeps every other key and the file private', (t) => {
  const dir = join(RIG_DIR, `unit-${randomBytes(4).toString('hex')}`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'wallets.json');
  createWalletsFile(path, 7);
  const before = readWalletsFile(path);
  const fresh = replaceWalletKey(path, 'guestB');
  const after = readWalletsFile(path);

  assert.notEqual(fresh, before.wallets.guestB.publicKey);
  assert.equal(after.wallets.guestB.publicKey, fresh);
  for (const role of ['host', 'distribution', 'guestA', 'webAuth']) assert.deepEqual(after.wallets[role], before.wallets[role]);
  assert.equal(after.createdLedger, 7);
  assert.equal(statSync(path).mode & 0o777, 0o600);
});

test('it refuses to write where git would track the file', () => {
  const path = join(ROOT, 'scripts', 'rig', 'lib', 'tracked-wallets.json');
  assert.throws(() => createWalletsFile(path, 1), /git does not ignore it/);
  assert.equal(existsSync(path), false);
});
