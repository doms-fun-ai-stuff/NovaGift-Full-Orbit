// The no-network database, asked who it is, exactly as the harness will reach it: through the socket file in the
// supplied folder, by the application's own migrations and its own Prisma client, through BOTH configured addresses
// (DATABASE_URL, which the application uses, and DIRECT_URL, which the migrations use). It starts nothing and removes
// nothing in Docker: whoever runs it supplies the database (fixture.mjs, SOCKET_DB) and takes it away again.
// Its LAST line, written after its own clean-up (the second client closed, this run's schema dropped), is
// "PROBE-RESULT PASS" with exit 0, or "PROBE-RESULT FAIL <why>" with exit 1. Nothing is printed after it.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { lstatSync } from 'node:fs';
import { database, SOCKET_DB } from './fixture.mjs';

const ASK = 'SELECT current_database() AS db, current_schema() AS schema, inet_client_addr()::text AS address, inet_server_addr()::text AS server';
const why = (error) => (error instanceof Error ? error.message.split('\n')[0].slice(0, 300) : 'unknown');
let fixture = null;
let direct = null;
let failure = null;
try {
  assert.ok(process.env[SOCKET_DB], 'the probe is given a database as a socket folder, or it does not start');
  assert.equal(process.env.NOVAGIFT_QA_DATABASE_URL, undefined);
  fixture = await database(); // the socket folder checked, the address checked, migrate deploy into a fresh schema, the client
  assert.equal(fixture.container, null); // nothing was asked of Docker
  assert.ok(lstatSync(fixture.socket).isSocket());
  const told = (name, row) => {
    assert.equal(row.db, 'novagift_qa');
    assert.match(row.schema, /^ngqa_[a-f0-9]{20}$/);
    assert.equal(row.address, null); // no client address: not a network connection
    assert.equal(row.server, null); // and no server address either
    console.log('PROBE ' + name + ': database ' + row.db + ', schema ' + row.schema + ', client address none, server address none (a socket file)');
    return row.schema;
  };
  const [viaApp] = await fixture.db.$queryRawUnsafe(ASK);
  const first = told("DATABASE_URL (the application's own client)", viaApp);
  assert.equal(new URL(process.env.DIRECT_URL).searchParams.get('host'), process.env[SOCKET_DB]);
  const { PrismaClient } = createRequire(new URL('../../server/src/db/client.ts', import.meta.url))('@prisma/client');
  direct = new PrismaClient({ datasources: { db: { url: process.env.DIRECT_URL } } });
  const [viaDirect] = await direct.$queryRawUnsafe(ASK);
  assert.equal(told('DIRECT_URL (a second client)', viaDirect), first);
  const [{ n }] = await fixture.db.$queryRawUnsafe('SELECT count(*)::int AS n FROM _prisma_migrations WHERE finished_at IS NOT NULL');
  assert.ok(n > 0);
  console.log('PROBE migrations applied in that schema: ' + n);
} catch (error) {
  failure = why(error);
}
// The clean-up, whatever happened; a clean-up that fails is a failure of the probe.
try {
  if (direct) await direct.$disconnect();
} catch (error) {
  failure ??= 'the second client could not be closed: ' + why(error);
}
try {
  if (fixture) await fixture.close(); // a supplied database: this run's schema is dropped, nothing else
} catch (error) {
  failure ??= 'the clean-up failed: ' + why(error);
}
// One write, the last, and the process leaves with it.
process.stdout.write(failure === null ? 'PROBE-RESULT PASS\n' : 'PROBE-RESULT FAIL ' + failure + '\n', () => process.exit(failure === null ? 0 : 1));
