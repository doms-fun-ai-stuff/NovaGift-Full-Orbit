import assert from 'node:assert/strict';
import { existsSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Keypair, Networks } from '@stellar/stellar-sdk';
import { REHEARSAL_DIR, SIM_ROLES, createRoleFile, loadOrCreateSimWalletSet, readRoleFile, walletSetFrom } from './wallet-set.mjs';

test('a wallet set maps keys to roles and hands out signers, never secret text', () => {
  const a = Keypair.random();
  const set = walletSetFrom({ roundTripA: { publicKey: a.publicKey(), secret: a.secret() }, watch: { publicKey: Keypair.random().publicKey() } });
  assert.equal(set.roleOf(a.publicKey()), 'roundTripA');
  assert.equal(set.keyOf('roundTripA'), a.publicKey());
  assert.equal(set.signerFor(a.publicKey()).publicKey(), a.publicKey());
  assert.throws(() => set.signerFor(set.keyOf('watch')), /no signing key/);
  assert.doesNotMatch(JSON.stringify(set.publicRoles()), /\bS[A-Z2-7]{55}\b/);
});

test('two roles with one key are refused', () => {
  const a = Keypair.random();
  assert.throws(() => walletSetFrom({ x: { publicKey: a.publicKey() }, y: { publicKey: a.publicKey() } }), /share one public key/);
});

test('refuses to write keys where git would not ignore them', () => {
  assert.throws(() => createRoleFile(join(tmpdir(), `ng-${process.pid}.json`), SIM_ROLES, { networkPassphrase: Networks.TESTNET, mode: 'sim' }), /git does not ignore it/);
});

test('sim wallets: created once with mode 0600 under .rig/rehearsal, reused after, refused for another network', () => {
  const path = join(REHEARSAL_DIR, `wallets.test-${process.pid}.json`);
  try {
    const first = loadOrCreateSimWalletSet({ path, networkPassphrase: Networks.TESTNET });
    assert.equal(first.created, true);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const again = loadOrCreateSimWalletSet({ path, networkPassphrase: Networks.TESTNET });
    assert.equal(again.created, false);
    assert.equal(again.set.keyOf('roundTripA'), first.set.keyOf('roundTripA'));
    assert.throws(() => readRoleFile(path, { networkPassphrase: 'Standalone Network ; February 2017', roles: SIM_ROLES }), /another network/);
    assert.throws(() => createRoleFile(path, SIM_ROLES, { networkPassphrase: Networks.TESTNET, mode: 'sim' }), /EEXIST/);
  } finally {
    rmSync(path, { force: true });
  }
  assert.equal(existsSync(path), false);
});
