// The stand-in ledger of the keepsake NFT rig (port offset 7850): a local process, no blockchain. inside.mjs calls this
// in the sandbox; start, stop, remove and fresh do nothing outside it.
//   node scripts/pass-nft/sim.mjs start      check that the rig's database is ours, start the stand-in and deploy the
//                                            pilot collection
//   ...                           status     say whether it runs and what it holds
//   ...                           stop       stop it; its state file is kept
//   ...                           remove     stop it and delete its files
//   ...                           fresh      remove, then start: an empty ledger on real time
//   ...                           addresses  print every address in the rig's settings
// journey.mjs and browser.mjs import the `standIn` client below.
import { spawn } from 'node:child_process';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { RIG_DIR, ROOT, rigFiles } from '../rig/lib/config.mjs';
import { ensurePrivateDir, writePrivateFile } from '../rig/lib/private-file.mjs';
import { portFree } from '../rig/lib/probe.mjs';
import { commandOf, stopGroup } from '../rig/lib/processes.mjs';
import { OFFSET, refuseLinkedFolders, requireOwnDatabase } from './ownership.mjs';
import { SIM_PID_FILE, insideSandbox } from './record.mjs';
import { localFetch, networkLine, rigEnv } from './support.mjs';

const PROGRAM = 'scripts/pass-nft/sim-ledger.mjs';
const PID_FILE = SIM_PID_FILE;
const LOG_DIR = rigFiles('sim', OFFSET).logs;
const LOG_FILE = join(LOG_DIR, 'nft-stand-in.log');

const env = rigEnv(); // refuses settings with an address outside this machine
const url = env.PASS_NFT_SIM_URL;
if (!url || new URL(url).hostname !== '127.0.0.1') {
  throw new Error('The rig\'s settings have no loopback stand-in ledger. scripts/pass-nft/outside.mjs writes them.');
}

