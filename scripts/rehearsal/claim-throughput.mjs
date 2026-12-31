#!/usr/bin/env node
// Claim throughput behind one network address, measured on the simulated ledger only.
//
//   RIG_PORT_OFFSET=4500 node scripts/rehearsal/claim-throughput.mjs --offset 4500 --config normal --out <file.json>
//   RIG_PORT_OFFSET=4500 node scripts/rehearsal/claim-throughput.mjs --offset 4500 --config judge  --out <file.json>
//
// It starts its own sim rig at --offset with one configuration's rate-limit settings, measures, prints
// a table, writes JSON and stops every process it started (the database container stays, as after
// npm run demo). It refuses offset 0, any mode but sim, and a rig already running at that offset.
// Phases (--phases, default all four):
//   pace     guests behind ONE address claim different tickets of one funded event at steady paces
//            (--paces, a minute): accepted before the first refusal, which limiter refused and what
//            it answered, and how long until the first refused guest's retry (same ticket, every 3 s)
//            is accepted.
//   browser  the real claim page in Chromium for a few guests: API requests by route, open to paid.
//   payout   many guests on different addresses at once: claims a minute the one payout worker
//            confirms, and claim-to-paid times (the worker's own confirmedAt).
//   retry    a guest behind an address whose claim budget other guests used up follows the page's
//            advice ("wait a minute"), clicking confirm in the real page once a minute, same ticket.
// Every simulated client names its address in X-Forwarded-For, which the API trusts because both
// configurations set TRUST_PROXY=1 (the Docker path's own value, and the value .env.example gives a
// deployment behind one proxy). Every guest of a one-address run sends the same address.
// Nothing secret is printed or written: no keys, tokens, ticket codes or links.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { dirname, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Asset, Horizon, Keypair, Memo, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { ROOT, TESTNET_PASSPHRASE, loopbackUrl, rigPorts } from '../rig/lib/config.mjs';
import { answerPrivacyNotice } from './lib/privacy-notice.mjs';

// Only what decides a rate limit or the address it counts; everything else is the sim rig's own.
// SOROBAN_RPC_URL points at a closed loopback port so the API's health report never calls the
// Testnet RPC (QR claims and payouts never use Soroban).
const COMMON = { TRUST_PROXY: '1', SOROBAN_RPC_URL: 'http://127.0.0.1:9' };
export const CONFIGS = {
  // No rig marker: generalLimit() in server/src/middlewares/rate.ts gives 100 a minute.
  normal: { generalLimit: 100, env: { ...COMMON, RIG_MODE: '' } },
  // docker-compose.yml x-app-env: NODE_ENV development, RIG_MODE docker, TRUST_PROXY 1, so 1000 a
  // minute. The sim rig (npm run demo) has the same limits and leaves TRUST_PROXY unset.
  judge: { generalLimit: 1000, env: { ...COMMON, RIG_MODE: 'docker', NODE_ENV: 'development' } },
};
const PHASES = ['pace', 'browser', 'payout', 'retry'];
const AMOUNT_XLM = 3; // the simulated ledger's smallest gift that can open a new wallet
const THINK_MS = 2000; // open the page, paste an address, confirm: two pauses
// The claim page's receipt poll (src/components/guest/receiptPolling.ts, TICKET_RECEIPT_POLL).
const POLL = { fastMs: 4000, slowMs: 15000, fastForMs: 60_000, stopAfterMs: 600_000 };
const WATCHED = ['server/src/routes/qr.ts', 'server/src/lib/rate-limiter.ts', 'server/src/middlewares/rate.ts',
  'src/api/errorMessages.ts', 'src/pages/QrClaimPage.tsx', 'src/components/guest/receiptPolling.ts'];
// Documentation and benchmark ranges, never real clients.
const hostIp = (n) => '192.0.2.' + n;
const venueIp = (pace) => '203.0.113.' + ((pace % 249) + 1);
const ownIp = (i) => '198.18.' + Math.floor(i / 250) + '.' + ((i % 250) + 1);
const RETRY_IP = '203.0.113.251';

