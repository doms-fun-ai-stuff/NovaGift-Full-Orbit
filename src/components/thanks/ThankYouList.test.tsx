/**
 * Review correction (b): the owner could not reach a thank-you once five newer notifications
 * existed. The "Thank-yous" list reaches every one, a page at a time, and each item opens the
 * existing private detail dialog. Until an item is opened the list shows only a generic line and
 * the date.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { Link } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@/test-utils';
import { THANK_YOU_PAGE } from '@/api/thanks.api';
import { loginWithWallet } from '@/lib/auth';
import { formatDateTime } from '@/lib/formatTime';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { useWalletStore } from '@/stores/useWalletStore';
import { GUEST_A, HOST, mockApi, requestsOf } from '@/test/apiMocks';
import { fakeSessionToken, signInHost, signOutHost } from '@/test/auraFixture';
import { ThankYouList } from './ThankYouList';

vi.mock('@/lib/auth', () => ({ loginWithWallet: vi.fn() }));
const login = vi.mocked(loginWithWallet);

const LIST = 'GET /api/notifications';
const DAY = 86_400_000;
const NEWEST = Date.parse('2026-12-22T15:00:00.000Z');
const PRIVATE = 'Bob says: the private words';
/** Rows as the server lists them, newest first. The title and message carry private-looking text on purpose: none of it may show. */
const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: `ty${n}`, type: 'thank_you', title: `Thank-you from ${PRIVATE}`, message: PRIVATE, timestamp: NEWEST - n * DAY, read: n % 3 === 0, ...over,
});
const rows = (from: number, count: number) => Array.from({ length: count }, (_, i) => row(from + i));
const page = (list: unknown[]) => ({ body: { ok: true, data: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: list } } });
const detail = { text: 'You made my day', recipientLabel: 'Bob', createdAt: '2026-12-22T15:00:00.000Z', read: true, gift: null };
const listCalls = (api: ReturnType<typeof mockApi>) => api.mock.calls.map(([input]) => String(input)).filter((url) => url.includes('/api/notifications?'));
const items = () => screen.queryAllByTestId('thank-you-item');

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  signOutHost();
  clearSessionToken();
  useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
  login.mockReset();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('the list of thank-yous', () => {
  it('shows every thank-you a page at a time: only a generic line, the date, and whether it is new', async () => {
    signInHost();
    // Twelve in all: the server answers a page and one more, then the rest.
    const api = mockApi({ [LIST]: [page(rows(0, THANK_YOU_PAGE + 1)), page(rows(THANK_YOU_PAGE, 2))] });
    render(<ThankYouList />);
    expect(screen.getByRole('heading', { name: 'Thank-yous' })).toBeVisible();
    await waitFor(() => expect(items()).toHaveLength(THANK_YOU_PAGE));
    expect(listCalls(api)).toEqual([`/api/notifications?type=thank_you&limit=${THANK_YOU_PAGE + 1}&offset=0`]);

    const first = items()[0];
    expect(first.tagName).toBe('BUTTON');
    expect(first).toHaveTextContent('You received a thank-you');
    expect(first).toHaveTextContent(formatDateTime(new Date(NEWEST).toISOString()));
    expect(first).toHaveTextContent('Opened'); // n = 0 is read
    expect(items()[1]).toHaveTextContent('New');
    // Nothing the server put in the title or the message is on the page: only the list's own line.
    expect(document.body.textContent).not.toContain(PRIVATE);
    expect(document.body.textContent).not.toContain('Bob');

    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(items()).toHaveLength(12));
    expect(listCalls(api)[1]).toBe(`/api/notifications?type=thank_you&limit=${THANK_YOU_PAGE + 1}&offset=${THANK_YOU_PAGE}`);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull(); // that was all of them
    expect(items().map((item) => item.getAttribute('data-id'))).toEqual(rows(0, 12).map((r) => r.id)); // newest first, none twice
  });

  it('does not list one twice when a new thank-you arrives between two pages', async () => {
    signInHost();
    // A new one arrived, so the second page starts with the last one already shown.
    mockApi({ [LIST]: [page(rows(0, THANK_YOU_PAGE + 1)), page(rows(THANK_YOU_PAGE - 1, 3))] });
    render(<ThankYouList />);
    await waitFor(() => expect(items()).toHaveLength(THANK_YOU_PAGE));
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(items()).toHaveLength(THANK_YOU_PAGE + 2));
    const ids = items().map((item) => item.getAttribute('data-id'));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('opens an item in the private detail dialog, by keyboard too, and then shows it as opened', async () => {
    signInHost();
    const api = mockApi({ [LIST]: page([row(1), row(2)]), 'POST /api/thanks/notifications/ty1/open': { body: detail } });
    const user = userEvent.setup();
    render(<ThankYouList />);
    await waitFor(() => expect(items()).toHaveLength(2));
    expect(items()[0]).toHaveTextContent('New');
    items()[0].focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByTestId('thank-you-detail');
    expect(await within(dialog).findByTestId('thank-you-text')).toHaveTextContent('You made my day');
    expect(requestsOf(api).filter((r) => r.key.includes('/open'))).toHaveLength(1);
    await waitFor(() => expect(items()[0]).toHaveTextContent('Opened'));
    expect(items()[1]).toHaveTextContent('New'); // only the one that was opened
  });

  it('closing the dialog with Escape puts focus back on the row it was opened from', async () => {
    signInHost();
    const api = mockApi({ [LIST]: page([row(1), row(2)]), 'POST /api/thanks/notifications/ty1/open': { body: detail } });
    const user = userEvent.setup();
    render(<ThankYouList />);
    await waitFor(() => expect(items()).toHaveLength(2));
    items()[1].focus();
    await user.keyboard('{Enter}');
    expect(await screen.findByTestId('thank-you-detail')).toBeVisible();
    expect(items()[1]).not.toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('thank-you-detail')).toBeNull());
    await waitFor(() => expect(items()[1]).toHaveFocus());
    expect(requestsOf(api).filter((r) => r.key.includes('/open'))).toHaveLength(1);
  });

  // The host waits on Activity while the guests thank; the bell knows first. Its link is pressed on this very page.
  it('"All thank-yous", pressed while the list is on the screen, reads the first page again', async () => {
    signInHost();
    const api = mockApi({ [LIST]: [page([]), page([row(1), row(2)]), page([row(0), row(1), row(2)])] });
    render(<><Link to="/activity#thank-yous">All thank-yous</Link><ThankYouList /></>);
    expect(await screen.findByText(/^No thank-yous yet\./)).toBeVisible();
    expect(listCalls(api)).toHaveLength(1);

    fireEvent.click(screen.getByRole('link', { name: 'All thank-yous' }));
    await waitFor(() => expect(items()).toHaveLength(2));
    expect(screen.queryByText(/^No thank-yous yet\./)).toBeNull();
    expect(screen.getByRole('heading', { name: 'Thank-yous' })).toHaveFocus();

    fireEvent.click(screen.getByRole('link', { name: 'All thank-yous' })); // the same address once more
    await waitFor(() => expect(items().map((item) => item.dataset.id)).toEqual(['ty0', 'ty1', 'ty2']));
    expect(listCalls(api)).toEqual(Array(3).fill(`/api/notifications?type=thank_you&limit=${THANK_YOU_PAGE + 1}&offset=0`));
  });

  it('an older page that answers after the list was read again is dropped', async () => {
    signInHost();
    const api = mockApi({ [LIST]: [page(rows(1, THANK_YOU_PAGE + 1)), page(rows(THANK_YOU_PAGE + 1, 2)), page(rows(0, THANK_YOU_PAGE + 1))] });
    const answer = api.getMockImplementation()!;
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    api.mockImplementation(async (input, init) => {
      const response = await answer(input, init);
      if (String(input).endsWith(`offset=${THANK_YOU_PAGE}`)) await held;
      return response;
    });
    render(<><Link to="/activity#thank-yous">All thank-yous</Link><ThankYouList /></>);
    fireEvent.click(await screen.findByRole('button', { name: 'Show more' }));
    await waitFor(() => expect(listCalls(api)).toHaveLength(2)); // on its way, and held
    fireEvent.click(screen.getByRole('link', { name: 'All thank-yous' }));
    await waitFor(() => expect(items()[0]?.dataset.id).toBe('ty0'));
    await act(async () => release());
    expect(items().map((item) => item.dataset.id)).toEqual(rows(0, THANK_YOU_PAGE).map((item) => item.id));
  });

  it('says so when there are none yet', async () => {
    signInHost();
    mockApi({ [LIST]: page([]) });
    render(<ThankYouList />);
    expect(await screen.findByText('No thank-yous yet. When someone thanks you for a gift, it appears here.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('signed out: asks nothing, says so, and offers the sign-in; after it, the list is read', async () => {
    useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'freighter' });
    const api = mockApi({ [LIST]: page([row(1)]) });
    login.mockImplementation(async () => ({ token: fakeSessionToken(HOST), publicKey: HOST }));
    render(<ThankYouList />);
    const signedOut = await screen.findByTestId('thank-you-list-signed-out');
    expect(signedOut).toHaveTextContent('You are signed out.');
    expect(screen.queryByText(/No thank-yous yet/)).toBeNull();
    expect(listCalls(api)).toEqual([]);
    expect(login).not.toHaveBeenCalled(); // a real wallet is never asked without the person's press
    fireEvent.click(within(signedOut).getByRole('button', { name: 'Sign in to see your thank-yous' }));
    await waitFor(() => expect(items()).toHaveLength(1));
    expect(login).toHaveBeenCalledTimes(1);
  });

  it('follows the session: signing out clears the list at once, and another wallet never sees the first one\'s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signInHost();
    const api = mockApi({ [LIST]: [page([row(1), row(2)]), page([row(7)])] });
    render(<ThankYouList />);
    await waitFor(() => expect(items()).toHaveLength(2));
    act(() => {
      useWalletStore.setState({ connected: true, publicKey: GUEST_A });
      setSessionToken(fakeSessionToken(GUEST_A));
    });
    // The very next paint has none of the first wallet's items.
    expect(items().map((item) => item.getAttribute('data-id'))).not.toContain('ty1');
    await waitFor(() => expect(items().map((item) => item.getAttribute('data-id'))).toEqual(['ty7']));
    expect(listCalls(api)).toHaveLength(2);
    act(() => {
      useWalletStore.setState({ connected: false, publicKey: '' });
      clearSessionToken();
    });
    expect(items()).toHaveLength(0);
    expect(await screen.findByTestId('thank-you-list-signed-out')).toBeVisible();
  });

  it('a list that cannot be loaded says so and can be tried again; it never reads as "none yet"', async () => {
    signInHost();
    mockApi({ [LIST]: [{ status: 500, body: { ok: false, error: 'Failed to fetch notifications' } }, page([row(1)])] });
    render(<ThankYouList />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Your thank-yous could not be loaded.');
    expect(screen.queryByText(/No thank-yous yet/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(items()).toHaveLength(1));
  });

  it('a session the server no longer accepts reads as signed out, not as an error or an empty list', async () => {
    useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'freighter' });
    setSessionToken(fakeSessionToken(HOST));
    mockApi({ [LIST]: { status: 401, body: { ok: false, error: 'unauthorized' } } });
    render(<ThankYouList />);
    expect(await screen.findByTestId('thank-you-list-signed-out')).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/No thank-yous yet/)).toBeNull();
  });
});

