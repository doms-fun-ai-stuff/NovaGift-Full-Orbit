import { useQuery } from '@tanstack/react-query';
import { fetchPrices, PRICE_REFRESH_MS, type MarketPrice } from '@/api/prices.api';

export { PRICE_REFRESH_MS } from '@/api/prices.api';

/**
 * Reference prices for these symbols. `live` (the Market prices panel is
 * open) refreshes about once a minute while the tab is visible; otherwise the
 * prices load once and refresh only when a live view asks again.
 */
export function usePrices(symbols: string[] = ['XLM'], { live = false }: { live?: boolean } = {}) {
  const key = [...new Set(symbols.map((s) => s.toUpperCase()))].sort().join(',');
  const query = useQuery({
    queryKey: ['prices', key],
    // No abort signal: unmounting while the request runs must not cancel the shared request (it did once per page load).
    queryFn: () => fetchPrices(key.split(',')),
    staleTime: PRICE_REFRESH_MS - 5_000,
    refetchInterval: live ? PRICE_REFRESH_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: live,
    retry: 1,
  });
  const prices = query.data?.prices;
  return {
    isLoading: query.isLoading,
    isError: query.isError && !query.data,
    prices,
    network: query.data?.network ?? null,
    note: query.data?.note ?? null,
    priceOf: (symbol: string): MarketPrice | undefined => prices?.find((p) => p.symbol === symbol.toUpperCase()),
  };
}
