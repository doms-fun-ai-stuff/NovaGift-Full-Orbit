import { expect } from '@playwright/test';
import { askPayment, card } from '../support/kit';
import { convertedOnly, releasesOf } from '../support/money';
import { convert, decline, quote, rehearse } from './support/case';

/** Converts, declines the payment in the wallet, loads the page again and leaves the XLM where it is. */
rehearse('leave', { facts: (c) => convertedOnly(c, { released: { payments: 1 }, asked: { payments: 1 } }) }, async (s) => {
  const { page } = s;
  await quote(s);
  await convert(s);
  await s.step('decline the payment in the wallet', async () => {
    await askPayment(page);
    await decline(s);
    await expect(card(page)).toContainText('You declined the payment in your wallet, so nothing was sent.', { timeout: 30_000 });
    s.mark('declined-deposit');
    await s.words('Declined the payment');
  });
  await s.step('load the page again; once the time limit of the declined payment is over, Check again offers Resume funding', async () => {
    await page.reload();
    await expect(page.getByTestId('usdc-checking-deposit')).toBeVisible({ timeout: 30_000 });
    await s.words('After the reload');
    const { validUntilMs } = (await releasesOf(s.c)).find((r) => r.is === 'payment')!;
    await page.waitForTimeout(Math.max(0, validUntilMs + 12_000 - Date.now()));
    await page.getByTestId('usdc-check-again').click();
    await expect(page.getByTestId('usdc-resume')).toBeVisible({ timeout: 30_000 });
    s.mark('resume');
    await s.words('Resume funding');
    await expect(page.getByTestId('funding-needed')).toHaveText('6 XLM still needed');
    await expect(page.getByTestId('activate-project')).toBeDisabled();
  });
});
