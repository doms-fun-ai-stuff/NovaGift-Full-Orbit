#!/usr/bin/env node
// The USDC funding journeys, each from a wiped sim rig, in one command:
//   RIG_PORT_OFFSET=<offset> node tests/rig/usdc/run.mjs [spec ...]
// For each spec: rig:down for the simulation of this offset only, rig:reset, rig:up in tmux (funding from USDC on
// and the simulated wallet's window on), the spec through the repository's own journey runner
// (scripts/rig/lib/journeys.mjs, as demo:verify does), then the money check, run as
// scripts/rig/ledger-check.mjs --mode sim --settings rig --json at this offset. The money check of a spec passes
// only when the payments it lists as credited to no event are exactly the ones the spec declared
// (support/money-check.mjs, DECLARED_UNMATCHED). After the last spec the rig is stopped and wiped (database,
// captured mail, test clock, and the simulated ledger file, which also holds the market rate a spec set), and its
// database container is stopped.
// Before anything is stopped, wiped or started, and again before every spec, the runner proves that the offset is
// free or is this copy's own (support/offset.mjs); otherwise it refuses, says why, and touches nothing.
// `--claim` only prints that verdict.
// Every spec answers the simulated wallet's window itself, and counts how often a wallet was asked. The rig's own
// settings file switches it (scripts/rig/lib/envfile.mjs writes VITE_DEV_WALLET_PROMPT, and a window's settings
// file wins over the window's environment), so the rig is started with the prompt's own switch,
// RIG_DEV_WALLET_PROMPT=1. The runner then asks the web server whether it is on, and runs no spec without it.
// The one spec that needs funding from USDC switched off (restarts-and-switch-off) starts with it on and restarts
// the rig without it, as an operator would (support/restart.ts).
// The judge's journey (npm run test:usdc:judge) runs on what a judge gets: the copy is started with npm run demo, none of
// the switches above reaches it, and the runner checks that the copy offers what the journey needs. Before it, on the same copy
// and while nothing has changed that copy, the first walk of the README is played word by word (first-walk.spec.ts); the money
// check after them covers both. RIG_CAPTURE_DIR, for the judge's journey alone, names a new folder for its pictures and video
// (tests/rig/support/capture.ts).
// Evidence goes to USDC_EVIDENCE (default test-results/usdc/): what each spec writes there, the money check's
// JSON report after each spec (ledger-check-<spec>.json, kept only when it is that run's own report), plus
// runs.json with each spec's result and timings. Exits 1 if any spec or money check failed, or if the rig is not proven
// stopped and wiped at the end (support/cleanup.mjs). Exits 2 when the offset is refused.
import { refuseOnMac } from '../../../scripts/rig/lib/needs-linux.mjs'; // first: on Windows itself it says so and ends
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runJourney } from '../../../scripts/rig/lib/journeys.mjs';
import { ROOT, portOffset, rigPorts } from '../../../scripts/rig/lib/config.mjs';
import { PAGE, captureFolderProblem, dropUnfinished } from '../support/capture-folder.mjs';
import { dropPageSnapshots } from '../support/page-snapshots.mjs';
import { judgeCleanup } from './support/cleanup.mjs';
import { judgeCopyProblem } from './support/judge-copy.mjs';
import { DECLARED_UNMATCHED, declaredUnmatched, readMoneyReport, unmatchedProblem } from './support/money-check.mjs';
import { claimOffset } from './support/offset.mjs';

