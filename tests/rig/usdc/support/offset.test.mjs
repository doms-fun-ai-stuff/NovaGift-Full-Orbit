// node --test tests/rig/usdc/support/offset.test.mjs
// The runner's gate (the USDC contract, section 8): an offset is used only when it is free or provably this
// copy's own. No rig is needed: the judgement is pure, and the one live test listens on a port of its own.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { inspectOffset, judgeOffset } from './offset.mjs';

const ROOT = '/work/copy-a';
const PORTS = { api: 26611, worker: 26613, scheduler: 26614, mail: 26636, sim: 26691, web: 27784, db: 28043 };
const facts = (over = {}) => ({
  offset: 2611,
  mode: 'sim',
  root: ROOT,
  ports: Object.entries(PORTS).map(([name, port]) => ({ name, port, free: true, listeners: [] })),
  session: { name: 'ng-orbit-sim-2611', exists: false, panes: [] },
  runState: null,
  settingsFile: false,
  container: null,
  containerName: 'novagift-orbit-db-2611',
  volume: false,
  volumeMine: false,
  ...over,
});
const busy = (name, listeners) => (base) => ({ ...base, ports: base.ports.map((p) => (p.name === name ? { ...p, free: false, listeners } : p)) });
const ownRig = () => {
  let f = facts({
    settingsFile: true,
    runState: { mode: 'sim', offset: 2611, root: ROOT, instance: 'run-1', manager: 'tmux', session: 'ng-orbit-sim-2611', processes: [] },
    session: { name: 'ng-orbit-sim-2611', exists: true, tagged: true, panes: [{ dead: false, cwd: ROOT }, { dead: false, cwd: ROOT }, { dead: true, cwd: null }] },
    container: { status: 'running', running: true, ours: true, mine: true, binding: '127.0.0.1:28043' },
    volume: true,
    volumeMine: true,
  });
  for (const name of ['api', 'worker', 'scheduler', 'mail', 'sim', 'web']) f = busy(name, [{ cwd: ROOT, fromRun: true }])(f);
  return busy('db', [])(f);
};

test('nothing on the offset at all: free', () => {
  assert.deepEqual(judgeOffset(facts()), { verdict: 'free', reasons: [] });
});

test('this copy\'s stopped rig (settings, a stopped container, its volume): free to start', () => {
  const f = facts({ settingsFile: true, container: { status: 'exited', running: false, ours: true, mine: true, binding: '127.0.0.1:28043' }, volume: true, volumeMine: true });
  assert.equal(judgeOffset(f).verdict, 'free');
});

test('this copy\'s running rig: own', () => {
  assert.deepEqual(judgeOffset(ownRig()), { verdict: 'own', reasons: [] });
});

// A listener started from a folder inside this copy is not this copy's rig by that alone.
test('a listener in a folder of this copy that no recorded run started is not this copy\'s rig: refused; with the proof it is', () => {
  const judged = judgeOffset(busy('web', [{ cwd: `${ROOT}/server`, fromRun: false }])(facts()));
  assert.equal(judged.verdict, 'refuse');
  assert.match(judged.reasons.join('\n'), /port 27784 \(web\) is in use by a process that is not part of the run this copy recorded/);
  assert.equal(judgeOffset(busy('web', [{ cwd: ROOT }])(facts())).verdict, 'refuse', 'no proof recorded at all');
  assert.equal(judgeOffset(busy('web', [{ cwd: ROOT, fromRun: true }])(facts())).verdict, 'own');
});

test('another copy\'s rig on the same offset (same session name, same container name): refused', () => {
  let f = facts({
    session: { name: 'ng-orbit-sim-2611', exists: true, panes: [{ dead: false, cwd: '/work/copy-b' }] },
    container: { status: 'running', running: true, ours: true, binding: '127.0.0.1:28043' },
    volume: true,
  });
  for (const name of ['api', 'sim', 'web']) f = busy(name, [{ cwd: '/work/copy-b' }])(f);
  f = busy('db', [])(f);
  const { verdict, reasons } = judgeOffset(f);
  assert.equal(verdict, 'refuse');
  assert.ok(reasons.some((r) => /tmux session named ng-orbit-sim-2611 exists, and this copy has no record/.test(r)), reasons.join('\n'));
  assert.ok(reasons.some((r) => /port 26691 \(sim\) is in use by a process that was not started from this copy/.test(r)));
  assert.ok(reasons.some((r) => /this copy has no settings for that offset: another copy started it/.test(r)));
});

