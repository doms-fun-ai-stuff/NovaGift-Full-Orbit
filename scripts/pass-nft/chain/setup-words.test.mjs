// node --import tsx --test scripts/pass-nft/chain/setup-words.test.mjs
// The command lines that setup-steps.mjs writes for the steps of the setup are command lines that the chain tool takes:
// every option is one the command knows, and none that it needs is missing. No network, no key and no state: each
// command is given a state directory that is not there, so the tool gets as far as its own reading of the command
// line and then refuses, for a reason that is not the command line. (What the commands do is tried in chain.test.mjs.)
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { PROTOCOL, STATE_DIR_INSIDE, STEPS, toolWords } from '../setup-steps.mjs';
import { main } from './chain.mjs';
import { SETUP_PROTOCOL } from './keyless.mjs';

test('the protocol that the relay asks of every answer on the network is the one the tool was reviewed for', () => {
  assert.equal(PROTOCOL, SETUP_PROTOCOL);
  assert.equal(PROTOCOL, 30);
});

const GOOD = { name: 'After Hours', symbol: 'AFTR', 'base-uri': 'https://novapass.invalid/after-hours/', 'budget-stroops': '100000000', 'max-fee-stroops': '55000000' };
let folder;
before(() => { folder = mkdtempSync(join(tmpdir(), 'setup-words-test-')); });
after(() => { rmSync(folder, { recursive: true, force: true }); });

/** The step's command line, with a state directory that does not exist in the place of the sandbox's. */
function wordsOf(name) {
  const words = toolWords(name, STEPS[name].takes.map((key) => GOOD[key]), { url: 'http://127.0.0.1:9', wasm: join(folder, 'no-program.wasm') });
  const at = words.indexOf(STATE_DIR_INSIDE);
  assert.equal(words[at - 1], '--state');
  return words.with(at, join(folder, 'no-parent', 'chain'));
}

for (const name of Object.keys(STEPS)) {
  test(`the tool takes the command line of the step ${name}: it is refused for the missing state, not for a word`, async () => {
    const said = [];
    const code = await main(wordsOf(name), { env: { PASS_NFT_TESTNET_APPROVAL: 'a test, no network' }, print: (line) => said.push(line), record: { bytes: 1, sha256: '00'.repeat(32) } });
    const text = said.join('\n');
    assert.equal(code, 2, text);
    assert.match(text, /^REFUSED \((?!usage\))[a-z_]+\): /, 'refused by a guard');
    assert.match(text, /This command signed and sent nothing\./);
  });
}
