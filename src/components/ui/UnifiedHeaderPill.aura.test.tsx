/**
 * The clover in the header and its Aura panel (S24): what GET /api/aura says about the signed-in wallet, the
 * designs it unlocks with their thresholds, and nothing the server does not send. Checks H-4 and H-5.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocation } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { act, cleanup, fireEvent, makeQueryClient, render, screen, waitFor, within } from '@/test-utils';
import { GUEST_A, HOST, mockApi, requestsOf } from '@/test/apiMocks';
import { fakeSessionToken, makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import { clearSessionToken, onSessionLost, setSessionToken } from '@/lib/session';
import { dropWalletQueries } from '@/lib/walletScopeCache';
import { useWalletStore } from '@/stores/useWalletStore';
import { UnifiedHeaderPill } from './UnifiedHeaderPill';

const login = vi.hoisted(() => vi.fn());
vi.mock('@/lib/auth', () => ({ loginWithWallet: login }));
vi.mock('@/hooks/usePrices', () => ({
  usePrices: () => ({ isLoading: false, isError: false, prices: [], network: null, note: null, priceOf: () => undefined }),
}));
vi.mock('@/hooks/useNotifications', () => ({
  useNotifications: () => ({ summary: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] } }),
}));
vi.mock('@/hooks/useBalances', () => ({ useBalances: () => ({ xlm: '45', balances: [], loading: false }) }));

const Where = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
};
const pill = (wallet: string | null, onConnect = vi.fn()) => (
  <>
    <UnifiedHeaderPill wallet={wallet ? { publicKey: wallet, connected: true } : null} onConnect={onConnect} onDisconnect={vi.fn()} />
    <Where />
  </>
);
const clover = () => screen.getByRole('button', { name: /^Aura Points/ });
const panel = () => screen.getByRole('region', { name: 'Aura Points' });
const noPanel = () => expect(screen.queryByRole('region', { name: 'Aura Points' })).toBeNull();
/** The panel's designs, as "name | what it says". */
const designs = () =>
  within(panel())
    .getAllByTestId('aura-design')
    .map((link) => link.getAttribute('aria-label'));

/** A signed-in host with this many delivered gifts, the clover pressed. */
async function openAt(gifts: number) {
  const api = mockApi({ 'GET /api/aura': { body: makeAura(gifts) } });
  signInHost();
  const queryClient = makeQueryClient();
  const view = render(pill(HOST), { queryClient });
  await screen.findByTestId('aura-points');
  const user = userEvent.setup();
  await user.click(clover());
  return { ...view, api, user, queryClient };
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  signOutHost();
  login.mockReset();
  vi.unstubAllGlobals();
});

describe('the Aura panel', () => {
  it('opens from the clover: a new sender reads 0 points, no gift delivered, and Holo Blue as the first unlock with 10 to go', async () => {
    const { user } = await openAt(0);
    expect(clover()).toHaveAttribute('aria-expanded', 'true');
    expect(within(panel()).getByRole('heading', { name: 'Aura Points' })).toBeVisible();
    expect(within(panel()).getByTestId('aura-panel-points')).toHaveTextContent(/^0 AP$/);
    expect(within(panel()).getByTestId('aura-panel-gifts')).toHaveTextContent(/^0 gifts delivered$/);
    const next = within(panel()).getByTestId('aura-panel-next');
    expect(next).toHaveTextContent('Next unlock: Holo Blue at 10 AP, 10 to go');
    expect(next).toHaveAttribute('href', '/skins?reward=holoBlue');
    const meter = within(panel()).getByRole('progressbar', { name: 'Progress to Holo Blue' });
    expect([meter.getAttribute('aria-valuenow'), meter.getAttribute('aria-valuemax')]).toEqual(['0', '10']);
    await user.click(clover());
    noPanel();
    expect(clover()).toHaveAttribute('aria-expanded', 'false');
  });

  it('lists every design that needs points, lowest threshold first, each leading to that design in the studio page', async () => {
    await openAt(1);
    expect(within(panel()).getByTestId('aura-panel-points')).toHaveTextContent(/^10 AP$/);
    expect(within(panel()).getByTestId('aura-panel-gifts')).toHaveTextContent(/^1 gift delivered$/);
    expect(designs()).toEqual([
      'Holo Blue: Unlocked at 10 AP',
      'Cameo: Unlocks at 30 AP: 20 to go',
      'Emerald: Unlocks at 50 AP: 40 to go',
      'Sunset: Unlocks at 50 AP: 40 to go',
      'Starlight: Unlocks at 70 AP: 60 to go',
      'Aurora: Unlocks at 100 AP: 90 to go',
      'Solar Flare: Unlocks at 250 AP: 240 to go',
      'Lumen Beam: Unlocks at 500 AP: 490 to go',
      'Obsidian Gold: Unlocks at 1000 AP: 990 to go',
    ]);
    const [first, second] = within(panel()).getAllByTestId('aura-design');
    expect(first).toHaveTextContent('Unlocked');
    expect(first).toHaveAttribute('data-unlocked', 'true');
    expect(second).toHaveTextContent('30 AP');
    expect(second).toHaveAttribute('data-unlocked', 'false');
    expect(second).toHaveAttribute('href', '/skins?reward=cameo');
  });

  it('goes to the design that was pressed and closes', async () => {
    const { user } = await openAt(1);
    await user.click(within(panel()).getByRole('link', { name: /^Cameo/ }));
    expect(screen.getByTestId('where')).toHaveTextContent('/skins?reward=cameo');
    noPanel();
  });

  it('with every design unlocked says so, and offers no next unlock', async () => {
    await openAt(100);
    expect(within(panel()).getByTestId('aura-panel-next')).toHaveTextContent('Every skin is unlocked');
    expect(within(panel()).queryByRole('progressbar')).toBeNull();
    expect(within(panel()).getByTestId('aura-panel-next').tagName).not.toBe('A');
  });

  it('shows only what the server sends: no recent deliveries, and one read of GET /api/aura for the chip and the panel', async () => {
    const { api } = await openAt(3);
    expect(panel()).not.toHaveTextContent(/recent/i);
    expect(requestsOf(api).map((r) => r.key)).toEqual(['GET /api/aura']);
    expect(panel()).toHaveTextContent('You earn 10 Aura Points for each gift that reaches someone else, confirmed on Stellar.');
  });

  it('is reached and left with the keyboard: focus goes into it, Escape and Close give it back to the clover', async () => {
    const { user } = await openAt(1);
    expect(panel()).toHaveFocus();
    await user.tab();
    expect(within(panel()).getByRole('button', { name: 'Close Aura Points' })).toHaveFocus();
    await user.keyboard('{Escape}');
    noPanel();
    expect(clover()).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(panel()).toHaveFocus();
    await user.click(within(panel()).getByRole('button', { name: 'Close Aura Points' }));
    noPanel();
    expect(clover()).toHaveFocus();
  });

  it('is one panel among the others: the bell takes its place, a press outside closes it', async () => {
    const { user } = await openAt(1);
    await user.click(screen.getByRole('button', { name: /^Notifications, / }));
    noPanel();
    expect(screen.getByRole('region', { name: 'Notifications' })).toBeVisible();
    await user.click(clover());
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull();
    expect(panel()).toBeVisible();
    fireEvent.mouseDown(document.body);
    noPanel();
  });
});

