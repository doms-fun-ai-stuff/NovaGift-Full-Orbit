import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

// Each copy finds its own .rig from the place of config.mjs.
const root = mkdtempSync(join(tmpdir(), 'rig-runstate-'));
after(() => rmSync(root, { recursive: true, force: true }));
const lib = join(root, 'scripts/rig/lib');
cpSync(new URL('.', import.meta.url), lib, { recursive: true });
mkdirSync(join(root, '.rig'));
const { clearRunState, readRunState, writeRunState } = await import(pathToFileURL(join(lib, 'runstate.mjs')).href);

test('a start that ends after the next one wrote its record leaves that record alone', () => {
  writeRunState('sim', { runId: 'run-1' }, 1);
  const first = readRunState('sim', 1);
  writeRunState('sim', { runId: 'run-2' }, 1);
  assert.equal(clearRunState('sim', 1, first.runId), null);
  assert.deepEqual(readRunState('sim', 1), { runId: 'run-2' });
});

test('a stop that read no run id cannot remove a new record', () => {
  writeRunState('sim', { runId: 'run-3' }, 2);
  assert.equal(clearRunState('sim', 2), null);
  assert.deepEqual(readRunState('sim', 2), { runId: 'run-3' });
});

test('a start removes its own record, and a record from before run ids can still be removed', () => {
  for (const state of [{ runId: 'run-4' }, { processes: [] }]) {
    writeRunState('sim', state, 3);
    assert.equal(clearRunState('sim', 3, state.runId), null);
    assert.equal(readRunState('sim', 3), null);
  }
});
