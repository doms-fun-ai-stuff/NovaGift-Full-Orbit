// The browser journeys demo:verify and docker:verify run, one Playwright run
// each, so each has its own report and failure screenshots. Between journeys
// the caller restarts the API: its claim limit (10 claims per 5 minutes per IP)
// lives in process memory, and two journeys from one IP would share it.
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { ROOT } from './config.mjs';

const require = createRequire(import.meta.url);

export const JOURNEYS = Object.freeze([
  { name: 'volunteer-night', spec: 'tests/rig/volunteer-night.spec.ts' },
  { name: 'standard-gifts', spec: 'tests/rig/standard-gifts.spec.ts' },
  { name: 'front-door-gift', spec: 'tests/rig/front-door-gift.spec.ts' },
]);

/**
 * Whether a journey really proved something, from the stats of Playwright's
 * JSON report. Playwright exits 0 when a test was skipped, so the exit code
 * alone would let a journey that never ran count as passed.
 * Returns null when it did, otherwise the reason it did not.
 */
export function journeyProblem(stats) {
  if (!stats) return 'its report is missing';
  if ((stats.unexpected ?? 0) > 0) return `${stats.unexpected} test(s) failed`;
  if ((stats.flaky ?? 0) > 0) return `${stats.flaky} test(s) passed only on a retry`;
  if ((stats.skipped ?? 0) > 0) return `${stats.skipped} test(s) were skipped`;
  if ((stats.expected ?? 0) < 1) return 'no test ran';
  return null;
}

function reportStats(reportPath) {
  try {
    return JSON.parse(readFileSync(resolve(ROOT, reportPath), 'utf8')).stats ?? null;
  } catch {
    return null;
  }
}

/** Runs one journey's spec. Resolves 0 only when its tests ran and passed, none skipped. onStart is given its process. */
export function runJourney(journey, env, { onStart = () => {} } = {}) {
  const report = `test-results/rig-e2e-${journey.name}.json`;
  return new Promise((done) => {
    const child = spawn(process.execPath, [require.resolve('@playwright/test/cli'), 'test', '--config', 'playwright.rig.config.ts', journey.spec], {
      cwd: ROOT,
      stdio: 'inherit',
      env: {
        ...process.env,
        ...env,
        RIG_OUTPUT_DIR: `test-results/rig/${journey.name}`,
        RIG_E2E_REPORT: report,
      },
    });
    onStart(child);
    child.on('exit', (code) => {
      if (code !== 0) return done(code ?? 1);
      const problem = journeyProblem(reportStats(report));
      if (problem) console.error(`[rig] ${journey.name} did not pass: ${problem}`);
      done(problem ? 1 : 0);
    });
  });
}

/**
 * Runs every journey in order and stops at the first failure.
 * beforeNext(journey) runs before each journey after the first.
 */
export async function runJourneys(env, beforeNext = async () => {}) {
  for (const [index, journey] of JOURNEYS.entries()) {
    if (index > 0) await beforeNext(journey);
    const code = await runJourney(journey, env);
    if (code !== 0) return { code, failed: journey.name };
  }
  return { code: 0, failed: null };
}
