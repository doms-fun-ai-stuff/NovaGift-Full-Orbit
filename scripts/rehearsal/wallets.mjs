#!/usr/bin/env node
// The live phase's wallet set, on top of what `npm run wallets -- create` makes.
//
//   node scripts/rehearsal/wallets.mjs plan                         who plays which live role (no network, no secrets)
//   node scripts/rehearsal/wallets.mjs show                         public keys of the extra file
//   node scripts/rehearsal/wallets.mjs create --confirm-testnet     makes .rig/rehearsal/wallets.testnet.json (guestC, roundTripA, roundTripB)
//   node scripts/rehearsal/wallets.mjs fund --confirm-testnet       Friendbot for those three (skips any that exist)
//   node scripts/rehearsal/wallets.mjs balances --confirm-testnet
// Nothing here prints a secret. All Horizon and Friendbot traffic goes through
// one rate-limited client (2 a second); fund refuses beyond the brief's
// 12-account Friendbot cap counting the rig's own three.
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { TESTNET_FRIENDBOT, TESTNET_HORIZON, TESTNET_PASSPHRASE } from '../rig/lib/config.mjs';
import { formatXlm, toStroops } from '../rig/lib/horizon.mjs';
import { WALLET_ROLES } from '../rig/lib/wallets-file.mjs';
import { createHorizonClient } from './lib/horizon-client.mjs';
import { FAUCET_CAP } from './lib/live-session.mjs';
import { EXTRA_TESTNET_ROLES, createRoleFile, extraTestnetPath, readRoleFile } from './lib/wallet-set.mjs';

export const FRIENDBOT_CAP = FAUCET_CAP;

/** Live step role -> which key plays it, where it lives, and whether it starts with an account. */
export const LIVE_PLAN = Object.freeze([
  { live: 'host (Volunteer Night)', key: 'host', file: 'rig', account: 'yes', fundedBy: 'npm run wallets -- fund (Friendbot)' },
  { live: 'distribution (pays every guest)', key: 'distribution', file: 'rig', account: 'yes', fundedBy: 'npm run wallets -- fund (Friendbot)' },
  { live: 'guest A (claims at once)', key: 'guestA', file: 'rig', account: 'yes', fundedBy: 'npm run wallets -- fund (Friendbot)' },
  { live: 'guest B (saves, returns; payout creates the account)', key: 'guestB', file: 'rig', account: 'no, on purpose', fundedBy: 'never; npm run wallets -- rotate-guest-b before every run' },
  { live: 'web auth (SEP-10 signing only)', key: 'webAuth', file: 'rig', account: 'not needed', fundedBy: 'never' },
  { live: 'guest C (competes, must fail on B\'s ticket)', key: 'guestC', file: 'extra', account: 'yes', fundedBy: 'wallets.mjs fund (Friendbot): an unchanged balance then proves C got nothing' },
  { live: 'role-swap host (a guest hosts a 1 XLM gift)', key: 'guestA', file: 'rig', account: 'yes', fundedBy: 'no new key: guest A, already funded, becomes the host' },
  { live: 'role-swap recipient', key: 'guestC', file: 'extra', account: 'yes', fundedBy: 'no new key: guest C, who failed earlier, now claims the new gift' },
  { live: 'SDK control round trip, sender', key: 'roundTripA', file: 'extra', account: 'yes', fundedBy: 'wallets.mjs fund (Friendbot)' },
  { live: 'SDK control round trip, receiver', key: 'roundTripB', file: 'extra', account: 'yes', fundedBy: 'wallets.mjs fund (Friendbot)' },
]);

export function renderPlan() {
  const rigFunded = Object.values(WALLET_ROLES).filter((r) => r.fund).length;
  const extraFunded = Object.values(EXTRA_TESTNET_ROLES).filter((r) => r.fund).length;
  const lines = ['Live-phase wallet plan (rig = .rig/wallets.testnet.json from npm run wallets -- create; extra = .rig/rehearsal/wallets.testnet.json from this tool)', ''];
  for (const row of LIVE_PLAN) lines.push(`  ${row.live.padEnd(52)} ${row.key.padEnd(12)} ${row.file.padEnd(6)} account: ${row.account.padEnd(15)} ${row.fundedBy}`);
  lines.push('', `Friendbot accounts: ${rigFunded} (rig) + ${extraFunded} (extra) = ${rigFunded + extraFunded} of the ${FRIENDBOT_CAP} allowed.`);
  lines.push('The runner signs only for roundTripA, roundTripB, guestC, guestA and host; never for distribution (the payout worker owns its sequence) or webAuth, and never pays guestB or webAuth.');
  return lines;
}

