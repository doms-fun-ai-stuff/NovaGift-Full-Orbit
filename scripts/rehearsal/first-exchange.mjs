#!/usr/bin/env node
// Runs the complete exchange (tests/rig/rehearsal/first-exchange.spec.ts) on a sim rig this script starts and stops,
// then the beneficiary audit (who was paid) and npm run ledger:check (does the money balance), and prints how long a
// saved thank-you took to reach the sender's bell. The spec asks for an API restart by writing RESTART_REQUEST; this script restarts the
// API process and removes the file. Wipe the copy first, so the totals are this run's own:
//   export RIG_PORT_OFFSET=<offset>; npm run rig:reset -- --yes && node scripts/rehearsal/first-exchange.mjs
// The B variants, the E defect checks and R, W, M1, M3, M4 run side by side (each has its own senders). Then P, then A, and then C, F,
// M2 and D, run alone, each after a minute's pause: they stop every payment on the rig, restart the API, move the clock and count everything.
// Name parts to run only those: first-exchange.mjs C D. A name it does not know is refused before anything starts, and
// a journey counts as passed only when its report says that its tests ran. Sim only.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, portOffset } from '../rig/lib/config.mjs';
import { journeyProblem } from '../rig/lib/journeys.mjs';
import { startRig } from '../rig/lib/launcher.mjs';

const RESTART_REQUEST = resolve(ROOT, 'test-results/rehearsal/restart-api.request');
const READS_MINUTE_MS = 61_000;
// One browser run each. `titles` narrows a part to some of its tests, `alone` runs come after the others, in this order.
// E7 sends five more gifts than the other E checks, so it has a run of its own beside them (E1 also names E10 to E16). The app allows ten new
// gifts a minute, and the spec takes turns for them, whatever runs here.
const RUNS = [
  { label: 'B', parts: ['B'], workers: 5 },
  { label: 'E', parts: ['E'], titles: 'E[1-689]', workers: 1 },
  { label: 'E7', parts: ['E'], titles: 'E7', workers: 1 },
  { label: 'R', parts: ['R', 'W', 'M1', 'M3', 'M4'], workers: 4 },
  // The server allows an address 100 reads of projects a minute, and everyone here shares one. These senders with several
  // tabs would push the runs above over it (the list of projects was then refused in E12), so they come after them.
  { label: 'P', parts: ['P'], workers: 3, alone: true },
  { label: 'A', parts: ['A'], workers: 1, alone: true },
  { parts: ['C', 'F', 'M2', 'D'], workers: 1, alone: true },
];
export const PARTS = [...new Set(RUNS.flatMap(({ parts }) => parts))].sort();

/** The browser runs for the parts that were asked for (none named: all). Throws on a name that is not a part. */
export function planRuns(asked) {
  const unknown = asked.filter((part) => !PARTS.includes(part));
  if (unknown.length) throw new Error(`Unknown part: ${unknown.map((part) => JSON.stringify(part)).join(', ')}. Parts: ${PARTS.join(', ')} (whole parts, in capitals: E runs E1 to E16). Name none to run them all.`);
  return RUNS.flatMap(({ label, parts, titles, workers, alone = false }) => {
    const wanted = parts.filter((part) => !asked.length || asked.includes(part));
    if (!wanted.length) return [];
    const names = titles ? [titles] : wanted;
    return [{ label: label ?? wanted.join(''), name: names.join(', '), grep: `(^|\\s)(${names.join('|')})\\d*\\. `, workers, alone }];
  });
}

/** Results are { name, problem, browser }. The money check alone proves no exchange, so it cannot pass a run by itself. */
export const passed = (results) => results.some(({ browser }) => browser) && results.every(({ problem }) => !problem);

/** Parts that pay no gift out (P sends gifts that nobody collects): run alone they leave the beneficiary audit nothing to read, which it calls a failure. */
const PAYS_NOTHING = new Set(['M2', 'D', 'P']);
export const hasPayouts = (asked) => !asked.length || asked.some((part) => !PAYS_NOTHING.has(part));

/** From "saved" to "shown by the bell of a sender who is online", over the timing records of a run: count, median, slowest. */
export function bellSummary(timings) {
  const all = timings.flatMap((t) => [t.savedToOpenBellMs, t.savedToSecondTabMs]).filter((ms) => typeof ms === 'number').sort((a, b) => a - b);
  if (!all.length) return null;
  const middle = all.length / 2;
  return { samples: all.length, medianMs: Math.round((all[Math.ceil(middle) - 1] + all[Math.floor(middle)]) / 2), slowestMs: all.at(-1), within5s: all.filter((ms) => ms <= 5000).length };
}

