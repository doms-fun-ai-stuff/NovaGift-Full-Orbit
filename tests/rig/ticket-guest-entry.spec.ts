import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import jsQR from 'jsqr';
import { test, guestView } from './ticket-owned';
import { StudioApi } from './support/api';
import { guestBrowser } from './support/browser';
import { moveClockPast, resetClock } from './support/clock';
import { listMail } from './support/mail';
import { loadRig } from './support/rig';

type Png = { sync: { read(buffer: Buffer): { data: Buffer; width: number; height: number } } };
const { PNG } = createRequire(import.meta.url)('pngjs') as { PNG: Png };
type Decision = { outcome: string; name?: string; challenge?: string; checkedInAt?: string; gate?: string };
type Summary = {
  event: { status: string; registered: number; checkedIn: number };
  recent: Array<{ checkedInAt: string; attemptId: string; method: string }>;
};

const journeys = [
  { width: 320, mode: 'focus', idCheck: true, reduced: false, name: 'Ángel Papadimitriopoulos', end: 'CANCELLED' },
  { width: 390, mode: 'focus', idCheck: false, reduced: true, name: '玲奈 佐藤', end: 'CLOSED' },
  { width: 430, mode: 'foreground', idCheck: true, reduced: false, name: 'Monica Hill', end: 'CANCELLED' },
] as const;

// Count real starts rather than assuming a class means an animation played.
// The listener is installed before application scripts and starts fresh on reload.
async function observeReceipt(page: Page) {
  await page.addInitScript(() => {
    let starts = 0;
    Object.defineProperty(window, '__receiptStarts', { get: () => starts });
    document.addEventListener('animationstart', event => {
      if (event.target instanceof Element &&
          event.target.closest('[data-testid="guest-checked-in"], [data-testid="guest-arrival-stamp"]')) {
        starts++;
      }
    }, true);
  });
}

function starts(page: Page) {
  return page.evaluate(() => (window as typeof window & { __receiptStarts: number }).__receiptStarts);
}

// Wait for layout, then ensure that any decorative motion finishes and does not loop.
async function settleReceipt(page: Page) {
  const receipt = page.getByTestId('guest-checked-in');
  await receipt.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await expect.poll(() => receipt.evaluate(element =>
    element.getAnimations({ subtree: true }).filter(a => a.playState === 'running' || a.pending).length,
  ), { message: 'the receipt must settle' }).toBe(0);
}

function privateSimulation() {
  const rig = loadRig();
  if (rig.mode !== 'sim' || process.env.RIG_PORT_OFFSET !== '6370' || process.env.RIG_LOOPBACK_ONLY !== '1' ||
      rig.web !== 'http://127.0.0.1:31543' || rig.mailSink !== 'http://127.0.0.1:30395') {
    throw new Error('This journey requires the private Event Mode simulator');
  }
  return rig;
}

