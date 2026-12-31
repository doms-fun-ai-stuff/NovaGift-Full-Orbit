#!/usr/bin/env node
// npm run rehearsal:offline [-- --quick] [-- --only <step>[,<step>]]
//   Every check that needs no network, on the simulated ledger: static checks,
//   unit suites, the three judged journeys (on this copy wiped first, so they do
//   not depend on what ran before), the persona journeys (host, guests
//   A, B and C in separate browsers, real QR images), the transaction runner's
//   round trip and audit, the real-process reliability checks (races, crashes
//   after a payment, restarts, jobs), and last the busy-evening funding scenario
//   on the copy as those checks left it, never reset (busy-funding.mjs). --quick
//   leaves out the reliability checks (about 18 minutes of the total).
// npm run rehearsal:testnet -- --confirm-testnet [--date YYYY-MM-DD] [--only <step>[,<step>]] [--account NAME=G...]
//   The live run on Stellar Testnet with this folder's disposable wallets: a
//   balance snapshot, the wallet round trip, the persona journey, a gift to a
//   wallet with the other new features, the three judged journeys, one audit of
//   every transaction against Horizon, and the dated archive under
//   docs/evidence/archive/<date>/. Steps: snapshot, roundtrip, personas,
//   opentrack, newfeatures, journeys, audit, archive. Refuses to do anything
//   without --confirm-testnet, and with RIG_VERIFIED_NAMES=1 in the shell:
//   usernames stay off on Testnet. Gifts to a wallet are on for the newfeatures
//   step alone. It prints what the chosen steps pay in and refuses more than
//   40 XLM in one command, so the whole list has to be split with --only on one
//   --date (lib/live-steps.mjs holds the amounts). After the first failure, or a
//   step that paid in more than planned, nothing more is sent; the audit and the
//   archive, which only read, still run. Only when the ledger itself refused or did
//   not answer are they left out too, and the last lines say how to start them later
//   by hand. It never writes to docs/evidence/*.json.
//   One live command at a time in one folder: it holds .rig/live-command.lock from
//   before its first step to its end, and a second one touches nothing.
//   A part that pays is started once, ever, in one folder: .rig/live-session.json
//   (lib/live-session.mjs) holds a mark for it before it can send anything, and no
//   option overrides that. A failed session is examined by reading only; a new one
//   needs a new folder. A shell, a folder or a port that could redirect the run
//   ends it before it starts (lib/live-checks.mjs). After each part its own logs
//   are searched for a refusal by the ledger, the first of which ends the run, and
//   the money check, which first waits up to a minute for open payouts, has to pass
//   without a warning. Before the judged journeys the public ledger is asked once for
//   the route that Volunteer Night's USDC gift needs. Ctrl-C stops what it started
//   and marks the running part as interrupted.
//   The payout worker's own rule is the application's behaviour and stays: after an
//   answer it never got, it may submit the identical signed bytes again, which
//   cannot pay twice.
//
// It always runs on its own copy of the rig (RIG_PORT_OFFSET, default 2000, never
// 0), so it cannot touch the database or the inbox of npm run demo. It stops
// everything it starts and exits non-zero if any step failed.
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

if (!process.env.RIG_PORT_OFFSET) process.env.RIG_PORT_OFFSET = '2000';
const { ROOT, TESTNET_PASSPHRASE, loopbackUrl, parseMode, portOffset, rigFiles } = await import('../rig/lib/config.mjs');
const { journeyProblem } = await import('../rig/lib/journeys.mjs');
const { startRig } = await import('../rig/lib/launcher.mjs');
const { testnetGate } = await import('../rig/lib/gate.mjs');
const { ensureContainer, waitForPostgres } = await import('../rig/lib/docker.mjs');
const { rigNames, rigPorts } = await import('../rig/lib/config.mjs');
const { loadRigEnv } = await import('../rig/lib/envfile.mjs');
const { formatXlm } = await import('../rig/lib/horizon.mjs');
const { WALLET_ROLES } = await import('../rig/lib/wallets-file.mjs');
const { EXTRA_TESTNET_ROLES, loadTestnetWalletSet } = await import('./lib/wallet-set.mjs');
const { PAYS_IN, chosenSteps, limitProblem, paidInProblem, paidInStroops, planLines, runUntilFailure, sends, switchesOff, usernamesProblem, withWalletGifts } = await import('./lib/live-steps.mjs');
const { closingLines, folderProblem, ledgerSilence, logMarks, logProblem, logsSince, moneyProblem, payoutsLeftOpen, portsProblem, readRig, refusalsInLogs, rigProblem, shellProblem, snapshotProblem, usdcRoute } = await import('./lib/live-checks.mjs');
const { SESSION_PATH, finishParts, holdFolder, openSession, readSession, recordRotation, startParts, startProblem, stopSession, usedUp } = await import('./lib/live-session.mjs');

