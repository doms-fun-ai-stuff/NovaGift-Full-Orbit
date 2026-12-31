#!/usr/bin/env node
// The 20 cases of the owner's Studio kit through the real screens, with exported evidence, in one command:
//   RIG_PORT_OFFSET=<offset> OPTC_CASES_OUT=<new private folder> OPTC_KIT=<kit folder> [OPTC_COMPANION=<file>] \
//     npm run test:usdc:cases [-- case ...]
//   ... npm run test:usdc:cases -- --flow 3     the small journey that many times, with its quote-to-paid times
//
// Every case has a rig of its own: rig:down for the simulation of this offset only, rig:reset, rig:up, the case
// (cases/<case>.spec.ts), the exporter (scripts/optc/export-evidence.mjs, which reads the live ledger and database),
// the money check, and the exporter's last look at a ledger where nothing may have moved since the case was closed. Then,
// before the wipe, what ledger and database hold is written to raw-records.json without the exporter (support/records.mjs),
// for whoever wants to check the row against it. Only a case that passed in all of them counts: its row is joined,
// unchanged, into observed.json; the others stand in not-joined.json with their reasons. No transaction, event, project, ticket or rig may stand in two cases
// (support/join.mjs; the count is in results.json). The owner's verify.mjs and companion are run on observed.json as they
// are, and what they print and their exit codes are kept beside it (verify.txt, companion.txt). Nothing here reads what
// the kit expects.
//
// The rig starts with the kit's 30-second quotes, the simulated wallet's window on, and guests paid in XLM only (the
// exporter reads no other gift). `direct` is the control without the feature: its rig starts with funding from USDC off.
//
// Before anything is stopped, wiped or started, and again before every case, the runner proves that the offset is free
// or this copy's own (support/offset.mjs). At the end the rig is stopped and wiped and its database container stopped.
// Exits 0 only when every case passed, was joined and has its raw records, and verify.mjs and the companion (when it is given) exit 0,
// and the rig is proven stopped and wiped at the end (support/cleanup.mjs). Exits 2 when it refuses to start.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { runJourney } from '../../../../scripts/rig/lib/journeys.mjs';
import { ROOT, portOffset, rigPorts } from '../../../../scripts/rig/lib/config.mjs';
import { judgeCleanup } from '../support/cleanup.mjs';
import { join as joinRows } from '../support/join.mjs';
import { readMoneyReport, unmatchedProblem } from '../support/money-check.mjs';
import { claimOffset } from '../support/offset.mjs';
import { writeRecords } from '../support/records.mjs';

const CASES = ['direct', 'maya', 'partial', 'swap-restart', 'deposit-restart', 'leave', 'decline', 'stale', 'no-route', 'wrong-issuer', 'fee-floor', 'wallet-switch', 'over-cap', 'repeat', 'hold', 'return', 'expire', 'crowd', 'wallet-only', 'already-funded'];
const FEATURE_OFF = new Set(['direct']);
const QUOTE_SECONDS = '30';
/** What each case is set up with (the kit's fixtures): the exporter's own reading of the event must be this. */
const giftsOf = (id) => (id === 'wallet-only' ? null : { tickets: id === 'crowd' ? 200 : 2, each: '3.0000000' });
/** The payout worker runs several times between a case's close and the last look at its ledger. */
const QUIET_MS = 10_000;

const stop = (why) => {
  console.error(`[cases] ${why}. Nothing was stopped, wiped or started.`);
  process.exit(2);
};
const { values, positionals } = parseArgs({ options: { flow: { type: 'string' } }, allowPositionals: true });
const unknown = positionals.filter((id) => !CASES.includes(id));
if (unknown.length) stop(`no such case: ${unknown.join(', ')} (there are: ${CASES.join(', ')})`);
const flows = values.flow === undefined ? 0 : Number(values.flow);
if (!Number.isInteger(flows) || flows < 0 || (values.flow !== undefined && (flows === 0 || positionals.length))) stop('--flow takes a whole number of repeats, and no case beside it');
let offset = 0;
try {
  offset = portOffset();
} catch {
  offset = 0;
}
if (!offset) stop('set RIG_PORT_OFFSET to a rig of this run\'s own: these runs wipe it, so they never use the demo copy (offset 0)');
for (const name of ['RIG_WEB_URL', 'RIG_MAIL_URL', 'RIG_HORIZON_URL', 'RIG_CLOCK_FILE', 'RIG_PUBLIC_ORIGIN']) if (process.env[name]) stop(`${name} is set: these runs use the local simulation this runner starts, and nothing else`);
const kit = process.env.OPTC_KIT ?? '';
if (!flows && !existsSync(join(kit, 'verify.mjs'))) stop('OPTC_KIT does not name the folder with the kit\'s verify.mjs');
const companion = process.env.OPTC_COMPANION ?? '';
if (companion && !existsSync(companion)) stop('OPTC_COMPANION does not name a file');
if (!process.env.OPTC_CASES_OUT) stop('set OPTC_CASES_OUT to a new private folder outside the repository');
process.umask(0o077);
mkdirSync(process.env.OPTC_CASES_OUT, { recursive: true });
const out = realpathSync(process.env.OPTC_CASES_OUT);
if (out === ROOT || out.startsWith(ROOT + sep)) stop('OPTC_CASES_OUT must be outside the repository');
if (readdirSync(out).length) stop('OPTC_CASES_OUT is not empty: every run keeps a folder of its own');

