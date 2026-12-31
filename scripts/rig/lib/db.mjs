// Database checks for the launcher and the doctor: migrations, the Prisma
// client, outbox health and outstanding event liabilities.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { ROOT } from './config.mjs';

const require = createRequire(import.meta.url);
const MIGRATIONS_DIR = join(ROOT, 'prisma', 'migrations');
const SCHEMA = join(ROOT, 'prisma', 'schema.prisma');
const GENERATED_SCHEMA = join(ROOT, 'node_modules', '.prisma', 'client', 'schema.prisma');

/**
 * The environment the Prisma CLI runs with: the caller's settings, no update notice,
 * and no usage report (without CHECKPOINT_DISABLE each run starts a child process that
 * contacts checkpoint.prisma.io, which an offline rehearsal must not do).
 */
export const prismaCliEnv = (env = {}) => ({ ...process.env, ...env, PRISMA_HIDE_UPDATE_MESSAGE: '1', CHECKPOINT_DISABLE: '1' });

/** Applies committed migrations only (never reset, never db push). */
export function migrateDeploy(env) {
  const cli = require.resolve('prisma/build/index.js');
  try {
    execFileSync(process.execPath, [cli, 'migrate', 'deploy', '--schema', SCHEMA], {
      cwd: ROOT,
      env: prismaCliEnv(env),
      stdio: 'pipe',
      timeout: 120_000,
    });
  } catch (error) {
    const output = String(error.stdout ?? '') + String(error.stderr ?? '');
    const reason = output.split('\n').filter((line) => /error|P\d{4}/i.test(line)).slice(0, 3).join(' | ');
    throw new Error(`prisma migrate deploy failed: ${reason || error.message}`);
  }
}

const migrationNames = () =>
  existsSync(MIGRATIONS_DIR)
    ? readdirSync(MIGRATIONS_DIR, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
    : [];

/**
 * Normalises a Prisma schema for comparison: `prisma generate` re-formats the
 * copy it stores, so only comments and whitespace may differ.
 */
export function normaliseSchema(text) {
  return text
    .split(/\r?\n/)
    .map((line) => {
      let inString = false;
      for (let i = 0; i < line.length; i += 1) {
        if (line[i] === '"' && line[i - 1] !== '\\') inString = !inString;
        if (!inString && line.startsWith('//', i)) return line.slice(0, i);
      }
      return line;
    })
    .map((line) => line.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
    .join('\n');
}

/** 'missing' | 'stale' | 'current' for the generated Prisma client. */
export function prismaClientState() {
  if (!existsSync(GENERATED_SCHEMA)) return 'missing';
  const same = normaliseSchema(readFileSync(GENERATED_SCHEMA, 'utf8')) === normaliseSchema(readFileSync(SCHEMA, 'utf8'));
  return same ? 'current' : 'stale';
}

/** Opens a short-lived Prisma client on an explicit URL; the URL is never logged. */
export async function withPrisma(databaseUrl, fn) {
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient({ datasourceUrl: databaseUrl, log: [] });
  try {
    return await fn(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

export async function migrationReport(prisma) {
  const hasTable = await prisma.$queryRawUnsafe(`SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS present`);
  const rows = hasTable[0].present
    ? await prisma.$queryRawUnsafe('SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations')
    : [];
  const applied = new Set(rows.filter((r) => r.finished_at && !r.rolled_back_at).map((r) => r.migration_name));
  return {
    pending: migrationNames().filter((name) => !applied.has(name)),
    failed: rows.filter((r) => !r.finished_at && !r.rolled_back_at).map((r) => r.migration_name),
  };
}

/**
 * What the deposit reservation relies on in the database and only the migration
 * 20261224110000_event_deposit_attempt creates (the Prisma schema cannot express them, so
 * prisma db push leaves them out): one PREPARED attempt per project and per wallet, and the
 * trigger that settles an attempt when its deposit is recorded.
 */
export const RESERVATION_INDEXES = ['EventDepositAttempt_pending_event', 'EventDepositAttempt_pending_wallet'];
export const RESERVATION_TRIGGER = 'EventDeposit_settles_attempt';

/**
 * Which of them this database lacks: { tables, missingIndexes, missingTrigger }. tables is false
 * when the reservation's tables do not exist yet (a database from before the migration), and then
 * nothing is judged. An index counts only when it is unique and partial, the trigger only when it
 * is on "EventDeposit" and enabled.
 */
export async function reservationGuards(prisma) {
  const [tables] = await prisma.$queryRawUnsafe(
    `SELECT to_regclass('"EventDepositAttempt"') IS NOT NULL AS attempts, to_regclass('"EventDeposit"') IS NOT NULL AS deposits`,
  );
  if (!tables.attempts || !tables.deposits) return { tables: false, missingIndexes: [], missingTrigger: false };
  const indexes = await prisma.$queryRawUnsafe(
    `SELECT indexname FROM pg_indexes
      WHERE schemaname = current_schema() AND tablename = 'EventDepositAttempt'
        AND indexdef LIKE 'CREATE UNIQUE INDEX %' AND indexdef LIKE '% WHERE %'`,
  );
  const triggers = await prisma.$queryRawUnsafe(
    `SELECT tgname FROM pg_trigger WHERE tgrelid = to_regclass('"EventDeposit"') AND NOT tgisinternal AND tgenabled <> 'D'`,
  );
  const present = new Set(indexes.map((row) => row.indexname));
  return {
    tables: true,
    missingIndexes: RESERVATION_INDEXES.filter((name) => !present.has(name)),
    missingTrigger: !triggers.some((row) => row.tgname === RESERVATION_TRIGGER),
  };
}

const STUCK_LOCK_MINUTES = 5;
const OVERDUE_MINUTES = 10;

/** Counts outbox jobs that gave up, hold a lock too long, or are long overdue. */
export async function outboxReport(prisma) {
  const [row] = await prisma.$queryRawUnsafe(`
    SELECT
      count(*) FILTER (WHERE "failedAt" IS NOT NULL AND "processedAt" IS NULL)::int AS failed,
      count(*) FILTER (WHERE "lockedAt" < now() - interval '${STUCK_LOCK_MINUTES} minutes' AND "processedAt" IS NULL AND "failedAt" IS NULL)::int AS stuck,
      count(*) FILTER (WHERE "runAfter" < now() - interval '${OVERDUE_MINUTES} minutes' AND "lockedAt" IS NULL AND "processedAt" IS NULL AND "failedAt" IS NULL)::int AS overdue
    FROM "Outbox"`);
  return row;
}

/** What the distribution account still owes events: verified deposits not yet paid out. */
export async function eventLiabilities(prisma) {
  const [row] = await prisma.$queryRawUnsafe(
    'SELECT COALESCE(SUM(GREATEST("fundedAtomic" - "paidAtomic", 0)), 0)::text AS owed FROM "QrEvent"',
  );
  return BigInt(row.owed);
}
