// node --test scripts/rig/lib/keepsake-testnet.test.mjs
// What a Testnet start with --events is told, writes and runs (keepsake-testnet.mjs). No network and no rig: the setup is
// one that no network has heard of, written into a temporary folder with keys made here and now (finished-setup.mjs), and
// where the issuer's key would be read a made-up word is given instead.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { after, before, test } from 'node:test';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { SETUP_BUDGET_STROOPS, SETUP_CHARGED_STROOPS, writeFinishedSetup } from '../../pass-nft/finished-setup.mjs';
import { RELAY_KIND, checkPrivateFolder, readSendRecord, recordHomeOf, relayProgramSettings } from '../../pass-nft/judge-relay.mjs';
import { KEYS_FOLDER as KEYS_OF_THE_SETUP, cutShortSentence, placesOf } from '../../pass-nft/judge-setup.mjs';
import { issuerSettings, readSetup } from '../../pass-nft/testnet-settings.mjs';
import { ROOT, keepsakeOn, keepsakePorts, rigPorts } from './config.mjs';
import { composeEnv, parseEnvFile, rigChildEnv, serializeEnv, syncEnvFile } from './envfile.mjs';
import {
  KEEPSAKE_RELAY_KIND, KEYS_FOLDER, MOST_MINTS, RECORD_FOLDER, SETUP_COMMAND, budgetFor, keepsakeLedgerLines, keepsakeSettings, mintRecordOf, noteOffset,
  onlyListed, pilotReaders, readAsks, readIssuerKey, refuseWithEvents, relayPort, relayRow, resetLines, testnetEvents, withIssuerKey,
} from './keepsake-testnet.mjs';
import { childDebugProblem, envOf, processTable } from './processes.mjs';
import { allSafetyProblems } from './safety.mjs';

const HASH = 'ab'.repeat(32);
const ARTWORK = { PASS_NFT_ARTWORK_SHA256: HASH };
const OWN_RUN = "a person's own run with throwaway keys (npm run demo:testnet -- --events)";
const EVENT_PAGES = { TICKET_EVENTS: '1', VITE_TICKET_EVENTS: 'true', RIG_NO_RELOAD: '1' };
/** Stands where the issuer's key would be. It is no key, and no sentence and no setting may hold it. */
const MADE_UP = 'made-up-word-in-the-place-of-a-key';

let folder;
let made = 0;
before(() => { folder = realpathSync(mkdtempSync(join(tmpdir(), 'keepsake-testnet-test-'))); });
after(() => { rmSync(folder, { recursive: true, force: true }); });

/** Writes a record in the relay's own form, with one transaction for each of these highest fees. Its folder is there. */
function writeRecord(file, bids, friendbot) {
  const sent = bids.map((bidStroops) => ({ sha256: randomBytes(32).toString('hex'), first: new Date().toISOString(), times: 1, bidStroops }));
  writeFileSync(file, `${JSON.stringify({ version: 1, friendbot, sent })}\n`, { mode: 0o600 });
}
/** The highest fee of each keepsake in these tests, where the amount does not matter. */
const BID = 1_000_000;

/**
 * The places of a checkout with a finished setup and its two records (what it sent, and the collection's empty count),
 * and the readers that go with them: the pilot's own, except that the issuer's key is the made-up word. `change` gets
 * the state before it is written.
 */
function checkout({ change, ...others } = {}) {
  const root = join(folder, `checkout-${(made += 1)}`);
  mkdirSync(root);
  const places = placesOf(root);
  mkdirSync(places.keys, { recursive: true, mode: 0o700 });
  const { state } = writeFinishedSetup(places.state, { change, sendRecord: places.sendRecord });
  const readers = {
    placesOf: () => places, cutShortSentence, checkPrivateFolder, readSendRecord, readSetup,
    issuerSettings: () => ({ PASS_NFT_ISSUER_SECRET: MADE_UP }),
    ...others,
  };
  return { root, places, state, load: async () => readers };
}

/** Writes a collection's count, as the relay does it when this many keepsakes were sent, each with this highest fee. */
function count(places, collection, sends, bid = BID) {
  const file = join(places.records, `mints-${collection.toLowerCase()}.json`);
  writeRecord(file, Array(sends).fill(bid), false);
  return file;
}

const never = () => assert.fail('it is not asked');
const start = (load, asked = {}) => testnetEvents({ offset: 0, artwork: ARTWORK, env: {}, ...asked }, load);
const asks = (env = {}) => readAsks(env);

/** A setup as readSetup answers it, as far as the settings ask it. */
const SETUP = {
  collection: `C${'AB2'.repeat(18)}Z`,
  settings: { issuer: 'the-issuers-address' },
  serverSettings: ({ rpcUrl, approval, maxFeeStroops }) => ({
    shared: { PASS_NFT_LEDGER: 'testnet', PASS_NFT_RPC_URL: rpcUrl, PASS_NFT_TESTNET_APPROVAL: approval, PASS_NFT_MAX_FEE_STROOPS: maxFeeStroops },
  }),
};
/** A budget of which 9 test XLM are for keepsakes and nothing is spent yet: more than the highest fee that is not asked for. */
const BUDGET = { mintsStroops: 90_000_000, leftStroops: 90_000_000 };

// ---------------------------------------------------------------- the relay

test('the relay is one row with the stand-in\'s port, and only a program that is well and says the relay\'s own words is it', () => {
  assert.equal(KEEPSAKE_RELAY_KIND, RELAY_KIND, 'the words are those of the relay itself');
  assert.deepEqual([relayPort(0), relayPort(4089)], [24090, 28179]);
  const { name, marker, command, port, identity } = relayRow(28179);
  assert.deepEqual({ name, marker, command, port }, {
    name: 'nft-relay', marker: 'scripts/pass-nft/judge-relay.mjs', command: [process.execPath, 'scripts/pass-nft/judge-relay.mjs'], port: 28179,
  });
  assert.ok(existsSync(join(ROOT, marker)), 'the program is there');
  assert.equal(identity.path, '/health');
  assert.equal(identity.matches({ json: { ok: true, kind: RELAY_KIND, sends: { used: 0, most: 5 } } }), true);
  for (const json of [undefined, null, {}, { ok: true }, { ok: false, kind: RELAY_KIND }, { ok: 'true', kind: RELAY_KIND }, { ok: true, simulated: true, kind: 'novapass-keepsake-stand-in-ledger' }]) {
    assert.equal(identity.matches({ json }), false, JSON.stringify(json));
  }
});

test('loading the file loads no installed package and nothing of scripts/pass-nft, so rig:down and a tree of scripts/rig alone still work', () => {
  const importsOf = (name) => [...readFileSync(join(import.meta.dirname, name), 'utf8').matchAll(/^import\b[^;]*?'([^']+)';/gm)].map(([, from]) => from);
  assert.deepEqual(importsOf('keepsake-testnet.mjs'), ['node:fs', 'node:path', './config.mjs']);
  assert.deepEqual(importsOf('config.mjs').filter((from) => !from.startsWith('node:')), []);
});

