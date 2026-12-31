import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ROOT, rigNames, rigPorts } from '../rig/lib/config.mjs';
import { verifyOffset } from './ownership.mjs';

const offset = 713;
const ports = rigPorts(offset);
const run = {
  offset,
  mode: 'sim',
  root: ROOT,
  manager: 'tmux',
  instance: 'test-instance',
  session: rigNames('sim', offset).tmuxSession,
};
const db = { ours: true, mine: true, foreign: false, binding: '127.0.0.1:' + ports.db, running: true };
const probe = {
  readRunState: () => run,
  inspectContainer: () => db,
  volumeMineOrAbsent: () => true,
  sessionMatches: (session, instance) => session === run.session && instance === run.instance,
  panePid: () => 123,
  ownsListener: (_row, pid) => pid === 123,
};

test('reject a reused session or a single replaced listener even with matching run files', async () => {
  await verifyOffset(offset, true, probe);
  for (const port of Object.values(ports).filter((p) => p !== ports.db)) {
    await assert.rejects(
      verifyOffset(offset, true, { ...probe, ownsListener: (row) => row.port !== port }),
      /listener/
    );
  }
  for (const mismatch of [
    { root: '/different' },
    { mode: 'other' },
    { offset: 0 },
    { instance: 'another-run' },
  ])
    await assert.rejects(
      verifyOffset(offset, true, { ...probe, readRunState: () => ({ ...run, ...mismatch }) })
    );
  for (const mismatch of [{ mine: false }, { mine: false, foreign: true }, { mine: undefined }, { ours: false }, { binding: '127.0.0.1:1' }, { running: false }])
    await assert.rejects(
      verifyOffset(offset, true, { ...probe, inspectContainer: () => ({ ...db, ...mismatch }) })
    );
});

test('a demo must prove every port free before launch, including an unclaimed database port', async () => {
  const free = {
    ...probe,
    readRunState: () => null,
    sessionExists: () => false,
    inspectContainer: () => null,
    portFree: async () => true,
  };
  await verifyOffset(offset, false, free);
  for (const port of Object.values(ports))
    await assert.rejects(
      verifyOffset(offset, false, { ...free, portFree: async (n) => n !== port }),
      /port/
    );
  await assert.rejects(
    verifyOffset(offset, false, { ...free, volumeMineOrAbsent: () => false }),
    /volume/
  );
  await assert.rejects(
    verifyOffset(offset, false, { ...free, sessionExists: () => true }),
    /offset/
  );
  await assert.rejects(verifyOffset(0, false, free), /offset/);
});