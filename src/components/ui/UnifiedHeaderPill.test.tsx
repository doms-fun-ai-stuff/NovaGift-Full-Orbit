import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@/test-utils';
import { HOST, mockApi } from '@/test/apiMocks';
import { makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import { useWalletStore } from '@/stores/useWalletStore';
import { UnifiedHeaderPill } from './UnifiedHeaderPill';

vi.mock('@/hooks/usePrices', () => ({
  usePrices: () => ({ isLoading: false, isError: false, prices: [], network: null, note: null, priceOf: () => undefined }),
}));
vi.mock('@/hooks/useNotifications', () => ({
  useNotifications: () => ({
    summary: { totalUnread: 2, pendingEnvelopes: 0, recentNotifications: [] },
  }),
}));
vi.mock('@/hooks/useBalances', () => ({
  useBalances: () => ({ xlm: '45.1234567', balances: [], loading: false }),
}));

const button = (name: string | RegExp) => screen.getByRole('button', { name });

it('uses the wallet connection state and prevents reconnecting while the picker is open', () => {
  const actions = { onConnect: vi.fn(), onDisconnect: vi.fn() };
  const { rerender } = render(<UnifiedHeaderPill {...actions} wallet={null} />);
  expect(button(/XLM price/)).toHaveTextContent('unavailable');
  expect(button('Notifications, 2 unread')).toHaveTextContent('2');
  fireEvent.click(button('Connect wallet'));
  rerender(<UnifiedHeaderPill {...actions} wallet={null} connecting />);
  expect(button('Connecting wallet')).toBeDisabled();
  fireEvent.click(button('Connecting wallet'));
  expect(actions.onConnect).toHaveBeenCalledTimes(1);

  const wallet = { connected: true, publicKey: 'GTESTWALLETFIXTURE' };
  rerender(<UnifiedHeaderPill {...actions} wallet={wallet} />);
  expect(button('Disconnect wallet').querySelector('.nova-power')).toHaveAttribute(
    'data-connected',
    'true'
  );
  expect(screen.queryByText('45.1234567')).toBeNull();
  fireEvent.click(button('Balance'));
  expect(screen.getByText('45.1234567')).toBeVisible();
  expect(button(/Copy wallet address/)).toHaveTextContent('GTES...TURE');
  fireEvent.click(button('Disconnect wallet'));
  expect(actions.onDisconnect).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('45.1234567')).toBeNull();
});

it('keeps balances private when disconnected even if the previous result is still cached', () => {
  const onConnect = vi.fn();
  render(<UnifiedHeaderPill wallet={null} onConnect={onConnect} onDisconnect={vi.fn()} />);
  fireEvent.click(button('Balance'));
  expect(screen.getByText('Connect your wallet to see your balances.')).toBeVisible();
  expect(screen.queryByText('45.1234567')).toBeNull();
  expect(screen.queryByText(/Copy wallet address/)).toBeNull();
  expect(onConnect).not.toHaveBeenCalled();
});

describe('Aura Points in the pill', () => {
  const host = { connected: true, publicKey: HOST };
  afterEach(() => {
    cleanup();
    signOutHost();
    vi.unstubAllGlobals();
  });

  it('invites a signed-out visitor to connect instead of showing a number', () => {
    const onConnect = vi.fn();
    render(<UnifiedHeaderPill wallet={null} onConnect={onConnect} onDisconnect={vi.fn()} />);
    expect(screen.queryByTestId('aura-points')).toBeNull();
    expect(screen.getByTestId('aura-connect')).toHaveTextContent('Connect');
    fireEvent.click(screen.getByTestId('aura-connect'));
    expect(onConnect).toHaveBeenCalledTimes(1);
    fireEvent.click(button(/XLM price/));
    expect(screen.getByTestId('aura-detail')).toHaveTextContent('Connect your wallet to see your Aura Points.');
    expect(screen.queryByText(/on this device/)).toBeNull();
  });

  it('asks a connected wallet without a session to sign in', async () => {
    useWalletStore.setState(host);
    render(<UnifiedHeaderPill wallet={host} onConnect={vi.fn()} onDisconnect={vi.fn()} />);
    expect(await screen.findByTestId('aura-connect')).toHaveTextContent('Sign in');
    expect(screen.queryByTestId('aura-points')).toBeNull();
  });

  it("shows the server's points, gifts delivered and next unlock", async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(3) } });
    signInHost();
    render(<UnifiedHeaderPill wallet={host} onConnect={vi.fn()} onDisconnect={vi.fn()} />);
    expect(await screen.findByTestId('aura-points')).toHaveTextContent(/^30$/);
    expect(screen.getByTestId('aura-points').parentElement).toHaveTextContent('3 gifts');
    expect(screen.queryByTestId('aura-connect')).toBeNull();
    fireEvent.click(button(/XLM price/));
    expect(screen.getByTestId('aura-detail')).toHaveTextContent(
      'Aura Points 30 · 3 gifts delivered · Next unlock: Emerald at 50 AP, 20 to go'
    );
    expect(screen.getByTestId('aura-next-unlock')).toHaveTextContent('Next unlock: Emerald at 50 AP, 20 to go');
    expect(
      screen.getByText(/^You earn 10 Aura Points for each gift that reaches someone else, confirmed on Stellar\. Gifts to your own wallet do not count\. New points usually appear within a minute while this page is open\.$/)
    ).toBeVisible();
    expect(screen.queryByText(/on this device/)).toBeNull();
  });
});
