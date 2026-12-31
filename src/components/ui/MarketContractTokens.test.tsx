import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { cleanup, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HOST, mockApi } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import { useContractTokenHoldings } from '@/hooks/useContractTokenHoldings';
import { UnifiedHeaderPill } from './UnifiedHeaderPill';

const lib = vi.hoisted(() => ({ readHoldings: vi.fn() }));
vi.mock('@/lib/soroswap', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/soroswap')>()),
  readHoldings: lib.readHoldings,
}));
vi.mock('@/hooks/useBalances', () => ({
  useBalances: (account: string | null) => ({
    xlm: account ? '45.1234567' : '0',
    balances: account ? [{ code: 'XLM', issuer: null, balance: '45.1234567' }] : [],
    loading: false,
    err: null,
  }),
}));
vi.mock('@/hooks/useNotifications', () => ({
  useNotifications: () => ({ summary: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] } }),
}));

const XTAR = 'CCZGLAUBDKJSQK72QOZHVU7CUWKW45OZWYWCLL27AEK74U2OIBK6LXF2';
const prices = {
  body: {
    network: 'testnet',
    prices: [{ symbol: 'XLM', priceUsd: '0.1188', source: 'reflector', asOf: new Date().toISOString(), stale: false }],
    note: 'Reference prices in USD; Testnet balances have no real value.',
  },
};
const holdings = (units: bigint | undefined) => ({ balances: { [XTAR]: units }, reservedXlm: 0n, ledger: 5 });

describe('contract tokens in Market prices', () => {
  beforeEach(() => lib.readHoldings.mockReset());
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('lists XTAR, by contract id, with No reference price, and keeps it out of the total', async () => {
    vi.stubEnv('VITE_SOROSWAP_SWAP', 'true');
    lib.readHoldings.mockResolvedValue(holdings(28_960_891n));
    mockApi({ 'GET /api/prices': prices });
    renderRoute(<UnifiedHeaderPill wallet={{ connected: true, publicKey: HOST }} onConnect={vi.fn()} onDisconnect={vi.fn()} />, { path: '/', url: '/' });
    fireEvent.click(screen.getByRole('button', { name: /XLM price/ }));
    const xtar = await waitFor(() => {
      const row = screen.getAllByTestId('market-row').find((r) => r.dataset.contractId === XTAR);
      if (!row) throw new Error('no XTAR row yet');
      return row;
    });
    expect(xtar).toHaveAttribute('data-symbol', 'XTAR');
    expect(within(xtar).getByTestId('market-balance')).toHaveTextContent('2.8960891 XTAR');
    expect(within(xtar).getByTestId('market-source')).toHaveTextContent('No reference price');
    expect(within(xtar).getByTestId('market-value')).toHaveTextContent('—');
    await waitFor(() => expect(screen.getByTestId('market-total')).toHaveTextContent('Total of priced holdings: $5.36 (assets without a price are not included)'));
    // Only the contract token is read through the Soroban RPC; XLM and USDC come from the regular balances.
    const [, owner, tokens] = lib.readHoldings.mock.calls[0];
    expect(owner).toBe(HOST);
    expect(tokens.map((t: { id: string }) => t.id)).toEqual([XTAR]);
  });

  it('asks nothing when swaps are off', async () => {
    mockApi({ 'GET /api/prices': prices });
    renderRoute(<UnifiedHeaderPill wallet={{ connected: true, publicKey: HOST }} onConnect={vi.fn()} onDisconnect={vi.fn()} />, { path: '/', url: '/' });
    fireEvent.click(screen.getByRole('button', { name: /XLM price/ }));
    await screen.findAllByTestId('market-row');
    expect(lib.readHoldings).not.toHaveBeenCalled();
  });

  it('asks nothing against the local simulator, even with swaps on', async () => {
    vi.stubEnv('VITE_SOROSWAP_SWAP', 'true');
    vi.stubEnv('VITE_SOROBAN_RPC_URL', 'http://127.0.0.1:8000/soroban/rpc');
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useContractTokenHoldings(HOST, { live: true }), { wrapper });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(result.current).toEqual([]);
    expect(lib.readHoldings).not.toHaveBeenCalled();
  });

  it('reads again when a swap finishes (the swap page refreshes the shared holdings key)', async () => {
    vi.stubEnv('VITE_SOROSWAP_SWAP', 'true');
    lib.readHoldings.mockResolvedValueOnce(holdings(0n)).mockResolvedValue(holdings(10_000_000n));
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useContractTokenHoldings(HOST, { live: false }), { wrapper });
    await waitFor(() => expect(lib.readHoldings).toHaveBeenCalledTimes(1));
    expect(result.current).toEqual([]); // a zero balance is not listed
    await client.invalidateQueries({ queryKey: ['swap', 'holdings'] });
    await waitFor(() => expect(result.current).toEqual([{ contractId: XTAR, code: 'XTAR', name: 'Dogstar test token', balance: '1' }]));
  });

  it('keeps the last balance when a later one could not be read: unknown is not zero', async () => {
    vi.stubEnv('VITE_SOROSWAP_SWAP', 'true');
    lib.readHoldings.mockResolvedValueOnce(holdings(10_000_000n)).mockResolvedValue(holdings(undefined));
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => useContractTokenHoldings(HOST, { live: false }), { wrapper });
    const held = [{ contractId: XTAR, code: 'XTAR', name: 'Dogstar test token', balance: '1' }];
    await waitFor(() => expect(result.current).toEqual(held));
    await client.invalidateQueries({ queryKey: ['swap', 'holdings'] });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(lib.readHoldings).toHaveBeenCalledTimes(2);
    expect(result.current).toEqual(held);
  });
});
