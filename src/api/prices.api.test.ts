import { describe, it, expect, vi, afterEach } from 'vitest';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { fetchPrices, isUsable } from './prices.api';

describe('fetchPrices', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the contract: source, asOf and stale on every price, the network and the note', async () => {
    const api = mockApi({
      'GET /api/prices': {
        body: {
          network: 'testnet',
          prices: [
            { symbol: 'XLM', priceUsd: '0.1188', source: 'reflector', asOf: '2026-12-19T19:58:00Z', stale: false },
            { symbol: 'XTAR', priceUsd: null, source: 'none', asOf: null, stale: false },
          ],
          note: 'Reference prices; Testnet balances have no real value.',
        },
      },
    });
    const result = await fetchPrices(['XLM', 'XTAR']);
    expect(result.network).toBe('testnet');
    expect(result.note).toBe('Reference prices; Testnet balances have no real value.');
    expect(result.prices).toEqual([
      { symbol: 'XLM', priceUsd: '0.1188', source: 'reflector', asOf: '2026-12-19T19:58:00Z', stale: false },
      { symbol: 'XTAR', priceUsd: null, source: 'none', asOf: null, stale: false },
    ]);
    expect(isUsable(result.prices[0])).toBe(true);
    expect(String(api.mock.calls[0][0])).toContain('symbols=XLM%2CXTAR');
    expect(requestsOf(api)).toHaveLength(1);
  });

  it('treats a price without a source (today\'s response) as unavailable, never as a number to show', async () => {
    mockApi({
      'GET /api/prices': { body: { prices: [{ symbol: 'XLM', priceUsd: 0.12, updatedAt: '2026-12-19T20:00:00Z' }], source: 'mock', ok: true } },
    });
    const { prices, network, note } = await fetchPrices(['XLM']);
    expect(prices[0]).toMatchObject({ symbol: 'XLM', source: 'unknown', asOf: null, stale: false });
    expect(isUsable(prices[0])).toBe(false);
    expect(network).toBeNull();
    expect(note).toBeNull();
  });

  it('fails plainly when the API does', async () => {
    mockApi({ 'GET /api/prices': { status: 500, body: {} } });
    await expect(fetchPrices(['XLM'])).rejects.toThrow('Prices are unavailable right now (500).');
  });
});
