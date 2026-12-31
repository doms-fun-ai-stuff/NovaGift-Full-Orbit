import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type Browser, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from './support/api';
import { guestBrowser } from './support/browser';
import { ZONE, at, createEvening, invite, localDay, openDoor, requireEvening, serverClock, wrongClock, type Times } from './support/evening';
import { loadRig, type Rig } from './support/rig';
import { guestView, test } from './ticket-owned';

/**
 * The pass that knows the day: what a guest is offered first after confirming, on the day, after entering and after the
 * end. The server's clock is moved through the evening while the page stays open, and each phone's own clock is wrong by
 * nine hours, one ahead and one behind: only the server's time may count.
 *
 * Steps are checked softly, so that one run says everything that is not so.
 */

const HOUR = 3_600_000;
/** The page reads its pass again every 30 seconds. It has to change by itself, without a reload or a touch. */
const BY_ITSELF = 45_000;
const soft = expect.configure({ soft: true });
/** Twenty seconds before: time enough to read the pass again and to see the moment pass. */
const justBefore = (moment: Date) => new Date(moment.getTime() - 20_000);

/** The words of the first actions under the event's name, in their order. */
const actions = (page: Page) =>
  page.locator('.pw-info .pw-actions').first().locator('button, a').allInnerTexts().then((all) => all.map((words) => words.trim().replace(/\s+/g, ' ')));
const firstTwo = async (page: Page) => (await actions(page)).slice(0, 2);
const named = (page: Page, name: RegExp | string) => page.getByRole('button', { name }).or(page.getByRole('link', { name }));
const dialog = (page: Page) => page.getByRole('dialog');
const closeDialog = async (page: Page) => {
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
};

/** Opens a private link on a phone whose clock is wrong by `error`, as far as the pass. */
async function phone(browser: Browser, rig: Rig, link: URL, { error = 0, classic = false, zone }: { error?: number; classic?: boolean; zone?: string } = {}) {
  const { context, page } = await guestBrowser(browser, rig, true);
  const clock = await wrongClock(context, rig, error);
  await context.route('**/*', (route) => (new URL(route.request().url()).origin === rig.web ? guestView(route) : route.abort()));
  if (zone) await (await context.newCDPSession(page)).send('Emulation.setTimezoneOverride', { timezoneId: zone });
  const url = new URL(link.href);
  if (classic) url.searchParams.set('classic', '1');
  await page.evaluate((to) => window.location.assign(to), url.href);
  await page.getByTestId('guest-open-invite').click();
  if (!classic) {
    await expect(page).toHaveURL(rig.web + '/passes');
    await expect(page.locator('#pw-event')).toBeVisible();
  }
  return { context, page, follow: () => clock.follow(page) };
}

/** An event with two confirmed guests, on a server whose clock stands at `start`. */
async function evening(rig: Rig, ownEvent: (host: StudioApi, path: string) => void, times: Times, start: Date, name?: string, venue?: string) {
  const host = await StudioApi.signIn(rig, Keypair.random());
  serverClock.set(rig, start);
  const event = await createEvening(host, times, { name, venue });
  ownEvent(host, event.path);
  return { host, event, guests: await invite(rig, host, event, ['Ada Lovelace', 'Ben Bell'], true) };
}

test.afterEach(() => serverClock.reset(loadRig()));

