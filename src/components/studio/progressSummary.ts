import type { Stats } from '@/api/projects.api';

type Share = { count: number; pct: number };
export interface ProgressSummary {
  opened: Share;
  pending: Share;
  expired: Share;
  /** Share of recipients that reached an outcome (opened or expired). */
  completionPct: number;
  /** Opened as a share of outcomes; null until something is opened or expired. */
  successRatePct: number | null;
}

/**
 * Stats are COUNTS (see projects.api). Percentages use the larger of the
 * project's recipient total and the counted recipients, so they never exceed 100%.
 */
export function summarizeProgress(stats: Stats, totalRecipients = 0): ProgressSummary {
  const total = Math.max(totalRecipients, stats.opened + stats.pending + stats.expired);
  const pct = (n: number) => (total > 0 ? Math.round((n / total) * 100) : 0);
  const outcomes = stats.opened + stats.expired;
  return {
    opened: { count: stats.opened, pct: pct(stats.opened) },
    pending: { count: stats.pending, pct: pct(stats.pending) },
    expired: { count: stats.expired, pct: pct(stats.expired) },
    completionPct: pct(outcomes),
    successRatePct: outcomes > 0 ? Math.round((stats.opened / outcomes) * 100) : null,
  };
}
