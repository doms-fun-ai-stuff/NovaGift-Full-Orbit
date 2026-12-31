#!/usr/bin/env node
// npm run demo:verify              the browser journeys (Volunteer Night, Standard gifts, front-door gift) on the sim rig,
//                                  then the money-balance check (npm run ledger:check)
// npm run demo:verify:testnet      the same on real Stellar Testnet
//                                  (same as npm run demo:verify -- --mode testnet)
// Brings the rig up (or reuses one that is already running), runs the journeys
// and the check, stops what it started and exits non-zero on the first failure.
// The Testnet run refuses to start unless the online doctor passes and guest B
// is still new.
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { relative, resolve } from 'node:path';
import { ROOT, parseMode, portOffset, rigFiles, rigPorts } from './lib/config.mjs';
import { testnetGate } from './lib/gate.mjs';
import { publishEvidenceFile, publishRequested } from './lib/evidence.mjs';
import { runJourneys } from './lib/journeys.mjs';
import { startRig } from './lib/launcher.mjs';
import { say } from './lib/output.mjs';
import { identifyPort } from './lib/probe.mjs';
import { processTable } from './lib/processes.mjs';

const { values } = parseArgs({ options: { mode: { type: 'string', default: 'sim' } } });
const mode = parseMode(values.mode);
const offset = portOffset();

async function rigAlreadyUp() {
  const states = await Promise.all(processTable(mode, rigPorts(offset)).map(async (row) => (await identifyPort(row.port, row.identity)).state));
  return states.every((state) => state === 'ours');
}

let rig = null;
let outcome = { code: 1, failed: 'setup' };
const stop = async () => {
  if (rig) await rig.stop();
  rig = null;
};
process.on('SIGINT', () => stop().then(() => process.exit(130)));

/** A fresh API process gives the next journey its own claim limit. A reused rig is not ours to restart. */
async function freshApi(journey) {
  if (!rig) return say(`Reused rig: ${journey.name} shares the API's claim limit with the journey before it`);
  say(`Restarting the API before ${journey.name}`);
  await rig.restart('api');
}

/** Every event's money must balance against the ledger once the journeys are done (writes test-results/ledger-check.json). */
function moneyBalances() {
  const check = spawnSync(process.execPath, ['scripts/rig/ledger-check.mjs', '--mode', mode, '--json'], { cwd: ROOT, stdio: 'inherit' });
  // RIG_PUBLISH_EVIDENCE=1 on Testnet: a passing check's report also goes to docs/evidence/ (committed).
  if (check.status === 0 && mode === 'testnet' && publishRequested()) {
    say(`Published ${relative(ROOT, publishEvidenceFile(resolve(ROOT, 'test-results', 'ledger-check.json'), 'ledger-check-testnet.json'))}`);
  }
  return { code: check.status ?? 1, failed: check.status === 0 ? null : 'ledger:check' };
}

try {
  // The Volunteer Night payout must create guest B's account, so an existing guest B is refused too.
  if (mode === 'testnet') await testnetGate(offset, { requireFreshGuestB: true });
  if (await rigAlreadyUp()) say(`Using the ${mode} rig that is already running; it will be left running`);
  // No reloads from source edits during the journeys: an edit elsewhere must not reload a guest's page.
  else rig = await startRig({ mode, offset, quiet: true, extraEnv: { RIG_NO_RELOAD: '1' } });
  // RIG_OWN_COPY: on a copy this run started, a new account must come without USDC. One that was already up can be npm run
  // demo's, which gives some, and says how much (tests/rig/support/usdc.ts faucetUsdc).
  outcome = await runJourneys({ RIG_MODE: mode, RIG_PORT_OFFSET: String(offset), RIG_OWN_COPY: rig ? '1' : '0' }, freshApi);
  if (outcome.code === 0) outcome = moneyBalances();
} catch (error) {
  say(error.message);
} finally {
  await stop();
}
const evidence = mode === 'testnet' && outcome.code === 0 ? ' Evidence: test-results/rig-testnet.json, rig-testnet-standard.json, rig-testnet-front-door.json, ledger-check.json' : '';
say(outcome.code === 0
  ? `demo:verify (${mode}) passed every journey and the money-balance check.${evidence}`
  : `demo:verify (${mode}) FAILED in ${outcome.failed} (exit ${outcome.code}); logs are in ${relative(ROOT, rigFiles(mode, offset).logs)}/ and test-results/`);
process.exit(outcome.code);
