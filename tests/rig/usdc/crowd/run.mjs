#!/usr/bin/env node
// The crowd runs: one event, many guests, funded with plain XLM or from USDC, all guests at once or one every eight
// seconds. Each run from a wiped rig at this copy's own offset, on the same build, with the same switches and with the
// build's own limits:
//   RIG_PORT_OFFSET=<offset> npm run test:usdc:crowd -- --guests <n> [run ...]
//   run: xlm-together, xlm-paced, usdc-together, usdc-paced (default: all four, in this order)
//   CROWD_EVIDENCE=<private folder> puts the records elsewhere than in test-results/usdc-crowd, which git ignores
// They are no part of npm run test:usdc: the paced runs of 200 guests take about 27 minutes each and need a quiet machine.
// Every run has a folder of its own, <guests>-<run>-<start>, which a later run never touches: a run that failed is
// kept, and nothing here repeats one. README.md beside this file says what the records are. Exits 1 when a run or its
// money check failed or the rig is not proven stopped and wiped at the end (support/cleanup.mjs), 2 when nothing was started.
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, portOffset, rigFiles } from '../../../../scripts/rig/lib/config.mjs';
import { parseEnvFile } from '../../../../scripts/rig/lib/envfile.mjs';
import { runJourney } from '../../../../scripts/rig/lib/journeys.mjs';
import { judgeCleanup } from '../support/cleanup.mjs';
import { readMoneyReport, unmatchedProblem } from '../support/money-check.mjs';
import { claimOffset } from '../support/offset.mjs';
import { toCsv, writeFigures } from './figures.mjs';
import { GENERAL_LIMIT_POLICY, limitsInForce } from './limits.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNS = ['xlm-together', 'xlm-paced', 'usdc-together', 'usdc-paced'];
const EVERY_SECONDS = 8;
const MOST_TIME_WAIT = 6_000;
const MOST_LOAD = 30;
const LEAST_DISK_GB = 10;
process.umask(0o077);

const stop = (why) => {
  console.error('[crowd] ' + why + ' Nothing was stopped, wiped or started.');
  process.exit(2);
};
const args = process.argv.slice(2);
const at = args.indexOf('--guests');
const guests = at < 0 ? 0 : Number(args.splice(at, 2)[1]);
const chosen = args.length ? args : RUNS;
let offset = 0;
try {
  offset = portOffset();
} catch {
  offset = 0;
}
if (!offset) stop('Set RIG_PORT_OFFSET to this copy\'s own rig (1 to 20000): these runs wipe their rig.');
if (!Number.isInteger(guests) || guests < 1 || guests > 200) stop('Say how many guests come: --guests 1 to 200.');
if (chosen.some((name) => !RUNS.includes(name))) stop('The runs are: ' + RUNS.join(', ') + '.');
for (const name of ['RIG_WEB_URL', 'RIG_MAIL_URL', 'RIG_HORIZON_URL', 'RIG_CLOCK_FILE', 'RIG_PUBLIC_ORIGIN']) if (process.env[name]) stop(name + ' is set: these runs use the simulation they start themselves.');
const evidence = resolve(process.env.CROWD_EVIDENCE || resolve(ROOT, 'test-results/usdc-crowd'));
if ((evidence + '/').startsWith(ROOT + '/') && !evidence.startsWith(resolve(ROOT, 'test-results/'))) stop('CROWD_EVIDENCE is inside the checkout: the records are private.');

const claim = async () => {
  const { verdict, reasons } = await claimOffset(offset);
  for (const reason of verdict === 'refuse' ? reasons : []) console.error('[crowd] offset ' + offset + ' is refused: ' + reason);
  return verdict !== 'refuse';
};
if (!(await claim())) process.exit(2);

