// "Balance" in the header opens "My wallet": what the connected wallet holds with its prices, and what can be done with it.
// The one-press "Disconnect wallet" beside it stays; the panel's own action has the shorter name.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { GUEST_A, HOST, mockApi, requestsOf, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import { CIRCLE_TESTNET_USDC_ISSUER } from '@/lib/marketHoldings';
import { announceBalanceChange } from '@/lib/walletBalance';
import { UnifiedHeaderPill } from '../UnifiedHeaderPill';

vi.mock('@/hooks/useNotifications', () => ({
  useNotifications: () => ({ summary: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] } }),
}));

const LOOKALIKE = 'GDLOOKALIKEUSDCISSUERXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX';
const BALANCES = 'GET /api/wallet/balances/' + HOST;
const QUOTES = [
  { symbol: 'XLM', priceUsd: '0.25', source: 'simulated', asOf: null, stale: false },
  { symbol: 'USDC', priceUsd: '1.00', source: 'pegged', asOf: null, stale: false },
];
const PRICES = { 'GET /api/prices': { body: { network: 'simulated', note: 'Simulated prices. They have no real value.', prices: QUOTES } } };
/** The price service as it is: it answers for the symbols it was asked for, and for no other. */
function mockWithPrices(routes: Parameters<typeof mockApi>[0]) {
  const api = mockApi({ ...PRICES, ...routes });
  const rest = api.getMockImplementation()!;
  api.mockImplementation(async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname !== '/api/prices') return rest(input, init);
    const asked = url.searchParams.get('symbols')!.split(',');
    return new Response(JSON.stringify({ ...PRICES['GET /api/prices'].body, prices: QUOTES.filter(({ symbol }) => asked.includes(symbol)) }), { status: 200 });
  });
  return api;
}
const holds = (xlm: string, others: Array<{ code: string; issuer: string; balance: string }> = []) => ({
  body: { ok: true, account: HOST, xlm, balances: [...others, { code: 'XLM', issuer: null, balance: xlm }] },
});
const NOT_FOUND = { status: 404, body: { ok: false, error: { code: 'ACCOUNT_NOT_FOUND', message: 'Account not found on the network' } } };
const DOWN = { status: 503, body: { ok: false, error: { code: 'UPSTREAM_UNAVAILABLE', message: 'Horizon server unreachable' } } };

const Where = () => <output data-testid="where">{useLocation().pathname}</output>;
const actions = { onConnect: vi.fn(), onDisconnect: vi.fn() };
const show = (publicKey = HOST) =>
  renderRoute(<><UnifiedHeaderPill wallet={{ connected: true, publicKey }} {...actions} /><Where /></>, { path: '*', url: '/' });
const opener = () => screen.getByRole('button', { name: 'Balance' });
const panel = () => screen.getByRole('region', { name: 'My wallet' });
const reads = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter(({ key }) => key === BALANCES).length;

