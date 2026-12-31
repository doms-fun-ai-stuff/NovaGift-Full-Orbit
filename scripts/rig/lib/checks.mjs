// Doctor checks. Each check returns one or more { id, status, detail } rows
// with status PASS, WARN, FAIL or SKIP. Details carry names and states only,
// never a value from an env or wallets file.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  ROOT, RIG_DIR, TESTNET_FRIENDBOT, TESTNET_HORIZON, TESTNET_PASSPHRASE, keepsakeOn, keepsakePorts, loopbackUrl, rigFiles, rigNames,
} from './config.mjs';
import { RESERVATION_TRIGGER, eventLiabilities, migrationReport, outboxReport, prismaClientState, reservationGuards, withPrisma } from './db.mjs';
import { dockerStatus, foreignDatabaseProblem, imagePresent, inspectContainer } from './docker.mjs';
import { foreignSessionProblem } from './tmux.mjs';
import { WALLET_SECRETS, parseEnvFile, requiredEnvNames } from './envfile.mjs';
import { formatXlm, latestLedger, horizonRoot, loadAccount, spendable, xlm } from './horizon.mjs';
import { exposureProblems, readListeners, rigListeners } from './listeners.mjs';
import { IDENTITY, fetchJson, identifyPort, portFree } from './probe.mjs';
import { processTable } from './processes.mjs';
import { allSafetyProblems, databaseProblems, networkProblems, productionProblems } from './safety.mjs';
import { Keypair } from '@stellar/stellar-sdk';
import { WALLET_ROLES, isGitIgnored, readWalletsFile } from './wallets-file.mjs';
import { readRelay } from './mail-relay.mjs';
import { projectContainers, stackUrls } from './docker-stack.mjs';
import { DEPOSIT_COUNT, HAS_CONVERSION_KIND, HISTORY_COUNTS, PAIR_COMMENT, ledgerFileFor } from './sim-ledger.mjs';

const row = (id, status, detail) => ({ id, status, detail });
const pass = (id, detail) => row(id, 'PASS', detail);
const warn = (id, detail) => row(id, 'WARN', detail);
const fail = (id, detail) => row(id, 'FAIL', detail);
const skip = (id, detail) => row(id, 'SKIP', detail);

// Volunteer Night: two gifts of 3 XLM. Fee float covers many base-fee payouts.
export const DEMO_EVENT_BUDGET = xlm(6);
export const FEE_FLOAT = xlm(1) / 10n;
const LEDGER_MAX_AGE_S = 60;
const HEARTBEAT_MIN_MS = 30_000;

/**
 * Shared context: the mode's env (secrets stay in memory) and what is running. keepsake: whether the keepsake's ledger
 * is one of the copy's processes, by default what its settings file says. A start says it itself (launcher.mjs
 * preflight), because the file is still that of the start before.
 */
export function checkContext(mode, offset, { keepsake } = {}) {
  const files = rigFiles(mode, offset);
  let env = null;
  let walletsError = null;
  if (existsSync(files.env)) {
    env = parseEnvFile(files.env);
    if (mode === 'testnet') {
      try {
        const wallets = readWalletsFile(files.wallets);
        for (const [name, role] of Object.entries(WALLET_SECRETS)) env[name] = wallets.wallets[role].secret;
      } catch (error) {
        walletsError = error.message;
      }
    }
  }
  return { mode, offset, files, env, walletsError, ports: keepsakePorts(offset, keepsake ?? keepsakeOn(mode, env)), names: rigNames(mode, offset), running: {}, readListeners };
}

/** The versions that ran the start, the first walk and the frontend and server tests, on 29 December 2026. */
const TRIED_NODES = { 20: '20.20.0', 22: '22.24.0', 24: '24.24.0', 26: '26.15.1' };

export function checkNode(version = process.versions.node) {
  const [major, minor] = version.split('.').map(Number);
  if (major < 20 || (major === 20 && minor < 19)) return fail('node', `Node ${version}; need 20.19 or newer (.nvmrc pins 20.20.0)`);
  if (TRIED_NODES[major]) return pass('node', `Node ${version} (tried with ${TRIED_NODES[major]})`);
  return warn('node', `Node ${version} is untested; use 20.20.0 from .nvmrc`);
}

