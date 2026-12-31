// Tests of chain.mjs. No network and no blockchain: a fake RPC and a fake Friendbot answer on 127.0.0.1, on a port the
// system chooses. The tool, the Stellar SDK, the server's ledger driver and HTTP are the real ones, so what is tested
// is the path a real run takes. What the fake answers is modelled on the SDK's types: a pass here says nothing about
// how a real network behaves.
//
//   node --import tsx --test scripts/pass-nft/chain/chain.test.mjs
//
// Every key is made in memory or in a temporary folder that the test removes.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  Account,
  Address,
  Keypair,
  Operation,
  SorobanDataBuilder,
  StrKey,
  Transaction,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { writeFinishedSetup } from '../finished-setup.mjs';
import { readSetup } from '../testnet-settings.mjs';
import { KEYS_FOLDER, MAX_BUDGET_STROOPS, MAX_FEE_STROOPS, MAX_TRANSACTIONS, TIMING, holdMostSetupStroops, main, recordedSetup } from './chain.mjs';
import { FakeNetwork, Wanted, authorization, furtherSigner, hashOfReturned, programKeyOf, sha256, text } from './fake-network.mjs';
import { Reader, SETUP_PROTOCOL, checkAccess, inspect, openClient, readRecord } from './keyless.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const CHAIN = fileURLToPath(new URL('./chain.mjs', import.meta.url));
const KEYLESS = fileURLToPath(new URL('./keyless.mjs', import.meta.url));
const PASSPHRASE = { local: 'Standalone Network ; February 2017', testnet: 'Test SDF Network ; September 2015' };
const PUBLIC = 'Public Global Stellar Network ; September 2015';
const BASE_URI = 'https://novapass.invalid/after-hours/';
const DETAILS = ['--base-uri', BASE_URI, '--name', 'After Hours', '--symbol', 'AFTR'];
/** 3 XLM for the issuer: more than the two steps after `fund` cost on this fake. */
const BUDGET = ['--budget-stroops', '30000000'];
const READS = ['getHealth', 'getNetwork', 'getLatestLedger', 'getLedgerEntries', 'getTransaction', 'simulateTransaction'];

/** A made-up program, and a record that names it. The real file is not in the repository. */
const WASM = Buffer.concat([Buffer.from('\0asm', 'latin1'), Buffer.alloc(300, 7)]);
const RECORD = { bytes: WASM.length, sha256: sha256(WASM).toString('hex') };

// The fake network itself is in fake-network.mjs, which the setup's rehearsal uses too.

// ---------------------------------------------------------------- running the tool

/** A fake network, a temporary folder and the tool, for one test. `upTo` runs the commands before the tested one. */
async function setUp(t, { network = 'local', upTo, keys = [] } = {}) {
  const fake = new FakeNetwork(PASSPHRASE[network]);
  await fake.start();
  const folder = mkdtempSync(join(tmpdir(), 'ng-pass-chain-'));
  t.after(async () => {
    await fake.stop();
    rmSync(folder, { recursive: true, force: true });
    assert.deepEqual(fake.errors, [], 'the fake network itself made no mistake');
  });

  const stateFolder = join(folder, 'state');
  const wasm = join(folder, 'program.wasm');
  writeFileSync(wasm, WASM);
  const rig = {
    fake,
    folder,
    stateFolder,
    wasm,
    output: [],
    env: {},
    /** The pauses between two looks for the bank account, in milliseconds. None of them is really waited. */
    waits: [],
    timing: { pollMs: 1, patienceMs: 20_000, readMs: 20, wait: async (ms) => void rig.waits.push(ms) },
    rpc: ['--rpc-url', fake.url],
    program: ['--wasm', wasm],
    state: () => JSON.parse(readFileSync(join(stateFolder, 'state.json'), 'utf8')),
    async run(command, ...rest) {
      const lines = [];
      const print = (line) => lines.push(String(line));
      const { env, timing } = rig;
      const code = await main([command, '--state', stateFolder, ...rest], { env, timing, print, record: RECORD });
      rig.output.push(...lines);
      return { code, text: lines.join('\n') };
    },
    keys: (...more) => rig.run('keys', '--network', network, '--passphrase', PASSPHRASE[network], ...DETAILS, ...more),
    fund: (...more) => rig.run('fund', ...rig.rpc, ...BUDGET, ...more),
    upload: (...more) => rig.run('upload', ...rig.program, ...rig.rpc, ...more),
    deploy: (...more) => rig.run('deploy', ...rig.rpc, ...more),
    preflight: (...more) => rig.run('preflight', ...rig.program, ...rig.rpc, ...more),
    reconcile: () => rig.run('status', '--reconcile', ...rig.rpc),
  };
  if (upTo) {
    succeeded(await rig.keys(...keys));
    for (const step of ['fund', 'upload', 'deploy'].slice(0, ['keys', 'fund', 'upload', 'deploy'].indexOf(upTo))) {
      succeeded(await rig[step]());
    }
  }
  return rig;
}

const succeeded = ({ code, text: said }) => assert.equal(code, 0, said);

function refused({ code, text: said }, reason) {
  assert.match(said, new RegExp(`^REFUSED \\(${reason}\\)`, 'm'));
  assert.equal(code, 2);
}

function stopped({ code, text: said }, reason) {
  assert.match(said, new RegExp(`^STOP \\(${reason}\\)`, 'm'));
  assert.equal(code, 1);
}

function unknown({ code, text: said }) {
  assert.match(said, /^OUTCOME UNKNOWN, reconcile before anything else/m);
  assert.equal(code, 3);
}

const nothingSubmitted = ({ fake, state }, before = 0) => {
  assert.equal(fake.sent.length, before);
  assert.equal(state().actions.filter(({ step }) => step !== 'fund').length, before);
};

/** After the send, the ledger's clock runs past the transaction's latest valid time. */
const jumpPastValidity = (fake) => {
  fake.beforeSend = () => {
    fake.secondsPerLedger = 200;
  };
};

// ---------------------------------------------------------------- keys and the state directory

test('keys: a private folder, private files, public keys on the screen only, and no overwriting', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  assert.equal(statSync(rig.stateFolder).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(rig.stateFolder).sort(), ['issuer.key', 'recipient.key', 'state.json']);
  const { settings, recipient, maxTransactions } = rig.state();
  for (const [file, publicKey] of [['issuer.key', settings.issuer], ['recipient.key', recipient]]) {
    assert.equal(statSync(join(rig.stateFolder, file)).mode & 0o777, 0o600);
    const key = readFileSync(join(rig.stateFolder, file), 'utf8').trim();
    assert.equal(Keypair.fromSecret(key).publicKey(), publicKey);
    assert.ok(rig.output.join('\n').includes(publicKey));
    assert.ok(!rig.output.join('\n').includes(key));
  }
  assert.equal(statSync(join(rig.stateFolder, 'state.json')).mode & 0o777, 0o600);
  assert.equal(maxTransactions, MAX_TRANSACTIONS);

  refused(await rig.keys(), 'state_exists');
  assert.equal(rig.state().settings.issuer, settings.issuer);
  assert.deepEqual(rig.fake.calls, []);
});

test('keys: refuses other networks, bad collection details and a higher limit, and creates nothing', async (t) => {
  const rig = await setUp(t);
  const keys = (network, passphrase, details = DETAILS, ...more) =>
    rig.run('keys', '--network', network, '--passphrase', passphrase, ...details, ...more);
  const cases = [
    [await keys('local', PUBLIC), 'public_network'],
    [await keys('testnet', PUBLIC), 'public_network'],
    [await keys('public', PUBLIC), 'public_network'],
    [await keys('local', 'Some Other Network ; 2026'), 'passphrase'],
    [await keys('local', PASSPHRASE.testnet), 'passphrase'],
    [await keys('testnet', PASSPHRASE.local), 'passphrase'],
    [await keys('futurenet', 'Test SDF Future Network ; October 2022'), 'network'],
    [await keys('local', PASSPHRASE.local, ['--base-uri', 'http://novapass.invalid/a/', '--name', 'A', '--symbol', 'A']), 'base_uri'],
    [await keys('local', PASSPHRASE.local, ['--base-uri', BASE_URI, '--name', 'A'.repeat(41), '--symbol', 'A']), 'details'],
    [await keys('local', PASSPHRASE.local, DETAILS, '--max-transactions', String(MAX_TRANSACTIONS + 1)), 'usage'],
  ];
  for (const [result, reason] of cases) refused(result, reason);
  assert.equal(existsSync(rig.stateFolder), false);
});

test('keys: the limit is three submissions, one for each step, and a higher one is refused and creates nothing', async (t) => {
  const rig = await setUp(t);
  for (const higher of ['4', '6']) {
    refused(await rig.keys('--max-transactions', higher), 'usage');
    assert.equal(existsSync(rig.stateFolder), false);
  }
  succeeded(await rig.keys());
  assert.equal(rig.state().maxTransactions, 3);
  assert.deepEqual(rig.fake.calls, []);

  const asked = await setUp(t, { upTo: 'keys', keys: ['--max-transactions', '3'] });
  assert.equal(asked.state().maxTransactions, 3);
});

test('the state directory is refused inside the repository, directly or through a link', async (t) => {
  const { folder } = await setUp(t);
  symlinkSync(ROOT, join(folder, 'link'));
  for (const path of [ROOT, join(ROOT, 'chain-state-test'), join(ROOT, 'scripts', 'chain-state-test'), join(folder, 'link', 'chain-state-test')]) {
    for (const command of ['keys', 'status']) {
      const lines = [];
      const options = command === 'keys' ? ['--network', 'local', '--passphrase', PASSPHRASE.local, ...DETAILS] : [];
      const code = await main([command, '--state', path, ...options], { env: {}, record: RECORD, print: (line) => lines.push(line) });
      refused({ code, text: lines.join('\n') }, 'state_inside_repository');
    }
  }
  assert.equal(existsSync(join(ROOT, 'chain-state-test')), false);
  assert.equal(existsSync(join(ROOT, 'scripts', 'chain-state-test')), false);
});

// The one place inside the repository (KEYS_FOLDER). Each of these tests has a made-up repository in a temporary folder,
// which `main` is given in the place of this one. Git is not asked there: `ignored` and `tracked` say what it answers.
// One test, the last of them, asks git itself, in a repository that it makes for that.

/** A made-up repository, the place in it, and the tool. `asked` holds every question to git. */
function inARepository(t, { withGit = true } = {}) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'ng-pass-chain-place-')));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const repository = join(folder, 'repository');
  mkdirSync(repository);
  if (withGit) mkdirSync(join(repository, '.git'));
  const here = {
    folder,
    repository,
    place: join(repository, KEYS_FOLDER, 'chain'),
    asked: [],
    ignored: (files) => ({ code: 0, text: files.map((file) => `${file}\n`).join('') }),
    tracked: () => ({ code: 0, text: '' }),
    git(at, [command, ...words]) {
      here.asked.push([at, command]);
      const named = words.slice(words.indexOf('--') + 1);
      return command === 'check-ignore' ? here.ignored(named) : here.tracked(named);
    },
    async run(command, state, ...rest) {
      const lines = [];
      const print = (line) => lines.push(String(line));
      const code = await main([command, '--state', state, ...rest], { env: {}, record: RECORD, print, repository, git: here.git });
      return { code, text: lines.join('\n') };
    },
    keys: (state = here.place) => here.run('keys', state, '--network', 'local', '--passphrase', PASSPHRASE.local, ...DETAILS),
  };
  return here;
}

const modeOf = (path) => statSync(path).mode & 0o777;

/** The refusal has its own code and its one fixed sentence, and the repository holds what it held before: `.git` alone. */
function refusedWithNothingMade(here, result, reason, sentence) {
  refused(result, reason);
  assert.equal(result.text, `REFUSED (${reason}): ${sentence} This command signed and sent nothing.`);
  assert.deepEqual(readdirSync(here.repository), ['.git']);
}

test('the one place inside the repository: keys are made there once git ignores it and tracks nothing in it, in closed folders and files', async (t) => {
  const here = inARepository(t);
  const { repository, place, asked } = here;
  const made = await here.keys();
  succeeded(made);
  assert.ok(made.text.startsWith(`Created ${place}, readable by you only. No network was contacted.`));
  assert.deepEqual(asked, [[repository, 'check-ignore'], [repository, 'ls-files']]);
  assert.deepEqual(readdirSync(place).sort(), ['issuer.key', 'recipient.key', 'state.json']);
  for (const path of [join(repository, '.rig'), join(repository, KEYS_FOLDER), place]) assert.equal(modeOf(path), 0o700, path);
  for (const name of readdirSync(place)) assert.equal(modeOf(join(place, name)), 0o600, name);

  // Every other command finds it there, by its real path too, and asks git both questions again before it opens anything.
  succeeded(await here.run('status', place));
  symlinkSync(repository, join(here.folder, 'link'));
  succeeded(await here.run('status', join(here.folder, 'link', KEYS_FOLDER, 'chain')));
  assert.deepEqual(asked, [1, 2, 3].flatMap(() => [[repository, 'check-ignore'], [repository, 'ls-files']]));
  refused(await here.keys(), 'state_exists');
});

test('keys that lie in that place are not used again when git no longer says that no commit can take them along', async (t) => {
  const here = inARepository(t);
  succeeded(await here.keys());
  const { ignored, tracked } = here;
  for (const [change, reason] of [
    [{ ignored: () => ({ code: 1, text: '' }) }, 'state_place_not_ignored'],
    [{ tracked: () => ({ code: 0, text: `${KEYS_FOLDER}/chain/issuer.key\n` }) }, 'state_place_tracked'],
    [{ ignored: () => ({ code: null, text: '' }) }, 'state_place_git_silent'],
  ]) {
    Object.assign(here, change);
    refused(await here.run('status', here.place), reason);
    refused(await here.run('fund', here.place, '--rpc-url', 'http://127.0.0.1:9', ...BUDGET), reason);
    assert.throws(() => recordedSetup(here.place, { repository: here.repository, git: here.git }), { code: reason });
    Object.assign(here, { ignored, tracked });
  }
  succeeded(await here.run('status', here.place));
});

test('.rig has to be this user\'s own folder and closed to others\' writing, before keys are made in it and before they are used', async (t) => {
  for (const open of [0o770, 0o722, 0o775]) {
    const here = inARepository(t);
    const parent = join(here.repository, '.rig');
    mkdirSync(parent);
    chmodSync(parent, open);
    refused(await here.keys(), 'state_place_shared');
    assert.deepEqual([readdirSync(parent), here.asked], [[], []]);
    chmodSync(parent, 0o755); // that others can see its names does no harm: the two folders in it are closed
    succeeded(await here.keys());
    chmodSync(parent, open);
    refused(await here.run('status', here.place), 'state_place_shared');
  }
});

test('every other place inside the repository is refused as before: above that one, beside it and in it', async (t) => {
  const here = inARepository(t);
  for (const path of [
    '', '.rig', '.rig/chain', '.rig/keepsake-testnet', '.rig/keepsake-testnet/chain', KEYS_FOLDER, `${KEYS_FOLDER}/other`, `${KEYS_FOLDER}/chain.old`,
    `${KEYS_FOLDER}/chain/deeper`, `${KEYS_FOLDER}.old/chain`, 'keepsake-testnet-keys/chain', `scripts/${KEYS_FOLDER}/chain`, '.git/chain',
  ]) {
    const state = join(here.repository, path);
    for (const result of [await here.keys(state), await here.run('status', state)]) {
      refusedWithNothingMade(here, result, 'state_inside_repository', 'The state directory holds keys. It has to be outside the repository.');
    }
  }
  assert.deepEqual(here.asked, []);
});

test('a link in that place, at any of its three parts and wherever it leads, is refused by name and not followed', async (t) => {
  const parts = [...KEYS_FOLDER.split('/'), 'chain'];
  for (let depth = 1; depth <= parts.length; depth += 1) {
    for (const leadsTo of ['outside', 'repository/elsewhere', 'nowhere']) {
      const here = inARepository(t);
      const target = join(here.folder, leadsTo);
      if (leadsTo !== 'nowhere') mkdirSync(target, { mode: 0o700 });
      const link = join(here.repository, ...parts.slice(0, depth));
      mkdirSync(dirname(link), { recursive: true, mode: 0o700 });
      symlinkSync(target, link);
      for (const result of [await here.keys(), await here.run('status', here.place)]) {
        refused(result, 'state_place_linked');
        assert.ok(!result.text.includes(here.folder), 'no path of this computer is named');
      }
      assert.deepEqual(existsSync(target) ? readdirSync(target) : [], [], `${parts[depth - 1]} leads to ${leadsTo}`);
      assert.deepEqual(here.asked, []);
    }
  }
});

test('that place is refused when git does not ignore every file the tool writes there, and nothing is made', async (t) => {
  const here = inARepository(t);
  for (const ignored of [
    () => ({ code: 1, text: '' }),
    (files) => ({ code: 0, text: files.slice(1).join('\n') }), // all but the first
    (files) => ({ code: 0, text: files.map((file) => `${file}.old`).join('\n') }),
  ]) {
    here.ignored = ignored;
    refusedWithNothingMade(
      here, await here.keys(), 'state_place_not_ignored',
      'Git does not ignore .rig/keepsake-testnet-keys, so a commit could take the keys along. Nothing was made.'
    );
  }
});

