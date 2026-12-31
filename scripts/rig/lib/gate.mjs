// The Testnet gate: real Testnet money moves only when the offline and online
// doctor pass. verify.mjs and real.mjs both start with it.
import { checkContext, runOfflineChecks, runOnlineChecks } from './checks.mjs';
import { formatCheck, say } from './output.mjs';

/**
 * Prints every check that is not a plain PASS and throws when any FAILs.
 * requireFreshGuestB also refuses an existing guest B (the automated journey
 * needs its payout to create that account).
 */
export async function testnetGate(offset, { requireFreshGuestB = false } = {}) {
  const ctx = checkContext('testnet', offset);
  const results = [...(await runOfflineChecks(ctx)), ...(await runOnlineChecks(ctx))];
  const blocking = results.filter((r) => r.status === 'FAIL' || (requireFreshGuestB && r.id === 'wallet-guestB' && r.status !== 'PASS'));
  for (const result of results.filter((r) => r.status !== 'PASS' && r.status !== 'SKIP')) console.log(formatCheck(result));
  if (blocking.length) {
    throw new Error('Refused: fix the lines above (npm run doctor -- --mode testnet --online shows every check)');
  }
  say(`Testnet checks passed (${results.length} checks)`);
  return results;
}
