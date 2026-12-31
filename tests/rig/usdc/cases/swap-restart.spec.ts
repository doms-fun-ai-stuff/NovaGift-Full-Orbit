import { setFault } from '../support/fixture';
import { askConversion, open } from '../support/kit';
import { fundedFromUsdc } from '../support/money';
import { activate, approve, checkingHeld, fund, quote, ready, rehearse } from './support/case';
import { closeAndRestart } from './support/restart';

/** The answer to the first submission is lost, the browser is closed and every server process is restarted. */
rehearse('swap-restart', { facts: fundedFromUsdc }, async (s) => {
  await quote(s);
  await s.step('convert; Stellar does not answer', async () => {
    await askConversion(s.page);
    await setFault(s.c.rig, 'hold');
    await approve(s, 'swap');
    await checkingHeld(s, 'swap');
  });
  await closeAndRestart(s);
  await s.step('come back in a fresh browser', async () => {
    s.c.page = (await open(s.browser, s.c, 'device')).page;
    await ready(s);
  });
  await fund(s);
  await activate(s);
});
