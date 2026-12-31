import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from './config.mjs';
import { macSentence, windowsSentence } from './needs-linux.mjs';

test('Linux is told nothing, and a Mac only by the two commands that need Linux', () => {
  for (const platform of ['linux', 'darwin']) assert.equal(windowsSentence(platform), null);
  for (const platform of ['linux', 'win32']) assert.equal(macSentence(platform, 'demo:usdc'), null);
});

// The commands themselves, on a system that says it is another one.
const runAs = (platform, script, options) =>
  spawnSync(process.execPath, ['--import', `data:text/javascript,Object.defineProperty(process,'platform',{value:'${platform}'})`, join(ROOT, script), ...options], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 });
function saysAlone({ status, stdout, stderr }, sentence) {
  assert.equal(status, 1);
  assert.equal(stdout, '');
  assert.equal(stderr, `${sentence}\n`);
}

for (const [name, script, ...options] of [
  ['doctor', 'scripts/rig/doctor.mjs'],
  ['demo', 'scripts/rig/up.mjs', '--mode', 'sim', '--offer-usdc'],
  ['demo:testnet', 'scripts/rig/up.mjs', '--mode', 'testnet', '--offer-usdc'],
  ['demo:verify', 'scripts/rig/verify.mjs'],
  ['demo:usdc', 'scripts/optc/demo.mjs'],
  ['test:usdc:judge', 'tests/rig/usdc/run.mjs', 'judge-journey'],
]) {
  test(`on Windows itself npm run ${name} says one sentence and ends`, () => {
    saysAlone(runAs('win32', script, options), windowsSentence('win32'));
  });
}

for (const [name, script, ...options] of [
  ['demo:usdc', 'scripts/optc/demo.mjs'],
  ['test:usdc', 'tests/rig/usdc/run.mjs'],
  ['test:usdc:judge', 'tests/rig/usdc/run.mjs', 'judge-journey'],
]) {
  test(`on a Mac npm run ${name} says one sentence and ends`, () => {
    saysAlone(runAs('darwin', script, options), macSentence('darwin', name));
  });
}
