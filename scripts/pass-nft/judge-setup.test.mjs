// node --import tsx --test scripts/pass-nft/judge-setup.test.mjs
// The judge's one command (judge-setup.mjs) from its first question to a finished setup. No network and no blockchain:
// the chain tool, the relay, the Stellar SDK and HTTP are the real ones, and behind the relay is the fake network of the
// tool's own tests (chain/fake-network.mjs) on 127.0.0.1. What the fake answers is modelled on the SDK's types: a pass
// here says nothing about how Testnet behaves.
// Each test has a checkout of its own in a temporary folder, with a made-up program and a made-up picture. Git is not
// asked about it: it ignores the folder of the keys and tracks nothing there (gitSaysYes), unless the test says otherwise.
// Nothing of this checkout's .rig is read or written. Every key is made here and now.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { Keypair, Transaction } from '@stellar/stellar-sdk';
import { ROOT } from '../rig/lib/config.mjs';
import { PICTURE, RECORD as PICTURE_RECORD } from '../rig/lib/keepsake-artwork.mjs';
import { childDebugProblem } from '../rig/lib/processes.mjs';
import { isGitIgnored } from '../rig/lib/wallets-file.mjs';
import { KEYS_FOLDER as THE_TOOLS_PLACE, main } from './chain/chain.mjs';
import { FakeNetwork, Wanted, sha256 } from './chain/fake-network.mjs';
import { writeFinishedSetup } from './finished-setup.mjs';
import { openJudgeRelay, readSendRecord, recordHomeOf } from './judge-relay.mjs';
import {
  KEYS_FOLDER, PROGRAM, baseUriFor, compareWithPicture, cutShortSentence, judgeSetup, keyFolderSentences, placesOf, withoutSecretKeys,
} from './judge-setup.mjs';
import { NETWORK_PASSPHRASE } from './setup-steps.mjs';
import { collectionAddress, issuerSettings, readSetup } from './testnet-settings.mjs';

/** A made-up program, and a record that names it, as in the tool's own tests. */
const WASM = Buffer.concat([Buffer.from('\0asm', 'latin1'), Buffer.alloc(300, 7)]);
const RECORD = { bytes: WASM.length, sha256: sha256(WASM).toString('hex') };
const PICTURE_BYTES = Buffer.from('a made-up picture');
const PICTURE_SHA256 = sha256(PICTURE_BYTES).toString('hex');
const BASE_URI = `https://keepsake.invalid/after-hours/sha256-${PICTURE_SHA256}/`;

/** Writes one file of the made-up checkout. */
function put(root, path, bytes) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), bytes);
}

/** Git's two answers for a checkout in which no commit can take a key along. */
const gitSaysYes = (at, [word, ...words]) => ({ code: 0, text: word === 'check-ignore' ? words.slice(words.indexOf('--') + 1).join('\n') : '' });

/** A count with nothing in it, as the setup makes it, and the file in which this checkout counts a collection's keepsakes. */
const EMPTY_COUNT = '{"version":1,"friendbot":false,"sent":[]}\n';
const countFile = ({ places }, collection) => join(places.records, `mints-${collection.toLowerCase()}.json`);

/** A fake Testnet, a made-up checkout and the command, for one test. */
async function setUp(t) {
  const fake = new FakeNetwork(NETWORK_PASSPHRASE);
  await fake.start();
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'ng-judge-setup-')));
  const root = join(folder, 'checkout');
  mkdirSync(root);
  put(root, PROGRAM, WASM);
  put(root, PICTURE, PICTURE_BYTES);
  put(root, PICTURE_RECORD, JSON.stringify({ file: PICTURE, sha256: PICTURE_SHA256, bytes: PICTURE_BYTES.length }));

  const { port } = new URL(fake.url);
  const rig = {
    fake,
    root,
    places: placesOf(root),
    printed: [],
    timing: { pollMs: 1, patienceMs: 20_000, readMs: 20, wait: async () => {} },
    state: () => JSON.parse(readFileSync(join(rig.places.state, 'state.json'), 'utf8')),
    async run(words, more = {}) {
      const lines = [];
      const code = await judgeSetup(words, {
        root,
        upstream: { tls: false, rpc: { host: '127.0.0.1', port, path: '/' }, friendbot: { host: '127.0.0.1', port, path: '/friendbot' } },
        print: (line) => lines.push(String(line)),
        ask: async () => assert.fail('nobody is asked in this test'),
        timing: rig.timing,
        record: RECORD,
        env: {},
        isIgnored: () => true,
        git: gitSaysYes,
        ...more,
      });
      rig.printed.push(...lines);
      return { code, text: lines.join('\n') };
    },
  };
  t.after(async () => {
    await fake.stop();
    // Whatever a test did: no line has anything of a secret key's form, and none holds one of the two keys.
    const said = rig.printed.join('\n');
    assert.doesNotMatch(said, /S[A-Z2-7]{55}/);
    for (const name of ['issuer.key', 'recipient.key']) {
      const file = join(rig.places.state, name);
      if (existsSync(file)) assert.ok(!said.includes(readFileSync(file, 'utf8').trim().slice(1)), 'nor the rest of one');
    }
    rmSync(folder, { recursive: true, force: true });
    assert.deepEqual(fake.errors, [], 'the fake network itself made no mistake');
  });
  return rig;
}

const ended = ({ code, text }, wanted) => assert.equal(code, wanted, text);
/** What arrived at the fake: requests to Friendbot, transactions of a bank, transactions of the issuer. */
const arrived = ({ fake }) => [fake.friendbotAsked, fake.bankSent.length, fake.sent.length];
/** Neither of the two private folders was made, nor the one that they lie in, and nothing was sent. */
function nothingMade(rig) {
  assert.deepEqual([existsSync(join(rig.root, '.rig')), arrived(rig)], [false, [0, 0, 0]]);
}
/** The same, and nobody was asked anything. */
function nothingBegun(rig) {
  nothingMade(rig);
  assert.deepEqual(rig.fake.calls, []);
}

test('setup --yes: one request to the faucet, three transactions, and a setup that the launcher can read', async (t) => {
  const rig = await setUp(t);
  const { fake, places } = rig;
  const result = await rig.run(['setup', '--yes']);
  ended(result, 0);
  assert.deepEqual(arrived(rig), [1, 1, 2]);
  const record = readSendRecord(places.sendRecord);
  assert.deepEqual([record.sends, record.friendbot, record.sent.map(({ times }) => times)], [3, true, [1, 1, 1]]);

  const setup = readSetup(places.state);
  assert.equal(setup.isAllSent(record), true);
  assert.equal(setup.budgetStroops, 100_000_000);
  assert.equal(Keypair.fromSecret(issuerSettings(setup, places.state, gitSaysYes).PASS_NFT_ISSUER_SECRET).publicKey(), setup.settings.issuer);
  assert.ok(fake.contracts.has(setup.collection), 'the collection is on the fake ledger');

  const { actions } = rig.state();
  for (const fact of [
    `/contract/${setup.collection}`, `/account/${setup.settings.issuer}`, ...actions.map(({ hash }) => `/tx/${hash}`),
    RECORD.sha256, `${setup.countedStroops} stroops`, 'npm run demo:testnet -- --events',
  ]) assert.ok(result.text.includes(fact), fact);
  // What a person has to know before anything is sent stands before the first step.
  const before = result.text.slice(0, result.text.indexOf('\nkeys: '));
  for (const words of [
    'TESTNET', 'permanent', 'Friendbot', '10.0000000 test XLM', 'NovaPass: After Hours', 'NPASS', BASE_URI, 'throwaway', places.keys,
    'The program is not on this ledger yet. Transaction 2 will put it there.',
  ]) assert.ok(before.includes(words), words);
  assert.doesNotMatch(result.text, /uploaded again/);
});

