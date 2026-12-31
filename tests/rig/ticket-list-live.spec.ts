import { expect, type Browser, type Page, type Route } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from './support/api';
import { hostBrowser } from './support/browser';
import { at, createEvening, guestOf, invite, localDay, openDoor, requireEvening, serverClock, wrongClock } from './support/evening';
import { loadRig, type Rig } from './support/rig';
import { test } from './ticket-owned';

/**
 * The host's guest list that keeps itself true: two tabs of the host, a door and guests change one list at the same time,
 * and nobody presses Refresh. Every change has to appear by itself in every tab, and the longest delay is measured. An old
 * answer may never pass for a new one.
 */

const HOUR = 3_600_000;
/** How long a change may take to appear by itself. The measured longest delay is printed: only that may be promised. */
const BY_ITSELF = 25_000;
const soft = expect.configure({ soft: true });

type Guest = { id: string; name: string; status: string; checkedInAt: string | null };
type Detail = { event: { registered: number; invited: number; checkedIn: number }; guests: Guest[] };

const row = (page: Page, name: string) => page.getByTestId('guest-row').filter({ has: page.getByTestId('guest-name').getByText(name, { exact: true }) });
const stands = (page: Page, name: string, status: string) => expect(row(page, name)).toHaveAttribute('data-guest-status', status, { timeout: BY_ITSELF });
const entered = (page: Page, name: string) => expect(row(page, name).getByTestId('guest-checked-in')).toBeVisible({ timeout: BY_ITSELF });
const number = async (page: Page, testId: string) => Number(/\d+/.exec(await page.getByTestId(testId).locator('dd').first().innerText())?.[0]);
const isList = (url: URL) => /^\/api\/tickets\/events\/[^/]+\/?$/.test(url.pathname);

/** An event that is going on, by the server's clock, with its host and its guests. */
async function party(rig: Rig, ownEvent: (host: StudioApi, path: string) => void, names: { confirmed?: string[]; invited?: string[] }) {
  const key = Keypair.random();
  const host = await StudioApi.signIn(rig, key);
  const minutes = (n: number) => new Date(Date.now() + serverClock.offset(rig) + n * 60_000);
  const event = await createEvening(host, { startsAt: minutes(-10), endsAt: minutes(180), rsvpUntil: minutes(170) });
  ownEvent(host, event.path);
  const sure = names.confirmed?.length ? await invite(rig, host, event, names.confirmed, true) : null;
  const asked = names.invited?.length ? await invite(rig, host, event, names.invited, false) : null;
  const truth = async () => (await host.raw<Detail>('GET', event.path)).body;
  return { key, host, event, sure, asked, truth };
}

/** One of the host's tabs, each in a browser of its own, with the times of its list readings. */
async function tab(browser: Browser, rig: Rig, key: Keypair, id: string, { clockError = 0, first }: { clockError?: number; first?: string } = {}) {
  const { context, page } = await hostBrowser(browser, rig, key);
  if (clockError) await wrongClock(context, rig, clockError);
  const reads: number[] = [];
  page.on('request', (request) => { if (request.method() === 'GET' && isList(new URL(request.url()))) reads.push(Date.now()); });
  await page.goto('/studio/events/' + id);
  await expect(page.getByTestId('ticket-event-page')).toBeVisible();
  if (first) await expect(row(page, first)).toBeVisible({ timeout: 30_000 });
  // Every email of the invitations is settled: the page has no reason of its own left to read again.
  await expect(page.locator('[data-testid="guest-row"][data-guest-delivery="PENDING"]')).toHaveCount(0, { timeout: 30_000 });
  return { context, page, reads };
}

/** What a page that is not looked at does: the page is told that it is hidden, as a browser tells it. */
const look = (page: Page, visible: boolean) => page.evaluate((seen) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => !seen });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (seen ? 'visible' : 'hidden') });
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  if (seen) window.dispatchEvent(new Event('focus'));
}, visible);

test.afterEach(() => serverClock.reset(loadRig()));

