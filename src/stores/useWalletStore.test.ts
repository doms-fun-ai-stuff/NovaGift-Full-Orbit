import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Hoisted mocks ───────────────────────────────────────────
const { mockGetPublicKey, mockSetWallet, mockFreighterAddress } = vi.hoisted(() => ({
  mockGetPublicKey: vi.fn(),
  mockSetWallet: vi.fn(),
  mockFreighterAddress: vi.fn(),
}));

// Freighter is restored silently through its API; no wallet window opens on load.
vi.mock('@stellar/freighter-api', () => ({
  getAddress: mockFreighterAddress,
  getNetworkDetails: vi.fn(),
  isConnected: vi.fn(),
}));

vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: vi.fn().mockImplementation(() => ({
    openModal: vi.fn(() => new Promise<void>(() => {})),
    setWallet: mockSetWallet,
    getPublicKey: mockGetPublicKey,
    signTx: vi.fn().mockResolvedValue({ result: 'signed-xdr' }),
  })),
  WalletNetwork: { TESTNET: 'TESTNET', PUBLIC: 'PUBLIC' },
  FREIGHTER_ID: 'freighter',
  FreighterModule: vi.fn(),
  AlbedoModule: vi.fn(),
  xBullModule: vi.fn(),
  RabetModule: vi.fn(),
  LobstrModule: vi.fn(),
  HanaModule: vi.fn(),
}));

vi.mock('../config/env', () => ({
  ENV: { NETWORK: 'testnet' },
}));

vi.mock('../lib/session', () => ({
  clearSessionToken: vi.fn(),
  getSessionToken: vi.fn(() => null),
  setSessionToken: vi.fn(),
}));

import { useWalletStore } from './useWalletStore';

// ── Helpers ─────────────────────────────────────────────────

function resetStore() {
  useWalletStore.setState({
    publicKey: '',
    connected: false,
    isInstalled: false,
    connecting: false,
    walletType: undefined,
    _initialized: false,
  });
}

// ── Tests ───────────────────────────────────────────────────

describe('useWalletStore restore on page load', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.clear();
    resetStore();
    mockGetPublicKey.mockReset();
    mockSetWallet.mockReset();
    mockFreighterAddress.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('restores xBull from the last address it reported, without opening xBull', async () => {
    localStorage.setItem('wallet_type', 'xbull');
    localStorage.setItem('wallet_connected', 'true');
    localStorage.setItem('wallet_address', 'GLASTSEEN');

    await useWalletStore.getState().init();

    expect(mockGetPublicKey).not.toHaveBeenCalled();
    expect(useWalletStore.getState()).toMatchObject({ connected: true, publicKey: 'GLASTSEEN', walletType: 'xbull' });
  });

  it('restores Freighter by reading its address silently', async () => {
    localStorage.setItem('wallet_type', 'freighter');
    localStorage.setItem('wallet_connected', 'true');
    mockFreighterAddress.mockResolvedValue({ address: 'GFREIGHTER' });

    await useWalletStore.getState().init();

    expect(mockGetPublicKey).not.toHaveBeenCalled();
    expect(useWalletStore.getState()).toMatchObject({ connected: true, publicKey: 'GFREIGHTER' });
  });

  it('liveAddress() follows an account change made in the wallet app', async () => {
    useWalletStore.setState({ connected: true, publicKey: 'GOLD', walletType: 'freighter', _initialized: true });
    mockFreighterAddress.mockResolvedValue({ address: 'GNEW' });

    await expect(useWalletStore.getState().liveAddress()).resolves.toBe('GNEW');
    expect(useWalletStore.getState().publicKey).toBe('GNEW');
  });

  it('stays disconnected, without opening any wallet, when Freighter does not answer on load', async () => {
    localStorage.setItem('wallet_type', 'freighter');
    localStorage.setItem('wallet_connected', 'true');
    mockFreighterAddress.mockRejectedValue(new Error('Decrypted message is null'));

    await useWalletStore.getState().init();

    expect(useWalletStore.getState().connected).toBe(false);
    expect(mockGetPublicKey).not.toHaveBeenCalled();
  });

  it('does not re-run restore on Studio entry when already connected in store', async () => {
    // Simulate: app shell already connected the wallet
    resetStore();
    useWalletStore.setState({
      connected: true,
      publicKey: 'GALREADY',
      walletType: 'freighter',
      _initialized: true,
    });

    // If loginWithWallet detects connected state, it should not call restore
    // (tested in auth.test.ts, but verify store state is stable)
    const state = useWalletStore.getState();
    expect(state.connected).toBe(true);
    expect(state.publicKey).toBe('GALREADY');

    // init() should be a no-op when _initialized is true
    await useWalletStore.getState().init();
    expect(useWalletStore.getState().connected).toBe(true);
    expect(useWalletStore.getState().publicKey).toBe('GALREADY');
  });
});
