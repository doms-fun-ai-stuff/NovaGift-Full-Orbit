// Whether the judge's journey may start on Stellar Testnet: somebody asked for it by name, it was not started from this folder
// before, its evidence has a new folder to go to, and the copy that runs is the one it needs. The spec asks this itself, before
// anything else, so it holds however the spec is started (judge-journey.spec.ts); the runner asks first, to say it before a
// browser is opened (run.mjs). Nothing here reaches the network: it reads the settings of this machine's own copy.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { RIG_DIR, ROOT, TESTNET_HORIZON } from '../../../scripts/rig/lib/config.mjs';
import { readRig } from '../../../scripts/rehearsal/lib/live-checks.mjs';
import { SESSION_PATH } from '../../../scripts/rehearsal/lib/live-session.mjs';
import { captureFolderProblem } from '../support/capture-folder.mjs';
import { SENT } from '../support/sent-lines.mjs';
import { HALTED, unpaid } from './halt.mjs';

/**
 * Written as the journey starts. The journey is one run: nothing that spends is repeated, so a second start is refused. The note
 * lies beside the wallets of this folder's Testnet copy and the live session's record, in .rig, which git ignores: test-results
 * is emptied by any Playwright run whose config names no folder of its own, and a command of the repository removes from .rig
 * only what the commands made there, by its own name.
 */
export const STARTED = join(RIG_DIR, 'judge-testnet-started.json');

/** Before anything else is read: why it may not start from here, or null. */
export function notAllowed({ env = process.env, started = STARTED, session = SESSION_PATH, sent = SENT, halted = HALTED } = {}) {
  if (env.RIG_JUDGE_TESTNET !== '1') return 'it spends on Stellar Testnet, so it starts only with RIG_JUDGE_TESTNET=1, and whether it runs is the product owner\'s decision';
  if (env.RIG_JUDGE_FAUCET_FAILS !== undefined) return 'RIG_JUDGE_FAUCET_FAILS makes a faucet look broken, for a rehearsal on the simulation. Unset it';
  if (existsSync(session)) return 'the rehearsal\'s live session is open in this folder, with wallets and a limit of its own (.rig/live-session.json). Play the journey from another copy';
  if (existsSync(started)) {
    let when = 'before';
    try {
      when = `at ${JSON.parse(readFileSync(started, 'utf8')).startedAt}`;
    } catch {
      // The file alone says it.
    }
    return `it was started from this folder ${when}, and it is one run. If another run was decided, remove ${relative(ROOT, started)} first`;
  }
  if (existsSync(halted)) return `${relative(ROOT, halted)} says that this copy was stopped, and which payments it still owes. Decide about those first, and keep that file elsewhere`;
  if (existsSync(sent)) return `${relative(ROOT, sent)} says what an earlier run sent, and nothing is written over it. If another run was decided, keep that file elsewhere first`;
  if (!env.RIG_CAPTURE_DIR) return 'RIG_CAPTURE_DIR has to name a new folder outside the repository: a run that happens once must leave its record';
  const problem = captureFolderProblem(env.RIG_CAPTURE_DIR, ROOT);
  if (problem) return `RIG_CAPTURE_DIR ${problem}`;
  const elsewhere = ['RIG_WEB_URL', 'RIG_MAIL_URL', 'RIG_HORIZON_URL'].find((name) => env[name]);
  if (elsewhere) return `${elsewhere} is set, and the journey is played on this folder's own copy only`;
  return null;
}

/** Why it cannot be played on the copy that runs, or null. */
export async function notReady(rig, read = fetch) {
  if (rig.mode !== 'testnet' || rig.horizon !== TESTNET_HORIZON) return 'the copy named here is not a Testnet copy (RIG_MODE=testnet, npm run demo:testnet)';
  if (!['127.0.0.1', 'localhost'].includes(new URL(rig.web).hostname)) return 'the copy is open to other machines (RIG_PUBLIC_ORIGIN). Start it without';
  const { settings, inbox } = await readRig({ web: rig.web, mail: rig.mailSink }, read);
  if (!settings) return 'no copy answers. Start it with npm run demo:testnet, and with the same RIG_PORT_OFFSET if you set one';
  if (String(settings.network).toLowerCase() !== 'testnet') return 'the copy that answers is not on Stellar Testnet';
  if (settings.studioUsdcFunding !== true) return 'the copy does not offer paying an event from USDC (npm run demo:testnet has to switch it on)';
  if (settings.usdcPayouts !== true) return 'the copy does not offer guests USDC';
  if (inbox?.role !== 'mail-sink') return 'the local inbox does not answer';
  if (inbox.relay?.enabled !== false) return 'the local inbox forwards mail to a real one. Start the copy without --real-mail';
  return null;
}

/** Why the copy's own payments stand in the way, or null: what an earlier event left unpaid would be paid on top of this journey. */
export async function owedProblem(read = unpaid) {
  let owed = null;
  try {
    owed = await read();
  } catch {
    return 'the database of the copy did not say whether it still holds payments';
  }
  return owed.length === 0 ? null : `the database of the copy still holds ${owed.length} payment(s) of an earlier event, which would be paid on top of this journey`;
}

/** Notes the start, once: of two that start at the same moment, one is refused here. */
export function markStarted(started = STARTED) {
  mkdirSync(dirname(started), { recursive: true, mode: 0o700 });
  writeFileSync(started, `${JSON.stringify({ startedAt: new Date().toISOString() })}\n`, { flag: 'wx', mode: 0o600 });
}