// The journeys are the spec files beside this runner (tests/rig/usdc/<name>.spec.ts), in name order: each runs
// from a wiped rig of its own, so the order decides nothing. The README's first walk has none: it belongs to the judge's journey.
const HERE = dirname(fileURLToPath(import.meta.url));
const FIRST_WALK = 'first-walk';
const SPECS = readdirSync(HERE).filter((file) => file.endsWith('.spec.ts')).map((file) => file.slice(0, -'.spec.ts'.length)).filter((name) => name !== FIRST_WALK).sort();
// How long a quote lives, in seconds. A minute leaves room for the server's pace of one look at the ledger in 15
// seconds; a journey that waits a quote out gets a short one, and one that restarts the rig under a quote a long one
// (support/restart.ts, RESTART_QUOTE_SECONDS).
const QUOTE_SECONDS = { interruptions: 40, 'restarts-and-switch-off': 180 };
const quoteSecondsOf = (name) => String(QUOTE_SECONDS[name] ?? 60);
// Guests are offered USDC as well, as on a judged copy, except here (RIG_USDC_PAYOUTS=0): these journeys check that a
// guest's page says nothing of USDC and that every gift is a payment of XLM, and the exporter V1 uses reads no other
// kind of gift. usdc-both-ways runs with both on, and tells the organizer's price request from the guests'.
const XLM_GUESTS = new Set(['v1-fund-from-usdc', 'refunds']);
// The judge's journey: on the copy that npm run demo gives, whose wallet signs without asking.
const JUDGE = 'judge-journey';
refuseOnMac(process.argv.includes(JUDGE) ? 'test:usdc:judge' : 'test:usdc');
// RIG_PORT_OFFSET must be set in the environment and must not be 0, before anything else is looked at.
let offset = 0;
try {
  offset = portOffset();
} catch {
  offset = 0;
}
if (!offset) {
  console.error('[usdc] set RIG_PORT_OFFSET to this run\'s own rig, a whole number from 1 to 20000: these runs wipe their rig, so they never use the demo copy (offset 0). Nothing was stopped, wiped or started.');
  process.exit(2);
}
const args = process.argv.slice(2);
const claimOnly = args.includes('--claim');
const chosen = args.filter((a) => a !== '--claim').length ? args.filter((a) => a !== '--claim') : SPECS;
const unknown = chosen.filter((name) => !SPECS.includes(name));
if (unknown.length) {
  console.error(`[usdc] no such spec: ${unknown.join(', ')} (there are: ${SPECS.join(', ') || 'none yet'})`);
  process.exit(2);
}
if (!claimOnly && chosen.length === 0) {
  // Nothing to run must not look like a run that passed, and must not wipe a rig for nothing.
  console.error('[usdc] there is no journey in tests/rig/usdc yet (a <name>.spec.ts beside this runner). Nothing was stopped, wiped or started.');
  process.exit(2);
}
// The specs themselves refuse a rig that is not the local simulation (support/loopback.mjs); the runner does not
// hand them a stack described from outside either.
for (const name of ['RIG_WEB_URL', 'RIG_MAIL_URL', 'RIG_HORIZON_URL', 'RIG_CLOCK_FILE', 'RIG_PUBLIC_ORIGIN']) {
  if (process.env[name]) {
    console.error(`[usdc] ${name} is set: these runs use the local simulation this runner starts, and nothing else. Unset it.`);
    process.exit(2);
  }
}

if (process.env.RIG_CAPTURE_DIR) {
  const alone = chosen.length === 1 && chosen[0] === JUDGE;
  const problem = alone ? captureFolderProblem(process.env.RIG_CAPTURE_DIR, ROOT) : `is for ${JUDGE} alone: it is the one journey that keeps pictures`;
  if (problem) {
    console.error(`[usdc] RIG_CAPTURE_DIR ${problem}. Nothing was stopped, wiped or started.`);
    process.exit(2);
  }
  process.env.RIG_CAPTURE_DIR = resolve(process.env.RIG_CAPTURE_DIR); // the journey runs in another folder than this command may
}

