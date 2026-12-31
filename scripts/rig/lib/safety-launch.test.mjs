// The safety rules must stop a launch, not only be computed: a FAIL has to reach the launcher and the doctor's
// printout. The commands run for real here, with a stand-in for docker that can start nothing, so a launch that is
// not refused still ends before any container or process exists. tmux and git are stand-ins too, and neither the commands
// nor this file find any other program by its name: other rigs of this user may live in the real Docker and in the real
// tmux server while these tests run. The commands run from a temporary copy of scripts/rig (and of
// scripts/pass-nft, for the keepsake's record and ledger), whose .rig is its own: this copy's settings, logs, mail and ledgers are never
// written or removed, whatever offset they carry (safety-launch-files.test.mjs).
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { SETUP_BUDGET_STROOPS, SETUP_CHARGED_STROOPS, writeFinishedSetup } from '../../pass-nft/finished-setup.mjs';
import { placesOf } from '../../pass-nft/judge-setup.mjs';
import { checkContext, runOfflineChecks } from './checks.mjs';
import { KEEPSAKE_LEDGER_KIND, ROOT, TESTNET_PASSPHRASE, rigFiles } from './config.mjs';
import { composeEnv, parseEnvFile, serializeEnv } from './envfile.mjs';
import { KEEPSAKE_RELAY_KIND } from './keepsake-testnet.mjs';
import { childDebugProblem } from './processes.mjs';
import { TEST_OFFSETS } from './test-offsets.mjs';
import { windowCommand } from './tmux.mjs';
import { WALLET_ROLES } from './wallets-file.mjs';

const [OFFSET, LAST_OFFSET] = TEST_OFFSETS['lib/safety-launch.test.mjs'];
const MAINNET = 'Public Global Stellar Network ; September 2015';
/** What a settings file must never say, and the setting the refusal must name. */
const REFUSED = {
  sim: [
    ['NETWORK_PASSPHRASE', MAINNET],
    ['VITE_NETWORK_PASSPHRASE', MAINNET],
    ['HORIZON_URL', 'https://horizon.stellar.org'],
    ['SOROBAN_RPC_URL', 'https://soroban.stellar.org'],
    ['VITE_SOROBAN_RPC_URL', 'https://soroban.stellar.org'],
    ['HORIZON_URL', 'https://horizon-testnet.stellar.org'],
    ['RESEND_BASE_URL', 'https://user:hunter2@api.example.org/key-hunter2'],
    // Up to the comma it looks like this machine. A program follows it to Testnet, from a simulated copy.
    ['HORIZON_URL', 'https://127.0.0.1,hunter2@horizon-testnet.stellar.org/'],
    ['NODE_ENV', 'production'],
  ],
  testnet: [
    ['NETWORK_PASSPHRASE', MAINNET],
    ['HORIZON_URL', 'https://horizon.stellar.org'],
    ['SOROBAN_RPC_URL', 'https://soroban.stellar.org'],
    ['VITE_SOROBAN_RPC_URL', 'https://soroban.stellar.org'],
    // The keepsake's server speaks to the relay on this computer only, not even to Testnet's own address.
    ['PASS_NFT_RPC_URL', 'https://soroban-testnet.stellar.org'],
  ],
};

