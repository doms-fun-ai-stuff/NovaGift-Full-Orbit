// node --import tsx --test scripts/pass-nft/testnet-settings.test.mjs
// What a finished setup is read as (testnet-settings.mjs): every refusal, that no refusal holds a key, the contract's
// address against the chain tool's own, and the settings against the server's own reading of them (config.ts, which is
// why the TypeScript loader is needed). No network and no run: the state directory is one that
// finished-setup.mjs writes into a temporary folder, with keys made here and now.
import assert from 'node:assert/strict';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { inspect } from 'node:util';
import { Keypair } from '@stellar/stellar-sdk';
import { nftConfig } from '../../server/src/lib/tickets/nft/config.ts';
import { contractAddress } from './chain/keyless.mjs';
import { SETUP_BUDGET_STROOPS, SETUP_CHARGED_STROOPS, writeFinishedSetup } from './finished-setup.mjs';
import { NETWORK_PASSPHRASE, STATE_DIR_INSIDE } from './setup-steps.mjs';
import { KEYS_FOLDER, collectionAddress, holdsAKey, issuerSettings, onTestnet, readSetup, recipientKey } from './testnet-settings.mjs';

process.umask(0o077);
let folder;
let made = 0;
before(() => { folder = realpathSync(mkdtempSync(join(tmpdir(), 'testnet-settings-test-'))); });
after(() => { rmSync(folder, { recursive: true, force: true }); });

const LOCAL = { network: 'local', passphrase: 'Standalone Network ; February 2017' };
const PUBLIC = 'Public Global Stellar Network ; September 2015';
const GIVEN = { rpcUrl: 'http://127.0.0.1:41234', approval: 'a test, no network', maxFeeStroops: '30000000' };

/** A finished setup in a folder of its own. `change` gets the state before it is written. */
function setup(change) {
  const dir = join(folder, `chain-${(made += 1)}`);
  return { dir, ...writeFinishedSetup(dir, { change }) };
}
const rewrite = (dir, name, text) => writeFileSync(join(dir, name), text, { mode: 0o600 });

/** The reader of each file of the directory. readSetup opens state.json alone; each key has a reader of its own. */
const READERS = {
  'state.json': (dir) => readSetup(dir),
  'issuer.key': (dir) => issuerSettings(readSetup(dir), dir),
  'recipient.key': (dir) => recipientKey(readSetup(dir), dir),
};

