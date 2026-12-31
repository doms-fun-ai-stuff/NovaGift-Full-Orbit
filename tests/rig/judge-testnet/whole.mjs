#!/usr/bin/env node
// The judge's journey on Stellar Testnet from beginning to end with one command (npm run test:usdc:judge:testnet:whole):
//   start   this folder's Testnet copy, as npm run demo:testnet starts it
//   look    step 0, which only reads (step0.mjs). After a STOP once more, a minute and a half later, when its count allows it
//   play    the journey, right after the GO (run.mjs)
//   check   every event's money against the ledger (npm run ledger:check:testnet)
//   end     the copy is stopped, in every case. Its database keeps running, and its wallets stay as they are: nothing is wiped
// The first part that does not succeed is the last one but for the end. Nothing that spends is tried twice, and it plays once in
// a folder: its own note refuses a second start. How it ended is its exit code and its last line (EXITS).
//
//   RIG_JUDGE_TESTNET=1 RIG_JUDGE_MOST_DISTRIBUTION_XLM=<n> RIG_CAPTURE_DIR=<a new folder outside the repository>
//     node tests/rig/judge-testnet/whole.mjs
//
// Told to stop (Ctrl+C, INT, TERM, HUP) it starts nothing more. What runs is told too: the journey's own runner then lets nothing
// more leave the browsers and stops the copy itself (halt.mjs). A second signal does not cut that short, also when it goes to
// this command's whole group: what stops the copy runs in a group of its own.
//
// With --simulation the same is rehearsed on the local simulation: the same order, the same stops and the same exits, with the
// commands of RUNS.sim in place of RUNS.testnet. The look is only stood in for there, because the simulation has no market.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RIG_DIR, ROOT, portOffset, rigPorts } from '../../../scripts/rig/lib/config.mjs';
import { startRig } from '../../../scripts/rig/lib/launcher.mjs';
import { portFree } from '../../../scripts/rig/lib/probe.mjs';
import { processTable } from '../../../scripts/rig/lib/processes.mjs';
import { payoutJobs, stopCommand, stopCopy } from './halt.mjs';
import { markStarted, notAllowed } from './ready.mjs';
import { ownDistribution, roundProblem, roundSoFar } from './step0.mjs';

/**
 * How it ended. nothingSent: it ended before the journey began, the copy is stopped, and its database holds no payment job of any
 * state, so nothing was signed and nothing was sent: the copy's worker is up from the start, and would have paid an old one.
 */
export const EXITS = Object.freeze({ passed: 0, failed: 1, refused: 2, nothingSent: 3 });
const PLAYWRIGHT = 'node_modules/@playwright/test/cli.js';

/** The commands of each part, for node, with the settings that each gets beside this command's own. */
export const RUNS = Object.freeze({
  testnet: {
    look: [['tests/rig/judge-testnet/step0.mjs'], { RIG_JUDGE_TESTNET_STEP0: '1' }],
    play: [['tests/rig/judge-testnet/run.mjs'], {}],
    check: [['scripts/rig/ledger-check.mjs', '--mode', 'testnet', '--settings', 'rig', '--json'], {}],
    pauseMs: 90_000,
  },
  sim: {
    look: [['--eval', "console.log('[whole] a stand-in for the look'); process.exit(process.env.RIG_JUDGE_REHEARSE_STOP === '1' ? 1 : 0)"], {}],
    play: [[PLAYWRIGHT, 'test', '--config', 'playwright.rig.config.ts', 'tests/rig/usdc/judge-journey.spec.ts'], { RIG_MODE: 'sim', RIG_OPTC_SPECS: '1', RIG_OUTPUT_DIR: 'test-results/rig/judge-whole', RIG_E2E_REPORT: 'test-results/rig-e2e-judge-whole.json' }],
    check: [['scripts/rig/ledger-check.mjs', '--mode', 'sim', '--settings', 'rig', '--json'], {}],
    pauseMs: 1_000,
  },
});

/** Beside the journey's own notes, in .rig, which git ignores. One for each ledger. */
export const noteOf = (mode) => join(RIG_DIR, `judge-whole-${mode}.json`);

/** What somebody answers within ms, or null: also when asking throws at once, and when no answer comes. */
async function answerOf(ask, ms) {
  let late;
  try {
    return await Promise.race([(async () => ask())(), new Promise((done) => { late = setTimeout(() => done(null), ms); })]);
  } catch {
    return null;
  } finally {
    clearTimeout(late);
  }
}

