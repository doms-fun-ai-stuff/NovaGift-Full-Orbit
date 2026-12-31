// What the scripts of this folder share: the one way to make a request, the first check, the watch on connections, the
// guarded browser, results without private values, locks held in the database, and extra API and web processes. The
// rig's own processes are never touched; whatever is started here is stopped by the script that started it. What may
// be removed is decided in ownership.mjs. It can be loaded outside the sandbox, for its test; firstCheck stops there.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { ROOT, loopbackUrl, rigFiles, rigPorts } from '../rig/lib/config.mjs';
import { addressesOf, loadRigEnv, parseEnvFile, refuseOutsideAddresses } from '../rig/lib/envfile.mjs';
import { IDENTITY, portFree, waitForIdentity } from '../rig/lib/probe.mjs';
import { readSimIssuer } from '../rig/with-sim-usdc.mjs';
import { OFFSET, inOwnDatabase, refuseLinkedFolders } from './ownership.mjs';
import { insideSandbox } from './record.mjs';

if (process.env.NOVAGIFT_PASS_NFT !== '1' || process.env.RIG_PORT_OFFSET !== String(OFFSET)) {
  throw new Error('Run this through scripts/pass-nft/outside.mjs (scripts/pass-nft/README.md)');
}
const files = rigFiles('sim', OFFSET);
const ports = rigPorts(OFFSET);
const STAND_IN_PORT = 24090 + OFFSET; // 31940
const EXTRA_API_PORT = ports.api + 1; // 31851
const EXTRA_WEB_PORT = ports.web + 1; // 33024

export const LOGS = files.logs;
export const EXTRA_API_LOG = join(LOGS, 'nft-second-api.log');
export const EXTRA_WEB = loopbackUrl(EXTRA_WEB_PORT);

/** Every failure of these scripts reads like this. The words never hold a private value. */
export function check(ok, what) {
  if (!ok) throw new Error(`Check failed at ${what}`);
}

/** Waits for a value that is not empty. */
export async function until(what, read, { timeoutMs = 60_000, everyMs = 400 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    check(Date.now() < deadline, `${what} (waited ${Math.round(timeoutMs / 1000)} s)`);
    await sleep(everyMs);
  }
}

// ---------------------------------------------------------------- nothing leaves this machine

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);
const realFetch = globalThis.fetch;

/** Whether a page or a script may ask this address. Anything that is not http or a websocket (data:, blob:) leaves nothing. */
function staysHere(address) {
  if (!URL.canParse(address)) return false;
  const { protocol, hostname } = new URL(address);
  return !/^(https?|wss?):$/.test(protocol) || LOOPBACK.has(hostname);
}

/** The one way to make a request in this folder: to this machine only, and a redirect is an error. */
export async function localFetch(input, init = {}) {
  const address = typeof input === 'string' || input instanceof URL ? String(input) : input.url;
  check(/^https?:/.test(address) && staysHere(address), 'a request that would leave this machine');
  return realFetch(input, { ...init, redirect: 'error' });
}

/** The fixtures shared with other rigs call fetch themselves. From here on that is localFetch, for them too. */
export function onlyThisMachine() {
  globalThis.fetch = localFetch;
}

let settings;
/** The rig's settings. Refused when the file itself, or the pilot's settings made from it, name an address elsewhere. */
export function rigEnv() {
  if (!settings) {
    check(existsSync(files.env), 'the settings of the rig exist (outside.mjs writes them, see scripts/pass-nft/README.md)');
    refuseOutsideAddresses(parseEnvFile(files.env));
    // In the sandbox this is a program of the pilot (PASS_NFT=1 there): the pilot's settings, whatever the file says.
    settings = loadRigEnv('sim', OFFSET, undefined, { pilotAsked: process.env.PASS_NFT === '1' });
  }
  return settings;
}

/** Every address in the settings with the names that hold it. Never a credential, a path or any other value. */
export function networkLine() {
  const names = new Map();
  for (const { name, address } of addressesOf(rigEnv())) names.set(address, [...(names.get(address) ?? []), name]);
  return `NETWORK · only this machine: ${[...names].map(([address, by]) => `${address} (${by.join(', ')})`).join('; ')}`;
}

