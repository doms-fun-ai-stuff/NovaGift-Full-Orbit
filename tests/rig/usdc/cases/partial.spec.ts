import { expect } from '@playwright/test';
import { fundedFromUsdc, whole } from '../support/money';
import { activate, convert, fund, quote, rehearse } from './support/case';

/** 2 XLM are verified before: only the missing 4 XLM are quoted, bought and paid. The page is loaded again over the live quote. */
rehearse('partial', { priorXlm: 2, facts: (c) => fundedFromUsdc(c, { event: { funded: whole(6), deposits: 2 } }) }, async (s) => {
  await expect(s.page.getByTestId('funding-needed')).toHaveText('4 XLM still needed');
  await quote(s);
  await s.step('reload over the live quote', async () => {
    await s.page.reload();
    await expect(s.page.getByTestId('usdc-quote'), 'the same quote comes back by itself').toBeVisible({ timeout: 20_000 });
    await expect(s.page.getByTestId('usdc-receive')).toContainText('4 XLM');
    await s.seen.sameQuote(s.page);
  });
  await convert(s);
  await fund(s);
  await activate(s);
});
