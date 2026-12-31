// The ledger check's settings and safety rules: where settings come from, which
// database hosts it accepts, and that the command line refuses before it reads anything.
// Then what it prints about payments credited to no project.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { tsImport } from 'tsx/esm/api';
import { TESTNET_PASSPHRASE } from './lib/config.mjs';
import { databaseHostProblems, distributionAccount, jsonBody, ledgerSafetyProblems, missingProcessSettings, operatorAccounts, pacedFetch, renderReport, resolveSettings, toJson, unmatchedSummary, wantsReadOnly, withSessionOptions } from './ledger-check.mjs';
import { reconcileLedger } from './ledger-reconcile.mjs';

const CLI = fileURLToPath(new URL('./ledger-check.mjs', import.meta.url));
const PASSWORD = 'pw-' + Math.random().toString(36).slice(2);
const distribution = Keypair.random();
const dockerEnv = (overrides = {}) => ({
  DATABASE_URL: 'postgresql://novagift:' + PASSWORD + '@db:5432/novagift',
  HORIZON_URL: 'http://127.0.0.1:24080',
  NETWORK_PASSPHRASE: TESTNET_PASSPHRASE,
  DISTRIBUTION_ACCOUNT: distribution.publicKey(),
  NODE_ENV: 'development',
  ...overrides,
});
const noRigFile = () => {
  throw new Error('the rig env file must not be read');
};

test('a complete process environment is used as is, and the mode follows the Horizon URL unless named', () => {
  assert.deepEqual(missingProcessSettings(dockerEnv()), []);
  const sim = resolveSettings({}, dockerEnv(), noRigFile);
  assert.equal(sim.source, 'the process environment');
  assert.equal(sim.mode, 'sim');
  assert.equal(sim.env.DATABASE_URL, dockerEnv().DATABASE_URL);
  assert.equal(resolveSettings({}, dockerEnv({ HORIZON_URL: 'https://horizon-testnet.stellar.org' }), noRigFile).mode, 'testnet');
  assert.equal(resolveSettings({}, dockerEnv({ LEDGER_CHECK_MODE: 'testnet' }), noRigFile).mode, 'testnet');
  assert.equal(resolveSettings({ mode: 'sim' }, dockerEnv({ LEDGER_CHECK_MODE: 'testnet' }), noRigFile).mode, 'sim');
  assert.throws(() => resolveSettings({}, dockerEnv({ LEDGER_CHECK_MODE: 'mainnet' }), noRigFile), /Unknown mode/);
});

test('an incomplete process environment falls back to the rig env file, unless env is forced', () => {
  const partial = { DATABASE_URL: dockerEnv().DATABASE_URL };
  assert.deepEqual(missingProcessSettings(partial), ['HORIZON_URL', 'NETWORK_PASSPHRASE', 'DISTRIBUTION_SECRET or DISTRIBUTION_ACCOUNT']);
  const asked = [];
  const rig = resolveSettings({ mode: 'testnet' }, partial, (mode) => (asked.push(mode), { FROM: 'rig' }));
  assert.deepEqual(rig, { mode: 'testnet', source: 'the rig env file', env: { FROM: 'rig' } });
  assert.deepEqual(asked, ['testnet']);
  assert.equal(resolveSettings({ source: 'rig' }, dockerEnv(), () => ({ FROM: 'rig' })).source, 'the rig env file');
  assert.throws(() => resolveSettings({ source: 'env' }, partial, noRigFile), /the environment lacks HORIZON_URL, NETWORK_PASSPHRASE/);
  assert.throws(() => resolveSettings({ source: 'docker' }, dockerEnv(), noRigFile), /--settings must be auto, env or rig/);
});