test('a folder whose name merely starts like this copy\'s is another copy', () => {
  assert.equal(judgeOffset(busy('api', [{ cwd: `${ROOT}-old` }])(facts())).verdict, 'refuse');
});

test('one foreign listener among this copy\'s own is enough to refuse', () => {
  assert.equal(judgeOffset(busy('mail', [{ cwd: '/somewhere/else' }])(ownRig())).verdict, 'refuse');
});

test('a port held by a process this user cannot see: refused', () => {
  const { verdict, reasons } = judgeOffset(busy('sim', [])(facts()));
  assert.equal(verdict, 'refuse');
  assert.match(reasons[0], /port 26691 \(sim\) is in use by a process this user cannot see/);
});

test('a listener whose folder cannot be read: refused', () => {
  assert.equal(judgeOffset(busy('web', [{ cwd: null }])(facts())).verdict, 'refuse');
});

test('a tmux session of that name that this copy did not record: refused, even with every port free', () => {
  const f = facts({ settingsFile: true, session: { name: 'ng-orbit-sim-2611', exists: true, panes: [{ dead: false, cwd: ROOT }] } });
  assert.equal(judgeOffset(f).verdict, 'refuse');
});

test('a recorded session with a pane running somewhere else: refused', () => {
  const f = ownRig();
  f.session.panes[0].cwd = '/work/copy-b';
  assert.equal(judgeOffset(f).verdict, 'refuse');
});

test('a run file of another offset or of the child-process manager does not vouch for a tmux session', () => {
  for (const runState of [{ manager: 'tmux', session: 'ng-orbit-sim-2611', offset: 9 }, { manager: 'children', offset: 2611, processes: [] }, { unreadable: true }]) {
    assert.equal(judgeOffset({ ...ownRig(), runState }).verdict, 'refuse', JSON.stringify(runState));
  }
});

test('the database port held by something that is not the rig\'s container for this offset: refused', () => {
  for (const container of [null, { status: 'running', running: true, ours: false, binding: '127.0.0.1:28043' }, { status: 'running', running: true, ours: true, binding: '127.0.0.1:5432' }, { status: 'exited', running: false, ours: true, binding: '127.0.0.1:28043' }]) {
    assert.equal(judgeOffset(busy('db', [])(facts({ settingsFile: true, container }))).verdict, 'refuse', JSON.stringify(container));
  }
});

test('a stopped database container or a volume of that name without this copy\'s settings: refused, because a reset would drop it', () => {
  const stopped = { status: 'exited', running: false, ours: true, binding: '127.0.0.1:28043' };
  assert.equal(judgeOffset(facts({ container: stopped, volume: true })).verdict, 'refuse');
  assert.equal(judgeOffset(facts({ volume: true })).verdict, 'refuse');
  assert.match(judgeOffset(facts({ volume: true })).reasons[0], /belongs to another copy/);
});

