import { expect } from '@playwright/test';
import { saveSpot } from '../support/guests';
import { comeBack } from '../support/kit';
import { fundedFromUsdc } from '../support/money';
import { activate, budget, convert, endEarly, fund, left, mayaCollects, quote, rehearse } from './support/case';
import { guestSkips } from './support/reply';

/** Maya is paid and skips the thank-you, the second ticket is saved, the event ends early: the saved 3 XLM stay held and cannot be taken back. */
rehearse('hold', { guests: 2, firstGuestExists: true, facts: (c) => fundedFromUsdc(c, { event: { gained: left(c, 3, 1) } }) }, async (s) => {
  await quote(s);
  await convert(s);
  await fund(s);
  await activate(s);
  const maya = await mayaCollects(s);
  await guestSkips(s, maya.page);
  await maya.context.close();
  await saveSpot(s.browser, s.c, 1);
  s.mark('saved');
  await budget(s, { funded: 6, paid: 3, reserved: 3, available: 0, refunded: 0 });
  await s.checkpoint('active');
  await endEarly(s);
  await s.step('nothing can be taken back', async () => {
    await comeBack(s.c, s.c.windows[0]);
    await expect(s.page.getByTestId('refund-unspent')).toHaveCount(0);
    const refused = await s.c.api.refund(s.c.projectId);
    expect([refused.status, refused.body.error]).toEqual([409, 'nothing_to_refund']);
  });
  await budget(s, { funded: 6, paid: 3, reserved: 3, available: 0, refunded: 0 });
});
