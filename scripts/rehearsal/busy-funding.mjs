#!/usr/bin/env node
// Runs the busy-evening funding scenario (tests/rig/rehearsal/busy-funding.spec.ts) on a sim rig this script starts and
// stops, then npm run ledger:check (does the money still balance: nothing paid twice, nothing credited without a payment).
//   export RIG_PORT_OFFSET=<offset>; node scripts/rehearsal/busy-funding.mjs
// It NEVER resets the copy, before or after: the scenario is about a copy that keeps the history of what ran before,
// and it adds its own (some 270 transactions of the shared funding account each run). Do not put a reset in front of it
// either; the clean, reproducible start belongs to the judged journeys (npm run rehearsal:offline resets before them).
// The money check reads at most 5,000 transactions of the funding account: after about eighteen runs on one copy it
// says so and stops, and the copy needs a reset of your own (npm run rig:reset -- --yes).
// It prints each case with its outcome. A case declared with test.fail in the spec is a known defect: it counts as
// passed while it fails, and fails this run the day it passes, so that its declaration gets deleted.
// Offset 0 (the demo rig) is refused. Sim only. It takes no arguments.
import { spawn } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, loopbackUrl, portOffset, rigPorts } from '../rig/lib/config.mjs';
import { journeyProblem } from '../rig/lib/journeys.mjs';
import { startRig } from '../rig/lib/launcher.mjs';

export const SPEC = 'tests/rig/rehearsal/busy-funding.spec.ts';
export const REPORT = 'test-results/rehearsal-browser-busy-funding.json';

/** Why this copy cannot be used, or null: the scenario leaves hundreds of payouts behind and belongs on a copy of its own. */
export function copyProblem(offset, mode = 'sim') {
  if (mode !== 'sim') return 'the busy-evening scenario runs on the simulated ledger only (RIG_MODE=sim)';
  if (offset === 0) return 'RIG_PORT_OFFSET=0 is the demo rig; this scenario leaves hundreds of payouts in its copy and needs one of its own (set RIG_PORT_OFFSET)';
  return null;
}

/**
 * Each test of a Playwright JSON report with what became of it: passed, "failed as declared" (a test.fail whose defect
 * is still there; cause is what its declaration says), "PASSED, though declared to fail" (delete its test.fail),
 * FAILED or skipped.
 */
export function cases(report, found = []) {
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const declared = test.expectedStatus === 'failed';
        const last = (test.results ?? []).at(-1)?.status ?? 'skipped';
        const outcome = last === 'skipped' ? 'skipped' : declared ? (last === 'passed' ? 'PASSED, though declared to fail' : 'failed as declared') : last === 'passed' ? 'passed' : 'FAILED';
        const cause = (test.annotations ?? []).find((note) => note.type === 'fail')?.description ?? null;
        found.push({ title: spec.title, outcome, ...(declared && cause ? { cause } : {}) });
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report?.suites ?? []) walk(suite);
  return found;
}

/** How many cases ended how, for the last line: { passed, 'failed as declared', ... }. */
export const tally = (list) => list.reduce((counts, { outcome }) => ({ ...counts, [outcome]: (counts[outcome] ?? 0) + 1 }), {});

/** Results are { name, problem, browser }. The money check alone proves no funding, so it cannot pass a run by itself. */
export const passed = (results) => results.some(({ browser }) => browser) && results.every(({ problem }) => !problem);

function readReport() {
  try {
    return JSON.parse(readFileSync(resolve(ROOT, REPORT), 'utf8'));
  } catch {
    return null;
  }
}

async function main() {
  const say = (text) => console.log('[busy-funding] ' + text);
  if (process.argv.length > 2) {
    console.error('[busy-funding] This command takes no arguments: RIG_PORT_OFFSET=<offset> node scripts/rehearsal/busy-funding.mjs');
    process.exit(2);
  }
  const offset = portOffset();
  const problem = copyProblem(offset, process.env.RIG_MODE ?? 'sim');
  if (problem) {
    console.error('[busy-funding] ' + problem);
    process.exit(2);
  }
  const env = { ...process.env, RIG_MODE: 'sim', RIG_PORT_OFFSET: String(offset), BUSY_FUNDING_RUN: Date.now().toString(36) };
  const run = (command, args, extra = {}) =>
    new Promise((done) => spawn(command, args, { cwd: ROOT, stdio: 'inherit', env: { ...env, ...extra } }).on('exit', (code) => done(code ?? 1)));
  const results = [];
  const started = Date.now();
  rmSync(resolve(ROOT, REPORT), { force: true }); // an earlier run's report must not speak for this one
  const rig = await startRig({ mode: 'sim', offset, quiet: true, extraEnv: { RIG_NO_RELOAD: '1' } });
  const stopOn = (signal, code) => process.once(signal, () => rig.stop().finally(() => process.exit(code)));
  stopOn('SIGINT', 130);
  stopOn('SIGTERM', 143);
  try {
    const code = await run(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', '--config', 'playwright.rehearsal.config.ts', SPEC], {
      REHEARSAL_REPORT: REPORT,
      REHEARSAL_OUTPUT_DIR: 'test-results/rehearsal-browser/busy-funding',
    });
    results.push({ name: 'the busy evening in the browser', browser: true, problem: code === 0 ? journeyProblem(readReport()?.stats ?? null) : 'exit ' + code });
    // Case S switches the simulated ledger off for one press. The switch is for the whole ledger: it must not outlive the spec.
    await fetch(loopbackUrl(rigPorts(offset).sim) + '/__sim/faults', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fault: 'clear' }) }).catch(() => {});
    const money = await run('npm', ['run', 'ledger:check', '--', '--json']);
    results.push({ name: 'ledger:check', browser: false, problem: money === 0 ? null : 'exit ' + money });
  } finally {
    await rig.stop();
  }
  const list = cases(readReport());
  for (const { title, outcome, cause } of list) say(outcome + ': ' + title + (cause ? '\n               known defect, ' + cause : ''));
  say('cases: ' + (Object.entries(tally(list)).map(([outcome, count]) => count + ' ' + outcome).join(', ') || 'none ran') + ', in ' + Math.round((Date.now() - started) / 1000) + ' s with the rig\'s start and stop');
  for (const { name, problem: failed } of results) say(name + ': ' + (failed ? 'FAILED (' + failed + ')' : 'passed'));
  process.exit(passed(results) ? 0 : 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