test('live: a listener started from another folder is refused, the same listener started from this folder is this copy\'s', async () => {
  const listen = (cwd, port) =>
    new Promise((done, fail) => {
      const child = spawn(process.execPath, ['-e', `require('node:net').createServer().listen(${port}, '127.0.0.1', () => console.log('up'))`], { cwd, stdio: ['ignore', 'pipe', 'inherit'] });
      child.stdout.once('data', () => done(child));
      child.once('exit', (code) => fail(new Error(`the listener exited (${code})`)));
    });
  const here = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
  // Ports of no rig, and of nobody else: above the rig's range for any allowed offset, and above the range from which
  // Linux gives ports to connections (32768 to 60999), where a busy machine has one of three in use now and then.
  const base = 61000 + Math.floor(Math.random() * 4000);
  const rig = {
    ROOT: here,
    rigPorts: () => ({ api: base, sim: base + 1, web: base + 2 }),
    rigNames: () => ({ tmuxSession: `ng-offset-test-${process.pid}`, container: `ng-offset-test-${process.pid}`, volume: `ng-offset-test-${process.pid}` }),
    rigFiles: () => ({ env: resolve(here, '.rig', `no-such-${process.pid}.env`) }),
    readRunState: () => recorded,
    inspectContainer: () => null,
    inspectVolume: () => null,
    processTable: () => [{ name: 'sim', port: base + 1, marker: 'createServer' }, { name: 'web', port: base + 2, marker: 'createServer' }],
    commandOf: (pid) => spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim() || null,
  };
  let recorded = null;
  assert.equal(judgeOffset(await inspectOffset(1, rig)).verdict, 'free');
  const foreign = await listen(tmpdir(), base + 1);
  try {
    const judged = judgeOffset(await inspectOffset(1, rig));
    assert.equal(judged.verdict, 'refuse');
    assert.match(judged.reasons.join('\n'), new RegExp(`port ${base + 1} \\(sim\\) is in use by a process that was not started from this copy`));
  } finally {
    foreign.kill();
  }
  const own = await listen(here, base + 2);
  try {
    // In this folder, and no run of this copy recorded it: not proof.
    const unrecorded = judgeOffset(await inspectOffset(1, rig));
    assert.equal(unrecorded.verdict, 'refuse');
    assert.match(unrecorded.reasons.join('\n'), new RegExp(`port ${base + 2} \\(web\\) is in use by a process that is not part of the run this copy recorded`));
    // A run file of another folder that names the very process: still not proof.
    const names = { mode: 'sim', offset: 1, manager: 'children', processes: [{ name: 'web', port: base + 2, marker: 'createServer', pid: own.pid }] };
    recorded = { ...names, root: tmpdir() };
    assert.equal(judgeOffset(await inspectOffset(1, rig)).verdict, 'refuse', 'a run file of another folder');
    // This copy's run file names another process for the port (not an ancestor of the listener): not proof either.
    const sibling = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { cwd: here, stdio: 'ignore' });
    try {
      recorded = { ...names, root: here, processes: [{ ...names.processes[0], pid: sibling.pid }] };
      assert.equal(judgeOffset(await inspectOffset(1, rig)).verdict, 'refuse', 'another recorded process');
    } finally {
      sibling.kill();
    }
    // This copy's run file, this process, the recorded command line: this copy's.
    recorded = { ...names, root: here };
    assert.deepEqual(judgeOffset(await inspectOffset(1, rig)), { verdict: 'own', reasons: [] });
  } finally {
    own.kill();
  }
});

// The runner itself, read as text: what it may run. (Starting it for real would start a rig.)
const runner = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../run.mjs'), 'utf8');
const code = runner.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');

test('the runner stops only the simulation of its own offset: every rig:down names --mode sim', () => {
  const downs = [...code.matchAll(/'rig:down'([^)]*)\)/g)].map((m) => m[1]);
  assert.ok(downs.length >= 3, 'the runner stops its rig before each spec, after the last one, and once more for the database container');
  for (const args of downs) assert.match(args, /'--mode', 'sim'/, `rig:down${args} would stop every mode`);
});

