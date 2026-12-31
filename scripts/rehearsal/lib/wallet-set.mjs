// The run's wallet set: which public keys belong to this rehearsal run, under
// which role, and (inside this process only) how to sign for them.
//
// Testnet: the rig's own file (.rig/wallets.testnet.json, made by
// `npm run wallets -- create`: host, distribution, guestA, guestB, webAuth)
// plus this rehearsal's small extra file (.rig/rehearsal/wallets.testnet.json:
// guestC, roundTripA, roundTripB), both in this worktree's .rig/.
// Sim: one sim-only file per port offset (.rig/rehearsal/wallets.sim-<offset>.json)
// whose accounts the simulated Friendbot creates.
//
// No function here returns a secret: signerFor() hands back a Keypair object to
// the runner, and publicRoles() is what may be printed or written to evidence.
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { RIG_DIR, ROOT, rigFiles } from '../../rig/lib/config.mjs';
import { isGitIgnored, readWalletsFile } from '../../rig/lib/wallets-file.mjs';
import { ensurePrivateDir } from '../../rig/lib/private-file.mjs';

export const REHEARSAL_DIR = join(RIG_DIR, 'rehearsal');

/** The live phase's extra roles; everything else comes from the rig's wallets file. */
export const EXTRA_TESTNET_ROLES = Object.freeze({
  guestC: { purpose: 'Guest C: competing claimant, must fail on guest B\'s ticket; later receives the role-swap gift', fund: true },
  roundTripA: { purpose: 'SDK control: sends 1 XLM to roundTripB and gets it back', fund: true },
  roundTripB: { purpose: 'SDK control: receives 1 XLM from roundTripA and sends it back', fund: true },
});

export const SIM_ROLES = Object.freeze({
  roundTripA: EXTRA_TESTNET_ROLES.roundTripA,
  roundTripB: EXTRA_TESTNET_ROLES.roundTripB,
});

export const extraTestnetPath = () => join(REHEARSAL_DIR, 'wallets.testnet.json');
export const simWalletsPath = (offset) => join(REHEARSAL_DIR, `wallets.sim-${offset}.json`);

/** Creates a role file exclusively (0600 in a 0700 directory git ignores). Returns the public roles. */
export function createRoleFile(path, roles, { networkPassphrase, mode }) {
  if (!isGitIgnored(path)) throw new Error(`Refusing to write keys to ${relative(ROOT, path)}: git does not ignore it`);
  ensurePrivateDir(dirname(path));
  const wallets = Object.fromEntries(Object.entries(roles).map(([role, { purpose }]) => {
    const pair = Keypair.random();
    return [role, { publicKey: pair.publicKey(), secret: pair.secret(), purpose }];
  }));
  const record = { version: 1, kind: 'novagift-rehearsal-wallets', mode, networkPassphrase, createdAt: new Date().toISOString(), wallets };
  writeFileSync(path, JSON.stringify(record, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  chmodSync(path, 0o600);
  return publicRolesOf(record.wallets);
}

export function readRoleFile(path, { networkPassphrase, roles }) {
  if (!existsSync(path)) throw new Error(`${relative(ROOT, path)} not found`);
  const record = JSON.parse(readFileSync(path, 'utf8'));
  if (record.networkPassphrase !== networkPassphrase) throw new Error(`${relative(ROOT, path)} belongs to another network; refusing to use it`);
  for (const role of Object.keys(roles)) {
    const entry = record.wallets?.[role];
    if (!entry || !StrKey.isValidEd25519PublicKey(entry.publicKey) || !StrKey.isValidEd25519SecretSeed(entry.secret ?? '')) {
      throw new Error(`${relative(ROOT, path)} is missing a valid ${role} key`);
    }
    if (Keypair.fromSecret(entry.secret).publicKey() !== entry.publicKey) throw new Error(`${relative(ROOT, path)}: the ${role} secret does not match its public key`);
  }
  return record;
}

const publicRolesOf = (wallets) => Object.fromEntries(Object.entries(wallets).map(([role, { publicKey }]) => [role, publicKey]));

/** Builds the set from { role: { publicKey, secret? } } entries. Roles and keys must be unique. */
export function walletSetFrom(entries) {
  const byKey = new Map();
  const secrets = new Map();
  for (const [role, { publicKey, secret }] of Object.entries(entries)) {
    if (byKey.has(publicKey)) throw new Error(`${role} and ${byKey.get(publicKey)} share one public key`);
    byKey.set(publicKey, role);
    if (secret) secrets.set(publicKey, secret);
  }
  return Object.freeze({
    roleOf: (publicKey) => byKey.get(publicKey),
    keyOf(role) {
      for (const [key, name] of byKey) if (name === role) return key;
      throw new Error(`no ${role} in this run's wallet set`);
    },
    /** Inside the runner only: a Keypair for a run-owned account, never the secret text. */
    signerFor(publicKey) {
      const secret = secrets.get(publicKey);
      if (!secret) throw new Error(`no signing key for ${byKey.get(publicKey) ?? publicKey}`);
      return Keypair.fromSecret(secret);
    },
    publicRoles: () => Object.fromEntries([...byKey].map(([key, role]) => [role, key])),
  });
}

function merge(...records) {
  const entries = {};
  for (const wallets of records) {
    for (const [role, entry] of Object.entries(wallets)) {
      if (entries[role]) throw new Error(`role ${role} appears in two wallet files`);
      entries[role] = entry;
    }
  }
  return entries;
}

/** Testnet: the rig's file plus the rehearsal's extra file. Reads only; never creates or funds. */
export function loadTestnetWalletSet({ rigPath = rigFiles('testnet').wallets, extraPath = extraTestnetPath(), networkPassphrase }) {
  const rig = readWalletsFile(rigPath);
  const extra = readRoleFile(extraPath, { networkPassphrase, roles: EXTRA_TESTNET_ROLES });
  return walletSetFrom(merge(rig.wallets, extra.wallets));
}

/** Sim: the offset's sim-only file, created on first use. Returns { set, created }. */
export function loadOrCreateSimWalletSet({ path, networkPassphrase }) {
  let created = false;
  if (!existsSync(path)) {
    createRoleFile(path, SIM_ROLES, { networkPassphrase, mode: 'sim' });
    created = true;
  }
  const record = readRoleFile(path, { networkPassphrase, roles: SIM_ROLES });
  return { set: walletSetFrom(record.wallets), created };
}