function reportStats(path) {
  try {
    return JSON.parse(readFileSync(resolve(ROOT, path), 'utf8')).stats ?? null;
  } catch {
    return null;
  }
}

async function main() {
  let runs;
  try {
    runs = planRuns(process.argv.slice(2));
  } catch (error) {
    console.error(`[first-exchange] ${error.message}`);
    process.exit(2);
  }
  const RUN = Date.now().toString(36);
  const RECORDS = resolve(ROOT, `test-results/rehearsal/first-exchange-${RUN}`);
  const env = { ...process.env, RIG_MODE: 'sim', RIG_PORT_OFFSET: String(portOffset()), FIRST_EXCHANGE_RUN: RUN };
  const run = (command, args, extra = {}) =>
    new Promise((done) => spawn(command, args, { cwd: ROOT, stdio: 'inherit', env: { ...env, ...extra } }).on('exit', (code) => done(code ?? 1)));
  const results = [];
  const journeys = async ({ label, name, grep, workers, alone }) => {
    const report = `test-results/rehearsal-browser-first-exchange-${label}.json`;
    rmSync(resolve(ROOT, report), { force: true }); // an earlier run's report must not speak for this one
    const code = await run(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--config', 'playwright.rehearsal.config.ts', 'tests/rig/rehearsal/first-exchange.spec.ts', `--workers=${workers}`, '-g', grep], {
      FIRST_EXCHANGE_ALONE: alone ? '1' : '',
      REHEARSAL_REPORT: report,
      REHEARSAL_OUTPUT_DIR: `test-results/rehearsal-browser/first-exchange-${label}`,
    });
    results.push({ name, browser: true, problem: code === 0 ? journeyProblem(reportStats(report)) : `exit ${code}` });
  };

  mkdirSync(dirname(RESTART_REQUEST), { recursive: true });
  rmSync(RESTART_REQUEST, { force: true });
  const rig = await startRig({ mode: 'sim', offset: portOffset(), quiet: true, extraEnv: { RIG_NO_RELOAD: '1' } });
  let restarting = false;
  const watcher = setInterval(async () => {
    if (restarting || !existsSync(RESTART_REQUEST)) return;
    restarting = true;
    await rig.restart('api');
    console.log('[first-exchange] API restarted on request');
    rmSync(RESTART_REQUEST, { force: true });
    restarting = false;
  }, 300);

  try {
    await Promise.all(runs.filter(({ alone }) => !alone).map(journeys));
    for (const one of runs.filter(({ alone }) => alone)) {
      // Everyone here shares one address and its 100 reads of projects a minute. What ran before must not have used up
      // the minute of the people in this run: a refused read stops a send until its sender presses "Try again".
      if (results.length) await new Promise((done) => setTimeout(done, READS_MINUTE_MS));
      await journeys(one);
    }
    if (hasPayouts(process.argv.slice(2))) {
      const audit = await run(process.execPath, ['scripts/rehearsal/beneficiary-audit.mjs', '--mode', 'sim', '--settings', 'rig']);
      results.push({ name: 'beneficiary-audit', browser: false, problem: audit === 0 ? null : `exit ${audit}` });
    }
    const code = await run('npm', ['run', 'ledger:check', '--', '--json']);
    results.push({ name: 'ledger:check', browser: false, problem: code === 0 ? null : `exit ${code}` });
  } finally {
    clearInterval(watcher);
    await rig.stop();
  }
  if (existsSync(RECORDS)) {
    const parts = readdirSync(RECORDS).filter((file) => file.endsWith('.json')).sort().map((file) => [file.replace(/\.json$/, ''), JSON.parse(readFileSync(resolve(RECORDS, file), 'utf8'))]);
    const bell = bellSummary(parts.filter(([name]) => name.startsWith('timing-')).map(([, value]) => value));
    if (bell) console.log(`[first-exchange] thank-you saved to bell: ${JSON.stringify(bell)}`);
    writeFileSync(`${RECORDS}.json`, `${JSON.stringify({ run: RUN, build: 'thank-you revision 2, final screens', mode: 'sim', bell, ...Object.fromEntries(parts) }, null, 2)}\n`);
  }
  for (const { name, problem } of results) console.log(`[first-exchange] ${name}: ${problem ? `FAILED (${problem})` : 'passed'}`);
  process.exit(passed(results) ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
