import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rigNames, rigFiles } from './config.mjs';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SIM_USDC_ISSUER, idleFileFor } from '../sim-horizon.mjs';
import * as simLedger from './sim-ledger.mjs';
import { PAIR_COMMENT, assertPairedLedger, ledgerFileFor, ledgersOf } from './sim-ledger.mjs';

test('each database gets its own ledger file, and a re-created database a new one', () => {
  const main = rigNames('sim', 0);
  const copy = rigNames('sim', 1000);
  assert.notEqual(ledgerFileFor(main, 'aaaaaaaaaaaaaaaa'), ledgerFileFor(copy, 'aaaaaaaaaaaaaaaa'));
  assert.notEqual(ledgerFileFor(main, 'aaaaaaaaaaaaaaaa'), ledgerFileFor(main, 'bbbbbbbbbbbbbbbb'));
  assert.equal(ledgerFileFor(main, 'aaaaaaaaaaaaaaaa'), '.rig/sim-ledger/novagift-orbit-db-novagift_sim-aaaaaaaaaaaaaaaa.json');
  assert.equal(PAIR_COMMENT.exec('novagift-rig-ledger:0123456789abcdef')[1], '0123456789abcdef');
  assert.equal(PAIR_COMMENT.exec('some other comment'), null);
});

test('a database with deposits but no ledger file is refused; anything else may start', () => {
  assert.throws(() => assertPairedLedger({ database: 'novagift_sim', ledgerExists: false, deposits: 3 }), /rig:reset/);
  assert.doesNotThrow(() => assertPairedLedger({ database: 'novagift_sim', ledgerExists: false, deposits: 0 }));
  assert.doesNotThrow(() => assertPairedLedger({ database: 'novagift_sim', ledgerExists: true, deposits: 3 }));
});

test('a conversion before the first deposit still needs the paired ledger; an expired one is no money history', () => {
  const db = { database: 'novagift_sim', deposits: 0, conversions: 1 };
  assert.throws(() => assertPairedLedger({ ...db, ledgerExists: false }), /0 deposit\(s\) and 1 conversion\(s\).*rig:reset/);
  assert.doesNotThrow(() => assertPairedLedger({ ...db, ledgerExists: true }));
  assert.doesNotThrow(() => assertPairedLedger({ ...db, conversions: 0, ledgerExists: false }));
  // What is counted, word for word as the contract has it (section 7): every deposit, and every conversion that
  // is not EXPIRED (an expired one never landed). It is run only on a migrated database that has the "kind" column.
  assert.equal(
    simLedger.HISTORY_COUNTS,
    'SELECT (SELECT count(*)::int FROM "EventDeposit") AS deposits, (SELECT count(*)::int FROM "EventDepositAttempt" WHERE "kind" = \'CONVERSION\' AND "state" <> \'EXPIRED\') AS conversions',
  );
});

