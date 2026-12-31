#!/usr/bin/env node
// npm run rehearsal:all: every browser journey of the repository, one after the other, on a sim rig of its own.
//   RIG_PORT_OFFSET=3000 npm run rehearsal:all
//   RIG_PORT_OFFSET=3000 npm run rehearsal:all -- --only open-and-track,username-gift
//   RIG_PORT_OFFSET=3000 npm run rehearsal:all -- --from thanks
// It WIPES that copy of the rig again and again, so it refuses offset 0 (the demo copy) and 2000 (rehearsal:offline).
//
// What runs, in which groups and with which switches is in lib/all-journeys-plan.mjs. A spec file that no group names
// ends the command before it starts anything. After each group the money has to balance (npm run ledger:check). A spec
// that failed runs once more, alone, on a wiped copy; "failed, then passed alone" is a result of its own and not a pass.
//
// Between two specs on one rig the API is started again. The limits it keeps for one address are in its memory: 100 Studio
// reads a minute, 10 collected gifts in five minutes, name lookups in an hour. Waiting a minute would free only the first.
//
// The table is printed and kept in .rig/all-journeys-<offset>-<time>.txt. Of a spec that failed, its output and what the
// servers logged meanwhile stay in .rig/all-journeys-<offset>/ until the next start, and Playwright's text of the page in
// test-results/all-journeys/. There are no pictures or traces: claim
// links, ticket codes and planted keys are on those pages, and both Playwright configurations forbid them for that reason.
// Exit code: 0 all passed, 1 not all passed, 2 not started, 130 stopped by hand.
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { MODES, RIG_DIR, ROOT, loopbackUrl, portOffset, rigFiles, rigPorts } from '../rig/lib/config.mjs';
import { startRig } from '../rig/lib/launcher.mjs';
import { portFree } from '../rig/lib/probe.mjs';
import { runClock } from '../rig/clock.mjs';
import { clockEnv } from '../rig/rig-clock.mjs';
import { NoRig, SPEC_ENV, SWITCHES, allGreen, choosePlan, copyProblem, leftInShell, leftOut, neverRan, notReached, offsetProblem, planProblems, runPlan, runProblem, specFile, table, testsOf } from './lib/all-journeys-plan.mjs';

/** A whole run took 160 MB at most (2026-12-24): the copy's database, its logs and mail, the dev server's cache, a browser's profile. The rest is for the logs of failures. */
const DISK_MB = 300;
const SERVER_LOGS = ['api', 'worker', 'sched'];
const LOG_SLICE = 5 * 1024 * 1024;

const say = (text) => console.log('[all-journeys] ' + text);
const refuse = (text) => {
  console.error('[all-journeys] ' + text);
  process.exit(2);
};

// ---------------------------------------------------------------- before anything starts

const specName = (word) => word.replace(/^.*\//, '').replace(/\.spec(\.ts)?$/, '');

function readOptions() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { only: { type: 'string', multiple: true }, from: { type: 'string' } } });
  if (positionals.length && !values.only) throw new Error(`Unknown word: ${positionals.join(' ')}. Options: --only <names of specs>, --from <group>`);
  const only = [...(values.only ?? []), ...positionals].flatMap((words) => words.split(/[\s,]+/)).filter(Boolean).map(specName);
  if (values.only && !only.length) throw new Error('--only needs the name of a spec');
  return { only, from: values.from ?? null };
}

const specFiles = () =>
  ['tests/rig', 'tests/rig/rehearsal'].flatMap((folder) => readdirSync(resolve(ROOT, folder)).filter((name) => name.endsWith('.spec.ts')).map((name) => `${folder}/${name}`));

let offset;
let chosen;
let options;
try {
  offset = portOffset();
  const problem = offsetProblem(offset);
  if (problem) throw new Error(problem);
  if ((process.env.RIG_MODE ?? 'sim') !== 'sim') throw new Error('Simulation only: unset RIG_MODE');
  const problems = planProblems(specFiles());
  if (problems.length) throw new Error(`Nothing was started: ${problems.join('; ')}. The groups are in scripts/rehearsal/lib/all-journeys-plan.mjs.`);
  options = readOptions();
  chosen = choosePlan(options);
  const wrongCopy = copyProblem(chosen.plan, offset);
  if (wrongCopy) throw new Error(`Nothing was started: ${wrongCopy}`);
} catch (error) {
  refuse(error.message);
}

const ports = rigPorts(offset);
const files = rigFiles('sim', offset);
const inUse = MODES.some((mode) => existsSync(rigFiles(mode, offset).run))
  || !(await Promise.all(Object.entries(ports).map(([name, port]) => name === 'db' || portFree(port)))).every(Boolean);