function gateFor(rig: ReturnType<typeof loadRig>) {
  return async function gate<T>(action: 'pair' | 'scan', payload: object): Promise<T> {
    const response = await fetch(rig.web + '/api/tickets/gate/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    expect(response.status, action).toBe(200);
    return response.json();
  };
}

for (const { width, mode, idCheck, reduced, name, end } of journeys) {
  test('Ticket only guest · entry at ' + width + 'px on ' + mode + ' and after ' + end.toLowerCase(), async ({ browser, ownEvent }) => {
    const rig = privateSimulation();
    const host = await StudioApi.signIn(rig, Keypair.random());
    const when = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    const event = await host.raw<{ event: { id: string } }>('POST', '/api/tickets/events', {
      requestId: randomUUID(), name: 'After Hours Toronto', venue: 'Harbour House', timeZone: 'America/Toronto',
      startsAt: when(-10), endsAt: when(120), rsvpUntil: when(90), capacity: 2, identityCheck: idCheck,
    });
    expect([200, 201]).toContain(event.status);
    const path = '/api/tickets/events/' + event.body.event.id;
    ownEvent(host, path);
    const summary = async () => (await host.raw<Summary>('GET', path + '/summary')).body;
    const guest = { name, email: 'door-' + randomUUID() + '@inbox.test' };
    const sent = await host.raw<{ created: number }>('POST', path + '/invite', { rows: [guest], confirmed: mode === 'foreground', preview: false });
    expect(sent.body.created).toBe(1);
    const [mail] = await listMail(rig, { to: guest.email });
    const link = mail?.links.find(url => url.startsWith(rig.web + '/ticket?event=') && url.includes('#'));
    if (!link) throw new Error('Missing captured guest link');

    const gate = gateFor(rig);
    const assignment = await host.raw<{ setup: string }>('POST', path + '/devices', { operator: 'Nina', gate: 'East' });
    expect(Boolean(assignment.body.setup)).toBe(true);
    const { session, identityCheck } = await gate<{ session: string; identityCheck: boolean }>('pair', { setup: assignment.body.setup });
    expect(identityCheck).toBe(idCheck);

    const { context, page } = await guestBrowser(browser, rig, true);
    await page.setViewportSize({ width, height: 780 });
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    await observeReceipt(page);
    let financialRequests = 0;
    try {
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (/^\/(?:auth\/|api\/(?:wallet|qr|gift|aura|envelope|prices|outbox|swap|stellar)(?:\/|$))/.test(url.pathname)) financialRequests++;
        return url.origin === rig.web ? guestView(route) : route.abort();
      });
      await page.evaluate(url => window.location.assign(url), link);
      await page.getByRole('button', { name: 'Open my invitation' }).click();
      const rsvp = page.getByTestId('guest-rsvp-result');
      const requirement = page.getByTestId('guest-id-requirement');
      if (mode === 'focus') {
        await expect(page.getByTestId('guest-rsvp')).toBeVisible();
        await expect(page.getByRole('heading', { name: guest.name.split(' ')[0] + ', will you join us?' })).toBeVisible();
        if (idCheck) {
          await expect(requirement).toBeVisible();
          await expect(requirement).toContainText(/photo ID/i);
        } else {
          await expect(requirement).toHaveCount(0);
          await expect(page.getByTestId('guest-accept')).not.toHaveAttribute('aria-describedby', /guest-id-requirement/);
          await expect(page.getByText(/photo ID|confirm your name/i)).toHaveCount(0);
        }
        await page.getByRole('button', { name: 'Accept invitation' }).click();
        await expect(rsvp).toBeVisible();
      }
      const qr = page.getByRole('img', { name: /entry QR code/i });
      const notice = page.getByTestId('guest-checked-in');
      await expect(qr).toBeVisible();
      const card = page.getByTestId('guest-ticket-card');
      if (idCheck) {
        await expect(card.getByText(/bring photo ID/i)).toBeVisible();
      } else {
        await expect(requirement).toHaveCount(0);
        await expect(card.getByText(/photo ID|confirm your name/i)).toHaveCount(0);
      }
      await expect(page.locator('input[type=file]')).toHaveCount(0);
      expect(await starts(page)).toBe(0);
      expect(new URL(page.url()).hash.length).toBe(0);

      // Only rendered pixels cross the handoff to staff. Keep all credentials and images in memory.
      const pixels = PNG.sync.read(await qr.screenshot({ animations: 'disabled' }));
      const code = jsQR(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height)?.data;
      if (!code) throw new Error('Guest QR did not decode');
      const attempt = { session, code, attemptId: randomUUID() };
      let admit: Decision;
      if (idCheck) {
        const held = { session, code, attemptId: randomUUID() };
        const firstCheck = await gate<Decision>('scan', held);
        expect(firstCheck.outcome).toBe('CONFIRM_IDENTITY');
        const refused = await gate<Decision>('scan', { ...held, challenge: firstCheck.challenge, confirmed: false });
        expect(refused.outcome).toBe('NO_ENTRY');
        expect((await summary()).event.checkedIn).toBe(0);
        await expect(qr).toBeVisible();
        const check = await gate<Decision>('scan', attempt);
        expect(check.outcome).toBe('CONFIRM_IDENTITY');
        expect(check.name === guest.name && Boolean(check.challenge)).toBe(true);
        expect((await summary()).event.checkedIn).toBe(0);
        await expect(qr).toBeVisible();
        await expect(notice).toHaveCount(0);
        expect(await starts(page)).toBe(0);
        admit = await gate<Decision>('scan', { ...attempt, challenge: check.challenge, confirmed: true });
      } else {
        // No document confirmation or extra staff round trip when the host disabled it.
        admit = await gate<Decision>('scan', attempt);
        expect(admit.challenge === undefined).toBe(true);
      }
      expect(admit.outcome).toBe('ADMITTED');
      expect(Boolean(admit.checkedInAt)).toBe(true);
      // Leave the foreground phone untouched and wait for the real periodic recheck.
      const started = performance.now();
      if (mode === 'focus') await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(notice).toBeVisible({ timeout: mode === 'focus' ? 8_000 : 36_000 });
      test.info().annotations.push({ type: 'admission refresh', description: width + 'px ' + mode + ' · ' + Math.round(performance.now() - started) + ' ms' });
      if (!admit.checkedInAt) throw new Error('Admission lacked a server timestamp');
      const timestamp = admit.checkedInAt;
      const stamp = page.getByTestId('guest-arrival-stamp');
      const time = notice.locator('time[datetime]');

      async function receipt(status: 'OPEN' | 'CANCELLED' | 'CLOSED') {
        await expect(notice).toBeVisible();
        await expect(notice).toContainText(/admitted at/i);
        await expect(time).toHaveAttribute('datetime', timestamp);
        await expect(time).toBeVisible();
        await expect(qr).toHaveCount(0);
        await expect(page.getByTestId('guest-ticket-qr')).toHaveCount(0);
        await expect(rsvp).toHaveCount(0);
        await expect(page.getByRole('button', { name: /print|no longer come|connect.*wallet|claim gift/i })).toHaveCount(0);
        await expect(page.getByText(/bring photo ID|claim (?:a |your )?gift|connect (?:a |your )?wallet|\bXLM\b/i)).toHaveCount(0);
        if (status === 'OPEN') {
          await expect(stamp).toBeVisible();
          const words = await notice.innerText();
          expect(words.includes('Welcome, ' + guest.name.split(' ')[0]), 'a personal welcome').toBe(true);
          expect(words.toLocaleLowerCase().includes(guest.name.toLocaleLowerCase()), 'the full named guest appears on their keepsake').toBe(true);
          await expect(stamp).toHaveAccessibleName(/admitted/i);
          await expect(notice).toContainText(/keepsake only.*enter again/i);
        } else {
          await expect(page.getByTestId(status === 'CLOSED' ? 'guest-event-closed' : 'guest-event-cancelled')).toBeVisible();
          await expect(stamp).toHaveCount(0);
          await expect(notice).not.toContainText(/welcome/i);
        }
        await settleReceipt(page);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        expect(await notice.evaluate(element => element.scrollWidth <= element.clientWidth + 1), 'receipt fits the phone').toBe(true);
      }

      await receipt('OPEN');
      const acknowledgment = await notice.innerText();
      const displayedTime = await time.innerText();
      expect(displayedTime.trim().length).toBeGreaterThan(0);
      const firstStarts = await starts(page);
      if (reduced) expect(firstStarts, 'reduced motion suppresses admission motion').toBe(0);
      else expect(firstStarts, 'first confirmed transition animates').toBeGreaterThan(0);
      const duplicate = await gate<Decision>('scan', { session, code, attemptId: randomUUID() });
      expect(duplicate.outcome).toBe('DUPLICATE');
      expect(duplicate.checkedInAt === admit.checkedInAt && duplicate.gate === 'East').toBe(true);

      // A later refresh must not start a second celebration or change the admission.
      await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === '/api/tickets/guest/view' && r.ok()),
        page.evaluate(() => window.dispatchEvent(new Event('focus'))),
      ]);
      await receipt('OPEN');
      expect(await starts(page), 'refresh does not animate again').toBe(firstStarts);

      async function assertHistory(status: 'OPEN' | 'CANCELLED' | 'CLOSED') {
        await page.reload();
        await receipt(status);
        if (status === 'OPEN') await expect(notice).toHaveText(acknowledgment, { useInnerText: true });
        // Quiet history may append the venue date to the same clock reading.
        await expect(time).toContainText(displayedTime, { useInnerText: true });
        expect(await starts(page), 'loading an existing receipt is always quiet').toBe(0);
        const result = await summary();
        expect(result.event).toMatchObject({ status, registered: 1, checkedIn: 1 });
        expect(result.recent.length).toBe(1);
        const [entry] = result.recent;
        expect(entry.method === 'QR' && entry.attemptId === attempt.attemptId && entry.checkedInAt === timestamp).toBe(true);
      }
      await assertHistory('OPEN');
      const terminal = end === 'CLOSED'
        ? await host.raw<{ ok: boolean }>('POST', path + '/close', {})
        : await host.raw<{ ok: boolean }>('POST', path + '/cancel', { reason: 'Venue closed early' });
      expect(terminal.body.ok).toBe(true);
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(page.getByTestId(end === 'CLOSED' ? 'guest-event-closed' : 'guest-event-cancelled')).toBeVisible({ timeout: 5_000 });
      await receipt(end);
      expect(await starts(page), 'terminal history has no celebratory motion').toBe(0);
      await assertHistory(end);
      expect(financialRequests, 'zero guest financial or wallet requests').toBe(0);
    } finally {
      await context.close();
    }
  });
}