/** Refuses unless the offset is free or provably this copy's own. */
async function claim(when) {
  const { verdict, reasons } = await claimOffset(offset);
  if (verdict !== 'refuse') return true;
  console.error(`[cases] offset ${offset} is refused ${when}: it is neither free nor provably this copy's own`);
  for (const reason of reasons) console.error(`[cases]   ${reason}`);
  return false;
}
if (!(await claim('before the run'))) process.exit(2);

const read = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null);
const save = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const git = (...args) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
const node = (env, ...args) => {
  const r = spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', env, maxBuffer: 1 << 28 });
  return { code: r.status ?? 1, text: `${r.stdout}${r.stderr}` };
};
const npm = (env, ...args) => spawnSync('npm', ['run', '--silent', ...args], { cwd: ROOT, stdio: 'inherit', env }).status ?? 1;
const build = git('rev-parse', 'HEAD');

/** Read when the rig starts, and by a case that restarts it. Nothing of the caller's own switches reaches a case. */
function envFor(id, run) {
  const env = { ...process.env, RIG_MODE: 'sim', RIG_PORT_OFFSET: String(offset), RIG_DEV_WALLET_PROMPT: '1', RIG_USDC_PAYOUTS: '0', RIG_OPTC_SPECS: '1', USDC_EVIDENCE: run, USDC_BUILD: build };
  for (const name of ['RIG_STUDIO_USDC_FUNDING', 'STUDIO_USDC_QUOTE_SECONDS', 'RIG_STUDIO_USDC_DEMO', 'STUDIO_USDC_TOLERANCE_BPS', 'USDC_EXPORT']) delete env[name];
  return FEATURE_OFF.has(id) ? env : { ...env, RIG_STUDIO_USDC_FUNDING: '1', STUDIO_USDC_QUOTE_SECONDS: QUOTE_SECONDS };
}

/** The web server of this rig serves the simulated wallet's window switched on. Without it the wallet would sign by itself. */
async function promptIsOn() {
  const module = `http://127.0.0.1:${rigPorts(offset).web}/src/lib/wallet/devWalletPrompt.ts`;
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await new Promise((done) => setTimeout(done, 500))) {
    const text = await fetch(module).then((r) => (r.ok ? r.text() : ''), () => '');
    if (text) return /"VITE_DEV_WALLET_PROMPT":\s*"true"/.test(text);
  }
  return false;
}

/** Playwright's page snapshots of failed tests carry ticket codes: they are removed, the failure itself stays in the log and the report. */
function dropPageSnapshots() {
  const root = resolve(ROOT, 'test-results/rig');
  if (!existsSync(root)) return;
  for (const file of readdirSync(root, { recursive: true })) if (/^optc-case-.*error-context\.md$/.test(file)) rmSync(join(root, file), { force: true });
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => {
    dropPageSnapshots();
    console.error(`[cases] stopped by ${signal}. The rig at offset ${offset} was left as it is; npm run rig:down -- --mode sim --db stops it.`);
    process.exit(130);
  });
}

/** The repository's money check on this rig, now: it passes only when it lists no payment that belongs to no event. */
function moneyCheck(env, run) {
  const path = resolve(ROOT, 'test-results/ledger-check.json');
  rmSync(path, { force: true });
  const since = Date.now();
  const { code } = node(env, 'scripts/rig/ledger-check.mjs', '--mode', 'sim', '--settings', 'rig', '--json');
  const judged = readMoneyReport(existsSync(path) ? readFileSync(path, 'utf8') : '', { since, exitCode: code });
  if (judged.report) save(join(run, 'ledger-check.json'), judged.report);
  const problem = judged.problem ?? (judged.outcome === 'passed' ? unmatchedProblem(judged.report, []) : `the money check said ${judged.report?.result}`);
  return problem ? `FAILED: ${problem}` : 'passed';
}

