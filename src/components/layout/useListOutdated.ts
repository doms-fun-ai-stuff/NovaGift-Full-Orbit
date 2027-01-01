import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';

/** The Projects page's own list (hooks/useProjectList.ts), which the menu shows too. */
const LIST = { queryKey: ['studio', 'projects', 'list', 'page'], exact: true };

/**
 * Is the list of projects older than something that was done since (lib/projectLists.ts says so to the cache)? Followed
 * here for the menu, whose figure stands alone: a page that shows the list says itself when it was read.
 * While the menu is `shown`, a list that nobody reads after such a change is read, once: after a reading that failed
 * the menu gives the reason, and the next one is the page's or the next opening's.
 */
export function useListOutdated(shown: boolean): boolean {
  const queryClient = useQueryClient();
  const state = () => queryClient.getQueryState(LIST.queryKey);
  const outdated = useSyncExternalStore(
    useCallback((changed) => queryClient.getQueryCache().subscribe(changed), [queryClient]),
    () => !!state()?.isInvalidated
  );
  useEffect(() => {
    if (!shown || !outdated) return;
    const now = queryClient.getQueryState(LIST.queryKey);
    if (now?.fetchStatus === 'idle' && !now.error) void queryClient.refetchQueries(LIST, { cancelRefetch: false });
  }, [shown, outdated, queryClient]);
  return shown && outdated;
}