test('that place is refused when git tracks a file under it, and nothing is made', async (t) => {
  const here = inARepository(t);
  here.tracked = () => ({ code: 0, text: `${KEYS_FOLDER}/a-made-up-name\n` });
  refusedWithNothingMade(
    here, await here.keys(), 'state_place_tracked',
    'Git tracks a file under .rig/keepsake-testnet-keys, so a commit could take the keys along. Nothing was made.'
  );
  // A repository of its own on the way there would answer for itself, and the checkout's knows nothing of it.
  const nested = inARepository(t);
  mkdirSync(join(nested.repository, '.rig', '.git'), { recursive: true, mode: 0o700 });
  refused(await nested.keys(), 'state_place_tracked');
  assert.deepEqual(readdirSync(join(nested.repository, '.rig')), ['.git']);
});

test('that place is refused when git gives no answer to either question, and nothing is made', async (t) => {
  const answers = inARepository(t);
  for (const code of [null, 128]) {
    const silent = () => ({ code, text: '' });
    for (const [ignored, tracked] of [[silent, answers.tracked], [answers.ignored, silent]]) {
      const here = inARepository(t);
      Object.assign(here, { ignored, tracked });
      refusedWithNothingMade(
        here, await here.keys(), 'state_place_git_silent',
        'Git did not say whether it ignores .rig/keepsake-testnet-keys and tracks nothing there, so no key is made or used there. Nothing was made. ' +
          'Use a clone made with git, or run `git init` in a copy that was downloaded as an archive; `git status` there shows what else keeps git from answering.'
      );
    }
  }
});

test('a copy without a .git of its own is asked about all the same: a yes from the repository around it counts, and no answer makes no key', async (t) => {
  const around = inARepository(t, { withGit: false });
  succeeded(await around.keys());
  assert.deepEqual(around.asked, [[around.repository, 'check-ignore'], [around.repository, 'ls-files']]);

  // The first one is a copy that no repository holds, or a computer without git. The others lie in one that would take the keys along.
  for (const [change, reason] of [
    [{ ignored: () => ({ code: 128, text: '' }), tracked: () => ({ code: 128, text: '' }) }, 'state_place_git_silent'],
    [{ ignored: () => ({ code: null, text: '' }), tracked: () => ({ code: null, text: '' }) }, 'state_place_git_silent'],
    [{ ignored: () => ({ code: 1, text: '' }) }, 'state_place_not_ignored'],
    [{ tracked: () => ({ code: 0, text: `${KEYS_FOLDER}/chain/issuer.key\n` }) }, 'state_place_tracked'],
  ]) {
    const here = inARepository(t, { withGit: false });
    Object.assign(here, change);
    refused(await here.keys(), reason);
    assert.deepEqual(readdirSync(here.repository), []);
  }
});

test('in that place too, a folder or a file that others can open is refused', async (t) => {
  const early = inARepository(t);
  const folder = join(early.repository, KEYS_FOLDER);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  chmodSync(folder, 0o755);
  refused(await early.keys(), 'state_not_private');
  assert.deepEqual([readdirSync(folder), early.asked], [[], []]);

  const here = inARepository(t);
  succeeded(await here.keys());
  for (const [path, open, closed] of [
    [join(here.repository, KEYS_FOLDER), 0o750, 0o700],
    [here.place, 0o711, 0o700],
    [join(here.place, 'state.json'), 0o640, 0o600],
  ]) {
    chmodSync(path, open);
    refused(await here.run('status', here.place), 'state_not_private');
    chmodSync(path, closed);
    succeeded(await here.run('status', here.place));
  }
});

test('a state directory outside the repository, as the pilot has it, is untouched by all of that: git is never asked, whatever it would say', async (t) => {
  const here = inARepository(t);
  here.ignored = () => ({ code: 1, text: '' });
  here.tracked = () => ({ code: 0, text: 'everything\n' });
  // The second one has the very name of the place inside, and is none: it lies in no repository.
  for (const path of ['private/chain', `${KEYS_FOLDER}/chain`]) {
    const state = join(here.folder, path);
    const early = await here.keys(state);
    refused(early, 'state_folder');
    assert.ok(early.text.includes(`${state} cannot be created (ENOENT). Its parent folder has to exist.`), 'its parent is not made for it');
    mkdirSync(dirname(state), { recursive: true });
    chmodSync(dirname(state), 0o755); // no rule about the parent
    writeFileSync(join(dirname(state), 'notes.txt'), 'made up');
    succeeded(await here.keys(state));
    succeeded(await here.run('status', state));
    assert.deepEqual(readdirSync(state).sort(), ['issuer.key', 'recipient.key', 'state.json']);
  }
  assert.deepEqual(here.asked, []);
  assert.deepEqual(readdirSync(here.repository), ['.git']);
});

const noGit = spawnSync('git', ['--version']).status === 0 ? false : 'git is not on this computer';

test('the two questions as git itself answers them, in a repository made for this test', { skip: noGit }, async (t) => {
  const withRealGit = () => {
    const here = inARepository(t, { withGit: false });
    here.git = undefined; // the tool's own way to ask
    here.does = (...words) => {
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
      const { status, stderr } = spawnSync('git', words, { cwd: here.repository, encoding: 'utf8', env });
      assert.equal(status, 0, stderr);
    };
    here.does('init', '--quiet');
    return here;
  };
  const here = withRealGit();
  refusedWithNothingMade(
    here, await here.keys(), 'state_place_not_ignored',
    'Git does not ignore .rig/keepsake-testnet-keys, so a commit could take the keys along. Nothing was made.'
  );
  writeFileSync(join(here.repository, '.gitignore'), '.rig/\n'); // the line of this repository's own
  // What another program left in the environment does not send the questions to another repository.
  const before = process.env.GIT_DIR;
  process.env.GIT_DIR = join(here.folder, 'nowhere');
  t.after(() => {
    if (before === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = before;
  });
  succeeded(await here.keys());

  const tracking = withRealGit();
  writeFileSync(join(tracking.repository, '.gitignore'), '.rig/\n');
  mkdirSync(join(tracking.repository, KEYS_FOLDER), { recursive: true, mode: 0o700 });
  writeFileSync(join(tracking.repository, KEYS_FOLDER, 'notes.txt'), 'made up');
  tracking.does('add', '--force', `${KEYS_FOLDER}/notes.txt`);
  refused(await tracking.keys(), 'state_place_tracked');

  const broken = inARepository(t, { withGit: false });
  broken.git = undefined;
  writeFileSync(join(broken.repository, '.git'), `gitdir: ${join(broken.folder, 'nowhere')}\n`); // as in a worktree whose repository is gone
  refused(await broken.keys(), 'state_place_git_silent');
  assert.deepEqual(readdirSync(broken.repository), ['.git']);

  // A copy without a .git, in a folder that somebody keeps in git: that repository is the one that could take the keys along.
  const nested = inARepository(t, { withGit: false });
  nested.git = undefined;
  // First in no repository at all. (Were the temporary folder itself in one that does not ignore .rig, that would be said.)
  const alone = await nested.keys();
  assert.match(alone.text, /^REFUSED \((?:state_place_git_silent|state_place_not_ignored)\)/);
  // Without GIT_DIR, which this test has set above: with it git would make its repository there, and none around this copy.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')));
  const { status, stderr } = spawnSync('git', ['init', '--quiet', nested.folder], { encoding: 'utf8', env });
  assert.equal(status, 0, stderr);
  refused(await nested.keys(), 'state_place_not_ignored');
  assert.deepEqual(readdirSync(nested.repository), []);
  writeFileSync(join(nested.folder, '.gitignore'), '.rig/\n');
  succeeded(await nested.keys());
});

test('files that others can open, a second run and an edited state are refused', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  const file = (name) => join(rig.stateFolder, name);

  chmodSync(file('issuer.key'), 0o644);
  refused(await rig.upload(), 'state_not_private');
  chmodSync(file('issuer.key'), 0o600);
  chmodSync(file('state.json'), 0o640);
  refused(await rig.run('status'), 'state_not_private');
  chmodSync(file('state.json'), 0o600);

  writeFileSync(file('lock'), '1\n', { mode: 0o600 });
  const locked = await rig.upload();
  refused(locked, 'locked');
  // For the person outside the sandbox: which file, what left it, and when it may be removed. No path of the inside.
  assert.match(locked.text, /The file `lock` is in the state directory: .* an earlier one was ended from outside and left the file behind\./);
  assert.match(locked.text, /It is removed by hand, and only after a person has seen that no process of the setup runs\./);
  assert.ok(!locked.text.includes(rig.stateFolder));
  refused(await rig.reconcile(), 'locked');
  assert.ok(existsSync(file('lock')), 'no command removes it');
  rmSync(file('lock'));

  const state = rig.state();
  state.settings.passphrase = PUBLIC;
  writeFileSync(file('state.json'), JSON.stringify(state));
  const asked = rig.fake.calls.length;
  for (const command of ['fund', 'upload', 'deploy', 'preflight', 'reconcile']) refused(await rig[command](), 'public_network');
  assert.equal(rig.fake.calls.length, asked);
  nothingSubmitted({ ...rig, state: () => state });
});

/** Runs every command that reads a state file and has each of them refuse it. */
async function refusedByEveryCommand(rig, reason) {
  for (const command of ['preflight', 'fund', 'upload', 'deploy', 'reconcile']) refused(await rig[command](), reason);
  refused(await rig.run('verify', '1', ...rig.rpc), reason);
  refused(await rig.run('plan', ...rig.program), reason);
  refused(await rig.run('status'), reason);
}

/** Writes each of these states in turn: every command refuses it, asks nobody anything and leaves the file as it is. */
async function refusedUntouched(rig, states, reason) {
  const { fake } = rig;
  const file = join(rig.stateFolder, 'state.json');
  const before = [fake.calls.length, fake.sent.length, fake.friendbotAsked];
  for (const state of states) {
    const written = JSON.stringify(state);
    writeFileSync(file, written);
    await refusedByEveryCommand(rig, reason);
    assert.equal(readFileSync(file, 'utf8'), written, 'nothing was recorded');
  }
  assert.deepEqual([fake.calls.length, fake.sent.length, fake.friendbotAsked], before);
}

/** Has one command refused by the record alone: nobody is asked anything, and the state file stays as it is. */
async function refusedByTheRecord(rig, command, reason) {
  const { fake } = rig;
  const file = join(rig.stateFolder, 'state.json');
  const seen = () => [fake.calls.length, fake.sent.length, fake.friendbotAsked, readFileSync(file, 'utf8')];
  const before = seen();
  const result = await rig[command]();
  refused(result, reason);
  assert.deepEqual(seen(), before);
  return result;
}

/**
 * No test may ask Testnet's own Friendbot. The fake names the path /friendbot beside its RPC on 127.0.0.1, which is
 * what the tool finds inside the sandbox, and that is the one other address it accepts for Testnet.
 */
async function fundOnTestnet(rig) {
  rig.env = { PASS_NFT_TESTNET_APPROVAL: 'approval-7' };
  succeeded(await rig.fund());
}

/** A state directory whose contract the tool created on Testnet, under an approval that has since been taken away. */
async function deployedOnTestnet(t) {
  const rig = await setUp(t, { network: 'testnet', upTo: 'keys' });
  await fundOnTestnet(rig);
  succeeded(await rig.upload());
  succeeded(await rig.deploy());
  rig.env = {};
  return rig;
}

/** An upload that was sent and will never land, and whose outcome is still unknown. */
async function withOpenUpload(t) {
  const rig = await setUp(t, { upTo: 'fund' });
  rig.timing.patienceMs = 20;
  rig.fake.onSend = 'swallow';
  rig.fake.beforeSend = () => {
    rig.fake.unreadable = true;
  };
  unknown(await rig.upload());
  rig.fake.unreadable = false;
  return rig;
}

/** None of these is a network's name. The two lists turn into one when they are used as a property key. */
const NOT_A_NETWORK = [
  ['testnet'],
  ['local'],
  { testnet: true },
  7,
  null,
  'Testnet',
  ' testnet',
  'testnet ',
  '__proto__',
  'constructor',
];

test('a saved setting that is not plain text, or another network name, refuses the whole state file for every command', async (t) => {
  const rig = await deployedOnTestnet(t); // so that `verify` has a contract to ask about
  const good = rig.state();
  const refusedByAll = (state, reason) => refusedUntouched(rig, [state], reason);
  const withSetting = (name, value) => ({ ...good, settings: { ...good.settings, [name]: value } });

  // Without an approval, which is what such a name once got round, and with one.
  for (const env of [{}, { PASS_NFT_TESTNET_APPROVAL: 'approval-7' }]) {
    rig.env = env;
    for (const network of NOT_A_NETWORK) {
      await refusedByAll(withSetting('network', network), typeof network === 'string' ? 'network' : 'state_unreadable');
    }
  }
  for (const [name, value] of Object.entries(good.settings)) {
    for (const other of [[value], { [value]: true }, 7, null, undefined]) {
      await refusedByAll(withSetting(name, other), 'state_unreadable');
    }
  }
  await refusedByAll({ ...good, recipient: [good.recipient] }, 'state_unreadable');
  await refusedByAll({ ...good, settings: [good.settings] }, 'state_unreadable');

  // The same file with nothing changed is accepted, so it was the changes that were refused.
  writeFileSync(join(rig.stateFolder, 'state.json'), JSON.stringify(good));
  rig.env = {};
  succeeded(await rig.run('plan', ...rig.program));
  refused(await rig.preflight(), 'testnet_not_approved');
});

test('a recorded action in any form but the one the tool writes refuses the whole state file: nothing asked, recorded or sent', async (t) => {
  // The ledger's clock passes the latest valid time at the next look: a `status --reconcile` that accepts the file
  // records the upload as expired, so a file accepted by mistake would not stay as it is.
  const rig = await withOpenUpload(t);
  rig.fake.secondsPerLedger = 200;

  const good = rig.state();
  const [fund, upload] = good.actions;
  const { hash, preparedAt, maxTime } = upload;
  const uploads = [
    { maxTime: undefined }, // JSON leaves the field out
    { maxTime: null },
    { maxTime: String(maxTime) },
    { maxTime: [maxTime] },
    { maxTime: maxTime + 0.5 },
    { maxTime: preparedAt },
    { preparedAt: undefined },
    { preparedAt: String(preparedAt) },
    { preparedAt: 0 },
    { status: undefined },
    { status: 'done' },
    { status: ['reserved'] },
    { status: 'succeeded' }, // without the ledger it is in
    { ledger: 1_000, closedAt: '2017-07-14T02:40:05.000Z' }, // with one, and still open
    { step: '__proto__' },
    { step: 'mint' },
    { step: ['upload'] },
    { step: 'fund' },
    { hash: undefined },
    { hash: [hash] },
    { hash: hash.slice(1) },
    { feeStroops: '2000100' },
    { feeStroops: MAX_FEE_STROOPS + 1 },
    { unsignedXdr: undefined },
    { unsignedXdr: 'not base64' },
    { at: 'yesterday' },
    { approval: 'approval-7' }, // a local network has none
    { n: 1 },
    { n: '2' },
    { note: 'one field more' },
  ].map((change) => [fund, { ...upload, ...change }]);
  const others = [
    // A `fund` that expired is in no ledger. Alone, because an action before the last one has to be a success in any
    // case. The other forms of `fund` have a test of their own.
    [{ ...fund, status: 'expired' }],
    [{ ...fund, hash, preparedAt, maxTime }, upload],
    [{ ...fund, friendbotHash: 'f' }, upload],
    [upload], // the first one taken out
    [fund, null],
    [fund, 'upload'],
    [fund, [upload]],
  ];
  await refusedUntouched(rig, [...uploads, ...others].map((actions) => ({ ...good, actions })), 'state_unreadable');

  // The file as the tool wrote it is accepted, and is then recorded as expired: the changes were what was refused.
  writeFileSync(join(rig.stateFolder, 'state.json'), JSON.stringify(good));
  succeeded(await rig.reconcile());
  assert.equal(rig.state().actions[1].status, 'expired');
});

test('a recorded action is believed only through its own bytes, and expires by the time inside them', async (t) => {
  const rig = await withOpenUpload(t);
  const { fake } = rig;
  const good = rig.state();
  const [fund, upload] = good.actions;
  const { unsignedXdr, hash, preparedAt, maxTime } = upload;

  const edited = (change) => {
    const envelope = xdr.TransactionEnvelope.fromXDR(unsignedXdr, 'base64');
    change(envelope.v1().tx());
    return envelope.toXDR('base64');
  };
  const hashOf = (bytes, passphrase = PASSPHRASE.local) => new Transaction(bytes, passphrase).hash().toString('hex');
  /** Other bytes with their own right hash, so that nothing but the edited part is wrong. */
  const holding = (bytes) => ({ unsignedXdr: bytes, hash: hashOf(bytes) });

  const later = edited((tx) => tx.cond().timeBounds().maxTime(xdr.Uint64.fromString(String(maxTime + 40))));
  const foreign = edited((tx) => tx.sourceAccount(xdr.MuxedAccount.keyTypeEd25519(Keypair.random().rawPublicKey())));
  const otherProgram = edited((tx) =>
    tx.operations()[0].body().invokeHostFunctionOp().hostFunction(xdr.HostFunction.hostFunctionTypeUploadContractWasm(Buffer.from('another')))
  );
  // Another transaction, which this ledger does know, as a success.
  const known = hashOf(later);
  fake.transactions.set(known, { status: 'SUCCESS', ledger: fake.ledger, createdAt: String(fake.closedAt), envelopeXdr: later });

  // The ledger's clock stands between a latest valid time that is only recorded and the one in the bytes.
  fake.clockRuns = false;
  fake.closedAt = maxTime - 20;
  const early = { preparedAt: preparedAt - 40, maxTime: maxTime - 40 };

  const states = [
    { hash: known },
    { hash: hashOf(unsignedXdr, PASSPHRASE.testnet) }, // the right bytes, on another network
    early,
    { maxTime: maxTime - 40 },
    { preparedAt: preparedAt + 40 }, // would make a short memory of the RPC look long enough
    holding(later), // the bytes changed, and not the time recorded beside them
    holding(foreign),
    holding(otherProgram),
    { unsignedXdr: fake.sent[0] }, // signed
    { unsignedXdr: 'AAAA' }, // base64, and no transaction
    { unsignedXdr: unsignedXdr.slice(0, -8) },
    { feeStroops: upload.feeStroops - 1 },
  ].map((change) => ({ ...good, actions: [fund, { ...upload, ...change }] }));
  // A creation whose bytes are an upload's, after an upload in the form of one that succeeded.
  const landed = { ...upload, status: 'succeeded', ledger: 1_000, closedAt: '2017-07-14T02:40:05.000Z' };
  states.push({ ...good, actions: [fund, landed, { ...upload, n: 3, step: 'deploy' }] });
  await refusedUntouched(rig, states, 'state_unreadable');

  // The same clock and the file as the tool wrote it: the upload could still land, so it stays open.
  writeFileSync(join(rig.stateFolder, 'state.json'), JSON.stringify(good));
  unknown(await rig.reconcile());
  refused(await rig.upload(), 'unresolved_outcome');
  assert.equal(rig.state().actions[1].status, 'reserved');
  assert.equal(fake.sent.length, 1);

  // The reader itself takes the hash and the times from the bytes, whatever is written beside them.
  const access = checkAccess(good.settings, fake.url, {});
  const reader = await Reader.open(good.settings, access);
  assert.deepEqual(await reader.outcome({ ...upload, ...early, hash: known }), { status: 'pending' });
  fake.ledger += 1;
  fake.closedAt = maxTime + 1;
  assert.deepEqual(await reader.outcome(upload), { status: 'expired' });
  succeeded(await rig.reconcile());
  assert.equal(rig.state().actions[1].status, 'expired');
});