/** Refuses (exit 2) unless the offset is free or provably this copy's own; says which it is. */
async function claim(when) {
  const { verdict, reasons } = await claimOffset(offset);
  if (verdict === 'refuse') {
    console.error(`[usdc] offset ${offset} is refused ${when}: it is neither free nor provably this copy's own. Nothing was stopped, wiped or started.`);
    for (const reason of reasons) console.error(`[usdc]   ${reason}`);
    return false;
  }
  if (claimOnly || when === 'before the run') console.log(`[usdc] offset ${offset} is ${verdict === 'free' ? 'free' : "this copy's own"}`);
  return true;
}
if (!(await claim('before the run'))) process.exit(2);
if (claimOnly) process.exit(0);
const evidence = resolve(ROOT, process.env.USDC_EVIDENCE ?? 'test-results/usdc');
mkdirSync(evidence, { recursive: true });
const build = process.env.USDC_BUILD ?? (spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim() || 'unknown');

function npm(env, ...args) {
  return spawnSync('npm', ['run', '--silent', ...args], { cwd: ROOT, stdio: 'inherit', env }).status ?? 1;
}

const declaredFile = resolve(evidence, DECLARED_UNMATCHED);
const readDeclared = () => {
  try {
    return readFileSync(declaredFile, 'utf8');
  } catch {
    return '';
  }
};

/**
 * The money check after a spec, on this offset's own simulation and settings whatever the shell says. Its lines
 * go to the terminal; its JSON report is read from the file it writes and kept as ledger-check-<spec>.json only
 * when it is this run's own report (support/money-check.mjs). Returns 'passed' or 'FAILED'.
 */
function moneyCheck(env, name) {
  const report = resolve(ROOT, 'test-results/ledger-check.json');
  const since = Date.now();
  const check = spawnSync(process.execPath, ['scripts/rig/ledger-check.mjs', '--mode', 'sim', '--settings', 'rig', '--json'], { cwd: ROOT, stdio: 'inherit', env: { ...env, RIG_MODE: 'sim', RIG_PORT_OFFSET: String(offset) } });
  let text = '';
  try {
    text = readFileSync(report, 'utf8');
  } catch {
    text = '';
  }
  const judged = readMoneyReport(text, { since, exitCode: check.status ?? 1 });
  if (judged.report) writeFileSync(resolve(evidence, `ledger-check-${name}.json`), `${JSON.stringify(judged.report, null, 2)}\n`);
  if (judged.problem) console.error(`[usdc] ${name}: ${judged.problem}`);
  if (judged.outcome !== 'passed') return judged.outcome;
  const undeclared = unmatchedProblem(judged.report, declaredUnmatched(readDeclared()));
  if (undeclared) console.error(`[usdc] ${name}: ${undeclared}`);
  return undeclared ? 'FAILED' : 'passed';
}

/**
 * What the web server of this rig copy says of the simulated wallet's window ("true", "false", "not set", "no answer"): it
 * reads the window's own module as Vite serves it, which carries the setting the page will see.
 */
async function promptSetting() {
  const module = `http://127.0.0.1:${rigPorts(offset).web}/src/lib/wallet/devWalletPrompt.ts`;
  let seen = 'no answer';
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; ) {
    const text = await fetch(module).then((r) => (r.ok ? r.text() : ''), () => '');
    const setting = /"VITE_DEV_WALLET_PROMPT":\s*"([a-z]*)"/.exec(text)?.[1];
    seen = text ? (setting ?? 'not set') : 'no answer';
    if (text) break;
    await new Promise((done) => setTimeout(done, 500));
  }
  return seen;
}

/** True when the window is on. No other spec is run without it: the wallet would sign by itself, and "the wallet was asked once" would be counted as never. */
async function promptIsOn() {
  const seen = await promptSetting();
  if (seen === 'true') return true;
  console.error(`[usdc] the simulated wallet prompt is ${seen === 'no answer' ? 'unknown (the web server gave no answer)' : 'off'}, and every spec needs it on`);
  return false;
}

/**
 * Every test of a Playwright JSON report: its title, how it ended, and how long it took. A test marked as an
 * expected failure (test.fail, on the line before the assertion that states a known defect) is listed as "known"
 * while that defect is there, and as "FIXED?" when it passes, which Playwright counts as a failure of the spec.
 */