test('One evening on two phones with wrong clocks: confirmed, the day, entered, past midnight, over', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  test.setTimeout(9 * 60_000);
  const before = localDay(2);
  const day = localDay(3);
  const after = localDay(4);
  const times = { startsAt: at(day, '19:30'), endsAt: at(after, '00:30'), rsvpUntil: at(day, '18:00') };
  const { host, event, guests } = await evening(rig, ownEvent, times, at(before, '23:50'));
  // Ada's phone believes it is morning on the day. Ben's believes that the evening before has not begun.
  const ada = await phone(browser, rig, guests.link('Ada Lovelace'), { error: 9 * HOUR });
  const ben = await phone(browser, rig, guests.link('Ben Bell'), { error: -9 * HOUR });
  const both = [ada, ben];
  const moveTo = async (moment: Date) => {
    serverClock.set(rig, moment);
    await Promise.all(both.map((p) => p.follow()));
  };

  try {
    await test.step('ten to midnight before the day: the ticket and the calendar, directions one step further', async () => {
      for (const { page } of both) {
        await soft.poll(() => firstTwo(page)).toEqual(['Show ticket', 'Add to calendar']);
        soft(await actions(page)).not.toContain('Get directions');
      }
      const more = named(ada.page, /^(More )?details$/i).first();
      await more.click();
      await soft(dialog(ada.page).getByRole('link', { name: /directions/i }), 'directions for somebody who plans the trip').toBeVisible();
      await closeDialog(ada.page);
    });

    await test.step('midnight passes: the day begins by itself, on both phones', async () => {
      await moveTo(at(day, '00:01'));
      await Promise.all(both.map(({ page }) => soft.poll(() => firstTwo(page), { timeout: BY_ITSELF }).toEqual(['Show ticket', 'Get directions'])));
      const show = named(ada.page, /^Show (ticket|QR code)$/).first();
      await show.click();
      await soft(ada.page.getByRole('img', { name: /QR|entry code/i }), 'the ticket is one touch away').toBeVisible();
      const way = await ben.page.getByRole('link', { name: 'Get directions' }).getAttribute('href', { timeout: 1_000 }).catch(() => null);
      soft(way && new URL(way).searchParams.get('destination')).toBe('Harbour House');
    });

    await test.step('Ada is let in: her entry and what holds if she leaves; Ben still has his ticket', async () => {
      await moveTo(at(day, '19:50'));
      const door = await openDoor(rig, host, event);
      await door.admit('Ada Lovelace');
      await soft.poll(() => firstTwo(ada.page), { timeout: BY_ITSELF }).toEqual(['Entry status', 'Re-entry instructions']);
      await soft(named(ada.page, 'View keepsake').first(), 'the keepsake is there at once').toBeVisible();
      await soft(named(ada.page, /^(Show ticket|Show QR code|Add to calendar)$/)).toHaveCount(0);
      soft(await firstTwo(ben.page)).toEqual(['Show ticket', 'Get directions']);
      if ((await actions(ada.page))[0] === 'Entry status') {
        await named(ada.page, 'Entry status').click();
        await soft(dialog(ada.page)).toContainText(/7:(49|50) PM/);
        await soft(dialog(ada.page)).toContainText('East');
        await closeDialog(ada.page);
        await named(ada.page, 'Re-entry instructions').click();
        await soft(dialog(ada.page)).toContainText(/lets you in once/i);
        await soft(dialog(ada.page)).toContainText(/ask the door staff/i);
        await soft(dialog(ada.page), 'no promise that NovaGift cannot keep').not.toContainText(/you (can|may) (re-?enter|come back in)|re-entry is allowed/i);
        await closeDialog(ada.page);
      }
    });

    await test.step('past midnight, before the end: nothing turns back', async () => {
      await moveTo(at(after, '00:10'));
      await Promise.all(both.map(({ page }) => page.reload()));
      await soft.poll(() => firstTwo(ada.page)).toEqual(['Entry status', 'Re-entry instructions']);
      await soft.poll(() => firstTwo(ben.page)).toEqual(['Show ticket', 'Get directions']);
    });

    await test.step('over: the keepsake comes first for Ada; Ben is told, and has no button that leads nowhere', async () => {
      // A guest who is in is read once a minute. The page carries the server's time on by itself, so the end has to pass in
      // real time, not in a jump of the test's clock.
      await moveTo(justBefore(times.endsAt));
      await Promise.all(both.map(({ page }) => page.reload()));
      await soft.poll(() => firstTwo(ada.page)).toEqual(['Entry status', 'Re-entry instructions']);
      await soft.poll(async () => (await actions(ada.page))[0], { timeout: BY_ITSELF }).toBe('View keepsake');
      await soft(ben.page.getByText(/\b(ended|over|finished|closed)\b/i).first()).toBeVisible({ timeout: BY_ITSELF });
      await soft(named(ben.page, /^(Show ticket|Show QR code|Add to calendar|View keepsake)$/)).toHaveCount(0);
    });
  } finally {
    await Promise.all(both.map((p) => p.context.close()));
  }
});

test('An event at half past midnight: its day begins twelve hours before, not at midnight', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  test.setTimeout(3 * 60_000);
  const eve = localDay(2);
  const day = localDay(3);
  const times = { startsAt: at(day, '00:30'), endsAt: at(day, '04:00'), rsvpUntil: at(day, '00:00') };
  const { guests } = await evening(rig, ownEvent, times, at(eve, '12:20'));
  const { context, page, follow } = await phone(browser, rig, guests.link('Ada Lovelace'));
  try {
    await soft.poll(() => firstTwo(page), { message: 'ten minutes too early' }).toEqual(['Show ticket', 'Add to calendar']);
    serverClock.set(rig, at(eve, '12:35'));
    await follow();
    await page.reload();
    await soft.poll(() => firstTwo(page), { message: 'five minutes into its day' }).toEqual(['Show ticket', 'Get directions']);
  } finally {
    await context.close();
  }
});

