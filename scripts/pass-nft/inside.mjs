// The one program that sandbox.sh starts: the database's port, the rig's processes as scripts/rig/lib/launcher.mjs starts
// them for mode sim, the stand-in ledger, one proof, and the end of all of it. There is no Docker in here.
//   node scripts/pass-nft/inside.mjs journey|browser|fresh [words for the proof]      started by outside.mjs only (README)
//   node scripts/pass-nft/inside.mjs paint      only the public picture and its record, which the other three need
//   node scripts/pass-nft/inside.mjs testnet "<reference of the approval>" <the highest fee of a mint, in stroops> journey|reconcile <a hash, or none>
//        and the run's ticket on its standard input. The same rig with the app's NFT ledger on Stellar Testnet: no
//        stand-in ledger is started, a listener on this loopback leads to the relay outside (inside-listener.mjs), and
//        the server gets the settings that a finished setup left (testnet-settings.mjs), in memory only.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { constants, existsSync, lstatSync, mkdirSync, readFileSync, readSync, readdirSync, rmSync } from 'node:fs';
import net from 'node:net';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { Keypair } from '@stellar/stellar-sdk';
import { RIG_DIR, ROOT, loopbackUrl, rigFiles, rigNames, rigPorts } from '../rig/lib/config.mjs';
import { migrateDeploy, withPrisma } from '../rig/lib/db.mjs';
import { loadRigEnv } from '../rig/lib/envfile.mjs';
import { friendbotFund, loadAccount } from '../rig/lib/horizon.mjs';
import { ensurePrivateDir } from '../rig/lib/private-file.mjs';
import { waitForIdentity } from '../rig/lib/probe.mjs';
import { processTable, spawnChildren, stopGroup } from '../rig/lib/processes.mjs';
import { clearRunState, writeRunState } from '../rig/lib/runstate.mjs';
import { LEDGER_DIR, assertPairedLedger } from '../rig/lib/sim-ledger.mjs';
import { PICTURE, recordedArtwork } from './artwork-record.mjs';
import { refuseLinkedFolders, requireOwnDatabase } from './ownership.mjs';
import { OFFSET, SIM_PID_FILE, SOCKET_FILE, insideSandbox } from './record.mjs';

const PORTS = rigPorts(OFFSET);
const FILES = rigFiles('sim', OFFSET);
const LOGS = relative(ROOT, FILES.logs);
const HERE = 'scripts/pass-nft';
const HEALTH_TIMEOUT_MS = 180_000; // the launcher's, which does not export it

