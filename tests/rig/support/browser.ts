import { expect, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import type { Keypair } from '@stellar/stellar-sdk';
import type { Rig } from './rig';
import { DESK, PHONE, recorder } from './capture';
import { guardLedger } from './ledger-guard';
import { answerPrivacyNotice } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';
import { listenTo, phoneIn, testBrowser } from './test-browser';

/**
 * How long a page may take to say that a payment or a return is confirmed. On Testnet the worker reads the ledger again
 * after a transaction's own time limit has passed, so one slow ledger costs up to two minutes.
 */
export const RECEIPT_TIMEOUT = process.env.RIG_MODE === 'testnet' ? 150_000 : 90_000;

/** Waits until the page says "confirmed". A page in the background asks more slowly or not at all: it comes to the front first. */
export async function confirmedOnPage(page: Page, testId: 'claim-receipt' | 'refund-status' = 'claim-receipt'): Promise<void> {
  await page.bringToFront();
  await expect(page.getByTestId(testId)).toHaveAttribute('data-status', 'confirmed', { timeout: RECEIPT_TIMEOUT });
}

/** Matches an amount display such as "3 XLM" or "3.0000000 XLM". */
export const xlmText = (whole: number) => new RegExp(`^\\s*${whole}(\\.0+)?\\s*XLM\\s*$`);

/**
 * Every first visit shows the privacy banner, which covers the bottom of the
 * page. Like a guest would, the test answers it with "Necessary Only" whenever
 * it gets in the way of an action.
 */
async function newPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  listenTo(page);
  await answerPrivacyNotice(page);
  return page;
}

/**
 * The app is on screen, and no longer its start screen: wait for this before page.evaluate reads a page that was just
 * loaded. A page that loses a script while it starts loads itself again 1.5 s later (index.html), when page.goto or
 * page.reload has long returned, and an evaluate that meets this fails with 'Execution context was destroyed'. On this
 * machine every container that starts or stops, whoever's it is, can take scripts from a page that is loading
 * (net::ERR_NETWORK_CHANGED). A check on a locator needs nothing: it goes on over the second load.
 */
export const appStarted = (page: Page) => expect(page.locator('#root:not(:has(.nv-boot))'), 'the app has started').toHaveCount(1, { timeout: 30_000 });

/** Whose browser it is, in the recording of a journey (capture.ts): the name of the video's file, and the words for a reader. */
export type Person = { name: string; label: string };

/**
 * A desktop browser for the host. The dev wallet (src/lib/wallet/devWallet.ts)
 * signs in with whatever key sits under novagift_dev_wallet_secret, so the test
 * plants the host's key there before any page script runs. Without a key (null)
 * the profile is empty, as a judge's is, and the app makes a wallet of its own. The
 * wizard takes times in the browser's timezone; UTC keeps the test's arithmetic plain.
 */
export async function hostBrowser(browser: Browser, rig: Rig, host: Keypair | null, person: Person = { name: 'host', label: 'The host' }): Promise<{ context: BrowserContext; page: Page }> {
  const film = recorder(person.name, person.label, DESK);
  const context = await browser.newContext({ baseURL: rig.web, viewport: { width: 1440, height: 960 }, timezoneId: 'UTC', ...film.options, serviceWorkers: 'block' });
  await guardLedger(context, rig, host ?? undefined, person.name);
  await film.start(context);
  if (host) {
    await context.addInitScript((secret) => {
      // A blank page, where a journey parks this browser, has no storage: asking for it there is an error.
      if (location.origin !== 'null') localStorage.setItem('novagift_dev_wallet_secret', secret);
    }, host.secret());
  }
  return { context, page: await newPage(context) };
}

