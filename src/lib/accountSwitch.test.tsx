/**
 * Account isolation, review round 3, findings 1 and 2: the session and the wallet belong together.
 *
 * 1. A sign-in that wallet A started and that finishes after wallet B connected installs nothing, and B's own
 *    sign-in does not wait for it or receive its token.
 * 2. A session is used only by its own wallet, connected in this tab and confirmed by the wallet itself. A sign-out
 *    or a wallet change in another tab ends this tab's session and wallet too. An address restored from storage
 *    without asking the wallet starts no private request until the wallet has signed in.
 *
 * Real modules throughout (auth, session, wallet store, wallet scope); only the wallet kit and fetch are stand-ins.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';

const kit = vi.hoisted(() => ({ signTx: vi.fn(), freighterAddress: vi.fn() }));
vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: vi.fn().mockImplementation(() => ({
    openModal: vi.fn(() => new Promise<void>(() => {})),
    setWallet: vi.fn(),
    getPublicKey: vi.fn(),
    signTx: kit.signTx,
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
vi.mock('@stellar/freighter-api', () => ({
  getNetworkDetails: async () => ({ network: 'TESTNET', networkPassphrase: 'TESTNET' }),
  getAddress: () => kit.freighterAddress(),
  isConnected: async () => ({ isConnected: true }),
}));
vi.mock('../config/env', () => ({
  ENV: { API_URL: 'http://localhost:4000', NETWORK: 'testnet', RPC_URL: 'http://localhost:1', NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015' },
}));

import { useStudioAuthBootstrap } from '@/hooks/useStudioAuthBootstrap';
import { authenticatedFetch } from '@/lib/api/projects';
import { authHeaders, getSessionToken, setSessionToken } from '@/lib/session';
import { onWalletScopeReset, watchWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { GUEST_A as B, HOST as A } from '@/test/apiMocks';
import { fakeSessionToken } from '@/test/auraFixture';

const TOKEN_A = fakeSessionToken(A);
const TOKEN_B = fakeSessionToken(B);
const storedOwner = () => {
  const payload = localStorage.getItem('auth_token')?.split('.')[1];
  return payload ? (JSON.parse(atob(payload)) as { sub: string }).sub : null;
};
/** What another tab's write looks like in this one: storage already changed, then the event. */
function fromAnotherTab(key: string, newValue: string | null) {
  if (newValue === null) localStorage.removeItem(key);
  else localStorage.setItem(key, newValue);
  window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
}
/** The other tab runs this same build: a wallet change there is announced under this key (see lib/walletScope). */
const SIGNAL = 'novagift.walletScope';
const announce = (wallet: string) => fromAnotherTab(SIGNAL, JSON.stringify({ wallet, at: Date.now(), id: Math.random() }));

function connectAs(wallet: string, walletType = 'freighter') {
  useWalletStore.setState({ connected: true, publicKey: wallet, walletType });
}
function disconnected() {
  useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined, _initialized: false });
}

