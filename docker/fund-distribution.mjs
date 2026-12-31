// Makes sure the shared distribution account exists before the payout worker
// starts: a host can only fund an event once that account is on the ledger.
// Creates it through Friendbot (Testnet's, or the simulated one with the sim
// profile) only when it is missing. Never prints the secret.
import { setTimeout as pause } from 'node:timers/promises';
import { Keypair } from '@stellar/stellar-sdk';
import { friendbotFund, loadAccount } from '../scripts/rig/lib/horizon.mjs';

const WAIT_FOR_HORIZON_MS = 120_000;
const { HORIZON_URL, FRIENDBOT_URL, DISTRIBUTION_SECRET } = process.env;

if (!DISTRIBUTION_SECRET) {
  console.error('[setup] DISTRIBUTION_SECRET is not set: run node docker/init-env.mjs');
  process.exit(1);
}
const account = Keypair.fromSecret(DISTRIBUTION_SECRET).publicKey();

/** Horizon (the simulated one especially) may still be starting: retry lookups for a while. */
async function lookUp() {
  const deadline = Date.now() + WAIT_FOR_HORIZON_MS;
  for (;;) {
    try {
      return await loadAccount(HORIZON_URL, account);
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await pause(2000);
    }
  }
}

if (await lookUp()) {
  console.log(`[setup] distribution account ${account} exists`);
} else {
  await friendbotFund(FRIENDBOT_URL, account, { onRetry: ({ attempt }) => console.log(`[setup] Friendbot attempt ${attempt} failed; retrying`) });
  console.log(`[setup] distribution account ${account} created and funded by Friendbot`);
}
