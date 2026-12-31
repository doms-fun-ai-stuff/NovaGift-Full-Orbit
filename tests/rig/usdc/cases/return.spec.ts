import { collectSpot, saveSpot } from '../support/guests';
import { fundedFromUsdc } from '../support/money';
import { activate, budget, convert, endEarly, fund, left, mayaCollects, quote, rehearse } from './support/case';
import { guestSkips } from './support/reply';

/**
 * As hold, then the second guest comes back with the emailed link and is paid. A saved spot opens at the event's
 * planned end, also when the event was ended early, so the rig's clock moves there first. This guest skips the thank-you.
 */
rehearse('return', { guests: 2, firstGuestExists: true, facts: (c) => fundedFromUsdc(c, { event: { gained: left(c, 6, 2) } }) }, async (s) => {
  await quote(s);
  await convert(s);
  await fund(s);
  await activate(s);
  await (await mayaCollects(s)).context.close();
  const link = await saveSpot(s.browser, s.c, 1);
  s.mark('saved');
  await budget(s, { funded: 6, paid: 3, reserved: 3, available: 0, refunded: 0 });
  await s.checkpoint('active');
  await endEarly(s);
  s.seen.moveClock(s.c.event.endAt);
  await collectSpot(s.browser, s.c, 1, link, async (page) => {
    s.mark('paid');
    s.seen.follow(page.context(), 1);
    await s.seen.gift(page, 1);
    await guestSkips(s, page);
  });
  await budget(s, { funded: 6, paid: 6, reserved: 0, available: 0, refunded: 0 });
});