test('the three permanent values, the budget and the fee ceiling reach the tool and the ledger exactly', async (t) => {
  const rig = await setUp(t);
  const result = await rig.run(['setup', '--yes']);
  ended(result, 0);
  const { settings, actions } = rig.state();
  assert.equal(baseUriFor(PICTURE_SHA256), BASE_URI);
  assert.deepEqual([settings.name, settings.symbol, settings.baseUri, settings.network], ['NovaPass: After Hours', 'NPASS', BASE_URI, 'testnet']);
  const [contract] = rig.fake.contracts.values();
  assert.deepEqual([contract.name, contract.symbol, contract.baseUri, contract.issuer], [settings.name, settings.symbol, BASE_URI, settings.issuer]);
  assert.equal(actions[0].budgetStroops, 100_000_000);
  const [issuerAccount, other] = new Transaction(rig.fake.bankSent[0], NETWORK_PASSPHRASE).operations;
  assert.deepEqual([issuerAccount.destination, issuerAccount.startingBalance, other.startingBalance], [settings.issuer, '11.0000000', '1.0000000']);
  assert.match(result.text, /Fee ceiling for upload and for creation, each: 30000000 stroops/);
  for (const { approval } of actions) assert.equal(approval, 'a judge\'s own run with throwaway keys (keepsake:testnet)');
});

test('a second setup says that it is finished, asks nobody and sends nothing; show gives the same facts', async (t) => {
  const rig = await setUp(t);
  const first = await rig.run(['setup', '--yes']);
  ended(first, 0);
  const [calls, state] = [rig.fake.calls.length, JSON.stringify(rig.state())];
  const second = await rig.run(['setup', '--yes']);
  ended(second, 0);
  assert.match(second.text, /The setup is finished\. Nothing was asked of any network and nothing was sent\./);
  const shown = await rig.run(['show']);
  ended(shown, 0);
  assert.ok(second.text.endsWith(shown.text));
  const status = await rig.run(['status']);
  ended(status, 0);
  // Each of them ends with where the keys are, what the folder holds, and the line that removes it. None of them runs it.
  const folder = keyFolderSentences(rig.places, rig.root).join('\n');
  assert.ok(folder.endsWith(`\n  rm -r -- '${rig.root}/.rig/keepsake-testnet-keys'`), folder);
  for (const { text } of [first, second, shown, status]) assert.ok(text.endsWith(`\n\n${folder}`), text);
  assert.ok(existsSync(rig.places.state));
  assert.deepEqual(arrived(rig), [1, 1, 2]);
  assert.deepEqual([rig.fake.calls.length, JSON.stringify(rig.state())], [calls, state]);
});

test('the sentences about the folder of the keys: the line that removes it names exactly that folder, as one word for a shell', async (t) => {
  const { places, root } = await setUp(t);
  const { keys } = places;
  assert.equal(keys, `${root}/.rig/keepsake-testnet-keys`);
  assert.deepEqual(keyFolderSentences(places, root), [
    `The keys of this setup are in a folder inside this checkout: ${keys}`,
    'It holds the throwaway Stellar Testnet keys of this checkout\'s keepsake setup, with the record of that setup\'s transactions, and nothing else.',
    'Git ignores that folder. Deleting it, or the whole clone, removes the keys for good.',
    'This command removes nothing. When you are done with the keepsake, this line deletes the folder:',
    `  rm -r -- '${keys}'`,
  ]);

  const lineFor = (checkout) => keyFolderSentences({ keys: join(checkout, KEYS_FOLDER) }, checkout).at(-1);
  assert.equal(lineFor('/home/a judge/clone'), '  rm -r -- \'/home/a judge/clone/.rig/keepsake-testnet-keys\'');
  assert.equal(lineFor('/home/o\'neil'), '  rm -r -- \'/home/o\'\\\'\'neil/.rig/keepsake-testnet-keys\'');
  // What a shell reads there is the path itself, one word. The shell is given the quoted word alone, and only prints it.
  for (const checkout of [root, '/home/a  judge', '/home/o\'neil', '/home/\'\'', '/home/$(id) `id` $HOME', '/home/"x"; * \\ # & | ~', '/home/-r']) {
    const full = lineFor(checkout);
    const start = '  rm -r -- ';
    assert.ok(full.startsWith(`${start}'`) && full.endsWith('\''), full);
    const read = execFileSync('sh', ['-c', `printf '<%s>' ${full.slice(start.length)}`], { encoding: 'utf8' });
    assert.equal(read, `<${join(checkout, KEYS_FOLDER)}>`);
  }
});

test('for any other folder than the expected one, or a path with characters that do not show, there is no line that removes it', async (t) => {
  const { root, places: { keys, records, state } } = await setUp(t);
  const others = [
    root, '/', '', undefined, records, state, join(root, '.rig'), `${keys}0`, keys.slice(0, -1), `${keys}.old`, `${keys}/`, `${keys} /`,
    join(root, 'deeper', KEYS_FOLDER), join(dirname(root), KEYS_FOLDER), `${root}/x/../${KEYS_FOLDER}`,
  ].map((other) => [other, root]);
  others.push([keys, `${root}/`], [keys, dirname(root)], [keys, undefined]); // the last one is this repository's own checkout
  for (const checkout of ['checkout', '/home/a\njudge', '/home/a\u001b[2Jjudge', '/home/a\u202ejudge']) others.push([join(checkout, KEYS_FOLDER), checkout]);
  for (const [other, checkout] of others) {
    const sentences = keyFolderSentences({ keys: other }, checkout);
    assert.equal(sentences.length, 4, JSON.stringify([other, checkout]));
    assert.ok(!sentences.some((sentence) => /\brm\b/.test(sentence)), JSON.stringify([other, checkout]));
    assert.match(sentences[3], /Delete the folder by hand\.$/);
  }
});

test('without --yes only the typed word goes on: anything else, or no terminal, makes nothing, sends nothing and only reads', async (t) => {
  const rig = await setUp(t);
  for (const answer of ['', 'yes', 'y', 'Testnet', 'mainnet']) {
    const result = await rig.run(['setup'], { ask: async () => answer });
    ended(result, 2);
    assert.match(result.text, /Not confirmed\. Nothing was made or sent\./);
  }
  const noTerminal = await rig.run(['setup'], { ask: async () => null });
  ended(noTerminal, 2);
  assert.match(noTerminal.text, /Start it with --yes/);
  nothingMade(rig);
  assert.deepEqual([...new Set(rig.fake.calls)], ['getNetwork', 'getLedgerEntries'], 'which network it is, and whether the program is there');

  ended(await rig.run(['setup'], { ask: async () => ' testnet ' }), 0);
  assert.deepEqual(arrived(rig), [1, 1, 2]);
});

test('a run that stopped after fund goes on with upload at the next start, and fund is not sent twice', async (t) => {
  const rig = await setUp(t);
  const { fake, places } = rig;
  fake.beforeSend = () => { fake.resourceFee = 40_000_000; }; // after the bank's transaction the upload costs more than the ceiling
  const first = await rig.run(['setup', '--yes']);
  ended(first, 2);
  assert.match(first.text, /^REFUSED \(fee_over_ceiling\)/m);
  assert.match(first.text, /STOPPED: The step upload did not end as planned/);
  assert.deepEqual(arrived(rig), [1, 1, 0]);
  const { sends, friendbot } = readSendRecord(places.sendRecord);
  assert.deepEqual([sends, friendbot], [1, true]);
  const { settings } = rig.state();
  const unfinished = await rig.run(['show']);
  ended(unfinished, 1);
  assert.match(unfinished.text, /the setup is not complete/);

  fake.beforeSend = () => {};
  fake.resourceFee = 2_000_000;
  const second = await rig.run(['setup', '--yes']);
  ended(second, 0);
  assert.match(second.text, /A setup was begun here before/);
  assert.doesNotMatch(second.text, /^(?:keys|preflight|fund): /m);
  assert.deepEqual(arrived(rig), [1, 1, 2]);
  assert.equal(rig.state().settings.issuer, settings.issuer, 'the same setup');
  assert.equal(readSendRecord(places.sendRecord).sends, 3);
});