test('recorded actions in any order but the one there is refuse the whole state file, for every command', async (t) => {
  const rig = await setUp(t, { upTo: 'deploy' });
  const good = { ...rig.state(), readBack: null }; // a read-back needs a contract, which most of these do not record
  const [fund, upload, deploy] = good.actions;
  // Each action is one the tool wrote, bytes included, with the number of its new place: only the order is wrong.
  const states = [
    [upload],
    [deploy],
    [fund, fund],
    [fund, deploy],
    [upload, fund],
    [fund, upload, upload],
    [fund, deploy, upload],
    [fund, upload, deploy, fund],
    [fund, upload, deploy, deploy],
  ].map((actions) => ({ ...good, actions: actions.map((action, index) => ({ ...action, n: index + 1 })) }));
  const printed = rig.output.length;
  await refusedUntouched(rig, states, 'state_unreadable');
  for (const line of rig.output.slice(printed)) assert.match(line, /A recorded action in state\.json is not in the form or the order/);

  // Every beginning of the one order is accepted.
  for (const length of [0, 1, 2, 3]) {
    writeFileSync(join(rig.stateFolder, 'state.json'), JSON.stringify({ ...good, actions: good.actions.slice(0, length) }));
    succeeded(await rig.run('status'));
  }
});

test('a recorded action after one that did not succeed refuses the whole state file, for every command', async (t) => {
  const rig = await setUp(t, { upTo: 'deploy' });
  const good = { ...rig.state(), readBack: null };
  const [fund, upload, deploy] = good.actions;
  // What only a transaction in a ledger has, and what only a `fund` that succeeded has. JSON leaves them out.
  const landedNowhere = { ledger: undefined, closedAt: undefined, feeChargedStroops: undefined };
  const open = { ...fund, status: 'reserved', ...landedNowhere, accounts: undefined };
  const failed = { ...upload, status: 'failed' };
  const expired = { ...upload, status: 'expired', ...landedNowhere };
  const states = [
    [open, upload],
    [fund, failed, deploy],
    [fund, expired, deploy],
  ].map((actions) => ({ ...good, actions }));
  const printed = rig.output.length;
  await refusedUntouched(rig, states, 'state_unreadable');
  for (const line of rig.output.slice(printed)) assert.match(line, /A recorded action in state\.json is not in the form or the order/);

  // Each of the three is accepted as the last action, so it was only what follows it that was refused.
  for (const actions of [[open], [fund, failed], [fund, expired]]) {
    writeFileSync(join(rig.stateFolder, 'state.json'), JSON.stringify({ ...good, actions }));
    succeeded(await rig.run('status'));
  }
});

test('a damaged read-back entry refuses the whole state file, and is never taken for one that agreed', async (t) => {
  const rig = await setUp(t, { upTo: 'deploy' });
  const good = rig.state();
  const { at } = good.readBack;
  assert.deepEqual(good.readBack, { at, same: true });
  const entries = [
    undefined, // JSON leaves it out
    true,
    'as planned',
    {},
    [],
    [good.readBack],
    { at },
    { same: true },
    { at, same: 'true' },
    { at, same: 1 },
    { at, same: null },
    { at, same: [true] },
    { at: 7, same: true },
    { at: 'yesterday', same: true },
    { at, same: true, note: 'one field more' },
  ].map((readBack) => ({ ...good, readBack }));
  const withoutContract = { ...good, actions: good.actions.slice(0, 2) }; // a read-back of nothing

  const printed = rig.output.length;
  await refusedUntouched(rig, [...entries, withoutContract], 'state_unreadable');
  assert.doesNotMatch(rig.output.slice(printed).join('\n'), /as planned/);

  // An entry that is not there yet is no damage: `status` says so, and reconciling makes the read-back.
  writeFileSync(join(rig.stateFolder, 'state.json'), JSON.stringify({ ...good, readBack: null }));
  const shown = await rig.run('status');
  succeeded(shown);
  assert.match(shown.text, /Not read back yet/);
  succeeded(await rig.reconcile());
  assert.equal(rig.state().readBack.same, true);
});

test('on the command line: another network name, or a word that is not text, is refused', async (t) => {
  const rig = await setUp(t);
  const { fake } = rig;
  const keys = (network) => rig.run('keys', '--network', network, '--passphrase', PASSPHRASE.testnet, ...DETAILS);
  for (const network of NOT_A_NETWORK) {
    if (typeof network === 'string') {
      refused(await keys(network), 'network');
    } else {
      refused(await keys(network), 'usage');
      refused(await keys(JSON.stringify(network)), 'network'); // the form in which a shell can pass it
    }
  }
  for (const words of [
    ['fund', '--rpc-url', [fake.url]],
    ['preflight', ...rig.program, ...rig.rpc, '--max-fee-stroops', 7],
    ['verify', ['1'], ...rig.rpc],
    ['status', ['--reconcile'], ...rig.rpc],
  ]) {
    refused(await rig.run(...words), 'usage');
  }

  // The guard in front of every request holds by itself too, whoever calls it.
  const { local, testnet } = PASSPHRASE;
  const approved = { PASS_NFT_TESTNET_APPROVAL: 'approval-7' };
  for (const network of NOT_A_NETWORK) {
    for (const passphrase of [local, testnet]) {
      assert.throws(() => checkAccess({ network, passphrase }, fake.url, {}), { code: 'network' });
    }
  }
  const asked = { network: 'testnet', passphrase: testnet };
  assert.throws(() => checkAccess({ ...asked, passphrase: [testnet] }, fake.url, approved), { code: 'passphrase' });
  assert.throws(() => checkAccess(asked, [fake.url], approved), { code: 'rpc_url' });
  assert.throws(() => checkAccess(asked, fake.url, { PASS_NFT_TESTNET_APPROVAL: ['approval-7'] }), { code: 'testnet_not_approved' });
  assert.equal(checkAccess(asked, fake.url, approved).approval, 'approval-7');

  assert.equal(existsSync(rig.stateFolder), false);
  assert.deepEqual(fake.calls, []);
});

test('a key file that holds another key signs nothing', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  writeFileSync(join(rig.stateFolder, 'issuer.key'), `${Keypair.random().secret()}\n`);
  refused(await rig.upload(), 'issuer_key');
  assert.deepEqual(rig.fake.sent, []);
});

// ---------------------------------------------------------------- the program and the plan

test('the build record of this repository is read, and it is the one in the contract README', () => {
  const record = readRecord();
  const readme = readFileSync(join(ROOT, 'contracts', 'novapass-keepsake', 'README.md'), 'utf8');
  assert.ok(readme.includes(record.sha256));
  assert.ok(readme.replaceAll(',', '').includes(`${record.bytes} bytes`));
});

test('plan: contacts nothing and says what an approval request quotes', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const result = await rig.run('plan', ...rig.program, '--max-fee-stroops', '30000000');
  succeeded(result);
  const { issuer } = rig.state().settings;
  for (const part of [PASSPHRASE.local, RECORD.sha256, issuer, BASE_URI, 'After Hours', 'AFTR', '30000000 stroops (3.0000000 XLM)']) {
    assert.ok(result.text.includes(part), part);
  }
  assert.match(result.text, /1\. fund.*\n.*2\. upload.*\n.*3\. deploy.*\n.*4\. One mint/);
  assert.match(result.text, /Total: 5 transactions for one token: Friendbot's own one for the bank, 3 by this tool, 1 by the app's server\./);
  assert.match(result.text, /Submissions recorded so far: 0\. This state directory stops at 3\. Each step is reserved once/);
  assert.deepEqual(rig.fake.calls, []);
  assert.deepEqual(rig.state().actions, []);
});

test('plan and status: the three accounts and what each will hold, with the numbers once `fund` has recorded them', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const { settings, recipient } = rig.state();
  const before = (await rig.run('plan', ...rig.program)).text;
  assert.match(before, /^ {2}bank: an address made at `fund`\. Its key is never kept\./m);
  assert.ok(before.includes(`issuer: ${settings.issuer}. It starts with the budget given to \`fund\` as --budget-stroops (at most 10.0000000 XLM) and 1.0000000 XLM`));
  assert.ok(before.includes(`recipient: ${recipient}. It starts with 1.0000000 XLM`));

  succeeded(await rig.fund());
  const [{ bank }] = rig.state().actions;
  const after = (await rig.run('plan', ...rig.program)).text;
  assert.ok(after.includes(`bank: ${bank}. Its key is never kept.`));
  assert.ok(after.includes('It starts with 4.0000000 XLM: the budget of 30000000 stroops (3.0000000 XLM) and 1.0000000 XLM'));
  assert.match(after, /1\. fund: .* DONE\.$/m);
  const shown = (await rig.run('status')).text;
  assert.ok(shown.includes(`bank ${bank}, whose key is not kept; the issuer's budget is 30000000 stroops (3.0000000 XLM), its starting balance 4.0000000 XLM`));
});

test('a program that is not the recorded one is refused everywhere', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  const sameLength = Buffer.from(WASM);
  sameLength[100] ^= 1;
  for (const other of [sameLength, Buffer.concat([WASM, Buffer.from([0])]), Buffer.alloc(0)]) {
    writeFileSync(rig.wasm, other);
    refused(await rig.run('plan', ...rig.program), 'wasm_not_recorded');
    refused(await rig.preflight(), 'wasm_not_recorded');
    refused(await rig.upload(), 'wasm_not_recorded');
  }
  rmSync(rig.wasm);
  refused(await rig.upload(), 'wasm_unreadable');
  nothingSubmitted(rig);
});

test('there is no command that mints, and unknown options are refused', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  refused(await rig.run('mint'), 'usage');
  refused(await rig.run('constructor'), 'usage');
  refused(await rig.run('plan', ...rig.program, '--rpc-url', rig.fake.url), 'usage');
  refused(await rig.run('plan'), 'usage');
  refused(await rig.run('plan', ...rig.program, '--max-fee-stroops', String(MAX_FEE_STROOPS + 1)), 'usage');
  refused(await rig.run('plan', ...rig.program, '--max-fee-stroops', '0'), 'usage');
});

// ---------------------------------------------------------------- which network

test('an RPC that reports another network is asked nothing else', async (t) => {
  // A step asks the RPC only when it is the next one, so each is tried where it is.
  for (const [upTo, commands] of [
    ['keys', ['preflight', 'fund', 'reconcile']],
    ['fund', ['upload']],
    ['upload', ['deploy']],
  ]) {
    const rig = await setUp(t, { upTo });
    const { friendbotAsked } = rig.fake;
    const before = rig.state();
    rig.fake.calls.length = 0;
    for (const other of [PASSPHRASE.testnet, PUBLIC, undefined]) {
      rig.fake.passphrase = other;
      for (const command of commands) refused(await rig[command](), 'rpc_on_another_network');
    }
    assert.deepEqual([...new Set(rig.fake.calls)], ['getNetwork']);
    assert.equal(rig.fake.friendbotAsked, friendbotAsked);
    assert.deepEqual(rig.state(), before);
  }
});

test('an RPC on any protocol but 30 is refused by every command that asks a ledger: nothing else is asked, reserved or sent', async (t) => {
  assert.equal(SETUP_PROTOCOL, 30);
  for (const [upTo, commands] of [
    ['keys', ['preflight', 'fund', 'reconcile']],
    ['fund', ['preflight', 'upload', 'reconcile']],
    ['upload', ['preflight', 'deploy', 'reconcile']],
    ['deploy', ['verify']],
  ]) {
    const rig = await setUp(t, { upTo });
    const { fake } = rig;
    rig.verify = () => rig.run('verify', '1', ...rig.rpc);
    const seen = () => [fake.friendbotAsked, fake.bankSent.length, fake.sent.length, rig.state()];
    const before = seen();
    fake.calls.length = 0;
    for (const protocol of [29, 31]) {
      fake.protocolVersion = protocol;
      for (const command of commands) {
        const result = await rig[command]();
        refused(result, 'rpc_protocol');
        assert.match(result.text, new RegExp(`The RPC reports protocol "${protocol}"\\. This setup is for protocol 30 and no other\\.`));
      }
    }
    assert.deepEqual([...new Set(fake.calls)], ['getNetwork']);
    assert.deepEqual(seen(), before);
  }

  // The digits as text are the other form in which an RPC gives the same number.
  const asText = await setUp(t, { upTo: 'keys' });
  asText.fake.protocolVersion = '30';
  succeeded(await asText.fund());
});

test('Testnet is reached only through the listener: every other address is refused before anything is asked', async (t) => {
  const rig = await setUp(t, { network: 'testnet', upTo: 'keys' });
  const { fake } = rig;
  rig.env = { PASS_NFT_TESTNET_APPROVAL: 'approval-7' };
  const { port } = new URL(fake.url);
  const cases = [
    ['https://soroban-testnet.stellar.org', 'rpc_not_the_listener'],
    ['https://rpc.example.org/v1/', 'rpc_not_the_listener'],
    [`https://127.0.0.1:${port}`, 'rpc_not_the_listener'],
    [`http://localhost:${port}`, 'rpc_not_the_listener'],
    [`http://127.1:${port}`, 'rpc_not_the_listener'], // another spelling of the same address
    ['http://127.0.0.1', 'rpc_not_the_listener'],
    [`${fake.url}/`, 'rpc_not_the_listener'],
    [`${fake.url}/v1`, 'rpc_not_the_listener'],
    // These the rules for every network refuse first, with the word they always had.
    [`${fake.url}/?a=1`, 'rpc_url'],
    [`http://user:word@127.0.0.1:${port}`, 'rpc_url'],
    ['http://rpc.example.org', 'rpc_url'],
  ];
  for (const [address, reason] of cases) {
    rig.rpc = ['--rpc-url', address];
    for (const command of ['preflight', 'fund', 'reconcile']) refused(await rig[command](), reason);
  }
  assert.deepEqual(fake.calls, []);
  assert.equal(fake.friendbotAsked, 0);
  assert.deepEqual(rig.state().actions, []);

  rig.rpc = ['--rpc-url', fake.url];
  succeeded(await rig.preflight());

  // A local network keeps its own rule: loopback, by either name and with a path.
  const local = { network: 'local', passphrase: PASSPHRASE.local };
  for (const address of [fake.url, `http://localhost:${port}`, `${fake.url}/v1`]) {
    assert.equal(checkAccess(local, address, {}).approval, null);
  }
});

test('the RPC address: loopback for a local network, no credentials, and plain http to another host for neither network', async (t) => {
  const local = await setUp(t, { upTo: 'keys' });
  for (const url of ['https://soroban-testnet.stellar.org', 'http://127.0.0.1.example.org', 'http://[::1]:8000']) {
    refused(await local.run('fund', '--rpc-url', url, ...BUDGET), 'rpc_url_not_loopback');
  }
  refused(await local.run('fund', '--rpc-url', 'not an address', ...BUDGET), 'rpc_url');
  refused(await local.run('fund', '--rpc-url', 'http://user:word@127.0.0.1:1', ...BUDGET), 'rpc_url');

  const testnet = await setUp(t, { network: 'testnet', upTo: 'keys' });
  testnet.env.PASS_NFT_TESTNET_APPROVAL = 'approval-7';
  refused(await testnet.run('fund', '--rpc-url', 'http://rpc.example.org', ...BUDGET), 'rpc_url');
});

