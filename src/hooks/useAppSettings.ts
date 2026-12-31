import { useQuery } from '@tanstack/react-query';
import { DEFAULT_SETTINGS, fetchSettings, type AppSettings } from '@/api/settings.api';

const SETTINGS_QUERY_KEY = ['app-settings'] as const;

/**
 * The one way to read the public settings (minimums, USDC payouts, points per
 * gift): fetched once and shared, refreshed after a minute, with
 * DEFAULT_SETTINGS while loading or if the API cannot be reached.
 */
export function useAppSettings(enabled = true): AppSettings & { loaded: boolean } {
  const query = useQuery({
    queryKey: SETTINGS_QUERY_KEY,
    enabled,
    // No abort signal: a component that unmounts while the request runs (a layout swap, a route change)
    // must not cancel it, or every page load aborts the shared request once and asks again.
    queryFn: () => fetchSettings(),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: 1,
  });
  return { ...(query.data ?? DEFAULT_SETTINGS), loaded: !!query.data };
}
