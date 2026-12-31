import { expect } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { refusal } from '../support/kit';
import { nothing } from '../support/money';
import { rehearse } from './support/case';

/**
 * A USDC of another issuer. The page has no field for one: it always sends the issuer the server named. So its request
 * is altered on the way out of the browser (a tampered page); the server must refuse it before it asks for a price,
 * and the page must say so.
 */
rehearse('wrong-issuer', { facts: () => nothing() }, async (s) => {
  const { page } = s;
  const issuer = Keypair.random().publicKey();
  await page.route('**/funding/conversions/quote', async (route) => {
    const body = route.request().postDataJSON() as { sourceAsset: { issuer: string } };
    expect(body.sourceAsset.issuer, 'the page itself asks for the pinned issuer').toBe(s.c.who.issuer);
    await route.continue({ postData: JSON.stringify({ ...body, sourceAsset: { ...body.sourceAsset, issuer } }) });
  });
  await page.getByTestId('funding-source-usdc').check();
  await page.getByTestId('usdc-get-quote').click();
  await expect(refusal(page)).toHaveAttribute('data-code', 'wrong_issuer', { timeout: 45_000 });
  s.mark('blocked-issuer');
  await s.words('Wrong issuer');
  await expect(page.getByTestId('usdc-quote')).toHaveCount(0);
});
