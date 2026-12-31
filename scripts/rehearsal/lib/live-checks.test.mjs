// The checks of the live command, each with what it is given: no rig, no network. run.test.mjs shows that the command
// itself refuses to start.
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../../rig/lib/config.mjs';
import { closingLines, folderProblem, ledgerSilence, logMarks, logProblem, logsSince, moneyProblem, portsProblem, refusalsInLogs, refusedVariables, rigProblem, shellProblem, snapshotProblem, usdcRoute, waitForPayouts } from './live-checks.mjs';
import { CIRCLE_TESTNET_USDC_ISSUER } from './payment-guard.mjs';

function inFolder(work) {
  const dir = mkdtempSync(join(tmpdir(), 'live-checks-'));
  try {
    return work(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('each variable that could redirect or change the run refuses it, by name and never by value', () => {
  const names = [
    'RIG_WEB_URL', 'RIG_MAIL_URL', 'RIG_HORIZON_URL', 'RIG_CLOCK_FILE', 'RIG_REMINDER_INTERVAL_MS', 'RIG_PUBLIC_ORIGIN', 'VITE_PUBLIC_ORIGIN',
    'HORIZON_URL', 'NETWORK_PASSPHRASE', 'STELLAR_NETWORK', 'SOROBAN_RPC_URL', 'STELLAR_RPC_URL', 'DATABASE_URL', 'DIRECT_URL',
    'RESEND_API_KEY', 'RESEND_BASE_URL', 'RESEND_FROM', 'MAIL_RELAY_API_KEY', 'MAIL_RELAY_ALLOWLIST', 'MAIL_RELAY_FROM', 'MAIL_RELAY_URL', 'EMAIL_FROM', 'FROM_EMAIL',
    'VERIFIED_NAMES', 'BOUND_GIFTS', 'NOVAGIFT_CLOCK_FILE', 'NOVAGIFT_TEST_CLOCK', 'RIG_PUBLISH_EVIDENCE', 'RIG_SCREENSHOTS', 'LEDGER_CHECK_OPERATORS', 'LEDGER_CHECK_MODE',
    'RIG_MODE', 'RIG_REAL_MAIL', 'RIG_REAL_WALLET', 'RIG_USDC_PAYOUTS', 'RIG_STUDIO_USDC_FUNDING', 'STUDIO_USDC_FUNDING', 'USDC_PAYOUTS', 'USDC_ISSUER',
    'DISTRIBUTION_SECRET', 'DISTRIBUTION_ACCOUNT', 'WEB_AUTH_SERVER_SECRET', 'JWT_SECRET', 'REMINDER_INTERVAL_MS', 'APP_BASE_URL', 'VITE_HORIZON_URL', 'REDIS_URL',
    'REHEARSAL_EVIDENCE', 'REHEARSAL_REPORT', 'REHEARSAL_OUTPUT_DIR', 'REHEARSAL_PAYMENT_GUARD', 'NODE_OPTIONS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'PWDEBUG',
    'DOTENV_CONFIG_PATH', 'DOTENV_CONFIG_OVERRIDE', 'DOTENV_CONFIG_DEBUG', 'DOTENV_CONFIG_ENCODING', 'DOTENV_CONFIG_DOTENV_KEY', 'DOTENV_CONFIG_QUIET', 'DOTENV_KEY',
  ];
  for (const name of names) {
    assert.deepEqual(refusedVariables({ [name]: 'a-value' }), [name]);
    assert.match(shellProblem({ [name]: 'a-value' }), new RegExp(`carries ${name}\\.`));
    assert.doesNotMatch(shellProblem({ [name]: 'a-value' }), /a-value/);
    assert.equal(shellProblem({ [name]: '' }), null, 'an empty one counts as unset');
  }
  assert.equal(shellProblem({ PATH: '/bin', HOME: '/home/x', RIG_PORT_OFFSET: '2000', RIG_BOUND_GIFTS: '1', CHECKPOINT_DISABLE: '1', npm_lifecycle_event: 'x' }), null);
});

test('settings files beside the rig\'s own and a mail relay refuse the run', () =>
  inFolder((dir) => {
    const relay = join(dir, 'mail-relay.json');
    writeFileSync(join(dir, '.env.example'), '');
    assert.equal(folderProblem(dir, relay), null);
    for (const name of ['.env', '.env.local', '.env.development.local']) {
      writeFileSync(join(dir, name), 'SECRET=1');
      assert.match(folderProblem(dir, relay), new RegExp(`Refused: ${name.replaceAll('.', '\\.')} is in this folder`));
      rmSync(join(dir, name));
    }
    writeFileSync(relay, '{}');
    assert.match(folderProblem(dir, relay), /mail-relay\.json/);
  }));

test('a port in use refuses the run: a rig that is there is never used', async () => {
  assert.equal(await portsProblem(6300, async () => true), null);
  let first = true;
  const problem = await portsProblem(6300, async () => (first ? (first = false) : true));
  assert.match(problem, /Refused: \w+ on \d+ in use at RIG_PORT_OFFSET=6300/);
});

test('a snapshot has to hold every wallet of the session', () =>
  inFolder((dir) => {
    const path = join(dir, 'snapshot.json');
    assert.match(snapshotProblem(path, { host: 'GH' }), /no snapshot of this date/);
    writeFileSync(path, JSON.stringify({ accounts: { host: { publicKey: 'GH' } } }));
    assert.equal(snapshotProblem(path, { host: 'GH' }), null);
    assert.match(snapshotProblem(path, { host: 'GH', guestA: 'GA' }), /does not hold guestA/);
    writeFileSync(path, '{');
    assert.match(snapshotProblem(path, {}), /cannot be read/);
  }));

test('the running rig is on Testnet, without usernames and mail relay, with gifts to a wallet as the step needs them', () => {
  const good = { settings: { network: 'testnet', verifiedNames: false, boundGifts: true }, inbox: { role: 'mail-sink', relay: { enabled: false } } };
  assert.equal(rigProblem(good, { boundGifts: true }), null);
  const but = (settings, inbox = {}) => ({ settings: { ...good.settings, ...settings }, inbox: { ...good.inbox, ...inbox } });
  for (const [rig, boundGifts, why] of [
    [{ ...good, settings: null }, true, /settings of the running rig could not be read/],
    [but({ network: 'simulated' }), true, /not on Testnet/],
    [but({ verifiedNames: true }), true, /usernames are not off/],
    [but({ verifiedNames: undefined }), true, /usernames are not off/],
    [good, false, /gifts to a wallet are on .* needs them off/],
    [but({ boundGifts: false }), true, /gifts to a wallet are off .* needs them on/],
    [{ ...good, inbox: null }, true, /inbox could not be read/],
    [but({}, { relay: { enabled: true } }), true, /forwards mail/],
    [but({}, { relay: undefined }), true, /forwards mail/],
  ]) assert.match(rigProblem(rig, { boundGifts }), why);
});

test('a refusal by the ledger in the logs is found, only in what was written since the part began', () =>
  inFolder((dir) => {
    const worker = join(dir, 'worker.log');
    writeFileSync(worker, '[Outbox] Job 1 waiting: horizon_unavailable\n');
    const marks = logMarks(dir);
    assert.equal(logProblem(refusalsInLogs(logsSince(dir, marks))), null, 'an older line does not count');
    appendFileSync(worker, '[Outbox] Job 2 confirmed\n');
    assert.equal(logProblem(refusalsInLogs(logsSince(dir, marks))), null);
    appendFileSync(worker, '[Outbox] Job 3 waiting: horizon_unavailable\n');
    assert.match(logProblem(refusalsInLogs(logsSince(dir, marks))), /worker 1/);
    // A log that did not exist before is read from its start.
    writeFileSync(join(dir, 'api.log'), '{"res":{"statusCode":200}}\n{"res":{"statusCode":502}}\n');
    assert.deepEqual(refusalsInLogs(logsSince(dir, marks)).refused, { api: 1, worker: 1 });
  }));

test('HTTP 429 counts in every wording of the ledger, and the application\'s own limits do not', () => {
  for (const line of ['Horizon answered HTTP 429', 'Request failed with status code 429', 'Too Many Requests', 'horizon said 429']) {
    assert.deepEqual(refusalsInLogs({ 'sched.log': line }).refused, { sched: 1 }, line);
  }
  assert.deepEqual(refusalsInLogs({ 'api.log': '{"req":{"id":1},"res":{"statusCode":429}}' }), { refused: {}, ownLimit: 1 });
  assert.deepEqual(refusalsInLogs({ 'api.log': '{"id":4290,"responseTime":429,"res":{"statusCode":200}}' }), { refused: {}, ownLimit: 0 });
});

test('only a status counts as HTTP 429: an answer that took 429 ms, an id or a port does not', () => {
  for (const line of [
    '{"level":30,"req":{"id":1,"url":"/api/health"},"res":{"statusCode":200},"horizon":"ok","responseTime":429,"msg":"request completed"}',
    '{"responseTime":429,"msg":"horizon read"}',
    '{"msg":"horizon read","port":429,"responseTime": 429.5}',
    'horizon answered in 429 ms',
  ]) assert.deepEqual(refusalsInLogs({ 'api.log': line }), { refused: {}, ownLimit: 0 }, line);
  // The same lines with the status itself.
  for (const line of ['{"msg":"horizon read","status":429,"responseTime":12}', '{"horizon":"x","err":{"status":429},"responseTime":429}', 'horizon answered 429 in 12 ms']) {
    assert.deepEqual(refusalsInLogs({ 'api.log': line }).refused, { api: 1 }, line);
  }
  assert.deepEqual(refusalsInLogs({ 'api.log': '{"res":{"statusCode":503},"responseTime":429}' }).refused, { api: 1 });
  assert.equal(refusalsInLogs({ 'api.log': '{"res":{"statusCode":429},"responseTime":429}' }).ownLimit, 1);
});

test('what our own commands print when the ledger refused or did not answer is known, and nothing else is taken for it', () => {
  for (const line of [
    '[round-trip] FAIL Horizon answered HTTP 429 1 times in a row; stopping (unknown, not a failure)',
    '[snapshot] FAIL Horizon unreachable after 4 tries: ETIMEDOUT',
    'FAIL  horizon   Testnet Horizon unreachable: Horizon root answered HTTP 503',
    'wallets rotate-guest-b failed: Horizon account lookup answered HTTP 429',
    'FAIL ledger-check ledger not read: Horizon is rate limiting this address (HTTP 429); wait a few minutes',
    '[round-trip] FAIL account GABC could not be read (HTTP 504)',
    'round trip 1 is unknown after reconciliation; stopping this path',
  ]) assert.ok(ledgerSilence(line), line);
  for (const line of ['', null, 'Error: expected 3, got 429', 'claims answered HTTP 429', 'Horizon answered HTTP 404', 'does not match the ledger: amount is 2', 'FAIL horizon Horizon passphrase is not Testnet']) {
    assert.equal(ledgerSilence(line), null, String(line));
  }
});

test('open payouts are waited for, a minute at most, and what is left is handed on', async () => {
  const wait = async (counts, over = {}) => {
    let at = 0;
    let asked = 0;
    const left = await waitForPayouts(async () => counts[Math.min(asked++, counts.length - 1)], { now: () => at, sleep: async (ms) => { at += ms; }, ...over });
    return { left, asked, waited: at };
  };
  assert.deepEqual(await wait([0]), { left: 0, asked: 1, waited: 0 });
  assert.deepEqual(await wait([2, 1, 0]), { left: 0, asked: 3, waited: 4000 });
  assert.deepEqual(await wait([1]), { left: 1, asked: 31, waited: 60_000 });
  assert.deepEqual(await wait([1], { ended: () => true }), { left: 1, asked: 1, waited: 0 }, 'an interrupted run does not wait');
});

test('the route for the USDC gift is asked for once, as the application asks, and only a usable one counts', async () => {
  const record = (over = {}) => ({ destination_asset_code: 'USDC', destination_asset_issuer: CIRCLE_TESTNET_USDC_ISSUER, destination_amount: '0.7000000', path: [], ...over });
  const ask = async (answer) => {
    const asked = [];
    const result = await usdcRoute({ fetchImpl: async (url) => {
      asked.push(new URL(url));
      return answer();
    } });
    return { ...result, asked };
  };
  const records = (...list) => () => new Response(JSON.stringify({ _embedded: { records: list } }), { status: 200 });
  const good = await ask(records(record()));
  assert.deepEqual([good.problem, good.silent, good.asked.length], [null, false, 1]);
  assert.equal(good.asked[0].origin + good.asked[0].pathname, 'https://horizon-testnet.stellar.org/paths/strict-send');
  assert.deepEqual(Object.fromEntries(good.asked[0].searchParams), { source_asset_type: 'native', source_amount: '3', destination_assets: 'USDC:' + CIRCLE_TESTNET_USDC_ISSUER });
  // The question is the application's own.
  const source = readFileSync(join(ROOT, 'server/src/lib/payout-assets.ts'), 'utf8');
  assert.match(source, /source_asset_type: 'native',\s*source_amount: fromAtomic\(amountAtomic\),\s*destination_assets: `\$\{asset\.code\}:\$\{asset\.issuer\}`/);
  for (const none of [records(), records(record({ destination_asset_issuer: 'GOTHER' })), records(record({ destination_asset_code: 'EURC' })), records(record({ destination_amount: '0.0000000' }))]) {
    const { problem, silent, asked } = await ask(none);
    assert.match(problem, /no route from 3 XLM to the test USDC/);
    assert.deepEqual([silent, asked.length], [false, 1]);
  }
  for (const [answer, why] of [[() => new Response('', { status: 429 }), /HTTP 429/], [() => new Response('', { status: 504 }), /HTTP 504/], [() => { throw new TypeError('fetch failed'); }, /Horizon unreachable/]]) {
    const { problem, silent, asked } = await ask(answer);
    assert.match(problem, why);
    assert.deepEqual([silent, asked.length], [true, 1], 'and it is not asked again');
  }
});

test('the last lines after a refusal say what it does not show, that nothing was sent again, and what became of the folder', () => {
  const [asked, end] = closingLines({ reason: 'Horizon answered HTTP 429', usedUp: true, later: 'npm run x' });
  assert.match(asked, /refused or did not answer \(Horizon answered HTTP 429\).*start them later by hand with npm run x$/);
  assert.match(end, /^No fault of the application is shown by this\. Nothing was sent again\. This folder is used up/);
  assert.match(closingLines({ reason: 'x', usedUp: false, later: 'y' })[1], /not used up\.$/);
});

test('a warning of the money check is a failure here, although its exit code is 0', () => {
  const pass = { result: 'PASS', failure: null, account: { unmatched: [], unexplained: [], inFlight: [] }, checks: [{ id: 'balance', status: 'PASS', detail: '' }, { id: 'payout-job', status: 'PASS', detail: 'every payout has its job (4 confirmed, 0 in flight, 0 failed)' }] };
  assert.equal(moneyProblem(0, pass), null);
  const but = (over) => ({ ...pass, ...over });
  for (const [code, report, why] of [
    [0, but({ checks: [{ id: 'unrecorded', status: 'WARN', detail: '' }] }), /unrecorded warns/],
    [0, but({ account: { ...pass.account, unmatched: [{}] } }), /1 payment\(s\) credited to no project/],
    [0, but({ account: { ...pass.account, unexplained: [{}, {}] } }), /2 payment\(s\) out that nothing explains/],
    [0, but({ account: { ...pass.account, inFlight: [{}] } }), /1 payout\(s\) on the ledger and not confirmed/],
    [0, but({ checks: [{ id: 'payout-job', status: 'PASS', detail: '(3 confirmed, 1 in flight, 0 failed)' }] }), /booked and not paid yet/],
    [0, but({ checks: [{ id: 'payout-job', status: 'PASS', detail: '(3 confirmed, 0 in flight, 2 failed)' }] }), /booked and not paid yet/],
    [1, but({ result: 'FAIL', checks: [{ id: 'double', status: 'FAIL', detail: '' }] }), /double failed/],
    [3, but({ result: 'UNSTABLE' }), /no stable reading/],
    [1, but({ result: 'FAIL', failure: 'HTTP 429' }), /HTTP 429/],
    [1, pass, /exit 1/],
    [0, null, /left no report/],
  ]) assert.match(moneyProblem(code, report), why);
});