function checkDependencies() {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  const missing = names.filter((name) => !existsSync(join(ROOT, 'node_modules', name, 'package.json')));
  return missing.length
    ? fail('dependencies', `${missing.length} missing (${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ', ...' : ''}); run npm ci`)
    : pass('dependencies', `${names.length} packages installed`);
}

function checkPrismaClient() {
  const state = prismaClientState();
  if (state === 'current') return pass('prisma-client', 'generated and matches prisma/schema.prisma');
  return fail('prisma-client', `${state === 'missing' ? 'not generated' : 'out of date with prisma/schema.prisma'}; run npx prisma generate`);
}

function checkEnvNames(ctx) {
  if (!ctx.env) return warn('env', `${relativeRig(ctx.files.env)} not created yet; npm run ${ctx.mode === 'sim' ? 'demo' : 'demo:testnet'} writes it`);
  if (ctx.walletsError) return fail('env', ctx.walletsError);
  const missing = requiredEnvNames(ctx.mode).filter((name) => !(name in ctx.env));
  return missing.length
    ? fail('env', `missing names: ${missing.join(', ')}`)
    : pass('env', `all ${requiredEnvNames(ctx.mode).length} required names present in ${relativeRig(ctx.files.env)}`);
}

/** Judged by the mode that was asked for: a changed RIG_MODE line in the file must not switch the sim rule off. */
function checkSafety(ctx) {
  const problems = process.env.NODE_ENV === 'production' ? ['this shell has NODE_ENV=production'] : [];
  if (ctx.env) problems.push(...allSafetyProblems({ ...ctx.env, RIG_MODE: ctx.mode }));
  if (problems.length) return problems.map((p) => fail('safety', p));
  return [pass('safety', ctx.env ? 'Testnet passphrase, Testnet or loopback endpoints, loopback database, not production' : 'shell is not production')];
}

/** Real mail is optional; when set up, the relay file must be private and valid. */
function checkMailRelay() {
  try {
    const relay = readRelay();
    return relay
      ? pass('mail-relay', `key stored, ${relay.allowlist.length} approved inbox(es); npm run demo:real sends them real mail`)
      : skip('mail-relay', 'not set up; real mail is off (npm run mail:setup turns it on)');
  } catch (error) {
    return fail('mail-relay', error.message);
  }
}

/** RIG_PUBLIC_ORIGIN makes the web app reachable from the network; worth a reminder every time. */
function checkExposure(ctx) {
  const origin = ctx.env?.RIG_PUBLIC_ORIGIN;
  return origin
    ? warn('exposure', `RIG_PUBLIC_ORIGIN is ${origin}: the web app listens on all interfaces while the rig runs`)
    : pass('exposure', 'web app listens on loopback only');
}

const relativeRig = (path) => path.replace(ROOT + '/', '');

function checkRigFiles() {
  const results = [];
  if (!isGitIgnored(join(RIG_DIR, 'probe'))) results.push(fail('rig-files', '.rig/ is not gitignored'));
  if (!existsSync(RIG_DIR)) return results.length ? results : [pass('rig-files', '.rig/ is gitignored (not created yet)')];
  if ((statSync(RIG_DIR).mode & 0o077) !== 0) results.push(fail('rig-files', '.rig/ is readable by other users; run chmod 700 .rig'));
  const secretFiles = readdirSync(RIG_DIR).filter((name) => /\.(env|json)$/.test(name));
  const open = secretFiles.filter((name) => (statSync(join(RIG_DIR, name)).mode & 0o077) !== 0);
  if (open.length) results.push(fail('rig-files', `not mode 0600: ${open.join(', ')}`));
  return results.length ? results : [pass('rig-files', `.rig/ is gitignored and private; ${secretFiles.length} files are 0600`)];
}

/** server/src/config.ts and Vite also read root .env files; names the rig does not set would leak in. */
function checkStrayEnvFiles() {
  const stray = ['.env', '.env.local', '.env.development', '.env.development.local'].filter((name) => existsSync(join(ROOT, name)));
  return stray.length
    ? warn('stray-env', `${stray.join(', ')} present; the rig overrides its own names but other names in them still apply`)
    : pass('stray-env', 'no root .env files to leak settings into the rig');
}

