import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, makeQueryClient, renderHook, waitFor } from '@/test-utils';
import { GUEST_A, HOST, mockApi, requestsOf } from '@/test/apiMocks';
import { fakeSessionToken, makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import { getSessionToken, setSessionToken } from '@/lib/session';
import { useWalletStore } from '@/stores/useWalletStore';
import { useAura, useSkinUnlocked } from './useAura';

const login = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth', () => ({ loginWithWallet: login }));

afterEach(() => {
  cleanup(); // unmount before the wallet store changes underneath
  signOutHost();
  vi.unstubAllGlobals();
  login.mockReset();
});

describe('useAura', () => {
  it('is signed out without a wallet, asks the server nothing and unlocks only free skins', () => {
    const api = mockApi({});
    const { result } = renderHook(() => useAura());
    expect(result.current.status).toBe('signed-out');
    expect(result.current.aura).toBeNull();
    expect(result.current.isUnlocked('vaporwave')).toBe(true);
    expect(result.current.isUnlocked('holoBlue')).toBe(false);
    expect(api).not.toHaveBeenCalled();
  });

  it('is signed out for a connected wallet without a session, without a request', async () => {
    const api = mockApi({});
    useWalletStore.setState({ connected: true, publicKey: HOST });
    const { result } = renderHook(() => useAura());
    await waitFor(() => expect(result.current.status).toBe('signed-out'));
    expect(result.current.wallet).toBe(HOST);
    expect(api).not.toHaveBeenCalled();
  });

  it('treats a session the server rejects as signed out', async () => {
    mockApi({ 'GET /api/aura': { status: 401, body: { error: 'missing_token' } } });
    signInHost();
    const { result } = renderHook(() => useAura());
    await waitFor(() => expect(result.current.status).toBe('signed-out'));
  });

  it('ignores a session that belongs to another wallet', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(3, GUEST_A) } });
    signInHost();
    const { result } = renderHook(() => useAura());
    await waitFor(() => expect(result.current.status).toBe('signed-out'));
    expect(result.current.isUnlocked('cameo')).toBe(false);
  });

  it('loads the points, gifts delivered, every lock and the next unlock from the server', async () => {
    const api = mockApi({ 'GET /api/aura': { body: makeAura(3) } });
    signInHost();
    const { result } = renderHook(() => useAura());
    expect(result.current.status).toBe('loading');
    expect(result.current.isUnlocked('holoBlue')).toBe(false); // nothing gated before the server answers
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.aura).toMatchObject({
      wallet: HOST,
      auraPoints: 30,
      giftsDelivered: 3,
      pointsPerGift: 10,
      nextUnlock: { skinId: 'emerald', minAuraPoints: 50, pointsToGo: 20 },
    });
    expect(result.current.isUnlocked('cameo')).toBe(true);
    expect(result.current.isUnlocked('emerald')).toBe(false);
    expect(result.current.lockOf('emerald')).toEqual({ id: 'emerald', minAuraPoints: 50, unlocked: false });
    expect(requestsOf(api).map((r) => r.key)).toEqual(['GET /api/aura']);
  });

  it('reports a failure in plain language and keeps gated skins locked', async () => {
    mockApi({ 'GET /api/aura': { status: 500, body: { error: 'internal_server_error' } } });
    signInHost();
    const { result } = renderHook(() => useAura());
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error).toBe('Something went wrong. Please try again.');
    expect(result.current.isUnlocked('holoBlue')).toBe(false);
  });

  it('reloads for the new wallet when the wallet changes', async () => {
    const api = mockApi({ 'GET /api/aura': [{ body: makeAura(3) }, { body: makeAura(1, GUEST_A) }] });
    signInHost();
    const { result } = renderHook(() => useAura());
    await waitFor(() => expect(result.current.aura?.auraPoints).toBe(30));
    act(() => {
      setSessionToken(fakeSessionToken(GUEST_A));
      useWalletStore.setState({ publicKey: GUEST_A });
    });
    await waitFor(() => expect(result.current.aura).toMatchObject({ wallet: GUEST_A, auraPoints: 10 }));
    expect(requestsOf(api)).toHaveLength(2);
  });

  it('refreshes on focus and every 30 seconds while the tab is visible, and checks for a sign-in every 2 seconds', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(0) } });
    useWalletStore.setState({ connected: true, publicKey: HOST });
    const queryClient = makeQueryClient();
    const { result } = renderHook(() => useAura(), { queryClient });
    await waitFor(() => expect(result.current.status).toBe('signed-out'));
    const query = queryClient.getQueryCache().find({ queryKey: ['aura', HOST] })!;
    const { refetchInterval, refetchOnWindowFocus, refetchIntervalInBackground } = query.observers[0].options;
    const every = refetchInterval as (q: typeof query) => number;
    expect(refetchOnWindowFocus).toBe(true);
    expect(refetchIntervalInBackground).toBeFalsy();
    expect(every(query)).toBe(2_000); // no session: a local check, no request

    signInHost();
    await act(() => result.current.refresh());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(every(query)).toBe(30_000);
  });

  it('signs in on request and then shows the points', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(1) } });
    useWalletStore.setState({ connected: true, publicKey: HOST });
    login.mockResolvedValue({ token: fakeSessionToken(), publicKey: HOST });
    const { result } = renderHook(() => useAura());
    await act(() => result.current.signIn());
    expect(getSessionToken()).toBe(fakeSessionToken());
    await waitFor(() => expect(result.current.aura?.auraPoints).toBe(10));
  });
});