test('an RPC address is shown as scheme, host and port only: the rest can hold a credential', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const { fake, program } = rig;
  const hidden = 'provider-credential-7f3a';
  const address = `${fake.url}/v1/${hidden}/`;

  for (const [words, reason] of [
    [['preflight', ...program, '--rpc-url', `${fake.url}/?key=${hidden}`], 'rpc_url'],
    [['preflight', ...program, '--rpc-url', `${fake.url}/#${hidden}`], 'rpc_url'],
    [['preflight', ...program, '--rpc-url', `http://user:${hidden}@127.0.0.1:1/`], 'rpc_url'],
    [['preflight', ...program, '--rpc-url', `http://rpc.example.org/${hidden}`], 'rpc_url_not_loopback'],
    [['preflight', ...program, '--rpc-url', `not an address ${hidden}`], 'rpc_url'],
    [['fund', address], 'usage'], // the option's name forgotten
    [['fund', '--rpc-url', fake.url, address], 'usage'],
    [['fund', `--rpcurl=${address}`], 'usage'], // or misspelt
    [['verify', address, '--rpc-url', address], 'usage'],
    [['plan', '--wasm', address], 'wasm_unreadable'], // two options mixed up
  ]) {
    refused(await rig.run(...words), reason);
  }
  assert.deepEqual(fake.calls, []);

  // From here on the whole address is in use, also where the HTTP client's own error holds it.
  rig.rpc = ['--rpc-url', address];
  fake.passphrase = PUBLIC;
  refused(await rig.preflight(), 'rpc_on_another_network');
  fake.passphrase = PASSPHRASE.local;
  fake.getNetwork = () => {
    throw new Wanted();
  };
  const doubtful = await rig.preflight();
  assert.equal(doubtful.code, 1);
  assert.match(doubtful.text, /the ledger could not be read/);
  delete fake.getNetwork; // the class's own again

  fake.loseReply = true;
  succeeded(await rig.fund());
  succeeded(await rig.upload());
  const deployed = await rig.deploy();
  succeeded(deployed);
  // Cut short it would be a wrong setting, so there is a remark in its place.
  assert.doesNotMatch(deployed.text, /^PASS_NFT_RPC_URL=/m);
  assert.ok(deployed.text.includes(`# PASS_NFT_RPC_URL: set by hand to the whole address given as --rpc-url. It is on ${fake.url};`));
  succeeded(await rig.preflight());
  succeeded(await rig.run('verify', '1', ...rig.rpc));
  succeeded(await rig.reconcile());

  assert.ok([...fake.paths].some((path) => path.includes(hidden)), 'the requests did go to the whole address');
  const seen = [...rig.output, readFileSync(join(rig.stateFolder, 'state.json'), 'utf8')].join('\n');
  assert.ok(!seen.includes(hidden));
});

test('Testnet without an approval: every command that would touch the network refuses, reads included', async (t) => {
  const rig = await setUp(t, { network: 'testnet', upTo: 'keys' });
  const refusedWithout = async (...commands) => {
    const before = rig.fake.calls.length;
    for (const approval of [undefined, '', '   ']) {
      rig.env = { PASS_NFT_TESTNET_APPROVAL: approval };
      for (const command of commands) refused(await rig[command](), 'testnet_not_approved');
    }
    assert.equal(rig.fake.calls.length, before);
  };
  await refusedWithout('preflight', 'fund', 'reconcile');
  succeeded(await rig.run('plan', ...rig.program)); // no network, no approval needed
  assert.deepEqual(rig.fake.calls, []);
  assert.equal(rig.fake.friendbotAsked, 0);

  // The approval is asked for only when the step is the next one, so these two are tried where they are.
  await fundOnTestnet(rig);
  await refusedWithout('upload');
  rig.env = { PASS_NFT_TESTNET_APPROVAL: 'approval-7' };
  succeeded(await rig.upload());
  await refusedWithout('deploy');
  assert.equal(rig.fake.friendbotAsked, 1);

  // `verify` needs a contract to ask about.
  const later = await deployedOnTestnet(t);
  const asked = later.fake.calls.length;
  refused(await later.run('verify', '1', ...later.rpc), 'testnet_not_approved');
  assert.equal(later.fake.calls.length, asked);
});

test('Testnet with an approval: its reference is recorded with each step', async (t) => {
  const rig = await setUp(t, { network: 'testnet', upTo: 'keys' });
  await fundOnTestnet(rig);
  succeeded(await rig.upload());
  assert.deepEqual(rig.state().actions.map(({ step, status, approval }) => [step, status, approval]), [
    ['fund', 'succeeded', 'approval-7'],
    ['upload', 'succeeded', 'approval-7'],
  ]);
});

test('fund on Testnet: the path /friendbot beside an RPC on 127.0.0.1 is asked; any other host or path is refused before anything is reserved', async (t) => {
  const rig = await setUp(t, { network: 'testnet', upTo: 'keys' });
  const { fake } = rig;
  rig.env.PASS_NFT_TESTNET_APPROVAL = 'approval-7';
  const { port } = new URL(fake.url);
  const other = [
    fake.url,
    `${fake.url}/`,
    `${fake.url}/other`,
    `${fake.url}/friendbot/`,
    `${fake.url}/friendbot/more`,
    `${fake.url}/friendbot?addr=${Keypair.random().publicKey()}`,
    `${fake.url}/friendbot#more`,
    `http://user:word@127.0.0.1:${port}/friendbot`,
    `http://localhost:${port}/friendbot`,
    `https://127.0.0.1:${port}/friendbot`,
    'http://127.0.0.1:1/friendbot',
    'https://rpc.example.org/friendbot',
    'http://friendbot.stellar.org/',
  ];
  for (const address of other) refused(await rig.fund('--friendbot-url', address), 'friendbot_url');
  // The same when it is the RPC that names it.
  fake.friendbotUrl = `http://localhost:${port}/friendbot`;
  refused(await rig.fund(), 'friendbot_url');
  assert.equal(fake.friendbotAsked, 0);
  assert.deepEqual(rig.state().actions, []);

  // What Testnet's own RPC names cannot be reached from inside the sandbox, so the option gives the listener's address.
  fake.friendbotUrl = 'https://friendbot.stellar.org/';
  succeeded(await rig.fund('--friendbot-url', `${fake.url}/friendbot`));
  assert.equal(fake.friendbotAsked, 1);
  assert.equal(rig.state().actions[0].status, 'succeeded');
});

// ---------------------------------------------------------------- preflight

test('preflight: works without any key file, makes read requests only and submits nothing', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  for (const file of ['issuer.key', 'recipient.key']) rmSync(join(rig.stateFolder, file));
  rig.fake.calls.length = 0;

  const before = await rig.preflight();
  succeeded(before);
  assert.match(before.text, /Upload, simulated now: at most 2000100 stroops \(0\.2000100 XLM\).*Within the ceiling/);
  assert.match(before.text, /Creation: cannot be simulated before the program is on the ledger/);
  rig.fake.programs.set(RECORD.sha256, WASM);
  const after = await rig.preflight();
  succeeded(after);
  assert.match(after.text, /Creation, simulated now: at most 2000100 stroops/);

  for (const method of rig.fake.calls) assert.ok(READS.includes(method), method);
  nothingSubmitted(rig);
});

test('preflight: the file it lives in knows no key and no way to submit, and its client stops anything but a read', async (t) => {
  assert.doesNotMatch(readFileSync(KEYLESS, 'utf8'), /Keypair|fromSecret|sendTransaction|\.sign\(|issuer\.key|recipient\.key|state\.json/);
  const { fake } = await setUp(t);
  const client = openClient(new URL(fake.url), new Set(READS));
  assert.equal((await client.getHealth()).status, 'healthy');
  await assert.rejects(client.sendTransaction({ toXDR: () => 'AAAA' }));
  assert.deepEqual(fake.calls, ['getHealth']);
});

test('preflight: says what is not ready', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const { issuer } = rig.state().settings;
  assert.match((await rig.preflight()).text, /no such account yet/);
  rig.fake.createAccount(issuer, { signers: [furtherSigner()] });
  stopped(await rig.preflight(), 'not_ready');
  rig.fake.createAccount(issuer);
  const dear = await rig.preflight('--max-fee-stroops', '2000099');
  stopped(dear, 'not_ready');
  assert.match(dear.text, /ABOVE the ceiling of 2000099/);
  nothingSubmitted(rig);
});

// ---------------------------------------------------------------- fund

/** Every key pair that is made while `run` runs. The tool keeps the bank's nowhere, so only this can show what it was. */
async function keyPairsMadeBy(run) {
  const { random } = Keypair;
  const made = [];
  Keypair.random = () => {
    const pair = random.call(Keypair);
    made.push(pair);
    return pair;
  };
  try {
    await run();
  } finally {
    Keypair.random = random;
  }
  return made;
}

test('fund: asks once, counts it, and is never repeated', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  succeeded(await rig.fund());
  assert.equal(rig.fake.friendbotAsked, 1);
  const [action] = rig.state().actions;
  assert.equal(action.status, 'succeeded');
  assert.equal(action.friendbotHash, 'f'.repeat(64));
  assert.equal(action.budgetStroops, 30_000_000);
  refused(await rig.fund(), 'already_done');
  assert.equal(rig.fake.friendbotAsked, 1);
  assert.equal(rig.fake.bankSent.length, 1);
});

test('fund: a budget of 1 or of 199 stroops, below the 200 of the bank\'s own fee, is refused before anything is reserved and before Friendbot is asked', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  // The bank's own fee counts against the budget: a budget below it would be broken by this very step.
  for (const budget of ['1', '199']) {
    const below = await rig.run('fund', ...rig.rpc, `--budget-stroops=${budget}`);
    refused(below, 'usage');
    assert.match(below.text, /--budget-stroops is at least 200, the fee of the bank's own transaction/);
    assert.deepEqual(rig.fake.calls, [], 'the ledger was not asked');
    assert.equal(rig.fake.friendbotAsked, 0, 'Friendbot was not asked');
    assert.deepEqual(rig.state().actions, [], 'nothing is reserved');
  }
});

test('fund: without --budget-stroops, or with one that is no whole number from 1 to the bound, nothing is asked or reserved', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  assert.equal(MAX_BUDGET_STROOPS, 100_000_000);
  const missing = await rig.run('fund', ...rig.rpc);
  refused(missing, 'usage');
  assert.match(missing.text, /`fund` needs --budget-stroops/);
  for (const budget of ['0', String(MAX_BUDGET_STROOPS + 1), '', '-1', '1.5', '1e6', '3 XLM', '99999999999']) {
    refused(await rig.run('fund', ...rig.rpc, `--budget-stroops=${budget}`), 'usage');
  }
  assert.deepEqual(rig.fake.calls, []);
  assert.equal(rig.fake.friendbotAsked, 0);
  assert.deepEqual(rig.state().actions, []);

  // The bound itself is accepted, and it is what the issuer gets on top of the minimum.
  succeeded(await rig.run('fund', ...rig.rpc, '--budget-stroops', String(MAX_BUDGET_STROOPS)));
  assert.equal(rig.fake.accounts.get(rig.state().settings.issuer).balance, '110000000');
});

test('fund: Friendbot is asked once and for the bank only, and one transaction signed by the bank creates exactly the two accounts', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const { fake } = rig;
  const { settings, recipient } = rig.state();
  const result = await rig.fund();
  succeeded(result);
  const [action] = rig.state().actions;
  const { bank } = action;
  assert.ok(StrKey.isValidEd25519PublicKey(bank));
  assert.ok(![settings.issuer, recipient].includes(bank));
  assert.deepEqual(fake.friendbotRequests, [['GET', `?addr=${bank}`, '']]);

  assert.equal(fake.bankSent.length, 1);
  assert.deepEqual(fake.sent, []);
  const sent = new Transaction(fake.bankSent[0], PASSPHRASE.local);
  assert.equal(sent.source, bank);
  assert.equal(sent.sequence, '4294967297', 'the one after the number that was read');
  assert.equal(sent.fee, '200', 'the base fee for each of the two operations');
  assert.deepEqual(sent.operations, [
    { type: 'createAccount', destination: settings.issuer, startingBalance: '4.0000000' },
    { type: 'createAccount', destination: recipient, startingBalance: '1.0000000' },
  ]);
  assert.equal(sent.signatures.length, 1);
  assert.ok(Keypair.fromPublicKey(bank).verify(sent.hash(), sent.signatures[0].signature()));
  // There is no contract call in it, so there is nothing to simulate.
  assert.ok(!fake.calls.includes('simulateTransaction'));

  assert.deepEqual([...fake.accounts.keys()], [bank, settings.issuer, recipient]);
  assert.equal(fake.accounts.get(settings.issuer).balance, '40000000');
  assert.equal(fake.accounts.get(recipient).balance, '10000000');
  assert.equal(fake.accounts.get(bank).balance, String(100_000_000_000 - 40_000_000 - 10_000_000 - 200));
  for (const line of [
    '  as planned  balance of the issuer account: "4.0000000 XLM"',
    '  as planned  kind of issuer account: "single_key"',
    '  as planned  balance of the recipient account: "1.0000000 XLM"',
  ]) {
    assert.ok(result.text.split('\n').includes(line), line);
  }
  assert.match(result.text, /The bank's key existed only in the process that ran `fund`\./);
  assert.deepEqual(rig.waits, [], 'the account was there at the first look');
});

test('fund: reserved with the budget before Friendbot is asked, and the transaction written down unsigned before it is sent', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const { fake } = rig;
  let reserved;
  let recorded;
  const create = fake.createAccount;
  fake.createAccount = (...args) => {
    reserved ??= rig.state().actions; // at the first account, which is the one that Friendbot creates
    create.apply(fake, args);
  };
  fake.beforeSend = () => {
    recorded = rig.state().actions;
  };
  succeeded(await rig.fund());

  assert.equal(reserved.length, 1);
  assert.deepEqual(Object.keys(reserved[0]).sort(), ['approval', 'at', 'bank', 'budgetStroops', 'n', 'status', 'step']);
  assert.deepEqual([reserved[0].step, reserved[0].status, reserved[0].budgetStroops], ['fund', 'reserved', 30_000_000]);

  assert.equal(recorded.length, 1);
  const [before] = recorded;
  const sent = new Transaction(fake.bankSent[0], PASSPHRASE.local);
  const written = new Transaction(before.unsignedXdr, PASSPHRASE.local);
  assert.equal(before.status, 'reserved');
  assert.equal(before.bank, reserved[0].bank);
  assert.deepEqual(written.signatures, []);
  assert.equal(before.hash, sent.hash().toString('hex'));
  assert.equal(before.hash, written.hash().toString('hex'));
  assert.equal(before.feeStroops, 200);
  assert.equal(before.maxTime, before.preparedAt + 90);
  assert.deepEqual(sent.timeBounds, { minTime: '0', maxTime: String(before.maxTime) });

  const [after] = rig.state().actions;
  const landed = fake.transactions.get(before.hash);
  assert.deepEqual(after, {
    ...before,
    status: 'succeeded',
    ledger: landed.ledger,
    closedAt: new Date(Number(landed.createdAt) * 1000).toISOString(),
    feeChargedStroops: 200,
    accounts: {
      at: after.accounts.at,
      same: true,
      issuerStroops: '40000000',
      issuerControl: 'single_key',
      recipientStroops: '10000000',
    },
  });
});

test("fund: the bank's secret key is in no file of the state folder and in no printed line, then or later", async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  rig.fake.loseReply = true; // the path on which an HTTP error would hold the signed transaction
  const made = await keyPairsMadeBy(async () => succeeded(await rig.fund()));
  assert.equal(made.length, 1);
  const [pair] = made;
  assert.equal(pair.publicKey(), rig.state().actions[0].bank);
  succeeded(await rig.run('status'));
  succeeded(await rig.preflight());
  succeeded(await rig.upload());
  succeeded(await rig.deploy());

  const files = readdirSync(rig.stateFolder).sort();
  assert.deepEqual(files, ['issuer.key', 'recipient.key', 'state.json']);
  const seen = [...rig.output, ...files.map((file) => readFileSync(join(rig.stateFolder, file), 'utf8'))].join('\n');
  assert.ok(seen.includes(pair.publicKey()));
  const raw = pair.rawSecretKey();
  for (const form of [pair.secret(), raw.toString('hex'), raw.toString('base64')]) assert.ok(!seen.includes(form));
  // Nor is what it signed: neither the whole transaction nor the signature.
  const [envelope] = rig.fake.bankSent;
  const signature = new Transaction(envelope, PASSPHRASE.local).signatures[0].signature();
  for (const form of [envelope, signature.toString('base64'), signature.toString('hex')]) assert.ok(!seen.includes(form));
});

test('fund: an issuer or a recipient that exists already is refused and named; Friendbot is not asked and nothing is reserved', async (t) => {
  for (const which of ['issuer', 'recipient']) {
    const rig = await setUp(t, { upTo: 'keys' });
    const { settings, recipient } = rig.state();
    rig.fake.createAccount({ issuer: settings.issuer, recipient }[which]);
    const result = await rig.fund();
    refused(result, `${which}_exists`);
    assert.match(result.text, new RegExp(`${which}(?:'s)? account exists already\\. Friendbot is not asked\\.`));
    assert.equal(rig.fake.friendbotAsked, 0);
    assert.deepEqual(rig.fake.bankSent, []);
    assert.deepEqual(rig.state().actions, []);
  }
});

test('fund: on a local network a Friendbot elsewhere is not asked, and one has to be named', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  refused(await rig.fund('--friendbot-url', 'https://friendbot.stellar.org'), 'friendbot_url');
  rig.fake.friendbotUrl = undefined;
  refused(await rig.fund(), 'friendbot_url');
  assert.equal(rig.fake.friendbotAsked, 0);
  assert.deepEqual(rig.state().actions, []);
  succeeded(await rig.fund('--friendbot-url', `${rig.fake.url}/friendbot`));
});

