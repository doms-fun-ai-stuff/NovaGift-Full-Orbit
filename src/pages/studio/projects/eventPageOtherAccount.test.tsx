/**
 * Third review of the USDC prototype, Serious 6: when the tab is no longer its organizer's, the whole event page goes,
 * not the funding card alone; an answer that was on its way brings nothing back; and nothing of the event is asked for
 * with anybody else's session. (The prototype's own specs: account-page.) The real App, wallet store, session and
 * wallet scope; only the wallet kit and the server are stand-ins, and the server answers by the session it is sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient } from '@tanstack/react-query';

vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: vi.fn().mockImplementation(() => ({ openModal: vi.fn(() => new Promise<void>(() => {})), setWallet: vi.fn(), getPublicKey: vi.fn(), signTx: vi.fn(() => new Promise(() => {})) })),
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
  getAddress: async () => ({ address: useWalletStore.getState().publicKey }),
  isConnected: async () => ({ isConnected: true }),
}));
vi.mock('recharts', () => ({ PieChart: () => null, Pie: () => null, Cell: () => null, ResponsiveContainer: () => null }));

import App from '@/App';
import { setSessionToken } from '@/lib/session';
import { watchWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { DISTRIBUTION, GUEST_A as OTHER, HOST as OWNER, makeProjectResponse, TEST_SETTINGS } from '@/test/apiMocks';
import { fakeSessionToken } from '@/test/auraFixture';
import { fundingWithConversion, makeAttempt, SETTINGS_USDC_ON } from '@/test/conversionMocks';

const TX = 'd'.repeat(64);
/** Another project of the organizer's: only their list names it, which the search in the menu reads. */
const LISTED = 'Garden Party';
/** What only this organizer may read here: the event's name, the conversion under way, their list, and where to pay with which memo. */
const PRIVATE = ['Volunteer Night', TX, 'NG-ABCDEFGHIJ', DISTRIBUTION, LISTED];
/** The part of it that this page shows while a conversion is under way; it holds all of it. */
const ON_SCREEN = PRIVATE.slice(0, 2);
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const page = () => document.body.innerHTML;
const shown = () => PRIVATE.filter((text) => page().includes(text));

/** Opens the menu and looks for the organizer's other project in its search: what it lists, what it says, and the count. */
function searchInMenu() {
  fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }));
  const menu = within(screen.getByRole('dialog', { name: 'Navigation' }));
  const field = menu.getByRole('combobox', { name: 'Search projects' });
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value: 'garden' } });
  return {
    found: () => menu.queryAllByRole('option').map((one) => one.textContent),
    said: () => menu.getAllByRole('status').map((one) => one.textContent).join(' '),
    count: () => menu.getByRole('link', { name: 'Projects' }).textContent,
  };
}

function fromAnotherTab(key: string, newValue: string | null) {
  if (newValue === null) localStorage.removeItem(key);
  else localStorage.setItem(key, newValue);
  window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
}
const announced = (wallet: string) => fromAnotherTab('novagift.walletScope', JSON.stringify({ wallet, at: Date.now(), id: String(Math.random()) }));