const git = (...words) => spawnSync('git', words, { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
const limits = limitsInForce();
const commit = git('rev-parse', 'HEAD');
const uncommitted = git('status', '--porcelain').split('\n').filter(Boolean);
mkdirSync(evidence, { recursive: true, mode: 0o700 });
chmodSync(evidence, 0o700);
copyFileSync(join(HERE, 'README.md'), join(evidence, 'README.md'));
chmodSync(join(evidence, 'README.md'), 0o600);

// ---------------------------------------------------------------- the machine

const proc = (file, pattern) => Number(pattern.exec(readFileSync(file, 'utf8'))?.[1] ?? NaN);
const timeWait = () => proc('/proc/net/sockstat', /^TCP:.* tw (\d+)/m);
const machineNow = () => ({ at: new Date().toISOString(), load_1_minute: loadavg()[0].toFixed(2), load_5_minutes: loadavg()[1].toFixed(2), time_wait: timeWait(), memory_free_gb: (proc('/proc/meminfo', /^MemAvailable:\s+(\d+)/m) / 1024 / 1024).toFixed(1) });
/** The other simulated rigs on this machine, by their offset, and the programs that use the most processor time now. */
function alsoRunning() {
  const sessions = (spawnSync('tmux', ['ls', '-F', '#{session_name}'], { encoding: 'utf8' }).stdout ?? '').split('\n');
  const rigs = sessions.map((name) => /^ng-orbit-(?:sim|testnet)(?:-(\d+))?$/.exec(name)).filter((found) => found && Number(found[1] ?? 0) !== offset).map((found) => Number(found[1] ?? 0));
  const top = spawnSync('ps', ['-eo', 'pcpu=,comm=', '--sort=-pcpu'], { encoding: 'utf8' }).stdout.split('\n').slice(0, 12).map((line) => line.trim());
  return { rigsAtOffsets: rigs.sort((a, b) => a - b), busiestPrograms: top };
}
/**
 * Waits up to half an hour for a quieter machine. Too many connections in TIME_WAIT or too little disk stop the runs
 * (the reason is returned); a high load does not, and is in the record.
 */
async function notQuiet() {
  const from = Date.now();
  while (timeWait() > MOST_TIME_WAIT || loadavg()[0] > MOST_LOAD) {
    if (Date.now() - from > 30 * 60_000) break;
    if (Date.now() - from < 5_000) console.log('[crowd] waiting for a quieter machine: ' + timeWait() + ' connections in TIME_WAIT, load ' + loadavg()[0].toFixed(1));
    await new Promise((done) => setTimeout(done, 5_000));
  }
  const disk = statfsSync(evidence);
  if ((disk.bavail * disk.bsize) / 1024 ** 3 < LEAST_DISK_GB) return 'less than ' + LEAST_DISK_GB + ' GB of disk are free';
  return timeWait() > MOST_TIME_WAIT ? timeWait() + ' connections are in TIME_WAIT' : null;
}

// ---------------------------------------------------------------- one run

const npm = (env, ...words) => spawnSync('npm', ['run', '--silent', ...words], { cwd: ROOT, stdio: 'inherit', env }).status ?? 1;

/** The repository's money check of the whole copy; its own report goes into the run's folder. */
function moneyCheck(folder) {
  const file = resolve(ROOT, 'test-results/ledger-check.json');
  const since = Date.now();
  const check = spawnSync(process.execPath, ['scripts/rig/ledger-check.mjs', '--mode', 'sim', '--settings', 'rig', '--json'], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, RIG_MODE: 'sim' } });
  const judged = readMoneyReport(existsSync(file) ? readFileSync(file, 'utf8') : '', { since, exitCode: check.status ?? 1 });
  if (judged.report) writeFileSync(join(folder, 'money-check.json'), JSON.stringify(judged.report, null, 2) + '\n');
  const problem = judged.problem ?? (judged.outcome === 'passed' ? unmatchedProblem(judged.report, []) : 'the books do not agree');
  if (problem) console.error('[crowd] money check: ' + problem);
  return problem ? 'FAILED: ' + problem : 'passed';
}

/** What Playwright writes about a failed page holds the page's text: removed at once. */
function dropPageTexts(name) {
  const folder = resolve(ROOT, 'test-results/rig', name);
  for (const file of existsSync(folder) ? readdirSync(folder, { recursive: true }) : []) if (String(file).endsWith('error-context.md')) rmSync(join(folder, String(file)), { force: true });
}