/** One line, and of an absolute path only the last name after two folders or more: what comes before can be a user's name. */
export const plain = (text) => String(text).split(/\s*\n\s*/).filter(Boolean).join(' | ')
  .replace(/(?:file:\/\/|(?<![\w.:/-]))(?:(?:\/[^\s/'"`]+){2,}(\/[^\s/'"`]+)|(?:\/[^\s/'"`]+){2})/g, '…$1');
const say = (text) => console.log(`inside · ${plain(text)}`);

const rig = []; // the rig's processes, as spawnChildren answers them
let relay = null; // the thread that passes the database's connections on
let current = null; // sim.mjs or the proof, while it runs
let ledgerListener = null; // `testnet` only: the address in here that leads to the relay outside
let standInAsked = false;
let ending = false; // from here on nothing more is started
let interrupt; // ends the run from outside its steps: a signal, or an error nobody caught
const interrupted = new Promise((_, reject) => (interrupt = reject));
const goOn = () => { if (ending) throw new Error('The run is ending, so nothing more is started'); };

/** Step 2. Runs in a thread of its own: migrateDeploy keeps the main thread still while it needs the database. */
function passConnections() {
  net.createServer((caller) => {
    const database = net.connect(SOCKET_FILE);
    caller.pipe(database).pipe(caller);
    for (const end of [caller, database]) end.on('error', () => { caller.destroy(); database.destroy(); });
  }).listen(PORTS.db, '127.0.0.1', () => parentPort.postMessage('open'));
}

/** Runs one node program. Answers its exit code and what it said, or lets it write to the terminal (`shown`). */
function program(words, { shown = false, last = false } = {}) {
  if (!last) goOn();
  const out = shown ? 'inherit' : 'pipe';
  const child = spawn(process.execPath, words, { cwd: ROOT, detached: true, stdio: ['ignore', out, out] }); // a group of its own, for stopGroup
  const said = [];
  if (!shown) for (const stream of [child.stdout, child.stderr]) createInterface({ input: stream }).on('line', (line) => said.push(line));
  if (!last) current = child;
  return new Promise((done, failed) => {
    child.once('error', failed);
    child.once('close', (code) => {
      if (current === child) current = null;
      if (ending && !last) failed(new Error('Stopped with the run')); // so that no step goes on after it
      else done({ code: code ?? 1, said });
    });
  });
}

/**
 * Half-written copies of four files, and of nothing else. Each of the four is written as `<name>.<process id>.tmp` and
 * then renamed (writePrivateFile), and that writer refuses a temporary name that exists. Process ids repeat in every
 * sandbox, so what a killed run left of one of them would stop the next writer of the same file. The four: the run
 * state (runstate.mjs), the stand-in's process id (sim.mjs), the picture and its record (render-artwork.mjs). The
 * picture itself does not end like that, so the tracked one is never among them.
 */
function clearLeftovers() {
  for (const file of [FILES.run, SIM_PID_FILE, join(RIG_DIR, 'pass-nft-artwork.json'), join(ROOT, PICTURE)]) {
    const folder = dirname(file);
    if (!existsSync(folder)) continue;
    const leftover = leftoverOf(file);
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (entry.isFile() && leftover(entry.name)) rmSync(join(folder, entry.name));
    }
  }
}

/** Answers for a name whether it is `<this file's name>.<digits>.tmp`: the temporary name of this one file and of no other. */
export function leftoverOf(file) {
  const start = `${basename(file)}.`;
  return (name) => name.startsWith(start) && /^\d+\.tmp$/.test(name.slice(start.length));
}

/** Step 4, as pairSimLedger in launcher.mjs. */
async function pairLedger(env) {
  if (!env.SIM_LEDGER_FILE) throw new Error('The settings name no ledger file. outside.mjs writes them');
  const [{ deposits }] = await withPrisma(env.DATABASE_URL, (prisma) => prisma.$queryRawUnsafe('SELECT count(*)::int AS deposits FROM "EventDeposit"'));
  try {
    assertPairedLedger({ database: rigNames('sim', OFFSET).database, ledgerExists: existsSync(resolve(ROOT, env.SIM_LEDGER_FILE)), deposits });
  } catch { // its own words advise a command that acts on another rig
    throw new Error('The database holds deposits but its simulated ledger file is gone (README, "Start over")');
  }
  ensurePrivateDir(LEDGER_DIR);
}

/** What is in a plain file. A link in its place is an error, not a way elsewhere. */
function plainFile(file) {
  if (!lstatSync(file).isFile()) throw new Error('A link or no plain file');
  return readFileSync(file, { flag: constants.O_RDONLY | constants.O_NOFOLLOW });
}

/**
 * Whether the picture in this checkout is a recorded one and the one that the settings name. Which record counts is the
 * launcher's rule (passNftArtwork in scripts/rig/lib/envfile.mjs): the tracked record when the picture is the one that
 * it names, whatever .rig holds, and otherwise the record that `run paint` wrote into .rig. The picture is a plain file
 * either way. `root` is another folder than this checkout only in the test.
 */
export function pictureFits(env, root = ROOT) {
  try {
    const picture = createHash('sha256').update(plainFile(join(root, PICTURE))).digest('hex');
    let recorded = recordedArtwork(root).sha256;
    if (!recorded) {
      const { file, sha256 } = JSON.parse(plainFile(join(root, '.rig', 'pass-nft-artwork.json')));
      if (file === PICTURE) recorded = sha256;
    }
    return recorded === picture && env.PASS_NFT_ARTWORK_SHA256 === picture;
  } catch {
    return false; // the picture, or the one record that is left, is missing, a link or unreadable: the same answer
  }
}

/** Step 6. Nothing is painted here. */
function requirePicture(env) {
  if (!pictureFits(env)) throw new Error('The public picture is missing or is not the recorded one. Where git tracks it, put the tracked one back (README, "Before the first run"). Otherwise run this first: node scripts/pass-nft/outside.mjs run paint');
}

/** As prepareDistribution in launcher.mjs for mode sim. The account's address comes from a setting and is not printed. */
async function prepareDistribution(env) {
  const horizon = loopbackUrl(PORTS.sim);
  const account = Keypair.fromSecret(env.DISTRIBUTION_SECRET).publicKey();
  if (await loadAccount(horizon, account)) return say('the distribution account exists on the simulated ledger');
  await friendbotFund(`${horizon}/friendbot`, account, { attempts: 3, baseDelayMs: 500 });
  return say('the distribution account is funded by the simulated Friendbot');
}

/**
 * Step 7. The environment and the run state are those of childManager in launcher.mjs. `apiOnly` is given to the API
 * and to no other process of the rig (`testnet` only: the issuer's key).
 */
async function startRig(env, apiOnly = null) {
  goOn();
  const table = processTable('sim', PORTS, null);
  const rows = apiOnly ? table.map((row) => (row.name === 'api' ? { ...row, extraEnv: apiOnly } : row)) : table;
  rig.push(...spawnChildren(rows, { ...process.env, ...env, RIG_PORT_OFFSET: String(OFFSET) }, {
    logDir: FILES.logs,
    quiet: true, // their output goes to the log files only
    onExit: ({ name, exitCode }) => { if (!ending) say(`${name} exited (${exitCode}); see ${LOGS}/${name}.log`); }, // no failure by itself
  }));
  writeRunState('sim', {
    mode: 'sim', offset: OFFSET, root: ROOT, manager: 'children', launcherPid: process.pid, startedAt: new Date().toISOString(),
    // With each process's start and group, as the launcher records them: rig:down signals nothing without them.
    processes: rig.map(({ name, pid, start, group, marker, port }) => ({ name, pid, start, group, marker, port })),
  }, OFFSET);
  const failed = await Promise.all(rig.map(async (entry) => {
    const { name, port, identity } = entry;
    try {
      await waitForIdentity(port, identity, { timeoutMs: HEALTH_TIMEOUT_MS, isAlive: () => !entry.exited });
      if (name === 'sim') await prepareDistribution(env);
      say(`${name.padEnd(7)} healthy`);
      return null;
    } catch (error) {
      if (!ending) say(`${name.padEnd(7)} FAILED   ${error.message}; see ${LOGS}/${name}.log`);
      return name;
    }
  }));
  if (failed.some(Boolean)) throw new Error(`The rig did not start: ${failed.filter(Boolean).join(', ')} failed`);
}

/**
 * `testnet`: the run's ticket, read from the standard input up to its end, or null. What was there instead is not said.
 * The launcher writes it and ends the input before this program exists; should the input say "not yet" all the same,
 * it is asked again, every ten milliseconds for at most five seconds, and what was read before is kept.
 * (As in first-contact-inside.mjs, which is left as it was rehearsed and does not export it.)
 */
function readTicket() {
  const bytes = Buffer.alloc(128);
  const wait = new Int32Array(new SharedArrayBuffer(4));
  let size = 0;
  for (let turn = 0; turn < 500; turn += 1) {
    let got;
    try {
      got = readSync(0, bytes, size, bytes.length - size, null);
    } catch (error) {
      if (error.code !== 'EAGAIN') return null;
      Atomics.wait(wait, 0, 0, 10);
      continue;
    }
    if (got === 0) break; // the end of the input
    size += got;
    if (size === bytes.length) return null; // more than a ticket
  }
  const given = bytes.subarray(0, size).toString('utf8').trim();
  return /^[0-9a-f]{64}$/.test(given) ? given : null;
}

/**
 * Steps 7 and 8 of `testnet`, on the rig's settings as they were checked before. The server's NFT settings are put over
 * them in memory: the settings file stays what it is, and it is read-only in here. The setup is read first, so that one
 * that is not finished starts no process of the rig. The modules are loaded here and not at the top, so that no other
 * proof depends on them.
 */
async function onStellarTestnet(settings, [approval, maxFeeStroops, kind, expectHash], ticket) {
  const { holdsAKey, issuerSettings, onTestnet, readSetup } = await import('./testnet-settings.mjs');
  const { openInsideListener } = await import('./inside-listener.mjs');
  const { RUN_LIMITS } = await import('./reads-relay.mjs');
  if (!RUN_LIMITS) throw new Error('The relay has no limits for a long run (RUN_LIMITS). Nothing is started');
  const setup = readSetup();
  goOn();
  ledgerListener = await openInsideListener({ ticket, limits: RUN_LIMITS });
  // The system chose its port. The database's port is taken already; the web server's is the other one it could choose.
  if (Object.values(PORTS).includes(Number(new URL(ledgerListener.url).port))) throw new Error('The system gave the listener a port that the rig needs. Start the run again');
  const { shared } = setup.serverSettings({ rpcUrl: ledgerListener.url, approval, maxFeeStroops });
  if (kind === 'reconcile') {
    // The run that only reads. No key is read here, and none could be: the folder that this sandbox is shown holds the
    // state file alone (the launcher outside made it so), which is asked before any process of the rig starts. The
    // feature is off: the server's own pass looks up and records what became of earlier requests, and prepares, signs
    // and sends nothing (workConfig in config.ts).
    if (holdsAKey()) throw new Error('The run that only reads was shown a state folder with a key file in it. Nothing is started');
    await startRig({ ...onTestnet(settings, setup, shared), PASS_NFT: '0', PASS_NFT_RECONCILE: '1', PASS_NFT_SWEEP: '1' });
    say(`the server only looks up earlier requests on Stellar Testnet, collection ${setup.collection}; no key file is in this sandbox, and no stand-in ledger is started; starting testnet-reconcile.mjs`);
    return (await program(['--import', 'tsx', `${HERE}/testnet-reconcile.mjs`, expectHash], { shown: true })).code;
  }
  // A journey. The issuer's key is read here, for the API process alone; the recipient's is read by the journey itself.
  await startRig(onTestnet(settings, setup, shared), issuerSettings(setup));
  say(`the app's NFT ledger is Stellar Testnet, collection ${setup.collection}, and no stand-in ledger is started; starting testnet-journey.mjs`);
  // The proof reads the recipient's key itself, from the same directory. No key is among these words or in its settings.
  return (await program(['--import', 'tsx', `${HERE}/testnet-journey.mjs`, ledgerListener.url, approval], { shown: true })).code;
}

/** Steps 2 to 8. Answers the proof's exit code. */
async function run(proof, words, ticket) {
  refuseLinkedFolders();
  relay = new Worker(new URL(import.meta.url));
  relay.on('error', interrupt);
  await once(relay, 'message');
  // The sandbox starts this program for the pilot (PASS_NFT=1 in sandbox.sh): the pilot's settings, whatever the file says.
  const settings = loadRigEnv('sim', OFFSET, undefined, { pilotAsked: process.env.PASS_NFT === '1' });
  await requireOwnDatabase(settings.DATABASE_URL); // before anything is written into it, the migration included
  migrateDeploy(settings); // Prisma's own program and its own connection: it cannot share the one that has just looked
  await requireOwnDatabase(settings.DATABASE_URL); // so the same is asked again behind it: this checkout's, before and after
  await pairLedger(settings);
  say('the database is this checkout\'s own and has every migration');
  for (const folder of [FILES.logs, resolve(ROOT, FILES.mailDir)]) mkdirSync(folder, { recursive: true, mode: 0o700 });
  clearRunState('sim', OFFSET);
  clearLeftovers();
  requirePicture(settings);
  if (proof === 'testnet') return onStellarTestnet(settings, words, ticket);
  await startRig(settings);
  standInAsked = true;
  const standIn = await program([`${HERE}/sim.mjs`, proof === 'fresh' ? 'fresh' : 'start']);
  if (standIn.code) {
    standIn.said.forEach((line) => say(line));
    throw new Error('The stand-in ledger did not start');
  }
  say(`the stand-in ledger runs${proof === 'fresh' ? ' and is empty' : `; starting ${proof}.mjs`}`);
  if (proof === 'fresh') return 0;
  return (await program(['--import', 'tsx', `${HERE}/${proof}.mjs`, ...words], { shown: true })).code;
}

/** `run paint`: the painter alone, and its exit code. Nothing else is started, so there is nothing to stop after it. */
async function paint() {
  try {
    refuseLinkedFolders();
    clearLeftovers();
    return (await program([`${HERE}/render-artwork.mjs`], { shown: true })).code;
  } catch (error) {
    say(`STOPPED: ${error.message}`);
    return 1;
  }
}

/** Step 9. One thing that cannot be stopped is named and does not keep the others from being stopped. */
async function stopEverything(ended) {
  ending = true;
  const stopped = [];
  const stop = async (what, work) => {
    try {
      await work();
      stopped.push(what);
    } catch (error) {
      say(`NOTE: ${what} was not stopped: ${error.message}`);
    }
  };
  if (current) await stop('the program that still ran', () => stopGroup(current.pid)); // first: it uses all the others
  if (standInAsked) await stop('the stand-in', async () => { if ((await program([`${HERE}/sim.mjs`, 'stop'], { last: true })).code) throw new Error('sim.mjs stop failed'); });
  await Promise.all(rig.filter(({ exited }) => !exited).map(({ name, pid }) => stop(name, () => stopGroup(pid))));
  await stop('the run state', () => clearRunState('sim', OFFSET));
  if (ledgerListener) await stop('the way to the ledger', () => ledgerListener.close()); // after the API, which uses it
  if (relay) await stop('the relay', () => relay.terminate());
  say(`${ended}; stopped or cleared: ${stopped.join(', ')}`);
}

async function main([proof, ...words]) {
  if (process.env.PASS_NFT_SANDBOX !== '1' || !insideSandbox() || !['journey', 'browser', 'fresh', 'paint', 'testnet'].includes(proof)) {
    say('STOPPED: this runs only in the sandbox, for journey, browser, fresh, paint or testnet: node scripts/pass-nft/outside.mjs run <one of them> (README)');
    return 1;
  }
  if (proof === 'paint') return paint(); // a signal ends this program at once, and the painter with the sandbox
  const ticket = proof === 'testnet' ? readTicket() : null; // before anything else is started
  if (proof === 'testnet' && (ticket === null || words.length !== 4 || !['journey', 'reconcile'].includes(words[2]) || !/^(?:none|[0-9a-f]{64})$/.test(words[3]))) {
    say('STOPPED: testnet takes the reference of the approval, the highest fee, journey or reconcile and a hash or none, and the run\'s ticket on the standard input');
    return 1;
  }
  process.stdout.on('error', () => {}); // a closed terminal must not keep step 9 from happening
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => interrupt(new Error(`${signal} received`)));
  process.on('uncaughtException', interrupt);
  let code = 1;
  let ended = 'no proof ran to its end';
  try {
    code = await Promise.race([run(proof, words, ticket), interrupted]);
    ended = proof === 'fresh' ? 'no proof was asked for' : `the proof ended with ${code}`;
  } catch (error) {
    say(`STOPPED: ${error.message}`);
  }
  await stopEverything(ended);
  return code;
}

if (!isMainThread) passConnections();
else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(await main(process.argv.slice(2)));