const dir = mkdtempSync(join(tmpdir(), 'rig-launch-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const calls = join(dir, 'docker-calls');
const tmuxCalls = join(dir, 'tmux-calls');

/**
 * A docker that answers questions and refuses every order. CONTAINER is what `container inspect` reports; without one
 * it says that there is no such container in Docker's own words, because a failure without words means to the rig that
 * Docker could not be asked (docker.mjs).
 * `volume inspect` is a question too (whose volume is it: the rig asks before it uses one). The stand-in
 * has no volume and says so as Docker does, and the question is not counted as an order below.
 * `info` is asked by the preflight alone, so between a start's decision and its first write. With ANOTHER_START, the path
 * of a collection's note, another copy leaves its note there at that moment.
 */
writeFileSync(join(dir, 'docker'), `#!/bin/sh
echo "$*" >> "${calls}"
case "$1 $2" in
  "info --format") [ -n "$ANOTHER_START" ] && echo '{"offset":7}' > "$ANOTHER_START"; echo stand-in ;;
  "image inspect") ;;
  "container inspect") [ -n "$CONTAINER" ] && echo "$CONTAINER" || { echo "Error response from daemon: No such container: x" >&2; exit 1; } ;;
  "volume inspect") echo "Error response from daemon: get volume: no such volume" >&2; exit 1 ;;
  *) echo "stand-in docker starts nothing" >&2; exit 1 ;;
esac
`);

/**
 * A tmux without a server. `has-session` is all that these commands ask it (tmux.mjs sessionExists), and the answer is
 * no, with exit code 1. The rig asks more only of a session that is there, or for a start with --tmux, which nothing
 * here makes. So every other word is refused, and askedOfTmux makes a failure of it: the rig itself takes a refusal
 * for "there is no such session" and goes on without a word.
 */
writeFileSync(join(dir, 'tmux'), `#!/bin/sh
echo "$*" >> "${tmuxCalls}"
case "$1" in
  has-session) echo "no server running on the stand-in" >&2; exit 1 ;;
  *) echo "stand-in tmux does not answer: $1" >&2; exit 64 ;;
esac
`);

/**
 * A git that knows one thing: it ignores the files of the keepsake setup's keys and tracks none of them, which the setup's
 * own reader asks before it opens a key in a checkout (placeProblem in testnet-settings.mjs). To every other question it
 * says that this is no repository, as the temporary copy is none, and then the rig reads .gitignore.
 */
writeFileSync(join(dir, 'git'), `#!/bin/sh
case "$1 $2 $3" in
  "check-ignore --no-index --") shift 3; for name in "$@"; do echo "$name"; done ;;
  "ls-files -- .rig/keepsake-testnet-keys") ;;
  *) echo "fatal: not a git repository" >&2; exit 128 ;;
esac
`);
for (const name of ['docker', 'tmux', 'git']) chmodSync(join(dir, name), 0o700);

// The checks below run in this process and ask docker and tmux as the commands do. This folder alone, and not only in
// front of the others: a stand-in that is missing or lacks a case then leads to nothing, never to the real program.
// Nothing else is needed by its name: node is started by its whole path.
process.env.PATH = dir;

/** What tmux was asked since the last look, a line for each question. It fails when one of them has no answer above. */
function askedOfTmux() {
  const asked = existsSync(tmuxCalls) ? readFileSync(tmuxCalls, 'utf8').split('\n').filter(Boolean) : [];
  rmSync(tmuxCalls, { force: true });
  assert.deepEqual(asked.filter((line) => !line.startsWith('has-session ')), [], 'tmux was asked something that the stand-in does not answer');
  return asked;
}

for (const [mode, cases] of Object.entries(REFUSED)) {
  test(`${mode}: every refused setting is a FAIL row the launcher can see, and every row can be printed`, async () => {
    for (const [name, value] of cases) {
      const ctx = checkContext(mode, OFFSET);
      ctx.env = { ...composeEnv(mode, OFFSET), [name]: value };
      const rows = await runOfflineChecks(ctx);
      for (const row of rows) assert.deepEqual([typeof row.id, typeof row.status, typeof row.detail], ['string', 'string', 'string'], JSON.stringify(row));
      const refusals = rows.filter((r) => r.id === 'safety' && r.status === 'FAIL');
      assert.ok(refusals.some((r) => r.detail.startsWith(`${name} `)), `${name} is named`);
    }
  });
}

test('the mode that was asked for decides the rules, not the RIG_MODE line in the file', async () => {
  for (const RIG_MODE of ['testnet', 'Sim', undefined]) {
    const ctx = checkContext('sim', OFFSET);
    ctx.env = { ...composeEnv('sim', OFFSET), RIG_MODE, HORIZON_URL: 'https://horizon-testnet.stellar.org' };
    const rows = await runOfflineChecks(ctx);
    assert.ok(rows.some((r) => r.id === 'safety' && r.status === 'FAIL' && r.detail.startsWith('HORIZON_URL ')), `RIG_MODE=${RIG_MODE}`);
  }
});

// The rig takes its root from where its scripts are, so this copy of them reads and writes under root/.rig only.
// The links are what the checks read; removing the directory removes the links, not what they point at.
const root = join(dir, 'root');
cpSync(join(ROOT, 'scripts/rig'), join(root, 'scripts/rig'), { recursive: true });
cpSync(join(ROOT, 'scripts/pass-nft'), join(root, 'scripts/pass-nft'), { recursive: true }); // the keepsake's record and its stand-in ledger are there
for (const name of ['package.json', '.gitignore', 'node_modules', 'prisma', 'docker']) symlinkSync(join(ROOT, name), join(root, name));
mkdirSync(join(root, '.rig'), { mode: 0o700 });
const settings = join(root, relative(ROOT, rigFiles('sim', OFFSET).env));

function writeSettings(text) {
  writeFileSync(settings, text, { mode: 0o600 });
  rmSync(calls, { force: true });
}

/**
 * The environment of a started command: this process's own, without the tmux session that this may run in, and with the
 * stand-ins' folder as its whole PATH, whatever `env` says.
 */
function shell(env = {}) {
  const { NODE_ENV: _shell, RIG_PUBLIC_ORIGIN: _origin, TMUX: _session, TMUX_PANE: _pane, ...inherited } = process.env;
  return { ...inherited, RIG_PORT_OFFSET: String(OFFSET), CONTAINER: '', ...env, PATH: dir };
}

/** Runs one of the rig's commands to its end: its exit code, what it printed, its orders to docker and its questions to tmux. */
async function command(script, args = [], env = {}) {
  askedOfTmux(); // what the checks in this process asked before
  const child = spawn(process.execPath, [join(root, 'scripts/rig', script), ...args], { cwd: root, env: shell(env) });
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.stderr.on('data', (chunk) => { output += chunk; });
  const status = await new Promise((done) => child.on('close', done));
  const orders = (existsSync(calls) ? readFileSync(calls, 'utf8').split('\n') : []).filter((line) => /^(run|start|create|exec|pull|volume)\b/.test(line) && !/^volume inspect\b/.test(line));
  return { status, output, orders, sessions: askedOfTmux() };
}

/** Everything in the file that must stay out of a message: generated secrets and the database password. The last two names are there with the keepsake only. */
const SECRET_NAMES = ['JWT_SECRET', 'LINK_SIGNING_KEY', 'POSTER_SIGNING_KEY', 'ESCROW_WEBHOOK_SECRET', 'RESEND_API_KEY', 'RIG_DB_PASSWORD', 'DISTRIBUTION_SECRET', 'WEB_AUTH_SERVER_SECRET', 'PASS_NFT_SIM_TOKEN', 'PASS_NFT_CHALLENGE_SECRET'];
const secretsOf = (env) => [...SECRET_NAMES.filter((name) => name in env).map((name) => env[name]), 'hunter2'];

test('doctor and rig:up refuse a bad settings file: the setting is named, nothing starts, the file stays as it was', { timeout: 300_000 }, async () => {
  const env = composeEnv('sim', OFFSET);
  // The control: with good settings the launch goes past the preflight and is stopped by the stand-in.
  writeSettings(serializeEnv('sim', env));
  const good = await command('up.mjs');
  assert.match(good.output, /Preflight passed/);
  assert.ok(good.orders.length > 0, 'the launch gave docker an order');

  for (const [name, value] of REFUSED.sim) {
    const text = serializeEnv('sim', { ...env, [name]: value });
    writeSettings(text);
    const line = new RegExp(`^FAIL  safety +${name} `, 'm');
    const doctor = await command('doctor.mjs');
    const launch = await command('up.mjs', ['--keep-going']);
    assert.match(doctor.output, line);
    assert.match(doctor.output, /^\d+ pass, \d+ warn, [1-9]\d* fail, \d+ skip$/m, 'the doctor reached its last line');
    assert.match(launch.output, line);
    assert.match(launch.output, /Preflight failed/);
    assert.deepEqual([doctor.status, launch.status, launch.orders], [1, 1, []], name);
    assert.equal(readFileSync(settings, 'utf8'), text, 'the refused file is left for its owner to look at');
    for (const secret of secretsOf(env)) assert.ok(!(doctor.output + launch.output).includes(secret), `${name}: a secret was printed`);
  }
});

test('the doctor does not connect to a database address it has just refused', { timeout: 60_000 }, async () => {
  let connections = 0;
  const server = createServer((socket) => { connections += 1; socket.destroy(); });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  try {
    // 127.1 is this machine written so that the rule does not accept it: it stands for any outside host.
    const DATABASE_URL = `postgresql://u:hunter2@127.1:${server.address().port}/x?connect_timeout=3`;
    writeSettings(serializeEnv('sim', { ...composeEnv('sim', OFFSET), DATABASE_URL }));
    const { status, output } = await command('doctor.mjs', [], { CONTAINER: `running|orbit|127.0.0.1:${25432 + OFFSET}` });
    assert.match(output, /^FAIL  safety +DATABASE_URL is not on loopback/m);
    assert.deepEqual([status, connections], [1, 0]);
    assert.ok(!output.includes('hunter2'));
  } finally {
    server.close();
  }
});

// ---------------------------------------------------------------- rig:up --events, and what stops and resets such a copy

/** A shell that asks for neither the event line nor the keepsake, whatever the one running these tests holds. */
const PLAIN = { TICKET_EVENTS: undefined, PASS_NFT: undefined, RIG_LOOPBACK_ONLY: undefined };
const KEEPSAKE_PORT = 24090 + OFFSET;
const said = (output) => output.split('\n').filter((line) => line.startsWith('[rig] ')).map((line) => line.slice(6));

/** Runs with these names in this process's environment, as a launching shell's, and puts back what was there. */
function withNames(names, run) {
  const before = Object.fromEntries(Object.keys(names).map((name) => [name, process.env[name]]));
  const put = (values) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
  put(names);
  try {
    return run();
  } finally {
    put(before);
  }
}

test('with the keepsake on, doctor and rig:up refuse a setting that holds one of its own secrets in front of an "@", and print no secret', { timeout: 120_000 }, async () => {
  const env = withNames({ ...PLAIN, TICKET_EVENTS: '1', PASS_NFT: '1' }, () => composeEnv('sim', OFFSET));
  const secrets = secretsOf(env);
  assert.equal(secrets.length, SECRET_NAMES.length + 1, 'the keepsake\'s two are among them');
  for (const [name, value] of [
    // Both lead to this machine: the user part is all that is wrong with them.
    ['PASS_NFT_SIM_URL', `http://${env.PASS_NFT_SIM_TOKEN}@127.0.0.1:${KEEPSAKE_PORT}`],
    ['PASS_NFT_RPC_URL', `http://hunter2:${env.PASS_NFT_CHALLENGE_SECRET}@127.0.0.1:1/`],
  ]) {
    const text = serializeEnv('sim', { ...env, [name]: value });
    writeSettings(text);
    const doctor = await command('doctor.mjs', [], PLAIN);
    const launch = await command('up.mjs', ['--events', '--keep-going'], PLAIN);
    assert.deepEqual([doctor.status, launch.status, launch.orders], [1, 1, []], name);
    for (const { output } of [doctor, launch]) {
      assert.match(output, new RegExp(`^FAIL  safety +${name} has a user part before an "@" in a web address, which a copy in sim mode does not accept$`, 'm'));
      // Said without the output, which would show the secret in the test's own log.
      assert.equal(secrets.some((secret) => output.includes(secret)), false, `${name}: a secret was printed`);
    }
    assert.equal(readFileSync(settings, 'utf8') === text, true, 'the refused file is left for its owner to look at');
  }
});

/** The same for a Testnet start: without the names that the keepsake's decision asks (keepsake-testnet.mjs). */
const PLAIN_TESTNET = {
  ...PLAIN,
  ...Object.fromEntries(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NODE_USE_ENV_PROXY'].flatMap((name) => [[name, undefined], [name.toLowerCase(), undefined]])),
  KEEPSAKE_APPROVAL: undefined, KEEPSAKE_MAX_FEE_STROOPS: undefined, KEEPSAKE_MOST_MINTS: undefined,
};

test('--events with something it does not go together with stops with one line, in either mode, before anything is asked or written', { timeout: 120_000 }, async () => {
  const phone = { RIG_PUBLIC_ORIGIN: 'http://192.168.1.20:25173' };
  const withPhone = '--events does not work with RIG_PUBLIC_ORIGIN: a copy with the keepsake stays on this computer. Leave one of the two out. Nothing was started.';
  const testnet = ['--mode', 'testnet', '--events'];
  const cases = [
    [['--events'], phone, withPhone],
    [testnet, phone, withPhone],
    [[...testnet, '--real-wallet'], {}, '--events does not work with --real-wallet: on Stellar Testnet the keepsake is for the throwaway test wallet only. Leave one of the two out. Nothing was started.'],
    [[...testnet, '--real-mail'], {}, '--events does not work with --real-mail: on Stellar Testnet the invitations of an event go to the local mail inbox only. Leave one of the two out. Nothing was started.'],
    [testnet, { https_proxy: 'http://user:hunter2@127.0.0.1:1' }, 'This shell sets HTTPS_PROXY, and a proxy would stand between the app and its relay on this computer. Start it again without that. Nothing was started.'],
    [testnet, { KEEPSAKE_MOST_MINTS: '21' }, 'KEEPSAKE_MOST_MINTS has to be a whole number from 1 to 20. Nothing was started.'],
  ];
  for (const [args, env, line] of cases) {
    for (const path of [settings, calls]) rmSync(path, { force: true });
    const { status, output } = await command('up.mjs', args, { ...PLAIN_TESTNET, ...env });
    assert.deepEqual([status, said(output), output.includes('hunter2')], [1, [line], false]);
    assert.equal(existsSync(calls), false, 'docker was not even asked');
    assert.deepEqual(readdirSync(join(root, '.rig')).filter((name) => name.endsWith('.env')), [], 'no settings were written');
  }
});

test('--events lasts for one start: it switches both on, starts again on its own settings, and the next start without it writes the file it always wrote', { timeout: 180_000 }, async () => {
  // Every start here ends at the stand-in docker, after the preflight and the first write of the settings.
  const start = async (...args) => {
    rmSync(calls, { force: true });
    const { output, orders } = await command('up.mjs', args, PLAIN);
    assert.ok(orders.length > 0, `the launch went past the preflight: ${output}`);
    return { text: readFileSync(settings, 'utf8'), env: parseEnvFile(settings), checks: Number(/^\[rig\] Preflight passed \((\d+) checks\)$/m.exec(output)[1]) };
  };
  const asked = (env) => Object.keys(env).filter((name) => /^(VITE_)?(TICKET_EVENTS$|PASS_NFT)/.test(name));
  rmSync(settings, { force: true });
  const before = await start();
  assert.deepEqual(asked(before.env), []);

  const on = await start('--events');
  // This copy of the scripts has no picture: the server is given no hash, and the pages are told not to show the keepsake.
  assert.deepEqual([on.env.TICKET_EVENTS, on.env.VITE_TICKET_EVENTS, on.env.PASS_NFT, on.env.VITE_PASS_NFT, on.env.PASS_NFT_SIM_URL], ['1', 'true', '1', 'false', `http://127.0.0.1:${KEEPSAKE_PORT}`]);
  assert.equal(on.env.PASS_NFT_ARTWORK_SHA256, undefined, 'this copy of the scripts has no picture');
  assert.equal(on.checks, before.checks + 1, 'one more port is looked at, already at the first start with it');
  // Now the file is that of a start with the keepsake: the doctor and the next start accept it, and the doctor names the port.
  const doctor = await command('doctor.mjs', [], PLAIN);
  assert.match(doctor.output, /^PASS  safety /m);
  assert.match(doctor.output, new RegExp(`^PASS  port-nft-sim +${KEEPSAKE_PORT} free$`, 'm'));
  assert.deepEqual((await start('--events')).text, on.text);

  const after = await start();
  assert.equal(after.text, before.text);
  assert.equal(after.checks, before.checks, 'and its port is not looked at, although the file of the start before still named it');
  assert.ok(!(await command('doctor.mjs', [], PLAIN)).output.includes('nft-sim'));
});

test('inside tmux the keepsake\'s ledger is a process of the copy when its settings say so, and an unknown one otherwise', { timeout: 60_000 }, async () => {
  const inWindow = () => command('lib/run-in-env.mjs', ['--mode', 'sim', '--offset', String(OFFSET), '--proc', 'nft-sim'], PLAIN);
  // Its port is taken here, so the real program makes its collection, cannot listen and ends by itself: nothing is left
  // running. That it ran is read from the state it saved, because a window can close before its last line is printed.
  const server = createServer();
  await new Promise((done) => server.listen(KEEPSAKE_PORT, '127.0.0.1', done));
  const saved = join(root, `.rig/pass-nft-sim-${OFFSET}.json`);
  try {
    withNames({ ...PLAIN, TICKET_EVENTS: '1', PASS_NFT: '1' }, () => writeSettings(serializeEnv('sim', composeEnv('sim', OFFSET))));
    const on = await inWindow();
    assert.deepEqual([on.status, said(on.output), existsSync(saved)], [1, ['nft-sim exited (1)'], true]);
    withNames(PLAIN, () => writeSettings(serializeEnv('sim', composeEnv('sim', OFFSET))));
    const off = await inWindow();
    assert.match(off.output, /Unknown rig process: nft-sim/);
    assert.notEqual(off.status, 0);
  } finally {
    await new Promise((done) => server.close(done));
    rmSync(saved, { force: true });
  }
});

test('inside tmux no Testnet window reads a secret while its own Node prints what started programs are given', { timeout: 120_000 }, () => {
  const [file, wallets] = ['env', 'wallets'].map((which) => join(root, relative(ROOT, rigFiles('testnet', OFFSET)[which])));
  const env = withNames(PLAIN_TESTNET, () => composeEnv('testnet', OFFSET));
  const { sentence } = childDebugProblem({ NODE_DEBUG: 'child_process' }, false);
  // The launcher's own command for a window, which carries no setting of the launching shell. What the tmux server gives
  // the window is its environment here.
  const inWindow = (proc, ofTheServer) => {
    const order = windowCommand(proc, { mode: 'testnet', offset: OFFSET, realMail: proc === 'mail' });
    const given = { cwd: root, env: shell({ ...PLAIN_TESTNET, NODE_DEBUG: undefined, ...ofTheServer }), encoding: 'utf8', timeout: 30_000 };
    const { status, stdout, stderr } = spawnSync('/bin/sh', ['-c', order], given);
    return { status, output: stdout + stderr };
  };
  try {
    writeFileSync(file, serializeEnv('testnet', env), { mode: 0o600 });
    // There is no wallets file. A window that looks for it says so, and says nothing else; it starts no program either.
    assert.equal(existsSync(wallets), false);
    for (const proc of ['mail', 'worker', 'sched', 'web', 'api', 'nft-relay']) {
      const { status, output } = inWindow(proc, { NODE_DEBUG: 'child_process' });
      // Said without the output, which would show a secret in the test's own log.
      const leaks = secretsOf(env).some((secret) => output.includes(secret));
      assert.deepEqual([status, output.includes(sentence), output.includes('wallets.testnet.json'), leaks], [1, true, false, false], proc);
    }
    // The control: without that setting the same window goes on to the wallets.
    for (const proc of ['mail', 'worker']) {
      const { status, output } = inWindow(proc, {});
      assert.deepEqual([status, output.includes(sentence)], [1, false], proc);
      assert.match(output, /wallets\.testnet\.json not found\. Run npm run wallets -- create/);
    }
  } finally {
    rmSync(file, { force: true });
  }
});

test('rig:down counts the port of the keepsake\'s ledger among the ports of a copy whose last start ran it, and of no other', { timeout: 60_000 }, async () => {
  const free = async () => said((await command('down.mjs', ['--mode', 'sim'], PLAIN)).output).at(-1);
  const line = (...ports) => `All rig ports are free (${ports.map((port) => port + OFFSET).join(', ')})`;
  withNames(PLAIN, () => writeSettings(serializeEnv('sim', composeEnv('sim', OFFSET))));
  assert.equal(await free(), line(24080, 24025, 24000, 24002, 24003, 25173));
  withNames({ ...PLAIN, TICKET_EVENTS: '1', PASS_NFT: '1' }, () => writeSettings(serializeEnv('sim', composeEnv('sim', OFFSET))));
  assert.equal(await free(), line(24080, 24025, 24090, 24000, 24002, 24003, 25173));
  rmSync(settings, { force: true });
  assert.equal(await free(), line(24080, 24025, 24000, 24002, 24003, 25173), 'without a settings file, as ever');
});

// ---------------------------------------------------------------- these tests and the real Docker and tmux

test('a command started here finds three programs by their names, the stand-ins for docker, tmux and git, and knows of no tmux session around it', () => {
  // Only the shell's own words run. It is asked for the names that the rig uses, and for the rest of what it starts.
  const program = 'for name in docker tmux git ps node npm; do command -v "$name"; done; echo "$PATH|${TMUX-none}|${TMUX_PANE-none}"';
  const env = withNames({ TMUX: '/tmp/tmux-1000/default,1,0', TMUX_PANE: '%0' }, () => shell({ PATH: '/usr/bin' }));
  const { stdout } = spawnSync('/bin/sh', ['-c', program], { env, encoding: 'utf8' });
  assert.deepEqual(stdout.trim().split('\n'), [join(dir, 'docker'), join(dir, 'tmux'), join(dir, 'git'), `${dir}|none|none`]);
  assert.equal(process.env.PATH, dir, 'nor does this process, whose own checks ask docker and tmux');
});

test('rig:down and the doctor ask the stand-in tmux, by the whole names of this copy\'s two sessions and with no other word', { timeout: 60_000 }, async () => {
  const [sim, testnet] = ['sim', 'testnet'].map((mode) => `has-session -t =ng-orbit-${mode}-${OFFSET}`);
  // Both are looked at before anything is stopped, and each again when its turn comes.
  const down = await command('down.mjs', [], PLAIN);
  assert.deepEqual([down.status, down.sessions, down.orders], [0, [sim, testnet, sim, testnet], []], down.output);
  assert.deepEqual((await command('doctor.mjs', [], PLAIN)).sessions, [sim]);
});

test('the stand-in tmux refuses every other word, and a test whose command said one fails', () => {
  // By its path, and with words that only read: were the stand-in ever missing, no real tmux would be asked to stop anything.
  for (const words of [['list-sessions'], ['show-options', '-v', '-t', `=ng-orbit-sim-${OFFSET}:`, '@novagift_run'], ['-V']]) {
    const { status, stdout, stderr } = spawnSync(join(dir, 'tmux'), words, { encoding: 'utf8' });
    assert.deepEqual([status, stdout, stderr], [64, '', `stand-in tmux does not answer: ${words[0]}\n`]);
    assert.throws(askedOfTmux, /tmux was asked something that the stand-in does not answer/);
    assert.deepEqual(askedOfTmux(), [], 'and it is said once');
  }
});

test('npm run demo:testnet -- --events, through the real commands: the event pages alone without a setup, the keepsake and its relay with a finished one, no start without the setup\'s two records or on a collection that another start has just taken, the issuer\'s key in no file but the setup\'s own and in no line, and nothing of it at the next start without the option', { timeout: 300_000 }, async () => {
  // Every start here ends at the stand-in docker, as above. The wallets are words, and the setup is one that no network
  // has heard of, with keys made here and now (finished-setup.mjs), in the two folders of the temporary copy.
  const wallets = join(root, relative(ROOT, rigFiles('testnet', OFFSET).wallets));
  const places = placesOf(realpathSync(root));
  const fileAt = (offset) => join(root, relative(ROOT, rigFiles('testnet', offset).env));
  const other = LAST_OFFSET; // another copy of the same checkout
  const start = async (args = [], offset = OFFSET, more = {}) => {
    rmSync(calls, { force: true });
    const { status, output, orders } = await command('up.mjs', ['--mode', 'testnet', ...args], { ...PLAIN_TESTNET, RIG_PORT_OFFSET: String(offset), ...more });
    const checks = Number(/^\[rig\] Preflight passed \((\d+) checks\)$/m.exec(output)?.[1]);
    return { status, output, checks, launched: orders.length > 0, text: readFileSync(fileAt(offset), 'utf8'), env: parseEnvFile(fileAt(offset)) };
  };
  const asked = ({ env }) => Object.keys(env).filter((name) => /^(VITE_)?(TICKET_EVENTS$|PASS_NFT)|^KEEPSAKE_/.test(name)).sort();
  const inWindow = (proc, more = {}) =>
    command('lib/run-in-env.mjs', ['--mode', 'testnet', '--offset', String(OFFSET), '--proc', proc], { ...PLAIN_TESTNET, ...more });
  const server = createServer();
  try {
    writeFileSync(wallets, JSON.stringify({ networkPassphrase: TESTNET_PASSPHRASE, wallets: Object.fromEntries(Object.keys(WALLET_ROLES).map((role) => [role, { publicKey: 'a word', secret: 'a word' }])) }), { mode: 0o600 });
    const before = await start();
    assert.deepEqual([before.launched, asked(before)], [true, []], before.output);
    const pages = await start(['--events']);
    assert.deepEqual([pages.launched, pages.checks, asked(pages)], [true, before.checks, ['TICKET_EVENTS', 'VITE_TICKET_EVENTS']], pages.output);
    assert.deepEqual([before.env.RIG_NO_RELOAD, pages.env.RIG_NO_RELOAD], [undefined, '1'], 'Vite reloads no page during a walk through the event pages, without the option --no-reload');
    assert.equal(existsSync(places.records), false);
    assert.match((await inWindow('nft-relay')).output, /Unknown rig process: nft-relay/);

    mkdirSync(places.keys, { mode: 0o700 });
    const { issuer, collection } = writeFinishedSetup(places.state, { sendRecord: places.sendRecord });
    const [count, note] = ['mints', 'offset'].map((what) => `${what}-${collection.toLowerCase()}.json`);
    const away = `${places.records}.old`;
    // The keys alone, as after a removal of the other folder: nothing says how much was sent on that collection.
    renameSync(places.records, away);
    const lost = await start(['--events']);
    assert.deepEqual([lost.status, said(lost.output).length, lost.launched, lost.text === pages.text], [1, 1, false, true], 'nothing is started and no settings are written');
    const missing = /The count of what was sent on this checkout's keepsake collection on Stellar Testnet is missing from \.rig\/keepsake-testnet, /;
    assert.match(lost.output, missing);
    const without = await start();
    assert.deepEqual([without.launched, without.text === before.text, existsSync(places.records)], [true, true, false], 'a start without --events is as it was, and nothing is made');
    renameSync(away, places.records);
    // The setup's own record alone, without the collection's count and without a note, as if no start had been before.
    renameSync(join(places.records, count), join(places.records, 'a-count.old'));
    const uncounted = await start(['--events']);
    assert.deepEqual([uncounted.status, said(uncounted.output).length, uncounted.launched, uncounted.text === before.text, readdirSync(places.records).sort()], [1, 1, false, true, ['a-count.old', 'sends.json']]);
    assert.match(uncounted.output, missing);
    renameSync(join(places.records, 'a-count.old'), join(places.records, count));

    // Another copy's start takes the collection after this one has found it free and before it has written anything.
    const taken = await start(['--events'], OFFSET, { ANOTHER_START: join(places.records, note) });
    const line = "Another start took this checkout's keepsake collection just now: it belongs to the copy at RIG_PORT_OFFSET=7. Start again to read what can be done, or start without --events to run the rest. Nothing was started.";
    assert.deepEqual([taken.status, said(taken.output).at(-1), taken.launched, taken.text === before.text], [1, line, false, true], 'nothing is started and no settings are written');
    assert.equal(readFileSync(join(places.records, note), 'utf8'), '{"offset":7}\n');
    rmSync(join(places.records, note));

    const on = await start(['--events']);
    assert.deepEqual([on.launched, on.checks], [true, before.checks + 1], 'the relay\'s port is looked at, already at the first start with it');
    // This copy of the scripts has no picture, so the pages are told not to show the keepsake.
    assert.deepEqual([on.env.TICKET_EVENTS, on.env.RIG_NO_RELOAD, on.env.PASS_NFT, on.env.VITE_PASS_NFT, on.env.PASS_NFT_LEDGER, on.env.PASS_NFT_ISSUER, on.env.PASS_NFT_RPC_URL], ['1', '1', '1', 'false', 'testnet', issuer.publicKey(), `http://127.0.0.1:${KEEPSAKE_PORT}`]);
    const left = SETUP_BUDGET_STROOPS - SETUP_CHARGED_STROOPS;
    assert.deepEqual([on.env.PASS_NFT_COLLECTION, on.env.PASS_NFT_ROUND_LEFT_STROOPS, on.env.KEEPSAKE_RELAY_MINTS_STROOPS], [collection, String(left), String(left)]);
    assert.equal('PASS_NFT_CHALLENGE_SECRET' in on.env, false, 'the key of the wallet challenge is not in the settings that every process reads');
    assert.deepEqual([readdirSync(places.records).sort(), JSON.parse(readFileSync(join(places.records, note), 'utf8'))], [[count, note, 'sends.json'], { offset: OFFSET }]);
    assert.equal((await start(['--events'])).text === on.text, true, 'and it starts again on its own settings');

    const doctor = await command('doctor.mjs', ['--mode', 'testnet'], PLAIN_TESTNET);
    assert.match(doctor.output, /^PASS  safety /m);
    assert.match(doctor.output, new RegExp(`^PASS  port-nft-relay +${KEEPSAKE_PORT} free$`, 'm'));
    const down = await command('down.mjs', ['--mode', 'testnet'], PLAIN_TESTNET);
    assert.equal(said(down.output).at(-1), `All rig ports are free (${[24025, 24090, 24000, 24002, 24003, 25173].map((port) => port + OFFSET).join(', ')})`);
    // In a tmux window. Its port is taken here, so the real relay cannot listen and ends by itself: it asks no network
    // before a caller asks it something.
    await new Promise((done) => server.listen(KEEPSAKE_PORT, '127.0.0.1', done));
    const relay = await inWindow('nft-relay');
    assert.deepEqual([relay.status, said(relay.output)], [1, ['nft-relay exited (1)']]);
    // The relay's window opens no wallets file: without one it does the same. The API's window still needs it.
    renameSync(wallets, `${wallets}.old`);
    const [relayAlone, apiAlone] = [await inWindow('nft-relay'), await inWindow('api')];
    renameSync(`${wallets}.old`, wallets);
    assert.deepEqual([relayAlone.status, said(relayAlone.output)], [1, ['nft-relay exited (1)']]);
    assert.deepEqual([apiAlone.status, said(apiAlone.output)], [1, []]);
    assert.match(apiAlone.output, /not found\. Run npm run wallets -- create/);
    await new Promise((done) => server.close(done));

    // While Node prints what a started program is given, no key is handed on: not by a start, and not by the API's own
    // window, whose tmux server can have the setting although the launching shell has not.
    const debugging = { NODE_DEBUG: 'child_process' };
    const { sentence: printed } = childDebugProblem(debugging, false);
    const loud = await start(['--events'], OFFSET, debugging);
    assert.deepEqual([loud.status, said(loud.output), loud.launched, loud.text === on.text], [1, [printed], false, true]);
    const loudApi = await inWindow('api', debugging);
    assert.deepEqual([loudApi.status, said(loudApi.output), loudApi.output.includes(printed)], [1, [], true], 'the API is not started');
    assert.equal([loud, loudApi].some(({ output }) => output.includes(issuer.secret())), false, 'and the key is in no line');

    // Said without the text, which would show the key in the test's own log.
    const filesUnder = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath ?? entry.path, entry.name));
    const holding = filesUnder(realpathSync(join(root, '.rig'))).filter((file) => readFileSync(file, 'utf8').includes(issuer.secret()));
    assert.deepEqual(holding, [join(places.state, 'issuer.key')], 'the issuer\'s key is in the setup\'s own file and in no other of .rig');
    assert.equal([on, doctor, down, relay].some(({ output }) => output.includes(issuer.secret())), false, 'and in no line');

    // Another copy of this checkout has another database.
    const elsewhere = await start(['--events'], other);
    assert.deepEqual([elsewhere.launched, asked(elsewhere)], [true, ['TICKET_EVENTS', 'VITE_TICKET_EVENTS']]);

    rmSync(join(places.state, 'issuer.key'));
    const sentence = "The key that signs the keepsakes of this checkout's collection on Stellar Testnet cannot be read. Start without --events to run the rest.";
    const stopped = await start(['--events']);
    assert.deepEqual([stopped.status, said(stopped.output), stopped.launched, stopped.text === on.text], [1, [`${sentence} Nothing was started.`], false, true]);
    const api = await inWindow('api');
    assert.notEqual(api.status, 0);
    assert.ok(api.output.includes(sentence) && !said(api.output).some((line) => line.startsWith('api exited')), 'the API is not started without the key');

    const after = await start();
    assert.deepEqual([after.launched, after.checks, after.text === before.text], [true, before.checks, true]);
  } finally {
    server.close();
    for (const path of [places.keys, places.records, wallets, fileAt(OFFSET), fileAt(other)]) rmSync(path, { recursive: true, force: true });
  }
});

test('a Testnet reset says in one more line what the database knows of the keepsakes that were sent from it, and wipes nothing more; without such a count it says what it always said', { timeout: 120_000 }, async () => {
  const records = join(root, '.rig/keepsake-testnet');
  const [counted, note, ofTheSetup] = ['mints-cabc.json', 'offset-cabc.json', 'sends.json'].map((name) => join(records, name));
  const line = 'The database to be wiped also knows which keepsake numbers were issued on Stellar Testnet, so Save as NFT stays unavailable in this checkout afterwards, until there is a new collection: rename .rig/keepsake-testnet and .rig/keepsake-testnet-keys, then run npm run keepsake:testnet -- setup.';
  const reset = async (...args) => {
    rmSync(calls, { force: true });
    const { status, output, orders } = await command('reset.mjs', args, PLAIN_TESTNET);
    assert.deepEqual(orders, []);
    return { status, lines: said(output) };
  };
  const question = await reset('--mode', 'testnet');
  const done = await reset('--mode', 'testnet', '--yes');
  assert.deepEqual([question.status, question.lines.length, done], [1, 2, { status: 0, lines: ['No rig database container yet; nothing to drop', 'Reset testnet: database, captured mail wiped'] }]);
  const asEver = async (why) => assert.deepEqual([await reset('--mode', 'testnet'), await reset('--mode', 'testnet', '--yes')], [question, done], why);
  try {
    mkdirSync(records, { recursive: true, mode: 0o700 });
    writeFileSync(ofTheSetup, 'kept', { mode: 0o600 });
    await asEver('a setup alone: no keepsake was sent');
    writeFileSync(counted, 'kept', { mode: 0o600 });
    for (const text of [null, JSON.stringify({ offset: OFFSET }), 'not a document']) {
      if (text !== null) writeFileSync(note, text, { mode: 0o600 });
      // Before the question, and before the wiping.
      assert.deepEqual(await reset('--mode', 'testnet'), { status: 1, lines: [question.lines[0], line, question.lines[1]] }, String(text));
      assert.deepEqual(await reset('--mode', 'testnet', '--yes'), { status: 0, lines: [line, ...done.lines] }, String(text));
    }
    assert.deepEqual([counted, note, ofTheSetup].map((file) => readFileSync(file, 'utf8')), ['kept', 'not a document', 'kept'], 'every file of the folder stays as it was');
    writeFileSync(note, JSON.stringify({ offset: OFFSET + 1 }), { mode: 0o600 });
    await asEver('the keepsakes were sent from the database of another copy');
    assert.equal((await reset()).lines.includes(line), false, 'the simulated copy has another ledger');
  } finally {
    rmSync(records, { recursive: true, force: true });
  }
});

test('a Testnet reset refuses while the relay of a last start with the keepsake still answers, and after a start without it does not look at that port', { timeout: 60_000 }, async () => {
  const file = join(root, relative(ROOT, rigFiles('testnet', OFFSET).env));
  const relay = createHttpServer((_request, response) => response.end(JSON.stringify({ ok: true, kind: KEEPSAKE_RELAY_KIND })));
  await new Promise((done) => relay.listen(KEEPSAKE_PORT, '127.0.0.1', done));
  try {
    for (const [text, status, lines] of [
      ['RIG_MODE=testnet\nPASS_NFT=1\n', 1, ['The testnet rig is running (nft-relay); stop it first with npm run rig:down']],
      ['RIG_MODE=testnet\n', 0, ['No rig database container yet; nothing to drop', 'Reset testnet: database, captured mail wiped']],
    ]) {
      writeFileSync(file, text, { mode: 0o600 });
      const reset = await command('reset.mjs', ['--mode', 'testnet', '--yes'], PLAIN_TESTNET);
      assert.deepEqual([reset.status, said(reset.output)], [status, lines]);
    }
  } finally {
    await new Promise((done) => relay.close(done));
    rmSync(file, { force: true });
  }
});

/** What rig:reset says, and all it says, when it stops at a file that it cannot prove to be this copy's ledger. */
const ledgerRefusal = (problem) => `.rig/pass-nft-sim-${OFFSET}.json lies where the keepsake's stand-in ledger keeps its state, but it ${problem}. Nothing was wiped. Look at it, and move it elsewhere if it is not this copy's ledger. If it is this copy's own ledger from an earlier version, start the demo once with --events, which writes the mark into it, and run the reset again.`;
/** What the stand-in writes first into its saved file (scripts/pass-nft/sim-ledger.mjs), and the rest of a state. */
const ITS_OWN = JSON.stringify({ simulated: true, kind: KEEPSAKE_LEDGER_KIND, version: 1, collections: {}, tokens: {}, transactions: {}, pending: [] });

test('rig:reset wipes the keepsake\'s saved ledger of this offset with the database, and no other file; without one it says what it always said; a file there that does not say it is that ledger stops it before anything is wiped', { timeout: 60_000 }, async () => {
  const saved = join(root, `.rig/pass-nft-sim-${OFFSET}.json`);
  // The main copy's, another offset's that begins with the same digits, and the record of a painted picture.
  const others = ['pass-nft-sim.json', `pass-nft-sim-${OFFSET}0.json`, 'pass-nft-artwork.json'].map((name) => join(root, '.rig', name));
  const reset = async (...args) => {
    rmSync(calls, { force: true });
    const { status, output, orders } = await command('reset.mjs', args, PLAIN);
    assert.deepEqual(orders, []);
    return { status, lines: said(output) };
  };
  const wiped = 'Reset sim: database, captured mail, test clock offset, simulated ledger wiped';
  const named = `keepsake's stand-in ledger (.rig/pass-nft-sim-${OFFSET}.json)`;
  // The mail of this copy, which a reset wipes: it is the witness that a refused reset wiped nothing.
  const mail = join(root, rigFiles('sim', OFFSET).mailDir, 'kept.eml');
  const elsewhere = join(dir, 'a-ledger-elsewhere.json');
  try {
    for (const file of others) writeFileSync(file, '{}', { mode: 0o600 });
    assert.ok(!(await reset()).lines.join('\n').includes('keepsake'));
    assert.deepEqual(await reset('--yes'), { status: 0, lines: ['No rig database container yet; nothing to drop', wiped] });

    // Somebody else's file at the ledger's place: an empty document, another kind, a simulation that names no kind, a
    // list, text that is no JSON, a folder, and a link to a file that says all the right words but lies elsewhere.
    writeFileSync(elsewhere, ITS_OWN, { mode: 0o600 });
    const strangers = [
      ['{}', 'does not say that it is the saved ledger of the keepsake\'s stand-in'],
      [JSON.stringify({ simulated: true, kind: 'something-else' }), 'does not say that it is the saved ledger of the keepsake\'s stand-in'],
      [JSON.stringify({ simulated: true }), 'does not say that it is the saved ledger of the keepsake\'s stand-in'],
      [JSON.stringify({ simulated: 'true', kind: KEEPSAKE_LEDGER_KIND }), 'does not say that it is the saved ledger of the keepsake\'s stand-in'],
      [JSON.stringify([{ simulated: true, kind: KEEPSAKE_LEDGER_KIND }]), 'does not say that it is the saved ledger of the keepsake\'s stand-in'],
      ['null', 'does not say that it is the saved ledger of the keepsake\'s stand-in'],
      ['not a document', 'cannot be read as a saved ledger of the stand-in'],
      [null, 'is not a plain file', () => mkdirSync(saved)],
      [null, 'is not a plain file', () => symlinkSync(elsewhere, saved)],
    ];
    for (const [text, problem, make] of strangers) {
      rmSync(saved, { recursive: true, force: true });
      if (make) make();
      else writeFileSync(saved, text, { mode: 0o600 });
      mkdirSync(dirname(mail), { recursive: true });
      writeFileSync(mail, 'kept', { mode: 0o600 });
      for (const args of [[], ['--yes']]) {
        assert.deepEqual(await reset(...args), { status: 1, lines: [ledgerRefusal(problem)] }, `${text ?? problem} with ${args.join(' ') || 'no option'}`);
      }
      assert.deepEqual([existsSync(saved), existsSync(mail), existsSync(elsewhere), ...others.map((file) => existsSync(file))], [true, true, true, true, true, true], text ?? problem);
      // The Testnet copy has no stand-in: its reset neither reads that file nor stops on it.
      assert.equal((await reset('--mode', 'testnet')).lines.join('\n').includes('pass-nft-sim'), false);
    }
    rmSync(saved, { recursive: true, force: true });

    writeFileSync(saved, ITS_OWN, { mode: 0o600 });
    const question = await reset();
    assert.equal(question.status, 1);
    assert.ok(question.lines[0].endsWith(`, ${named}.`), question.lines[0]);
    const testnet = await reset('--yes', '--mode', 'testnet');
    assert.deepEqual([testnet.status, testnet.lines.at(-1)], [0, 'Reset testnet: database, captured mail wiped']);
    assert.ok(existsSync(saved), 'neither the question nor a reset of the Testnet copy touches it');

    const done = await reset('--yes');
    assert.deepEqual([done.status, done.lines.at(-1)], [0, wiped.replace(' wiped', ", keepsake's stand-in ledger wiped")]);
    assert.deepEqual([existsSync(saved), existsSync(elsewhere), ...others.map((file) => existsSync(file))], [false, true, true, true, true]);
  } finally {
    for (const file of [saved, elsewhere, mail, ...others]) rmSync(file, { recursive: true, force: true });
  }
});

test('rig:reset stops at a ledger that says all the right words but lies outside this checkout, because .rig is a link to a folder elsewhere, and wipes nothing there', { timeout: 60_000 }, async () => {
  const [own, aside, outside] = [join(root, '.rig'), join(dir, 'rig-aside'), join(dir, 'rig-of-another')];
  const ledger = join(outside, `pass-nft-sim-${OFFSET}.json`);
  // The mail and the clock offset of the folder behind the link, which a reset would wipe through it.
  const { mailDir, clock } = rigFiles('sim', OFFSET);
  const behind = (path) => join(outside, relative('.rig', path));
  const witnesses = [ledger, join(behind(mailDir), 'kept.eml'), behind(clock)];
  mkdirSync(dirname(witnesses[1]), { recursive: true, mode: 0o700 });
  for (const file of witnesses) writeFileSync(file, file === ledger ? ITS_OWN : 'kept', { mode: 0o600 });
  renameSync(own, aside);
  symlinkSync(outside, own);
  try {
    for (const args of [[], ['--yes']]) {
      rmSync(calls, { force: true });
      const { status, output, orders } = await command('reset.mjs', args, PLAIN);
      assert.deepEqual([status, said(output), orders], [1, [ledgerRefusal('does not lie in this checkout')], []], args.join(' ') || 'no option');
      assert.deepEqual(witnesses.map((file) => existsSync(file)), [true, true, true]);
    }
  } finally {
    unlinkSync(own); // the link alone, never what it points at
    renameSync(aside, own);
    rmSync(outside, { recursive: true, force: true });
  }
});

const FILE = 'public/pass-nft/after-hours-midnight-vinyl.png';
const TRACKED_RECORD = 'scripts/pass-nft/artwork-record.json';
const PAINTED_RECORD = '.rig/pass-nft-artwork.json';
const digest = (text) => createHash('sha256').update(text).digest('hex');

/** Writes one file of the temporary copy. */
function put(path, text) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text, { mode: 0o600 });
}

