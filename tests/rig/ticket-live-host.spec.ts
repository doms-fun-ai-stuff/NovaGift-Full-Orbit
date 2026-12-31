import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, type Locator } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import jsQR from 'jsqr';
import { test } from './ticket-owned';
import { StudioApi } from './support/api';
import { guestBrowser } from './support/browser';
import { loadRig } from './support/rig';

type Summary = {
  version: string;
  event: { checkedIn: number; status: string };
  recent: { guestId: string; resolution: string | null }[];
};
type Png = { sync: { read(bytes: Buffer): { data: Buffer; width: number; height: number } } };
const { PNG } = createRequire(import.meta.url)('pngjs') as { PNG: Png };

// Decode the pixels actually presented to the volunteer. No QR or pairing URL
// is written to disk, included in a locator or attached to a Playwright report.
async function setupFromDisplay(qr: Locator, web: string) {
  await expect(qr).toBeVisible();
  const image = PNG.sync.read(await qr.screenshot({ animations: 'disabled' }));
  const url = jsQR(new Uint8ClampedArray(image.data), image.width, image.height)?.data;
  if (!url?.startsWith(web + '/door#') || !new URL(url).hash) throw new Error('Invalid pairing QR');
  return new URL(url).hash.slice(1);
}

test('Live organizer on mobile • pair, admit, reconnect, resolve, revoke and close', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  if (process.env.RIG_PORT_OFFSET !== '6370' || process.env.RIG_LOOPBACK_ONLY !== '1' || process.env.RIG_WEB_URL
    || rig.mode !== 'sim' || rig.web !== 'http://127.0.0.1:31543' || rig.mailSink !== 'http://127.0.0.1:30395') {
    throw new Error('Run against the private Ticket only simulator');
  }

  const key = Keypair.random();
  const host = await StudioApi.signIn(rig, key);
  const other = await StudioApi.signIn(rig, Keypair.random());
  const requestId = randomUUID();
  const instant = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
  const startsAt = instant(-10);
  const endsAt = instant(90);
  const toronto = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Toronto', hour: 'numeric', minute: '2-digit' });
  const created = await host.raw<{ event: { id: string } }>('POST', '/api/tickets/events', {
    name: 'After Hours Toronto', venue: 'Waterfront Gallery', requestId,
    capacity: 4, identityCheck: false, timeZone: 'America/Toronto',
    startsAt, rsvpUntil: instant(80), endsAt,
  });
  expect([200, 201]).toContain(created.status);
  const id = created.body.event.id;
  const path = '/api/tickets/events/' + id;
  ownEvent(host, path);
  const live = '/studio/events/' + id + '/live';
  const rows = ['Guest One', 'Guest Two', 'Guest Three'].map((name, i) => ({ name, email: requestId + '-' + i + '@example.test' }));
  const invited = await host.raw<{ created: number }>('POST', path + '/invite', { rows, confirmed: true, preview: false });
  expect(invited.body.created).toBe(3);
  const summary = async () => {
    const result = await host.raw<Summary>('GET', path + '/summary');
    expect(result.status).toBe(200);
    expect(/"(?:session|setup|email|code|token|invite)"\s*:/i.test(JSON.stringify(result.body))).toBe(false);
    return result.body;
  };
  const gate = async (action: string, body: object) => fetch(rig.web + '/api/tickets/gate/' + action, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const { page, context } = await guestBrowser(browser, rig, true);
  const fit = async (width: number) => {
    await page.setViewportSize({ width, height: width === 320 ? 660 : 844 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await expect(page.getByTestId('live-guest-list')).toBeInViewport();
    await expect(page.getByTestId('live-scan')).toBeInViewport();
  };
  const figures = async (checked: number) => {
    await expect(page.getByTestId('live-checked-in')).toHaveText(String(checked));
    // Three registrations, four places. One and two scans mean 25% and 50%,
    // independent of the RSVP rate. Check visible, drawn and accessible values.
    const percent = checked * 25;
    const progress = page.getByRole('progressbar', { name: 'Checked in against capacity', exact: true });
    await expect(page.getByTestId('live-capacity')).toHaveText('/ 4');
    await expect(page.getByTestId('live-capacity-percent')).toHaveText(percent + '% of capacity');
    await expect(page.getByTestId('live-attendance')).not.toContainText(/% (?:checked in|full)|gifts claimed|XLM distributed/i);
    await expect(progress).toHaveAttribute('aria-valuemin', '0');
    await expect(progress).toHaveAttribute('aria-valuemax', '4');
    await expect(progress).toHaveAttribute('aria-valuenow', String(checked));
    await expect(progress).toHaveAttribute('aria-valuetext', checked + ' of 4 checked in, ' + percent + '% of capacity');
    await expect.poll(() => progress.evaluate(bar =>
      Math.round(100 * bar.firstElementChild!.getBoundingClientRect().width / bar.getBoundingClientRect().width),
    )).toBe(percent);
    await expect(page.getByTestId('live-capacity-remaining').locator('span')).toHaveText(String(4 - checked));
    for (const [metric, count] of [
      [page.getByTestId('live-invited'), 3],
      [page.getByTestId('live-registered'), 3],
      [page.getByTestId('live-expected'), 3 - checked],
      [page.getByTestId('live-places-left'), 1],
    ] as const) {
      await expect(metric.locator('dd')).toHaveText(String(count));
    }
  };

  let session = '';
  let guestIds: string[] = [];
  const attempt = (index: number) => ({ session, guestId: guestIds[index], attemptId: randomUUID() });
  try {
    // Keep the mobile rig profile while placing the organizer in another time
    // zone. The venue clock and ticket dates must stay in Toronto.
    const device = await context.newCDPSession(page);
    await device.send('Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tokyo' });
    await context.grantPermissions([], { origin: rig.web });
    await context.route(/^https?:\/\//, route =>
      [rig.web, rig.horizon].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    await context.addInitScript(secret => localStorage.setItem('novagift_dev_wallet_secret', secret), key.secret());
    await test.step('Only the owner sees live counts and fresh status', async () => {
      const refused = await other.raw('GET', path + '/summary');
      expect([403, 404]).toContain(refused.status);
      expect('recent' in refused.body || 'devices' in refused.body).toBe(false);
      await page.goto('/studio/events/' + id);
      await page.getByTestId('ticket-event-live').tap();
      await expect(page).toHaveURL(rig.web + live);
      await expect(page.getByTestId('live-status')).toHaveText('Live');
      await expect(page.getByTestId('live-as-of')).toHaveText(/^as of \d+:\d+:\d+/i);
      expect(await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone)).toBe('Asia/Tokyo');
      const header = page.getByTestId('live-event-page').locator('header').filter({ has: page.getByTestId('live-event-name') });
      for (const date of [startsAt, endsAt]) await expect(header).toContainText(toronto.format(new Date(date)));
      await figures(0);
      await fit(390);
      await fit(320);
    });

    await test.step('Pair from the visible QR and reject reuse on a second phone', async () => {
      await page.getByTestId('live-staff-operator').fill('Volunteer');
      await page.getByTestId('live-staff-gate').fill('East');
      await page.getByTestId('live-staff-add').tap();
      const setup = await setupFromDisplay(page.getByTestId('live-pair-qr'), rig.web);
      const linked = await gate('pair', { setup });
      expect(linked.ok).toBe(true);
      session = (await linked.json()).session;
      expect(Boolean(session)).toBe(true);
      expect([400, 403, 409, 410]).toContain((await gate('pair', { setup })).status);
      await expect(page.getByTestId('live-device-row')).toHaveAttribute('data-device-state', 'ACTIVE');
      await expect(page.getByTestId('live-pair-qr')).toHaveCount(0);
      const lookup = await gate('lookup', { session, q: 'Guest' });
      const list = (await lookup.json()).guests as { guestId: string }[];
      expect(list.length).toBe(3);
      guestIds = list.map(item => item.guestId);
      await fit(320);
    });

    await test.step('A real door entry appears without refresh and retries never add a person', async () => {
      const before = await summary();
      const first = attempt(0);
      expect((await (await gate('scan', first)).json()).outcome).toBe('ADMITTED');
      expect((await (await gate('recover', { session, attemptId: first.attemptId })).json()).outcome).toBe('RECORDED');
      expect((await (await gate('scan', attempt(0))).json()).outcome).toBe('DUPLICATE');
      await figures(1);
      await expect(page.getByTestId('live-last-entry')).toContainText('East');
      expect((await summary()).version !== before.version).toBe(true);
    });

    await test.step('Mark cached figures offline, then reconcile an admission from a connected gate', async () => {
      await context.setOffline(true);
      await expect(page.getByTestId('live-status')).toHaveText('Offline');
      await expect(page.getByTestId('live-stale')).toBeVisible();
      await expect(page.getByTestId('live-as-of')).toHaveText(/^Last synced \d+:\d+:\d+/i);
      await expect(page.getByTestId('live-attendance')).toContainText('Last known');
      await expect(page.getByTestId('live-scan')).toBeDisabled();
      expect((await (await gate('scan', attempt(1))).json()).outcome).toBe('ADMITTED');
      await figures(1);
      await context.setOffline(false);
      await expect(page.getByTestId('live-status')).toHaveText('Live');
      await expect(page.getByTestId('live-stale')).toHaveCount(0);
      await expect(page.getByTestId('live-as-of')).toHaveText(/^as of \d+:\d+:\d+/i);
      await expect(page.getByTestId('live-attendance')).not.toContainText('Last known');
      await figures(2);
    });

    await test.step('Review an incident, hold it, then honor the same entry once', async () => {
      const before = await summary();
      await expect(page.getByTestId('live-entry-row')).toHaveCount(2);
      const row = page.getByTestId('live-entry-row').first();
      for (const [decision, reason, choice] of [
        ['HOLD', 'Awaiting the original operator', page.getByTestId('live-resolve-hold')],
        ['HONOR', 'Verified the guest had not passed', page.getByTestId('live-resolve-honor')],
      ] as const) {
        await row.getByTestId('live-entry-settle').tap();
        await choice.check();
        await page.getByTestId('live-resolve-reason').fill(reason);
        await page.getByTestId('live-resolve-confirm').tap();
        await expect(row).toHaveAttribute('data-resolution', decision);
      }
      const repeated = await other.raw('POST', path + '/resolve', { guestId: before.recent[0].guestId, decision: 'DENY', reason: 'Second host' });
      expect([403, 404]).toContain(repeated.status);
      const conflict = await host.raw('POST', path + '/resolve', { guestId: before.recent[0].guestId, decision: 'DENY', reason: 'Second tab' });
      expect(conflict.status).toBe(409);
      const after = await summary();
      expect(after.recent[0].resolution).toBe('HONOR');
      expect(after.recent.length).toBe(2);
      await figures(2);
    });

    await test.step('Revoke access before the next scan and verify the guest list shortcut', async () => {
      await page.getByTestId('live-device-revoke').tap();
      await page.getByTestId('live-revoke-confirm').tap();
      await expect(page.getByTestId('live-device-revoke')).toHaveCount(0);
      expect((await gate('status', { session })).status).toBe(403);
      expect((await gate('scan', attempt(2))).status).toBe(403);
      await page.getByTestId('live-guest-list').tap();
      await expect(page).toHaveURL(rig.web + '/studio/events/' + id + '#guests');
      await expect(page.locator('#guests')).toBeInViewport();
      await expect(page.getByTestId('guest-checked-in')).toHaveCount(2);
      await page.getByTestId('ticket-event-live').tap();
      await figures(2);
    });

    await test.step('Scan Ticket pairs the host as a gate operator, then close without losing records', async () => {
      await page.getByTestId('live-gate').selectOption('East');
      const [paired] = await Promise.all([
        page.waitForResponse(r => new URL(r.url()).pathname === '/api/tickets/gate/pair' && r.request().method() === 'POST'),
        page.getByTestId('live-scan').tap(),
      ]);
      expect(paired.ok()).toBe(true);
      const operator = await paired.json();
      expect(operator.eventId === id && operator.gate === 'East' && Boolean(operator.session)).toBe(true);
      await expect.poll(() => new URL(page.url()).pathname === '/door' && !new URL(page.url()).hash).toBe(true);
      await page.goto(live);
      await page.getByTestId('live-close-open').tap();
      await page.getByTestId('live-close-confirm').tap();
      await expect(page.getByTestId('live-status')).toHaveText('Closed');
      await expect(page.getByTestId('live-scan')).toBeDisabled();
      await expect(page.getByTestId('live-staff-add')).toHaveCount(0);
      const stopped = await gate('scan', { ...attempt(2), session: operator.session });
      expect(stopped.status === 403 || (stopped.ok && (await stopped.json()).outcome === 'CLOSED')).toBe(true);
      await figures(2);
      await fit(320);
      expect((await summary()).event.checkedIn).toBe(2);
    });
  } finally {
    await context.close();
  }
});
