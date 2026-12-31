import { expect, type Page } from '@playwright/test';
import { bellPanel, openBell, thankYouRow, watchThanks, type Notice } from '../../../rehearsal/thanks-kit';
import { guestBrowser, ticketRow } from '../../../support/browser';
import { gotoClaim, reloadClaim } from '../../../support/claim-links';
import type { Guest, Stage } from './case';

/**
 * THE GUEST'S THANK-YOU: the one place where an event guest writes or skips it and the organizer reads it, all of it
 * through the product's own screens. The cases maya and repeat write and read; hold and return skip.
 *
 * A build without it has no POST /api/thanks/event. There maya and repeat end as failed with MISSING as their only
 * reason, and nothing is recorded as replied or read. In a build that has it, a receipt that does not offer it fails.
 */
export const MISSING = 'the receipt offers the event guest no way to say thank you, so no reply was sent and none was read';
const NOTE = 'Thank you! You made my day.';
const HOST = 'the host of Volunteer Night';

/** Asked without a key: a server that takes thank-yous of an event refuses it (401), another does not know the address. */
async function takesThanks(s: Stage): Promise<boolean> {
  const { status } = await fetch(`${s.c.rig.web}/api/thanks/event`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  expect([401, 404], 'a server with thank-yous, or one without').toContain(status);
  return status === 401;
}

/** What the server says of the organizer's thank-yous: one entry each, true once it was opened. */
async function opened(s: Stage): Promise<boolean[]> {
  const { status, body } = await s.c.api.raw<{ data: { recentNotifications: Notice[] } }>('GET', '/api/notifications?limit=50');
  expect(status).toBe(200);
  return body.data.recentNotifications.filter((n) => n.type === 'thank_you').map((n) => n.read);
}

const part = (page: Page) => page.getByTestId('event-thanks');
const sent = (page: Page) => page.getByTestId('event-thanks-sent');

/** Opens the form at the foot of the receipt and writes, without sending. */
async function compose(page: Page, words: string): Promise<void> {
  await expect(part(page), 'offered once the payment is confirmed').toContainText(HOST, { timeout: 30_000 });
  await page.getByTestId('event-thanks-open').click();
  await page.getByRole('button', { name: 'Write my own' }).click();
  await page.getByTestId('event-thanks-note').fill(words);
}

/** Maya writes one private thank-you on her receipt. */
export async function guestThanks(s: Stage, { page }: Guest): Promise<void> {
  if (!(await takesThanks(s))) return void s.missing.push(MISSING);
  await s.step('Maya thanks the organizer', async () => {
    await compose(page, NOTE);
    await s.words('Maya writes a thank-you', page.getByTestId('event-thanks-compose'));
    await page.getByTestId('event-thanks-send').click();
    await expect(sent(page)).toContainText(`Thank-you sent to ${HOST}`, { timeout: 30_000 });
    s.mark('replied');
  });
}

/**
 * Maya writes in two tabs, sends with a double click, sends the other one too, opens the ticket again and collects it
 * again. The first thank-you stands, no second one is saved, and nobody else is offered one.
 */
export async function guestThanksAgainAndAgain(s: Stage, maya: Guest & { link: string }): Promise<void> {
  if (!(await takesThanks(s))) return void s.missing.push(MISSING);
  await s.step('Maya thanks the organizer from two tabs, again and again', async () => {
    const tabs = [maya.page, await maya.context.newPage()];
    const calls = tabs.map(watchThanks);
    await gotoClaim(tabs[1], maya.link);
    await compose(tabs[0], NOTE);
    await compose(tabs[1], 'And a second one.');
    await tabs[0].bringToFront();
    await tabs[0].getByTestId('event-thanks-send').dblclick();
    await expect(sent(tabs[0])).toContainText(`Thank-you sent to ${HOST}`, { timeout: 30_000 });
    s.mark('replied');
    await tabs[1].bringToFront();
    await tabs[1].getByTestId('event-thanks-send').click();
    await expect(sent(tabs[1])).toContainText('A thank-you was already sent for this ticket, so this one was not saved.', { timeout: 30_000 });
    await s.words('The second tab', sent(tabs[1]));
    for (const page of tabs) {
      await reloadClaim(page);
      await expect(sent(page)).toContainText(`Thank-you sent to ${HOST}`, { timeout: 30_000 });
      await expect(page.getByTestId('event-thanks-open')).toHaveCount(0);
      await expect(page.getByTestId('claim-confirm'), 'the ticket cannot be collected again').toHaveCount(0);
    }
    const stranger = await guestBrowser(s.browser, s.c.rig, true);
    await gotoClaim(stranger.page, maya.link);
    await expect(stranger.page.getByTestId('ticket-used')).toBeVisible({ timeout: 30_000 });
    await expect(stranger.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: 30_000 });
    await expect(part(stranger.page), 'only the phone that collected can thank').toHaveCount(0);
    await stranger.context.close();
    expect(calls.map((of) => of.map((call) => [call.method, call.status])), 'one request for each press on Send that was taken').toEqual([[['POST', 200]], [['POST', 200]]]);
    expect(await opened(s), 'one alert for the organizer, not opened yet').toEqual([false]);
    await tabs[1].close();
  });
}

