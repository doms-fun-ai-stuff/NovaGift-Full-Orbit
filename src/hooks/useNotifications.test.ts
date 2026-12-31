import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { loginWithWallet } from '@/lib/auth';
import { clearSessionToken, getSessionToken, onSessionChanged, setSessionToken } from '@/lib/session';
import { DEV_WALLET_ID } from '@/lib/wallet/devWallet';
import { useWalletStore } from '@/stores/useWalletStore';
import { fakeSessionToken } from '@/test/auraFixture';
import { GUEST_A, HOST, mockApi, requestsOf } from '@/test/apiMocks';
import { bellLimitedFor, useNotifications } from './useNotifications';

vi.mock('@/lib/auth', () => ({ loginWithWallet: vi.fn() }));
const login = vi.mocked(loginWithWallet);

const LIST = 'GET /api/notifications';
const item = (id: string, read = false) => ({ id, type: 'thank_you', title: 'Thank-you', message: 'You received a thank-you', timestamp: 1, read });
const summary = { totalUnread: 2, pendingEnvelopes: 1, recentNotifications: [] };
const two = { body: { ok: true, data: { totalUnread: 2, pendingEnvelopes: 0, recentNotifications: [item('n1'), item('n2')] } } };
const none = { body: { ok: true, data: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] } } };
const reads = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key === LIST).length;
const authOf = (api: ReturnType<typeof mockApi>, index: number) =>
  (api.mock.calls.filter(([url]) => String(url).endsWith('/api/notifications'))[index][1]?.headers as Record<string, string>).Authorization;
/** A session token for a wallet, distinguishable from the fixture's (as a second sign-in's would be). */
const tokenFor = (wallet: string, serial: string) => `e30.${btoa(JSON.stringify({ sub: wallet, jti: serial }))}.sig`;
const connect = (publicKey: string, walletType: string | undefined) => useWalletStore.setState({ connected: true, publicKey, walletType });
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

afterEach(() => {
  vi.useRealTimers();
  clearSessionToken();
  localStorage.clear();
  useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
  login.mockReset();
  vi.unstubAllGlobals();
});

describe('useNotifications', () => {
  it('asks nothing without a session, even with a last-seen wallet address', async () => {
    localStorage.setItem('wallet_address', 'GSOMEONEELSE');
    const api = mockApi({});
    const { result } = renderHook(() => useNotifications());
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(requestsOf(api)).toEqual([]);
    expect(result.current.summary.totalUnread).toBe(0);
    expect(result.current.access).toBe('signed-out'); // signed out is said, not "no notifications"
  });

  it("reads the caller's own notifications with the session", async () => {
    setSessionToken(fakeSessionToken());
    const api = mockApi({ [LIST]: { body: { ok: true, data: summary } } });
    const { result } = renderHook(() => useNotifications());
    await waitFor(() => expect(result.current.summary.totalUnread).toBe(2));
    expect(authOf(api, 0)).toMatch(/^Bearer /);
    expect(result.current.access).toBe('signed-in');
  });

  it('treats a 401 as signed out, quietly', async () => {
    setSessionToken(fakeSessionToken());
    mockApi({ [LIST]: { status: 401, body: { error: 'unauthorized' } } });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useNotifications());
    await waitFor(() => expect(result.current.access).toBe('signed-out'));
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.summary.totalUnread).toBe(0);
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
  });
});