test('fund: whatever Friendbot answers is no outcome, and a bank account that appears late is used', async (t) => {
  const lost = await setUp(t, { upTo: 'keys' });
  lost.fake.friendbotDoes = 'fund and lose the reply';
  const result = await lost.fund();
  succeeded(result);
  assert.match(result.text, /Friendbot was asked once, for the bank account, and said: no answer\. That is not an outcome/);
  assert.equal(lost.fake.friendbotAsked, 1);
  assert.equal(Object.hasOwn(lost.state().actions[0], 'friendbotHash'), false);

  const late = await setUp(t, { upTo: 'keys' });
  const { fake } = late;
  fake.friendbotDoes = 'refuse';
  let waited = 0;
  late.timing.wait = async () => {
    waited += 1;
    if (waited === 1) {
      fake.getLedgerEntries = () => {
        throw new Wanted(); // the second look finds a ledger that cannot be read
      };
    }
    if (waited === 2) delete fake.getLedgerEntries; // the class's own again
    if (waited === 3) fake.createAccount(late.state().actions[0].bank);
  };
  const refusing = await late.fund();
  succeeded(refusing);
  assert.match(refusing.text, /and said: HTTP 400\. That is not an outcome/);
  assert.equal(waited, 3);
  assert.equal(fake.friendbotAsked, 1);
  assert.equal(late.state().actions[0].status, 'succeeded');
});

test('fund: a bank account that never appears is looked for 12 times, 5 seconds apart; then the step has failed and is used up, with nothing sent', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const { fake } = rig;
  fake.friendbotDoes = 'refuse';
  const result = await rig.fund();
  stopped(result, 'funding_not_sent');
  assert.match(result.text, /No transaction was signed or sent: the bank account did not appear in 12 looks, 5 seconds apart/);
  assert.deepEqual(rig.waits, Array(11).fill(5_000), 'a pause between two looks, and none after the last');
  assert.equal(fake.friendbotAsked, 1);
  assert.deepEqual([fake.bankSent, fake.sent], [[], []]);
  assert.ok(!fake.calls.includes('sendTransaction'));
  const [action] = rig.state().actions;
  assert.equal(action.status, 'failed');
  for (const field of ['unsignedXdr', 'hash', 'ledger']) assert.equal(Object.hasOwn(action, field), false, field);

  // It stays used up when the account does appear after all: the key to it is gone.
  fake.friendbotDoes = 'fund';
  fake.createAccount(action.bank);
  const again = await refusedByTheRecord(rig, 'fund', 'step_used');
  assert.match(again.text, /`fund` was reserved once in this state directory and ended as failed/);
  await refusedByTheRecord(rig, 'upload', 'out_of_order');
  const shown = await rig.run('status');
  succeeded(shown);
  assert.match(shown.text, /1\. fund: failed/);
  assert.match(shown.text, /the bank's transaction is not recorded, and nothing is signed or sent before it is/);
});

test('fund: a bank transaction that cannot be prepared ends the step as failed, with nothing signed', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  rig.fake.unreadable = true; // the ledger's clock cannot be read
  const result = await rig.fund();
  stopped(result, 'funding_not_sent');
  assert.match(result.text, /could not be prepared \(rpc_unavailable\)/);
  assert.deepEqual(rig.fake.bankSent, []);
  assert.equal(rig.state().actions[0].status, 'failed');
  await refusedByTheRecord(rig, 'fund', 'step_used');
});

test('fund: a bank transaction that failed or expired is recorded as that, neither account exists, and the upload is out of order', async (t) => {
  for (const [onSend, status, before] of [
    ['fail', 'failed', () => {}],
    ['swallow', 'expired', jumpPastValidity],
  ]) {
    const rig = await setUp(t, { upTo: 'keys' });
    const { settings, recipient } = rig.state();
    rig.fake.onSend = onSend;
    before(rig.fake);
    stopped(await rig.fund(), `transaction_${status}`);
    const [action] = rig.state().actions;
    assert.equal(action.status, status);
    assert.equal(action.ledger, rig.fake.transactions.get(action.hash)?.ledger);
    for (const address of [settings.issuer, recipient]) assert.equal(rig.fake.accounts.has(address), false);

    rig.fake.onSend = 'apply'; // from here on the ledger itself would take it
    await refusedByTheRecord(rig, 'fund', 'step_used');
    const next = await refusedByTheRecord(rig, 'upload', 'out_of_order');
    assert.match(next.text, new RegExp(`\`fund\` comes before it and ended here as ${status}`));
    assert.equal(rig.fake.friendbotAsked, 1);
    assert.equal(rig.fake.bankSent.length, 1);
    nothingSubmitted(rig);
  }
});

test("status --reconcile: finds the bank's transaction by its hash after the run that sent it never saw its outcome, and reads the two accounts back", async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const { fake } = rig;
  rig.timing.patienceMs = 20;
  fake.beforeSend = () => {
    fake.unreadable = true;
  };
  unknown(await rig.fund());
  assert.equal(rig.state().actions[0].status, 'reserved');
  refused(await rig.fund(), 'unresolved_outcome');
  refused(await rig.upload(), 'unresolved_outcome');
  unknown(await rig.reconcile());

  fake.unreadable = false;
  const result = await rig.reconcile();
  succeeded(result);
  assert.match(result.text, /as planned {2}balance of the issuer account: "4\.0000000 XLM"/);
  const [action] = rig.state().actions;
  assert.deepEqual([action.status, action.ledger], ['succeeded', fake.transactions.get(action.hash).ledger]);
  assert.equal(fake.friendbotAsked, 1);
  assert.equal(fake.bankSent.length, 1);
  fake.beforeSend = () => {};
  succeeded(await rig.upload());
});

test('status --reconcile: a fund that was stopped before its transaction was written down has failed, and no transaction is looked up', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const { fake } = rig;
  fake.friendbotDoes = 'refuse';
  rig.timing.wait = async () => {
    throw new TypeError('the run ends here'); // as if the process had been stopped between two looks
  };
  const cut = await rig.fund();
  assert.equal(cut.code, 1);
  assert.match(cut.text, /^STOP: unexpected TypeError/m);
  assert.equal(rig.state().actions[0].status, 'reserved');
  refused(await rig.fund(), 'unresolved_outcome');
  assert.match((await rig.run('status')).text, /1\. fund: OUTCOME UNKNOWN/);

  fake.calls.length = 0;
  succeeded(await rig.reconcile());
  assert.deepEqual(fake.calls, ['getNetwork']);
  assert.equal(rig.state().actions[0].status, 'failed');
  await refusedByTheRecord(rig, 'fund', 'step_used');
  await refusedByTheRecord(rig, 'upload', 'out_of_order');
  assert.equal(fake.friendbotAsked, 1);
  assert.deepEqual(fake.bankSent, []);
});

test('fund: any difference in what is read back stops the run and is named, and the transaction stays recorded as succeeded', async (t) => {
  for (const [whose, change, named] of [
    ['issuer', { balance: '40000001' }, 'the balance of the issuer account is "4.0000001 XLM", planned "4.0000000 XLM"'],
    ['issuer', { balance: '39999999' }, 'the balance of the issuer account is "3.9999999 XLM", planned "4.0000000 XLM"'],
    ['issuer', { signers: [furtherSigner()] }, 'the kind of issuer account is "other", planned "single_key"'],
    ['recipient', { balance: '10000001' }, 'the balance of the recipient account is "1.0000001 XLM", planned "1.0000000 XLM"'],
  ]) {
    const rig = await setUp(t, { upTo: 'keys' });
    const { fake } = rig;
    const { settings, recipient } = rig.state();
    const address = { issuer: settings.issuer, recipient }[whose];
    const create = fake.createAccount;
    fake.createAccount = (created, options) => create.call(fake, created, created === address ? { ...options, ...change } : options);
    const result = await rig.fund();
    stopped(result, 'read_back_differs');
    assert.ok(result.text.includes(`The accounts are not as planned: ${named}.`), named);
    assert.match(result.text, /^ {2}DIFFERENT {3}/m);
    assert.equal(rig.state().actions[0].status, 'succeeded');
    assert.equal(rig.state().actions[0].accounts.same, false);
    refused(await rig.fund(), 'already_done');
    await refusedByTheRecord(rig, 'upload', 'funding_differs');
    assert.equal(fake.bankSent.length, 1);
  }
});

test('fund: a difference in the read-back is recorded and refuses the upload and the creation for good, also when the balance is right again', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const { fake } = rig;
  const { issuer } = rig.state().settings;
  const create = fake.createAccount;
  fake.createAccount = (created, options) =>
    create.call(fake, created, created === issuer ? { ...options, balance: '40000001' } : options);
  stopped(await rig.fund(), 'read_back_differs');
  const { accounts } = rig.state().actions[0];
  assert.deepEqual(accounts, {
    at: accounts.at,
    same: false,
    issuerStroops: '40000001',
    issuerControl: 'single_key',
    recipientStroops: '10000000',
  });

  fake.accounts.get(issuer).balance = '40000000';
  const recorded = rig.state();
  for (const command of ['upload', 'deploy']) await refusedByTheRecord(rig, command, 'funding_differs');
  const reconciled = await rig.reconcile(); // it does not read them again
  stopped(reconciled, 'read_back_differs');
  assert.match(reconciled.text, /DIFFERENT FROM THE PLAN: the balance of the issuer account is "4\.0000001 XLM", planned "4\.0000000 XLM"/);
  const looked = await rig.preflight();
  stopped(looked, 'not_ready');
  assert.match(looked.text, /Not ready: the two accounts that `fund` created were not as planned when they were read back\.$/m);
  assert.match(looked.text, /^By this state directory's record nothing more can be submitted from it: When the two accounts/m);
  assert.deepEqual(rig.state(), recorded);
  nothingSubmitted(rig);
});

test('fund: a read-back that could not be made refuses the upload and the creation, until reconciling has made and recorded it', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const { fake } = rig;
  fake.beforeSend = () => {
    fake.getLedgerEntries = () => {
      throw new Wanted();
    };
  };
  const result = await rig.fund();
  assert.equal(result.code, 1);
  assert.match(result.text, /the ledger could not be read/);
  delete fake.getLedgerEntries; // the class's own again
  fake.beforeSend = () => {};
  const [action] = rig.state().actions;
  assert.equal(action.status, 'succeeded');
  assert.equal(Object.hasOwn(action, 'accounts'), false);

  const early = await refusedByTheRecord(rig, 'upload', 'funding_not_read_back');
  assert.match(early.text, /Run `status --reconcile`/);
  await refusedByTheRecord(rig, 'deploy', 'funding_not_read_back');
  const shown = await rig.run('status');
  succeeded(shown);
  assert.match(shown.text, /its two accounts were not read back yet/);
  assert.match(shown.text, /^By this state directory's record nothing can be submitted from it now: The two accounts/m);
  const looked = await rig.preflight();
  stopped(looked, 'not_ready');
  assert.match(looked.text, /the two accounts that `fund` created were not read back: run `status --reconcile`/);

  fake.calls.length = 0;
  const reconciled = await rig.reconcile();
  succeeded(reconciled);
  assert.match(reconciled.text, /as planned {2}balance of the issuer account: "4\.0000000 XLM"/);
  assert.deepEqual([...new Set(fake.calls)].sort(), ['getLedgerEntries', 'getNetwork']);
  assert.equal(rig.state().actions[0].accounts.same, true);
  assert.equal(fake.bankSent.length, 1);
  succeeded(await rig.upload());
});

test('a state file with the earlier form of fund, which had no bytes, is refused whole by every command', async (t) => {
  const rig = await setUp(t, { upTo: 'upload' });
  const good = rig.state();
  const [{ at }, upload] = good.actions;
  const earlier = { n: 1, status: 'succeeded', at, step: 'fund', approval: null };
  const states = [
    [earlier],
    [{ ...earlier, friendbotHash: 'f'.repeat(64) }],
    [{ ...earlier, status: 'reserved' }],
    [earlier, upload],
  ].map((actions) => ({ ...good, actions }));
  await refusedUntouched(rig, states, 'state_unreadable');
});

test('a recorded fund in any form but the one the tool writes, or beside bytes that say something else, refuses the whole state file', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  const good = rig.state();
  const [fund] = good.actions;
  const { settings, recipient } = good;
  // `bare` has no bytes, and so nothing of what only a transaction in a ledger, or its read-back, leaves behind.
  const { unsignedXdr, hash, feeStroops, preparedAt, maxTime, ledger, closedAt, feeChargedStroops, accounts, ...bare } = fund;
  const stranger = Keypair.random().publicKey();
  /** Other bytes with their own right hash, so that nothing but the edited part is wrong. */
  const holding = (change) => {
    const envelope = xdr.TransactionEnvelope.fromXDR(unsignedXdr, 'base64');
    change(envelope.v1().tx());
    const bytes = envelope.toXDR('base64');
    return { ...fund, unsignedXdr: bytes, hash: new Transaction(bytes, PASSPHRASE.local).hash().toString('hex') };
  };
  const amountOf = (tx, index) => tx.operations()[index].body().createAccountOp();
  const funds = [
    ...[undefined, null, 0, 30_000_001, MAX_BUDGET_STROOPS + 1, '30000000', [30_000_000]].map((budgetStroops) => ({ ...fund, budgetStroops })),
    ...[undefined, null, stranger, settings.issuer, recipient, [fund.bank], 'G'].map((bank) => ({ ...fund, bank })),
    { ...fund, hash: 'e'.repeat(64) },
    { ...fund, feeStroops: 100 },
    { ...fund, preparedAt: preparedAt - 1 },
    { ...fund, maxTime: maxTime + 1 },
    { ...fund, unsignedXdr: rig.fake.bankSent[0] }, // signed
    { ...fund, unsignedXdr: 'AAAA' },
    { ...fund, note: 'one field more' },
    holding((tx) => tx.operations([...tx.operations()].reverse())),
    holding((tx) => tx.operations(tx.operations().slice(0, 1))),
    holding((tx) => tx.operations([...tx.operations(), tx.operations()[1]])),
    holding((tx) => amountOf(tx, 0).startingBalance(xdr.Int64.fromString('90000000000'))),
    holding((tx) => amountOf(tx, 1).startingBalance(xdr.Int64.fromString('10000001'))),
    holding((tx) => tx.memo(xdr.Memo.memoText('hello'))),
    // Without bytes nothing was signed: it can be open or have failed, and it is in no ledger.
    { ...bare, status: 'succeeded' },
    { ...bare, status: 'expired' },
    { ...bare, status: 'failed', ledger, closedAt },
    { ...bare, status: 'reserved', hash, feeStroops, preparedAt, maxTime },
    { ...bare, status: 'failed', budgetStroops: undefined },
    { ...bare, status: 'failed', bank: undefined },
    { ...bare, status: 'failed', feeChargedStroops },
    { ...bare, status: 'failed', accounts },
    { ...bare, status: 'reserved', accounts },
  ];
  const states = funds.map((action) => ({ ...good, actions: [action] }));
  states.push({ ...good, recipient: stranger }); // the bytes create another recipient's account
  await refusedUntouched(rig, states, 'state_unreadable');

  // The file as the tool wrote it is accepted, and so are the two forms without bytes.
  for (const action of [fund, { ...bare, status: 'reserved' }, { ...bare, status: 'failed' }]) {
    writeFileSync(join(rig.stateFolder, 'state.json'), JSON.stringify({ ...good, actions: [action] }));
    succeeded(await rig.run('status'));
  }
});

test('a charged fee or a read-back of the accounts in any form but the one the tool writes refuses the whole state file', async (t) => {
  const rig = await setUp(t, { upTo: 'upload' });
  const good = rig.state();
  const [fund, upload] = good.actions;
  const { accounts } = fund;
  const withAccounts = (change) => ({ ...fund, accounts: { ...accounts, ...change } });
  const funds = [
    ...[null, true, 'as planned', [], {}, [accounts]].map((entry) => ({ ...fund, accounts: entry })),
    withAccounts({ at: undefined }), // JSON leaves the field out
    withAccounts({ at: 'yesterday' }),
    withAccounts({ same: undefined }),
    withAccounts({ same: 'true' }),
    withAccounts({ same: 1 }),
    withAccounts({ same: false }), // beside numbers that are as planned
    withAccounts({ issuerStroops: '40000001' }), // called the same, and it is not
    withAccounts({ recipientStroops: '9999999' }),
    withAccounts({ issuerControl: 'other' }),
    withAccounts({ issuerStroops: 40_000_000 }),
    withAccounts({ issuerStroops: '040000000' }),
    withAccounts({ issuerStroops: '-1', same: false }),
    withAccounts({ issuerControl: 'not_created', same: false }),
    withAccounts({ recipientStroops: undefined }),
    withAccounts({ note: 'one field more' }),
    ...[null, '200', [200], 201, -1, 1.5].map((feeChargedStroops) => ({ ...fund, feeChargedStroops })),
  ];
  const { feeStroops } = upload;
  const uploads = [
    ...[null, String(feeStroops), feeStroops + 1, -1].map((feeChargedStroops) => ({ ...upload, feeChargedStroops })),
    { ...upload, status: 'expired', ledger: undefined, closedAt: undefined }, // nothing was charged for one that never landed
    { ...upload, status: 'reserved', ledger: undefined, closedAt: undefined },
    { ...upload, accounts }, // only `fund` has them
  ];
  const differing = withAccounts({ issuerStroops: '40000001', same: false });
  const notReadBack = { ...fund, accounts: undefined };
  const states = [
    ...funds.map((action) => [action]),
    ...uploads.map((action) => [fund, action]),
    [notReadBack, upload], // nothing follows a `fund` whose accounts were not read back, or differed
    [differing, upload],
  ].map((actions) => ({ ...good, actions }));
  await refusedUntouched(rig, states, 'state_unreadable');

  // Each of these is a form the tool writes.
  const noFee = { feeChargedStroops: undefined };
  for (const actions of [[fund], [notReadBack], [differing], [{ ...fund, ...noFee }, { ...upload, ...noFee }], [fund, { ...upload, feeChargedStroops: 0 }]]) {
    writeFileSync(join(rig.stateFolder, 'state.json'), JSON.stringify({ ...good, actions }));
    succeeded(await rig.run('status'));
  }
});