/** It is refused for this reason, and no word of the refusal is one of the two keys or a part of one. */
function refused({ dir, issuer, recipient }, reason, read = READERS['state.json']) {
  let error = null;
  try {
    read(dir);
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'it is refused');
  assert.match(error.message, reason);
  assert.match(error.message, /^The rig's Testnet settings: .+\. Nothing is started$/);
  for (const pair of [issuer, recipient]) holdsNoKey(inspect(error), pair);
}

function holdsNoKey(text, pair) {
  const key = pair.secret();
  for (let at = 0; at + 12 <= key.length; at += 1) assert.ok(!text.includes(key.slice(at, at + 12)), 'no part of a key is in it');
  // A printed buffer has its bytes in pairs with spaces between them.
  assert.ok(!text.replace(/\s+/g, '').includes(pair.rawSecretKey().toString('hex').slice(0, 16)), 'nor its bytes');
}

test('a finished setup: the public details, the contract\'s address and the recipient\'s key pair', () => {
  const { dir, issuer, recipient, state } = setup();
  const read = readSetup(dir);
  assert.deepEqual(read.settings, state.settings);
  assert.equal(read.settings.issuer, issuer.publicKey());
  assert.equal(read.recipient, recipient.publicKey());
  assert.equal(recipientKey(read, dir).publicKey(), recipient.publicKey());
  assert.equal(Keypair.fromSecret(issuerSettings(read, dir).PASS_NFT_ISSUER_SECRET).publicKey(), issuer.publicKey());
  assert.equal(read.budgetStroops, SETUP_BUDGET_STROOPS, 'the budget that the setup was made with');
  assert.equal(read.countedStroops, SETUP_CHARGED_STROOPS, 'and what its three transactions were charged');
  assert.equal(read.collection, contractAddress(state.settings), 'the address is the one the chain tool works out');
  assert.equal(collectionAddress(state.settings), read.collection);
  assert.equal(STATE_DIR_INSIDE, '/run/pass-nft-state/chain');
});

test('what is answered holds no key when it is printed by mistake', () => {
  const { dir, issuer, recipient } = setup();
  const read = readSetup(dir);
  for (const text of [inspect(read, { depth: 9, showHidden: true }), JSON.stringify(read), String(read)]) {
    holdsNoKey(text, issuer);
    holdsNoKey(text, recipient);
  }
  const answered = read.serverSettings(GIVEN);
  assert.deepEqual(Object.keys(answered), ['shared'], 'the server\'s settings from readSetup are the public ones alone');
  holdsNoKey(JSON.stringify(answered), issuer);
  holdsNoKey(JSON.stringify(answered), recipient);
  assert.deepEqual(Object.keys(issuerSettings(read, dir)), ['PASS_NFT_ISSUER_SECRET'], 'the issuer\'s key is by itself, from a reader of its own, for the one process that signs');
});

test('readSetup opens no key file: a directory with state.json alone is read, and each key reader refuses it', () => {
  const alone = setup();
  assert.equal(holdsAKey(alone.dir), true, 'a finished setup holds its key files');
  rmSync(join(alone.dir, 'issuer.key'));
  assert.equal(holdsAKey(alone.dir), true, 'one key file is a key file');
  rmSync(join(alone.dir, 'recipient.key'));
  assert.equal(holdsAKey(alone.dir), false);
  const read = readSetup(alone.dir);
  assert.equal(read.recipient, alone.recipient.publicKey());
  assert.equal(read.settings.issuer, alone.issuer.publicKey());
  assert.equal(typeof read.serverSettings(GIVEN).shared.PASS_NFT_COLLECTION, 'string');
  refused(alone, /issuer\.key is missing, a link or cannot be opened/, READERS['issuer.key']);
  refused(alone, /recipient\.key is missing, a link or cannot be opened/, READERS['recipient.key']);
  // Key files that nobody could read change nothing for it either: it does not open them.
  const closed = setup();
  for (const name of ['issuer.key', 'recipient.key']) rewrite(closed.dir, name, 'not a key');
  assert.equal(readSetup(closed.dir).recipient, closed.recipient.publicKey());
  // And each key reader opens its own file alone: the other's can be gone.
  const half = setup();
  rmSync(join(half.dir, 'recipient.key'));
  assert.equal(Keypair.fromSecret(issuerSettings(readSetup(half.dir), half.dir).PASS_NFT_ISSUER_SECRET).publicKey(), half.issuer.publicKey());
  const other = setup();
  rmSync(join(other.dir, 'issuer.key'));
  assert.equal(recipientKey(readSetup(other.dir), other.dir).publicKey(), other.recipient.publicKey());
});

test('the setup\'s fees and its budget are read as the tool counts them, or the setup is refused', () => {
  // A transaction without a recorded charge counts with the most it could have cost.
  const noCharge = setup((state) => { delete state.actions[1].feeChargedStroops; });
  assert.equal(readSetup(noCharge.dir).countedStroops, 200 + 16_700_000 + 420_000);
  const fees = /state\.json does not record the fee of each of the three transactions/;
  refused(setup((state) => { delete state.actions[2].feeStroops; }), fees);
  refused(setup((state) => { state.actions[1].feeStroops = '16700000'; }), fees);
  refused(setup((state) => { state.actions[1].feeStroops = -1; }), fees);
  refused(setup((state) => { state.actions[1].feeChargedStroops = 16_700_001; }), fees);
  refused(setup((state) => { state.actions[0].feeChargedStroops = 1.5; }), fees);
  refused(setup((state) => { state.actions[0].feeChargedStroops = null; }), fees);
  const budget = /state\.json does not record the budget that the setup was made with/;
  refused(setup((state) => { delete state.actions[0].budgetStroops; }), budget);
  refused(setup((state) => { state.actions[0].budgetStroops = 0; }), budget);
  refused(setup((state) => { state.actions[0].budgetStroops = '100000000'; }), budget);
});

test('a setup that is not finished is refused', () => {
  const incomplete = /the setup is not complete: fund, upload and deploy/;
  refused(setup((state) => state.actions.pop()), incomplete);
  refused(setup((state) => { state.actions = []; }), incomplete);
  refused(setup((state) => state.actions.push({ ...state.actions[2] })), incomplete);
  refused(setup((state) => state.actions.reverse()), incomplete);
  for (const index of [0, 1, 2]) {
    for (const status of ['reserved', 'failed', 'expired', ['succeeded'], undefined]) {
      refused(setup((state) => { state.actions[index].status = status; }), incomplete);
    }
  }
  const notRead = /the contract is not recorded as read back and as planned/;
  refused(setup((state) => { state.readBack = null; }), notRead);
  refused(setup((state) => { state.readBack.same = false; }), notRead);
  refused(setup((state) => { state.readBack.same = 'true'; }), notRead);
});

test('the words succeeded and same are no finished setup: each transaction needs its hash, its times and its own bytes', () => {
  const words = /state\.json does not hold each of the three transactions as the chain tool records it, with its hash and its own bytes/;
  // As a file looks that somebody wrote by hand from the names of the steps and their fees.
  const labels = ({ step, status, feeStroops, budgetStroops }) => ({ step, status, feeStroops, ...(budgetStroops ? { budgetStroops } : {}) });
  refused(setup((state) => { state.actions = state.actions.map(labels); }), words);
  for (const index of [0, 1, 2]) {
    refused(setup((state) => { delete state.actions[index].hash; }), words);
    refused(setup((state) => { state.actions[index].hash = 'a'.repeat(64); }), words);
    refused(setup((state) => { delete state.actions[index].unsignedXdr; }), words);
    refused(setup((state) => { state.actions[index].unsignedXdr = state.actions[(index + 1) % 3].unsignedXdr; }), words);
  }
  refused(setup((state) => { state.readBack = { same: true }; }), words);
});

test('a send record counts this setup only with the faucet\'s one request and three entries that bid what the three transactions bid, in their order', () => {
  const { dir, state } = setup();
  const { isAllSent } = readSetup(dir);
  const bids = state.actions.map(({ feeStroops }) => feeStroops);
  const record = (friendbot, ...sent) => ({ sends: sent.length, friendbot, sent: sent.map((bidStroops) => ({ sha256: 'a'.repeat(64), first: '', times: 1, bidStroops })) });
  assert.equal(isAllSent(record(true, ...bids)), true);
  for (const other of [
    record(false), record(true), record(false, ...bids), record(true, ...bids.slice(1)), record(true, ...bids, 200),
    record(true, bids[0], bids[2], bids[1]), record(true, bids[0], bids[1], bids[2] - 1), record(true, bids[0], undefined, bids[2]),
  ]) assert.equal(isAllSent(other), false, JSON.stringify(other));
});

test('a key inside a checkout is read only when git has said that it ignores it and tracks nothing there, and .rig is closed to others', () => {
  const root = join(folder, 'checkout');
  mkdirSync(join(root, KEYS_FOLDER), { recursive: true, mode: 0o700 });
  const dir = join(root, KEYS_FOLDER, 'chain');
  const inside = { dir, ...writeFinishedSetup(dir) };
  const read = readSetup(dir); // it opens no key, so it asks nothing
  const good = (at, [word, ...words]) => ({ code: 0, text: word === 'check-ignore' && at === root ? words.slice(words.indexOf('--') + 1).join('\n') : '' });
  assert.equal(recipientKey(read, dir, good).publicKey(), inside.recipient.publicKey());
  assert.equal(Keypair.fromSecret(issuerSettings(read, dir, good).PASS_NFT_ISSUER_SECRET).publicKey(), inside.issuer.publicKey());

  const words = /the keys in this checkout do not lie in a folder of this user's own that git ignores, or git did not say so/;
  const readers = (git) => [(at) => issuerSettings(read, at, git), (at) => recipientKey(read, at, git)];
  const silent = () => ({ code: 128, text: '' }); // as in a folder that no repository holds
  const ignoresNone = () => ({ code: 1, text: '' });
  const tracksOne = (at, all) => (all[0] === 'ls-files' ? { code: 0, text: `${KEYS_FOLDER}/chain/issuer.key\n` } : good(at, all));
  for (const git of [silent, ignoresNone, tracksOne]) for (const reader of readers(git)) refused(inside, words, reader);
  chmodSync(join(root, '.rig'), 0o770);
  for (const reader of readers(good)) refused(inside, words, reader);
  chmodSync(join(root, '.rig'), 0o700);

  // Any other directory is none of git's business: the one of the pilot, or the one that the sandbox shows.
  const outside = setup();
  assert.equal(recipientKey(readSetup(outside.dir), outside.dir, () => assert.fail('git is not asked')).publicKey(), outside.recipient.publicKey());
});

test('any network but Testnet with its passphrase is refused', () => {
  const elsewhere = /the setup is not one on Stellar Testnet/;
  refused(setup((state) => Object.assign(state.settings, LOCAL)), elsewhere);
  refused(setup((state) => { state.settings.network = 'local'; }), elsewhere);
  refused(setup((state) => { state.settings.network = 'public'; }), elsewhere);
  refused(setup((state) => { state.settings.passphrase = PUBLIC; }), elsewhere);
  refused(setup((state) => { state.settings.passphrase = `${NETWORK_PASSPHRASE} `; }), elsewhere);
});

test('a state.json of another form is refused', () => {
  const form = /state\.json is not in the form that the chain tool writes/;
  refused(setup((state) => { state.version = 2; }), form);
  refused(setup((state) => { state.settings.network = ['testnet']; }), form);
  refused(setup((state) => { delete state.settings.salt; }), form);
  refused(setup((state) => { state.settings.salt = 'aa'; }), form);
  refused(setup((state) => { state.settings.issuer = 'G'; }), form);
  refused(setup((state) => { state.settings.baseUri = 'http://novapass.invalid/after-hours/'; }), form);
  refused(setup((state) => { state.recipient = null; }), form);
  refused(setup((state) => { state.actions = {}; }), form);
  const cut = setup();
  rewrite(cut.dir, 'state.json', '{"version":1,');
  refused(cut, /state\.json cannot be read/);
  const nothing = setup();
  rewrite(nothing.dir, 'state.json', 'null');
  refused(nothing, form);
});

test('a key file that does not hold the key of its address is refused, without a word of what it holds', () => {
  const issuer = /issuer\.key does not hold the key of its address/;
  const recipient = /recipient\.key does not hold the key of its address/;
  const swapped = setup();
  const texts = ['issuer.key', 'recipient.key'].map((name) => readFileSync(join(swapped.dir, name), 'utf8'));
  rewrite(swapped.dir, 'issuer.key', texts[1]);
  rewrite(swapped.dir, 'recipient.key', texts[0]);
  refused(swapped, issuer, READERS['issuer.key']);
  refused(swapped, recipient, READERS['recipient.key']);
  const another = setup();
  const stranger = Keypair.random();
  rewrite(another.dir, 'recipient.key', `${stranger.secret()}\n`);
  refused(another, recipient, READERS['recipient.key']);
  // Half a key, two keys and a key in another case: the library throws, and its own words could name what it was given.
  for (const spoil of [(key) => key.slice(0, 40), (key) => `${key}${key}`, (key) => key.toLowerCase(), () => '', () => 'not a key']) {
    const one = setup();
    rewrite(one.dir, 'issuer.key', spoil(one.issuer.secret()));
    refused(one, issuer, READERS['issuer.key']);
  }
  refused(setup((state) => { state.recipient = state.settings.issuer; }), /the recipient is the issuer itself/);
});

test('files and folders that are not private, or are links, are refused', () => {
  for (const name of ['state.json', 'issuer.key', 'recipient.key']) {
    const open = setup();
    chmodSync(join(open.dir, name), 0o640);
    refused(open, new RegExp(`${name.replace('.', '\\.')} is no plain file of this user's own with mode 600`), READERS[name]);

    const linked = setup();
    renameSync(join(linked.dir, name), join(linked.dir, 'elsewhere'));
    symlinkSync('elsewhere', join(linked.dir, name));
    refused(linked, new RegExp(`${name.replace('.', '\\.')} is missing, a link or cannot be opened`), READERS[name]);

    const missing = setup();
    rmSync(join(missing.dir, name));
    refused(missing, new RegExp(`${name.replace('.', '\\.')} is missing, a link or cannot be opened`), READERS[name]);

    const folderThere = setup();
    rmSync(join(folderThere.dir, name));
    mkdirSync(join(folderThere.dir, name), { mode: 0o700 });
    refused(folderThere, new RegExp(`${name.replace('.', '\\.')} is no plain file`), READERS[name]);
  }
  const open = setup();
  chmodSync(open.dir, 0o750);
  refused(open, /the state directory is no real folder of this user's own with mode 700/);

  const real = setup();
  const link = `${real.dir}-link`;
  symlinkSync(real.dir, link);
  refused({ ...real, dir: link }, /the state directory is no real folder/);

  const inner = join(folder, 'outer');
  mkdirSync(inner, { mode: 0o700 });
  symlinkSync(inner, join(folder, 'outer-link'));
  const below = { dir: join(inner, 'chain') };
  Object.assign(below, writeFinishedSetup(below.dir));
  assert.equal(readSetup(below.dir).recipient, below.recipient.publicKey());
  refused({ ...below, dir: join(folder, 'outer-link', 'chain') }, /not named by its whole real path/);

  refused({ ...real, dir: join(folder, 'nowhere') }, /there is no state directory/);
});

test('a file that is far too large is refused before it is read', () => {
  const large = setup();
  rewrite(large.dir, 'state.json', `${' '.repeat(1024 * 1024)}{}`);
  refused(large, /state\.json is larger than such a file can be/);
});

test('a second name for the same file changes nothing: it is still this user\'s own and private', () => {
  const twice = setup();
  linkSync(join(twice.dir, 'state.json'), join(twice.dir, 'state-again.json'));
  assert.equal(readSetup(twice.dir).recipient, twice.recipient.publicKey());
});

test('the server\'s settings are given only for the listener, with an approval and a bounded fee', () => {
  const { serverSettings } = readSetup(setup().dir);
  const wrong = [
    [{ rpcUrl: 'https://soroban-testnet.stellar.org' }, /not that of the listener/],
    [{ rpcUrl: 'http://127.0.0.1:41234/x' }, /not that of the listener/],
    [{ rpcUrl: undefined }, /not that of the listener/],
    [{ approval: ' ' }, /no reference of an approval/],
    [{ approval: undefined }, /no reference of an approval/],
    [{ maxFeeStroops: '0' }, /the highest fee/],
    [{ maxFeeStroops: '1000000001' }, /the highest fee/],
    [{ maxFeeStroops: 30_000_000 }, /the highest fee/],
  ];
  for (const [change, reason] of wrong) assert.throws(() => serverSettings({ ...GIVEN, ...change }), reason);
});

// ------------------------------------------------------------------ the server's own reading of them

/** What of the rig's settings the server's NFT code reads (envfile.mjs), with keys made here and now. */
const rigSettings = () => ({
  PASS_NFT: '1',
  PASS_NFT_SWEEP: '0',
  PASS_NFT_LEDGER: 'simulated',
  PASS_NFT_SIM_URL: 'http://127.0.0.1:31940',
  PASS_NFT_SIM_PORT: '31940',
  PASS_NFT_SIM_FILE: '.rig/pass-nft-sim-7850.json',
  PASS_NFT_COLLECTION: 'after-hours-pilot',
  PASS_NFT_ISSUER: Keypair.random().publicKey(),
  PASS_NFT_BASE_URI: 'https://novapass.invalid/after-hours/',
  PASS_NFT_ARTWORK_SHA256: 'ab'.repeat(32),
  PASS_NFT_CHALLENGE_SECRET: Keypair.random().secret(),
  WEB_AUTH_SERVER_SECRET: Keypair.random().secret(),
  DISTRIBUTION_SECRET: Keypair.random().secret(),
  FUNDING_SECRET_KEY: 'unused',
  APP_BASE_URL: 'http://127.0.0.1:33023',
});

test('the server takes them: the feature is on, on Testnet, and it can sign', () => {
  const { dir, issuer } = setup();
  const read = readSetup(dir);
  const { shared } = read.serverSettings(GIVEN);
  const settings = onTestnet(rigSettings(), read, shared);
  assert.deepEqual(Object.keys(settings).filter((name) => name.startsWith('PASS_NFT_SIM_')), [], 'nothing of the stand-in is left');
  assert.equal(shared.PASS_NFT_MAX_ATTEMPTS, '1', 'one Save is one prepared transaction');

  const config = nftConfig({ ...settings, ...issuerSettings(read, dir) });
  assert.equal(config.maxAttempts, 1, 'and the server reads it so');
  assert.equal(config.on, true);
  assert.equal(config.canSign, true);
  assert.equal(config.ledger, 'testnet');
  assert.equal(config.realm, 'real');
  assert.equal(config.rpcUrl, GIVEN.rpcUrl);
  assert.equal(config.networkPassphrase, NETWORK_PASSPHRASE);
  assert.equal(config.collection, read.collection);
  assert.equal(config.issuer, issuer.publicKey());
  assert.equal(config.maxFeeStroops, 30_000_000);
  assert.equal(config.testnetApproval, GIVEN.approval);

  const without = nftConfig(settings);
  assert.equal(without.on, true);
  assert.equal(without.canSign, false, 'a process that did not get the issuer\'s key cannot sign');
});

test('the pages of a run on Testnet are not told that a keepsake is a simulation, and every other setting is as before', () => {
  const read = readSetup(setup().dir);
  const { shared } = read.serverSettings(GIVEN);
  const own = { ...rigSettings(), VITE_PASS_NFT: 'true', VITE_TICKET_EVENTS: 'true' };
  const settings = onTestnet({ ...own, VITE_PASS_NFT_SIMULATED: 'true' }, read, shared);
  assert.equal('VITE_PASS_NFT_SIMULATED' in settings, false);
  const kept = Object.fromEntries(Object.entries(own).filter(([name]) => !name.startsWith('PASS_NFT_SIM_')));
  assert.equal(kept.VITE_PASS_NFT, 'true');
  assert.deepEqual(settings, { ...kept, ...shared });
});

test('settings that share a key with the setup, or name the stand-in\'s issuer, are refused', () => {
  const { dir, issuer, recipient } = setup();
  const read = readSetup(dir);
  const { shared } = read.serverSettings(GIVEN);
  const shares = /a key of the setup is also a key of the rig/;
  assert.throws(() => onTestnet({ ...rigSettings(), DISTRIBUTION_SECRET: issuer.secret() }, read, shared), shares);
  assert.throws(() => onTestnet({ ...rigSettings(), WEB_AUTH_SERVER_SECRET: recipient.secret() }, read, shared), shares);
  assert.throws(() => onTestnet({ ...rigSettings(), PASS_NFT_ISSUER: issuer.publicKey() }, read, shared), /the one of the stand-in ledger/);
  assert.throws(() => onTestnet({ ...rigSettings(), PASS_NFT_SWEEP: '1' }, read, shared), /background sweep/);
  assert.throws(() => onTestnet({ ...rigSettings(), PASS_NFT: undefined }, read, shared), /not the pilot's/);
});

test('the rig\'s own settings are not changed by it', () => {
  const read = readSetup(setup().dir);
  const own = rigSettings();
  const asItWas = { ...own };
  onTestnet(own, read, read.serverSettings(GIVEN).shared);
  assert.deepEqual(own, asItWas);
});