export async function guestBrowser(browser: Browser, rig: Rig, phone = false, person: Person = { name: 'guest', label: 'A guest' }): Promise<{ context: BrowserContext; page: Page }> {
  const film = recorder(person.name, person.label, phone ? PHONE : { width: 1280, height: 720 });
  const context = await browser.newContext({ ...(phone ? phoneIn(testBrowser()) : {}), baseURL: rig.web, ...film.options, serviceWorkers: 'block' });
  await guardLedger(context, rig, undefined, person.name);
  await film.start(context);
  return { context, page: await newPage(context) };
}

/** Opens the menu with the header's button, as a person does for the pages that have no tab. It closes on the link that is followed. */
export async function openMenu(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Open navigation' }).click();
  const menu = page.getByRole('dialog', { name: 'Navigation' });
  await expect(menu).toBeVisible();
  return menu;
}

/**
 * A ticket's row in the Studio tickets table, found by position: the ticket code is matched
 * inside the page and never becomes part of the locator, which Playwright prints when an
 * action or assertion on it fails.
 */
export async function ticketRow(page: Page, code: string): Promise<Locator> {
  const rows = page.getByTestId('ticket-row');
  const position = () => rows.evaluateAll((all, wanted) => all.findIndex((row) => row.getAttribute('data-code') === wanted), code);
  await expect.poll(position, { message: 'the ticket\'s row is in the tickets table', timeout: 15_000 }).toBeGreaterThanOrEqual(0);
  return rows.nth(await position());
}

/** Clicks a ticket's PNG button and saves the downloaded image. */
export async function downloadTicketPng(page: Page, code: string, path: string): Promise<void> {
  const button = (await ticketRow(page, code)).getByTestId('qr-download-png');
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  await download.saveAs(path);
}

/** Emails one ticket from the Studio invite form. */
/**
 * Emails one ticket from the Studio form. A ticket already exported as a file (a PNG or the CSV) is offered only
 * after the host ticks "Email a ticket I already exported. I have not given it to anyone.": pass
 * `{ alreadyExported: true }` when the journey downloaded that ticket first and gave the file to nobody. The tick
 * counts for the ticket that is shown: where the journey chooses another one, the host ticks again.
 */
export async function sendInvite(page: Page, ticketId: string, email: string, { alreadyExported = false } = {}): Promise<void> {
  if (alreadyExported) await page.getByTestId('invite-allow-exported').check();
  await page.getByTestId('invite-ticket-select').selectOption(ticketId);
  if (alreadyExported) await page.getByTestId('invite-allow-exported').check();
  await page.getByTestId('invite-email-input').fill(email);
  await page.getByTestId('invite-send').click();
}

/** The operator's fee float, read from Studio as a number of XLM. */
export async function feeFloatXlm(page: Page): Promise<number> {
  const float = page.getByTestId('studio-fee-float');
  await expect(float).toHaveText(/^\s*\d+(\.\d+)?\s*XLM\s*$/);
  return Number(/\d+(\.\d+)?/.exec((await float.textContent()) ?? '')![0]);
}

/** Pastes a deposit transaction hash into the funding panel's manual path. */
export async function submitDepositHash(page: Page, txHash: string): Promise<void> {
  await page.getByTestId('deposit-hash-input').fill(txHash);
  await page.getByTestId('deposit-hash-submit').click();
}

/** The Studio counters, one assertion each (refunded only where the test names it). wait: how long each may take to get there by itself. */
export async function expectCounters(page: Page, xlm: { funded: number; paid: number; reserved: number; available: number; refunded?: number }, wait?: { timeout: number }) {
  await expect(page.getByTestId('studio-funded')).toHaveText(xlmText(xlm.funded), wait);
  await expect(page.getByTestId('studio-paid')).toHaveText(xlmText(xlm.paid), wait);
  await expect(page.getByTestId('studio-reserved')).toHaveText(xlmText(xlm.reserved), wait);
  await expect(page.getByTestId('studio-available')).toHaveText(xlmText(xlm.available), wait);
  if (xlm.refunded !== undefined) await expect(page.getByTestId('studio-refunded')).toHaveText(xlmText(xlm.refunded), wait);
}