test('Add to calendar: Google by a link and a file for the others, right to the minute and with nothing private', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  test.setTimeout(3 * 60_000);
  const name = 'Rock & Roll #1: "Zoë’s 🎸 night"';
  const day = localDay(3);
  const times = { startsAt: at(day, '19:30'), endsAt: at(localDay(4), '00:30'), rsvpUntil: at(day, '18:00') };
  const { guests } = await evening(rig, ownEvent, times, new Date(), name);
  const { context, page } = await phone(browser, rig, guests.link('Ada Lovelace'));
  const stamp = (moment: Date) => moment.toISOString().replace(/[-:]|\.\d+/g, '');
  /** Nothing that belongs to the guest: compared here, so that no private text reaches the report. */
  const priv = [guests.people[0].name, 'Lovelace', guests.people[0].email, guests.link('Ada Lovelace').hash.slice(1)];
  const tells = (text: string) => priv.some((secret) => text.toLowerCase().includes(secret.toLowerCase()));
  try {
    await expect.poll(() => actions(page), { message: 'the calendar is offered in the first row' }).toContain('Add to calendar');
    await named(page, 'Add to calendar').first().click();
    const google = page.getByRole('link', { name: /google/i });
    await expect(google).toBeVisible();
    await soft(google).toHaveAttribute('target', '_blank');
    await soft(google).toHaveAttribute('rel', /noopener/);
    const url = new URL((await google.getAttribute('href'))!);
    soft(url.protocol + url.hostname).toBe('https:calendar.google.com');
    soft(url.searchParams.get('action')).toBe('TEMPLATE');
    soft(url.searchParams.get('text')).toBe(name);
    soft(url.searchParams.get('dates')).toBe(`${stamp(times.startsAt)}/${stamp(times.endsAt)}`);
    soft(url.searchParams.get('location')).toContain('Harbour House');
    soft(tells(decodeURIComponent(url.href)), 'Google learns nothing about the guest').toBe(false);
    soft(/#[\w-]{20,}|\/ticket\?|session=/.test(decodeURIComponent(url.href)), 'no private link for Google').toBe(false);

    const [file] = await Promise.all([page.waitForEvent('download'), named(page, /apple|outlook|\.ics/i).first().click()]);
    soft(file.suggestedFilename()).toMatch(/\.ics$/);
    const stream = await file.createReadStream();
    let text = '';
    for await (const part of stream) text += part;
    const whole = text.replace(/\r\n[ \t]/g, '');
    soft(whole).toContain('DTSTART:' + stamp(times.startsAt));
    soft(whole).toContain('DTEND:' + stamp(times.endsAt));
    soft(whole.includes('SUMMARY:' + name), 'the name as the host wrote it').toBe(true);
    soft(tells(whole), 'the file says nothing about the guest').toBe(false);
    await soft(page.getByText(/\b(was |has been )?added to (your|google) calendar/i), 'nobody can know whether it was added').toHaveCount(0);
  } finally {
    await context.close();
  }
});

for (const end of ['the host cancels the guest', 'the host reissues the ticket', 'the host cancels the event'] as const) {
  test(`No ticket and no calendar once ${end}`, async ({ browser, ownEvent }) => {
    const rig = loadRig();
    requireEvening(rig);
    test.setTimeout(3 * 60_000);
    const day = localDay(3);
    const times = { startsAt: at(day, '19:30'), endsAt: at(day, '23:00'), rsvpUntil: at(day, '18:00') };
    const { host, event, guests } = await evening(rig, ownEvent, times, new Date());
    const { context, page } = await phone(browser, rig, guests.link('Ada Lovelace'));
    try {
      await expect.poll(() => firstTwo(page)).toEqual(['Show ticket', 'Add to calendar']);
      const { body } = await host.raw<{ guests: { id: string; name: string }[] }>('GET', event.path);
      const ada = body.guests.find((g) => g.name === 'Ada Lovelace')!;
      const done = end === 'the host cancels the event'
        ? await host.raw('POST', event.path + '/cancel', { reason: 'The hall is flooded' })
        : await host.raw('POST', `${event.path}/guests/${ada.id}/${end === 'the host cancels the guest' ? 'cancel' : 'reissue'}`, {});
      expect(done.status).toBe(200);
      await expect(named(page, /^(Show ticket|Add to calendar|Get directions)$/)).toHaveCount(0, { timeout: BY_ITSELF });
      await expect(page.getByRole('img', { name: /QR|entry code/i })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });
}

test('The pass says which place its times are for', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  const day = localDay(3);
  const { guests } = await evening(rig, ownEvent, { startsAt: at(day, '19:30'), endsAt: at(day, '23:00'), rsvpUntil: at(day, '18:00') }, new Date());
  const { context, page } = await phone(browser, rig, guests.link('Ada Lovelace'));
  try {
    const zone = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, timeZoneName: 'short' }).formatToParts(at(day, '19:30')).find((p) => p.type === 'timeZoneName')!.value;
    await expect(page.locator('.pw-meta')).toContainText(`7:30 PM – 11:00 PM ${zone}`);
  } finally {
    await context.close();
  }
});

