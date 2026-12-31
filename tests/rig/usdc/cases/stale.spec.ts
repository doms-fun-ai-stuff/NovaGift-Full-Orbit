import { expect } from '@playwright/test';
import { nothing } from '../support/money';
import { quote, rehearse } from './support/case';

/**
 * The rig's clock moves 31 seconds after the quote, before the organizer has pressed Convert. The organizer
 * presses Refresh: the page hears the server's clock, says that the quote expired and takes Convert away.
 * Somebody who presses Convert before any refresh is refused by the server and the wallet is not asked; the page then
 * says "No conversion was prepared", without the word expired.
 *
 * Nothing but this page reads the event between the quote and its Refresh: a read of the runner's own could end the
 * quote first, and then the page would only repeat it (the review of 24 December 2026; join.test.mjs holds this file to it).
 */
rehearse('stale', { facts: () => nothing({ priceRequests: 1 }) }, async (s) => {
  const { page } = s;
  await quote(s);
  s.seen.moveClock(new Date(), 31_000);
  await page.waitForTimeout(1_000); // the server looks at the clock four times a second (server/src/lib/clock.ts)
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByTestId('usdc-quote-expired')).toBeVisible({ timeout: 10_000 }); // well before 30 real seconds are over
  s.mark('expired');
  await s.words('Quote expired');
  await expect(page.getByTestId('usdc-convert')).toBeDisabled();
  await page.waitForTimeout(3_000); // long enough for a silent renewal to show itself
  await expect(page.getByTestId('usdc-quote-expired')).toBeVisible();
});
