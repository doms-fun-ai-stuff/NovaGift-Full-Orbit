import { test as base } from '@playwright/test';
import { judgeJourney } from '../support/judge-journey';
import { onTestnet } from '../support/judge-variant';
import { distributionOf } from '../support/ledger-guard';
import { dropPageSnapshots } from '../support/page-snapshots.mjs';
import { loadRig } from '../support/rig';
import { horizonJson } from '../support/ledger';
import { markStarted, notAllowed, notReady, owedProblem } from './ready.mjs';
import { movedProblem, step0Numbers, step0Problem } from './step0.mjs';

/**
 * Playwright writes a failed test's page, ticket codes included, into its output folder, after the test and after every hook of
 * it. What belongs to the worker ends later still: there the test's own folder is cleared, however the test was started.
 */
const test = base.extend<object, { ownSnapshots: Set<string> }>({
  ownSnapshots: [
    // eslint-disable-next-line no-empty-pattern -- Playwright wants a pattern here, and this needs nothing of another fixture
    async ({}, use) => {
      const folders = new Set<string>();
      await use(folders);
      for (const folder of folders) dropPageSnapshots(folder);
    },
    { scope: 'worker' },
  ],
});

/**
 * The judge's journey on Stellar Testnet, once, when the product owner has decided it. It has a folder of its own because
 * the specs in tests/rig/usdc may only ever play the local simulation. The same clicks as there, with four things more: the
 * organizer lets the wallet hold USDC, buys test USDC on the app's Swap page, swaps a little of it back into XLM there, and
 * every transaction is a link to the explorer.
 *
 *   npm run demo:testnet                                     in a terminal of its own, without --real-wallet or --real-mail
 *   RIG_JUDGE_TESTNET_STEP0=1 RIG_JUDGE_MOST_DISTRIBUTION_XLM=10000 node tests/rig/judge-testnet/step0.mjs
 *                                                            a look that only reads: GO or STOP
 *   RIG_JUDGE_TESTNET=1 RIG_CAPTURE_DIR=<a new folder outside the repository> npm run test:usdc:judge:testnet
 *                                                            within five minutes of a GO
 *
 * Eight transactions and two faucet requests, listed in scripts/rehearsal/lib/judge-plan.mjs, and none twice (one more
 * faucet request for the same account when the first answer failed). The first request of a browser that is not as listed is
 * refused, and none after it passes; the same when Horizon or the RPC says that it is asked too much, or answers with a
 * redirect. The journey then ends before its next press that makes somebody pay, and the runner stops the copy, so that
 * NovaGift's server pays nothing more either (run.mjs). NovaGift's own two payments no browser sends: they are held to the
 * list by not being asked for, and compared with the ledger afterwards. A gift that arrives as XLM instead of USDC ends the
 * journey too, and so does every stop, at once. What the browsers send is on the disk before it leaves (.rig/judge-testnet-sent.jsonl).
 *
 * Only the runner starts it: Playwright by itself would leave the copy running, and its worker paying, after a failure.
 */
test('a judge pays an event from USDC, a guest receives a gift as USDC, and the rest comes back, on Stellar Testnet', async ({ browser, ownSnapshots }) => {
  ownSnapshots.add(test.info().outputDir);
  const refused = notAllowed();
  if (refused) throw new Error(`The journey was not started: ${refused}`);
  if (process.env.RIG_JUDGE_RUNNER !== '1') throw new Error('The journey was not started: npm run test:usdc:judge:testnet starts it, because only that command stops the copy when the journey fails');
  const rig = loadRig();
  const problem = await notReady(rig);
  if (problem) throw new Error(`The journey was not started: ${problem}`);
  const unseen = step0Problem({ distribution: distributionOf(rig) });
  if (unseen) throw new Error(`The journey was not started: ${unseen}`);
  const look = step0Numbers();
  // Compared before the one start is used up: a refusal here has sent nothing and costs nothing.
  const against = (await owedProblem()) ?? movedProblem(look, await horizonJson(rig, `/accounts/${look.distribution.account}`));
  if (against) throw new Error(`The journey was not started: ${against}`);
  markStarted();
  await judgeJourney(browser, rig, onTestnet, look);
});