test('the runner proves the offset before it stops, wipes or starts anything', () => {
  const firstClaim = code.indexOf("await claim('before the run')");
  const firstNpm = code.search(/npm\((env|process\.env), '/);
  assert.ok(firstClaim > 0 && firstNpm > 0 && firstClaim < firstNpm, 'the claim comes before the first npm run');
  assert.match(code, /if \(!\(await claim\(`before \$\{name\}`\)\)\)/);
});

test('the runner wipes its rig after the last spec', () => {
  const afterLoop = code.slice(code.lastIndexOf("await claim('after the last spec')"));
  assert.match(afterLoop, /'rig:down', '--', '--mode', 'sim'\)[\s\S]*'rig:reset', '--', '--yes'[\s\S]*'rig:down', '--', '--mode', 'sim', '--db'/);
});

test('no spec is exempt from the exit code', () => {
  assert.doesNotMatch(code, /r\.spec === 'known-defects'/);
  assert.match(code, /results\.every\(\(r\) => r\.ledgerCheck === 'passed' && r\.outcome === 'passed'\)/);
});

// The simulated wallet prompt. A rig window loads the rig's settings file over its own environment
// (scripts/rig/lib/run-in-env.mjs), and that file names VITE_DEV_WALLET_PROMPT for every sim rig, so the prompt can
// only be switched by the way the rig is started. (The runner used to restart the web window with the variable in
// the window's environment; since the settings file names the variable, that left the prompt off and the four
// prompt specs never started.)
test('the rig settings switch the prompt on only for a rig started as the local walkthrough starts it, or with the prompt\'s own switch', async () => {
  const { derivedSettings } = await import('../../../../scripts/rig/lib/envfile.mjs');
  const { studioUsdcSwitches } = await import('../../../../scripts/rig/lib/config.mjs');
  const settings = (shell) => derivedSettings('sim', 2611, { RIG_DB_PASSWORD: 'not-a-real-password' }, { studioUsdc: studioUsdcSwitches(shell) });
  assert.equal(settings({ RIG_STUDIO_USDC_FUNDING: '1', RIG_STUDIO_USDC_DEMO: '1' }).VITE_DEV_WALLET_PROMPT, 'true', 'funding on, walkthrough start: the prompt is on');
  assert.equal(settings({ RIG_STUDIO_USDC_FUNDING: '1', RIG_DEV_WALLET_PROMPT: '1' }).VITE_DEV_WALLET_PROMPT, 'true', 'funding on, the prompt\'s own switch: the prompt is on');
  assert.equal(settings({ RIG_STUDIO_USDC_FUNDING: '1' }).VITE_DEV_WALLET_PROMPT, 'false', 'funding on, ordinary start: the prompt is off, and named, so a window variable cannot turn it on');
  assert.equal(settings({ RIG_STUDIO_USDC_DEMO: '1' }).VITE_DEV_WALLET_PROMPT, 'false', 'flag off: the walkthrough switch alone shows no prompt');
  assert.equal(settings({ RIG_STUDIO_USDC_FUNDING: '1', VITE_DEV_WALLET_PROMPT: 'true' }).VITE_DEV_WALLET_PROMPT, 'false', 'the app\'s own name in the launching shell switches nothing');
});

test('the runner starts every spec with the prompt\'s own switch, restarts no window, and runs no spec without the prompt', () => {
  assert.match(code, /RIG_STUDIO_USDC_FUNDING: '1', RIG_DEV_WALLET_PROMPT: '1', STUDIO_USDC_QUOTE_SECONDS: quoteSecondsOf\(name\)/);
  assert.match(code, /delete env\.RIG_STUDIO_USDC_DEMO;/, 'a walkthrough setting inherited from the caller never reaches a journey');
  assert.match(code, /delete env\.STUDIO_USDC_TOLERANCE_BPS;/, 'nor does another tolerance: the journeys state the maximum in USDC');
  assert.doesNotMatch(code, /respawn-window|'tmux'/, 'the runner runs no tmux command of its own');
  assert.match(code, /if \(!\(await promptIsOn\(\)\)\)/);
});

test('guests are paid in XLM only where a journey needs it, and the caller\'s own switch reaches none', () => {
  assert.match(code, /delete env\.RIG_USDC_PAYOUTS;/);
  assert.match(code, /if \(XLM_GUESTS\.has\(name\)\) env\.RIG_USDC_PAYOUTS = '0';/);
  // The journey in which one guest takes USDC runs with both ways of using USDC on, as a judged copy does.
  assert.doesNotMatch(/XLM_GUESTS = new Set\(\[([^\]]*)\]\)/.exec(code)[1], /usdc-both-ways/);
});

test('case V9: the runner forgets what the last spec declared, and fails a spec whose money check lists anything else', () => {
  const loop = code.slice(code.indexOf('for (const name of chosen)'));
  assert.ok(loop.indexOf('rmSync(declaredFile') > 0 && loop.indexOf('rmSync(declaredFile') < loop.indexOf('await runJourney('), 'forgotten before the spec');
  assert.match(code, /unmatchedProblem\(judged\.report, declaredUnmatched\(readDeclared\(\)\)\)/);
  assert.match(code, /return undeclared \? 'FAILED' : 'passed';/);
});

