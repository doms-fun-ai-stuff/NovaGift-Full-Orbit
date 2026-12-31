import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Mock types ───────────────────────────────────────────────

interface MockModalOpts {
  onWalletSelected?: (option: { id: string }) => Promise<void>;
  onClosed?: () => void;
}

// ── Hoisted mocks (available before vi.mock factories run) ───

const { mockOpenModal, mockGetPublicKey, mockSetWallet } = vi.hoisted(() => ({
  mockOpenModal: vi.fn(),
  mockGetPublicKey: vi.fn(),
  mockSetWallet: vi.fn(),
}));

let modalCallbacks: MockModalOpts = {};

vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: vi.fn().mockImplementation(() => ({
    openModal: mockOpenModal,
    setWallet: mockSetWallet,
    getPublicKey: mockGetPublicKey,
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

vi.mock('../../config/env', () => ({
  ENV: { NETWORK: 'testnet' },
}));

vi.mock('../session', () => ({
  clearSessionToken: vi.fn(),
  getSessionToken: vi.fn(),
}));

import { connectWallet } from './kit';
import { WALLET_MESSAGES } from './walletProblems';
import { useWalletStore } from '../../stores/useWalletStore';

// ── Helpers ──────────────────────────────────────────────────

function setupDefaultOpenModal() {
  mockOpenModal.mockReset();
  mockOpenModal.mockImplementation((opts: MockModalOpts) => {
    modalCallbacks = opts;
    return new Promise<void>(() => {}); // stays pending until callback settles
  });
}

// ── Kit-level outcome tests ──────────────────────────────────

describe('connectWallet outcomes', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    modalCallbacks = {};
    setupDefaultOpenModal();
    mockGetPublicKey.mockReset();
    mockSetWallet.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('success → connected:true, outcome "connected"', async () => {
    mockGetPublicKey.mockResolvedValue('GABCDEF');

    const promise = connectWallet();
    await modalCallbacks.onWalletSelected!({ id: 'freighter' });

    const result = await promise;
    expect(result.connected).toBe(true);
    expect(result.outcome).toBe('connected');
    expect(result.publicKey).toBe('GABCDEF');
    expect(result.walletType).toBe('freighter');
  });

  it('cancel → connected:false, outcome "cancelled"', async () => {
    const promise = connectWallet();
    modalCallbacks.onClosed!();

    const result = await promise;
    expect(result.connected).toBe(false);
    expect(result.outcome).toBe('cancelled');
  });

  it('timeout → connected:false, outcome "timed_out" after 60 s', async () => {
    const promise = connectWallet();
    vi.advanceTimersByTime(60_000);

    const result = await promise;
    expect(result.connected).toBe(false);
    expect(result.outcome).toBe('timed_out');
  });

  it('modal open failure → outcome "modal_open_failed"', async () => {
    mockOpenModal.mockImplementation(() => Promise.reject(new Error('Popup blocked')));

    const result = await connectWallet();
    expect(result.connected).toBe(false);
    expect(result.outcome).toBe('modal_open_failed');
    expect(result.error).toBe('Popup blocked');
  });

  it('no public key → outcome "no_public_key"', async () => {
    mockGetPublicKey.mockResolvedValue('');

    const promise = connectWallet();
    await modalCallbacks.onWalletSelected!({ id: 'freighter' });

    const result = await promise;
    expect(result.connected).toBe(false);
    expect(result.outcome).toBe('no_public_key');
  });

  it('wallet selection error → outcome "error" with message', async () => {
    mockGetPublicKey.mockRejectedValue(new Error('Extension locked'));

    const promise = connectWallet();
    await modalCallbacks.onWalletSelected!({ id: 'freighter' });

    const result = await promise;
    expect(result.connected).toBe(false);
    expect(result.outcome).toBe('error');
    expect(result.error).toBe('Extension locked');
  });

  const named = (name: string, message: string) => Object.assign(new Error(message), { name });
  const unreadable = () => {
    throw new Error('looked at');
  };

  it.each<[string, unknown]>([
    ['Varial, bare text', 'The user rejected this request.'],
    ['Varial and LOBSTR, an older bare text', 'User declined access'],
    ['xBull, an Error', new Error('Request rejected from the wallet')],
    ["Albedo, its library's whole answer", { __reqid: 'r1', error: { message: 'Action request was rejected by the user.', code: -4 } }],
    ['Rabet, its own word', { error: 'user-rejected' }],
    ['an object with the code on it', { code: -4, message: 'The user rejected this request.' }],
    ['the code without any words', { code: -4 }],
  ])('a "no" in the wallet is told as one: %s', async (_form, failure) => {
    mockGetPublicKey.mockRejectedValue(failure);

    const promise = connectWallet();
    await modalCallbacks.onWalletSelected!({ id: 'freighter' });

    expect(await promise).toEqual({ connected: false, outcome: 'error', publicKey: '', error: WALLET_MESSAGES.rejected });
  });

  it.each<[string, unknown, string]>([
    // Of an Error its message, of anything else "Connection failed": as before.
    ['a missing wallet, an Error', new Error('Freighter is not connected'), 'Freighter is not connected'],
    ["xBull's closed window", named('EmptyError', 'no elements in sequence'), 'no elements in sequence'],
    ['an Error with a refusal only in its name', named('UnhandledRejectionError', 'Unlock your wallet'), 'Unlock your wallet'],
    ['an Error with a refusal only in its cause', new Error('Unlock your wallet', { cause: 'User declined access' }), 'Unlock your wallet'],
    ['a missing wallet, bare text', 'Freighter is not connected', 'Connection failed'],
    ['a locked wallet, bare text', 'The wallet is locked', 'Connection failed'],
    ["Rabet's other words", { error: 'not-connected' }, 'Connection failed'],
    ["Albedo's other codes", { error: { message: 'External error occurred.', code: -2 } }, 'Connection failed'],
    ['words of a refusal under another code', { error: { message: 'Rejected by the network', code: -5 } }, 'Connection failed'],
    ['words of a refusal without a code', { message: 'RPC cancelled by timeout' }, 'Connection failed'],
    ['the code deeper inside', { error: { inner: { code: -4 } } }, 'Connection failed'],
    ['the code as text', { code: '-4' }, 'Connection failed'],
    ['an answer that throws when read', { get code() { return unreadable(); } }, 'Connection failed'],
    ['an answer with an empty error', { error: null }, 'Connection failed'],
    ['null', null, 'Connection failed'],
    ['nothing', undefined, 'Connection failed'],
  ])('anything else is told as before: %s', async (_form, failure, told) => {
    mockGetPublicKey.mockRejectedValue(failure);

    const promise = connectWallet();
    await modalCallbacks.onWalletSelected!({ id: 'freighter' });

    expect(await promise).toEqual({ connected: false, outcome: 'error', publicKey: '', error: told });
  });
});

// ── Store-level connecting guard ─────────────────────────────

describe('useWalletStore.connect guard', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.clear();

    useWalletStore.setState({
      publicKey: '',
      connected: false,
      isInstalled: false,
      connecting: false,
      walletType: undefined,
      _initialized: false,
    });

    modalCallbacks = {};
    setupDefaultOpenModal();
    mockGetPublicKey.mockReset();
    mockSetWallet.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('ignores repeated connect while already connecting', async () => {
    const first = useWalletStore.getState().connect();
    expect(useWalletStore.getState().connecting).toBe(true);

    // Second call returns immediately — kit is NOT called again
    const second = await useWalletStore.getState().connect();
    expect(second.connected).toBe(false);
    expect(mockOpenModal).toHaveBeenCalledTimes(1);

    // Clean up: resolve the first connect
    modalCallbacks.onClosed!();
    await first;
    expect(useWalletStore.getState().connecting).toBe(false);
  });

  it('resets connecting state after cancel', async () => {
    const promise = useWalletStore.getState().connect();
    expect(useWalletStore.getState().connecting).toBe(true);

    modalCallbacks.onClosed!();
    const result = await promise;

    expect(result.outcome).toBe('cancelled');
    expect(useWalletStore.getState().connecting).toBe(false);
  });

  it('resets connecting state after timeout', async () => {
    const promise = useWalletStore.getState().connect();
    expect(useWalletStore.getState().connecting).toBe(true);

    vi.advanceTimersByTime(60_000);
    const result = await promise;

    expect(result.outcome).toBe('timed_out');
    expect(useWalletStore.getState().connecting).toBe(false);
  });

  it('resets connecting state after wallet selection error', async () => {
    mockGetPublicKey.mockRejectedValue(new Error('Extension locked'));

    const promise = useWalletStore.getState().connect();
    expect(useWalletStore.getState().connecting).toBe(true);

    await modalCallbacks.onWalletSelected!({ id: 'freighter' });
    const result = await promise;

    expect(result.outcome).toBe('error');
    expect(useWalletStore.getState().connecting).toBe(false);
  });
});
