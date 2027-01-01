// Brings the rig up: preflight, env file, Postgres, migrations, then every rig
// process (see processes.mjs), each confirmed by its health identity.
// up.mjs (foreground or tmux) and verify.mjs (browser test) both use it.
import './needs-linux.mjs'; // first: on Windows itself it says so and ends
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { ROOT, RIG_DIR, TESTNET_HORIZON, boundGiftsRequested, verifiedNamesRequested, keepsakeOn, keepsakePorts, loopbackUrl, publicOrigin, rigFiles, rigNames, rigPorts, simIdleCloses, studioUsdcSwitches } from './config.mjs';
import { checkContext, runOfflineChecks } from './checks.mjs';
import { migrateDeploy } from './db.mjs';
import { countMoneyHistory, databasePairId, ensureContainer, ensureRoleAndDatabase, foreignDatabaseProblem, waitForPostgres } from './docker.mjs';
import { loadRigEnv, passNftArtwork, rigChildEnv, syncEnvFile } from './envfile.mjs';
import { noteOffset, testnetEvents, withIssuerKey } from './keepsake-testnet.mjs';
import { friendbotFund, loadAccount } from './horizon.mjs';
import { exposureProblems, readListeners, rigListeners } from './listeners.mjs';
import { formatCheck, say } from './output.mjs';
import { IDENTITY, fetchJson, waitForIdentity } from './probe.mjs';
import { bootOf } from './proc.mjs';
import { processTable, spawnChildren, stopGroup } from './processes.mjs';
import { clearRunState, writeRunState } from './runstate.mjs';
import { foreignSessionProblem, killSession, startSession, tmuxAvailable, windowAlive } from './tmux.mjs';
import { ensurePrivateDir } from './private-file.mjs';
import { readRelay, withRelay } from './mail-relay.mjs';
import { LEDGER_DIR, PAIR_COMMENT, assertFixedIssuer, assertPairedLedger, ledgerFileFor } from './sim-ledger.mjs';
import { SIM_USDC_ISSUER } from '../sim-horizon.mjs';
import { recordedArtwork } from './keepsake-artwork.mjs';

const HEALTH_TIMEOUT_MS = 180_000;
const rel = (path) => path.replace(ROOT + '/', '');

/** The offline doctor, printed compactly; any FAIL stops the launch. */
async function preflight(mode, offset, onTestnet) {
  // The settings file is still that of the start before, so whether this one runs the keepsake is what its shell asks
  // for: the same question that envfile.mjs asks when it writes the file. In Testnet mode it is what was decided (startRig).
  const ctx = checkContext(mode, offset, { keepsake: mode === 'sim' ? keepsakeOn(mode, process.env) : Boolean(onTestnet?.on) });
  const results = await runOfflineChecks(ctx);
  for (const result of results.filter((r) => r.status === 'FAIL' || r.status === 'WARN')) console.log(formatCheck(result));
  if (results.some((r) => r.status === 'FAIL')) throw new Error('Preflight failed; fix the FAIL lines above (npm run doctor shows every check)');
  const running = Object.entries(ctx.running).filter(([, found]) => found.state === 'ours').map(([name]) => name);
  if (running.length) throw new Error(`The ${mode} rig is already running (${running.join(', ')}). Use it, or stop it with npm run rig:down.`);
  say(`Preflight passed (${results.length} checks)`);
}

async function prepareDatabase(mode, offset, env) {
  const names = rigNames(mode, offset);
  const state = ensureContainer(names, rigPorts(offset).db, say);
  await waitForPostgres(names.container);
  ensureRoleAndDatabase(names.container, names, env.RIG_DB_PASSWORD);
  migrateDeploy(env);
  say(`Postgres ${names.container} ${state}; database ${names.database} migrated`);
}

/**
 * Sim: the simulated ledger file paired with this database (sim-ledger.mjs). A
 * database that holds deposits or conversions but has lost its ledger file is refused, and so, with
 * Studio's USDC funding on, is a ledger with a USDC issuer of its own. pairId and moneyHistory ask the
 * database (a test gives their answers).
 */
export function pairSimLedger(names, { funding, offset, pairId = databasePairId, moneyHistory = countMoneyHistory }) {
  const ledgerFile = ledgerFileFor(names, pairId(names.container, names, PAIR_COMMENT));
  const ledgerPath = resolve(ROOT, ledgerFile);
  assertPairedLedger({ database: names.database, ledgerExists: existsSync(ledgerPath), ...moneyHistory(names.container, names) });
  assertFixedIssuer({ ledgerPath, issuer: SIM_USDC_ISSUER, funding, offset });
  ensurePrivateDir(LEDGER_DIR);
  return ledgerFile;
}

