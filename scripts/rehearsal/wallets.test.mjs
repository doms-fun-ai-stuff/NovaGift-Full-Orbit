import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { TESTNET_PASSPHRASE } from '../rig/lib/config.mjs';
import { WALLET_ROLES } from '../rig/lib/wallets-file.mjs';
import { EXTRA_TESTNET_ROLES } from './lib/wallet-set.mjs';
import { FRIENDBOT_CAP, LIVE_PLAN, fund, renderPlan } from './wallets.mjs';
import { NEVER_PAY_TO, NEVER_SIGN_FOR } from './lib/policy.mjs';

const script = fileURLToPath(new URL('./wallets.mjs', import.meta.url));

test('every live role is played by a key from the rig file or the extra file', () => {
  for (const row of LIVE_PLAN) {
    const known = row.file === 'rig' ? WALLET_ROLES : EXTRA_TESTNET_ROLES;
    assert.ok(known[row.key], `${row.live} -> ${row.key}`);
  }
  for (const live of ['host', 'distribution', 'guest A', 'guest B', 'guest C', 'role-swap host']) assert.ok(LIVE_PLAN.some((r) => r.live.startsWith(live)), live);
});

test('guest B starts without an account and the runner can never pay it', () => {
  assert.equal(WALLET_ROLES.guestB.fund, false);
  assert.ok(NEVER_PAY_TO.includes('guestB'));
  assert.ok(NEVER_SIGN_FOR.includes('distribution'));
});

test('the plan stays within the Friendbot cap and names no secret', () => {
  const text = renderPlan().join('\n');
  assert.match(text, /= 6 of the 12 allowed/);
  assert.ok(6 <= FRIENDBOT_CAP);
  assert.doesNotMatch(text, /\bS[A-Z2-7]{55}\b/);
});

test('create, fund and balances refuse without --confirm-testnet and touch nothing', () => {
  for (const command of ['create', 'fund', 'balances']) {
    const run = spawnSync(process.execPath, [script, command], { encoding: 'utf8' });
    assert.equal(run.status, 1, command);
    assert.match(run.stderr, /--confirm-testnet/);
  }
});

/** `fund` on a wallets file with `count` roles that need an account, with stand-ins for both clients. No network. */
async function fundWith(count) {
  const dir = mkdtempSync(join(tmpdir(), 'friendbot-cap-'));
  const path = join(dir, 'wallets.testnet.json');
  const roles = Object.fromEntries(Array.from({ length: count }, (_, n) => [`extra${n + 1}`, { fund: true, purpose: 'a throwaway key of this test' }]));
  const asked = { horizon: [], friendbot: [] };
  const client = (kind, status) => ({ get: async (request) => (asked[kind].push(request), { status, body: { hash: 'f'.repeat(64) } }) });
  const wallets = Object.fromEntries(Object.entries(roles).map(([role, { purpose }]) => {
    const keys = Keypair.random();
    return [role, { publicKey: keys.publicKey(), secret: keys.secret(), purpose }];
  }));
  try {
    writeFileSync(path, JSON.stringify({ version: 1, kind: 'novagift-rehearsal-wallets', mode: 'testnet', networkPassphrase: TESTNET_PASSPHRASE, wallets }), { mode: 0o600 });
    const problem = await fund(path, { horizon: client('horizon', 404), friendbot: client('friendbot', 200), log: () => {}, roles }).then(() => null, (error) => error.message);
    return { problem, asked };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('a thirteenth Friendbot account is refused before the first request; the twelfth is still funded', async () => {
  const ofTheRig = Object.values(WALLET_ROLES).filter((role) => role.fund).length;
  const twelve = await fundWith(FRIENDBOT_CAP - ofTheRig);
  assert.equal(twelve.problem, null);
  assert.equal(ofTheRig + twelve.asked.friendbot.length, 12);
  const thirteen = await fundWith(FRIENDBOT_CAP - ofTheRig + 1);
  assert.equal(thirteen.problem, 'that would exceed 12 Friendbot accounts');
  assert.deepEqual(thirteen.asked, { horizon: [], friendbot: [] }, 'nothing was asked of Horizon or Friendbot, for any of them');
});
