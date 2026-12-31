// Plays the two guests headlessly for the real run (npm run demo:real --
// --auto-guests), with the same browser helpers as the Volunteer Night test.
// Needs the tsx loader (the helpers are TypeScript).
import { chromium } from '@playwright/test';
import { guestBrowser } from '../../../tests/rig/support/browser.ts';
import { waitForOneMail } from '../../../tests/rig/support/mail.ts';

async function claimOnPage(page, wallet) {
  await page.getByTestId('wallet-address-input').fill(wallet);
  await page.getByTestId('claim-confirm').click();
  await page.getByTestId('claim-success').waitFor({ timeout: 60_000 });
}

/**
 * Guest A claims ticket 1 to guestA. Guest B saves a spot on ticket 2 with
 * inboxB; when redeemB is set (no real mail) the reminder is read from the local
 * inbox and redeemed to guestB, otherwise the human redeems from their inbox.
 */
export async function playGuests({ rig, tickets, guestA, guestB, inboxB, redeemB, endAt, say }) {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
  try {
    const a = await guestBrowser(browser, rig, true);
    await a.page.goto(tickets[0].url);
    await claimOnPage(a.page, guestA);
    await a.context.close();
    say(`Auto guest A claimed ticket 1 to ${guestA}.`);

    const savedAt = new Date();
    const b = await guestBrowser(browser, rig);
    await b.page.goto(tickets[1].url);
    await b.page.getByTestId('save-my-spot').click();
    await b.page.getByTestId('save-my-spot-email').fill(inboxB);
    await b.page.getByTestId('save-my-spot-submit').click();
    await b.page.getByTestId('spot-saved').waitFor({ timeout: 30_000 });
    await b.context.close();
    if (!redeemB) {
      say('Auto guest B saved a spot with your approved inbox. When the reminder arrives after the event ends, open it and claim.');
      return;
    }
    say(`Auto guest B saved a spot; waiting for the reminder after the event ends (${endAt.toISOString()}).`);
    const untilEndMs = Math.max(0, endAt.getTime() - Date.now());
    const reminder = await waitForOneMail(rig, { to: inboxB, subject: /^(?!.*spot is saved)/i, since: savedAt }, untilEndMs + 120_000);
    const back = await guestBrowser(browser, rig);
    await back.page.goto(reminder.links.find((link) => link.includes('/claim-pass/')));
    await claimOnPage(back.page, guestB);
    await back.context.close();
    say(`Auto guest B redeemed the Claim Pass from the reminder to ${guestB}.`);
  } finally {
    await browser.close();
  }
}
