import { describe, it, expect } from 'vitest';
import { defaultSchedule, scheduleProblem, toInstant, toLocalDateTime } from './eventTime';

const TORONTO = 'America/Toronto';

describe('event times', () => {
  it('converts a wall-clock time in a timezone to the instant the API will store', () => {
    expect(toInstant({ date: '2026-12-19', time: '10:05' }, TORONTO)?.toISOString()).toBe('2026-12-19T15:05:00.000Z');
    expect(toInstant({ date: '2026-07-01', time: '10:05' }, TORONTO)?.toISOString()).toBe('2026-07-01T14:05:00.000Z');
    expect(toLocalDateTime(new Date('2026-12-19T15:05:30Z'), TORONTO)).toEqual({ date: '2026-12-19', time: '10:05' });
  });

  it('defaults to starting now and ending an hour later', () => {
    expect(defaultSchedule(new Date('2026-12-19T23:30:00Z'), TORONTO)).toEqual({
      start: { date: '2026-12-19', time: '18:30' },
      end: { date: '2026-12-19', time: '19:30' },
    });
  });

  it('refuses an end at or before the start, and incomplete or skipped times', () => {
    const start = { date: '2026-12-19', time: '10:05' };
    expect(scheduleProblem(start, { date: '2026-12-19', time: '10:15' }, TORONTO)).toBeNull();
    expect(scheduleProblem(start, { date: '2026-12-19', time: '10:05' }, TORONTO)).toBe('The event must end after it starts.');
    expect(scheduleProblem(start, { date: '2026-12-19', time: '' }, TORONTO)).toMatch(/valid end date and time/);
    // 2:30 on 8 March 2026 does not exist in Toronto: clocks jump from 2:00 to 3:00.
    expect(scheduleProblem({ date: '2026-03-08', time: '02:30' }, { date: '2026-03-08', time: '04:00' }, TORONTO)).toMatch(
      /valid start date and time/,
    );
  });
});