async function oneRun(name) {
  const startedAt = new Date().toISOString();
  const folder = join(evidence, String(guests).padStart(3, '0') + '-' + name + '-' + startedAt.slice(0, 19).replace(/[-:]/g, '') + 'Z');
  mkdirSync(folder, { mode: 0o700 });
  // The same switches for all four. Guests are offered USDC as on every copy, and none of these wallets can hold it.
  const env = { ...process.env, RIG_STUDIO_USDC_FUNDING: '1', RIG_DEV_WALLET_PROMPT: '1', STUDIO_USDC_QUOTE_SECONDS: '60' };
  for (const unset of ['RIG_STUDIO_USDC_DEMO', 'STUDIO_USDC_TOLERANCE_BPS', 'RIG_USDC_PAYOUTS', 'RIG_SIM_IDLE_CLOSES', 'SIM_SUBMISSION_DELAY_MS']) delete env[unset];
  const run = {
    run: name, guests, everySeconds: name.endsWith('paced') ? EVERY_SECONDS : null, commit, uncommitted, productTrees: Object.fromEntries(['src', 'server', 'prisma', 'scripts/rig'].map((part) => [part, git('rev-parse', 'HEAD:' + part)])),
    offset, startedAt, command: 'RIG_PORT_OFFSET=' + offset + (process.env.CROWD_EVIDENCE ? ' CROWD_EVIDENCE=<private folder>' : '') + ' npm run test:usdc:crowd -- --guests ' + guests + ' ' + name,
    generalLimitPolicy: GENERAL_LIMIT_POLICY, limits, cores: cpus().length, clock: 'the machine\'s own, never moved', otherRigs: { atStart: alsoRunning() }, finished: false,
  };
  const save = () => writeFileSync(join(folder, 'run.json'), JSON.stringify(run, null, 2) + '\n');
  const result = { run: name, folder, outcome: 'the rig did not start', moneyCheck: 'not run' };
  const samples = [machineNow()];
  const sampling = setInterval(() => samples.push(machineNow()), 5_000);
  const saveMachine = () => writeFileSync(join(folder, 'machine.csv'), toCsv(Object.keys(samples[0]), samples));
  try {
    npm(env, 'rig:down', '--', '--mode', 'sim');
    if (npm(env, 'rig:reset', '--', '--yes') !== 0 || npm(env, 'rig:up', '--', '--mode', 'sim', '--tmux') !== 0) return result;
    const settings = parseEnvFile(rigFiles('sim', offset).env);
    run.switches = Object.fromEntries(['RIG_MODE', 'NODE_ENV', 'STUDIO_USDC_FUNDING', 'STUDIO_USDC_QUOTE_SECONDS', 'STUDIO_USDC_TOLERANCE_BPS', 'USDC_PAYOUTS', 'VITE_DEV_WALLET_PROMPT', 'RIG_SIM_IDLE_CLOSES', 'TRUST_PROXY'].map((key) => [key, settings[key] ?? 'not set']));
    save();
    saveMachine();
    const journey = 'usdc-crowd-' + name;
    const code = await runJourney({ name: journey, spec: 'tests/rig/usdc/crowd/crowd.spec.ts' }, {
      RIG_MODE: 'sim', RIG_PORT_OFFSET: String(offset), RIG_OPTC_SPECS: '1', USDC_EVIDENCE: join(folder, 'journey'), USDC_BUILD: commit.slice(0, 8),
      CROWD_FOLDER: folder, CROWD_RUN: name, CROWD_GUESTS: String(guests), CROWD_EVERY_SECONDS: String(EVERY_SECONDS),
    });
    dropPageTexts(journey);
    result.outcome = code === 0 ? 'passed' : 'FAILED';
    result.moneyCheck = moneyCheck(folder);
  } finally {
    clearInterval(sampling);
    samples.push(machineNow());
    saveMachine();
    // The spec has added what it saw to run.json; the outcome and the end of the run are added to that.
    const seen = existsSync(join(folder, 'run.json')) ? JSON.parse(readFileSync(join(folder, 'run.json'), 'utf8')) : run;
    Object.assign(run, seen, { otherRigs: { ...run.otherRigs, atEnd: alsoRunning() }, endedAt: new Date().toISOString(), outcome: result.outcome, moneyCheck: result.moneyCheck });
    save();
  }
  try {
    result.figures = writeFigures(folder);
  } catch (error) {
    result.noFigures = error.message;
  }
  return result;
}

const results = [];
for (const name of chosen) {
  const reason = await notQuiet();
  if (reason) {
    console.error('[crowd] stopped before ' + name + ': ' + reason);
    break;
  }
  // Whatever is on the offset now must still be this copy's.
  if (!(await claim())) break;
  results.push(await oneRun(name));
}
const left = { claimed: await claim(), down: null, reset: null, downWithDatabase: null };
if (left.claimed) {
  left.down = npm(process.env, 'rig:down', '--', '--mode', 'sim');
  left.reset = npm(process.env, 'rig:reset', '--', '--yes');
  left.downWithDatabase = npm(process.env, 'rig:down', '--', '--mode', 'sim', '--db');
}
const cleanup = judgeCleanup(left);
console.log('[crowd] rig at offset ' + offset + ' after the last run: ' + cleanup.words);
for (const { run, outcome, moneyCheck: money, figures: f, noFigures, folder } of results) {
  console.log('[crowd] ' + run + ' with ' + guests + ' guests: ' + outcome + ', money check ' + money + ' (' + folder + ')');
  if (!f) {
    console.log('[crowd]   no figures: ' + (noFigures ?? 'no records'));
    continue;
  }
  const s = f.seconds;
  console.log('[crowd]   accepted ' + f.guests.claimsAccepted + ', submitted ' + f.guests.paymentsSubmitted + ', settled on the ledger ' + f.guests.paymentsSettledOnLedger + ', told to wait ' + f.guests.deferred + ', refused ' + f.guests.refused + ', wrong wallet ' + f.guests.paidToAWrongWallet + ', paid twice ' + f.guests.paidTwice);
  console.log('[crowd]   press to answer ' + [s.pressUntilAnswerOnScreen.median, s.pressUntilAnswerOnScreen.p95, s.pressUntilAnswerOnScreen.slowest].join(' / ') + ' s, press to payment confirmed ' + [s.pressUntilPaymentConfirmed.median, s.pressUntilPaymentConfirmed.p95, s.pressUntilPaymentConfirmed.slowest].join(' / ') + ' s (median / 95th percentile / slowest), whole crowd ' + s.firstPressUntilLastPaymentConfirmed + ' s');
  for (const problem of f.problems) console.log('[crowd]   NOT IN ORDER: ' + problem);
}
const ok = results.length === chosen.length && results.every((r) => r.outcome === 'passed' && r.moneyCheck === 'passed') && cleanup.ok;
process.exit(ok ? 0 : 1);
