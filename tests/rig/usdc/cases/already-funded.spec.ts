import { expect } from '@playwright/test';
import { conversionRequests, nothing, whole } from '../support/money';
import { rehearse } from './support/case';

/** All 6 XLM were verified before: the page says so, offers no USDC and asks for nothing. */
rehearse('already-funded', { priorXlm: 6, facts: () => nothing({ event: { funded: whole(6), deposits: 1 } }) }, async (s) => {
  const { page } = s;
  await page.reload();
  await expect(page.getByTestId('funding-status')).toHaveText('Funded', { timeout: 30_000 });
  s.mark('funded');
  await s.words('Already funded');
  await expect(page.getByRole('radio')).toHaveCount(0);
  for (const absent of ['usdc-panel', 'funding-needed']) await expect(page.getByTestId(absent)).toHaveCount(0);
  await expect(page.getByTestId('activate-project')).toBeEnabled();
  expect(conversionRequests(s.c)).toEqual([]);
});
