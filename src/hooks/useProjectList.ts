import { useState } from 'react';
import { useQuery, type Query } from '@tanstack/react-query';
import { fetchProjects } from '@/api/projects.api';
import { ApiError } from '@/lib/api/errors';
import { shouldRetryProjectsQuery } from '@/lib/api/retryPolicy';
import { DEFAULT_LIMIT_WAIT_MS, isRateLimited } from '@/lib/moneyFreshness';
import { getSessionToken } from '@/lib/session';
import { withStop } from '@/lib/formatTime';
import { useSessionWallet } from '@/lib/walletScope';

/**
 * The signed-in host's projects, for the places beside the Projects page that show something of them. It is that
 * page's own request (same key, same reading, same rule for trying again), so whichever of them asks first asks for
 * all: one read, kept half a minute, and repeated by a timer only where `every` says so. Studio's reads are limited to
 * 100 a minute for one address. Without a session nothing is asked and nothing is given.
 *
 * `onOpen`: the page that asks is read for what is so now (Activity), so the list is read again each time it opens.
 * `needed`: false while nothing on the screen shows any of it; then it is not read.
 * `every`: the page stays open to be watched (Overview), so the list is read again after so many milliseconds. Not while
 * the tab is hidden: it is read when the person looks at it again. Refused for too many reads, it is next read when the
 * wait the server named is over, and goes on from there; refused twice in a row, it waits for a press, as Projects does.
 */
export function useProjectList({ onOpen = false, needed = true, every = 0 } = {}) {
  // Followed, not read once: the list goes the moment the session does.
  const signedIn = !!useSessionWallet() || !!getSessionToken();
  // The last reading that failed, and how many in a row were refused. It is kept here because the request forgets its
  // error when a list that was never read is asked for again.
  const [last, setLast] = useState({ error: null as unknown, at: 0, loaded: 0, refusals: 0 });
  // Read by a press (`refetch` below), which shows that it is read; a reading by the clock leaves the page as it is.
  const [pressed, setPressed] = useState(false);
  const readsItself = (query: Pick<Query, 'state'>) => every > 0 && waitIsOver(query) && !(isRateLimited(query.state.error) && last.refusals > 1);
  const { data, dataUpdatedAt, error, errorUpdatedAt, isFetching, isFetchedAfterMount, refetch } = useQuery({
    queryKey: ['studio', 'projects', 'list', 'page'],
    queryFn: fetchProjects,
    enabled: signedIn && needed,
    staleTime: 30_000,
    // While a refusal lasts, what opens does not ask again: each question would be refused too, and counted.
    retryOnMount: waitIsOver,
    refetchOnMount: (query) => waitIsOver(query) && (onOpen ? 'always' : true),
    refetchOnReconnect: false,
    refetchInterval: ({ state: { error, errorUpdatedAt } }) =>
      !every || !isRateLimited(error) ? every : last.refusals < 2 && Math.max(1_000, readAgainAt(error, errorUpdatedAt) - Date.now()),
    refetchOnWindowFocus: readsItself,
    retry: (failureCount, reason) => !isRateLimited(reason) && shouldRetryProjectsQuery(reason, failureCount),
  });
  if (error && errorUpdatedAt !== last.at) {
    const refusals = isRateLimited(error) ? (last.loaded === dataUpdatedAt ? last.refusals : 0) + 1 : 0;
    setLast({ error, at: errorUpdatedAt, loaded: dataUpdatedAt, refusals });
  }
  const opening = isFetching && (pressed || !isFetchedAfterMount);
  const failure = error ?? (!data && errorUpdatedAt === last.at ? last.error : null);
  const failed = signedIn && failure && !opening;
  return {
    signedIn,
    projects: signedIn && !error ? data : undefined,
    /** The list as it was last read, also when reading it again has failed for a reason that may pass (see `problem`). */
    lastRead: signedIn && (!error || shouldRetryProjectsQuery(error, 0)) ? data : undefined,
    /** It is being read, also when an earlier list is given meanwhile. */
    reading: isFetching,
    /** It is being read for the person, who opened the page or pressed: an earlier list may be of before what brought them here. */
    opening,
    /** When the list that is given was read. */
    readAt: dataUpdatedAt,
    /** Why the list could not be read, in one or two short sentences. It stands while a clock reads the list again. */
    problem: failed ? listProblem(failure, errorUpdatedAt) : undefined,
    /** When a refused list may be asked for again; 0 when it may be now. */
    again: failed && isRateLimited(failure) ? readAgainAt(failure, errorUpdatedAt) : 0,
    /** For a press. A list refused twice then has its one reading by itself back. */
    refetch: () => {
      setPressed(true);
      setLast((before) => ({ ...before, refusals: 0 }));
      return refetch().finally(() => setPressed(false));
    },
  };
}

const readAgainAt = (error: unknown, refusedAt: number) => (error as ApiError).retryAt ?? refusedAt + DEFAULT_LIMIT_WAIT_MS;

const waitIsOver = ({ state: { error, errorUpdatedAt } }: Pick<Query, 'state'>) => !isRateLimited(error) || Date.now() >= readAgainAt(error, errorUpdatedAt);

/** The reasons the Projects page gives (pages/studio/projects/ProjectsIndex.tsx), said shorter. */
function listProblem(error: unknown, at: number): string {
  const { status, isNetworkError }: Partial<ApiError> = error instanceof ApiError ? error : {};
  if (status === 401 || status === 403) return 'Session expired. Please reconnect your wallet.';
  if (status === 404) return 'Projects are not available right now.';
  if (isRateLimited(error))
    return `Too many requests came from your internet address. Try again after ${withStop(new Date(readAgainAt(error, at)).toLocaleTimeString())}`;
  return isNetworkError ? 'Unable to reach the server. Check your connection.' : 'A temporary issue occurred. Please try again shortly.';
}
