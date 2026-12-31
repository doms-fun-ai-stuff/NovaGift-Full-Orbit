// safety-launch.test.mjs once took an offset for free when only its settings file was missing, and removed that
// offset's logs and mail when it finished: a previous rig's files. Here it runs in a temporary checkout that already
// holds such files, and every one of them must still be there, unchanged, with nothing added.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { ROOT, rigFiles, rigNames } from './config.mjs';
import { ledgerFileFor } from './sim-ledger.mjs';
import { TEST_OFFSETS } from './test-offsets.mjs';

const TEST = 'scripts/rig/lib/safety-launch.test.mjs';

/** Every file under dir, with its content. */
const contents = (dir) =>
  Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => [join(e.parentPath ?? e.path, e.name), readFileSync(join(e.parentPath ?? e.path, e.name), 'utf8')]).sort());

test('the launch tests leave the files of an earlier rig on their offset alone', { timeout: 120_000 }, (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rig-launch-files-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  cpSync(join(ROOT, 'scripts/rig'), join(root, 'scripts/rig'), { recursive: true });
  cpSync(join(ROOT, 'scripts/pass-nft'), join(root, 'scripts/pass-nft'), { recursive: true }); // the keepsake's record and its stand-in ledger are there
  for (const name of ['package.json', '.gitignore', 'node_modules', 'prisma', 'docker']) symlinkSync(join(ROOT, name), join(root, name));

  // The launch tests themselves run beside this file, so the ones in the temporary checkout find this file's offset in their list.
  const [offset] = TEST_OFFSETS['lib/safety-launch-files.test.mjs'];
  assert.ok(offset > 0, 'the offset the launch tests use is known');
  writeFileSync(join(root, 'scripts/rig/lib/test-offsets.mjs'), `export const TEST_OFFSETS = { 'lib/safety-launch.test.mjs': [${offset}] };\n`);
  const files = rigFiles('sim', offset);
  const inCopy = (path) => join(root, path.replace(`${ROOT}/`, ''));
  // Everything a stopped rig leaves behind except its settings file, whose absence made the offset look free.
  for (const path of [join(files.logs, 'api.log'), join(files.mailDir, 'message.json'), files.clock, join(files.viteCache, 'deps.json'), ledgerFileFor(rigNames('sim', offset), '0123456789abcdef')]) {
    mkdirSync(dirname(inCopy(path)), { recursive: true, mode: 0o700 });
    writeFileSync(inCopy(path), `left by an earlier rig: ${path.split('/').pop()}\n`, { mode: 0o600 });
  }
  const before = contents(join(root, '.rig'));
  assert.equal(Object.keys(before).length, 5);

  // One launch test is enough: it writes settings, runs a command and cleans up like the others.
  const { NODE_TEST_CONTEXT: _nested, ...env } = process.env;
  const run = spawnSync(process.execPath, ['--test-name-pattern', 'does not connect to a database address', '--test-reporter=tap', '--test', TEST], { cwd: root, env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^ok \d+ - the doctor does not connect to a database address/m);
  assert.deepEqual(contents(join(root, '.rig')), before);
});
