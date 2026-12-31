/**
 * The gift page under a change of wallet or session that never passes through "signed out" on screen (rule G5;
 * check B-10), and the presses on Collect that arrive before its answer (rule G7).
 *
 * The page keeps what it read apart for each wallet session in four places (src/pages/BoundGiftPage.tsx):
 *   K1  the part that holds the page's state is keyed by the wallet scope: another wallet mounts it afresh;
 *   K2  what was read is kept under the session's wallet and generation: another session reads its own;
 *   K3  nothing read counts as a gift without a wallet ("wallet &&");
 *   K4  an answer to Collect that arrives under another session than the one it was pressed under is dropped.
 * Each test below says which of them it holds. Every one was run with that condition taken out of the page and
 * seen failing (the E-*-mutant-*.log files of the evidence folder), then passing with the page as it is.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { confirmedPayout, GUEST_A, GUEST_B, TEST_SETTINGS } from '@/test/apiMocks';
import { fakeSessionToken, signInHost, signOutHost } from '@/test/auraFixture';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { ToastProvider } from '@/hooks/useToast';
import { clearSessionToken, sessionGeneration, setSessionToken } from '@/lib/session';
import { shortAddress } from '@/lib/stellarAddress';
import { watchWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { BoundGiftPage } from './BoundGiftPage';

// The page's sign-in control is Studio's own panel (tested with Studio); here it stands for "the way back in".
vi.mock('@/components/studio/ConnectWalletPanel', () => ({
  ConnectWalletPanel: () => (
    <button type="button" data-testid="connect-wallet">
      Sign in
    </button>
  ),
}));

const LOCATOR = '0123456789abcdef0123456789abcdef';
const VIEW = `GET /api/bound-gifts/${LOCATOR}`;
const COLLECT = `POST /api/bound-gifts/${LOCATOR}/collect`;
const NOTE = 'Thanks for being part of launch night.';
const SENDER = 'Jules (test persona)';
const GENERIC = { access: 'sign_in', message: 'A gift is waiting. Sign in with the wallet it was sent to.' };
/** The gift, bound to the first wallet (GUEST_A). The second wallet is GUEST_B. */
const issued = {
  access: 'recipient', status: 'ISSUED', amount: '3', assetCode: 'XLM', presentation: null, note: NOTE, senderName: SENDER, wallet: GUEST_A,
  network: 'Test SDF Network ; September 2015', expiresAt: '2026-12-30T12:00:00.000Z', canCollect: true, redeemedAt: null, payout: null, reply: null,
};
const collected = { ...issued, status: 'REDEEMED', canCollect: false, redeemedAt: '2026-12-24T10:00:00.000Z', payout: confirmedPayout({ kind: 'GIFT', destination: GUEST_A }) };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
/** An answer that is on its way until the test releases it. */
function onItsWay() {
  let release!: (response: Response) => void;
  const answer = new Promise<Response>((resolve) => {
    release = resolve;
  });
  return { answer, release };
}
type Call = { key: string; wallet: string | null };
/** The wallet a request's session belongs to (the token's subject), or null without one. */
function walletOf(init?: RequestInit): string | null {
  const bearer = (init?.headers as Record<string, string> | undefined)?.Authorization?.split(' ')[1];
  try {
    return bearer ? ((JSON.parse(atob(bearer.split('.')[1])) as { sub?: string }).sub ?? null) : null;
  } catch {
    return null;
  }
}
/** Answers the page's requests by what is asked and whose session asks; records every request to the bound-gift routes. */
function api(answer: (call: Call) => Response | Promise<Response> | undefined) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === '/api/qr/settings') return json(TEST_SETTINGS);
    if (path.endsWith('/reply')) return json({ error: 'gift_unavailable' }, 409);
    const call = { key: `${init?.method ?? 'GET'} ${path}`, wallet: walletOf(init) };
    calls.push(call);
    const response = await answer(call);
    if (!response) throw new Error(`Unexpected request: ${call.key}`);
    return response;
  }));
  return calls;
}
const asked = (calls: Call[], key: string, wallet?: string) => calls.filter((call) => call.key === key && (wallet === undefined || call.wallet === wallet)).length;

