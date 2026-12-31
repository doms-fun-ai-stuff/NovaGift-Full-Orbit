// What the live command (run.mjs --mode testnet) looks at before it starts, after each start of the rig, and after each
// part that pays. Each check is a function of what it is given and returns null or the reason to stop, so that the whole
// list is tested without a rig and without a network (live-checks.test.mjs).
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { ROOT, TESTNET_HORIZON, rigPorts } from '../../rig/lib/config.mjs';
import { withPrisma } from '../../rig/lib/db.mjs';
import { derivedSettings } from '../../rig/lib/envfile.mjs';
import { RELAY_FILE } from '../../rig/lib/mail-relay.mjs';
import { portFree } from '../../rig/lib/probe.mjs';
import { HorizonUnreachable, RateLimited, createHorizonClient } from './horizon-client.mjs';
import { CIRCLE_TESTNET_USDC_ISSUER } from './payment-guard.mjs';

// ---------------------------------------------------------------- before anything starts

/** The RIG_ names this command reads itself: the offset, and the two switches it sets for each step. */
const OWN_NAMES = ['RIG_PORT_OFFSET', 'RIG_BOUND_GIFTS', 'RIG_VERIFIED_NAMES'];

/** Families of settings of which no member may come from the shell. DOTENV_: they name another settings file, or let it win over the rig's own. */
const REFUSED_FAMILIES = /^(DOTENV_|RIG_|RESEND_|MAIL_|SMTP_|VITE_|NOVAGIFT_|SIM_|STUDIO_USDC_|LEDGER_CHECK_|HORIZON_|DISTRIBUTION_|WEB_AUTH_|OUTBOX_|REFLECTOR_|USDC_|VERIFIED_NAMES|BOUND_GIFTS)/;

/** Settings the server, the tests or the browser read that belong to no family and are not in a rig's settings file. */
const REFUSED_NAMES = [
  'REHEARSAL_EVIDENCE', 'REHEARSAL_REPORT', 'REHEARSAL_OUTPUT_DIR', 'REHEARSAL_PAYMENT_GUARD',
  'STELLAR_RPC_URL', 'REDIS_URL', 'FROM_EMAIL', 'FEE_SPONSOR', 'PAYOUT_SLIPPAGE_BPS', 'CORS_ALLOWED_ORIGINS', 'TRUST_PROXY',
  'JWT_EXPIRES_IN', 'SKIP_SECRET_VALIDATION', 'ENABLE_AMM', 'ENABLE_REFLECTOR', 'LAUNCHTUBE_URL', 'PWDEBUG', 'NODE_OPTIONS', 'NODE_TLS_REJECT_UNAUTHORIZED',
];

/** Every name a rig's settings file gives its processes (DATABASE_URL, HORIZON_URL, NETWORK_PASSPHRASE, ...), the secrets among them. */
const settingsFileNames = () => [
  ...Object.keys(derivedSettings('testnet', 1, { RIG_DB_PASSWORD: '' })),
  'JWT_SECRET', 'LINK_SIGNING_KEY', 'POSTER_SIGNING_KEY', 'ESCROW_WEBHOOK_SECRET',
];

/** The variables of this shell that could point the run elsewhere or change what it does, by name only. An empty one counts as unset. */
export function refusedVariables(env) {
  const exact = new Set([...REFUSED_NAMES, ...settingsFileNames()]);
  return Object.keys(env).filter((name) => env[name] && !OWN_NAMES.includes(name) && (exact.has(name) || REFUSED_FAMILIES.test(name))).sort();
}

export function shellProblem(env) {
  const names = refusedVariables(env);
  if (!names.length) return null;
  return `Refused: this shell carries ${names.join(', ')}. The live run takes its settings from its own files only. Unset ${names.length === 1 ? 'it' : 'them'} and start again. Nothing was sent`;
}

/** Settings files that the servers (dotenv) or the page (Vite) would read beside the rig's own, and real mail that was set up. */
export function folderProblem(root = ROOT, relay = RELAY_FILE) {
  const found = readdirSync(root).filter((name) => /^\.env(\.|$)/.test(name) && name !== '.env.example').sort();
  if (existsSync(relay)) found.push('.rig/mail-relay.json');
  return found.length ? `Refused: ${found.join(', ')} ${found.length === 1 ? 'is' : 'are'} in this folder and can change the run or send real mail. Use a folder without ${found.length === 1 ? 'it' : 'them'}. Nothing was sent` : null;
}

/** A rig that runs already is never used: nobody knows with which settings it was started. */
export async function portsProblem(offset, free = portFree) {
  const busy = [];
  for (const [name, port] of Object.entries(rigPorts(offset))) if (!(await free(port))) busy.push(`${name} on ${port}`);
  return busy.length ? `Refused: ${busy.join(', ')} in use at RIG_PORT_OFFSET=${offset}. The live run starts its own rig and never uses one that is there (npm run rig:down -- --db stops a rig of this folder). Nothing was sent` : null;
}