if (inUse) refuse(`Offset ${offset} is in use, and this command would wipe that copy. Stop it first: RIG_PORT_OFFSET=${offset} npm run rig:down`);
const disk = statfsSync(ROOT);
const freeMb = Math.floor((disk.bavail * disk.bsize) / 1024 / 1024);
if (freeMb < DISK_MB) refuse(`This needs up to ${DISK_MB} MB of disk, and ${freeMb} MB are free`);

// A setting left in the shell (a label, a testnet address, "write the README's pictures", a switch of the event line) must not change what a spec does.
for (const name of Object.keys(process.env)) if (leftInShell(name)) delete process.env[name];
const COPY = { RIG_PORT_OFFSET: String(offset), CHECKPOINT_DISABLE: '1' };
Object.assign(process.env, COPY, { RIG_MODE: 'sim' });

const started = new Date();
const KEPT = join(RIG_DIR, `all-journeys-${offset}`);
const TABLE = join(RIG_DIR, `all-journeys-${offset}-${started.toISOString().slice(0, 19).replaceAll(':', '-')}.txt`);
const OUTPUT = 'test-results/all-journeys';
rmSync(KEPT, { recursive: true, force: true });
rmSync(resolve(ROOT, OUTPUT), { recursive: true, force: true });
mkdirSync(KEPT, { recursive: true, mode: 0o700 });

const git = (...args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
const commit = () => git('rev-parse', '--short', 'HEAD') + (git('status', '--porcelain') ? ' with changes that are not committed' : '');
const COMMIT = commit();

// ---------------------------------------------------------------- programs this command starts

let current = null; // the program that runs now
let rigWork = null; // the rig's own start or restart, while it is under way
let stopping = false;
const seconds = (since) => Math.round((Date.now() - since) / 1000);

/** Once the command is being stopped nothing new begins: whoever asks here waits for the end of the process. */
const unlessStopping = () => (stopping ? new Promise(() => {}) : null);

/** One program as a process group of its own, so that a Ctrl-C reaches it through stopCurrent and not twice. Its output goes to a file. */
function program(args, { env = {}, log }) {
  const out = openSync(log, 'a', 0o600);
  const child = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, ...COPY, ...env }, detached: true, stdio: ['ignore', out, out] });
  closeSync(out);
  const ended = new Promise((done) => {
    child.on('exit', (code, signal) => done(code ?? signal));
    child.on('error', (error) => done(error.code));
  });
  return { child, ended };
}

async function run(args, options) {
  await unlessStopping();
  current = program(args, options);
  const code = await current.ended;
  await unlessStopping();
  current = null;
  return code;
}

/** Every process below pid, with its command line. */
function below(pid) {
  const all = spawnSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout.split('\n')
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)).filter(Boolean).map(([, id, parent, command]) => ({ pid: Number(id), parent: Number(parent), command }));
  const found = [];
  for (let next = [pid]; next.length;) {
    const children = all.filter(({ parent }) => next.includes(parent));
    found.push(...children);
    next = children.map((child) => child.pid);
  }
  return found;
}

/** Stops the program that runs now as Ctrl-C would, gives it ten seconds to close its browser, then ends whatever of it is left. */
async function stopCurrent() {
  if (!current) return;
  const { child, ended } = current;
  const family = below(child.pid);
  try {
    process.kill(-child.pid, 'SIGINT');
  } catch {
    // It has just ended.
  }
  await Promise.race([ended, pause(10_000)]);
  for (const { pid, command } of [{ pid: child.pid, command: null }, ...family, ...below(child.pid)]) {
    const now = spawnSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim();
    if (!now || (command !== null && now !== command) || (command === null && child.exitCode !== null)) continue;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Gone meanwhile.
    }
  }
}

// ---------------------------------------------------------------- the rig

let rig = null;
const RIG_LOG = join(KEPT, 'rig.log');
const turns = join(RIG_DIR, `creation-turns-${ports.web}`);

/** Stops whatever runs on this copy, also what a spec or a suite started by itself. */
async function rigDown(...more) {
  if (rig) await rig.stop();
  rig = null;
  return program(['scripts/rig/down.mjs', ...more], { env: COPY, log: RIG_LOG }).ended;
}

/** One start or restart of the rig; stopping the command waits for it, so that nothing starts behind its back. */
async function working(work) {
  await unlessStopping();
  rigWork = work();
  try {
    return await rigWork;
  } finally {
    rigWork = null;
    await unlessStopping();
  }
}

