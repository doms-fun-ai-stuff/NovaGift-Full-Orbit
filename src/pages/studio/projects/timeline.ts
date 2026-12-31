import type { Funding } from '@/api/funding.api';
import type { ProjectStatus, Recipient } from '@/api/projects.api';
import { xlmToStroops } from '@/lib/stellarAmount';

/** Standard projects: labels shown in the timeline, in order. */
export const STANDARD_TIMELINE_STEPS = ['Draft', 'Funded', 'Issued', 'Ended'] as const;

// Project statuses are DRAFT/FUNDED/ACTIVE/ENDED; ACTIVE is shown as "Issued".
const STANDARD_STEP_INDEX: Record<ProjectStatus, number> = { DRAFT: 0, FUNDED: 1, ACTIVE: 2, ENDED: 3 };

/** What was paid covers the gifts, and the funding was prepared for the recipients as they are now. */
export function giftsPaidFor(funding: Funding | null, recipients: Recipient[]): boolean {
  return !!funding?.isFullyFunded && BigInt(funding.requiredAtomic) === recipients.reduce((sum, r) => sum + xlmToStroops(r.amount), 0n);
}

/**
 * Index of the last completed timeline step for a standard project (-1 if unknown). The server keeps the project a
 * DRAFT (still editable) until its gifts are sent, so a paid one is recognised by its money.
 */
export function standardTimelineIndex(status: string, paidFor = false): number {
  const index = STANDARD_STEP_INDEX[status.toUpperCase() as ProjectStatus] ?? -1;
  return index === STANDARD_STEP_INDEX.DRAFT && paidFor ? STANDARD_STEP_INDEX.FUNDED : index;
}
