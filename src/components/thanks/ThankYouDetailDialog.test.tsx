import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@/test-utils';
import { formatDateTime } from '@/lib/formatTime';
import { clearSessionToken, getSessionToken, setSessionToken } from '@/lib/session';
import { useWalletStore } from '@/stores/useWalletStore';
import { GUEST_A, HOST, mockApi, requestsOf } from '@/test/apiMocks';
import { fakeSessionToken, makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import { UnifiedHeaderPill } from '@/components/ui/UnifiedHeaderPill';
import { ThankYouDetailDialog } from './ThankYouDetailDialog';

vi.mock('@/hooks/usePrices', () => ({
  usePrices: () => ({ isLoading: false, isError: false, prices: [], network: null, note: null, priceOf: () => undefined }),
}));
vi.mock('@/hooks/useBalances', () => ({ useBalances: () => ({ xlm: '45', balances: [], loading: false }) }));

const AT = '2026-12-22T15:00:00.000Z';
const NOTE = 'You made my day 💙 (private words)';
const OPEN = 'POST /api/thanks/notifications/n_ty_1/open';
const SIGN_IN = 'Sign in with the wallet that sent this gift to read it.';
const gift = {
  projectId: 'proj_front_1',
  amount: '3',
  assetCode: 'XLM',
  presentation: { version: 1, assetVersion: 2, skin: 'emerald', wrap: 'present', reveal: 'unfold', celebration: 'confetti' },
};
const detail = { text: NOTE, recipientLabel: 'Bob', createdAt: AT, read: true, gift };
/** The summary the bell gets: generic, with nothing of the note, the names, the amount or the gift. */
const item = (read: boolean) => ({ id: 'n_ty_1', type: 'thank_you', title: 'Thank-you', message: 'You received a thank-you', timestamp: Date.parse(AT), read });
const bell = (read: boolean) => ({ body: { ok: true, data: { totalUnread: read ? 0 : 1, pendingEnvelopes: 0, recentNotifications: [item(read)] } } });

const openCalls = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key === OPEN);
const nothingPrivateShown = () => {
  expect(screen.queryByText(NOTE)).toBeNull();
  expect(screen.queryByText(/Bob/)).toBeNull();
  expect(screen.queryByTestId('thank-you-card')).toBeNull();
  expect(screen.queryByTestId('thank-you-view-gift')).toBeNull();
};
const nothingStored = () => expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })).not.toContain('private words');

/** Holds back the answer to the open call until `release` is called. */
function holdOpen(api: ReturnType<typeof mockApi>) {
  const answer = api.getMockImplementation()!;
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  api.mockImplementation(async (input, init) => {
    if (String(input).includes('/api/thanks/notifications/')) await gate;
    return answer(input, init);
  });
  return () => release();
}

function signInAs(walletKey: string) {
  setSessionToken(fakeSessionToken(walletKey));
}

