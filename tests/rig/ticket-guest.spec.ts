import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, type BrowserContext, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import jsQR from 'jsqr';
import { test, guestView } from './ticket-owned';
import { StudioApi } from './support/api';
import { guestBrowser } from './support/browser';
import { listMail } from './support/mail';
import { loadRig } from './support/rig';

// Decode the rendered pixels in memory. Do not attach a usable pass or private link to the report.
type Png = { sync: { read(buffer: Buffer): { data: Buffer; width: number; height: number } } };
const { PNG } = createRequire(import.meta.url)('pngjs') as { PNG: Png };
type GuestView = { guest: { status: string; name: string; code: string | null }; session?: string };
type Roster = { event: { registered: number; invited: number; checkedIn: number }; guests: { id: string; status: string; name: string }[] };

const qr = (page: Page) => page.getByRole('img', { name: /QR|entry code/i });
const button = (page: Page, name: RegExp) => page.getByRole('button', { name });
const guestApi = '/api/tickets/guest/';

async function readPass(page: Page): Promise<string> {
  const image = qr(page);
  await expect(image).toBeVisible();
  const pixels = PNG.sync.read(await image.screenshot({ animations: 'disabled' }));
  const code = jsQR(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height)?.data;
  if (!code) throw new Error('A guest cannot present a decodable entry QR');
  expect(!/[@\s]|https?:|\/ticket|\/claim/i.test(code), 'opaque entry credential').toBe(true);
  return code;
}

async function mobile(page: Page, width: number) {
  await page.setViewportSize({ width, height: 740 });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await expect(page.getByRole('button', { name: /connect.*wallet|claim gift|deposit/i })).toHaveCount(0);
}

/** In an identity-checked event the guest sees the requirement before either decision. */
async function identityBeforeRsvp(page: Page) {
  const requirement = page.getByTestId('guest-id-requirement');
  await expect(requirement).toBeVisible();
  await expect(requirement).toContainText(/bring photo ID.*no ID details are saved/i);
  await expect(button(page, /^Accept invitation$/)).toHaveAttribute('aria-describedby', /guest-id-requirement/);
  const prompt = await requirement.boundingBox();
  for (const name of [/^Accept invitation$/, /^Decline$/]) {
    const action = button(page, name);
    await expect(action).toBeVisible();
    const target = await action.boundingBox();
    expect(Boolean(prompt && target && prompt.y + prompt.height <= target.y + 1),
      'photo ID notice precedes each RSVP action on the phone').toBe(true);
    expect(await action.evaluate(node => {
      const prior = document.querySelector('[data-testid="guest-id-requirement"]');
      return Boolean(prior && (prior.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
    }), 'reading order includes the requirement before the choice').toBe(true);
  }
  await expect(page.locator('input[type=file]')).toHaveCount(0);
}

async function guestAction(page: Page, action: string, label: RegExp) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === guestApi + action),
    button(page, label).click(),
  ]);
  expect(response.ok(), action + ' HTTP ' + response.status()).toBe(true);
  return response;
}

