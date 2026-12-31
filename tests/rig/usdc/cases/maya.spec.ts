import { fundedFromUsdc } from '../support/money';
import { reloadClaim } from '../../support/claim-links';
import { activate, budget, convert, fund, left, mayaCollects, paid, quote, rehearse } from './support/case';
import { guestThanks, hostReads } from './support/reply';

/** Convert, fund, activate, Maya is paid once, says thank you, and the organizer reads it. */
rehearse('maya', { guests: 1, firstGuestExists: true, facts: (c) => fundedFromUsdc(c, { event: { gained: left(c, 3, 1) } }) }, async (s) => {
  await quote(s);
  await convert(s);
  await fund(s);
  await activate(s);
  const maya = await mayaCollects(s);
  await budget(s, { funded: 6, paid: 3, reserved: 0, available: 3, refunded: 0 });

  // >>> THE GUEST WRITES, THE ORGANIZER READS: cases/support/reply.ts <<<
  await guestThanks(s, maya);
  await hostReads(s);

  await s.step('Maya loads her receipt again', async () => {
    await reloadClaim(maya.page);
    await paid(s, maya.page);
  });
  await maya.context.close();
});