test('Two host tabs, a door and guests on one list: every change appears by itself in both tabs', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  test.setTimeout(9 * 60_000);
  const { key, host, event, asked, truth } = await party(rig, ownEvent, { confirmed: ['Dana Dove', 'Finn Fox'], invited: ['Ada Lovelace', 'Ben Bell', 'Cleo Clay'] });
  const one = await tab(browser, rig, key, event.id, { first: 'Dana Dove' });
  const two = await tab(browser, rig, key, event.id, { first: 'Dana Dove' });
  const pages = [one.page, two.page];
  const door = await openDoor(rig, host, event);
  const ada = await guestOf(rig, asked!.link('Ada Lovelace'));
  const ben = await guestOf(rig, asked!.link('Ben Bell'));
  const began = Date.now();
  const delays: { change: string; seconds: number[] }[] = [];
  /** Makes one change and waits for it in both tabs, each with its own watch. A change that stays away is a soft failure. */
  const change = async (what: string, act: () => Promise<unknown>, seen: (page: Page) => Promise<unknown>) => {
    await act();
    const start = performance.now();
    const seconds = await Promise.all(pages.map(async (page) => {
      const came = await seen(page).then(() => true, () => false);
      return came ? Math.round((performance.now() - start) / 100) / 10 : Infinity;
    }));
    delays.push({ change: what, seconds });
    soft(seconds.every(Number.isFinite), `${what}: seen by itself in both tabs within ${BY_ITSELF / 1000} s (seconds: ${seconds.join(' and ')})`).toBe(true);
  };

  try {
    await change('Ada accepts', () => ada.reply(true), (page) => stands(page, 'Ada Lovelace', 'CONFIRMED'));
    await change('the door lets Dana in', () => door.admit('Dana Dove'), (page) => entered(page, 'Dana Dove'));
    await change('Ben declines', () => ben.reply(false), (page) => stands(page, 'Ben Bell', 'DECLINED'));
    await change('the first tab cancels Cleo', async () => {
      await row(one.page, 'Cleo Clay').getByTestId('guest-cancel').click();
      await one.page.getByTestId('guest-cancel-confirm').click();
      await expect.poll(async () => (await truth()).guests.find((g) => g.name === 'Cleo Clay')?.status).toBe('CANCELLED');
    }, (page) => stands(page, 'Cleo Clay', 'CANCELLED'));
    await change('a new guest is invited', () => invite(rig, host, event, ['Eve Elm'], true), (page) => expect(row(page, 'Eve Elm')).toBeVisible({ timeout: BY_ITSELF }));
    await change('three things at one moment', () => Promise.all([door.admit('Ada Lovelace'), door.admit('Finn Fox'), ben.reply(true)]), async (page) => {
      await Promise.all([entered(page, 'Ada Lovelace'), entered(page, 'Finn Fox'), stands(page, 'Ben Bell', 'CONFIRMED')]);
    });

    await test.step('at rest: both tabs say what the server says, and the numbers agree with the rows', async () => {
      const { event: numbers, guests } = await truth();
      for (const page of pages) {
        const listed = await page.getByTestId('guest-row').evaluateAll((rows) => rows.map((r) => [
          r.querySelector('[data-testid="guest-name"]')!.textContent!.trim(), r.getAttribute('data-guest-status'), !!r.querySelector('[data-testid="guest-checked-in"]'),
        ]));
        const byName = (a: unknown[], b: unknown[]) => String(a[0]).localeCompare(String(b[0])); // the page sorts by name, the server by invitation
        soft([...listed].sort(byName)).toEqual(guests.map((g) => [g.name, g.status, !!g.checkedInAt]).sort(byName));
        soft(await number(page, 'event-checked-in'), 'checked in').toBe(numbers.checkedIn);
        soft(await number(page, 'event-registered'), 'registered').toBe(numbers.registered);
      }
    });
  } finally {
    const minutes = (Date.now() - began) / 60_000;
    const longest = Math.max(...delays.flatMap((d) => d.seconds));
    const words = [
      ...delays.map((d) => `${d.change}: ${d.seconds.map((s) => (Number.isFinite(s) ? s + ' s' : 'not seen')).join(' and ')}`),
      `longest delay: ${Number.isFinite(longest) ? longest + ' s' : `more than ${BY_ITSELF / 1000} s`}`,
      `readings of the list a minute: ${[one, two].map((t) => (t.reads.filter((time) => time >= began).length / minutes).toFixed(1)).join(' and ')}`,
    ];
    for (const line of words) console.log('[list] ' + line);
    await Promise.all([one.context.close(), two.context.close()]);
  }
});