afterEach(() => {
  cleanup();
  signOutHost();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('a thank-you in the bell', () => {
  const host = { connected: true, publicKey: HOST };
  const pill = () => render(<UnifiedHeaderPill wallet={host} onConnect={vi.fn()} onDisconnect={vi.fn()} />);

  it('shows only the generic line, opens the private detail with the wallet session, and is read afterwards', async () => {
    signInHost();
    const api = mockApi({ 'GET /api/notifications': [bell(false), bell(true)], [OPEN]: { body: detail }, 'GET /api/aura': { body: makeAura(0) } });
    pill();
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    const line = screen.getByText('You received a thank-you');
    expect(line).toBeVisible();
    expect(screen.getByText('Thank-you')).toBeVisible();
    nothingPrivateShown(); // the summary holds nothing private, so neither does the bell
    expect(openCalls(api)).toEqual([]);

    fireEvent.click(line);
    const dialog = await screen.findByTestId('thank-you-detail');
    expect(await within(dialog).findByRole('heading', { name: 'Bob sent you a thank-you' })).toBeVisible();
    expect(within(dialog).getByTestId('thank-you-text').textContent).toBe(NOTE);
    expect(dialog.querySelector('time')).toHaveAttribute('datetime', AT);
    expect(dialog.querySelector('time')).toHaveTextContent(formatDateTime(AT));
    expect(within(dialog).getByTestId('thanks-art')).toHaveAttribute('data-skin', 'emerald');
    expect(within(dialog).getByTestId('thank-you-gift')).toHaveTextContent('For your gift of 3 XLM');
    // The sender's own page for a front-door gift is its Studio project.
    expect(within(dialog).getByRole('link', { name: 'View gift' })).toHaveAttribute('href', '/studio/projects/proj_front_1');
    expect(within(dialog).getByRole('link', { name: 'Back to Activity' })).toHaveAttribute('href', '/activity');

    // One open call with the session and an empty object; the server marks it read, so no mark-read call.
    expect(openCalls(api)).toEqual([{ key: OPEN, body: {} }]);
    const [, init] = api.mock.calls.find(([input]) => String(input).includes('/api/thanks/'))!;
    expect((init?.headers as Record<string, string>).Authorization).toMatch(/^Bearer /);
    expect(requestsOf(api).some((r) => r.key.endsWith('/read') || r.key.endsWith('/mark-all-read'))).toBe(false);
    // The bell was refreshed and now has the server's answer: read.
    expect(await screen.findByRole('button', { name: 'Notifications, 0 unread', hidden: true })).toBeInTheDocument();
    nothingStored();
  });

  // Review T2: the note is open, and the bell's next read is refused for the very session the note was opened with.
  it('a 401 on the bell\'s read closes an open note at once: the dialog follows the session, it does not read the stored token by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    try {
      signInHost();
      useWalletStore.setState({ walletType: 'freighter' }); // a real wallet: nothing signs in again by itself
      const refusedBell = { status: 401, body: { error: 'unauthorized' } };
      mockApi({ 'GET /api/notifications': [bell(false), bell(true), refusedBell], [OPEN]: { body: detail }, 'GET /api/aura': { body: makeAura(0) } });
      pill();
      fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
      fireEvent.click(screen.getByText('You received a thank-you'));
      expect(await screen.findByTestId('thank-you-text')).toHaveTextContent(NOTE);
      await act(() => vi.advanceTimersByTimeAsync(9_000)); // the bell reads again, and is refused
      nothingPrivateShown();
      expect(screen.getByTestId('thank-you-denied')).toHaveTextContent(SIGN_IN);
      expect(getSessionToken()).toBeNull();
      nothingStored();
    } finally {
      focus.mockRestore();
      vi.useRealTimers();
    }
  });

  it('reopens an item that is already read', async () => {
    signInHost();
    const api = mockApi({ 'GET /api/notifications': bell(true), [OPEN]: { body: detail }, 'GET /api/aura': { body: makeAura(0) } });
    pill();
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 0 unread' }));
    fireEvent.click(await screen.findByText('You received a thank-you'));
    expect(await screen.findByTestId('thank-you-text')).toHaveTextContent(NOTE);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByTestId('thank-you-detail')).toBeNull());
    nothingPrivateShown(); // closing forgets it

    // The bell's list is still open behind the closed dialog: the same read item opens again.
    fireEvent.click(screen.getByText('You received a thank-you'));
    expect(await screen.findByTestId('thank-you-text')).toHaveTextContent(NOTE);
    expect(openCalls(api)).toHaveLength(2);
  });

  it('still marks other notifications read the old way', async () => {
    signInHost();
    const other = { id: 'n_other', type: 'system', title: 'Welcome', message: 'Hello', timestamp: Date.parse(AT), read: false };
    const api = mockApi({
      'GET /api/notifications': { body: { ok: true, data: { totalUnread: 1, pendingEnvelopes: 0, recentNotifications: [other] } } },
      'POST /api/notifications/n_other/read': { body: { ok: true } },
      'GET /api/aura': { body: makeAura(0) },
    });
    pill();
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    fireEvent.click(screen.getByText('Hello'));
    await waitFor(() => expect(requestsOf(api).some((r) => r.key === 'POST /api/notifications/n_other/read')).toBe(true));
    expect(screen.queryByTestId('thank-you-detail')).toBeNull();
  });
});

