import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { focusManager } from '@tanstack/react-query';
import { HOST, mockApi, requestsOf, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import { CIRCLE_TESTNET_USDC_ISSUER } from '@/lib/marketHoldings';
import { PRICE_REFRESH_MS } from '@/hooks/usePrices';
import { UnifiedHeaderPill } from './UnifiedHeaderPill';

type Bal = { code: string; issuer: string | null; balance: string };
const wallet = vi.hoisted(() => ({ xlm: '0', balances: [] as Bal[], err: null as string | null }));
vi.mock('@/hooks/useBalances', () => ({
  useBalances: (account: string | null) => ({
    xlm: account ? wallet.xlm : '0',
    balances: account ? wallet.balances : [],
    loading: false,
    err: account ? wallet.err : null,
  }),
}));
vi.mock('@/hooks/useNotifications', () => ({
  useNotifications: () => ({ summary: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] } }),
}));

const LOOKALIKE = 'GDLOOKALIKEUSDCISSUERXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX';
const NOW = new Date('2026-12-19T20:00:00Z');
const xlmPrice = (over: Record<string, unknown> = {}) => ({
  symbol: 'XLM', priceUsd: '0.1188', source: 'reflector', asOf: '2026-12-19T19:58:00Z', stale: false, ...over,
});
const usdcPrice = (over: Record<string, unknown> = {}) => ({
  symbol: 'USDC', priceUsd: '1.00', source: 'pegged', asOf: null, stale: false, ...over,
});
const pricesBody = (prices: unknown[], over: Record<string, unknown> = {}) => ({
  body: { network: 'testnet', prices, note: 'Reference prices in USD; Testnet balances have no real value.', ...over },
});
const host = { connected: true, publicKey: HOST };

function openPrices(connected = true) {
  renderRoute(<UnifiedHeaderPill wallet={connected ? host : null} onConnect={vi.fn()} onDisconnect={vi.fn()} />, { path: '/', url: '/' });
  fireEvent.click(screen.getByRole('button', { name: /XLM price/ }));
}
const rowsOf = () => screen.getAllByTestId('market-row');
/** The first prices request (the pill also reads the public settings, for the USDC issuer). */
const pricesUrl = (api: ReturnType<typeof mockApi>) => String(api.mock.calls.map(([url]) => String(url)).find((url) => url.includes('/api/prices')));
const cell = (row: HTMLElement, id: string) => within(row).getByTestId(id).textContent;