function checkDocker() {
  const status = dockerStatus();
  if (!status.ok) return [fail('docker', `not reachable: ${status.error}`)];
  return [
    pass('docker', `engine ${status.version}`),
    imagePresent() ? pass('docker-image', 'postgres:16-alpine present') : warn('docker-image', 'postgres:16-alpine missing; the first npm run demo pulls it'),
  ];
}

async function checkPorts(ctx) {
  const results = [];
  for (const proc of processTable(ctx.mode, ctx.ports)) {
    const found = await identifyPort(proc.port, proc.identity);
    ctx.running[proc.name] = found;
    if (found.state === 'foreign') results.push(fail(`port-${proc.name}`, `${proc.port} is used by another program; stop it or set RIG_PORT_OFFSET`));
    else results.push(pass(`port-${proc.name}`, `${proc.port} ${found.state === 'ours' ? 'answers as the rig ' + proc.name : 'free'}`));
  }
  const container = inspectContainer(ctx.names.container);
  ctx.container = container;
  // A database or a tmux session at this offset with another checkout's mark: the rig's commands refuse it.
  const theirs = foreignDatabaseProblem(ctx.names, ctx.offset) ?? foreignSessionProblem(ctx.names.tmuxSession, ctx.offset);
  if (theirs) results.push(fail('checkout', theirs));
  if (await portFree(ctx.ports.db)) results.push(pass('port-db', `${ctx.ports.db} free`));
  else if (container?.foreign) results.push(fail('port-db', `${ctx.ports.db} is held by another checkout's database; set another RIG_PORT_OFFSET`));
  else if (container?.ours && container.running && container.binding === `127.0.0.1:${ctx.ports.db}`) results.push(pass('port-db', `${ctx.ports.db} is the rig database`));
  else results.push(fail('port-db', `${ctx.ports.db} is used by another program; stop it or set RIG_PORT_OFFSET`));
  if (ctx.running.sim?.state === 'ours') results.push(await checkSimPassphrase(ctx.ports.sim));
  return results;
}

/** The processes whose name is not their port's name (config.mjs ports, processes.mjs rows). */
const PROCESS_OF = { scheduler: 'sched', nftSim: 'nft-sim' };

/** What the running rig really listens on (listeners.mjs). A port another program holds is reported by checkPorts. */
function checkListeners(ctx) {
  const listeners = ctx.readListeners();
  if (!listeners) return [warn('listeners', 'not checked: this system has no /proc to read; look at the listening addresses yourself')];
  const { db, ...ports } = ctx.ports;
  const processOf = (name) => (ctx.mode === 'testnet' && name === 'nftSim' ? 'nft-relay' : PROCESS_OF[name] ?? name);
  const own = Object.entries(ports).map(([name, port]) => [processOf(name), port])
    .filter(([name]) => ctx.running[name] && ctx.running[name].state !== 'foreign');
  if (ctx.container?.ours && ctx.container.running) own.push(['db', db]);
  const found = rigListeners(listeners, Object.fromEntries(own));
  if (!found.length) return [skip('listeners', 'nothing of this rig is running')];
  const problems = exposureProblems(found, { publicWeb: Boolean(ctx.env?.RIG_PUBLIC_ORIGIN) });
  if (problems.length) return problems.map((p) => fail('listeners', `${p} (npm run rig:down stops it)`));
  return [pass('listeners', `loopback only${ctx.env?.RIG_PUBLIC_ORIGIN ? ' except the web app (RIG_PUBLIC_ORIGIN)' : ''}: ${found.map((l) => `${l.name} ${l.port}`).join(', ')}`)];
}

async function checkSimPassphrase(port) {
  try {
    const { json } = await fetchJson(loopbackUrl(port, '/'));
    return json?.network_passphrase === TESTNET_PASSPHRASE
      ? pass('sim-network', 'simulated Horizon reports the Testnet passphrase')
      : fail('sim-network', 'simulated Horizon does not report the Testnet passphrase');
  } catch (error) {
    return fail('sim-network', `simulated Horizon root unreadable: ${error.message}`);
  }
}