/**
 * Sim mode owns its distribution account: Friendbot on the simulated ledger creates it once. On Testnet the account is only
 * looked up, and one that is not there is a warning. When Horizon does not answer the question (a time limit, HTTP 429 or
 * 5xx) the start fails, except eventPages: a Testnet start that was asked for the event pages (up.mjs --events) says so in
 * a warning and goes on, because those pages and the keepsake need neither Horizon nor this account.
 * look: how the account is asked for; another one than Horizon's own lookup only in the test.
 */
export async function prepareDistribution(mode, ports, env, { eventPages = false, look = loadAccount } = {}) {
  const publicKey = Keypair.fromSecret(env.DISTRIBUTION_SECRET).publicKey();
  if (mode === 'sim') {
    const horizon = loopbackUrl(ports.sim);
    if (await look(horizon, publicKey)) return `distribution account ${publicKey} exists on the simulated ledger`;
    await friendbotFund(`${horizon}/friendbot`, publicKey, { attempts: 3, baseDelayMs: 500 });
    return `distribution account ${publicKey} funded by the simulated Friendbot`;
  }
  let account;
  try {
    account = await look(TESTNET_HORIZON, publicKey);
  } catch (error) {
    if (!eventPages) throw error;
    return `WARNING: the app's account on Stellar Testnet (distribution account ${publicKey}) could not be read just now. The gift pages may not work until it can be read. The event pages and the keepsake do not need it.`;
  }
  return account
    ? `distribution account ${publicKey} exists on Testnet`
    : `WARNING: distribution account ${publicKey} does not exist on Testnet; run npm run wallets -- fund`;
}

function childManager(mode, offset, rows, env, quiet) {
  const runId = randomUUID();
  let stopping = false;
  let onAllExited = () => {};
  const spawn = (selected) =>
    spawnChildren(selected, { ...rigChildEnv(process.env, env), RIG_PORT_OFFSET: String(offset) }, {
      logDir: rigFiles(mode, offset).logs,
      quiet,
      onExit: (entry) => {
        if (!stopping && !entry.replaced) say(`${entry.name} exited (${entry.exitCode}); see ${rel(rigFiles(mode, offset).logs)}/${entry.name}.log`);
        if (entries.every((e) => e.exited)) onAllExited();
      },
    });
  const recordPids = () =>
    writeRunState(mode, {
      mode, offset, root: ROOT, runId, manager: 'children', launcherPid: process.pid, startedAt: new Date().toISOString(),
      processes: entries.map(({ name, pid, start, group, marker, port }) => ({ name, pid, start, group, marker, port })),
    }, offset);
  const entries = spawn(rows);
  const stopChild = (entry) => stopGroup(entry.pid, undefined, { exited: () => entry.exited });
  recordPids();
  return {
    isAlive: (name) => !entries.find((e) => e.name === name).exited,
    whenAllExited: () => new Promise((done) => { onAllExited = done; }),
    /** Stops one process and starts it again, resolving once it answers its health check. */
    async restart(name) {
      const index = entries.findIndex((e) => e.name === name);
      const old = entries[index];
      old.replaced = true;
      await stopChild(old);
      const [fresh] = spawn([rows.find((r) => r.name === name)]);
      entries[index] = fresh;
      recordPids();
      await waitForIdentity(fresh.port, fresh.identity, { timeoutMs: HEALTH_TIMEOUT_MS, isAlive: () => !fresh.exited });
    },
    async stop() {
      stopping = true;
      await Promise.all(entries.filter((e) => !e.exited).map(stopChild));
      const left = clearRunState(mode, offset, runId);
      if (left) say(left);
    },
  };
}

function tmuxManager(mode, offset, rows, { realMail, noReload }) {
  if (!tmuxAvailable()) throw new Error('tmux is not installed; run without --tmux');
  const { tmuxSession: session, container } = rigNames(mode, offset);
  // The run file names the checkout and the run's tag, which the session carries too (tmux.mjs sessionMatches).
  const instance = startSession(session, { container, mode, offset, rows, realMail, noReload });
  writeRunState(mode, { mode, offset, root: ROOT, instance, runId: instance, manager: 'tmux', session, startedAt: new Date().toISOString(), processes: [] }, offset);
  return {
    session,
    isAlive: (name) => windowAlive(session, name),
    async stop() {
      killSession(session, offset, { instance });
      const left = clearRunState(mode, offset, instance);
      if (left) say(left);
    },
  };
}

/**
 * Waits for every process at once; the sim must be up before the distribution account is checked. A lookup of that account
 * that fails counts as a failure of the process it waited for, which stops the start. lookup: prepareDistribution's options.
 */