async function call(path, body) {
  const res = await localFetch(url + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  const answer = await res.json();
  if (!res.ok) throw new Error(`the stand-in ledger answered HTTP ${res.status} for ${path.split('/').slice(0, 3).join('/')}`);
  return answer;
}

/**
 * The stand-in's routes (sim-ledger.mjs). Every __sim route works while it plays offline and is not counted in
 * state().calls; collection, token, transaction and submit are counted there like the app's own calls.
 */
export const standIn = {
  url,
  health: () => call('/health'),
  collection: (name) => call(`/collections/${name}`),
  token: (name, number) => call(`/collections/${name}/tokens/${number}`),
  transaction: (hash) => call(`/tx/${hash}`),
  /** Sends bytes as a stranger could who has them. */
  submit: (xdr) => call('/tx', { xdr }),
  state: () => call('/__sim/state'),
  /** `details`: what a fault needs besides, such as { status } for wrong-tx. */
  fault: (next, count, details = {}) => call('/__sim/faults', { next, ...(count === undefined ? {} : { count }), ...details }),
  /** The next call of this kind (collection, token, send or lookup) waits this many whole seconds. Kept apart from send faults. */
  stall: (kind, seconds) => call('/__sim/faults', { next: 'stall', call: kind, seconds }),
  advance: (advanceSeconds) => call('/__sim/clock', { advanceSeconds }),
  /** Cannot be undone, except by fresh(). */
  forget: (beforeLedger) => call('/__sim/forget', { beforeLedger }),
  transfer: (collection, tokenNumber, to) => call('/__sim/transfer', { collection, tokenNumber, to }),
  issue: (collection, tokenNumber, to) => call('/__sim/issue', { collection, tokenNumber, to }),
  reset: () => call('/__sim/reset', {}),
  deploy: (collection, issuer, baseUri = env.PASS_NFT_BASE_URI) =>
    call('/__sim/collections', { collection, issuer, baseUri, name: 'After Hours', symbol: 'AFTR' }),
};

/** Deploys the pilot collection unless it is already there; refuses one with another issuer or base URI. */
export async function deployPilotCollection() {
  const found = await standIn.collection(env.PASS_NFT_COLLECTION);
  if (!found.exists) {
    await standIn.deploy(env.PASS_NFT_COLLECTION, env.PASS_NFT_ISSUER);
    return 'deployed';
  }
  if (found.issuer !== env.PASS_NFT_ISSUER || found.baseUri !== env.PASS_NFT_BASE_URI) {
    throw new Error('the stand-in holds a collection of this name with another issuer or base URI; run sim.mjs fresh');
  }
  return 'already deployed';
}

/** Where the stand-in keeps its state. `remove` deletes it, so it has to be a plain file directly in this checkout's own .rig folder. */
function stateFile() {
  refuseLinkedFolders();
  const file = resolve(ROOT, env.PASS_NFT_SIM_FILE);
  const found = lstatSync(file, { throwIfNoEntry: false });
  if (dirname(file) !== RIG_DIR || !file.endsWith('.json') || (found && !found.isFile())) {
    throw new Error('the stand-in\'s state file is not a plain file in this checkout\'s .rig folder, so it is neither used nor deleted');
  }
  return file;
}

/** What starts, stops or deletes something here does so in the sandbox only. */
function requireSandbox() {
  if (!insideSandbox()) throw new Error('The rig\'s stand-in ledger is started, stopped and deleted in the sandbox only: use scripts/pass-nft/outside.mjs (README)');
}

/**
 * The pid of our own running stand-in, or null. Pids begin again at 1 in every sandbox, so the pid of a run that was
 * killed can be another program's now: only the command line says whose it is.
 */
function runningPid() {
  if (!existsSync(PID_FILE)) return null;
  const pid = Number(readFileSync(PID_FILE, 'utf8'));
  return Number.isInteger(pid) && pid > 1 && commandOf(pid)?.includes(PROGRAM) ? pid : null;
}

/**
 * Asks whether the rig's database carries this checkout's marker, and stops when it does not. outside.mjs has written
 * the marker; nothing is written here. An error of the database client is not repeated: it names the database.
 */
async function markDatabase() {
  await requireOwnDatabase(env.DATABASE_URL).catch((error) => {
    if (/^The (rig's|ownership record) /.test(error.message)) throw error;
    throw new Error('The rig\'s database did not answer when it was asked whose it is. The stand-in ledger is not started.');
  });
}

async function start() {
  requireSandbox();
  const file = stateFile();
  ensurePrivateDir(RIG_DIR);
  await markDatabase();
  if (runningPid()) {
    console.log(`The stand-in ledger is already running at ${url}; collection ${await deployPilotCollection()}`);
    return;
  }
  const port = Number(env.PASS_NFT_SIM_PORT);
  if (!(await portFree(port))) throw new Error(`port ${port} is used by another program`);
  mkdirSync(LOG_DIR, { recursive: true, mode: 0o700 });
  const log = openSync(LOG_FILE, 'a', 0o600);
  const child = spawn(process.execPath, [PROGRAM], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', log, log],
    // With its controls, which the proofs use. Without a token (the sandbox's environment has none, sandbox.sh), so that
    // standIn.submit can send bytes as a stranger could.
    env: { ...process.env, PASS_NFT_SIM_PORT: String(port), PASS_NFT_SIM_FILE: file, PASS_NFT_SIM_CONTROLS: '1' },
  });
  closeSync(log);
  child.unref();
  writePrivateFile(PID_FILE, `${child.pid}\n`);
  // Deployed the moment it answers. An answer without the collection means a reset network to the server, which
  // would mark the deployment as lost for ever if it had an unfinished request just then.
  const deadline = Date.now() + 15_000;
  let collection = null;
  while (!collection) {
    await pause(20);
    let problem;
    collection = await deployPilotCollection().catch((error) => {
      problem = error;
      return null;
    });
    if (!collection && (child.exitCode !== null || Date.now() > deadline)) {
      await stop();
      throw new Error(`the stand-in ledger did not start (${problem.message}); see .rig/logs/sim-${OFFSET}/nft-stand-in.log`);
    }
  }
  console.log(`The stand-in ledger runs at ${url} (simulation, no blockchain); collection ${collection}`);
}

async function stop() {
  requireSandbox();
  const pid = runningPid();
  if (pid) await stopGroup(pid);
  rmSync(PID_FILE, { force: true });
  console.log(pid ? 'Stopped the stand-in ledger' : 'The stand-in ledger was not running');
}

async function status() {
  if (!runningPid()) {
    console.log('The stand-in ledger is not running');
    process.exitCode = 1;
    return;
  }
  const { latestLedger } = await standIn.health();
  const { exists } = await standIn.collection(env.PASS_NFT_COLLECTION);
  console.log(`The stand-in ledger runs at ${url}; ledger ${latestLedger}; pilot collection ${exists ? 'deployed' : 'missing'}`);
}

/**
 * Deletes the stand-in's own three files, one by one: its state, its pid and its log. They are not scratch of one run,
 * so their names are fixed; stateFile() has made sure that they are in this checkout's own folders.
 */
export async function remove() {
  requireSandbox();
  const file = stateFile();
  await stop();
  rmSync(file, { force: true });
  rmSync(LOG_FILE, { force: true });
  console.log('Removed its state file and log');
}

/**
 * An empty ledger with the pilot collection, whose clock is real time again and which has forgotten nothing. Its clock
 * only ever moves forward, and neither a restart nor /__sim/reset takes that or a loss of memory back. Numbers already
 * used stay used: the database remembers them. A state file of an earlier version is refused at the start; this makes a new one.
 */
export async function fresh() {
  requireSandbox();
  await remove();
  await start();
}

async function addresses() {
  console.error(networkLine());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const action = { start, stop, status, remove, fresh, addresses }[process.argv[2]];
  if (!action) {
    console.error('Usage: sim.mjs start | stop | status | remove | fresh | addresses');
    process.exit(1);
  }
  await action().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