function checkHeartbeats(ctx) {
  const intervalMs = Number(ctx.env?.REMINDER_INTERVAL_MS ?? 5000);
  return [['worker', HEARTBEAT_MIN_MS], ['sched', Math.max(HEARTBEAT_MIN_MS, 3 * intervalMs)]].map(([name, limitMs]) => {
    const found = ctx.running[name];
    if (found?.state !== 'ours') return skip(`heartbeat-${name}`, 'not running');
    const last = found.answer.json.lastTickAt;
    if (!last) return warn(`heartbeat-${name}`, 'running, no tick recorded yet');
    const ageMs = Date.now() - Date.parse(last);
    return ageMs <= limitMs
      ? pass(`heartbeat-${name}`, `last tick ${Math.round(ageMs / 1000)}s ago`)
      : fail(`heartbeat-${name}`, `last tick ${Math.round(ageMs / 1000)}s ago (limit ${limitMs / 1000}s)`);
  });
}

/** npm run demo:verify needs a Chromium that matches the installed Playwright. */
async function checkBrowser() {
  const override = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  if (override) {
    return existsSync(override) ? pass('browser', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE points at a browser') : fail('browser', 'PLAYWRIGHT_CHROMIUM_EXECUTABLE points at a missing file');
  }
  const { chromium } = await import('playwright');
  return existsSync(chromium.executablePath())
    ? pass('browser', 'Playwright Chromium installed')
    : warn('browser', 'Playwright Chromium missing (npm run demo:verify needs it): run npx playwright install chromium');
}

function checkMailSink(ctx) {
  const target = resolve(ROOT, ctx.env?.MAIL_SINK_DIR ?? ctx.files.mailDir);
  let probe = target;
  while (!existsSync(probe)) probe = dirname(probe);
  try {
    accessSync(probe, constants.W_OK);
    return pass('mail-sink', `${relativeRig(target)} is writable`);
  } catch {
    return fail('mail-sink', `${relativeRig(probe)} is not writable`);
  }
}

async function checkDatabase(ctx) {
  if (!ctx.container) return [skip('database', 'container not created yet; npm run demo creates it')];
  if (ctx.container.foreign) return [skip('database', "not contacted: the container at this offset is another checkout's")];
  if (ctx.container.unknown) return [skip('database', 'not contacted: Docker gave no answer about its container')];
  if (!ctx.container.running) return [skip('database', 'container stopped; npm run demo starts it')];
  if (!ctx.env) return [skip('database', 'no env file yet')];
  if (databaseProblems(ctx.env).length) return [skip('database', 'not contacted: its address is refused above')];
  try {
    return await withPrisma(ctx.env.DATABASE_URL, async (prisma) => {
      await prisma.$queryRawUnsafe('SELECT 1');
      const results = [pass('database', `${ctx.names.database} reachable`)];
      const migrations = await migrationReport(prisma);
      const apiRunning = ctx.running.api?.state === 'ours';
      if (migrations.failed.length) results.push(fail('migrations', `failed: ${migrations.failed.join(', ')}`));
      else if (migrations.pending.length && apiRunning) results.push(fail('migrations', `${migrations.pending.length} pending while the API runs`));
      else if (migrations.pending.length) results.push(warn('migrations', `${migrations.pending.length} pending; npm run demo applies them`));
      else results.push(pass('migrations', 'all applied'));
      results.push(reservationRow(await reservationGuards(prisma), ctx));
      if (!migrations.pending.length) results.push(outboxRow(await outboxReport(prisma)));
      if (!migrations.pending.length && ctx.mode === 'sim') results.push(await simLedgerRow(prisma, ctx.names));
      return results;
    });
  } catch (error) {
    // Usually "database does not exist" before the first run; Prisma messages hold no password.
    return [warn('database', `not reachable yet: ${error.message.split('\n').find(Boolean)}`)];
  }
}

const listed = (items) => (items.length > 1 ? items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1] : items.join(''));

/**
 * The deposit reservation's guarantees live in the database, and only the migrations create them
 * (db.mjs reservationGuards). A database with the tables but without them was made another way.
 */
