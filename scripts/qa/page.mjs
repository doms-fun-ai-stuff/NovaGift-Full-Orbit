// THE PAGE RUN of the host funding scenario (scripts/qa/studio.mjs, NOVAGIFT_QA_HOST_FUNDING_PAGE=1).
//
// What it adds to the harness: the organizer's funding of the event (the quote and the two approvals) is made in the
// REAL development page, in a browser, with the page's own test wallet; nothing else changes hands. For that:
//   - the harness's own application (the genuine routers it already mounts, the worker beside them in this process,
//     behind the same guard) LISTENS on one loopback port;
//   - the repository's own development server (Vite) is started as a child on a second loopback port, told to forward
//     /api and /auth to the first (API_PROXY_TARGET, as the rig does), with the test wallet on and, for this route,
//     VITE_STUDIO_USDC_TESTNET_ROUTE=true (src/config/studioUsdcTestnet.ts). Its environment is written out here:
//     it inherits nothing of this process (no database address, no secret);
//   - a Chromium of the test runner already on this machine opens the page. The organizer's key is put into that
//     browser's storage before the first page, where the page's test wallet reads it (its own design); the page signs
//     in by itself. The browser's profile is a fresh folder of mode 0700, removed and looked at afterwards. No trace,
//     no video, no screenshot is made.
//   - EVERY request of that browser is held at one interception:
//       its own origin: let through; but the server's two answers that hand the page a transaction to sign (the
//         conversion's and the deposit's "prepare") are held until the scenario has checked them and WRITTEN THE
//         RECORD, and only then reach the page: the page cannot sign before the record is written;
//       Horizon: NOTHING OF THE BROWSER'S OWN LEAVES THIS MACHINE. A read the page asks of Horizon is settled by the
//         harness and MADE BY THE HARNESS (network.mjs browserRead: its own reader, which follows no redirect), and
//         the page is handed the answer. A POSTed transaction must be a form with the one field "tx" and nothing
//         else; it is settled by the SAME checks as a submission of this process (browserSubmission: the announced
//         intent, the ceiling, the reserved hash; counted, written down and its permission consumed before it
//         leaves), and is then CARRIED BY THE HARNESS (browserCarry: the SDK's own client that follows no redirect,
//         as every submission of 28 December at 1:18 PM), and the page is handed Horizon's answer. On the simulated
//         ledger both are answered from that ledger. So a redirect cannot be followed: the request it would redirect
//         is never sent by the browser, and the harness's own request follows none;
//       anything else: aborted, noted, and the run fails;
//       after the first thing noted, or a halt, nothing more is carried or read for the page.
//   - the browser is given NO name it can look up and no address but this machine's (127.0.0.1): its own second wall.
// Nothing here decides that money moved: the scenario reads the ledger, as before.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import { watchSockets } from './sockets.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
/** The most times the page may ask this application what the organizer's wallet holds, and the most reads of Horizon made for the page: set here, beforehand (one and three were seen in every rehearsal). */
export const MOST_WALLET_ASKS = 6;
export const MOST_PAGE_READS = 12;
const SECRET_SHAPED = /S[A-Z2-7]{55}/g;
/** Words for a failure's message or the record: nothing shaped like a secret key, and no long run of encoded bytes (a token, a signed envelope). */
export const scrub = (text) => String(text ?? '').replace(SECRET_SHAPED, '[removed]').replace(/[A-Za-z0-9+/_=-]{60,}/g, '[removed]');
/** The same for a path: each part between slashes by itself, so that a long path stays readable. */
const scrubPath = (pathname) => String(pathname ?? '').split('/').map((part) => scrub(part)).join('/').slice(0, 160);
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-expose-headers': 'Latest-Ledger',
};

/**
 * THE BROWSER'S OWN SANDBOX: on, unless this run is inside a box (NOVAGIFT_QA_CHROMIUM_NO_SANDBOX=1, which only a
 * boxed slot sets: the box's namespaces are then the sandbox, and a sandbox of the browser's own may not start inside
 * them). The test runner's own default is OFF; this module never leaves it to that default.
 */
export const browserSandboxOn = (env = process.env) => env.NOVAGIFT_QA_CHROMIUM_NO_SANDBOX !== '1';

/**
 * REDIRECTS. The interception is asked about the first address of a request only: if the browser is ANSWERED with a
 * redirect, it follows it without asking again. So no redirect is ever answered to the page where it could matter:
 *   - what the page asks of Horizon is never sent by the browser at all: the harness makes the read or carries the
 *     transaction itself, by means that follow no redirect, and hands the page the answer (PREVENTED);
 *   - every request of the page to its own application that is not a plain GET is fetched here with no redirect
 *     followed, and an answer with a redirect status is refused instead of being handed to the page (PREVENTED);
 *   - a plain GET of the page's own origin (the page's files from the development server on this machine) is the
 *     browser's own. The browser can reach no address but 127.0.0.1 (the resolver rule below), so such a redirect
 *     can lead nowhere but this machine (BOUNDED), and every answer with a redirect status is noted as a problem
 *     the moment the browser reports it (DETECTED): after the first problem nothing more is carried or read for the
 *     page, and the run fails at that step.
 */
