/**
 * The bell's "Holo Blue unlocked" (acceptance check H-6): the row opens its own design in the studio page and is read
 * afterwards, belongs to one wallet, and says the same as the header's points and the studio page's own notice, once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocation } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@/test-utils';
import { GUEST_A, HOST, mockApi, requestsOf } from '@/test/apiMocks';
import { fakeSessionToken, makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import SkinStudioRoute from '@/components/SkinStudio/SkinStudioRoute';
import { setSessionToken } from '@/lib/session';
import { rememberCelebrated } from '@/store/rewards';
import { useWalletStore } from '@/stores/useWalletStore';
import { UnifiedHeaderPill } from './UnifiedHeaderPill';

vi.mock('@/hooks/usePrices', () => ({
  usePrices: () => ({ isLoading: false, isError: false, prices: [], network: null, note: null, priceOf: () => undefined }),
}));
vi.mock('@/hooks/useBalances', () => ({ useBalances: () => ({ xlm: '45', balances: [], loading: false }) }));

const AT = Date.parse('2026-12-23T15:00:00.000Z');
const unlock = (skin: string, title: string, points: number) => ({
  id: 'unlock-' + skin, type: 'system', title: title + ' unlocked', message: `You reached ${points} Aura Points. Use it on your next gift.`,
  timestamp: AT, read: false, actionUrl: '/skins?reward=' + skin,
});
const HOLO = unlock('holoBlue', 'Holo Blue', 10);
const CAMEO = unlock('cameo', 'Cameo', 30);

/** A server that holds these items for HOST and keeps what is marked read; anyone else has none. */
function server(gifts: number, ...items: Array<typeof HOLO>) {
  const held = items.map((item) => ({ ...item }));
  const read = (id: string) => () => {
    held.find((item) => item.id === id)!.read = true;
    return { body: { ok: true } };
  };
  const mine = () => useWalletStore.getState().publicKey === HOST;
  return mockApi({
    'GET /api/notifications': () => {
      const recentNotifications = mine() ? held.map((item) => ({ ...item })) : [];
      return { body: { ok: true, data: { totalUnread: recentNotifications.filter((n) => !n.read).length, pendingEnvelopes: 0, recentNotifications } } };
    },
    'GET /api/aura': () => ({ body: mine() ? makeAura(gifts) : makeAura(0, GUEST_A) }),
    ...Object.fromEntries(held.map(({ id }) => ['POST /api/notifications/' + id + '/read', read(id)])),
    'POST /api/notifications/mark-all-read': () => {
      held.forEach((item) => (item.read = true));
      return { body: { ok: true } };
    },
  });
}
const Where = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
};
/** The header above the studio page, as the app lays them out. */
function Page() {
  const wallet = useWalletStore((s) => (s.connected && s.publicKey) || null);
  const { pathname } = useLocation();
  return (
    <>
      <UnifiedHeaderPill wallet={wallet ? { publicKey: wallet, connected: true } : null} onConnect={vi.fn()} onDisconnect={vi.fn()} />
      <Where />
      {pathname === '/skins' && <SkinStudioRoute />}
    </>
  );
}
const show = (at = '/') => render(<Page />, { routerProps: { initialEntries: [at] } });
const bell = (unread: number) => screen.findByRole('button', { name: `Notifications, ${unread} unread` });
const row = (text: string) => screen.getAllByTestId('bell-item').find((item) => item.textContent?.includes(text))!;
const reads = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key.endsWith('/read')).map((r) => r.key);
const notice = () => screen.queryByTestId('skin-newly-unlocked');