describe('the event page when the tab is no longer its organizer\'s', () => {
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
    window.history.pushState({}, '', '/studio/projects/proj_1');
  });
  afterEach(() => {
    cleanup();
    act(() => useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined, accountUnconfirmed: false }));
    localStorage.clear();
    vi.unstubAllGlobals();
    quiet.splice(0).forEach((spy) => spy.mockRestore());
    window.history.pushState({}, '', '/');
  });

  /** The event open for its organizer, with its next readings held on their way. */
  async function openedByItsOrganizer() {
    const funding = fundingWithConversion({ attempt: makeAttempt('PREPARED', { txHash: TX, validUntil: new Date(Date.now() + 25_000).toISOString() }) });
    let hold = false;
    const late: Array<() => void> = [];
    /** Every request about this event or the list, and whose session it carried. */
    const asked: Array<string | null> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(String(input), 'http://localhost');
      if (pathname === '/api/qr/settings') return answer({ ...TEST_SETTINGS, ...SETTINGS_USDC_ON });
      const list = pathname === '/api/qr/projects';
      if (!list && !pathname.includes('/projects/proj_1')) return answer({}, 404);
      const bearer = /^Bearer (.+)$/.exec(new Headers(init?.headers).get('Authorization') ?? '')?.[1];
      const who = bearer ? (JSON.parse(atob(bearer.split('.')[1])) as { sub: string }).sub : null;
      asked.push(who);
      if (list && who === OTHER) return answer({ projects: [] });
      if (who !== OWNER) return answer({ error: 'forbidden', message: 'You do not have access to this project' }, 403);
      if (hold) await new Promise<void>((resolve) => late.push(resolve));
      if (list) return answer({ projects: [{ id: 'proj_2', name: LISTED, kind: 'QR_EVENT', assetCode: 'XLM', budget: '6', status: 'DRAFT', createdAt: '2026-12-20T00:00:00Z', _count: { recipients: 0 }, qrEvent: { _count: { codes: 2 } } }] });
      if (pathname === '/api/qr/projects/proj_1') return answer(makeProjectResponse({ status: 'DRAFT', funding }));
      if (pathname.endsWith('/funding')) return answer({ funding });
      if (pathname.endsWith('/payouts')) return answer({ payouts: [] });
      return answer({}, 404);
    }));
    const clients = new Set<QueryClient>();
    const mount = vi.spyOn(QueryClient.prototype, 'mount').mockImplementation(function (this: QueryClient) {
      clients.add(this);
    });
    render(<App />);
    mount.mockRestore();
    await waitFor(() => expect(shown()).toEqual(ON_SCREEN), { timeout: 10_000 });
    // The menu reads the list of projects when it is opened; it stays open.
    const menu = searchInMenu();
    await waitFor(() => expect([menu.found(), menu.count()]).toEqual([[LISTED], 'Projects1 project']));
    const [client] = [...clients];
    const kept = () => PRIVATE.filter((text) => JSON.stringify(client.getQueryCache().getAll().map((query) => query.state.data ?? null)).includes(text));
    await waitFor(() => expect(kept()).toEqual(PRIVATE));
    hold = true;
    void client.refetchQueries();
    await waitFor(() => expect(late.length).toBeGreaterThan(0));
    asked.length = 0;
    return {
      asked, kept,
      /** The readings that were on their way are answered now, for whoever is there. */
      answersArrive: () => act(async () => {
        hold = false;
        late.splice(0).forEach((go) => go());
        await new Promise((resolve) => setTimeout(resolve, 150));
      }),
    };
  }

  /** What the menu says to whoever is there afterwards: to the other account its own empty list, to nobody that a wallet is missing. */
  const EMPTY = ['No project has that name.', 'Projects0 projects'];
  const NOBODY = ['Connect your wallet to search your projects.', 'Projects'];
  it.each<[string, () => void, string[]]>([
    ['the wallet in this tab moves to another account, which signs in', () => {
      useWalletStore.setState({ publicKey: OTHER });
      setSessionToken(fakeSessionToken(OTHER));
    }, EMPTY],
    ['the organizer disconnects in this tab', () => useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined }), NOBODY],
    ['the organizer signs out in another tab', () => {
      fromAnotherTab('auth_token', null);
      announced('');
    }, NOBODY],
    ['another account signs in from another tab', () => {
      announced(OTHER);
      fromAnotherTab('auth_token', fakeSessionToken(OTHER));
    }, NOBODY], // this tab then has no wallet (lib/walletScope.ts, follow)
  ])('%s: the event and the list of projects go at once, from the page and from what it keeps, and no late answer brings them back', async (_what, change, menuSays) => {
    const { asked, kept, answersArrive } = await openedByItsOrganizer();
    act(change);
    await waitFor(() => expect(shown()).toEqual([]));
    expect(kept(), 'nothing of it is kept').toEqual([]);
    const menu = searchInMenu(); // the pages were mounted afresh, and the menu with them
    expect(menu.found()).toEqual([]);
    await answersArrive();
    await waitFor(() => expect([menu.said(), menu.count()], 'the menu of whoever is there now').toEqual(menuSays));
    expect(menu.found()).toEqual([]);
    expect([shown(), kept()], 'nor after the late answers').toEqual([[], []]);
    expect(asked.filter((who) => who === OWNER), 'the organizer\'s session is not used again').toEqual([]);
  }, 20_000);

  it('to another account the event does not exist and the list is empty, also after a reload; back on the organizer\'s, the page is there again', async () => {
    const { asked, answersArrive } = await openedByItsOrganizer();
    act(() => {
      useWalletStore.setState({ publicKey: OTHER });
      setSessionToken(fakeSessionToken(OTHER));
    });
    await answersArrive();
    expect(await screen.findByTestId('project-forbidden', undefined, { timeout: 5_000 })).toBeInTheDocument();
    expect(shown()).toEqual([]);
    cleanup(); // the page is loaded again
    localStorage.setItem('wallet_address', OTHER);
    asked.length = 0;
    render(<App />);
    expect(await screen.findByTestId('project-forbidden', undefined, { timeout: 5_000 })).toBeInTheDocument();
    const menu = searchInMenu();
    await waitFor(() => expect([menu.said(), menu.count()]).toEqual(EMPTY));
    expect(menu.found()).toEqual([]);
    expect([...new Set(asked)], 'all of it was asked with the other account\'s session').toEqual([OTHER]);
    expect(shown()).toEqual([]);
    act(() => {
      useWalletStore.setState({ publicKey: OWNER });
      setSessionToken(fakeSessionToken(OWNER));
    });
    await waitFor(() => expect(shown()).toEqual(ON_SCREEN), { timeout: 5_000 });
  }, 20_000);
});