const require = createRequire(import.meta.url);
const { values } = parseArgs({
  options: {
    mode: { type: 'string', default: 'sim' },
    quick: { type: 'boolean', default: false },
    only: { type: 'string' },
    date: { type: 'string' },
    account: { type: 'string', multiple: true },
    'confirm-testnet': { type: 'boolean', default: false },
  },
});
const mode = parseMode(values.mode);
const offset = portOffset();
const say = (text) => console.log('[rehearsal] ' + text);
if (offset === 0) {
  say('RIG_PORT_OFFSET=0 is the demo rig; the rehearsal needs its own copy (leave the variable unset for 2000).');
  process.exit(2);
}
if (mode === 'testnet' && !values['confirm-testnet']) {
  say('This sends real transactions on Stellar Testnet. Add --confirm-testnet to run it: npm run rehearsal:testnet -- --confirm-testnet');
  process.exit(1);
}
if (mode === 'testnet') {
  const refuseStart = (problem) => {
    if (!problem) return;
    say(problem);
    process.exit(1);
  };
  refuseStart(usernamesProblem(process.env) ?? shellProblem(process.env) ?? folderProblem());
  try {
    // Before the look at the ports: the rig of a command that runs here is no reason to advise anybody to stop it.
    process.on('exit', holdFolder());
  } catch (error) {
    refuseStart(error.message);
  }
  refuseStart(await portsProblem(offset));
}

const NODE = process.execPath;
const PLAYWRIGHT = require.resolve('@playwright/test/cli');
const OUT = resolve(ROOT, 'test-results', 'rehearsal');
mkdirSync(OUT, { recursive: true });
const results = [];
const knownDefects = [];

/** Testnet: the signal that ended the run, or null. Nothing is started after it but the stop of this copy. */
let interrupted = null;
/** Testnet: why the public ledger is asked nothing more by this command (it refused, or did not answer), or null. */
let ledgerSilent = null;
const children = new Set();
const EXIT_CODE = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
/** On Testnet every command leads a process group of its own, so that the whole tree under it (npm, Playwright, the browsers) can be told to stop. */
const signalGroup = (child, signal) => {
  try {
    if (child.pid) process.kill(-child.pid, signal);
    else child.kill?.(signal);
  } catch {
    // it has ended already
  }
};

/** The first signal marks what is running and stops the children in turn; the main flow then ends by itself. The second one leaves at once. */
function onSignal(signal) {
  if (interrupted) {
    for (const child of children) signalGroup(child, 'SIGKILL');
    process.exit(EXIT_CODE[signal]);
  }
  interrupted = signal;
  say(`${signal}: stopping what this command started; nothing more is sent`);
  try {
    // First of all: the payment check reads this mark, and lets nothing through any more.
    const running = Object.entries(readSession()?.parts ?? {}).filter(([, { result }]) => result === 'running').map(([name]) => name);
    if (running.length) finishParts(SESSION_PATH, running, 'interrupted');
  } catch (error) {
    say(error.message);
  }
  for (const child of children) {
    signalGroup(child, 'SIGINT');
    const later = [setTimeout(() => signalGroup(child, 'SIGTERM'), 20_000), setTimeout(() => signalGroup(child, 'SIGKILL'), 30_000)];
    child.on('exit', () => later.forEach(clearTimeout));
  }
}
if (mode === 'testnet') for (const signal of Object.keys(EXIT_CODE)) process.on(signal, () => onSignal(signal));

/**
 * Runs one command, streaming its output; with capture, also returns what it printed, and with hear what it printed as
 * errors too. always: also after an interruption.
 */
function exec(command, args, { env = {}, capture = false, hear = false, always = false } = {}) {
  if (interrupted && !always) return Promise.resolve({ code: 1, output: '' });
  return new Promise((done) => {
    const child = spawn(command, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: capture || hear ? ['ignore', 'pipe', hear ? 'pipe' : 'inherit'] : 'inherit', ...(mode === 'testnet' ? { detached: true } : {}) });
    children.add(child);
    child.on('exit', () => children.delete(child));
    let output = '';
    const listen = (from, to) => from.on('data', (chunk) => {
      output += chunk;
      to.write(chunk);
    });
    if (capture || hear) listen(child.stdout, process.stdout);
    if (hear) listen(child.stderr, process.stderr);
    child.on('error', (error) => done({ code: 1, output: String(error.message) }));
    child.on('exit', (code) => {
      const end = () => done({ code: code ?? 1, output });
      if (!hear) return end();
      // Its last words can still be in the pipe; a process it left behind, which keeps the pipe open, is not waited for.
      const late = setTimeout(end, 2000);
      child.on('close', () => {
        clearTimeout(late);
        end();
      });
    });
  });
}

