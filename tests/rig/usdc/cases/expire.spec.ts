import { expect } from '@playwright/test';
import { saveSpot } from '../support/guests';
import { comeBack, open } from '../support/kit';
import { fundedFromUsdc, xlmDown } from '../support/money';
import { activate, budget, convert, endEarly, fund, left, mayaCollects, quote, rehearse } from './support/case';

/** As hold, then the saved spot runs out on the rig's clock and the organizer takes the 3 XLM back, once, from two windows. */
const facts: Parameters<typeof rehearse>[1]['facts'] = (c) => fundedFromUsdc(c, { event: { gained: left(c, 6, 2) }, spent: { xlm: xlmDown(-3, 2) } });
rehearse('expire', { guests: 2, firstGuestExists: true, facts }, async (s) => {
  await quote(s);
  await convert(s);
  await fund(s);
  await activate(s);
  await (await mayaCollects(s)).context.close();
  await saveSpot(s.browser, s.c, 1);
  s.mark('saved');
  await budget(s, { funded: 6, paid: 3, reserved: 3, available: 0, refunded: 0 });
  await s.checkpoint('active');
  await endEarly(s);
  await s.step('the saved spot runs out', async () => {
    const [pass] = await s.c.api.claimPasses(s.c.projectId);
    s.seen.moveClock(new Date(pass.expiresAt));
    await budget(s, { funded: 6, paid: 3, reserved: 0, available: 3, refunded: 0 });
    await expect(s.page.getByTestId('refund-unspent')).toHaveText('Take back 3 XLM', { timeout: 30_000 });
    s.mark('expired');
  });
  await s.step('take it back from two windows', async () => {
    const two = await open(s.browser, s.c, 'device');
    const pages = [s.page, two.page];
    for (const p of pages) await p.getByTestId('refund-unspent').click({ timeout: 30_000 });
    await Promise.all(pages.map((p) => p.getByTestId('refund-confirm').dblclick()));
    await expect(s.page.getByTestId('refund-status')).toHaveAttribute('data-status', 'confirmed', { timeout: 60_000 });
    s.mark('refunded');
    await s.page.waitForTimeout(8_000); // the payout worker runs several more times
    await comeBack(s.c, s.c.windows[0]);
  });
  await budget(s, { funded: 6, paid: 3, reserved: 0, available: 0, refunded: 3 });
});