/** Each of these could send a request of the server somewhere else. Neither the sandbox nor the settings file sets one. */
const COULD_LEAD_AWAY =
  /^(https?_proxy|all_proxy|NODE_USE_ENV_PROXY|REFLECTOR_(URL|FALLBACK_URLS)|STELLAR_RPC_URL|MERCURY_URL|LAUNCHTUBE_URL)$/i;

/**
 * Before anything else: a stop outside the sandbox, then one line with every address, and a stop when one of them is
 * not on this machine, or when a folder that is written to leads out of this checkout.
 */
export function firstCheck() {
  check(insideSandbox(), 'this runs in the sandbox (start it with scripts/pass-nft/outside.mjs, see scripts/pass-nft/README.md)');
  refuseLinkedFolders();
  const env = rigEnv();
  const inherited = Object.keys(process.env).filter((name) => COULD_LEAD_AWAY.test(name) && process.env[name]);
  check(!inherited.length, `no inherited setting can send a request elsewhere (${inherited.join(', ')})`);
  check(env.PASS_NFT === '1' && env.PASS_NFT_LEDGER === 'simulated', 'the ledger is the stand-in');
  check(env.PASS_NFT_SWEEP === '0', 'the rig\'s own API has no background sweep');
  const stored = parseEnvFile(files.env);
  const stale = Object.keys(env).filter((name) => /^(VITE_)?PASS_NFT/.test(name) && stored[name] !== env[name]);
  check(!stale.length, `the rig was started with the settings of today: end this run and start it again (${stale.join(', ')})`);
  console.log(networkLine());
}

/** An answer of the operating system that may be gone the next moment. */
function glimpse(read, otherwise) {
  try {
    return read();
  } catch {
    return otherwise;
  }
}

const LISTENING = '0A';

/** "0100007F:1F90" of /proc/net/tcp: each group of 8 digits is one 32-bit word with its bytes in reverse. */
function endpoint(field) {
  const [hex, port] = field.split(':');
  const bytes = hex.match(/.{8}/g).flatMap((word) => word.match(/../g).reverse().map((pair) => Number.parseInt(pair, 16)));
  const mapped = bytes.length === 16 && bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 255 && bytes[11] === 255;
  const v4 = bytes.length === 4 ? bytes : mapped ? bytes.slice(12) : null;
  const nowhere = bytes.every((byte) => byte === 0);
  const local = nowhere || (v4 ? v4[0] === 127 : bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1);
  const host = v4 ? v4.join('.') : `[${hex.toLowerCase()}]`;
  return { port: Number.parseInt(port, 16), local, text: `${host}:${Number.parseInt(port, 16)}` };
}

/** The rows of /proc/net/tcp or tcp6. */
export const rowsOf = (text) =>
  text
    .split('\n')
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts.length > 9)
    .map(([, here, there, state, , , , , , inode]) => ({ here: endpoint(here), there: endpoint(there), state, inode }));

const connections = () => ['/proc/net/tcp', '/proc/net/tcp6'].flatMap((file) => rowsOf(glimpse(() => readFileSync(file, 'utf8'), '')));

/**
 * The rows that leave this machine. `shown`: the one connection of the watch's self-check, named by its two ports; it
 * stays here and is treated as if it left, so that it goes the whole way a real one would go.
 */
export const leavingFrom = (table, shown = null) =>
  table.filter(({ here, there, state, inode }) => {
    if (state === LISTENING || inode === '0') return false; // '0': already closed, nobody has it any more
    return !there.local || (shown !== null && here.port === shown.here && there.port === shown.there);
  });

/** pid -> { parent, group } of everything that runs. */
function processes() {
  const all = new Map();
  for (const name of readdirSync('/proc')) {
    if (!/^\d+$/.test(name)) continue;
    const stat = glimpse(() => readFileSync(`/proc/${name}/stat`, 'utf8'), '');
    if (!stat) continue;
    const [, parent, group] = stat.slice(stat.lastIndexOf(')') + 2).split(' ').map(Number); // after "(name) "
    all.set(Number(name), { parent, group });
  }
  return all;
}