test('Ticket only guest · RSVP, printable QR, recovery, reissue and withdrawal on mobile', async ({ browser, ownEvent }) => {
  const rig = loadRig();
  if (rig.mode !== 'sim' || process.env.RIG_PORT_OFFSET !== '6370' || process.env.RIG_LOOPBACK_ONLY !== '1' ||
      rig.web !== 'http://127.0.0.1:31543' || rig.mailSink !== 'http://127.0.0.1:30395') {
    throw new Error('This test runs only on the private loopback simulator');
  }
  // Only the organizer signs in. No guest wallet, funding, dev wallet fixture or financial request.
  const host = await StudioApi.signIn(rig, Keypair.random());
  const id = randomUUID();
  const people = [
    { name: 'Jordan Papadimitriopoulos', email: 'guest-' + id + '@inbox.test' },
    { name: 'Rowan Bell', email: 'decline-' + id + '@inbox.test' },
  ];
  const schedule = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
  const eventName = 'After Hours Toronto';
  const venue = 'Harbour House · East entrance';
  const created = await host.raw<{ event: { id: string } }>('POST', '/api/tickets/events', {
    requestId: id, name: eventName, venue, timeZone: 'America/Toronto', capacity: 2, identityCheck: true,
    rsvpUntil: schedule(23), startsAt: schedule(24), endsAt: schedule(28),
  });
  expect([200, 201]).toContain(created.status);
  const eventId = created.body.event.id;
  const path = '/api/tickets/events/' + eventId;
  ownEvent(host, path);
  const roster = async () => (await host.raw<Roster>('GET', path)).body;
  const sent = await host.raw<{ created: number }>('POST', path + '/invite', { rows: people, preview: false, confirmed: false });
  expect(sent.body.created).toBe(2);
  const seen = new Set<string>();
  async function mailLink(to: string) {
    const unread = async () => (await listMail(rig, { to })).filter(m => !seen.has(m.id));
    await expect.poll(async () => (await unread()).length, { message: 'one new message to the original address' }).toBe(1);
    const [message] = await unread();
    seen.add(message.id);
    const links = message.links.map(url => new URL(url)).filter(url => url.pathname === '/ticket' && url.hash);
    expect(links.length).toBe(1);
    const [url] = links;
    expect(url.origin === rig.web && url.searchParams.get('event') === eventId, 'event-specific recovery path').toBe(true);
    return url;
  }

  const devices: BrowserContext[] = [];
  let financialRequests = 0;
  async function phone() {
    const { context, page } = await guestBrowser(browser, rig, true);
    devices.push(context);
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== rig.web) return route.abort();
      if (/^\/(?:auth\/|api\/(?:wallet|qr|gift|aura|envelope|prices|outbox|swap)(?:\/|$))/.test(url.pathname)) financialRequests++;
      return guestView(route);
    });
    return page;
  }

  async function open(page: Page, link: URL, mode: 'reload' | 'hash' | 'storage-blocked' = 'reload') {
    let attempts = 0;
    page.on('request', request => { if (new URL(request.url()).pathname === guestApi + 'open') attempts++; });
    // Navigate without exposing the private fragment in a named Playwright action or assertion.
    if (mode === 'hash') {
      expect(page.url() === link.origin + link.pathname + link.search, 'recover in the same browser document').toBe(true);
      await page.evaluate(hash => { window.location.hash = hash; }, link.hash);
    } else {
      await page.goto('about:blank');
      await page.evaluate(url => window.location.assign(url), link.href);
    }
    const openButton = /^Open my invitation$/;
    await expect(button(page, openButton)).toBeVisible();
    expect(attempts, 'loading email link alone must not consume it').toBe(0);
    if (mode !== 'storage-blocked') await page.reload();
    const response = await guestAction(page, 'open', openButton);
    const view = await response.json() as GuestView;
    expect(attempts).toBe(1);
    await expect.poll(() => {
      const url = new URL(page.url());
      return !url.hash && [...url.searchParams].every(([key, value]) => key === 'event' && value === eventId);
    }, { message: 'the guest link was scrubbed' }).toBe(true);
    expect(Boolean(view.session) && !('email' in view.guest), 'private session and minimum guest fields').toBe(true);
    await expect(page.getByText(eventName, { exact: true }).first()).toBeVisible();
    await expect(page.getByText(venue, { exact: false }).first()).toBeVisible();
    return view;
  }
  try {
    const page = await phone();
    const original = await mailLink(people[0].email);
    let firstCode = '';
    await test.step('Read an invitation, confirm one place and reload', async () => {
      const invited = await open(page, original);
      expect(invited.guest.status).toBe('INVITED');
      expect(invited.guest.code).toBeNull();
      await expect(qr(page)).toHaveCount(0);
      await mobile(page, 320);
      await expect(page.getByRole('heading', { name: 'Jordan, will you join us?' })).toBeVisible();
      await identityBeforeRsvp(page);

      // Observe every change from RSVP to the printable ticket, including QR generation.
      await page.evaluate(() => {
        let premature = false;
        const observer = new MutationObserver(() => {
          const print = document.querySelector<HTMLButtonElement>('[data-testid="guest-print"]');
          const image = document.querySelector<HTMLImageElement>('[data-testid="guest-ticket-qr"]');
          if (print && !print.disabled && (!image?.complete || !image.naturalWidth)) premature = true;
        });
        observer.observe(document.body, { childList: true, subtree: true, attributes: true });
        Object.defineProperty(window, '__printBeforeQr', {
          get() { observer.disconnect(); return premature; },
        });
      });
      const response = await guestAction(page, 'rsvp', /^Accept invitation$/);
      const accepted = await response.json() as GuestView;
      expect(accepted.guest.status).toBe('CONFIRMED');
      await expect(page.getByText(people[0].name, { exact: false }).first()).toBeVisible();
      firstCode = await readPass(page);
      await expect(button(page, /^Print ticket$/)).toBeEnabled();
      expect(await page.evaluate(() => (window as typeof window & { __printBeforeQr: boolean }).__printBeforeQr),
        'print is unavailable until the ticket image loads').toBe(false);
      expect(firstCode === accepted.guest.code && firstCode !== invited.session && firstCode !== original.hash.slice(1)).toBe(true);
      await mobile(page, 320);
      const ticket = page.getByTestId('guest-ticket-card');
      await expect(ticket.getByText(/bring photo ID/i)).toBeVisible();
      await expect(ticket).toContainText(/staff will confirm your name.*no ID details are saved/i);
      const clipped = await page.getByTestId('guest-ticket-name').evaluate(name => {
        const card = name.closest('article')!.getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(name);
        return [...text.getClientRects()].some(rect => rect.left < card.left - 1 || rect.right > card.right + 1);
      });
      expect.soft(clipped, 'full name fits inside the pass at 320px').toBe(false);
      await page.reload();
      expect(await readPass(page) === firstCode, 'reload preserves the ticket').toBe(true);
      await mobile(page, 390);
      const replay = await fetch(rig.web + guestApi + 'open', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ invite: original.hash.slice(1) }),
      });
      expect(replay.status >= 400 && replay.status < 500, 'invitation is one use').toBe(true);
    });
    await test.step('Print the same readable QR', async () => {
      await page.evaluate(() => { window.print = () => document.documentElement.setAttribute('data-print-invoked', 'yes'); });
      await button(page, /print/i).click();
      await expect(page.locator('html')).toHaveAttribute('data-print-invoked', 'yes');
      await page.emulateMedia({ media: 'print' });
      expect(await readPass(page) === firstCode, 'print shows the same ticket').toBe(true);
      await expect(page.getByTestId('guest-ticket-card').getByText(/bring photo ID/i)).toBeVisible();
      const printBytes = await page.pdf({ format: 'Letter' });
      const sheets = printBytes.toString('latin1').match(/\/Type\s*\/Page\b/g)?.length;
      expect.soft(sheets, 'one guest ticket fits on one printed page').toBe(1);
      await page.emulateMedia({ media: 'screen' });
    });
    await test.step('Declining a separate invitation does not use a place', async () => {
      const other = await phone();
      const second = await mailLink(people[1].email);
      await open(other, second);
      await mobile(other, 390);
      await expect(other.getByRole('heading', { name: 'Rowan, will you join us?' })).toBeVisible();
      await identityBeforeRsvp(other);
      await button(other, /^Decline$/).click();
      const reply = await guestAction(other, 'rsvp', /^Decline invitation$/);
      const declined = await reply.json() as GuestView;
      expect(declined.guest.status).toBe('DECLINED');
      expect(declined.guest.code).toBeNull();
      await expect(qr(other)).toHaveCount(0);
      await expect(other.getByTestId('guest-id-requirement')).toBeVisible();
      await expect(button(other, /^Accept after all$/)).toBeVisible();
      await expect(button(other, /^Accept after all$/)).toHaveAttribute('aria-describedby', /guest-id-requirement/);
      expect((await roster()).event).toMatchObject({ invited: 2, registered: 1, checkedIn: 0 });

      // A used invitation opened in another guest's current tab must never reveal their earlier pass.
      const documentTime = await page.evaluate(() => performance.timeOrigin);
      await page.evaluate(hash => { window.location.hash = hash; }, second.hash);
      await expect(button(page, /^Open my invitation$/)).toBeVisible();
      expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentTime);
      await expect(qr(page)).toHaveCount(0);
      const denied = page.waitForResponse(r => new URL(r.url()).pathname === guestApi + 'open');
      await button(page, /^Open my invitation$/).click();
      expect((await denied).ok(), 'the second guest\'s used invitation was rejected').toBe(false);
      const recovery = page.getByTestId('guest-recover');
      await expect(recovery.or(page.getByTestId('guest-ticket-card'))).toBeVisible();
      expect.soft(await recovery.isVisible(), 'a spent link must show recovery, never a different guest\'s ticket').toBe(true);
      expect.soft(await page.getByTestId('guest-ticket-card').count(), 'no unrelated guest data').toBe(0);
      await page.reload();
      await expect(recovery).toBeVisible();
      await expect(qr(page)).toHaveCount(0);
    });
    const replacement = await phone();
    await test.step('Recover on a fresh phone via the original inbox', async () => {
      await replacement.goto('/ticket?event=' + eventId);
      await replacement.getByRole('textbox', { name: /email/i }).fill(people[0].email);
      await guestAction(replacement, 'recover', /^Email me a new link$/);
      const recovered = await open(replacement, await mailLink(people[0].email), 'hash');
      expect(recovered.guest.status).toBe('CONFIRMED');
      expect(await readPass(replacement) === firstCode, 'recovery preserves the entry credential').toBe(true);
    });
    const row = (await roster()).guests.find(g => g.name === people[0].name);
    if (!row) throw new Error('Registration missing after recovery');
    const action = async (verb: string) => host.raw<{ ok: boolean }>('POST', path + '/guests/' + row.id + '/' + verb, {});
    await test.step('A phone with blocked tab storage can still use the emailed pass in its current page', async () => {
      expect((await action('resend')).body.ok).toBe(true);
      const privatePhone = await phone();
      await privatePhone.addInitScript(() => {
        Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('Blocked', 'SecurityError'); } });
      });
      await open(privatePhone, await mailLink(people[0].email), 'storage-blocked');
      expect(await readPass(privatePhone) === firstCode, 'storage-free email exchange').toBe(true);
    });
    await test.step('Reissue revokes prior access and cancellation releases the place', async () => {
      expect((await action('reissue')).body.ok).toBe(true);
      const refresh = replacement.waitForResponse(r => new URL(r.url()).pathname === guestApi + 'view');
      await replacement.reload();
      expect((await refresh).ok(), 'old session revoked').toBe(false);
      await expect(qr(replacement)).toHaveCount(0);
      const fresh = await phone();
      await open(fresh, await mailLink(people[0].email));
      expect(await readPass(fresh) !== firstCode, 'reissue rotates the QR').toBe(true);
      expect((await roster()).event).toMatchObject({ invited: 2, registered: 1, checkedIn: 0 });
      expect((await action('cancel')).body.ok).toBe(true);
      const cancelled = fresh.waitForResponse(r => new URL(r.url()).pathname === guestApi + 'view');
      await fresh.reload();
      const answer = await cancelled;
      expect(!answer.ok() || (await answer.json() as GuestView).guest.code === null, 'cancelled pass unusable').toBe(true);
      await expect(qr(fresh)).toHaveCount(0);
      expect.soft((await roster()).event).toMatchObject({ invited: 2, registered: 0, checkedIn: 0 });
    });
    expect(financialRequests, 'guest devices make no financial or wallet calls').toBe(0);
  } finally {
    await Promise.all(devices.map(device => device.close()));
  }
});