/** The exporter's last look before the rig is wiped: the case is as it was closed, and the whole ledger has nothing new. */
async function lookAfter(env, id, folder) {
  const closing = join(folder, id, 'closing.json');
  if (!existsSync(closing)) return 'not made: the case was not closed';
  const wait = statSync(closing).mtimeMs + QUIET_MS - Date.now();
  if (wait > 0) await new Promise((done) => setTimeout(done, wait));
  const { code, text } = node(env, 'scripts/optc/export-evidence.mjs', folder, '--after', id);
  return code === 0 ? 'passed' : `FAILED: ${text.split('\n').filter((l) => l.startsWith('[optc]')).join(' | ')}`;
}

/** One case on a wiped rig, its export, its money check and the last look at its ledger. `folder` is new. */
async function play(id, spec, folder) {
  const env = envFor(id, folder);
  const result = { id, folder, quoteSeconds: FEATURE_OFF.has(id) ? null : Number(QUOTE_SECONDS), played: 'the rig did not start', exporter: null, moneyCheck: null, after: null, records: null, close: null, seconds: null, row: null, provenance: null };
  mkdirSync(folder, { recursive: true });
  if (!(await claim(`before ${id}`))) return { ...result, played: 'the offset was refused' };
  npm(env, 'rig:down', '--', '--mode', 'sim');
  if (npm(env, 'rig:reset', '--', '--yes') !== 0 || npm(env, 'rig:up', '--', '--mode', 'sim', '--tmux') !== 0) return result;
  if (!(await promptIsOn())) return { ...result, played: 'the rig started without the wallet prompt' };
  const began = Date.now();
  const code = await runJourney({ name: `optc-case-${spec}`, spec: `tests/rig/usdc/cases/${spec}.spec.ts` }, env);
  dropPageSnapshots();
  result.seconds = Math.round((Date.now() - began) / 1000);
  const run = read(join(folder, id, 'run.json'));
  result.played = code === 0 && run?.outcome === 'ran' ? 'ran' : 'FAILED';
  Object.assign(result, { trace: run?.trace ?? [], missing: run?.missing ?? [], notes: run?.notes ?? [], milestones: run?.milestones ?? [] });
  const exported = node(env, 'scripts/optc/export-evidence.mjs', folder);
  const observed = read(join(folder, 'observed.json'));
  result.row = observed?.build === build ? (observed.cases.find((c) => c.id === id) ?? null) : null;
  result.exporter = result.row ? 'exported' : `refused: ${read(join(folder, 'blocked.json'))?.find((b) => b.id === id)?.reason ?? exported.text.split('\n').filter((l) => l.startsWith('[optc]')).join(' | ')}`;
  const sources = read(join(folder, 'provenance.json'));
  result.provenance = sources?.build === build ? (sources.cases.find((c) => c.id === id) ?? null) : null;
  result.moneyCheck = moneyCheck(env, folder);
  result.after = await lookAfter(env, id, folder);
  result.close = read(join(folder, id, 'after.json'))?.fingerprint ?? null;
  // Before the wipe, and also of a case that failed: what ledger and database hold, read without the exporter.
  result.records = await writeRecords(folder, id).then(() => 'written', (error) => `FAILED: ${/^[\w ,:']{1,120}$/.test(error.message) ? error.message : error.name}`);
  return result;
}

/**
 * The checker stops at its first complaint. This asks its own, unchanged `verify` function about each row by itself,
 * from a temporary copy without the command-line part. An aid for reading: the checker's own verdict is verify.txt.
 */