test('the pilot\'s own readers are the six that a start and the API\'s window need', async () => {
  const readers = await pilotReaders();
  const six = ['checkPrivateFolder', 'cutShortSentence', 'issuerSettings', 'placesOf', 'readSendRecord', 'readSetup'];
  assert.deepEqual(Object.keys(readers).sort(), six);
  for (const [name, reader] of Object.entries(readers)) assert.equal(typeof reader, 'function', name);
});

// ---------------------------------------------------------------- what the options and the shell ask

/** What refuseWithEvents says, or null. The shell is an empty one unless the test gives another. */
function said(asked) {
  try {
    refuseWithEvents({ env: {}, ...asked });
    return null;
  } catch (error) {
    return error.message;
  }
}

test('--events on Testnet does not go together with a public origin, a real wallet or real mail', () => {
  assert.equal(said({ origin: 'http://192.168.1.20:25173' }), '--events does not work with RIG_PUBLIC_ORIGIN: a copy with the keepsake stays on this computer. Leave one of the two out. Nothing was started.');
  assert.equal(said({ realWallet: true }), '--events does not work with --real-wallet: on Stellar Testnet the keepsake is for the throwaway test wallet only. Leave one of the two out. Nothing was started.');
  assert.equal(said({ realMail: true }), '--events does not work with --real-mail: on Stellar Testnet the invitations of an event go to the local mail inbox only. Leave one of the two out. Nothing was started.');
  assert.equal(said({ origin: null, realWallet: false, realMail: false }), null);
  assert.equal(said(), null);
});

test('a shell that names a proxy is refused in the words of the setup\'s own stop, by the settings\' names and without a value', () => {
  const sentence = (names) => `This shell sets ${names}, and a proxy would stand between the app and its relay on this computer. Start it again without that. Nothing was started.`;
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NODE_USE_ENV_PROXY']) {
    for (const spelling of [name, name.toLowerCase()]) {
      assert.equal(said({ env: { [spelling]: `http://user:${MADE_UP}@127.0.0.1:1` } }), sentence(name), spelling);
      assert.equal(said({ env: { [spelling]: '' } }), null, `${spelling} set to nothing`);
    }
  }
  assert.equal(said({ env: { http_proxy: 'a', ALL_PROXY: 'b', NO_PROXY: 'c', PATH: 'd' } }), sentence('HTTP_PROXY, ALL_PROXY'));
});

test('the shell asks for three things, each with a value of its own when it is unset or empty', () => {
  const unasked = { approval: OWN_RUN, maxFeeStroops: '65000000', mostMints: '5' };
  assert.deepEqual(readAsks({}), unasked);
  assert.deepEqual(readAsks({ KEEPSAKE_APPROVAL: '  ', KEEPSAKE_MAX_FEE_STROOPS: '', KEEPSAKE_MOST_MINTS: ' ' }), unasked);
  assert.deepEqual(
    readAsks({ KEEPSAKE_APPROVAL: "  the owner's word, 28 December #2  ", KEEPSAKE_MAX_FEE_STROOPS: '1000000000', KEEPSAKE_MOST_MINTS: '20' }),
    { approval: "the owner's word, 28 December #2", maxFeeStroops: '1000000000', mostMints: '20' },
  );
  assert.deepEqual([readAsks({ KEEPSAKE_MAX_FEE_STROOPS: '1' }).maxFeeStroops, readAsks({ KEEPSAKE_MOST_MINTS: '1' }).mostMints], ['1', '1']);
  assert.equal(readAsks({ KEEPSAKE_APPROVAL: 'x'.repeat(200) }).approval.length, 200);
});

test('anything out of form is refused by its name, with one fixed sentence and without its value', () => {
  const rules = {
    KEEPSAKE_APPROVAL: 'KEEPSAKE_APPROVAL has to be one line of at most 200 characters, without a double quote or a backslash. Nothing was started.',
    KEEPSAKE_MAX_FEE_STROOPS: 'KEEPSAKE_MAX_FEE_STROOPS has to be a whole number of stroops from 1 to 1000000000. Nothing was started.',
    KEEPSAKE_MOST_MINTS: 'KEEPSAKE_MOST_MINTS has to be a whole number from 1 to 20. Nothing was started.',
  };
  const wrong = {
    KEEPSAKE_APPROVAL: ['x'.repeat(201), 'one line\nPASS_NFT_LEDGER', 'one line\rand more', 'one line\u2028and more', 'a "word"', 'a\\nb', 'a\u0000b'],
    KEEPSAKE_MAX_FEE_STROOPS: ['0', '-1', '1.5', '1e6', '065000000', '1000000001', '65 000 000', 'all'],
    KEEPSAKE_MOST_MINTS: ['0', '-1', '21', '100', '2.5', '05', 'many'],
  };
  for (const [name, values] of Object.entries(wrong)) {
    for (const value of values) assert.throws(() => readAsks({ [name]: value }), { message: rules[name] }, `${name} ${JSON.stringify(value.slice(0, 20))}`);
  }
});

// ---------------------------------------------------------------- the settings

test('the generator writes exactly these settings, all of them text', () => {
  const { approval, maxFeeStroops } = asks();
  const record = `.rig/keepsake-testnet/mints-c${'ab2'.repeat(18)}z.json`;
  assert.equal(mintRecordOf(SETUP.collection), record);
  for (const [offset, port] of [[0, '24090'], [4089, '28179']]) {
    assert.deepEqual(keepsakeSettings({ offset, artwork: ARTWORK, setup: SETUP, asks: asks({ KEEPSAKE_MOST_MINTS: '7' }), budget: { mintsStroops: 90_000_000, leftStroops: 80_000_000 } }), {
      PASS_NFT: '1', VITE_PASS_NFT: 'true', PASS_NFT_SWEEP: '0', PASS_NFT_ARTWORK_SHA256: HASH,
      PASS_NFT_LEDGER: 'testnet', PASS_NFT_RPC_URL: `http://127.0.0.1:${port}`, PASS_NFT_TESTNET_APPROVAL: approval, PASS_NFT_MAX_FEE_STROOPS: maxFeeStroops,
      PASS_NFT_ROUND_LEFT_STROOPS: '80000000',
      KEEPSAKE_RELAY_PORT: port, KEEPSAKE_RELAY_SEND_RECORD: record, KEEPSAKE_RELAY_MOST_SENDS: '7',
      KEEPSAKE_RELAY_ISSUER: 'the-issuers-address', KEEPSAKE_RELAY_COLLECTION: SETUP.collection, KEEPSAKE_RELAY_MINTS_STROOPS: '90000000',
    });
  }
  // Without the picture's recorded hash the pages offer nothing, as in a simulated copy.
  const { VITE_PASS_NFT, ...rest } = keepsakeSettings({ offset: 0, artwork: {}, setup: SETUP, asks: asks(), budget: BUDGET });
  assert.equal(VITE_PASS_NFT, 'false');
  assert.equal('PASS_NFT_ARTWORK_SHA256' in rest, false);
});

