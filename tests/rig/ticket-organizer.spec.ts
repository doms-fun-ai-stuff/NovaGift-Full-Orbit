import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from './support/api';
import { guestBrowser } from './support/browser';
import { friendbot } from './support/ledger';
import { listMail } from './support/mail';
import { loadRig } from './support/rig';

// This journey drives the real Projects entry, forms and dialog controls. The
// second sign-in independently reads the saved state. Do not advance the clock,
// share users with other suites or open any of the private links in this test.
const endpoint = '/api/tickets/events';
type Roster = {
  event: {
    id: string; name: string; status: string; timeZone: string; startsAt: string; endsAt: string; rsvpUntil: string;
    capacity: number; identityCheck: boolean; invited: number; registered: number; checkedIn: number;
  };
  guests: { id: string; email: string; status: string; delivery: string }[];
};

function isolatedRig() {
  if (process.env.RIG_PORT_OFFSET !== '6370' || process.env.RIG_LOOPBACK_ONLY !== '1'
    || process.env.RIG_WEB_URL || (process.env.RIG_MODE && process.env.RIG_MODE !== 'sim')) {
    throw new Error('This journey requires the private, loopback-only simulator at offset 6370.');
  }
  const rig = loadRig();
  if (rig.mode !== 'sim' || rig.web !== 'http://127.0.0.1:31543' || rig.horizon !== 'http://127.0.0.1:30450'
    || rig.mailSink !== 'http://127.0.0.1:30395') throw new Error('Unexpected local test endpoints');
  return rig;
}

async function readRoster(api: StudioApi, id: string) {
  const { status, body } = await api.raw<Roster>('GET', endpoint + '/' + id);
  expect(status).toBe(200);
  // Check only field names. Do not print the underlying host response on failure.
  expect(JSON.stringify(body).match(/"(?:code|secret|token|invite|url|session|qr|credential|qrCode|ticketCode)"\s*:/gi) ?? []).toEqual([]);
  return body;
}

async function counters(api: StudioApi, id: string, invited: number, registered: number) {
  const { event, guests } = await readRoster(api, id);
  expect([event.invited, event.registered, event.checkedIn, guests.length]).toEqual([invited, registered, 0, invited]);
  expect(guests.filter(person => person.status === 'CONFIRMED').length).toBe(registered);
  expect(new Set(guests.map(person => person.email.trim().toLowerCase())).size).toBe(invited);
  return guests;
}

async function layout(page: Page, width: number) {
  const facts = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  expect(facts.width).toBe(width);
  expect.soft(facts.overflow).toBeLessThanOrEqual(1);
}

async function tap(control: Locator) {
  await expect(control).toBeVisible();
  await expect(control).toBeEnabled();
  await expect(control).toHaveAccessibleName(/\S/);
  await control.scrollIntoViewIfNeeded();
  const bounds = await control.evaluate(element => {
    const { x, right, width, height } = element.getBoundingClientRect();
    return { inViewport: x >= -1 && right <= innerWidth + 1, size: Math.min(width, height) };
  });
  expect.soft(bounds.inViewport, 'control fits the mobile viewport').toBe(true);
  expect(bounds.size, 'minimum touch target').toBeGreaterThanOrEqual(24);
  await control.tap();
}

async function metrics(page: Page, invited: number, registered: number) {
  for (const [stat, count, label] of [
    [page.getByTestId('event-invited'), invited, 'Invitations issued'],
    [page.getByTestId('event-registered'), registered],
    [page.getByTestId('event-places-left'), 3 - registered, 'Registration places left'],
    [page.getByTestId('event-checked-in'), 0],
  ] as const) {
    if (label) await expect(stat.locator('dt')).toHaveText(label);
    await expect(stat).toBeVisible();
    await expect(stat.locator('dd span').first()).toHaveText(String(count));
  }
}

async function submit(page: Page, path: string, trigger: Locator) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === path),
    tap(trigger),
  ]);
  expect(response.status(), 'host action completed').toBeGreaterThanOrEqual(200);
  expect(response.status(), 'host action completed').toBeLessThan(300);
  return response;
}