function testsOf(report) {
  const out = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const last = test.results?.at(-1);
        const ended = last?.status ?? 'not run';
        const outcome = test.expectedStatus === 'failed' ? (ended === 'failed' ? 'known' : ended === 'passed' ? 'FIXED?' : ended) : ended;
        out.push({ test: spec.title, outcome, ms: last?.duration ?? null });
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  return out;
}

// The page snapshots Playwright writes beside a failed test (page-snapshots.mjs) are removed as soon as the spec has run. A run
// that was interrupted during a spec never reached that line, so what one left behind is removed before the first spec, for
// every spec of this runner, and again when this runner is told to stop. Then the films of the judge's journey that nobody has
// looked through to their end are removed as well, by the recorder's own name for them, in the folder of this run alone.
const dropEverySnapshot = () => [FIRST_WALK, ...SPECS].reduce((sum, name) => sum + dropPageSnapshots(resolve(ROOT, `test-results/rig/usdc-${name}`)), 0);
const leftOver = dropEverySnapshot();
const dropFilms = () => (process.env.RIG_CAPTURE_DIR ? dropUnfinished(process.env.RIG_CAPTURE_DIR) : 0);
if (leftOver) console.log(`[usdc] removed ${leftOver} page snapshot(s) an earlier, interrupted run had left`);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => {
    const [dropped, films] = [dropEverySnapshot(), dropFilms()];
    console.error(`[usdc] stopped by ${signal}: removed ${dropped} page snapshot(s) and ${films} unfinished film(s). The rig at offset ${offset} was left as it is; the next run, or npm run rig:down, stops it.`);
    process.exit(130);
  });
}

/** Starts the copy that npm run demo gives, and says what the journey would miss in it, or null. */
async function startAsAJudge(env) {
  if (npm(env, 'demo', '--', '--tmux', '--no-reload') !== 0) return 'the rig did not start';
  const { web, sim } = rigPorts(offset);
  const problem = await judgeCopyProblem({ web: `http://127.0.0.1:${web}`, horizon: `http://127.0.0.1:${sim}`, prompt: await promptSetting() });
  if (problem) console.error(`[usdc] ${JUDGE}: ${problem}`);
  return problem;
}