export function readArgs(argv, env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      offset: { type: 'string' }, config: { type: 'string' }, out: { type: 'string' }, mode: { type: 'string', default: 'sim' },
      phases: { type: 'string', default: PHASES.join(',') }, paces: { type: 'string', default: '6,12,30,60' },
      'arrival-minutes': { type: 'string', default: '6' }, 'payout-guests': { type: 'string', default: '200' },
      'browser-guests': { type: 'string', default: '3' }, 'retry-cap': { type: 'string', default: '150' },
    },
  });
  const offset = Number(values.offset);
  if (!/^\d{1,5}$/.test(values.offset ?? '') || offset < 1 || offset > 20000) throw new Error('--offset must be a rig port offset from 1 to 20000 (offset 0 is the main copy and is refused)');
  if (env.RIG_PORT_OFFSET && Number(env.RIG_PORT_OFFSET) !== offset) throw new Error('RIG_PORT_OFFSET names another offset than --offset');
  if (values.mode !== 'sim' || (env.RIG_MODE && env.RIG_MODE !== 'sim')) throw new Error('Simulated ledger only: the mode must be sim');
  if (!Object.hasOwn(CONFIGS, values.config ?? '')) throw new Error('--config must be normal or judge');
  if (!values.out) throw new Error('--out <file.json> is required');
  const numbers = (raw, name) => {
    const list = raw.split(',').map(Number);
    if (list.some((n) => !Number.isFinite(n) || n <= 0)) throw new Error(name + ' takes positive numbers');
    return list;
  };
  const phases = values.phases.split(',');
  if (phases.some((p) => !PHASES.includes(p))) throw new Error('--phases takes ' + PHASES.join(','));
  return {
    offset, config: values.config, out: resolve(values.out), phases, paces: numbers(values.paces, '--paces'),
    arrivalMinutes: numbers(values['arrival-minutes'], '--arrival-minutes')[0], payoutGuests: numbers(values['payout-guests'], '--payout-guests')[0],
    browserGuests: numbers(values['browser-guests'], '--browser-guests')[0], retryCap: numbers(values['retry-cap'], '--retry-cap')[0],
  };
}

/** Which limiter wrote a 429, from its body; null for any other answer. */
export function refusedBy(answer) {
  if (answer.status !== 429) return null;
  if (answer.json?.error === 'rate_limited' || answer.json?.error === 'claim_rate_limited') return 'claim'; // lib/rate-limiter.ts (C2 plans claim_rate_limited)
  if (/payout option/i.test(answer.text)) return 'payout-options';
  if (/^Too many requests, please try again later/.test(answer.text)) return 'general'; // express-rate-limit's default, middlewares/rate.ts apiLimiter
  return 'other';
}

export function stats(values) {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const mid = s.length >> 1;
  const round = (n) => Math.round(n * 10) / 10;
  return { n: s.length, median: round(s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2), p90: round(s[Math.ceil(0.9 * s.length) - 1]), max: round(s[s.length - 1]) };
}

const load = () => loadavg().map((n) => Math.round(n * 100) / 100);
const secs = (ms) => Math.round(ms / 100) / 10;
const xlm = (atomic) => (BigInt(atomic) / 10_000_000n) + '.' + (BigInt(atomic) % 10_000_000n).toString().padStart(7, '0');
const countBy = (items) => items.reduce((acc, k) => ({ ...acc, [k]: (acc[k] ?? 0) + 1 }), {});