test('The filters Checked in and Not arrived yet move with the door, and their numbers agree with the rows', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  test.setTimeout(4 * 60_000);
  const { key, host, event } = await party(rig, ownEvent, { confirmed: ['Ada Lovelace', 'Ben Bell', 'Dana Dove'], invited: ['Cleo Clay'] });
  const { context, page } = await tab(browser, rig, key, event.id, { first: 'Ada Lovelace' });
  const filter = (name: RegExp) => page.getByRole('group', { name: 'Show guests' }).getByRole('button', { name });
  const names = async () => (await page.getByTestId('guest-name').allInnerTexts()).map((name) => name.trim()).sort();
  const count = async (name: RegExp) => Number(/\d+/.exec(await filter(name).innerText())?.[0]);
  try {
    const door = await openDoor(rig, host, event);
    await door.admit('Dana Dove');
    await expect(filter(/^Checked in/)).toBeVisible();
    await expect.poll(() => count(/^Checked in/), { timeout: BY_ITSELF }).toBe(1);
    await filter(/^Checked in/).click();
    await expect.poll(names).toEqual(['Dana Dove']);
    await filter(/^Not arrived yet/).click();
    // Cleo has not said yes: nobody waits for Cleo at the door.
    await expect.poll(names).toEqual(['Ada Lovelace', 'Ben Bell']);
    expect(await count(/^Not arrived yet/)).toBe(2);
    await door.admit('Ada Lovelace');
    await expect.poll(names, { timeout: BY_ITSELF, message: 'the open filter lets Ada go by itself' }).toEqual(['Ben Bell']);
    expect([await count(/^Checked in/), await count(/^Not arrived yet/), await number(page, 'event-checked-in')]).toEqual([2, 1, 2]);
  } finally {
    await context.close();
  }
});

test('As of: the time is the server’s, and a list that could not be read says that it is old', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  test.setTimeout(5 * 60_000);
  // Quarter past nine in the evening at the venue, two days on by the server's clock. The host's computer is five hours behind
  // the real time: a sign-in keeps the real time for its fifteen minutes, and a computer that runs ahead of it is asked to sign in again.
  serverClock.set(rig, at(localDay(2), '21:15'));
  const { key, event } = await party(rig, ownEvent, { confirmed: ['Ada Lovelace'] });
  const { context, page } = await tab(browser, rig, key, event.id, { clockError: -serverClock.offset(rig) - 5 * HOUR, first: 'Ada Lovelace' });
  const asOf = page.getByText(/As of \d{1,2}:\d{2}/).first();
  try {
    await expect(asOf, 'the server’s time at the venue, not this computer’s').toContainText(/As of 9:1\d/);
    await page.emulateMedia({ media: 'print' });
    await expect(asOf, 'a printed list carries its time').toBeVisible();
    await page.emulateMedia({ media: null });

    const lost = (route: Route) => (isList(new URL(route.request().url())) ? route.abort() : route.fallback());
    await context.route('**/api/tickets/events/**', lost);
    await expect(page.getByTestId('ticket-event-stale'), 'the host is told by itself').toBeVisible({ timeout: 2 * BY_ITSELF });
    await expect(asOf, 'the old time stays with the old list').toContainText(/As of 9:1\d/);
    // Gone or grey: either is right.
    const cancel = row(page, 'Ada Lovelace').getByTestId('guest-cancel');
    await expect.poll(async () => (await cancel.count()) > 0 && (await cancel.isEnabled()), { message: 'nothing is cancelled from an old list' }).toBe(false);
    await context.unroute('**/api/tickets/events/**', lost);
    await expect(page.getByTestId('ticket-event-stale'), 'and it recovers by itself').toHaveCount(0, { timeout: 2 * BY_ITSELF });
  } finally {
    await context.close();
  }
});

