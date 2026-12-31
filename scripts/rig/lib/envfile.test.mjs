import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import dotenv from 'dotenv';
import { Keypair, rpc } from '@stellar/stellar-sdk';
import * as rigConfig from './config.mjs';
import { closedPort, rigFiles, rigPorts } from './config.mjs';
import { FILE_ONLY_SETTINGS, WALLET_SECRETS, addressesOf, composeEnv, derivedSettings, loadRigEnv, parseEnvFile, refuseOutsideAddresses, requiredEnvNames, rigChildEnv, serializeEnv, syncEnvFile } from './envfile.mjs';
import { writePrivateFile } from './private-file.mjs';
import { USER_PART, allSafetyProblems } from './safety.mjs';
import { SIM_USDC_ISSUER, demoUsdcFromEnv, idleCloseMsFromEnv } from '../sim-horizon.mjs';

test('sim settings name every required variable and pass the safety rules', () => {
  const env = composeEnv('sim', 0);
  assert.deepEqual(requiredEnvNames('sim').filter((name) => !(name in env)), []);
  assert.deepEqual(allSafetyProblems(env), []);
  assert.equal(env.HORIZON_URL, 'http://127.0.0.1:24080');
  assert.doesNotThrow(() => Keypair.fromSecret(env.DISTRIBUTION_SECRET));
});

test('testnet settings leave the funded keys to the wallets file and use no test clock', () => {
  const env = composeEnv('testnet', 0);
  const fromWallets = Object.keys(WALLET_SECRETS);
  assert.deepEqual(requiredEnvNames('testnet').filter((name) => !(name in env) && !fromWallets.includes(name)), []);
  for (const name of [...fromWallets, 'NOVAGIFT_TEST_CLOCK']) assert.equal(env[name], undefined);
  assert.equal(env.HORIZON_URL, 'https://horizon-testnet.stellar.org');
  assert.deepEqual(allSafetyProblems(env), []);
});

test('existing secrets survive a refresh while derived URLs follow the offset', () => {
  const first = composeEnv('sim', 0);
  const again = composeEnv('sim', 1000, first);
  for (const name of ['JWT_SECRET', 'DISTRIBUTION_SECRET', 'RIG_DB_PASSWORD', 'RESEND_API_KEY']) assert.equal(again[name], first[name]);
  assert.equal(again.APP_BASE_URL, 'http://127.0.0.1:26173');
  assert.match(again.DATABASE_URL, /@127\.0\.0\.1:26432\/novagift_sim\?/);
  assert.notEqual(composeEnv('sim', 0).JWT_SECRET, first.JWT_SECRET);
});

test('a public origin becomes every browser-facing URL; server-side URLs stay on loopback', () => {
  const origin = 'http://192.168.1.20:25173';
  const env = composeEnv('sim', 0, {}, { origin });
  for (const name of ['APP_BASE_URL', 'APP_URL', 'QR_BASE_URL', 'CLAIM_SHORT_DOMAIN', 'VITE_API_BASE', 'VITE_API_URL', 'VITE_PUBLIC_ORIGIN', 'RIG_PUBLIC_ORIGIN']) {
    assert.equal(env[name], origin, name);
  }
  assert.equal(env.API_PROXY_TARGET, 'http://127.0.0.1:24000');
  assert.equal(env.RESEND_BASE_URL, 'http://127.0.0.1:24025');
  // Phones arrive through Vite's proxy, which forwards their address: trust exactly one hop.
  assert.equal(env.TRUST_PROXY, '1');
  assert.equal(composeEnv('sim', 0).TRUST_PROXY, undefined);
  assert.deepEqual(allSafetyProblems(env), []);
  const local = composeEnv('sim', 0, env);
  assert.equal(local.QR_BASE_URL, 'http://127.0.0.1:25173');
  assert.equal(local.VITE_PUBLIC_ORIGIN, undefined);
});

test('real-wallet mode turns the dev wallet off, shows the demo shortcut and keeps one loopback origin', () => {
  const env = composeEnv('testnet', 0, {}, { realWallet: true });
  assert.deepEqual([env.VITE_DEV_WALLET, env.VITE_DEMO_SHORTCUT, env.VITE_PUBLIC_ORIGIN, env.QR_BASE_URL], ['false', 'true', 'http://127.0.0.1:25173', 'http://127.0.0.1:25173']);
  // Plain Testnet mode keeps the dev wallet but still shows short gift expiries: its journey needs them.
  assert.deepEqual([composeEnv('testnet', 0).VITE_DEV_WALLET, composeEnv('testnet', 0).VITE_DEMO_SHORTCUT], ['true', 'true']);
  assert.equal(composeEnv('sim', 0).VITE_DEMO_SHORTCUT, 'true');
  // Relay settings never belong to the env file: only the mail sink process gets them.
  assert.doesNotMatch(serializeEnv('testnet', env), /MAIL_RELAY/);
});

test('the env file round-trips through dotenv, spaces and semicolons included', () => {
  const env = composeEnv('sim', 0);
  assert.deepEqual(dotenv.parse(serializeEnv('sim', env)), env);
});