const results = [];
const runBegan = Date.now();
for (const name of chosen) {
  // Read when the rig starts. Nothing of the caller's own switches reaches a journey: not the walkthrough, not a tolerance.
  const env = { ...process.env, RIG_STUDIO_USDC_FUNDING: '1', RIG_DEV_WALLET_PROMPT: '1', STUDIO_USDC_QUOTE_SECONDS: quoteSecondsOf(name) };
  delete env.RIG_STUDIO_USDC_DEMO;
  delete env.STUDIO_USDC_TOLERANCE_BPS;
  delete env.RIG_USDC_PAYOUTS;
  if (XLM_GUESTS.has(name)) env.RIG_USDC_PAYOUTS = '0';
  if (name === JUDGE) for (const one of ['RIG_STUDIO_USDC_FUNDING', 'RIG_DEV_WALLET_PROMPT', 'STUDIO_USDC_QUOTE_SECONDS']) delete env[one]; // what the start command gives, and nothing else
  const entry = { spec: name, quoteSeconds: name === JUDGE ? null : Number(quoteSecondsOf(name)), guestsOfferedUsdc: !XLM_GUESTS.has(name), outcome: 'the rig did not start', ledgerCheck: null, rigStartMs: null, specMs: null, tests: [] };
  results.push(entry);
  rmSync(declaredFile, { force: true }); // what an earlier spec declared was on a ledger that is wiped now

  const starting = Date.now();
  // Again before each spec: whatever is on the offset now must still be this copy's (the previous spec's rig).
  if (!(await claim(`before ${name}`))) {
    entry.outcome = 'the offset was refused';
    break;
  }
  npm(env, 'rig:down', '--', '--mode', 'sim');
  if (npm(env, 'rig:reset', '--', '--yes') !== 0) continue;
  if (name === JUDGE) {
    const problem = await startAsAJudge(env);
    if (problem) {
      entry.outcome = problem;
      continue;
    }
  } else {
    if (npm(env, 'rig:up', '--', '--mode', 'sim', '--tmux') !== 0) continue;
    if (!(await promptIsOn())) {
      entry.outcome = 'the rig started without the wallet prompt';
      continue;
    }
  }
  entry.rigStartMs = Date.now() - starting;

  const began = Date.now();
  // The walk comes first: the judge's journey changes what the copy gives a new wallet. When it fails, the journey is played all the same.
  const played = name === JUDGE ? [FIRST_WALK, name] : [name];
  let code = 0;
  for (const one of played) {
    code = (await runJourney(
      { name: `usdc-${one}`, spec: `tests/rig/usdc/${one}.spec.ts` },
      { RIG_MODE: 'sim', RIG_PORT_OFFSET: String(offset), RIG_OPTC_SPECS: '1', USDC_EVIDENCE: evidence, USDC_BUILD: build },
    )) || code;
  }
  entry.specMs = Date.now() - began;
  entry.outcome = code === 0 ? 'passed' : 'FAILED';
  const dropped = played.reduce((sum, one) => sum + dropPageSnapshots(resolve(ROOT, `test-results/rig/usdc-${one}`)), 0);
  if (dropped) console.log(`[usdc] ${name}: removed ${dropped} page snapshot(s) Playwright wrote for failed tests (they hold the page's text)`);
  const films = dropFilms();
  if (films) console.log(`[usdc] ${name}: removed ${films} unfinished film(s): the journey's own process ended before it closed its browsers`);
  entry.tests = played.flatMap((one) => {
    try {
      return testsOf(JSON.parse(readFileSync(resolve(ROOT, `test-results/rig-e2e-usdc-${one}.json`), 'utf8')));
    } catch {
      return [];
    }
  });
  entry.ledgerCheck = moneyCheck(env, name);
}
// After the last spec: stop this offset's simulation, wipe what the specs left (the simulated ledger file keeps
// the market rate a spec set, and the database its events), then stop the database container. Only when the
// offset is still provably this copy's.
const left = { claimed: await claim('after the last spec'), down: null, reset: null, downWithDatabase: null };
if (left.claimed) {
  left.down = npm(process.env, 'rig:down', '--', '--mode', 'sim');
  left.reset = npm(process.env, 'rig:reset', '--', '--yes');
  left.downWithDatabase = npm(process.env, 'rig:down', '--', '--mode', 'sim', '--db');
}
const cleanup = judgeCleanup(left);
console.log(`[usdc] rig at offset ${offset} after the last spec: ${cleanup.words}`);

writeFileSync(resolve(evidence, 'runs.json'), `${JSON.stringify({ build, finishedAt: new Date().toISOString(), rigAfter: cleanup.rigAfter, rigCleanup: cleanup.record, specs: results }, null, 2)}\n`);
for (const r of results) {
  console.log(`[usdc] ${r.spec}: ${r.outcome}${r.specMs === null ? '' : ` in ${Math.round(r.specMs / 1000)} s`}, money check ${r.ledgerCheck ?? 'not run'}`);
  for (const t of r.tests) console.log(`[usdc]   ${t.outcome.padEnd(8)} ${t.ms === null ? '' : `${(t.ms / 1000).toFixed(1)} s`.padStart(8)}  ${t.test}`);
}
if (process.env.RIG_CAPTURE_DIR) console.log(`[usdc] pictures, video and outcome.json: ${join(process.env.RIG_CAPTURE_DIR, PAGE)}`);
console.log(`[usdc] ${results.length} journeys in ${Math.round((Date.now() - runBegan) / 60_000)} min, rig starts included`);
// Every spec and every money check decides the exit code; no spec is exempt. A rig not proven stopped and wiped fails the run too.
const ok = results.length === chosen.length && results.every((r) => r.ledgerCheck === 'passed' && r.outcome === 'passed') && cleanup.rigAfter === 'wiped' && cleanup.ok;
process.exit(ok ? 0 : 1);