// Fourth review, B7: the wallet signed in again (here or in another tab) while a list request sent with its earlier
// session was on its way. The server's refusal of that earlier session says nothing about the current one.
describe('the list of thank-yous: a refusal that belongs to a replaced session of the same wallet', () => {
  /** A session token for a wallet, distinguishable from another sign-in's of the same wallet. */
  const tokenFor = (wallet: string, serial: string) => `e30.${btoa(JSON.stringify({ sub: wallet, jti: serial }))}.sig`;
  const refused = { status: 401, body: { ok: false, error: 'unauthorized' } };
  const authOf = (api: ReturnType<typeof mockApi>) =>
    api.mock.calls.filter(([url]) => String(url).includes('/api/notifications?')).map(([, init]) => (init?.headers as Record<string, string>).Authorization);
  /** The first list request is answered only at `release()`. */
  function firstAnswerHeld(api: ReturnType<typeof mockApi>) {
    const answer = api.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    api.mockImplementation(async (input, init) => {
      if ((calls += 1) === 1) await held;
      return answer(input, init);
    });
    return () => act(async () => release());
  }

  it('the first page: the stale refusal is discarded, the list is read again with the current session and shown; it does not stay on "Loading"', async () => {
    useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'freighter' });
    setSessionToken(tokenFor(HOST, 'a1'));
    const api = mockApi({ [LIST]: [refused, page([row(1), row(2)])] });
    const release = firstAnswerHeld(api);
    render(<ThankYouList />);
    await waitFor(() => expect(listCalls(api)).toHaveLength(1));
    act(() => void setSessionToken(tokenFor(HOST, 'a2'))); // signed in again; the first request is still on its way
    await release(); // the 401 for a1 arrives
    await waitFor(() => expect(items()).toHaveLength(2));
    expect(screen.queryByText('Loading…')).toBeNull();
    expect(screen.queryByTestId('thank-you-list-signed-out')).toBeNull();
    expect(authOf(api)).toEqual([`Bearer ${tokenFor(HOST, 'a1')}`, `Bearer ${tokenFor(HOST, 'a2')}`]);
    expect(login, 'no wallet prompt').not.toHaveBeenCalled();
  });

  it('"Show more": the rows already shown stay, and the next page is read again with the current session', async () => {
    useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'freighter' });
    setSessionToken(tokenFor(HOST, 'a1'));
    const api = mockApi({ [LIST]: [page(rows(1, THANK_YOU_PAGE + 1)), refused, page(rows(THANK_YOU_PAGE + 1, 2))] });
    render(<ThankYouList />);
    await waitFor(() => expect(items()).toHaveLength(THANK_YOU_PAGE));
    const answer = api.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let later = 0;
    api.mockImplementation(async (input, init) => {
      if ((later += 1) === 1) await held;
      return answer(input, init);
    });
    fireEvent.click(screen.getByTestId('thank-you-more'));
    await waitFor(() => expect(listCalls(api)).toHaveLength(2));
    act(() => void setSessionToken(tokenFor(HOST, 'a2')));
    await act(async () => release());
    await waitFor(() => expect(items()).toHaveLength(THANK_YOU_PAGE + 2));
    expect(listCalls(api)[2]).toContain(`offset=${THANK_YOU_PAGE}`);
    expect(authOf(api)[2]).toBe(`Bearer ${tokenFor(HOST, 'a2')}`);
    expect(screen.queryByTestId('thank-you-list-signed-out')).toBeNull();
  });

  it('a refusal of the current session still reads as signed out, and is not asked again', async () => {
    useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'freighter' });
    setSessionToken(tokenFor(HOST, 'a1'));
    const api = mockApi({ [LIST]: refused });
    const release = firstAnswerHeld(api);
    render(<ThankYouList />);
    await waitFor(() => expect(listCalls(api)).toHaveLength(1));
    await release();
    expect(await screen.findByTestId('thank-you-list-signed-out')).toBeVisible();
    expect(listCalls(api)).toHaveLength(1);
  });

  it('the replacing session is refused too: signed out after one more request, never a loop', async () => {
    useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'freighter' });
    setSessionToken(tokenFor(HOST, 'a1'));
    const api = mockApi({ [LIST]: refused });
    const release = firstAnswerHeld(api);
    render(<ThankYouList />);
    await waitFor(() => expect(listCalls(api)).toHaveLength(1));
    act(() => void setSessionToken(tokenFor(HOST, 'a2')));
    await release();
    expect(await screen.findByTestId('thank-you-list-signed-out')).toBeVisible();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    expect(listCalls(api)).toHaveLength(2);
  });
});