// Defects found in the browser, by a probe and by a first-time user.
describe('the bell follows the session', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));

  it('signed out in this tab: the count and the items are gone within a moment, not at the next 30-second poll', async () => {
    setSessionToken(fakeSessionToken());
    const api = mockApi({ [LIST]: two });
    const { result } = renderHook(() => useNotifications(HOST));
    await waitFor(() => expect(result.current.summary.totalUnread).toBe(2));
    clearSessionToken(); // what Disconnect and an expired session both do
    await tick(600);
    expect(result.current.summary).toEqual({ totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] });
    expect(result.current.notifications).toEqual([]);
    expect(result.current.access).toBe('signed-out');
    expect(reads(api)).toBe(1); // and nothing is asked without a session
    await tick(60_000);
    expect(reads(api)).toBe(1);
  });

  it('another wallet in the same tab: the first wallet\'s bell is gone in the very render that shows the new wallet', async () => {
    setSessionToken(fakeSessionToken(HOST));
    mockApi({ [LIST]: two });
    const { result, rerender } = renderHook(({ wallet }) => useNotifications(wallet), { initialProps: { wallet: HOST } });
    await waitFor(() => expect(result.current.summary.totalUnread).toBe(2));
    // The header now shows another wallet; the old session is still in memory for an instant.
    rerender({ wallet: GUEST_A });
    expect(result.current.summary.totalUnread).toBe(0);
    expect(result.current.summary.recentNotifications).toEqual([]);
    expect(result.current.access).toBe('signed-out');
  });

  // Rewritten (review B1, B3): the first wallet's request is cancelled, and the new wallet's read starts as soon as
  // the minimum gap since that request allows (a second), not beside it.
  it('the other wallet signs in: its own bell is read within about a second, and the first wallet\'s late answer is never shown', async () => {
    setSessionToken(fakeSessionToken(HOST));
    let releaseFirst!: () => void;
    const held = new Promise<void>((resolve) => (releaseFirst = resolve));
    const api = mockApi({ [LIST]: two });
    const answer = api.getMockImplementation()!;
    let calls = 0;
    api.mockImplementation(async (input, init) => {
      const mine = (calls += 1);
      if (mine === 1) await held; // the first wallet's answer is slow
      return mine === 1 ? answer(input, init) : new Response(JSON.stringify(none.body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const { result, rerender } = renderHook(({ wallet }) => useNotifications(wallet), { initialProps: { wallet: HOST } });
    await waitFor(() => expect(calls).toBe(1));
    setSessionToken(fakeSessionToken(GUEST_A));
    rerender({ wallet: GUEST_A });
    await tick(1_100);
    expect(calls).toBe(2);
    expect(authOf(api, 1)).toBe(`Bearer ${fakeSessionToken(GUEST_A)}`);
    await act(async () => {
      releaseFirst();
      await held;
    });
    await tick(50);
    expect(result.current.summary.totalUnread).toBe(0); // the first wallet's two never reach the second wallet's bell
    expect(result.current.access).toBe('signed-in');
  });

  it('a page that signs in on load: the bell is read as soon as the sign-in completes, not up to 30 seconds later', async () => {
    const api = mockApi({ [LIST]: two });
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(100);
    expect(reads(api)).toBe(0);
    setSessionToken(fakeSessionToken(HOST)); // the page's own sign-in finishes
    await tick(600);
    await waitFor(() => expect(result.current.summary.totalUnread).toBe(2));
    expect(reads(api)).toBe(1);
  });

  it('a lapsed session with a wallet that signs without a prompt: signs in again before the read', async () => {
    connect(HOST, DEV_WALLET_ID);
    setSessionToken(fakeSessionToken(HOST));
    const api = mockApi({ [LIST]: two });
    const fresh = tokenFor(HOST, 'second');
    login.mockResolvedValue({ token: fresh, publicKey: HOST });
    const { result } = renderHook(() => useNotifications(HOST));
    await waitFor(() => expect(result.current.summary.totalUnread).toBe(2));
    expect(login).not.toHaveBeenCalled(); // a live session needs no sign-in

    clearSessionToken(); // fifteen minutes pass: the session module drops the expired token
    await tick(1_500);
    await waitFor(() => expect(result.current.summary.totalUnread).toBe(2));
    expect(login).toHaveBeenCalledTimes(1);
    expect(getSessionToken()).toBe(fresh);
    expect(authOf(api, reads(api) - 1)).toBe(`Bearer ${fresh}`);
    expect(result.current.access).toBe('signed-in');
  });

  it.each([
    ['an extension wallet (it shows an approval window)', 'freighter'],
    ['a pop-up wallet', 'albedo'],
    ['a wallet of unknown kind', undefined],
  ])('a lapsed session with %s: no wallet prompt is ever opened by the bell, however long the tab stays open', async (_what, walletType) => {
    connect(HOST, walletType);
    setSessionToken(fakeSessionToken(HOST));
    const api = mockApi({ [LIST]: two });
    const { result } = renderHook(() => useNotifications(HOST));
    await waitFor(() => expect(result.current.summary.totalUnread).toBe(2));
    clearSessionToken();
    await tick(10 * 60_000); // twenty polls
    expect(login).not.toHaveBeenCalled();
    expect(result.current.access).toBe('signed-out');
    expect(result.current.summary.totalUnread).toBe(0);
    expect(reads(api)).toBe(1);
  });

  it('a quiet sign-in that fails is not repeated at every tick', async () => {
    connect(HOST, DEV_WALLET_ID);
    mockApi({ [LIST]: two });
    login.mockRejectedValue(new Error('Studio API is not reachable.'));
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(20_000);
    expect(login).toHaveBeenCalledTimes(1);
    expect(result.current.access).toBe('signed-out');
    await tick(45_000);
    expect(login.mock.calls.length).toBeLessThanOrEqual(3); // at most once per poll, never a loop
  });

  it('a quiet sign-in that comes back for another account is not kept', async () => {
    connect(HOST, DEV_WALLET_ID);
    const api = mockApi({ [LIST]: two });
    login.mockResolvedValue({ token: fakeSessionToken(GUEST_A), publicKey: GUEST_A });
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(2_000);
    expect(getSessionToken()).toBeNull();
    expect(result.current.access).toBe('signed-out');
    expect(reads(api)).toBe(0);
  });

  it('a session the server refuses (401) with a quiet wallet: signs in again once and reads', async () => {
    connect(HOST, DEV_WALLET_ID);
    setSessionToken(fakeSessionToken(HOST));
    const fresh = tokenFor(HOST, 'after-401');
    login.mockResolvedValue({ token: fresh, publicKey: HOST });
    const api = mockApi({ [LIST]: [{ status: 401, body: { error: 'unauthorized' } }, two] });
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(1_500);
    await waitFor(() => expect(result.current.summary.totalUnread).toBe(2));
    expect(login).toHaveBeenCalledTimes(1);
    expect(authOf(api, 1)).toBe(`Bearer ${fresh}`);
  });

  it('"Sign in to see notifications" runs the ordinary sign-in and then reads the bell', async () => {
    connect(HOST, 'freighter');
    const api = mockApi({ [LIST]: two });
    login.mockResolvedValue({ token: fakeSessionToken(HOST), publicKey: HOST });
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(100);
    expect(result.current.access).toBe('signed-out');
    expect(login).not.toHaveBeenCalled();
    await act(() => result.current.signIn());
    await waitFor(() => expect(result.current.summary.totalUnread).toBe(2));
    expect(login).toHaveBeenCalledTimes(1);
    expect(reads(api)).toBe(1);
    expect(result.current.access).toBe('signed-in');
  });

  it('signed in but not yet answered is "not ready", so nobody is told there is nothing', async () => {
    setSessionToken(fakeSessionToken());
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const api = mockApi({ [LIST]: none });
    const answer = api.getMockImplementation()!;
    api.mockImplementation(async (input, init) => {
      await held;
      return answer(input, init);
    });
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(50);
    expect([result.current.access, result.current.ready]).toEqual(['signed-in', false]);
    release();
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.summary.recentNotifications).toEqual([]); // now "nothing" is a fact
  });

  it('a read that fails leaves it "not ready" with the error, and the next good answer makes it ready', async () => {
    setSessionToken(fakeSessionToken());
    const api = mockApi({ [LIST]: { status: 503, body: { error: 'down' } } });
    const { result } = renderHook(() => useNotifications(HOST));
    await waitFor(() => expect(result.current.error).toBe('Failed to load notifications'));
    expect(result.current.ready).toBe(false);
    api.mockImplementation(mockApi({ [LIST]: two }).getMockImplementation()!);
    await tick(30_500);
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect([result.current.error, result.current.summary.totalUnread]).toEqual([null, 2]);
  });

  it('another wallet\'s session is "not ready" until its own answer arrives', async () => {
    setSessionToken(fakeSessionToken(HOST));
    mockApi({ [LIST]: two });
    const { result, rerender } = renderHook(({ wallet }) => useNotifications(wallet), { initialProps: { wallet: HOST } });
    await waitFor(() => expect(result.current.ready).toBe(true));
    setSessionToken(fakeSessionToken(GUEST_A));
    rerender({ wallet: GUEST_A });
    expect([result.current.access, result.current.ready, result.current.summary.totalUnread]).toEqual(['signed-in', false, 0]);
    await waitFor(() => expect(result.current.ready).toBe(true));
  });

  it('opening one item takes one off the server\'s count, which covers more than the items listed', async () => {
    setSessionToken(fakeSessionToken(HOST));
    mockApi({
      [LIST]: { body: { ok: true, data: { totalUnread: 7, pendingEnvelopes: 0, recentNotifications: [item('n1'), item('n2', true)] } } },
      'POST /api/notifications/n1/read': { body: { ok: true } },
      'POST /api/notifications/n2/read': { body: { ok: true } },
    });
    const { result } = renderHook(() => useNotifications(HOST));
    await waitFor(() => expect(result.current.summary.totalUnread).toBe(7));
    await act(() => result.current.markAsRead('n1'));
    expect(result.current.summary.totalUnread).toBe(6);
    expect(result.current.summary.recentNotifications.find((n) => n.id === 'n1')?.read).toBe(true);
    await act(() => result.current.markAsRead('n2')); // already read: the count stays
    expect(result.current.summary.totalUnread).toBe(6);
  });
});

// Queued item 3: a thank-you reaches a sender who is online within five seconds of being saved.
// Measured before: median 17.6 s (the bell was read every 30 s, whatever the person did).
describe('how often the bell is read', () => {
  const hide = (hidden: boolean) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  };
  const signedIn = async (routes: Parameters<typeof mockApi>[0] = { [LIST]: two }) => {
    setSessionToken(fakeSessionToken(HOST));
    const api = mockApi(routes);
    const hook = renderHook(() => useNotifications(HOST));
    await tick(50);
    expect(reads(api)).toBe(1);
    return { api, ...hook };
  };

  /** Whether this tab's window has the focus. Only the focused tab reads at the fast pace (review B1). */
  let focused = true;
  let hasFocus: ReturnType<typeof vi.spyOn>;
  const focus = (has: boolean) => {
    focused = has;
    window.dispatchEvent(new Event(has ? 'focus' : 'blur'));
  };
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    focused = true; // these cases are about the tab the person is using, unless they say otherwise
    hasFocus = vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  });
  afterEach(() => {
    delete (document as unknown as { visibilityState?: string }).visibilityState;
    hasFocus.mockRestore();
  });

  it('a visible tab reads often enough for five seconds, and well inside the limit of 100 requests a minute', async () => {
    const { api } = await signedIn();
    await tick(4_100);
    expect(reads(api), 'the next read comes within 4 s').toBe(2);
    await tick(56_000);
    expect(reads(api)).toBe(16);
    await tick(4 * 60_000);
    expect(reads(api), '15 a minute, minute after minute').toBe(76);
  });

  it('a hidden tab keeps the old pace of 30 s, and picks the fast one up again when it is shown', async () => {
    const { api } = await signedIn();
    hide(true);
    await tick(62_000);
    expect(reads(api)).toBe(3);
    hide(false);
    // Rewritten (review B1): shown again, it is back on the fast pace, counted from its last read (2 s ago): the
    // next read is 2 s away, not at once and not 28 s away.
    await tick(50);
    expect(reads(api)).toBe(3);
    await tick(2_100);
    expect(reads(api), 'within 4 s of its last read once it is shown again').toBe(4);
    await tick(4_100);
    expect(reads(api)).toBe(5);
  });

  // Rewritten (review B1): "reads at once" on every focus, visibility, page-show or online signal let a storm of
  // them (windows side by side, a flapping network) add reads on top of the pace. Coming back now makes the next
  // read due by the same rule as any other: at once when the tab's last read is more than 4 s old, otherwise when it is.
  it.each([
    ['the window gets the focus', () => focus(true)],
    ['the page is restored from the back-forward cache', () => { focused = true; window.dispatchEvent(new Event('pageshow')); }],
    ['the tab becomes visible', () => { focused = true; document.dispatchEvent(new Event('visibilitychange')); }],
  ])('a tab that was not in use reads at once when %s, and then every 4 s', async (_what, comeBack) => {
    const { api } = await signedIn();
    focus(false);
    await tick(10_000);
    expect(reads(api), 'without the focus it reads at the slow pace').toBe(1);
    comeBack();
    await tick(50);
    expect(reads(api)).toBe(2);
    await tick(3_500);
    expect(reads(api), 'and the next one a full period after that, not sooner').toBe(2);
    await tick(600);
    expect(reads(api)).toBe(3);
  });

  it.each([
    ['the focus', () => window.dispatchEvent(new Event('focus'))],
    ['the network', () => window.dispatchEvent(new Event('online'))],
    ['the page', () => window.dispatchEvent(new Event('pageshow'))],
    ['visibility', () => document.dispatchEvent(new Event('visibilitychange'))],
  ])('a signal about %s in the tab that is already in use adds no read: the next one comes when it is due', async (_what, happen) => {
    const { api } = await signedIn();
    await tick(2_000);
    happen();
    await tick(1_900);
    expect(reads(api)).toBe(1);
    await tick(200);
    expect(reads(api)).toBe(2);
  });

  it('a storm of signals cannot make the tab read faster than every 4 s', async () => {
    const { api } = await signedIn();
    // Someone flicking between windows for a minute, the browser sending every signal it has each time.
    for (let i = 0; i < 240; i += 1) {
      focus(i % 2 === 0);
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('online'));
      await tick(250);
    }
    expect(reads(api)).toBeLessThanOrEqual(1 + 15);
  });

  // Review B1: the server's limit is shared by every tab behind one address. Only the tab in use reads fast.
  it('a visible tab that does not have the focus reads every 30 s, like a hidden one', async () => {
    const { api } = await signedIn();
    focus(false);
    await tick(60_500);
    expect(reads(api), 'two a minute, not fifteen').toBe(3);
    focus(true);
    await tick(4_100);
    expect(reads(api), 'and the fast pace again once it has the focus').toBe(4);
    await tick(4_000);
    expect(reads(api)).toBe(5);
  });

  it('seven tabs of one browser cost one fast tab and six slow ones: 27 reads a minute, not 105', async () => {
    // One document cannot be seven tabs, so each kind is measured by itself and the sum is made here.
    const fast = await signedIn();
    await tick(60_000);
    const focusedTab = reads(fast.api) - 1;
    fast.unmount();
    focused = false;
    const slow = await signedIn();
    await tick(60_000);
    const otherTab = reads(slow.api) - 1;
    expect([focusedTab, otherTab]).toEqual([15, 2]);
    expect(focusedTab + 6 * otherTab).toBe(27);
    expect(focusedTab + 2 * otherTab).toBe(19); // three tabs
  });

  it('one read at a time: a slow answer is waited for, not piled on', async () => {
    setSessionToken(fakeSessionToken(HOST));
    const api = mockApi({ [LIST]: two });
    const real = api.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    api.mockImplementation(async (input, init) => {
      await held;
      return real(input, init);
    });
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(12_000);
    window.dispatchEvent(new Event('focus'));
    await tick(2_000);
    expect(reads(api)).toBe(1);
    release();
    await tick(50);
    expect(result.current.summary.totalUnread).toBe(2);
    await tick(4_100);
    expect(reads(api)).toBeGreaterThanOrEqual(2); // and the pace resumes
  });

  it('an answer that never comes is given up after 15 s, so the bell does not stop for good', async () => {
    setSessionToken(fakeSessionToken(HOST));
    const api = mockApi({ [LIST]: two });
    const real = api.getMockImplementation()!;
    let calls = 0;
    api.mockImplementation((input, init) => {
      calls += 1;
      if (calls > 1) return real(input, init);
      // The first request hangs until it is aborted.
      return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    });
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(14_000);
    expect(calls).toBe(1);
    await tick(1_500);
    expect(result.current.error).toBe('Failed to load notifications');
    await tick(10_000);
    expect(calls, 'slowed down after a failure: not at the next 4 s').toBe(1);
    await tick(3_000);
    expect(calls, 'not before 30 s after the request that failed began').toBe(1);
    await tick(2_000); // 30 s after it began
    expect(calls).toBe(2);
    expect([result.current.error, result.current.summary.totalUnread]).toEqual([null, 2]);
  });

  // Fourth review, B3: no read starts while a change to the read state is on its way, so a change whose answer
  // never came stopped the bell for good. The write is given up after the same 15 s as a read.
  it.each([
    ['Mark all read', (bell: ReturnType<typeof useNotifications>) => bell.markAllAsRead()],
    ['opening one item', (bell: ReturnType<typeof useNotifications>) => bell.markAsRead('n1')],
  ])('%s whose answer never comes is given up after 15 s, and the bell is read again', async (_what, mark) => {
    setSessionToken(fakeSessionToken(HOST));
    const api = mockApi({ [LIST]: two });
    const real = api.getMockImplementation()!;
    const writes: Array<AbortSignal | null | undefined> = [];
    api.mockImplementation((input, init) => {
      if (init?.method !== 'POST') return real(input, init);
      writes.push(init.signal);
      // Accepted, never answered: like a real request, it ends only when it is aborted.
      return new Promise<Response>((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    });
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(50);
    expect(reads(api)).toBe(1);
    act(() => void mark(result.current));
    await tick(14_000);
    expect(writes).toHaveLength(1);
    expect(reads(api), 'no read while the change is on its way').toBe(1);
    await tick(1_500); // 15 s after the change was sent
    expect(writes[0]?.aborted, 'the request is cancelled, not left open').toBe(true);
    expect(reads(api), 'the bell goes on').toBe(2);
    expect(result.current.summary.totalUnread, "what the server holds is shown again: the change did not arrive").toBe(2);
    await tick(4_100);
    expect(reads(api), 'and keeps its pace').toBe(3);
    expect(writes, 'the change is not sent again by itself').toHaveLength(1);
  });

  // Rewritten (review B1): coming back used to read at once after a failure, so a person flicking between windows
  // kept asking a server that was in trouble. The back-off now holds whatever asks for the read.
  it('after a read that failed it slows to 30 s until one succeeds, also when the person comes back or asks', async () => {
    const { api, result } = await signedIn({ [LIST]: [two, { status: 503, body: { error: 'down' } }, { status: 503, body: { error: 'down' } }, two] });
    await tick(4_100);
    expect(reads(api)).toBe(2);
    expect(result.current.error).toBe('Failed to load notifications');
    expect(result.current.summary.totalUnread, 'what was known stays on screen').toBe(2);
    for (let i = 0; i < 5; i += 1) {
      focus(false);
      focus(true);
      window.dispatchEvent(new Event('online'));
      void result.current.refetch();
      await tick(5_000);
    }
    expect(reads(api), 'not every 4 s, and not at every return, while the server is in trouble').toBe(2);
    await tick(5_100); // 30 s after the read that failed
    expect(reads(api)).toBe(3);
    await tick(30_100);
    expect(reads(api)).toBe(4);
    expect(result.current.error).toBeNull();
    await tick(4_100);
    expect(reads(api), 'fast again after a good answer').toBe(5);
  });

  it('told to slow down (429): stays away for as long as asked, even when the person comes back', async () => {
    const { api, result } = await signedIn({ [LIST]: [two, { status: 429, body: { error: 'Too many requests' }, headers: { 'Retry-After': '45' } }, two] });
    await tick(4_100);
    expect(reads(api)).toBe(2);
    expect(result.current.summary.totalUnread, 'what was known stays on screen').toBe(2);
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
    hide(true);
    hide(false);
    await tick(44_000);
    expect(reads(api)).toBe(2);
    await tick(1_500);
    expect(reads(api)).toBe(3);
    expect(result.current.error).toBeNull();
  });

  it.each([
    ['no Retry-After', {}, 30_000],
    ['a Retry-After shorter than the slow pace', { 'Retry-After': '1' }, 30_000],
    // Rewritten (review B2): ten minutes used to be cut to five. What the server asks is what is waited.
    ['a Retry-After of ten minutes', { 'Retry-After': '600' }, 600_000],
    ['a Retry-After that is not a number or a date', { 'Retry-After': 'soon' }, 30_000],
  ])('a 429 with %s is obeyed for as long as it asks, and for 30 s at least', async (_what, headers, expected) => {
    const { api } = await signedIn({ [LIST]: [two, { status: 429, body: {}, headers }, two] });
    await tick(4_100);
    expect(reads(api)).toBe(2);
    await tick(expected - 1_000);
    window.dispatchEvent(new Event('focus'));
    await tick(50);
    expect(reads(api)).toBe(2);
    await tick(1_500);
    expect(reads(api)).toBe(3);
  });

  it('told to slow down while another wallet signs in: its bell says it could not be loaded, and is read when the time is up', async () => {
    const { api, result, rerender } = await (async () => {
      setSessionToken(fakeSessionToken(HOST));
      const api = mockApi({ [LIST]: [{ status: 429, body: {}, headers: { 'Retry-After': '40' } }, two] });
      const hook = renderHook(({ wallet }) => useNotifications(wallet), { initialProps: { wallet: HOST } });
      await tick(50);
      return { api, ...hook };
    })();
    expect(reads(api)).toBe(1);
    setSessionToken(fakeSessionToken(GUEST_A));
    rerender({ wallet: GUEST_A });
    await tick(5_000);
    expect(reads(api), 'the limit is per address, whoever is signed in').toBe(1);
    expect([result.current.access, result.current.ready, result.current.error]).toEqual(['signed-in', false, 'Failed to load notifications']);
    await tick(36_500);
    expect(reads(api)).toBe(2);
    expect([result.current.ready, result.current.summary.totalUnread]).toEqual([true, 2]);
  });

  it('a device clock that jumps neither stops the bell nor starts a burst', async () => {
    const { api } = await signedIn();
    await tick(4_100);
    expect(reads(api)).toBe(2);
    vi.setSystemTime(Date.now() - 3_600_000); // set back an hour
    await tick(8_500);
    expect(reads(api)).toBeGreaterThanOrEqual(3);
    const before = reads(api);
    vi.setSystemTime(Date.now() + 2 * 3_600_000); // and two hours forward
    await tick(4_100);
    expect(reads(api) - before).toBeLessThanOrEqual(2);
  });

  it('a read that changes nothing does not redraw the header', async () => {
    setSessionToken(fakeSessionToken(HOST));
    mockApi({ [LIST]: two });
    let renders = 0;
    const { result } = renderHook(() => {
      renders += 1;
      return useNotifications(HOST);
    });
    await tick(50);
    const [summary, before] = [result.current.summary, renders];
    await tick(20_000); // five more reads with the same answer
    expect(result.current.summary).toBe(summary);
    expect(result.current.isLoading).toBe(false);
    // React may call the hook once more to find that nothing changed; without the check it is drawn twice per read.
    expect(renders - before).toBeLessThanOrEqual(2);
  });

  it('something marked read is not shown unread again by an answer that was already on its way', async () => {
    setSessionToken(fakeSessionToken(HOST));
    const api = mockApi({ [LIST]: two, 'POST /api/notifications/n1/read': { body: { ok: true } } });
    const real = api.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let listReads = 0;
    api.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/notifications') && (listReads += 1) === 2) await held; // the second read is slow
      return real(input, init);
    });
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(50);
    await tick(4_100);
    expect(listReads).toBe(2); // on its way, holding "n1 is unread"
    await act(() => result.current.markAsRead('n1'));
    expect(result.current.summary.totalUnread).toBe(1);
    await act(async () => {
      release();
      await held;
    });
    await tick(100);
    expect(result.current.summary.totalUnread, 'the older answer is dropped').toBe(1);
    expect(result.current.summary.recentNotifications.find((n) => n.id === 'n1')?.read).toBe(true);
  });

  // Rewritten (review B3): "right after it" is now "as soon as the minimum gap allows": a second after the read
  // before it began. The request is never made beside the one on its way.
  it('a read the person asked for while one is on its way is made after it, a second apart, so their change is seen', async () => {
    setSessionToken(fakeSessionToken(HOST));
    const api = mockApi({ [LIST]: [two, two, none] });
    const real = api.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let listReads = 0;
    api.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/notifications') && (listReads += 1) === 2) await held;
      return real(input, init);
    });
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(50);
    await tick(4_100);
    expect(listReads).toBe(2);
    void result.current.refetch(); // a thank-you was opened: the count has changed on the server
    await tick(100);
    expect(listReads).toBe(2);
    await act(async () => {
      release();
      await held;
    });
    await tick(100);
    expect(listReads).toBe(2);
    await tick(1_000);
    expect(listReads).toBe(3);
    expect(result.current.summary.totalUnread).toBe(0);
  });

  // Queued item 8: a real wallet whose session has lapsed gets the signed-out panel and is never prompted by the bell.
  it.each([
    ['an extension wallet', 'freighter'],
    ['a pop-up wallet', 'albedo'],
    ['a wallet of unknown kind', undefined],
  ])('a lapsed session with %s: coming back, the network returning and the fast pace never open the wallet, and ask the server nothing', async (_what, walletType) => {
    connect(HOST, walletType);
    setSessionToken(fakeSessionToken(HOST));
    const api = mockApi({ [LIST]: two });
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(50);
    clearSessionToken();
    for (let i = 0; i < 20; i += 1) {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      window.dispatchEvent(new Event('pageshow'));
      hide(true);
      hide(false);
      await tick(5_000);
    }
    expect(login).not.toHaveBeenCalled();
    expect(result.current.access).toBe('signed-out');
    expect(result.current.summary.totalUnread).toBe(0);
    expect(reads(api)).toBe(1);
  });

  it('a session the server refuses (401) with a real wallet: signed out, no prompt, and no more reads', async () => {
    connect(HOST, 'freighter');
    const { api, result } = await signedIn({ [LIST]: [two, { status: 401, body: { error: 'unauthorized' } }] });
    await tick(4_100);
    expect(result.current.access).toBe('signed-out');
    window.dispatchEvent(new Event('focus'));
    await tick(60_000);
    expect(login).not.toHaveBeenCalled();
    expect(reads(api)).toBe(2);
  });

  it('a wallet that signs without a prompt signs in again at most once per 30 s, however often the person comes back', async () => {
    connect(HOST, DEV_WALLET_ID);
    mockApi({ [LIST]: two });
    login.mockRejectedValue(new Error('Studio API is not reachable.'));
    renderHook(() => useNotifications(HOST));
    for (let i = 0; i < 25; i += 1) {
      window.dispatchEvent(new Event('focus'));
      await tick(1_100);
    }
    expect(login.mock.calls.length).toBeLessThanOrEqual(2);
  });

  // --- Review round 3 -------------------------------------------------------------------------------------------

  /** A fetch stand-in that behaves like the browser's: a request ends when it is answered or cancelled, and both are counted. */
  function wire(answers: Array<{ status?: number; body?: unknown; headers?: Record<string, string> }>) {
    const log = { started: 0, open: 0, mostOpen: 0, cancelled: 0, auth: [] as string[], posts: 0 };
    const waiting: Array<() => void> = [];
    let hold = false;
    const api = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const isList = String(input).endsWith('/api/notifications');
      if (!isList) {
        log.posts += 1;
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }
      log.started += 1;
      log.open += 1;
      log.mostOpen = Math.max(log.mostOpen, log.open);
      log.auth.push(String((init?.headers as Record<string, string>).Authorization));
      const answer = answers[Math.min(log.started - 1, answers.length - 1)];
      return new Promise<Response>((resolve, reject) => {
        let done = false;
        const end = () => {
          if (done) return;
          done = true;
          log.open -= 1;
          resolve(new Response(JSON.stringify(answer.body ?? two.body), { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json', ...answer.headers } }));
        };
        init?.signal?.addEventListener('abort', () => {
          if (done) return;
          done = true;
          log.open -= 1;
          log.cancelled += 1;
          reject(new DOMException('aborted', 'AbortError'));
        });
        if (hold) waiting.push(end);
        else end();
      });
    });
    vi.stubGlobal('fetch', api);
    return { log, holdAnswers: (on: boolean) => { hold = on; if (!on) waiting.splice(0).forEach((end) => end()); } };
  }

  // Review B3.
  it('reads never overlap: marking read cancels the read on its way, and nothing the person does starts a second one beside it', async () => {
    setSessionToken(fakeSessionToken(HOST));
    const { log, holdAnswers } = wire([{}]);
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(50);
    holdAnswers(true);
    await tick(4_100);
    expect([log.started, log.open]).toEqual([2, 1]); // the second read is on its way
    // Everything that used to start another read while this one was out:
    void result.current.refetch();
    focus(false);
    focus(true);
    window.dispatchEvent(new Event('online'));
    await tick(8_000);
    expect(log.open, 'still the one request').toBe(1);
    await act(() => result.current.markAsRead('n1'));
    expect(log.cancelled, 'the read that held "n1 is unread" was cancelled, not left running').toBe(1);
    void result.current.refetch(); // the thank-you dialog asks for a read when it has opened one
    await tick(20_000);
    holdAnswers(false);
    await tick(10_000);
    expect(log.mostOpen, 'never two reads at once').toBe(1);
    expect(log.posts).toBe(1);
  });

  it('a read asked for by the page (a thank-you was opened) waits the minimum gap like any other', async () => {
    setSessionToken(fakeSessionToken(HOST));
    const { log } = wire([{}]);
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(50);
    expect(log.started).toBe(1);
    for (let i = 0; i < 10; i += 1) void result.current.refetch();
    await tick(900);
    expect(log.started, 'not within a second of the read before').toBe(1);
    await tick(200);
    expect(log.started).toBe(2);
    await tick(900);
    expect(log.started, 'and ten requests for it made one read').toBe(2);
  });

  // Review B2.
  it('a 429 is honoured by a bell that is mounted afresh (the pages are, at every wallet change), and by a reload', async () => {
    setSessionToken(fakeSessionToken(HOST));
    const { log } = wire([{ status: 429, body: {}, headers: { 'Retry-After': '120' } }, {}]);
    const first = renderHook(() => useNotifications(HOST));
    await tick(50);
    expect(log.started).toBe(1);
    first.unmount();
    const second = renderHook(() => useNotifications(HOST)); // a new hook: nothing of the first one's memory
    await tick(60_000);
    expect(log.started, 'the new bell stays away too').toBe(1);
    expect(second.result.current.error).toBe('Failed to load notifications');
    second.unmount();
    await tick(50_000);
    const third = renderHook(() => useNotifications(HOST));
    await tick(9_000);
    expect(log.started).toBe(1);
    await tick(1_500);
    expect(log.started, 'read once the two minutes are over').toBe(2);
    expect(third.result.current.summary.totalUnread).toBe(2);
  });

  it("another tab's 429 keeps this tab away as well: the limit is the browser's address, not the tab's", async () => {
    const { api } = await signedIn();
    // What the tab that received the 429 writes.
    localStorage.setItem('novagift.bell.limited', JSON.stringify({ until: Date.now() + 90_000, asked: 90_000 }));
    await tick(80_000);
    expect(reads(api)).toBe(1);
    await tick(11_000);
    expect(reads(api)).toBe(2);
  });

  it('a device clock set back neither cancels a 429 nor stretches it beyond what was asked', async () => {
    const { api } = await signedIn({ [LIST]: [two, { status: 429, body: {}, headers: { 'Retry-After': '60' } }, two] });
    await tick(4_100);
    expect(reads(api)).toBe(2);
    vi.setSystemTime(Date.now() - 3 * 60 * 60_000); // three hours back
    expect(bellLimitedFor(), 'still waiting, and for no more than the minute that was asked').toBeGreaterThan(0);
    expect(bellLimitedFor()).toBeLessThanOrEqual(60_000);
    await tick(55_000);
    expect(reads(api)).toBe(2);
    await tick(6_000);
    expect(reads(api)).toBe(3);
  });

  // Review B4: two sessions of one wallet are two sessions.
  describe('a newer session of the same wallet', () => {
    const A1 = tokenFor(HOST, 'first');
    const A2 = tokenFor(HOST, 'second');

    it("an answer for the earlier session is not shown, and the newer session gets its own read", async () => {
      setSessionToken(A1);
      const { log, holdAnswers } = wire([{ body: two.body }, { body: none.body }]);
      holdAnswers(true);
      const { result } = renderHook(() => useNotifications(HOST));
      await tick(50);
      expect(log.auth).toEqual([`Bearer ${A1}`]);
      act(() => void setSessionToken(A2)); // signed in again: the same wallet, another session
      await tick(50);
      expect(log.cancelled, "the earlier session's read is cancelled").toBe(1);
      holdAnswers(false);
      await tick(1_100);
      expect(log.auth).toEqual([`Bearer ${A1}`, `Bearer ${A2}`]);
      expect(result.current.summary.totalUnread, "what A2's read said, not A1's").toBe(0);
      expect(result.current.ready).toBe(true);
    });

    it('a 401 for the earlier session does not sign the newer one out, and the bell keeps reading with it', async () => {
      setSessionToken(A1);
      // A fetch that does not notice the cancellation, as an answer already on its way back does not.
      let answerFirst!: (response: Response) => void;
      const auth: string[] = [];
      vi.stubGlobal('fetch', vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
        auth.push(String((init?.headers as Record<string, string>).Authorization));
        if (auth.length === 1) return new Promise<Response>((resolve) => (answerFirst = resolve));
        return Promise.resolve(new Response(JSON.stringify(two.body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      }));
      const { result } = renderHook(() => useNotifications(HOST));
      await tick(50);
      act(() => void setSessionToken(A2));
      await tick(50);
      await act(async () => answerFirst(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })));
      await tick(1_100);
      expect(getSessionToken(), 'A2 is still the session').toBe(A2);
      expect(result.current.access).toBe('signed-in');
      expect(auth[1]).toBe(`Bearer ${A2}`);
      expect(result.current.summary.totalUnread).toBe(2);
      await tick(4_100);
      expect(auth.length, 'and it goes on being read').toBeGreaterThanOrEqual(3);
    });
  });

  // Review T2: the 401 is not kept inside the bell. It ends that session for the whole tab.
  it('a 401 for the session that was sent ends that session for the whole tab, and everything that follows the session hears of it', async () => {
    connect(HOST, 'freighter');
    const token = fakeSessionToken(HOST);
    setSessionToken(token);
    const heard = vi.fn();
    const stop = onSessionChanged(heard);
    mockApi({ [LIST]: [two, { status: 401, body: { error: 'unauthorized' } }] });
    const { result } = renderHook(() => useNotifications(HOST));
    await tick(50);
    expect(getSessionToken()).toBe(token);
    heard.mockClear();
    await tick(4_100);
    expect(getSessionToken(), 'the refused session is gone from the tab, not only from the bell').toBeNull();
    expect(heard).toHaveBeenCalled();
    expect(result.current.access).toBe('signed-out');
    stop();
  });
});
