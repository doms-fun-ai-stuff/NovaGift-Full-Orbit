import { describe, it, expect } from 'vitest';
import { STANDARD_TIMELINE_STEPS, standardTimelineIndex } from './timeline';

describe('standard project timeline', () => {
  it('maps every project status to a step', () => {
    const at = (status: string) => STANDARD_TIMELINE_STEPS[standardTimelineIndex(status)];
    expect(at('DRAFT')).toBe('Draft');
    expect(at('FUNDED')).toBe('Funded');
    expect(at('ACTIVE')).toBe('Issued');
    expect(at('ENDED')).toBe('Ended');
    expect(at('active')).toBe('Issued');
  });

  it('returns -1 for an unknown status', () => {
    expect(standardTimelineIndex('ARCHIVED')).toBe(-1);
    expect(standardTimelineIndex('ARCHIVED', true)).toBe(-1);
  });

  it('a paid draft is Funded; money never moves a project back or past what happened to it', () => {
    const at = (status: string) => STANDARD_TIMELINE_STEPS[standardTimelineIndex(status, true)];
    expect(at('DRAFT')).toBe('Funded');
    expect(at('ACTIVE')).toBe('Issued');
    expect(at('ENDED')).toBe('Ended');
  });
});