/** The ledger refused or did not answer: nothing more is asked there. A part that is under way ends the session with it. */
function ledgerEnded(reason) {
  ledgerSilent ??= reason;
  if (Object.values(readSession()?.parts ?? {}).some(({ result }) => result === 'running')) stopSession(SESSION_PATH, reason, { ledger: true });
}
/** Testnet: a command that asks the ledger. When it fails because of the ledger, that is noted. */
async function asking(command, args) {
  const result = await exec(command, args, { hear: true });
  const silence = result.code === 0 ? null : ledgerSilence(result.output);
  if (silence) ledgerEnded(silence);
  return result;
}
/** The same for the doctor's gate, which runs in this process and prints what it found before it throws. */
async function askingHere(work) {
  const print = console.log;
  let heard = '';
  console.log = (...words) => {
    heard += words.join(' ') + '\n';
    print(...words);
  };
  try {
    return await work();
  } catch (error) {
    const silence = ledgerSilence(heard + error.message);
    if (silence) ledgerEnded(silence);
    throw error;
  } finally {
    console.log = print;
  }
}
/** Why the session was stopped, or null. A test that met a refusal by the ledger wrote that down there. */
function stoppedBecause() {
  const session = readSession();
  if (session?.ledgerSilent) ledgerSilent ??= session.ledgerSilent;
  return session?.stopped?.reason ?? null;
}
const npm = (script, ...args) => exec('npm', ['run', '--silent', script, ...(args.length ? ['--', ...args] : [])]);
const nodeRun = (args, options) => exec(NODE, args, options);

/** Records a step's outcome; a step that throws counts as failed. */
async function step(name, work) {
  if (interrupted) {
    results.push({ name, status: 'not run', seconds: 0, problem: `the run was interrupted (${interrupted})` });
    return false;
  }
  const started = Date.now();
  say('== ' + name);
  let problem = null;
  try {
    problem = (await work()) ?? null;
  } catch (error) {
    problem = error.message;
  }
  const seconds = Math.round((Date.now() - started) / 1000);
  results.push({ name, status: problem ? 'FAILED' : 'passed', seconds, problem });
  say(`-- ${name}: ${problem ? 'FAILED (' + problem + ')' : 'passed'} in ${seconds} s`);
  return !problem;
}
const exitProblem = ({ code }) => (code === 0 ? null : 'exit ' + code);
/** Testnet: the first failure ends everything that sends. Offline every step runs, whatever failed before it. */
const stopRule = mode === 'testnet'
  ? {
      failed: () => Boolean(interrupted) || results.some(({ status }) => status === 'FAILED'),
      skip: (name) => {
        const why = interrupted ? 'the run was interrupted' : ledgerSilent ? 'the ledger refused or did not answer' : 'an earlier step failed';
        results.push({ name, status: 'not run', seconds: 0, problem: why + (ledgerSilent && !interrupted ? ', and it is asked nothing more' : ', and nothing more is sent after that') });
        say(`-- ${name}: not run, because ${why}`);
      },
    }
  : { failed: () => false, skip: () => {} };
const testFiles = (dir) => readdirSync(resolve(ROOT, dir)).filter((file) => file.endsWith('.test.mjs')).map((file) => join(dir, file));

// ---------------------------------------------------------------- browser personas

// Specs that write a run-evidence file, by group: a group's file is audited on the simulator as soon as its
// last spec finishes, before other specs use the same wallets.
const EVIDENCE_GROUP = { 'persona-journey': 'persona', 'design-status': 'persona', 'open-and-track': 'open-and-track' };
const evidenceOffline = (name) => (EVIDENCE_GROUP[name] ? `test-results/rehearsal/${EVIDENCE_GROUP[name]}-sim.json` : null);
const PERSONA_SPECS = [...Object.keys(EVIDENCE_GROUP), 'camera-scan', 'controls', 'delivery', 'release-spot', 'standard-sample', 'status-in-flight', 'studio-devices', 'studio-frozen-reader', 'studio-windows', 'venue-claim-limit'];
// On Testnet only the specs that move real money and say so (PAYS_IN in lib/live-steps.mjs): the others are simulator-only.

function readReport(path) {
  try {
    return JSON.parse(readFileSync(resolve(ROOT, path), 'utf8'));
  } catch {
    return null;
  }
}
/** Titles of tests declared as expected failures: product defects kept visible until they are fixed. */
function expectedFailures(report, found = []) {
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      if ((spec.tests ?? []).some((test) => test.expectedStatus === 'failed')) found.push(spec.title);
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report?.suites ?? []) walk(suite);
  return found;
}

async function runSpec(name, evidence) {
  const report = `test-results/rehearsal-browser-${name}.json`;
  rmSync(resolve(ROOT, report), { force: true });
  const { code } = await nodeRun([PLAYWRIGHT, 'test', '--config', 'playwright.rehearsal.config.ts', `tests/rig/rehearsal/${name}.spec.ts`], {
    env: { RIG_MODE: mode, REHEARSAL_REPORT: report, REHEARSAL_OUTPUT_DIR: `test-results/rehearsal-browser/${name}`, ...(evidence ? { REHEARSAL_EVIDENCE: evidence } : {}) },
  });
  const parsed = readReport(report);
  knownDefects.push(...expectedFailures(parsed).map((title) => `${name}: ${title}`));
  if (code !== 0) return 'exit ' + code;
  return journeyProblem(parsed?.stats ?? null);
}