beforeEach(() => {
  actions.onConnect.mockClear();
  actions.onDisconnect.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('My wallet', () => {
  it('has its title, the address to copy, and each asset with what one of it is worth and where that price is from', async () => {
    mockWithPrices({ [BALANCES]: holds('45.1234567', [
      { code: 'USDC', issuer: CIRCLE_TESTNET_USDC_ISSUER, balance: '10.0000000' },
      { code: 'USDC', issuer: LOOKALIKE, balance: '500.0000000' },
    ]) });
    show();
    await userEvent.click(opener());
    expect(within(panel()).getByRole('heading', { name: 'My wallet' })).toBeVisible();
    expect(within(panel()).getByRole('button', { name: /^Copy wallet address/ })).toHaveTextContent('GAPW...23JP');
    await waitFor(() => expect(panel()).toHaveTextContent('45.1234567'));
    await waitFor(() => expect(panel()).toHaveTextContent('1 XLM = $0.2500 · Simulated'));
    const all = within(within(panel()).getByRole('list', { name: 'Balances' })).getAllByRole('listitem').map((row) => row.textContent);
    expect(all).toHaveLength(3);
    expect(all[0]).toMatch(/^XLM45\.12345671 XLM = \$0\.2500 · Simulated$/);
    expect(all[1]).toMatch(/^USDC.*101 USDC = \$1\.00.* · Pegged to USD$/);
    expect(all[2]).toMatch(/^USDC.*500No reference price$/);
    expect(panel()).toHaveTextContent('Simulated prices. They have no real value.');
  });

  it('a line of a known asset at zero has its price too: it is asked for', async () => {
    mockWithPrices({ [BALANCES]: holds('45', [{ code: 'USDC', issuer: CIRCLE_TESTNET_USDC_ISSUER, balance: '0.0000000' }]) });
    show();
    await userEvent.click(opener());
    await waitFor(() => expect(panel()).toHaveTextContent('1 USDC = $1.00'));
    expect(panel()).not.toHaveTextContent('Price unavailable right now');
  });

  it('a token issued under the name XLM is a line of its own, without a price, and not the native balance', async () => {
    mockWithPrices({ [BALANCES]: { body: { ok: true, account: HOST, xlm: '17', balances: [{ code: 'XLM', issuer: LOOKALIKE, balance: '17' }, { code: 'XLM', issuer: null, balance: '2' }] } } });
    show();
    await userEvent.click(opener());
    await waitFor(() => expect(panel()).toHaveTextContent('1 XLM = $0.2500'));
    const all = within(within(panel()).getByRole('list', { name: 'Balances' })).getAllByRole('listitem').map((row) => row.textContent);
    expect(all).toHaveLength(2);
    expect(all[0]).toMatch(/^XLM21 XLM = /);
    expect(all[1]).toMatch(/^XLM.*17No reference price$/);
  });

  it('copies the whole address, also after another wallet was connected', async () => {
    mockWithPrices({ [BALANCES]: holds('45'), ['GET /api/wallet/balances/' + GUEST_A]: holds('7') });
    const user = userEvent.setup();
    const copied = vi.spyOn(navigator.clipboard, 'writeText');
    const first = show();
    await user.click(opener());
    await user.click(within(panel()).getByRole('button', { name: /^Copy wallet address/ }));
    expect(copied).toHaveBeenLastCalledWith(HOST);
    first.unmount();
    show(GUEST_A);
    await user.click(opener());
    await user.click(within(panel()).getByRole('button', { name: /^Copy wallet address/ }));
    expect(copied).toHaveBeenLastCalledWith(GUEST_A);
  });

  it('names the network of the loaded settings until a price is there', async () => {
    const api = mockApi({ ...PRICES, [BALANCES]: holds('45'), [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, network: 'simulated' } } });
    const rest = api.getMockImplementation()!;
    api.mockImplementation((input, init) => (String(input).includes('/api/prices') ? new Promise(() => {}) : rest(input, init)));
    show();
    await userEvent.click(opener());
    await waitFor(() => expect(panel()).toHaveTextContent('45'));
    expect(panel()).toHaveTextContent('Checking the price…');
    await waitFor(() => expect(panel()).toHaveTextContent('Simulated prices on the local simulation.'));
    expect(panel()).not.toHaveTextContent('Testnet');
  });

  it('reads the balances again when it is opened: a gift may have been sent since', async () => {
    const api = mockApi({ ...PRICES, [BALANCES]: [holds('45'), holds('39.9')] });
    show();
    await waitFor(() => expect(reads(api)).toBe(1));
    await userEvent.click(opener());
    await waitFor(() => expect(panel()).toHaveTextContent('39.9'));
    expect(reads(api)).toBe(2);
    await userEvent.click(opener());
    expect(screen.queryByRole('region', { name: 'My wallet' })).toBeNull();
    expect(reads(api)).toBe(2);
  });

  it('while it is open it reads again by itself after a payment that was confirmed, and only for this wallet', async () => {
    const api = mockApi({ ...PRICES, [BALANCES]: [holds('45'), holds('45'), holds('51')] });
    show();
    await waitFor(() => expect(reads(api)).toBe(1));
    await userEvent.click(opener());
    await waitFor(() => expect(panel()).toHaveTextContent('45'));
    act(() => announceBalanceChange(GUEST_A));
    expect(reads(api)).toBe(2);
    act(() => announceBalanceChange(HOST));
    await waitFor(() => expect(panel()).toHaveTextContent('51'));
    expect(panel()).not.toHaveTextContent('45');
    expect(reads(api)).toBe(3);
  });

  it("after a change of wallet nothing of the former one is on it: not its lines while the new one's are read, not its figures when they cannot be", async () => {
    const api = mockApi({ ...PRICES, [BALANCES]: holds('45', [{ code: 'USDC', issuer: CIRCLE_TESTNET_USDC_ISSUER, balance: '10.0000000' }]) });
    let change: (publicKey: string) => void = () => {};
    const Switching = () => {
      const [publicKey, setPublicKey] = useState(HOST);
      change = setPublicKey;
      return <UnifiedHeaderPill wallet={{ connected: true, publicKey }} {...actions} />;
    };
    renderRoute(<Switching />, { path: '*', url: '/' });
    await userEvent.click(opener());
    await waitFor(() => expect(within(panel()).getAllByRole('listitem')).toHaveLength(2));
    const rest = api.getMockImplementation()!;
    let answer = () => {};
    api.mockImplementation(async (input, init) => {
      if (!String(input).includes('/api/wallet/balances/')) return rest(input, init);
      await new Promise<void>((done) => (answer = done));
      return new Response(JSON.stringify(DOWN.body), { status: 503 });
    });
    act(() => change(GUEST_A));
    expect(panel()).toHaveTextContent('Checking your balances…');
    expect(within(panel()).queryAllByRole('listitem').map((row) => row.textContent?.slice(0, 4))).toEqual(['XLM…']);
    await act(async () => answer());
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('Balances unavailable');
    expect(panel()).not.toHaveTextContent(/45|USDC/);
  });

  it('a wallet the network does not know yet is "Not funded yet", not a balance of 0', async () => {
    mockApi({ ...PRICES, [BALANCES]: NOT_FOUND });
    show();
    await userEvent.click(opener());
    expect(await within(panel()).findByText('Not funded yet')).toBeVisible();
    expect(within(panel()).queryByRole('list', { name: 'Balances' })).toBeNull();
    expect(within(panel()).getByRole('button', { name: /^Copy wallet address/ })).toBeVisible();
    // An ordinary payment opens no account, and neither does a gift under the minimum.
    expect(panel()).toHaveTextContent('This address has no account on Stellar yet. A brand-new Stellar wallet needs at least 3 XLM to open.');
  });

  it('while it reads again it says so, and claims nothing from before', async () => {
    const api = mockApi({ ...PRICES, [BALANCES]: NOT_FOUND });
    show();
    await waitFor(() => expect(reads(api)).toBe(1));
    const rest = api.getMockImplementation()!;
    let answer = () => {};
    api.mockImplementation(async (input, init) => {
      if (!String(input).includes('/api/wallet/balances/')) return rest(input, init);
      await new Promise<void>((done) => (answer = done));
      return new Response(JSON.stringify(holds('45').body), { status: 200 });
    });
    await act(() => new Promise((done) => setTimeout(done, 20))); // the first answer is on the page
    await userEvent.click(opener());
    expect(panel()).toHaveTextContent('Checking your balances…');
    expect(panel()).not.toHaveTextContent('Not funded yet');
    await act(async () => answer());
    await waitFor(() => expect(panel()).toHaveTextContent('45'));
    await userEvent.click(opener());
    await userEvent.click(opener());
    expect(within(panel()).getByRole('list', { name: 'Balances' }), 'known lines stay, without their amounts').toBeVisible();
    expect(panel()).toHaveTextContent('Checking your balances…');
    expect(panel()).not.toHaveTextContent('45');
    await act(async () => answer());
    await waitFor(() => expect(panel()).not.toHaveTextContent('Checking your balances…'));
  });

  it('balances that cannot be read: says so, shows no figure, and Retry reads them', async () => {
    const api = mockApi({ ...PRICES, [BALANCES]: [DOWN, DOWN, holds('45.5')] });
    show();
    await waitFor(() => expect(reads(api)).toBe(1));
    await userEvent.click(opener());
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('Balances unavailable');
    expect(within(panel()).queryByRole('list', { name: 'Balances' })).toBeNull();
    await userEvent.click(within(panel()).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(panel()).toHaveTextContent('45.5'));
    expect(within(panel()).queryByRole('alert')).toBeNull();
    expect(reads(api)).toBe(3);
  });

  it('leads to Activity, and disconnects; both close it, and the header keeps its one "Disconnect wallet"', async () => {
    mockApi({ ...PRICES, [BALANCES]: holds('45') });
    show();
    await userEvent.click(opener());
    expect(screen.getAllByRole('button', { name: /Disconnect wallet/ })).toHaveLength(1);
    await userEvent.click(within(panel()).getByRole('link', { name: 'Recent activity' }));
    expect(screen.getByTestId('where')).toHaveTextContent('/activity');
    expect(screen.queryByRole('region', { name: 'My wallet' })).toBeNull();
    await userEvent.click(opener());
    await userEvent.click(within(panel()).getByRole('button', { name: 'Disconnect' }));
    expect(actions.onDisconnect).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('region', { name: 'My wallet' })).toBeNull();
  });

  it('by keyboard: focus goes into it, its controls come one after the other, and Escape gives focus back', async () => {
    mockApi({ ...PRICES, [BALANCES]: holds('45') });
    show();
    const user = userEvent.setup();
    opener().focus();
    await user.keyboard('{Enter}');
    expect(panel()).toHaveFocus();
    for (const name of [/^Copy wallet address/, 'Recent activity', 'Disconnect']) {
      await user.tab();
      expect(document.activeElement).toHaveAccessibleName(name);
    }
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: 'My wallet' })).toBeNull();
    expect(opener()).toHaveFocus();
  });
});