/** How many listeners the process has on the two signals: the command puts one on each, and takes them off when it ends. */
const listening = () => ['SIGINT', 'SIGTERM'].map((signal) => process.listenerCount(signal));

/** Ctrl-C or SIGTERM as the command sees it: its listener is called, and no real signal is sent. With no listener it would end. */
function interrupt(signal, before) {
  assert.deepEqual(listening(), before.map((count) => count + 1), 'the command listens for both');
  process.emit(signal, signal);
}

/** One `setup --yes` that is interrupted at the line with which `step` begins, so before the tool has done anything of it. */
async function interruptedAt(rig, step) {
  const before = listening();
  const lines = [];
  const print = (line) => {
    lines.push(String(line));
    if (String(line).startsWith(`\n${step}: `)) interrupt('SIGINT', before);
  };
  const { code } = await rig.run(['setup', '--yes'], { print });
  rig.printed.push(...lines);
  assert.deepEqual(listening(), before, 'the command listens no more');
  return { code, text: lines.join('\n') };
}
const INTERRUPTED = /STOPPED: The setup was interrupted, so nothing more is sent\. Start `setup` again to go on: .* \.rig\/keepsake-testnet\/sends\.json /;

test('an interruption while a step sends: that step ends and is recorded, nothing more is sent, and the next start goes on', async (t) => {
  for (const [during, signals] of [
    [1, ['SIGINT']],
    [1, ['SIGTERM']],
    [2, ['SIGINT', 'SIGINT', 'SIGTERM']], // a second and a third one change nothing
  ]) {
    const rig = await setUp(t);
    const { fake, places } = rig;
    const before = listening();
    let sends = 0;
    fake.beforeSend = () => {
      sends += 1;
      if (sends === during) for (const signal of signals) interrupt(signal, before);
    };
    const first = await rig.run(['setup', '--yes']);
    ended(first, 1);
    assert.match(first.text, INTERRUPTED);
    assert.equal(first.text.match(/^Noted\. This step ends by itself/gm).length, 1);
    assert.equal((first.text.match(/^Noted already\./gm) ?? []).length, signals.length - 1);
    assert.deepEqual(listening(), before, 'the command listens no more');

    const steps = ['fund', 'upload', 'deploy'];
    assert.deepEqual(arrived(rig), [1, 1, during - 1]);
    assert.equal(readSendRecord(places.sendRecord).sends, during);
    assert.deepEqual(rig.state().actions.map(({ step, status }) => [step, status]), steps.slice(0, during).map((step) => [step, 'succeeded']));
    assert.doesNotMatch(first.text, new RegExp(`^${steps[during]}: `, 'm'), 'the step after it was not begun');

    ended(await rig.run(['setup', '--yes']), 0);
    assert.deepEqual(arrived(rig), [1, 1, 2], 'nothing was sent a second time');
  }
});

test('an interruption in a step that sends nothing: that step ends, and the setup stops before the faucet or a transaction', async (t) => {
  for (const [step, itsLastWords] of [['keys', /No network was contacted\./], ['preflight', /Only reads and simulations were made\./]]) {
    const rig = await setUp(t);
    const first = await interruptedAt(rig, step);
    ended(first, 1);
    assert.match(first.text, itsLastWords);
    assert.match(first.text, INTERRUPTED);
    assert.doesNotMatch(first.text, /^fund: /m);
    assert.deepEqual(arrived(rig), [0, 0, 0]);
    assert.ok(existsSync(rig.places.state), 'the keys are made, and stay');

    const second = await rig.run(['setup', '--yes']);
    ended(second, 0);
    assert.doesNotMatch(second.text, /^keys: /m);
    assert.deepEqual(arrived(rig), [1, 1, 2]);
  }
});

test('an interruption while the relay for a step opens keeps that step from sending; during the last step there is nothing left to stop', async (t) => {
  const rig = await setUp(t);
  const first = await interruptedAt(rig, 'upload');
  ended(first, 1);
  assert.match(first.text, INTERRUPTED);
  assert.deepEqual(arrived(rig), [1, 1, 0]);
  assert.equal(readSendRecord(rig.places.sendRecord).sends, 1);
  assert.deepEqual(rig.state().actions.map(({ step }) => step), ['fund'], 'the tool did not begin the upload');

  const before = listening();
  rig.fake.beforeSend = () => {
    if (rig.fake.sent.length === 1) interrupt('SIGINT', before); // the upload is there, so this is the creation
  };
  const second = await rig.run(['setup', '--yes']);
  ended(second, 0);
  assert.match(second.text, /^Noted\. This step ends by itself/m);
  assert.match(second.text, /The setup is finished\./);
  assert.deepEqual(arrived(rig), [1, 1, 2]);
});

test('an interruption while the outcome of a send stays unknown: the one look is still made, and it ends with 3 as without one', async (t) => {
  const rig = await setUp(t);
  const { fake } = rig;
  const before = listening();
  rig.timing.patienceMs = 20;
  fake.beforeSend = () => {
    if (fake.bankSent.length === 0) return; // this one is the bank's
    fake.unreadable = true;
    interrupt('SIGTERM', before);
  };
  const result = await rig.run(['setup', '--yes']);
  ended(result, 3);
  assert.equal(result.text.match(/^reconcile: /gm).length, 1);
  assert.deepEqual([arrived(rig), readSendRecord(rig.places.sendRecord).sends, listening()], [[1, 1, 1], 2, before]);
});

/** The upload is sent and the ledger cannot be read afterwards. `then` says what becomes of it. */
async function withUnknownUpload(t, then) {
  const rig = await setUp(t);
  const { fake } = rig;
  rig.timing.patienceMs = 20;
  fake.beforeSend = () => {
    if (fake.bankSent.length === 0) return; // this one is the bank's
    fake.unreadable = true;
    fake.onSend = then;
  };
  const first = await rig.run(['setup', '--yes']);
  ended(first, 3);
  assert.equal(first.text.match(/^reconcile: /gm).length, 1, 'one look, which only reads');
  assert.match(first.text, /STOPPED: .* Nothing is sent a second time\. Wait a minute and start `setup` again/);
  assert.deepEqual(arrived(rig), [1, 1, 1]);
  fake.beforeSend = () => {};
  fake.unreadable = false;
  rig.timing.patienceMs = 20_000;
  return rig;
}

test('an unknown outcome: one look and a stop; the next start finds that it succeeded and goes on without sending it again', async (t) => {
  const rig = await withUnknownUpload(t, 'apply');
  const second = await rig.run(['setup', '--yes']);
  ended(second, 0);
  assert.doesNotMatch(second.text, /^upload: /m);
  assert.deepEqual(arrived(rig), [1, 1, 2]);
  assert.equal(readSendRecord(rig.places.sendRecord).sends, 3);
});

test('an unknown outcome that turns out never to have landed ends the setup: nothing is sent again, and the way to begin anew is said', async (t) => {
  const rig = await withUnknownUpload(t, 'swallow');
  rig.fake.secondsPerLedger = 200; // a ledger closes after the transaction's latest valid time
  for (let start = 0; start < 2; start += 1) {
    const result = await rig.run(['setup', '--yes']);
    ended(result, 1);
    assert.match(result.text, /STOPPED: This setup cannot go on/);
    assert.ok(result.text.endsWith(
      'first rename both folders of this checkout by hand, for example with .old at the end: .rig/keepsake-testnet-keys and .rig/keepsake-testnet'
    ), result.text);
  }
  assert.deepEqual(arrived(rig), [1, 1, 1]);

  // A person who does that has a new setup with new keys, and the old folders stay as they are.
  const { settings: { issuer } } = rig.state();
  for (const folder of [rig.places.keys, rig.places.records]) renameSync(folder, `${folder}.old`);
  Object.assign(rig.fake, { onSend: 'apply', secondsPerLedger: 5 });
  ended(await rig.run(['setup', '--yes']), 0);
  assert.deepEqual(arrived(rig), [2, 2, 3]);
  assert.notEqual(rig.state().settings.issuer, issuer);
  assert.equal(JSON.parse(readFileSync(join(`${rig.places.keys}.old`, 'chain', 'state.json'), 'utf8')).settings.issuer, issuer);
});

