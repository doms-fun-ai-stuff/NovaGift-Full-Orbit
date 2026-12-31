import { isDevWalletEnabled } from './devWallet';

// Local dev only: a throwaway testnet wallet replaces the browser wallet.
// import.meta.env.DEV is false in production builds, so this is always false there.
export const devWalletActive = (): boolean => import.meta.env.DEV && isDevWalletEnabled();

// sessionStorage: an explicit Disconnect of the dev wallet lasts for this tab, across reloads,
// until the person connects again (otherwise the dev wallet would reconnect itself on reload).
const DEV_DISCONNECTED = 'novagift:dev-wallet-disconnected';

export const devWalletDisconnected = (): boolean => {
  try {
    return sessionStorage.getItem(DEV_DISCONNECTED) === '1';
  } catch {
    return false;
  }
};

export function rememberDevDisconnect(disconnected: boolean): void {
  try {
    if (disconnected) sessionStorage.setItem(DEV_DISCONNECTED, '1');
    else sessionStorage.removeItem(DEV_DISCONNECTED);
  } catch {
    // Storage blocked: the dev wallet simply reconnects on the next load.
  }
}

/** The local dev wallet is the wallet in use (dev server only, on the local simulation or on Stellar Testnet). */
export const usesDevWallet = (): boolean => devWalletActive();

/** The person signed the dev wallet out in this tab (it stays out until they sign in again). */
export const devWalletSignedOut = (): boolean => devWalletActive() && devWalletDisconnected();