export const REDIRECT_STATUSES = Object.freeze([301, 302, 303, 307, 308]);
/** The browser is given no name it can look up, and no address by number but this machine's: Chromium applies the rule to numbers too. */
export const BROWSER_RESOLVER_RULE = '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1';
/** How this harness starts its browser, for the page run and for the probe alike: nothing is left to the test runner's defaults that matters here. */
export const browserLaunchOptions = ({ baseURL, home, tmp, env = process.env }) => ({
  headless: true,
  baseURL,
  viewport: { width: 1440, height: 960 },
  timezoneId: 'UTC',
  serviceWorkers: 'block',
  acceptDownloads: false,
  // The browser's own sandbox, said here and never left to the test runner's default (which is off).
  chromiumSandbox: browserSandboxOn(env),
  // An interrupt is this harness's to deal with (it seals its record, stops handing anything over, ends the browser
  // and the development server and removes its container): the test runner's own handlers are not installed.
  handleSIGINT: false,
  handleSIGTERM: false,
  handleSIGHUP: false,
  // The browser's own environment, written out in full: it inherits nothing of this process (no database address,
  // no secret), and whatever it keeps for itself it keeps in the run's own 0700 folder.
  env: { PATH: dirname(process.execPath) + ':/usr/bin:/bin', HOME: home, TMPDIR: tmp },
  args: [BROWSER_RESOLVER_RULE],
});
/**
 * The page's own request to its application, fetched here with NO REDIRECT FOLLOWED. An answer with a redirect status
 * is not handed to the page (the browser would follow it without asking): it throws, and the caller aborts and notes it.
 */
export async function fetchWithoutRedirect(route) {
  const response = await route.fetch({ maxRedirects: 0 });
  if (REDIRECT_STATUSES.includes(response.status())) {
    const u = new URL(route.request().url());
    throw Error('a redirect was answered and is not handed to the page: ' + route.request().method() + ' ' + u.origin + scrubPath(u.pathname) + ' ' + response.status());
  }
  return response;
}
/**
 * THE ONE TRANSACTION a page's POST to Horizon carries. The body must be a form with exactly one field, named "tx",
 * holding one encoded envelope, AND NOTHING ELSE: no second field, no second "tx". Returns the envelope; else throws.
 * (What then leaves is built by the harness from this envelope alone: the page's own bytes are never forwarded.)
 */
export function soleTransactionOf(postData, contentType) {
  assert.match(String(contentType ?? ''), /^application\/x-www-form-urlencoded(\s*;.*)?$/i, "the page's post to Horizon is a form");
  const fields = [...new URLSearchParams(String(postData ?? ''))];
  assert.equal(fields.length, 1, "the page's post to Horizon carries one field and nothing else");
  assert.equal(fields[0][0], 'tx', "the page's post to Horizon carries the field tx and nothing else");
  assert.match(fields[0][1], /^[A-Za-z0-9+/]+={0,2}$/, 'the field tx holds one encoded transaction');
  return fields[0][1];
}
/** An amount as the page shows it, read EXACTLY and whole: "6 XLM", "9.6678222 USDC" give { atomic, code }; anything else gives null. */
export function amountShown(text) {
  const m = /^(0|[1-9][0-9]*)(?:\.([0-9]{1,7}))? (XLM|USDC)$/.exec(String(text ?? '').replace(/\xa0/g, ' ').trim());
  if (!m) return null;
  return { atomic: (BigInt(m[1]) * 10_000_000n + BigInt((m[2] ?? '').padEnd(7, '0'))).toString(), code: m[3] };
}
/**
 * Runs IN THE BROWSER before each document's own scripts: the page's test wallet reads its key from the browser's
 * storage (src/lib/wallet/devWallet.ts). The key is put ONLY into a top document of the application's exact origin:
 * never into a frame, never into a document of any other origin (nor the browser's own error page).
 */
export function plantOrganizerKey({ key, origin }) {
  try {
    if (window.top !== window.self) return;
    if (window.location.origin !== origin) return;
    window.localStorage.setItem('novagift_dev_wallet_secret', key);
  } catch {
    // no storage for this document
  }
}
/**
 * What this application's server lets a page ask about a wallet, decided AT THE SERVER'S DOOR (before the genuine
 * router, which answers for any valid account): the path as Express would route it (its case, a trailing slash and
 * an encoded letter make no difference to Express, so none is allowed to make one here). Returns 'not-wallet' for
 * every other path, 'the-organizer' for the one permitted ask (GET /api/wallet/balances/<the organizer>), and
 * 'refused' for anything else under /api/wallet.
 */
export function walletAsk(method, rawUrl, owner) {
  let path;
  try {
    path = decodeURIComponent(String(rawUrl ?? '').split('?')[0].split('#')[0]);
  } catch {
    return 'refused';
  }
  const parts = path.split('/').filter((part) => part !== '');
  if (!(parts.length >= 2 && parts[0].toLowerCase() === 'api' && parts[1].toLowerCase() === 'wallet')) return path.toLowerCase().includes('wallet/balances') ? 'refused' : 'not-wallet';
  // Under /api/wallet ONE form is let in: the path written exactly, as the page writes it. Every other writing of it
  // that Express would route the same (another case, a trailing slash, an encoded letter, a doubled slash) is refused
  // here, for the organizer's account as for any other: there is one rule, and no second way to write the ask.
  return String(method).toUpperCase() === 'GET' && String(rawUrl).split('?')[0].split('#')[0] === '/api/wallet/balances/' + owner ? 'the-organizer' : 'refused';
}
/**
 * THE DOOR itself, with its count: decide(method, url, halted) gives null for what is no wallet ask (let in, not
 * counted), true for the organizer's ask (counted, let in), and a sentence for what is refused: another account or
 * another writing; an ask after a halt; and one ask more than this run allows.
 */
