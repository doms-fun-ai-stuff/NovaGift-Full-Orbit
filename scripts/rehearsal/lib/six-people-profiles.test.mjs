import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { forgetEarlierProfiles, walletThatAsks } from './six-people-profiles.mjs';

// The simulated wallet as the dev server serves it: TypeScript taken out, everything else as it is in the file.
const served = 'import { Keypair, TransactionBuilder } from "/x.js";\nexport function getDevKeypair() { return "keys"; }\nexport function signWithDevWallet(xdr, networkPassphrase, keypair = getDevKeypair()) {\n  return xdr + " signed with " + keypair;\n}\n';
/** The module without its import lines, run with a given TransactionBuilder and window. */
async function wrapped(answer) {
  const asked = [];
  const source = walletThatAsks(served).replace(/^import .*$/gm, '').replace(/\bexport /g, '');
  // A sign-in signs named values and moves nothing (server/src/lib/sep10.ts); its sequence number is not 0.
  const TransactionBuilder = { fromXDR: (xdr) => ({ sequence: '1', operations: xdr === 'challenge' ? [{ type: 'manageData' }, { type: 'manageData' }] : [{ type: 'payment' }] }) };
  const window = { walletAsked: async (kind) => { asked.push(kind); return answer; } };
  const sign = new Function('TransactionBuilder', 'window', source + '; return signWithDevWallet;')(TransactionBuilder, window);
  return { sign, asked };
}

test('the simulated wallet asks the person each time and signs what they approve; a sign-in is told apart from a payment', async () => {
  const { sign, asked } = await wrapped(true);
  assert.equal(await sign('payment', 'net'), 'payment signed with keys');
  assert.equal(await sign('challenge', 'net'), 'challenge signed with keys');
  assert.deepEqual(asked, ['payment', 'sign-in']);
});

test('what the person declines is not signed, and the wallet says so as a real one does', async () => {
  const { sign } = await wrapped(false);
  await assert.rejects(sign('payment', 'net'), /declined/);
});

test('a wallet that no longer looks like this is a plain error, not an approval nobody counted', () => {
  assert.throws(() => walletThatAsks('export const signWithDevWallet = () => {};'), /devWallet\.ts/);
});

test("an earlier run's profiles are removed before new ones are made; its record stays", (t) => {
  const root = mkdtempSync(join(tmpdir(), 'six-people-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const run of ['one', 'two']) mkdirSync(join(root, run, 'profiles', 'Maya'), { recursive: true });
  writeFileSync(join(root, 'one', 'marks.jsonl'), 'a mark\n');
  assert.equal(forgetEarlierProfiles(root), 2);
  assert.equal(existsSync(join(root, 'one', 'profiles')) || existsSync(join(root, 'two', 'profiles')), false);
  assert.equal(readFileSync(join(root, 'one', 'marks.jsonl'), 'utf8'), 'a mark\n');
  assert.equal(forgetEarlierProfiles(join(root, 'none')), 0);
});