function withDescendants(all, roots) {
  const found = new Set(roots);
  for (let before = 0; before !== found.size; ) {
    before = found.size;
    for (const [pid, { parent }] of all) if (found.has(parent)) found.add(pid);
  }
  return found;
}

const socketsOf = (pid) =>
  glimpse(() => readdirSync(`/proc/${pid}/fd`), []).flatMap((fd) => {
    const target = glimpse(() => readlinkSync(`/proc/${pid}/fd/${fd}`), '');
    return /^socket:\[(\d+)\]$/.exec(target)?.[1] ?? [];
  });

/**
 * The other half of underWatch, in a thread of its own so that no measurement waits for it. Four times a second it reads
 * the table of TCP connections and looks for one of the rig's processes at the end of a connection that leaves this
 * machine: whoever listens on a port of the rig, the script that is running, and everything any of them started.
 * The database is left out: it is outside the sandbox, behind the one socket file, which is no TCP connection.
 */
function watch({ self, listeners, required }) {
  const outside = new Set();
  const found = new Set();
  const strangers = new Set(); // sockets of other programs on this machine, looked at once
  let watched = new Map(); // pid -> what it is
  let samples = 0;
  let lookedAt = 0;
  let shown = null; // the connection of the self-check, while that is under way

  const look = (table) => {
    lookedAt = Date.now();
    const all = processes();
    const own = withDescendants(all, [self]);
    const by = new Map(table.filter(({ state, here }) => state === LISTENING && listeners[here.port]).map((row) => [row.inode, listeners[row.here.port]]));
    watched = new Map([...own].map((pid) => [pid, 'this script']));
    for (const pid of all.keys()) {
      const name = socketsOf(pid).map((inode) => by.get(inode)).find(Boolean);
      if (!name) continue;
      found.add(name);
      // A process of the rig may have a wrapper beside it, in the same process group.
      const group = own.has(pid) ? [pid] : [...all].filter(([, other]) => other.group === all.get(pid).group).map(([other]) => other);
      for (const member of withDescendants(all, group)) watched.set(member, name);
    }
  };

  const timer = setInterval(() => {
    const table = connections();
    samples += 1;
    if (Date.now() - lookedAt > 5000) look(table);
    const leaving = leavingFrom(table, shown).filter(({ inode }) => !strangers.has(inode));
    if (!leaving.length) return;
    look(table);
    const owners = new Map([...watched].flatMap(([pid, name]) => socketsOf(pid).map((inode) => [inode, name])));
    for (const { there, inode } of leaving) {
      if (owners.has(inode)) outside.add(`${owners.get(inode)} to ${there.text}`);
      else strangers.add(inode);
    }
    if (shown && outside.size) {
      // Everything seen so far goes back. Anything besides the one that was shown stops the run (selfCheck).
      parentPort.postMessage({ kind: 'shown', outside: [...outside] });
      outside.clear();
      shown = null;
    }
  }, 250);

  parentPort.on('message', (message) => {
    if (message.kind === 'show') {
      shown = message;
      return;
    }
    clearInterval(timer);
    parentPort.postMessage({ kind: 'seen', samples, outside: [...outside], missing: required.filter((name) => !found.has(name)) });
  });
}

/**
 * The watch is a detection, so it has to show that it detects. One deliberate connection of this script to the rig's
 * own API is treated as one that leaves this machine: the watch must find it in the system's table, find out whose it
 * is, and report exactly that one. Otherwise the run stops here, before anything else is done.
 */
async function selfCheck(watcher, next) {
  const socket = connect({ host: '127.0.0.1', port: ports.api });
  try {
    await once(socket, 'connect');
    socket.on('error', () => {}); // the API may close a connection that says nothing
    const answer = next('shown');
    watcher.postMessage({ kind: 'show', here: socket.localPort, there: ports.api });
    const seen = await Promise.race([answer, sleep(8000, null, { ref: false })]);
    const wanted = `this script to 127.0.0.1:${ports.api}`;
    const got = seen ? seen.outside.join(', ') : 'nothing';
    check(got === wanted, `the watch on connections reports exactly the one connection it is shown (it reported ${got})`);
    console.log(`WATCHER · works: it was shown one connection, ${wanted}, as if that left this machine, and reported exactly that one`);
  } finally {
    socket.destroy();
  }
}

