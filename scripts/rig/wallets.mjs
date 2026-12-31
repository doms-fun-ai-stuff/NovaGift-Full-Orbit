#!/usr/bin/env node
// npm run wallets -- <create|fund|show|balances|rotate-guest-b>
// Disposable Testnet wallets for the real Testnet run, kept in
// .rig/wallets.testnet.json (0600). No subcommand ever prints a secret.
import { existsSync } from 'node:fs';
import { TESTNET_FRIENDBOT, TESTNET_HORIZON, rigFiles } from './lib/config.mjs';
import { formatXlm, friendbotFund, latestLedger, loadAccount, nativeBalance } from './lib/horizon.mjs';
import { WALLET_ROLES, createWalletsFile, publicView, readWalletsFile, replaceWalletKey } from './lib/wallets-file.mjs';

const PATH = rigFiles('testnet').wallets;
const explorer = (id) => `https://stellar.expert/explorer/testnet/account/${id}`;

async function create() {
  if (existsSync(PATH)) throw new Error('.rig/wallets.testnet.json already exists; refusing to replace funded keys');
  const ledger = await latestLedger(TESTNET_HORIZON);
  const view = createWalletsFile(PATH, ledger.sequence);
  console.log(`Created .rig/wallets.testnet.json (mode 0600) at Testnet ledger ${ledger.sequence}`);
  printKeys(view);
  console.log('Next: npm run wallets -- fund');
}

async function fund() {
  const { wallets } = readWalletsFile(PATH);
  for (const [role, { publicKey }] of Object.entries(wallets)) {
    if (!WALLET_ROLES[role].fund) {
      console.log(`${role.padEnd(13)} skipped: ${WALLET_ROLES[role].purpose}`);
      continue;
    }
    if (await loadAccount(TESTNET_HORIZON, publicKey)) {
      console.log(`${role.padEnd(13)} already exists`);
      continue;
    }
    const result = await friendbotFund(TESTNET_FRIENDBOT, publicKey, {
      onRetry: ({ attempt, reason, delayMs }) => console.log(`${role.padEnd(13)} Friendbot attempt ${attempt} failed (${reason}); retrying in ${delayMs / 1000}s`),
    });
    console.log(`${role.padEnd(13)} funded by Friendbot${result.hash ? ` (tx ${result.hash})` : ' (already funded)'}`);
  }
  await balances();
}

function printKeys(view) {
  for (const [role, { publicKey, purpose }] of Object.entries(view.wallets)) {
    console.log(`${role.padEnd(13)} ${publicKey}  ${purpose}`);
  }
}

function show() {
  const view = publicView(readWalletsFile(PATH));
  console.log(`Created ${view.createdAt} at Testnet ledger ${view.createdLedger}`);
  printKeys(view);
}

async function balances() {
  const { wallets } = readWalletsFile(PATH);
  for (const [role, { publicKey }] of Object.entries(wallets)) {
    const account = await loadAccount(TESTNET_HORIZON, publicKey);
    const state = account ? formatXlm(nativeBalance(account)) : 'no account';
    console.log(`${role.padEnd(13)} ${publicKey}  ${state.padEnd(22)} ${explorer(publicKey)}`);
  }
}

/**
 * The Testnet journey pays guest B with a create-account payout, so after one
 * run guest B exists. This swaps in a new unfunded key and keeps every other key.
 */
async function rotateGuestB() {
  const current = readWalletsFile(PATH).wallets.guestB.publicKey;
  if (!(await loadAccount(TESTNET_HORIZON, current))) {
    console.log(`guestB       ${current} has no account yet; nothing to rotate`);
    return;
  }
  const fresh = replaceWalletKey(PATH, 'guestB');
  console.log(`guestB       ${current} exists on Testnet (an earlier payout created it)`);
  console.log(`guestB       replaced with ${fresh}, which has no account`);
}

const COMMANDS = { create, fund, show, balances, 'rotate-guest-b': rotateGuestB };
const command = COMMANDS[process.argv[2]];
if (!command) {
  console.error('Usage: npm run wallets -- <create|fund|show|balances|rotate-guest-b>');
  process.exit(2);
}
try {
  await command();
} catch (error) {
  console.error(`wallets ${process.argv[2]} failed: ${error.message}`);
  process.exit(1);
}