test('with a setup as the chain tool leaves it: every setting the server needs, none of the stand-in\'s, no Soroban address and no key', async () => {
  const { root, load, state } = checkout();
  const { settings } = await start(load, { offset: 4089 });
  assert.deepEqual(Object.keys(settings).sort(), [
    'KEEPSAKE_RELAY_COLLECTION', 'KEEPSAKE_RELAY_ISSUER', 'KEEPSAKE_RELAY_MINTS_STROOPS', 'KEEPSAKE_RELAY_MOST_SENDS', 'KEEPSAKE_RELAY_PORT', 'KEEPSAKE_RELAY_SEND_RECORD',
    'PASS_NFT', 'PASS_NFT_ARTWORK_SHA256', 'PASS_NFT_BASE_URI', 'PASS_NFT_COLLECTION', 'PASS_NFT_ISSUER', 'PASS_NFT_LEDGER', 'PASS_NFT_MAX_ATTEMPTS',
    'PASS_NFT_MAX_FEE_STROOPS', 'PASS_NFT_NETWORK_PASSPHRASE', 'PASS_NFT_ROUND_LEFT_STROOPS', 'PASS_NFT_RPC_URL', 'PASS_NFT_SWEEP', 'PASS_NFT_TESTNET_APPROVAL',
    'RIG_NO_RELOAD', 'TICKET_EVENTS', 'VITE_PASS_NFT', 'VITE_TICKET_EVENTS',
  ]);
  assert.deepEqual([settings.PASS_NFT_LEDGER, settings.PASS_NFT_ISSUER, settings.PASS_NFT_MAX_ATTEMPTS], ['testnet', state.settings.issuer, '1']);
  assert.deepEqual([settings.KEEPSAKE_RELAY_ISSUER, settings.KEEPSAKE_RELAY_COLLECTION], [state.settings.issuer, settings.PASS_NFT_COLLECTION]);
  // The relay, started with this file, takes its settings as they are and listens where the server asks.
  const { port, sendRecord, mostSends } = relayProgramSettings(settings, root);
  assert.deepEqual({ port, sendRecord, mostSends }, {
    port: 28179, sendRecord: join(root, '.rig', 'keepsake-testnet', `mints-${settings.PASS_NFT_COLLECTION.toLowerCase()}.json`), mostSends: 5,
  });
  assert.equal(settings.PASS_NFT_RPC_URL, 'http://127.0.0.1:28179');
  // The rig's own safety rules pass as they stand, on the whole file.
  const file = { ...composeEnv('testnet', 4089), ...settings };
  assert.equal(file.PORT, String(rigPorts(4089).api));
  assert.deepEqual(allSafetyProblems(file), []);
});

test('Vite reloads no page in the middle of a walk: a Testnet start with --events has RIG_NO_RELOAD=1 in its settings, with the keepsake and with the event pages alone, and a start without --events has no such line', async () => {
  const path = join(folder, `settings-${(made += 1)}.env`);
  const noReload = (testnetEvents) => {
    syncEnvFile('testnet', 617, { testnetEvents }, path);
    return parseEnvFile(path).RIG_NO_RELOAD;
  };
  const [on, off] = [await start(checkout().load), await start(async () => { throw new Error('no such programs'); })];
  assert.deepEqual([on.on, off.on], [true, false]);
  assert.deepEqual([noReload(undefined), noReload(on.settings), noReload(off.settings), noReload(undefined)], [undefined, '1', '1', undefined]);
});

test('a Testnet start without --events after one with the keepsake, at the same offset, has nothing of it: no setting, no relay among its processes and no look for the issuer\'s key', async () => {
  const path = join(folder, `settings-${(made += 1)}.env`);
  // As startRig does it: the settings file is written over that of the start before, and what it then says decides the processes.
  const compose = (testnetEvents) => {
    syncEnvFile('testnet', 617, { testnetEvents }, path);
    const env = parseEnvFile(path);
    return {
      env,
      names: Object.keys(env).filter((name) => /PASS_NFT|TICKET_EVENTS|^KEEPSAKE_|^RIG_NO_RELOAD$/.test(name)).sort(),
      processes: processTable('testnet', keepsakePorts(617, keepsakeOn('testnet', env))).map(({ name }) => name),
    };
  };
  const { load } = checkout();
  const { settings } = await start(load, { offset: 617 });
  const first = compose(settings);
  assert.deepEqual(first.names, Object.keys(settings).sort(), 'what was decided for this start, and no key');
  assert.deepEqual(first.processes, ['mail', 'nft-relay', 'api', 'worker', 'sched', 'web']);
  assert.equal((await readIssuerKey(first.env, load)).PASS_NFT_ISSUER_SECRET, MADE_UP);

  const second = compose(undefined);
  assert.deepEqual(second.names, []);
  assert.deepEqual(second.processes, ['mail', 'api', 'worker', 'sched', 'web']);
  assert.equal(await readIssuerKey(second.env, never), null);

  // A window inside tmux inherits the tmux server's environment. Even with all of the first start in it, the second one's
  // processes are told that the event pages and the keepsake are off, and nothing else of either. (The names are compared
  // first, so that a failure prints no value.)
  const inWindow = rigChildEnv({ ...first.env, PASS_NFT_ISSUER_SECRET: MADE_UP }, second.env);
  const told = Object.keys(inWindow).filter((name) => /PASS_NFT|TICKET_EVENTS/.test(name)).sort();
  assert.deepEqual(told, ['PASS_NFT', 'PASS_NFT_RECONCILE', 'TICKET_EVENTS', 'VITE_PASS_NFT', 'VITE_TICKET_EVENTS']);
  assert.deepEqual(told.map((name) => inWindow[name]), ['0', '0', '0', 'false', 'false']);
});

test('the two folders are those of the relay and of the setup, and the relay takes the most that a person can ask for', async () => {
  assert.equal(relative(ROOT, recordHomeOf(ROOT)), RECORD_FOLDER);
  assert.equal(KEYS_FOLDER, KEYS_OF_THE_SETUP);
  const { settings } = await start(checkout().load, { env: { KEEPSAKE_MOST_MINTS: String(MOST_MINTS) } });
  assert.equal(relayProgramSettings(settings, ROOT).mostSends, MOST_MINTS);
});

test('the settings file gives every value back as it was, whatever the approval says', async () => {
  const { load } = checkout();
  for (const KEEPSAKE_APPROVAL of [undefined, "the owner's word #3: $HOME, `now` = später", 'x'.repeat(200)]) {
    const { settings } = await start(load, { env: { KEEPSAKE_APPROVAL } });
    const path = join(folder, `settings-${(made += 1)}.env`);
    writeFileSync(path, serializeEnv('testnet', { RIG_MODE: 'testnet', ...settings }), { mode: 0o600 });
    assert.deepEqual({ ...parseEnvFile(path) }, { RIG_MODE: 'testnet', ...settings });
  }
});

// ---------------------------------------------------------------- the decision for one start