function reservationRow({ tables, missingIndexes, missingTrigger }, ctx) {
  if (!tables) return skip('reservation', 'not checked: this database has no deposit reservation tables yet (the migrations line says what is pending)');
  const lacking = [...missingIndexes.map((name) => `the unique index "${name}"`), ...(missingTrigger ? [`the trigger "${RESERVATION_TRIGGER}"`] : [])];
  if (!lacking.length) {
    return pass('reservation', 'one deposit at a time for each project and each wallet, and a recorded deposit settles its reservation: both unique indexes and the trigger are in place');
  }
  const consequences = [
    ...(missingIndexes.length ? ['two deposits can be released to sign at once for one project or one wallet'] : []),
    ...(missingTrigger ? ['a recorded deposit does not settle its reservation'] : []),
  ];
  const reset = 'npm run rig:reset -- --yes' + (ctx.mode === 'testnet' ? ' --mode testnet' : '');
  return fail('reservation', `${ctx.names.database} lacks ${listed(lacking)}, so ${consequences.join(' and ')}; only the migrations create ${lacking.length > 1 ? 'them' : 'it'} (prisma db push does not): ${reset} wipes this database, and the next npm run demo builds it from the migrations`);
}

/** The database and its simulated ledger must belong together (sim-ledger.mjs). */
async function simLedgerRow(prisma, names) {
  const [{ comment }] = await prisma.$queryRawUnsafe(`SELECT shobj_description(oid, 'pg_database') AS comment FROM pg_database WHERE datname = current_database()`);
  const pair = PAIR_COMMENT.exec(comment ?? '');
  const file = pair ? ledgerFileFor(names, pair[1]) : null;
  // Conversions are counted by a column that comes with their migration; a database from before it holds none.
  const [{ present }] = await prisma.$queryRawUnsafe(HAS_CONVERSION_KIND);
  const [{ deposits, conversions = 0 }] = await prisma.$queryRawUnsafe(present ? HISTORY_COUNTS : DEPOSIT_COUNT);
  if (file && existsSync(resolve(ROOT, file))) return pass('sim-ledger', `${file} belongs to ${names.database}`);
  if (deposits > 0 || conversions > 0) {
    const holds = present ? `${deposits} deposit(s) and ${conversions} conversion(s)` : `${deposits} deposit(s)`;
    return fail('sim-ledger', `${names.database} holds ${holds} without its simulated ledger, so its money cannot balance; npm run rig:reset -- --yes wipes both`);
  }
  return pass('sim-ledger', present
    ? `${names.database} has no deposits or conversions; its simulated ledger starts with the next run`
    : `${names.database} has no deposits; its simulated ledger starts with the next run (conversions are not counted: its reservations have no "kind" column yet)`);
}

function outboxRow({ failed, stuck, overdue }) {
  if (failed || stuck) return fail('outbox', `${failed} failed and ${stuck} stuck jobs`);
  if (overdue) return warn('outbox', `${overdue} jobs overdue (is the worker running?)`);
  return pass('outbox', 'no failed, stuck or overdue jobs');
}

/** Offline doctor: everything that needs no internet access. */
export async function runOfflineChecks(ctx) {
  return [
    checkNode(),
    checkDependencies(),
    checkPrismaClient(),
    checkEnvNames(ctx),
    ...checkSafety(ctx),
    checkExposure(ctx),
    ...checkRigFiles(),
    checkMailRelay(),
    checkStrayEnvFiles(),
    ...checkDocker(),
    await checkBrowser(),
    ...(await checkPorts(ctx)),
    ...checkListeners(ctx),
    ...checkHeartbeats(ctx),
    checkMailSink(ctx),
    ...(await checkDatabase(ctx)),
    skip('money-balance', 'not checked here: npm run ledger:check reconciles every event against the ledger'),
  ];
}

