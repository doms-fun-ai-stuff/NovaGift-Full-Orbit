import { fundedFromUsdc } from '../support/money';
import { activate, budget, convert, fund, left, mayaCollects, quote, rehearse } from './support/case';

/** The small journey with nothing else in it: USDC, convert, fund, activate, Maya paid once. Run as `run.mjs --flow 3`, for its times. */
rehearse('maya', { guests: 1, firstGuestExists: true, facts: (c) => fundedFromUsdc(c, { event: { gained: left(c, 3, 1) } }) }, async (s) => {
  await quote(s);
  await convert(s);
  await fund(s);
  await activate(s);
  await (await mayaCollects(s)).context.close();
  await budget(s, { funded: 6, paid: 3, reserved: 0, available: 3, refunded: 0 });
});