const rigTools = {
  async wipe() {
    await unlessStopping();
    await rigDown();
    if ((await run(['scripts/rig/reset.mjs', '--yes'], { env: COPY, log: RIG_LOG })) !== 0) throw new NoRig(`the copy could not be wiped; see ${relative(ROOT, RIG_LOG)}`);
    // The logs tell of a database that is gone; without this they grow by the hour.
    rmSync(files.logs, { recursive: true, force: true });
    rmSync(turns, { force: true });
  },
  async start(switches) {
    say(`Starting the rig: RIG_PORT_OFFSET=${offset}, ${switches}`);
    Object.assign(process.env, SWITCHES[switches]);
    const start = async () => {
      rig = await startRig({ mode: 'sim', offset, quiet: true, noReload: true });
    };
    try {
      await working(start);
    } catch (error) {
      say(`The rig did not start (${error.message}). Trying once more.`);
      await rigDown();
      await working(start).catch((again) => { throw new NoRig(`the rig did not start, twice: ${again.message}`); });
    }
  },
  /** For the next spec: the API's limits begin at nothing, the clock shows real time, the simulated ledger answers. */
  async freshen(switches) {
    try {
      await working(() => rig.restart('api'));
    } catch (error) {
      say(`The API did not start again (${error.message}). Starting the whole rig.`);
      await rigDown();
      await rigTools.start(switches);
    }
    rmSync(turns, { force: true });
    runClock(['reset'], { ...process.env, ...clockEnv(offset) });
    await fetch(loopbackUrl(ports.sim) + '/__sim/faults', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fault: 'clear' }) }).catch(() => {});
  },
  async stop() {
    await unlessStopping();
    await rigDown();
  },
  spec(name, group, again) {
    const { file, config } = specFile(name);
    const report = `${OUTPUT}/${name}.json`;
    const folder = `${OUTPUT}/${name}${again ? '.again' : ''}`;
    const places = { REHEARSAL_REPORT: report, RIG_E2E_REPORT: report, REHEARSAL_OUTPUT_DIR: folder, RIG_OUTPUT_DIR: folder };
    return measure(name, group, again, {
      args: ['node_modules/@playwright/test/cli.js', 'test', '--config', config, file],
      env: { ...SWITCHES[group.switches], ...SPEC_ENV[name], ...places },
      reports: () => [report],
      folder,
    });
  },
  async suite(group, again) {
    const [name] = group.specs;
    const own = new RegExp(`^rehearsal-browser-${name}(-\\w+)?\\.json$`);
    const reports = () => (existsSync(resolve(ROOT, 'test-results')) ? readdirSync(resolve(ROOT, 'test-results')).filter((file) => own.test(file)).map((file) => 'test-results/' + file) : []);
    const row = await measure(name, group, again, { args: [group.suite], env: SWITCHES[group.switches], reports });
    await rigTools.stop();
    return row;
  },
  money: (group, again) => measure('money check', group, again, { args: ['scripts/rig/ledger-check.mjs', '--mode', 'sim', '--json'], env: SWITCHES[group.switches], reports: null }),
};

// ---------------------------------------------------------------- one run of a spec, a suite or the money check

const sizeOf = (path) => (existsSync(path) ? statSync(path).size : 0);

/** What a log gained since it was `from` bytes long, at most the last five megabytes of it. */
function gained(path, from) {
  const size = sizeOf(path);
  const at = Math.max(from <= size ? from : 0, size - LOG_SLICE);
  if (size <= at) return '';
  const buffer = Buffer.alloc(size - at);
  const file = openSync(path, 'r');
  readSync(file, buffer, 0, buffer.length, at);
  closeSync(file);
  return buffer.toString('utf8');
}

function readReport(path) {
  try {
    return JSON.parse(readFileSync(resolve(ROOT, path), 'utf8'));
  } catch {
    return null;
  }
}

