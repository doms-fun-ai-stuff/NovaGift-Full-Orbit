import { expect, test, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { downloadTicketPng, expectCounters, guestBrowser, ticketRow } from '../support/browser';
import { moveClockPast, resetClock } from '../support/clock';
import { friendbot, xlm } from '../support/ledger';
import { waitForOneMail } from '../support/mail';
import { decodeQrPng } from '../support/qr';
import { gotoClaim, paymentsInto, reloadClaim } from '../support/rehearsal-kit';
import { StudioApi } from '../support/api';
import { loadRig, type Rig } from '../support/rig';
import { createEventInWizard, toMinute } from '../support/wizard';
import { bell, bellPanel, bellUnread, expectBell, openBell, shot, switchableSender, thankYouRow, walletButton, watchReferrers, watchThanks, type Sender } from './thanks-kit';
import { answerPrivacyNotice } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';

/**
 * A guest thanks the host of an event. Sim only. A host funds an event with two tickets and hands out their two QR
 * pictures. Maya scans one, is paid, thanks once and presses again in a second tab. Sam saves the other spot, collects
 * after the event and skips. The host has one alert, opens it, and a day later there is still one; a second host at the
 * same screen has none. Money: each ticket is paid once, and the event's books close.
 */

const HOUR = 60 * 60_000;
const EVENT = 'Volunteer Night';
const NOTE = 'You made my day 💙';
const RECEIPT_TIMEOUT = 90_000;

/** Whether the offer was ever on this page while its receipt did not say confirmed: read at every change, inside the page. */
async function watchEarlyOffer(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __early: number; __states: string[] };
    w.__early = 0;
    w.__states = [];
    new MutationObserver(() => {
      const state = document.querySelector('[data-testid="claim-receipt"]')?.getAttribute('data-status') ?? 'none';
      if (w.__states[w.__states.length - 1] !== state) w.__states.push(state);
      if (state !== 'confirmed' && document.querySelector('[data-testid="event-thanks"]')) w.__early += 1;
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  return () => page.evaluate(() => {
    const w = window as unknown as { __early: number; __states: string[] };
    return { early: w.__early, states: w.__states };
  });
}

async function collect(page: Page, wallet: string) {
  await page.getByTestId('wallet-address-input').fill(wallet);
  await page.getByTestId('claim-confirm').click();
  await expect(page.getByTestId('claim-success')).toBeVisible();
  await expect(page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
}

/** The person at this screen changes: the wallet is disconnected, another one's key is put in, and it connects. */
async function switchWallet(page: Page, to: Keypair) {
  await walletButton(page, true).click();
  await expect(walletButton(page, false)).toBeVisible();
  await page.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), to.secret());
  await walletButton(page, false).click();
  await expect(walletButton(page, true)).toBeVisible();
}

/** The history on Activity, once the server has answered for the wallet at this screen: one opened thank-you, or none. */
async function expectHistory(page: Page, rows: 0 | 1) {
  await page.goto('/activity#thank-yous');
  const list = page.getByTestId('thank-you-list');
  if (rows) await expect(list.getByTestId('thank-you-item')).toHaveText([/^You received a thank-you.*Opened$/]);
  else await expect(list.getByText('No thank-yous yet.')).toBeVisible();
  await expect(list.getByTestId('thank-you-item')).toHaveCount(rows);
}

/** Every mail of this copy, words and all. Compared here and never printed: a mail holds a link. */
async function everyMail(rig: Rig): Promise<string[]> {
  const { messages } = (await (await fetch(rig.mailSink + '/api/messages')).json()) as { messages: Array<{ id: string }> };
  return Promise.all(messages.map(async ({ id }) => (await fetch(rig.mailSink + '/api/messages/' + id)).text()));
}

const paidOnce = async (rig: Rig, wallet: string, distribution: string) => (await paymentsInto(rig, wallet, distribution)).map((p) => p.amount);

test('a guest at an event thanks the host: once, in private, and nothing about the money changes', async ({ browser }, testInfo) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'simulation only');
  test.setTimeout(10 * 60_000);
  resetClock(rig);

  const host: Sender = await switchableSender(browser, rig);
  const page = host.page;
  const secondHost = Keypair.random();
  await friendbot(rig, secondHost.publicKey());
  const maya = Keypair.random().publicKey();
  const sam = Keypair.random().publicKey();
  const samsInbox = 'sam+' + Date.now().toString(36) + '@inbox.test';
  const endAt = toMinute(Date.now() + HOUR);
  let projectId = '';
  let distribution = '';
  let pictures: string[] = [];
  let mayasNumber = 0;

  try {
    await test.step('the host funds an event with two tickets; their two QR pictures are read back from the page', async () => {
      projectId = await createEventInWizard(page, { name: EVENT, budgetXlm: 6, gifts: 2, amountXlm: 3, codes: 2, endAt });
      await page.goto('/studio/projects/' + projectId);
      distribution = (await host.api.funding(projectId)).deposit!.destination;
      await page.getByTestId('fund-with-wallet').click();
      await expect(page.getByTestId('funding-status')).toHaveText(/^\s*Funded\s*$/, { timeout: RECEIPT_TIMEOUT });
      await page.getByTestId('activate-project').click();
      await expect(page.getByText('Event active')).toBeVisible();
      const tickets = await host.api.tickets(projectId);
      expect(tickets).toHaveLength(2);
      for (const [i, ticket] of tickets.entries()) {
        const png = testInfo.outputPath('ticket-' + (i + 1) + '.png'); // a neutral name: no ticket code in it
        await downloadTicketPng(page, ticket.code, png);
        pictures.push(decodeQrPng(png));
      }
      expect(pictures.every((link, i) => link === tickets[i].url), 'each picture holds its own ticket').toBe(true);
      // Maya takes the second ticket: the number the host reads later is the one in this table's first column.
      const place = await (await ticketRow(page, tickets[1].code)).locator('td').first().innerText();
      mayasNumber = Number(/QR-0*(\d+)/.exec(place)?.[1]);
      expect(mayasNumber).toBeGreaterThan(0);
      pictures = [pictures[1], pictures[0]];
    });

    const phone = await guestBrowser(browser, rig, true);
    const calls = watchThanks(phone.page);
    const referrers = watchReferrers(phone.page);
    const offered = await watchEarlyOffer(phone.page);
    const otherTab = await phone.context.newPage();
    const otherCalls = watchThanks(otherTab);

    await test.step('the host waits on Activity, where there is no thank-you yet', async () => {
      await page.goto('/activity');
      await expect(page.getByTestId('thank-you-list').getByText('No thank-yous yet.')).toBeVisible();
    });

    await test.step('Maya scans, is paid, and only then is offered "Send a thank-you" and "Skip"; nothing was asked for that', async () => {
      await gotoClaim(phone.page, pictures[0]);
      await collect(phone.page, maya);
      await expect(phone.page.getByTestId('event-thanks-open')).toHaveText('Send a thank-you');
      await expect(phone.page.getByTestId('event-thanks-skip')).toHaveText('Skip');
      const seen = await offered();
      expect(seen.early, 'never offered while the payment was on its way').toBe(0);
      expect(seen.states, 'the page was seen before the payment was confirmed').toContain('queued');
      expect(calls).toEqual([]);
      await phone.page.getByTestId('event-thanks').scrollIntoViewIfNeeded();
      await shot(phone.page, 'e1-offer');
    });

    await test.step('she writes in a second tab too, sends from the first, and presses Send in the second: one is saved', async () => {
      await gotoClaim(otherTab, pictures[0]);
      await otherTab.getByTestId('event-thanks-open').click();
      await otherTab.getByRole('button', { name: 'Write my own' }).click();
      await otherTab.getByTestId('event-thanks-note').fill('And a second one from me');

      await phone.page.getByTestId('event-thanks-open').click();
      await phone.page.getByRole('button', { name: NOTE }).click();
      await shot(phone.page, 'e2-compose');
      await phone.page.getByTestId('event-thanks-send').dblclick();
      const sent = phone.page.getByTestId('event-thanks-sent');
      await expect(sent).toContainText('Thank-you sent to the host of ' + EVENT);
      await expect(sent).not.toContainText(NOTE); // the phone may be borrowed: the words are gone with the press
      await shot(phone.page, 'e3-sent');
      expect(calls.map(({ method, scheme, status, query }) => ({ method, scheme, status, query }))).toEqual([{ method: 'POST', scheme: 'EventReply', status: 200, query: false }]);
      await referrers.settled();
      expect(referrers.thanks, 'the ticket in the page address is not sent along').toEqual([{ method: 'POST', sent: false }]);

      await otherTab.bringToFront();
      await otherTab.getByTestId('event-thanks-send').click();
      await expect(otherTab.getByTestId('event-thanks-sent')).toContainText('A thank-you was already sent for this ticket, so this one was not saved.');
      await expect(otherTab.getByTestId('event-thanks-sent')).not.toContainText('And a second one from me');
      expect(otherCalls.map((c) => c.status)).toEqual([200]);
      await expectBell(host.api, { paidGifts: 1, thanks: ['unread'] });
    });

    await test.step('reopened, her receipt says that it was sent and offers nothing; a forwarded picture says nothing of it', async () => {
      await phone.page.bringToFront();
      await reloadClaim(phone.page);
      await expect(phone.page.getByTestId('event-thanks-sent')).toContainText('Thank-you sent to the host of ' + EVENT);
      await expect(phone.page.getByTestId('event-thanks-open')).toHaveCount(0);
      expect(calls, 'reopening asks for nothing').toHaveLength(1);
      const stranger = await guestBrowser(browser, rig, true);
      await gotoClaim(stranger.page, pictures[0]);
      await expect(stranger.page.getByTestId('ticket-used')).toBeVisible();
      await expect(stranger.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(stranger.page.getByTestId('event-thanks')).toHaveCount(0);
      expect(await stranger.page.locator('body').innerText()).not.toMatch(/thank/i);
      await stranger.context.close();
    });

    await test.step('the host has one alert without a word of it; opened, it names the event, the ticket and the amount, and is read', async () => {
      await page.bringToFront();
      await expect.poll(() => bellUnread(page), { timeout: 40_000 }).toBe(2); // the thank-you, and the design a paid gift unlocks
      await openBell(page);
      await bellPanel(page).getByRole('link', { name: 'All thank-yous' }).click(); // the page behind the bell: its list was read before
      await expect(page.getByTestId('thank-you-item')).toHaveText([/^You received a thank-you.*New$/]);
      await openBell(page);
      await expect(bellPanel(page).getByTestId('bell-item').filter({ hasText: 'You received a thank-you' })).toHaveCount(1);
      expect(await bellPanel(page).innerText()).not.toContain(NOTE);
      await shot(page, 'e4-bell', false);
      await thankYouRow(page).click();
      const dialog = page.getByTestId('thank-you-detail');
      await expect(dialog.getByRole('heading')).toHaveText('A guest at ' + EVENT + ' sent you a thank-you');
      await expect(page.getByTestId('thank-you-text')).toHaveText(NOTE);
      await expect(page.getByTestId('thank-you-gift')).toHaveText('For your gift of 3 XLM');
      await expect(page.getByTestId('thank-you-ticket')).toHaveText('Ticket ' + mayasNumber);
      await expect(page.getByTestId('thank-you-view-gift')).toHaveAttribute('href', '/studio/projects/' + projectId);
      await shot(page, 'e5-opened', false);
      await page.keyboard.press('Escape');
      await expect.poll(() => bellUnread(page), { timeout: 15_000 }).toBe(1);
      await expectBell(host.api, { paidGifts: 1, thanks: ['read'] });
    });

    await test.step('Sam saves the other spot, collects after the event and skips: no reply, no alert, and it stays away', async () => {
      const laptop = await guestBrowser(browser, rig);
      const samsCalls = watchThanks(laptop.page);
      await gotoClaim(laptop.page, pictures[1]);
      await laptop.page.getByTestId('save-my-spot').click();
      await laptop.page.getByTestId('save-my-spot-email').fill(samsInbox);
      const savedAt = new Date();
      await laptop.page.getByTestId('save-my-spot-submit').click();
      await expect(laptop.page.getByTestId('spot-saved')).toBeVisible();
      moveClockPast(rig, endAt);
      const reminder = await waitForOneMail(rig, { to: samsInbox, subject: /^(?!.*spot is saved)/i, since: savedAt }, RECEIPT_TIMEOUT);
      const link = reminder.links.find((l) => l.includes('/claim-pass/')) ?? '';
      expect(link !== '', 'the reminder carries the way back').toBe(true);
      await gotoClaim(laptop.page, link);
      await collect(laptop.page, sam);
      await expect(laptop.page.getByTestId('event-thanks')).toContainText('the host of ' + EVENT);
      await expect(laptop.page.getByTestId('gift-thanks')).toHaveCount(0);
      await shot(laptop.page, 'e6-spot-offer');
      await laptop.page.getByTestId('event-thanks-skip').click();
      await expect(laptop.page.getByTestId('event-thanks-skipped')).toBeFocused();
      await expect(laptop.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await reloadClaim(laptop.page);
      await expect(laptop.page.getByTestId('claim-receipt')).toHaveAttribute('data-status', 'confirmed');
      await expect(laptop.page.getByTestId('event-thanks')).toHaveCount(0);
      expect(samsCalls).toEqual([]);
      const mails = await everyMail(rig);
      expect(mails.some((mail) => mail.includes('spot is saved')), 'the mails were read in full').toBe(true);
      expect(mails.some((mail) => /made my day|second one from me/.test(mail)), 'no mail carries a word of it').toBe(false);
      await laptop.context.close();
      await expectBell(host.api, { paidGifts: 2, thanks: ['read'] });
    });

    await test.step('a second host at the same screen sees nothing; back on the first wallet there is still one', async () => {
      await switchWallet(page, secondHost);
      await expect(bell(page)).toHaveAttribute('aria-label', 'Notifications, 0 unread', { timeout: 15_000 });
      await expectHistory(page, 0);
      const theirs = await StudioApi.signIn(rig, secondHost);
      await expectBell(theirs, { paidGifts: 0, thanks: [] });
      await switchWallet(page, host.key);
      await expectHistory(page, 1);
    });

    await test.step('26 hours later, signed in again in a browser that knows nothing: still one, opened, in the history', async () => {
      moveClockPast(rig, new Date(), 26 * HOUR);
      const later = await browser.newContext({ baseURL: rig.web, viewport: { width: 1440, height: 960 }, timezoneId: 'UTC' });
      await later.addInitScript((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), host.key.secret());
      const again = await later.newPage();
      await answerPrivacyNotice(again);
      await expectHistory(again, 1);
      await again.getByTestId('thank-you-item').click();
      await expect(again.getByTestId('thank-you-text')).toHaveText(NOTE);
      await later.close();
      await expectBell(await StudioApi.signIn(rig, host.key), { paidGifts: 2, thanks: ['read'] });
    });

    await test.step('each ticket was paid once, and the books of the event close', async () => {
      expect([await paidOnce(rig, maya, distribution), await paidOnce(rig, sam, distribution)]).toEqual([[xlm(3)], [xlm(3)]]);
      const payouts = await host.api.payouts(projectId);
      expect(payouts.map((p) => [p.status, p.amountAtomic])).toEqual([['confirmed', String(xlm(3))], ['confirmed', String(xlm(3))]]);
      await page.goto('/studio/projects/' + projectId);
      await expectCounters(page, { funded: 6, paid: 6, reserved: 0, available: 0 });
      const f = await host.api.funding(projectId);
      const parts = [f.paidAtomic, f.reservedAtomic, f.availableAtomic, f.excessAtomic, f.refundedAtomic].reduce((sum, part) => sum + BigInt(part), 0n);
      expect(parts).toBe(BigInt(f.fundedAtomic));
    });
    await phone.context.close();
  } finally {
    resetClock(rig);
    await host.context.close();
  }
});
