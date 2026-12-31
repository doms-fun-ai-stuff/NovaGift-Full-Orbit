import { expect, it } from 'vitest';
import { renderEventCancelledEmail, renderGuestCancelledEmail, renderLinkEmail } from '../lib/tickets/emails.js';
import { calendarData, googleCalendarUrl } from '../shared/calendar.js';

const event = {
  name: 'After Hours',
  venue: 'The Hall',
  timeZone: 'America/Toronto',
  identityCheck: true,
  startsAt: new Date('2036-12-29T01:00:00Z'),
  endsAt: new Date('2036-12-29T05:00:00Z'),
  rsvpUntil: new Date('2036-12-29T00:00:00Z'),
};

it('asks the guest to remove a calendar copy for either cancellation, with no calendar link', () => {
  const params = { event, guestName: 'Maya', reason: 'Weather' };
  for (const mail of [renderEventCancelledEmail(params), renderGuestCancelledEmail(params)]) {
    for (const body of [mail.text, mail.html]) {
      expect(/calendar, remove it there/i.test(body)).toBe(true);
      expect(/calendar\.google|\badded\b/i.test(body)).toBe(false);
    }
  }
});

const confirmed = {
  event: { ...event, name: 'Night 🎁 & #4', venue: 'The "Hall" + Gardens' },
  guestName: 'Maya',
  url: 'https://example.invalid/ticket',
  confirmed: true,
  offerCalendar: true,
  purpose: 'INVITE' as const,
};

it.each(['INVITE', 'RESEND', 'REISSUE', 'RECOVERY'] as const)(
  'keeps the primary ticket link and escapes the public Google link once for confirmed %s mail',
  (purpose) => {
    const { text, html } = renderLinkEmail({ ...confirmed, purpose });
    const data = calendarData({
      ...confirmed.event,
      startsAt: event.startsAt.toISOString(),
      endsAt: event.endsAt.toISOString(),
    })!;
    const google = googleCalendarUrl(data)!;
    // Assert booleans only so a failed check cannot print an invitation.
    expect(text.includes('Add to Google Calendar: ' + google)).toBe(true);
    expect(html.includes('href="' + google.replaceAll('&', '&amp;') + '"')).toBe(true);
    expect(html.includes('rel="noopener noreferrer"')).toBe(true);
    for (const body of [text, html]) {
      expect(body.includes(confirmed.url)).toBe(true);
      expect(body.indexOf('Open your ticket') < body.indexOf('Add to Google Calendar')).toBe(true);
      expect(body.match(/calendar\.google\.com/g)?.length).toBe(1);
      expect(/\badded\b|\.ics\b/i.test(body)).toBe(false);
    }
  }
);

it('omits the secondary link for invitations, uncertain status, private text and oversized URLs', () => {
  for (const changes of [
    { confirmed: false },
    { offerCalendar: undefined },
    { offerCalendar: false },
    { event: { ...event, name: 'host@example.invalid' } },
    { event: { ...event, name: '界'.repeat(120), venue: '界'.repeat(200) } },
  ]) {
    const mail = renderLinkEmail({ ...confirmed, ...changes });
    for (const body of [mail.html, mail.text]) {
      expect(body.includes(confirmed.url)).toBe(true);
      expect(/Add to Google Calendar|calendar\.google/.test(body)).toBe(false);
    }
  }
});
