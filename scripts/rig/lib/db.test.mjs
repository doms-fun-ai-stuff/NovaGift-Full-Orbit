import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normaliseSchema, prismaCliEnv } from './db.mjs';

test('schema comparison ignores comments and alignment only', () => {
  const source = 'model A {\n  id    String   @id // primary key\n\n  url String @default("https://x.test") // c\n}';
  const generated = 'model A {\n  id String @id\n  url String @default("https://x.test")\n}';
  assert.equal(normaliseSchema(source), normaliseSchema(generated));
  assert.notEqual(normaliseSchema(source), normaliseSchema(generated.replace('@id', '@id @unique')));
});

test('the Prisma CLI the rig runs never phones home to checkpoint.prisma.io', () => {
  // Without CHECKPOINT_DISABLE, every prisma migrate deploy (npm run demo, the ledger-check tests)
  // starts a child process that sends a usage report to checkpoint.prisma.io: outside traffic in an offline run.
  assert.equal(prismaCliEnv({ DATABASE_URL: 'postgresql://user@127.0.0.1:1/db' }).CHECKPOINT_DISABLE, '1', 'prisma migrate deploy would contact checkpoint.prisma.io');
  assert.equal(prismaCliEnv({ CHECKPOINT_DISABLE: '' }).CHECKPOINT_DISABLE, '1', 'a caller turned the usage report back on');
});
