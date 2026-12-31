/**
 * The one USDC issuer Studio funding accepts in this build.
 *
 * It is pinned here, in the build, and never taken from an answer: a conversion transaction is checked against
 * this issuer before any wallet is asked, and the USDC choice is offered only when the server names the same one.
 * - A simulated copy's settings file carries VITE_STUDIO_USDC_ISSUER, the simulator's fixed issuer.
 * - A Testnet build that names none pins Circle's Testnet issuer.
 * - A setting that is present and is not an account id pins nothing (it is never replaced by a default), and so
 *   does any other network. Null means the USDC choice is never offered.
 */
import { Networks, StrKey } from '@stellar/stellar-sdk';
import { NETWORK_PASSPHRASE } from './stellar';

/** Circle's USDC issuer on Stellar Testnet. */
export const CIRCLE_TESTNET_USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

export function pinnedUsdcIssuer(env: { VITE_STUDIO_USDC_ISSUER?: string } = import.meta.env, networkPassphrase: string = NETWORK_PASSPHRASE): string | null {
  const named = env.VITE_STUDIO_USDC_ISSUER;
  if (typeof named === 'string' && named !== '') return StrKey.isValidEd25519PublicKey(named) ? named : null;
  return networkPassphrase === Networks.TESTNET ? CIRCLE_TESTNET_USDC_ISSUER : null;
}

export const STUDIO_USDC_ISSUER: string | null = pinnedUsdcIssuer();
