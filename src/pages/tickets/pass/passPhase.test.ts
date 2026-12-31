import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GuestEvent, GuestView } from '@/api/tickets';
import { passPhase } from './passPhase';
import { useServerClock } from './useServerClock';

const event: GuestEvent = {
  id: 'night',
  name: 'After Hours',
  venue: 'The Hall',
  identityCheck: false,
  status: 'OPEN',
  timeZone: 'America/Toronto',
  startsAt: '2026-12-19T05:30:00Z',
  endsAt: '2026-12-22T04:00:00Z',
  rsvpUntil: '2026-12-17T12:00:00Z',
};
const guest: GuestView = { name: 'Maya', status: 'CONFIRMED', checkedInAt: null, code: 'fixture' };
const inDoor = { ...guest, checkedInAt: event.startsAt, code: null, hasKeepsake: false };

describe('passPhase', () => {
  it.each([
    ['00:30 local', '2026-12-19T05:30:00Z', '2026-12-18T17:30:00Z'],
    ['19:00 local', '2026-12-20T00:00:00Z', '2026-12-19T05:00:00Z'],
    ['spring forward, 19:00', '2026-03-08T23:00:00Z', '2026-03-08T05:00:00Z'],
    ['fall back, 19:00', '2026-11-02T00:00:00Z', '2026-11-01T04:00:00Z'],
    ['12 elapsed hours across spring forward', '2026-03-08T14:00:00Z', '2026-03-08T02:00:00Z'],
    ['12 elapsed hours across fall back', '2026-11-01T15:00:00Z', '2026-11-01T03:00:00Z'],
  ])('changes exactly at the earlier boundary for %s', (_, startsAt, boundary) => {
    const show = { ...event, startsAt };
    const at = Date.parse(boundary);
    expect(passPhase(show, guest, at - 1)).toBe('confirmed');
    expect(passPhase(show, guest, at)).toBe('event-day');
    expect(passPhase(show, guest, Date.parse(startsAt))).toBe('event-day');
  });

  it('uses the first instant of a day whose midnight was skipped', () => {
    const show = { ...event, timeZone: 'America/Sao_Paulo', startsAt: '2018-11-04T21:00:00Z' };
    const at = Date.parse('2018-11-04T03:00:00Z');
    expect(passPhase(show, guest, at - 1)).toBe('confirmed');
    expect(passPhase(show, guest, at)).toBe('event-day');
  });

  it('keeps directions through every night and closes at the exact end, even for an admission', () => {
    const end = Date.parse(event.endsAt);
    expect(passPhase(event, guest, end - 1)).toBe('event-day');
    expect(passPhase(event, inDoor, end - 1)).toBe('entered');
    for (const ticket of [guest, inDoor, { ...guest, code: null }]) {
      expect(passPhase(event, ticket, end)).toBe('closed');
      expect(passPhase({ ...event, status: 'CLOSED' }, ticket, end - 1)).toBe('closed');
    }
  });

  it('fails closed for absent credentials, invalid data, non-confirmation and cancellation', () => {
    const at = Date.parse(event.startsAt);
    for (const input of [undefined, { ...guest, code: null }, { ...guest, code: '  ' }]) {
      expect(passPhase(event, input, at)).toBe('unavailable');
    }
    for (const status of ['INVITED', 'DECLINED', 'CANCELLED'] as const) {
      expect(passPhase(event, { ...inDoor, status }, at)).toBe('unavailable');
    }
    expect(passPhase(event, guest, NaN)).toBe('unavailable');
    expect(passPhase(event, { ...inDoor, checkedInAt: 'bad' }, at)).toBe('unavailable');
    for (const invalid of [
      { timeZone: 'Missing/Zone' },
      { timeZone: '' },
      { startsAt: 'later' },
      { startsAt: '2026-02-30T00:00:00Z' },
      { endsAt: '2026-12-22T04:00' },
      { endsAt: event.startsAt },
      { status: 'CANCELLED' as const },
    ])
      expect(passPhase({ ...event, ...invalid }, inDoor, at)).toBe('unavailable');
  });
});

afterEach(() => {
  vi.useRealTimers();
});

it.each([-9, 9])(
  'carries the server sample through venue midnight with the phone %i hours off',
  async (hours) => {
    const midnight = Date.parse('2026-12-19T05:00:00Z');
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'],
      now: midnight + hours * 3_600_000,
    });
    const show = { ...event, startsAt: '2026-12-20T00:00:00Z' };
    const boundary = vi.fn();
    const { result, unmount } = renderHook(() => {
      const clock = useServerClock(show, boundary);
      return { ...clock, phase: passPhase(show, guest, clock.now()) };
    });
    expect(result.current.phase).toBe('unavailable');
    act(() => result.current.sample(new Date(midnight - 700).toISOString()));
    expect(result.current.phase).toBe('confirmed');
    await act(() => vi.advanceTimersByTimeAsync(699));
    expect(boundary).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current.phase).toBe('event-day');
    expect(boundary).toHaveBeenCalledTimes(1);
    act(() => result.current.sample(new Date(Date.parse(event.endsAt) - 20).toISOString()));
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(result.current.phase).toBe('closed');
    expect(boundary).toHaveBeenCalledTimes(2);
    unmount();
  }
);