/** SEP-10 answers: each verify is held until the test releases it; the challenge names the account it is for. */
function sep10() {
  const verifies: Array<{ account: string; answer: (token: string) => void }> = [];
  const challenges: string[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? '{}')) as { account?: string; signedXDR?: string };
    if (url.endsWith('/auth/sep10/challenge')) {
      challenges.push(body.account ?? '');
      return new Response(JSON.stringify({ xdr: `challenge-for-${body.account}` }));
    }
    if (url.endsWith('/auth/sep10/verify')) {
      const account = (body.signedXDR ?? '').replace('signed-challenge-for-', '');
      return new Promise<Response>((resolve) => verifies.push({ account, answer: (token) => resolve(new Response(JSON.stringify({ token }))) }));
    }
    throw new Error(`Unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { verifies, challenges };
}

describe('account isolation: the session belongs to the connected wallet (review round 3)', () => {
  beforeEach(() => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.clear();
    sessionStorage.clear();
    disconnected();
    kit.signTx.mockReset().mockImplementation(async ({ xdr }: { xdr: string }) => ({ result: `signed-${xdr}` }));
    kit.freighterAddress.mockReset().mockResolvedValue({ address: '' });
    watchWalletScope();
  });
  afterEach(() => {
    disconnected();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('finding 1: a sign-in for wallet A that finishes after wallet B connected installs nothing, and B signs in by itself', async () => {
    const { verifies, challenges } = sep10();
    // Wallet A opens Studio: its sign-in starts and the server's answer is on its way.
    connectAs(A);
    const first = renderHook(() => useStudioAuthBootstrap());
    await waitFor(() => expect(verifies).toHaveLength(1));
    expect(challenges).toEqual([A]);

    // A disconnects; the pages mount afresh; another person connects wallet B in the same tab.
    act(() => disconnected());
    first.unmount();
    const second = renderHook(() => useStudioAuthBootstrap());
    act(() => connectAs(B));

    // B's sign-in is its own: a challenge for B, not a wait for A's answer.
    await waitFor(() => expect(challenges).toEqual([A, B]));
    await waitFor(() => expect(verifies).toHaveLength(2));

    // A's answer arrives late, in B's tab.
    await act(async () => {
      verifies[0].answer(TOKEN_A);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(storedOwner(), "A's late session is not stored while B is connected").not.toBe(A);
    expect(getSessionToken(), 'no request can carry a session while B has none of its own').toBeNull();
    expect(second.result.current.hasSession).toBe(false);

    await act(async () => {
      verifies[1].answer(TOKEN_B);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await waitFor(() => expect(second.result.current.hasSession).toBe(true));
    expect(storedOwner()).toBe(B);
    expect(getSessionToken()).toBe(TOKEN_B);
    expect(second.result.current.authError).toBeNull();
  });

  it('finding 1: a session is installed only for the wallet that is connected, and used only by it', async () => {
    connectAs(B);
    setSessionToken(TOKEN_A); // what a late sign-in for A would do
    expect(storedOwner(), 'a token for another wallet is not stored').toBeNull();
    expect(getSessionToken()).toBeNull();

    // A session left in storage by another wallet (another tab wrote it) is never attached to this tab's requests.
    localStorage.setItem('auth_token', TOKEN_A);
    window.dispatchEvent(new StorageEvent('storage', { key: 'auth_token', newValue: TOKEN_A, storageArea: localStorage }));
    expect(getSessionToken()).toBeNull();
    expect(authHeaders()).toEqual({});
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(authenticatedFetch('/api/contacts')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(fetchMock, 'the private request is refused here, not sent').not.toHaveBeenCalled();
  });

  it("finding 3: a 401 for wallet A's old request does not remove wallet B's session", async () => {
    let answer!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (answer = resolve))));
    connectAs(A);
    setSessionToken(TOKEN_A);
    const request = authenticatedFetch('/api/contacts').catch((error: { code?: string }) => error.code);

    // B takes over the tab and signs in before A's answer arrives.
    act(() => disconnected());
    act(() => connectAs(B));
    setSessionToken(TOKEN_B);

    answer(new Response('', { status: 401 }));
    expect(await request).toBe('AUTH_REQUIRED');
    expect(storedOwner(), "B's session is still stored").toBe(B);
    expect(getSessionToken()).toBe(TOKEN_B);
  });

  it('finding 3: a 401 for the current session does remove it (the next try signs in again)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 401 })));
    connectAs(A);
    setSessionToken(TOKEN_A);
    await expect(authenticatedFetch('/api/contacts')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(storedOwner()).toBeNull();
    expect(getSessionToken()).toBeNull();
  });

  it('finding 2: a sign-out in another tab signs this tab out and drops what it had loaded', async () => {
    const reset = vi.fn();
    const stop = onWalletScopeReset(reset);
    connectAs(A);
    setSessionToken(TOKEN_A);
    expect(getSessionToken()).toBe(TOKEN_A);
    reset.mockClear();

    // The other tab: Disconnect (its session is removed, and the change is announced).
    act(() => {
      fromAnotherTab('auth_token', null);
      announce('');
    });

    expect(getSessionToken(), "this tab's copy of the session is gone too").toBeNull();
    expect(useWalletStore.getState().connected, 'this tab is signed out as well').toBe(false);
    expect(reset, 'everything loaded for the wallet is dropped').toHaveBeenCalled();
    stop();
  });

  it('finding 2: another wallet connecting in another tab ends this tab for the previous wallet, and its session is not used here', async () => {
    const reset = vi.fn();
    const stop = onWalletScopeReset(reset);
    connectAs(A);
    setSessionToken(TOKEN_A);
    reset.mockClear();

    act(() => {
      announce(B);
      fromAnotherTab('auth_token', TOKEN_B);
    });

    const wallet = useWalletStore.getState();
    expect(wallet.connected && wallet.publicKey === A, 'this tab no longer shows wallet A as connected').toBe(false);
    expect(getSessionToken(), "B's session is not used by a tab that has not connected B").toBeNull();
    expect(reset).toHaveBeenCalled();
    // The other tab's session is its own: this tab did not remove it.
    expect(storedOwner()).toBe(B);
    stop();
  });

  it('finding 2: this tab announces its own wallet changes, and an announcement of the same wallet changes nothing', async () => {
    const reset = vi.fn();
    const stop = onWalletScopeReset(reset);
    connectAs(A);
    expect(JSON.parse(localStorage.getItem(SIGNAL) ?? '{}')).toMatchObject({ wallet: A });
    setSessionToken(TOKEN_A);
    reset.mockClear();

    act(() => announce(A)); // another tab restored the same wallet
    expect(useWalletStore.getState()).toMatchObject({ connected: true, publicKey: A });
    expect(getSessionToken()).toBe(TOKEN_A);
    expect(reset).not.toHaveBeenCalled();

    act(() => disconnected());
    expect(JSON.parse(localStorage.getItem(SIGNAL) ?? '{}')).toMatchObject({ wallet: '' });
    stop();
  });

  it('finding 2: an address restored from storage without asking the wallet starts no private request until the wallet signs in', async () => {
    // xBull cannot be read silently: the tab resumes with the last address it reported.
    localStorage.setItem('wallet_type', 'xbull');
    localStorage.setItem('wallet_connected', 'true');
    localStorage.setItem('wallet_address', A);
    localStorage.setItem('auth_token', TOKEN_A);
    await act(async () => {
      await useWalletStore.getState().init();
    });
    expect(useWalletStore.getState()).toMatchObject({ connected: true, publicKey: A });

    expect(getSessionToken(), 'the stored session waits for the wallet to confirm its account').toBeNull();
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await expect(authenticatedFetch('/api/qr/projects')).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(localStorage.getItem('auth_token'), 'the stored session is not destroyed: other tabs may be using it').toBe(TOKEN_A);

    // The wallet signs the challenge for this account: now the account is confirmed.
    const { verifies } = sep10();
    const { loginWithWallet } = await import('@/lib/auth');
    const login = loginWithWallet();
    await waitFor(() => expect(verifies).toHaveLength(1));
    verifies[0].answer(TOKEN_A);
    const { token } = await login;
    setSessionToken(token);
    expect(getSessionToken()).toBe(TOKEN_A);
  });

  it('finding 2: Freighter is asked silently on restore, so its account is confirmed and the session is used at once', async () => {
    localStorage.setItem('wallet_type', 'freighter');
    localStorage.setItem('wallet_connected', 'true');
    localStorage.setItem('wallet_address', A);
    localStorage.setItem('auth_token', TOKEN_A);
    kit.freighterAddress.mockResolvedValue({ address: A });
    await act(async () => {
      await useWalletStore.getState().init();
    });
    expect(useWalletStore.getState()).toMatchObject({ connected: true, publicKey: A });
    expect(getSessionToken()).toBe(TOKEN_A);
  });

  it('finding 2: while Freighter is being asked on page load, pages wait: no session is used and no Connect prompt is due yet', async () => {
    localStorage.setItem('wallet_type', 'freighter');
    localStorage.setItem('wallet_connected', 'true');
    localStorage.setItem('wallet_address', A);
    localStorage.setItem('auth_token', TOKEN_A);
    let answer!: (value: { address: string }) => void;
    kit.freighterAddress.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const page = renderHook(() => useStudioAuthBootstrap());
    let init!: Promise<void>;
    act(() => {
      init = useWalletStore.getState().init();
    });
    expect(page.result.current).toMatchObject({ bootstrapping: true, hasSession: false });
    expect(getSessionToken()).toBeNull();
    await act(async () => {
      answer({ address: A });
      await init;
    });
    await waitFor(() => expect(page.result.current).toMatchObject({ bootstrapping: false, hasSession: true }));
    expect(getSessionToken()).toBe(TOKEN_A);
  });

  it('finding 2: Freighter on another account than the stored session: the session is dropped, nothing is requested with it', async () => {
    localStorage.setItem('wallet_type', 'freighter');
    localStorage.setItem('wallet_connected', 'true');
    localStorage.setItem('wallet_address', A);
    localStorage.setItem('auth_token', TOKEN_A);
    kit.freighterAddress.mockResolvedValue({ address: B });
    await act(async () => {
      await useWalletStore.getState().init();
    });
    expect(useWalletStore.getState()).toMatchObject({ connected: true, publicKey: B });
    expect(getSessionToken()).toBeNull();
    expect(storedOwner()).toBeNull();
  });
});
