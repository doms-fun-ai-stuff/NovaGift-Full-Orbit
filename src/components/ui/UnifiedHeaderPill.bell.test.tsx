/**
 * The bell in the header pill: review correction (b) (items operable by keyboard, a way to every
 * thank-you) and the bell-and-session item (probe defects 3, 5, 6; first-time-user D13).
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@/test-utils';
import { mockApi } from '@/test/apiMocks';
import { UnifiedHeaderPill } from './UnifiedHeaderPill';

type Item = { id: string; type: string; title: string; message: string; timestamp: number; read: boolean };
const bell = vi.hoisted(() => ({
  state: {
    summary: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] as unknown[] },
    access: 'signed-in' as 'signed-in' | 'signing-in' | 'signed-out',
    ready: true as boolean | undefined,
    error: null as string | null,
    signIn: vi.fn(async () => undefined),
    markAsRead: vi.fn(),
    markAllAsRead: vi.fn(),
    refetch: vi.fn(),
  },
  wallets: [] as Array<string | null>,
}));
vi.mock('@/hooks/useNotifications', () => ({
  useNotifications: (wallet: string | null) => {
    bell.wallets.push(wallet);
    return bell.state;
  },
}));
const elsewhere = vi.hoisted(() => ({ value: false }));
vi.mock('@/lib/walletScope', async (original) => ({ ...(await original<typeof import('@/lib/walletScope')>()), useSignedOutElsewhere: () => elsewhere.value }));
vi.mock('@/hooks/usePrices', () => ({
  usePrices: () => ({ isLoading: false, isError: false, prices: [], network: null, note: null, priceOf: () => undefined }),
}));
vi.mock('@/hooks/useBalances', () => ({ useBalances: () => ({ xlm: '45', balances: [], loading: false }) }));

const WALLET = { connected: true, publicKey: 'GTESTWALLETFIXTURE' };
const thankYou = (n: number, read = false): Item => ({ id: `ty${n}`, type: 'thank_you', title: 'Thank-you', message: 'You received a thank-you', timestamp: n, read });
const other = (n: number): Item => ({ id: `sys${n}`, type: 'system', title: 'Welcome', message: 'Your account is ready', timestamp: n, read: false });
const show = (wallet: typeof WALLET | null = WALLET) => render(<UnifiedHeaderPill wallet={wallet} onConnect={vi.fn()} onDisconnect={vi.fn()} />);
const openBell = () => fireEvent.click(screen.getByRole('button', { name: /^Notifications, / }));
const set = (over: Partial<typeof bell.state>) => Object.assign(bell.state, over);
const withItems = (items: Item[], totalUnread = items.filter((i) => !i.read).length) =>
  set({ access: 'signed-in', summary: { totalUnread, pendingEnvelopes: 0, recentNotifications: items } });

beforeEach(() => {
  elsewhere.value = false;
  mockApi({});
  bell.wallets.length = 0;
  set({ access: 'signed-in', ready: true, error: null, summary: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] } });
  bell.state.signIn = vi.fn(async () => undefined);
  bell.state.markAsRead = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('reads the bell for the connected wallet, so it follows the wallet', () => {
  const { rerender } = show();
  expect(bell.wallets.at(-1)).toBe(WALLET.publicKey);
  rerender(<UnifiedHeaderPill wallet={null} onConnect={vi.fn()} onDisconnect={vi.fn()} />);
  expect(bell.wallets.at(-1)).toBeNull();
});

it('signed out: says so and offers "Sign in to see notifications"; never "No notifications yet"', async () => {
  set({ access: 'signed-out' });
  show();
  expect(screen.getByRole('button', { name: 'Notifications, signed out' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /unread/ })).toBeNull(); // no count is claimed for someone signed out
  openBell();
  const panel = screen.getByTestId('bell-signed-out');
  expect(panel).toHaveTextContent('You are signed out.');
  expect(screen.queryByText('No notifications yet')).toBeNull();
  expect(screen.queryByText('Your updates will appear here')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Mark all read' })).toBeNull();

  fireEvent.click(within(panel).getByRole('button', { name: 'Sign in to see notifications' }));
  await waitFor(() => expect(bell.state.signIn).toHaveBeenCalledTimes(1));
});

it('signed out with no wallet connected: the same, and the sign-in is the existing one (it connects first)', () => {
  set({ access: 'signed-out' });
  show(null);
  openBell();
  expect(screen.getByRole('button', { name: 'Sign in to see notifications' })).toBeEnabled();
  expect(screen.queryByText('No notifications yet')).toBeNull();
});

it('a sign-in that fails or is declined says so and can be tried again', async () => {
  set({ access: 'signed-out' });
  bell.state.signIn = vi.fn(async () => {
    throw new Error('declined');
  });
  show();
  openBell();
  fireEvent.click(screen.getByRole('button', { name: 'Sign in to see notifications' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not sign in. Approve the request in your wallet and try again.');
  expect(screen.getByRole('button', { name: 'Sign in to see notifications' })).toBeEnabled();
});

it('while it signs in by itself, says "Signing in…", not "No notifications yet"', () => {
  set({ access: 'signing-in' });
  show();
  openBell();
  expect(screen.getByTestId('bell-signed-out')).toHaveTextContent('Signing in…');
  expect(screen.queryByText('No notifications yet')).toBeNull();
});

it('signed in with nothing to show: only then "No notifications yet"', () => {
  show();
  expect(screen.getByRole('button', { name: 'Notifications, 0 unread' })).toBeVisible();
  openBell();
  expect(screen.getByText('No notifications yet')).toBeVisible();
  expect(screen.queryByTestId('bell-signed-out')).toBeNull();
});

it('signed in, the first answer still on its way: "Checking for notifications…", no count, never "No notifications yet"', () => {
  set({ access: 'signed-in', ready: false });
  show();
  expect(screen.getByRole('button', { name: 'Notifications, checking' })).toBeVisible();
  expect(screen.queryByRole('button', { name: /unread/ })).toBeNull();
  openBell();
  expect(screen.getByTestId('bell-checking')).toHaveTextContent('Checking for notifications…');
  expect(screen.queryByText('No notifications yet')).toBeNull();
});

it('signed in, the read failed and nothing is known: says it could not be loaded, never "No notifications yet"', () => {
  set({ access: 'signed-in', ready: false, error: 'Failed to load notifications' });
  show();
  expect(screen.getByRole('button', { name: 'Notifications, not loaded' })).toBeVisible();
  openBell();
  expect(screen.getByTestId('bell-checking')).toHaveTextContent('Notifications could not be loaded. They are read again every 30 seconds.');
  expect(screen.queryByText('No notifications yet')).toBeNull();
});

it('a caller that does not say whether it is ready is treated as ready (older mocks)', () => {
  set({ access: 'signed-in', ready: undefined });
  show();
  openBell();
  expect(screen.getByText('No notifications yet')).toBeVisible();
});

it('each item is a real button: Tab reaches it and Enter opens the thank-you', async () => {
  withItems([thankYou(1), thankYou(2, true), other(3)]);
  const user = userEvent.setup();
  show();
  openBell();
  const items = screen.getAllByTestId('bell-item');
  expect(items).toHaveLength(3);
  for (const item of items) {
    expect(item.tagName).toBe('BUTTON');
    expect(item).toHaveAttribute('type', 'button');
  }
  expect(items[0]).toHaveAccessibleName(/Thank-you/);
  expect(items[0]).toHaveAccessibleName(/You received a thank-you/);
  expect(items[0]).toHaveAccessibleName(/unread/);
  expect(items[1]).not.toHaveAccessibleName(/unread/);

  screen.getByRole('button', { name: /^Notifications, / }).focus();
  // Tab from the bell reaches the first item without a mouse (the wallet switch sits between in the page).
  for (let presses = 0; presses < 12 && document.activeElement !== items[0]; presses += 1) await user.tab();
  expect(items[0]).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(await screen.findByTestId('thank-you-detail')).toBeVisible();
  expect(bell.state.markAsRead).not.toHaveBeenCalled(); // a thank-you is marked read by opening it, on the server
});

it('opening the bell moves focus into its panel, so the next Tab is the first item however long the page is; Escape returns to the bell', async () => {
  // Found in the real browser: the panel is attached at the end of the page, so Tab from the bell
  // walked through every control of the page (49 on the front door) before it reached an item.
  withItems([thankYou(1), thankYou(2, true)]);
  const user = userEvent.setup();
  render(
    <>
      <UnifiedHeaderPill wallet={WALLET} onConnect={vi.fn()} onDisconnect={vi.fn()} />
      {Array.from({ length: 20 }, (_, i) => <button key={i} type="button">Page control {i}</button>)}
    </>,
  );
  const bellButton = screen.getByRole('button', { name: /^Notifications, / });
  bellButton.focus();
  await user.keyboard('{Enter}');
  const panel = screen.getByRole('region', { name: 'Notifications' });
  expect(panel).toHaveFocus();
  // The panel's own controls come next: "Mark all read" (something is unread), then the first item.
  await user.tab();
  expect(screen.getByRole('button', { name: 'Mark all read' })).toHaveFocus();
  await user.tab();
  expect(screen.getAllByTestId('bell-item')[0]).toHaveFocus();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull();
  expect(bellButton).toHaveFocus();
});

it('Escape on an open thank-you closes the thank-you only: the bell stays, focus is back on the item; a second Escape closes the bell', async () => {
  withItems([thankYou(1)]);
  const user = userEvent.setup();
  show();
  const bellButton = screen.getByRole('button', { name: /^Notifications, / });
  bellButton.focus();
  await user.keyboard('{Enter}');
  const item = screen.getByTestId('bell-item');
  item.focus();
  await user.keyboard('{Enter}');
  expect(await screen.findByTestId('thank-you-detail')).toBeVisible();
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByTestId('thank-you-detail')).toBeNull());
  // The person is back where they were: in the list, on the item they opened.
  expect(screen.getByTestId('bell-item')).toBeVisible();
  await waitFor(() => expect(screen.getByTestId('bell-item')).toHaveFocus());
  await user.keyboard('{Escape}');
  expect(screen.queryByTestId('bell-item')).toBeNull();
  expect(bellButton).toHaveFocus();
});

it('a thank-you closed after the bell itself has closed puts focus on the bell, not nowhere', async () => {
  withItems([thankYou(1)]);
  const user = userEvent.setup();
  show();
  const bellButton = screen.getByRole('button', { name: /^Notifications, / });
  await user.click(bellButton);
  await user.click(screen.getByTestId('bell-item'));
  const dialog = await screen.findByTestId('thank-you-detail');
  // A press inside the dialog is a press outside the bell's panel, which closes the panel under it.
  await user.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]);
  await waitFor(() => expect(screen.queryByTestId('thank-you-detail')).toBeNull());
  expect(screen.queryByTestId('bell-item')).toBeNull();
  await waitFor(() => expect(bellButton).toHaveFocus());
});

it('Escape with focus somewhere else on the page closes the bell and leaves focus where it was', async () => {
  withItems([thankYou(1)]);
  const user = userEvent.setup();
  render(
    <>
      <UnifiedHeaderPill wallet={WALLET} onConnect={vi.fn()} onDisconnect={vi.fn()} />
      <button type="button">Page control</button>
    </>,
  );
  openBell();
  const elsewhere = screen.getByRole('button', { name: 'Page control' });
  elsewhere.focus();
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull();
  expect(elsewhere).toHaveFocus();
});

// Reported in the first probe: several thank-yous were identical lines with nothing to tell them apart.
it('each item says when it arrived; one without a usable time says nothing rather than a wrong date', () => {
  const at = Date.UTC(2026, 11, 22, 15, 0, 0);
  withItems([{ ...thankYou(1), timestamp: at }, { ...thankYou(2), timestamp: 0 }]);
  show();
  openBell();
  const [dated, undated] = screen.getAllByTestId('bell-item');
  expect(dated.querySelector('time')).toHaveAttribute('datetime', '2026-12-22T15:00:00.000Z');
  expect(dated.querySelector('time')?.textContent).toMatch(/2026|December|Dec/);
  expect(undated.querySelector('time')).toBeNull();
});

it('Space works too, and an ordinary item is marked read', async () => {
  withItems([other(1)]);
  const user = userEvent.setup();
  show();
  openBell();
  screen.getByTestId('bell-item').focus();
  await user.keyboard(' ');
  expect(bell.state.markAsRead).toHaveBeenCalledWith('sys1');
  expect(screen.queryByTestId('thank-you-detail')).toBeNull();
});

it('lists five items and always offers the way to every thank-you', () => {
  withItems([other(1), other(2), other(3), other(4), other(5), thankYou(6)], 6);
  show();
  openBell();
  expect(screen.getAllByTestId('bell-item')).toHaveLength(5);
  expect(screen.queryByText('You received a thank-you')).toBeNull(); // the sixth, older item is not in the bell
  const all = screen.getByRole('link', { name: 'All thank-yous' });
  expect(all).toHaveAttribute('href', '/activity#thank-yous');
});

it('offers the way to every thank-you even when the bell is empty, but not to someone signed out', () => {
  const { unmount } = show();
  openBell();
  expect(screen.getByRole('link', { name: 'All thank-yous' })).toBeVisible();
  unmount();
  set({ access: 'signed-out' });
  show();
  openBell();
  expect(screen.queryByRole('link', { name: 'All thank-yous' })).toBeNull();
});

it('signed out because of another tab: the bell panel says why; after this tab\'s own sign-out it does not', () => {
  set({ access: 'signed-out' });
  const first = show(null);
  openBell();
  expect(screen.getByTestId('bell-signed-out')).toHaveTextContent('You are signed out.');
  expect(screen.queryByTestId('bell-signed-out-why')).toBeNull();
  first.unmount();

  elsewhere.value = true;
  show(null);
  openBell();
  expect(screen.getByTestId('bell-signed-out-why')).toHaveTextContent('You signed out, or changed wallet, in another tab.');
  expect(screen.getByRole('button', { name: 'Sign in to see notifications' })).toBeVisible();
});