describe('the private detail', () => {
  const onClose = vi.fn();
  const view = (wallet: string | null, onOpened?: () => void, id: string | null = 'n_ty_1') => (
    <ThankYouDetailDialog notificationId={id} wallet={wallet} onClose={onClose} onOpened={onOpened} />
  );

  it.each([
    ['missing (a server without the addendum)', undefined],
    ['null', null],
  ])('shows the note without thumbnail or link when gift is %s', async (_what, value) => {
    signInAs(HOST);
    mockApi({ [OPEN]: { body: { ...detail, gift: value } } });
    render(view(HOST));
    expect(await screen.findByRole('heading', { name: 'Bob sent you a thank-you' })).toBeVisible();
    expect(screen.getByTestId('thank-you-text')).toHaveTextContent(NOTE);
    expect(screen.getByTestId('thank-you-detail').querySelector('time')).toHaveAttribute('datetime', AT);
    expect(screen.queryByTestId('thanks-art')).toBeNull();
    expect(screen.queryByRole('link', { name: 'View gift' })).toBeNull();
    expect(screen.queryByTestId('thank-you-gift')).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to Activity' })).toHaveAttribute('href', '/activity');
  });

  it('renders every string as text, never as HTML', async () => {
    signInAs(HOST);
    const text = '<img src=x onerror="alert(1)"><script>alert(2)</script>';
    const recipientLabel = '<b>Bob</b> <a href="https://example.test">x</a>';
    mockApi({ [OPEN]: { body: { ...detail, text, recipientLabel, gift: null } } });
    render(view(HOST));
    const body = await screen.findByTestId('thank-you-text');
    expect(body.textContent).toBe(text);
    expect(screen.getByRole('heading').textContent).toBe(`${recipientLabel} sent you a thank-you`);
    const dialog = screen.getByTestId('thank-you-detail');
    expect(dialog.querySelector('img, script, b')).toBeNull();
    expect(within(dialog).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/activity']);
  });

  // Found in the browser: a right-to-left note was laid out left-to-right.
  it('lets the note set its own direction, so a right-to-left note reads right-to-left', async () => {
    signInAs(HOST);
    mockApi({ [OPEN]: { body: { ...detail, text: 'شكراً جزيلاً!', gift: null } } });
    render(view(HOST));
    expect(await screen.findByTestId('thank-you-text')).toHaveAttribute('dir', 'auto');
  });

  it('keeps the detail out of browser storage and the shared query cache', async () => {
    signInAs(HOST);
    mockApi({ [OPEN]: { body: detail } });
    const queryClient = new QueryClient();
    render(view(HOST), { queryClient });
    await screen.findByTestId('thank-you-text');
    nothingStored();
    expect(JSON.stringify(queryClient.getQueryCache().getAll().map((q) => [q.queryKey, q.state.data]))).not.toContain('private words');
    expect(JSON.stringify(queryClient.getMutationCache().getAll().map((m) => m.state.data))).not.toContain('private words');
  });

  it.each([
    [401, 'invalid_token'],
    [403, 'forbidden'],
    [404, 'not_found'],
  ])('shows nothing private and asks to sign in with the sending wallet on %i', async (status, error) => {
    signInAs(HOST);
    const opened = vi.fn();
    mockApi({ [OPEN]: { status, body: { error } } });
    render(view(HOST, opened));
    expect(await screen.findByTestId('thank-you-denied')).toHaveTextContent(SIGN_IN);
    nothingPrivateShown();
    expect(opened).not.toHaveBeenCalled();
    expect(screen.getByRole('link', { name: 'Back to Activity' })).toBeVisible();
  });

  it('asks nothing without a session and says how to read it', async () => {
    const api = mockApi({ [OPEN]: { body: detail } });
    render(view(HOST));
    expect(await screen.findByTestId('thank-you-denied')).toHaveTextContent(SIGN_IN);
    expect(openCalls(api)).toEqual([]);
    nothingPrivateShown();
  });

  it('says it could not be opened on a passing failure, without calling it a sign-in problem', async () => {
    signInAs(HOST);
    const opened = vi.fn();
    mockApi({ [OPEN]: { status: 500, body: { error: 'thanks_unavailable' } } });
    render(view(HOST, opened));
    expect(await screen.findByTestId('thank-you-error')).toHaveTextContent('could not be opened right now');
    expect(screen.queryByTestId('thank-you-denied')).toBeNull();
    nothingPrivateShown();
    expect(opened).not.toHaveBeenCalled();
  });

  it('clears the detail the moment the wallet changes, and asks for nothing more', async () => {
    signInAs(HOST);
    const api = mockApi({ [OPEN]: { body: detail } });
    const { rerender } = render(view(HOST));
    await screen.findByTestId('thank-you-text');

    signInAs(GUEST_A);
    rerender(view(GUEST_A));
    // Already gone in the same render, before any effect or request.
    nothingPrivateShown();
    expect(screen.getByTestId('thank-you-denied')).toHaveTextContent(SIGN_IN);
    expect(openCalls(api)).toHaveLength(1);

    // Switching back does not bring it back from memory either.
    signInAs(HOST);
    rerender(view(HOST));
    nothingPrivateShown();
  });

  it('clears the detail when the wallet disconnects', async () => {
    signInAs(HOST);
    mockApi({ [OPEN]: { body: detail } });
    const { rerender } = render(view(HOST));
    await screen.findByTestId('thank-you-text');
    clearSessionToken();
    rerender(view(null));
    nothingPrivateShown();
    expect(screen.getByTestId('thank-you-denied')).toBeVisible();
  });

  // Rewritten (review T2, and the test-coverage table): this used to render the dialog again by hand right after
  // removing the session, which is the notice the component did not get by itself. Nothing is rendered by hand now.
  it('clears the detail when only the session changes, without anyone rendering it again', async () => {
    signInAs(HOST);
    mockApi({ [OPEN]: { body: detail } });
    render(view(HOST));
    await screen.findByTestId('thank-you-text');
    act(() => clearSessionToken());
    nothingPrivateShown();
    expect(screen.getByTestId('thank-you-denied')).toBeVisible();
  });

  it('a session that ends and comes back for the same wallet does not bring the note back from memory', async () => {
    signInAs(HOST);
    const api = mockApi({ [OPEN]: { body: detail } });
    render(view(HOST));
    await screen.findByTestId('thank-you-text');
    act(() => {
      clearSessionToken();
      signInAs(HOST); // before React has drawn anything in between
    });
    nothingPrivateShown();
    expect(screen.getByTestId('thank-you-denied')).toBeVisible();
    expect(openCalls(api)).toHaveLength(1);
  });

  it('clears the detail when another tab changes the session', async () => {
    signInAs(HOST);
    mockApi({ [OPEN]: { body: detail } });
    render(view(HOST));
    await screen.findByTestId('thank-you-text');
    act(() => {
      // What another tab's sign-out does: the stored session is gone, then this tab is told.
      localStorage.removeItem('auth_token');
      window.dispatchEvent(new StorageEvent('storage', { key: 'auth_token', newValue: null }));
    });
    nothingPrivateShown();
    expect(screen.getByTestId('thank-you-denied')).toBeVisible();
  });

  // Found in the browser: the session is cached in this tab's memory, so
  // after a sign-out in another tab this tab could open the note again. The dialog now checks the stored session.
  describe('after another tab signed out or switched wallet, while this tab still holds its session in memory', () => {
    const reopen = (rerender: (ui: React.ReactElement) => void) => {
      rerender(<ThankYouDetailDialog notificationId={null} wallet={HOST} onClose={vi.fn()} />);
      rerender(view(HOST));
    };
    const otherTab = (stored: string | null) =>
      act(() => {
        // Another tab writes straight to storage; this tab's session module is not told.
        if (stored === null) localStorage.removeItem('auth_token');
        else localStorage.setItem('auth_token', stored);
        window.dispatchEvent(new StorageEvent('storage', { key: 'auth_token', newValue: stored }));
      });

    it('does not open the note again after a sign-out there, and asks the server nothing', async () => {
      signInAs(HOST);
      const api = mockApi({ [OPEN]: { body: detail } });
      const { rerender } = render(view(HOST));
      await screen.findByTestId('thank-you-text');
      otherTab(null);
      nothingPrivateShown();
      reopen(rerender);
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
      expect(screen.getByTestId('thank-you-denied')).toHaveTextContent(SIGN_IN);
      nothingPrivateShown();
      expect(openCalls(api)).toHaveLength(1);
    });

    it('does not open it after another wallet signed in there', async () => {
      signInAs(HOST);
      const api = mockApi({ [OPEN]: { body: detail } });
      const { rerender } = render(view(HOST));
      await screen.findByTestId('thank-you-text');
      otherTab(fakeSessionToken(GUEST_A));
      reopen(rerender);
      await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
      expect(screen.getByTestId('thank-you-denied')).toHaveTextContent(SIGN_IN);
      nothingPrivateShown();
      expect(openCalls(api)).toHaveLength(1);
    });

    it('still opens it when the same wallet signed in again there', async () => {
      signInAs(HOST);
      const api = mockApi({ [OPEN]: { body: detail } });
      const { rerender } = render(view(HOST));
      await screen.findByTestId('thank-you-text');
      otherTab(`${fakeSessionToken(HOST)}2`);
      reopen(rerender);
      expect(await screen.findByTestId('thank-you-text')).toHaveTextContent(NOTE);
      expect(openCalls(api)).toHaveLength(2);
    });
  });

  it('discards an open answer that arrives after the wallet changed', async () => {
    signInAs(HOST);
    const opened = vi.fn();
    const api = mockApi({ [OPEN]: { body: detail } });
    const release = holdOpen(api);
    const { rerender } = render(view(HOST, opened));
    expect(await screen.findByText('Opening…')).toBeVisible();
    await waitFor(() => expect(openCalls(api)).toHaveLength(1)); // asked as HOST, answer still on its way

    signInAs(GUEST_A);
    rerender(view(GUEST_A, opened));
    expect(screen.getByTestId('thank-you-denied')).toHaveTextContent(SIGN_IN);

    // The answer meant for HOST lands now, in GUEST_A's session.
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    nothingPrivateShown();
    expect(screen.getByTestId('thank-you-denied')).toBeVisible();
    expect(opened).not.toHaveBeenCalled();
    expect(openCalls(api)).toHaveLength(1);
    nothingStored();
  });

  it('holds nothing while closed', () => {
    signInAs(HOST);
    const api = mockApi({ [OPEN]: { body: detail } });
    render(view(HOST, undefined, null));
    expect(screen.queryByTestId('thank-you-detail')).toBeNull();
    expect(openCalls(api)).toEqual([]);
  });
});
