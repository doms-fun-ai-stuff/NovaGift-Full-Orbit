#!/usr/bin/env node
// Session snapshot, taken once before the first live transaction: for every
// run-owned account, whether it exists, its XLM balance, trustlines, sequence,
// and the ledger it was read at. The audit (audit.mjs --snapshot FILE) later
// explains every account's change since then from the listed transactions.
//
//   node scripts/rehearsal/snapshot.mjs --mode testnet --confirm-testnet --out <file> [--account NAME=G...]...
//   RIG_PORT_OFFSET=5000 node scripts/rehearsal/snapshot.mjs --mode sim --out <file> [--account NAME=G...]...
// Accounts: Testnet takes host, distribution, guestA, guestB and webAuth from
// .rig/wallets.testnet.json and guestC, roundTripA and roundTripB from
// .rig/rehearsal/wallets.testnet.json when it exists (public keys only); sim
// takes the sim round-trip wallets when they exist. --account adds any other.
// Success: "[snapshot] wrote <file>: N accounts at ledger L" and exit 0.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ROOT, rigFiles } from '../rig/lib/config.mjs';
import { formatXlm } from '../rig/lib/horizon.mjs';
import { readWalletsFile } from '../rig/lib/wallets-file.mjs';
import { assertPublishable } from './lib/run-evidence.mjs';
import { parseAccountArgs, takeSnapshot } from './lib/session.mjs';
import { EXTRA_TESTNET_ROLES, SIM_ROLES, extraTestnetPath, readRoleFile, simWalletsPath } from './lib/wallet-set.mjs';
import { resolveTarget } from './tx-runner.mjs';

const publicOnly = (wallets) => Object.fromEntries(Object.entries(wallets).map(([role, { publicKey }]) => [role, publicKey]));

/** The run-owned public keys this checkout knows for the mode. */
export function defaultAccounts(target) {
  if (target.mode === 'testnet') {
    const rig = publicOnly(readWalletsFile(rigFiles('testnet').wallets).wallets);
    const extra = existsSync(extraTestnetPath()) ? publicOnly(readRoleFile(extraTestnetPath(), { networkPassphrase: target.networkPassphrase, roles: EXTRA_TESTNET_ROLES }).wallets) : {};
    return { ...rig, ...extra };
  }
  const path = simWalletsPath(target.offset);
  return existsSync(path) ? publicOnly(readRoleFile(path, { networkPassphrase: target.networkPassphrase, roles: SIM_ROLES }).wallets) : {};
}

export function writeSnapshot(path, snapshot) {
  if (existsSync(path)) throw new Error(`${path} already exists; a snapshot is never overwritten`);
  assertPublishable(snapshot);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx', mode: 0o644 });
}

async function main() {
  const { values } = parseArgs({
    options: {
      mode: { type: 'string', default: 'sim' },
      out: { type: 'string' },
      account: { type: 'string', multiple: true },
      'confirm-testnet': { type: 'boolean', default: false },
    },
  });
  if (!values.out) {
    console.error('Usage: snapshot.mjs --mode sim|testnet --out <file> [--account NAME=G...]... [--confirm-testnet]');
    process.exit(2);
  }
  const target = await resolveTarget({ mode: values.mode, confirmTestnet: values['confirm-testnet'], budget: 100 });
  const accounts = { ...defaultAccounts(target), ...parseAccountArgs(values.account) };
  if (!Object.keys(accounts).length) throw new Error('no accounts to snapshot: create the wallets first, or pass --account NAME=G...');
  const snapshot = await takeSnapshot(target.client, accounts, { mode: target.mode, networkPassphrase: target.networkPassphrase });
  writeSnapshot(values.out, snapshot);
  for (const [name, a] of Object.entries(snapshot.accounts)) {
    console.log(`  ${name.padEnd(14)} ${a.publicKey}  ${a.exists ? `${formatXlm(BigInt(a.balanceStroops)).padEnd(22)} sequence ${a.sequence}` : 'no account'}`);
  }
  console.log(`[snapshot] wrote ${relative(ROOT, values.out)}: ${Object.keys(accounts).length} accounts at ledger ${snapshot.ledger.sequence} (${target.client.used} Horizon requests)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('[snapshot] FAIL ' + error.message);
    process.exitCode = 1;
  });
}
