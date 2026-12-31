#!/usr/bin/env node
// npm run test:studio:db
//   The server suites that need a real PostgreSQL (server/src/__tests__/*.db.test.ts, gated by
//   RUN_DB_TESTS): deposits, conversions, tickets, gifts, mail and names. They run on a throwaway database:
//   a second Postgres container for this copy of the rig (its name and port carry RIG_PORT_OFFSET),
//   data in memory, loopback only, no password in use, removed at the end. The rig's own database
//   is never touched.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

if (!process.env.RIG_PORT_OFFSET) process.env.RIG_PORT_OFFSET = '2000';
const { ROOT, POSTGRES_IMAGE, RIG_LABEL_KEY, RIG_LABEL_VALUE, portOffset, rigPorts } = await import('../rig/lib/config.mjs');

const offset = portOffset();
const say = (text) => console.log('[db-suites] ' + text);
if (offset === 0) {
  say('RIG_PORT_OFFSET=0 is the demo rig; run this on its own copy (leave the variable unset for 2000).');
  process.exit(2);
}
const container = `novagift-orbit-dbtests-${offset}`;
const port = rigPorts(offset).db + 8;
const database = 'novagift_dbtests';
const suites = readdirSync(resolve(ROOT, 'server/src/__tests__'))
  .filter((file) => file.endsWith('.db.test.ts'))
  .map((file) => join('server/src/__tests__', file));
if (!suites.length) {
  say('No *.db.test.ts suite found.');
  process.exit(1);
}

const docker = (args, options = {}) => spawnSync('docker', args, { encoding: 'utf8', ...options });
const stop = () => docker(['rm', '-f', container]);
const require = createRequire(import.meta.url);
// Trust login on loopback, so the address holds no secret; it is still never printed.
// CHECKPOINT_DISABLE: the Prisma CLI sends no usage report to checkpoint.prisma.io.
const env = { ...process.env, CHECKPOINT_DISABLE: '1', RUN_DB_TESTS: 'true', DATABASE_URL: `postgresql://postgres@127.0.0.1:${port}/${database}`, DIRECT_URL: `postgresql://postgres@127.0.0.1:${port}/${database}` };
env.NOVAGIFT_RUN_DATABASE_URL = env.DATABASE_URL; // what allows the run (server/src/__tests__/helpers/throwaway-database.ts)
const run = (command, args) => spawnSync(command, args, { cwd: ROOT, env, stdio: 'inherit' }).status ?? 1;

let code = 1;
try {
  stop();
  const started = docker([
    'run', '-d', '--rm', '--pull', 'never', '--name', container, '--label', `${RIG_LABEL_KEY}=${RIG_LABEL_VALUE}`,
    '-p', `127.0.0.1:${port}:5432`, '--tmpfs', '/var/lib/postgresql/data',
    '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', `POSTGRES_DB=${database}`, POSTGRES_IMAGE,
  ]);
  if (started.status !== 0) throw new Error('could not start the throwaway database: ' + (started.stderr || '').split('\n')[0]);
  const deadline = Date.now() + 60_000;
  while (docker(['exec', container, 'pg_isready', '-q', '-h', '127.0.0.1', '-U', 'postgres', '-d', database]).status !== 0) {
    if (Date.now() > deadline) throw new Error('the throwaway database was not ready after 60 s');
    await new Promise((done) => setTimeout(done, 500));
  }
  say(`Throwaway database ready (${container}); applying migrations`);
  if (run(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy']) !== 0) throw new Error('prisma migrate deploy failed');
  say('Running ' + suites.join(', '));
  code = run(process.execPath, [require.resolve('vitest/vitest.mjs'), 'run', '--config', 'vitest.config.server.ts', ...suites]);
} catch (error) {
  say('FAILED: ' + error.message);
  code = 1;
} finally {
  stop();
}
process.exit(code);