// Rehearsal E10: the page signs in by itself, nothing calls refresh(), and the header went on saying "Sign in" for up
// to 30 seconds: the quick check stopped as soon as a session existed, before the points were read with it.
describe('useAura: how often it reads, around a sign-in it was not told about (rehearsal E10)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** A connected wallet without a session, on a clock the test moves. */
  async function signedOut(routes: Parameters<typeof mockApi>[0]) {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const api = mockApi(routes);
    useWalletStore.setState({ connected: true, publicKey: HOST });
    const queryClient = makeQueryClient();
    const view = renderHook(() => useAura(), { queryClient });
    await waitFor(() => expect(view.result.current.status).toBe('signed-out'));
    const query = queryClient.getQueryCache().find({ queryKey: ['aura', HOST] })!;
    return {
      result: view.result,
      api,
      /** The rule's answer now: the milliseconds until the next read. */
      every: () => (query.observers[0].options.refetchInterval as (q: typeof query) => number)(query),
      pass: (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms)),
      /** The page signs in by itself, and the header draws again as it does then. */
      pageSignsIn: (token = fakeSessionToken()) => {
        act(() => {
          setSessionToken(token);
        });
        view.rerender();
      },
    };
  }

  it('without a session it checks every 2 seconds and requests nothing; a new session is read at the next check; after that it reads every 30 seconds', async () => {
    const { result, api, every, pass, pageSignsIn } = await signedOut({ 'GET /api/aura': { body: makeAura(1) } });
    await pass(6_000); // three checks
    expect(requestsOf(api)).toEqual([]);

    pageSignsIn();
    await pass(2_000);
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.aura?.auraPoints).toBe(10);
    expect(requestsOf(api).map((r) => r.key)).toEqual(['GET /api/aura']);

    expect(every()).toBe(30_000); // the points are shown: no faster than before
    await pass(25_000);
    expect(requestsOf(api)).toHaveLength(1);
    await pass(6_000);
    expect(requestsOf(api)).toHaveLength(2);
  });

  it.each([
    ['belongs to another wallet', { body: makeAura(3, GUEST_A) }, 30_000],
    ['cannot be read', { status: 500, body: { error: 'internal_server_error' } }, 30_000],
    ['is refused, and so ended', { status: 401, body: { error: 'missing_token' } }, 2_000], // no session again: a local check
  ])('a new session that %s is asked for once, never every 2 seconds', async (_what, answer, then) => {
    const { api, every, pass, pageSignsIn } = await signedOut({ 'GET /api/aura': answer });
    pageSignsIn();
    expect(every()).toBe(2_000); // not read with this session yet
    await pass(2_000);
    await waitFor(() => expect(requestsOf(api)).toHaveLength(1));
    await waitFor(() => expect(every()).toBe(then));
    await pass(10_000);
    expect(requestsOf(api)).toHaveLength(1);
  });

  it('two sessions for the same wallet, one after the other, are each read once at the next 2-second check', async () => {
    const { result, api, every, pass, pageSignsIn } = await signedOut({
      'GET /api/aura': [{ status: 500, body: { error: 'internal_server_error' } }, { body: makeAura(1) }],
    });
    pageSignsIn();
    expect(every()).toBe(2_000);
    await pass(2_000);
    await waitFor(() => expect(requestsOf(api)).toHaveLength(1));
    await waitFor(() => expect(every()).toBe(30_000)); // read once, without points: the modest pace

    pageSignsIn(`${fakeSessionToken()}2`); // the same wallet signs in again: another session, not read yet
    expect(every()).toBe(2_000);
    await pass(2_000);
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.aura?.auraPoints).toBe(10);
    expect(requestsOf(api)).toHaveLength(2);
    expect(every()).toBe(30_000);
    await pass(10_000);
    expect(requestsOf(api)).toHaveLength(2);
  });
});

describe('useSkinUnlocked', () => {
  it('answers for one skin from the server view', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(1) } });
    signInHost();
    const { result } = renderHook(() => [useSkinUnlocked('holoBlue'), useSkinUnlocked('cameo')]);
    expect(result.current).toEqual([false, false]);
    await waitFor(() => expect(result.current).toEqual([true, false]));
  });
});