/** The organizer opens the bell and the message on the event's page. The product notes that it was read. */
export async function hostReads(s: Stage): Promise<void> {
  if (!s.trace.includes('replied')) return; // there is nothing to read: guestThanks has said why
  const { page } = s;
  await s.step('the organizer reads the thank-you', async () => {
    const place = await (await ticketRow(page, s.c.event.tickets[0].code)).locator('td').first().innerText();
    const number = Number(/QR-0*(\d+)/.exec(place)?.[1]);
    expect(await opened(s)).toEqual([false]);
    await openBell(page);
    const rows = bellPanel(page).getByTestId('bell-item').filter({ hasText: 'You received a thank-you' });
    await expect(rows, 'the bell asks the server every 30 seconds').toHaveCount(1, { timeout: 45_000 });
    expect(await bellPanel(page).innerText(), 'the bell does not say what was written').not.toContain(NOTE);
    await thankYouRow(page).click();
    const message = page.getByTestId('thank-you-detail');
    await expect(message.getByRole('heading')).toHaveText('A guest at Volunteer Night sent you a thank-you', { timeout: 30_000 });
    await expect(page.getByTestId('thank-you-text')).toHaveText(NOTE);
    await expect(page.getByTestId('thank-you-gift')).toHaveText(`For your gift of ${s.c.giftXlm} XLM`);
    await expect(page.getByTestId('thank-you-ticket')).toHaveText(`Ticket ${number}`);
    s.mark('read');
    await page.keyboard.press('Escape');
    await expect(message).toHaveCount(0);
    expect(await opened(s), 'one alert, and it was opened').toEqual([true]);
    await page.reload();
    await openBell(page);
    await expect(rows).toHaveCount(1, { timeout: 45_000 });
    await expect(rows.getByText('unread', { exact: true }), 'none is unread').toHaveCount(0);
    await page.keyboard.press('Escape');
  });
}

/** A guest who skips: nothing is written, the organizer gets no alert, and the receipt does not ask again. */
export async function guestSkips(s: Stage, page: Page): Promise<void> {
  if (!(await takesThanks(s))) return s.note('this build has no thank-you of an event guest, so there was none to skip');
  await s.step('the guest skips the thank-you', async () => {
    const calls = watchThanks(page);
    await expect(part(page)).toContainText(HOST, { timeout: 30_000 });
    await page.getByTestId('event-thanks-skip').click();
    await expect(page.getByTestId('event-thanks-skipped')).toHaveText('Skipped. No thank-you was sent.');
    await reloadClaim(page);
    await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: 30_000 });
    await expect(part(page)).toHaveCount(0);
    expect(calls, 'nothing was asked of the server').toEqual([]);
    expect(await opened(s), 'no alert for the organizer').toEqual([]);
    s.note('the guest skipped the thank-you: nothing was sent, and the organizer has no alert');
  });
}