test('the budget bounds the issuer: a fee that does not fit above the locked minimum is refused before anything is reserved', async (t) => {
  const poor = await setUp(t, { upTo: 'keys' });
  succeeded(await poor.fund('--budget-stroops', '2000099')); // the last one given counts; the upload costs 2000100
  assert.equal(poor.fake.accounts.get(poor.state().settings.issuer).balance, '12000099');
  const early = await poor.preflight();
  stopped(early, 'not_ready');
  assert.match(early.text, /the issuer cannot pay for upload/);
  refused(await poor.upload(), 'balance');
  nothingSubmitted(poor);

  // The upload's 2000100 and the 200 of the bank's transaction, which count too. What is left does not pay for the creation.
  const exact = await setUp(t, { upTo: 'keys' });
  succeeded(await exact.fund('--budget-stroops', '2000300'));
  succeeded(await exact.upload());
  assert.equal(exact.fake.accounts.get(exact.state().settings.issuer).balance, String(12_000_300 - 1_999_100));
  refused(await exact.deploy(), 'balance');
  nothingSubmitted(exact, 1);
});

// ---------------------------------------------------------------- the sum of the fees

/** The one line about the fees, as `status` prints it, without a question to the ledger. */
async function feesLine(rig) {
  const asked = rig.fake.calls.length;
  const shown = await rig.run('status');
  succeeded(shown);
  assert.equal(rig.fake.calls.length, asked);
  const lines = shown.text.split('\n').filter((line) => line.startsWith('Fees counted so far'));
  assert.equal(lines.length, 1);
  return lines[0];
}

test("the fees are counted as the ledger charged them, the bank's included, and status and preflight print the sum", async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  assert.equal(
    await feesLine(rig),
    'Fees counted so far: 0 stroops (0.0000000 XLM). The ceiling is the budget, which `fund` will record. By step: none yet.'
  );
  const bound = 'The ceiling is the budget of 30000000 (3.0000000 XLM)';
  for (const [step, line] of [
    ['fund', `Fees counted so far: 200 stroops (0.0000200 XLM). ${bound}; 29999800 (2.9999800 XLM) are left. By step: fund 200 (charged).`],
    ['upload', `Fees counted so far: 1999300 stroops (0.1999300 XLM). ${bound}; 28000700 (2.8000700 XLM) are left. By step: fund 200 (charged), upload 1999100 (charged).`],
    ['deploy', `Fees counted so far: 3998400 stroops (0.3998400 XLM). ${bound}; 26001600 (2.6001600 XLM) are left. By step: fund 200 (charged), upload 1999100 (charged), deploy 1999100 (charged).`],
  ]) {
    succeeded(await rig[step]());
    assert.equal(await feesLine(rig), line);
    const looked = await rig.preflight();
    succeeded(looked);
    assert.ok(looked.text.split('\n').includes(line), step);
  }
  assert.deepEqual(rig.state().actions.map(({ feeStroops, feeChargedStroops }) => [feeStroops, feeChargedStroops]), [
    [200, 200],
    [2_000_100, 1_999_100],
    [2_000_100, 1_999_100],
  ]);
});

test('an open transaction counts with its maximum, one that expired with nothing, and one that failed on the ledger with what it was charged', async (t) => {
  const open = await withOpenUpload(t);
  assert.match(await feesLine(open), /^Fees counted so far: 2000300 stroops .* By step: fund 200 \(charged\), upload 2000100 \(its maximum\)\.$/);
  open.fake.secondsPerLedger = 200;
  succeeded(await open.reconcile());
  assert.equal(open.state().actions[1].status, 'expired');
  assert.match(await feesLine(open), /^Fees counted so far: 200 stroops .* upload 0 \(it never landed\)\.$/);

  const failed = await setUp(t, { upTo: 'fund' });
  failed.fake.onSend = 'fail';
  stopped(await failed.upload(), 'transaction_failed');
  assert.equal(failed.state().actions[1].feeChargedStroops, 1_999_100);
  assert.match(await feesLine(failed), /^Fees counted so far: 1999300 stroops .* upload 1999100 \(charged\)\.$/);

  // A `fund` that never had a transaction to send.
  const unsent = await setUp(t, { upTo: 'keys' });
  unsent.fake.friendbotDoes = 'refuse';
  stopped(await unsent.fund(), 'funding_not_sent');
  assert.match(await feesLine(unsent), /^Fees counted so far: 0 stroops .* By step: fund 0 \(it never landed\)\.$/);
});

test('a landed transaction whose answer has no readable fee is recorded without one and counts with its maximum', async (t) => {
  const landed = ({ status }) => status === 'SUCCESS';
  const cases = {
    'no result': (fake) => {
      fake.lookupAnswer = (answer) => ({ ...answer, resultXdr: undefined });
    },
    'a result that is none': (fake) => {
      fake.lookupAnswer = (answer) => (landed(answer) ? { ...answer, resultXdr: 'AAAA' } : answer);
    },
    'a fee above the maximum': (fake) => {
      fake.feeCharged = (tx) => Number(tx.fee) + 1;
    },
    'a fee below zero': (fake) => {
      fake.feeCharged = () => -1;
    },
    'an error in the place of the second answer': (fake) => {
      let answers = 0; // the first one establishes the outcome, the second one is asked for the fee
      fake.lookupAnswer = (answer) => {
        if (landed(answer) && (answers += 1) === 2) throw new Wanted();
        return answer;
      };
    },
  };
  for (const [what, change] of Object.entries(cases)) {
    const rig = await setUp(t, { upTo: 'fund' });
    change(rig.fake);
    succeeded(await rig.upload());
    const [, upload] = rig.state().actions;
    assert.equal(upload.status, 'succeeded', what);
    assert.equal(Object.hasOwn(upload, 'feeChargedStroops'), false, what);
    assert.match(await feesLine(rig), /^Fees counted so far: 2000300 stroops .* upload 2000100 \(its maximum\)\.$/, what);
  }

  // The two ends of what is believed: nothing, and the whole maximum.
  for (const [charged, counted] of [[() => 0, 0], [(tx) => Number(tx.fee), 2_000_100]]) {
    const rig = await setUp(t, { upTo: 'fund' });
    rig.fake.feeCharged = charged;
    succeeded(await rig.upload());
    assert.equal(rig.state().actions[1].feeChargedStroops, counted);
  }
});

test('a fee that does not fit what is left of the budget is refused, whatever the issuer account holds: nothing is reserved', async (t) => {
  // It would fit the issuer's balance alone; with the 200 of the bank's transaction it is one stroop too much.
  const tight = await setUp(t, { upTo: 'keys' });
  succeeded(await tight.fund('--budget-stroops', '2000299'));
  const early = await tight.preflight();
  stopped(early, 'not_ready');
  assert.match(early.text, /Not ready: upload does not fit what is left of the budget\.$/m);
  const refusal = await tight.upload();
  refused(refusal, 'fee_budget');
  assert.match(refusal.text, /The fees counted so far are 200 stroops, and this one could reach 2000100\./);
  nothingSubmitted(tight);

  // Somebody pays into the issuer account after the upload. The creation is still bounded by the budget.
  const rich = await setUp(t, { upTo: 'keys' });
  succeeded(await rich.fund('--budget-stroops', '3000000'));
  succeeded(await rich.upload());
  rich.fake.accounts.get(rich.state().settings.issuer).balance = '100000000000';
  const looked = await rich.preflight();
  stopped(looked, 'not_ready');
  assert.match(looked.text, /Not ready: creation does not fit what is left of the budget\.$/m); // the upload is in the sum already
  const before = rich.state();
  refused(await rich.deploy(), 'fee_budget');
  assert.deepEqual(rich.state(), before);
  nothingSubmitted(rich, 1);

  // The same creation, once it costs so little that it fits exactly: 200, 1999100 and 1000700.
  rich.fake.resourceFee = 1_000_601;
  refused(await rich.deploy(), 'fee_budget');
  rich.fake.resourceFee = 1_000_600;
  succeeded(await rich.deploy());
});

test('one ceiling for all of the setup\'s fees: the creation may bid what the first two leave of it, and one stroop more is not sent', async (t) => {
  // The first two are charged 200 and 1999100, so 2000099 are left. The creation would bid 2000100.
  const rig = await setUp(t, { upTo: 'upload', keys: ['--most-setup-stroops', '3999399'] });
  assert.equal(rig.state().mostSetupStroops, 3_999_399);
  const early = await rig.preflight(); // neither this nor the next one names the ceiling: it is in the state file
  stopped(early, 'not_ready');
  assert.match(early.text, /ABOVE the ceiling of 2000099/);
  const before = rig.state();
  for (const later of [[], ['--most-setup-stroops', '60000200']]) { // a higher one that is given later raises nothing
    const refusal = await rig.deploy(...later);
    refused(refusal, 'setup_ceiling');
    assert.match(refusal.text, /The fees counted so far are 1999300 stroops, and this one could reach 2000100\. Together that is above the ceiling of 3999399 /);
    assert.deepEqual(rig.state(), before);
  }
  nothingSubmitted(rig, 1);
  rig.fake.resourceFee = 1_999_999; // and 100 for inclusion: exactly what is left
  succeeded(await rig.deploy());
});

test('that ceiling can be given to a later step too, and holds from then on; below the bank\'s own fee nothing is asked of Friendbot', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  assert.equal('mostSetupStroops' in rig.state(), false);
  refused(await rig.upload('--most-setup-stroops', '2000299'), 'setup_ceiling'); // 200 and 2000100 are one more
  refused(await rig.upload(), 'setup_ceiling');
  assert.equal(rig.state().mostSetupStroops, 2_000_299);
  nothingSubmitted(rig);

  const low = await setUp(t, { upTo: 'keys', keys: ['--most-setup-stroops', '199'] });
  refused(await low.fund(), 'setup_ceiling');
  assert.deepEqual([low.fake.friendbotAsked, low.state().actions], [0, []]);

  const wrong = await setUp(t);
  for (const most of ['0', '1.5', 'much', String(MAX_BUDGET_STROOPS + 1)]) refused(await wrong.keys('--most-setup-stroops', most), 'usage');
  assert.equal(existsSync(wrong.stateFolder), false);
});

test('that ceiling can be recorded by itself, under the lock and only ever lower, and `fund` without the option is held to it', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const before = rig.state();
  const lock = join(rig.stateFolder, 'lock');
  writeFileSync(lock, '1\n', { mode: 0o600 });
  await assert.rejects(holdMostSetupStroops(rig.stateFolder, 199), { code: 'locked' });
  assert.deepEqual(rig.state(), before);
  rmSync(lock);
  for (const [given, recorded] of [[5_000, 5_000], [199, 199], [60_000_200, 199]]) {
    await holdMostSetupStroops(rig.stateFolder, given);
    assert.deepEqual(rig.state(), { ...before, mostSetupStroops: recorded });
  }
  await assert.rejects(holdMostSetupStroops(rig.stateFolder, 0), { code: 'usage' });
  assert.equal(existsSync(lock), false);
  refused(await rig.fund(), 'setup_ceiling');
  assert.deepEqual([rig.fake.friendbotAsked, rig.fake.calls, rig.state().actions], [0, [], []]);
});

test('the made-up finished setup of other tests is one that the tool itself believes, and what the tool refuses in it, readSetup refuses too', async (t) => {
  const folder = realpathSync((await setUp(t)).folder);
  let made = 0;
  const read = async (change) => {
    const dir = join(folder, `chain-${(made += 1)}`);
    const written = writeFinishedSetup(dir, { change });
    const lines = [];
    const code = await main(['status', '--state', dir], { env: {}, record: RECORD, print: (line) => lines.push(String(line)) });
    let finished = null;
    try {
      finished = readSetup(dir);
    } catch (error) {
      assert.match(error.message, /^The rig's Testnet settings: .+\. Nothing is started$/);
    }
    return { dir, written, code, text: lines.join('\n'), finished };
  };
  const good = await read();
  succeeded(good);
  const { written: { state, collection }, finished } = good;
  assert.deepEqual([finished.collection, finished.countedStroops], [collection, 200 + 15_200_000 + 420_000]);
  assert.deepEqual(recordedSetup(good.dir), {
    collection, issuer: state.settings.issuer, steps: ['fund', 'upload', 'deploy'], bidStroops: [200, 16_700_000, 500_000],
    countedStroops: finished.countedStroops, mostSetupStroops: null,
  });

  const another = Keypair.random().publicKey();
  const changes = [
    ...[0, 1, 2].flatMap((index) => [
      { hash: undefined }, { hash: 'a'.repeat(64) }, { unsignedXdr: undefined }, { unsignedXdr: state.actions[index].unsignedXdr }, // of another setup
      { feeStroops: state.actions[index].feeStroops + 1 }, { maxTime: 1 }, { preparedAt: 1 }, { ledger: undefined }, { closedAt: undefined },
      { at: 'yesterday' }, { n: 9 }, { approval: ' ' }, { note: 'one field more' },
    ].map((change) => (all) => Object.assign(all.actions[index], change))),
    (all) => { all.actions[0].bank = another; },
    (all) => { all.actions[0].budgetStroops -= 1; },
    (all) => { all.actions[0].accounts = undefined; },
    (all) => { all.actions[0].accounts.issuerStroops = '1'; },
    (all) => { all.recipient = another; },
    (all) => { all.settings.issuer = another; },
    (all) => { all.settings.name = 'Another name'; },
    (all) => { all.settings.salt = 'b'.repeat(64); },
    (all) => { all.settings.wasmSha256 = 'b'.repeat(64); },
    (all) => { all.maxTransactions = 4; },
    (all) => { all.mostSetupStroops = '3'; },
    (all) => { all.readBack = { same: true }; },
  ];
  for (const change of changes) {
    const { code, text: said, finished: believed } = await read(change);
    assert.deepEqual([code, believed], [2, null], `${change}\n${said}`);
  }
});

test('preflight: before fund neither account has to exist, and it says what fund will create', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const { settings, recipient } = rig.state();
  const before = await rig.preflight();
  succeeded(before);
  assert.ok(before.text.includes(`Issuer ${settings.issuer}: no such account yet. \`fund\` creates it with an exact balance`));
  assert.ok(before.text.includes(`Recipient ${recipient}: no such account yet. \`fund\` creates it in the same transaction.`));
  assert.equal(rig.fake.friendbotAsked, 0);

  succeeded(await rig.fund());
  const after = await rig.preflight();
  succeeded(after);
  assert.ok(after.text.includes(`Issuer ${settings.issuer}: exists, 4.0000000 XLM, its own key only.`));
  assert.ok(after.text.includes(`Recipient ${recipient}: exists, 1.0000000 XLM.`));
});

// ---------------------------------------------------------------- upload

test('upload: written down unsigned before it is signed, sent once, read back, never repeated', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  let recorded;
  rig.fake.beforeSend = () => {
    recorded = rig.state().actions.at(-1);
  };
  const result = await rig.upload();
  succeeded(result);
  assert.match(result.text, new RegExp(`Read back: the program with SHA-256 ${RECORD.sha256} is on the ledger`));

  const sent = new Transaction(rig.fake.sent[0], PASSPHRASE.local);
  assert.equal(recorded.status, 'reserved');
  assert.equal(recorded.hash, sent.hash().toString('hex'));
  assert.deepEqual(new Transaction(recorded.unsignedXdr, PASSPHRASE.local).signatures, []);
  assert.equal(recorded.maxTime, recorded.preparedAt + 90);
  assert.deepEqual(sent.timeBounds, { minTime: '0', maxTime: String(recorded.maxTime) });

  const action = rig.state().actions[1];
  const landed = rig.fake.transactions.get(recorded.hash);
  assert.deepEqual([action.status, action.ledger], ['succeeded', landed.ledger]);
  assert.equal(action.closedAt, new Date(Number(landed.createdAt) * 1000).toISOString());

  refused(await rig.upload(), 'already_done');
  nothingSubmitted(rig, 1);
});

test('upload: refused when an account does not hold exactly what fund gave it, with nothing reserved or sent and the step not used up', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  const { fake } = rig;
  const { settings, recipient } = rig.state();
  const before = rig.state();
  for (const [address, planned, named, others] of [
    [settings.issuer, '40000000', 'the balance of the issuer account is', ['40000001', '39999999']],
    [recipient, '10000000', 'the balance of the recipient account is', ['10000001', '9999999']],
  ]) {
    const account = fake.accounts.get(address);
    for (const balance of others) {
      account.balance = balance;
      const result = await rig.upload();
      refused(result, 'accounts_changed');
      assert.ok(result.text.includes(`The two accounts are not what \`fund\` made them: ${named}`), balance);
      assert.match(result.text, /This is a stop\. Anybody can pay test XLM into an account, so report it: what follows is a decision by the owner\./);
    }
    account.balance = planned;
  }
  const gone = fake.accounts.get(recipient);
  fake.accounts.delete(recipient);
  const missing = await rig.upload();
  refused(missing, 'accounts_changed');
  assert.match(missing.text, /one of them does not exist any more/);
  fake.accounts.set(recipient, gone);
  assert.deepEqual(rig.state(), before);
  nothingSubmitted(rig);

  // With both as they were the step is still there. The creation has no such look, and says what the issuer holds.
  succeeded(await rig.upload());
  fake.accounts.get(settings.issuer).balance = '50000000';
  const created = await rig.deploy();
  succeeded(created);
  assert.match(created.text, /^The issuer holds 5\.0000000 XLM\. For information only/m);
});

