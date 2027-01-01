/**
 * Screen 3 of feature 04: the page of a gift to a wallet, /gift/:locator (rules G4 to G8, G10, G12; checks B-4,
 * B-6, B-9, B-10, B-11, B-20, B-22, B-23). Everyone but the recipient sees one generic sentence and nothing is
 * asked for them; the recipient's session opens the gift, collects it once and replies once.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { ToastProvider } from '@/hooks/useToast';
import { QUERY_DEFAULTS } from '@/lib/queryDefaults';
import { confirmedPayout, GUEST_A, GUEST_B, makePayout, mockApi, requestsOf, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { dayHere } from '@/test/dates';
import { fakeSessionToken, signInHost, signOutHost } from '@/test/auraFixture';
import { renderRoute } from '@/test/renderRoute';
import { getSessionToken, setSessionToken } from '@/lib/session';
import { watchWalletScope } from '@/lib/walletScope';
import { shortAddress } from '@/lib/stellarAddress';
import { formatDateTime } from '@/lib/formatTime';
import { useWalletStore } from '@/stores/useWalletStore';
import { nextLookMs } from '@/lib/boundGiftPacing';
import { BoundGiftPage } from './BoundGiftPage';

// The page's sign-in control is Studio's own panel (tested with Studio); here it stands for "the way back in".
vi.mock('@/components/studio/ConnectWalletPanel', () => ({
  ConnectWalletPanel: ({ retry }: { retry: () => void }) => (
    <button type="button" data-testid="connect-wallet" onClick={retry}>
      Sign in
    </button>
  ),
}));

const NETWORK = 'Test SDF Network ; September 2015';
const LOCATOR = '0123456789abcdef0123456789abcdef';
const VIEW = `GET /api/bound-gifts/${LOCATOR}`;
const COLLECT = `POST /api/bound-gifts/${LOCATOR}/collect`;
const REPLY_GET = `GET /api/bound-gifts/${LOCATOR}/reply`;
const REPLY_POST = `POST /api/bound-gifts/${LOCATOR}/reply`;
const NOTE = 'Thanks for being part of launch night.';
const SENDER = 'Jules (test persona)';
const GENERIC = { access: 'sign_in', message: 'A gift is waiting. Sign in with the wallet it was sent to.' };
const issued = {
  access: 'recipient', status: 'ISSUED', amount: '3', assetCode: 'XLM', presentation: null, note: NOTE, senderName: SENDER, wallet: GUEST_A, network: NETWORK,
  expiresAt: '2026-12-30T12:00:00.000Z', canCollect: true, redeemedAt: null, payout: null, reply: null,
};
const collected = (payout: unknown, over: Record<string, unknown> = {}) => ({ ...issued, status: 'REDEEMED', canCollect: false, redeemedAt: '2026-12-24T10:00:00.000Z', payout, ...over });
const queued = () => makePayout({ kind: 'GIFT', destination: GUEST_A });
const confirmed = () => confirmedPayout({ kind: 'GIFT', destination: GUEST_A });
const open = () => renderRoute(<BoundGiftPage />, { path: '/gift/:locator', url: `/gift/${LOCATOR}` });
const boundCalls = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key.includes('/api/bound-gifts')).map((r) => r.key);
/** Everything the private view could show: none of it may be on a generic page. */
function expectNothingPrivate() {
  const text = document.body.textContent ?? '';
  for (const secret of [NOTE, SENDER, '3 XLM', GUEST_A, shortAddress(GUEST_A), 'Collect']) expect(text, secret).not.toContain(secret);
  expect(screen.queryByTestId('bound-gift-collect')).toBeNull();
  expect(screen.queryByTestId('claim-receipt')).toBeNull();
  expect(document.querySelector('.nv-stage')).toBeNull(); // the design is private too
}

let focus: ReturnType<typeof vi.spyOn> | undefined;
beforeAll(() => watchWalletScope());
beforeEach(() => {
  document.title = 'NovaGift';
});
afterEach(() => {
  cleanup();
  act(() => signOutHost());
  act(() => useWalletStore.setState({ restoring: false }));
  localStorage.clear();
  vi.unstubAllGlobals();
  focus?.mockRestore();
  focus = undefined;
});

