/**
 * A tab that another tab signed out says why. lib/walletScope knows whether this tab lost its wallet by its own
 * Disconnect or by following another tab; the bell, the list of thank-yous and Studio's sign-in panel show one
 * sentence for the second case, until a wallet is connected here again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, renderHook, screen } from '@/test-utils';
import { ConnectWalletPanel } from '@/components/studio/ConnectWalletPanel';
import { ThankYouList } from '@/components/thanks/ThankYouList';
import { setSessionToken } from '@/lib/session';
import { useSignedOutElsewhere, watchWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { GUEST_A, HOST, mockApi } from '@/test/apiMocks';
import { fakeSessionToken } from '@/test/auraFixture';

const WHY = 'You signed out, or changed wallet, in another tab.';
const SIGNAL = 'novagift.walletScope';
function fromAnotherTab(key: string, newValue: string | null) {
  if (newValue === null) localStorage.removeItem(key);
  else localStorage.setItem(key, newValue);
  window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
}
const announce = (wallet: string) => fromAnotherTab(SIGNAL, JSON.stringify({ wallet, at: Date.now(), id: Math.random() }));
const signOutInAnotherTab = () =>
  act(() => {
    fromAnotherTab('auth_token', null);
    announce('');
  });
const none = { connected: false, publicKey: '', walletType: undefined, accountUnconfirmed: false };
function connect(wallet: string) {
  useWalletStore.setState({ connected: true, publicKey: wallet, walletType: 'freighter', accountUnconfirmed: false });
  setSessionToken(fakeSessionToken(wallet));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  useWalletStore.setState(none);
  watchWalletScope();
  // The module remembers the last cause for as long as the tab lives: start each test after a Disconnect made here.
  useWalletStore.setState({ ...none, connected: true, publicKey: HOST });
  useWalletStore.setState(none);
  mockApi({ 'GET /api/notifications': { body: { ok: true, data: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] } } } });
});
afterEach(() => {
  cleanup();
  act(() => useWalletStore.setState(none));
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('signed out because of another tab', () => {
  it('is true after this tab followed a sign-out elsewhere, and false again once a wallet connects here', () => {
    connect(HOST);
    const { result } = renderHook(() => useSignedOutElsewhere());
    expect(result.current).toBe(false);
    signOutInAnotherTab();
    expect(result.current).toBe(true);
    act(() => connect(HOST));
    expect(result.current).toBe(false);
  });

  it('is true after another wallet took over in another tab', () => {
    connect(HOST);
    const { result } = renderHook(() => useSignedOutElsewhere());
    act(() => {
      fromAnotherTab('auth_token', fakeSessionToken(GUEST_A));
      announce(GUEST_A);
    });
    expect(useWalletStore.getState().connected).toBe(false);
    expect(result.current).toBe(true);
  });

  it('is false after the person disconnected in this tab, and for a tab that never had a wallet', () => {
    const { result } = renderHook(() => useSignedOutElsewhere());
    signOutInAnotherTab(); // nothing was connected here: nothing happened to this tab
    expect(result.current).toBe(false);
    act(() => connect(HOST));
    act(() => useWalletStore.setState(none)); // this tab's own Disconnect
    expect(result.current).toBe(false);
  });

  it('the list of thank-yous says why it is signed out', async () => {
    connect(HOST);
    render(<ThankYouList />);
    signOutInAnotherTab();
    const panel = await screen.findByTestId('thank-you-list-signed-out');
    expect(panel).toHaveTextContent('You are signed out.');
    expect(screen.getByTestId('thank-you-list-signed-out-why')).toHaveTextContent(WHY);
  });

  it('the list says nothing of another tab after this tab\'s own sign-out', async () => {
    connect(HOST);
    render(<ThankYouList />);
    act(() => useWalletStore.setState(none));
    await screen.findByTestId('thank-you-list-signed-out');
    expect(screen.queryByTestId('thank-you-list-signed-out-why')).toBeNull();
  });

  it('Studio\'s sign-in panel says why', () => {
    connect(HOST);
    render(<ConnectWalletPanel authError={null} retry={vi.fn()} />);
    expect(screen.queryByTestId('signed-out-why')).toBeNull();
    signOutInAnotherTab();
    expect(screen.getByTestId('signed-out-why')).toHaveTextContent(WHY);
    act(() => connect(HOST));
    expect(screen.queryByTestId('signed-out-why')).toBeNull();
  });
});
