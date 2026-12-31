// What a start gives its processes for paying an event from USDC, from the command a person types down to the environment
// of each process. up.mjs, the launcher and the starter of the tmux windows run for real, in a temporary copy of
// scripts/rig whose .rig is its own (as in safety-launch.test.mjs). Nothing of a rig runs: docker and tmux are stand-ins,
// and Prisma and every rig process end at their first step, in a recorder that notes the settings they were given.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, relative } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import { Keypair } from '@stellar/stellar-sdk';
import { ROOT, TESTNET_PASSPHRASE, rigFiles, rigPorts } from './config.mjs';
import { FILE_ONLY_SETTINGS } from './envfile.mjs';
import { TEST_OFFSETS } from './test-offsets.mjs';
import { windowCommand } from './tmux.mjs';
import { WALLET_ROLES } from './wallets-file.mjs';

const [OFFSET] = TEST_OFFSETS['lib/usdc-launch.test.mjs'];
const dir = mkdtempSync(join(tmpdir(), 'rig-usdc-launch-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const root = join(dir, 'root');
const [firstWrite, records] = [join(dir, 'first-write'), join(dir, 'records')];
cpSync(join(ROOT, 'scripts/rig'), join(root, 'scripts/rig'), { recursive: true });
for (const name of ['package.json', '.gitignore', 'node_modules', 'prisma', 'docker']) symlinkSync(join(ROOT, name), join(root, name));
mkdirSync(join(root, '.rig'), { mode: 0o700 });
// A Testnet start reads its keys from the wallets file: new ones here, of accounts that exist nowhere.
const wallets = Object.fromEntries(Object.keys(WALLET_ROLES).map((role) => [role, Keypair.random()]).map(([role, key]) => [role, { publicKey: key.publicKey(), secret: key.secret() }]));
writeFileSync(join(root, '.rig/wallets.testnet.json'), JSON.stringify({ networkPassphrase: TESTNET_PASSPHRASE, wallets }), { mode: 0o600 });

// The database steps come between the two writes of a simulated copy's settings file: the first of them keeps the first write.
writeFileSync(join(dir, 'docker'), `#!/bin/sh
case "$1 $2" in
  "info --format") echo stand-in ;;
  "container inspect") exit 1 ;;
  "volume inspect") echo "Error response from daemon: get volume: no such volume" >&2; exit 1 ;;
  "exec -i") case "$(cat)" in *shobj_description*) echo novagift-rig-ledger:0123456789abcdef ;; *"count(*)"*) echo 0 ;; esac ;;
  "exec "*) cp "${root}/.rig/"*.env "${firstWrite}/" ;;
esac
`);
writeFileSync(join(dir, 'tmux'), '#!/bin/sh\nexit 1\n');
for (const name of ['docker', 'tmux']) chmodSync(join(dir, name), 0o700);

writeFileSync(join(dir, 'recorder.mjs'), `import { writeFileSync } from 'node:fs';
const PROCESSES = { 'scripts/rig/sim-horizon.mjs': 'sim', 'scripts/rig/mail-sink.mjs': 'mail', 'server/src/server.ts': 'api', 'server/src/jobs/outbox.ts': 'worker', 'server/src/jobs/scheduler.ts': 'sched', 'vite/bin/vite.js': 'web' };
const main = process.argv[1] ?? '';
if (main.endsWith('prisma/build/index.js')) process.exit(0);
// In sim the server processes are started by with-sim-usdc.mjs, which is given the process as its last word.
const started = main.endsWith('scripts/rig/with-sim-usdc.mjs') ? process.argv.at(-1) : main;
const file = Object.keys(PROCESSES).find((name) => started.endsWith(name));
if (file) {
  writeFileSync(${JSON.stringify(records)} + '/' + PROCESSES[file] + '.json', JSON.stringify(process.env));
  process.exit(0);
}
`);

/** Runs one command in the copy, from a shell that carries nothing but these names, and says what became of it. */
function run(command, args, shell = {}) {
  for (const place of [firstWrite, records]) {
    rmSync(place, { recursive: true, force: true });
    mkdirSync(place);
  }
  const { stdout, stderr } = spawnSync(command, args, {
    cwd: root, encoding: 'utf8', timeout: 60_000,
    env: { PATH: dir + delimiter + process.env.PATH, HOME: dir, RIG_PORT_OFFSET: String(OFFSET), NODE_OPTIONS: '--import=' + pathToFileURL(join(dir, 'recorder.mjs')), ...shell },
  });
  return { output: stdout + stderr, given: Object.fromEntries(readdirSync(records).map((name) => [name.replace('.json', ''), JSON.parse(readFileSync(join(records, name), 'utf8'))])) };
}

const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
/** A start as npm would make it: the words of the package.json script, and what it wrote and gave. */
function start(script, shell = {}, more = []) {
  const args = [...scripts[script].split(' ').slice(1), ...more];
  const settings = relative(ROOT, rigFiles(args.includes('testnet') ? 'testnet' : 'sim', OFFSET).env);
  const result = run(process.execPath, args, shell);
  assert.match(result.output, /The rig did not start: /, 'every process ended in the recorder, so the launch gave up');
  return { ...result, first: dotenv.parse(readFileSync(join(firstWrite, settings.split('/').pop()))), last: dotenv.parse(readFileSync(join(root, settings))) };
}

/** The names that differ. Never a value: the settings hold generated secrets. */
const differences = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((name) => a[name] !== b[name]);

// The app's own names in the launching shell, saying the opposite of what the start decides.
const elsewhere = { USDC_ISSUER: 'GELSEWHERE', VITE_STUDIO_USDC_ISSUER: 'GELSEWHERE', SIM_ASSETS_URL: 'http://127.0.0.1:1/__sim/assets' };
const SAYS_ON = { ...elsewhere, STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_FUNDING_TESTNET: 'true', VITE_STUDIO_USDC_TESTNET_ROUTE: 'true', SIM_DEMO_USDC: '1', VITE_DEV_WALLET_PROMPT: 'true' };
const SAYS_OFF = { ...elsewhere, STUDIO_USDC_FUNDING: 'false', STUDIO_USDC_FUNDING_TESTNET: 'false', VITE_STUDIO_USDC_TESTNET_ROUTE: 'false', SIM_DEMO_USDC: '0', VITE_DEV_WALLET_PROMPT: 'false' };

// What a process is told of this line when its copy's settings file does not name it, so that a root .env cannot say otherwise.
const SAID_OFF = { STUDIO_USDC_FUNDING: 'false', STUDIO_USDC_FUNDING_TESTNET: 'false', VITE_STUDIO_USDC_TESTNET_ROUTE: 'false', USDC_ISSUER: '' };

const MODES = {
  sim: {
    offered: ['demo'], plain: ['rig:up'], processes: ['api', 'mail', 'sched', 'sim', 'web', 'worker'],
    lines: ['on the simulated ledger. A quote holds 90 seconds', 'starts with 250 simulated USDC.'],
    on: { STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_QUOTE_SECONDS: '90', STUDIO_USDC_TOLERANCE_BPS: '50', SIM_DEMO_USDC: '1', VITE_DEV_WALLET_PROMPT: 'false' },
    off: { STUDIO_USDC_FUNDING: 'false', SIM_DEMO_USDC: '0', VITE_DEV_WALLET_PROMPT: 'false' },
  },
  testnet: {
    offered: ['demo:testnet'], plain: ['rig:up', {}, ['--mode', 'testnet']], processes: ['api', 'mail', 'sched', 'web', 'worker'],
    lines: ['on Stellar Testnet. A quote holds 90 seconds', 'Open Swap in the app to get test USDC.'],
    on: { STUDIO_USDC_FUNDING: 'true', STUDIO_USDC_FUNDING_TESTNET: 'true', STUDIO_USDC_QUOTE_SECONDS: '90', STUDIO_USDC_TOLERANCE_BPS: '50', VITE_STUDIO_USDC_TESTNET_ROUTE: 'true' },
    off: {},
  },
};

for (const [mode, { offered, plain, processes, lines, on, off }] of Object.entries(MODES)) {
  // Where the simulator's own USDC is asked for, and the issuer the page pins: the same in every simulated copy.
  const simulated = mode === 'sim' ? ['SIM_ASSETS_URL', 'VITE_STUDIO_USDC_ISSUER'] : [];
  const line = (env) => Object.fromEntries(FILE_ONLY_SETTINGS.filter((name) => name in env && !simulated.includes(name)).map((name) => [name, env[name]]));

  test(`${mode}: a person's start gives every process funding from USDC, any other start gives none, and the shell's own names change neither`, { timeout: 300_000 }, () => {
    for (const [[script, shell = {}, more = []], stale, want] of [[offered, SAYS_OFF, on], [plain, SAYS_ON, off]]) {
      const clean = start(script, shell, more);
      assert.deepEqual(Object.keys(clean.given).sort(), processes);
      for (const [name, env] of Object.entries(clean.given)) {
        assert.deepEqual(line(env), { ...SAID_OFF, ...want }, name);
        for (const setting of simulated) assert.ok(env[setting], name + ' ' + setting);
      }
      assert.deepEqual(line(clean.last), want, 'the settings file');
      assert.deepEqual(differences(clean.first, clean.last), mode === 'sim' ? ['SIM_LEDGER_FILE'] : [], 'both writes of the settings file say the same');
      for (const words of lines) assert.equal(clean.output.includes(words), want === on, words);

      const carried = start(script, { ...shell, ...stale }, more);
      assert.deepEqual(differences(clean.last, carried.last), [], 'the settings file');
      for (const name of processes) {
        assert.deepEqual(differences(clean.given[name], carried.given[name]), [], name);
        // The same process in its tmux window, whose server still has an older shell's environment.
        const inTmux = run('sh', ['-c', windowCommand(name, { mode, offset: OFFSET })], stale).given;
        assert.deepEqual(differences(clean.given[name], inTmux[name]).filter((other) => !['PWD', 'OLDPWD', 'SHLVL', '_'].includes(other)), [], name + ' in tmux');
      }
    }
  });
}

test('RIG_STUDIO_USDC_FUNDING=0 switches a person\'s start off in both modes, and on Testnet so do a real wallet and a public origin, in one line that says so', { timeout: 300_000 }, () => {
  const names = (env) => FILE_ONLY_SETTINGS.filter((name) => name in env);
  const off = { RIG_STUDIO_USDC_FUNDING: '0' };
  const demo = start('demo', off);
  assert.deepEqual([demo.last.STUDIO_USDC_FUNDING, demo.last.SIM_DEMO_USDC, demo.given.api.STUDIO_USDC_FUNDING, demo.given.sim.SIM_DEMO_USDC], ['false', '0', 'false', '0']);
  const testnet = start('demo:testnet', off);
  for (const { output } of [demo, testnet]) assert.doesNotMatch(output, /paid from USDC/);
  const [real, phone] = [start('demo:testnet', {}, ['--real-wallet']), start('demo:testnet', { RIG_PUBLIC_ORIGIN: `http://192.168.1.20:${rigPorts(OFFSET).web}` })];
  for (const { last, given } of [testnet, real, phone]) {
    assert.deepEqual(names(last), [], 'the settings file names none of it');
    const told = Object.values(given).map((env) => Object.fromEntries(names(env).map((name) => [name, env[name]])));
    assert.deepEqual(told, Array(5).fill(SAID_OFF), 'every process is told that it is off');
  }
  assert.match(real.output, /^\[rig\] An event cannot be paid from USDC in this copy: .* not with --real-wallet\.$/m);
  assert.match(phone.output, /^\[rig\] An event cannot be paid from USDC in this copy: .* not with RIG_PUBLIC_ORIGIN\.$/m);
});
