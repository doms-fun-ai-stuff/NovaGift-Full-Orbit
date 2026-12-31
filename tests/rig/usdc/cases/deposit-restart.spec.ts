import { expect } from '@playwright/test';
import { setFault } from '../support/fixture';
import { askPayment, open } from '../support/kit';
import { fundedFromUsdc } from '../support/money';
import { activate, approve, checkingHeld, convert, funded, quote, rehearse } from './support/case';
import { closeAndRestart } from './support/restart';

/** The answer to the second submission is lost, the browser is closed and every server process is restarted. */
rehearse('deposit-restart', { facts: fundedFromUsdc }, async (s) => {
  await quote(s);
  await convert(s);
  await s.step('fund; Stellar does not answer', async () => {
    await askPayment(s.page);
    await setFault(s.c.rig, 'hold');
    await approve(s, 'deposit');
    await checkingHeld(s, 'deposit');
  });
  await closeAndRestart(s);
  await s.step('come back in a fresh browser, which knows of a payment but not of its outcome, and press Check again', async () => {
    s.c.page = (await open(s.browser, s.c, 'device')).page;
    await expect(s.page.getByTestId('usdc-checking-deposit')).toBeVisible({ timeout: 30_000 });
    await s.words('Back in a fresh browser');
    await s.page.getByTestId('usdc-check-again').click();
    await funded(s);
  });
  await activate(s);
});
