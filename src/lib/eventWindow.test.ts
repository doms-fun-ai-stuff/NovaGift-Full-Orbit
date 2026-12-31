import { describe, it, expect } from 'vitest';
import { eventWindow, formatLocalInstant, windowSummary } from './eventWindow';

const event = { startAt: '2026-12-19T15:00:00Z', endAt: '2026-12-19T16:00:00Z', graceMinutes: 15 };
const at = (iso: string) => Date.parse(iso);

describe('eventWindow', () => {
  it('follows the dates of an active event, including the grace period', () => {
    expect(eventWindow('ACTIVE', event, at('2026-12-19T14:59:00Z'))).toBe('upcoming');
    expect(eventWindow('ACTIVE', event, at('2026-12-19T15:30:00Z'))).toBe('open');
    expect(eventWindow('ACTIVE', event, at('2026-12-19T16:10:00Z'))).toBe('open'); // in the grace period
    expect(eventWindow('ACTIVE', event, at('2026-12-19T16:16:00Z'))).toBe('closed');
  });

  it('uses the status for drafts and ended events', () => {
    expect(eventWindow('DRAFT', event, at('2026-12-19T15:30:00Z'))).toBe('draft');
    expect(eventWindow('ENDED', event, at('2026-12-19T15:30:00Z'))).toBe('ended');
  });
});

describe('windowSummary (Docker review: the window card and header follow the real state)', () => {
  it("uses the server's window and shows its endsAt in the viewer's zone", () => {
    const now = at('2026-12-19T15:30:00Z');
    expect(windowSummary('ACTIVE', event, now, 'UTC', { status: 'grace', message: 'Grace period', endsAt: '2026-12-19T16:15:00Z', endedByHost: false })).toEqual({
      state: 'grace',
      label: 'Grace period',
      message: 'The event time is over; claims are accepted until Dec 19, 2026, 16:15 (UTC).',
    });
    expect(windowSummary('ACTIVE', event, now, 'UTC', { status: 'redemption-only', message: 'Redemption only', endsAt: '2026-12-20T16:00:00Z' })).toMatchObject({
      state: 'closed',
      message: 'Closed for new ticket claims. Saved spots can still be redeemed until Dec 20, 2026, 16:00 (UTC). End the event to settle it.',
    });
    // The host's End, even inside the scheduled times.
    expect(windowSummary('ENDED', event, now, 'UTC', { status: 'ended', message: 'The host ended this event', endedByHost: true })).toMatchObject({ state: 'ended', label: 'Ended' });
    // A snapshot taken before the end time does not keep a closed event open.
    expect(windowSummary('ACTIVE', event, at('2026-12-19T17:00:00Z'), 'UTC', { status: 'active', message: 'Open', endsAt: '2026-12-19T16:00:00Z' }).state).toBe('closed');
  });

  it('an event the host ended reads as ended even before its end time', () => {
    expect(windowSummary('ENDED', event, at('2026-12-19T15:30:00Z'), 'UTC')).toMatchObject({ state: 'ended', label: 'Ended' });
  });

  it('gives times in the viewer\'s zone with the zone named, never a raw UTC timestamp', () => {
    const open = windowSummary('ACTIVE', event, at('2026-12-19T15:30:00Z'), 'America/Toronto');
    expect(open).toMatchObject({ state: 'open', label: 'Open' });
    expect(open.message).toBe('Open for claims until Dec 19, 2026, 11:00 (America/Toronto), then 15 minutes of grace.');
    expect(open.message).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(formatLocalInstant('2026-12-19T16:00:00Z', 'Asia/Tokyo')).toBe('Dec 20, 2026, 01:00 (Asia/Tokyo)');
  });

  it('separates the grace period from being closed for new claims, and names saved-spot redemption', () => {
    expect(windowSummary('ACTIVE', event, at('2026-12-19T16:10:00Z'), 'UTC')).toMatchObject({ state: 'grace', label: 'Grace period' });
    const closed = windowSummary(
      'ACTIVE',
      { ...event, redemptionMode: 'DURING_EVENT_AND_AFTER', redemptionEndsAt: '2026-12-20T16:00:00Z' },
      at('2026-12-19T17:00:00Z'),
      'UTC',
    );
    expect(closed).toMatchObject({ state: 'closed', label: 'Closed for new claims' });
    expect(closed.message).toBe(
      'Closed for new ticket claims since Dec 19, 2026, 16:15 (UTC). Saved spots can still be redeemed until Dec 20, 2026, 16:00 (UTC). End the event to settle it.',
    );
  });
});