// The same proof of checkout ownership as the walkthrough's tools (scripts/optc/ownership.mjs) before anything is
// stopped or wiped: this checkout's own mark. No mark is no proof.

test('S5, the reviewer\'s facts: a rig container that does not carry this copy\'s label (a legacy one, or another copy\'s) is not this copy\'s, whatever else matches', () => {
  // The rig's label, no checkout mark, a matching binding, existing settings and volume: every copy from before the mark.
  const legacy = { status: 'running', running: true, ours: true, mine: false, binding: '127.0.0.1:28043' };
  const running = busy('db', [])(facts({ settingsFile: true, container: legacy, volume: true, volumeMine: true }));
  const judged = judgeOffset(running);
  assert.equal(judged.verdict, 'refuse', 'running');
  assert.match(judged.reasons.join('\n'), /does not carry this copy's own label/);
  // Stopped, with every port free: a reset would still drop its database.
  const stopped = facts({ settingsFile: true, container: { ...legacy, status: 'exited', running: false }, volume: true, volumeMine: true });
  assert.equal(judgeOffset(stopped).verdict, 'refuse', 'stopped');
  // And inside an otherwise fully proven running rig.
  assert.equal(judgeOffset({ ...ownRig(), container: legacy }).verdict, 'refuse', 'inside this copy\'s running rig');
});

test('S5: a database volume of that name that is not this copy\'s own is refused, also with no container and every port free', () => {
  const judged = judgeOffset(facts({ settingsFile: true, volume: true, volumeMine: false }));
  assert.equal(judged.verdict, 'refuse');
  assert.match(judged.reasons.join('\n'), /volume .* does not carry this copy's own label/);
});

test('S5: a run file from another folder, or a session that is not the run the file records, does not vouch for the tmux session', () => {
  assert.equal(judgeOffset({ ...ownRig(), runState: { ...ownRig().runState, root: '/work/copy-b' } }).verdict, 'refuse', 'another folder\'s run file');
  const reused = ownRig();
  reused.session.tagged = false;
  const judged = judgeOffset(reused);
  assert.equal(judged.verdict, 'refuse', 'a session that reused the name');
  assert.match(judged.reasons.join('\n'), /is not the session this copy's run file records/);
});

test('S5: a listener in this folder that the recorded run did not start is not proof (one replaced listener is enough)', () => {
  const replaced = busy('api', [{ cwd: ROOT, fromRun: false }])(ownRig());
  const judged = judgeOffset(replaced);
  assert.equal(judged.verdict, 'refuse');
  assert.match(judged.reasons.join('\n'), /port 26611 \(api\) is in use by a process that is not part of the run this copy recorded/);
});
// The third review: "A locally labelled, stopped container with a different binding and a free expected port
// passed the pure gate." The gate compares the binding too, whether the container runs or not.
test('a container of this copy that publishes another port than the offset\'s is refused, stopped or running', () => {
  const elsewhere = { status: 'exited', running: false, ours: true, mine: true, binding: '127.0.0.1:5432' };
  const stopped = judgeOffset(facts({ settingsFile: true, container: elsewhere, volume: true, volumeMine: true }));
  assert.equal(stopped.verdict, 'refuse');
  assert.match(stopped.reasons.join('\n'), /novagift-orbit-db-2611 publishes 127\.0\.0\.1:5432, not the database port of offset 2611 \(127\.0\.0\.1:28043\)/);
  for (const binding of ['', '0.0.0.0:28043', '127.0.0.1:28044', undefined]) {
    assert.equal(judgeOffset(facts({ settingsFile: true, container: { ...elsewhere, binding }, volume: true, volumeMine: true })).verdict, 'refuse', String(binding));
  }
  assert.equal(judgeOffset({ ...ownRig(), container: { ...ownRig().container, binding: '127.0.0.1:5432' } }).verdict, 'refuse', 'inside this copy\'s running rig');
  // The offset's own port, stopped: this copy's rig, free to start.
  assert.equal(judgeOffset(facts({ settingsFile: true, container: { ...elsewhere, binding: '127.0.0.1:28043' }, volume: true, volumeMine: true })).verdict, 'free');
});

// The same review: "Listener handling also loses individual ss lines without visible PIDs."
test('a listener line that shows no process stands for a listener nobody can vouch for', async () => {
  const { listenersIn } = await import('./offset.mjs');
  assert.equal(typeof listenersIn, 'function');
  const own = 'LISTEN 0 511 127.0.0.1:27784 0.0.0.0:* users:(("node",pid=4242,fd=21))';
  const shared = 'LISTEN 0 511 127.0.0.1:27784 0.0.0.0:* users:(("node",pid=4242,fd=21),("node",pid=4243,fd=21))';
  const unseen = 'LISTEN 0 511 127.0.0.1:27784 0.0.0.0:*';
  assert.deepEqual(listenersIn(own + '\n'), [4242]);
  assert.deepEqual(listenersIn(shared + '\n' + own + '\n'), [4242, 4243]);
  assert.deepEqual(listenersIn(own + '\n' + unseen + '\n'), [4242, null], 'the line without a process is kept');
  assert.deepEqual(listenersIn(unseen + '\n'), [null]);
  assert.deepEqual(listenersIn('\n'), []);
  // One such listener among this copy's own is enough to refuse.
  const judged = judgeOffset(busy('web', [{ cwd: ROOT, fromRun: true }, { cwd: null, fromRun: false }])(ownRig()));
  assert.equal(judged.verdict, 'refuse');
});

// The USDC contract, section 8: the runner and the walkthrough refuse unless RIG_PORT_OFFSET is set in the
// environment and is not 0, and an offset that is neither free nor proven.
const runnerPath = resolve(dirname(fileURLToPath(import.meta.url)), '../run.mjs');
const runRunner = (env, ...args) => {
  const shell = { ...process.env };
  for (const name of ['RIG_PORT_OFFSET', 'RIG_WEB_URL', 'RIG_MAIL_URL', 'RIG_HORIZON_URL', 'RIG_CLOCK_FILE', 'RIG_PUBLIC_ORIGIN', 'RIG_MODE']) delete shell[name];
  return spawnSync(process.execPath, [runnerPath, ...args], { env: { ...shell, ...env }, encoding: 'utf8', timeout: 60_000 });
};

test('the runner refuses an unset, empty or zero RIG_PORT_OFFSET before it looks at anything, with and without --claim', () => {
  for (const env of [{}, { RIG_PORT_OFFSET: '' }, { RIG_PORT_OFFSET: '0' }, { RIG_PORT_OFFSET: '00' }]) {
    for (const args of [['--claim'], []]) {
      const out = runRunner(env, ...args);
      assert.equal(out.status, 2, JSON.stringify([env, args, out.stderr]));
      assert.match(out.stderr, /set RIG_PORT_OFFSET/);
      assert.equal(out.stdout, '');
    }
  }
});

test('claimOffset refuses an offset that is not a whole number above zero, without inspecting anything', async () => {
  const { claimOffset } = await import('./offset.mjs');
  for (const offset of [0, -1, 1.5, NaN, '2611', undefined, null, 20001]) {
    const claimed = await claimOffset(offset);
    assert.equal(claimed.verdict, 'refuse', String(offset));
    assert.match(claimed.reasons.join('\n'), /RIG_PORT_OFFSET must be set, and not 0/);
    assert.equal(claimed.facts, null);
  }
});

test('the runner runs the money check as ledger-check.mjs --mode sim --settings rig --json at its own offset, and reads the report as JSON', () => {
  assert.match(code, /'scripts\/rig\/ledger-check\.mjs', '--mode', 'sim', '--settings', 'rig', '--json'/);
  assert.doesNotMatch(code, /'ledger:check'/, 'not through npm run ledger:check, whose mode and settings come from the shell');
  assert.match(code, /RIG_PORT_OFFSET: String\(offset\)/);
  assert.match(code, /readMoneyReport\(/);
});