/** Asks the copy's own settings, whose root is the temporary folder, for the hash they give: its picture and its two records are written by these tests. */
async function hashInTheCopy() {
  const there = await import(pathToFileURL(join(root, 'scripts/rig/lib/envfile.mjs')).href);
  // The pages' switch goes with the hash, every time it is asked here: on with one, off without.
  return () => withNames({ ...PLAIN, PASS_NFT: '1' }, () => {
    const { PASS_NFT_ARTWORK_SHA256: given, VITE_PASS_NFT: pages } = there.composeEnv('sim', OFFSET);
    assert.equal(pages, given ? 'true' : 'false', 'the pages show the keepsake exactly when the server is given a hash');
    return given;
  });
}

/** Takes the picture and its painted record away again, and puts the tracked record back. */
function putPictureBack() {
  rmSync(join(root, 'public'), { recursive: true, force: true });
  rmSync(join(root, PAINTED_RECORD), { recursive: true, force: true });
  cpSync(join(ROOT, TRACKED_RECORD), join(root, TRACKED_RECORD));
}

test('the server is given a hash only for a picture that is there: the tracked record\'s, else that of a picture painted here', async () => {
  const hash = await hashInTheCopy();
  const [tracked, painted] = ['the tracked picture', 'a picture painted here'];
  try {
    put(TRACKED_RECORD, JSON.stringify({ file: FILE, sha256: digest(tracked), bytes: tracked.length }));
    assert.equal(hash(), undefined, 'no picture');
    put(PAINTED_RECORD, JSON.stringify({ file: FILE, sha256: digest(painted) }));
    assert.equal(hash(), undefined, 'no picture, and an old record of a painted one: still nothing to offer');
    put(FILE, tracked);
    assert.equal(hash(), digest(tracked), 'the tracked record comes first');
    put(FILE, painted);
    assert.equal(hash(), digest(painted), 'another picture than the tracked one, painted here');
    rmSync(join(root, TRACKED_RECORD));
    assert.equal(hash(), digest(painted), 'no tracked record');
    rmSync(join(root, FILE));
    assert.equal(hash(), undefined, 'no tracked record and no picture, whatever the old record says');
    put(FILE, painted);
    rmSync(join(root, PAINTED_RECORD));
    assert.equal(hash(), undefined, 'a picture without any record');
  } finally {
    putPictureBack();
  }
});

