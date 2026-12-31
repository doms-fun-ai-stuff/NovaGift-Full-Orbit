import { test } from '@playwright/test';
import { judgeJourney } from '../support/judge-journey';
import { POOL_QUOTE_USDC, simulated } from '../support/judge-variant';
import { giveDemoUsdc, setMarket } from './support/fixture';
import { localRig } from './support/local';

/**
 * The judge's journey on the simulation, on the copy that npm run demo gives:
 *   RIG_PORT_OFFSET=<offset> npm run test:usdc:judge
 * With pictures and video: RIG_CAPTURE_DIR=<a new folder outside the repository> as well (tests/rig/support/capture.ts).
 * RIG_JUDGE_HIDDEN_ROUTE=1: five cheaper detours hide the direct route from USDC into XLM, as on Testnet on the evening of
 * 28 December 2026. The price then has to be the pool's, and all the rest as always.
 */
test('a judge pays an event from USDC, a guest receives a gift as USDC, and the rest comes back', async ({ browser }) => {
  const rig = localRig();
  const hidden = process.env.RIG_JUDGE_HIDDEN_ROUTE === '1';
  if (hidden) await setMarket(rig, { detours: true });
  try {
    await judgeJourney(browser, rig, simulated((on) => giveDemoUsdc(rig, on), hidden ? POOL_QUOTE_USDC : undefined));
  } finally {
    if (hidden) await setMarket(rig, { detours: false });
  }
});