export async function waitForProcesses(rows, manager, mode, ports, env, lookup = {}) {
  return Promise.all(rows.map(async (row) => {
    try {
      await waitForIdentity(row.port, row.identity, { timeoutMs: HEALTH_TIMEOUT_MS, isAlive: () => manager.isAlive(row.name) });
      if (row.name === (mode === 'sim' ? 'sim' : 'api')) say(await prepareDistribution(mode, ports, env, lookup));
      return { row, ok: true };
    } catch (error) {
      return { row, ok: false, reason: error.message };
    }
  }));
}

function printStatus(outcomes, mode, offset) {
  for (const { row, ok, reason } of outcomes) {
    const where = ok ? loopbackUrl(row.port, row.identity.path) : `${reason}; see ${rel(rigFiles(mode, offset).logs)}/${row.name}.log`;
    console.log(`  ${row.name.padEnd(7)} ${ok ? 'healthy' : 'FAILED '}  ${where}`);
  }
}

async function checkWebProxy(ports) {
  try {
    const answer = await fetchJson(loopbackUrl(ports.web, '/api/health'), 10_000);
    return IDENTITY.api.matches(answer) ? null : 'the web origin does not proxy /api to the API';
  } catch (error) {
    return `the web origin's /api proxy failed: ${error.message}`;
  }
}

/** Throws when any process of this rig listens where another machine could reach it (listeners.mjs). */
export function assertLoopbackOnly(rows, origin, listeners = readListeners()) {
  if (!listeners) return say('WARNING: this system has no /proc to read, so the listening addresses were not checked');
  const ports = Object.fromEntries(rows.map(({ name, port }) => [name, port]));
  const problems = exposureProblems(rigListeners(listeners, ports), { publicWeb: Boolean(origin) });
  if (problems.length) throw new Error(`${problems.join('; ')}. Everything the rig started has been stopped.`);
}

/** A public origin exposes the throwaway wallets and the API to the network; say so loudly. */
function warnAboutExposure(origin, ports) {
  say(`WARNING: RIG_PUBLIC_ORIGIN is ${origin}. The web app now listens on every network interface (0.0.0.0:${ports.web}),`);
  say('WARNING: so anyone who can reach that address can use this rig, its API and its throwaway Testnet wallets.');
  say('WARNING: Open Studio at that address too, and unset RIG_PUBLIC_ORIGIN when you are done.');
}

/**
 * --real-wallet and --real-mail touch real accounts, so they exist for Testnet
 * only. Returns the relay settings when real mail is on (the key stays in memory).
 */
function realAccounts(mode, { realWallet, realMail }) {
  if (mode !== 'testnet' && (realWallet || realMail)) {
    throw new Error('--real-wallet and --real-mail work in Testnet mode only: use npm run demo:real, or add --mode testnet');
  }
  if (!realMail) return null;
  const relay = readRelay();
  if (!relay) throw new Error('--real-mail needs the relay settings: run npm run mail:setup first');
  return relay;
}

/**
 * What a person is told about paying an event from USDC in this copy: whether it can be done, on which ledger and where
 * the USDC comes from, and any switch that does nothing here. asked: this launch's switches (config.mjs
 * studioUsdcSwitches). env: the settings actually written, which decide.
 */
export function studioUsdcLines(mode, asked, env) {
  const on = env.STUDIO_USDC_FUNDING === 'true';
  const canPay = (ledger) => `An event can be paid from USDC in this copy, on ${ledger}. A quote holds ${env.STUDIO_USDC_QUOTE_SECONDS} seconds and the price may move ${Number(env.STUDIO_USDC_TOLERANCE_BPS) / 100} %.`;
  const lines = [];
  if (mode !== 'sim') {
    if (on) lines.push(canPay('Stellar Testnet'), 'Open Swap in the app to get test USDC.');
    else if (asked.funding) {
      const why = [env.RIG_REAL_WALLET && '--real-wallet', env.RIG_PUBLIC_ORIGIN && 'RIG_PUBLIC_ORIGIN'].filter(Boolean).join(' or ');
      lines.push(`An event cannot be paid from USDC in this copy: on Stellar Testnet that is only for this computer's own browser with the throwaway wallet, not with ${why}.`);
    }
    if (asked.demo || asked.walletPrompt || !asked.usdcPayouts) lines.push('RIG_STUDIO_USDC_DEMO, RIG_DEV_WALLET_PROMPT and RIG_USDC_PAYOUTS apply to the simulated ledger only; ignored in Testnet mode.');
    return lines;
  }
  if (on) lines.push(canPay('the simulated ledger'));
  else if (asked.demo) lines.push('RIG_STUDIO_USDC_DEMO=1 needs RIG_STUDIO_USDC_FUNDING=1 as well; ignored.');
  const walkthrough = on && asked.demo && !env.RIG_PUBLIC_ORIGIN;
  if (walkthrough) lines.push('Walkthrough: each account the simulated Friendbot creates also holds 250 simulated USDC.');
  // A phone let in with RIG_PUBLIC_ORIGIN cannot reach the simulated Friendbot, so its wallets are given nothing.
  else if (env.SIM_DEMO_USDC === '1') lines.push('Every new throwaway wallet in a browser on this computer starts with 250 simulated USDC.');
  else if (on) lines.push('New wallets start without USDC in this copy.');
  if (on && asked.demo && !walkthrough) lines.push('RIG_STUDIO_USDC_DEMO=1 runs on this machine with the throwaway wallet only; ignored with RIG_PUBLIC_ORIGIN.');
  if (env.USDC_PAYOUTS === 'false') lines.push('RIG_USDC_PAYOUTS=0: the guests of this copy are paid in XLM only.');
  if (env.VITE_DEV_WALLET_PROMPT === 'true') lines.push('The throwaway wallet shows each transaction and asks before it signs.');
  return lines;
}