describe('the gift page for everyone but the recipient (rules G4, G12; checks B-4, B-20)', () => {
  it('signed out: the one sentence, a sign-in control, and nothing at all is asked about the gift', async () => {
    const api = mockApi({});
    open();
    const page = await screen.findByTestId('bound-gift-generic');
    expect(page).toHaveTextContent('A gift is waiting.');
    expect(page).toHaveTextContent('Sign in with the wallet it was sent to.');
    expect(screen.getByTestId('connect-wallet')).toBeInTheDocument();
    expectNothingPrivate();
    await new Promise((done) => setTimeout(done, 50));
    expect(boundCalls(api)).toEqual([]);
    expect(document.title).toBe('NovaGift');
  });

  it.each(['signed out', 'another wallet'])('a stranger reads where they are and where to get a wallet, and still nothing about the gift (%s; walk round, 3.1)', async (who) => {
    if (who === 'another wallet') act(() => signInHost(GUEST_B));
    const api = mockApi({ [VIEW]: { body: GENERIC } });
    open();
    await screen.findByTestId(who === 'signed out' ? 'connect-wallet' : 'bound-gift-other-wallet');
    const page = screen.getByTestId('bound-gift-generic');
    expect(within(page).getByRole('img', { name: 'NovaGift' })).toBeVisible();
    expect(within(page).getByRole('link', { name: 'NovaGift start page' })).toHaveAttribute('href', '/');
    expect(within(page).getByTestId('bound-gift-what')).toHaveTextContent('On NovaGift people send each other gifts of money, paid to a Stellar wallet.');
    expect(within(page).getByRole('link', { name: 'Get a wallet' })).toHaveAttribute('href', 'https://stellar.org/ecosystem/projects?tag=wallet');
    expect(page).toHaveTextContent('No Stellar wallet yet? Get a wallet for your next gift. This one opens only with the wallet it was sent to.');
    expect(within(page).getAllByRole('heading')).toHaveLength(1);
    expectNothingPrivate();
    await new Promise((done) => setTimeout(done, 50));
    expect(boundCalls(api)).toEqual(who === 'signed out' ? [] : [VIEW]);
  });

  it('on a phone-sized screen: the instruction to open the link where the wallet is, or on a computer, with Copy link', async () => {
    mockApi({});
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    open();
    const phone = await screen.findByTestId('bound-gift-phone');
    // Shown below the small breakpoint only (CSS); a desktop screen hides it.
    expect(phone.className).toContain('sm:hidden');
    expect(phone).toHaveTextContent('On a phone? Open this link in the browser where your wallet is, or on a computer, and sign in there.');
    expect(phone).toHaveTextContent("Signing in inside Telegram's own browser is not supported in this version.");
    await user.click(within(phone).getByTestId('bound-share-copy'));
    // The link is this page's own address: the locator, and no sign-in of any kind.
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/gift/${LOCATOR}`);
  });

  it('signed in as any other wallet: one question to the server, the same generic page, nothing private asked or drawn', async () => {
    act(() => signInHost(GUEST_B));
    const api = mockApi({ [VIEW]: { body: GENERIC } });
    open();
    const page = await screen.findByTestId('bound-gift-generic');
    expect(page).toHaveTextContent('A gift is waiting.');
    expect(page).toHaveTextContent('Sign in with the wallet it was sent to.');
    expect(await screen.findByTestId('bound-gift-other-wallet')).toHaveTextContent('Sign in with another wallet');
    expectNothingPrivate();
    await new Promise((done) => setTimeout(done, 50));
    // The link itself, once. No reply state, no collect.
    expect(boundCalls(api)).toEqual([VIEW]);
    expect(document.title).toBe('NovaGift');
  });

  it('"Sign in with another wallet" signs this one out and offers the way back in', async () => {
    act(() => signInHost(GUEST_B));
    mockApi({ [VIEW]: { body: GENERIC } });
    const disconnect = vi.fn(async () => act(() => signOutHost()));
    useWalletStore.setState({ disconnect });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('bound-gift-other-wallet'));
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('connect-wallet')).toBeInTheDocument();
    expect(screen.queryByTestId('bound-gift-other-wallet')).toBeNull();
  });

  it('restores a wallet this browser had already connected, as every page of the app does (the layout is not around this page)', async () => {
    mockApi({});
    const init = vi.fn(async () => {});
    const real = useWalletStore.getState().init;
    useWalletStore.setState({ init });
    try {
      open();
      await screen.findByTestId('bound-gift-generic');
      expect(init).toHaveBeenCalledTimes(1);
    } finally {
      useWalletStore.setState({ init: real });
    }
  });

  it('something that is not a locator is the same generic page, with no request', async () => {
    act(() => signInHost(GUEST_A));
    const api = mockApi({});
    renderRoute(<BoundGiftPage />, { path: '/gift/:locator', url: '/gift/not-a-locator' });
    expect(await screen.findByTestId('bound-gift-generic')).toHaveTextContent('A gift is waiting.');
    expect(boundCalls(api)).toEqual([]);
  });

  it('a damaged link waits, like a good one, until it is known who is signed in', async () => {
    act(() => useWalletStore.setState({ restoring: true }));
    mockApi({});
    renderRoute(<BoundGiftPage />, { path: '/gift/:locator', url: '/gift/not-a-locator' });
    expect(await screen.findByText('One moment…')).toBeInTheDocument();
    expect(screen.queryByTestId('bound-gift-generic')).toBeNull();
    act(() => useWalletStore.setState({ restoring: false }));
    expect(await screen.findByTestId('bound-gift-generic')).toHaveTextContent('A gift is waiting.');
  });

  it('a damaged link offers whoever is signed in the button that does something: another wallet, not a sign-in they have already', async () => {
    act(() => signInHost(GUEST_B));
    const api = mockApi({});
    const disconnect = vi.fn(async () => act(() => signOutHost()));
    useWalletStore.setState({ disconnect });
    const user = userEvent.setup();
    renderRoute(<BoundGiftPage />, { path: '/gift/:locator', url: '/gift/not-a-locator' });
    expect(await screen.findByTestId('bound-gift-other-wallet')).toBeInTheDocument();
    expect(screen.queryByTestId('connect-wallet')).toBeNull();
    await user.click(screen.getByTestId('bound-gift-other-wallet'));
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId('connect-wallet')).toBeInTheDocument();
    expect(boundCalls(api)).toEqual([]);
  });
});

describe('the gift page for the recipient (rules G5 to G7, G10; checks B-6, B-11, B-23)', () => {
  it('says the moment at which the gift expires, also when that is days away', async () => {
    act(() => signInHost(GUEST_A));
    const expiresAt = new Date(Date.now() + 5 * 86_400_000).toISOString();
    mockApi({ [VIEW]: { body: { ...issued, expiresAt } } });
    open();
    expect((await screen.findByTestId('bound-gift-expiry')).textContent).toBe('Expires: ' + formatDateTime(expiresAt));
  });

  it('shows the design, the note, the amount, the sender and the expiry, and the stored wallet in place of an address field', async () => {
    act(() => signInHost(GUEST_A));
    mockApi({ [VIEW]: { body: issued } });
    open();
    expect(await screen.findByText(`${SENDER} sent you a gift.`)).toBeInTheDocument();
    expect(document.querySelector('.nv-stage')).not.toBeNull();
    expect(document.querySelector('.nv-message blockquote')).toHaveTextContent(NOTE);
    expect(document.querySelector('.nv-message strong')).toHaveTextContent('3 XLM');
    expect(screen.getByTestId('bound-gift-expiry')).toHaveTextContent(new RegExp('Expires: .*' + dayHere(issued.expiresAt)));
    expect(screen.getByTestId('bound-gift-wallet')).toHaveTextContent(GUEST_A);
    expect(screen.getByTestId('bound-gift-collect')).toHaveTextContent('Collect 3 XLM');
    // No address can be typed: the gift is paid to the wallet stored on it.
    expect(screen.queryByTestId('wallet-address-input')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByTestId('bound-gift-generic')).toBeNull();
    expect(document.title).toBe('NovaGift');
  });

  it('D3: a gift whose sender gave no name says so, and never invents a sender ("Someone")', async () => {
    act(() => signInHost(GUEST_A));
    mockApi({ [VIEW]: { body: { ...issued, senderName: null, note: null } } });
    open();
    expect(await screen.findByTestId('bound-gift-unsigned')).toHaveTextContent('This gift was sent to your wallet. Its sender did not add a name.');
    expect(document.body.textContent).not.toMatch(/Someone/);
    expect(document.body.textContent).not.toMatch(/From /);
    expect(screen.getByTestId('bound-gift-collect')).toHaveTextContent('Collect 3 XLM');
    cleanup();
    // Collected: the receipt names no sender either.
    mockApi({ [VIEW]: { body: collected(confirmed(), { senderName: null, note: null }) }, [REPLY_GET]: { body: { senderName: null, reply: null } } });
    open();
    expect(await screen.findByTestId('claim-receipt')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Someone/);
    expect(document.body.textContent).not.toMatch(/From /);
  });

  it('collects once on a double press, says "Payment processing", then shows the receipt; the reply is offered only after the payment is confirmed', async () => {
    // This is the window in use: the looks after a collection are close together only there.
    focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    act(() => signInHost(GUEST_A));
    const api = mockApi({
      [VIEW]: [{ body: issued }, { body: collected(confirmed()) }],
      [COLLECT]: { body: collected(queued()) },
      [REPLY_GET]: { body: { senderName: SENDER, reply: null } },
    });
    const user = userEvent.setup();
    open();
    await user.dblClick(await screen.findByTestId('bound-gift-collect'));

    expect(await screen.findByRole('heading', { name: 'Payment processing' })).toBeInTheDocument();
    expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'queued');
    expect(screen.getByRole('button', { name: 'Go to NovaGift' })).toBeVisible();
    expect(screen.queryByTestId('bound-gift-collect')).toBeNull();
    // Not confirmed yet: no thank-you is offered and its state is not even asked.
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    expect(boundCalls(api)).not.toContain(REPLY_GET);
    expect(requestsOf(api).filter((r) => r.key === COLLECT)).toEqual([{ key: COLLECT, body: {} }]);

    // The page looks again by itself and finds the confirmed payment.
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'), { timeout: 6000 });
    expect(screen.getByRole('heading', { name: 'Gift received' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create a gift of your own' })).toBeVisible();
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('b'.repeat(64));
    expect(await screen.findByTestId('thanks-open')).toHaveTextContent('Send a thank-you');
    expect(requestsOf(api).filter((r) => r.key === COLLECT)).toHaveLength(1);
  }, 15_000);

  // Outside review, finding 2: the page opens on what it read before and reads the gift again; that answer can be late.
  it('a read that began before the collection and answers after it changes nothing: the receipt stays, and is looked at again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      act(() => signInHost(GUEST_A));
      const api = mockApi({ [VIEW]: [{ body: issued }, { body: issued }, { body: collected(confirmed()) }], [COLLECT]: { body: collected(queued()) }, [REPLY_GET]: { status: 409 } });
      const answer = api.getMockImplementation()!;
      let looks = 0;
      let lateAnswer!: () => void;
      const late = new Promise<void>((done) => (lateAnswer = done));
      api.mockImplementation(async (input, init) => {
        const look = String(input).endsWith(LOCATOR) && ++looks;
        const response = await answer(input, init);
        if (look === 2) await late;
        return response;
      });
      const client = new QueryClient({ defaultOptions: { queries: { ...QUERY_DEFAULTS, retry: false } } });
      render(
        <QueryClientProvider client={client}>
          <ThemeProvider>
            <ToastProvider>
              <MemoryRouter initialEntries={[`/gift/${LOCATOR}`]}>
                <Link to="/">away</Link>
                <Link to={`/gift/${LOCATOR}`}>back to the gift</Link>
                <Routes>
                  <Route path="/" element={<p>Home</p>} />
                  <Route path="/gift/:locator" element={<BoundGiftPage />} />
                </Routes>
              </MemoryRouter>
            </ToastProvider>
          </ThemeProvider>
        </QueryClientProvider>,
      );
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      await screen.findByTestId('bound-gift-collect');
      await user.click(screen.getByRole('link', { name: 'away' }));
      await act(() => vi.advanceTimersByTimeAsync(11_000));
      await user.click(screen.getByRole('link', { name: 'back to the gift' }));
      const button = await screen.findByTestId('bound-gift-collect'); // what was read before, at once
      await waitFor(() => expect(looks).toBe(2)); // and the gift is being read again
      await user.click(button);
      expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'queued');

      await act(async () => lateAnswer());
      await act(() => vi.advanceTimersByTimeAsync(100));
      expect(screen.queryByTestId('bound-gift-collect')).toBeNull();
      expect(screen.getByTestId('claim-receipt')).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(61_000)); // the looks for the payment go on
      expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      expect(requestsOf(api).filter((r) => r.key === COLLECT)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // Outside review, finding 10, on this page.
  it('the confirmation is said in the status line that was already there, for a screen reader', async () => {
    focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    act(() => signInHost(GUEST_A));
    mockApi({ [VIEW]: [{ body: collected(queued()) }, { body: collected(confirmed()) }], [REPLY_GET]: { status: 409 } });
    open();
    const line = within(await screen.findByTestId('claim-receipt')).getByRole('status');
    await waitFor(() => expect(screen.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed'), { timeout: 6000 });
    expect(line, 'the same line, not a new one').toBeInTheDocument();
    expect(line).toHaveTextContent(/^Paid: 3 XLM$/);
  }, 15_000);

  it('after payments that were given up, the heading and the receipt say not confirmed: one of them may have arrived', async () => {
    act(() => signInHost(GUEST_A));
    mockApi({ [VIEW]: { body: collected({ ...queued(), status: 'failed', paymentsTried: { failed: 5, neverArrived: 0 } }) } });
    open();
    expect(await screen.findByRole('heading', { name: 'Payment not confirmed yet' })).toBeInTheDocument();
    expect(screen.getByTestId('claim-receipt')).toHaveTextContent('could not be confirmed yet');
    expect(screen.queryByText(/did not go through|nothing reached/)).toBeNull();
  });

  it('a second tab, or a return with a new sign-in, shows the same receipt and offers no second collection', async () => {
    act(() => signInHost(GUEST_A));
    const api = mockApi({ [VIEW]: { body: collected(confirmed()) }, [REPLY_GET]: { body: { senderName: SENDER, reply: null } } });
    open();
    const receipt = await screen.findByTestId('claim-receipt');
    expect(receipt).toHaveAttribute('data-status', 'confirmed');
    expect(receipt).toHaveTextContent('b'.repeat(64));
    expect(screen.queryByTestId('bound-gift-collect')).toBeNull();
    expect(boundCalls(api)).not.toContain(COLLECT);
  });

  it('a press in a tab that still shows Collect after the gift was collected elsewhere gets the same receipt', async () => {
    act(() => signInHost(GUEST_A));
    const api = mockApi({ [VIEW]: { body: issued }, [COLLECT]: { body: collected(confirmed()) }, [REPLY_GET]: { body: { senderName: SENDER, reply: null } } });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('bound-gift-collect'));
    expect(await screen.findByTestId('claim-receipt')).toHaveTextContent('b'.repeat(64));
    expect(requestsOf(api).filter((r) => r.key === COLLECT)).toHaveLength(1);
  });

  it('replies once: the words are sent with the session, and the sent state replaces the offer', async () => {
    act(() => signInHost(GUEST_A));
    const api = mockApi({
      [VIEW]: { body: collected(confirmed()) },
      [REPLY_GET]: { body: { senderName: SENDER, reply: null } },
      [REPLY_POST]: { body: { senderName: SENDER, reply: { createdAt: '2026-12-24T11:00:00.000Z' }, created: true } },
    });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('thanks-open'));
    expect(screen.getByTestId('thanks-compose')).toHaveTextContent(`Send a thank-you to ${SENDER}`);
    await user.click(screen.getByRole('button', { name: 'Write my own' }));
    await user.type(screen.getByTestId('thanks-note'), 'You made my day, Jules');
    await user.dblClick(screen.getByTestId('thanks-send'));
    const sent = await screen.findByTestId('thanks-sent');
    expect(sent).toHaveTextContent(`Thank-you sent to ${SENDER}`);
    expect(screen.getByTestId('thanks-sent-text')).toHaveTextContent('You made my day, Jules');
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    expect(requestsOf(api).filter((r) => r.key === REPLY_POST)).toEqual([{ key: REPLY_POST, body: { text: 'You made my day, Jules' } }]);
  });

  it('a gift already thanked shows when, and offers no second thank-you (and does not ask for its state)', async () => {
    act(() => signInHost(GUEST_A));
    const api = mockApi({ [VIEW]: { body: collected(confirmed(), { reply: { createdAt: '2026-12-24T11:00:00.000Z' } }) } });
    open();
    expect(await screen.findByTestId('thanks-sent')).toHaveTextContent(`Thank-you sent to ${SENDER}`);
    expect(screen.getByTestId('thanks-sent')).toHaveTextContent(dayHere('2026-12-24T11:00:00.000Z'));
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    expect(screen.queryByTestId('thanks-sent-text')).toBeNull(); // the words are never read back
    expect(boundCalls(api)).toEqual([VIEW]);
  });

  it('a second Send for a gift thanked from another device stores nothing, and the page says so', async () => {
    act(() => signInHost(GUEST_A));
    mockApi({
      [VIEW]: { body: collected(confirmed()) },
      [REPLY_GET]: { body: { senderName: SENDER, reply: null } },
      [REPLY_POST]: { body: { senderName: SENDER, reply: { createdAt: '2026-12-24T11:00:00.000Z' }, created: false } },
    });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('thanks-open'));
    await user.click(screen.getByRole('button', { name: 'That was so thoughtful' }));
    await user.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-sent-earlier')).toHaveTextContent('A thank-you had already been saved for this gift, so this send stored nothing.');
    expect(screen.queryByTestId('thanks-sent-text')).toBeNull();
  });

  it('B-23: after the gift\'s expiry a paid gift still offers its one thank-you', async () => {
    act(() => signInHost(GUEST_A));
    const past = collected(confirmed(), { expiresAt: '2026-12-01T12:00:00.000Z', redeemedAt: '2026-11-30T10:00:00.000Z' });
    const api = mockApi({
      [VIEW]: { body: past },
      [REPLY_GET]: { body: { senderName: SENDER, reply: null } },
      [REPLY_POST]: { body: { senderName: SENDER, reply: { createdAt: '2026-12-24T11:00:00.000Z' }, created: true } },
    });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('thanks-open'));
    await user.click(screen.getByRole('button', { name: 'That was so thoughtful' }));
    await user.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-sent')).toBeInTheDocument();
    expect(requestsOf(api).filter((r) => r.key === REPLY_POST)).toHaveLength(1);
  });

  it('when the server says the gift takes no thank-you (409) the receipt is complete without the offer', async () => {
    act(() => signInHost(GUEST_A));
    mockApi({ [VIEW]: { body: collected(confirmed()) }, [REPLY_GET]: { status: 409, body: { error: 'gift_unavailable' } } });
    open();
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    await new Promise((done) => setTimeout(done, 50));
    expect(screen.queryByTestId('thanks-open')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('B-22: a cancelled gift, and an expired one, say it is no longer available and offer no collection', async () => {
    act(() => signInHost(GUEST_A));
    mockApi({ [VIEW]: { body: { ...issued, status: 'ENDED', canCollect: false } } });
    open();
    const gone = await screen.findByTestId('bound-gift-unavailable');
    expect(gone).toHaveTextContent('This gift is no longer available');
    expect(gone).toHaveTextContent('It was cancelled before it was collected.');
    expect(screen.getByRole('button', { name: 'Go to NovaGift' })).toBeVisible();
    expect(screen.queryByTestId('bound-gift-collect')).toBeNull();
    cleanup();

    mockApi({ [VIEW]: { body: { ...issued, status: 'EXPIRED', canCollect: false, expiresAt: '2026-12-20T12:00:00.000Z' } } });
    open();
    const expired = await screen.findByTestId('bound-gift-unavailable');
    expect(expired).toHaveTextContent('This gift is no longer available');
    expect(expired).toHaveTextContent(new RegExp('It expired .*' + dayHere('2026-12-20T12:00:00.000Z') + '.* without being collected\\.'));
    expect(screen.queryByTestId('bound-gift-collect')).toBeNull();
  });

  it('a collection the server refuses says why in plain words and reads the gift again', async () => {
    act(() => signInHost(GUEST_A));
    const api = mockApi({
      [VIEW]: [{ body: issued }, { body: { ...issued, status: 'EXPIRED', canCollect: false } }],
      [COLLECT]: { status: 400, body: { error: 'pass_expired', message: 'x' } },
    });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('bound-gift-collect'));
    expect(await screen.findByTestId('bound-gift-unavailable')).toHaveTextContent('This gift is no longer available');
    expect(requestsOf(api).filter((r) => r.key === VIEW)).toHaveLength(2);
  });

  // S27: a lost answer says nothing about the booking, so the gift is read before Collect is offered again.
  describe('when the answer to Collect is lost (S27)', () => {
    const lost = { status: 502, body: '<html>Bad gateway</html>' };
    const offline = () => { throw new TypeError('Failed to fetch'); };
    const count = (api: ReturnType<typeof mockApi>, key: string) => requestsOf(api).filter((r) => r.key === key).length;
    async function press(routes: Parameters<typeof mockApi>[0]) {
      act(() => signInHost(GUEST_A));
      const api = mockApi(routes);
      open();
      await userEvent.click(await screen.findByTestId('bound-gift-collect'));
      return api;
    }

    it.each([['the connection is lost', offline], ['a proxy answers for the server', lost], ['the server fails after booking', { status: 500, body: { error: 'internal_server_error' } }]])(
      'and it was booked (%s): the page reads the gift and shows the payment, with no second Collect', async (_how, answer) => {
        const api = await press({ [VIEW]: [{ body: issued }, { body: collected(queued()) }], [COLLECT]: answer });
        expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'queued');
        expect(screen.queryByTestId('bound-gift-collect')).toBeNull();
        expect(count(api, COLLECT)).toBe(1);
      });

    it('while it looks, and when it cannot look: no Collect, no claim about the gift, only Check again', async () => {
      let read!: () => void;
      const waits = new Promise<void>((done) => (read = done));
      const api = mockApi({ [VIEW]: [{ body: issued }, { status: 502 }, { body: issued }, { body: issued }], [COLLECT]: [offline, { body: collected(queued()) }] });
      const answer = api.getMockImplementation()!;
      let looks = 0;
      api.mockImplementation(async (input, init) => {
        if (String(input).endsWith(LOCATOR) && ++looks === 2) await waits;
        return answer(input, init);
      });
      act(() => signInHost(GUEST_A));
      open();
      await userEvent.click(await screen.findByTestId('bound-gift-collect'));

      expect(await screen.findByText('Checking collection…')).toBeDisabled();
      expect(screen.queryByTestId('bound-gift-collect')).toBeNull();
      await act(async () => read());
      expect(await screen.findByTestId('bound-gift-problem')).toHaveTextContent('The answer did not arrive, so we do not know yet whether this gift was collected.');
      expect(screen.queryByTestId('bound-gift-collect')).toBeNull();

      await userEvent.click(screen.getByTestId('bound-gift-check'));
      expect(await screen.findByTestId('bound-gift-collect')).toBeEnabled();
      expect(screen.getByTestId('bound-gift-problem')).toHaveTextContent('this gift is not collected yet');
      expect(count(api, COLLECT), 'looking collects nothing').toBe(1);
      await userEvent.click(screen.getByTestId('bound-gift-collect'));
      expect(await screen.findByTestId('claim-receipt')).toBeInTheDocument();
      expect(count(api, COLLECT)).toBe(2);
    });

    // Outside review, finding 7: the look right after the lost answer can come before the collection is booked.
    it('a look that finds the gift not collected is worded as that look, and Check again stays: a collection booked after it shows at the next look, with no second Collect', async () => {
      const api = await press({ [VIEW]: [{ body: issued }, { body: issued }, { body: collected(queued()) }], [COLLECT]: offline });
      await waitFor(() => expect(screen.getByTestId('bound-gift-problem')).toHaveTextContent('this gift is not collected yet'));
      expect(screen.getByTestId('bound-gift-check')).toBeEnabled();
      expect(screen.getByTestId('bound-gift-problem')).toHaveTextContent(
        'That was so at the last look that this page got an answer to: the collection that got no answer may still go through after that look. Check again looks once more and collects nothing.',
      );
      expect(screen.getByTestId('bound-gift-collect')).toBeEnabled();
      expect(count(api, COLLECT)).toBe(1);

      await userEvent.click(screen.getByTestId('bound-gift-check'));
      expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'queued');
      expect(screen.queryByTestId('bound-gift-collect')).toBeNull();
      expect(count(api, COLLECT), 'looking collects nothing').toBe(1);
    });

    // Second review: the words outlive that look. After a look that failed, "just now" was untrue.
    it('a later look that fails does not make the words about the last answered look untrue', async () => {
      const api = await press({ [VIEW]: [{ body: issued }, { body: issued }, { status: 502 }, { body: collected(queued()) }], [COLLECT]: offline });
      await waitFor(() => expect(screen.getByTestId('bound-gift-problem')).toHaveTextContent('this gift is not collected yet'));
      await userEvent.click(screen.getByTestId('bound-gift-check'));
      await waitFor(() => expect(count(api, VIEW)).toBe(3));
      await waitFor(() => expect(screen.getByTestId('bound-gift-check')).toBeEnabled());
      expect(screen.getByTestId('bound-gift-problem')).not.toHaveTextContent('just now');
      expect(screen.getByTestId('bound-gift-problem')).toHaveTextContent('That was so at the last look that this page got an answer to:');
      await userEvent.click(screen.getByTestId('bound-gift-check'));
      expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'queued');
      expect(count(api, COLLECT), 'looking collects nothing').toBe(1);
    });

    it('a named refusal is an answer: its words stay, and Collect is offered again without a look', async () => {
      const api = await press({ [VIEW]: { body: issued }, [COLLECT]: { status: 503, body: { error: 'horizon_unavailable' } } });
      expect(await screen.findByTestId('bound-gift-problem')).toHaveTextContent('Nothing was collected: try again in a minute.');
      expect(screen.getByTestId('bound-gift-collect')).toBeEnabled();
      expect(count(api, VIEW)).toBe(1);
    });
  });

  it('works whatever the public settings say: with new gifts to a wallet switched off, this one is still opened, collected and thanked', async () => {
    act(() => signInHost(GUEST_A));
    const api = mockApi({
      [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: false } },
      [VIEW]: { body: issued },
      [COLLECT]: { body: collected(confirmed()) },
      [REPLY_GET]: { body: { senderName: SENDER, reply: null } },
      [REPLY_POST]: { body: { senderName: SENDER, reply: { createdAt: '2026-12-24T11:00:00.000Z' }, created: true } },
    });
    const user = userEvent.setup();
    open();
    expect(await screen.findByText(`${SENDER} sent you a gift.`)).toBeInTheDocument();
    await user.click(screen.getByTestId('bound-gift-collect'));
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    await user.click(await screen.findByTestId('thanks-open'));
    await user.click(screen.getByRole('button', { name: 'That was so thoughtful' }));
    await user.click(screen.getByTestId('thanks-send'));
    expect(await screen.findByTestId('thanks-sent')).toBeInTheDocument();
    expect(requestsOf(api).filter((r) => r.key === COLLECT || r.key === REPLY_POST)).toHaveLength(2);
  });
});

describe('the session and the wallet under the private page (rules G8, G5; checks B-9, B-10)', () => {
  it('B-9: a sign-in that expired before collecting asks to sign in again, books nothing, and returns to the same gift', async () => {
    act(() => signInHost(GUEST_A));
    const api = mockApi({
      [VIEW]: { body: issued },
      [COLLECT]: [{ status: 401, body: { error: 'sign_in_required', message: 'Sign in with the wallet this gift was sent to.' } }, { body: collected(queued()) }],
    });
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId('bound-gift-collect'));

    // The refused session is gone, and with it everything private.
    const page = await screen.findByTestId('bound-gift-generic');
    expect(getSessionToken()).toBeNull();
    expect(screen.getByTestId('bound-gift-signin-again')).toHaveTextContent('Your sign-in has ended. Sign in again to come back to this gift.');
    expect(page).toHaveTextContent('A gift is waiting.');
    expectNothingPrivate();

    // She signs in again (the same wallet): the same gift, and one collection.
    act(() => void setSessionToken(fakeSessionToken(GUEST_A)));
    await user.click(await screen.findByTestId('bound-gift-collect'));
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'queued');
    expect(requestsOf(api).filter((r) => r.key === COLLECT)).toHaveLength(2);
    expect(requestsOf(api).filter((r) => r.key === VIEW)).toHaveLength(2);
  });

  it('B-10: the wallet changes while the private page is open: the private content is gone at once', async () => {
    act(() => signInHost(GUEST_A));
    mockApi({ [VIEW]: [{ body: issued }, { body: GENERIC }] });
    open();
    expect(await screen.findByText(`${SENDER} sent you a gift.`)).toBeInTheDocument();
    // Another account is picked in the wallet app. No waiting: the very next thing on screen is the generic page.
    act(() => useWalletStore.setState({ connected: true, publicKey: GUEST_B }));
    expect(screen.getByTestId('bound-gift-generic')).toBeInTheDocument();
    expectNothingPrivate();
    expect(getSessionToken()).toBeNull();
  });

  it('B-10: a sign-out in this tab removes the private content at once', async () => {
    act(() => signInHost(GUEST_A));
    mockApi({ [VIEW]: { body: collected(confirmed()) }, [REPLY_GET]: { body: { senderName: SENDER, reply: null } } });
    open();
    expect(await screen.findByTestId('claim-receipt')).toBeInTheDocument();
    act(() => signOutHost());
    expect(screen.getByTestId('bound-gift-generic')).toBeInTheDocument();
    expectNothingPrivate();
  });

  it('B-10: a sign-out in another tab of this browser removes the private content at once', async () => {
    act(() => signInHost(GUEST_A));
    mockApi({ [VIEW]: { body: issued } });
    open();
    expect(await screen.findByText(`${SENDER} sent you a gift.`)).toBeInTheDocument();
    act(() => {
      localStorage.removeItem('auth_token'); // what the other tab did
      window.dispatchEvent(new StorageEvent('storage', { key: 'auth_token' }));
    });
    expect(screen.getByTestId('bound-gift-generic')).toBeInTheDocument();
    expectNothingPrivate();
  });

  it('an answer that arrives after the wallet changed is not shown', async () => {
    act(() => signInHost(GUEST_A));
    let answer: (response: Response) => void = () => {};
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const path = new URL(String(input), 'http://localhost').pathname;
      if (path === '/api/qr/settings') return Promise.resolve(new Response(JSON.stringify(TEST_SETTINGS), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      if (path.endsWith('/reply')) return Promise.resolve(new Response('{}', { status: 409 }));
      return new Promise<Response>((resolve) => {
        answer = resolve;
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    open();
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/api/bound-gifts/'))).toBe(true));
    act(() => signOutHost());
    expect(await screen.findByTestId('bound-gift-generic')).toBeInTheDocument();
    await act(async () => {
      answer(new Response(JSON.stringify(issued), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      await new Promise((done) => setTimeout(done, 20));
    });
    expect(screen.getByTestId('bound-gift-generic')).toBeInTheDocument();
    expectNothingPrivate();
  });
});

describe('how often the page looks for the receipt (the route allows 30 looks in 5 minutes for each address)', () => {
  /** Looks made in the first `forMs` after polling starts. */
  const looks = (collectedHere: boolean, focused: boolean, forMs = 300_000) => {
    let at = 0;
    let count = 0;
    for (;;) {
      const wait = nextLookMs(at, collectedHere, focused);
      if (wait === false || at + wait > forMs) return count;
      at += wait;
      count += 1;
    }
  };

  it('a tab in use that just collected, plus a second tab left open, plus the first reads and a few reloads stay under the limit', () => {
    const inUse = looks(true, true);
    const leftOpen = looks(false, false);
    expect(inUse).toBeLessThanOrEqual(18);
    expect(leftOpen).toBeLessThanOrEqual(5);
    // Each tab's first read, the looks, and room for four reloads.
    expect(2 + inUse + leftOpen + 4).toBeLessThanOrEqual(30);
  });

  it('starts close together after a collection (the payment is usually confirmed within seconds), then spreads out, then stops', () => {
    expect(nextLookMs(0, true, true)).toBe(2000);
    expect(nextLookMs(0, false, true)).toBe(4000);
    expect(nextLookMs(120_000, true, true)).toBe(30_000);
    expect(nextLookMs(120_000, true, false)).toBe(60_000);
    expect(nextLookMs(10 * 60_000, true, true)).toBe(false);
  });
});

describe('when the server asks the page to wait (429)', () => {
  it('waits for the time the server names and says so, instead of asking again', async () => {
    act(() => signInHost(GUEST_A));
    const api = mockApi({ [VIEW]: { status: 429, headers: { 'Retry-After': '120' }, body: { error: 'rate_limited' } } });
    open();
    expect(await screen.findByTestId('bound-gift-held')).toHaveTextContent('This page was opened too often in a short time, so it is waiting a little.');
    await new Promise((done) => setTimeout(done, 100));
    expect(requestsOf(api).filter((r) => r.key === VIEW)).toHaveLength(1);
    expectNothingPrivate();
  });
});