export function walletDoor(owner, most = MOST_WALLET_ASKS) {
  let asked = 0;
  return {
    asked: () => asked,
    decide(method, url, halted = false) {
      const ask = walletAsk(method, url, owner);
      if (ask === 'not-wallet') return null;
      if (ask !== 'the-organizer') return "a wallet was asked about at this application that is not the organizer's, or not written as the page writes it";
      if (halted) return "the organizer's wallet was asked about after a halt";
      if (asked >= most) return "the page asked what the organizer's wallet holds more often than this run allows (" + most + ')';
      asked += 1;
      return true;
    },
  };
}
/**
 * A WEBSOCKET THE PAGE OPENS does not pass the interception; each is decided here, and NONE IS EVER CONNECTED: the
 * browser opens no connection of its own in this run, not even to its own page's port. One to the page's own origin
 * (the development server's channel for reloading the page, which this run does not need) is closed unconnected and
 * counted; one to any other address, another port of this machine included, is closed unconnected and NOTED (a
 * problem: the run fails). Returns 'own' or 'elsewhere'.
 */
export function refuseWebSocket(ws, webOrigin, problems) {
  let to = null;
  try {
    to = new URL(ws.url());
  } catch {
    to = null;
  }
  if (to && to.protocol === 'ws:' && to.host === new URL(webOrigin).host) {
    ws.close({ code: 1001, reason: 'no channel in this run' });
    return 'own';
  }
  problems.push("a WebSocket to another address than the page's own was refused: " + (to ? to.protocol + '//' + to.host + scrubPath(to.pathname) : 'unreadable'));
  ws.close({ code: 1008, reason: 'refused' });
  return 'elsewhere';
}
/** The signed bytes of a transaction as one figure: SHA-256 of the envelope's bytes (the same figure as network.mjs envelopeDigest). */
export const signedBytesDigest = (envelopeBase64) => createHash('sha256').update(Buffer.from(String(envelopeBase64), 'base64')).digest('hex');
/**
 * WHAT HORIZON ANSWERED to a transaction carried for the page, judged before anything is believed of the page's own
 * screen: it must be an answer (a status), a 200, a body that can be read, naming THE VERY HASH that was handed over,
 * and not saying that it failed. Returns null, or what is wrong, in words. Anything wrong defeats a pass, whatever
 * the page shows afterwards.
 */
export function upstreamProblem(given, hash) {
  if (!given || !Number.isInteger(given.status)) return 'Horizon gave no answer that can be read for the transaction handed over';
  if (given.status !== 200) return 'Horizon did not accept the transaction handed over: status ' + given.status;
  if (!given.body || typeof given.body !== 'object' || Array.isArray(given.body)) return "Horizon's answer to the transaction handed over is malformed";
  if (given.body.hash !== hash) return "Horizon's answer names another transaction than the one handed over";
  if ('successful' in given.body && given.body.successful !== true) return "Horizon's answer does not say that the transaction succeeded";
  return null;
}
/** The processes of a browser this harness started: the one that names this profile folder as its own, and everything it started. Read from /proc; this user's only. */
export function processesOfProfile(profile) {
  const want = '--user-data-dir=' + profile;
  const all = new Map();
  for (const name of readdirSync('/proc')) {
    if (!/^[0-9]+$/.test(name)) continue;
    try {
      if (statSync('/proc/' + name).uid !== process.getuid()) continue;
      const stat = readFileSync('/proc/' + name + '/stat', 'utf8');
      const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      all.set(Number(name), { parent, own: readFileSync('/proc/' + name + '/cmdline', 'utf8').split('\0').includes(want) });
    } catch {
      // gone between the listing and the look
    }
  }
  const found = new Set([...all].filter(([, one]) => one.own).map(([pid]) => pid));
  for (let grew = found.size > 0; grew; ) {
    grew = false;
    for (const [pid, one] of all) {
      if (!found.has(pid) && found.has(one.parent)) {
        found.add(pid);
        grew = true;
      }
    }
  }
  return [...found];
}
export function watchRedirects(context, origins, problems) {
  context.on('response', (response) => {
    try {
      if (!REDIRECT_STATUSES.includes(response.status())) return;
      const u = new URL(response.url());
      if (origins.includes(u.origin)) problems.push('a redirect was answered to the page: ' + response.request().method() + ' ' + u.origin + scrubPath(u.pathname) + ' ' + response.status());
    } catch {
      // not an address
    }
  });
}