/** Why the server is given no hash of the keepsake's picture, in words (keepsake-artwork.mjs recordedArtwork). */
const NO_PICTURE = {
  no_picture: "the keepsake's picture is not in this checkout",
  other_picture: "the picture in this checkout is not the keepsake's recorded one",
  no_record: "this checkout has no record of the keepsake's picture",
};

/**
 * What a person is told about the keepsake in this copy (up.mjs --events): whether a host can offer Save as NFT, and in
 * a simulated copy that its ledger is a stand-in. What the ledger of a Testnet copy is, the decision for that start says
 * (keepsake-testnet.mjs). Nothing without the keepsake. env: the settings actually written, which decide.
 * picture: what is known of the picture when the server is given no hash (a test gives its own answer).
 */
export function keepsakeLines(mode, env, picture = recordedArtwork) {
  if (!keepsakeOn(mode, env)) return [];
  const missing = () => {
    const { reason = 'no_record' } = picture();
    return `${NO_PICTURE[reason]} (${reason})`;
  };
  // PASS_NFT=1 in the launching shell without TICKET_EVENTS=1: the pages it belongs to are off.
  const why = env.TICKET_EVENTS !== '1' ? 'the event pages are off (--events switches on both)' : env.PASS_NFT_ARTWORK_SHA256 ? null : missing();
  return [
    why ? `Save as NFT is not offered in this start: ${why}.` : 'Save as NFT is on for this start: in Studio, under Event Mode, a host can offer it to one guest at a time in an event\'s guest list.',
    ...(mode === 'sim' ? ["The keepsake's ledger (nft-sim) is a simulated stand-in on this computer. Nothing of it is on a blockchain."] : []),
  ];
}

function printRealAccounts(realWallet, relay) {
  if (realWallet) say('Real wallet: the throwaway browser wallet is off; sign in with Varial (formerly Freighter) or xBull set to Testnet.');
  if (relay) say(`Real mail: ${relay.allowlist.length} approved inbox(es) receive real email through Resend; mail to anyone else stays in the local inbox.`);
}

/** How to stop this start. Without a /proc (a Mac) rig:down cannot prove what is this copy's, so it is not named there. */
export const stopLine = (session, provable = bootOf() !== null) =>
  session ? `Watch: tmux attach -t ${session}    Stop: npm run rig:down` : `Stop: press Ctrl-C here${provable ? ' (or run npm run rig:down in another terminal)' : ''}`;

function printWelcome(mode, ports, manager, web, logs) {
  console.log(`
NovaGift Studio rig is up (${mode} mode)
  Welcome       ${web}/welcome
  Studio        ${web}/studio/projects
  Mail inbox    ${loopbackUrl(ports.mail, '/')}   (every email the app sends lands here)
  API health    ${loopbackUrl(ports.api, '/api/health')}${mode === 'sim' ? `
  Sim Horizon   ${loopbackUrl(ports.sim, '/')}` : ''}
  Logs          ${logs}/<process>.log
${stopLine(manager.session)}`);
}

/**
 * Starts the rig and resolves once every process answers its health check.
 * Returns { stop, whenAllExited } for the children manager, { stop } for tmux.
 * On any failure it stops what it started (unless keepGoing) and throws.
 * offerUsdc is a person's start (up.mjs --offer-usdc): a host can pay an event from USDC unless a switch says no.
 * events is up.mjs --events in Testnet mode: the event pages, and with a finished setup the keepsake on Stellar Testnet
 * (keepsake-testnet.mjs). A simulated start is asked for the same in the launching shell's environment instead.
 */