test('with a finished setup the keepsake is on: the lines say what the ledger is, what is left of the budget and how many may still be sent, and no key is in any of it', async () => {
  const { places, load } = checkout();
  const { collection } = readSetup(places.state);
  count(places, collection, 2);
  const { on, settings, key, lines } = await start(load);
  assert.equal(on, true);
  assert.deepEqual([settings.TICKET_EVENTS, settings.VITE_TICKET_EVENTS, settings.PASS_NFT, settings.PASS_NFT_COLLECTION], ['1', 'true', '1', collection]);
  assert.deepEqual(Object.keys(key).sort(), ['PASS_NFT_CHALLENGE_SECRET', 'PASS_NFT_ISSUER_SECRET']);
  assert.equal(key.PASS_NFT_ISSUER_SECRET, MADE_UP);
  assert.deepEqual(lines, [
    "The keepsake's ledger is Stellar Testnet, a public test network. The app speaks to it through a relay on this computer (nft-relay).",
    `The collection's address there: ${collection}`,
    'What is saved there is public, and it stays until Testnet is reset.',
    // 100000000, less the 15620200 that the setup was charged and two keepsakes at the most they could cost.
    "Left of the setup's budget for keepsakes: 82379800 stroops (8.2379800 test XLM), with each one sent before counted at the most it could cost. One keepsake may cost at most 65000000 stroops.",
    'This copy may still send 3 of 5 keepsake transactions. KEEPSAKE_MOST_MINTS in the launching shell sets that number, 1 to 20 for all starts together.',
  ]);
  const told = JSON.stringify({ settings, lines });
  assert.deepEqual(Object.values(key).map((value) => told.includes(value)), [false, false], 'no key is in a setting or in a line');
});

test('when nothing more may be sent the last line says so, and how to go on as long as there is a way', () => {
  const last = (used, most) => keepsakeLedgerLines({ PASS_NFT_COLLECTION: SETUP.collection, PASS_NFT_ROUND_LEFT_STROOPS: '1', PASS_NFT_MAX_FEE_STROOPS: '1', KEEPSAKE_RELAY_MOST_SENDS: String(most) }, used).at(-1);
  assert.match(last(4, 5), /^This copy may still send 1 of 5 keepsake transactions\./);
  assert.equal(last(5, 5), 'This copy has sent all 5 keepsake transactions that it may send, so a Save as NFT begun now would fail for good. Start again with KEEPSAKE_MOST_MINTS=6 or more, up to 20.');
  // A later start allows fewer than were sent before.
  assert.match(last(7, 5), /has sent all 5 .+ Start again with KEEPSAKE_MOST_MINTS=8 or more, up to 20\.$/);
  assert.equal(last(20, 20), 'This copy has sent all 20 keepsake transactions that it may send, so a Save as NFT begun now would fail for good. 20 is the most for one collection.');
});

test('what the setup and the keepsakes before cost comes off the budget: the server is told what is left, the relay what all keepsakes together may cost, and one keepsake may never cost more than what is left', async () => {
  const limitsOf = async (load, env = {}) => {
    const { settings } = await start(load, { env });
    return [settings.KEEPSAKE_RELAY_MINTS_STROOPS, settings.PASS_NFT_ROUND_LEFT_STROOPS, settings.PASS_NFT_MAX_FEE_STROOPS].map(Number);
  };
  const { places, load } = checkout();
  const { collection } = readSetup(places.state);
  const all = SETUP_BUDGET_STROOPS - SETUP_CHARGED_STROOPS;
  assert.deepEqual(await limitsOf(load), [all, all, 65_000_000], 'a ceiling below what is left stays as it was');
  // The keepsakes before count at the most they could cost, whatever they were charged: the count knows no charge.
  count(places, collection, 2, 35_000_000);
  const left = all - 70_000_000;
  assert.deepEqual(await limitsOf(load), [all, left, left], 'the ceiling that nobody asked for is lowered');
  assert.deepEqual(await limitsOf(load, { KEEPSAKE_MAX_FEE_STROOPS: '20000000' }), [all, left, left], 'and so is one that was asked for');
  assert.deepEqual(await limitsOf(load, { KEEPSAKE_MAX_FEE_STROOPS: '9000000' }), [all, left, 9_000_000]);
  // Where the setup's record holds no charge of a transaction, the most that it could cost is counted: here the creation's.
  const unresolved = checkout({ change: ({ actions }) => { delete actions[2].feeChargedStroops; } });
  const { feeStroops, feeChargedStroops } = unresolved.state.actions[2];
  assert.deepEqual([feeStroops, feeChargedStroops], [500_000, undefined]);
  assert.deepEqual((await limitsOf(unresolved.load)).slice(0, 2), [all - 80_000, all - 80_000], 'its highest fee is 500000, and the charge would have been 420000');
  assert.deepEqual(budgetFor({ budgetStroops: 10, countedStroops: 3 }, 2), { mintsStroops: 7, leftStroops: 5 });
});

test('with nothing left of the budget the keepsake is off, one line says why, and the event pages start; with one stroop left it is on', async () => {
  const { places, load } = checkout({ issuerSettings: never });
  const { collection } = readSetup(places.state);
  const all = SETUP_BUDGET_STROOPS - SETUP_CHARGED_STROOPS;
  const off = {
    on: false, settings: EVENT_PAGES, key: null,
    lines: ["Save as NFT is not offered in this start: nothing is left of the budget of this checkout's keepsake collection, so nothing more may be spent on it. To go on, make a new collection: rename .rig/keepsake-testnet and .rig/keepsake-testnet-keys, then run npm run keepsake:testnet -- setup. The event pages are on."],
  };
  for (const bid of [all, all + 1]) {
    count(places, collection, 1, bid);
    assert.deepEqual(await start(load), off, String(bid));
  }
  count(places, collection, 1, all - 1);
  const withKey = async () => ({ ...(await load()), issuerSettings: () => ({ PASS_NFT_ISSUER_SECRET: MADE_UP }) });
  const { on, settings } = await start(withKey);
  assert.deepEqual([on, settings.PASS_NFT_ROUND_LEFT_STROOPS, settings.PASS_NFT_MAX_FEE_STROOPS], [true, '1', '1']);
  // A setup that cost its whole budget leaves nothing either.
  const spent = checkout({ issuerSettings: never, readSetup: (dir) => ({ ...readSetup(dir), countedStroops: SETUP_BUDGET_STROOPS }) });
  assert.deepEqual(await start(spent.load), off);
});

/** The one line of a start whose setup cannot be used, for this reason. */
const notOffered = (why) => `Save as NFT is not offered in this start: ${why}. Run ${SETUP_COMMAND} to make a collection of your own on Stellar Testnet or to finish it, and start again. The event pages are on.`;

