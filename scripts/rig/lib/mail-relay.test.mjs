import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { RIG_DIR, ROOT } from './config.mjs';
import { parseAllowlist, readRelay, relayView, withRelay, writeRelay } from './mail-relay.mjs';

const KEY = 're_unit_test_key_never_shown';
const scratch = (t) => {
  const dir = join(RIG_DIR, `unit-${randomBytes(4).toString('hex')}`);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'mail-relay.json');
};

test('relay settings round-trip through a private file and the view never holds the key', (t) => {
  const path = scratch(t);
  const view = writeRelay({ apiKey: KEY, allowlist: [' Me@Example.com', 'me@example.com', 'two@example.org'], from: null }, path);
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(view, { keyStored: true, allowlist: ['me@example.com', 'two@example.org'], from: null });
  assert.doesNotMatch(JSON.stringify(view), /re_unit/);
  assert.equal(readRelay(path).apiKey, KEY);
});

test('only the mail sink row receives the relay variables', () => {
  const rows = [{ name: 'mail' }, { name: 'api' }, { name: 'worker' }, { name: 'web' }];
  const relay = { apiKey: KEY, allowlist: ['me@example.com'], from: 'NovaGift <studio@example.com>' };
  const out = withRelay(rows, relay);
  assert.deepEqual(out[0].extraEnv, { MAIL_RELAY_API_KEY: KEY, MAIL_RELAY_ALLOWLIST: 'me@example.com', MAIL_RELAY_FROM: 'NovaGift <studio@example.com>' });
  assert.ok(out.slice(1).every((row) => !('extraEnv' in row)));
  assert.equal(withRelay(rows, null), rows);
});

test('bad input is refused, and a broken file never echoes its contents', (t) => {
  assert.throws(() => parseAllowlist('not-an-address'), /Not an email address/);
  assert.throws(() => parseAllowlist(' , '), /at least one/);
  assert.throws(() => writeRelay({ apiKey: 'short', allowlist: ['me@example.com'] }, scratch(t)), /API key/);
  const path = scratch(t);
  writeRelay({ apiKey: KEY, allowlist: ['me@example.com'] }, path);
  writeFileSync(path, readFileSync(path, 'utf8').slice(0, 40), { mode: 0o600 });
  assert.throws(() => readRelay(path), (error) => !error.message.includes('re_unit') && /not valid JSON/.test(error.message));
});

test('the relay key is never written where git would track it', () => {
  assert.throws(() => writeRelay({ apiKey: KEY, allowlist: ['me@example.com'] }, join(ROOT, 'scripts', 'rig', 'relay.json')), /git does not ignore/);
});

test('relayView of nothing says no key is stored', () => {
  assert.deepEqual(relayView(null), { keyStored: false, allowlist: [], from: null });
});