test('upload: refused when the program is on the ledger already, without a record of it', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  rig.fake.programs.set(RECORD.sha256, WASM);
  refused(await rig.upload(), 'already_uploaded');
  await refusedByTheRecord(rig, 'deploy', 'out_of_order');
  nothingSubmitted(rig);
});

/** What `upload --again-if-there` prints when the program is there, and only then. */
const UPLOADED_AGAIN =
  "The program is on this ledger already (anybody's upload of the same file has this effect). It is uploaded again from " +
  'this account, so that this setup has an upload of its own on record; the ledger keeps one copy.';

test('upload --again-if-there: a program that is on the ledger is uploaded once more, recorded and read back, and deploy follows', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  rig.fake.programs.set(RECORD.sha256, WASM);
  let recorded;
  rig.fake.beforeSend = () => {
    recorded = rig.state().actions.at(-1);
  };
  const result = await rig.upload('--again-if-there');
  succeeded(result);
  assert.equal(result.text.split('\n').filter((line) => line === UPLOADED_AGAIN).length, 1);
  assert.match(result.text, new RegExp(`Read back: the program with SHA-256 ${RECORD.sha256} is on the ledger`));

  // Exactly as a first upload: written down unsigned before it is signed, sent once, and found on the ledger.
  assert.deepEqual([recorded.step, recorded.status], ['upload', 'reserved']);
  assert.deepEqual(new Transaction(recorded.unsignedXdr, PASSPHRASE.local).signatures, []);
  assert.equal(new Transaction(rig.fake.sent[0], PASSPHRASE.local).hash().toString('hex'), recorded.hash);
  const action = rig.state().actions[1];
  assert.deepEqual([action.step, action.status, action.ledger], ['upload', 'succeeded', rig.fake.transactions.get(recorded.hash).ledger]);
  assert.equal(rig.fake.programs.size, 1);
  nothingSubmitted(rig, 1);

  // The word gives no second upload of this account's own.
  const calls = rig.fake.calls.length;
  refused(await rig.upload('--again-if-there'), 'already_done');
  refused(await rig.upload(), 'already_done');
  assert.equal(rig.fake.calls.length, calls);
  nothingSubmitted(rig, 1);

  succeeded(await rig.deploy());
  assert.equal(rig.state().readBack.same, true);
  nothingSubmitted(rig, 2);
});

/** Somebody else uploaded the program, and its entry lives until a ledger that no other entry of the fake has. */
function uploadedBySomebodyElse({ fake }) {
  fake.programs.set(RECORD.sha256, WASM);
  fake.programsLiveUntil.set(RECORD.sha256, 7_654_321);
}

/**
 * The upload that is recorded here is a second one as the ledger takes it: its bytes let it read the program's key and
 * write nothing, nothing was written, the program lives exactly as long as before, the fee was charged, and what the
 * ledger's result carries is made of the program's hash.
 */
function wroteNothing(rig) {
  const { fake } = rig;
  const { unsignedXdr, status, hash, feeStroops, feeChargedStroops } = rig.state().actions[1];
  const resources = xdr.TransactionEnvelope.fromXDR(unsignedXdr, 'base64').v1().tx().ext().sorobanData().resources();
  const keys = (list) => list.map((key) => key.toXDR('base64'));
  assert.deepEqual(keys(resources.footprint().readOnly()), [programKeyOf(sha256(WASM)).toXDR('base64')]);
  assert.deepEqual(keys(resources.footprint().readWrite()), []);
  assert.equal(resources.writeBytes(), 0);
  assert.deepEqual([fake.programsWritten, fake.programs.size, fake.programsLiveUntil.get(RECORD.sha256)], [[], 1, 7_654_321]);
  assert.deepEqual([status, feeStroops, feeChargedStroops], ['succeeded', 500_100, 499_100]); // a quarter of a first one's 2,000,000
  const [only] = xdr.TransactionResult.fromXDR(fake.transactions.get(hash).resultXdr, 'base64').result().results();
  const carried = only.tr().invokeHostFunctionResult().success().toString('hex');
  assert.equal(carried, hashOfReturned(xdr.ScVal.scvBytes(sha256(WASM))).toString('hex'));
}

test('upload --again-if-there: with an answer that only reads the program and writes nothing, every look passes, to the end of the setup', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  uploadedBySomebodyElse(rig);
  const before = await rig.preflight();
  succeeded(before);
  assert.match(before.text, /Upload, simulated now: at most 500100 stroops .*\n.* 0 bytes read, 0 bytes written\.$/m);

  const result = await rig.upload('--again-if-there');
  succeeded(result);
  assert.match(result.text, new RegExp(`^Read back: the program with SHA-256 ${RECORD.sha256} is on the ledger, until ledger 7654321\\.$`, 'm'));
  wroteNothing(rig);
  for (const look of [await rig.run('status'), await rig.reconcile(), await rig.preflight(), await rig.deploy(), await rig.reconcile()]) succeeded(look);
  const { hash } = rig.state().actions[1];
  const verified = await rig.run('verify', '1', ...rig.rpc, '--tx', hash);
  succeeded(verified);
  assert.ok(verified.text.includes(`Transaction ${hash}: success`));
  assert.equal(rig.state().readBack.same, true);
  wroteNothing(rig);
  nothingSubmitted(rig, 2);
});

test('upload --again-if-there: an outcome that was lost is found by status --reconcile, although nothing was written, and deploy follows', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  const { fake, timing } = rig;
  uploadedBySomebodyElse(rig);
  timing.patienceMs = 20;
  fake.beforeSend = () => {
    fake.unreadable = true;
  };
  unknown(await rig.upload('--again-if-there'));
  assert.equal(rig.state().actions[1].status, 'reserved');
  fake.unreadable = false;
  fake.beforeSend = () => {};
  timing.patienceMs = 20_000;
  succeeded(await rig.reconcile());
  wroteNothing(rig);
  succeeded(await rig.deploy());
  nothingSubmitted(rig, 2);
});

test('upload: a simulation that refuses stops it before the reservation and before the key is read; nothing is recorded, signed or sent', async (t) => {
  const refusal = { latestLedger: 1, error: 'HostError: Error(Storage, ExceededLimit)\n\nEvent log: more' };
  for (const words of [[], ['--again-if-there']]) {
    const rig = await setUp(t, { upTo: 'fund' });
    const { fake, stateFolder } = rig;
    if (words.length > 0) uploadedBySomebodyElse(rig);
    const [state, key] = ['state.json', 'issuer.key'].map((name) => readFileSync(join(stateFolder, name), 'utf8'));
    // The key file holds no key now. A command that read it before the simulation answered would end with `issuer_key`.
    writeFileSync(join(stateFolder, 'issuer.key'), 'no key\n');
    fake.simulateTransaction = () => refusal;
    fake.calls.length = 0;
    const result = await rig.upload(...words);
    refused(result, 'simulation_refused');
    assert.match(result.text, /Error\(Storage, ExceededLimit\)/);
    assert.doesNotMatch(result.text, /Reserved|Signed|Event log/);
    assert.equal(readFileSync(join(stateFolder, 'state.json'), 'utf8'), state, 'the record is as it was, its count too');
    assert.deepEqual(readdirSync(stateFolder).sort(), ['issuer.key', 'recipient.key', 'state.json']);
    assert.ok(fake.calls.every((method) => READS.includes(method)));
    nothingSubmitted(rig);

    // The step is not used up: with a simulation that answers, and the key, it is sent.
    delete fake.simulateTransaction; // the class's own again
    writeFileSync(join(stateFolder, 'issuer.key'), key);
    succeeded(await rig.upload(...words));
    nothingSubmitted(rig, 1);
  }

  // The other half of the order: once the simulation has answered, the reservation is on the disk before the key is read.
  const rig = await setUp(t, { upTo: 'fund' });
  writeFileSync(join(rig.stateFolder, 'issuer.key'), 'no key\n');
  const late = await rig.upload();
  refused(late, 'issuer_key');
  assert.match(late.text, /^Reserved transaction 2 /m);
  assert.deepEqual(rig.state().actions.map(({ step, status }) => [step, status]), [['fund', 'succeeded'], ['upload', 'reserved']]);
  assert.deepEqual(rig.fake.sent, []);
});

test('upload --again-if-there: the ceiling, the accounts and the order hold as for a first upload', async (t) => {
  const early = await setUp(t, { upTo: 'keys' });
  early.fake.programs.set(RECORD.sha256, WASM);
  refused(await early.upload('--again-if-there'), 'out_of_order');
  assert.deepEqual(early.fake.calls, []);

  const rig = await setUp(t, { upTo: 'fund' });
  rig.fake.programs.set(RECORD.sha256, WASM);
  rig.fake.resourceFee = 5_000; // a quarter of it for one that is there already, and 100 for inclusion
  refused(await rig.upload('--again-if-there', '--max-fee-stroops', '1349'), 'fee_over_ceiling');
  const account = rig.fake.accounts.get(rig.state().recipient);
  const planned = account.balance;
  account.balance = '10000001';
  refused(await rig.upload('--again-if-there'), 'accounts_changed');
  account.balance = planned;
  nothingSubmitted(rig);

  // An upload of its own that failed is used up, whatever the ledger holds.
  rig.fake.onSend = 'fail';
  stopped(await rig.upload('--again-if-there'), 'transaction_failed');
  rig.fake.onSend = 'apply';
  refused(await rig.upload('--again-if-there'), 'step_used');
  nothingSubmitted(rig, 1);
});

test('upload --again-if-there: with no program on the ledger it is an ordinary upload, and says nothing of another', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  const result = await rig.upload('--again-if-there');
  succeeded(result);
  assert.doesNotMatch(result.text, /on this ledger already|uploaded again/);
  assert.deepEqual([rig.state().actions[1].status, rig.state().actions[1].feeStroops], ['succeeded', 2_000_100]);
  assert.deepEqual(rig.fake.programsWritten, [RECORD.sha256]);
  nothingSubmitted(rig, 1);
  succeeded(await rig.deploy());
});

test('--again-if-there is a word of upload alone, and takes no value: every other command refuses it before anything is asked', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  const again = '--again-if-there';
  for (const result of [
    await rig.keys(again),
    await rig.run('plan', ...rig.program, again),
    await rig.preflight(again),
    await rig.fund(again),
    await rig.deploy(again),
    await rig.run('verify', '1', ...rig.rpc, again),
    await rig.run('status', again),
    await rig.run('status', '--reconcile', ...rig.rpc, again),
    await rig.upload(`${again}=yes`),
    await rig.upload(again, 'yes'),
  ]) {
    refused(result, 'usage');
  }
  assert.deepEqual(rig.fake.calls, []);
  assert.equal(rig.fake.friendbotAsked, 0);
  assert.deepEqual(rig.state().actions, []);
});

test('the fee ceiling is compared with the total fee, before anything is reserved', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  rig.fake.resourceFee = 5_000; // and 100 for inclusion
  refused(await rig.upload('--max-fee-stroops', '5099'), 'fee_over_ceiling');
  rig.fake.resourceFee = MAX_FEE_STROOPS;
  refused(await rig.upload(), 'fee_over_ceiling');
  rig.fake.resourceFee = 5_000_000_000; // more than an envelope can carry
  refused(await rig.upload(), 'fee_over_ceiling');
  nothingSubmitted(rig);
  rig.fake.resourceFee = 5_000;
  succeeded(await rig.upload('--max-fee-stroops', '5100'));
  assert.equal(rig.state().actions[1].feeStroops, 5_100);
});

test('the number of submissions is limited for the whole state directory, Friendbot included', async (t) => {
  const rig = await setUp(t, { upTo: 'upload', keys: ['--max-transactions', '2'] });
  await refusedByTheRecord(rig, 'deploy', 'transaction_limit');
  nothingSubmitted(rig, 1);

  const funded = await setUp(t, { upTo: 'fund', keys: ['--max-transactions', '1'] });
  await refusedByTheRecord(funded, 'upload', 'transaction_limit');
  nothingSubmitted(funded);

  // A submission that came to nothing counts as well. Its step is refused before the count is looked at.
  const failed = await setUp(t, { upTo: 'fund', keys: ['--max-transactions', '2'] });
  failed.fake.onSend = 'fail';
  stopped(await failed.upload(), 'transaction_failed');
  assert.match((await failed.run('status')).text, /Submissions: 2 of at most 2\./);
  await refusedByTheRecord(failed, 'upload', 'step_used');
  nothingSubmitted(failed, 1);
});

test('an upload is refused when the issuer is missing or not a plain account, and, after one upload has succeeded, a creation when it is not a plain account or too poor; no refusal submits anything', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  const { issuer } = rig.state().settings;
  rig.fake.accounts.delete(issuer); // as after a reset of the network
  refused(await rig.upload(), 'issuer_missing');
  rig.fake.createAccount(issuer, { signers: [furtherSigner()] });
  refused(await rig.upload(), 'issuer_not_plain');
  nothingSubmitted(rig);

  rig.fake.createAccount(issuer, { balance: '40000000' }); // exactly what `fund` gave it
  succeeded(await rig.upload());
  rig.fake.createAccount(issuer, { signers: [furtherSigner()] });
  refused(await rig.deploy(), 'issuer_not_plain');
  rig.fake.createAccount(issuer, { balance: '2000099' });
  refused(await rig.deploy(), 'balance');
  nothingSubmitted(rig, 1);
});

test('a simulation that adds an authorization or fails is refused', async (t) => {
  const rig = await setUp(t, { upTo: 'upload' });
  const honest = rig.fake.authorize.create;
  const byAddress = (args) => {
    const entry = authorization(args);
    entry.credentials(
      xdr.SorobanCredentials.sorobanCredentialsAddress(
        new xdr.SorobanAddressCredentials({
          address: new Address(rig.state().settings.issuer).toScAddress(),
          nonce: new xdr.Int64(1),
          signatureExpirationLedger: 9_000,
          signature: xdr.ScVal.scvVoid(),
        })
      )
    );
    return [entry];
  };
  const answers = [
    () => [],
    (args) => [authorization(args), authorization(args)],
    (args) => [authorization(args, [authorization(args).rootInvocation()])],
    (args) => {
      const other = xdr.CreateContractArgsV2.fromXDR(args.toXDR());
      other.constructorArgs([text('something else')]);
      return [authorization(other)];
    },
    byAddress,
  ];
  for (const create of answers) {
    rig.fake.authorize.create = create;
    refused(await rig.deploy(), 'not_the_planned_transaction');
  }
  nothingSubmitted(rig, 1);

  rig.fake.authorize.create = honest;
  rig.fake.simulateTransaction = () => ({ latestLedger: 1, error: 'HostError: Error(Contract, #3)\n\nEvent log: more' });
  const failing = await rig.deploy();
  refused(failing, 'simulation_refused');
  assert.match(failing.text, /Error\(Contract, #3\)/);
  assert.doesNotMatch(failing.text, /Event log/);
  nothingSubmitted(rig, 1);
});

test('inspect: bytes that are anything but the planned unsigned transaction are refused', async (t) => {
  const rig = await setUp(t, { upTo: 'upload' });
  const { settings, actions } = rig.state();
  const { unsignedXdr, hash, feeStroops, maxTime } = actions[1];
  const planned = Operation.uploadContractWasm({ wasm: WASM });
  assert.deepEqual(inspect(unsignedXdr, planned, settings), { hash, feeStroops, maxTime });

  const edited = (change) => {
    const envelope = xdr.TransactionEnvelope.fromXDR(unsignedXdr, 'base64');
    change(envelope.v1().tx());
    return envelope.toXDR('base64');
  };
  const wrong = { code: 'not_the_planned_transaction' };
  for (const bytes of [
    rig.fake.sent[0], // the same transaction, signed
    `${unsignedXdr}\n`,
    edited((tx) => tx.memo(xdr.Memo.memoText('hello'))),
    edited((tx) => tx.cond(xdr.Preconditions.precondNone())),
    edited((tx) => tx.ext(new xdr.TransactionExt(0))),
    edited((tx) => tx.operations([...tx.operations(), ...tx.operations()])),
  ]) {
    assert.throws(() => inspect(bytes, planned, settings), wrong);
  }
  const otherProgram = Operation.uploadContractWasm({ wasm: Buffer.from('another program') });
  assert.throws(() => inspect(unsignedXdr, otherProgram, settings), wrong);
  const otherIssuer = { ...settings, issuer: Keypair.random().publicKey() };
  assert.throws(() => inspect(unsignedXdr, planned, otherIssuer), wrong);
});

// ---------------------------------------------------------------- finding out what happened

test('a reply lost after a send that did land: found by its hash, recorded once, not sent again', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  rig.fake.loseReply = true;
  const result = await rig.upload();
  succeeded(result);
  assert.match(result.text, /The RPC said: no answer/);
  assert.equal(rig.state().actions.filter(({ step }) => step === 'upload').length, 1);
  assert.equal(rig.state().actions[1].status, 'succeeded');
  nothingSubmitted(rig, 1);
});

test('an unknown outcome stops everything that submits, until reconciling has established it', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  rig.timing.patienceMs = 20;
  rig.fake.beforeSend = () => {
    rig.fake.unreadable = true;
  };
  unknown(await rig.upload());
  refused(await rig.upload(), 'unresolved_outcome');
  refused(await rig.deploy(), 'unresolved_outcome');
  unknown(await rig.reconcile());
  const shown = await rig.run('status');
  succeeded(shown);
  assert.match(shown.text, /2\. upload: OUTCOME UNKNOWN/);

  rig.fake.unreadable = false;
  rig.fake.beforeSend = () => {};
  succeeded(await rig.reconcile());
  assert.equal(rig.state().actions[1].status, 'succeeded');
  nothingSubmitted(rig, 1);
  succeeded(await rig.deploy());
});

