/**
 * Third review of the USDC prototype, Serious 6, the list case: the organizer signs
 * out in ANOTHER tab while this tab is still reading the list of projects, and the late answer must not bring the
 * previous account's list back, in this tab's page, its sidebar or its cache.
 *
 * On this base it does not: the wallet scope (lib/walletScope) empties the request cache and mounts the wallet's
 * pages afresh. This test proves it with the real App, wallet store, session and wallet scope, so nothing of the
 * prototype's own repair (useProjectListsFollowAccount) was carried over. Only the wallet kit and fetch are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';

vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: vi.fn().mockImplementation(() => ({ openModal: vi.fn(() => new Promise<void>(() => {})), setWallet: vi.fn(), getPublicKey: vi.fn(), signTx: vi.fn() })),
  WalletNetwork: { TESTNET: 'TESTNET', PUBLIC: 'PUBLIC' },
  FREIGHTER_ID: 'freighter',
  FreighterModule: vi.fn(),
  AlbedoModule: vi.fn(),
  xBullModule: vi.fn(),
  RabetModule: vi.fn(),
  LobstrModule: vi.fn(),
  HanaModule: vi.fn(),
}));
vi.mock('@stellar/freighter-api', () => ({
  getNetworkDetails: async () => ({ network: 'TESTNET', networkPassphrase: 'TESTNET' }),
  getAddress: async () => ({ address: OWNER }),
  isConnected: async () => ({ isConnected: true }),
}));
vi.mock('recharts', () => ({ PieChart: () => null, Pie: () => null, Cell: () => null, ResponsiveContainer: () => null }));

import App from '@/App';
import { setSessionToken } from '@/lib/session';
import { watchWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { HOST } from '@/test/apiMocks';
import { fakeSessionToken } from '@/test/auraFixture';

const OWNER = HOST;
const NAME = 'Volunteer Night';
/** Opens the menu and looks for the event in its search; gives the menu. */
function searchInMenu() {
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  const menu = screen.getByRole('dialog', { name: 'Navigation' });
  const field = within(menu).getByRole('combobox', { name: 'Search projects' });
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: 'volunteer' } });
  return menu;
}
const listed = () =>
  new Response(JSON.stringify({ projects: [{ id: 'proj_1', name: NAME, kind: 'QR_EVENT', assetCode: 'XLM', budget: '6', status: 'DRAFT', createdAt: '2026-12-20T00:00:00Z', _count: { recipients: 0 }, qrEvent: { _count: { codes: 2 } } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
function fromAnotherTab(key: string, newValue: string | null) {
  if (newValue === null) localStorage.removeItem(key);
  else localStorage.setItem(key, newValue);
  window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
}

describe('a sign-out in another tab while this tab reads the list of projects', () => {
  const quiet: Array<{ mockRestore: () => void }> = [];
  beforeEach(() => {
    quiet.push(vi.spyOn(console, 'error').mockImplementation(() => {}), vi.spyOn(console, 'debug').mockImplementation(() => {}), vi.spyOn(console, 'warn').mockImplementation(() => {}));
    localStorage.clear();
    sessionStorage.clear();
    watchWalletScope();
    useWalletStore.setState({ connected: true, publicKey: OWNER, walletType: 'freighter', accountUnconfirmed: false });
    setSessionToken(fakeSessionToken(OWNER));
    localStorage.setItem('wallet_type', 'freighter');
    localStorage.setItem('wallet_connected', 'true');
    localStorage.setItem('wallet_address', OWNER);
    window.history.pushState({}, '', '/studio/projects');
  });
  afterEach(() => {
    cleanup();
    act(() => useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined, accountUnconfirmed: false }));
    localStorage.clear();
    vi.unstubAllGlobals();
    quiet.splice(0).forEach((spy) => spy.mockRestore());
    window.history.pushState({}, '', '/');
  });

  it("the list goes at once, and an answer that arrives afterwards is neither shown nor kept, on the page or in the menu, open or opened again", async () => {
    // The first readings are answered; the ones after them are held until the test lets them go.
    let hold = false;
    const late: Array<() => void> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (new URL(String(input), 'http://localhost').pathname !== '/api/qr/projects') return new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } });
      if (hold) await new Promise<void>((resolve) => late.push(resolve));
      return listed();
    }));
    const clients = new Set<QueryClient>();
    const mount = vi.spyOn(QueryClient.prototype, 'mount').mockImplementation(function (this: QueryClient) {
      clients.add(this);
    });
    render(<App />);
    mount.mockRestore();
    await waitFor(() => expect(screen.queryAllByText(NAME).length).toBeGreaterThan(0), { timeout: 5000 });
    const [client] = [...clients];
    expect(client, "the app's own request cache").toBeInstanceOf(QueryClient);
    const kept = () => client.getQueryCache().getAll().filter((query) => JSON.stringify(query.state.data ?? null).includes(NAME)).length;
    expect(kept()).toBeGreaterThan(0);
    const menu = searchInMenu();
    expect(within(menu).getByRole('option', { name: NAME })).toBeInTheDocument();
    expect(within(menu).getByRole('link', { name: 'Projects' })).toHaveAccessibleDescription('1 project');

    // The page and the open menu read the list again, and the answers are slow.
    hold = true;
    void client.refetchQueries({ queryKey: ['studio', 'projects'] });
    await waitFor(() => expect(late.length).toBeGreaterThan(0));

    // The other tab signs out.
    act(() => {
      fromAnotherTab('auth_token', null);
      fromAnotherTab('novagift.walletScope', JSON.stringify({ wallet: '', at: Date.now(), id: 'x' }));
    });
    expect(useWalletStore.getState().connected, 'this tab followed').toBe(false);
    await waitFor(() => expect(screen.queryAllByText(NAME)).toHaveLength(0));
    expect(kept(), "nothing of the previous account's list is kept").toBe(0);
    const reopened = searchInMenu();
    const nothing = () => {
      expect(within(reopened).queryByRole('option')).toBeNull();
      expect(within(reopened).getByRole('link', { name: 'Projects' })).toHaveTextContent(/^Projects$/);
      expect(within(reopened).getByText('Connect your wallet to search your projects.')).toBeInTheDocument();
    };
    nothing();

    // The answers for the previous account arrive now.
    await act(async () => {
      late.forEach((answer) => answer());
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(screen.queryAllByText(NAME), 'the late answer brings nothing back on screen').toHaveLength(0);
    expect(kept(), 'or into the cache').toBe(0);
    nothing();
  });
});
