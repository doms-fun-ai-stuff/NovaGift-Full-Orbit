import { describe, it, expect } from 'vitest';
import { summarizeProgress } from './progressSummary';

describe('summarizeProgress (stats are counts)', () => {
  it('turns counts into shares of the project total', () => {
    const s = summarizeProgress({ opened: 4, pending: 2, expired: 2 }, 8);
    expect(s.opened).toEqual({ count: 4, pct: 50 });
    expect(s.pending).toEqual({ count: 2, pct: 25 });
    expect(s.expired).toEqual({ count: 2, pct: 25 });
    expect(s.completionPct).toBe(75);
    expect(s.successRatePct).toBe(67);
  });

  it('shows zeros and no success rate before anything happens', () => {
    const s = summarizeProgress({ opened: 0, pending: 5, expired: 0 }, 5);
    expect(s.pending).toEqual({ count: 5, pct: 100 });
    expect(s.completionPct).toBe(0);
    expect(s.successRatePct).toBeNull();
    expect(summarizeProgress({ opened: 0, pending: 0, expired: 0 }, 0).opened.pct).toBe(0);
  });

  it('uses the larger total so shares never pass 100%', () => {
    expect(summarizeProgress({ opened: 3, pending: 1, expired: 0 }, 2).opened.pct).toBe(75);
  });

  it('measures QR events against the pool size', () => {
    const s = summarizeProgress({ opened: 5, pending: 15, expired: 0 }, 100);
    expect(s.opened.pct).toBe(5);
    expect(s.pending.pct).toBe(15);
  });
});