/** The setup is finished, and its own upload is one of its three transactions, although it wrote no program: one was there. */
function finishedWithItsOwnUpload(rig) {
  assert.deepEqual([arrived(rig), rig.fake.programsWritten], [[1, 1, 2], []]);
  assert.deepEqual(rig.state().actions.map(({ step, status }) => [step, status]), [['fund', 'succeeded'], ['upload', 'succeeded'], ['deploy', 'succeeded']]);
  assert.equal(readSendRecord(rig.places.sendRecord).sends, 3);
  assert.ok(rig.fake.contracts.has(readSetup(rig.places.state).collection));
}

test('a program that is on the ledger already is said before the question, and the setup finishes with an upload of its own', async (t) => {
  // This is how Stellar Testnet stands since the pilot's own setup uploaded the same file (CHAIN.md, special cases).
  const rig = await setUp(t);
  rig.fake.programs.set(RECORD.sha256, WASM);
  const lines = [];
  let before = '';
  const ask = async () => {
    before = lines.join('\n');
    return 'testnet';
  };
  const { code } = await rig.run(['setup'], { ask, print: (line) => lines.push(String(line)) });
  rig.printed.push(...lines);
  const text = lines.join('\n');
  ended({ code, text }, 0);
  assert.match(before, /^The program is on this ledger already, because somebody uploaded the very same file before\. /m);
  assert.match(before, /Transaction 2 will be a second upload of that file, from your own issuer account/);
  assert.doesNotMatch(before, /^keys: /m);
  assert.match(text, /^The program is on this ledger already \(anybody's upload of the same file has this effect\)\. It is uploaded again from this account/m);
  finishedWithItsOwnUpload(rig);
});

test('a program that somebody uploads after the yes is uploaded again as well', async (t) => {
  const rig = await setUp(t);
  rig.fake.beforeSend = () => rig.fake.programs.set(RECORD.sha256, WASM); // from the bank's transaction on
  const result = await rig.run(['setup', '--yes']);
  ended(result, 0);
  assert.match(result.text, /^The program is not on this ledger yet\./m);
  assert.match(result.text, /It is uploaded again from this account/);
  finishedWithItsOwnUpload(rig);
});

test('when the ledger cannot be read, or is on another protocol, it stops before the question, and nothing is made', async (t) => {
  const rig = await setUp(t);
  rig.fake.getNetwork = () => { throw new Wanted(); };
  const unread = await rig.run(['setup']);
  ended(unread, 1);
  assert.match(unread.text, /STOPPED: Nothing that answers as Stellar Testnet could be read just now\. Nothing was made or sent by this start\./);
  delete rig.fake.getNetwork; // the class's own again
  rig.fake.passphrase = 'Standalone Network ; February 2017';
  const elsewhere = await rig.run(['setup']);
  ended(elsewhere, 1);
  assert.match(elsewhere.text, /STOPPED: Nothing that answers as Stellar Testnet could be read/);
  rig.fake.passphrase = NETWORK_PASSPHRASE;
  rig.fake.protocolVersion = 31;
  const other = await rig.run(['setup']);
  ended(other, 1);
  assert.match(other.text, /STOPPED: The network does not report protocol 30, the only one this setup was reviewed for\./);
  nothingMade(rig);
  assert.deepEqual([...new Set(rig.fake.calls)], ['getNetwork']);
});

test('verify reads a keepsake back, compares the picture, and can send nothing', async (t) => {
  const rig = await setUp(t);
  ended(await rig.run(['setup', '--yes']), 0);
  const { recipient } = rig.state();
  const [[collection, contract]] = rig.fake.contracts;
  const record = readFileSync(rig.places.sendRecord, 'utf8');
  rig.fake.calls.length = 0;

  contract.owners.set(1, recipient); // as if the app's server had minted it
  const one = await rig.run(['verify', '1']);
  ended(one, 0);
  assert.match(one.text, /^The picture: equal\./m);
  assert.match(one.text, /\nKeepsake 1 was issued, and its picture is the one in this clone\.$/);
  assert.ok(one.text.includes(`/contract/${collection}`) && one.text.includes(`/account/${recipient}`));

  // The file in the clone is another one now; then the ledger says something else than was planned.
  put(rig.root, PICTURE, 'another picture');
  const otherFile = await rig.run(['verify', '1']);
  ended(otherFile, 1);
  assert.match(otherFile.text, /The picture: DIFFERENT\. .* record of the picture: the picture file in this clone\.$/m);
  put(rig.root, PICTURE, PICTURE_BYTES);
  rig.fake.contractSays = { baseUri: baseUriFor('0'.repeat(64)) };
  const otherText = await rig.run(['verify', '1']);
  ended(otherText, 1);
  assert.match(otherText.text, /^STOP \(token_uri_differs\)/m);
  assert.match(otherText.text, /The picture: DIFFERENT\. .* record of the picture: the address text on the ledger\.$/m);

  assert.ok(!rig.fake.calls.includes('sendTransaction'));
  assert.deepEqual(arrived(rig), [1, 1, 2]);
  assert.equal(readFileSync(rig.places.sendRecord, 'utf8'), record);
});

test('verify ends with 1 for a number that was never issued, although the tool itself ends with 0 there, and says so', async (t) => {
  const rig = await setUp(t);
  ended(await rig.run(['setup', '--yes']), 0);
  const [[, contract]] = rig.fake.contracts;
  contract.owners.set(1, rig.state().recipient);
  const never = await rig.run(['verify', '2']); // beside one that was issued
  ended(never, 1);
  assert.match(never.text, /^Token 2 of C[A-Z2-7]{55}: never issued, read at ledger \d+\.$/m);
  assert.doesNotMatch(never.text, /^(?:STOP|REFUSED)/m, 'the tool found nothing wrong');
  assert.match(never.text, /The picture: nothing to compare/);
  assert.match(never.text, /\nKeepsake 2 does not exist: this number was never issued in your collection\.$/);
});

test('verify ends with 1 for a keepsake that was issued when the picture is not equal or cannot be compared, and says so', async (t) => {
  const rig = await setUp(t);
  ended(await rig.run(['setup', '--yes']), 0);
  const [[, contract]] = rig.fake.contracts;
  contract.owners.set(1, rig.state().recipient);
  const notEqual = /\nKeepsake 1 was issued, but something about it is not equal or could not be compared\. The lines above say what\.$/;
  put(rig.root, PICTURE, 'another picture');
  const other = await rig.run(['verify', '1']);
  ended(other, 1);
  assert.match(other.text, /^The picture: DIFFERENT\./m);
  assert.match(other.text, notEqual);
  rmSync(join(rig.root, PICTURE));
  const missing = await rig.run(['verify', '1']);
  ended(missing, 1);
  assert.match(missing.text, /^The picture: NOT compared: /m);
  assert.match(missing.text, notEqual);
  for (const { text } of [other, missing]) assert.doesNotMatch(text, /^(?:STOP|REFUSED)/m, 'the tool found nothing wrong');
});

test('verify says neither issued nor never issued when the ledger could not be read', async (t) => {
  const rig = await setUp(t);
  ended(await rig.run(['setup', '--yes']), 0);
  rig.fake.simulateTransaction = () => { throw new Wanted(); };
  const result = await rig.run(['verify', '1']);
  ended(result, 1);
  assert.match(result.text, /^STOP: the ledger could not be read/m);
  assert.match(result.text, /\nWhether keepsake 1 was issued could not be read\. The lines above say why\.$/);
  assert.doesNotMatch(result.text, /never issued|does not exist/);
});

test('the comparison never guesses: what is missing is named', async (t) => {
  const { root } = await setUp(t);
  const uri = (hash) => `${baseUriFor(hash)}7`;
  assert.equal(compareWithPicture(uri(PICTURE_SHA256), root).equal, true);
  assert.equal(compareWithPicture(null, root).equal, false);
  assert.match(compareWithPicture('https://novapass.invalid/after-hours/7', root).line, /NOT compared: the address text from the ledger holds no SHA-256/);
  rmSync(join(root, PICTURE_RECORD));
  assert.match(compareWithPicture(uri('0'.repeat(64)), root).line, /which side is right is not known/);
  rmSync(join(root, PICTURE));
  const { line, equal } = compareWithPicture(uri(PICTURE_SHA256), root);
  assert.match(line, /NOT compared: .* is not in this clone/);
  assert.equal(equal, false);
});

test('a private folder that is a link, open to others or not ignored by git is refused before anything', async (t) => {
  const rig = await setUp(t);
  const { places, root } = rig;
  for (const folder of [places.records, places.keys]) {
    const notIgnored = await rig.run(['setup', '--yes'], { isIgnored: (path) => path !== folder });
    ended(notIgnored, 2);
    assert.ok(notIgnored.text.includes(`Git does not ignore ${folder}. Nothing is written there.`), notIgnored.text);
    nothingBegun(rig);
  }

  for (const folder of [places.records, places.keys]) {
    mkdirSync(folder, { recursive: true });
    chmodSync(folder, 0o755);
    const open = await rig.run(['setup', '--yes']);
    ended(open, 2);
    assert.match(open.text, /is no real folder of this user's own with mode 700/);
    rmSync(folder, { recursive: true });
    mkdirSync(join(root, 'elsewhere'), { mode: 0o700, recursive: true });
    symlinkSync(join(root, 'elsewhere'), folder);
    const link = await rig.run(['setup', '--yes']);
    ended(link, 2);
    assert.match(link.text, /is no real folder of this user's own with mode 700/);
    rmSync(folder);
  }
  assert.deepEqual([readdirSync(join(root, 'elsewhere')), readdirSync(join(root, '.rig')), rig.fake.calls], [[], [], []]);
});

test('the keys lie in this checkout, in the one place inside it that the tool takes, beside the send record; git ignores both', async (t) => {
  assert.equal(KEYS_FOLDER, THE_TOOLS_PLACE);
  const { records, sendRecord, keys, state, ...nothingElse } = placesOf();
  assert.deepEqual([records, keys, state], [recordHomeOf(ROOT), join(realpathSync(ROOT), KEYS_FOLDER), join(realpathSync(ROOT), KEYS_FOLDER, 'chain')]);
  assert.deepEqual([dirname(sendRecord), nothingElse], [records, {}]);
  for (const folder of [records, keys]) assert.equal(isGitIgnored(folder), true, folder);

  const rig = await setUp(t);
  ended(await rig.run(['setup', '--yes']), 0);
  const own = join(rig.root, '.rig');
  assert.deepEqual(readdirSync(own).sort(), ['keepsake-testnet', 'keepsake-testnet-keys']);
  assert.deepEqual(readdirSync(rig.places.keys), ['chain']);
  for (const folder of [own, rig.places.records, rig.places.keys, rig.places.state]) assert.equal(statSync(folder).mode & 0o777, 0o700, folder);
  for (const name of readdirSync(rig.places.state)) assert.equal(statSync(join(rig.places.state, name)).mode & 0o777, 0o600, name);

  // The folder beside it is no place for the tool.
  const lines = [];
  const print = (line) => lines.push(line);
  assert.equal(await main(['status', '--state', join(rig.places.records, 'chain')], { env: {}, record: RECORD, print, repository: rig.root }), 2);
  assert.match(lines.join('\n'), /^REFUSED \(state_inside_repository\)/);
});

test('git is asked about the folder of the keys before anything, by every command: without a good answer no key is made or used', async (t) => {
  const bad = [
    [{ 'check-ignore': { code: 1, text: '' } }, /STOPPED: Git does not ignore \.rig\/keepsake-testnet-keys, so a commit could take the keys along/],
    [{ 'ls-files': { code: 0, text: `${KEYS_FOLDER}/a-made-up-name\n` } }, /STOPPED: Git tracks a file under \.rig\/keepsake-testnet-keys/],
    [{ 'ls-files': { code: null, text: '' } }, /STOPPED: Git did not say whether it ignores/],
    // A downloaded archive, which no repository holds. `isIgnored` alone would say yes there, by its .gitignore.
    [{ 'check-ignore': { code: 128, text: '' }, 'ls-files': { code: 128, text: '' } }, /Use a clone made with git, or run `git init` in a copy that was downloaded/],
  ];
  const answering = (answers) => (at, words) => answers[words[0]] ?? gitSaysYes(at, words);
  const rig = await setUp(t); // without a .git of its own
  for (const [answers, reason] of bad) {
    const result = await rig.run(['setup', '--yes'], { git: answering(answers) });
    ended(result, 2);
    assert.match(result.text, reason);
    nothingBegun(rig);
  }
  ended(await rig.run(['setup', '--yes']), 0);
  const calls = rig.fake.calls.length;
  for (const [answers, reason] of bad) {
    for (const words of [['setup', '--yes'], ['show'], ['status'], ['verify', '1']]) {
      const result = await rig.run(words, { git: answering(answers) });
      ended(result, 2);
      assert.match(result.text, reason);
    }
  }
  assert.equal(rig.fake.calls.length, calls, 'nothing was asked of the network either');
});

test('a checkout whose .rig is a link or open to others\' writing gets no keys, and nothing is made where it leads', async (t) => {
  const rig = await setUp(t);
  const elsewhere = join(dirname(rig.root), 'elsewhere');
  mkdirSync(elsewhere, { mode: 0o700 });
  symlinkSync(elsewhere, join(rig.root, '.rig'));
  const result = await rig.run(['setup', '--yes']);
  ended(result, 2);
  assert.match(result.text, /STOPPED: The folder \.rig in the repository is a link or no folder\. No key is kept there\./);
  assert.deepEqual([readdirSync(elsewhere), rig.fake.calls], [[], []]);

  rmSync(join(rig.root, '.rig'));
  mkdirSync(join(rig.root, '.rig'));
  chmodSync(join(rig.root, '.rig'), 0o775);
  const shared = await rig.run(['setup', '--yes']);
  ended(shared, 2);
  assert.match(shared.text, /STOPPED: The folder \.rig in this checkout belongs to another user, or others can write in it, .* close it with `chmod go-w \.rig`/);
  assert.deepEqual([readdirSync(join(rig.root, '.rig')), rig.fake.calls], [[], []]);
});

// ---------------------------------------------------------------- the collection's own count

test('the collection\'s count is made, empty and private, before the creation is sent, and not with the steps before it', async (t) => {
  const rig = await setUp(t);
  const { fake, places } = rig;
  const there = [];
  fake.beforeSend = () => there.push(readdirSync(places.records).filter((name) => name.startsWith('mints-')));
  ended(await rig.run(['setup', '--yes']), 0);
  const file = countFile(rig, readSetup(places.state).collection);
  assert.deepEqual(there, [[], [], [basename(file)]], 'at the moment when each of the three arrives');
  assert.equal(readFileSync(file, 'utf8'), EMPTY_COUNT);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('once the creation is sent, no command makes the count again: without it `setup` and `show` stop, finished or not', async (t) => {
  const rig = await setUp(t);
  const { fake, places } = rig;
  // The creation is sent, and what became of it is not known when the first start ends.
  rig.timing.patienceMs = 20;
  fake.beforeSend = () => { fake.unreadable = fake.sent.length === 1; }; // the upload is there, so this is the creation
  ended(await rig.run(['setup', '--yes']), 3);
  fake.beforeSend = () => {};
  fake.unreadable = false;
  rig.timing.patienceMs = 20_000;
  const file = countFile(rig, collectionAddress(rig.state().settings));
  const stopsWithoutIt = async () => {
    rmSync(file);
    const asItIs = () => [readFileSync(join(places.state, 'state.json'), 'utf8'), readFileSync(places.sendRecord, 'utf8'), fake.calls.length];
    const before = asItIs();
    for (const words of [['setup', '--yes'], ['show']]) {
      const result = await rig.run(words);
      ended(result, 2);
      assert.match(result.text, /STOPPED: The creation of the collection was sent, and the file that counts its keepsakes is not there: /);
      assert.equal(existsSync(file), false, 'it is not made again');
    }
    assert.deepEqual(asItIs(), before, 'nothing was repaired, asked or sent');
    writeFileSync(file, EMPTY_COUNT, { mode: 0o600 }); // a person who had moved it puts it back
  };
  await stopsWithoutIt();
  ended(await rig.run(['setup', '--yes']), 0);
  await stopsWithoutIt();
  ended(await rig.run(['show']), 0);
  assert.deepEqual(arrived(rig), [1, 1, 2]);
});

test('a count that is there before the collection is taken only when it counts nothing, and is never written over', async (t) => {
  const rig = await setUp(t);
  ended(await interruptedAt(rig, 'deploy'), 1); // the count is made by then, and the creation is not reserved
  const file = countFile(rig, collectionAddress(rig.state().settings));
  assert.equal(readFileSync(file, 'utf8'), EMPTY_COUNT);
  const counts = JSON.stringify({ version: 1, friendbot: false, sent: [{ sha256: 'a'.repeat(64), first: '2026-01-01T00:00:00.000Z', times: 1, bidStroops: 1 }] });
  for (const other of [counts, '', 'not a count']) {
    writeFileSync(file, other);
    const result = await rig.run(['setup', '--yes']);
    ended(result, 2);
    assert.match(result.text, /is there before the collection, and it is not an empty count\. Nothing more is sent\./);
    assert.equal(readFileSync(file, 'utf8'), other);
  }
  assert.deepEqual(arrived(rig), [1, 1, 1]);
  writeFileSync(file, EMPTY_COUNT);
  ended(await rig.run(['setup', '--yes']), 0);
  assert.equal(readFileSync(file, 'utf8'), EMPTY_COUNT);
});

// ---------------------------------------------------------------- what may leave through the setup's relay

/** One send to a relay, as any other program of this computer could make it. Answers what the relay said. */
const bring = ({ url }, transaction) => new Promise((answered, failed) => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'sendTransaction', params: { transaction } });
  const headers = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) };
  const request = http.request(url, { method: 'POST', agent: false, headers }, (response) => {
    let text = '';
    response.setEncoding('utf8').on('data', (part) => { text += part; }).on('end', () => answered(JSON.parse(text)));
  });
  request.on('error', failed).end(body);
});

test('the relay is opened for one kind of step at a time and for no repeat: the signed upload, brought again, stays here', async (t) => {
  const rig = await setUp(t);
  const { fake, places } = rig;
  const opened = [];
  const said = [];
  const open = async (options) => {
    const relay = await openJudgeRelay(options);
    opened.push(options);
    // The signed upload is public by now. While the creation's relay is open, somebody brings it here once more.
    if (options.intended?.step === 'deploy') said.push(await bring(relay, fake.sent[0]));
    return relay;
  };
  ended(await rig.run(['setup', '--yes'], { open }), 0);
  const sending = opened.filter(({ mostSends }) => mostSends > 0);
  assert.deepEqual(
    sending.map(({ mostSends, intended: { step, mayRepeat } }) => [mostSends, step, mayRepeat]),
    [[1, 'fund', false], [2, 'upload', false], [3, 'deploy', false]]
  );
  assert.equal(said.length, 1);
  assert.match(said[0].error.message, /^keepsake relay: (?:repeat_not_allowed|not_an_intended_transaction)$/);
  assert.deepEqual(readSendRecord(places.sendRecord).sent.map(({ times }) => times), [1, 1, 1]);
  assert.deepEqual(arrived(rig), [1, 1, 2]);
});

test('a send without an answer is not made again: the ledger is asked for its outcome, and each of the three leaves once', async (t) => {
  const rig = await setUp(t);
  const { fake, places } = rig;
  fake.loseReply = true; // each transaction arrives and lands, and its sender hears nothing
  const result = await rig.run(['setup', '--yes']);
  ended(result, 0);
  assert.equal(result.text.match(/^Signed and sent once\. The RPC said: no answer\./gm).length, 3);
  assert.equal(fake.calls.filter((method) => method === 'sendTransaction').length, 3);
  assert.deepEqual(readSendRecord(places.sendRecord).sent.map(({ times }) => times), [1, 1, 1]);
});

// ---------------------------------------------------------------- a start that ended between the keys and their record

test('keys without a state.json: the way out is said as long as nothing can have been sent, and leads to a new setup', async (t) => {
  const crashedAfter = [[], ['issuer.key'], ['issuer.key', 'recipient.key', 'state.json.next']];
  for (const names of crashedAfter) {
    const rig = await setUp(t);
    const { places } = rig;
    mkdirSync(places.state, { recursive: true, mode: 0o700 });
    for (const name of names) writeFileSync(join(places.state, name), `${Keypair.random().secret()}\n`, { mode: 0o600 });
    const wayOut = (folders) =>
      'Making the keys was cut short: .rig/keepsake-testnet-keys/chain holds no state.json, and nothing is recorded as sent. To begin again, ' +
      `stop this copy, rename ${folders} of this checkout by hand, for example with .old at the end, and run \`npm run keepsake:testnet -- setup\`.`;
    for (const words of [['setup', '--yes'], ['show'], ['status'], ['verify', '1']]) {
      const result = await rig.run(words);
      ended(result, 2);
      assert.equal(result.text, `\nSTOPPED: ${wayOut('.rig/keepsake-testnet-keys')}`);
    }
    // The other folder can be there as well, empty or with a record that counts nothing.
    mkdirSync(places.records, { mode: 0o700 });
    assert.equal(cutShortSentence(places), wayOut('.rig/keepsake-testnet-keys and .rig/keepsake-testnet'));
    writeFileSync(places.sendRecord, EMPTY_COUNT, { mode: 0o600 });
    assert.equal(cutShortSentence(places), wayOut('.rig/keepsake-testnet-keys and .rig/keepsake-testnet'));
    assert.deepEqual(rig.fake.calls, []);

    for (const folder of [places.keys, places.records]) renameSync(folder, `${folder}.old`);
    ended(await rig.run(['setup', '--yes']), 0);
    assert.equal(cutShortSentence(places), null, 'a setup with its record is no such case');
    assert.deepEqual(readdirSync(join(`${places.keys}.old`, 'chain')).sort(), names, 'nothing was removed');
  }
});

test('the same folder with a send record that counts the faucet\'s request, or cannot be read: nobody is told to rename anything', async (t) => {
  const rig = await setUp(t);
  const { places } = rig;
  for (const folder of [places.state, places.records]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(places.state, 'issuer.key'), `${Keypair.random().secret()}\n`, { mode: 0o600 });
  const one = { sha256: 'a'.repeat(64), first: '2026-01-01T00:00:00.000Z', times: 1, bidStroops: 200 };
  for (const record of [{ version: 1, friendbot: true, sent: [] }, { version: 1, friendbot: false, sent: [one] }, 'not a record']) {
    writeFileSync(places.sendRecord, JSON.stringify(record), { mode: 0o600 });
    assert.equal(cutShortSentence(places), null);
    for (const words of [['setup', '--yes'], ['show']]) {
      const result = await rig.run(words);
      ended(result, 2);
      assert.match(result.text, /STOPPED: What is recorded of this setup is not believed \(state_missing\): .* Nothing was sent by this start\.$/);
      assert.doesNotMatch(result.text, /rename|\.old|begin again/);
    }
  }
  assert.deepEqual(rig.fake.calls, []);

  // No send record, but a collection's count: a collection was created here once, so something was sent.
  const other = await setUp(t);
  for (const folder of [other.places.state, other.places.records]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(other.places.state, 'issuer.key'), `${Keypair.random().secret()}\n`, { mode: 0o600 });
  assert.match(cutShortSentence(other.places), /^Making the keys was cut short: /, 'before the count is there, it is that case');
  writeFileSync(join(other.places.records, `mints-${Keypair.random().publicKey()}.json`), EMPTY_COUNT, { mode: 0o600 });
  assert.equal(cutShortSentence(other.places), null);
  assert.doesNotMatch((await other.run(['show'])).text, /rename|\.old|begin again/);
});

// ---------------------------------------------------------------- Node's own debugging

test('with NODE_DEBUG on for started programs no command goes on: no folder for keys is made, and none is read', async (t) => {
  const rig = await setUp(t);
  const debugging = ['child_process', 'http,CHILD_PROCESS', 'child_*', '*'].map((NODE_DEBUG) => ({ NODE_DEBUG }));
  const refused = async (words, env) => {
    const result = await rig.run(words, { env, git: () => assert.fail('no program is started, git neither') });
    ended(result, 2);
    assert.equal(result.text, `\nSTOPPED: ${childDebugProblem(env).sentence}`);
  };
  for (const env of debugging) await refused(['setup', '--yes'], env);
  nothingBegun(rig);

  ended(await rig.run(['setup', '--yes'], { env: { NODE_DEBUG: 'http' } }), 0); // another kind of debugging shows no key
  const calls = rig.fake.calls.length;
  for (const env of debugging) for (const words of [['setup', '--yes'], ['show'], ['status'], ['verify', '1']]) await refused(words, env);
  assert.equal(rig.fake.calls.length, calls);
});

// ---------------------------------------------------------------- what a finished setup is

test('`setup` and `show` say finished only of three transactions with their own bytes that the send record counts too', async (t) => {
  const rig = await setUp(t);
  const { places } = rig;
  mkdirSync(places.keys, { recursive: true, mode: 0o700 });
  const { collection, state } = writeFinishedSetup(places.state, { sendRecord: places.sendRecord });
  const [stateFile, count] = [join(places.state, 'state.json'), countFile(rig, collection)];
  const good = Object.fromEntries([stateFile, places.sendRecord, count].map((file) => [file, readFileSync(file, 'utf8')]));
  const both = async (check) => { for (const words of [['setup', '--yes'], ['show']]) check(await rig.run(words)); };
  const bothFinished = () => both((result) => {
    ended(result, 0);
    assert.ok(result.text.includes(`/contract/${collection}`), result.text);
  });
  await bothFinished();

  /** With this text in one of the three files, or without the file, neither says finished; then the file is as it was. */
  const notFinished = async (file, text, reason) => {
    if (text === null) rmSync(file);
    else writeFileSync(file, text);
    await both((result) => {
      ended(result, 2);
      assert.match(result.text, reason);
      assert.doesNotMatch(result.text, /The setup is finished|Your keepsake collection/);
    });
    writeFileSync(file, good[file], { mode: 0o600 });
  };
  const withActions = (change) => JSON.stringify({ ...state, actions: state.actions.map(change) });
  const notBelieved = /STOPPED: What is recorded of this setup is not believed \(state_unreadable\): /;
  for (const change of [
    ({ step, status, feeStroops, budgetStroops }) => ({ step, status, feeStroops, budgetStroops }), // the words and the fees alone
    (action) => ({ ...action, hash: 'a'.repeat(64) }),
    (action) => ({ ...action, unsignedXdr: undefined }),
  ]) await notFinished(stateFile, withActions(change), notBelieved);

  const { sent } = JSON.parse(good[places.sendRecord]);
  const record = (friendbot, entries) => JSON.stringify({ version: 1, friendbot, sent: entries });
  const notCounted = /STOPPED: .* does not count the three transactions of the setup in .* is not taken for finished\./;
  for (const other of [null, record(true, []), record(false, sent), record(true, sent.slice(0, 2)), record(true, [sent[0], sent[1], { ...sent[2], bidStroops: 1 }])]) {
    await notFinished(places.sendRecord, other, notCounted);
  }
  await notFinished(count, null, /the file that counts its keepsakes is not there/);
  await bothFinished();
  assert.deepEqual(rig.fake.calls, [], 'nothing of it asked the network');
});

// ---------------------------------------------------------------- one ceiling for all three

test('KEEPSAKE_SETUP_MOST_STROOPS: the creation may bid what the first two leave of it, one stroop more is not sent, and a later start without it is held to it', async (t) => {
  const rig = await setUp(t);
  const { fake, places } = rig;
  // The fake charges 200 and 1999100 for the first two, so 2000099 are left. The creation would bid 2000100.
  const first = await rig.run(['setup', '--yes'], { env: { KEEPSAKE_SETUP_MOST_STROOPS: ' 3999399 ' } });
  ended(first, 2);
  assert.match(first.text, /^The three transactions together may cost at most 3999399 stroops \(0\.3999399 test XLM\)\./m);
  assert.match(first.text, /^REFUSED \(setup_ceiling\)/m);
  const nothingMore = () => {
    assert.deepEqual([arrived(rig), readSendRecord(places.sendRecord).sends], [[1, 1, 1], 2]);
    assert.deepEqual(rig.state().actions.map(({ step }) => step), ['fund', 'upload'], 'and the creation is not used up');
  };
  nothingMore();
  for (const env of [{}, { KEEPSAKE_SETUP_MOST_STROOPS: '60000200' }]) {
    const later = await rig.run(['setup', '--yes'], { env });
    ended(later, 2);
    assert.match(later.text, /^The three transactions together may cost at most 3999399 stroops/m);
    assert.match(later.text, /^REFUSED \(setup_ceiling\)/m);
    nothingMore();
  }
  fake.resourceFee = 1_999_999; // and 100 for inclusion: exactly what is left
  ended(await rig.run(['setup', '--yes']), 0);
  assert.deepEqual(rig.state().actions.map(({ feeStroops }) => feeStroops), [200, 2_000_100, 2_000_099]);
});

test('a ceiling confirmed for a setup begun without one is recorded before the preflight refuses, and holds from then on', async (t) => {
  const rig = await setUp(t);
  const { fake } = rig;
  const named = { env: { KEEPSAKE_SETUP_MOST_STROOPS: '199' } }; // one stroop less than the bank's transaction bids
  ended(await interruptedAt(rig, 'keys'), 1);
  const without = rig.state();
  assert.deepEqual(['mostSetupStroops' in without, without.actions], [false, []]);
  ended(await rig.run(['setup'], { ...named, ask: async () => 'no' }), 2);
  assert.deepEqual(rig.state(), without, 'not confirmed, not recorded');

  const refusedByPreflight = async (more) => {
    const result = await rig.run(['setup', '--yes'], more);
    ended(result, 1);
    assert.match(result.text, /^The three transactions together may cost at most 199 stroops/m);
    assert.match(result.text, /STOPPED: The step preflight did not end as planned/);
    assert.deepEqual([arrived(rig), rig.state()], [[0, 0, 0], { ...without, mostSetupStroops: 199 }]);
  };
  await refusedByPreflight(named);
  await refusedByPreflight({}); // the bank's transaction and the request to the faucet would leave here
  await refusedByPreflight({ env: { KEEPSAKE_SETUP_MOST_STROOPS: '60000200' } });

  // With the word typed instead of --yes, and with --yes when the ledger cannot even be read afterwards: it is recorded too.
  for (const [words, more, code] of [[['setup'], { ask: async () => 'testnet' }, 1], [['setup', '--yes'], {}, 1]]) {
    const other = await setUp(t);
    ended(await interruptedAt(other, 'keys'), 1);
    if (words.includes('--yes')) other.fake.getNetwork = () => { throw new Wanted(); };
    ended(await other.run(words, { ...named, ...more }), code);
    assert.equal(other.state().mostSetupStroops, 199);
  }
  assert.equal(fake.friendbotAsked, 0);
});

test('a ceiling that cannot be recorded, because another run holds the record, stops the setup before anything else', async (t) => {
  const rig = await setUp(t);
  ended(await interruptedAt(rig, 'keys'), 1);
  const lock = join(rig.places.state, 'lock');
  writeFileSync(lock, '1\n', { mode: 0o600 });
  const result = await rig.run(['setup', '--yes'], { env: { KEEPSAKE_SETUP_MOST_STROOPS: '34000000' } });
  ended(result, 2);
  assert.match(result.text, /STOPPED: The ceiling could not be written into the record of this setup \(locked\): /);
  assert.ok(result.text.includes(`The file it means is ${lock}.`), result.text);
  assert.doesNotMatch(result.text, /^plan: /m);
  assert.deepEqual(['mostSetupStroops' in rig.state(), arrived(rig)], [false, [0, 0, 0]]);
});

test('KEEPSAKE_SETUP_MOST_STROOPS out of form is refused by its name and without its value, before anything; empty is as if it were not there', async (t) => {
  const rig = await setUp(t);
  for (const wrong of ['0', '-5', '1.5', '3e7', '60000201', '0034000000', '34 000 000', 'a-made-up-word']) {
    const result = await rig.run(['setup', '--yes'], { env: { KEEPSAKE_SETUP_MOST_STROOPS: wrong } });
    ended(result, 2);
    assert.equal(result.text, '\nSTOPPED: KEEPSAKE_SETUP_MOST_STROOPS has to be a whole number of stroops from 1 to 60000200. Nothing was made or sent.');
    nothingBegun(rig);
  }
  const result = await rig.run(['setup', '--yes'], { env: { KEEPSAKE_SETUP_MOST_STROOPS: ' ' } });
  ended(result, 0);
  assert.equal('mostSetupStroops' in rig.state(), false);
  assert.doesNotMatch(result.text, /together/);
});

test('a missing picture, picture record or program stops it before anything exists', async (t) => {
  for (const [path, words] of [
    [PICTURE_RECORD, /the tracked record of the keepsake's picture, .* is missing/],
    [PICTURE, /the keepsake's picture, .* is not in this checkout/],
    [PROGRAM, /The contract's program, /],
  ]) {
    const rig = await setUp(t);
    rmSync(join(rig.root, path));
    const result = await rig.run(['setup', '--yes']);
    ended(result, 2);
    assert.match(result.text, words);
    nothingBegun(rig);
  }
  const rig = await setUp(t);
  put(rig.root, PICTURE, 'another picture');
  ended(await rig.run(['setup', '--yes']), 2);
  put(rig.root, PICTURE, PICTURE_BYTES);
  put(rig.root, PROGRAM, 'another program');
  const result = await rig.run(['setup', '--yes']);
  ended(result, 2);
  assert.match(result.text, /This is not the recorded program/);
  nothingBegun(rig);
});

test('a setup that was begun with another picture is not gone on with', async (t) => {
  const rig = await setUp(t);
  rig.fake.resourceFee = 40_000_000; // above the ceiling, so that it stops at preflight, with the keys made
  const first = await rig.run(['setup', '--yes']);
  ended(first, 1);
  assert.match(first.text, /^STOP \(not_ready\)/m);
  assert.ok(existsSync(rig.places.state));
  rig.fake.resourceFee = 2_000_000;
  put(rig.root, PICTURE, 'another picture');
  put(rig.root, PICTURE_RECORD, JSON.stringify({ file: PICTURE, sha256: sha256('another picture').toString('hex'), bytes: 15 }));
  const second = await rig.run(['setup', '--yes']);
  ended(second, 1);
  assert.match(second.text, /begun with other permanent values/);
  assert.deepEqual(arrived(rig), [0, 0, 0]);
});

test('a send record that is not this setup\'s stops it: with no keys beside it, and with a count that does not fit', async (t) => {
  const rig = await setUp(t);
  const { places } = rig;
  mkdirSync(places.records, { recursive: true, mode: 0o700 });
  const sent = ['a', 'b', 'c'].map((digit) => ({ sha256: digit.repeat(64), first: '2026-01-01T00:00:00.000Z', times: 1, bidStroops: 200 }));
  writeFileSync(places.sendRecord, JSON.stringify({ version: 1, friendbot: true, sent }), { mode: 0o600 });
  const earlier = await rig.run(['setup', '--yes']); // as it stands when a person has removed the folder of the keys
  ended(earlier, 2);
  assert.match(earlier.text, /counts what an earlier setup sent/);
  assert.ok(earlier.text.endsWith('first rename this folder of this checkout by hand, for example with .old at the end: .rig/keepsake-testnet'), earlier.text);
  assert.equal(existsSync(places.state), false);

  rmSync(places.sendRecord);
  rig.fake.beforeSend = () => { rig.fake.resourceFee = 40_000_000; };
  ended(await rig.run(['setup', '--yes']), 2); // stopped after fund
  rig.fake.resourceFee = 2_000_000;
  const own = readFileSync(places.sendRecord, 'utf8');
  assert.match(own, /"bidStroops":200\}/);
  writeFileSync(places.sendRecord, own.replace('"bidStroops":200}', '"bidStroops":300}'));
  const another = await rig.run(['setup', '--yes']); // the right number of transactions, and not the same ones
  ended(another, 2);
  assert.match(another.text, /counts other fees than the setup in .* records for its transactions/);
  rmSync(places.sendRecord);
  const lost = await rig.run(['setup', '--yes']);
  ended(lost, 2);
  assert.match(lost.text, /counts 0 transactions, and upload is the one after exactly 1/);
  assert.deepEqual(arrived(rig), [1, 1, 0]);
});

test('a proxy in the shell stops what would speak to the ledger, by name only', async (t) => {
  const rig = await setUp(t);
  const result = await rig.run(['setup', '--yes'], { env: { http_proxy: 'http://user:word@proxy.example.org' } });
  ended(result, 2);
  assert.match(result.text, /This shell sets HTTP_PROXY/);
  assert.ok(!result.text.includes('example.org'));
  nothingBegun(rig);
});

test('the command line: four commands, and nothing else is taken', async (t) => {
  const rig = await setUp(t);
  const wrong = [
    [], ['mint'], ['setup', 'now'], ['setup', '--force'], ['status', '--yes'], ['show', '1'], ['verify'], ['verify', '1', '2'],
    ['verify', '0'], ['verify', 'one'], ['verify', '1', '--yes'],
  ];
  for (const words of wrong) ended(await rig.run(words), 2);
  for (const words of [['status'], ['show'], ['verify', '1']]) {
    const result = await rig.run(words);
    ended(result, 1);
    assert.match(result.text, /There is no setup of this checkout yet/);
  }
  nothingBegun(rig);
});

test('the filter takes anything of a secret key\'s form out of a line, and leaves the public ones', () => {
  const pair = Keypair.random();
  const line = withoutSecretKeys(`a ${pair.secret()} b ${pair.publicKey()} "${pair.secret()}"`);
  assert.equal(line, `a (a secret key, not shown) b ${pair.publicKey()} "(a secret key, not shown)"`);
});
