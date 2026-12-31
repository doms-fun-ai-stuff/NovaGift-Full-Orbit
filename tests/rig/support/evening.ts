import { randomUUID } from 'node:crypto';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { fromZonedTime } from 'date-fns-tz';
import { runClock } from '../../../scripts/rig/clock.mjs';
import type { StudioApi } from './api';
import { listMail } from './mail';
import type { Rig } from './rig';

/** What the journeys of one evening share: an event, its guests, its door, the server's clock and the phones' clocks. */

export const ZONE = 'America/Toronto';

/** The event line on, on the simulation, and nobody else on the network. The copy may be any. */
export function requireEvening(rig: Rig) {
  if (rig.mode !== 'sim' || process.env.RIG_LOOPBACK_ONLY !== '1' || !rig.clockFile) throw new Error('Run on a private simulation that has the event line on');
}

/** The local date `days` from now at the venue, as 2027-01-02. */
export const localDay = (days: number) => new Intl.DateTimeFormat('en-CA', { timeZone: ZONE }).format(new Date(Date.now() + days * 86_400_000));
/** A wall-clock time at the venue: at('2027-01-02', '19:30'). */
export const at = (day: string, time: string) => fromZonedTime(`${day}T${time}:00`, ZONE);

/** The server's clock. It is moved in one step, never through the real time in between. */
export const serverClock = {
  offset(rig: Rig): number {
    const { code, lines } = runClock(['show'], { NOVAGIFT_CLOCK_FILE: rig.clockFile!, NOVAGIFT_TEST_CLOCK: '1' });
    const found = /\((-?\d+) ms\)/.exec(lines[0]);
    if (code !== 0 || !found) throw new Error('the test clock does not answer');
    return Number(found[1]);
  },
  set(rig: Rig, moment: Date) {
    const seconds = Math.round((moment.getTime() - Date.now() - serverClock.offset(rig)) / 1000);
    if (!seconds) return;
    const { code } = runClock([`${seconds > 0 ? '+' : '-'}${Math.abs(seconds)}s`], { NOVAGIFT_CLOCK_FILE: rig.clockFile!, NOVAGIFT_TEST_CLOCK: '1' });
    if (code !== 0) throw new Error('the test clock was not moved');
  },
  reset(rig: Rig) {
    runClock(['reset'], { NOVAGIFT_CLOCK_FILE: rig.clockFile!, NOVAGIFT_TEST_CLOCK: '1' });
  },
};

/** The server looks at its moved clock four times a second. An event or a door sooner than that would still meet the old time. */
const clockSeen = () => new Promise((done) => setTimeout(done, 300));

const SHIFT = 'test.phone.shift';
/**
 * A phone whose clock is wrong by `error`. Its time is the server's plus that error, so follow() has to be called after
 * the server's clock was moved. Only Date is changed: timers, frames and network run as they do.
 */
export async function wrongClock(context: BrowserContext, rig: Rig, error: number) {
  await context.addInitScript(([key, start]) => {
    if (location.origin === 'null') return;
    let shift = Number(localStorage.getItem(key as string) ?? start);
    const Real = Date;
    Object.assign(window, { setPhoneShift: (ms: number) => { shift = ms; localStorage.setItem(key as string, String(ms)); } });
    window.Date = new Proxy(Real, {
      construct: (target, args, self) => Reflect.construct(target, args.length ? args : [Real.now() + shift], self),
      apply: () => new Real(Real.now() + shift).toString(),
      get: (target, name) => (name === 'now' ? () => Real.now() + shift : Reflect.get(target, name)),
    });
  }, [SHIFT, serverClock.offset(rig) + error] as const);
  return {
    follow: (page: Page) => page.evaluate((ms) => (window as unknown as { setPhoneShift: (ms: number) => void }).setPhoneShift(ms), serverClock.offset(rig) + error),
  };
}

export type Times = { startsAt: Date; endsAt: Date; rsvpUntil: Date };
export async function createEvening(host: StudioApi, times: Times, { name = 'After Hours Toronto', venue = 'Harbour House', capacity = 10 } = {}) {
  await clockSeen();
  const made = await host.raw<{ event: { id: string } }>('POST', '/api/tickets/events', {
    requestId: randomUUID(), name, venue, timeZone: ZONE, capacity, identityCheck: false, passArtwork: 0,
    startsAt: times.startsAt.toISOString(), endsAt: times.endsAt.toISOString(), rsvpUntil: times.rsvpUntil.toISOString(),
  });
  expect([200, 201], 'the event is created').toContain(made.status);
  return { id: made.body.event.id, path: '/api/tickets/events/' + made.body.event.id };
}

/** Invites people and gives each one's private link, read from the captured email. */
export async function invite(rig: Rig, host: StudioApi, event: { path: string }, names: readonly string[], confirmed: boolean) {
  const people = names.map((name) => ({ name, email: `${name.split(' ')[0].toLowerCase()}-${randomUUID()}@inbox.test` }));
  const sent = await host.raw<{ created: number }>('POST', event.path + '/invite', { rows: people, confirmed, preview: false });
  expect(sent.body.created, 'all are invited').toBe(people.length);
  const links = new Map<string, URL>();
  for (const { name, email } of people) {
    const [mail] = await listMail(rig, { to: email });
    const link = mail?.links.map((url) => new URL(url)).find((url) => url.origin === rig.web && url.pathname === '/ticket' && url.hash);
    if (!link) throw new Error('an invitation without a private link');
    links.set(name, link);
  }
  return { people, link: (name: string) => links.get(name)! };
}

async function call<T>(rig: Rig, path: string, body: object): Promise<T> {
  const res = await fetch(rig.web + '/api/tickets/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(200);
  return (await res.json()) as T;
}

/** A guest without a browser: opens the link once, then replies. */
export async function guestOf(rig: Rig, link: URL) {
  const { session } = await call<{ session: string }>(rig, 'guest/open', { invite: link.hash.slice(1) });
  return { reply: (accept: boolean) => call(rig, 'guest/rsvp', { session, accept }) };
}

/** A paired door that admits by name, as staff do for somebody whose phone is flat. */
export async function openDoor(rig: Rig, host: StudioApi, event: { path: string }, gate = 'East') {
  await clockSeen();
  const device = await host.raw<{ setup: string }>('POST', event.path + '/devices', { operator: 'Nina', gate });
  const { session } = await call<{ session: string }>(rig, 'gate/pair', { setup: device.body.setup });
  return {
    async admit(name: string) {
      const { guests } = await call<{ guests: { guestId: string; name: string }[] }>(rig, 'gate/lookup', { session, q: name });
      const [guest] = guests.filter((g) => g.name === name);
      const decision = await call<{ outcome: string }>(rig, 'gate/scan', { session, guestId: guest?.guestId, attemptId: randomUUID() });
      expect(decision.outcome, 'the door lets this guest in').toBe('ADMITTED');
    },
  };
}
