import { readIdentityAccount } from './identity-ledger.js';
import { signerStatus, type SignerStatus } from './signer-policy.js';

// Only a passing signer policy is reusable. In particular, check again immediately
// after a wallet is activated or its signers are fixed. Reservations always read.
export async function checkSigner(wallet: string, signIn?: { signIn: string }): Promise<SignerStatus> {
  if (signIn) {
    const saved = readIdentityAccount.rememberedSigner(wallet);
    if (saved && signerStatus(wallet, saved) === 'active') return 'active';
  }
  return signerStatus(wallet, await readIdentityAccount.readSigner(wallet, signIn));
}
