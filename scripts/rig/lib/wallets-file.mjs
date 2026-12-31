// The disposable Testnet wallets file (.rig/wallets.testnet.json). It holds
// secret keys, so it is created exclusively with mode 0600 inside a 0700
// directory that git ignores, and nothing here ever returns a secret for display.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import { ROOT, TESTNET_HORIZON, TESTNET_PASSPHRASE } from './config.mjs';
import { ensurePrivateDir, writePrivateFile } from './private-file.mjs';

export const WALLET_ROLES = Object.freeze({
  host: { purpose: 'Event host: pays the Volunteer Night deposit', fund: true },
  distribution: { purpose: 'Shared distribution account: pays every guest', fund: true },
  guestA: { purpose: 'Guest A: existing account, receives a payment', fund: true },
  // Left unfunded on purpose: the payout to guest B must create the account.
  guestB: { purpose: 'Guest B: no account yet, the payout creates it', fund: false },
  // Signs SEP-10 challenges only; it never needs a ledger account.
  webAuth: { purpose: 'Web auth (SEP-10) signing key, no account needed', fund: false },
});

/** True when git (or, outside a git checkout, the root .gitignore) ignores the path. */
export function isGitIgnored(path) {
  const rel = relative(ROOT, path);
  const git = spawnSync('git', ['check-ignore', '--quiet', '--no-index', rel], { cwd: ROOT });
  if (git.status === 0) return true;
  if (git.status === 1) return false;
  const gitignore = existsSync(`${ROOT}/.gitignore`) ? readFileSync(`${ROOT}/.gitignore`, 'utf8') : '';
  const top = rel.split('/')[0];
  return gitignore.split(/\r?\n/).some((line) => [top, `${top}/`, `/${top}`, `/${top}/`].includes(line.trim()));
}

/** Creates the wallets file; refuses to overwrite one or to write where git could pick it up. */
export function createWalletsFile(path, createdLedger) {
  if (!isGitIgnored(path)) throw new Error(`Refusing to write secrets to ${relative(ROOT, path)}: git does not ignore it`);
  ensurePrivateDir(dirname(path));
  const wallets = Object.fromEntries(Object.keys(WALLET_ROLES).map((role) => [role, newWallet(role)]));
  const record = {
    version: 1,
    network: 'testnet',
    networkPassphrase: TESTNET_PASSPHRASE,
    horizonUrl: TESTNET_HORIZON,
    createdAt: new Date().toISOString(),
    createdLedger,
    wallets,
  };
  // flag 'wx' fails if the file exists, so a second create can never replace funded keys.
  writeFileSync(path, JSON.stringify(record, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  chmodSync(path, 0o600);
  return publicView(record);
}

export function readWalletsFile(path) {
  if (!existsSync(path)) {
    throw new Error(`${relative(ROOT, path)} not found. Run npm run wallets -- create, then npm run wallets -- fund.`);
  }
  let record = null;
  try {
    record = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    // The words of a failed JSON.parse quote the file around the fault, and this file holds keys.
    throw new Error(`${relative(ROOT, path)} cannot be read as the file that npm run wallets -- create writes; its content is not shown`);
  }
  if (record?.networkPassphrase !== TESTNET_PASSPHRASE) throw new Error('Wallets file is not for Testnet; refusing to use it');
  for (const role of Object.keys(WALLET_ROLES)) {
    const entry = record.wallets?.[role];
    if (!entry?.publicKey || !entry?.secret) throw new Error(`Wallets file is missing the ${role} key`);
  }
  return record;
}

function newWallet(role) {
  const pair = Keypair.random();
  return { publicKey: pair.publicKey(), secret: pair.secret(), purpose: WALLET_ROLES[role].purpose };
}

/**
 * Gives one role a brand-new key and keeps every other key. Used for guest B,
 * whose account the first Testnet payout creates, so the next run needs a new one.
 * Returns the new public key.
 */
export function replaceWalletKey(path, role) {
  const record = readWalletsFile(path);
  record.wallets[role] = newWallet(role);
  writePrivateFile(path, JSON.stringify(record, null, 2) + '\n');
  return record.wallets[role].publicKey;
}

/** The same record without any secret, safe to print. */
export function publicView(record) {
  return {
    createdAt: record.createdAt,
    createdLedger: record.createdLedger,
    wallets: Object.fromEntries(
      Object.entries(record.wallets).map(([role, { publicKey, purpose }]) => [role, { publicKey, purpose }]),
    ),
  };
}