/** The snapshot has to be there, be of Testnet, and hold every wallet of this session as it was at the start. */
export function snapshotProblem(path, accounts) {
  if (!existsSync(path)) return 'there is no snapshot of this date, and the audit explains every payment from one that was taken before the first';
  let snapshot = null;
  try {
    snapshot = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return 'the snapshot of this date cannot be read';
  }
  const held = new Set(Object.values(snapshot?.accounts ?? {}).map(({ publicKey }) => publicKey));
  const missing = Object.entries(accounts).filter(([, key]) => !held.has(key)).map(([role]) => role);
  return missing.length ? `the snapshot of this date does not hold ${missing.join(', ')}` : null;
}

// ---------------------------------------------------------------- after each start of the rig

/** What the running servers say of themselves: the public settings, through the web app, and the health of the local inbox. */
export async function readRig({ web, mail }, get = fetch) {
  const json = async (url) => {
    const res = await get(url, { signal: AbortSignal.timeout(10_000) });
    return res.ok ? res.json() : null;
  };
  return { settings: await json(`${web}/api/qr/settings`).catch(() => null), inbox: await json(`${mail}/health`).catch(() => null) };
}

export function rigProblem({ settings, inbox }, { boundGifts }) {
  if (!settings) return 'the settings of the running rig could not be read';
  if (String(settings.network).toUpperCase() !== 'TESTNET') return 'the running rig is not on Testnet';
  if (settings.verifiedNames !== false) return 'usernames are not off in the running rig';
  if (settings.boundGifts !== boundGifts) return `gifts to a wallet are ${settings.boundGifts ? 'on' : 'off'} in the running rig, and this part needs them ${boundGifts ? 'on' : 'off'}`;
  if (settings.studioUsdcFunding) return 'USDC funding is on in the running rig';
  if (inbox?.role !== 'mail-sink') return 'the local inbox could not be read';
  if (inbox.relay?.enabled !== false) return 'the local inbox forwards mail to a real one';
  return null;
}

// ---------------------------------------------------------------- after each part

/** Where the logs of a rig end now, so that a later look reads only what was written since. */
export function logMarks(dir) {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(readdirSync(dir).filter((name) => name.endsWith('.log')).map((name) => [name, statSync(join(dir, name)).size]));
}

/** What the logs of a rig hold beyond the marks: { name: text }. */
export function logsSince(dir, marks) {
  return Object.fromEntries(Object.keys(logMarks(dir)).map((name) => {
    const handle = openSync(join(dir, name), 'r');
    try {
      const { size } = fstatSync(handle);
      const from = (marks[name] ?? 0) <= size ? marks[name] ?? 0 : 0; // a log that was begun again is read whole
      const bytes = Buffer.alloc(size - from);
      readSync(handle, bytes, 0, bytes.length, from);
      return [name, bytes.toString('utf8')];
    } finally {
      closeSync(handle);
    }
  }));
}