test('with Studio USDC funding on, a ledger from before the fixed USDC issuer is refused in one line that names the reset for this offset; with it off, or with the fixed issuer, nothing changes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-sim-issuer-'));
  try {
    const file = join(dir, 'ledger.json');
    const check = (fields) => simLedger.assertFixedIssuer({ ledgerPath: file, issuer: SIM_USDC_ISSUER, funding: true, offset: 3400, ...fields });
    const old = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    check({}); // no ledger yet: the new one has the fixed issuer
    writeFileSync(file, JSON.stringify({ usdc: { code: 'USDC', issuer: old } }));
    const refusal = (fields) => {
      try {
        check(fields);
      } catch (error) {
        return error.message;
      }
      return null;
    };
    assert.equal(
      refusal({}),
      'The simulated ledger of this copy is from before the fixed USDC issuer and keeps its own, so Studio\'s USDC funding cannot use it. ' +
        'Wipe it with its database: RIG_PORT_OFFSET=3400 npm run rig:reset -- --yes, then start again. To keep it, start with RIG_STUDIO_USDC_FUNDING=0.',
    );
    assert.match(refusal({ offset: 0 }), /with its database: npm run rig:reset -- --yes, then/);
    assert.ok(!refusal({}).includes('\n'));
    assert.equal(refusal({ funding: false }), null);
    writeFileSync(file, JSON.stringify({ usdc: { code: 'USDC', issuer: SIM_USDC_ISSUER } }));
    assert.equal(refusal({}), null);
    writeFileSync(file, JSON.stringify({ accounts: {} })); // from before USDC existed: the simulator adds the fixed issuer
    assert.equal(refusal({}), null);
    writeFileSync(file, 'not a ledger'); // the simulator says so itself when it starts
    assert.equal(refusal({}), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a port-offset copy in the same tree shares no settings, run state, clock, mail, logs or Vite cache with the main rig', () => {
  const main = rigFiles('sim', 0);
  const copy = rigFiles('sim', 1000);
  for (const key of ['env', 'run', 'clock', 'mailDir', 'logs', 'viteCache']) assert.notEqual(main[key], copy[key], key);
  // The main copy keeps the names it always had, so an existing .rig/sim.env (and its secrets) is still used.
  assert.ok(main.env.endsWith('/.rig/sim.env'));
  assert.ok(main.run.endsWith('/.rig/run.sim.json'));
  assert.equal(main.clock, '.rig/clock.sim');
  assert.ok(copy.env.endsWith('/.rig/sim-1000.env'));
  assert.ok(copy.run.endsWith('/.rig/run.sim-1000.json'));
  // The Testnet wallets are shared on purpose.
  assert.equal(main.wallets, copy.wallets);
});

test('the ledger files of one database: the ledger, its idle file and a broken-off write, by the whole name; none of another copy, mode or name, and none that is a link', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rig-sim-ledger-')));
  try {
    const names = { container: 'novagift-orbit-db', database: 'novagift_sim' };
    assert.deepEqual(ledgersOf(names, root), [], 'no folder, no file');
    const mine = ledgerFileFor(names, 'aaaaaaaaaaaaaaaa');
    const idle = idleFileFor(mine);
    assert.equal(idle, '.rig/sim-ledger/novagift-orbit-db-novagift_sim-aaaaaaaaaaaaaaaa.idle.json');
    const others = [
      ledgerFileFor({ ...names, container: 'novagift-orbit-db-1000' }, 'aaaaaaaaaaaaaaaa'),
      idleFileFor(ledgerFileFor({ ...names, container: 'novagift-orbit-db-1000' }, 'aaaaaaaaaaaaaaaa')),
      ledgerFileFor({ ...names, database: 'novagift_testnet' }, 'bbbbbbbbbbbbbbbb'),
      ledgerFileFor({ ...names, database: 'novagift_sim-of-another' }, 'bbbbbbbbbbbbbbbb'),
      ledgerFileFor(names, 'kept-by-a-person'),
      mine + '.bak',
      '.rig/sim-ledger.json',
    ];
    mkdirSync(join(root, '.rig/sim-ledger'), { recursive: true });
    for (const place of [mine, idle, mine + '.4242.tmp', ...others]) writeFileSync(join(root, place), '{}');
    const found = ledgersOf(names, root);
    assert.deepEqual(found.map(({ place }) => place).sort(), [mine, idle, mine + '.4242.tmp'].sort());
    assert.ok(found.every(({ problem, real, place }) => !problem && real === join(root, place)));

    // A link in a file's place, and a folder that is a link: each is said, and nothing behind it is this copy's.
    rmSync(join(root, idle));
    symlinkSync(join(root, others[0]), join(root, idle));
    assert.deepEqual(ledgersOf(names, root).filter(({ problem }) => problem), [{ place: idle, kind: 'file', problem: 'is not a plain file' }]);
    renameSync(join(root, '.rig/sim-ledger'), join(root, 'elsewhere'));
    symlinkSync(join(root, 'elsewhere'), join(root, '.rig/sim-ledger'));
    assert.deepEqual(ledgersOf(names, root), [{ place: '.rig/sim-ledger', kind: 'folder', problem: 'is not a plain folder' }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
