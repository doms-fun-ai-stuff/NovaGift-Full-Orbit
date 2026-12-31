import { describe, it, expect, vi, beforeEach } from 'vitest';

// The local dev wallet (sim mode) without real keys or browser wallets.
vi.mock('../lib/wallet/devWallet', () => ({
  DEV_WALLET_ID: 'novagift-dev',
  isDevWalletEnabled: () => true,
  getDevKeypair: () => ({ publicKey: () => 'GDEVWALLET' }),
  fundIfMissing: vi.fn(async () => {}),
  signWithDevWallet: vi.fn(),
}));
vi.mock('../lib/wallet/kit', () => ({
  connectWallet: vi.fn(),
  restoreConnection: vi.fn(),
  detectWallet: vi.fn(() => false),
  signXdr: vi.fn(),
  readAddressSilently: vi.fn(),
}));
vi.mock('../lib/session', () => ({ clearSessionToken: vi.fn() }));

import { useWalletStore } from './useWalletStore';

const reset = () =>
  useWalletStore.setState({ publicKey: '', connected: false, isInstalled: false, connecting: false, walletType: undefined, _initialized: false });

describe('the dev wallet and an explicit Disconnect (bug bash m8)', () => {
  beforeEach(() => {
    sessionStorage.clear();
    reset();
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  it('connects itself on load until the person disconnects; then a reload keeps it disconnected', async () => {
    await useWalletStore.getState().init();
    expect(useWalletStore.getState()).toMatchObject({ connected: true, publicKey: 'GDEVWALLET' });

    await useWalletStore.getState().disconnect();
    expect(useWalletStore.getState().connected).toBe(false);

    reset(); // a page reload in the same tab
    await useWalletStore.getState().init();
    expect(useWalletStore.getState().connected).toBe(false);
    expect((await useWalletStore.getState().restore()).connected).toBe(false);
  });

  it('connects again when the person asks to', async () => {
    await useWalletStore.getState().disconnect();
    const result = await useWalletStore.getState().connect();
    expect(result.connected).toBe(true);

    reset();
    await useWalletStore.getState().init();
    expect(useWalletStore.getState().connected).toBe(true);
  });
});