/** Words of a refusal by Horizon. The servers say horizon_unavailable for a 429 and for a timeout alike: both count. */
const LEDGER_REFUSED = /\bHTTP 429\b|\bstatus code 429\b|Too Many Requests|horizon_unavailable|horizon[^\n]{0,40}\b429\b|\b429\b[^\n]{0,40}horizon/i;
/** Numbers in a log line that are no status: how long an answer took ("responseTime":429), an id, a port. */
const OTHER_NUMBERS = /"(?!status(?:Code)?")[^"\n]+":\s*-?[\d.]+|\b\d+\s?ms\b/g;
/** An answer of our own API that means "the ledger could not be read". Its access log names no address and no reason. */
const API_WITHOUT_LEDGER = /"statusCode":\s*50[234]\b/;
/** Our own API's limits (reads, creations, claims). They are not Horizon's, and the tests wait for them by design. */
const OWN_LIMIT = /"statusCode":\s*429\b/;

/** Counts, never a line: { refused: { worker: 2 }, ownLimit: 1 }. */
export function refusalsInLogs(logs) {
  const refused = {};
  let ownLimit = 0;
  for (const [name, text] of Object.entries(logs)) {
    for (const written of text.split('\n')) {
      const line = written.replace(OTHER_NUMBERS, '');
      if (OWN_LIMIT.test(line)) ownLimit += 1;
      else if (LEDGER_REFUSED.test(line) || (name === 'api.log' && API_WITHOUT_LEDGER.test(line))) refused[name.replace(/\.log$/, '')] = (refused[name.replace(/\.log$/, '')] ?? 0) + 1;
    }
  }
  return { refused, ownLimit };
}

export function logProblem({ refused }) {
  const found = Object.entries(refused).map(([name, count]) => `${name} ${count}`);
  return found.length ? `the ledger refused or did not answer the rig (lines in its logs: ${found.join(', ')}); HTTP 429 cannot be told from a timeout there, so both end the run` : null;
}

/** What our own commands print when the ledger refused or did not answer (horizon-client.mjs, tx-runner.mjs, ledger-check.mjs, the doctor). */
const LEDGER_SILENT = /\bHorizon (?:\w+ ){0,2}answered HTTP (?:429|5\d\d)\b|\bHorizon unreachable\b|\bHorizon is rate limiting\b|\bcould not be read \(HTTP (?:429|5\d\d)\)|\bis (?:still )?unknown after reconciliation\b/i;

/** The words of a failed command that say so, or null: then it failed over something else. */
export const ledgerSilence = (output) => LEDGER_SILENT.exec(output ?? '')?.[0] ?? null;

/**
 * Waits until `count` finds no payout that is booked and neither confirmed nor given up, for a minute at most, and
 * returns how many are left. A payout that is just being confirmed would otherwise read as a warning of the money check.
 */
export async function waitForPayouts(count, { limitMs = 60_000, everyMs = 2000, now = Date.now, sleep = pause, ended = () => false } = {}) {
  const until = now() + limitMs;
  for (;;) {
    const open = await count();
    if (open === 0 || ended() || now() >= until) return open;
    await sleep(everyMs);
  }
}

/** The same with the rig's database. It asks nobody else. */
export const payoutsLeftOpen = (databaseUrl, options) =>
  withPrisma(databaseUrl, (prisma) => waitForPayouts(() => prisma.outbox.count({ where: { type: 'QR_PAYOUT', confirmedAt: null, failedAt: null } }), options));

/**
 * Why the money check (scripts/rig/ledger-check.mjs --json) does not let the run go on, or null. Its exit code is 0 with
 * warnings, because a demo may go on with them; here a warning ends the run too, and so does a payout that is still under way.
 */
export function moneyProblem(code, report) {
  if (!report) return `the money check left no report (exit ${code})`;
  if (report.result === 'UNSTABLE') return 'the money check got no stable reading';
  if (report.failure) return `the money check: ${report.failure}`;
  const of = (status) => (report.checks ?? []).filter((check) => check.status === status);
  const problems = [
    ...of('FAIL').map(({ id }) => `${id} failed`),
    ...of('WARN').map(({ id }) => `${id} warns`),
    ...(report.account?.unmatched?.length ? [`${report.account.unmatched.length} payment(s) credited to no project`] : []),
    ...(report.account?.unexplained?.length ? [`${report.account.unexplained.length} payment(s) out that nothing explains`] : []),
    ...(report.account?.inFlight?.length ? [`${report.account.inFlight.length} payout(s) on the ledger and not confirmed`] : []),
    ...(of('PASS').some(({ detail }) => /[1-9]\d* in flight|[1-9]\d* failed\)/.test(detail ?? '')) ? ['a payout is booked and not paid yet'] : []),
  ];
  if (!problems.length && (code !== 0 || report.result !== 'PASS')) problems.push(`exit ${code}, result ${report.result}`);
  return problems.length ? `the money check: ${[...new Set(problems)].join(', ')} (test-results/ledger-check.json)` : null;
}

// ---------------------------------------------------------------- before the judged journeys

/** What Volunteer Night's last guest takes as USDC. */
export const USDC_GIFT_XLM = '3';

/**
 * Whether the public ledger has a route for that gift now: one question, the application's own (quoteStrictSend in
 * server/src/lib/payout-assets.ts), and never a second one. Without a route the guest is not offered USDC, and the
 * journey fails after it has paid. Returns { problem, silent }: silent says that the ledger refused or did not answer.
 */
export async function usdcRoute({ fetchImpl = fetch, horizon = TESTNET_HORIZON, issuer = CIRCLE_TESTNET_USDC_ISSUER } = {}) {
  const client = createHorizonClient({ baseUrl: horizon, budget: 1, max429: 1, readRetries: 0, fetchImpl });
  const query = new URLSearchParams({ source_asset_type: 'native', source_amount: USDC_GIFT_XLM, destination_assets: `USDC:${issuer}` });
  let answer = null;
  try {
    answer = await client.get(`/paths/strict-send?${query}`);
  } catch (error) {
    if (!(error instanceof RateLimited || error instanceof HorizonUnreachable)) throw error;
    return { problem: `the ledger was asked once for a route from ${USDC_GIFT_XLM} XLM to the test USDC: ${error.message}`, silent: true };
  }
  if (answer.status !== 200) return { problem: `the ledger was asked once for a route from ${USDC_GIFT_XLM} XLM to the test USDC: Horizon answered HTTP ${answer.status}`, silent: true };
  const routes = (answer.body?._embedded?.records ?? []).filter((one) => one.destination_asset_code === 'USDC' && one.destination_asset_issuer === issuer && Number(one.destination_amount) > 0);
  return { problem: routes.length ? null : `the public ledger has no route from ${USDC_GIFT_XLM} XLM to the test USDC now, and Volunteer Night pays one gift that way`, silent: false };
}

// ---------------------------------------------------------------- the end

/** The last lines of a command that a slow or refused answer of the ledger ended. usedUp: a part that pays was under way or had failed. later: the command that only reads what was paid. */
export const closingLines = ({ reason, usedUp, later }) => [
  `The public ledger refused or did not answer (${reason}), and this command asked it nothing more. The audit, the money check and the archive only read: start them later by hand with ${later}`,
  `No fault of the application is shown by this. Nothing was sent again. ${usedUp ? 'This folder is used up: a new session needs a new folder, a new clone with new wallets.' : 'No part was under way, so this folder is not used up.'}`,
];
