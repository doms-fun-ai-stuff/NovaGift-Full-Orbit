#!/usr/bin/env node
// Runs the recipient checks (tests/rig/rehearsal/gift-recipient.spec.ts) on a sim rig this script starts and stops,
// then the money-balance check. The spec asks for an API restart by writing RESTART_REQUEST; this script restarts
// the API process and removes the file. Extra spec names run first, each on a fresh API (their claim limits):
//   RIG_PORT_OFFSET=<offset> node scripts/rehearsal/gift-recipient.mjs [open-and-track design-status ...]
// Sim only.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { ROOT, portOffset } from '../rig/lib/config.mjs';
import { startRig } from '../rig/lib/launcher.mjs';

const RESTART_REQUEST = resolve(ROOT, 'test-results/rehearsal/restart-api.request');
const env = { ...process.env, RIG_MODE: 'sim', RIG_PORT_OFFSET: String(portOffset()) };
const node = (args, extra = {}) =>
  new Promise((done) => spawn(process.execPath, args, { cwd: ROOT, stdio: 'inherit', env: { ...env, ...extra } }).on('exit', (code) => done(code ?? 1)));

mkdirSync(dirname(RESTART_REQUEST), { recursive: true });
rmSync(RESTART_REQUEST, { force: true });
const rig = await startRig({ mode: 'sim', offset: portOffset(), quiet: true, extraEnv: { RIG_NO_RELOAD: '1' } });
let restarting = false;
const watcher = setInterval(async () => {
  if (restarting || !existsSync(RESTART_REQUEST)) return;
  restarting = true;
  await rig.restart('api');
  console.log('[gift-recipient] API restarted on request');
  rmSync(RESTART_REQUEST, { force: true });
  restarting = false;
}, 300);

const results = [];
try {
  for (const name of [...process.argv.slice(2), 'gift-recipient']) {
    if (results.length) await rig.restart('api');
    const code = await node(['node_modules/@playwright/test/cli.js', 'test', '--config', 'playwright.rehearsal.config.ts', `tests/rig/rehearsal/${name}.spec.ts`], {
      REHEARSAL_REPORT: `test-results/rehearsal-browser-${name}.json`,
      REHEARSAL_OUTPUT_DIR: `test-results/rehearsal-browser/${name}`,
    });
    results.push([name, code]);
  }
  results.push(['ledger:check', await node(['scripts/rig/ledger-check.mjs', '--mode', 'sim'])]);
} finally {
  clearInterval(watcher);
  await rig.stop();
}
for (const [name, code] of results) console.log(`[gift-recipient] ${name}: ${code === 0 ? 'passed' : `FAILED (exit ${code})`}`);
process.exit(results.every(([, code]) => code === 0) ? 0 : 1);
