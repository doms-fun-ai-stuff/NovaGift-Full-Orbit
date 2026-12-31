import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { publishEvidence, sanitizeEvidence } from './evidence.mjs';

const HASH = 'a'.repeat(64);
const ACCOUNT = 'GBAEFTWH5YQQ6B5PUD4KZS365BRLXUJGZC7GLMFCSAL7O6FU2ZCR4OK7';

test('public facts survive; emails, claim links, database URLs and secret-named fields do not', () => {
  const clean = sanitizeEvidence({
    hash: HASH,
    host: ACCOUNT,
    amount: 30000000n,
    explorer: `https://stellar.expert/explorer/testnet/tx/${HASH}`,
    inbox: 'guest-a@inbox.test',
    link: 'http://127.0.0.1:25173/claim-pass/abc',
    ticket: 'http://127.0.0.1:25173/qr-claim?code=ABC123',
    database: 'postgresql://u:p@127.0.0.1:25432/db',
    nested: [{ distributionSecret: 'whatever', jwt: 'x.y.z', label: 'Fund with wallet' }],
  });
  assert.deepEqual(clean, {
    hash: HASH,
    host: ACCOUNT,
    amount: '30000000',
    explorer: `https://stellar.expert/explorer/testnet/tx/${HASH}`,
    inbox: '[removed: email address]',
    link: '[removed: claim link]',
    ticket: '[removed: claim link]',
    database: '[removed: database URL]',
    nested: [{ label: 'Fund with wallet' }],
  });
});

test('a record keyed by a public Stellar id is kept even when its random letters spell a dropped field name', () => {
  // Account, contract and muxed ids are public; "XDR", "JWT", "SEED" or "TOKEN" inside one is chance, not a field name.
  const account = 'GAXDR' + 'A'.repeat(51);
  const contract = 'CJWT' + 'B'.repeat(52);
  const muxed = 'MTOKEN' + 'C'.repeat(63);
  const clean = sanitizeEvidence({ balances: { [account]: { before: '1' }, [contract]: { before: '2' }, [muxed]: { before: '3' } }, signedXdr: 'AAAA', seedPhrase: 'words' });
  assert.deepEqual(clean, { balances: { [account]: { before: '1' }, [contract]: { before: '2' }, [muxed]: { before: '3' } } });
  // A secret key used as a key is not a public id: the field-name rule still applies to anything else.
  assert.deepEqual(sanitizeEvidence({ ['xdr' + 'a'.repeat(53)]: 1, tokenCount: 2 }), {});
});

test('anything that looks like a secret key stops the copy', () => {
  const seed = 'S' + 'A'.repeat(55);
  assert.throws(() => sanitizeEvidence({ note: `key ${seed}` }), /looks like a secret key/);
});

test('copies land in the evidence folder under a plain .json name only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'evidence-'));
  try {
    const path = publishEvidence('run.json', { hash: HASH }, { dir });
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { hash: HASH });
    assert.throws(() => publishEvidence('../escape.json', {}, { dir }), /plain .json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a record keyed by an asset (CODE:issuer) is kept even when the random letters of the issuer spell a dropped field name', () => {
  // Balances are keyed by asset, such as USDC:G...: the issuer is a public account id, and the simulator draws a new one each run.
  const asset = 'USDC:GANJWT' + 'A'.repeat(50);
  const twelve = 'ABCDEFGHIJKL:GAXDR' + 'B'.repeat(51);
  const out = sanitizeEvidence({ balances: { [asset]: '6.5733272', [twelve]: '1', native: '3' } });
  assert.deepEqual(out, { balances: { [asset]: '6.5733272', [twelve]: '1', native: '3' } });
  // Anything else before the colon, or a field name with a colon, still follows the field-name rule.
  assert.deepEqual(sanitizeEvidence({ ['jwt:' + 'x'.repeat(56)]: 'a', 'token:value': 'b', ['TOO_LONG_CODE_X:GAXDR' + 'B'.repeat(51)]: 'c' }), {});
});