function open(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={[`/gift/${LOCATOR}`]}>
            <Routes>
              <Route path="/gift/:locator" element={<BoundGiftPage />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return client;
}
/** Everything the private view could show: none of it may be on screen. */
function expectNothingPrivate() {
  const text = document.body.textContent ?? '';
  for (const secret of [NOTE, SENDER, '3 XLM', GUEST_A, shortAddress(GUEST_A), 'Collect']) expect(text, secret).not.toContain(secret);
  expect(screen.queryByTestId('bound-gift-collect')).toBeNull();
  expect(screen.queryByTestId('claim-receipt')).toBeNull();
  expect(document.querySelector('.nv-stage')).toBeNull();
}
const giftOnScreen = () => screen.findByText(`${SENDER} sent you a gift.`);
/** True while the page waits for the answer to its own question, drawing nothing of any gift. */
const waiting = () => screen.getByRole('status').textContent === 'One moment…';
/**
 * Another wallet takes over this tab and is signed in within the same step, as when the wallet app moves to another
 * account whose sign-in is already there: the page is never drawn signed out in between.
 */
function takeOver(wallet: string) {
  let stored = false;
  act(() => {
    useWalletStore.setState({ connected: true, publicKey: wallet });
    stored = setSessionToken(fakeSessionToken(wallet));
  });
  expect(stored, 'the new wallet is signed in').toBe(true);
}
const settle = () => act(async () => void (await new Promise((done) => setTimeout(done, 30))));

beforeAll(() => watchWalletScope());
afterEach(() => {
  cleanup();
  act(() => signOutHost());
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('B-10: a second wallet signs in on the same tab, with no signed-out moment in between', () => {
  it('K2: while the first wallet\'s answer is still in the cache, nothing of its gift is drawn: not while the second wallet\'s answer is pending, not after it', async () => {
    act(() => signInHost(GUEST_A));
    const forSecond = onItsWay();
    const calls = api(({ key, wallet }) => (key !== VIEW ? undefined : wallet === GUEST_A ? json(issued) : forSecond.answer));
    const client = open();
    await giftOnScreen();
    const cachedForFirst = () => client.getQueryCache().findAll({ queryKey: ['bound-gift'] }).filter((query) => (query.state.data as { access?: string } | undefined)?.access === 'recipient').length;
    expect(cachedForFirst(), 'the first wallet\'s answer is in the cache').toBe(1);

    takeOver(GUEST_B);
    // The very next thing on screen: the page is asking for the second wallet, and draws nothing meanwhile.
    expectNothingPrivate();
    expect(waiting()).toBe(true);
    await waitFor(() => expect(asked(calls, VIEW, GUEST_B)).toBe(1));
    await settle();
    expect(cachedForFirst(), 'it is still in the cache, and still not drawn').toBe(1);
    expectNothingPrivate();
    expect(waiting()).toBe(true);

    await act(async () => forSecond.release(json(GENERIC)));
    expect(await screen.findByTestId('bound-gift-other-wallet')).toBeInTheDocument();
    expectNothingPrivate();
    expect(asked(calls, VIEW, GUEST_A), 'nothing more was asked with the first wallet\'s session').toBe(1);
  });

  it('K1 or K2 (either is enough): the first wallet\'s answer, still on its way when the second signs in, is not drawn when it arrives', async () => {
    act(() => signInHost(GUEST_A));
    const forFirst = onItsWay();
    const forSecond = onItsWay();
    const calls = api(({ key, wallet }) => (key !== VIEW ? undefined : wallet === GUEST_A ? forFirst.answer : forSecond.answer));
    open();
    await waitFor(() => expect(asked(calls, VIEW, GUEST_A)).toBe(1));

    takeOver(GUEST_B);
    expectNothingPrivate();
    // The second wallet's own question goes out with its own session; the first one's answer is not waited for in its place.
    await waitFor(() => expect(asked(calls, VIEW, GUEST_B)).toBe(1));

    await act(async () => forFirst.release(json(issued)));
    await settle();
    expectNothingPrivate();
    expect(waiting()).toBe(true);

    await act(async () => forSecond.release(json(GENERIC)));
    expect(await screen.findByTestId('bound-gift-other-wallet')).toBeInTheDocument();
    expectNothingPrivate();
  });

  it('K2 or K4 (either is enough): the first wallet\'s Collect, answered after the second signed in, draws no receipt and nothing of the gift', async () => {
    act(() => signInHost(GUEST_A));
    const booking = onItsWay();
    const calls = api(({ key, wallet }) => (key === COLLECT ? booking.answer : key === VIEW ? json(wallet === GUEST_A ? issued : GENERIC) : undefined));
    const user = userEvent.setup();
    open();
    await giftOnScreen();
    await user.click(screen.getByTestId('bound-gift-collect'));
    await waitFor(() => expect(asked(calls, COLLECT, GUEST_A)).toBe(1));

    takeOver(GUEST_B);
    expectNothingPrivate();
    expect(await screen.findByTestId('bound-gift-other-wallet')).toBeInTheDocument();

    // The server booked the first wallet's collection; its answer arrives in a tab that is now the second wallet's.
    await act(async () => booking.release(json(collected)));
    await settle();
    expectNothingPrivate();
    expect(screen.getByTestId('bound-gift-other-wallet')).toBeInTheDocument();
    expect(asked(calls, COLLECT), 'the second wallet collected nothing').toBe(1);
  });

  it('K1: the second wallet is not told that "your sign-in has ended": the sign-in that ended was the first wallet\'s', async () => {
    act(() => signInHost(GUEST_A));
    api(({ key, wallet }) => (key === VIEW ? json(wallet === GUEST_A ? issued : GENERIC) : undefined));
    open();
    await giftOnScreen();
    // The wallet app moves to another account. Its sign-in is not there yet.
    act(() => useWalletStore.setState({ connected: true, publicKey: GUEST_B }));
    expect(screen.getByTestId('bound-gift-generic')).toBeInTheDocument();
    expectNothingPrivate();
    expect(screen.queryByTestId('bound-gift-signin-again')).toBeNull();
    // The same wallet losing its sign-in, by contrast, is told so (B-9): shown here so that the absence above means something.
    cleanup();
    act(() => signInHost(GUEST_A));
    open();
    await giftOnScreen();
    act(() => clearSessionToken());
    expect(screen.getByTestId('bound-gift-signin-again')).toBeInTheDocument();
  });

  it('K1: what the page said to the first wallet is gone when that wallet returns after the second: a refusal of its Collect is not shown again', async () => {
    act(() => signInHost(GUEST_A));
    const calls = api(({ key, wallet }) => (key === COLLECT ? json({ error: 'horizon_unavailable', message: 'x' }, 503) : key === VIEW ? json(wallet === GUEST_A ? issued : GENERIC) : undefined));
    const user = userEvent.setup();
    open();
    await giftOnScreen();
    await user.click(screen.getByTestId('bound-gift-collect'));
    expect(await screen.findByTestId('bound-gift-problem')).toHaveTextContent('The Stellar network could not be reached to check your wallet.');

    takeOver(GUEST_B);
    expectNothingPrivate();
    expect(document.body.textContent).not.toContain('The Stellar network could not be reached');
    expect(await screen.findByTestId('bound-gift-other-wallet')).toBeInTheDocument();

    takeOver(GUEST_A);
    await giftOnScreen();
    expect(screen.queryByTestId('bound-gift-problem')).toBeNull();
    expect(screen.getByTestId('bound-gift-collect')).toBeEnabled();
    expect(asked(calls, VIEW, GUEST_A), 'the gift was read again for the returning wallet').toBe(2);
  });
});

describe('B-9 and B-10: the same wallet\'s session ends while its Collect is on its way (no wallet change: the page is not mounted afresh)', () => {
  it('K4: a booking answered after the session ended is not taken as this sign-in\'s; signed in again, the page reads the gift from the server', async () => {
    act(() => signInHost(GUEST_A));
    const booking = onItsWay();
    let booked = false;
    const calls = api(({ key }) => (key === COLLECT ? booking.answer : key === VIEW ? json(booked ? collected : issued) : undefined));
    const user = userEvent.setup();
    open();
    await giftOnScreen();
    await user.click(screen.getByTestId('bound-gift-collect'));
    await waitFor(() => expect(asked(calls, COLLECT)).toBe(1));

    act(() => clearSessionToken()); // the session ends; the wallet stays connected
    expect(screen.getByTestId('bound-gift-generic')).toBeInTheDocument();
    expectNothingPrivate();

    booked = true;
    await act(async () => booking.release(json(collected)));
    await settle();
    expectNothingPrivate();

    act(() => void setSessionToken(fakeSessionToken(GUEST_A)));
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    // The receipt is the server's answer to this sign-in. The page does not mark it as collected by this sign-in.
    expect(screen.queryByTestId('claim-success')).toBeNull();
    expect(asked(calls, VIEW), 'read once before, and once for the new sign-in').toBe(2);
    expect(asked(calls, COLLECT)).toBe(1);
  });

  it('K4: a refusal answered after the session ended is not shown to the next sign-in, and Collect works again', async () => {
    act(() => signInHost(GUEST_A));
    const refusal = onItsWay();
    let attempts = 0;
    const calls = api(({ key }) => {
      if (key === VIEW) return json(issued);
      if (key !== COLLECT) return undefined;
      attempts += 1;
      return attempts === 1 ? refusal.answer : json(collected);
    });
    const user = userEvent.setup();
    open();
    await giftOnScreen();
    await user.click(screen.getByTestId('bound-gift-collect'));
    await waitFor(() => expect(asked(calls, COLLECT)).toBe(1));

    act(() => clearSessionToken());
    expect(screen.getByTestId('bound-gift-generic')).toBeInTheDocument();
    await act(async () => refusal.release(json({ error: 'horizon_unavailable', message: 'x' }, 503)));
    await settle();
    expect(document.body.textContent).not.toContain('The Stellar network could not be reached');

    act(() => void setSessionToken(fakeSessionToken(GUEST_A)));
    await giftOnScreen();
    expect(screen.queryByTestId('bound-gift-problem')).toBeNull();
    await user.click(screen.getByTestId('bound-gift-collect'));
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    expect(asked(calls, COLLECT)).toBe(2);
  });
});

describe('signed out, with an answer held for no wallet', () => {
  it('K3, behind the page\'s first check ("no wallet: the generic page"): nothing of it is drawn. Either condition alone is enough; with both taken out this fails', async () => {
    const calls = api(() => undefined);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // No path of the page stores an answer without a wallet. This puts one there by hand, as if one had.
    client.setQueryData(['bound-gift', LOCATOR, null, sessionGeneration()], issued);
    open(client);
    expect(await screen.findByTestId('bound-gift-generic')).toHaveTextContent('A gift is waiting.');
    await settle();
    expectNothingPrivate();
    expect(calls).toEqual([]);
  });
});

describe('B-7: presses on Collect before its answer has arrived', () => {
  it('the button is held while the first press is on its way, a second press sends nothing, and the answer shows one receipt', async () => {
    act(() => signInHost(GUEST_A));
    const booking = onItsWay();
    const calls = api(({ key }) => (key === COLLECT ? booking.answer : key === VIEW ? json(issued) : undefined));
    const user = userEvent.setup();
    open();
    await giftOnScreen();
    await user.click(screen.getByTestId('bound-gift-collect'));
    await waitFor(() => expect(asked(calls, COLLECT)).toBe(1));
    // The answer is still on its way: the button says so and cannot be pressed.
    const held = screen.getByTestId('bound-gift-collect');
    expect(held).toBeDisabled();
    expect(held).toHaveTextContent('Collecting…');
    await user.click(held);
    await settle();
    expect(asked(calls, COLLECT), 'the second press sent nothing').toBe(1);

    await act(async () => booking.release(json(collected)));
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    expect(asked(calls, COLLECT)).toBe(1);
  });

  it('two presses that both land before the page has redrawn (the button is not held yet) send one request', async () => {
    act(() => signInHost(GUEST_A));
    const booking = onItsWay();
    const calls = api(({ key }) => (key === COLLECT ? booking.answer : key === VIEW ? json(issued) : undefined));
    open();
    await giftOnScreen();
    const button = screen.getByTestId('bound-gift-collect');
    // Both clicks are delivered within one step, before the page has drawn the held button.
    await act(async () => {
      button.click();
      button.click();
    });
    await settle();
    expect(asked(calls, COLLECT)).toBe(1);

    await act(async () => booking.release(json(collected)));
    expect(await screen.findByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
    expect(asked(calls, COLLECT)).toBe(1);
  });
});