test('a picture painted here is offered only while it is the one its record names: with another picture, another size, or a record or a picture that cannot be read, neither the server nor the pages are told of one, and no start is stopped', async () => {
  const hash = await hashInTheCopy();
  const painted = 'a picture painted here';
  const record = { file: FILE, sha256: digest(painted) };
  try {
    // With no tracked record, and with one that names another picture: the painted one's record decides in both.
    for (const tracked of [null, { file: FILE, sha256: digest('the tracked picture'), bytes: 19 }]) {
      if (tracked) put(TRACKED_RECORD, JSON.stringify(tracked));
      else rmSync(join(root, TRACKED_RECORD), { force: true });
      put(FILE, painted);
      for (const right of [record, { ...record, bytes: painted.length }]) {
        put(PAINTED_RECORD, JSON.stringify(right));
        assert.equal(hash(), digest(painted), 'the recorded picture');
      }
      put(PAINTED_RECORD, JSON.stringify(record));
      for (const changed of ['a picture painted HERE', painted + '.', '']) {
        put(FILE, changed);
        assert.equal(hash(), undefined, `the same record with a changed picture: ${changed}`);
      }
      put(FILE, painted);
      for (const text of [
        JSON.stringify({ ...record, bytes: painted.length + 1 }), JSON.stringify({ ...record, bytes: null }), JSON.stringify({ file: FILE }),
        'not a document', '', 'null', '[]', '7', JSON.stringify(digest(painted)),
      ]) {
        put(PAINTED_RECORD, text);
        assert.equal(hash(), undefined, `a record that says: ${text}`);
      }
      // A folder in the place of the record, then of the picture: neither can be read.
      rmSync(join(root, PAINTED_RECORD));
      mkdirSync(join(root, PAINTED_RECORD));
      assert.equal(hash(), undefined, 'no file at the place of the record');
      rmSync(join(root, PAINTED_RECORD), { recursive: true });
      put(PAINTED_RECORD, JSON.stringify(record));
      rmSync(join(root, FILE));
      mkdirSync(join(root, FILE));
      assert.equal(hash(), undefined, 'no file at the place of the picture');
      rmSync(join(root, FILE), { recursive: true });
    }
  } finally {
    putPictureBack();
  }
});