/** What the watch saw in this run, for checks.json. */
let watchedConnections = 'not watched';

/**
 * Shows that the watch works, then runs something while the connections of the rig's processes are sampled, and says in
 * one line what was seen. One connection outside, no sample at all, or a process of the rig that could not be found
 * makes the run fail.
 */
export async function underWatch(run) {
  const listeners = {
    [ports.api]: 'api', [ports.worker]: 'worker', [ports.scheduler]: 'scheduler', [ports.mail]: 'mail', [ports.sim]: 'horizon',
    [ports.web]: 'web', [STAND_IN_PORT]: 'stand-in', [EXTRA_API_PORT]: 'second api', [EXTRA_WEB_PORT]: 'second web',
  };
  const required = ['api', 'worker', 'scheduler', 'mail', 'horizon', 'web', 'stand-in'];
  const watcher = new Worker(new URL('./support.mjs', import.meta.url), {
    execArgv: [],
    workerData: { watch: { self: process.pid, listeners, required } },
  });
  watcher.on('error', () => {}); // it has stopped then; `ended` says so
  const ended = new Promise((resolve) => watcher.once('exit', () => resolve(null)));
  /** The watch's next message of this kind, or null when it has stopped by itself. */
  const next = (kind) => {
    const heard = new Promise((resolve) => {
      watcher.on('message', (message) => {
        if (message.kind === kind) resolve(message);
      });
    });
    return Promise.race([heard, ended]);
  };
  try {
    await selfCheck(watcher, next);
    watcher.unref();
    await run();
  } finally {
    watcher.ref();
    const answer = next('seen');
    watcher.postMessage({ kind: 'stop' });
    const seen = await answer;
    await watcher.terminate();
    const good = seen && seen.samples > 0 && !seen.missing.length && !seen.outside.length;
    if (!good) process.exitCode = 1;
    if (!seen) console.log('NETWORK · FAIL · the watch on connections stopped by itself');
    else if (seen.outside.length) console.log(`NETWORK · FAIL · connections outside 127.0.0.1: ${seen.outside.join(', ')} (${seen.samples} samples)`);
    else if (!good) console.log(`NETWORK · FAIL · not everything could be watched (${seen.samples} samples; not found: ${seen.missing.join(', ')})`);
    else console.log(`NETWORK · no connection outside 127.0.0.1 was seen from the rig's processes (${seen.samples} samples)`);
    watchedConnections = seen ?? 'the watch stopped by itself';
  }
}

// ---------------------------------------------------------------- the browser

/** Playwright fetches nothing by itself; without a browser it fails with a page of advice. One sentence instead. */
async function installed(starting) {
  try {
    return await starting;
  } catch (error) {
    check(!/Executable doesn't exist/i.test(error.message), 'Playwright\'s browser, installed already (nothing here downloads one)');
    throw error;
  }
}

/** Exactly these values. The same call without a speed changes nothing, and neither does Playwright's offline switch. */
const ONLINE = { offline: false, latency: 0, downloadThroughput: 1e9, uploadThroughput: 1e9 };

/**
 * Tells a page that it is online. The sandbox has no network device, and Chromium then calls itself offline
 * (navigator.onLine is false). The door page pauses while that is so, by its own safety rule, and the guest's page asks
 * for no news. This is an arrangement of the proof, not of the product: nothing of the pages is changed.
 * It is said again at each new address, because a page may lose it when another document takes its place.
 */
async function tellOnline(context, page) {
  const devtools = await context.newCDPSession(page); // never detached: that would take it back
  const tell = () => devtools.send('Network.emulateNetworkConditions', ONLINE);
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) tell().catch(() => {}); // the page may be gone by then
  });
  await tell();
}

/** For the moments that depend on it: tellOnline has reached this page. */
export const isOnline = (page) =>
  until('this page is told it is online (the sandbox has no network device)', () => page.evaluate(() => navigator.onLine), {
    timeoutMs: 3000,
    everyMs: 100,
  });

/**
 * A browser that reaches this machine only. Every context it opens, also one opened by a shared fixture, cuts off any
 * other request, and `outside` keeps the hosts that were asked for: one of them fails the run. No name but localhost
 * resolves in it at all, whoever asks. Every page in it is told that it is online: one that a proof opens before the
 * proof gets it, one that opens by itself as soon as we hear of it.
 */
