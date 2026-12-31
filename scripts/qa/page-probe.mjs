// Can the test runner's Chromium be started HERE, by this harness's own means (page.mjs: the same start options, the
// same resolver rule, the same planting of the key, the same fetch without redirect, the same watch for redirects),
// and does each of those hold? A probe for the page run of host funding: no application, no ledger, no key, and
// NOTHING THAT CAN LEAVE THIS MACHINE, in a box or outside one: every address it lets the browser try is this
// machine's (127.0.0.1, 127.0.0.2, localhost) or is answered or refused at the interception.
// Its last line is "PAGE-PROBE PASS" or "PAGE-PROBE FAIL".
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserLaunchOptions, browserSandboxOn, fetchWithoutRedirect, plantOrganizerKey, processesOfProfile, refuseWebSocket, watchRedirects } from './page.mjs';

let work = null;
let context = null;
const servers = [];
let verdict = 'FAIL';
const failed = [];
const problems = [];
const PAGE = '<!doctype html><title>probe</title><p id="said">loaded</p>';
const listen = async (handler) => {
  const server = http.createServer(handler);
  await new Promise((ready, failed) => server.once('error', failed).listen(0, '127.0.0.1', ready));
  servers.push(server);
  return server;
};
try {
  work = mkdtempSync(join(tmpdir(), 'novagift-qa-page-probe-'));
  chmodSync(work, 0o700);
  const profile = join(work, 'profile');
  for (const name of ['profile', 'browser-home', 'browser-tmp']) mkdirSync(join(work, name), { mode: 0o700 });
  // The application's stand-in. It counts what ARRIVES at the two addresses a redirect points to.
  const arrived = { landed: 0, landedPost: 0 };
  // A WebSocket's opening, answered by hand (no library): counted at each of the two servers.
  const sockets = { own: 0, other: 0 };
  const upgrade = (name) => (req, socket) => {
    sockets[name] += 1;
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    socket.on('error', () => {});
  };
  let otherOrigin = null;
  const app = await listen((req, res) => {
    if (req.url === '/moved') return res.writeHead(302, { location: '/landed' }).end();
    if (req.url === '/change' && req.method === 'POST') return res.writeHead(307, { location: '/landed-post' }).end();
    if (req.url === '/landed') arrived.landed += 1;
    if (req.url === '/landed-post') arrived.landedPost += 1;
    if (req.url === '/with-a-frame') return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>probe</title><p id="said">loaded</p><iframe id="other" src="' + otherOrigin + '/"></iframe>');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  // Another origin ON THIS MACHINE (the same address, another port): for what a document that is not the application's gets.
  const other = await listen((req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(PAGE));
  app.on('upgrade', upgrade('own'));
  other.on('upgrade', upgrade('other'));
  const origin = 'http://127.0.0.1:' + app.address().port;
  otherOrigin = 'http://127.0.0.1:' + other.address().port;
  const { chromium } = await import('@playwright/test');
  context = await chromium.launchPersistentContext(profile, browserLaunchOptions({ baseURL: origin, home: join(work, 'browser-home'), tmp: join(work, 'browser-tmp') }));
  console.log('browser started: ' + context.browser()?.version() + (browserSandboxOn() ? ' WITH ITS OWN SANDBOX ON' : ' (its own sandbox off: this is inside a box, and the box is the sandbox)') + '; started as the page run starts it (the same options and resolver rule)');
  const seen = [];
  watchRedirects(context, [origin, 'https://horizon-testnet.stellar.org'], problems);
  context.on('requestfailed', (request) => failed.push(request.method() + ' ' + request.url() + ' ' + (request.failure()?.errorText ?? '')));
  await context.addInitScript(plantOrganizerKey, { key: 'probe-value', origin });
  await context.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    const method = route.request().method();
    seen.push(method + ' ' + u.origin + u.pathname);
    try {
      // ONE address of the page's origin is left to the browser itself, for step 0 only: a document the browser
      // loaded by its own means, from which its own resolver rule can be tried (the page run leaves it none).
      if (u.origin === origin && u.pathname === '/by-the-browser') return await route.continue();
      if (u.origin === origin) return await route.fulfill({ response: await fetchWithoutRedirect(route) }); // as the page run does with EVERY request of the page to its own origin, a plain GET included
      // Another origin on this machine (which the page run refuses outright): answered by this probe's own fetch,
      // so that what a document or a frame of ANOTHER origin gets of the key can be looked at.
      if (u.origin === otherOrigin) return await route.fulfill({ response: await route.fetch({ maxRedirects: 0 }) });
      // The second wall, tried on purpose: two addresses of THIS MACHINE that the resolver rule does not except are
      // let through the interception here, so that it is the browser's own rule that must stop them.
      if (u.port === String(app.address().port) && (u.hostname === '127.0.0.2' || u.hostname === 'localhost')) return await route.continue();
      if (u.origin === 'https://horizon-testnet.stellar.org' && u.pathname === '/probe') {
        return await route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: JSON.stringify({ answered: 'by the interception' }) });
      }
      return await route.abort();
    } catch (error) {
      problems.push(String(error?.message ?? error).slice(0, 200));
      try {
        await route.abort();
      } catch {
        // answered already
      }
    }
  });
  // WebSockets, decided by the page run's own function: none is ever connected; another address is noted.
  const asked = { own: 0, elsewhere: 0 };
  await context.routeWebSocket(/.*/, (ws) => {
    asked[refuseWebSocket(ws, origin, problems)] += 1;
  });
  const page = context.pages()[0] ?? (await context.newPage());
  const opened = (url) =>
    page.evaluate(
      (address) =>
        new Promise((done) => {
          const ws = new WebSocket(address);
          const end = (word) => {
            try {
              ws.close();
            } catch {
              // closed already
            }
            done(word);
          };
          ws.onopen = () => end('opened');
          ws.onerror = () => end('failed');
          ws.onclose = () => end('closed');
          setTimeout(() => end('nothing in 5 seconds'), 5000);
        }),
      url,
    );
  const tried = (url, init) =>
    page.evaluate(
      async ([address, options]) => {
        try {
          const response = await fetch(address, options);
          return 'answered ' + response.status;
        } catch {
          return 'failed';
        }
      },
      [url, init ?? {}],
    );
  const keyHere = (frame) => frame.evaluate(() => window.localStorage.getItem('novagift_dev_wallet_secret'));

  // 0. THE BROWSER'S OWN SECOND WALL, tried from a document the browser loaded by its own means: let through the
  // interception on purpose, a name (localhost) and an address by number that is not 127.0.0.1 (127.0.0.2), both of
  // this machine, are stopped by the browser's resolver rule itself.
  const port = app.address().port;
  await page.goto('/by-the-browser', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  assert.equal(await tried('http://127.0.0.2:' + port + '/', { mode: 'no-cors' }), 'failed');
  assert.equal(await tried('http://localhost:' + port + '/', { mode: 'no-cors' }), 'failed');
  for (let i = 0; i < 40 && failed.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(failed.map((line) => line.replace(String(port), 'PORT')).sort(), ['GET http://127.0.0.2:PORT/ net::ERR_NAME_NOT_RESOLVED', 'GET http://localhost:PORT/ net::ERR_NAME_NOT_RESOLVED']);
  console.log("the browser's own rule stopped a name and an address by number that the interception had let through: " + failed.map((line) => line.replace(/^GET http:\/\/([^:]+):\S+ /, '$1 ')).sort().join('; '));
  failed.length = 0;
  // 1. The page loads from this machine (handed to the browser by the harness, as in the page run), and the key is in the application's own top document.
  await page.goto('/', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  assert.equal(await page.locator('#said').textContent(), 'loaded');
  assert.equal(await keyHere(page), 'probe-value');
  // 2. THE KEY GOES NOWHERE ELSE: not into a top document of another origin, not into a frame of another origin.
  await page.goto(otherOrigin + '/', { waitUntil: 'domcontentloaded', timeout: 60_000 });
  assert.equal(await keyHere(page), null, 'a document of another origin gets no key');
  await page.goto('/with-a-frame', { waitUntil: 'load', timeout: 60_000 });
  const frame = page.frames().find((one) => one !== page.mainFrame() && one.url().startsWith(otherOrigin));
  assert.ok(frame, 'the frame of the other origin loaded');
  assert.equal(await keyHere(frame), null, 'a frame of another origin gets no key');
  assert.equal(await keyHere(page), 'probe-value');
  console.log("the key is in the application's own top document, and in neither a document nor a frame of another origin");
  // 3. An https name is answered at the interception; another is refused there.
  assert.equal(await page.evaluate(async () => (await (await fetch('https://horizon-testnet.stellar.org/probe')).json()).answered), 'by the interception');
  assert.equal(await tried('https://example.org/'), 'failed');
  console.log('an https request was answered at the interception; another was refused there');
  // 5. REDIRECTS.
  assert.deepEqual(problems, []);
  // 5a. PREVENTED: a request that can change something (not a plain GET) is fetched by the harness with no redirect
  // followed. The 307 is not handed to the page, and NOTHING ARRIVES where it pointed.
  assert.equal(await tried('/change', { method: 'POST', body: 'x=1', headers: { 'content-type': 'application/x-www-form-urlencoded' } }), 'failed');
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^a redirect was answered and is not handed to the page: POST http:\/\/127\.0\.0\.1:[0-9]+\/change 307$/);
  assert.deepEqual(arrived, { landed: 0, landedPost: 0 });
  console.log('a POST answered with 307 was not handed to the page, and nothing arrived where the redirect pointed (arrivals there: ' + arrived.landedPost + ')');
  // 5b. PREVENTED TOO: a plain GET of the page's own origin answered with 302 is fetched by the harness like
  // everything else, is not handed to the browser, and NOTHING ARRIVES where it pointed.
  assert.equal(await tried('/moved'), 'failed');
  assert.equal(problems.length, 2);
  assert.match(problems[1], /^a redirect was answered and is not handed to the page: GET http:\/\/127\.0\.0\.1:[0-9]+\/moved 302$/);
  assert.deepEqual(arrived, { landed: 0, landedPost: 0 });
  console.log("a plain GET of the page's own origin answered with 302 was not handed to the browser either, and nothing arrived where it pointed (arrivals there: " + arrived.landed + ')');
  // 5c. WEBSOCKETS do not pass the interception, and NONE IS CONNECTED: one to the page's own origin is closed
  // unconnected and counted; one to ANOTHER PORT OF THIS MACHINE is closed unconnected and noted. Nothing arrives at
  // either port: the browser opens no connection of its own.
  const toOwn = await opened('ws://127.0.0.1:' + app.address().port + '/own');
  const elsewhere = await opened('ws://127.0.0.1:' + other.address().port + '/other');
  assert.notEqual(toOwn, 'opened');
  assert.notEqual(elsewhere, 'opened');
  assert.deepEqual(asked, { own: 1, elsewhere: 1 });
  assert.equal(problems.length, 3);
  assert.match(problems[2], /^a WebSocket to another address than the page's own was refused: ws:\/\/127\.0\.0\.1:[0-9]+\/other$/);
  assert.deepEqual(sockets, { own: 0, other: 0 });
  console.log("a WebSocket to the page's own origin was refused (" + toOwn + ') and one to another port of this machine was refused (' + elsewhere + ') and noted; arrivals at the two ports: ' + sockets.own + ' and ' + sockets.other);
  // 6. The browser's processes can be found by its profile's name (what ends them if this process is ended).
  const alive = processesOfProfile(profile).length;
  assert.ok(alive >= 1, "the browser's processes are found by its profile");
  await context.close();
  context = null;
  for (let i = 0; i < 30 && processesOfProfile(profile).length > 0; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(processesOfProfile(profile).length, 0);
  console.log("the browser's processes were found by its profile (" + alive + ') and none is left after it was closed');
  verdict = 'PASS';
} catch (error) {
  console.log('probe failed: ' + String(error?.message ?? error).split('\n').slice(0, 8).join(' | ').slice(0, 1200));
  console.log('  requests that failed: ' + JSON.stringify(failed.slice(-8)).slice(0, 700));
  console.log('  noted: ' + JSON.stringify(problems.slice(-6)).slice(0, 500));
} finally {
  try {
    await context?.close();
  } catch {
    verdict = 'FAIL';
  }
  for (const server of servers) {
    server.closeAllConnections?.();
    await new Promise((done) => server.close(() => done()));
  }
  if (work) rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (work && existsSync(work)) {
    console.log('the probe folder could not be removed');
    verdict = 'FAIL';
  } else console.log('the browser is closed and its folder is removed');
}
console.log('PAGE-PROBE ' + verdict);
process.exit(verdict === 'PASS' ? 0 : 1);
