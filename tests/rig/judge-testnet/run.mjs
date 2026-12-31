#!/usr/bin/env node
// The judge's journey on Stellar Testnet, once (npm run test:usdc:judge:testnet; how, and what it spends: judge-journey.spec.ts).
// What it refuses is in ready.mjs and step0.mjs, and the spec asks the same again: here it is said before a browser is opened.
// The copy was started by hand. When the journey passes, it is left as it is. When the journey had begun and did not pass, or
// is told to stop, the copy is stopped, so that its worker pays nothing more (halt.mjs). Nothing is ever wiped: that copy's
// database is what says to whom the money of the event belongs.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { ROOT, portOffset } from '../../../scripts/rig/lib/config.mjs';
import { runJourney } from '../../../scripts/rig/lib/journeys.mjs';
import { PAGE, dropUnfinished } from '../support/capture-folder.mjs';
import { dropPageSnapshots } from '../support/page-snapshots.mjs';
import { SENT } from '../support/sent-lines.mjs';
import { endJourney, endRun, halt } from './halt.mjs';
import { STARTED, notAllowed } from './ready.mjs';
import { ownDistribution, step0Problem } from './step0.mjs';

const NAME = 'judge-testnet';
/** What the read-only look before the run says against it: no look, a STOP, one of more than five minutes ago, another account. */
const unseen = () => {
  try {
    return step0Problem({ distribution: ownDistribution() });
  } catch (error) {
    // The words of a failed JSON.parse quote the file, and the file of the wallets holds their keys.
    return error instanceof SyntaxError ? 'a file of the copy in .rig cannot be read' : error.message;
  }
};
const refused = notAllowed() ?? unseen();
if (refused) {
  console.error(`[judge] not started: ${refused}. Nothing was sent.`);
  process.exit(2);
}

const folder = resolve(process.env.RIG_CAPTURE_DIR);
/** The spec removes what Playwright wrote about its page by itself; here once more, should its process have been killed. */
const dropSnapshots = () => dropPageSnapshots(resolve(ROOT, `test-results/rig/${NAME}`));
/** Films that nobody has looked through to their end: a journey that is stopped never closes its browsers. In this run's folder alone. */
const dropFilms = () => dropUnfinished(folder);
/** The browsers' own process. */
let journey = null;
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(signal, () => {
    // A second Ctrl+C does not cut the halt short.
    process.on(signal, () => {});
    if (stopping) return;
    stopping = true;
    void endRun({ why: `the runner was told to stop: ${signal}`, begun: () => existsSync(STARTED), end: () => endJourney(journey) }).finally(() => {
      dropSnapshots();
      dropFilms();
      process.exit(130);
    });
  });
}

const build = process.env.USDC_BUILD ?? (spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim() || 'unknown');
const code = await runJourney(
  { name: NAME, spec: 'tests/rig/judge-testnet/judge-journey.spec.ts' },
  { RIG_MODE: 'testnet', RIG_PORT_OFFSET: String(portOffset()), RIG_CAPTURE_DIR: folder, USDC_BUILD: build, RIG_JUDGE_RUNNER: '1' },
  { onStart: (child) => { journey = child; } },
);
if (stopping) await new Promise(() => {}); // the signal's own work is under way, and it ends this process
// Before the spec writes its note nothing was asked of anybody, and the copy may stay.
if (code !== 0 && existsSync(STARTED)) await halt('the journey did not pass');
dropSnapshots();
dropFilms();
console.log(`[judge] ${code === 0 ? 'passed' : 'did NOT pass'}. Pictures, video and outcome.json: ${join(folder, PAGE)}`);
if (existsSync(SENT)) console.log(`[judge] what the browsers sent, line by line: ${relative(ROOT, SENT)}`);
process.exit(code);
