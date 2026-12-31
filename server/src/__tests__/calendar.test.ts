import { describe, expect, it } from 'vitest';
import { calendarData, googleCalendarUrl, toIcs } from '../shared/calendar.js';

const event = {
  name: '  A 🎁 & #4 "yes" + \'no\'  ',
  venue: 'Hall, A; East\\West',
  startsAt: '2026-11-01T01:15:00-04:00',
  endsAt: '2026-11-01T01:45:00-05:00',
  timeZone: 'America/Toronto',
};
const stamp = '2026-10-30T18:36:12.431Z';
const unfold = (file: string) => file.replace(/\r\n /g, '');
const publicData = calendarData(event)!;

describe('calendar exports', () => {
  it('encodes the template once, using UTC instants across the repeated hour', () => {
    const url = googleCalendarUrl(publicData)!;
    expect(url).toMatch(
      /^https:\/\/calendar.google.com\/calendar\/r\/eventedit\?action=TEMPLATE&dates=20261101T051500Z%2F20261101T064500Z&stz=America%2FToronto&etz=America%2FToronto&details=/
    );
    expect(url).toContain(
      '&location=Hall%2C+A%3B+East%5CWest&text=A+%F0%9F%8E%81+%26+%234+%22yes%22+%2B+%27no%27'
    );
    const fields = new URL(url).searchParams;
    expect([...fields.keys()]).toEqual([
      'action',
      'dates',
      'stz',
      'etz',
      'details',
      'location',
      'text',
    ]);
    expect(fields.get('text')).toBe(event.name.trim());
    expect(fields.get('location')).toBe(event.venue);
    const file = unfold(toIcs(publicData, stamp));
    expect(file).toContain(
      'DTSTAMP:20261030T183612Z\r\nDTSTART:20261101T051500Z\r\nDTEND:20261101T064500Z'
    );
    expect(file).toContain('SUMMARY:' + event.name.trim());
    expect(file).toContain('LOCATION:Hall\\, A\\; East\\\\West');
    expect(file).toContain('America/Toronto');
    expect(file).toContain('DESCRIPTION:' + fields.get('details'));
    expect(fields.get('details')).toMatch(/^Open the tab .*invitation .*new link[^.]*\.$/);
    expect(fields.get('details')).not.toMatch(/@|https?:|\/passes|#|added/i);
  });

  it('folds every physical line at 75 octets without splitting a character or introducing properties', () => {
    const name = '  Fest\r\nATTENDEE:x\nEND:VEVENT\rBEGIN:VALARM\t' + '🎁é'.repeat(50);
    const venue = '  North \n  Gate\r\nDESCRIPTION:other ';
    const data = calendarData({ ...event, name, venue })!;
    const file = toIcs(data, stamp);
    expect(file.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(file.replaceAll('\r\n', '')).not.toMatch(/[\n\r]/);
    for (const line of file.split('\r\n')) {
      expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
      expect(Buffer.from(line).toString()).toBe(line);
    }
    expect(file).toContain('\r\n ');
    const logical = unfold(file);
    expect(logical.match(/^END:VEVENT/gm)).toHaveLength(1);
    expect(logical.match(/^DESCRIPTION:/gm)).toHaveLength(1);
    expect(logical).not.toMatch(/^(ATTENDEE|BEGIN:VALARM)/m);
    const params = new URL(googleCalendarUrl(data)!).searchParams;
    expect(params.get('text')).toBe(name.replace(/\s+/g, ' ').trim());
    expect(params.get('location')).toBe('North Gate DESCRIPTION:other');
    expect(logical).toContain('SUMMARY:' + params.get('text'));
  });

  it('limits the complete encoded Google URL to 2048 bytes without shortening the file', () => {
    const long = { ...event, name: '界'.repeat(120), venue: '界'.repeat(200) };
    const data = calendarData(long)!;
    expect(googleCalendarUrl(data)).toBeNull();
    expect(unfold(toIcs(data, stamp))).toContain('LOCATION:' + long.venue);
    const base = { ...event, name: '界'.repeat(110), venue: '界'.repeat(80) };
    const remain = 2048 - Buffer.byteLength(googleCalendarUrl(calendarData(base)!)!);
    const exact = { ...base, venue: base.venue + ''.padEnd(remain, 'a.') };
    expect(Buffer.byteLength(googleCalendarUrl(calendarData(exact)!)!)).toBe(2048);
    expect(googleCalendarUrl(calendarData({ ...exact, venue: exact.venue + '!' })!)).toBeNull();
  });

  it('selects only five fields and uses the same opaque UID for all guests and exports of an event', () => {
    const extra = {
      ...event,
      edition: 'private-edition',
      id: 'internal-id',
      entrance: 'Side entrance',
      guest: 'Maya',
      code: 'secret-code',
      email: 'someone@example.invalid',
      url: 'https://example.invalid/private',
      wallet: 'private-wallet',
      identityCheck: true,
      accessLabel: 'backstage',
    };
    const data = calendarData(extra)!;
    expect(data).toEqual(publicData);
    const first = toIcs(data, stamp);
    const second = toIcs(publicData, Date.parse(stamp) + 60_000);
    const uid = (s: string) => unfold(s).match(/^UID:(.+)$/m)?.[1];
    expect(uid(first)).toMatch(/^[a-f0-9]{32,64}$/);
    expect(uid(second)).toEqual(uid(first));
    expect(uid(toIcs(calendarData({ ...event, venue: 'Other' })!, stamp))).not.toEqual(uid(first));
    for (const output of [
      unfold(first),
      decodeURIComponent(googleCalendarUrl(data)!.replace(/\+/g, ' ')),
    ]) {
      expect(output).not.toMatch(
        /private|internal-id|Maya|entrance|secret|@|backstage|photo ID|alarm|organizer|attendee/i
      );
    }
  });

  it('refuses invalid dates, missing or reversed times, an unknown zone and empty text', () => {
    for (const invalid of [
      { timeZone: 'Bogus/Place' },
      { startsAt: '2026-12-01' },
      { startsAt: '2026-02-30T10:00Z' },
      { endsAt: event.startsAt },
      { startsAt: '2026-12-01T01:00:00Z' },
      { venue: ' \n' },
      { name: '' },
    ]) {
      expect(calendarData({ ...event, ...invalid })).toBeNull();
    }
    expect(() => toIcs(publicData, 'bad')).toThrow();
  });

  it('refuses pasted guest credentials, wallets, email, links and remaining controls in either field', () => {
    for (const value of [
      'ngt1' + 'Z'.repeat(43),
      'z'.repeat(43),
      'G' + 'A'.repeat(55),
      'a+b@example.invalid',
      'https://example.invalid/ticket#private',
      'hi\u0000there',
      'hi\u009fthere',
      'eyJabc.def.ghi',
    ]) {
      for (const field of ['venue', 'name']) {
        expect(calendarData({ ...event, [field]: 'Hall ' + value })).toBeNull();
      }
    }
  });
});
