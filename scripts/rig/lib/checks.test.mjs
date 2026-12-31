// The doctor's database lines against a real PostgreSQL: a throwaway container (never pulled;
// skipped when Docker or the image is missing) whose database the committed migrations build.
import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { randomBytes } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { POSTGRES_IMAGE } from './config.mjs';
import { checkContext, runOfflineChecks } from './checks.mjs';
import { migrateDeploy, withPrisma } from './db.mjs';
import * as rigDocker from './docker.mjs';
import { TEST_OFFSETS } from './test-offsets.mjs';

// No rig runs on these ports: the doctor finds nothing of its own there, and reads the database it is given.
const [OFFSET] = TEST_OFFSETS['lib/checks.test.mjs'];
const DATABASE = 'doctor_check';
const docker = (args, env = {}) => execFileSync('docker', args, { encoding: 'utf8', stdio: 'pipe', timeout: 120_000, env: { ...process.env, ...env } }).trim();

function dockerSkipReason() {
  try {
    docker(['image', 'inspect', POSTGRES_IMAGE]);
    return null;
  } catch {
    return 'Docker or the ' + POSTGRES_IMAGE + ' image is not available (this test never pulls)';
  }
}

/** A disposable PostgreSQL on a random loopback port, its data in memory. Resolves { name, url, stop }. */
async function startPostgres() {
  const password = randomBytes(16).toString('hex');
  const name = 'ng-doctor-check-' + randomBytes(4).toString('hex');
  docker(['run', '--rm', '-d', '--pull', 'never', '--name', name, '-p', '127.0.0.1::5432', '--tmpfs', '/var/lib/postgresql/data',
    '-e', 'POSTGRES_PASSWORD', '-e', 'POSTGRES_DB=' + DATABASE, POSTGRES_IMAGE], { POSTGRES_PASSWORD: password });
  const stop = () => docker(['rm', '-f', '-v', name]);
  try {
    const port = docker(['port', name, '5432/tcp']).split('\n')[0].split(':').pop();
    for (let i = 0; ; i += 1) {
      try {
        docker(['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', DATABASE]);
        break;
      } catch (error) {
        if (i > 60) throw error;
        await pause(500);
      }
    }
    return { name, url: 'postgresql://postgres:' + password + '@127.0.0.1:' + port + '/' + DATABASE + '?schema=public', stop };
  } catch (error) {
    stop();
    throw error;
  }
}

/** The doctor's lines with this id for the database, as npm run doctor reports them: [status, detail]. */
async function doctorLines(db, id) {
  const ctx = checkContext('sim', OFFSET);
  ctx.env = { DATABASE_URL: db.url, DIRECT_URL: db.url };
  ctx.names = { ...ctx.names, container: db.name, database: DATABASE };
  return (await runOfflineChecks(ctx)).filter((row) => row.id === id).map((row) => [row.status, row.detail]);
}

