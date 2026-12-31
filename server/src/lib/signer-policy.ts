import { z } from 'zod';
import type { Reading } from './identity-ledger.js';
import type { AccountStatus } from './jwt.js';

const byte = z.number().int().min(0).max(255);
const policy = z.object({
  thresholds: z.object({ low_threshold: byte, med_threshold: byte, high_threshold: byte }),
  signers: z.array(z.object({ key: z.string(), weight: byte, type: z.string() })),
});

/** 'own key cannot pay' is never the status of a session: such a wallet gets none (routes/auth.ts). */
export type SignerStatus = AccountStatus | 'own key cannot pay';

/**
 * What a ledger reading says about a wallet. Signing in proves the wallet's own key and nothing more, so a session must
 * never give more than that key has on the ledger: it needs a weight, and one that meets the medium threshold, which is
 * the one for payments. Rule U4 for names is stricter: only a wallet whose own key is its only signer and meets every
 * threshold is 'active'. One in between signs in as 'unsupported signers'.
 * A missing policy is an incomplete ledger answer, never evidence of an ordinary wallet.
 */
export function signerStatus(wallet: string, reading: Reading): SignerStatus {
  if (reading.status !== 'active') return reading.status;
  const parsed = policy.safeParse(reading.account);
  if (!parsed.success) return 'not checked';
  const { signers, thresholds } = parsed.data;
  const weight = signers.find(({ key, type }) => key === wallet && type === 'ed25519_public_key')?.weight ?? 0;
  if (weight === 0 || weight < thresholds.med_threshold) return 'own key cannot pay';
  return signers.length === 1 && Object.values(thresholds).every(limit => weight >= limit) ? 'active' : 'unsupported signers';
}

/** Whether a session has anything to do with names. A status that is missing or not known here has not. */
export const mayUseNames = (status: SignerStatus | undefined): status is 'active' | 'pending activation' =>
  status === 'active' || status === 'pending activation';

/** Why a session may not look up, show or send to a name; undefined when it may. */
export function namesRefused(status: SignerStatus | undefined) {
  if (mayUseNames(status)) return undefined;
  return status === 'unsupported signers' || status === 'own key cannot pay'
    ? { error: 'sole_signer_required', message: 'This wallet cannot use usernames, because its own key is not its only signer or cannot authorize every operation alone.' }
    : { error: 'checked_session_required', message: 'Your wallet was not checked. Sign in again to use a username.' };
}
