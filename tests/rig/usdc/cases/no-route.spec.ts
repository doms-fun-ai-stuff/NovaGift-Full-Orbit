import { expect } from '@playwright/test';
import { noMarket } from '../support/fixture';
import { refusal } from '../support/kit';
import { nothing } from '../support/money';
import { rehearse } from './support/case';

/** The market has nothing to sell: one price request, no quote, and XLM is offered instead. */
rehearse('no-route', { facts: () => nothing({ priceRequests: 1 }) }, async (s) => {
  const { page } = s;
  await noMarket(s.c.rig);
  await page.getByTestId('funding-source-usdc').check();
  await page.getByTestId('usdc-get-quote').dblclick();
  await expect(refusal(page)).toHaveAttribute('data-code', 'no_route', { timeout: 45_000 });
  s.mark('no-route');
  await s.words('No route');
  for (const absent of ['usdc-quote', 'usdc-convert']) await expect(page.getByTestId(absent)).toHaveCount(0);
  await page.getByTestId('usdc-use-xlm').click();
  await expect(page.getByTestId('fund-with-wallet')).toBeEnabled();
});