/** One rig for the persona specs; the API is restarted before each file because its request limits live in memory. */
async function withRig(work) {
  const rig = await startRig({ mode, offset, quiet: true, extraEnv: { RIG_NO_RELOAD: '1' } });
  try {
    return await work(rig);
  } finally {
    await rig.stop();
  }
}

/**
 * evidenceOf(name): the run-evidence file that spec writes, or null (public data only). part(name, title, work) runs one
 * spec as a step of its own; on Testnet it also checks what the spec paid in, and after a failure no further spec starts.
 * ready(): a step between the start of the rig and the first spec (Testnet: the settings the servers really have).
 */
async function personas(specs, evidenceOf, part = (_name, title, work) => step(title, work), ready = async () => {}) {
  let rigFailure = null;
  try {
    await withRig(async (rig) => {
      await ready();
      await runUntilFailure(specs, async (name) => {
        const index = specs.indexOf(name);
        if (index > 0) await rig.restart('api');
        const group = EVIDENCE_GROUP[name];
        const evidence = evidenceOf(name);
        await part(name, 'personas: ' + name, () => runSpec(name, evidence));
        const lastOfGroup = group && !specs.slice(index + 1).some((later) => EVIDENCE_GROUP[later] === group);
        if (mode === 'sim' && lastOfGroup) {
          await step(`personas: audit of the ${group} transactions, and tampered copies must fail`, async () => exitProblem(await nodeRun(['scripts/rehearsal/audit.mjs', '--evidence', evidence, '--control'])));
        }
      }, stopRule);
      if (mode === 'sim') {
        const evidence = 'test-results/rehearsal/round-trip-sim.json';
        rmSync(resolve(ROOT, evidence), { force: true });
        const sent = await step('runner: round trip (1 XLM A to B and back)', async () => exitProblem(await nodeRun(['scripts/rehearsal/round-trip.mjs', '--mode', 'sim', '--evidence', evidence])));
        if (sent) await step('runner: audit, and tampered copies must fail', async () => exitProblem(await nodeRun(['scripts/rehearsal/audit.mjs', '--evidence', evidence, '--control'])));
      }
      // On Testnet every part has had a stricter one of its own by now.
      if (mode === 'sim') await step('money-balance check after the personas', async () => exitProblem(await nodeRun(['scripts/rig/ledger-check.mjs', '--mode', mode])));
    });
  } catch (error) {
    rigFailure = error.message;
  }
  if (rigFailure) await step('personas: rig', async () => rigFailure);
}

// ---------------------------------------------------------------- real-process reliability

