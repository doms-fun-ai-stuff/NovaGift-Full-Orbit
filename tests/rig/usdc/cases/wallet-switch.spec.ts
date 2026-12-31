import { expect } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { prompt } from '../support/kit';
import { nothing } from '../support/money';
import { quote, rehearse } from './support/case';

/** The wallet app is switched to another account between the quote and the approval; the page is told nothing. */
rehearse('wallet-switch', { facts: () => nothing({ priceRequests: 1 }) }, async (s) => {
  const { page } = s;
  await quote(s);
  await page.evaluate((secret) => {
    localStorage.setItem('novagift_dev_wallet_secret_2', secret);
    localStorage.setItem('novagift_dev_wallet_account', '2');
  }, Keypair.random().secret());
  await page.getByTestId('usdc-convert').click();
  // The tab follows the wallet: it is the other account's now, and to that account the event does not exist.
  await expect(page.getByTestId('project-forbidden')).toBeVisible({ timeout: 30_000 });
  s.mark('account-changed');
  await s.words('Account changed', page.getByTestId('project-forbidden'));
  for (const absent of ['usdc-quote', 'usdc-convert', 'funding-destination', 'funding-memo']) await expect(page.getByTestId(absent)).toHaveCount(0);
  await expect(prompt(page), 'the other account is not asked').toHaveCount(0);
});
