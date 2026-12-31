import { useSyncExternalStore } from 'react';
import { NETWORK_PASSPHRASE } from '@/config/stellar';
import { identityClaims } from './identitySignIn';
import { getSessionToken, onSessionChanged, sessionGeneration } from './session';
import { sessionWallet } from './sessionWallet';
import { onWalletScopeReset, walletScopeNow } from './walletScope';

export function identitySession() {
  const value = getSessionToken();
  const claims = value && identityClaims(value);
  return claims && claims.wallet === sessionWallet() && claims.network === NETWORK_PASSPHRASE
    ? { ...claims, network: NETWORK_PASSPHRASE } : null;
}

/** Whether a session with this status has anything to do with usernames. A status not known here has not.
 * The server decides by the same rule (server/src/lib/signer-policy.ts). */
export const mayUseNames = (status: unknown) => status === 'active' || status === 'pending activation';

// sessionGeneration tracks losses. A replacement for the same wallet can also
// change the network, activation status or availability of the names service.
let revision = 0;
onSessionChanged(() => { revision += 1; });

export const identityGeneration = () => `${walletScopeNow()}:${sessionGeneration()}:${revision}`;

function watchIdentity(notify: () => void) {
  const stopWallet = onWalletScopeReset(notify);
  const stopSession = onSessionChanged(notify);
  return () => {
    stopWallet();
    stopSession();
  };
}

export function useIdentityGeneration() {
  return useSyncExternalStore(watchIdentity, identityGeneration);
}

// Old wallet-only sessions still go through the existing contacts 401 path.
// Never send a session explicitly naming a different network.
export function differentNetwork() {
  const value = getSessionToken();
  const network = value ? identityClaims(value)?.network : undefined;
  return network !== undefined && network !== NETWORK_PASSPHRASE;
}