test('A name and a place too long for Google: said in words, and the file carries them whole', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  test.setTimeout(3 * 60_000);
  // 118 characters that Google's link would need ten times as many bytes for.
  const name = 'Zoë & Søren ' + '🎸'.repeat(53);
  const venue = 'Harbour House, ' + 'Übergroße Straße '.repeat(10).trim();
  const day = localDay(3);
  const times = { startsAt: at(day, '19:30'), endsAt: at(day, '23:00'), rsvpUntil: at(day, '18:00') };
  const { guests } = await evening(rig, ownEvent, times, new Date(), name, venue);
  const { context, page } = await phone(browser, rig, guests.link('Ada Lovelace'));
  try {
    await expect.poll(() => actions(page), { message: 'the calendar is offered in the first row' }).toContain('Add to calendar');
    await named(page, 'Add to calendar').first().click();
    const [file] = await Promise.all([page.waitForEvent('download'), named(page, /apple|outlook|\.ics/i).first().click()]);
    const stream = await file.createReadStream();
    const parts: Buffer[] = [];
    for await (const part of stream) parts.push(part as Buffer);
    const text = Buffer.concat(parts).toString('utf8');
    soft(text.split('\r\n').every((line) => Buffer.byteLength(line) <= 75), 'no line longer than the format allows').toBe(true);
    const whole = text.replace(/\r\n[ \t]/g, '');
    soft(whole.includes('SUMMARY:' + name), 'the whole name').toBe(true);
    soft(whole.includes('LOCATION:' + venue.replace(/,/g, '\\,')), 'the whole place').toBe(true);
    // Either no link and a word why, or a link that is whole. A cut one is wrong.
    const google = page.locator('a[href*="calendar.google.com"]');
    if (await google.count()) {
      const url = new URL((await google.first().getAttribute('href'))!);
      soft([url.searchParams.get('text'), url.searchParams.get('location')?.includes(venue)]).toEqual([name, true]);
    } else await soft(page.getByText(/too long for Google/i).first(), 'the guest is told why').toBeVisible();
  } finally {
    await context.close();
  }
});