async function verdictPerRow(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'optc-check-'));
  try {
    const source = readFileSync(join(kit, 'verify.mjs'), 'utf8');
    const cut = source.lastIndexOf('\ntry {\n');
    if (cut < 0) return Object.fromEntries(rows.map((row) => [row.id, 'not asked: verify.mjs has another shape than expected']));
    writeFileSync(join(dir, 'rows.mjs'), `${source.slice(0, cut)}\nexport { verify, cfg };\n`);
    copyFileSync(join(kit, 'cases.json'), join(dir, 'cases.json'));
    const { verify, cfg } = await import(pathToFileURL(join(dir, 'rows.mjs')).href);
    return Object.fromEntries(rows.map((row) => {
      try {
        verify(cfg.cases.find((c) => c.id === row.id), row);
        return [row.id, 'accepted'];
      } catch (error) {
        return [row.id, String(error.message).replace(/\s+/g, ' ').slice(0, 300)];
      }
    }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const results = [];
const began = Date.now();
const jobs = flows ? Array.from({ length: flows }, (_, i) => ['maya', 'small-flow', join(out, `flow-${i + 1}`)]) : (positionals.length ? CASES.filter((id) => positionals.includes(id)) : CASES).map((id) => [id, id, join(out, 'cases', id)]);
for (const job of jobs) results.push(await play(...job));

let owner = null;
let joined = null;
if (!flows) {
  // Only a case that passed in everything counts, and nothing counts twice (support/join.mjs).
  joined = joinRows(results, giftsOf, build);
  const { rows, aside } = joined;
  if (aside.length) save(join(out, 'not-joined.json'), aside);
  const file = join(out, 'observed.json');
  save(file, { schema: 1, origin: 'isolated-rig', build, cases: rows }); // joined, not edited: each row is what the exporter wrote for its own rig
  const keep = (name, { code, text }) => {
    writeFileSync(join(out, `${name}.txt`), `${text.trimEnd()}\nexit code ${code}\n`);
    return { exitCode: code, says: text.trim().split('\n')[0] ?? '' };
  };
  owner = { verify: keep('verify', node(process.env, join(kit, 'verify.mjs'), file)), companion: companion ? keep('companion', node(process.env, companion, kit, file, build)) : null };
  const each = await verdictPerRow(rows);
  for (const r of results) r.checker = each[r.id] ?? `not joined: ${aside.find((a) => a.id === r.id)?.reasons.join('; ')}`;
}
const left = { claimed: await claim('after the last case'), down: null, reset: null, downWithDatabase: null };
if (left.claimed) {
  left.down = npm(process.env, 'rig:down', '--', '--mode', 'sim');
  left.reset = npm(process.env, 'rig:reset', '--', '--yes');
  left.downWithDatabase = npm(process.env, 'rig:down', '--', '--mode', 'sim', '--db');
}
const cleanup = judgeCleanup(left);

const at = (r, name) => Date.parse(r.milestones?.find((m) => m.name === name)?.t ?? '');
for (const r of flows ? results : []) r.quoteToPaidSeconds = Math.round((at(r, 'paid') - at(r, 'quote')) / 100) / 10;
save(join(out, 'results.json'), { build, uncommitted: git('status', '--short').split('\n').filter(Boolean), startedAt: new Date(began).toISOString(), seconds: Math.round((Date.now() - began) / 1000), rigAfter: cleanup.rigAfter, rigCleanup: cleanup.record, owner, ...(joined ? { joined: joined.rows.map((row) => row.id), notJoined: joined.aside.map(({ id, reasons }) => ({ id, reasons })), nothingTwice: joined.nothingTwice } : {}), results: results.map(({ row: _, provenance, ...r }) => ({ ...r, identity: provenance?.identity ?? null })) });
for (const r of results) {
  console.log(`[cases] ${r.id}: ${r.played} in ${r.seconds ?? '?'} s; trace ${r.trace?.join(' ') || '-'}; exporter ${r.exporter ?? '-'}; money check ${r.moneyCheck ?? '-'}; last look ${r.after ?? '-'}; raw records ${r.records ?? '-'}${r.checker ? `; verify, this row alone: ${r.checker}` : ''}${r.quoteToPaidSeconds ? `; quote to paid ${r.quoteToPaidSeconds} s` : ''}`);
  for (const what of r.missing ?? []) console.log(`[cases]   missing in this build: ${what}`);
}
for (const [name, said] of Object.entries(owner ?? {})) if (said) console.log(`[cases] ${name}: exit ${said.exitCode}: ${said.says}`);
console.log(`[cases] ${results.filter((r) => r.played === 'ran').length} of ${results.length} ran in ${Math.round((Date.now() - began) / 60_000)} min; rig at offset ${offset}: ${cleanup.words}`);
const ok = results.every((r) => r.played === 'ran' && r.exporter === 'exported' && r.moneyCheck === 'passed' && r.after === 'passed' && r.records === 'written') && !joined?.aside.length && cleanup.rigAfter === 'wiped' && cleanup.ok && Object.values(owner ?? {}).every((said) => !said || said.exitCode === 0);
process.exit(ok ? 0 : 1);
