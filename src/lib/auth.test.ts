import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// ── Hoisted mocks ───────────────────────────────────────────
const { mockGetPublicKey, mockSetWallet, mockSignTx, mockFreighterAddress } = vi.hoisted(() => ({
  mockGetPublicKey: vi.fn(),
  mockSetWallet: vi.fn(),
  mockSignTx: vi.fn().mockResolvedValue({ result: 'signed-xdr' }),
  mockFreighterAddress: vi.fn(),
}));

vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: vi.fn().mockImplementation(() => ({
    openModal: vi.fn(() => new Promise<void>(() => {})),
    setWallet: mockSetWallet,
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

// Freighter's own API (network check before signing) answers as if set to Testnet.
vi.mock('@stellar/freighter-api', () => ({
  getNetworkDetails: async () => ({ network: 'TESTNET', networkPassphrase: 'TESTNET' }),
  getAddress: () => mockFreighterAddress(),
  isConnected: async () => ({ isConnected: true }),
}));

vi.mock('../config/env', () => ({
  ENV: {
    API_URL: 'http://localhost:4000',
    NETWORK: 'testnet',
    RPC_URL: 'https://soroban-testnet.stellar.org',
    NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015',
  },
}));

vi.mock('./session', () => ({
  clearSessionToken: vi.fn(),
  getSessionToken: vi.fn(() => null),
  setSessionToken: vi.fn(),
}));

import { loginWithWallet, AuthError } from './auth';
import { useWalletStore } from '../stores/useWalletStore';

// ── Helpers ─────────────────────────────────────────────────

function resetStore(overrides: Partial<ReturnType<typeof useWalletStore.getState>> = {}) {
  useWalletStore.setState({
    publicKey: '',
    connected: false,
    isInstalled: false,
    connecting: false,
    walletType: undefined,
    _initialized: false,
    ...overrides,
  });
}

// ── Tests ───────────────────────────────────────────────────

describe('loginWithWallet', () => {
  beforeEach(() => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    localStorage.clear();
    resetStore();
    mockGetPublicKey.mockReset();
    mockSignTx.mockReset().mockResolvedValue({ result: 'signed-xdr' });
    mockFreighterAddress.mockReset().mockResolvedValue({ address: '' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reuses existing connected wallet — does NOT call restore or connect', async () => {
    // Pre-set store as already connected (walletType needed for signXdr)
    resetStore({ connected: true, publicKey: 'GALREADY', walletType: 'freighter' });

    const restoreSpy = vi.spyOn(useWalletStore.getState(), 'restore');
    const connectSpy = vi.spyOn(useWalletStore.getState(), 'connect');

    // Mock fetch for SEP-10 challenge + verify
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ xdr: 'challenge-xdr' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'jwt-token' })));

    const result = await loginWithWallet();

    expect(restoreSpy).not.toHaveBeenCalled();
    expect(connectSpy).not.toHaveBeenCalled();
    expect(result.publicKey).toBe('GALREADY');
    expect(result.token).toBe('jwt-token');
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    fetchSpy.mockRestore();
  });

  it('deduplicates concurrent login attempts (global single-flight)', async () => {
    resetStore({ connected: true, publicKey: 'GALREADY', walletType: 'freighter' });

    let resolveVerify!: (value: Response) => void;
    const verifyPromise = new Promise<Response>((resolve) => {
      resolveVerify = resolve;
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ xdr: 'challenge-xdr' })))
      .mockImplementationOnce(() => verifyPromise);

    try {
      const p1 = loginWithWallet();
      const p2 = loginWithWallet();

      // Give the async flow one turn; only one caller should advance.
      await Promise.resolve();
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      resolveVerify(new Response(JSON.stringify({ token: 'jwt-token' })));

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1).toEqual(r2);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    } finally {
      // Prevent leaked pending promise if an assertion fails.
      resolveVerify(new Response(JSON.stringify({ token: 'jwt-token' })));
      fetchSpy.mockRestore();
    }
  });

  it('falls back to restore→connect when not connected', async () => {
    resetStore({ connected: false, publicKey: '' });

    // Restore reads Freighter's address silently (no wallet window on load)
    mockFreighterAddress.mockResolvedValue({ address: 'GRESTORED' });
    localStorage.setItem('wallet_type', 'freighter');
    localStorage.setItem('wallet_connected', 'true');

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ xdr: 'challenge-xdr' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'jwt-token' })));

    const result = await loginWithWallet();

    expect(result.publicKey).toBe('GRESTORED');
    expect(result.token).toBe('jwt-token');

    fetchSpy.mockRestore();
  });

  it('throws BACKEND_UNREACHABLE when challenge fetch fails with network error', async () => {
    resetStore({ connected: true, publicKey: 'GCONNECTED', walletType: 'freighter' });

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValue(new TypeError('Failed to fetch'));

    try {
      await loginWithWallet();
      expect.fail('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthError);
      expect((err as AuthError).code).toBe('BACKEND_UNREACHABLE');
      // Shown as it is on several pages, to people who cannot start a server.
      expect((err as AuthError).message).toBe('Studio cannot reach its server right now. Try again in a moment.');
    }

    fetchSpy.mockRestore();
  });

  // Seen twice under load: the browser dropped every request in flight, the challenge's answer with them, and the
  // sign-in behind "Send gift" stood still.
  it('a request for the challenge that got no answer is made once more; the wallet is asked once', async () => {
    resetStore({ connected: true, publicKey: 'GCONNECTED', walletType: 'freighter' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ xdr: 'challenge-2' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'jwt-token' })));
    await expect(loginWithWallet()).resolves.toEqual({ token: 'jwt-token', publicKey: 'GCONNECTED' });
    expect(fetchSpy.mock.calls.map(([url]) => String(url).split('/').at(-1))).toEqual(['challenge', 'challenge', 'verify']);
    expect(mockSignTx).toHaveBeenCalledTimes(1);
  });

  it('it is made once more only: not after a second loss, an HTTP refusal or an abort, and never for the signature or the verify step', async () => {
    const connected = () => resetStore({ connected: true, publicKey: 'GCONNECTED', walletType: 'freighter' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const attempt = async (...answers: Array<Response | Error | DOMException>) => {
      connected();
      fetchSpy.mockReset();
      mockSignTx.mockClear();
      for (const answer of answers) {
        if (answer instanceof Response) fetchSpy.mockResolvedValueOnce(answer);
        else fetchSpy.mockRejectedValueOnce(answer);
      }
      const code = await loginWithWallet().then(() => 'signed in', (error: AuthError) => error.code);
      return [code, fetchSpy.mock.calls.length, mockSignTx.mock.calls.length];
    };
    const lost = () => new TypeError('Failed to fetch');
    const challenge = () => new Response(JSON.stringify({ xdr: 'challenge-xdr' }));
    expect(await attempt(lost(), lost(), challenge())).toEqual(['BACKEND_UNREACHABLE', 2, 0]);
    expect(await attempt(new Response(JSON.stringify({ error: 'busy' }), { status: 503 }), challenge())).toEqual(['CHALLENGE_FAILED', 1, 0]);
    expect(await attempt(new DOMException('The page went away', 'AbortError'), challenge())).toEqual(['CHALLENGE_FAILED', 1, 0]);
    expect(await attempt(challenge(), lost(), challenge())).toEqual(['BACKEND_UNREACHABLE', 2, 1]);
  });

  it('another wallet connected during the pause: the challenge is not asked for again', async () => {
    resetStore({ connected: true, publicKey: 'GCONNECTED', walletType: 'freighter' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
      setTimeout(() => useWalletStore.setState({ publicKey: 'GOTHER' }), 10);
      throw new TypeError('Failed to fetch');
    }).mockResolvedValue(new Response(JSON.stringify({ xdr: 'challenge-2' })));
    await expect(loginWithWallet()).rejects.toMatchObject({ code: 'WALLET_CHANGED' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(mockSignTx).not.toHaveBeenCalled();
  });

  it('throws BACKEND_UNREACHABLE when verify fetch fails with network error', async () => {
    resetStore({ connected: true, publicKey: 'GCONNECTED', walletType: 'freighter' });

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ xdr: 'challenge-xdr' })))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'));

    try {
      await loginWithWallet();
      expect.fail('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthError);
      expect((err as AuthError).code).toBe('BACKEND_UNREACHABLE');
      // Shown as it is on several pages, to people who cannot start a server.
      expect((err as AuthError).message).toBe('Studio cannot reach its server right now. Try again in a moment.');
    }

    fetchSpy.mockRestore();
  });

  it('throws WALLET_DISCONNECTED when wallet is not connected and restore/connect both fail', async () => {
    resetStore({ connected: false, publicKey: '' });

    const origConnect = useWalletStore.getState().connect;
    useWalletStore.setState({
      connect: vi.fn().mockResolvedValue({ connected: false, publicKey: '', outcome: 'cancelled' }),
    });

    try {
      await loginWithWallet();
      expect.fail('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthError);
      expect((err as AuthError).code).toBe('WALLET_DISCONNECTED');
    }

    useWalletStore.setState({ connect: origConnect });
  });

  it('throws CHALLENGE_FAILED when challenge returns non-2xx', async () => {
    resetStore({ connected: true, publicKey: 'GCONNECTED', walletType: 'freighter' });

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ error: 'challenge_failed' }),
        { status: 500, statusText: 'Internal Server Error' },
      ));

    try {
      await loginWithWallet();
      expect.fail('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthError);
      expect((err as AuthError).code).toBe('CHALLENGE_FAILED');
      expect((err as AuthError).message).toContain('500');
    }

    fetchSpy.mockRestore();
  });

  it('throws WALLET_SESSION_STALE when signXdr returns "Decrypted message is null"', async () => {
    resetStore({ connected: true, publicKey: 'GCONNECTED', walletType: 'freighter' });

    // signXdr (called via store.signXdr) is backed by mockSignTx
    mockSignTx.mockRejectedValueOnce(new Error('Decrypted message is null'));

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ xdr: 'challenge-xdr' })));

    try {
      await loginWithWallet();
      expect.fail('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthError);
      expect((err as AuthError).code).toBe('WALLET_SESSION_STALE');
      expect((err as AuthError).message).toContain('reconnect');
    }

    fetchSpy.mockRestore();
  });

  it('throws WALLET_SESSION_STALE when signXdr throws EmptyError', async () => {
    resetStore({ connected: true, publicKey: 'GCONNECTED', walletType: 'freighter' });

    const emptyErr = new Error('EmptyError');
    emptyErr.name = 'EmptyError';
    mockSignTx.mockRejectedValueOnce(emptyErr);

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ xdr: 'challenge-xdr' })));

    try {
      await loginWithWallet();
      expect.fail('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthError);
      expect((err as AuthError).code).toBe('WALLET_SESSION_STALE');
    }

    fetchSpy.mockRestore();
  });

  it('throws VERIFY_FAILED when verify returns non-2xx', async () => {
    resetStore({ connected: true, publicKey: 'GCONNECTED', walletType: 'freighter' });

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ xdr: 'challenge-xdr' })))
      .mockResolvedValueOnce(new Response(
        JSON.stringify({ error: 'verification_failed' }),
        { status: 400, statusText: 'Bad Request' },
      ));

    try {
      await loginWithWallet();
      expect.fail('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthError);
      expect((err as AuthError).code).toBe('VERIFY_FAILED');
      expect((err as AuthError).message).toContain('400');
    }

    fetchSpy.mockRestore();
  });

  it("shows the server's message first", async () => {
    resetStore({ connected: true, publicKey: 'GCONNECTED', walletType: 'freighter' });
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'invalid_account', message: 'That is not a valid Stellar account.' }), { status: 400 }),
    );
    await expect(loginWithWallet()).rejects.toThrow('That is not a valid Stellar account.');
    fetchSpy.mockRestore();
  });

  it('fetches a fresh challenge once when the first one expired or was used, then fails plainly', async () => {
    resetStore({ connected: true, publicKey: 'GCONNECTED', walletType: 'freighter' });
    const expired = () =>
      new Response(JSON.stringify({ error: 'challenge_expired', message: 'The sign-in request expired. Try again.' }), { status: 401 });
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ xdr: 'challenge-1' })))
      .mockResolvedValueOnce(expired())
      .mockResolvedValueOnce(new Response(JSON.stringify({ xdr: 'challenge-2' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ token: 'jwt-token' })));
    await expect(loginWithWallet()).resolves.toEqual({ token: 'jwt-token', publicKey: 'GCONNECTED' });
    expect(fetchSpy).toHaveBeenCalledTimes(4);

    fetchSpy.mockReset();
    fetchSpy
      .mockResolvedValueOnce(new Response(JSON.stringify({ xdr: 'challenge-1' })))
      .mockResolvedValueOnce(expired())
      .mockResolvedValueOnce(new Response(JSON.stringify({ xdr: 'challenge-2' })))
      .mockResolvedValueOnce(expired());
    await expect(loginWithWallet()).rejects.toThrow('The sign-in request expired. Try again.');
    expect(fetchSpy).toHaveBeenCalledTimes(4); // one fresh challenge, not a loop
    fetchSpy.mockRestore();
  });
});
