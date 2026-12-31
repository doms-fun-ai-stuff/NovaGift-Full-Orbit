import { expect } from '@playwright/test';
import { askConversion, notice, open } from '../support/kit';
import { nothing } from '../support/money';
import { decline, quote, rehearse } from './support/case';

/** Declines the first approval. Nothing is submitted, and neither a reload nor another device is asked to sign it. */
rehearse('decline', { facts: () => nothing({ released: { conversions: 1 }, asked: { conversions: 1 }, priceRequests: 1 }) }, async (s) => {
  const { page } = s;
  await quote(s);
  await askConversion(page);
  await decline(s);
  await expect(notice(page)).toHaveAttribute('data-code', 'declined', { timeout: 30_000 });
  s.mark('declined-swap');
  await s.words('Declined');
  await s.step('load the page again, and look from another device', async () => {
    await page.reload();
    const other = (await open(s.browser, s.c, 'device')).page;
    for (const p of [page, other]) {
      await expect(p.getByTestId('usdc-panel')).toBeVisible({ timeout: 30_000 });
      await expect(p.getByTestId('activate-project')).toBeDisabled();
    }
    await s.words('After the reload');
  });
});