function requireConfirm(values) {
  if (!values['confirm-testnet']) throw new Error('this touches Stellar Testnet: add --confirm-testnet');
}

/** Friendbot for the file's roles that need an account. The cap is checked before the first request. roles: a test passes its own. */
export async function fund(path, { horizon, friendbot, log = console.log, roles = EXTRA_TESTNET_ROLES }) {
  const record = readRoleFile(path, { networkPassphrase: TESTNET_PASSPHRASE, roles });
  const wanted = Object.entries(record.wallets).filter(([role]) => roles[role].fund);
  const rigFunded = Object.values(WALLET_ROLES).filter((r) => r.fund).length;
  if (rigFunded + wanted.length > FRIENDBOT_CAP) throw new Error(`that would exceed ${FRIENDBOT_CAP} Friendbot accounts`);
  for (const [role, { publicKey }] of wanted) {
    if ((await horizon.get(`/accounts/${publicKey}`)).status === 200) {
      log(`${role.padEnd(12)} ${publicKey} already exists`);
      continue;
    }
    const answer = await friendbot.get(`/?addr=${publicKey}`);
    if (answer.status >= 200 && answer.status < 300) log(`${role.padEnd(12)} ${publicKey} funded by Friendbot (tx ${answer.body?.hash ?? 'unknown'})`);
    else if (answer.status === 400 && /already/i.test(JSON.stringify(answer.body ?? {}))) log(`${role.padEnd(12)} ${publicKey} already funded`);
    else throw new Error(`Friendbot refused ${role} (HTTP ${answer.status}); stopping`);
  }
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { 'confirm-testnet': { type: 'boolean', default: false } } });
  const command = positionals[0];
  const path = extraTestnetPath();
  if (command === 'plan') return renderPlan().forEach((line) => console.log(line));
  if (command === 'show') {
    const record = readRoleFile(path, { networkPassphrase: TESTNET_PASSPHRASE, roles: EXTRA_TESTNET_ROLES });
    for (const [role, { publicKey, purpose }] of Object.entries(record.wallets)) console.log(`${role.padEnd(12)} ${publicKey}  ${purpose}`);
    return;
  }
  if (!['create', 'fund', 'balances'].includes(command)) {
    console.error('Usage: wallets.mjs plan | show | create --confirm-testnet | fund --confirm-testnet | balances --confirm-testnet');
    process.exit(2);
  }
  requireConfirm(values);
  if (command === 'create') {
    if (existsSync(path)) throw new Error('.rig/rehearsal/wallets.testnet.json already exists; refusing to replace keys');
    const roles = createRoleFile(path, EXTRA_TESTNET_ROLES, { networkPassphrase: TESTNET_PASSPHRASE, mode: 'testnet' });
    for (const [role, key] of Object.entries(roles)) console.log(`${role.padEnd(12)} ${key}`);
    console.log('Created .rig/rehearsal/wallets.testnet.json (0600). Next: node scripts/rehearsal/wallets.mjs fund --confirm-testnet');
    return;
  }
  // One shared budget for this process: Horizon reads and Friendbot calls together.
  const horizon = createHorizonClient({ baseUrl: TESTNET_HORIZON, ratePerSecond: 2, budget: 60 });
  const friendbot = createHorizonClient({ baseUrl: TESTNET_FRIENDBOT, ratePerSecond: 1, budget: 6, timeoutMs: 60_000 });
  if (command === 'fund') await fund(path, { horizon, friendbot });
  const record = readRoleFile(path, { networkPassphrase: TESTNET_PASSPHRASE, roles: EXTRA_TESTNET_ROLES });
  for (const [role, { publicKey }] of Object.entries(record.wallets)) {
    const { status, body } = await horizon.get(`/accounts/${publicKey}`);
    const state = status === 200 ? formatXlm(toStroops(body.balances.find((b) => b.asset_type === 'native').balance)) : 'no account';
    console.log(`${role.padEnd(12)} ${publicKey}  ${state}`);
  }
  console.log(`Requests: ${horizon.used} Horizon, ${friendbot.used} Friendbot`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('[wallets] ' + error.message);
    process.exitCode = 1;
  });
}
