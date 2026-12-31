// Real-mail relay settings (.rig/mail-relay.json): a Resend API key and the
// inboxes allowed to receive real mail. They reach the mail sink process only,
// never .rig/<mode>.env or any other process, and the key is never printed.
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { ROOT, RIG_DIR } from './config.mjs';
import { ensurePrivateDir, writePrivateFile } from './private-file.mjs';
import { isGitIgnored } from './wallets-file.mjs';

export const RELAY_FILE = `${RIG_DIR}/mail-relay.json`;
const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;
const API_KEY = /^\S{8,}$/;

/** Splits "a@x.com, b@y.org" into lower-cased, de-duplicated addresses; throws on anything else. */
export function parseAllowlist(text) {
  const addresses = [...new Set(String(text).split(',').map((a) => a.trim().toLowerCase()).filter(Boolean))];
  if (!addresses.length) throw new Error('Give at least one inbox address');
  const bad = addresses.filter((a) => !EMAIL.test(a));
  if (bad.length) throw new Error(`Not an email address: ${bad.join(', ')}`);
  return addresses;
}

export function validateRelay({ apiKey, allowlist, from = null }) {
  if (!API_KEY.test(apiKey ?? '')) throw new Error('The Resend API key looks empty or contains spaces');
  if (from !== null && !EMAIL.test(from.replace(/^.*<([^>]+)>\s*$/, '$1'))) throw new Error('The sender must be an email address (optionally "Name <address>")');
  return { apiKey, allowlist: parseAllowlist(allowlist.join(',')), from };
}

export function writeRelay(settings, path = RELAY_FILE) {
  if (!isGitIgnored(path)) throw new Error(`Refusing to write a secret to ${relative(ROOT, path)}: git does not ignore it`);
  const relay = validateRelay(settings);
  ensurePrivateDir(dirname(path));
  writePrivateFile(path, JSON.stringify({ version: 1, savedAt: new Date().toISOString(), ...relay }, null, 2) + '\n');
  return relayView(relay);
}

/** The stored settings, or null when real mail is not set up. Refuses a file others can read. */
export function readRelay(path = RELAY_FILE) {
  if (!existsSync(path)) return null;
  if ((statSync(path).mode & 0o077) !== 0) throw new Error(`${relative(ROOT, path)} is readable by other users; run chmod 600 on it`);
  let stored;
  try {
    stored = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // The parser's message can quote the file, which holds the key.
    throw new Error(`${relative(ROOT, path)} is not valid JSON; run npm run mail:setup again`);
  }
  return validateRelay({ apiKey: stored.apiKey, allowlist: stored.allowlist ?? [], from: stored.from ?? null });
}

export const clearRelay = (path = RELAY_FILE) => rmSync(path, { force: true });

/** Safe to print: the allowlist and whether a key is stored, never the key. */
export function relayView(relay) {
  return { keyStored: Boolean(relay?.apiKey), allowlist: relay?.allowlist ?? [], from: relay?.from ?? null };
}

/** The mail sink's relay variables (the sink forwards only to allowlisted recipients). */
export function relayEnv(relay) {
  return {
    MAIL_RELAY_API_KEY: relay.apiKey,
    MAIL_RELAY_ALLOWLIST: relay.allowlist.join(','),
    ...(relay.from ? { MAIL_RELAY_FROM: relay.from } : {}),
  };
}

/** Gives the relay variables to the mail sink row only; every other process gets none. */
export function withRelay(rows, relay) {
  return relay ? rows.map((row) => (row.name === 'mail' ? { ...row, extraEnv: relayEnv(relay) } : row)) : rows;
}