test('the database must be on loopback or on the one container host named by flag', () => {
  const docker = dockerEnv();
  assert.deepEqual(databaseHostProblems({ DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/x', DIRECT_URL: 'postgres://u:p@localhost/x' }), []);
  assert.deepEqual(databaseHostProblems(docker, 'db'), []);
  assert.deepEqual(databaseHostProblems(docker, 'DB'), []);
  assert.deepEqual(databaseHostProblems(docker), ['DATABASE_URL is on db, not loopback (name a container host with --db-host)']);
  assert.deepEqual(databaseHostProblems(docker, 'postgres'), ['DATABASE_URL is on db, not loopback or the container host postgres']);
  for (const host of ['db.example.com', '10.0.0.5', '1234', '', '-db', 'db/x']) {
    const problems = databaseHostProblems({ DATABASE_URL: 'postgresql://u:p@' + (host || 'x') + ':5432/x' }, host);
    assert.equal(problems[0], '--db-host must be a container or Compose service name such as db (one name, no dots)', host);
    assert.ok(problems.length >= 2 || host === '', 'and the host itself stays refused: ' + host);
  }
  assert.deepEqual(databaseHostProblems({ DATABASE_URL: 'postgresql://u:p@pg.example.com/x' }, 'db'), ['DATABASE_URL is on pg.example.com, not loopback or the container host db']);
  assert.deepEqual(databaseHostProblems({ DATABASE_URL: 'mysql://u:p@db/x' }, 'db'), ['DATABASE_URL is not PostgreSQL']);
  assert.ok(databaseHostProblems(docker).every((problem) => !problem.includes(PASSWORD)), 'never prints the password');
});

test('the rig rules still apply: Testnet only, never production, and the mode must match the Horizon', () => {
  assert.deepEqual(ledgerSafetyProblems(dockerEnv(), { mode: 'sim', containerHost: 'db' }), []);
  assert.deepEqual(ledgerSafetyProblems(dockerEnv({ HORIZON_URL: 'https://horizon-testnet.stellar.org' }), { mode: 'testnet', containerHost: 'db' }), []);
  const problems = (env, mode = 'sim') => ledgerSafetyProblems(dockerEnv(env), { mode, containerHost: 'db' });
  assert.ok(problems({ NETWORK_PASSPHRASE: 'Public Global Stellar Network ; September 2015' }).includes('NETWORK_PASSPHRASE is not the Testnet passphrase'));
  assert.ok(problems({ NODE_ENV: 'production' }).includes('NODE_ENV is production'));
  assert.ok(problems({ HORIZON_URL: 'https://horizon.stellar.org' }).some((p) => /HORIZON_URL points at horizon.stellar.org/.test(p)));
  assert.deepEqual(problems({}, 'testnet'), ['testnet mode needs HORIZON_URL on horizon-testnet.stellar.org, not 127.0.0.1']);
  assert.deepEqual(problems({ HORIZON_URL: 'https://horizon-testnet.stellar.org' }, 'sim'), ['sim mode needs a loopback HORIZON_URL, not horizon-testnet.stellar.org']);
});

test('the distribution account comes from the public key or the secret, and a bad secret is never echoed', () => {
  assert.equal(distributionAccount({ DISTRIBUTION_ACCOUNT: distribution.publicKey() }), distribution.publicKey());
  assert.equal(distributionAccount({ DISTRIBUTION_SECRET: distribution.secret() }), distribution.publicKey());
  const bad = 'S' + 'B'.repeat(55);
  assert.throws(() => distributionAccount({ DISTRIBUTION_SECRET: bad }), (error) => error.message === 'DISTRIBUTION_SECRET is not a valid Stellar secret key');
  assert.throws(() => distributionAccount({ DISTRIBUTION_ACCOUNT: 'GABC' }), /DISTRIBUTION_ACCOUNT is not a Stellar public key/);
});

/** Runs the command with only the given environment (plus PATH and HOME). */
function cli(env, args = []) {
  const run = spawnSync(process.execPath, [CLI, ...args], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    encoding: 'utf8',
    timeout: 90_000,
  });
  return { status: run.status, output: run.stdout + run.stderr };
}

test('the command refuses a container database host it was not told about, before reading anything', () => {
  const { status, output } = cli(dockerEnv());
  assert.equal(status, 1);
  assert.match(output, /FAIL.*safety.*DATABASE_URL is on db, not loopback \(name a container host with --db-host\)/);
  assert.doesNotMatch(output, /settings from/);
  assert.ok(!output.includes(PASSWORD));
});

test('named with --db-host, the container host passes the safety rules and the check goes on to read', { timeout: 120_000 }, () => {
  const host = 'ng-ledger-check-absent';
  const { status, output } = cli(dockerEnv({ DATABASE_URL: 'postgresql://novagift:' + PASSWORD + '@' + host + ':5432/novagift?connect_timeout=5' }), ['--db-host', host]);
  assert.equal(status, 1);
  assert.match(output, /sim mode, settings from the process environment, distribution account G[A-Z2-7]{55}/);
  assert.doesNotMatch(output, /safety/);
  // It went on to read: the distribution account first (nothing answers at this Horizon either), then the database.
  assert.match(output, /ledger not read|database not read/);
  assert.ok(!output.includes(PASSWORD));
});

test('PGOPTIONS reaches the database as the URL options parameter, since Prisma ignores the variable', () => {
  const url = 'postgresql://u:' + PASSWORD + '@127.0.0.1:5432/novagift?schema=public';
  assert.equal(withSessionOptions(url, null), url, 'nothing asked, nothing changed');
  const ro = withSessionOptions(url, '-c default_transaction_read_only=on');
  assert.equal(new URL(ro).searchParams.get('options'), '-c default_transaction_read_only=on');
  assert.equal(new URL(ro).searchParams.get('schema'), 'public');
  assert.equal(new URL(ro).password, PASSWORD);
  assert.throws(() => withSessionOptions(url + '&options=-c%20x%3D1', '-c default_transaction_read_only=on'), /already has an options parameter/);
  assert.equal(wantsReadOnly('-c default_transaction_read_only=on'), true);
  assert.equal(wantsReadOnly('-c statement_timeout=5000'), false);
  assert.equal(wantsReadOnly(undefined), false);
});

test('--rate spaces Horizon requests and counts them', async () => {
  const waits = [];
  const paced = pacedFetch(async () => ({ ok: true }), 1000, async (ms) => { waits.push(ms); });
  await paced('a');
  await paced('b');
  assert.equal(paced.count, 2);
  assert.equal(waits.length, 1, 'the second request waits for the first one\'s second');
  assert.ok(waits[0] > 900 && waits[0] <= 1000);
});

test('LEDGER_CHECK_OPERATORS names the operator\'s accounts, separated by commas; empty by default, and nothing but account ids', () => {
  const [a, b] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
  assert.deepEqual(operatorAccounts({}), []);
  assert.deepEqual(operatorAccounts({ LEDGER_CHECK_OPERATORS: '' }), []);
  assert.deepEqual(operatorAccounts({ LEDGER_CHECK_OPERATORS: a }), [a]);
  assert.deepEqual(operatorAccounts({ LEDGER_CHECK_OPERATORS: ' ' + a + ' , ' + b + ',' }), [a, b]);
  for (const bad of ['me', a.slice(0, 55), a + ' ' + b, Keypair.random().secret()]) {
    assert.throws(() => operatorAccounts({ LEDGER_CHECK_OPERATORS: bad }), (error) => /LEDGER_CHECK_OPERATORS must be Stellar account ids/.test(error.message) && !error.message.includes(bad));
  }
});

test('the command refuses an operator setting that is not account ids, before reading anything', () => {
  const { status, output } = cli(dockerEnv({ LEDGER_CHECK_OPERATORS: 'the-operator' }), ['--db-host', 'db']);
  assert.equal(status, 1);
  assert.match(output, /LEDGER_CHECK_OPERATORS must be Stellar account ids/);
  assert.doesNotMatch(output, /settings from|ledger not read|database not read/);
});

test('the report shows what is credited to no project apart from float, lists it in the JSON report, and counts it in the last line', async () => {
  const { summarizeFunding } = await tsImport('../../server/src/lib/funding.ts', import.meta.url);
  const XLM = 10_000_000n;
  const [D, friendbot, host, stranger, operator] = Array.from({ length: 5 }, () => Keypair.random().publicKey());
  const hash = (n) => String(n).padStart(64, '0');
  const tx = (n, source, op, memo = null) => ({ hash: hash(n), innerHash: null, source, successful: true, memo, feeCharged: 100n, feeAccount: source, ops: [{ native: true, source, destination: D, ...op }] });
  const pay = (xlm) => ({ type: 'payment', amount: BigInt(xlm) * XLM });
  const event = {
    id: 'ev1', name: 'Volunteer Night', kind: 'QR event, POOL', ownerWallet: host, depositMemo: 'NG-ABCDEFGHJK', poolSize: 2, amountAtomic: 3n * XLM,
    fundedAtomic: 6n * XLM, paidAtomic: 0n, refundedAtomic: 0n, spentAtomic: 0n, passHeldAtomic: 0n, deposits: [{ txHash: hash(1), source: host, amountAtomic: 6n * XLM }],
  };
  const clean = {
    distribution: D, balance: 10006n * XLM, events: [event], jobs: [], claims: [],
    transactions: [tx(0, friendbot, { type: 'createAccount', amount: 10000n * XLM }), tx(1, host, pay(6), event.depositMemo)],
  };
  const check = (input) => reconcileLedger(input, { summarizeFunding, networkPassphrase: TESTNET_PASSPHRASE });
  const line = (report, label) => renderReport(report).find((l) => l.trimStart().startsWith(label));

  const none = check(clean);
  assert.equal(unmatchedSummary(none), 'credited to no project: 0');
  assert.equal(line(none, 'plus credited to no project'), undefined, 'a clean run prints nothing about it above the last line');
  assert.equal(none.checks.filter((c) => c.status !== 'PASS').length, 0);
  assert.deepEqual(JSON.parse(toJson(jsonBody('sim', none))).account.unmatched, []);

  const judged = check({
    ...clean, operators: [operator], balance: clean.balance + 16n * XLM,
    transactions: [...clean.transactions, tx(2, stranger, pay(4), event.depositMemo), tx(3, host, pay(5)), tx(4, operator, pay(7))],
  });
  assert.match(line(judged, 'operator float paid in'), /^ {2}operator float paid in\s+10007 XLM$/);
  assert.match(line(judged, 'plus credited to no project'), /^ {2}plus credited to no project\s+9 XLM \(2 payments, each named below\)$/);
  assert.match(line(judged, 'expected balance'), /\s10022 XLM$/);
  assert.match(line(judged, 'difference'), /\s0 XLM$/);
  assert.equal(unmatchedSummary(judged), 'credited to no project: 2 payments, 9 XLM');
  const body = JSON.parse(toJson(jsonBody('sim', judged)));
  assert.equal(body.result, 'PASS');
  assert.deepEqual(body.account.unmatched, [
    { kind: 'refused-deposit', hash: hash(2), source: stranger, amount: '40000000', memo: event.depositMemo, eventId: 'ev1', reason: 'was signed by ' + stranger + ', not by the project owner ' + host },
    { kind: 'stray', hash: hash(3), source: host, amount: '50000000', memo: null },
  ]);
  assert.deepEqual([body.account.floatIn, body.account.unrecordedIn, body.account.difference], ['100070000000', '90000000', '0']);

  const one = check({ ...clean, balance: clean.balance + 5n * XLM, transactions: [...clean.transactions, tx(3, host, pay(5))] });
  assert.equal(unmatchedSummary(one), 'credited to no project: 1 payment, 5 XLM');
  assert.match(line(one, 'plus credited to no project'), /5 XLM \(1 payment, named below\)$/);
});