export async function openBrowser(chromium, { args = [] } = {}) {
  const browser = await installed(
    chromium.launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost', ...args] })
  );
  const outside = new Set();
  const note = (address) => {
    if (!staysHere(address)) outside.add(URL.canParse(address) ? new URL(address).host : 'unreadable');
  };
  const open = browser.newContext.bind(browser);
  browser.newContext = async (options) => {
    const context = await installed(open(options));
    context.on('request', (request) => note(request.url()));
    context.on('page', (page) => page.on('websocket', (socket) => note(socket.url())));
    // The first route set is the last one asked, so a page's own rules still come before this one.
    await context.route(/^https?:/, (route) => (staysHere(route.request().url()) ? route.fallback() : route.abort()));
    const told = new WeakMap(); // page -> its one tellOnline
    const online = (page) => {
      if (!told.has(page)) told.set(page, tellOnline(context, page));
      return told.get(page);
    };
    context.on('page', (page) => online(page).catch(() => {}));
    const newPage = context.newPage.bind(context);
    context.newPage = async () => {
      const page = await newPage();
      await online(page);
      return page;
    };
    return context;
  };
  return { browser, outside };
}

/** One line about what the pages asked for; a request elsewhere fails the run, although it was cut off. */
export function pagesStayedHere(outside) {
  if (!outside.size) {
    console.log('NETWORK · no page asked for anything outside this machine');
    return;
  }
  process.exitCode = 1;
  console.log(`NETWORK · FAIL · cut off, but pages asked for ${[...outside].join(', ')}`);
}

// ---------------------------------------------------------------- results

