import { describe, it, expect } from 'vitest';
import { formatDateTime, formatExpiry, withStop } from './formatTime';

const NOW = Date.parse('2026-12-19T15:00:00Z');

describe('withStop', () => {
  it('ends a sentence with one full stop, also after a time that brings its own (Canadian English)', () => {
    expect(withStop('from ' + new Date(2026, 11, 29, 13, 56, 3).toLocaleTimeString('en-CA'))).toBe('from 1:56:03 p.m.');
    expect(withStop('from ' + new Date(2026, 11, 29, 13, 56, 3).toLocaleTimeString('en-US'))).toMatch(/^from 1:56:03\sPM\.$/);
  });
});

describe('formatExpiry', () => {
  it('gives the time and zone when the expiry is within 48 hours', () => {
    expect(formatExpiry('2026-12-19T15:30:00Z', NOW, 'UTC')).toBe('Saturday, December 19, 2026 at 3:30 PM UTC');
    expect(formatExpiry('2026-12-21T14:00:00Z', NOW, 'UTC')).toBe('Monday, December 21, 2026 at 2:00 PM UTC');
  });

  it('gives the date alone when it is further away', () => {
    expect(formatExpiry('2026-12-26T15:00:00Z', NOW, 'UTC')).toBe('Saturday, December 26, 2026');
  });

  it('always includes the time and zone in a date-time', () => {
    expect(formatDateTime('2026-12-19T15:00:00Z', 'America/Toronto')).toBe('Saturday, December 19, 2026 at 10:00 AM EST');
  });
});