/** One answer of a loopback address, by number, without the process's fetch (which the harness has replaced). */
function answers(url) {
  return new Promise((done) => {
    const req = http.get(url, { timeout: 2000 }, (res) => {
      res.resume();
      done(res.statusCode);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => done(null));
  });
}

/** Which of the two transactions a page may send these bytes are: 'conversion', 'deposit', or null. */
export function pageTransactionKind(envelopeXdr) {
  try {
    const tx = TransactionBuilder.fromXDR(envelopeXdr ?? '', Networks.TESTNET);
    if ('innerTransaction' in tx || tx.operations.length !== 1) return null;
    return { pathPaymentStrictReceive: 'conversion', payment: 'deposit' }[tx.operations[0].type] ?? null;
  } catch {
    return null;
  }
}

/**
 * Serves the application and the page and opens the organizer's browser. Returns the handle the scenario drives.
 *   app       the harness's Express application
 *   net       the harness's network object (browserRead, browserSubmission)
 *   webPort   the page's loopback port (the server was told the same address)
 *   horizon   Horizon's address as the server names it
 *   secret    the organizer's secret key, for the page's test wallet; kept nowhere else by this module
 *   owner     the organizer's public key: the one account the page may ask this application the balances of
 *   projectId the organizer's project: the page may ask a quote, prepare a conversion or a deposit, or change anything, of this project only
 *   prepared  async (kind, body): called with the quote ('quote') and with each "prepare" answer that carries a transaction ('conversion', 'deposit'), BEFORE the page gets it
 */
export async function openOrganizerPage({ app, net, webPort, horizon, secret, owner, projectId, prepared }) {
  assert.match(String(owner), /^G[A-Z2-7]{55}$/);
  assert.match(String(projectId), /^[A-Za-z0-9_-]{8,64}$/);
  const projectBase = '/api/qr/projects/' + projectId;
  let quoteAttemptId = null; // the attempt of the one quote the page was given: the only conversion it may prepare
  const door = walletDoor(owner);
  const consoleSaid = []; // the page's own console errors, scrubbed: words for the record, never judged by themselves
  let webSockets = 0;
  let refusedAtTheDoor = 0;
  let refusedAfterAStop = 0;
  let haltedBecause = null;
  const closers = [];
  const problems = [];
  const outside = [];
  const handed = [];
  const unanswered = [];
  const reserved = { conversion: null, deposit: null };
  let closed = false;
  const close = async () => {
    if (closed) return state();
    closed = true;
    try {
      await stopSockets();
    } catch (error) {
      problems.push('the outer look could not be ended: ' + String(error?.message ?? error).slice(0, 120));
    }
    for (const one of closers.reverse()) {
      try {
        await one();
      } catch (error) {
        problems.push('closing: ' + String(error?.message ?? error).slice(0, 200));
      }
    }
    return state();
  };
  const state = () => ({
    problems: [...problems],
    outside: [...outside],
    handed: handed.map((one) => ({ ...one })),
    unanswered: [...unanswered],
    balanceAsks: door.asked(),
    webSockets,
    consoleSaid: consoleSaid.slice(-8),
    refusedAtTheDoor,
    refusedAfterAStop,
    halted: haltedBecause,
    profileRemoved,
    pageReads: net.pageReads(),
    browserSandbox: browserSandboxOn() ? 'on' : 'off (this run is inside a box)',
    sockets,
  });
  // What must end with this process, whatever ends it, in this order: the development server, the browser and all it
  // started, and then the run's own folder (the browser's profile is in it).
  const atExit = { vite: null, profile: null, work: null };
  const endAtExit = () => {
    try {
      atExit.vite?.kill('SIGKILL');
    } catch {
      // gone already
    }
    if (atExit.profile) {
      try {
        for (const pid of processesOfProfile(atExit.profile)) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            // gone already
          }
        }
      } catch {
        // the list could not be read: the after-run looks for a browser left alive
      }
    }
    if (atExit.work) {
      try {
        rmSync(atExit.work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      } catch {
        // nothing more can be done at exit: the after-run looks for the folder
      }
    }
  };
  process.once('exit', endAtExit);
  let sockets = null;
  let socketWatch = null;
  /** Ends the outer look (sockets.mjs) and keeps what it saw; asked by the scenario while everything is still alive. */
  const stopSockets = async () => {
    if (socketWatch) {
      sockets = await socketWatch.stop();
      socketWatch = null;
    }
    return sockets;
  };
  let profileRemoved = null;

  try {
    // 1. The application listens, on loopback by number, on a port the system gives. AT ITS DOOR, before the genuine
    // routers: what a page may ask about a wallet is the organizer's own balances and nothing else, counted here and
    // held to a number (walletAsk). The genuine wallet route answers for any valid account; this door does not.
    const server = http.createServer((req, res) => {
      const ask = door.decide(req.method, req.url, Boolean(haltedBecause));
      if (typeof ask === 'string') {
        refusedAtTheDoor += 1;
        problems.push(ask + ': ' + String(req.method) + ' ' + scrubPath(String(req.url).split('?')[0]));
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end('{"error":"qa_refused_at_the_door"}');
        return;
      }
      app(req, res);
    });
    await new Promise((ready, failed) => server.once('error', failed).listen(0, '127.0.0.1', ready));
    closers.push(() => new Promise((done) => server.close(() => done())));
    closers.push(() => server.closeAllConnections?.());
    const apiPort = server.address().port;
    const webOrigin = 'http://127.0.0.1:' + webPort;

    // 2. The development page: the repository's own Vite server, with an environment written out here in full.
    const work = mkdtempSync(join(tmpdir(), 'novagift-qa-page-'));
    chmodSync(work, 0o700);
    closers.push(() => {
      rmSync(work, { recursive: true, force: true });
      profileRemoved = !existsSync(work);
      if (profileRemoved) atExit.work = null;
    });
    atExit.work = work;
    mkdirSync(join(work, 'home'), { mode: 0o700 });
    mkdirSync(join(work, 'vite-cache'), { mode: 0o700 });
    // Vite writes a bundled copy of its settings file into the dependency folder nearest to that file when it starts.
    // This run never writes into the repository's dependency folder (in a box it cannot; on Testnet it must not). So
    // Vite is given a settings file of one line in this run's own 0700 folder, which hands on the repository's own
    // settings unchanged, with an empty dependency folder beside it for that copy. The root stays the repository.
    mkdirSync(join(work, 'settings', 'node_modules'), { recursive: true, mode: 0o700 });
    const settings = join(work, 'settings', 'vite.config.mjs');
    writeFileSync(settings, 'export { default } from ' + JSON.stringify(join(ROOT, 'vite.config.ts')) + ';\n', { mode: 0o600 });
    const child = spawn(process.execPath, [join(ROOT, 'node_modules/vite/bin/vite.js'), '--config', settings, '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: dirname(process.execPath) + ':/usr/bin:/bin',
        HOME: join(work, 'home'),
        NODE_ENV: 'development',
        RIG_NO_RELOAD: '1',
        RIG_VITE_CACHE_DIR: join(work, 'vite-cache'),
        API_PROXY_TARGET: 'http://127.0.0.1:' + apiPort,
        // What the rig's own settings file gives the page in its Testnet mode (scripts/rig/lib/envfile.mjs): the three
        // the page refuses to start without, its two addresses, and the two switches the rig turns off.
        VITE_API_BASE: webOrigin,
        VITE_API_URL: webOrigin,
        VITE_NETWORK: 'testnet',
        VITE_NETWORK_PASSPHRASE: Networks.TESTNET,
        VITE_HORIZON_URL: horizon,
        VITE_SOROBAN_RPC_URL: 'https://soroban-testnet.stellar.org', // named because the page requires a name; a request to it is aborted at the interception and fails the run
        VITE_DEMO_MODE: 'false',
        VITE_ENABLE_PASSKEYS: 'false',
        VITE_DEV_WALLET: 'true',
        // And the one setting of this route (src/config/studioUsdcTestnet.ts).
        VITE_STUDIO_USDC_TESTNET_ROUTE: 'true',
      },
    });
    // The outer look begins with the development server's first instant and lasts until the scenario ends it.
    // (pagePort null: the browser may hold no connection on this machine either: it opens none of its own.)
    socketWatch = watchSockets({ harness: process.pid, developmentServer: child.pid, pagePort: null });
    let viteSaid = '';
    const keep = (chunk) => {
      viteSaid = (viteSaid + String(chunk)).slice(-4000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    let viteExit = null;
    child.once('exit', (code, signal) => {
      viteExit = code ?? signal;
    });
    atExit.vite = child;
    closers.push(async () => {
      if (viteExit === null) {
        child.kill('SIGTERM');
        for (let i = 0; i < 50 && viteExit === null; i++) await pause(100);
        if (viteExit === null) child.kill('SIGKILL');
        for (let i = 0; i < 20 && viteExit === null; i++) await pause(100);
      }
      if (viteExit !== null) atExit.vite = null;
    });
    let up = false;
    for (let i = 0; i < 240 && !up && viteExit === null; i++) {
      up = (await answers(webOrigin + '/')) === 200;
      if (!up) await pause(250);
    }
    assert.ok(up, 'the development page did not come up on ' + webOrigin + ': ' + scrub(viteSaid).slice(-600));

    // 3. The browser: the test runner's Chromium, a profile of its own in the 0700 folder, nothing recorded.
    const { chromium } = await import('@playwright/test');
    const profile = join(work, 'profile');
    mkdirSync(profile, { mode: 0o700 });
    // The browser's own environment, written out in full like the page's: it inherits nothing of this process (no
    // database address, no secret), and whatever it keeps for itself it keeps in this run's 0700 folder.
    mkdirSync(join(work, 'browser-home'), { mode: 0o700 });
    mkdirSync(join(work, 'browser-tmp'), { mode: 0o700 });
    // The browser reaches NO network: no name resolves for it, and no address by number but 127.0.0.1 (the page's
    // own). What the page asks of Horizon is answered at the interception below, by the harness. From here on the
    // process's exit ends this browser by its profile's name (endAtExit), whatever the test runner does or does not.
    atExit.profile = profile;
    const context = await chromium.launchPersistentContext(profile, browserLaunchOptions({ baseURL: webOrigin, home: join(work, 'browser-home'), tmp: join(work, 'browser-tmp') }));
    closers.push(async () => {
      await context.close();
      for (let i = 0; i < 30 && processesOfProfile(profile).length > 0; i++) await pause(100);
      if (processesOfProfile(profile).length === 0) atExit.profile = null;
      else problems.push('the browser was closed and a process of it is still alive');
    });
    // The page's test wallet reads its key from the browser's storage: the organizer's, put only into a top document
    // of the application's exact origin (plantOrganizerKey).
    await context.addInitScript(plantOrganizerKey, { key: secret, origin: webOrigin });

    // 4. The interception, over the whole context.
    const horizonOrigin = new URL(horizon).origin;
    watchRedirects(context, [webOrigin, horizonOrigin], problems);
    await context.route('**/*', async (route) => {
      const request = route.request();
      let u;
      try {
        u = new URL(request.url());
      } catch {
        return route.abort();
      }
      const method = request.method().toUpperCase();
      const plainGet = method === 'GET' || method === 'HEAD';
      // AFTER THE FIRST THING NOTED, OR A HALT: nothing more is carried or read for the page, and nothing more of the
      // page's reaches its application but the page's own files. Counted, not noted again.
      if ((problems.length > 0 || outside.length > 0 || haltedBecause) && !(u.origin === webOrigin && plainGet)) {
        refusedAfterAStop += 1;
        return route.abort();
      }
      try {
        if (u.origin === webOrigin) {
          // What a wallet holds: the page asks this application, which reads that account from Horizon through the
          // SDK (server/src/routes/wallet.ts). Only the organizer's own account may be asked for. It is decided and
          // counted at the application's own door (walletAsk, above); here the same rule is held a first time.
          const wallet = walletAsk(method, u.pathname, owner);
          if (wallet !== 'not-wallet') assert.equal(wallet, 'the-organizer', "the page asks what the organizer's wallet holds, written as the page writes it, and no other account's");
          // EVERY request of the page to its own origin, a plain GET of one of its files included, is fetched HERE
          // with no redirect followed, and an answer with a redirect status is refused instead of being handed to the
          // browser (which would follow it without asking): the browser itself sends nothing over http, even to its
          // own page's port.
          if (plainGet) return await route.fulfill({ response: await fetchWithoutRedirect(route) });
          // Everything else the page sends to its application can change something: whatever of it names a project
          // must name this run's own.
          if (/^\/api\/qr\/projects(\/|$)/i.test(u.pathname)) assert.ok(u.pathname === projectBase || u.pathname.startsWith(projectBase + '/'), 'the page changes nothing of another project');
          let kind = null;
          if (method === 'POST' && u.pathname === projectBase + '/funding/conversions/quote') kind = 'quote';
          else if (method === 'POST' && u.pathname === projectBase + '/deposits/prepare') kind = 'deposit';
          else if (method === 'POST' && /^\/funding\/conversions\/[^/]+\/prepare$/.test(u.pathname.slice(projectBase.length))) {
            assert.ok(quoteAttemptId && u.pathname === projectBase + '/funding/conversions/' + quoteAttemptId + '/prepare', 'the page prepares the conversion of the one quote it was given, and no other');
            kind = 'conversion';
          }
          // The server's answer is fetched here and held: the scenario checks it and writes the record first.
          const response = await fetchWithoutRedirect(route); // the server's own answer, or nothing: no redirect is followed on the way to it, and none is handed on
          if (!kind) return await route.fulfill({ response });
          let body = null;
          try {
            body = await response.json();
          } catch {
            body = null;
          }
          if (kind === 'quote') {
            // The quote the page is given: held too, so that its terms are checked and written down before the page shows them.
            if (response.status() === 201 && body?.attempt) {
              await prepared('quote', body);
              assert.match(String(body.attempt.id), /^[A-Za-z0-9_-]{8,64}$/);
              assert.ok(quoteAttemptId === null || quoteAttemptId === body.attempt.id, 'one quote in this run');
              quoteAttemptId = body.attempt.id;
            }
            return await route.fulfill({ response });
          }
          if (response.status() === 200 && body && typeof body.xdr === 'string') {
            await prepared(kind, body);
            assert.match(String(body.attempt?.txHash), /^[0-9a-f]{64}$/);
            assert.ok(reserved[kind] === null || reserved[kind] === body.attempt.txHash, 'one transaction of each kind is reserved for the page');
            reserved[kind] = body.attempt.txHash;
          }
          return await route.fulfill({ response });
        }
        if (u.origin === horizonOrigin) {
          // NOTHING HERE IS EVER LET GO AS THE BROWSER'S OWN REQUEST: every branch answers the page itself or aborts.
          if (method === 'OPTIONS') return await route.fulfill({ status: 204, headers: CORS });
          if (method === 'GET') {
            assert.ok(net.pageReads().length < MOST_PAGE_READS, 'the page asks Horizon more reads than this run allows');
            // The read is checked and MADE by the harness (its own reader follows no redirect); the page gets the answer.
            const answer = await net.browserRead(u.href);
            assert.ok(answer && Number.isInteger(answer.status) && !REDIRECT_STATUSES.includes(answer.status));
            const latest = answer.headers?.['latest-ledger'];
            return await route.fulfill({ status: answer.status, headers: { ...(latest ? { 'latest-ledger': String(latest) } : {}), ...CORS, 'content-type': 'application/json' }, body: answer.body });
          }
          if (method === 'POST' && u.pathname === '/transactions' && !u.search) {
            // One form field, "tx", and nothing else; then the same gate as every submission of this process.
            const envelope = soleTransactionOf(request.postData(), request.headers()['content-type']);
            const kind = pageTransactionKind(envelope);
            assert.ok(kind, 'the page hands Horizon a conversion or a deposit, and nothing else');
            assert.ok(reserved[kind], 'nothing is handed to Horizon before the server reserved it and the record was written');
            const { hash, answer } = net.browserSubmission(envelope, { reservedHash: reserved[kind] });
            // Kept of it: its kind, hash, and THE DIGEST OF THE SIGNED BYTES the page handed over (the hash does not
            // cover the signature); then what Horizon answered (upstream) and what was delivered to the page, apart.
            const one = { kind, hash, at: new Date().toISOString(), envelopeSha256: signedBytesDigest(envelope), upstream: null, delivered: null };
            handed.push(one);
            // On Testnet the harness CARRIES the admitted transaction itself (the page's own bytes, no redirect
            // followed) and the page is handed Horizon's answer; on the simulated ledger the answer is that ledger's.
            let given;
            try {
              given = answer ?? (await net.browserCarry(envelope, hash));
            } catch (error) {
              one.upstream = { answered: false, why: scrub(error?.message ?? error).slice(0, 160) };
              throw Error('no answer came back for the transaction handed over (' + kind + '): its outcome is not known');
            }
            assert.ok(given && Number.isInteger(given.status) && !REDIRECT_STATUSES.includes(given.status));
            const text = JSON.stringify(given.body);
            one.upstream = { answered: true, status: given.status, hashNamed: given.body?.hash ?? null, successful: given.body?.successful ?? null, bodySha256: createHash('sha256').update(text).digest('hex') };
            // Handed to the page as Horizon gave it: the status, and the body as the SDK's client read it and wrote
            // out again (the same JSON value). The headers are this harness's: a content type, and the permission a
            // page of another origin needs (CORS), which is NOT Horizon's own.
            await route.fulfill({ status: given.status, headers: { ...CORS, 'content-type': 'application/json' }, body: text });
            one.delivered = { status: given.status, at: new Date().toISOString() };
            // A missing, malformed or mismatched answer defeats a pass, whatever the page then shows: noted here.
            const wrong = upstreamProblem(given, hash);
            if (wrong) problems.push(wrong + ' (' + kind + ')');
            return;
          }
          throw Error('to Horizon: ' + method + ' ' + u.pathname);
        }
        outside.push(method + ' ' + u.origin + u.pathname.slice(0, 80));
        return await route.abort();
      } catch (error) {
        problems.push(scrub(error?.message ?? error).slice(0, 300));
        try {
          await route.abort();
        } catch {
          // answered already
        }
      }
    });

    // WEBSOCKETS do not pass the interception above: each the page opens is refused (refuseWebSocket). With every
    // http request of the page answered by the harness, THE BROWSER OPENS NO CONNECTION OF ITS OWN TO ANYTHING.
    await context.routeWebSocket(/.*/, (ws) => {
      if (refuseWebSocket(ws, webOrigin, problems) === 'own') webSockets += 1;
    });

    // In words only: which of the page's requests to its own origin the application answered with an error (the
    // path, never a query), and which requests of the page failed outright.
    context.on('response', (response) => {
      try {
        const u = new URL(response.url());
        if (u.origin === webOrigin && response.status() >= 400) unanswered.push(response.request().method() + ' ' + scrubPath(u.pathname) + ' ' + response.status());
      } catch {
        // not an address
      }
    });
    context.on('requestfailed', (request) => {
      try {
        const u = new URL(request.url());
        unanswered.push(request.method() + ' ' + u.origin + scrubPath(u.pathname) + ' failed: ' + scrub(request.failure()?.errorText ?? '').slice(0, 60));
      } catch {
        // not an address
      }
    });
    const page = context.pages()[0] ?? (await context.newPage());
    const said = consoleSaid;
    page.on('console', (message) => {
      if (message.type() === 'error') said.push(scrub(message.text()).slice(0, 300));
    });
    page.on('pageerror', (error) => said.push('page error: ' + scrub(error?.message ?? error).slice(0, 300)));
    const shown = (id) => page.getByTestId(id);
    /**
     * THE QUOTE AS THE PAGE SHOWS IT, read exactly: one quote box, in it one figure each for what is received, the
     * estimate, the maximum and the conversion's fee, each visible, and one Convert button that can be pressed.
     * Returns the four texts whole, as shown.
     */
    const QUOTE_ROWS = { receive: 'usdc-receive', estimate: 'usdc-estimate', max: 'usdc-max', fee: 'usdc-fee' };
    const quoteShown = async () => {
      const box = page.locator('[data-testid="usdc-quote"]');
      assert.equal(await box.count(), 1, 'the page shows one quote');
      assert.ok(await box.isVisible(), 'the quote is visible');
      const rows = {};
      for (const [name, id] of Object.entries(QUOTE_ROWS)) {
        const figure = box.locator('[data-testid="' + id + '"] dd');
        assert.equal(await figure.count(), 1, 'the quote shows one figure for: ' + name);
        assert.ok(await figure.isVisible(), 'the figure is visible: ' + name);
        rows[name] = ((await figure.textContent()) ?? '').trim();
      }
      const button = box.locator('[data-testid="usdc-convert"]');
      assert.equal(await button.count(), 1, 'the quote has one Convert button');
      assert.ok(await button.isEnabled(), 'the Convert button can be pressed');
      return rows;
    };
    const onTheProject = () => {
      const at = new URL(page.url());
      const own = '/studio/projects/' + projectId;
      assert.ok(at.origin === webOrigin && (at.pathname === own || at.pathname.startsWith(own + '/')), "the page is the organizer's project and no other");
    };
    const textOf = async (id) => {
      try {
        return scrub((await shown(id).first().textContent({ timeout: 500 }))?.trim()).slice(0, 300);
      } catch {
        return null;
      }
    };
    /** What the page shows and said, in words only (no picture is taken), for a failure's message. */
    const diagnose = async () => ({
      path: (() => {
        try {
          return new URL(page.url()).pathname;
        } catch {
          return null;
        }
      })(),
      fundingStatus: await textOf('funding-status'),
      fundingError: await textOf('funding-error'),
      amountDue: await textOf('funding-amount-due'),
      consoleErrors: said.slice(-6),
      unanswered: unanswered.slice(-14),
      problems: [...problems],
      outside: [...outside],
      whatIsOnThePage: await (async () => {
        try {
          return scrub((await page.locator('#root').innerText({ timeout: 1000 })).replace(/\s+/g, ' ')).slice(0, 700);
        } catch {
          return null;
        }
      })(),
      viteSaid: viteExit === null ? null : scrub(viteSaid).slice(-400),
    });
    const within = async (what, work) => {
      try {
        return await work();
      } catch (error) {
        throw Error(what + ': ' + scrub(String(error?.message ?? error).split('\n')[0]).slice(0, 200) + ' | the page: ' + JSON.stringify(await diagnose()));
      }
    };
    const clean = () => assert.deepEqual({ problems, outside }, { problems: [], outside: [] }, 'the interception refused nothing and nothing went elsewhere');

    return {
      apiPort,
      webOrigin,
      /** Opens the organizer's project; the page signs in by itself with its test wallet. Resolves when the funding card shows what is due. */
      open: (path) =>
        within('opening the project in the page', async () => {
          await page.goto(path, { waitUntil: 'domcontentloaded', timeout: 120_000 });
          await shown('funding-amount-due').waitFor({ state: 'visible', timeout: 90_000 });
          clean();
          onTheProject();
          assert.equal(await shown('funding-amount-due').count(), 1, 'the page shows one amount due');
          return (await shown('funding-amount-due').textContent())?.trim() ?? '';
        }),
      /** Chooses USDC and presses for a quote. Resolves, once the page shows it, with THE FOUR FIGURES AS THE PAGE SHOWS THEM (quoteShown). */
      quote: () =>
        within('asking for a quote in the page', async () => {
          await shown('funding-source-usdc').check({ timeout: 30_000 });
          await shown('usdc-get-quote').click({ timeout: 30_000 });
          await shown('usdc-quote').waitFor({ state: 'visible', timeout: 60_000 });
          clean();
          onTheProject();
          return await quoteShown();
        }),
      /**
       * APPROVAL 1: presses Convert, AFTER reading the quote from the page once more: it must still show, figure for
       * figure, what the caller compared (`compared`, as quote() returned it). Resolves with the hash the page handed
       * to Horizon, once the page shows the conversion.
       */
      convert: (compared) =>
        within('the conversion in the page', async () => {
          onTheProject();
          assert.deepEqual(await quoteShown(), compared, 'the page still shows the terms that were compared, at the moment of the approval');
          await page.locator('[data-testid="usdc-quote"] [data-testid="usdc-convert"]').click({ timeout: 30_000 });
          // The page must show THE CONVERSION ITSELF as converted. Its own recovery view (shown when it lost the
          // answer and found the conversion again) is not accepted here: a pass does not rest on the page recovering.
          await page.locator('[data-testid="usdc-converted"]').waitFor({ state: 'visible', timeout: 120_000 });
          clean();
          const sent = handed.filter((one) => one.kind === 'conversion');
          assert.equal(sent.length, 1, 'the page handed Horizon one conversion');
          return sent[0].hash;
        }),
      /**
       * THE REFUSAL REHEARSAL: presses Convert and waits for the interception to refuse what the page sends (or to
       * let it through, which the caller then finds). Resolves with what the interception saw.
       */
      convertAndBeRefused: () =>
        within('the refused conversion in the page', async () => {
          await shown('usdc-convert').click({ timeout: 30_000 });
          for (let i = 0; i < 240 && problems.length === 0 && handed.length === 0; i++) await pause(250);
          return { problems: [...problems], handed: handed.map((one) => ({ ...one })) };
        }),
      /** APPROVAL 2: presses the payment's button. Resolves with the hash the page handed to Horizon, once the page says Funded. */
      fund: () =>
        within('the deposit in the page', async () => {
          await page.locator('[data-testid="fund-with-wallet"], [data-testid="usdc-fund-event"], [data-testid="usdc-resume-funding"]').first().click({ timeout: 30_000 });
          await shown('funding-status').filter({ hasText: /^\s*Funded\s*$/ }).waitFor({ state: 'visible', timeout: 120_000 });
          clean();
          const sent = handed.filter((one) => one.kind === 'deposit');
          assert.equal(sent.length, 1, 'the page handed Horizon one deposit');
          return sent[0].hash;
        }),
      /** From now on nothing more is carried or read for the page (an interruption): every later request of it to Horizon or its application's changing routes is aborted. */
      halt: (why) => {
        haltedBecause ??= String(why);
      },
      diagnose,
      state,
      stopSockets,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