describe('whose points the panel shows', () => {
  it('signed out, the clover is the existing Connect: no panel and no number', async () => {
    mockApi({});
    const onConnect = vi.fn();
    render(pill(null, onConnect));
    await userEvent.click(screen.getByRole('button', { name: 'Rewards. Connect a wallet to see your Aura Points' }));
    expect(onConnect).toHaveBeenCalledTimes(1);
    noPanel();
  });

  it('a session that ends with the panel open takes the points away at once and offers the existing sign-in; signed in again, they are back', async () => {
    const { user, queryClient, rerender } = await openAt(1);
    // As in the app: what the session loaded is dropped (App.tsx), and the bell, which follows the session, draws the pill again.
    const stop = onSessionLost(() => dropWalletQueries(queryClient));
    act(() => clearSessionToken());
    rerender(pill(HOST));
    stop();
    const signIn = await within(panel()).findByRole('button', { name: 'Rewards. Sign in to see your Aura Points' });
    expect(panel()).not.toHaveTextContent(/\d+ AP|delivered/);
    expect(within(panel()).queryAllByTestId('aura-design')).toEqual([]);
    login.mockResolvedValue({ token: fakeSessionToken(), publicKey: HOST });
    await user.click(signIn);
    expect(login).toHaveBeenCalledTimes(1);
    expect(await within(panel()).findByTestId('aura-panel-points')).toHaveTextContent(/^10 AP$/);
    expect(screen.queryByRole('button', { name: /Sign in to see your Aura Points/ })).toBeNull();
  });

  it('after a wallet switch shows the other wallet its own points, never the first wallet\'s', async () => {
    const { rerender } = await openAt(3);
    expect(within(panel()).getByTestId('aura-panel-points')).toHaveTextContent('30 AP');
    mockApi({ 'GET /api/aura': { body: makeAura(0, GUEST_A) } });
    act(() => {
      setSessionToken(fakeSessionToken(GUEST_A));
      useWalletStore.setState({ publicKey: GUEST_A });
    });
    rerender(pill(GUEST_A));
    expect(screen.queryByText(/3 gifts/)).toBeNull();
    await waitFor(() => expect(within(panel()).getByTestId('aura-panel-points')).toHaveTextContent(/^0 AP$/));
    expect(within(panel()).getByTestId('aura-panel-gifts')).toHaveTextContent('0 gifts delivered');
  });

  it('while the points are read says so, and when they cannot be read says that and offers another try', async () => {
    let answer: (body: unknown) => void = () => {};
    mockApi({ 'GET /api/aura': [{ status: 500, body: { error: 'internal_server_error' } }, { body: makeAura(1) }] });
    const real = globalThis.fetch;
    let first = true;
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      if (first && String(args[0]).includes('/api/aura')) {
        first = false;
        await new Promise((go) => (answer = go));
      }
      return real(...args);
    });
    signInHost();
    render(pill(HOST));
    const user = userEvent.setup();
    await user.click(clover());
    expect(within(panel()).getByRole('status')).toHaveTextContent('Checking your Aura Points…');
    await act(async () => answer(null));
    expect(await within(panel()).findByText('Aura Points are unavailable right now.')).toBeVisible();
    await user.click(within(panel()).getByRole('button', { name: 'Try again' }));
    expect(await within(panel()).findByTestId('aura-panel-points')).toHaveTextContent('10 AP');
  });
});
