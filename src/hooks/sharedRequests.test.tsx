import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { mockApi } from '@/test/apiMocks';
import { useAppSettings } from './useAppSettings';
import { usePrices } from './usePrices';

function Reader() {
  useAppSettings();
  usePrices(['XLM']);
  return null;
}

/**
 * Docker review: every page load aborted GET /api/qr/settings and GET /api/prices once (a component
 * unmounting while the shared request ran cancelled it, and the next one asked again).
 */
describe('the shared settings and prices requests', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('are not aborted when a reader unmounts mid-request, and are asked once for every reader', async () => {
    const api = mockApi({ 'GET /api/prices': { body: { network: 'testnet', prices: [], note: null } } });
    const client = new QueryClient();
    const first = render(
      <QueryClientProvider client={client}>
        <Reader />
      </QueryClientProvider>,
    );
    first.unmount(); // a layout swap while both requests are in flight
    render(
      <QueryClientProvider client={client}>
        <Reader />
        <Reader />
      </QueryClientProvider>,
    );
    await vi.waitFor(() => expect(client.getQueryData(['app-settings'])).toBeDefined());
    await vi.waitFor(() => expect(client.getQueryData(['prices', 'XLM'])).toBeDefined());
    const calls = api.mock.calls.map(([url, init]) => ({ url: String(url), signal: (init as RequestInit | undefined)?.signal }));
    expect(calls.filter((c) => c.url.includes('/api/qr/settings'))).toHaveLength(1);
    expect(calls.filter((c) => c.url.includes('/api/prices'))).toHaveLength(1);
    expect(calls.every((c) => !c.signal?.aborted)).toBe(true);
  });
});