test('private files are written with mode 0600', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-env-'));
  try {
    const path = join(dir, 'x.env');
    writeFileSync(path, 'old', { mode: 0o644 });
    writePrivateFile(path, 'A=1\n');
    assert.equal(statSync(path).mode & 0o777, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('sim processes find the simulated USDC issuer at the sim; Testnet leaves USDC_ISSUER to the server default', () => {
  const sim = composeEnv('sim', 0);
  const testnet = composeEnv('testnet', 0);
  assert.equal(sim.SIM_ASSETS_URL, 'http://127.0.0.1:24080/__sim/assets');
  assert.equal(testnet.SIM_ASSETS_URL, undefined);
  for (const env of [sim, testnet]) assert.equal(env.USDC_ISSUER, undefined);
});

test('USDC payouts are on in both modes; the Soroswap swap page only on Testnet', () => {
  const sim = composeEnv('sim', 0);
  const testnet = composeEnv('testnet', 0);
  assert.equal(sim.USDC_PAYOUTS, 'true');
  assert.equal(testnet.USDC_PAYOUTS, 'true');
  assert.equal(sim.VITE_SOROSWAP_SWAP, undefined);
  assert.equal(testnet.VITE_SOROSWAP_SWAP, 'true');
  assert.equal(testnet.VITE_SOROBAN_RPC_URL, 'https://soroban-testnet.stellar.org');
});

test('the sim settings tell the simulator whether empty ledgers close on their own: on by default, 0 when turned off', () => {
  assert.equal(composeEnv('sim', 0).RIG_SIM_IDLE_CLOSES, '1');
  assert.equal(composeEnv('sim', 0, {}, { idleCloses: true }).RIG_SIM_IDLE_CLOSES, '1');
  assert.equal(composeEnv('sim', 1000, {}, { idleCloses: false }).RIG_SIM_IDLE_CLOSES, '0');
  // A later start without the variable turns them on again: the setting is derived, never kept from the old file.
  assert.equal(composeEnv('sim', 0, composeEnv('sim', 0, {}, { idleCloses: false })).RIG_SIM_IDLE_CLOSES, '1');
  // The simulator itself reads the value the file carries.
  assert.equal(idleCloseMsFromEnv(composeEnv('sim', 0)), 5000);
  assert.equal(idleCloseMsFromEnv(composeEnv('sim', 0, {}, { idleCloses: false })), 0);
  // Testnet has no simulator and its settings file is unchanged.
  assert.equal(composeEnv('testnet', 0, {}, { idleCloses: false }).RIG_SIM_IDLE_CLOSES, undefined);
});

test('gifts to a wallet are off unless the person starting the rig asks, and off again at the next start without it', () => {
  for (const mode of ['sim', 'testnet']) {
    const off = composeEnv(mode, 0);
    // Off: no line at all, so the file is exactly what it was before the setting existed (the server's default is false).
    assert.equal('BOUND_GIFTS' in off, false, mode);
    const on = composeEnv(mode, 0, off, { boundGifts: true });
    assert.equal(on.BOUND_GIFTS, 'true', mode);
    // The one line is the whole difference.
    const { BOUND_GIFTS: _line, ...rest } = on;
    assert.deepEqual(rest, off, mode);
    assert.deepEqual(allSafetyProblems(on), []);
    assert.deepEqual(dotenv.parse(serializeEnv(mode, on)), on);
    // Derived, never kept: a rig started again without the switch is off again.
    assert.equal('BOUND_GIFTS' in composeEnv(mode, 0, on), false, mode);
    assert.equal('BOUND_GIFTS' in composeEnv(mode, 0, on, { boundGifts: false }), false, mode);
  }
});

test('verified names are off unless the person starting the rig asks, and off again at the next start without it', () => {
  for (const mode of ['sim', 'testnet']) {
    const off = composeEnv(mode, 0);
    // Off: no line at all, so the file is exactly what it was before the setting existed (the server's default is false).
    assert.equal('VERIFIED_NAMES' in off, false, mode);
    const on = composeEnv(mode, 0, off, { verifiedNames: true });
    assert.equal(on.VERIFIED_NAMES, 'true', mode);
    // The one line is the whole difference.
    const { VERIFIED_NAMES: _line, ...rest } = on;
    assert.deepEqual(rest, off, mode);
    assert.deepEqual(allSafetyProblems(on), []);
    assert.deepEqual(dotenv.parse(serializeEnv(mode, on)), on);
    // Derived, never kept: a rig started again without the switch is off again.
    assert.equal('VERIFIED_NAMES' in composeEnv(mode, 0, on), false, mode);
    assert.equal('VERIFIED_NAMES' in composeEnv(mode, 0, on, { verifiedNames: false }), false, mode);
  }
});

/** Runs with PASS_NFT as given, on an env file in a new temporary folder of its own; removes that one folder again. */
function withPilotFile(pilot, content, run) {
  const offset = 19_987;
  const folder = mkdtempSync(join(tmpdir(), 'rig-env-'));
  const file = join(folder, 'sim.env');
  const before = process.env.PASS_NFT;
  if (pilot === undefined) delete process.env.PASS_NFT;
  else process.env.PASS_NFT = pilot;
  try {
    writePrivateFile(file, serializeEnv('sim', content(offset)));
    return run(offset, file);
  } finally {
    rmSync(folder, { recursive: true, force: true });
    if (before === undefined) delete process.env.PASS_NFT;
    else process.env.PASS_NFT = before;
  }
}

test('without another path, the env file is the one of this copy in .rig', () => {
  const offset = 19_986; // nobody uses this copy, and nothing is written for it
  assert.throws(() => loadRigEnv('sim', offset), ({ message }) => message.startsWith(`.rig/sim-${offset}.env does not exist yet`), 'the file by its place in the copy, and no folder of this machine');
});

/** What an older or edited file could hold: a real network everywhere, a setting that no longer exists, and the stand-in's test controls. */
const POINTED_ELSEWHERE = {
  PASS_NFT_LEDGER: 'testnet',
  PASS_NFT_RPC_URL: 'https://rpc.example.org',
  PASS_NFT_SIM_URL: 'https://sim.example.org',
  PASS_NFT_SIM_CONTROLS: '1',
  PASS_NFT_COLLECTION: 'another-collection',
  PASS_NFT_TESTNET_APPROVAL: 'somebody',
  PASS_NFT_ARTWORK_FILE: 'public/another.png',
  PASS_NFT_SWEEP: '1',
  SOROBAN_RPC_URL: 'https://soroban.example.org',
  VITE_SOROBAN_RPC_URL: 'https://soroban.example.org',
};

for (const [how, pilot] of [['switched on by the environment', '1'], ['switched on by the file only, as inside tmux', undefined]]) {
  test(`the NFT pilot never takes a ledger or an address from an existing file (${how})`, () => {
    let written;
    const content = (offset) => (written = { ...composeEnv('sim', offset), PASS_NFT: '1', ...POINTED_ELSEWHERE });
    withPilotFile(pilot, content, (offset, file) => {
      const env = loadRigEnv('sim', offset, file);
      assert.equal(env.PASS_NFT_LEDGER, 'simulated');
      assert.equal(env.PASS_NFT_SIM_URL, `http://127.0.0.1:${24090 + offset}`);
      assert.equal(env.PASS_NFT_COLLECTION, 'after-hours-pilot');
      assert.equal(env.PASS_NFT_SWEEP, '0');
      assert.deepEqual([env.SOROBAN_RPC_URL, env.VITE_SOROBAN_RPC_URL], ['https://127.0.0.1:1', 'https://127.0.0.1:1']);
      for (const name of ['PASS_NFT_RPC_URL', 'PASS_NFT_TESTNET_APPROVAL', 'PASS_NFT_ARTWORK_FILE', 'PASS_NFT_SIM_CONTROLS']) assert.equal(env[name], undefined, name);
      assert.deepEqual(addressesOf(env).filter(({ local }) => !local), []);
      // The generated key and the rest of the file are still the file's own.
      assert.equal(env.PASS_NFT_CHALLENGE_SECRET, written.PASS_NFT_CHALLENGE_SECRET);
      assert.equal(env.DATABASE_URL, written.DATABASE_URL);
    });
  });
}

test('writing the pilot file again replaces an address outside this machine', () => {
  const content = (offset) => ({ ...composeEnv('sim', offset), ...POINTED_ELSEWHERE });
  withPilotFile('1', content, (offset, file) => {
    syncEnvFile('sim', offset, {}, file);
    const env = dotenv.parse(readFileSync(file));
    assert.equal(env.PASS_NFT_LEDGER, 'simulated');
    assert.equal(env.PASS_NFT_RPC_URL, undefined);
    assert.deepEqual(addressesOf(env).filter(({ local }) => !local), []);
  });
});

test('with the pilot on, any other address outside this machine is refused, and no credential is quoted', () => {
  const content = (offset) => ({
    ...composeEnv('sim', offset),
    HORIZON_URL: 'https://horizon.example.org',
    DATABASE_URL: 'postgresql://someone:hidden@db.example.org:5432/novagift',
  });
  withPilotFile('1', content, (offset, file) => {
    assert.throws(
      () => loadRigEnv('sim', offset, file),
      ({ message }) =>
        message.includes('HORIZON_URL https://horizon.example.org') &&
        message.includes('DATABASE_URL postgresql://db.example.org:5432') &&
        !message.includes('hidden'),
    );
  });
  // Without the pilot the file is taken as it is, as before.
  withPilotFile(undefined, content, (offset, file) => assert.equal(loadRigEnv('sim', offset, file).HORIZON_URL, 'https://horizon.example.org'));
});

test('only this machine and names that cannot resolve count as local', () => {
  const local = { A: 'http://127.0.0.1:1/x', B: 'http://localhost:2', C: 'https://novapass.invalid/after-hours/', D: 'not an address' };
  assert.doesNotThrow(() => refuseOutsideAddresses(local));
  for (const address of ['http://127.0.0.1.example.org', 'https://10.0.0.1', 'http://user@example.org', 'http://127.0.0.1:1, https://example.org']) {
    assert.throws(() => refuseOutsideAddresses({ E: address }), /outside this machine/, address);
  }
});

test('a web address with a user part is refused in every setting but the database addresses, by its name alone, wherever it seems to lead', () => {
  const refusal = (name) => `The rig's settings name an address outside this machine, so nothing is started: ${name} (a user part before an "@" in a web address)`;
  for (const name of ['RESEND_BASE_URL', 'HORIZON_URL', 'VITE_SOROBAN_RPC_URL', 'PASS_NFT_SIM_URL', 'PASS_NFT_RPC_URL', 'PASS_NFT_BASE_URI']) {
    for (const address of [
      // Up to the comma or the space it looks like this machine, or like no address at all. All of these lead to example.org.
      'https://127.0.0.1,hidden@example.org/', 'https://127.0.0.1 hidden@example.org/', 'https:,hidden@example.org/',
      'http://localhost,hidden@example.org/', 'wss://127.0.0.1,hidden@example.org/', 'ws:,hidden@example.org/',
      'https:\\\\127.0.0.1,hidden@example.org/', 'HTTPS://127.0.0.1,HIDDEN@EXAMPLE.ORG/',
      // The part before the comma is an address of its own here, and it is not quoted either.
      'https://hidden,x@example.org/', 'http://127.0.0.1:1,https://user:hidden@example.org/',
      // Leading to this machine changes nothing.
      'http://user:hidden@127.0.0.1:1/',
    ]) {
      for (const pilot of [{}, { PASS_NFT: '1' }]) {
        assert.throws(() => refuseOutsideAddresses({ ...pilot, [name]: address }), ({ message }) => message === refusal(name), `${name} ${address}`);
      }
    }
  }
  // Another setting's outside address is still named with where it leads.
  assert.throws(
    () => refuseOutsideAddresses({ A: 'https://example.org/x', B: 'https:,hidden@example.org/' }),
    ({ message }) => message.endsWith('nothing is started: A https://example.org, B (a user part before an "@" in a web address)'),
  );
  // An "@" that is not in front of a web address's host: mail, a path, a query, and a database, whatever its password is.
  assert.doesNotThrow(() => refuseOutsideAddresses({
    EMAIL_FROM: 'NovaGift Studio <studio@novagift.test>', A: 'mailto:studio@novagift.test', B: 'http://127.0.0.1:1/@vite/client', C: 'http://127.0.0.1:1/?to=studio@novagift.test',
    DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/x', DIRECT_URL: 'postgresql://u:https:p@127.0.0.1:5432/x',
  }));
});

// ---------------------------------------------------------------- the event line and the keepsake pilot: asked for by the launching shell, or absent

/** The event line's two switches and every name of the keepsake NFT pilot, as they stand in these settings. */
const eventLineNames = (values) => Object.keys(values).filter((name) => /^(VITE_)?(TICKET_EVENTS$|PASS_NFT)/.test(name)).sort();
/** The same with their values, for settings that hold no secret of the pilot. */
const eventLine = (values) => Object.fromEntries(eventLineNames(values).map((name) => [name, values[name]]));
/** What a rig process is told of the two when its copy's settings file does not name them, and all it is told then. */
const EVENTS_SAID_OFF = { TICKET_EVENTS: '0', VITE_TICKET_EVENTS: 'false', PASS_NFT: '0', VITE_PASS_NFT: 'false', PASS_NFT_RECONCILE: '0' };

/** Runs with these names in the launching shell's environment (absent where undefined), and puts back what was there. */
function withShell(names, run) {
  const put = (values) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  const before = Object.fromEntries(Object.keys(names).map((name) => [name, process.env[name]]));
  put(names);
  try {
    return run();
  } finally {
    put(before);
  }
}

/** A shell that asks for neither. */
const NEITHER = { TICKET_EVENTS: undefined, VITE_TICKET_EVENTS: undefined, PASS_NFT: undefined, VITE_PASS_NFT: undefined };
/** What a shell can hold without asking: another spelling of the switches, the web side's names, the pilot's settings without its switch. */
const NOT_ASKED = {
  TICKET_EVENTS: 'true',
  VITE_TICKET_EVENTS: 'true',
  PASS_NFT: 'true',
  VITE_PASS_NFT: 'true',
  PASS_NFT_LEDGER: 'testnet',
  PASS_NFT_RPC_URL: 'https://rpc.example.org',
  PASS_NFT_TESTNET_APPROVAL: 'somebody',
  PASS_NFT_RECONCILE: '1',
  PASS_NFT_SIM_CONTROLS: '1',
  PASS_NFT_SIM_TOKEN: 'e'.repeat(64),
  VITE_PASS_NFT_SIMULATED: 'false',
};

test('no value that the rig writes is a web address with a user part, so refusing one refuses nothing of its own', () => {
  for (const shell of [{}, { TICKET_EVENTS: '1' }, { PASS_NFT: '1' }, { TICKET_EVENTS: '1', PASS_NFT: '1' }]) {
    withShell({ ...NEITHER, ...shell }, () => {
      for (const mode of ['sim', 'testnet']) {
        for (const offset of [0, 4089]) {
          const env = composeEnv(mode, offset);
          // Names only: some of the values are secrets.
          assert.deepEqual(Object.keys(env).filter((name) => USER_PART.test(env[name])), [], `${mode} ${offset} ${JSON.stringify(shell)}`);
          assert.deepEqual(allSafetyProblems(env), []);
        }
      }
    });
  }
  // The pattern itself finds what it is for, and the database addresses, whose password stands before an "@", are among the values it was asked of.
  assert.equal(USER_PART.test('https://127.0.0.1,x@example.org/'), true);
  assert.match(composeEnv('sim', 0).DATABASE_URL, /^postgresql:\/\/[^/]+@127\.0\.0\.1:/);
});

test("the pilot's signing key is made only while the pilot is switched on: without it no copy has the line, and a shell never gives it to a Testnet copy", () => {
  withShell(NEITHER, () => {
    for (const mode of ['sim', 'testnet']) {
      // No line at all, so the file is what it was before the pilot existed.
      assert.deepEqual(eventLineNames(composeEnv(mode, 0)), [], mode);
      // A key that an earlier run with the pilot left in the file is not carried on either.
      assert.deepEqual(eventLineNames(composeEnv(mode, 0, { PASS_NFT_CHALLENGE_SECRET: Keypair.random().secret() })), [], mode);
    }
  });
  withShell({ ...NEITHER, PASS_NFT: '1' }, () => {
    const first = composeEnv('sim', 0);
    assert.doesNotThrow(() => Keypair.fromSecret(first.PASS_NFT_CHALLENGE_SECRET));
    // Kept from the file for as long as the pilot stays on, as every other secret is.
    assert.equal(composeEnv('sim', 1000, first).PASS_NFT_CHALLENGE_SECRET === first.PASS_NFT_CHALLENGE_SECRET, true);
    // The pilot is a simulation: the same shell starting a Testnet copy gets no key and no setting.
    assert.deepEqual(eventLineNames(composeEnv('testnet', 0)), []);
  });
  // Inside tmux a process has no switch in its environment: it still finds the key in the file its launch wrote.
  let written;
  withPilotFile('1', (offset) => (written = composeEnv('sim', offset)), (offset, file) => {
    const read = withShell(NEITHER, () => loadRigEnv('sim', offset, file));
    assert.equal(Boolean(written.PASS_NFT_CHALLENGE_SECRET) && read.PASS_NFT_CHALLENGE_SECRET === written.PASS_NFT_CHALLENGE_SECRET, true);
  });
});

test('TICKET_EVENTS=1 and PASS_NFT=1 in the shell that starts a simulated copy switch the event line and the pilot on; nothing else in that shell reaches a settings file or a rig process', () => {
  // The files. Not asked for: no line, whatever else the shell holds.
  withShell({ ...NEITHER, ...NOT_ASKED }, () => {
    for (const mode of ['sim', 'testnet']) assert.deepEqual(eventLineNames(dotenv.parse(serializeEnv(mode, composeEnv(mode, 0)))), [], mode);
  });
  // Asked for, but for a Testnet copy: no line either.
  withShell({ ...NOT_ASKED, TICKET_EVENTS: '1', PASS_NFT: '1' }, () => assert.deepEqual(eventLineNames(composeEnv('testnet', 0)), []));
  // Asked for a simulated copy: both switches for the server and the page, and the pilot's own settings, not the shell's.
  const asked = withShell({ ...NOT_ASKED, TICKET_EVENTS: '1', PASS_NFT: '1' }, () => composeEnv('sim', 0));
  assert.deepEqual(
    [asked.TICKET_EVENTS, asked.VITE_TICKET_EVENTS, asked.PASS_NFT, asked.VITE_PASS_NFT, asked.PASS_NFT_LEDGER, asked.PASS_NFT_RPC_URL, asked.PASS_NFT_TESTNET_APPROVAL, asked.PASS_NFT_RECONCILE],
    // The pages' switch goes with the picture: on in a checkout that holds a recorded picture, off in one without
    // (safety-launch.test.mjs tries both on a copy of its own).
    ['1', 'true', '1', asked.PASS_NFT_ARTWORK_SHA256 ? 'true' : 'false', 'simulated', undefined, undefined, undefined],
  );
  // Nor the stand-in ledger's test controls, or a token that somebody else knows.
  assert.equal('PASS_NFT_SIM_CONTROLS' in asked, false);
  assert.notEqual(asked.PASS_NFT_SIM_TOKEN, NOT_ASKED.PASS_NFT_SIM_TOKEN);

  // The processes. The launcher's own environment, or the one an old tmux server kept, may hold all of it: a process of
  // a copy that was started without the switches is told that they are off, in either mode, and gets nothing else of it.
  const parent = { PATH: '/usr/bin', ...NOT_ASKED, TICKET_EVENTS: '1', PASS_NFT: '1', PASS_NFT_CHALLENGE_SECRET: 'SELSEWHERE' };
  const plain = withShell(NEITHER, () => ({ sim: composeEnv('sim', 0), testnet: composeEnv('testnet', 0) }));
  for (const mode of ['sim', 'testnet']) {
    const child = rigChildEnv(parent, plain[mode]);
    assert.deepEqual(eventLine(child), EVENTS_SAID_OFF, mode);
    assert.equal(child.PATH, '/usr/bin');
  }
  // What the copy's file says reaches its processes, whatever the parent says. The reconcile switch, which no file of the
  // rig names, is off in them.
  const child = rigChildEnv({ ...parent, TICKET_EVENTS: '0', VITE_TICKET_EVENTS: 'false', PASS_NFT: '0', VITE_PASS_NFT: 'false' }, asked);
  assert.deepEqual(eventLineNames(child), [...eventLineNames(asked), 'PASS_NFT_RECONCILE'].sort());
  for (const name of eventLineNames(asked)) assert.equal(child[name] === asked[name], true, name);
  assert.equal(child.PASS_NFT_RECONCILE, '0');
});

test('when the settings of a copy are silent on the event line and the keepsake, each of its processes is told that the five switches are off, whatever the parent held', () => {
  const plain = withShell(NEITHER, () => ({ sim: composeEnv('sim', 0), testnet: composeEnv('testnet', 0) }));
  const on = { TICKET_EVENTS: '1', VITE_TICKET_EVENTS: 'true', PASS_NFT: '1', VITE_PASS_NFT: 'true', PASS_NFT_RECONCILE: '1' };
  const empty = Object.fromEntries(Object.keys(on).map((name) => [name, '']));
  for (const mode of ['sim', 'testnet']) {
    for (const [held, parent] of Object.entries({ nothing: {}, on, off: EVENTS_SAID_OFF, empty })) {
      assert.deepEqual(eventLine(rigChildEnv({ PATH: '/usr/bin', ...parent }, plain[mode])), EVENTS_SAID_OFF, `${mode}, the parent holds ${held}`);
      // A copy whose file names one of them has that one from its file, and is told that the others are off.
      for (const name of Object.keys(on)) {
        assert.deepEqual(eventLine(rigChildEnv(parent, { ...plain[mode], [name]: on[name] })), { ...EVENTS_SAID_OFF, [name]: on[name] }, `${mode}, the file names ${name}, the parent holds ${held}`);
      }
    }
  }
});

test('a root .env that switches the event line, the keepsake or its reconcile switch on changes neither the server nor the pages of a rig', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-root-env-'));
  try {
    const names = Object.keys(EVENTS_SAID_OFF);
    const on = names.map((name) => (name.startsWith('VITE_') ? 'true' : '1'));
    writeFileSync(join(dir, '.env'), names.map((name, i) => name + '=' + on[i] + '\n').join(''));
    // The pages' side is what Vite gives them, asked first. The server's is its environment after dotenv, with which server.ts begins.
    const program = `const { loadEnv } = await import(${JSON.stringify(import.meta.resolve('vite'))});
      const pages = loadEnv('development', process.cwd());
      await import(${JSON.stringify(import.meta.resolve('dotenv/config'))});
      console.log(JSON.stringify(${JSON.stringify(names)}.map((name) => (name.startsWith('VITE_') ? pages : process.env)[name])));`;
    const read = (env) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '--eval', program], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
      assert.equal(status, 0, stderr);
      return JSON.parse(stdout);
    };
    const shell = { PATH: process.env.PATH };
    for (const mode of ['sim', 'testnet']) {
      const plain = withShell(NEITHER, () => composeEnv(mode, 617));
      assert.deepEqual(read({ ...shell, ...plain }), on, 'the control: a name that is only absent is taken from the .env');
      assert.deepEqual(read(rigChildEnv(shell, plain)), Object.values(EVENTS_SAID_OFF), mode);
    }
    // A copy that has both on has what its own file says, the pages' switch included, which goes with the picture.
    const asked = withShell({ ...NEITHER, TICKET_EVENTS: '1', PASS_NFT: '1' }, () => composeEnv('sim', 617));
    assert.deepEqual(read(rigChildEnv(shell, asked)), ['1', 'true', '1', asked.VITE_PASS_NFT, '0']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the pages of a simulated copy with the keepsake are told that its ledger is a simulation, whatever its file or the shell says, and no other copy says so', () => {
  const name = 'VITE_PASS_NFT_SIMULATED';
  for (const shell of [undefined, 'true', 'false']) {
    const start = (mode, PASS_NFT) => withShell({ ...NEITHER, PASS_NFT, [name]: shell }, () => composeEnv(mode, 0));
    assert.equal(start('sim', '1')[name], 'true');
    // Without the keepsake, and in a Testnet copy whose shell asks for it, the file has no such line and its processes have no such name.
    for (const plain of [start('sim', undefined), start('testnet', undefined), start('testnet', '1')]) {
      assert.equal(name in plain, false);
      assert.equal(name in rigChildEnv({ PATH: '/usr/bin', [name]: 'true' }, plain), false);
    }
    assert.equal(rigChildEnv({ [name]: 'false' }, start('sim', '1'))[name], 'true');
  }
  // Written into the file by hand, or left out of it: with the keepsake on it is the generated value again at the next load.
  for (const byHand of [{ [name]: 'false' }, { [name]: '' }, { [name]: undefined }]) {
    const content = (offset) => Object.fromEntries(Object.entries({ ...composeEnv('sim', offset), ...byHand }).filter(([, value]) => value !== undefined));
    withPilotFile('1', content, (offset, file) => {
      assert.notEqual(parseEnvFile(file)[name], 'true', 'the file itself does not say it');
      assert.equal(loadRigEnv('sim', offset, file)[name], 'true');
    });
  }
});

test("a value an old parent environment holds cannot stand in for a setting the pilot left out, or replace one it made", () => {
  const stale = { PATH: '/usr/bin', ...POINTED_ELSEWHERE, PASS_NFT: '0', VITE_PASS_NFT: 'false', PASS_NFT_RECONCILE: '1', PASS_NFT_ISSUER_SECRET: 'SELSEWHERE', PASS_NFT_CHALLENGE_SECRET: 'SELSEWHERE' };
  const content = (offset) => ({ ...composeEnv('sim', offset), ...POINTED_ELSEWHERE });
  withPilotFile('1', content, (offset, file) => {
    const settings = loadRigEnv('sim', offset, file);
    const child = rigChildEnv(stale, settings);
    // Every name of the pilot is the pilot's own, said to be off, or absent: no ledger, address, approval or key from the parent.
    const own = { ...EVENTS_SAID_OFF, ...settings };
    assert.deepEqual(eventLineNames(child), eventLineNames(own));
    for (const name of eventLineNames({ ...stale, ...own })) assert.equal(child[name] === own[name], true, name);
    assert.deepEqual([child.PASS_NFT_LEDGER, child.PASS_NFT_RPC_URL, child.PASS_NFT_TESTNET_APPROVAL, child.PASS_NFT_RECONCILE], ['simulated', undefined, undefined, '0']);
    assert.deepEqual(addressesOf(child).filter(({ local }) => !local).map(({ name }) => name), []);
    assert.equal(child.PATH, '/usr/bin');
  });
});

/** A settings file in a folder of its own, written as the launcher writes it by a shell that holds `shell`. The folder is removed again. */
function withLaunch(shell, browser, run) {
  const offset = 19_985;
  const folder = mkdtempSync(join(tmpdir(), 'rig-env-'));
  const file = join(folder, 'sim.env');
  try {
    withShell({ ...NEITHER, ...shell }, () => syncEnvFile('sim', offset, browser, file));
    return run(offset, file);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** What a tmux server keeps in its environment from an earlier launch that had the event line and the pilot on. */
const KEPT_BY_TMUX = { TICKET_EVENTS: '1', VITE_TICKET_EVENTS: 'true', PASS_NFT: '1', VITE_PASS_NFT: 'true' };
/** The environment of a rig process as run-in-env.mjs makes it inside tmux: the file through loadRigEnv, laid over the process's own. */
const inTmux = (kept, offset, file) => withShell({ ...NEITHER, ...kept }, () => rigChildEnv(process.env, loadRigEnv('sim', offset, file)));
/** The three public addresses that GitHub's own runner puts into the environment of every step. They are not settings of ours. */
const OF_GITHUBS_RUNNER = ['GITHUB_API_URL', 'GITHUB_GRAPHQL_URL', 'GITHUB_SERVER_URL'];
/** The names whose values are not the same in the two. */
const differing = (one, other) => Object.keys({ ...one, ...other }).filter((name) => one[name] !== other[name]).sort();

test('inside tmux the pilot is on when the file of this start says so and never because the tmux server remembers an earlier start', () => {
  // A start without the switches, the second with a public origin, which the pilot would refuse.
  for (const browser of [{}, { origin: 'http://192.168.1.20:25173' }]) {
    withLaunch({}, browser, (offset, file) => {
      const clean = inTmux({}, offset, file);
      let stale;
      assert.doesNotThrow(() => { stale = inTmux(KEPT_BY_TMUX, offset, file); }, 'no refusal that a clean shell would not meet');
      // The process is what a clean shell gives: the same contract network address, reloading as it was, the event line and the pilot off.
      assert.deepEqual(differing(clean, stale), []);
      assert.deepEqual(eventLine(stale), EVENTS_SAID_OFF);
      const closed = 'https://127.0.0.1:' + closedPort(offset);
      assert.deepEqual([stale.SOROBAN_RPC_URL, stale.VITE_SOROBAN_RPC_URL], [closed, closed]);
      assert.equal('RIG_NO_RELOAD' in parseEnvFile(file) || stale.RIG_NO_RELOAD !== clean.RIG_NO_RELOAD, false);
    });
  }
  // A start that asked for the pilot has it inside tmux, where the server's environment knows nothing of it.
  withLaunch({ PASS_NFT: '1' }, {}, (offset, file) => {
    const child = inTmux({}, offset, file);
    assert.deepEqual([child.PASS_NFT, child.VITE_PASS_NFT, child.PASS_NFT_LEDGER, child.RIG_NO_RELOAD], ['1', child.PASS_NFT_ARTWORK_SHA256 ? 'true' : 'false', 'simulated', '1']);
    assert.deepEqual(addressesOf(child).filter(({ name, local }) => !local && !OF_GITHUBS_RUNNER.includes(name)).map(({ name }) => name), []);
  });
});

test('a start that asked for the event line and not for the pilot gets no setting of the pilot from a tmux server that remembers one', () => {
  withLaunch({ TICKET_EVENTS: '1' }, {}, (offset, file) => {
    const stale = inTmux(KEPT_BY_TMUX, offset, file);
    assert.deepEqual(eventLineNames(parseEnvFile(file)), ['TICKET_EVENTS', 'VITE_TICKET_EVENTS'], 'the settings file');
    assert.deepEqual(eventLine(stale), { ...EVENTS_SAID_OFF, TICKET_EVENTS: '1', VITE_TICKET_EVENTS: 'true' }, 'the process: the pilot is off');
    assert.deepEqual(differing(inTmux({}, offset, file), stale), []);
  });
});

test("the token of the pilot's stand-in ledger is made with the pilot, stays the same from start to start, and reaches a process from its copy's file alone", () => {
  const same = (one, other) => {
    for (const name of ['PASS_NFT_SIM_TOKEN', 'PASS_NFT_CHALLENGE_SECRET']) assert.equal(Boolean(one[name]) && one[name] === other[name], true, name);
  };
  // What a parent environment can hold besides: the switch, the test controls and a token that somebody else knows.
  const REMEMBERED = { PASS_NFT: '1', PASS_NFT_SIM_CONTROLS: '1', PASS_NFT_SIM_TOKEN: 'e'.repeat(64) };
  withShell({ ...NEITHER, PASS_NFT: '1' }, () => {
    const first = composeEnv('sim', 0);
    same(first, composeEnv('sim', 0, first));
    assert.notEqual(composeEnv('sim', 0).PASS_NFT_SIM_TOKEN, first.PASS_NFT_SIM_TOKEN, 'every copy has its own');
  });
  withLaunch({ PASS_NFT: '1' }, {}, (offset, file) => {
    const start = (shell) => {
      withShell({ ...NEITHER, ...shell }, () => syncEnvFile('sim', offset, {}, file));
      return parseEnvFile(file);
    };
    const first = parseEnvFile(file);
    assert.equal(/^[0-9a-f]{64}$/.test(first.PASS_NFT_SIM_TOKEN), true, 'long enough for the stand-in, which refuses fewer than 32 characters');
    // The launcher gives its children the file through loadRigEnv and rigChildEnv, as a window inside tmux does. The
    // launcher's shell asked for the pilot; a tmux server knows nothing of it, or remembers other values.
    for (const parent of [{ PASS_NFT: '1' }, {}, REMEMBERED]) {
      const child = inTmux(parent, offset, file);
      same(first, child);
      assert.equal('PASS_NFT_SIM_CONTROLS' in child, false);
    }
    const second = start({ PASS_NFT: '1' });
    same(first, second);

    // Written into the file by hand, beside the two secrets: only those two are kept.
    writePrivateFile(file, serializeEnv('sim', { ...second, PASS_NFT_SIM_CONTROLS: '1', PASS_NFT_BY_HAND: '1' }));
    const child = inTmux({}, offset, file);
    same(first, child);
    assert.deepEqual(['PASS_NFT_SIM_CONTROLS', 'PASS_NFT_BY_HAND'].filter((name) => name in child), []);

    // The next start without the pilot: no line of it in the file, those by hand included, and in a process only that it is off.
    assert.deepEqual(eventLineNames(start({})), []);
    for (const parent of [{}, REMEMBERED]) assert.deepEqual(eventLine(inTmux(parent, offset, file)), EVENTS_SAID_OFF);
  });
});

test("a program of the pilot itself says so when it loads the settings: then the pilot's settings and its refusal hold whatever the file says", () => {
  withShell(NEITHER, () => {
    withLaunch({}, {}, (offset, file) => {
      // The file of a start without the pilot. Read as it is by default, and as the pilot's by its own programs.
      assert.deepEqual(eventLineNames(loadRigEnv('sim', offset, file)), []);
      assert.deepEqual(eventLineNames(loadRigEnv('sim', offset, file, { pilotAsked: false })), []);
      const asked = loadRigEnv('sim', offset, file, { pilotAsked: true });
      assert.deepEqual([asked.PASS_NFT, asked.PASS_NFT_LEDGER, asked.SOROBAN_RPC_URL], ['1', 'simulated', 'https://127.0.0.1:1']);
    });
    withLaunch({}, { origin: 'http://192.168.1.20:25173' }, (offset, file) => {
      assert.doesNotThrow(() => loadRigEnv('sim', offset, file));
      assert.throws(() => loadRigEnv('sim', offset, file, { pilotAsked: true }), /outside this machine/);
    });
  });
});

/** The other settings of the event line and the pilot that the server reads straight from its environment (ticketTraffic.ts, credentials.ts, server.ts, outbox.ts, nft/sweep.ts, nft/db.ts). */
const READ_BY_THE_SERVER = { TICKET_GUEST_VIEW_LIMIT: '3200', TICKET_ENTRY_KEY: 'elsewhere', RIG_LOOPBACK_ONLY: '1', PASS_NFT_SWEEP: '1', PASS_NFT_RECONCILE: '1' };
const NONE_OF_THEM = Object.fromEntries(Object.keys(READ_BY_THE_SERVER).map((name) => [name, undefined]));

test("the guest ceiling, the entry key, the loopback switch, the sweep and the reconcile switch reach a rig process from its copy's file or not at all, and it is told that the last is off", () => {
  const names = Object.keys(READ_BY_THE_SERVER);
  const parent = { PATH: '/usr/bin', ...READ_BY_THE_SERVER };
  // A copy whose start held none of them: no process of it inherits one, in either mode. The reconcile switch it has as off.
  const plain = withShell({ ...NEITHER, ...NONE_OF_THEM }, () => ({ sim: composeEnv('sim', 0), testnet: composeEnv('testnet', 0) }));
  for (const mode of ['sim', 'testnet']) {
    const child = rigChildEnv(parent, plain[mode]);
    assert.deepEqual(names.filter((name) => name in child).map((name) => [name, child[name]]), [['PASS_NFT_RECONCILE', '0']], mode);
    assert.equal(child.PATH, '/usr/bin');
  }
  // Nor inside tmux, from a server that remembers them: the process is what a clean shell gives.
  withLaunch(NONE_OF_THEM, {}, (offset, file) => {
    assert.deepEqual(differing(inTmux(NONE_OF_THEM, offset, file), inTmux(READ_BY_THE_SERVER, offset, file)), []);
  });
  // What the copy's own settings name is the process's, whatever the parent holds.
  const asked = withShell({ ...NEITHER, ...NONE_OF_THEM, RIG_LOOPBACK_ONLY: '1', PASS_NFT: '1' }, () => composeEnv('sim', 0));
  const child = rigChildEnv({ ...parent, RIG_LOOPBACK_ONLY: '0' }, { ...asked, TICKET_GUEST_VIEW_LIMIT: '1600' });
  assert.deepEqual(
    [child.RIG_LOOPBACK_ONLY, child.PASS_NFT_SWEEP, child.TICKET_GUEST_VIEW_LIMIT, child.TICKET_ENTRY_KEY, child.PASS_NFT_RECONCILE],
    ['1', '0', '1600', undefined, '0'],
  );
  // The rig writes the loopback switch for a simulated copy whose shell asks, and the pilot's own sweep setting. The
  // ceiling, the entry key and the reconcile switch it never writes, whatever the shell holds: a rig process has neither
  // of the first two, and the third as off.
  const full = withShell({ ...READ_BY_THE_SERVER, TICKET_EVENTS: '1', PASS_NFT: '1' }, () => ({ sim: composeEnv('sim', 0), testnet: composeEnv('testnet', 0) }));
  assert.deepEqual(names.filter((name) => name in full.sim), ['RIG_LOOPBACK_ONLY', 'PASS_NFT_SWEEP']);
  assert.deepEqual([full.sim.RIG_LOOPBACK_ONLY, full.sim.PASS_NFT_SWEEP], ['1', '0']);
  assert.deepEqual(names.filter((name) => name in full.testnet), []);
});

test('each copy has its own Vite dependency cache', () => {
  assert.equal(composeEnv('sim', 0).RIG_VITE_CACHE_DIR, '.rig/vite/sim');
  assert.equal(composeEnv('sim', 1000).RIG_VITE_CACHE_DIR, '.rig/vite/sim-1000');
  assert.equal(composeEnv('testnet', 1000).RIG_VITE_CACHE_DIR, '.rig/vite/testnet-1000');
});

/** Every host a value names: the URL's own, and anything shaped like a public domain or IPv4 address inside it. */
function hostsIn(value) {
  const named = value.match(/(?<![\w.-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?![\w.-])|\b\d{1,3}(?:\.\d{1,3}){3}\b/gi) ?? [];
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? [new URL(value).hostname] : [];
  return [...new Set([...url, ...named])];
}

test('a sim settings file names no public host at all, in any value', () => {
  // The sender's address ends in .test, a name that can never exist on the internet (RFC 6761).
  const local = (host) => host === '127.0.0.1' || host.endsWith('.test');
  for (const offset of [0, 4089, 20000]) {
    const written = dotenv.parse(serializeEnv('sim', composeEnv('sim', offset, {}, { ledgerFile: '.rig/sim-ledger/x.json' })));
    const named = Object.entries(written).filter(([name]) => !/_(FILE|DIR)$/.test(name))
      .flatMap(([name, value]) => hostsIn(value).filter((host) => !local(host)).map((host) => `${name}: ${host}`));
    assert.deepEqual(named, []);
    assert.doesNotMatch(Object.values(written).join('\n'), /stellar\.(org|expert)|soroswap|reflector/i);
  }
  // The scan itself finds what it is for.
  assert.deepEqual(hostsIn('https://soroban-testnet.stellar.org'), ['soroban-testnet.stellar.org']);
  assert.deepEqual(hostsIn('soroban-testnet.stellar.org:443'), ['soroban-testnet.stellar.org']);
});

test('the sim contract network address is loopback on a port the rig never binds, for the server and the browser', () => {
  for (const offset of [0, 1000, 4089]) {
    const env = composeEnv('sim', offset);
    const closed = `https://127.0.0.1:${closedPort(offset)}`;
    assert.deepEqual([env.SOROBAN_RPC_URL, env.VITE_SOROBAN_RPC_URL], [closed, closed]);
    assert.ok(!Object.values(rigPorts(offset)).includes(closedPort(offset)));
    // https on purpose: the SDK's contract client refuses plain http before it tries to connect, so with http the
    // old code would stop at a settings error instead of taking its normal path to a refused connection.
    assert.doesNotThrow(() => new rpc.Server(env.SOROBAN_RPC_URL));
  }
});

test('a sim settings file from before this rule is corrected as it is read; no other address or mode is', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-env-'));
  const read = (mode, values) => {
    writePrivateFile(join(dir, 'x.env'), serializeEnv(mode, values));
    return parseEnvFile(join(dir, 'x.env'));
  };
  const at = (url) => ({ SOROBAN_RPC_URL: url, VITE_SOROBAN_RPC_URL: url });
  try {
    const sim = composeEnv('sim', 4089);
    // Rigs already on disk, or running, hold the old default: they must not need repair by hand.
    assert.deepEqual(read('sim', { ...sim, ...at('https://soroban-testnet.stellar.org') }), sim);
    // Any other outside address was put there by someone, so it is refused, not quietly replaced.
    assert.equal(allSafetyProblems(read('sim', { ...sim, ...at('https://soroban.stellar.org') })).length, 2);
    assert.equal(allSafetyProblems(read('sim', { ...sim, HORIZON_URL: 'https://horizon-testnet.stellar.org' })).length, 1);
    const testnet = composeEnv('testnet', 4089);
    assert.deepEqual(read('testnet', testnet), testnet);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const TESTNET_FILES = [
  '27b757faee33998b87100170f2b3bdc341a98b8e1fa0e38c00ee2d1fd0c7806e',
  'd6ce416fb8dba2cefd172730f6412aa998f6466e417b968a517e8a6c183a4462',
  '46d39a5a7a8a1922110553f59fc9b2d724b6e99365ebf3c4a8a86e4558c1bf8e',
];

test('the testnet settings file is unchanged, byte for byte', () => {
  // SHA-256 of the file as written before the sim lost its route to Testnet, plus the one line added since
  // (LISTEN_HOST=127.0.0.1: the API and worker listen on loopback). Secrets are placeholders here. A
  // deliberate change to the Testnet settings updates these; a change meant for the sim must not.
  const digest = (offset, browser) => createHash('sha256').update(serializeEnv('testnet', derivedSettings('testnet', offset, { RIG_DB_PASSWORD: 'x' }, browser))).digest('hex');
  assert.deepEqual([digest(0), digest(4089), digest(0, { realWallet: true })], TESTNET_FILES);
});

// ---------------------------------------------------------------- Studio's USDC funding

/** The settings a launch writes for the switches its shell carries. */
const launched = (mode, shell, existing = {}, browser = {}) => composeEnv(mode, 617, existing, { ...browser, studioUsdc: rigConfig.studioUsdcSwitches(shell) });
/** The same settings with a placeholder for the secrets, so that whole files can be compared. offered: a person's start, npm run demo or demo:testnet (up.mjs --offer-usdc). */
const written = (mode, shell = {}, { offered = false, offset = 617, ...browser } = {}) => derivedSettings(mode, offset, { RIG_DB_PASSWORD: 'x' }, { ...browser, studioUsdc: rigConfig.studioUsdcSwitches(shell, { offered }) });

/** What only the simulated ledger has; no Testnet settings file may ever name one of these. */
const SIMULATION_ONLY = ['SIM_DEMO_USDC', 'SIM_ASSETS_URL', 'VITE_STUDIO_USDC_ISSUER', 'VITE_DEV_WALLET_PROMPT', 'USDC_ISSUER'];
/** What switches the funding on for Stellar Testnet, next to STUDIO_USDC_FUNDING; no simulated copy's file names one. */
const TESTNET_ONLY = ['STUDIO_USDC_FUNDING_TESTNET', 'VITE_STUDIO_USDC_TESTNET_ROUTE'];
const PHONE_ORIGIN = 'http://192.168.1.20:25173';
/** What a rig process is told of this line when its copy's settings file does not name it. */
const SAID_OFF = { STUDIO_USDC_FUNDING: 'false', STUDIO_USDC_FUNDING_TESTNET: 'false', VITE_STUDIO_USDC_TESTNET_ROUTE: 'false', USDC_ISSUER: '' };
/** The file-only settings an environment holds. */
const fileOnly = (env) => Object.fromEntries(FILE_ONLY_SETTINGS.filter((name) => name in env).map((name) => [name, env[name]]));

test('with no switch a copy is as it was: the flag false, guests offered USDC, no walkthrough, no prompt', () => {
  for (const env of [composeEnv('sim', 617), launched('sim', {})]) {
    assert.deepEqual(
      [env.STUDIO_USDC_FUNDING, env.USDC_PAYOUTS, env.SIM_DEMO_USDC, env.VITE_DEV_WALLET_PROMPT, env.STUDIO_USDC_QUOTE_SECONDS, env.STUDIO_USDC_TOLERANCE_BPS],
      ['false', 'true', '0', 'false', undefined, undefined],
    );
    assert.equal(demoUsdcFromEnv(env), false);
    assert.deepEqual(allSafetyProblems(env), []);
  }
});

test('RIG_STUDIO_USDC_FUNDING=1 switches Studio\'s USDC funding on for that copy only, and leaves its guests what they are offered: XLM, or USDC', () => {
  const on = launched('sim', { RIG_STUDIO_USDC_FUNDING: '1' });
  assert.deepEqual(
    [on.STUDIO_USDC_FUNDING, on.USDC_PAYOUTS, on.STUDIO_USDC_QUOTE_SECONDS, on.STUDIO_USDC_TOLERANCE_BPS, on.SIM_DEMO_USDC, on.VITE_DEV_WALLET_PROMPT],
    ['true', 'true', '30', '50', '0', 'false'],
  );
  assert.deepEqual(allSafetyProblems(on), []);
  // The base's handling of the contract network stays: a closed port on this machine, never Testnet, never the simulator.
  assert.equal(on.SOROBAN_RPC_URL, composeEnv('sim', 617).SOROBAN_RPC_URL);
  assert.notEqual(on.SOROBAN_RPC_URL, on.HORIZON_URL);
  assert.equal(on.VITE_SOROSWAP_SWAP, undefined);
  // Its own numbers, from the launching shell.
  const tuned = launched('sim', { RIG_STUDIO_USDC_FUNDING: '1', STUDIO_USDC_QUOTE_SECONDS: '85', STUDIO_USDC_TOLERANCE_BPS: '0' });
  assert.deepEqual([tuned.STUDIO_USDC_QUOTE_SECONDS, tuned.STUDIO_USDC_TOLERANCE_BPS], ['85', '0']);
  assert.deepEqual(TESTNET_ONLY.filter((name) => name in on), [], 'a simulated copy never names the Testnet switches');
  // Gone again at the next launch without the switch.
  const off = launched('sim', {}, on);
  assert.deepEqual([off.STUDIO_USDC_FUNDING, off.USDC_PAYOUTS, off.STUDIO_USDC_QUOTE_SECONDS], ['false', 'true', undefined]);
  // The walkthrough and the wallet prompt are the simulation's: without the funding switch a Testnet settings file names nothing of this.
  const testnet = launched('testnet', { RIG_STUDIO_USDC_DEMO: '1', RIG_DEV_WALLET_PROMPT: '1' });
  assert.equal(testnet.USDC_PAYOUTS, 'true');
  assert.deepEqual(FILE_ONLY_SETTINGS.filter((name) => name in testnet), [], 'a Testnet settings file names none of them (it is pinned byte for byte above)');
});

test('npm run demo offers funding from USDC on the simulated ledger: each new wallet starts with simulated USDC, and the wallet signs without a prompt', () => {
  const demo = (shell, browser) => {
    const env = written('sim', shell, { offered: true, ...browser });
    assert.deepEqual([demoUsdcFromEnv(env), TESTNET_ONLY.filter((name) => name in env)], [env.SIM_DEMO_USDC === '1', []], 'the simulator grants USDC from these very settings');
    return [env.STUDIO_USDC_FUNDING, env.STUDIO_USDC_QUOTE_SECONDS, env.STUDIO_USDC_TOLERANCE_BPS, env.SIM_DEMO_USDC, env.VITE_DEV_WALLET_PROMPT, env.USDC_PAYOUTS];
  };
  assert.deepEqual(demo(), ['true', '90', '50', '1', 'false', 'true']);
  assert.deepEqual(demo({}, { offset: 0 }), demo(), 'at the ports of a fresh clone');
  assert.deepEqual(demo({}, { origin: PHONE_ORIGIN }), demo(), 'with phones let in: the coins are simulated');
  // Every switch the shell gives decides its own part and leaves the rest.
  assert.deepEqual(demo({ RIG_STUDIO_USDC_DEMO: '0' }), ['true', '90', '50', '0', 'false', 'true']);
  assert.deepEqual(demo({ RIG_DEV_WALLET_PROMPT: '1' }), ['true', '90', '50', '1', 'true', 'true']);
  assert.deepEqual(demo({ RIG_USDC_PAYOUTS: '0' }), ['true', '90', '50', '1', 'false', 'false']);
  assert.deepEqual(demo({ STUDIO_USDC_QUOTE_SECONDS: '45', STUDIO_USDC_TOLERANCE_BPS: '0' }), ['true', '45', '0', '1', 'false', 'true']);
  // Asked for the walkthrough it is the walkthrough: the same file.
  assert.deepEqual(written('sim', { RIG_STUDIO_USDC_DEMO: '1' }, { offered: true }), written('sim', { RIG_STUDIO_USDC_FUNDING: '1', RIG_STUDIO_USDC_DEMO: '1' }));
});

test('npm run demo:testnet offers it on Stellar Testnet: five lines are added to the settings, and nothing of the simulation', () => {
  const plain = written('testnet');
  const env = written('testnet', {}, { offered: true });
  assert.deepEqual(env, {
    ...plain, STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_FUNDING_TESTNET: 'true', STUDIO_USDC_QUOTE_SECONDS: '90', STUDIO_USDC_TOLERANCE_BPS: '50', VITE_STUDIO_USDC_TESTNET_ROUTE: 'true',
  });
  assert.deepEqual(SIMULATION_ONLY.filter((name) => name in env), []);
  assert.deepEqual(allSafetyProblems(env), []);
  // demo:verify:testnet and every other start get the same with the switch, and none of it without.
  assert.deepEqual(written('testnet', { RIG_STUDIO_USDC_FUNDING: '1' }), env);
  // Its own numbers, from the launching shell. The switches of the simulated copy change nothing here.
  assert.deepEqual(written('testnet', { STUDIO_USDC_QUOTE_SECONDS: '45', STUDIO_USDC_TOLERANCE_BPS: '0' }, { offered: true }), { ...env, STUDIO_USDC_QUOTE_SECONDS: '45', STUDIO_USDC_TOLERANCE_BPS: '0' });
  assert.deepEqual(written('testnet', { RIG_STUDIO_USDC_DEMO: '1', RIG_DEV_WALLET_PROMPT: '1', RIG_USDC_PAYOUTS: '0' }, { offered: true }), env);
});

test('RIG_STUDIO_USDC_FUNDING=0 wins over the offer: the settings file is byte for byte the one of a start without it', () => {
  for (const [mode, ...browsers] of [['sim', {}, { origin: PHONE_ORIGIN }, { ledgerFile: '.rig/sim-ledger/x.json' }], ['testnet', {}, { origin: PHONE_ORIGIN }, { realWallet: true }]]) {
    for (const browser of browsers) {
      assert.equal(serializeEnv(mode, written(mode, { RIG_STUDIO_USDC_FUNDING: '0' }, { offered: true, ...browser })), serializeEnv(mode, derivedSettings(mode, 617, { RIG_DB_PASSWORD: 'x' }, browser)));
    }
  }
});

test('on Stellar Testnet it stays off with a real wallet or a public origin, asked for or offered: the settings file is byte for byte what it was', () => {
  const digest = (browser) => createHash('sha256').update(serializeEnv('testnet', derivedSettings('testnet', 0, { RIG_DB_PASSWORD: 'x' }, browser))).digest('hex');
  const ask = { RIG_STUDIO_USDC_FUNDING: '1' };
  for (const studioUsdc of [rigConfig.studioUsdcSwitches({}, { offered: true }), rigConfig.studioUsdcSwitches(ask), rigConfig.studioUsdcSwitches(ask, { offered: true })]) {
    assert.equal(digest({ realWallet: true, studioUsdc }), TESTNET_FILES[2]);
    for (const browser of [{ origin: PHONE_ORIGIN }, { origin: PHONE_ORIGIN, realWallet: true }]) assert.equal(digest({ ...browser, studioUsdc }), digest(browser));
    assert.notEqual(digest({ studioUsdc }), TESTNET_FILES[0], 'it is on without them');
  }
  assert.equal(digest({ studioUsdc: rigConfig.studioUsdcSwitches({ RIG_STUDIO_USDC_FUNDING: '0' }, { offered: true }) }), TESTNET_FILES[0]);
});

test('a simulated start writes its settings file twice: the second write adds the ledger file and changes nothing else, and the next start without the offer has none of it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-usdc-writes-'));
  try {
    const path = join(dir, 'sim.env');
    const write = (offered, more = {}) => syncEnvFile('sim', 617, { studioUsdc: rigConfig.studioUsdcSwitches({}, { offered }), ...more }, path) && parseEnvFile(path);
    const first = write(true);
    const second = write(true, { ledgerFile: '.rig/sim-ledger/x.json' });
    assert.deepEqual(Object.keys(second).filter((name) => second[name] !== first[name]), ['SIM_LEDGER_FILE']);
    assert.deepEqual([second.STUDIO_USDC_FUNDING, second.STUDIO_USDC_QUOTE_SECONDS, second.SIM_DEMO_USDC], ['true', '90', '1']);
    const next = write(false);
    assert.deepEqual([next.STUDIO_USDC_FUNDING, next.STUDIO_USDC_QUOTE_SECONDS, next.SIM_DEMO_USDC], ['false', undefined, '0']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('RIG_USDC_PAYOUTS=0 pays the guests of that simulated copy in XLM only, whatever else is switched on; the next launch offers USDC again', () => {
  for (const shell of [{}, { RIG_STUDIO_USDC_FUNDING: '1' }, { RIG_STUDIO_USDC_FUNDING: '1', RIG_STUDIO_USDC_DEMO: '1' }]) {
    const xlmOnly = launched('sim', { ...shell, RIG_USDC_PAYOUTS: '0' });
    assert.equal(xlmOnly.USDC_PAYOUTS, 'false');
    assert.deepEqual({ ...xlmOnly, USDC_PAYOUTS: 'true' }, launched('sim', { ...shell, RIG_USDC_PAYOUTS: '1' }, xlmOnly), 'it changes that one setting, and does not outlive its launch');
    assert.deepEqual(allSafetyProblems(xlmOnly), []);
  }
  assert.equal(launched('testnet', { RIG_USDC_PAYOUTS: '0' }).USDC_PAYOUTS, 'true', 'a Testnet copy is as it was');
  // The app's own name in the launching shell, or one an old tmux server kept, switches nothing.
  assert.equal(launched('sim', { USDC_PAYOUTS: 'false' }).USDC_PAYOUTS, 'true');
  assert.equal(rigChildEnv({ USDC_PAYOUTS: 'false' }, launched('sim', {})).USDC_PAYOUTS, 'true');
});

test('RIG_STUDIO_USDC_DEMO=1 is the walkthrough: with the funding switch only, on this machine only', () => {
  const demo = launched('sim', { RIG_STUDIO_USDC_FUNDING: '1', RIG_STUDIO_USDC_DEMO: '1' });
  assert.deepEqual([demo.STUDIO_USDC_QUOTE_SECONDS, demo.SIM_DEMO_USDC, demo.VITE_DEV_WALLET_PROMPT], ['90', '1', 'true']);
  assert.equal(demoUsdcFromEnv(demo), true, 'the simulator grants USDC from these very settings');
  assert.equal(launched('sim', { RIG_STUDIO_USDC_FUNDING: '1', RIG_STUDIO_USDC_DEMO: '1', STUDIO_USDC_QUOTE_SECONDS: '85' }).STUDIO_USDC_QUOTE_SECONDS, '85');
  // Without the funding switch, with a real wallet or with a public origin there is no walkthrough.
  const none = [
    launched('sim', { RIG_STUDIO_USDC_DEMO: '1' }),
    launched('sim', { RIG_STUDIO_USDC_FUNDING: '1', RIG_STUDIO_USDC_DEMO: '1' }, {}, { realWallet: true }),
    launched('sim', { RIG_STUDIO_USDC_FUNDING: '1', RIG_STUDIO_USDC_DEMO: '1' }, {}, { origin: 'http://192.168.1.20:25173' }),
    launched('sim', { RIG_STUDIO_USDC_FUNDING: '1' }, demo), // the walkthrough's settings do not outlive its launch
  ];
  for (const env of none) {
    assert.deepEqual([env.SIM_DEMO_USDC, env.VITE_DEV_WALLET_PROMPT], ['0', 'false']);
    assert.equal(demoUsdcFromEnv(env), false);
  }
});

test('the settings file carries the wallet prompt only from RIG_DEV_WALLET_PROMPT (or the walkthrough): a parent shell cannot switch it on', (t) => {
  const asked = launched('sim', { RIG_DEV_WALLET_PROMPT: '1' });
  assert.equal(asked.VITE_DEV_WALLET_PROMPT, 'true');
  assert.equal(asked.STUDIO_USDC_FUNDING, 'false', 'it needs no other switch');
  assert.equal(launched('sim', { RIG_DEV_WALLET_PROMPT: '1' }, {}, { realWallet: true }).VITE_DEV_WALLET_PROMPT, 'false', 'a real wallet prompts for itself');
  assert.equal(launched('sim', {}, asked).VITE_DEV_WALLET_PROMPT, 'false', 'and it does not outlive its launch');
  // The app's own variables in the launching shell, or in the environment a tmux server kept from an earlier
  // day, decide nothing: a rig process gets them from its copy's settings file or not at all.
  const parent = {
    PATH: '/usr/bin', VITE_DEV_WALLET_PROMPT: 'true', STUDIO_USDC_FUNDING: 'true', SIM_DEMO_USDC: '1', STUDIO_USDC_QUOTE_SECONDS: '300', STUDIO_USDC_TOLERANCE_BPS: '10000', VITE_STUDIO_USDC_ISSUER: 'GELSEWHERE',
    STUDIO_USDC_FUNDING_TESTNET: 'true', VITE_STUDIO_USDC_TESTNET_ROUTE: 'true', USDC_ISSUER: 'GELSEWHERE', SIM_ASSETS_URL: 'http://127.0.0.1:1/__sim/assets',
  };
  const saved = { ...process.env };
  Object.assign(process.env, parent);
  t.after(() => {
    for (const name of Object.keys(parent)) {
      if (saved[name] === undefined) delete process.env[name];
      else process.env[name] = saved[name];
    }
  });
  const sim = dotenv.parse(serializeEnv('sim', launched('sim', parent)));
  assert.deepEqual([sim.VITE_DEV_WALLET_PROMPT, sim.STUDIO_USDC_FUNDING, sim.SIM_DEMO_USDC], ['false', 'false', '0'], 'the file is written from the RIG_ switches alone');
  const inSim = rigChildEnv(process.env, sim);
  assert.deepEqual(
    [inSim.VITE_DEV_WALLET_PROMPT, inSim.STUDIO_USDC_FUNDING, inSim.SIM_DEMO_USDC, inSim.STUDIO_USDC_QUOTE_SECONDS, inSim.STUDIO_USDC_TOLERANCE_BPS, inSim.VITE_STUDIO_USDC_ISSUER, inSim.PATH],
    ['false', 'false', '0', undefined, undefined, sim.VITE_STUDIO_USDC_ISSUER, '/usr/bin'],
  );
  const inTestnet = rigChildEnv(process.env, dotenv.parse(serializeEnv('testnet', launched('testnet', parent))));
  assert.deepEqual(fileOnly(inTestnet), SAID_OFF, 'a Testnet process is told that it is off, and gets nothing of the parent');
  assert.equal(inTestnet.PATH, '/usr/bin');
  assert.equal(rigChildEnv(parent, launched('sim', { RIG_DEV_WALLET_PROMPT: '1' })).VITE_DEV_WALLET_PROMPT, 'true');
});

test('the app\'s own names in the launching shell, or kept by an old tmux server, change nothing in either mode, whether funding from USDC is offered or not', () => {
  // Said once one way and once the other, so that one of them contradicts what the start decides. (The two numbers are the
  // shell's to give while the funding is on, so they are not among these.)
  const ON = { STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_FUNDING_TESTNET: 'true', VITE_STUDIO_USDC_TESTNET_ROUTE: 'true', SIM_DEMO_USDC: '1', VITE_DEV_WALLET_PROMPT: 'true' };
  const OFF = { STUDIO_USDC_FUNDING: 'false', STUDIO_USDC_FUNDING_TESTNET: 'false', VITE_STUDIO_USDC_TESTNET_ROUTE: 'false', SIM_DEMO_USDC: '0', VITE_DEV_WALLET_PROMPT: 'false' };
  const elsewhere = { VITE_STUDIO_USDC_ISSUER: 'GELSEWHERE', USDC_ISSUER: 'GELSEWHERE', SIM_ASSETS_URL: 'http://127.0.0.1:1/__sim/assets' };
  const shell = { PATH: '/usr/bin' };
  for (const mode of ['sim', 'testnet']) {
    for (const offered of [false, true]) {
      const settings = written(mode, shell, { offered });
      for (const names of [ON, OFF]) {
        const parent = { ...shell, ...names, ...elsewhere };
        assert.deepEqual(written(mode, parent, { offered }), settings, 'the settings file');
        assert.deepEqual(rigChildEnv(parent, settings), { ...shell, ...SAID_OFF, ...EVENTS_SAID_OFF, ...settings }, 'the environment of every process');
      }
      // Every name of this line in a settings file is one the launching shell cannot give to a process.
      const named = Object.keys(settings).filter((name) => /USDC_FUNDING|STUDIO_USDC|DEMO_USDC|USDC_ISSUER|SIM_ASSETS|WALLET_PROMPT/.test(name));
      assert.deepEqual(named.filter((name) => !FILE_ONLY_SETTINGS.includes(name)), []);
    }
  }
});

/** Every reason for which a Testnet copy has funding from USDC off: the shell's switches, and how it is started. */
const OFF_ON_TESTNET = [
  ['RIG_STUDIO_USDC_FUNDING=0', { RIG_STUDIO_USDC_FUNDING: '0' }, { offered: true }],
  ['a real wallet', {}, { offered: true, realWallet: true }],
  ['a public origin', {}, { offered: true, origin: PHONE_ORIGIN }],
  ['a start that does not offer it', {}, {}],
];

test('with funding from USDC off on Stellar Testnet, for whatever reason, every process is told so; what a settings file names reaches a process as it is', () => {
  const shell = { PATH: '/usr/bin' };
  for (const [why, switches, start] of OFF_ON_TESTNET) {
    const settings = written('testnet', switches, start);
    assert.deepEqual(fileOnly(settings), {}, why + ': the settings file names none of it');
    assert.deepEqual(rigChildEnv(shell, settings), { ...shell, ...EVENTS_SAID_OFF, ...settings, ...SAID_OFF }, why);
  }
  const on = written('testnet', {}, { offered: true });
  assert.deepEqual(rigChildEnv(shell, on), { ...shell, ...EVENTS_SAID_OFF, ...on, USDC_ISSUER: '' }, 'on: its five lines, and Circle\'s USDC');
  for (const offered of [false, true]) {
    const sim = written('sim', {}, { offered });
    assert.deepEqual(rigChildEnv(shell, sim), { ...shell, ...EVENTS_SAID_OFF, ...sim, STUDIO_USDC_FUNDING_TESTNET: 'false', VITE_STUDIO_USDC_TESTNET_ROUTE: 'false', USDC_ISSUER: '' }, 'a simulated copy');
  }
});

test('a root .env that switches funding from USDC on, or names another USDC, changes neither the server nor the page of a rig', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-root-env-'));
  try {
    const circle = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
    const another = Keypair.random().publicKey();
    writeFileSync(join(dir, '.env'), 'STUDIO_USDC_FUNDING=true\nSTUDIO_USDC_FUNDING_TESTNET=true\nVITE_STUDIO_USDC_TESTNET_ROUTE=true\nUSDC_ISSUER=' + another + '\n');
    // The server's side as server.ts and outbox.ts begin: dotenv first, then the validated settings. The page's: what Vite gives it.
    const program = `await import(${JSON.stringify(import.meta.resolve('dotenv/config'))});
      const { env } = await import(${JSON.stringify(new URL('../../../server/src/config/env.ts', import.meta.url).href)});
      const { loadEnv } = await import(${JSON.stringify(import.meta.resolve('vite'))});
      console.log(JSON.stringify([env.STUDIO_USDC_FUNDING, env.STUDIO_USDC_FUNDING_TESTNET, env.USDC_ISSUER, loadEnv('development', process.cwd()).VITE_STUDIO_USDC_TESTNET_ROUTE]));`;
    const read = (env) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), '--input-type=module', '--eval', program], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 });
      assert.equal(status, 0, stderr);
      return JSON.parse(stdout);
    };
    const shell = { PATH: process.env.PATH };
    const settings = (mode, switches, { offered = false, ...browser }) => composeEnv(mode, 617, {}, { ...browser, studioUsdc: rigConfig.studioUsdcSwitches(switches, { offered }) });
    const plain = settings('testnet', {}, {});
    assert.deepEqual(read({ ...shell, ...plain }), ['true', 'true', another, 'true'], 'the control: a name that is only absent is taken from the .env');
    for (const [why, switches, start] of OFF_ON_TESTNET) assert.deepEqual(read(rigChildEnv(shell, settings('testnet', switches, start))), ['false', 'false', circle, 'false'], why);
    assert.deepEqual(read(rigChildEnv(shell, settings('testnet', {}, { offered: true }))), ['true', 'true', circle, 'true'], 'on, with Circle\'s USDC');
    // In a simulated copy with-sim-usdc.mjs then puts the simulator's own issuer in place of the empty one (its own test).
    assert.deepEqual(read(rigChildEnv(shell, settings('sim', {}, {}))), ['false', 'false', circle, 'false'], 'a simulated copy');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every simulated copy names the simulator\'s fixed USDC issuer for the page; Testnet names none', () => {
  for (const env of [composeEnv('sim', 0), composeEnv('sim', 617), launched('sim', { RIG_STUDIO_USDC_FUNDING: '1' })]) assert.equal(env.VITE_STUDIO_USDC_ISSUER, SIM_USDC_ISSUER);
  assert.equal(composeEnv('testnet', 0).VITE_STUDIO_USDC_ISSUER, undefined);
});

test('no settings file is written with a quote that holds for less than 10 seconds, whoever asks', () => {
  const switches = (quoteSeconds, demo = false) => ({ funding: true, demo, walletPrompt: false, quoteSeconds, toleranceBps: null });
  // What the rig itself sets: 30 seconds, and 90 in the walkthrough.
  assert.equal(composeEnv('sim', 617, {}, { studioUsdc: switches(null) }).STUDIO_USDC_QUOTE_SECONDS, '30');
  assert.equal(composeEnv('sim', 617, {}, { studioUsdc: switches(null, true) }).STUDIO_USDC_QUOTE_SECONDS, '90');
  assert.equal(composeEnv('sim', 617, {}, { studioUsdc: switches('10') }).STUDIO_USDC_QUOTE_SECONDS, '10');
  // A caller that does not go through the launcher's own reading of the shell is held to the same least.
  for (const short of ['9', '4', '1', '0']) {
    for (const demo of [false, true]) {
      assert.throws(() => composeEnv('sim', 617, {}, { studioUsdc: switches(short, demo) }), /STUDIO_USDC_QUOTE_SECONDS must be a whole number from 10 to 300/, short);
    }
  }
  assert.throws(() => composeEnv('sim', 617, {}, { studioUsdc: switches('301') }), /from 10 to 300/);
  // On Testnet a person reads the quote while the network's fees and prices are read inside that time: 90 seconds, and the same limits.
  assert.equal(composeEnv('testnet', 617, {}, { studioUsdc: switches(null) }).STUDIO_USDC_QUOTE_SECONDS, '90');
  for (const wrong of ['9', '301']) assert.throws(() => composeEnv('testnet', 617, {}, { studioUsdc: switches(wrong) }), /from 10 to 300/, wrong);
});

// ---------------------------------------------------------------- npm run demo -- --events: the event line and the keepsake together, or not at all

import { processTable } from './processes.mjs';

/** The settings files of a simulated copy that asks for neither: at offsets 0 and 4089, and for npm run demo at offset 0. */
const SIM_FILES = [
  'f784352d480ebd819acdef7c63b21fc2baa82234e33ed913c8feeeade0e9c00e',
  '72130fb8ee421e1fb88d3d9bf3fa78cdf6dd528a3f93ac186da90bf0f1337a42',
  'ab4fdc244dbdb1109a78be8b5d316d1611aeb012d67933e01d0314b0aab26294',
];

test('without --events and without PASS_NFT in the shell a simulated copy is what it was: settings byte for byte, ports, processes', () => {
  withShell({ ...NEITHER, RIG_LOOPBACK_ONLY: undefined }, () => {
    // SHA-256 of the file as it was written before the option existed, with a placeholder for the secrets. A deliberate
    // change to a simulated copy's settings updates these; the option must not.
    const digest = (offset, offered) => createHash('sha256').update(serializeEnv('sim', written('sim', {}, { offered, offset }))).digest('hex');
    assert.deepEqual([digest(0), digest(4089), digest(0, true)], SIM_FILES);
    for (const offset of [0, 4089]) {
      const env = composeEnv('sim', offset);
      // The generated secrets are the only other lines, and none of them is the pilot's.
      const settings = written('sim', {}, { offset });
      assert.deepEqual(Object.keys(env).filter((name) => !(name in settings)), [
        'JWT_SECRET', 'LINK_SIGNING_KEY', 'POSTER_SIGNING_KEY', 'ESCROW_WEBHOOK_SECRET', 'RESEND_API_KEY', 'RIG_DB_PASSWORD', 'DISTRIBUTION_SECRET', 'WEB_AUTH_SERVER_SECRET',
      ]);
      // As a start makes them of these settings (launcher.mjs, run-in-env.mjs).
      const ports = rigConfig.keepsakePorts(offset, rigConfig.keepsakeOn('sim', env));
      const usual = { api: 24000, worker: 24002, scheduler: 24003, mail: 24025, sim: 24080, web: 25173, db: 25432 };
      assert.deepEqual(ports, Object.fromEntries(Object.entries(usual).map(([name, port]) => [name, port + offset])));
      assert.deepEqual(processTable('sim', ports).map(({ name, port }) => [name, port - offset]), [
        ['sim', 24080], ['mail', 24025], ['api', 24000], ['worker', 24002], ['sched', 24003], ['web', 25173],
      ]);
    }
  });
});

test('with both names, as --events sets them, a simulated copy has the event line, the keepsake and its ledger as one more process, and passes the safety rules', () => {
  withShell({ ...NEITHER, TICKET_EVENTS: '1', PASS_NFT: '1' }, () => {
    for (const offset of [0, 4089]) {
      const env = composeEnv('sim', offset);
      assert.deepEqual([env.TICKET_EVENTS, env.VITE_TICKET_EVENTS, env.PASS_NFT, env.VITE_PASS_NFT, env.PASS_NFT_LEDGER], ['1', 'true', '1', env.PASS_NFT_ARTWORK_SHA256 ? 'true' : 'false', 'simulated']);
      const ports = rigConfig.keepsakePorts(offset, rigConfig.keepsakeOn('sim', env));
      const row = processTable('sim', ports).find(({ name }) => name === 'nft-sim');
      assert.equal(row.port, 24090 + offset);
      // Where the server asks, where the ledger listens and what rig:reset removes are the same in every place that names them.
      assert.deepEqual([env.PASS_NFT_SIM_URL, env.PASS_NFT_SIM_PORT, env.PASS_NFT_SIM_FILE], [`http://127.0.0.1:${row.port}`, String(row.port), rigConfig.keepsakeLedgerFile(offset)]);
      // The next start and the doctor judge this very file.
      assert.deepEqual(allSafetyProblems(env), []);
    }
    // The same shell starting a Testnet copy: neither, and no process.
    const testnet = composeEnv('testnet', 0);
    assert.deepEqual(eventLineNames(testnet), []);
    assert.deepEqual(rigConfig.keepsakePorts(0, rigConfig.keepsakeOn('testnet', testnet)), rigPorts(0));
  });
});

test('a Testnet start with --events adds the settings that were decided for it and no key, with the keepsake too; the next start without it writes the file it always wrote', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rig-testnet-events-'));
  const pages = { TICKET_EVENTS: '1', VITE_TICKET_EVENTS: 'true' };
  const keepsake = { ...pages, PASS_NFT: '1', PASS_NFT_LEDGER: 'testnet', PASS_NFT_RPC_URL: 'http://127.0.0.1:24707', KEEPSAKE_RELAY_PORT: '24707' };
  try {
    withShell(NEITHER, () => {
      const file = join(dir, 'testnet.env');
      const write = (testnetEvents) => {
        syncEnvFile('testnet', 617, { testnetEvents }, file);
        return { text: readFileSync(file, 'utf8'), env: parseEnvFile(file) };
      };
      const plain = write(undefined);
      const added = ({ env }) => Object.fromEntries(Object.entries(env).filter(([name, value]) => plain.env[name] !== value));
      assert.deepEqual(added(write(pages)), pages);

      const on = write(keepsake);
      // By name first, so that a failure prints no value.
      assert.deepEqual(Object.keys(added(on)).sort(), Object.keys(keepsake).sort(), 'no key of the challenge and no token of the stand-in: every process of the copy reads this file');
      assert.deepEqual(added(on), keepsake);
      assert.equal(write(keepsake).text === on.text, true, 'the same start writes the same file');
      assert.deepEqual(allSafetyProblems(on.env), []);
      assert.equal(write(undefined).text === plain.text, true, 'nothing of it stays');
    });
    // A simulated copy is asked in its shell alone.
    const sim = (browser) => withShell(NEITHER, () => derivedSettings('sim', 617, { RIG_DB_PASSWORD: 'x' }, browser));
    assert.deepEqual(sim({ testnetEvents: keepsake }), sim({}));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