test('an answer about another transaction is doubt, not an outcome', async (t) => {
  const other = new TransactionBuilder(new Account(Keypair.random().publicKey(), '1'), {
    fee: '100',
    networkPassphrase: PASSPHRASE.local,
    timebounds: { minTime: 0, maxTime: 0 },
  })
    .addOperation(Operation.bumpSequence({ bumpTo: '9' }))
    .build();
  const about = (answer, over) => ({
    ...answer,
    status: 'SUCCESS',
    ledger: answer.latestLedger,
    createdAt: answer.latestLedgerCloseTime,
    envelopeXdr: other.toXDR(),
    ...over,
  });
  const answers = [
    (answer) => about(answer),
    (answer) => about(answer, { status: 'FAILED' }),
    (answer) => about(answer, { txHash: other.hash().toString('hex') }),
    (answer) => about(answer, { envelopeXdr: undefined }),
    (answer) => ({ ...answer, txHash: other.hash().toString('hex') }), // "not found", about something else
  ];
  for (const lookupAnswer of answers) {
    const rig = await setUp(t, { upTo: 'fund' });
    rig.timing.patienceMs = 20;
    rig.fake.onSend = 'swallow';
    rig.fake.lookupAnswer = lookupAnswer;
    jumpPastValidity(rig.fake);
    unknown(await rig.upload());
    assert.equal(rig.state().actions[1].status, 'reserved');
    refused(await rig.upload(), 'unresolved_outcome');
    nothingSubmitted(rig, 1);
  }
});

test('a transaction expires by the clock of the ledger only, strictly after its latest valid time', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  rig.timing.patienceMs = 20;
  rig.fake.onSend = 'swallow';
  // The ledger's clock stands at the latest valid time. This computer's clock is years past it.
  rig.fake.beforeSend = () => {
    rig.fake.clockRuns = false;
    rig.fake.closedAt = rig.state().actions[1].maxTime;
  };
  unknown(await rig.upload());
  unknown(await rig.reconcile());

  rig.fake.ledger += 1;
  rig.fake.closedAt += 1;
  succeeded(await rig.reconcile());
  assert.equal(rig.state().actions[1].status, 'expired');

  // The expiry is established, and the step stays used up: it is not sent again, although it would land now.
  rig.fake.onSend = 'apply';
  rig.fake.beforeSend = () => {};
  await refusedByTheRecord(rig, 'upload', 'step_used');
  nothingSubmitted(rig, 1);
  assert.deepEqual(rig.state().actions.map(({ n, step, status }) => [n, step, status]), [
    [1, 'fund', 'succeeded'],
    [2, 'upload', 'expired'],
  ]);
});

test('the same run reports an expiry and a rejected send; "not found" needs an RPC that remembers far enough', async (t) => {
  for (const onSend of ['swallow', 'reject']) {
    const rig = await setUp(t, { upTo: 'fund' });
    rig.fake.onSend = onSend;
    jumpPastValidity(rig.fake);
    stopped(await rig.upload(), 'transaction_expired');
    assert.equal(rig.state().actions[1].status, 'expired');
    await refusedByTheRecord(rig, 'upload', 'step_used');
    nothingSubmitted(rig, 1);
  }

  const rig = await setUp(t, { upTo: 'fund' });
  rig.timing.patienceMs = 20;
  rig.fake.onSend = 'swallow';
  rig.fake.beforeSend = () => {
    rig.fake.secondsPerLedger = 200;
    rig.fake.oldestClosedAt = rig.state().actions[1].preparedAt + 1;
  };
  const result = await rig.upload();
  unknown(result);
  assert.match(result.text, /rpc_history_too_short/);
  assert.equal(rig.state().actions[1].status, 'reserved');
});

test('a transaction that failed on the ledger is recorded as failed and stops the run', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  rig.fake.onSend = 'fail';
  stopped(await rig.upload(), 'transaction_failed');
  const action = rig.state().actions[1];
  assert.equal(action.status, 'failed');
  assert.equal(action.ledger, rig.fake.transactions.get(action.hash).ledger);
  assert.equal(rig.fake.programs.size, 0);
  await refusedByTheRecord(rig, 'upload', 'step_used');
  nothingSubmitted(rig, 1);
});

// ---------------------------------------------------------------- one fixed order, each step once

test('after a failed upload nothing more is sent: the upload is used up and the creation is out of order', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  rig.fake.onSend = 'fail';
  stopped(await rig.upload(), 'transaction_failed');
  rig.fake.onSend = 'apply'; // from here on the ledger itself would take either
  const again = await refusedByTheRecord(rig, 'upload', 'step_used');
  assert.match(again.text, /`upload` was reserved once in this state directory and ended as failed/);
  rig.fake.programs.set(RECORD.sha256, WASM);
  const next = await refusedByTheRecord(rig, 'deploy', 'out_of_order');
  assert.match(next.text, /`upload` comes before it and ended here as failed/);
  nothingSubmitted(rig, 1);
});

test('after an expired upload nothing more is sent: the upload is used up and the creation is out of order', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  rig.fake.onSend = 'swallow';
  jumpPastValidity(rig.fake);
  stopped(await rig.upload(), 'transaction_expired');
  rig.fake.onSend = 'apply'; // from here on the ledger itself would take either
  const again = await refusedByTheRecord(rig, 'upload', 'step_used');
  assert.match(again.text, /`upload` was reserved once in this state directory and ended as expired/);
  rig.fake.programs.set(RECORD.sha256, WASM);
  const next = await refusedByTheRecord(rig, 'deploy', 'out_of_order');
  assert.match(next.text, /`upload` comes before it and ended here as expired/);
  nothingSubmitted(rig, 1);
});

test('after a failed creation nothing more is sent: the creation is used up', async (t) => {
  const rig = await setUp(t, { upTo: 'upload' });
  rig.fake.onSend = 'fail';
  stopped(await rig.deploy(), 'transaction_failed');
  assert.equal(rig.fake.contracts.size, 0);
  rig.fake.onSend = 'apply';
  const again = await refusedByTheRecord(rig, 'deploy', 'step_used');
  assert.match(again.text, /`deploy` was reserved once in this state directory and ended as failed/);
  nothingSubmitted(rig, 2);
});

test('after an expired creation nothing more is sent: the creation is used up', async (t) => {
  const rig = await setUp(t, { upTo: 'upload' });
  rig.fake.onSend = 'swallow';
  jumpPastValidity(rig.fake);
  stopped(await rig.deploy(), 'transaction_expired');
  assert.equal(rig.fake.contracts.size, 0);
  rig.fake.onSend = 'apply';
  const again = await refusedByTheRecord(rig, 'deploy', 'step_used');
  assert.match(again.text, /`deploy` was reserved once in this state directory and ended as expired/);
  nothingSubmitted(rig, 2);
});

test('what the ledger holds does not stand in for an earlier step that is not recorded here', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  rig.fake.createAccount(rig.state().settings.issuer);
  const unfunded = await refusedByTheRecord(rig, 'upload', 'out_of_order');
  assert.match(unfunded.text, /`fund` comes before it and is not recorded in this state directory/);
  assert.deepEqual(rig.state().actions, []);

  const funded = await setUp(t, { upTo: 'fund' });
  funded.fake.programs.set(RECORD.sha256, WASM);
  const early = await refusedByTheRecord(funded, 'deploy', 'out_of_order');
  assert.match(early.text, /`upload` comes before it and is not recorded in this state directory/);
  nothingSubmitted(funded);
});

/** `status` and `preflight` both end with this line, submit nothing and leave the state file as it is. */
async function bothEndWith(rig, line) {
  const { fake } = rig;
  const file = join(rig.stateFolder, 'state.json');
  const seen = () => [fake.sent.length, fake.friendbotAsked, readFileSync(file, 'utf8')];
  const before = seen();
  for (const result of [await rig.run('status'), await rig.preflight()]) {
    succeeded(result);
    assert.match(result.text.split('\n').at(-1), line);
  }
  assert.deepEqual(seen(), before);
}

test('status and preflight end with the next step by the record, and after the last one with nothing left to do', async (t) => {
  const rig = await setUp(t, { upTo: 'keys' });
  for (const step of ['fund', 'upload', 'deploy']) {
    await bothEndWith(rig, new RegExp(`^By this state directory's record the next submission is \`${step}\`\\.$`));
    succeeded(await rig[step]());
  }
  await bothEndWith(rig, /^By this state directory's record all 3 steps of this tool are done\. There is nothing left for it to submit\.$/);
});

test('status and preflight end with the reason when the record lets nothing more be submitted', async (t) => {
  const used = await setUp(t, { upTo: 'fund' });
  used.fake.onSend = 'fail';
  stopped(await used.upload(), 'transaction_failed');
  await bothEndWith(used, /^By this state directory's record nothing more can be submitted from it: `upload` was reserved once .* ended as failed\./);
  assert.match((await used.preflight()).text, /Upload, simulated now: .*Within the ceiling/); // said beside it, as before

  const limited = await setUp(t, { upTo: 'fund', keys: ['--max-transactions', '1'] });
  await bothEndWith(limited, /^By this state directory's record nothing more can be submitted from it: .* used all of its 1 submissions\.$/);

  const open = await withOpenUpload(t);
  await bothEndWith(open, /^By this state directory's record nothing can be submitted from it now: The outcome of transaction 2 \(upload, .* is unknown\./);
});

test('preflight: the line about the record changes neither "not ready" nor the exit code', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  const dear = await rig.preflight('--max-fee-stroops', '2000099');
  stopped(dear, 'not_ready');
  assert.match(dear.text, /^By this state directory's record the next submission is `upload`\.\nSTOP \(not_ready\)/m);
  nothingSubmitted(rig);
});

// ---------------------------------------------------------------- deploy

test('deploy: creates the planned contract, reads it back, prints the settings, and is never repeated', async (t) => {
  const rig = await setUp(t, { upTo: 'upload' });
  const planned = /Contract address, fixed by the above: (C[A-Z2-7]{55})/.exec((await rig.run('plan', ...rig.program)).text)[1];
  const result = await rig.deploy();
  succeeded(result);
  assert.deepEqual([...rig.fake.contracts.keys()], [planned]);
  const { issuer } = rig.state().settings;
  for (const line of [
    'PASS_NFT_LEDGER=local',
    `PASS_NFT_RPC_URL=${rig.fake.url}`,
    `PASS_NFT_NETWORK_PASSPHRASE="${PASSPHRASE.local}"`,
    `PASS_NFT_COLLECTION=${planned}`,
    `PASS_NFT_ISSUER=${issuer}`,
    `PASS_NFT_BASE_URI=${BASE_URI}`,
  ]) {
    assert.ok(result.text.split('\n').includes(line), line);
  }
  assert.equal(rig.state().readBack.same, true);
  refused(await rig.deploy(), 'already_done');
  nothingSubmitted(rig, 2);
});

test('deploy: refused before the upload, and when something is at the address already', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  await refusedByTheRecord(rig, 'deploy', 'out_of_order');
  nothingSubmitted(rig);

  // The upload is recorded, but the program is not on the ledger.
  succeeded(await rig.upload());
  rig.fake.programs.clear();
  refused(await rig.deploy(), 'not_uploaded');
  nothingSubmitted(rig, 1);
  rig.fake.programs.set(RECORD.sha256, WASM);

  // The contract exists, but the record of it was lost.
  const before = readFileSync(join(rig.stateFolder, 'state.json'));
  succeeded(await rig.deploy());
  writeFileSync(join(rig.stateFolder, 'state.json'), before);
  refused(await rig.deploy(), 'contract_exists');
  assert.equal(rig.fake.sent.length, 2);
});

test('deploy: any difference in what is read back stops the run and prints no settings', async (t) => {
  const differences = {
    issuer: Keypair.random().publicKey(),
    name: 'After Hour',
    symbol: 'AFTX',
    baseUri: 'https://novapass.invalid/other/',
    wasmSha256: '00'.repeat(32),
  };
  for (const [what, value] of Object.entries(differences)) {
    const rig = await setUp(t, { upTo: 'upload' });
    rig.fake.beforeSend = () => {
      rig.fake.contractSays = { [what]: value };
    };
    const result = await rig.deploy();
    stopped(result, 'read_back_differs');
    assert.match(result.text, /^ {2}DIFFERENT {3}/m, what);
    assert.ok(result.text.includes(value), what);
    assert.doesNotMatch(result.text, /PASS_NFT_COLLECTION/);
    assert.equal(rig.state().readBack.same, false);
    refused(await rig.deploy(), 'already_done');
    stopped(await rig.reconcile(), 'read_back_differs');
    nothingSubmitted(rig, 2);
  }
});

test('deploy: a read-back that could not be made is made by reconciling', async (t) => {
  const rig = await setUp(t, { upTo: 'upload' });
  const entries = rig.fake.getLedgerEntries;
  rig.fake.beforeSend = () => {
    rig.fake.getLedgerEntries = () => {
      throw new Wanted();
    };
  };
  const result = await rig.deploy();
  assert.equal(result.code, 1);
  assert.match(result.text, /the ledger could not be read/);
  assert.equal(rig.state().readBack, null);
  assert.match((await rig.run('status')).text, /Not read back yet/);
  rig.fake.getLedgerEntries = entries;
  const reconciled = await rig.reconcile();
  succeeded(reconciled);
  assert.match(reconciled.text, /PASS_NFT_COLLECTION=C/);
  nothingSubmitted(rig, 2);
});

// ---------------------------------------------------------------- verify

test('verify: reads one token and one transaction, and submits nothing', async (t) => {
  const rig = await setUp(t, { upTo: 'upload' });
  refused(await rig.run('verify', '1', ...rig.rpc), 'no_contract');
  succeeded(await rig.deploy());
  const { recipient, actions } = rig.state();
  const [contract] = rig.fake.contracts.values();
  contract.owners.set(1, recipient); // as if the app's server had minted it

  const { hash, ledger } = actions[2];
  const one = await rig.run('verify', '1', ...rig.rpc, '--tx', hash);
  succeeded(one);
  assert.ok(one.text.includes(`owner_of: "${recipient}" (the recipient test key`));
  assert.ok(one.text.includes(`token_uri: "${BASE_URI}1"`));
  assert.ok(one.text.includes(`Transaction ${hash}: success, in ledger ${ledger}, closed ${actions[2].closedAt}`));

  const two = await rig.run('verify', '2', ...rig.rpc, '--tx', 'e'.repeat(64));
  succeeded(two);
  assert.match(two.text, /never issued/);
  assert.match(two.text, /not known to this RPC.*no outcome/);
  for (const number of ['0', '4294967296', '-1', 'one']) refused(await rig.run('verify', ...rig.rpc, '--', number), 'usage');

  rig.fake.contractSays = { baseUri: 'https://elsewhere.invalid/' };
  stopped(await rig.run('verify', '1', ...rig.rpc), 'token_uri_differs');
  nothingSubmitted(rig, 2);
});

// ---------------------------------------------------------------- nothing secret, and the real command line

test('the waiting times are exported frozen, so that a rehearsal can only give a copy', () => {
  assert.ok(Object.isFrozen(TIMING));
  const { wait, ...times } = TIMING;
  assert.deepEqual(times, { pollMs: 2_000, patienceMs: 240_000, readMs: 30_000 });
  assert.equal(typeof wait, 'function');
});

test('no secret key and no signed transaction is ever printed or stored', async (t) => {
  const rig = await setUp(t, { upTo: 'fund' });
  rig.fake.loseReply = true; // the path on which an HTTP error would hold the signed transaction
  succeeded(await rig.upload());
  succeeded(await rig.deploy());
  succeeded(await rig.preflight());
  succeeded(await rig.run('plan', ...rig.program));
  succeeded(await rig.run('status'));

  assert.deepEqual(readdirSync(rig.stateFolder).sort(), ['issuer.key', 'recipient.key', 'state.json']);
  const seen = [...rig.output, readFileSync(join(rig.stateFolder, 'state.json'), 'utf8')].join('\n');
  assert.equal(rig.fake.sent.length, 2);
  for (const envelope of rig.fake.sent) {
    assert.ok(!seen.includes(envelope));
    const signature = new Transaction(envelope, PASSPHRASE.local).signatures[0].signature();
    for (const encoding of ['base64', 'hex']) assert.ok(!seen.includes(signature.toString(encoding)));
  }
  for (const file of ['issuer.key', 'recipient.key']) {
    assert.ok(!seen.includes(readFileSync(join(rig.stateFolder, file), 'utf8').trim()));
  }
  assert.doesNotMatch(seen, /\bS[A-Z2-7]{55}\b/);
  for (const { unsignedXdr } of rig.state().actions.slice(1)) {
    assert.deepEqual(new Transaction(unsignedXdr, PASSPHRASE.local).signatures, []);
  }
});

test('the command line itself: exit codes, and what a process prints', async (t) => {
  const { folder } = await setUp(t);
  const stateFolder = join(folder, 'from-the-command-line');
  const run = (...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', 'tsx', CHAIN, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
    });
    return { code: status, text: stdout + stderr };
  };
  const made = run('keys', '--state', stateFolder, '--network', 'local', '--passphrase', PASSPHRASE.local, ...DETAILS);
  succeeded(made);
  assert.doesNotMatch(made.text, /\bS[A-Z2-7]{55}\b/);
  assert.equal(JSON.parse(readFileSync(join(stateFolder, 'state.json'), 'utf8')).settings.wasmSha256, readRecord().sha256);
  succeeded(run('status', '--state', stateFolder));
  refused(run('mint', '--state', stateFolder), 'usage');
});