async function measure(name, group, again, { args, env, reports, folder }) {
  const base = join(KEPT, `${group.name}.${name.replace(' ', '-')}${again ? '.again' : ''}`);
  const logs = SERVER_LOGS.map((server) => ({ server, path: join(files.logs, server + '.log') })).map((log) => ({ ...log, from: sizeOf(log.path) }));
  for (const report of reports?.() ?? []) rmSync(resolve(ROOT, report), { force: true }); // an older report must not speak for this run
  const load = Math.round(loadavg()[0]);
  const since = Date.now();
  if (reports) say(`${group.name}: ${name}${again ? ', once more, alone on a wiped copy' : ''} ...`);
  const exitCode = await run(args, { env, log: base + '.log' });
  const row = { group: group.name, spec: name, switches: group.switches, seconds: seconds(since) };
  if (reports) {
    row.tests = reports().flatMap((report) => testsOf(readReport(report)));
    row.problem = runProblem({ tests: row.tests, exitCode });
    // A suite ends with checks of its own (who was paid, does the money balance) and names each one that failed.
    const failedChecks = group.suite ? readFileSync(base + '.log', 'utf8').split('\n').filter((line) => /^\[[\w-]+\] .*: FAILED/.test(line)).map((line) => line.replace(/^\[[\w-]+\] /, '')) : [];
    if (failedChecks.length) row.problem = [row.problem, ...failedChecks].filter(Boolean).join('; ');
  } else {
    row.problem = exitCode === 0 ? null : exitCode === 3 ? 'the ledger did not come to rest, so the money could not be compared' : 'the money does not balance, or the check could not run';
  }
  if (row.problem) {
    const refused = (gained(logs[0].path, logs[0].from).match(/"res":\{"statusCode":429/g) ?? []).length;
    row.facts = `The machine's load was ${load} at the start; the API refused ${refused} ${refused === 1 ? 'request' : 'requests'} as too many.`;
    row.log = relative(ROOT, base + '.log');
    for (const { server, path, from } of logs) writeFileSync(`${base}.${server}.log`, gained(path, from), { mode: 0o600 });
  } else {
    rmSync(base + '.log', { force: true });
    if (folder) rmSync(resolve(ROOT, folder), { recursive: true, force: true }); // some specs save the ticket pictures they scan
  }
  const passed = row.tests?.filter(({ outcome }) => outcome === 'passed' || outcome === 'known defect').length;
  if (reports || row.problem) say(`${group.name}: ${name}: ${row.problem ? 'FAILED: ' + row.problem : 'passed'}${reports ? ` (${row.seconds} s, ${passed} ${passed === 1 ? 'test' : 'tests'} passed)` : ''}`);
  return row;
}

// ---------------------------------------------------------------- the end

const { plan, added } = chosen;
const byHand = leftOut(plan);
const rows = [];

function finish(why) {
  const all = [...rows, ...notReached(plan, rows)];
  const missing = neverRan(rows);
  const now = commit();
  const part = options.only.length ? `only ${options.only.join(', ')}` : options.from ? `from the group ${options.from}` : null;
  const continued = plan.filter(({ continues }) => continues).map(({ name, continues }) => `${name} on the copy of ${continues}`);
  const suites = plan.filter(({ suite }) => suite).map(({ name }) => name);
  const heading = [
    `${part ? `Browser journeys, ${part}` : 'Every browser journey'}, on the simulation`,
    `Commit ${COMMIT}${now === COMMIT ? '' : `; at the end ${now}: the files changed during this run`}. Offset ${offset}. Started ${started.toISOString().slice(0, 16).replace('T', ' ')} UTC, ${Math.round(seconds(started) / 60)} minutes.`,
    `Each group begins on a wiped copy${continued.length ? `, except ${continued.join(' and ')}` : ''}. Before each spec the API starts again and the clock is put back.`,
    ...(suites.length ? [`Run by their own scripts, which end with the money check: ${suites.join(', ')}.`] : []),
    ...byHand.map(({ name, specs, byHand: reason }) => `Left out, it runs by hand: ${name} (${specs.length} specs). ${reason}`),
    ...(why ? [why] : []),
  ];
  const text = table(all, { heading, missing }) + '\n';
  writeFileSync(TABLE, text, { mode: 0o600 });
  console.log('\n' + text);
  say(`This table is in ${relative(ROOT, TABLE)}`);
  return allGreen(all, missing);
}

/** The rig, its database container and every program of this command: all of it stopped, and looked at once more. */
async function closeCopy() {
  if ((await rigDown('--db')) !== 0) say(`Something still listens on this copy's ports; see ${relative(ROOT, RIG_LOG)} and stop it with RIG_PORT_OFFSET=${offset} npm run rig:down -- --db`);
}

async function stopByHand(signal, code) {
  if (stopping) return say('Still stopping; one moment.');
  stopping = true;
  say(`Stopped by hand (${signal}). Closing the browser, the rig and its database container ...`);
  await stopCurrent();
  if (rigWork) await rigWork.catch(() => {});
  await closeCopy();
  finish('Stopped by hand before the end.');
  process.exit(code);
}
process.on('SIGINT', () => void stopByHand('Ctrl-C', 130));
process.on('SIGTERM', () => void stopByHand('SIGTERM', 143));
process.on('SIGHUP', () => void stopByHand('the terminal was closed', 129));
process.stdout.on('error', () => {}); // a closed terminal or pipe must not end the cleaning up

say(`Commit ${COMMIT}. Offset ${offset}: this copy is wiped before each group. It needs up to ${DISK_MB} MB of disk; ${freeMb} MB are free.`);
if (added.length) say(`${added.join(', ')} runs too: a group that was asked for continues the copy it leaves.`);
for (const { name, specs, byHand: reason } of byHand) say(`${name} (${specs.length} specs) is left out, it runs by hand. ${reason}`);
let why = null;
try {
  await runPlan(plan, rigTools, rows);
} catch (error) {
  why = `Ended early: ${error instanceof NoRig ? error.message : error.stack}`;
}
await unlessStopping();
await closeCopy();
process.exit(finish(why) && !why ? 0 : 1);
