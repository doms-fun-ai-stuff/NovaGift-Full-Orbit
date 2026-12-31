import type { QueryClient } from '@tanstack/react-query';
import { ApiError } from '@/lib/api/errors';
import { projectDeleted } from '@/lib/projectLists';

/** 404 and 403 are answers, not failures: retrying cannot change them. */
export function missingOrForbidden(error: unknown): 'not_found' | 'forbidden' | null {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 404 || error.code === 'project_not_found') return 'not_found';
  if (error.status === 403 || error.code === 'forbidden') return 'forbidden';
  return null;
}

/**
 * Another reading of the project (its funding, or the money feed's own look at it) was told that it is gone or not this
 * wallet's: the project's request carries that answer too, so the page says it at once instead of at its next reading.
 */
export function projectRefused(queryClient: QueryClient, projectId: string, error: Error): void {
  queryClient.getQueryCache().find({ queryKey: ['project', projectId], exact: true })?.setState({ status: 'error', error });
}

/**
 * Nothing read before may bring a gone project back: its destination and memo invite to a payment that no project could
 * credit or refund. The project's request keeps only the answer, which is what its page shows.
 */
export function forgetProject(queryClient: QueryClient, projectId: string): void {
  queryClient.getQueryCache().find({ queryKey: ['project', projectId], exact: true })?.setState({ data: undefined });
  for (const part of ['funding', 'payouts', 'saved-spots']) queryClient.removeQueries({ queryKey: [part, projectId], exact: true });
  projectDeleted(queryClient, projectId);
}