export async function startRig({ mode, offset, useTmux = false, quiet = false, keepGoing = false, realWallet = false, realMail = false, noReload = false, offerUsdc = false, events = false, extraEnv = {} }) {
  // Before anything else: a database or a tmux session at this offset that carries another checkout's
  // mark is that checkout's rig. It is not reused and nothing is started beside it.
  const here = rigNames(mode, offset);
  const theirs = foreignDatabaseProblem(here, offset) ?? foreignSessionProblem(here.tmuxSession, offset);
  if (theirs) throw new Error(theirs);
  const origin = publicOrigin();
  const idleCloses = simIdleCloses();
  // RIG_BOUND_GIFTS=1: asked for at each start. A start without it writes the settings without the line again.
  const verifiedNames = verifiedNamesRequested();
  const boundGifts = boundGiftsRequested();
  const studioUsdc = studioUsdcSwitches(process.env, { offered: offerUsdc });
  const relay = realAccounts(mode, { realWallet, realMail });
  const onTestnet = events && mode === 'testnet' ? await testnetEvents({ offset, artwork: passNftArtwork(), origin, realWallet, realMail }) : null;
  await preflight(mode, offset, onTestnet);
  ensurePrivateDir(RIG_DIR);
  if (onTestnet?.on) noteOffset(onTestnet.settings, offset);
  // What this start was asked for, the same for both writes of the settings file: the second adds the ledger file.
  const asked = { origin, realWallet, idleCloses, boundGifts, verifiedNames, studioUsdc, testnetEvents: onTestnet?.settings };
  const envFile = syncEnvFile(mode, offset, asked);
  say(envFile.created ? `Wrote ${rel(envFile.path)} with new random secrets (not printed)` : `Using ${rel(envFile.path)}`);
  let env = loadRigEnv(mode, offset);
  const files = rigFiles(mode, offset);
  for (const dir of [files.logs, resolve(ROOT, files.mailDir)]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  await prepareDatabase(mode, offset, env);
  if (mode === 'sim') {
    const ledgerFile = pairSimLedger(rigNames(mode, offset), { funding: env.STUDIO_USDC_FUNDING === 'true', offset });
    syncEnvFile(mode, offset, { ...asked, ledgerFile });
    if (!idleCloses) say('RIG_SIM_IDLE_CLOSES=0: the simulated ledger closes a ledger only when a transaction lands');
    env = loadRigEnv(mode, offset);
  }
  for (const line of [...studioUsdcLines(mode, studioUsdc, env), ...keepsakeLines(mode, env), ...(onTestnet?.lines ?? [])]) say(line);

  const ports = keepsakePorts(offset, keepsakeOn(mode, env));
  if (origin) warnAboutExposure(origin, ports);
  printRealAccounts(realWallet, relay);
  if (verifiedNames) say('Verified names are on for this run (RIG_VERIFIED_NAMES=1). A start without it switches them off again.');
  if (boundGifts) say('Gifts to a wallet: on for this run (RIG_BOUND_GIFTS=1). A start without it switches them off again.');
  const rows = withIssuerKey(withRelay(processTable(mode, ports, origin), relay), onTestnet?.key);
  const manager = useTmux ? tmuxManager(mode, offset, rows, { realMail: Boolean(relay), noReload }) : childManager(mode, offset, rows, { ...env, ...(noReload ? { RIG_NO_RELOAD: '1' } : {}), ...extraEnv }, quiet);
  say(`Starting ${rows.map((r) => r.name).join(', ')}`);
  const outcomes = await waitForProcesses(rows, manager, mode, ports, env, { eventPages: Boolean(onTestnet) });
  printStatus(outcomes, mode, offset);
  try {
    assertLoopbackOnly(rows, origin);
  } catch (error) {
    await manager.stop();
    throw error;
  }
  const failed = outcomes.filter((o) => !o.ok).map((o) => o.row.name);
  if (failed.length && !keepGoing) {
    await manager.stop();
    throw new Error(`The rig did not start: ${failed.join(', ')} failed. Everything it started has been stopped.`);
  }
  if (!failed.length) {
    const proxyProblem = await checkWebProxy(ports);
    if (proxyProblem) say(`WARNING: ${proxyProblem}`);
  }
  if (quiet) say(`The ${mode} rig is up at ${env.APP_BASE_URL}`);
  else printWelcome(mode, ports, manager, env.APP_BASE_URL, rel(files.logs));
  return manager;
}