describe('Market prices in the header pill', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    wallet.xlm = '45.1234567';
    wallet.balances = [
      { code: 'XLM', issuer: null, balance: '45.1234567' },
      { code: 'USDC', issuer: CIRCLE_TESTNET_USDC_ISSUER, balance: '10.0000000' },
      { code: 'USDC', issuer: LOOKALIKE, balance: '500.0000000' },
    ];
    wallet.err = null;
  });
  afterEach(() => {
    cleanup();
    focusManager.setFocused(undefined);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('lists what the wallet holds with balance, price, value and source, largest value first, and totals the priced ones', async () => {
    const api = mockApi({ 'GET /api/prices': pricesBody([xlmPrice(), usdcPrice()]) });
    openPrices();
    expect(await screen.findByText('$15.36', { exact: false })).toBeInTheDocument();

    const [usdc, xlm, lookalike] = rowsOf();
    expect(usdc).toHaveAttribute('data-symbol', 'USDC');
    expect(usdc).toHaveTextContent('USDC · Circle');
    expect([cell(usdc, 'market-balance'), cell(usdc, 'market-price'), cell(usdc, 'market-value'), cell(usdc, 'market-source')]).toEqual([
      '10 USDC', '$1.00', '$10.00', 'Pegged to USD',
    ]);
    expect([cell(xlm, 'market-balance'), cell(xlm, 'market-price'), cell(xlm, 'market-value'), cell(xlm, 'market-source')]).toEqual([
      '45.1234567 XLM', '$0.1188', '$5.36', 'Reflector, 2 min ago',
    ]);
    // A USDC from another issuer is not Circle's: it is listed, but never priced as Circle's.
    expect(lookalike).toHaveAttribute('data-issuer', LOOKALIKE);
    expect([cell(lookalike, 'market-price'), cell(lookalike, 'market-value'), cell(lookalike, 'market-source')]).toEqual([
      '—', '—', 'No reference price',
    ]);
    expect(screen.getByTestId('market-total')).toHaveTextContent(
      'Total of priced holdings: $15.36 (assets without a price are not included)',
    );
    expect(screen.getByTestId('market-note')).toHaveTextContent('Reference prices in USD; Testnet balances have no real value.');
    expect(requestsOf(api).map((r) => r.key)).toEqual(['GET /api/prices']);
    expect(pricesUrl(api)).toContain('symbols=USDC%2CXLM');
  });

  // The price is the market's, not that of a swap or a gift here, and "live" said neither.
  it('the pill calls its price a market price, in full in its title and its accessible name', async () => {
    mockApi({ 'GET /api/prices': pricesBody([xlmPrice(), usdcPrice()]) });
    openPrices();
    const pill = await screen.findByRole('button', { name: 'XLM price, $0.1188, market price, for information' });
    expect(pill).toHaveTextContent(/^XLM\$0\.1188market$/);
    expect(pill).toHaveAttribute('title', 'Market price, for information');
  });

  it('says that the balances have no real value above the total, not below it', async () => {
    mockApi({ 'GET /api/prices': pricesBody([xlmPrice(), usdcPrice()]) });
    openPrices();
    await screen.findByText('$15.36', { exact: false });
    expect(screen.getByTestId('market-note').compareDocumentPosition(screen.getByTestId('market-total'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('marks a stale price and says Unavailable when a price is missing, leaving it out of the total', async () => {
    mockApi({
      'GET /api/prices': pricesBody([
        xlmPrice({ asOf: '2026-12-19T19:53:00Z', stale: true }),
        usdcPrice({ priceUsd: null, source: 'unavailable' }),
      ]),
    });
    openPrices();
    const xlm = (await screen.findAllByTestId('market-row')).find((r) => r.dataset.symbol === 'XLM')!;
    await vi.waitFor(() => expect(cell(xlm, 'market-source')).toBe('Reflector, 7 min ago (stale)'));
    const usdc = rowsOf().find((r) => r.getAttribute('data-issuer') === CIRCLE_TESTNET_USDC_ISSUER)!;
    expect([cell(usdc, 'market-price'), cell(usdc, 'market-value'), cell(usdc, 'market-source')]).toEqual(['—', '—', 'Unavailable right now']);
    expect(screen.getByTestId('market-total')).toHaveTextContent('Total of priced holdings: $5.36 (assets without a price are not included)');
    expect(screen.getByRole('button', { name: /XLM price/ })).toHaveTextContent('stale');
  });

  it("shows no number from today's response, whose prices carry no source", async () => {
    mockApi({ 'GET /api/prices': { body: { prices: [{ symbol: 'XLM', priceUsd: 0.12, updatedAt: NOW.toISOString() }], source: 'mock', ok: true } } });
    openPrices();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: /XLM price/ })).toHaveTextContent('unavailable'));
    expect(screen.queryByText(/0\.12/)).toBeNull();
    const xlm = rowsOf().find((r) => r.dataset.symbol === 'XLM')!;
    expect(cell(xlm, 'market-source')).toBe('Unavailable right now');
    expect(screen.getByTestId('market-total')).toHaveTextContent('No holdings with a price right now.');
    expect(screen.getByTestId('market-note')).toHaveTextContent('Reference prices in USD. Testnet balances have no real value.');
  });

  it('labels simulated prices as simulated', async () => {
    mockApi({ 'GET /api/prices': pricesBody([xlmPrice({ source: 'simulated', asOf: null })], { network: 'simulated', note: undefined }) });
    wallet.balances = [{ code: 'XLM', issuer: null, balance: '45.1234567' }];
    openPrices();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: /XLM price/ })).toHaveTextContent('simulated'));
    expect(screen.getByRole('button', { name: 'XLM price, $0.1188 simulated' })).not.toHaveAttribute('title');
    expect(cell(rowsOf()[0], 'market-source')).toBe('Simulated');
    expect(screen.getByTestId('market-note')).toHaveTextContent('Simulated prices on the local simulation. Its balances have no real value.');
  });

  it("prices the simulator's own USDC, named in the public settings, as USDC (Docker review 4)", async () => {
    const SIM_USDC = 'GSIMULATEDUSDCISSUERXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX';
    mockApi({
      [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, network: 'simulated', usdc: { code: 'USDC', issuer: SIM_USDC } } },
      'GET /api/prices': pricesBody([xlmPrice({ source: 'simulated', asOf: null }), usdcPrice({ source: 'simulated' })], { network: 'simulated', note: undefined }),
    });
    wallet.balances = [
      { code: 'XLM', issuer: null, balance: '45.1234567' },
      { code: 'USDC', issuer: SIM_USDC, balance: '10.0000000' },
      { code: 'USDC', issuer: LOOKALIKE, balance: '500.0000000' },
    ];
    openPrices();
    await vi.waitFor(() => expect(rowsOf()[0]).toHaveAttribute('data-symbol', 'USDC'));
    const usdc = rowsOf()[0];
    expect([cell(usdc, 'market-value'), cell(usdc, 'market-source')]).toEqual(['$10.00', 'Simulated']);
    expect(cell(rowsOf()[2], 'market-source')).toBe('No reference price'); // a look-alike stays unpriced
  });

  it('signed out, shows only the XLM reference price and invites the visitor to connect', async () => {
    const api = mockApi({ 'GET /api/prices': pricesBody([xlmPrice()]) });
    openPrices(false);
    await vi.waitFor(() => expect(cell(rowsOf()[0], 'market-price')).toBe('$0.1188'));
    expect(rowsOf()).toHaveLength(1);
    expect(screen.queryByTestId('market-balance')).toBeNull();
    expect(screen.queryByTestId('market-value')).toBeNull();
    expect(screen.queryByTestId('market-total')).toBeNull();
    expect(screen.getByText('Connect your wallet to see the value of what you hold.')).toBeVisible();
    expect(screen.getByTestId('market-note')).toBeVisible();
    expect(pricesUrl(api)).toContain('symbols=XLM');
  });

  it('refreshes about once a minute only while the panel is open and the tab is visible', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(NOW);
    const api = mockApi({ 'GET /api/prices': pricesBody([xlmPrice(), usdcPrice()]) });
    const count = () => requestsOf(api).length;
    renderRoute(<UnifiedHeaderPill wallet={host} onConnect={vi.fn()} onDisconnect={vi.fn()} />, { path: '/', url: '/' });
    await vi.waitFor(() => expect(count()).toBe(1)); // the collapsed pill shows the XLM price

    await act(() => vi.advanceTimersByTimeAsync(PRICE_REFRESH_MS * 2));
    expect(count()).toBe(1); // panel closed: no polling

    fireEvent.click(screen.getByRole('button', { name: /XLM price/ }));
    await act(() => vi.advanceTimersByTimeAsync(PRICE_REFRESH_MS + 100));
    expect(count()).toBe(2); // open: about once a minute

    act(() => focusManager.setFocused(false));
    await act(() => vi.advanceTimersByTimeAsync(PRICE_REFRESH_MS * 2));
    expect(count()).toBe(2); // hidden tab: no polling

    act(() => focusManager.setFocused(true));
    await act(() => vi.advanceTimersByTimeAsync(PRICE_REFRESH_MS + 100));
    expect(count()).toBe(4); // visible again: one catch-up for the stale price, then once a minute

    fireEvent.keyDown(document, { key: 'Escape' });
    await act(() => vi.advanceTimersByTimeAsync(PRICE_REFRESH_MS * 3));
    expect(count()).toBe(4); // closed: nothing more
  });

  it('when balances fail, says so and still shows the XLM reference price', async () => {
    wallet.err = 'UPSTREAM_ERROR';
    mockApi({ 'GET /api/prices': pricesBody([xlmPrice()]) });
    openPrices();
    expect(await screen.findByText(/Balances are unavailable right now/)).toBeVisible();
    expect(rowsOf()).toHaveLength(1);
    expect(rowsOf()[0]).toHaveAttribute('data-symbol', 'XLM');
  });
});
