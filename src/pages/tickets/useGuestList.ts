import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchTicketEvent } from '@/api/tickets';
import type { ApiError } from '@/lib/api/errors';
import { useOnline } from './liveStatus';
import { eventPhase, isSessionEnded } from './ticketPresentation';

const FRESH_MS = 30_000;
const PACE_MS = 10_000;
const SLOW_PACE_MS = 60_000;
const visible = () => !document.hidden && document.visibilityState !== 'hidden';
type GuestList = Awaited<ReturnType<typeof fetchTicketEvent>> & { startedAt: number };

/** How often the list is read: once a minute when nothing more is decided at the door. */
function paceOf(list: GuestList | undefined, cancelled: boolean) {
  const over = list && (list.event.status !== 'OPEN' || eventPhase(list.event, Date.parse(list.serverTime)) === 'ended');
  return cancelled || over ? SLOW_PACE_MS : PACE_MS;
}

function retryAt(error: ApiError | null, refusedAt: number) {
  return error?.status === 429 ? error.retryAt ?? refusedAt + 60_000 : 0;
}

function terminal(error: ApiError | null) {
  const status = error?.status ?? 500;
  return isSessionEnded(error) || (status < 500 && status !== 408 && status !== 429);
}

async function readList(id: string, signal: AbortSignal): Promise<GuestList> {
  // Include transit time in the age without comparing the device and event
  // clocks. A request too slow to give a fresh answer must not stall polling.
  const startedAt = performance.now();
  const request = new AbortController();
  const abort = () => request.abort();
  const timer = window.setTimeout(abort, FRESH_MS);
  signal.addEventListener('abort', abort, { once: true });
  try {
    return { ...await fetchTicketEvent(id, request.signal), startedAt };
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}

export function useGuestList(id: string, cancelled: boolean) {
  const client = useQueryClient();
  const key = useMemo(() => ['tickets', 'event', id] as const, [id]);
  const online = useOnline();
  const [shown, setShown] = useState(visible);
  const active = online && shown;
  // The browser can suspend timers, including the monotonic clock. Keep the
  // previous list visible but retire its questions until a new read succeeds.
  // Count successful reads because two can share the same timestamp.
  const [pausedRead, setPausedRead] = useState<number>();
  useEffect(() => {
    const pause = () => setPausedRead(client.getQueryState(key)?.dataUpdateCount);
    const hide = () => {
      pause();
      setShown(false);
    };
    const change = () => visible() ? setShown(true) : hide();
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      pause();
      setShown(visible());
      if (visible() && navigator.onLine) {
        void client.refetchQueries({ queryKey: key, type: 'active' }, { cancelRefetch: false });
      }
    };
    document.addEventListener('visibilitychange', change);
    window.addEventListener('offline', pause);
    window.addEventListener('pagehide', hide);
    window.addEventListener('pageshow', restore);
    return () => {
      document.removeEventListener('visibilitychange', change);
      window.removeEventListener('offline', pause);
      window.removeEventListener('pagehide', hide);
      window.removeEventListener('pageshow', restore);
    };
  }, [client, key]);

  const { data, error, errorUpdatedAt, failureReason, isPending, isStale, refetch } = useQuery<GuestList, ApiError>({
    queryKey: key,
    queryFn: ({ signal }) => readList(id, signal),
    enabled: ({ state }) => active && !terminal(state.error) && retryAt(state.error, state.errorUpdatedAt) <= Date.now(),
    // Invalidation marks the list stale immediately after a host action.
    // Age below is measured from the start of the request.
    staleTime: Infinity,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    retry: (count, err) => !isSessionEnded(err) && (err.status ?? 500) >= 500 && count < 2,
    refetchInterval: ({ state }) => {
      if (state.fetchStatus !== 'idle') return false;
      const list = state.data;
      const pace = paceOf(list, cancelled);
      return state.error || !list ? pace : Math.max(1, Math.ceil(list.startedAt + pace - performance.now()));
    },
  });

  // Re-enabling a stale query already starts a read. On return refresh even
  // a young list, sharing any read in progress. Disabled queries stay paused.
  useEffect(() => {
    if (active) void client.refetchQueries({ queryKey: key, type: 'active' }, { cancelRefetch: false });
    else void client.cancelQueries({ queryKey: key });
  }, [active, client, key]);

  // A 429 disables the interval and all invalidation reads until this one
  // wake-up, even if the tab went away and came back.
  const deadline = retryAt(error, errorUpdatedAt);
  useEffect(() => {
    if (!active || !deadline) return;
    const timer = window.setTimeout(() => {
      // A return after the deadline may already have replaced this refusal.
      if (client.getQueryState(key)?.error === error) void refetch({ cancelRefetch: false });
    }, Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [active, client, deadline, error, key, refetch]);

  // Wake the warning even if no reply comes or the next read is a minute away.
  const [, checkAge] = useReducer(n => n + 1, 0);
  // At the slow pace a list is not old because its next read is not due yet.
  const expires = data ? data.startedAt + (paceOf(data, cancelled) === SLOW_PACE_MS ? SLOW_PACE_MS + FRESH_MS : FRESH_MS) : 0;
  useEffect(() => {
    if (!shown || !expires) return;
    const timer = window.setTimeout(checkAge, Math.max(0, Math.ceil(expires - performance.now())));
    return () => window.clearTimeout(timer);
  }, [shown, expires]);

  const waitingForRead = pausedRead !== undefined && client.getQueryState(key)?.dataUpdateCount === pausedRead;
  const canRead = active && deadline <= Date.now() && !isSessionEnded(error);
  const refresh = () => {
    if (canRead) void refetch({ cancelRefetch: true });
  };
  const changed = useCallback(() => {
    // Supersede any pre-action query synchronously. React Query discards its
    // result even when the transport finishes despite the abort signal.
    void client.invalidateQueries({ queryKey: key }, { cancelRefetch: true });
    void client.invalidateQueries({ queryKey: ['tickets', 'events'] });
  }, [client, key]);
  return {
    data, error, isPending, online, refresh, changed, canRead,
    failed: error ?? failureReason,
    stale: !active || !!error || !!failureReason || waitingForRead || performance.now() >= expires,
    // An action was answered and the list read after it is not here yet.
    settling: isStale,
    unavailable: terminal(error),
  };
}