function sourceState() {
  const git = (...args) => {
    try { return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
  };
  const hash = (f) => createHash('sha256').update(readFileSync(resolve(ROOT, f))).digest('hex').slice(0, 16);
  const head = git('rev-parse', '--short', 'HEAD');
  return {
    root: ROOT, head: head ?? 'not a git checkout', qrTsDiffStat: head ? git('diff', '--stat', '--', 'server/src/routes/qr.ts') || 'no change against HEAD' : null,
    claimLimitsModule: readdirSync(resolve(ROOT, 'server/src/routes')).filter((f) => /claim.?limit/i.test(f)),
    sha256: Object.fromEntries(WATCHED.map((f) => [f, hash(f)])),
  };
}

export function makeContext(offset) {
  const ports = rigPorts(offset);
  const ctx = { api: loopbackUrl(ports.api), web: loopbackUrl(ports.web), sim: loopbackUrl(ports.sim) };
  ctx.horizon = new Horizon.Server(ctx.sim, { allowHttp: true });
  ctx.call = async (method, path, { ip, body, token } = {}) => {
    const headers = { 'content-type': 'application/json' };
    if (ip && ip !== '127.0.0.1') headers['x-forwarded-for'] = ip;
    if (token) headers.authorization = 'Bearer ' + token;
    const res = await fetch(ctx.api + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* express-rate-limit answers in plain text */ }
    const header = (name) => (res.headers.get(name) === null ? null : Number(res.headers.get(name)));
    return { status: res.status, json, text, at: Date.now(), limit: header('ratelimit-limit'), remaining: header('ratelimit-remaining'), retryAfter: res.headers.get('retry-after') };
  };
  return ctx;
}

const ok = (answer, what) => {
  if (answer.status !== 200) throw new Error(what + ' answered HTTP ' + answer.status + ' ' + (answer.json?.error ?? answer.text.slice(0, 80)));
  return answer.json;
};
const answerOf = (a, step) => ({ step, status: a.status, at: a.at, by: refusedBy(a), error: a.json?.error ?? null, message: a.status === 200 ? null : String(a.json?.message ?? a.text).slice(0, 160), retryAfter: a.retryAfter });

/** A funded, active POOL event with count tickets, made through the API by a fresh host on its own address. */
let hosts = 0;
export async function fundedEvent(ctx, count, label, sharedAddress) {
  const ip = sharedAddress ?? hostIp(++hosts);
  const host = Keypair.random();
  if (!(await fetch(ctx.sim + '/friendbot?addr=' + host.publicKey())).ok) throw new Error('the simulated Friendbot refused');
  // A slow-rail event can outlast Studio's 15-minute session. The disposable
  // host must explicitly sign a fresh SEP-10 challenge to continue observing it.
  let token;
  const signIn = async () => {
    const challenge = ok(await ctx.call('POST', '/auth/sep10/challenge', { ip, body: { account: host.publicKey() } }), 'SEP-10 challenge');
    const tx = TransactionBuilder.fromXDR(challenge.xdr, TESTNET_PASSPHRASE);
    tx.sign(host);
    const session = ok(await ctx.call('POST', '/auth/sep10/verify', { ip, body: { signedXDR: tx.toXDR() } }), 'SEP-10 verify');
    if (session.sub !== host.publicKey() || !session.token) throw new Error('Unexpected host identity');
    token = session.token;
  };
  await signIn();
  const as = (method, path, body) => ctx.call(method, path, { ip, body, token });
  const created = await as('POST', '/api/qr/projects', { name: sharedAddress ? label : 'Throughput ' + label, assetCode: 'XLM', budget: String(count * AMOUNT_XLM) });
  const { project } = ok(created, 'create project');
  const { event } = ok(await as('POST', '/api/qr/events', {
    projectId: project.id, startAt: new Date(Date.now() - 60_000).toISOString(), endAt: new Date(Date.now() + 4 * 3600_000).toISOString(),
    eventType: 'POOL', poolSize: count, amount: String(AMOUNT_XLM), graceMinutes: 0, redemptionDays: 5, redemptionMode: 'AFTER_EVENT',
  }), 'create event');
  for (let made = 0; made < count; made += 2000) ok(await as('POST', '/api/qr/events/' + event.id + '/codes', { count: Math.min(2000, count - made) }), 'generate tickets');
  const codes = ok(await as('GET', '/api/qr/projects/' + project.id), 'project detail').project.qrEvent.codes.map((c) => c.code);
  if (codes.length !== count) throw new Error('asked for ' + count + ' tickets, the project lists ' + codes.length);
  const { deposit } = ok(await as('GET', '/api/qr/projects/' + project.id + '/funding'), 'funding').funding;
  const payment = new TransactionBuilder(await ctx.horizon.loadAccount(host.publicKey()), { fee: '100', networkPassphrase: TESTNET_PASSPHRASE })
    .addOperation(Operation.payment({ destination: deposit.destination, asset: Asset.native(), amount: xlm(deposit.amountDueAtomic) }))
    .addMemo(Memo.text(deposit.memo)).setTimeout(60).build();
  payment.sign(host);
  const { hash } = await ctx.horizon.submitTransaction(payment);
  ok(await as('POST', '/api/qr/projects/' + project.id + '/deposits', { txHash: hash }), 'record deposit');
  ok(await as('POST', '/api/qr/projects/' + project.id + '/activate'), 'activate');
  return { codes, projectId: project.id, eventId: event.id, as, signIn, payouts: async () => ok(await as('GET', '/api/outbox/projects/' + project.id + '/payouts'), 'payouts').payouts };
}

/**
 * Counts one run's answers: requests, refusals by limiter, and the general limiter's lowest remaining.
 * Routes with their own express-rate-limit (payout options, project creation) overwrite the RateLimit
 * headers, so only the other routes' headers describe the general limiter.
 */
function tracker() {
  const t = { requests: 0, lowestRemaining: null, refusals: [] };
  t.track = (a, general = true) => {
    t.requests += 1;
    if (general && a.remaining !== null) t.lowestRemaining = Math.min(t.lowestRemaining ?? Infinity, a.remaining);
    if (a.status === 429) t.refusals.push(refusedBy(a));
  };
  return t;
}

/** One guest as the claim page behaves (see the browser phase): open, paste an address, confirm. */
async function guestClaim(ctx, run, code, ip, wallet = Keypair.random().publicKey()) {
  const g = { code, ip, wallet, requests: 0, side: [], claim: null };
  const send = async (method, path, body, step) => {
    const a = await ctx.call(method, path, { ip, body });
    g.requests += 1;
    run.track(a, !path.startsWith('/api/qr/payout-options'));
    if (a.status === 429 && step) g.side.push(step + ':' + refusedBy(a));
    return a;
  };
  g.send = send;
  const [ticket] = await Promise.all([send('GET', '/api/qr/' + encodeURIComponent(code)), send('GET', '/api/qr/settings', undefined, 'settings')]);
  if (ticket.status !== 200) return Object.assign(g, { claim: answerOf(ticket, 'open') }); // the page cannot show the ticket
  await sleep(THINK_MS);
  await send('GET', '/api/qr/payout-options?address=' + wallet + '&code=' + encodeURIComponent(code), undefined, 'payout-options'); // a refusal only hides USDC
  await sleep(THINK_MS);
  g.claim = answerOf(await send('POST', '/api/qr/claim', { code, wallet }), 'claim');
  return g;
}

/** The guest's own retry: reopen the ticket if that was refused, else press confirm again. */
async function retryClaim(g) {
  if (g.claim.step === 'open') {
    const [ticket] = await Promise.all([g.send('GET', '/api/qr/' + encodeURIComponent(g.code)), g.send('GET', '/api/qr/settings', undefined, 'settings')]);
    if (ticket.status !== 200) return (g.claim = answerOf(ticket, 'open'));
    await g.send('GET', '/api/qr/payout-options?address=' + g.wallet + '&code=' + encodeURIComponent(g.code), undefined, 'payout-options');
  }
  return (g.claim = answerOf(await g.send('POST', '/api/qr/claim', { code: g.code, wallet: g.wallet }), 'claim'));
}

/** The page's receipt poll after an accepted claim, until the payout settles or the deadline. */
async function watchReceipt(g, deadline) {
  const start = Date.now();
  for (let first = true; Date.now() - start < POLL.stopAfterMs && Date.now() < deadline; first = false) {
    if (!first) await sleep(Date.now() - start < POLL.fastForMs ? POLL.fastMs : POLL.slowMs);
    const a = await g.send('GET', '/api/qr/' + encodeURIComponent(g.code), undefined, 'receipt');
    const status = a.json?.payout?.status;
    if (status === 'confirmed' || status === 'failed') return (g.paid = { status, at: a.at });
  }
  return null;
}

async function paceRun(ctx, pace, arrivalMinutes) {
  const ip = venueIp(pace);
  const event = await fundedEvent(ctx, Math.ceil(pace * arrivalMinutes) + 1, 'pace ' + pace);
  const run = tracker();
  const startLoad = load();
  const t0 = Date.now();
  const guests = [];
  const receipts = [];
  let refusedAt = null;
  const arrive = async (code) => {
    const g = await guestClaim(ctx, run, code, ip);
    if (g.claim.status === 200) receipts.push(watchReceipt(g, t0 + 20 * 60_000));
    else if (g.claim.status === 429) refusedAt = Math.min(refusedAt ?? Infinity, g.claim.at);
    return g;
  };
  // Guests keep arriving until the first refusal; the ones already on the page still confirm.
  while (refusedAt === null && guests.length < event.codes.length - 1 && Date.now() - t0 < arrivalMinutes * 60_000) {
    guests.push(arrive(event.codes[guests.length]));
    const wake = t0 + guests.length * (60_000 / pace);
    while (refusedAt === null && Date.now() < wake) await sleep(Math.min(100, wake - Date.now()));
  }
  const done = await Promise.all(guests);
  const accepted = done.filter((g) => g.claim.status === 200);
  const refused = done.filter((g) => g.claim.status === 429).sort((a, b) => a.claim.at - b.claim.at);
  const first = refused[0];
  let recovery = null;
  if (first) {
    const firstAnswer = { ...first.claim };
    const retries = [];
    while (Date.now() - firstAnswer.at < 8 * 60_000) {
      await sleep(3000);
      const answer = await retryClaim(first);
      retries.push(answer.by ?? String(answer.status));
      if (answer.status !== 429) break;
    }
    const windowStart = Math.min(...accepted.map((g) => g.claim.at));
    recovery = {
      acceptedAgain: first.claim.status === 200,
      secondsAfterFirstRefusal: secs(first.claim.at - firstAnswer.at),
      secondsAfterFirstAcceptedClaim: secs(first.claim.at - windowStart),
      retriesEvery3s: retries.length, retryAnswers: countBy(retries),
    };
    if (first.claim.status === 200) receipts.push(watchReceipt(first, Date.now() + 5 * 60_000));
    first.firstAnswer = firstAnswer;
  }
  await Promise.all(receipts);
  const paid = accepted.filter((g) => g.paid);
  return {
    pacePerMinute: pace, address: ip, arrivals: done.length,
    acceptedBeforeFirstRefusal: first ? accepted.filter((g) => g.claim.at < first.firstAnswer.at).length : accepted.length,
    acceptedTotal: accepted.length, refusedGuests: refused.length, otherFailures: countBy(done.filter((g) => ![200, 429].includes(g.claim.status)).map((g) => g.claim.status + ' ' + g.claim.error)),
    firstRefusal: first ? { guest: done.indexOf(first) + 1, secondsAfterFirstArrival: secs(first.firstAnswer.at - t0), ...first.firstAnswer, at: undefined } : null,
    recovery,
    generalLimitLowestRemaining: run.lowestRemaining,
    refusalsByLimiter: countBy(run.refusals), sideRefusals: countBy(done.flatMap((g) => g.side)),
    requestsPerPaidGuest: stats(paid.map((g) => g.requests)), retryingGuestRequests: first ? first.requests : null,
    claimToPaidSeconds: stats(paid.map((g) => (g.paid.at - g.claim.at) / 1000)),
    requestsSent: run.requests, seconds: secs(Date.now() - t0), load: { start: startLoad, end: load() },
  };
}

async function payoutRun(ctx, n) {
  const event = await fundedEvent(ctx, n, 'payout');
  const run = tracker();
  const startLoad = load();
  const t0 = Date.now();
  const spreadMs = 1000; // every guest opens the page within 1 s, so the claims queue up ahead of the one worker
  const guests = await Promise.all(event.codes.map(async (code, i) => {
    await sleep((i * spreadMs) / n);
    const g = await guestClaim(ctx, run, code, ownIp(i));
    if (g.claim.status === 200) await watchReceipt(g, t0 + 10 * 60_000);
    return g;
  }));
  const accepted = guests.filter((g) => g.claim.status === 200);
  const payouts = new Map((await event.payouts()).map((p) => [p.destination, p]));
  const confirmed = accepted.map((g) => ({ g, p: payouts.get(g.wallet) })).filter(({ p }) => p?.confirmedAt);
  const times = confirmed.map(({ p }) => Date.parse(p.confirmedAt)).sort((a, b) => a - b);
  const firstClaim = Math.min(...accepted.map((g) => g.claim.at));
  const lastClaim = Math.max(...accepted.map((g) => g.claim.at));
  return {
    guests: n, distinctAddresses: n, claimsAccepted: accepted.length, claimFailures: countBy(guests.filter((g) => g.claim.status !== 200).map((g) => g.claim.status + ' ' + (g.claim.error ?? g.claim.by))),
    confirmed: confirmed.length, failed: [...payouts.values()].filter((p) => p.status === 'failed').length,
    claimsArrivedOverSeconds: secs(lastClaim - firstClaim), lastPaidSecondsAfterLastClaim: times.length ? secs(times.at(-1) - lastClaim) : null,
    // Paid more than 3 s (one 2 s worker tick plus a payout) after the last claim: the worker, not the claims, set the pace.
    workerSaturated: times.length ? times.at(-1) - lastClaim > 3000 : null,
    paidPerMinuteFirstClaimToLastPaid: times.length ? Math.round((times.length / ((times.at(-1) - firstClaim) / 60_000)) * 10) / 10 : null,
    paidPerMinuteFirstPaidToLastPaid: times.length > 1 ? Math.round(((times.length - 1) / ((times.at(-1) - times[0]) / 60_000)) * 10) / 10 : null,
    claimToPaidSeconds: stats(confirmed.map(({ g, p }) => (Date.parse(p.confirmedAt) - g.claim.at) / 1000)),
    requestsPerGuest: stats(accepted.map((g) => g.requests)), refusalsByLimiter: countBy(run.refusals),
    requestsSent: run.requests, seconds: secs(Date.now() - t0), load: { start: startLoad, end: load() },
  };
}

/** Browser helpers: loopback only, the privacy banner answered, failures never quoting a ticket link. */
async function guestPage(browser, ctx, ip, blocked) {
  const context = await browser.newContext({ baseURL: ctx.web, extraHTTPHeaders: { 'x-forwarded-for': ip } });
  await context.route('**/*', (route) => {
    const { hostname } = new URL(route.request().url());
    if (hostname === '127.0.0.1' || hostname === 'localhost') return route.continue();
    blocked.push(hostname);
    return route.abort();
  });
  const page = await context.newPage();
  await answerPrivacyNotice(page);
  // The rig's Vite dev server reloads open pages when files change (other builders edit this tree); count it.
  const nav = { loads: 0 };
  page.on('load', () => { nav.loads += 1; }); // one per document load: the first visit, then each reload
  return { context, page, nav };
}
/** A reload empties the address field; a guest pastes the address again before pressing confirm. */
async function ensureAddress(page, wallet) {
  const input = page.getByTestId('wallet-address-input');
  await input.waitFor({ timeout: 30_000 });
  if ((await input.inputValue()) === wallet) return false;
  await input.fill(wallet);
  await page.waitForTimeout(THINK_MS);
  return true;
}
const redacted = (error, code) => new Error(String(error?.message ?? error).split(code).join(code.slice(0, 3) + '...').replace(/code=[^&\s"']+/g, 'code=...').slice(0, 300));
const routeOf = (url, code, wallet) => (url.pathname + (url.search ? '?' + [...url.searchParams.keys()].join('&') : '')).split(encodeURIComponent(code)).join(':code').split(code).join(':code').split(wallet).join(':address');

async function browserRun(ctx, n) {
  const { chromium } = await import('@playwright/test');
  const event = await fundedEvent(ctx, n + 3, 'browser');
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  const blocked = [];
  const guests = [];
  const startLoad = load();
  try {
    for (let i = 0; guests.filter((g) => !g.disturbedByDevServerReload).length < n && i < n + 3; i += 1) {
      const code = event.codes[i];
      const wallet = Keypair.random().publicKey();
      const { context, page, nav } = await guestPage(browser, ctx, ownIp(1000 + i), blocked);
      const seen = [];
      page.on('request', (req) => {
        const url = new URL(req.url());
        if (url.origin === ctx.web && /^\/(api|auth|hooks)\//.test(url.pathname)) seen.push({ at: Date.now(), route: req.method() + ' ' + routeOf(url, code, wallet) });
      });
      try {
        const opened = Date.now();
        await page.goto('/qr-claim?code=' + encodeURIComponent(code));
        await page.getByTestId('claim-amount').waitFor({ timeout: 30_000 });
        await page.getByTestId('wallet-address-input').fill(wallet);
        await page.waitForTimeout(THINK_MS);
        await ensureAddress(page, wallet);
        const confirmedAt = Date.now();
        await page.getByTestId('claim-confirm').click();
        await page.locator('[data-testid="claim-receipt"][data-status="confirmed"]').waitFor({ timeout: 180_000 });
        const paidAt = Date.now();
        await page.waitForTimeout(5000); // anything the page still sends once it shows paid
        guests.push({
          guest: i + 1, requestsUntilPaid: seen.filter((s) => s.at <= paidAt).length, requestsIncluding5sAfter: seen.length,
          byRoute: countBy(seen.map((s) => s.route)), order: seen.map((s) => s.route),
          openToPaidSeconds: secs(paidAt - opened), confirmToPaidSeconds: secs(paidAt - confirmedAt),
          disturbedByDevServerReload: nav.loads > 1,
        });
      } catch (error) {
        throw redacted(error, code);
      } finally {
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
  return { guests, blockedNonLoopbackRequests: countBy(blocked), load: { start: startLoad, end: load() } };
}

async function retryRun(ctx, cap) {
  const { chromium } = await import('@playwright/test');
  const event = await fundedEvent(ctx, cap + 1, 'retry');
  const startLoad = load();
  // Other guests at the venue claim first (bare claims, valid tickets) until the address is refused.
  let spent = 0;
  let spendRefusal = null;
  for (; spent < cap; spent += 1) {
    const a = await ctx.call('POST', '/api/qr/claim', { ip: RETRY_IP, body: { code: event.codes[spent], wallet: Keypair.random().publicKey() } });
    if (a.status !== 200) { spendRefusal = answerOf(a, 'claim'); break; }
  }
  const code = event.codes[cap];
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
  const blocked = [];
  const attempts = [];
  let result = null;
  let reloads = null;
  try {
    const { context, page, nav } = await guestPage(browser, ctx, RETRY_IP, blocked);
    const wallet = Keypair.random().publicKey();
    let refills = 0;
    const answers = [];
    page.on('response', async (res) => {
      if (res.request().method() !== 'POST' || new URL(res.url()).pathname !== '/api/qr/claim') return;
      const text = await res.text().catch(() => '');
      let json = null;
      try { json = JSON.parse(text); } catch { /* plain text */ }
      answers.push({ status: res.status(), json, text, retryAfter: res.headers()['retry-after'] ?? null });
    });
    try {
      await page.goto('/qr-claim?code=' + encodeURIComponent(code));
      await page.getByTestId('claim-amount').waitFor({ timeout: 30_000 });
      await page.getByTestId('wallet-address-input').fill(wallet);
      await page.waitForTimeout(THINK_MS);
      const t0 = Date.now();
      for (let attempt = 1; attempt <= 8; attempt += 1) {
        if (attempt > 1) await page.waitForTimeout(60_000 - ((Date.now() - t0) % 60_000)); // "Wait a minute, then try again."
        if (await ensureAddress(page, wallet)) refills += 1;
        const before = answers.length;
        const at = Date.now();
        await page.getByTestId('claim-confirm').click();
        for (const until = Date.now() + 30_000; answers.length === before; await page.waitForTimeout(100)) {
          if (Date.now() > until) throw new Error('the page sent no claim within 30 s of the click');
        }
        const a = answers[before];
        const outcome = a.status === 200 ? 'success' : 'error';
        if (outcome === 'success') await page.getByTestId('claim-success').waitFor({ timeout: 30_000 });
        else await page.getByTestId('claim-error').first().waitFor({ timeout: 30_000 });
        await page.waitForTimeout(300);
        attempts.push({
          attempt, secondsAfterFirstAttempt: secs(at - t0), status: a.status, by: refusedBy(a), error: a.json?.error ?? null, retryAfter: a.retryAfter,
          screen: outcome === 'error' ? ((await page.getByTestId('claim-error').first().textContent()) ?? '').trim().slice(0, 200) : 'claim accepted',
        });
        if (outcome === 'success') {
          await page.locator('[data-testid="claim-receipt"][data-status="confirmed"]').waitFor({ timeout: 180_000 });
          result = { acceptedOnAttempt: attempt, secondsAfterFirstRefusal: secs(at - t0), paid: true };
          break;
        }
      }
    } catch (error) {
      throw redacted(error, code);
    } finally {
      reloads = { devServerReloads: nav.loads - 1, addressPastedAgainAfterReload: refills };
      await context.close();
    }
  } finally {
    await browser.close();
  }
  return { address: RETRY_IP, otherGuestsAcceptedBeforeRefusal: spent, spendRefusal, attempts, result, ...reloads, blockedNonLoopbackRequests: countBy(blocked), load: { start: startLoad, end: load() } };
}

function table(report) {
  const rows = [];
  rows.push('Claim throughput, ' + report.config.name + ' configuration (general limit ' + report.config.generalLimitObserved + ' a minute observed), sim, offset ' + report.offset);
  for (const p of report.paces ?? []) {
    const f = p.firstRefusal;
    rows.push('  ' + String(p.pacePerMinute).padStart(3) + '/min  accepted before first refusal ' + String(p.acceptedBeforeFirstRefusal).padStart(3) +
      (f ? '  refused by ' + f.by + ' limiter at guest ' + f.guest + ' (' + f.status + ' ' + (f.error ?? '') + ' "' + f.message + '")' : '  no refusal') +
      (p.recovery ? '  accepted again after ' + p.recovery.secondsAfterFirstRefusal + ' s (' + p.recovery.secondsAfterFirstAcceptedClaim + ' s after the first accepted claim)' : '') +
      '  general limit lowest remaining ' + p.generalLimitLowestRemaining + '  load ' + p.load.start[0] + '->' + p.load.end[0]);
  }
  for (const g of report.browser?.guests ?? []) rows.push('  browser guest ' + g.guest + ': ' + g.requestsUntilPaid + ' API requests open to paid (' + g.openToPaidSeconds + ' s): ' + g.order.join(', '));
  const o = report.payout;
  if (o) rows.push('  payout worker: ' + o.confirmed + '/' + o.claimsAccepted + ' paid, ' + o.paidPerMinuteFirstPaidToLastPaid + ' a minute (first to last paid; worker saturated: ' + o.workerSaturated + '), claim to paid median ' + o.claimToPaidSeconds?.median + ' s, slowest ' + o.claimToPaidSeconds?.max + ' s  load ' + o.load.start[0] + '->' + o.load.end[0]);
  const r = report.retry;
  if (r) rows.push('  retry once a minute: ' + r.otherGuestsAcceptedBeforeRefusal + ' other claims first; ' + r.attempts.length + ' attempts; ' + (r.result ? 'accepted ' + r.result.secondsAfterFirstRefusal + ' s after the first refusal' : 'never accepted') + '; screen: "' + (r.attempts[0]?.screen ?? '') + '"');
  return rows.join('\n');
}

async function main() {
  const args = readArgs(process.argv.slice(2));
  const config = CONFIGS[args.config];
  const { startRig } = await import('../rig/lib/launcher.mjs');
  const report = { tool: 'scripts/rehearsal/claim-throughput.mjs', mode: 'sim', offset: args.offset, startedAt: new Date().toISOString(), sourceAtStart: sourceState(), load: { start: load() } };
  const rig = await startRig({ mode: 'sim', offset: args.offset, quiet: true, extraEnv: config.env });
  const stop = async () => { await rig.stop(); };
  process.once('SIGINT', () => stop().finally(() => process.exit(130)));
  process.once('SIGTERM', () => stop().finally(() => process.exit(143)));
  try {
    const ctx = makeContext(args.offset);
    // The configuration must be the one in force, and X-Forwarded-For must be trusted, before anything counts.
    const [a, b] = await Promise.all([ctx.call('GET', '/api/health', { ip: hostIp(250) }), ctx.call('GET', '/api/health', { ip: hostIp(251) })]);
    if (a.limit !== config.generalLimit) throw new Error('the API applies a general limit of ' + a.limit + ', not ' + config.generalLimit + ': the configuration did not take effect');
    if (a.remaining !== a.limit - 1 || b.remaining !== b.limit - 1) throw new Error('X-Forwarded-For is not trusted (TRUST_PROXY): addresses would share one bucket');
    report.config = { name: args.config, envOverrides: config.env, generalLimitObserved: a.limit, addressing: 'X-Forwarded-For, trusted with TRUST_PROXY=1; fresh addresses start at ' + (a.limit - 1) + ' remaining' };
    console.log('[measure] ' + args.config + ': general limit ' + a.limit + ' a minute; X-Forwarded-For trusted');
    if (args.phases.includes('pace')) {
      report.paces = [];
      for (const pace of args.paces) {
        console.log('[measure] one address, ' + pace + ' guests a minute');
        report.paces.push(await paceRun(ctx, pace, args.arrivalMinutes));
      }
    }
    if (args.phases.includes('browser')) { console.log('[measure] browser guests'); report.browser = await browserRun(ctx, args.browserGuests); }
    if (args.phases.includes('payout')) { console.log('[measure] payout worker, ' + args.payoutGuests + ' guests on their own addresses'); report.payout = await payoutRun(ctx, args.payoutGuests); }
    if (args.phases.includes('retry')) { console.log('[measure] retry once a minute in the page'); report.retry = await retryRun(ctx, args.retryCap); }
  } finally {
    await stop();
    report.endedAt = new Date().toISOString();
    report.load.end = load();
    report.sourceAtEnd = sourceState();
    mkdirSync(dirname(args.out), { recursive: true });
    writeFileSync(args.out, JSON.stringify(report, null, 2) + '\n');
  }
  console.log(table(report));
  console.log('[measure] wrote ' + args.out);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error('[measure] FAILED: ' + error.message);
    process.exit(1);
  });
}
