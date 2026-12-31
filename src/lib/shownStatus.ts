import type { ProjectKind, ProjectStatus } from '@/api/projects.api';
import { CLOSED_WINDOWS, type Progress } from './projectProgress';

export type ShownStatus = ProjectStatus | 'CLOSED';

/**
 * The one word a host reads for a project, in the list, in its filter and on the project's page. What is stored does
 * not change: a gift project stays ACTIVE there when its last gift is collected, and a paid one stays DRAFT until its
 * gifts are sent.
 */
export function shownStatus({ kind, status, paidFor, stats, windowStatus }: {
  kind: ProjectKind;
  status: ProjectStatus;
  /** Not sent or activated yet: whether its verified money covers its gifts as they are now. */
  paidFor?: boolean;
  stats: Progress;
  /** Events: the server's window. */
  windowStatus?: string | null;
}): ShownStatus {
  if (status === 'DRAFT' || status === 'FUNDED') return paidFor === undefined ? status : paidFor ? 'FUNDED' : 'DRAFT';
  if (status !== 'ACTIVE') return status;
  // An event past its end takes no new claims, but its money waits until the host ends it.
  if (kind === 'QR_EVENT') return CLOSED_WINDOWS.has(windowStatus ?? '') ? 'CLOSED' : 'ACTIVE';
  return stats.pending === 0 && stats.opened + stats.expired > 0 ? 'ENDED' : 'ACTIVE';
}