test('The classic ticket page offers the same: ticket and calendar before, directions on the day', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  test.setTimeout(4 * 60_000);
  const day = localDay(3);
  const times = { startsAt: at(day, '19:30'), endsAt: at(day, '23:00'), rsvpUntil: at(day, '18:00') };
  const { host, event, guests } = await evening(rig, ownEvent, times, at(localDay(2), '15:00'));
  const { context, page, follow } = await phone(browser, rig, guests.link('Ada Lovelace'), { error: 9 * HOUR, classic: true });
  const offered = (name: string) => expect(named(page, name).first(), name);
  try {
    await offered('Show ticket').toBeVisible();
    await offered('Add to calendar').toBeVisible();
    serverClock.set(rig, at(day, '12:00'));
    await follow();
    await offered('Get directions').toBeVisible({ timeout: BY_ITSELF });
    serverClock.set(rig, at(day, '19:45'));
    await follow();
    await (await openDoor(rig, host, event)).admit('Ada Lovelace');
    await offered('Entry status').toBeVisible({ timeout: BY_ITSELF });
    await expect(named(page, /^(Show ticket|Show QR code|Add to calendar)$/)).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('A phone in another time zone: the time at the venue first, then the phone’s own, with its date', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  requireEvening(rig);
  test.setTimeout(3 * 60_000);
  const day = localDay(3);
  const times = { startsAt: at(day, '19:30'), endsAt: at(day, '23:00'), rsvpUntil: at(day, '18:00') };
  const { guests } = await evening(rig, ownEvent, times, new Date());
  const { context, page } = await phone(browser, rig, guests.link('Ada Lovelace'), { zone: 'Europe/Berlin' });
  // In Berlin the event begins at half past one, on the next day.
  const there = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Berlin', weekday: 'short' }).format(times.startsAt);
  try {
    await expect(page.locator('.pw-meta')).toContainText('7:30 PM');
    const own = page.getByText(/1:30 AM/).first();
    await expect(own).toBeVisible();
    await expect(own, 'the day is another one there').toContainText(there);
    const words = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    expect(words.indexOf('7:30 PM'), 'the venue’s time stands first').toBeLessThan(words.indexOf('1:30 AM'));
  } finally {
    await context.close();
  }
});

/**
 * What is wrong with a narrow page: anything that reaches past its edge, and any of the named buttons that is missing, cut
 * off, too small for a finger or covered by something else. An empty list is good.
 */
async function narrowFaults(page: Page, wanted: string[]) {
  const faults: string[] = [];
  const width = page.viewportSize()!.width;
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  if (wide > width) faults.push(`the page is ${wide} wide`);
  for (const name of wanted) {
    const button = named(page, name).first();
    if (!(await button.isVisible())) {
      faults.push(`${name}: not there`);
      continue;
    }
    await button.scrollIntoViewIfNeeded();
    const seen = await button.evaluate((el) => {
      const { left, right, top, bottom, width: w, height: h } = el.getBoundingClientRect();
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      return { left, right, w, h, cut: el.scrollWidth > el.clientWidth + 1, free: !!hit && (el === hit || el.contains(hit)) };
    });
    if (seen.left < 0 || seen.right > width) faults.push(`${name}: reaches from ${seen.left} to ${seen.right}`);
    if (seen.w < 44 || seen.h < 40) faults.push(`${name}: ${seen.w} by ${seen.h}`);
    if (seen.cut) faults.push(`${name}: its words are cut off`);
    if (!seen.free) faults.push(`${name}: something lies over it`);
  }
  return faults;
}

for (const classic of [false, true]) {
  test(`A phone 320 pixels wide, ${classic ? 'the classic ticket page' : 'the pass'}: before, on the day, inside and after the end`, async ({ browser, ownEvent }, info) => {
    const rig = loadRig();
    requireEvening(rig);
    test.setTimeout(5 * 60_000);
    const day = localDay(3);
    const times = { startsAt: at(day, '19:30'), endsAt: at(day, '23:00'), rsvpUntil: at(day, '18:00') };
    const { host, event, guests } = await evening(rig, ownEvent, times, at(localDay(2), '15:00'), 'The Grand Midwinter Gala of Friends and Neighbours', 'Harbour House, Llanfairpwllgwyngyllgogerychwyrndrobwll Hall, 1200 Waterfront Boulevard');
    const { context, page, follow } = await phone(browser, rig, guests.link('Ada Lovelace'), { classic });
    await page.setViewportSize({ width: 320, height: 640 });
    const state = async (label: string, wanted: string[]) => {
      for (const name of wanted) await soft(named(page, name).first(), label).toBeVisible({ timeout: BY_ITSELF });
      soft(await narrowFaults(page, wanted), label).toEqual([]);
      await page.evaluate(() => window.scrollTo(0, 0));
      const picture = await page.screenshot({ fullPage: true });
      await info.attach(label, { body: picture, contentType: 'image/png' });
      // For somebody who wants to look: TICKET_PICTURES=<folder>.
      if (process.env.TICKET_PICTURES) writeFileSync(join(process.env.TICKET_PICTURES, `320-${classic ? 'classic' : 'pass'}-${label.replaceAll(' ', '-')}.png`), picture);
    };
    const moveTo = async (moment: Date) => {
      serverClock.set(rig, moment);
      await follow();
    };
    try {
      await state('before the day', ['Show ticket', 'Add to calendar']);
      await moveTo(at(day, '12:00'));
      await state('on the day', ['Show ticket', 'Get directions']);
      await moveTo(at(day, '19:45'));
      await (await openDoor(rig, host, event)).admit('Ada Lovelace');
      await state('inside', ['Entry status', 'Re-entry instructions']);
      await moveTo(justBefore(times.endsAt));
      await page.reload();
      await expect(named(page, 'Entry status').first()).toBeVisible();
      await expect(named(page, 'Entry status')).toHaveCount(0, { timeout: BY_ITSELF });
      await state('after the end', ['View keepsake']);
    } finally {
      await context.close();
    }
  });
}