async function checkTestnetNetwork() {
  const results = [];
  let ledger = null;
  try {
    const root = await horizonRoot(TESTNET_HORIZON);
    results.push(root.network_passphrase === TESTNET_PASSPHRASE
      ? pass('horizon', 'Testnet Horizon reports the Testnet passphrase')
      : fail('horizon', 'Horizon passphrase is not Testnet'));
    ledger = await latestLedger(TESTNET_HORIZON);
    const ageS = Math.round((Date.now() - Date.parse(ledger.closedAt)) / 1000);
    results.push(ageS <= LEDGER_MAX_AGE_S
      ? pass('ledger', `latest ledger ${ledger.sequence} closed ${ageS}s ago`)
      : fail('ledger', `latest ledger ${ledger.sequence} closed ${ageS}s ago; Testnet looks stalled`));
  } catch (error) {
    results.push(fail('horizon', `Testnet Horizon unreachable: ${error.message}`));
  }
  try {
    const res = await fetch(TESTNET_FRIENDBOT, { signal: AbortSignal.timeout(15_000) });
    results.push(res.status < 500 ? pass('friendbot', `reachable (HTTP ${res.status} without an address)`) : fail('friendbot', `HTTP ${res.status}`));
  } catch (error) {
    results.push(fail('friendbot', `unreachable: ${error.message}`));
  }
  return { results, ledger };
}

/** Funds the distribution account owes events, read from the testnet database when it is up. */
async function testnetLiabilities(ctx) {
  if (ctx.mode !== 'testnet' || !ctx.env || !ctx.container?.running || databaseProblems(ctx.env).length) return { owed: 0n, known: false };
  try {
    return { owed: await withPrisma(ctx.env.DATABASE_URL, eventLiabilities), known: true };
  } catch {
    return { owed: 0n, known: false };
  }
}

async function checkWallets(ctx, ledger) {
  let record;
  try {
    record = readWalletsFile(ctx.files.wallets);
  } catch (error) {
    return [(ctx.mode === 'testnet' ? fail : warn)('wallets', error.message)];
  }
  if (!ledger) return [skip('wallets', 'Horizon unreachable')];
  if (ledger.sequence < record.createdLedger) {
    return [fail('testnet-reset', `Testnet ledger ${ledger.sequence} is below the wallets' creation ledger ${record.createdLedger}: Testnet was reset. Delete .rig/wallets.testnet.json, then create and fund again.`)];
  }
  const results = [pass('testnet-reset', `no reset since the wallets were created (ledger ${record.createdLedger})`)];
  const { owed, known } = await testnetLiabilities(ctx);
  const needs = {
    host: [DEMO_EVENT_BUDGET + FEE_FLOAT, 'event budget + fees'],
    distribution: [owed + FEE_FLOAT, `liabilities ${formatXlm(owed)}${known ? '' : ' (database not read)'} + fees`],
    guestA: [0n, 'an existing account'],
  };
  for (const [role, { publicKey }] of Object.entries(record.wallets)) {
    const id = `wallet-${role}`;
    if (role === 'webAuth') {
      results.push(skip(id, 'signing key only; needs no account'));
      continue;
    }
    try {
      const account = await loadAccount(TESTNET_HORIZON, publicKey);
      if (!account) {
        results.push(WALLET_ROLES[role].fund ? fail(id, `${publicKey} does not exist; run npm run wallets -- fund`) : pass(id, `${publicKey} absent, as intended (the payout creates it)`));
        continue;
      }
      if (!WALLET_ROLES[role].fund) {
        // Guest B must be new for the create-account payout; an earlier Testnet run created this one.
        results.push(warn(id, `${publicKey} already exists; the Testnet journey needs a new guest B: npm run wallets -- rotate-guest-b`));
        continue;
      }
      const free = spendable(account, ledger.baseReserveStroops);
      const [need, why] = needs[role];
      results.push(free >= need
        ? pass(id, `${publicKey} spendable ${formatXlm(free)} covers ${formatXlm(need)} (${why}) above its reserve`)
        : fail(id, `${publicKey} spendable ${formatXlm(free)} is below ${formatXlm(need)} (${why})`));
    } catch (error) {
      results.push(fail(id, `lookup failed: ${error.message}`));
    }
  }
  return results;
}