/**
 * Why a part ended, in words, whatever was thrown. The launcher's own words are for a person here (a failed check, a port in use).
 * Those of a failed JSON.parse quote the file, and a file of the copy can hold keys.
 */
function reasonOf(error) {
  if (error instanceof SyntaxError) return 'a file of the copy in .rig cannot be read';
  return typeof error?.message === 'string' && error.message ? error.message : 'it ended without saying why';
}

/** One part did not succeed, or none may begin any more: only the end follows. */
class Over extends Error {}

/**
 * The parts in their order. Each answers 0 when it succeeded; the look answers 1 for a STOP, and is then asked once more after
 * pause, unless noMoreLooks says why not. told: a promise that is kept when somebody says stop, with the reason. The start is not
 * waited for then, because nothing depends on it yet; the others hear the same word and end by themselves.
 *
 * end answers whether the copy is known to be stopped, and runs in every case; and once more when a start was left behind, after
 * that is over or graceMs have passed. A start that is not over even then can still bring the copy up: that is said, and is a
 * failure. jobs: how many payment jobs the database holds, asked after the end, when nobody works on them any more; no answer in
 * answerMs is none. warned: how many lines of the money check are no failure and still want a person's eye.
 */
export async function wholeRun({
  start, look, play, check, end, jobs = async () => null, warned = async () => null, pause = async () => {}, noMoreLooks = async () => null,
  told = new Promise(() => {}), print = console.log, graceMs = 25_000, answerMs = 10_000, stopWith = 'npm run rig:down',
}) {
  let word = null;
  let left = null;
  const stopped = told.then((why) => {
    word = why;
    throw new Over(`told to stop (${why})`);
  });
  stopped.catch(() => {});
  const begun = [];
  const part = async (name, work, { leave = false } = {}) => {
    if (word) throw new Over(`told to stop (${word}), before "${name}"`);
    print(`[whole] ${name}`);
    begun.push(name);
    const running = work();
    running.catch(() => {});
    let code = null;
    try {
      code = await (leave ? Promise.race([running, stopped]) : running);
    } finally {
      if (leave && word) left = running; // only a start that is not waited for is left behind
    }
    if (word) throw new Over(`told to stop (${word}), during "${name}"`);
    if (code !== 0) throw new Over(`"${name}" did not succeed (exit ${code})`);
  };
  const lookTwice = async () => {
    const first = await look();
    if (first !== 1 || word) return first;
    const against = await noMoreLooks();
    if (against) {
      print(`[whole] the look said STOP, and there is no second one: ${against}`);
      return first;
    }
    print('[whole] the look said STOP: once more after a pause');
    await Promise.race([pause(), stopped.catch(() => {})]);
    return word ? first : look();
  };
  const stop = async () => {
    try {
      return (await end()) === true;
    } catch {
      return false;
    }
  };
  let why = null;
  let succeeded = false; // said here and nowhere else: all four parts have ended well, the money check as the last
  let over = false;
  try {
    await part('start', start, { leave: true });
    await part('look', lookTwice);
    await part('play', play);
    await part('check', check);
    succeeded = true;
  } catch (error) {
    why = reasonOf(error);
  } finally {
    print('[whole] end');
    over = await stop();
  }
  let starting = false;
  if (left) {
    let late;
    starting = await Promise.race([left.then(() => false, () => false), new Promise((done) => { late = setTimeout(() => done(true), graceMs); })]);
    clearTimeout(late);
    over = await stop();
  }
  const clean = over && !starting;
  if (starting) print('[whole] THE START IS STILL NOT OVER: IT CAN STILL BRING THE COPY UP');
  if (!clean) print(`[whole] THE COPY IS NOT KNOWN TO BE STOPPED, AND ITS WORKER MAY STILL PAY. Run now, in this folder: ${stopWith}`);
  const played = begun.includes('play');
  // Only where it decides something: without a journey, and before anybody is told that nothing was sent.
  const held = !played && clean ? await answerOf(jobs, answerMs) : null;
  const code = succeeded && clean ? EXITS.passed : !played && clean && held === 0 ? EXITS.nothingSent : EXITS.failed;
  const reason = [why, !over && 'the copy could not be stopped', starting && 'its start is not over', !played && clean && (held === null ? 'its database did not say whether it holds payment jobs' : held > 0 && `its database holds ${held} payment job(s), and its worker was up`)].filter(Boolean).join('; ');
  const lines = code === EXITS.passed ? await warned().catch(() => null) : null;
  const said = {
    [EXITS.passed]: `the journey passed, no line of the money check failed (${lines === null ? 'its WARN lines could not be counted' : `${lines} WARN`}), and the copy is stopped`,
    [EXITS.failed]: `NOT a success, and something may have been sent: ${reason}`,
    [EXITS.nothingSent]: `ended before the journey, so nothing was signed and nothing was sent: ${reason}`,
  }[code];
  print(`[whole] RESULT ${code}: ${said}`);
  return { code, why, over, starting, begun };
}

