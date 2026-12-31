import { expect } from '@playwright/test';
import { refusal } from '../support/kit';
import { nothing } from '../support/money';
import { rehearse } from './support/case';

/** The wallet holds 250 USDC and exactly its reserve in XLM (1.5 XLM with one line): nothing is left for a fee. */
rehearse('fee-floor', { host: { xlm: 15_000_000n }, facts: () => nothing() }, async (s) => {
  const { page } = s;
  await page.getByTestId('funding-source-usdc').check();
  await page.getByTestId('usdc-get-quote').click();
  await expect(refusal(page)).toHaveAttribute('data-code', 'insufficient_fee_balance', { timeout: 45_000 });
  s.mark('blocked-fee');
  await s.words('No XLM for the fees');
  await expect(page.getByTestId('usdc-quote')).toHaveCount(0);
});