test('An answer that was on its way for long never puts an old state back', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  test.setTimeout(4 * 60_000);
  const { key, host, event } = await party(rig, ownEvent, { confirmed: ['Ada Lovelace', 'Ben Bell'] });
  const { context, page } = await tab(browser, rig, key, event.id, { first: 'Ada Lovelace' });
  const door = await openDoor(rig, host, event);
  let release = () => {};
  const held = new Promise<void>((done) => { release = done; });
  let caught = () => {};
  const old = new Promise<void>((done) => { caught = done; });
  let first = true;
  await context.route('**/api/tickets/events/**', async (route) => {
    if (!first || route.request().method() !== 'GET' || !isList(new URL(route.request().url()))) return route.fallback();
    first = false;
    // Taken from the server now, given to the page much later.
    const answer = await route.fetch();
    caught();
    await held;
    await route.fulfill({ response: answer }).catch(() => {});
  });
  try {
    // The page reads by itself, and that answer is held back.
    await Promise.race([old, new Promise((_, no) => setTimeout(() => no(new Error('the page never read its list by itself')), BY_ITSELF))]);
    await door.admit('Ada Lovelace');
    // The host cancels Ben meanwhile, which brings a newer list.
    await row(page, 'Ben Bell').getByTestId('guest-cancel').click();
    await page.getByTestId('guest-cancel-confirm').click();
    await stands(page, 'Ben Bell', 'CANCELLED');
    await entered(page, 'Ada Lovelace');
    const watch = page.evaluate((ms) => new Promise<string[]>((done) => {
      const seen = new Set<string>();
      const note = () => document.querySelectorAll('[data-testid="guest-row"]').forEach((r) => seen.add(`${r.querySelector('[data-testid="guest-name"]')!.textContent!.trim()} ${r.getAttribute('data-guest-status')} ${r.querySelector('[data-testid="guest-checked-in"]') ? 'in' : 'out'}`));
      const observer = new MutationObserver(note);
      observer.observe(document.body, { subtree: true, childList: true, attributes: true });
      note();
      setTimeout(() => { observer.disconnect(); done([...seen].sort()); }, ms);
    }), 5_000);
    release();
    expect(await watch, 'the old answer is never on the screen, not for a moment').toEqual(['Ada Lovelace CONFIRMED in', 'Ben Bell CANCELLED out']);
  } finally {
    release();
    await context.close();
  }
});

test('A dialog about a guest who enters meanwhile knows it, and cancels nobody', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  test.setTimeout(3 * 60_000);
  const { key, host, event, truth } = await party(rig, ownEvent, { confirmed: ['Ada Lovelace', 'Ben Bell'] });
  const { context, page } = await tab(browser, rig, key, event.id, { first: 'Ada Lovelace' });
  try {
    await row(page, 'Ada Lovelace').getByTestId('guest-cancel').click();
    const confirm = page.getByTestId('guest-cancel-confirm');
    await expect(confirm).toBeEnabled();
    await (await openDoor(rig, host, event)).admit('Ada Lovelace');
    // Closed, or without the button, or with a button that cannot be pressed: each is right. Offering it still is not.
    await expect.poll(async () => (await confirm.count()) > 0 && (await confirm.isEnabled()), { timeout: BY_ITSELF, message: 'the cancel button is still offered' }).toBe(false);
    await expect(page.getByText(/(already|has) (been )?(entered|checked in|admitted|arrived|in\b)/i).first(), 'the host is told why').toBeVisible();
    const ada = (await truth()).guests.find((g) => g.name === 'Ada Lovelace')!;
    expect([ada.status, !!ada.checkedInAt]).toEqual(['CONFIRMED', true]);
  } finally {
    await context.close();
  }
});

