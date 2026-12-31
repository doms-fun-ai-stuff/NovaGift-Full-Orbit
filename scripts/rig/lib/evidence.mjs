// Evidence a reader can open in the repository: sanitized copies of the run
// records (test-results/ is gitignored) under docs/evidence/. A copy keeps public
// keys, hashes, ledgers, amounts, explorer links and timings; it drops secret-like
// fields, replaces email addresses, claim links and database URLs, and refuses
// to write anything that looks like a secret key.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { ROOT } from './config.mjs';

export const EVIDENCE_DIR = join(ROOT, 'docs', 'evidence');

/** RIG_PUBLISH_EVIDENCE=1 asks every evidence writer to also publish its sanitized copy. */
export const publishRequested = (env = process.env) => env.RIG_PUBLISH_EVIDENCE === '1';

const SECRET_KEY = /\bS[A-Z2-7]{55}\b/;
const DROP_KEYS = /secret|seed|token|password|jwt|xdr|authorization|cookie|mailbody|html|claimlink|claimurl/i;
// A record keyed by a public Stellar id (account G..., contract C..., muxed M...), or by an asset written as
// CODE:issuer, is not a field name: an id's letters are random, so one in a few hundred holds "XDR" or "JWT"
// by chance and must not be dropped for it.
const PUBLIC_ID_KEY = /^(?:[A-Za-z0-9]{1,12}:)?(?:[GC][A-Z2-7]{55}|M[A-Z2-7]{68})$/;
const EMAIL = /[^\s@"']+@[^\s@"']+\.[^\s@"']+/;
const CLAIM_LINK = /\/(claim-pass|qr-claim|claim)\b|[?&](code|token)=/i;

/** A deep copy that is safe to publish; throws when a value looks like a secret key. */
export function sanitizeEvidence(value, path = '$') {
  if (Array.isArray(value)) return value.map((item, i) => sanitizeEvidence(item, `${path}[${i}]`));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => PUBLIC_ID_KEY.test(key) || !DROP_KEYS.test(key))
        .map(([key, item]) => [key, sanitizeEvidence(item, `${path}.${key}`)]),
    );
  }
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'string') return value;
  if (SECRET_KEY.test(value)) throw new Error(`refusing to publish ${path}: it looks like a secret key`);
  if (/postgres(ql)?:\/\//i.test(value)) return '[removed: database URL]';
  if (EMAIL.test(value)) return '[removed: email address]';
  if (CLAIM_LINK.test(value)) return '[removed: claim link]';
  return value;
}

/** Writes the sanitized record to docs/evidence/<name> and returns the path. */
export function publishEvidence(name, record, { dir = EVIDENCE_DIR } = {}) {
  if (basename(name) !== name || !name.endsWith('.json')) throw new Error(`evidence name must be a plain .json file name, not ${name}`);
  const clean = sanitizeEvidence(record);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify(clean, null, 2) + '\n');
  chmodSync(path, 0o644); // a public record, readable like the rest of the repository whatever the umask
  return path;
}

/** Publishes a JSON file already written under test-results/. */
export function publishEvidenceFile(source, name = basename(source), options) {
  return publishEvidence(name, JSON.parse(readFileSync(source, 'utf8')), options);
}