beforeEach(() => {
  localStorage.clear();
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  return () => scroll.mockRestore();
});
afterEach(() => {
  cleanup();
  signOutHost();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('the alert for an unlocked design', () => {
  it('counts one, opens its own design ready to use, closes the bell, is read, and the page does not say it a second time', async () => {
    const api = server(1, HOLO);
    signInHost();
    show();
    fireEvent.click(await bell(1));
    expect(row('Holo Blue')).toHaveTextContent('You reached 10 Aura Points. Use it on your next gift.');
    fireEvent.click(row('Holo Blue'));

    expect(screen.getByTestId('where')).toHaveTextContent('/skins?reward=holoBlue');
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Holo Blue' })).toBeVisible();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Use for this gift' })).toBeEnabled());
    expect(notice()).toBeNull();
    await bell(0);
    await waitFor(() => expect(reads(api)).toEqual(['POST /api/notifications/unlock-holoBlue/read']));

    fireEvent.click(await bell(0));
    expect(row('Holo Blue')).not.toHaveTextContent('unread'); // still there, and read
  });

  it('each alert opens its own design', async () => {
    server(3, CAMEO, HOLO);
    signInHost();
    show();
    fireEvent.click(await bell(2));
    fireEvent.click(row('Cameo'));
    expect(screen.getByTestId('where')).toHaveTextContent('/skins?reward=cameo');
    expect(screen.getByRole('heading', { name: 'Cameo' })).toBeVisible();
  });

  it.each(['/skins?reward=nosuch', 'https://elsewhere.example/skins?reward=holoBlue', '/open?e=1', ''])('an ordinary notice with the address %j is only marked read', async (actionUrl) => {
    const api = server(1, { ...HOLO, actionUrl });
    signInHost();
    show('/guide');
    fireEvent.click(await bell(1));
    fireEvent.click(row('Holo Blue'));
    await bell(0);
    expect(screen.getByTestId('where')).toHaveTextContent('/guide');
    expect(reads(api)).toHaveLength(1);
  });

  it('is gone with its wallet, also while the bell is open, and never shown to the next one', async () => {
    server(1, HOLO);
    signInHost();
    show();
    fireEvent.click(await bell(1));
    expect(row('Holo Blue')).toBeVisible();
    act(() => {
      useWalletStore.setState({ publicKey: GUEST_A });
      setSessionToken(fakeSessionToken(GUEST_A));
    });
    expect(screen.queryByText('Holo Blue unlocked')).toBeNull();
    await bell(0);
    expect(within(screen.getByRole('region', { name: 'Notifications' })).getByText('No notifications yet')).toBeVisible();
    expect(screen.queryByText('Holo Blue unlocked')).toBeNull();
  });
});

describe('the alert, the points and the studio page say the same', () => {
  it('a design the studio page has announced is read in the bell, and stays listed there', async () => {
    const api = server(1, HOLO);
    signInHost();
    show('/skins');
    expect(await screen.findByTestId('skin-newly-unlocked')).toHaveTextContent('Holo Blue unlocked');
    await bell(0);
    await waitFor(() => expect(reads(api)).toEqual(['POST /api/notifications/unlock-holoBlue/read']));
    fireEvent.click(await bell(0));
    expect(row('Holo Blue')).toBeVisible();
  });

  it('also when the notice comes after the alert', async () => {
    server(1, HOLO);
    signInHost();
    show();
    await bell(1);
    act(() => rememberCelebrated(HOST, ['holoBlue'])); // what the studio page's notice does when it is shown
    await bell(0);
  });

  it('"Mark all read" is being told too: the studio page then announces only what the bell did not list', async () => {
    const api = server(5, CAMEO, HOLO); // Emerald and Sunset are unlocked as well, further down than the bell shows
    signInHost();
    show();
    fireEvent.click(await bell(2));
    fireEvent.click(screen.getByRole('button', { name: 'Mark all read' }));
    await bell(0);
    await waitFor(() => expect(requestsOf(api).filter((r) => r.key.startsWith('POST ')).map((r) => r.key)).toEqual(['POST /api/notifications/mark-all-read']));

    cleanup();
    show('/skins');
    await waitFor(() => expect(notice()).toHaveTextContent('2 new skins unlocked Emerald, Sunset. Your Aura Points crossed a new threshold.'));
  });

  it('points that were read before the payment are read again when the alert arrives', async () => {
    const api = server(1, HOLO);
    const answer = api.getMockImplementation()!;
    let asked = 0;
    api.mockImplementation(async (input, init) => {
      if (!String(input).endsWith('/api/aura') || (asked += 1) > 1) return answer(input, init);
      return new Response(JSON.stringify(makeAura(0)), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    signInHost();
    show();
    await bell(1);
    await waitFor(() => expect(screen.getByTestId('aura-points')).toHaveTextContent(/^10$/));
    expect(asked).toBe(2);
  });
});
