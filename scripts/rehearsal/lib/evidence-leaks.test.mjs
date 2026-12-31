import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Account, Asset, Keypair, Networks, Operation, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { evidenceLeaks } from './evidence-leaks.mjs';
import { createRunEvidence, updateRunEvidence } from './run-evidence.mjs';

const dir = mkdtempSync(join(tmpdir(), 'ng-leaks-'));
after(() => rmSync(dir, { recursive: true, force: true }));

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** A valid public account id whose letters, after "GA", start with `letters` (the checksum is recomputed). */
function publicIdSpelling(letters) {
  const text = ('GA' + letters).padEnd(56, 'A');
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const ch of text) {
    value = (value << 5) | ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  return StrKey.encodeEd25519PublicKey(Buffer.from(bytes.slice(1, 33)));
}

// Random public ids hold any letters: on 2026-12-21 a distribution id held "...XK3XDRDRB...".
const xdrId = publicIdSpelling('XK3XDRDRB');
const secretId = publicIdSpelling('SECRETS');
const envelopeId = publicIdSpelling('ENVELOPE');
const hash = 'ab'.repeat(32);

/** Fixed keys, so the signed bytes below are the same on every run. */
const signer = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7));
const receiver = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 9)).publicKey();
function signedEnvelope() {
  const tx = new TransactionBuilder(new Account(signer.publicKey(), '100'), { fee: '100', networkPassphrase: Networks.TESTNET, timebounds: { minTime: 0, maxTime: 1_900_000_000 } })
    .addOperation(Operation.payment({ destination: receiver, asset: Asset.native(), amount: '1' }))
    .build();
  tx.sign(signer);
  return tx.toEnvelope().toXDR('base64');
}

/** A real run evidence file (written by run-evidence.mjs) holding only public data. */
function harmlessEvidence() {
  const path = join(dir, `run-${Math.random().toString(36).slice(2)}.json`);
  createRunEvidence(path, { runId: 'test', mode: 'sim', networkPassphrase: Networks.TESTNET, horizonUrl: 'http://127.0.0.1:8000', accounts: { roundTripA: xdrId, roundTripB: secretId, distribution: envelopeId } });
  updateRunEvidence(path, (r) => {
    r.balancesStart = { [xdrId]: '100000000000', [envelopeId]: '100000000000' };
    r.transactions.push({ label: 'round trip A to B', kind: 'transfer', signedByRunner: true, hash, source: xdrId, destination: secretId, operation: 'payment', asset: 'native', amountStroops: '10000000', status: 'confirmed', ledger: 12, feeCharged: '100' });
  });
  return readFileSync(path, 'utf8');
}

/** The same file with one more field on the transaction entry. */
function withField(key, value) {
  const record = JSON.parse(harmlessEvidence());
  record.transactions[0][key] = value;
  return JSON.stringify(record, null, 2);
}

test('harmless public data is not a leak: account ids that happen to spell XDR, SECRET or ENVELOPE', () => {
  assert.match(xdrId, /XDR/);
  assert.ok(StrKey.isValidEd25519PublicKey(xdrId) && StrKey.isValidEd25519PublicKey(secretId) && StrKey.isValidEd25519PublicKey(envelopeId));
  assert.deepEqual(evidenceLeaks(harmlessEvidence()), [], 'public account ids, hashes and labels must not count as an envelope or a secret');
});

test('a signed transaction envelope is a leak, whatever the field is called', () => {
  const envelope = signedEnvelope();
  assert.notDeepEqual(evidenceLeaks(withField('note', envelope)), [], 'an envelope under an innocent field name was not found');
  assert.notDeepEqual(evidenceLeaks(withField('envelopeXdr', 'kept elsewhere')), [], 'a field named for an envelope was not found');
});

test('signed bytes are a leak: a signature in base64 or in hex', () => {
  const signature = signer.sign(Buffer.from(hash, 'hex'));
  assert.notDeepEqual(evidenceLeaks(withField('proof', signature.toString('base64'))), [], 'a base64 signature was not found');
  assert.notDeepEqual(evidenceLeaks(withField('proof', signature.toString('hex'))), [], 'a hex signature (longer than a hash) was not found');
});

test('a secret key is a leak, and the problem never repeats it', () => {
  const hidden = Keypair.random().secret();
  const problems = evidenceLeaks(withField('label', `signed with ${hidden}`));
  assert.notDeepEqual(problems, [], 'a secret key was not found');
  assert.ok(problems.every((p) => !p.includes(hidden.slice(1))), 'the problem text repeats the secret');
});

// Round 2 (review F5): harmless public data that must pass, and edge forms of a leak that must not.
test('a claimable balance id and a Horizon URL naming an account and a transaction are harmless', () => {
  const balanceId = '00000000' + 'cd'.repeat(32);
  const horizonUrl = `https://horizon-testnet.stellar.org/accounts/${xdrId}/transactions/${hash}`;
  assert.deepEqual(evidenceLeaks(withField('claimableBalanceId', balanceId)), [], 'a 72-hex claimable balance id is public');
  assert.deepEqual(evidenceLeaks(withField('link', horizonUrl)), [], 'a Horizon URL with an account id and a hash is public');
  assert.deepEqual(evidenceLeaks(withField('link', `http://127.0.0.1:8000/accounts/${secretId}/operations?order=desc`)), []);
});

test('a secret key glued to other letters is a leak', () => {
  const hidden = Keypair.random().secret();
  assert.notDeepEqual(evidenceLeaks(withField('label', `key${hidden}`)), [], 'a secret right after letters was not found');
  assert.notDeepEqual(evidenceLeaks(`KEY${hidden}END`), [], 'a secret between letters in plain text was not found');
});

test('a raw secret key in hex or base64 in a field of its own is a leak', () => {
  const raw = Keypair.random().rawSecretKey();
  assert.notDeepEqual(evidenceLeaks(withField('key', raw.toString('hex'))), [], '64 hex characters outside a hash field were not found');
  assert.notDeepEqual(evidenceLeaks(withField('key', raw.toString('base64'))), [], '32 bytes of base64 were not found');
});

test('an envelope wrapped at 76 columns or URL-encoded is a leak', () => {
  const envelope = signedEnvelope();
  const wrapped = envelope.match(/.{1,76}/g).join('\n');
  assert.notDeepEqual(evidenceLeaks(withField('note', wrapped)), [], 'a wrapped envelope was not found');
  assert.notDeepEqual(evidenceLeaks(withField('link', 'https://laboratory.stellar.org/#txsigner?xdr=' + encodeURIComponent(envelope) + '&network=test')), [], 'a URL-encoded envelope was not found');
});