test('when Docker gives no answer, the doctor says so of the database and does not call its container stopped', async (t) => {
  // Every program that the checks would ask is stood in for here: this test reaches no Docker and no tmux.
  const spawn = t.mock.method(childProcess, 'spawnSync', () => ({ status: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon' }));
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  assert.deepEqual(await doctorLines({ name: 'ng-doctor-check-none', url: 'postgresql://x:x@127.0.0.1:1/x' }, 'database'), [['SKIP', 'not contacted: Docker gave no answer about its container']]);
});

const EVENT_INDEX = 'the unique index "EventDepositAttempt_pending_event"';
const WALLET_INDEX = 'the unique index "EventDepositAttempt_pending_wallet"';
const TRIGGER = 'the trigger "EventDeposit_settles_attempt"';
const TWO_AT_ONCE = 'two deposits can be released to sign at once for one project or one wallet';
const NOT_SETTLED = 'a recorded deposit does not settle its reservation';
const fix = (them) => '; only the migrations create ' + them + ' (prisma db push does not): npm run rig:reset -- --yes wipes this database, and the next npm run demo builds it from the migrations';

test('the doctor fails when the database lacks what the deposit reservation relies on: its two unique indexes and its trigger', { skip: dockerSkipReason() ?? false, timeout: 240_000 }, async (t) => {
  const db = await startPostgres();
  t.after(() => db.stop());
  const sql = (...statements) => withPrisma(db.url, async (prisma) => {
    for (const statement of statements) await prisma.$executeRawUnsafe(statement);
  });
  const reservation = () => doctorLines(db, 'reservation');

  // Before the migrations: nothing to judge yet, and the migrations line says what is pending.
  assert.deepEqual(await reservation(), [['SKIP', 'not checked: this database has no deposit reservation tables yet (the migrations line says what is pending)']]);
  assert.match((await doctorLines(db, 'migrations'))[0].join(' '), /^WARN \d+ pending/);

  migrateDeploy({ DATABASE_URL: db.url, DIRECT_URL: db.url });
  const guarded = [['PASS', 'one deposit at a time for each project and each wallet, and a recorded deposit settles its reservation: both unique indexes and the trigger are in place']];
  assert.deepEqual(await reservation(), guarded);
  assert.deepEqual((await doctorLines(db, 'migrations')).map(([status]) => status), ['PASS']);

  // One index gone.
  await sql('DROP INDEX "EventDepositAttempt_pending_wallet"');
  assert.deepEqual(await reservation(), [['FAIL', DATABASE + ' lacks ' + WALLET_INDEX + ', so ' + TWO_AT_ONCE + fix('it')]]);
  // An index of that name that is neither unique nor limited to pending attempts guards nothing.
  await sql('CREATE INDEX "EventDepositAttempt_pending_wallet" ON "EventDepositAttempt" ("ownerWallet")');
  assert.deepEqual(await reservation(), [['FAIL', DATABASE + ' lacks ' + WALLET_INDEX + ', so ' + TWO_AT_ONCE + fix('it')]]);
  await sql('DROP INDEX "EventDepositAttempt_pending_wallet"', 'CREATE UNIQUE INDEX "EventDepositAttempt_pending_wallet" ON "EventDepositAttempt" ("ownerWallet") WHERE "state" = \'PREPARED\'');
  assert.deepEqual(await reservation(), guarded);

  // The trigger switched off, then gone.
  await sql('ALTER TABLE "EventDeposit" DISABLE TRIGGER "EventDeposit_settles_attempt"');
  assert.deepEqual(await reservation(), [['FAIL', DATABASE + ' lacks ' + TRIGGER + ', so ' + NOT_SETTLED + fix('it')]]);
  await sql('DROP TRIGGER "EventDeposit_settles_attempt" ON "EventDeposit"');
  assert.deepEqual(await reservation(), [['FAIL', DATABASE + ' lacks ' + TRIGGER + ', so ' + NOT_SETTLED + fix('it')]]);

  // What a database made without the migrations looks like: the tables, and none of the three.
  await sql('DROP INDEX "EventDepositAttempt_pending_event"', 'DROP INDEX "EventDepositAttempt_pending_wallet"');
  assert.deepEqual(await reservation(), [['FAIL', DATABASE + ' lacks ' + EVENT_INDEX + ', ' + WALLET_INDEX + ' and ' + TRIGGER + ', so ' + TWO_AT_ONCE + ' and ' + NOT_SETTLED + fix('them')]]);
});

test('the money history counts deposits and unexpired conversions on the migrated database; one from before the conversion column says so instead of failing', { skip: dockerSkipReason() ?? false, timeout: 240_000 }, async (t) => {
  const db = await startPostgres();
  t.after(() => db.stop());
  const sql = (...statements) => withPrisma(db.url, async (prisma) => {
    for (const statement of statements) await prisma.$executeRawUnsafe(statement);
  });
  const simLedgerLine = () => doctorLines(db, 'sim-ledger');
  /** What the launcher counts before it pairs a ledger file with this database (docker.mjs, through psql in the container). */
  const counted = () => rigDocker.countMoneyHistory(db.name, { database: DATABASE });
  migrateDeploy({ DATABASE_URL: db.url, DIRECT_URL: db.url });

  // The database as the committed migrations build it: the reservations have their "kind", so conversions are counted.
  assert.deepEqual(counted(), { deposits: 0, conversions: 0, conversionsCounted: true });
  assert.deepEqual(await simLedgerLine(), [['PASS', DATABASE + ' has no deposits or conversions; its simulated ledger starts with the next run']]);

  // Reservations of both kinds, in the real columns with their real types and checks. Their project and their
  // conversion are of no interest here, so the rows go in with the foreign keys switched off for that one transaction.
  const attempt = (id, kind, state) =>
    'INSERT INTO "EventDepositAttempt" ("id", "eventId", "ownerWallet", "network", "keyHash", "txHash", "unsignedXdr", "sequence", "amountAtomic", "feeAtomic", "validUntil", "state", "kind", "route", "conversionId") ' +
    "VALUES ('" + id + "', 'event-" + id + "', 'wallet-" + id + "', 'Test SDF Network ; September 2015', 'key-" + id + "', 'hash-" + id + "', 'xdr', 1, 1, 100, now(), '" + state + "', '" + kind + "', " +
    (kind === 'CONVERSION' ? "'USDC', 'conversion-" + id + "'" : "'XLM', NULL") + ')';
  const insert = (...rows) => withPrisma(db.url, (prisma) =>
    prisma.$transaction([prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'), ...rows.map((row) => prisma.$executeRawUnsafe(row))]));
  await insert(attempt('a', 'DEPOSIT', 'PREPARED'), attempt('b', 'CONVERSION', 'EXPIRED'));
  assert.deepEqual(counted(), { deposits: 0, conversions: 0, conversionsCounted: true }, 'a deposit\'s reservation is no conversion, and an expired conversion never landed');

  // A conversion that is not expired is money history: without its ledger file the database cannot balance.
  await insert(attempt('c', 'CONVERSION', 'PREPARED'), attempt('d', 'CONVERSION', 'VERIFIED'), attempt('e', 'CONVERSION', 'FAILED'));
  assert.deepEqual(counted(), { deposits: 0, conversions: 3, conversionsCounted: true });
  assert.deepEqual(await simLedgerLine(), [['FAIL', DATABASE + ' holds 0 deposit(s) and 3 conversion(s) without its simulated ledger, so its money cannot balance; npm run rig:reset -- --yes wipes both']]);

  // A database whose reservations have no "kind" column (every database from before the conversion's migration):
  // it holds no conversion, and the count says that conversions are not counted instead of failing.
  await sql('ALTER TABLE "EventDepositAttempt" DROP COLUMN "kind" CASCADE');
  assert.deepEqual(counted(), { deposits: 0, conversions: 0, conversionsCounted: false });
  assert.deepEqual(await simLedgerLine(), [['PASS', DATABASE + ' has no deposits; its simulated ledger starts with the next run (conversions are not counted: its reservations have no "kind" column yet)']]);
});