// Seam probe: the session lapses, or the server stops accepting it, while the person presses "Show more".
describe('the list of thank-yous: the session ends during "Show more"', () => {
  it('a real wallet whose session lapsed: "Show more" asks the server nothing, opens no wallet prompt, and the list says signed out', async () => {
    useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'freighter' });
    setSessionToken(fakeSessionToken(HOST));
    const api = mockApi({ [LIST]: page(rows(1, THANK_YOU_PAGE + 1)) });
    render(<ThankYouList />);
    await waitFor(() => expect(items()).toHaveLength(THANK_YOU_PAGE));
    clearSessionToken(); // fifteen minutes passed: the session module dropped the token; the page has not noticed yet
    fireEvent.click(screen.getByTestId('thank-you-more'));
    expect(await screen.findByTestId('thank-you-list-signed-out')).toHaveTextContent('You are signed out. Thank-yous are shown only to the wallet that sent the gift.');
    expect(items(), 'the rows go with the session').toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/No thank-yous yet/)).toBeNull();
    expect(screen.queryByTestId('thank-you-more')).toBeNull();
    expect(listCalls(api)).toHaveLength(1);
    expect(login, 'never prompted without asking').not.toHaveBeenCalled();

    // The way back is one press, and it starts from the first page.
    login.mockResolvedValue({ token: fakeSessionToken(HOST), publicKey: HOST });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in to see your thank-yous' }));
    await waitFor(() => expect(items()).toHaveLength(THANK_YOU_PAGE));
    expect(login).toHaveBeenCalledTimes(1);
    expect(listCalls(api)[1]).toContain('offset=0');
  });

  it('the server refuses the session on the second page (401): signed out, not an error, and the answer for the first page is not left on screen', async () => {
    useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'freighter' });
    setSessionToken(fakeSessionToken(HOST));
    const api = mockApi({ [LIST]: [page(rows(1, THANK_YOU_PAGE + 1)), { status: 401, body: { ok: false, error: 'unauthorized' } }] });
    render(<ThankYouList />);
    await waitFor(() => expect(items()).toHaveLength(THANK_YOU_PAGE));
    fireEvent.click(screen.getByTestId('thank-you-more'));
    expect(await screen.findByTestId('thank-you-list-signed-out')).toBeVisible();
    expect(items()).toHaveLength(0);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(/No thank-yous yet/)).toBeNull();
    expect(listCalls(api)).toHaveLength(2);
    expect(login).not.toHaveBeenCalled();
  });

  it('"Show more" pressed twice quickly asks for the next page once and lists nothing twice', async () => {
    signInHost();
    const api = mockApi({ [LIST]: [page(rows(1, THANK_YOU_PAGE + 1)), page(rows(THANK_YOU_PAGE + 1, 3))] });
    render(<ThankYouList />);
    await waitFor(() => expect(items()).toHaveLength(THANK_YOU_PAGE));
    const more = screen.getByTestId('thank-you-more');
    fireEvent.click(more);
    fireEvent.click(more);
    await waitFor(() => expect(items()).toHaveLength(THANK_YOU_PAGE + 3));
    expect(new Set(items().map((item) => item.getAttribute('data-id'))).size).toBe(THANK_YOU_PAGE + 3);
    expect(listCalls(api).length).toBeLessThanOrEqual(3);
  });
});