function checkStellarCli() {
  const version = spawnSync('stellar', ['--version'], { encoding: 'utf8' });
  if (version.error) return warn('stellar-cli', 'Stellar CLI not installed (optional); stellar doctor skipped');
  const doctor = spawnSync('stellar', ['doctor'], { encoding: 'utf8', timeout: 60_000 });
  const firstLine = (doctor.stdout + doctor.stderr).split('\n').find(Boolean) ?? '';
  return doctor.status === 0
    ? pass('stellar-cli', `${version.stdout.split('\n')[0]}; stellar doctor passed`)
    : warn('stellar-cli', `stellar doctor exited ${doctor.status}: ${firstLine}`);
}

/** Online doctor: real Testnet, Friendbot and the disposable wallets. */
export async function runOnlineChecks(ctx) {
  const { results, ledger } = await checkTestnetNetwork();
  return [...results, ...(await checkWallets(ctx, ledger)), checkStellarCli()];
}

/** A compose service is fine when it runs and its health check (if any) is not failing. */
function serviceRow(container) {
  const ok = container.state === 'running' && !/unhealthy|starting/.test(container.status);
  return (ok ? pass : fail)(`svc-${container.service}`, `${container.state}: ${container.status}`);
}

async function urlRow(id, url, accept) {
  try {
    const answer = await fetchJson(url, 10_000);
    return accept(answer) ? pass(id, `${url} answers`) : fail(id, `${url} answered HTTP ${answer.status} without the expected content`);
  } catch (error) {
    return fail(id, `${url} unreachable: ${error.cause?.code ?? error.message}`);
  }
}

/**
 * Doctor for the Docker stack (npm run doctor -- --docker): every service of
 * the project running and healthy, the web app, API and mail inbox answering
 * on their published ports, the env file on Testnet, and with online the
 * Testnet network plus the stack's distribution account.
 */
export async function runDockerChecks(id, { online = false } = {}) {
  const status = dockerStatus();
  if (!status.ok) return [fail('docker', `not reachable: ${status.error}`)];
  const results = [pass('docker', `engine ${status.version}`)];
  const containers = projectContainers(id.project);
  if (!containers.length) return [...results, fail('docker-stack', `project ${id.project} has no containers; npm run docker:up starts it`)];
  results.push(...containers.map(serviceRow));
  const urls = stackUrls(id);
  results.push(await urlRow('docker-web', `${urls.web}/`, IDENTITY.web.matches));
  results.push(await urlRow('docker-api', `${urls.web}/api/health`, ({ json }) => json?.services?.api === true && json.services.db === true && json.services.horizon === true));
  results.push(await urlRow('docker-mail', `${urls.mail}/health`, ({ json }) => json?.role === 'mail-sink'));
  let env = null;
  try {
    env = parseEnvFile(resolve(ROOT, id.envFile));
    const problems = [...networkProblems(env), ...productionProblems(env)];
    results.push(problems.length ? fail('docker-env', problems.join('; ')) : pass('docker-env', `${id.envFile}: Testnet passphrase and endpoints, not production`));
  } catch (error) {
    results.push(fail('docker-env', `${id.envFile} unreadable: ${error.message}`));
  }
  if (!online) return results;
  const network = await checkTestnetNetwork();
  results.push(...network.results);
  if (env?.DISTRIBUTION_SECRET && network.ledger) results.push(await distributionRow(env.DISTRIBUTION_SECRET, network.ledger));
  return results;
}

/** The stack's own distribution account must exist on Testnet with spendable XLM for fees. */
async function distributionRow(secret, ledger) {
  const publicKey = Keypair.fromSecret(secret).publicKey();
  try {
    const account = await loadAccount(TESTNET_HORIZON, publicKey);
    if (!account) return fail('docker-distribution', `${publicKey} does not exist on Testnet (the worker creates it on start; see docker compose logs worker)`);
    const free = spendable(account, ledger.baseReserveStroops);
    return free >= FEE_FLOAT ? pass('docker-distribution', `${publicKey} spendable ${formatXlm(free)}`) : fail('docker-distribution', `${publicKey} spendable ${formatXlm(free)} is below the fee float`);
  } catch (error) {
    return fail('docker-distribution', `lookup failed: ${error.message}`);
  }
}

export function summarise(results) {
  const counts = { PASS: 0, WARN: 0, FAIL: 0, SKIP: 0 };
  for (const r of results) counts[r.status] += 1;
  return counts;
}