test('A list that reads itself leaves the host’s hands alone: typed search, focus and order stay', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  test.setTimeout(3 * 60_000);
  const { key, host, event } = await party(rig, ownEvent, { confirmed: ['Ada Lovelace', 'Adam Ash', 'Adele Arch', 'Ben Bell'] });
  const { context, page } = await tab(browser, rig, key, event.id, { first: 'Ada Lovelace' });
  const search = page.locator('#roster-search');
  const names = async () => (await page.getByTestId('guest-name').allInnerTexts()).map((name) => name.trim());
  try {
    await search.click();
    await search.pressSequentially('Ad');
    await expect.poll(names).toHaveLength(3);
    const before = await names();
    const place = await row(page, 'Adele Arch').boundingBox();
    await (await openDoor(rig, host, event)).admit('Adam Ash');
    await entered(page, 'Adam Ash');
    await expect(search).toBeFocused();
    await search.pressSequentially('e');
    await expect(search).toHaveValue('Ade');
    await search.press('Backspace');
    await expect(search).toHaveValue('Ad');
    expect(await names(), 'nobody changes place').toEqual(before);
    // "Checked in" makes a row above a line higher. A finger that was on the middle of this row has to be on it still.
    const now = await row(page, 'Adele Arch').boundingBox();
    const finger = place!.y + place!.height / 2;
    expect(finger > now!.y && finger < now!.y + now!.height, `the row under the finger stays under it (moved ${Math.round(now!.y - place!.y)} of ${Math.round(now!.height)} pixels)`).toBe(true);
  } finally {
    await context.close();
  }
});

test('The list rests while nobody looks and while the server asks it to wait, and goes on by itself', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  test.setTimeout(6 * 60_000);
  const { key, host, event } = await party(rig, ownEvent, { confirmed: ['Ada Lovelace', 'Ben Bell'] });
  const { context, page, reads } = await tab(browser, rig, key, event.id, { first: 'Ada Lovelace' });
  const door = await openDoor(rig, host, event);
  const since = (time: number) => reads.filter((read) => read > time).length;
  try {
    const open = Date.now();
    await expect.poll(() => since(open), { timeout: BY_ITSELF, message: 'an open list reads by itself' }).toBeGreaterThan(0);

    await test.step('hidden: no reading; back: the newest state at once', async () => {
      await look(page, false);
      await page.waitForTimeout(1_000);
      const hidden = Date.now();
      await door.admit('Ada Lovelace');
      await page.waitForTimeout(BY_ITSELF);
      expect(since(hidden), 'readings while hidden').toBe(0);
      await look(page, true);
      await expect(row(page, 'Ada Lovelace').getByTestId('guest-checked-in')).toBeVisible({ timeout: 5_000 });
    });

    await test.step('told to wait 40 seconds: it waits, says that the list is old, and goes on', async () => {
      let refused = 0;
      const full = (route: Route) => {
        if (route.request().method() !== 'GET' || !isList(new URL(route.request().url())) || refused) return route.fallback();
        refused = Date.now();
        return route.fulfill({ status: 429, headers: { 'Retry-After': '40' }, contentType: 'application/json', body: JSON.stringify({ error: 'rate_limited', message: 'Too many requests. Wait before trying again.' }) });
      };
      await context.route('**/api/tickets/events/**', full);
      await expect.poll(() => refused, { timeout: BY_ITSELF }).toBeGreaterThan(0);
      await door.admit('Ben Bell');
      await page.waitForTimeout(Math.max(0, refused + 38_000 - Date.now()));
      expect(since(refused + 500), 'readings while it was told to wait').toBe(0);
      await expect(page.getByTestId('ticket-event-stale')).toBeVisible();
      await entered(page, 'Ben Bell');
      await expect(page.getByTestId('ticket-event-stale')).toHaveCount(0);
    });
  } finally {
    await context.close();
  }
});
