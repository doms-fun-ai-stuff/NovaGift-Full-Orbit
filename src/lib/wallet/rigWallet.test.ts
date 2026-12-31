/**
 * The one wallet the USDC funding route may ask: the local rig's dev wallet.
 * There is no real-wallet branch: the wallet store's own signing (Freighter and the others) is never reached.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  store: { connected: true, walletType: 'dev-wallet' as string | null },
  devWalletActive: true,
}));
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => mocks.store } }));
vi.mock('./devWalletSession', () => ({ devWalletActive: () => mocks.devWalletActive }));

import { DEV_WALLET_ID } from './devWallet';
import * as rigWallet from './rigWallet';
import { rigWalletInUse, RigWalletOnlyError } from './rigWallet';

beforeEach(() => {
  mocks.store.connected = true;
  mocks.store.walletType = DEV_WALLET_ID;
  mocks.devWalletActive = true;
});

describe('rigWalletInUse', () => {
  it('is true only while the connected wallet is the rig\'s dev wallet on a dev server with the dev wallet switched on', () => {
    expect(rigWalletInUse()).toBe(true);
    mocks.store.walletType = 'freighter';
    expect(rigWalletInUse()).toBe(false);
    mocks.store.walletType = DEV_WALLET_ID;
    mocks.store.connected = false;
    expect(rigWalletInUse()).toBe(false);
    mocks.store.connected = true;
    mocks.devWalletActive = false; // a production build, or VITE_DEV_WALLET not set
    expect(rigWalletInUse()).toBe(false);
  });
});

// The conversion is signed through the wallet store like every payment (usdcConversion.ts), where the page's own
// answer (mayAsk) is asked first and again right before the prompt. A second way to the dev wallet would go round that.
it('it says whether the rig wallet is in use, and cannot sign: there is no way to the wallet that does not ask mayAsk first', () => {
  expect(Object.keys(rigWallet).sort()).toEqual(['RigWalletOnlyError', 'rigWalletInUse']);
  expect(new RigWalletOnlyError().message).toBe("Paying from USDC works only with the throwaway test wallet in this computer's own browser, so your wallet was not asked.");
});
