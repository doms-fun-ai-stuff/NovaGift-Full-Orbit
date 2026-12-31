import { useQuery } from '@tanstack/react-query';
import { fetchReceivedGifts } from '@/api/activity.api';
import { shouldRetryProjectsQuery } from '@/lib/api/retryPolicy';
import { isRateLimited } from '@/lib/moneyFreshness';
import { authHeaders, getSessionToken } from '@/lib/session';
import { useSessionWallet } from '@/lib/walletScope';

export interface ActivityItem {
  presentation?: import('@/lib/presentation').Presentation;
  id: string;
  type: 'sent' | 'received' | 'created' | 'returned' | 'expired';
  amount: string;
  currency: string;
  fundingAsset?: string;
  fundingAmount?: string;
  status: 'completed' | 'pending' | 'expired' | 'canceled' | 'refunded' | 'unverified';
  date: string;
  from: string;
  to: string;
  message?: string | null;
  projectId?: string | null;
}

export interface ActivityFilters {
  type?: 'all' | 'sent' | 'received' | 'created' | 'returned' | 'expired';
  dateFrom?: Date;
  dateTo?: Date;
  projectId?: string;
  limit?: number;
  offset?: number;
}

interface ActivityResponse {
  ok: boolean;
  data?: {
    items: ActivityItem[];
    pagination: {
      total: number;
      limit: number;
      offset: number;
      hasMore: boolean;
    };
  };
  error?: string;
}

/**
 * Custom hook to fetch activity feed using React Query
 * @param filters Activity filters (type, date range, project, pagination)
 * @returns Query result with activity data, loading state, and error state
 */
export function useActivity(filters: ActivityFilters = {}) {
  const token = getSessionToken();

  return useQuery({
    queryKey: ['activity', filters],
    queryFn: async (): Promise<ActivityResponse['data']> => {
      const apiBase = import.meta.env.VITE_API_BASE || 'http://localhost:4000';

      // Build query params
      const params = new URLSearchParams();
      if (filters.type && filters.type !== 'all') {
        params.set('type', filters.type);
      }
      if (filters.dateFrom) {
        params.set('from', filters.dateFrom.toISOString().split('T')[0]);
      }
      if (filters.dateTo) {
        params.set('to', filters.dateTo.toISOString().split('T')[0]);
      }
      if (filters.projectId) {
        params.set('projectId', filters.projectId);
      }
      if (filters.limit !== undefined) {
        params.set('limit', filters.limit.toString());
      }
      if (filters.offset !== undefined) {
        params.set('offset', filters.offset.toString());
      }

      const queryString = params.toString();
      const url = `${apiBase}/api/activity${queryString ? `?${queryString}` : ''}`;

      const response = await fetch(url, {
        headers: {
          Accept: 'application/json',
          ...authHeaders(),
        },
      });

      if (!response.ok) {
        const errorData = await response.json().catch(() => null);
        const errorMessage = errorData?.error || `Failed to fetch activity (${response.status})`;
        throw new Error(errorMessage);
      }

      const result: ActivityResponse = await response.json();

      if (!result.ok || !result.data) {
        throw new Error(result.error || 'Invalid activity data format');
      }

      return result.data;
    },
    enabled: !!token, // Only run query if user is authenticated
    staleTime: 30_000, // Data considered stale after 30 seconds
    retry: 2,
    retryDelay: (attemptIndex) => Math.min(1000 * 2 ** attemptIndex, 30000),
  });
}

/** The gifts paid to the signed-in wallet: one read each time the page opens, repeated by no timer. */
export function useReceivedGifts() {
  const signedIn = !!useSessionWallet() || !!getSessionToken();
  return useQuery({
    queryKey: ['activity', 'received'],
    queryFn: fetchReceivedGifts,
    enabled: signedIn,
    staleTime: 30_000,
    refetchOnMount: 'always',
    refetchOnReconnect: false,
    retry: (failureCount, error) => !isRateLimited(error) && shouldRetryProjectsQuery(error, failureCount),
  });
}
