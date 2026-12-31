import type { QueryClient } from '@tanstack/react-query';

const PROJECT_LISTS = { queryKey: ['studio', 'projects', 'list'] };
const RECEIVED = { queryKey: ['activity', 'received'] };

/**
 * A read that began before a change must not answer for the time after it. Reading again cancels a running read only
 * where the list had arrived once before; a first one is stopped here, and its late answer is not taken.
 */
function stopReading(queryClient: QueryClient): void {
  void queryClient.cancelQueries(PROJECT_LISTS);
}

/**
 * A project was deleted: it leaves every list of projects that is already loaded (Projects, and the search of the
 * sidebar) at once, and the lists are read again. Without the first step a page opened next would show the old list
 * until the server has answered, and a deleted draft could still be pressed. The others were not read now, so the list
 * keeps the time at which it was.
 */
export function projectDeleted(queryClient: QueryClient, projectId: string): void {
  stopReading(queryClient);
  for (const { queryKey, state } of queryClient.getQueryCache().findAll(PROJECT_LISTS)) {
    const rows: unknown = state.data;
    if (!Array.isArray(rows) || !rows.some((row: { id?: string }) => row.id === projectId)) continue;
    queryClient.setQueryData(queryKey, rows.filter((row: { id?: string }) => row.id !== projectId), { updatedAt: state.dataUpdatedAt });
  }
  void queryClient.invalidateQueries({ queryKey: ['studio', 'projects'] });
}

/** A gift was sent or paid: the lists that name gifts (projects, and what this wallet received) are read again. */
export function giftsChanged(queryClient: QueryClient): void {
  stopReading(queryClient);
  void queryClient.invalidateQueries(PROJECT_LISTS);
  void queryClient.invalidateQueries(RECEIVED);
}

/**
 * A gift was made and is about to be paid and sent. The lists are old from here on, for a page that opens now, but
 * nothing is read yet: the send needs the same allowance (100 Studio reads a minute for one address), and once it is
 * done the lists are read anyway.
 */
export function giftMade(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ ...PROJECT_LISTS, refetchType: 'none' });
  void queryClient.invalidateQueries({ ...RECEIVED, refetchType: 'none' });
}