test('without a finished setup the event pages are on, the keepsake is off, and one line says why and names the way out', async () => {
  const missing = checkout();
  rmSync(missing.places.state, { recursive: true });
  const unfinished = checkout({ change: (state) => { state.actions.pop(); } });
  const unreadable = checkout();
  writeFileSync(join(unreadable.places.state, 'state.json'), `{ ${MADE_UP}`);
  const failing = checkout({ placesOf: () => { throw new Error(`${MADE_UP} in /home/somebody`); } });
  for (const [{ load, places }, why] of [
    [missing, 'this checkout has no keepsake collection on Stellar Testnet yet'],
    [unfinished, 'the setup is not complete: fund, upload and deploy are not each recorded as succeeded'],
    [unreadable, 'state.json cannot be read'],
    [failing, "this checkout's keepsake collection on Stellar Testnet cannot be read"],
  ]) {
    const readers = { ...(await load()), issuerSettings: never };
    const were = readdirSync(places.records);
    assert.deepEqual(await start(async () => readers), { on: false, settings: EVENT_PAGES, key: null, lines: [notOffered(why)] });
    assert.deepEqual(readdirSync(places.records), were, 'nothing is made for a keepsake that is off');
  }
});

test('a setup that ended while it made its keys: the line names the way out, but not when its record counts anything as sent', async () => {
  const cutShort = (writeSendRecord) => {
    const { places, load } = checkout({ issuerSettings: never });
    rmSync(join(places.state, 'state.json'));
    rmSync(places.records, { recursive: true });
    if (writeSendRecord) {
      mkdirSync(places.records, { mode: 0o700 });
      writeSendRecord(places.sendRecord);
    }
    return start(load);
  };
  const wayOut = (folders) => 'Save as NFT is not offered in this start: the setup of this checkout\'s keepsake collection was not finished. ' +
    'Making the keys was cut short: .rig/keepsake-testnet-keys/chain holds no state.json, and nothing is recorded as sent. ' +
    `To begin again, stop this copy, rename ${folders} of this checkout by hand, for example with .old at the end, ` +
    'and run `npm run keepsake:testnet -- setup`. Then start again. The event pages are on.';
  const off = (line) => ({ on: false, settings: EVENT_PAGES, key: null, lines: [line] });
  assert.deepEqual(await cutShort(), off(wayOut('.rig/keepsake-testnet-keys')));
  const nothing = await cutShort((file) => writeRecord(file, [], false));
  assert.deepEqual(nothing, off(wayOut('.rig/keepsake-testnet-keys and .rig/keepsake-testnet')));
  // Something can be on the ledger already: the faucet's request, a transaction, or what a record says that cannot be read.
  const asEver = off(notOffered('state.json is missing, a link or cannot be opened'));
  assert.deepEqual(await cutShort((file) => writeRecord(file, [], true)), asEver);
  assert.deepEqual(await cutShort((file) => writeRecord(file, [BID], false)), asEver);
  assert.deepEqual(await cutShort((file) => writeFileSync(file, MADE_UP, { mode: 0o600 })), asEver);
});

test('whatever state.json holds in the place of a value, the line gives a fixed reason of the reader and repeats nothing of the file', async () => {
  const form = 'state.json is not in the form that the chain tool writes';
  const elsewhere = 'the setup is not one on Stellar Testnet';
  const unfinished = 'the setup is not complete: fund, upload and deploy are not each recorded as succeeded';
  const notRead = 'the setup is not complete: the contract is not recorded as read back and as planned';
  const noFee = 'state.json does not record the fee of each of the three transactions';
  const reasons = {
    version: form, settings: form, recipient: form, actions: form, readBack: notRead,
    'settings.network': elsewhere, 'settings.passphrase': elsewhere,
    'settings.issuer': form, 'settings.baseUri': form, 'settings.wasmSha256': form, 'settings.salt': form,
    'actions.0.step': unfinished, 'actions.2.status': unfinished, 'readBack.same': notRead,
    'actions.1.feeStroops': noFee, 'actions.1.feeChargedStroops': noFee,
    'actions.0.budgetStroops': 'state.json does not record the budget that the setup was made with',
  };
  for (const [place, why] of Object.entries(reasons)) {
    const names = place.split('.');
    const last = names.pop();
    const { load } = checkout({ change: (state) => { names.reduce((part, name) => part[name], state)[last] = MADE_UP; } });
    const { on, lines } = await start(load);
    assert.deepEqual([on, lines], [false, [notOffered(why)]], place);
  }
});

test('a tree without the keepsake\'s programs starts with the event pages, and the line repeats nothing of the error', async () => {
  assert.deepEqual(await start(async () => { throw new Error(`Cannot find module ${MADE_UP}`); }), {
    on: false, settings: EVENT_PAGES, key: null,
    lines: ["Save as NFT is not offered in this start: the keepsake's programs (scripts/pass-nft) cannot be loaded. They are part of a whole checkout with its packages installed. The event pages are on."],
  });
});

test('a collection belongs to the RIG_PORT_OFFSET of its first start: at another one the keepsake is off, and the line names that offset and the two ways on', async () => {
  const { places, load } = checkout({ issuerSettings: () => ({ PASS_NFT_ISSUER_SECRET: MADE_UP }) });
  const at = (offset) => start(load, { offset });
  const { settings } = await at(4089);
  assert.equal((await at(0)).on, true, 'a start that its preflight stopped leaves no note, so the next one is free');
  noteOffset(settings, 4089, places.records);
  const note = join(places.records, `offset-${settings.PASS_NFT_COLLECTION.toLowerCase()}.json`);
  assert.deepEqual([JSON.parse(readFileSync(note, 'utf8')), statSync(note).mode & 0o7777], [{ offset: 4089 }, 0o600]);
  assert.equal((await at(4089)).on, true);
  const elsewhere = (wayOut) => ({
    on: false, settings: EVENT_PAGES, key: null,
    lines: [`Save as NFT is not offered in this start: this checkout's keepsake collection belongs to its copy at RIG_PORT_OFFSET=4089, whose database knows which numbers were issued. ${wayOut} The event pages are on.`],
  });
  // Nothing was sent yet, as after a start that failed later than its preflight: no new collection is asked for.
  assert.deepEqual(await at(0), elsewhere(`No keepsake was sent on it yet, so there are two ways: start that copy, or see that it is stopped, rename .rig/keepsake-testnet/${basename(note)} and start this one again.`));
  // The relay looks into the same folder, and the note is no count: it takes nothing away from what may be sent.
  assert.match((await at(4089)).lines.at(-1), /may still send 5 of 5/);

  // The way that the line names, taken: the collection is free for this copy.
  renameSync(note, `${note}.old`);
  assert.equal((await at(0)).on, true);
  renameSync(`${note}.old`, note);

  // From the first transaction on the numbers are in that copy's database alone.
  count(places, settings.PASS_NFT_COLLECTION, 1);
  assert.deepEqual(await at(0), elsewhere('Start that copy, or make a new collection: rename .rig/keepsake-testnet and .rig/keepsake-testnet-keys, then run npm run keepsake:testnet -- setup.'));
});