/** Why it may not start, or null. A copy that runs already is somebody's: it would be played on, and stopped at the end. note, free: others only in the tests. */
export async function refusal({ args, mode, offset, env, note = noteOf(mode), free = portFree }) {
  // A --simulation with a letter wrong must not play on Testnet.
  const unknown = args.filter((one) => one !== '--simulation');
  if (unknown.length || args.length > 1) return `it knows --simulation and no other argument (${args.join(' ')})`;
  if (env.RIG_PUBLIC_ORIGIN) return 'RIG_PUBLIC_ORIGIN is set, and would open the copy to other machines';
  if (mode === 'testnet') {
    const against = notAllowed({ env });
    if (against) return against;
    if (!env.RIG_JUDGE_MOST_DISTRIBUTION_XLM) return 'RIG_JUDGE_MOST_DISTRIBUTION_XLM has to say the most XLM that the payout account may hold';
  } else if (env.RIG_JUDGE_TESTNET) return 'RIG_JUDGE_TESTNET is set, and --simulation plays on the local simulation only. Unset it';
  if (existsSync(note)) return `${relative(ROOT, note)} says that it was started from this folder before, and it plays once`;
  const busy = [];
  for (const { name, port } of processTable(mode, rigPorts(offset))) if (!(await free(port))) busy.push(name);
  return busy.length ? `something runs at the ports of this copy already (${busy.join(', ')}). It is not touched` : null;
}

/** Whether step 0 may look once more, by its own count: a minute and a half is not waited for a look that it will refuse. */
async function lookedEnough() {
  try {
    return roundProblem(roundSoFar({ distribution: ownDistribution(), now: Date.now() }));
  } catch {
    return 'what the first one asked cannot be counted';
  }
}

/** The lines of the money check that are WARN: a payment on its way, one that belongs to no event. None of them is a failure. */
async function warnLines() {
  const { checks } = JSON.parse(readFileSync(resolve(ROOT, 'test-results/ledger-check.json'), 'utf8'));
  return checks.filter(({ status }) => status === 'WARN').length;
}

export async function main({ args = process.argv.slice(2), env = process.env } = {}) {
  const mode = args.includes('--simulation') ? 'sim' : 'testnet';
  const offset = portOffset();
  let refused = await refusal({ args, mode, offset, env });
  if (!refused) {
    try {
      markStarted(noteOf(mode)); // made with "must not exist": of two that start at the same moment one is refused here
    } catch {
      refused = 'its note could not be made, so it was started a moment ago, or nothing can be written in .rig';
    }
  }
  if (refused) {
    console.error(`[whole] RESULT ${EXITS.refused}: not started: ${refused}. Nothing was started and nothing was sent.`);
    return EXITS.refused;
  }
  let child = null;
  const told = new Promise((done) => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      process.on(signal, () => {
        done(signal);
        // As by Ctrl+C, whatever was sent here: each part knows that one.
        if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGINT');
      });
    }
  });
  const command = ([parts, more]) =>
    new Promise((done) => {
      child = spawn(process.execPath, parts, { cwd: ROOT, stdio: 'inherit', env: { ...env, ...more, RIG_PORT_OFFSET: String(offset) } });
      child.on('error', () => done(1));
      child.on('exit', (code) => done(code ?? 1));
    });
  const run = RUNS[mode];
  const { code } = await wholeRun({
    told,
    start: async () => {
      await startRig({ mode, offset, offerUsdc: true, quiet: true, extraEnv: { RIG_NO_RELOAD: '1' } });
      return 0;
    },
    look: () => command(run.look),
    pause: () => new Promise((done) => setTimeout(done, run.pauseMs)),
    noMoreLooks: mode === 'testnet' ? lookedEnough : undefined,
    play: () => command(run.play),
    check: () => command(run.check),
    end: () => stopCopy(mode, offset),
    jobs: () => payoutJobs(mode),
    warned: warnLines,
    stopWith: stopCommand(mode, offset),
  });
  return code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(await main());
