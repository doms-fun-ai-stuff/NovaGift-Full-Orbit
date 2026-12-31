import { describe, it, expect } from 'vitest';
import { getEventWindowStatus } from '../windows.js';

const startAt = new Date('2026-12-19T20:00:00Z');
const endAt = new Date('2026-12-19T22:42:00Z');
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

describe('the event window status', () => {
  it('is ended when the host pressed End, even inside the scheduled window', () => {
    const during = new Date('2026-12-19T21:00:00Z');
    expect(getEventWindowStatus(during, startAt, endAt, 0, null, 'ACTIVE')).toMatchObject({ status: 'active', endedByHost: false, endsAt: endAt });
    expect(getEventWindowStatus(during, startAt, endAt, 0, null, 'ENDED')).toEqual({
      status: 'ended',
      message: 'The host ended this event',
      endedByHost: true,
    });
  });

  it('carries each instant as a field and never prints a timestamp in its message', () => {
    const cases: Array<[Date, string, Date | undefined]> = [
      [new Date('2026-12-19T19:00:00Z'), 'upcoming', startAt],
      [new Date('2026-12-19T21:00:00Z'), 'active', endAt],
      [new Date('2026-12-19T22:45:00Z'), 'grace', new Date(endAt.getTime() + 10 * 60_000)],
      [new Date('2026-12-20T12:00:00Z'), 'redemption-only', new Date('2026-12-21T00:00:00Z')],
      [new Date('2026-12-22T00:00:00Z'), 'ended', undefined],
    ];
    for (const [now, status, endsAt] of cases) {
      const window = getEventWindowStatus(now, startAt, endAt, 10, new Date('2026-12-21T00:00:00Z'), 'ACTIVE');
      expect([window.status, window.endsAt]).toEqual([status, endsAt]);
      expect(window.message).not.toMatch(ISO);
    }
  });
});