test('of two copies that both found the collection free, one gets it: the other start finds that offset in the note after its own attempt and stops, and nobody accepts another\'s offset silently', async () => {
  const { places, load } = checkout();
  const [first, second] = [await start(load, { offset: 4089 }), await start(load, { offset: 0 })];
  assert.deepEqual([first.on, second.on], [true, true], 'both were decided before either of them left its note');
  const { settings } = first;
  const note = join(places.records, `offset-${settings.PASS_NFT_COLLECTION.toLowerCase()}.json`);
  const claim = (offset, records = places.records) => () => noteOffset(settings, offset, records);
  assert.doesNotThrow(claim(4089));
  const taken = { message: "Another start took this checkout's keepsake collection just now: it belongs to the copy at RIG_PORT_OFFSET=4089. Start again to read what can be done, or start without --events to run the rest. Nothing was started." };
  assert.throws(claim(0), taken);
  assert.throws(claim(0), taken, 'and it stays so');
  assert.equal(readFileSync(note, 'utf8'), '{"offset":4089}\n');
  assert.doesNotThrow(claim(4089), 'the copy that has it starts again and again');

  // What is not read back is no claim: a note that the other start has not finished, a link in its place, no folder.
  const unread = { message: "The note that says which copy this checkout's keepsake collection belongs to cannot be written or read in .rig/keepsake-testnet. Start again, or start without --events to run the rest. Nothing was started." };
  for (const text of ['', '{"offs', '{"offset":null}']) {
    writeFileSync(note, text);
    assert.throws(claim(4089), unread, JSON.stringify(text));
    assert.equal(readFileSync(note, 'utf8'), text, 'it is not written over');
  }
  renameSync(note, `${note}.old`);
  symlinkSync('nowhere', note);
  assert.throws(claim(4089), unread);
  assert.equal(existsSync(join(places.records, 'nowhere')), false, 'the note is made new or not at all');
  assert.throws(claim(4089, `${places.records}-of-nobody`), unread);
});

test('a reset says its line for a database from which keepsakes were sent, and for no other', () => {
  const { places } = checkout();
  const { collection } = readSetup(places.state);
  const lines = (offset) => resetLines(offset, places.records).length;
  assert.equal(resetLines(0, `${places.records}-of-nobody`).length, 0, 'no folder');
  assert.equal(lines(0), 0, 'a setup alone');
  noteOffset({ PASS_NFT_COLLECTION: collection }, 4089, places.records);
  assert.equal(lines(4089), 0, 'started, and nothing sent: the count is there and holds nothing');
  const file = count(places, collection, 1);
  assert.deepEqual([lines(4089), lines(0)], [1, 0]);
  for (const text of [MADE_UP, 'null', '{}', '{"sent":1}']) {
    writeFileSync(file, text);
    assert.deepEqual([lines(4089), lines(0)], [1, 0], `a count out of form can hold anything: ${text}`);
  }
  // The relay's count and this file's name for it are one: what the settings name is what is looked for here.
  assert.ok(existsSync(join(places.records, mintRecordOf(collection).split('/').at(-1))));
});

test('no start makes a count or writes one: the first one goes by the empty count of the setup and leaves its note alone, and after one keepsake the next start may send one less', async () => {
  const { places, load } = checkout();
  const last = async () => (await start(load)).lines.at(-1);
  const { settings } = await start(load);
  const file = join(places.records, basename(settings.KEEPSAKE_RELAY_SEND_RECORD));
  const note = join(places.records, `offset-${settings.PASS_NFT_COLLECTION.toLowerCase()}.json`);
  const files = () => readdirSync(places.records).sort();
  const ofTheSetup = readFileSync(file, 'utf8');
  assert.equal(ofTheSetup, '{"version":1,"friendbot":false,"sent":[]}\n');
  assert.match(await last(), /may still send 5 of 5/);
  assert.deepEqual(files(), [basename(file), 'sends.json'], 'the decision makes nothing: a start that its preflight then stops was none');

  noteOffset(settings, 0, places.records);
  assert.deepEqual(files(), [basename(file), basename(note), 'sends.json']);
  assert.equal(readFileSync(file, 'utf8'), ofTheSetup);
  assert.match(await last(), /may still send 5 of 5/);

  count(places, settings.PASS_NFT_COLLECTION, 1);
  const ofTheRelay = readFileSync(file, 'utf8');
  noteOffset(settings, 0, places.records);
  assert.match(await last(), /may still send 4 of 5/);
  // The way of the line for another copy: the note is renamed, and the next start leaves a new one, but no new count.
  renameSync(note, `${note}.old`);
  noteOffset(settings, 0, places.records);
  assert.match(await last(), /may still send 4 of 5/);
  assert.equal(readFileSync(file, 'utf8'), ofTheRelay);
  for (const path of [note, file]) renameSync(path, `${path}.older`);
  noteOffset(settings, 0, places.records);
  assert.deepEqual([existsSync(note), existsSync(file)], [true, false], 'also where none is');
});

test('a finished setup has two records, what it sent and the collection\'s count: when either is missing the start stops, with one fixed sentence, before the key is looked for, and nothing is made in its place', async () => {
  const { places, load } = checkout();
  const { settings } = await start(load);
  noteOffset(settings, 0, places.records);
  const file = count(places, settings.PASS_NFT_COLLECTION, 1);
  const note = join(places.records, `offset-${settings.PASS_NFT_COLLECTION.toLowerCase()}.json`);
  const withoutKey = async () => ({ ...(await load()), issuerSettings: never });
  const message = "The count of what was sent on this checkout's keepsake collection on Stellar Testnet is missing from .rig/keepsake-testnet, so the limit on its keepsakes cannot be kept. If you moved that folder, put it back as it was. Otherwise make a new collection: rename .rig/keepsake-testnet-keys, and .rig/keepsake-testnet if it is there, then run npm run keepsake:testnet -- setup. Start without --events to run the rest. Nothing was started.";
  const refused = (why) => assert.rejects(start(withoutKey), { message }, why);
  const away = `${places.records}.old`;

  renameSync(places.records, away);
  await refused('the whole folder is gone');
  assert.equal(existsSync(places.records), false);
  mkdirSync(places.records, { mode: 0o700 });
  await refused('an empty folder is in its place');
  count(places, settings.PASS_NFT_COLLECTION, 0);
  await refused('an empty count, and no record of what the setup sent');
  const { sent, ...rest } = JSON.parse(readFileSync(join(away, basename(places.sendRecord)), 'utf8'));
  for (const [others, why] of [[sent.slice(0, 2), 'less than a finished setup sent'], [sent.map((one) => ({ ...one, bidStroops: BID })), 'what another setup sent']]) {
    writeFileSync(places.sendRecord, JSON.stringify({ ...rest, sent: others }), { mode: 0o600 });
    await refused(`the setup's record holds ${why}`);
  }
  assert.deepEqual(readdirSync(places.records).sort(), [basename(file), 'sends.json']);

  // The way that the sentence names, taken: the count goes on where it was.
  renameSync(places.records, `${places.records}.other`);
  renameSync(away, places.records);
  assert.match((await start(load)).lines.at(-1), /may still send 4 of 5/);

  renameSync(file, `${file}.old`);
  await refused('the count alone is gone, and the note of the first start is there');
  // As it would look before a first start, if the setup did not make the count: the whole allowance would be there again.
  renameSync(note, `${note}.old`);
  await refused('the count and the note are gone, and the setup\'s record is whole');
  assert.deepEqual([existsSync(file), existsSync(note)], [false, false]);
});