test('Ticket only wallet · a 320px guest keeps the open ticket through event day, admission and close', async ({ browser, ownEvent }) => {
  const rig = privateSimulation();
  const host = await StudioApi.signIn(rig, Keypair.random());
  const hour = 3_600_000;
  const when = (hours: number) => new Date(Date.now() + hours * hour).toISOString();
  const event = await host.raw<{ event: { id: string } }>('POST', '/api/tickets/events', {
    requestId: randomUUID(), name: 'Night 🎁 & #4', venue: 'Harbour House', entrance: 'North', passArtwork: 0,
    timeZone: 'America/Toronto', startsAt: when(36), endsAt: when(39), rsvpUntil: when(30),
    capacity: 1, identityCheck: true,
  });
  expect([200, 201]).toContain(event.status);
  const path = '/api/tickets/events/' + event.body.event.id;
  ownEvent(host, path);
  const guest = { name: 'Maya Chen', email: 'pass-' + randomUUID() + '@inbox.test' };
  const sent = await host.raw<{ created: number }>('POST', path + '/invite', { rows: [guest], confirmed: false, preview: false });
  expect(sent.body.created).toBe(1);
  const [mail] = await listMail(rig, { to: guest.email });
  const link = mail?.links.find(url => url.startsWith(rig.web + '/ticket?event=') && url.includes('#'));
  if (!link) throw new Error('Missing captured guest link');

  const { context, page } = await guestBrowser(browser, rig, true);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const fits = async () => {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
    if (await page.getByRole('dialog').count()) {
      expect(await page.getByRole('dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
  };
  const businessTime = async () => Date.parse((await host.raw<{ serverTime: string }>('GET', path + '/summary')).body.serverTime);
  // The clock adds each increment to the existing offset. Wait for the API to
  // observe that move before asking the guest to look again.
  const advance = async (hours: number) => {
    const before = await businessTime();
    moveClockPast(rig, new Date(Date.now() + hours * hour));
    await expect.poll(businessTime).toBeGreaterThanOrEqual(before + hours * hour);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  };
  try {
    await page.setViewportSize({ width: 320, height: 740 });
    await context.route('**/*', route => new URL(route.request().url()).origin === rig.web ? guestView(route) : route.abort());
    await page.evaluate(url => window.location.assign(url), link);
    await button('Open my invitation').click();
    await button('Accept invitation').click();
    await expect(button('Show ticket')).toBeVisible();
    await fits();
    await button('Add to calendar').click();
    const google = page.getByTestId('calendar-google');
    expect(await google.evaluate(el => {
      const url = new URL((el as HTMLAnchorElement).href);
      return url.origin === 'https://calendar.google.com' && url.searchParams.get('text') === 'Night 🎁 & #4' &&
        url.searchParams.get('location') === 'Harbour House' && !/Maya|North|\/ticket|NGT1/.test(url.href);
    })).toBe(true);
    await expect(page.getByTestId('calendar-ics')).toBeVisible();
    await fits();
    await button('Close').click();
    await button('Show ticket').click();
    const qr = page.getByRole('img', { name: 'Entry QR code' });
    await expect(qr).toBeVisible();
    await advance(25);
    await expect(page.getByTestId('pass-directions')).toBeVisible();
    await expect(qr).toBeVisible();
    await button('More details').click();
    await expect(button('Add to calendar')).toBeVisible();
    await fits();
    await button('Close').click();
    await advance(11);

    const gate = gateFor(rig);
    const door = await host.raw<{ setup: string }>('POST', path + '/devices', { operator: 'Nina', gate: 'West' });
    const { session } = await gate<{ session: string }>('pair', { setup: door.body.setup });
    const pixels = PNG.sync.read(await qr.screenshot({ animations: 'disabled' }));
    const code = jsQR(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height)?.data;
    if (!code) throw new Error('Wallet QR did not decode');
    const attempt = { session, code, attemptId: randomUUID() };
    const check = await gate<Decision>('scan', attempt);
    expect(check.outcome).toBe('CONFIRM_IDENTITY');
    await expect(qr).toBeVisible();
    const result = await gate<Decision>('scan', { ...attempt, challenge: check.challenge, confirmed: true });
    expect(result.outcome).toBe('ADMITTED');
    await expect(button('Entry status')).toBeVisible({ timeout: 36_000 });
    await expect(qr).toHaveCount(0);
    await fits();
    await button('Entry status').click();
    await expect(page.getByRole('dialog')).toContainText('West');
    await expect(page.getByRole('dialog')).not.toContainText(/North|Nina/);
    await button('Close').click();
    await button('Re-entry instructions').click();
    await expect(page.getByRole('dialog')).toContainText('door staff');
    await fits();
    await button('Close').click();

    expect((await host.raw('POST', path + '/close', {})).status).toBe(200);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(button('Re-entry instructions')).toHaveCount(0);
    await expect(button('View keepsake')).toBeVisible();
    await expect(button('More details')).toBeVisible();
    await fits();
  } finally {
    resetClock(rig);
    await context.close();
  }
});