/** Why something failed, in words that cannot hold a private value, and where in our scripts, innermost first. */
export function reasonOf(error) {
  const text = String(error?.message ?? '').split('\n')[0];
  const ours = /^(Check failed at|The rig's|The ownership record) |returned HTTP \d+ \([\w -]+\)$/.test(text);
  const places = [...String(error?.stack).matchAll(/(?:journey|browser|door|support|ownership|sim|render-artwork)\.mjs:\d+/g)].map(([place]) => place).slice(0, 4);
  const what = ours ? text : `${error?.name ?? 'Error'} ${error?.code ?? ''}`.trim();
  return places.length ? `${what} [${places.join(', ')}]` : what;
}

// ---------------------------------------------------------------- a page's script errors

/** The kinds of script error that are named as they are. A page can give an error any name: another one is "another kind". */
const ERROR_KINDS = new Set([
  'Error', 'TypeError', 'ReferenceError', 'RangeError', 'SyntaxError', 'EvalError', 'URIError', 'AggregateError',
  'SecurityError', 'NotAllowedError', 'NotFoundError', 'NotReadableError', 'OverconstrainedError', 'AbortError',
  'NetworkError', 'InvalidStateError', 'DataCloneError', 'QuotaExceededError', 'TimeoutError', 'ChunkLoadError',
]);

/** The pages a proof visits. Any other path is "another page": a path can hold anything. */
const ERROR_PAGES = new Set(['/', '/ticket', '/passes', '/door']);

/** What a message is recognized as, in this file's own words. A message that is none of these is not kept at all. */
const ERROR_SAYINGS = [
  [/^Failed to read the '(?:localStorage|sessionStorage)' property from 'Window'/, 'storage is refused for this document'],
  [/^Failed to fetch dynamically imported module\b/, 'a part of the app could not be loaded'],
  [/^Failed to fetch\b|^NetworkError when attempting to fetch\b/, 'a fetch failed'],
  [/^ResizeObserver loop /, 'a ResizeObserver loop'],
  [/^Cannot read properties of (?:undefined|null)\b/, 'a property of nothing was read'],
  [/^Cannot set properties of (?:undefined|null)\b/, 'a property of nothing was set'],
  [/ is not a function$/, 'something that is not a function was called'],
  [/ is not defined$/, 'a name that is not defined was used'],
  [/^Minified React error #\d{1,4}\b/, 'a React error'],
  [/^Maximum update depth exceeded\b/, 'React: maximum update depth exceeded'],
];

/** A place in the app's files as a stack names it: plain names under src/ or node_modules/, a source file, a line. */
const ERROR_PLACE = /^(?:src|node_modules)(?:\/[A-Za-z0-9_@.-]{1,60}){1,8}\.(?:tsx?|jsx?|mjs|cjs)$/;

/**
 * No part of the path is "." or "..". A path that climbs names a real file by way of a folder that need not exist:
 * src/<a code>/../api/x.ts is the file src/api/x.ts, and what would be kept is the spelling with the code in it.
 */
const straight = (file) => file.split('/').every((part) => part !== '.' && part !== '..');

/** A file that is in this checkout. A name that a page made up, a code in the shape of a file name included, is not. */
const fileOfThisCheckout = (file) => existsSync(join(ROOT, file));

/**
 * What is kept of a page's script error. An error's name, message and stack are whatever the page's script made them, and
 * a page's address can hold a code. So nothing of them is kept as it came:
 * - `name`: one of the known kinds, or "another kind";
 * - `places`: where the stack points into the app's files, only when that file is in this checkout (`known`), in the
 *   shape of ERROR_PLACE, without a "." or ".." part and without any long run of letters and digits (20 or more),
 *   three at most. A stack is text, so
 *   a name in the shape of a file can be anything, an entry code too: only a file that exists is taken as a file;
 * - `on`: one of the pages a proof visits, "blank" for the empty page of a new tab, or "another page";
 * - `during`: the check that ran, in the proof's own words (the caller's, not the page's);
 * - `what`: only when the message begins like one of ERROR_SAYINGS, and then that list's words, never the message's.
 * This narrows what can be kept to fixed words and the names of files that are in this checkout.
 */
export function pageError(error, address, during, known = fileOfThisCheckout) {
  const kind = String(error?.name ?? 'Error');
  const places = [...String(error?.stack ?? '').matchAll(/\/((?:src|node_modules)\/[^\s?:)]{1,200})(?:\?[^:\s)]*)?:(\d{1,7})/g)]
    .filter(([, file]) => ERROR_PLACE.test(file) && straight(file) && !/[A-Za-z0-9]{20,}/.test(file) && known(file))
    .map(([, file, line]) => `${file}:${line}`)
    .slice(0, 3);
  let on = 'another page';
  try {
    const { protocol, pathname } = new URL(address);
    if (protocol === 'about:') on = 'blank';
    else if (ERROR_PAGES.has(pathname)) on = pathname;
  } catch {
    // keeps the words above
  }
  const first = String(error?.message ?? '').split('\n')[0];
  const what = ERROR_SAYINGS.find(([like]) => like.test(first))?.[1];
  return { name: ERROR_KINDS.has(kind) ? kind : 'another kind', places, on, during: String(during), ...(what ? { what } : {}) };
}

/** One line for each kept error: kind, place, page and check, and the window when it has a name. */
export const pageErrorLines = (errors, window = null) =>
  errors.map(
    ({ name, places, on, during }) =>
      `${name} at ${places[0] ?? 'no place of the app'} on ${on}${window ? ` in ${window}` : ''} during "${during}"`
  );