test('a folder of the counts that is open to others, or a count or a note out of form, leaves the keepsake off and is not touched', async () => {
  const line = "Save as NFT is not offered in this start: the records of this checkout's keepsakes cannot be read. Look at .rig/keepsake-testnet in this checkout. The event pages are on.";
  const open = checkout({ issuerSettings: never });
  chmodSync(open.places.records, 0o755);
  assert.deepEqual(await start(open.load), { on: false, settings: EVENT_PAGES, key: null, lines: [line] });
  assert.equal(statSync(open.places.records).mode & 0o7777, 0o755);

  const broken = checkout({ issuerSettings: never });
  const file = count(broken.places, readSetup(broken.places.state).collection, 1);
  writeFileSync(file, MADE_UP);
  assert.deepEqual(await start(broken.load), { on: false, settings: EVENT_PAGES, key: null, lines: [line] });
  assert.equal(readFileSync(file, 'utf8'), MADE_UP);
  // A link that leads nowhere is a count that cannot be read, and none that is missing.
  renameSync(file, `${file}.old`);
  symlinkSync('nowhere', file);
  assert.deepEqual(await start(broken.load), { on: false, settings: EVENT_PAGES, key: null, lines: [line] });

  // A count that does not say what a keepsake could cost leaves the rest of the budget unknown.
  const unpriced = checkout({ issuerSettings: never });
  const sent = [{ sha256: 'ab'.repeat(32), first: '2026-12-28T00:00:00.000Z', times: 1 }];
  const old = count(unpriced.places, readSetup(unpriced.places.state).collection, 0);
  for (const bidStroops of [undefined, null, '1', -1, 0.5]) {
    writeFileSync(old, JSON.stringify({ version: 1, friendbot: false, sent: sent.map((one) => ({ ...one, bidStroops })) }));
    assert.deepEqual(await start(unpriced.load), { on: false, settings: EVENT_PAGES, key: null, lines: [line] }, String(bidStroops));
  }

  const noted = checkout({ issuerSettings: never });
  const note = count(noted.places, readSetup(noted.places.state).collection, 1).replace('/mints-', '/offset-');
  for (const text of [MADE_UP, 'null', '{}', '{"offset":"0"}', '{"offset":-1}', '{"offset":0.5}']) {
    writeFileSync(note, text, { mode: 0o600 });
    assert.deepEqual(await start(noted.load), { on: false, settings: EVENT_PAGES, key: null, lines: [line] }, text);
  }
});

test('an option or a proxy that does not go with --events and an ask out of form stop the start before anything is read', async () => {
  await assert.rejects(start(never, { env: { https_proxy: MADE_UP } }), /^Error: This shell sets HTTPS_PROXY, .+ Nothing was started\.$/);
  await assert.rejects(start(never, { origin: 'http://192.168.1.20:25173' }), /^Error: --events does not work with RIG_PUBLIC_ORIGIN: .+ Nothing was started\.$/);
  await assert.rejects(start(never, { realWallet: true }), /^Error: --events does not work with --real-wallet: .+ Nothing was started\.$/);
  await assert.rejects(start(never, { realMail: true }), /^Error: --events does not work with --real-mail: .+ Nothing was started\.$/);
  await assert.rejects(start(never, { env: { KEEPSAKE_MOST_MINTS: '21' } }), /^Error: KEEPSAKE_MOST_MINTS has to be .+ Nothing was started\.$/);
});

// ---------------------------------------------------------------- the two keys, and what each process is given

test('a finished setup whose issuer\'s key cannot be read stops the start, with one fixed sentence', async () => {
  const sentence = "The key that signs the keepsakes of this checkout's collection on Stellar Testnet cannot be read. Start without --events to run the rest.";
  // The pilot's own reader, and there is no key file. Then a reader whose error holds what it read.
  const { places, load } = checkout({ issuerSettings });
  rmSync(join(places.state, 'issuer.key'));
  await assert.rejects(start(load), { message: `${sentence} Nothing was started.` });
  const telling = checkout({ issuerSettings: () => { throw new Error(MADE_UP); } });
  await assert.rejects(start(telling.load), { message: `${sentence} Nothing was started.` });

  // The same question in the API's own window inside tmux, where the other processes are already on their way.
  const on = checkout();
  const { settings } = await start(on.load);
  assert.equal((await readIssuerKey(settings, on.load)).PASS_NFT_ISSUER_SECRET, MADE_UP);
  const unreadable = async () => ({ ...(await on.load()), issuerSettings: () => { throw new Error(MADE_UP); } });
  await assert.rejects(readIssuerKey(settings, unreadable), { message: sentence });
  const another = checkout();
  await assert.rejects(readIssuerKey(settings, another.load), { message: sentence }, 'a readable key of another collection is not given');
  await assert.rejects(readIssuerKey(settings, async () => { throw new Error(MADE_UP); }), { message: sentence });
});

test('without the keepsake, or with the stand-in ledger, no key is looked for', async () => {
  for (const settings of [{}, EVENT_PAGES, { PASS_NFT: '0', PASS_NFT_LEDGER: 'testnet' }, { PASS_NFT: '1', PASS_NFT_LEDGER: 'simulated' }]) {
    assert.equal(await readIssuerKey(settings, never), null, JSON.stringify(settings));
  }
});

test('while Node prints what started programs are given, no key is read or made, and only what has the keepsake is refused', async () => {
  const { settings } = await start(checkout().load);
  // A reader that is asked for the issuer's key fails, and the refusal would be another one.
  const finished = checkout({ issuerSettings: never });
  const none = checkout();
  rmSync(none.places.state, { recursive: true });
  for (const NODE_DEBUG of ['child_process', 'http,CHILD_PROCESS', 'child*', '*']) {
    const env = { NODE_DEBUG };
    const refusal = { code: 'keys_debug_output', message: childDebugProblem(env, false).sentence };
    await assert.rejects(start(finished.load, { env }), refusal, NODE_DEBUG);
    await assert.rejects(readIssuerKey(settings, never, env), refusal, NODE_DEBUG);
    assert.deepEqual((await start(none.load, { env })).lines, [notOffered('this checkout has no keepsake collection on Stellar Testnet yet')]);
    for (const without of [{}, EVENT_PAGES, { PASS_NFT: '1', PASS_NFT_LEDGER: 'simulated' }]) {
      assert.equal(await readIssuerKey(without, never, env), null);
    }
  }
  assert.equal((await start(checkout().load, { env: { NODE_DEBUG: 'http,net' } })).on, true, 'other debugging output holds no environment');
});

/**
 * The whole environment of every process of a Testnet copy that is started with these settings, by the process's name:
 * the launching shell's, the settings file's with the two keys that loadRigEnv adds to it, and what is a row's alone. It
 * is put together as the launcher does it (childManager and spawnChildren). `before` is what the settings file held.
 */