async function invite(page: Page, id: string, trigger: Locator, preview: boolean, confirmed: boolean) {
  const response = await submit(page, endpoint + '/' + id + '/invite', trigger);
  const request = response.request().postDataJSON();
  expect([request.preview, request.confirmed]).toEqual([preview, confirmed]);
  const { created, rows } = await response.json() as { created: number; rows: { status: string }[] };
  return { created, statuses: rows.map(row => row.status) };
}

for (const [width, theme] of [[390, 'light'], [320, 'dark']] as const) {
  test('Ticket only organizer • ' + width + 'px ' + theme, async ({ browser }) => {
    const rig = isolatedRig();
    const host = Keypair.random();
    await friendbot(rig, host.publicKey());
    const api = await StudioApi.signIn(rig, host);
    // Use the rig's touch-enabled mobile profile and consent helper with the
    // same disposable Studio login as hostBrowser. No session is injected.
    const { context, page } = await guestBrowser(browser, rig, true);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 640 });
    const phone = await context.newCDPSession(page);
    await phone.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tokyo' });
    await context.route(/^https?:\/\//, route =>
      [rig.web, rig.horizon].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    await context.addInitScript(([secret, appearance]) => {
      localStorage.setItem('novagift_dev_wallet_secret', secret);
      localStorage.setItem('novagift_theme', appearance);
    }, [host.secret(), theme]);

    const run = randomUUID().slice(0, 8);
    const first = 'attendee-' + run + '@example.test';
    const refused = 'reject@' + run + '.example.test';
    const confirmed = 'registered-' + run + '@example.test';
    const csv = [
      'name,email', '"Example, First",' + first, 'Duplicate, ' + first.toUpperCase() + ' ',
      'Broken,missing-domain', 'Mail Failure,' + refused,
    ].join('\r\n');
    const mailCount = async (to: string) => (await listMail(rig, { to })).length;
    const eventName = 'After Hours Toronto';
    let unexpectedWrites = 0;
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (request.method() !== 'GET' && /^\/api\/(qr|standard|funding|claims|payouts|payments|gifts|aura)(\/|$)/.test(path)) {
        unexpectedWrites++;
      }
    });
    const button = (name: RegExp) => page.getByRole('button', { name });
    let eventId = '';
    let registrationId = '';
    try {
      await test.step('Sign in through Studio Projects and choose Ticket only', async () => {
        const auth = page.waitForResponse(r => new URL(r.url()).pathname === '/auth/sep10/verify' && r.request().method() === 'POST');
        await page.goto('/studio/projects');
        expect((await auth).status()).toBe(200);
        const entry = page.getByTestId('ticket-events-entry');
        await expect(entry).toHaveAccessibleName(/event mode.*check.in/i);
        await expect(entry).not.toContainText(/gifts|funding|wallet/i);
        await tap(entry);
        await page.waitForURL('**/studio/events');
        await expect(page.locator('html')).toHaveClass(new RegExp('\\b' + theme + '\\b'));
        await layout(page, width);
        await tap(page.getByTestId('ticket-event-new'));
      });

      await test.step('Create a ticket event with identity confirmation enabled by keyboard', async () => {
        await page.getByLabel(/event name/i).fill(eventName);
        await page.getByLabel('Venue', { exact: true }).fill('North Hall, East entrance');
        expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe('Asia/Tokyo');
        await page.getByLabel('Venue time zone').selectOption('America/Toronto');
        const day = new Date(Date.now() + 72 * 3600_000).toISOString().slice(0, 10);
        // One event ends the following morning in Toronto, independent of the phone's day.
        const overnight = width === 320;
        const endDay = overnight ? new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10) : day;
        for (const [key, time] of [['start', '19:00'], ['end', overnight ? '03:15' : '23:00'], ['rsvp', '18:30']]) {
          await page.locator('#te-' + key + '-date').fill(key === 'end' ? endDay : day);
          await page.locator('#te-' + key + '-time').fill(time);
        }
        await page.getByLabel('Capacity', { exact: true }).fill('3');
        const identity = page.getByRole('switch', { name: /check names at the door/i });
        await expect(identity).toHaveAccessibleName(/check names at the door.*photo ID.*no ID images or numbers/i);
        await expect(identity).not.toBeChecked();
        await identity.focus();
        await page.keyboard.press('Space');
        await expect(identity).toBeChecked();
        await layout(page, width);
        const response = await submit(page, endpoint, button(/create event/i));
        const { event } = await response.json() as Roster;
        eventId = event.id;
        expect(event.identityCheck).toBe(true);
        expect(event.timeZone).toBe('America/Toronto');
        // Derive expected Toronto wall-clock fields independently of the product's date helpers.
        const venueLocal = (iso: string) => {
          const fields = new Intl.DateTimeFormat('en-US', {
            timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
            hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
          }).formatToParts(new Date(iso));
          const local = Object.fromEntries(fields.map(part => [part.type, part.value]));
          return [[local.year, local.month, local.day].join('-'), local.hour + ':' + local.minute];
        };
        expect(venueLocal(event.startsAt)).toEqual([day, '19:00']);
        expect(venueLocal(event.endsAt)).toEqual([endDay, overnight ? '03:15' : '23:00']);
        expect(venueLocal(event.rsvpUntil)).toEqual([day, '18:30']);
        expect(event.capacity).toBe(3);
        expect(event.status).toBe('OPEN');
        await page.waitForURL('**/studio/events/' + eventId);
        await expect(page.getByRole('heading', { name: eventName })).toBeVisible();
        const when = page.getByTestId('event-when');
        await expect(when).toContainText('7:00 PM');
        await expect(when).toContainText(overnight ? '3:15 AM' : '11:00 PM');
        await expect(page.getByTestId('event-rsvp-until')).toContainText('6:30 PM');
        if (overnight) {
          const weekday = new Intl.DateTimeFormat('en-US', { timeZone: event.timeZone, weekday: 'short' }).format(new Date(event.endsAt));
          await expect(when).toContainText(weekday + ' ' + Number(endDay.slice(8)));
        }
        await expect(page.getByTestId('event-identity-check')).toContainText('On');
        await metrics(page, 0, 0);
        await counters(api, eventId, 0, 0);
        await layout(page, width);
      });

      await test.step('Preview a CSV with case-insensitive duplicates and invalid rows without sending', async () => {
        await tap(page.getByRole('tab', { name: 'CSV file' }));
        await page.locator('input[type=file]').setInputFiles({ name: 'guest-list.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
        const result = await invite(page, eventId, page.getByTestId('invite-csv-check'), true, false);
        expect(result).toEqual({ created: 0, statuses: ['valid', 'duplicate', 'invalid', 'valid'] });
        await expect(page.getByTestId('invite-review-row')).toHaveCount(4);
        await expect(page.getByTestId('invite-review-summary')).toHaveText(/2 ready.*1 already on the list.*1 cannot be used/i);
        expect(await page.getByTestId('invite-review-row').evaluateAll(rows => rows.map(row => row.getAttribute('data-status')))).toEqual(result.statuses);
        await layout(page, width);
        await counters(api, eventId, 0, 0);
        expect(await mailCount(first)).toBe(0);
      });

      await test.step('Invite only valid rows and distinguish a refused email from a sent one', async () => {
        // Only the two rows that the check called ready are sent; the receipt still shows all four.
        const result = await invite(page, eventId, page.getByTestId('invite-send'), false, false);
        expect(result).toEqual({ created: 2, statuses: ['valid', 'valid'] });
        await expect(page.getByTestId('invite-done')).toContainText('2 guests added and invited.');
        expect(await page.getByTestId('invite-review-row').evaluateAll(rows => rows.map(row => row.getAttribute('data-status')))).toEqual(['valid', 'duplicate', 'invalid', 'valid']);
        const roster = await counters(api, eventId, 2, 0);
        expect(roster.map(row => row.status)).toEqual(['INVITED', 'INVITED']);
        expect(roster.find(row => row.email === first)?.delivery).toBe('SENT');
        expect(roster.find(row => row.email === refused)?.delivery).toBe('FAILED');
        expect(await mailCount(first)).toBe(1);
        expect(await mailCount(refused)).toBe(0);
        await metrics(page, 2, 0);
        const failed = page.getByTestId('guest-row').filter({ hasText: 'Mail Failure' });
        await expect(failed.getByText('Email failed', { exact: true })).toBeVisible();
        await expect(page.getByTestId('guest-row').filter({ hasText: 'Example, First' }).getByText('Email sent')).toBeVisible();
        const refusedId = roster.find(row => row.email === refused)!.id;
        const retry = await submit(page, endpoint + '/' + eventId + '/guests/' + refusedId + '/resend', failed.getByTestId('guest-resend'));
        expect((await retry.json()).delivery).toBe('FAILED');
        await expect(failed.getByTestId('guest-action-result')).toBeVisible();
        expect(await mailCount(refused)).toBe(0);
        await layout(page, width);
      });

      await test.step('Add one already registered guest and verify the displayed counts', async () => {
        await tap(page.getByRole('tab', { name: 'One guest' }));
        await page.getByLabel(/guest name/i).fill('Individual guest');
        await page.getByLabel('Email address', { exact: true }).fill(confirmed);
        const already = page.getByRole('switch', { name: /already confirmed/i });
        await already.focus();
        await page.keyboard.press('Space');
        await expect(already).toBeChecked();
        expect(await invite(page, eventId, page.getByTestId('invite-one-submit'), false, true)).toEqual({ created: 1, statuses: ['valid'] });
        const roster = await counters(api, eventId, 3, 1);
        const attendee = roster.find(row => row.email === confirmed);
        expect(attendee?.status).toBe('CONFIRMED');
        registrationId = attendee!.id;
        expect(await mailCount(confirmed)).toBe(1);
        await metrics(page, 3, 1);
        await layout(page, width);
      });

      await test.step('Resend, reissue and cancel one registration while preserving history', async () => {
        const path = endpoint + '/' + eventId + '/guests/' + registrationId + '/';
        const guest = page.getByTestId('guest-row').filter({ hasText: 'Individual guest' });
        await submit(page, path + 'resend', guest.getByRole('button', { name: /resend/i }));
        expect(await mailCount(confirmed)).toBe(2);
        await tap(guest.getByRole('button', { name: /reissue/i }));
        await submit(page, path + 'reissue', page.getByRole('dialog').getByRole('button', { name: /reissue/i }));
        expect(await mailCount(confirmed)).toBe(3);
        const roster = await counters(api, eventId, 3, 1);
        expect(roster.find(row => row.id === registrationId)?.status).toBe('CONFIRMED');
        await tap(guest.getByRole('button', { name: /cancel/i }));
        await submit(page, path + 'cancel', page.getByRole('dialog').getByRole('button', { name: /cancel guest/i }));
        await page.reload();
        await expect(guest).toHaveAttribute('data-guest-status', 'CANCELLED');
        await expect(guest.getByRole('button')).toHaveCount(0);
        await metrics(page, 3, 0);
        const saved = await counters(api, eventId, 3, 0);
        expect(saved.find(row => row.id === registrationId)?.status).toBe('CANCELLED');
        expect(await mailCount(confirmed)).toBe(4);
        await layout(page, width);
      });

      await test.step('Confirm and persist event cancellation', async () => {
        await tap(page.getByTestId('event-cancel-open'));
        await page.getByLabel('Reason for guests').fill('Venue closure');
        await submit(page, endpoint + '/' + eventId + '/cancel', page.getByTestId('event-cancel-confirm'));
        await page.reload();
        await expect(page.getByTestId('ticket-event-cancelled')).toBeVisible();
        await expect(page.getByTestId('invite-panel')).toHaveCount(0);
        await expect(page.getByTestId('guest-row')).toHaveCount(3);
        await metrics(page, 3, 0);
        expect((await readRoster(api, eventId)).event.status).toBe('CANCELLED');
        await layout(page, width);
        expect(unexpectedWrites).toBe(0);
      });
    } finally {
      await context.close();
    }
  });
}