/** Says why the whole run stopped, outside any scenario. */
export function stopped(error) {
  const plain = /^(Check failed at|The rig's|The ownership record|The stand-in|the stand-in|port \d+)/.test(error?.message ?? '');
  console.error(`STOPPED · ${plain ? error.message : reasonOf(error)}`);
  process.exitCode = 1;
}

/**
 * --list prints the scenarios and answers null. --only <text> keeps those whose name holds the text, whatever its case.
 * Each scenario is { name, seconds, run }; `seconds` is what we expect it to take, an estimate and not a limit.
 */
export function chosenFrom(scenarios, argv = process.argv.slice(2)) {
  if (argv.includes('--list')) {
    for (const { name, seconds } of scenarios) console.log(`${String(seconds).padStart(4)} s  ${name}`);
    const total = scenarios.reduce((sum, { seconds }) => sum + seconds, 0);
    console.log(`${scenarios.length} scenarios, about ${Math.ceil(total / 60)} minutes (estimates)`);
    return null;
  }
  const at = argv.indexOf('--only');
  if (at < 0) return scenarios;
  const text = (argv[at + 1] ?? '').toLowerCase();
  const chosen = scenarios.filter(({ name }) => text && name.toLowerCase().includes(text));
  check(chosen.length > 0, '--only: it needs a piece of a scenario\'s name (see --list)');
  return chosen;
}

/**
 * Collects one PASS or FAIL per scenario. `after` runs at the end of each one, `afterFailure` when one failed. An error
 * in `afterFailure` is not caught: it ends the whole run.
 */
export function checkBook({ after = async () => {}, afterFailure = async () => {} } = {}) {
  const checks = [];
  const began = Date.now();
  return {
    /** Resolves true when the scenario passed. */
    async scenario({ name, run }) {
      const facts = {};
      const started = Date.now();
      let failure = null;
      try {
        await run(facts);
      } catch (error) {
        failure = reasonOf(error);
      }
      await after().catch((error) => {
        failure ??= `afterwards: ${reasonOf(error)}`;
      });
      const seconds = Number(((Date.now() - started) / 1000).toFixed(1));
      checks.push({ scenario: name, result: failure ? 'FAIL' : 'PASS', seconds, ...(failure ? { reason: failure } : {}), facts });
      console.log(failure ? `FAIL · ${name} (${seconds} s): ${failure}` : `PASS · ${name} (${seconds} s)`);
      if (!failure) return true;
      process.exitCode = 1;
      await afterFailure();
      return false;
    },
    /** `more` is written beside the checks: what a proof found outside any one of them. */
    write(file, more = {}) {
      const failed = checks.filter(({ result }) => result === 'FAIL').length;
      const passed = checks.length - failed;
      const report = {
        at: new Date().toISOString(),
        ledger: 'stand-in (simulation, no blockchain)',
        passed,
        failed,
        seconds: Math.round((Date.now() - began) / 1000),
        connections: watchedConnections,
        ...more,
        checks,
      };
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
      console.log(`${passed} passed, ${failed} failed, in ${report.seconds} s. Written to ${file}`);
      if (!checks.length) process.exitCode = 1;
    },
  };
}

// ---------------------------------------------------------------- the database

/**
 * Every statement here that deletes rows goes through this: `work` gets a transaction on the rig's database, in which
 * that database was just found to be this checkout's own (ownership.mjs). Otherwise it throws, `work` is not called,
 * and the run stops. Without `work` it is the check alone.
 */
export const inOwn = (work) => inOwnDatabase(rigEnv().DATABASE_URL, work);

/** The pilot row that a run cut short, or a failed scenario, left behind. */
export const clearPilot = () => inOwn((tx) => tx.ticketNftPilot.deleteMany());

/**
 * Runs `run` while a transaction of `client` is open in which `take` has locked something; `run` gets that transaction.
 * It is always undone. The server gives its own transactions 30 seconds, so nothing here may keep one of them waiting
 * for longer.
 */
export async function whileOpen(client, take, run) {
  const undo = new Error('undo');
  let end;
  let opened;
  let open;
  const ended = new Promise((resolve) => (end = resolve));
  const ready = new Promise((resolve) => (opened = resolve));
  const holding = client
    .$transaction(
      async (tx) => {
        await take(tx);
        open = tx;
        opened();
        await ended;
        throw undo;
      },
      { maxWait: 10_000, timeout: 120_000 }
    )
    .catch((error) => {
      if (error !== undo) throw error;
    });
  holding.catch(() => {}); // it comes with one of the two awaits below
  try {
    await Promise.race([ready, holding]);
    return await run(open);
  } finally {
    end();
    await holding;
  }
}

/** Waits until this many connections wait for a lock in a statement like this one. */
export const waitingInDatabase = (client, what, like, count = 1) =>
  until(
    what,
    async () => {
      const rows = await client.$queryRaw`
        SELECT "pid" FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock' AND "query" LIKE ${like}`;
      return rows.length >= count ? rows : null;
    },
    { timeoutMs: 15_000, everyMs: 50 }
  );

// ---------------------------------------------------------------- the pilot

/** The organizer's setting: one event and one guest at a time. */
export function pilotSwitch(owner) {
  let named = null;
  const call = (guest, enabled, by = owner) => by('/nft/pilot', { eventId: guest.eventId, guestId: guest.guestId, enabled });
  const turn = async (guest, enabled, by) => {
    const { status } = await call(guest, enabled, by);
    check(status === 200, `switching the pilot ${enabled ? 'on' : 'off'} (HTTP ${status})`);
  };
  return {
    call,
    /** The pilot names this guest from now on, or nobody. `by`: the organizer signed in somewhere else. */
    async set(guest, by) {
      if (named) await turn(named, false, by);
      named = null;
      if (!guest) return;
      await turn(guest, true, by);
      named = guest;
    },
  };
}

// ---------------------------------------------------------------- extra processes

const children = new Set();
process.once('exit', () => {
  for (const child of children) child.kill('SIGKILL'); // also one that is paused
});
if (isMainThread) {
  process.once('SIGINT', () => process.exit(130));
  process.once('SIGTERM', () => process.exit(143));
}

/**
 * All that a started process receives: what this script inherited, and over it the rig's settings with the changes.
 * Refused as a whole when anything in it, inherited or set, is an address outside this machine.
 */
export function wholeEnvironment(settingsAndChanges, inherited = process.env) {
  const whole = { ...inherited, ...settingsAndChanges };
  refuseOutsideAddresses(whole);
  return whole;
}

async function startExtra({ name, command, port, identity, settings: changes, timeoutMs }) {
  check(await portFree(port), `port ${port} for ${name} is free`);
  // This very object is what the process gets, and nothing is awaited between the check and the start.
  const environment = wholeEnvironment({ ...rigEnv(), ...changes });
  const log = openSync(join(LOGS, `${name}.log`), 'a', 0o600);
  const child = spawn(process.execPath, command, { cwd: ROOT, stdio: ['ignore', log, log], env: environment });
  closeSync(log);
  children.add(child);
  child.once('exit', () => children.delete(child));
  const running = () => child.exitCode === null && child.signalCode === null;
  const stop = async (signal = 'SIGTERM') => {
    if (!running()) return;
    const ended = once(child, 'exit');
    child.kill('SIGCONT'); // a paused process would only get the other signal once it goes on
    child.kill(signal);
    await Promise.race([ended, sleep(7000, null, { ref: false })]);
    if (running()) {
      child.kill('SIGKILL');
      await ended;
    }
  };
  try {
    await waitForIdentity(port, identity, { timeoutMs, isAlive: running });
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    origin: loopbackUrl(port),
    running,
    stop,
    /** Stops it in the middle of whatever it does, and lets it go on. Only ever sent to this child of ours. */
    pause: () => check(running() && child.kill('SIGSTOP'), `${name} is paused`),
    resume: () => check(child.kill('SIGCONT'), `${name} goes on`),
  };
}

/** One more API on this rig's database, port 31851, with other settings. As second-door.mjs, plus settings and a log. */
export async function extraApi(changes) {
  const issuer = await readSimIssuer(`${rigEnv().HORIZON_URL}/__sim/assets`);
  return startExtra({
    name: 'nft-second-api',
    command: ['--import', 'tsx', 'server/src/server.ts'],
    port: EXTRA_API_PORT,
    identity: IDENTITY.api,
    settings: { USDC_ISSUER: issuer, PORT: String(EXTRA_API_PORT), RIG_LOOPBACK_ONLY: '1', ...changes },
    timeoutMs: 40_000,
  });
}

/** One more web server, port 33024, in front of the extra API, with its own dependency cache. */
export function extraWeb(apiOrigin, changes) {
  return startExtra({
    name: 'nft-second-web',
    command: ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(EXTRA_WEB_PORT), '--strictPort'],
    port: EXTRA_WEB_PORT,
    identity: IDENTITY.web,
    settings: {
      API_PROXY_TARGET: apiOrigin,
      VITE_API_BASE: EXTRA_WEB,
      VITE_API_URL: EXTRA_WEB,
      RIG_VITE_CACHE_DIR: '.rig/vite/pass-nft-second',
      ...changes,
    },
    timeoutMs: 90_000,
  });
}

// Last, once everything above exists: the thread that underWatch starts.
if (!isMainThread && workerData?.watch) watch(workerData.watch);