async function reliability() {
  await step('reliability: reset this copy', async () => exitProblem(await npm('rig:reset', '--yes')));
  const up = await step('reliability: start the rig in tmux', async () => exitProblem(await npm('rig:up', '--tmux')));
  if (up) {
    await step('reliability: races, crash after payment, restarts, jobs', async () => {
      const { code, output } = await nodeRun(['--test', '--test-reporter=tap', '--test-concurrency=1', ...testFiles('tests/reliability')], { capture: true }); // tap: read below
      // A known defect is a passing test named DEFECT that asserts today's wrong behaviour, so it fails once that changes.
      for (const line of output.split('\n')) {
        const named = line.match(/^\s*ok \d+ - (.*DEFECT.*)$/);
        if (named) knownDefects.push('reliability: ' + named[1].trim());
      }
      if (/^\s*(not )?ok .*# TODO/im.test(output)) return 'a todo test hides its result; assert the outcome instead';
      // A skipped test hides its result the same way (test.skip, { skip }, t.skip(), a name filter): the run fails on it.
      const skipped = output.split('\n').filter((line) => /^\s*(not )?ok \d+ - .*# SKIP\b/i.test(line)).map((line) => line.replace(/^\s*(not )?ok \d+ - /, '').replace(/\s*# SKIP\b.*$/i, '').trim());
      const skippedCount = Number(/^# skipped (\d+)/m.exec(output)?.[1] ?? 0);
      if (skipped.length || skippedCount) return `${Math.max(skipped.length, skippedCount)} reliability test(s) skipped (${skipped.join('; ') || 'see the output above'}): a skipped test hides its result; run it or delete it`;
      return code === 0 ? null : 'exit ' + code;
    });
    await step('money-balance check after reliability', async () => exitProblem(await nodeRun(['scripts/rig/ledger-check.mjs', '--mode', 'sim'])));
  }
  await step('reliability: stop the rig', async () => exitProblem(await npm('rig:down')));
}

// ---------------------------------------------------------------- the busy evening

/**
 * Funding on a busy shared account (busy-funding.mjs). No reset here, on purpose: the scenario is about a copy that still
 * holds what ran before, as this one does after the reliability stage. Its declared defects join the list of known ones.
 */
async function busy() {
  const report = 'test-results/rehearsal-browser-busy-funding.json';
  rmSync(resolve(ROOT, report), { force: true });
  await step('busy funding account, this copy not reset: a new project, an earlier deposit, repeated projects', async () => {
    const { code } = await nodeRun(['scripts/rehearsal/busy-funding.mjs']);
    knownDefects.push(...expectedFailures(readReport(report)).map((title) => `busy-funding: ${title}`));
    return code === 0 ? null : 'exit ' + code;
  });
}

// ---------------------------------------------------------------- the two commands

const OFFLINE = {
  typecheck: () => step('typecheck (web)', async () => exitProblem(await npm('typecheck'))),
  'typecheck-server': () => step('typecheck (server)', async () => exitProblem(await exec('npx', ['--no-install', 'tsc', '--noEmit', '-p', 'server/tsconfig.json']))),
  lint: () => step('lint', async () => exitProblem(await npm('lint'))),
  'unit-web': () => step('unit tests (web)', async () => exitProblem(await npm('test'))),
  'unit-server': () => step('unit tests (server)', async () => exitProblem(await npm('test:server'))),
  'db-suites': () => step('server suites on a real database (ticket handout versus invite race)', async () => exitProblem(await nodeRun(['scripts/rehearsal/db-suites.mjs']))),
  'unit-qa': () => step('QA harness unit tests', async () => exitProblem(await npm('qa:studio:unit'))),
  'qa-sim': () => step('QA harness on the simulated ledger', async () => exitProblem(await npm('qa:studio'))),
  'unit-rig': () => step('rig unit tests', async () => exitProblem(await npm('test:rig'))),
  'unit-runner': () => step('transaction runner unit tests', async () => exitProblem(await nodeRun(['--test', ...testFiles('scripts/rehearsal'), ...testFiles('scripts/rehearsal/lib')]))),
  journeys: async () => {
    // demo:verify uses the copy as it finds it, and a copy that has just rehearsed holds hundreds of recent payouts in the shared
    // funding account: the look for an earlier payment then cannot read back far enough, the first press of Fund with wallet does
    // not open the wallet (by design), and Volunteer Night stays on "Partially funded". So the judged journeys start on a wiped copy.
    const clean = await step('journeys: reset this copy', async () => exitProblem(await npm('rig:reset', '--yes')));
    await step('the three judged journeys (demo:verify)', async () => (clean ? exitProblem(await npm('demo:verify')) : 'not run: this copy could not be reset'));
  },
  personas: async () => {
    await step('personas: reset this copy', async () => exitProblem(await npm('rig:reset', '--yes')));
    for (const file of new Set(Object.keys(EVIDENCE_GROUP).map(evidenceOffline))) rmSync(resolve(ROOT, file), { force: true });
    await personas(PERSONA_SPECS, evidenceOffline);
  },
  reliability,
  busy,
};

async function offline() {
  const wanted = values.only ? values.only.split(',').map((name) => name.trim()) : Object.keys(OFFLINE).filter((name) => !(values.quick && name === 'reliability'));
  const unknown = wanted.filter((name) => !OFFLINE[name]);
  if (unknown.length) {
    say(`Unknown step: ${unknown.join(', ')}. Steps: ${Object.keys(OFFLINE).join(', ')}`);
    process.exit(2);
  }
  for (const name of wanted) await OFFLINE[name]();
  if (values.quick && !values.only) results.push({ name: 'reliability (races, crash after payment, restarts, jobs)', status: 'not run', seconds: 0, problem: '--quick' });
}

/** Testnet. What a run must not do is decided in lib/live-steps.mjs; here are the commands each step starts. */
async function testnet() {
  const date = values.date ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('--date must be YYYY-MM-DD');
  const steps = chosenSteps(values.only);
  say(`Steps: ${steps.join(', ')}. What they pay in, from the code of their specs:`);
  for (const line of planLines(steps)) say(line);
  const refused = limitProblem(steps);
  if (refused) {
    say(refused);
    process.exit(1);
  }
  if (process.env.RIG_BOUND_GIFTS) say('RIG_BOUND_GIFTS from this shell is not used: gifts to a wallet are on for the newfeatures step alone');
  switchesOff(process.env);
  const runs = `docs/evidence/archive/${date}/runs`;
  const inRuns = (name) => `${runs}/${name}`;
  const has = (path) => existsSync(resolve(ROOT, path));
  const wallets = [rigFiles('testnet', offset).wallets, resolve(ROOT, '.rig', 'rehearsal', 'wallets.testnet.json')];
  const missing = wallets.filter((path) => !existsSync(path));
  if (missing.length) {
    say('The disposable Testnet wallets are not all there. Create and fund them first, one command at a time:');
    say('  npm run wallets -- create && npm run wallets -- fund');
    say('  node scripts/rehearsal/wallets.mjs create --confirm-testnet && node scripts/rehearsal/wallets.mjs fund --confirm-testnet');
    process.exit(1);
  }
  /** This folder's public keys by role, read again each time: guest B gets a fresh one before the judged journeys. */
  const accountsNow = () => loadTestnetWalletSet({ networkPassphrase: TESTNET_PASSPHRASE }).publicRoles();
  const snapshotFile = resolve(ROOT, inRuns('snapshot.json'));
  /** The snapshot was taken before that, so it holds the key guest B had then. */
  const snapshotLacks = () => {
    const from = readSession()?.guestBRotated?.from;
    return snapshotProblem(snapshotFile, { ...accountsNow(), ...(from ? { guestB: from } : {}) });
  };
  const paying = steps.filter(sends);
  if (paying.length) {
    const parts = paying.flatMap((name) => PAYS_IN[name]);
    const recorded = [...new Set(parts.map(({ file }) => file))].filter((file) => has(inRuns(file)));
    const lacks = has(inRuns('snapshot.json')) || !steps.includes('snapshot') ? snapshotLacks() : null;
    const problem = startProblem(readSession(), { date, offset, accounts: accountsNow(), parts: parts.map(({ part }) => part) })
      ?? (recorded.length ? `Refused: ${recorded.join(', ')} of an earlier run is there for this date, and a second run would replace it or add to it. Nothing was sent` : null)
      ?? (lacks ? `Refused: ${lacks}. Add the snapshot step (--only snapshot,${paying.join(',')}). Nothing was sent` : null);
    if (problem) {
      say(problem);
      process.exit(1);
    }
    say('Each part that pays is started once in this folder. After a failure or an interruption, examine what is there by reading only; a new session needs a new folder');
  }
  mkdirSync(resolve(ROOT, runs), { recursive: true });

  const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout?.trim() || null;
  /** Opens this folder's session, or finds it as it has to be; throws when nothing may be started in it. */
  const session = (parts) => {
    const lacks = snapshotLacks();
    if (lacks) throw new Error(lacks);
    const accounts = accountsNow();
    const faucet = [...Object.entries(WALLET_ROLES), ...Object.entries(EXTRA_TESTNET_ROLES)].filter(([, { fund }]) => fund).map(([role]) => accounts[role]);
    const { commit: first } = openSession(SESSION_PATH, { date, commit, offset, accounts, faucet, parts: parts.map(({ part }) => part) });
    if (first !== commit) say(`This session began at commit ${first}; this command runs ${commit}`);
  };
  /** Marks the parts as started, on the disk, before anything of theirs can be sent. */
  const begin = (parts) => {
    session(parts);
    startParts(SESSION_PATH, parts);
  };

  const logs = rigFiles('testnet', offset).logs;
  /** The first refusal by the ledger ends the session, whichever process met it. */
  const checkLogs = (what, marks) =>
    step(`${what}: no refusal by the ledger in the rig's logs`, async () => {
      const found = refusalsInLogs(logsSince(logs, marks));
      if (found.ownLimit) say(`the application's own limits answered HTTP 429 ${found.ownLimit} time(s); the tests wait for those`);
      const problem = logProblem(found);
      if (problem) ledgerEnded(problem);
      return problem;
    });
  const MONEY_REPORT = 'test-results/ledger-check.json';
  /** A report written since then; an older one speaks for another moment. */
  const reportSince = (file, since) => (existsSync(resolve(ROOT, file)) && statSync(resolve(ROOT, file)).mtimeMs >= since ? readReport(file) : null);
  /** Payouts that are just being confirmed get up to a minute; the database alone is asked. Whatever is left open then, the check decides. */
  const settlePayouts = async () => {
    try {
      const open = await payoutsLeftOpen(loadRigEnv('testnet').DATABASE_URL, { ended: () => Boolean(interrupted) });
      if (open) say(`${open} payout(s) still open in the database of this copy after a minute; the money check decides`);
    } catch {
      say('the open payouts could not be read from the database of this copy; the money check decides');
    }
  };
  /** The money check with its report read: a warning, or a payout still under way, counts as a failure too. */
  const checkMoney = (title) => {
    if (ledgerSilent) {
      stopRule.skip(title);
      return false;
    }
    return step(title, async () => {
      await settlePayouts();
      const began = Date.now();
      rmSync(resolve(ROOT, MONEY_REPORT), { force: true });
      const { code } = await asking(NODE, ['scripts/rig/ledger-check.mjs', '--mode', 'testnet', '--settings', 'rig', '--rate', '2', '--json']);
      return moneyProblem(code, reportSince(MONEY_REPORT, began));
    });
  };
  /** After a part that used a rig: its logs, then the money. A refusal in the logs means no more requests, so then the money is not checked. */
  const checkAfter = async (what, marks) => (await checkLogs(what, marks)) && (await checkMoney(`${what}: money-balance check, warnings included`));

  /** What one part paid in, read from its evidence file. More than its line in PAYS_IN stops the run, and so does a part that passed and left none. */
  const checkPaidIn = (part, before) =>
    step(`${part.part}: what it paid in`, async () => {
      const after = readReport(inRuns(part.file));
      if (after) say(`${part.part} paid in ${formatXlm(paidInStroops(after, part.file) - paidInStroops(before, part.file))} of the ${part.xlm} XLM planned`);
      return paidInProblem(part, before, after);
    });
  const payingPart = async (part, title, work, { rig = true } = {}) => {
    const before = readReport(inRuns(part.file));
    const marks = logMarks(logs);
    let started = false;
    let ok = await step(title, async () => {
      begin([part]);
      started = true;
      const problem = await work();
      return [problem, stoppedBecause()].filter(Boolean).join('; ') || null;
    });
    if (!started) return;
    if (ok || has(inRuns(part.file))) ok = (await checkPaidIn(part, before)) && ok;
    if (rig) ok = (await checkAfter(part.part, marks)) && ok;
    finishParts(SESSION_PATH, [part.part], ok ? 'passed' : 'failed');
  };
  /** The specs of one step on one rig, behind the same gate as demo:verify:testnet: the online doctor must pass before anything is sent. */
  const specsOf = async (name, gate, options) => {
    const ready = await step(gate, async () => {
      await askingHere(() => testnetGate(offset, options));
    });
    if (!ready) return;
    const parts = PAYS_IN[name];
    const partOf = (spec) => parts.find(({ part }) => part === spec);
    const boundGifts = process.env.RIG_BOUND_GIFTS === '1';
    const ports = rigPorts(offset);
    await personas(
      parts.map(({ part }) => part),
      (spec) => inRuns(partOf(spec).file),
      (spec, title, work) => payingPart(partOf(spec), title, work),
      () => step(`${name}: the running rig has the settings of this step`, async () => rigProblem(await readRig({ web: loopbackUrl(ports.web), mail: loopbackUrl(ports.mail) }), { boundGifts })),
    );
  };

  const work = {
    snapshot: async () => {
      // One snapshot per session: every later balance is explained from it, so it is never retaken.
      if (has(inRuns('snapshot.json'))) return say(`Keeping the existing snapshot ${inRuns('snapshot.json')}`);
      const accounts = (values.account ?? []).flatMap((entry) => ['--account', entry]);
      await step('snapshot of every run-owned account', async () => exitProblem(await asking(NODE, ['scripts/rehearsal/snapshot.mjs', '--mode', 'testnet', '--confirm-testnet', '--out', inRuns('snapshot.json'), ...accounts])));
    },
    roundtrip: async () => {
      const [part] = PAYS_IN.roundtrip;
      // No rig, no database: its own evidence and both balances are its proof.
      await payingPart(part, 'runner: round trip on Testnet (1 XLM A to B and back)', async () => exitProblem(await asking(NODE, ['scripts/rehearsal/round-trip.mjs', '--mode', 'testnet', '--confirm-testnet', '--evidence', inRuns(part.file)])), { rig: false });
    },
    // Guest B must have no account yet: a payout of the persona journey creates it.
    personas: () => specsOf('personas', 'Testnet gate before the persona journey (online doctor, fresh guest B)', { requireFreshGuestB: true }),
    // Emailed gifts to brand-new wallets, the Open page, timeout and take-back: needs only the host, never a fresh guest B.
    opentrack: () => specsOf('opentrack', 'Testnet gate before the open-and-track run (online doctor)'),
    // A gift to a wallet, an event guest's thank-you, the receipt email. Guest B only tries to open a gift that is not theirs: with or without an account.
    newfeatures: () => withWalletGifts(process.env, () => specsOf('newfeatures', 'Testnet gate before the new features (online doctor)')),
    journeys: async () => {
      const title = 'the three judged journeys on Testnet (demo:verify:testnet)';
      const parts = PAYS_IN.journeys;
      // First of all, while nothing is marked and no key is changed.
      const route = await step('the public ledger has the route that the USDC gift needs', async () => {
        const { problem, silent } = await usdcRoute();
        if (silent) ledgerEnded(problem);
        return problem && `${problem}. The judged journeys are not started: nothing is marked and nothing was sent`;
      });
      if (!route) return;
      const rotated = await step('give guest B a fresh key for the judged journeys', async () => {
        session(parts);
        const problem = exitProblem(await asking('npm', ['run', '--silent', 'wallets', '--', 'rotate-guest-b']));
        if (!problem) recordRotation(SESSION_PATH, accountsNow());
        return problem;
      });
      if (!rotated) return;
      const began = Date.now();
      const marks = logMarks(logs);
      let started = false;
      // One child runs all three, so all three are marked before it starts.
      const passed = await step(title, async () => {
        begin(parts);
        started = true;
        const problem = exitProblem(await asking('npm', ['run', '--silent', 'demo:verify:testnet']));
        return [problem, stoppedBecause()].filter(Boolean).join('; ') || null;
      });
      if (!started) return;
      const fine = new Map(parts.map(({ part }) => [part, passed]));
      // Copies for the audit and the archive; docs/evidence/*.json (what the README cites) is left alone. Only files this run
      // wrote, never one left by an earlier day. A journey that passed before another one failed is copied too: it was paid.
      for (const part of PAYS_IN.journeys) {
        const from = resolve(ROOT, 'test-results', part.file);
        if (existsSync(from) && statSync(from).mtimeMs >= began) copyFileSync(from, resolve(ROOT, inRuns(part.file)));
        if (passed || has(inRuns(part.file))) fine.set(part.part, (await checkPaidIn(part, null)) && passed);
      }
      // The command checked the money itself and ends with 0 also when that check warned. Its report is read before ours replaces it.
      const own = reportSince(MONEY_REPORT, began);
      const ownFine = passed || own ? await step('judged journeys: the money check of the command itself, warnings included', async () => moneyProblem(0, own)) : false;
      const books = (await checkAfter('judged journeys', marks)) && ownFine;
      for (const { part } of parts) finishParts(SESSION_PATH, [part], fine.get(part) && books ? 'passed' : 'failed');
    },
    audit: async () => {
      const evidence = readdirSync(resolve(ROOT, runs)).filter((name) => name.endsWith('.json') && name !== 'snapshot.json' && !name.startsWith('audit-report') && !name.endsWith('.supplement.json')).sort();
      await step(`audit of every transaction against Horizon (${evidence.length} evidence files), and tampered copies must fail`, async () => {
        if (!has(inRuns('snapshot.json'))) return 'no snapshot for this date';
        if (!evidence.length) return 'no evidence files for this date';
        // Set-up found on the ledger and the accounts the snapshot lacks are written beside the evidence, once: a supplement is never overwritten.
        const supplements = [['--setup-supplement', 'setup.supplement.json'], ['--snapshot-supplement', 'snapshot.supplement.json']].flatMap(([flag, name]) => (has(inRuns(name)) ? [] : [flag, inRuns(name)]));
        return exitProblem(await asking(NODE, ['scripts/rehearsal/audit.mjs', '--confirm-testnet', '--snapshot', inRuns('snapshot.json'), ...evidence.flatMap((name) => ['--evidence', inRuns(name)]), '--control', '--report-dir', runs, ...supplements]));
      });
      const MONEY_CHECK = 'money-balance check against the database, warnings included';
      if (ledgerSilent) return stopRule.skip(MONEY_CHECK);
      const database = await step('database of this copy for the money-balance check', async () => {
        // An earlier command may have stopped its container.
        const names = rigNames('testnet', offset);
        ensureContainer(names, rigPorts(offset).db);
        await waitForPostgres(names.container);
      });
      if (database) await checkMoney(MONEY_CHECK);
    },
    archive: async () => {
      await step('archive this date with its Horizon records', async () => exitProblem(await asking(NODE, ['scripts/rehearsal/archive-evidence.mjs', '--date', date, '--source', `runs=${runs}`])));
    },
  };
  // After a failure nothing that sends is started any more. The audit and the archive only read, and still run; without a snapshot they have nothing to read against.
  // After a refusal by the ledger they do not run either: they ask it too.
  readLater = `${offset === 2000 ? '' : `RIG_PORT_OFFSET=${offset} `}npm run rehearsal:testnet -- --confirm-testnet --date ${date} --only audit,archive`;
  await runUntilFailure(steps, (name) => work[name](), { ...stopRule, sending: (name) => Boolean(ledgerSilent) || sends(name) || (steps.includes('snapshot') && !has(inRuns('snapshot.json'))) });
}

/** How the audit, the money check and the archive of this date are started by hand. */
let readLater = '';
let crashed = null;
try {
  if (mode === 'testnet') await testnet();
  else await offline();
} catch (error) {
  crashed = error.message;
  say(error.message);
}
// The copy's database container is this command's too: stop it (its volume is kept for the next run).
await exec('npm', ['run', '--silent', 'rig:down', '--', '--db'], { always: true });

const failed = results.filter((result) => result.status === 'FAILED');
const report = { mode, offset, finishedAt: new Date().toISOString(), results, knownDefects: [...new Set(knownDefects)], crashed };
writeFileSync(join(OUT, `${mode === 'testnet' ? 'testnet' : 'offline'}-report.json`), JSON.stringify(report, null, 2) + '\n');
console.log('');
for (const result of results) console.log(`  ${result.status.padEnd(8)} ${String(result.seconds).padStart(5)} s  ${result.name}${result.problem && result.status !== 'passed' ? '  (' + result.problem + ')' : ''}`);
if (report.knownDefects.length) {
  console.log('\n  Known product defects kept as expected failures (they fail the run the day they are fixed, so the marker gets removed):');
  for (const defect of report.knownDefects) console.log('    - ' + defect);
}
if (interrupted) crashed ??= `interrupted by ${interrupted}`;
const ok = !crashed && failed.length === 0 && results.length > 0;
say(ok
  ? `rehearsal (${mode}) passed: ${results.filter((result) => result.status === 'passed').length} steps, ${report.knownDefects.length} known defect(s) listed above. Report: test-results/rehearsal/${mode === 'testnet' ? 'testnet' : 'offline'}-report.json`
  : `rehearsal (${mode}) FAILED: ${crashed ?? failed.map((result) => result.name).join('; ')}`);
if (ledgerSilent && !interrupted) for (const line of closingLines({ reason: ledgerSilent, usedUp: usedUp(readSession()), later: readLater })) say(line);
process.exit(interrupted ? EXIT_CODE[interrupted] : ok ? 0 : 1);