function environments({ settings, key }, { shell = {}, before = {} } = {}) {
  const path = join(folder, `settings-${(made += 1)}.env`);
  writeFileSync(path, serializeEnv('testnet', { RIG_MODE: 'testnet', ...before }), { mode: 0o600 });
  syncEnvFile('testnet', 617, { testnetEvents: settings }, path);
  const file = parseEnvFile(path);
  const env = { ...file, DISTRIBUTION_SECRET: 'the-hosts-funds', WEB_AUTH_SERVER_SECRET: 'the-sign-in-key' };
  const everybody = { ...rigChildEnv(shell, env), RIG_PORT_OFFSET: '617' };
  const rows = withIssuerKey(processTable('testnet', keepsakePorts(617, keepsakeOn('testnet', env))), key);
  return { file, text: readFileSync(path, 'utf8'), of: Object.fromEntries(rows.map((row) => [row.name, envOf(row, everybody)])) };
}

test('the relay\'s process gets what is on its list and nothing else of the whole environment: no key, no password and no address of the copy, whatever the shell and the settings file hold', async () => {
  const { root, load } = checkout();
  const decided = await start(load, { offset: 617 });
  const shell = { PATH: '/usr/bin', HOME: '/home/somebody', LANG: 'C.UTF-8', NODE_OPTIONS: '--require ./other.mjs', NODE_EXTRA_CA_CERTS: '/tmp/other.pem', SOMEBODYS_PASSWORD: MADE_UP, USER: 'somebody' };
  const { file, of } = environments(decided, { shell });
  const own = ['KEEPSAKE_RELAY_COLLECTION', 'KEEPSAKE_RELAY_ISSUER', 'KEEPSAKE_RELAY_MINTS_STROOPS', 'KEEPSAKE_RELAY_MOST_SENDS', 'KEEPSAKE_RELAY_PORT', 'KEEPSAKE_RELAY_SEND_RECORD'];
  // By name first, so that a failure prints no value.
  assert.deepEqual(Object.keys(of['nft-relay']).sort(), ['HOME', ...own, 'LANG', 'PATH']);
  assert.deepEqual(of['nft-relay'], { PATH: '/usr/bin', HOME: '/home/somebody', LANG: 'C.UTF-8', ...Object.fromEntries(own.map((name) => [name, decided.settings[name]])) });
  // With that alone the relay's program has all it asks for.
  assert.equal(relayProgramSettings(of['nft-relay'], root).port, Number(decided.settings.KEEPSAKE_RELAY_PORT));
  // The other processes are started as they always were.
  const missing = Object.entries(of).filter(([name, env]) => name !== 'nft-relay' && ![...Object.keys(file), ...Object.keys(shell), 'DISTRIBUTION_SECRET', 'RIG_PORT_OFFSET'].every((one) => one in env));
  assert.deepEqual([Object.keys(of), missing.map(([name]) => name)], [['mail', 'nft-relay', 'api', 'worker', 'sched', 'web'], []]);
});

test('the relay\'s window inside tmux holds only what is on the relay\'s list, of its own environment and of the settings file', async () => {
  const { load } = checkout();
  const decided = await start(load, { offset: 617 });
  const path = join(folder, 'the-settings-that-the-window-reads.env');
  writeFileSync(path, environments(decided, { before: { SOMEBODYS_PASSWORD: MADE_UP } }).text, { mode: 0o600 });
  assert.ok(Object.keys(parseEnvFile(path)).includes('JWT_SECRET'), 'the file holds the copy\'s keys');
  // What the tmux server had when it was started, which can be the whole environment of somebody's shell.
  const held = { PATH: '/usr/bin', SOMEBODYS_PASSWORD: MADE_UP, HOME: '/home/somebody', NODE_OPTIONS: '--no-warnings', JWT_SECRET: MADE_UP };
  const row = relayRow(relayPort(617));
  const settings = onlyListed(row, path, held);
  assert.deepEqual(Object.keys(held), ['PATH', 'HOME']);
  const own = Object.keys(decided.settings).filter((name) => name.startsWith('KEEPSAKE_RELAY_'));
  assert.equal(own.length, 6);
  // By name first, so that a failure prints no value.
  assert.deepEqual(Object.keys(settings).sort(), [...own].sort());
  assert.deepEqual(settings, Object.fromEntries(own.map((name) => [name, decided.settings[name]])));
  // The settings of a start without the keepsake have none of them.
  writeFileSync(path, serializeEnv('testnet', { RIG_MODE: 'testnet', SOMEBODYS_PASSWORD: MADE_UP }), { mode: 0o600 });
  assert.deepEqual(onlyListed(row, path, {}), {});
});

test('the key of the wallet challenge is made anew at each start and only the API\'s process gets it, like the issuer\'s: it is not in the settings file, not even one of an earlier version, and in no other process\'s environment', async () => {
  const { load } = checkout();
  const [decided, next] = [await start(load, { offset: 617 }), await start(load, { offset: 617 })];
  const { PASS_NFT_CHALLENGE_SECRET: challenge } = decided.key;
  assert.equal(StrKey.isValidEd25519SecretSeed(challenge), true, 'the server takes it for a key (config.ts)');
  assert.equal(next.key.PASS_NFT_CHALLENGE_SECRET !== challenge, true, 'the next start has another one');
  assert.equal((await readIssuerKey(decided.settings, load)).PASS_NFT_CHALLENGE_SECRET !== challenge, true, 'and so has the API\'s own window inside tmux');

  const earlier = Keypair.random().secret();
  const { file, text, of } = environments(decided, { before: { PASS_NFT_CHALLENGE_SECRET: earlier } });
  assert.deepEqual(Object.keys(file).filter((name) => /^PASS_NFT.*(SECRET|TOKEN)/.test(name)), []);
  assert.deepEqual([challenge, earlier, MADE_UP].map((value) => text.includes(value)), [false, false, false], 'the settings file holds neither key under any name');
  const holders = (value) => Object.entries(of).filter(([, env]) => Object.values(env).includes(value)).map(([name]) => name);
  assert.deepEqual([holders(challenge), holders(MADE_UP), holders(earlier)], [['api'], ['api'], []]);
  assert.deepEqual(Object.entries(of).filter(([, env]) => 'PASS_NFT_CHALLENGE_SECRET' in env || 'PASS_NFT_ISSUER_SECRET' in env).map(([name]) => name), ['api']);
});

test('only the API process is given the keys', () => {
  const key = { PASS_NFT_ISSUER_SECRET: MADE_UP, PASS_NFT_CHALLENGE_SECRET: 'another-made-up-word' };
  const rows = [{ name: 'mail', extraEnv: { MAIL: 'its own' } }, relayRow(24090), { name: 'api', port: 24000 }, { name: 'worker' }, { name: 'sched' }, { name: 'web' }];
  const out = withIssuerKey(rows, key);
  assert.deepEqual(out.find(({ name }) => name === 'api'), { name: 'api', port: 24000, extraEnv: key });
  assert.deepEqual(out.filter(({ name }) => name !== 'api'), rows.filter(({ name }) => name !== 'api'));
  assert.equal('extraEnv' in rows[2], false, 'the table itself is not changed');
  assert.deepEqual(withIssuerKey([{ name: 'api', extraEnv: { OTHER: '1' } }], key)[0].extraEnv, { OTHER: '1', ...key });
  assert.equal(withIssuerKey(rows, null), rows);
});
