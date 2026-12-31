// Local venue tests exercise ordinary (100/min) settings without a public origin.
// The per-run directory and offset must be new. No external account or database is accepted.
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, mkdirSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startRig } from '../rig/lib/launcher.mjs';
import { stopContainer } from '../rig/lib/docker.mjs';
import {
  portOffset,
  rigFiles,
  rigNames,
  rigPorts,
  ROOT,
  TESTNET_PASSPHRASE,
  loopbackUrl,
} from '../rig/lib/config.mjs';
import { loadRigEnv } from '../rig/lib/envfile.mjs';
import {
  distributionAccount,
  ledgerSafetyProblems,
  runLedgerCheck,
  pacedFetch,
} from '../rig/ledger-check.mjs';
import { PrismaClient } from '@prisma/client';
import assert from 'node:assert/strict';
export const offset = portOffset(),
  ports = rigPorts(offset),
  dir = join(ROOT, '.rig', 'venue-' + offset);
export const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
export function save(file, obj) {
  const text = JSON.stringify(obj, null, 2) + '\n';
  assert(
    !/\b[GS][A-Z2-7]{55}\b|postgres(ql)?:|eyJ[a-zA-Z0-9_-]{35,}|[A-Za-z0-9+/]{96,}|[?&]code=/i.test(
      text.replace(/[0-9a-f]{64}/g, '*')
    ),
    'evidence includes a sensitive value'
  );
  writeFileSync(join(dir, file), text, { mode: 0o600 });
}
export function requireLocal() {
  assert(
    offset >= 1000 &&
      process.cwd() === ROOT &&
      !process.env.RIG_MODE &&
      !process.env.RIG_PUBLIC_ORIGIN
  );
  assert(!process.env.DATABASE_URL && !process.env.RIG_WEB_URL && !process.env.HORIZON_URL);
  assert(
    process.env.NODE_OPTIONS?.includes('venue-local.cjs') &&
      process.env.NOVAGIFT_VENUE_LOCAL === '1'
  );
}
export function connection() {
  requireLocal();
  const env = loadRigEnv('sim', offset);
  const uri = new URL(env.DATABASE_URL);
  assert(
    env.HORIZON_URL === loopbackUrl(ports.sim) &&
      env.NETWORK_PASSPHRASE === TESTNET_PASSPHRASE &&
      uri.host === '127.0.0.1:' + ports.db &&
      uri.pathname === '/novagift_sim'
  );
  uri.searchParams.set('options', '-c default_transaction_read_only=on');
  uri.searchParams.set('connection_limit', '2');
  return { db: new PrismaClient({ datasourceUrl: uri.href, log: [] }), env };
}
export async function audit(env) {
  assert(
    !ledgerSafetyProblems(env, { mode: 'sim' }).length && env.HORIZON_URL === loopbackUrl(ports.sim)
  );
  const horizon = pacedFetch();
  const r = await runLedgerCheck({
    databaseUrl: env.DATABASE_URL,
    horizonUrl: env.HORIZON_URL,
    distribution: distributionAccount(env),
    networkPassphrase: env.NETWORK_PASSPHRASE,
    at: new Date(),
    fetchImpl: horizon,
    pgoptions: '-c default_transaction_read_only=on',
  });
  const keys = [
    'floatIn',
    'funded',
    'paid',
    'refundsConfirmed',
    'fees',
    'unrecordedIn',
    'inFlightOut',
    'balance',
    'expected',
    'difference',
  ];
  const account = Object.fromEntries(keys.map((k) => [k, String(r.account[k])]));
  const checks = r.checks.reduce((a, c) => {
    a[c.status] = (a[c.status] || 0) + 1;
    return a;
  }, {});
  return {
    ok: r.ok,
    checks,
    accountStroops: account,
    events: r.events.length,
    balanced: r.events.every((e) => e.identityHolds),
  };
}
export async function runExclusive(fn) {
  requireLocal();
  const delay = Number(process.env.SIM_SUBMISSION_DELAY_MS ?? 5000);
  assert([0, 5000].includes(delay));
  const names = rigNames('sim', offset);
  const docker = (...a) =>
    execFileSync('docker', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      .trim()
      .split('\n');
  assert(
    !existsSync(dir) &&
      !existsSync(rigFiles('sim', offset).env) &&
      !existsSync(rigFiles('sim', offset).run)
  );
  assert(!docker('ps', '-a', '--format', '{{.Names}}').includes(names.container));
  assert(!docker('volume', 'ls', '--format', '{{.Name}}').includes(names.volume));
  docker('image', 'inspect', '--format', '{{.Id}}', 'postgres:16-alpine');
  const fs = statfsSync('.');
  assert(fs.bavail * fs.bsize > 2 * 1024 ** 3);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let manager, db;
  try {
    manager = await startRig({
      mode: 'sim',
      offset,
      quiet: true,
      extraEnv: {
        RIG_MODE: '',
        RIG_NO_RELOAD: '1',
        SOROBAN_RPC_URL: 'http://127.0.0.1:9',
        VITE_SOROBAN_RPC_URL: 'http://127.0.0.1:9',
        SIM_SUBMISSION_DELAY_MS: String(delay),
      },
    });
    const state = connection();
    db = state.db;
    const [ro] = await db.$queryRawUnsafe('show default_transaction_read_only');
    assert(ro.default_transaction_read_only === 'on' && (await db.qrEvent.count()) === 0);
    const health = await (await fetch(loopbackUrl(ports.sim, '/health'))).json();
    assert(
      (health.submissionDelayMs ?? 0) === delay && health.networkPassphrase === TESTNET_PASSPHRASE
    );
    const test = await fetch(loopbackUrl(ports.api, '/api/health')); // the public settings have a counter of their own
    assert(
      test.status === 200 && Number(test.headers.get('ratelimit-limit')) === 100,
      'requires ordinary rate limits'
    );
    console.log('VENUE ready', offset, 'general 100 delay', delay);
    await fn({ db, manager, env: state.env, delay });
  } finally {
    await db?.$disconnect();
    if (manager) {
      await manager.stop();
      stopContainer(names.container);
      console.log('VENUE stopped', offset);
    }
  }
}
