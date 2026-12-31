// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

const { mockGetPublicKey, mockSignTx } = vi.hoisted(() => ({
  mockGetPublicKey: vi.fn(),
  mockSignTx: vi.fn().mockResolvedValue({ result: 'kit-signed-xdr' }),
}));

vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: vi.fn().mockImplementation(() => ({
    openModal: vi.fn(() => new Promise<void>(() => {})),
    setWallet: vi.fn(),
    getPublicKey: mockGetPublicKey,
    signTx: mockSignTx,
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

vi.mock('../config/env', () => ({ ENV: { NETWORK: 'testnet' } }));

vi.mock('../lib/session', () => ({
  clearSessionToken: vi.fn(),
  getSessionToken: vi.fn(() => null),
  setSessionToken: vi.fn(),
}));

import { useWalletStore } from './useWalletStore';

// Stellar key operations need Node's Uint8Array; jsdom swaps in its own, so this
// file runs in the node environment with a minimal in-memory localStorage.
function installMemoryLocalStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  });
}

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

describe('useWalletStore with the local dev wallet', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    installMemoryLocalStorage();
    resetStore();
    fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
    mockGetPublicKey.mockClear();
    mockSignTx.mockClear();
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('stays disconnected and creates no dev key when the flag is off', async () => {
    vi.stubEnv('VITE_DEV_WALLET', 'false');
    await useWalletStore.getState().init();
    expect(useWalletStore.getState().walletType).not.toBe('dev-wallet');
    expect(localStorage.getItem('novagift_dev_wallet_secret')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('connects the dev wallet on init without a browser wallet, and keeps the same key', async () => {
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    await useWalletStore.getState().init();
    const first = useWalletStore.getState();
    expect(first.connected).toBe(true);
    expect(first.walletType).toBe('dev-wallet');
    expect(first.publicKey).toMatch(/^G[A-Z2-7]{55}$/);
    expect(mockGetPublicKey).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('friendbot.stellar.org');

    resetStore();
    await useWalletStore.getState().init();
    expect(useWalletStore.getState().publicKey).toBe(first.publicKey);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('connect() returns the dev wallet as connected', async () => {
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    const result = await useWalletStore.getState().connect();
    expect(result).toMatchObject({ connected: true, outcome: 'connected', walletType: 'dev-wallet' });
    expect(useWalletStore.getState().connected).toBe(true);
  });

  it('signs with the dev key instead of the wallet kit', async () => {
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    await useWalletStore.getState().init();
    const publicKey = useWalletStore.getState().publicKey;
    const xdr = new TransactionBuilder(new Account(publicKey, '0'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.manageData({ name: 'sep10-like', value: 'x' }))
      .setTimeout(30)
      .build()
      .toXDR();

    const signed = TransactionBuilder.fromXDR(await useWalletStore.getState().signXdr(xdr, publicKey), Networks.TESTNET);
    expect(mockSignTx).not.toHaveBeenCalled();
    expect(Keypair.fromPublicKey(publicKey).verify(signed.hash(), signed.signatures[0].signature())).toBe(true);
  });

  // Made on the simulation and opened on the Testnet demo, or the other way round, or the simulation was reset.
  describe('whose account does not exist on the ledger in use', () => {
    const missing = { ok: false, status: 404 };
    const asked = (part: string) => fetchMock.mock.calls.filter(([url]) => String(url).includes(part)).length;
    /** A key this browser made at an earlier visit. */
    const madeEarlier = () => {
      const key = Keypair.random();
      localStorage.setItem('novagift_dev_wallet_secret', key.secret());
      localStorage.setItem('novagift_dev_wallet_made_here', key.publicKey());
      return key.publicKey();
    };
    /** Long enough for whatever a call has started without waiting for it. */
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

    beforeEach(() => {
      vi.stubEnv('VITE_DEV_WALLET', 'true');
      fetchMock.mockImplementation(async (url: string) => (url.includes('friendbot') ? { ok: true, status: 200 } : missing));
    });

    it.each(['init', 'restore', 'connect'] as const)('%s() connects at once and asks the faucet meanwhile', async (how) => {
      const account = madeEarlier();
      let answer!: (res: typeof missing) => void;
      fetchMock.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
      await useWalletStore.getState()[how]();
      expect(useWalletStore.getState()).toMatchObject({ connected: true, publicKey: account, walletType: 'dev-wallet' });
      expect(asked('/accounts/' + account), 'the ledger was asked and has not answered').toBe(1);
      expect(asked('friendbot')).toBe(0);
      answer(missing);
      await vi.waitFor(() => expect(asked('friendbot.stellar.org?addr=' + account)).toBe(1));
    });

    it('asks once, however often the page connects the wallet', async () => {
      madeEarlier();
      await useWalletStore.getState().init();
      await vi.waitFor(() => expect(asked('friendbot')).toBe(1));
      await useWalletStore.getState().restore();
      await useWalletStore.getState().connect();
      await settle();
      expect(fetchMock).toHaveBeenCalledTimes(2); // the account, the faucet
    });

    it('a second account that a test planted is not touched', async () => {
      madeEarlier();
      const second = Keypair.random();
      localStorage.setItem('novagift_dev_wallet_secret_2', second.secret());
      localStorage.setItem('novagift_dev_wallet_account', '2');
      await useWalletStore.getState().connect();
      expect(useWalletStore.getState().publicKey).toBe(second.publicKey());
      await settle();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      ['a person\'s own wallet', () => vi.stubEnv('VITE_DEV_WALLET', 'false')],
      ['a production build', () => vi.stubEnv('DEV', false)],
    ])('%s: nothing is looked for and no faucet is asked', async (_, set) => {
      madeEarlier();
      set();
      const own = Keypair.random().publicKey();
      localStorage.setItem('wallet_type', 'albedo');
      localStorage.setItem('wallet_connected', 'true');
      localStorage.setItem('wallet_address', own);
      await useWalletStore.getState().restore();
      expect(useWalletStore.getState()).toMatchObject({ connected: true, publicKey: own, walletType: 'albedo' });
      await settle();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
