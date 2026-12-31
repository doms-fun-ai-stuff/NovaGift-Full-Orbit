import { expect, it } from 'vitest';
import { formatEventWhen } from './ticketPresentation';

it.each([
  ['2026-03-08T06:30:00Z', '2026-03-08T07:30:00Z', '-05:00', '-04:00'],
  ['2026-11-01T05:30:00Z', '2026-11-01T06:30:00Z', '-04:00', '-05:00'],
])('shows the two different offsets across a clock change on %s', (startsAt, endsAt, start, end) => {
  const when = formatEventWhen({ startsAt, endsAt, timeZone: 'America/Toronto' });
  expect(when.split(' – ')[0]).toContain(start);
  expect(when.split(' – ')[1]).toContain(end);
});

it('shows both dates for a multi-day event', () => {
  const when = formatEventWhen({ startsAt: '2026-04-02T19:00:00Z', endsAt: '2026-04-05T08:30:00Z', timeZone: 'Europe/Paris' });
  expect(when).toMatch(/2 Apr 2026, 9:00 PM .*5 Apr 2026, 10:30 AM/);
});
