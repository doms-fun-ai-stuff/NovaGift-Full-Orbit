// The live command (run.mjs --mode testnet) without its network: which steps it has and in which order, what each one
// pays in, the 40 XLM one command may pay in, and the rule that nothing more is sent once a step has failed.
//
// lib/policy.mjs limits what the transaction runner signs. The test hosts pay from their own wallets in the browser,
// which that limit never sees: PAYS_IN counts those payments too, from the code of the specs. A spec that starts to
// pay more or less has to change its line here, and run.mjs stops after a step that paid more than its line.
import { formatXlm, xlm } from '../../rig/lib/horizon.mjs';
import { boundGiftsRequested, verifiedNamesRequested } from '../../rig/lib/config.mjs';
import { adaptJourneyEvidence, isJourneyEvidence } from './journey-evidence.mjs';
import { MAX_RUN_TOTAL_STROOPS } from './policy.mjs';
import { COMMITTED_STATUSES } from './run-evidence.mjs';

/** Every step, in the order they run. */
export const LIVE_STEPS = Object.freeze(['snapshot', 'roundtrip', 'personas', 'opentrack', 'newfeatures', 'journeys', 'audit', 'archive']);

/**
 * What the wallets of a run pay in, in whole XLM: every payment to the distribution account (what a host takes back
 * later is not subtracted), and both payments of the round trip. One line for each evidence that shows it; the parts of
 * a step run in this order. "file" is the name in docs/evidence/archive/<date>/runs/.
 */
export const PAYS_IN = Object.freeze({
  roundtrip: Object.freeze([{ part: 'round-trip', file: 'round-trip-testnet.json', xlm: 2, what: '1 there, 1 back' }]),
  personas: Object.freeze([
    { part: 'persona-journey', file: 'persona-testnet.json', xlm: 9, what: 'Volunteer Night 6, the role swap 1, two front-door gifts 2' },
    { part: 'design-status', file: 'persona-testnet.json', xlm: 1, what: 'Design Night 1' },
  ]),
  opentrack: Object.freeze([{ part: 'open-and-track', file: 'open-and-track-testnet.json', xlm: 6, what: 'two emailed gifts of 3, one of them taken back' }]),
  newfeatures: Object.freeze([{ part: 'live-new-features', file: 'new-features-testnet.json', xlm: 3, what: 'a gift to a wallet 1, an event 1, an emailed gift 1' }]),
  journeys: Object.freeze([
    { part: 'volunteer-night', file: 'rig-testnet.json', xlm: 10, what: 'Volunteer Night 6 (2 and 4), Other Night 4' },
    { part: 'standard-gifts', file: 'rig-testnet-standard.json', xlm: 9, what: 'three emailed gifts of 3, one of them taken back' },
    { part: 'front-door-gift', file: 'rig-testnet-front-door.json', xlm: 8, what: 'a gift of 5 and a gift of 3' },
  ]),
});

/** What one command may pay in. */
export const MAX_COMMAND_STROOPS = MAX_RUN_TOTAL_STROOPS;

export const sends = (step) => Boolean(PAYS_IN[step]);
const total = (parts) => parts.reduce((sum, part) => sum + xlm(part.xlm), 0n);
export const stepPaysIn = (step) => total(PAYS_IN[step] ?? []);
export const plannedStroops = (steps) => steps.reduce((sum, step) => sum + stepPaysIn(step), 0n);

/** The steps --only names (all of them without it), in the order they run, each once. */
export function chosenSteps(only) {
  const wanted = only ? only.split(',').map((name) => name.trim()) : [...LIVE_STEPS];
  const unknown = wanted.filter((name) => !LIVE_STEPS.includes(name));
  if (unknown.length) throw new Error(`Unknown step: ${unknown.join(', ')}. Steps: ${LIVE_STEPS.join(', ')}`);
  return LIVE_STEPS.filter((name) => wanted.includes(name));
}

/** What the chosen steps pay in, a line for each and the sum: printed before anything is sent. */
export function planLines(steps) {
  const paying = steps.filter(sends);
  return [
    ...paying.map((step) => `  ${step.padEnd(12)} ${formatXlm(stepPaysIn(step)).padStart(7)}  (${PAYS_IN[step].map(({ what }) => what).join('; ')})`),
    `This command pays in ${formatXlm(plannedStroops(steps))} of test money at most; the limit for one command is ${formatXlm(MAX_COMMAND_STROOPS)}.`,
  ];
}

/** Why the chosen steps may not run in one command, or null. Exactly the limit is allowed. */
export function limitProblem(steps) {
  if (plannedStroops(steps) <= MAX_COMMAND_STROOPS) return null;
  return `Refused: ${formatXlm(plannedStroops(steps))} is more than the ${formatXlm(MAX_COMMAND_STROOPS)} one live command may pay in. Nothing was sent. Split the steps with --only and keep the same --date, for example --only snapshot,roundtrip,personas,opentrack,newfeatures and then --only journeys,audit,archive`;
}

// ---------------------------------------------------------------- the two switches

/** Why this shell may not start the live command, or null: usernames stay off on every copy that touches the public network. */
export function usernamesProblem(env) {
  let asked;
  try {
    asked = verifiedNamesRequested(env);
  } catch (error) {
    return `Refused: ${error.message}. Usernames stay off on Testnet. Nothing was sent`;
  }
  return asked ? 'Refused: RIG_VERIFIED_NAMES=1 is set in this shell, and usernames stay off on every copy that touches the public network. Run unset RIG_VERIFIED_NAMES and start again. Nothing was sent' : null;
}

/** Both switches off, whatever the shell asked for. The empty value is "off" for the rig and for every command started from here. */
export function switchesOff(env) {
  env.RIG_BOUND_GIFTS = '';
  env.RIG_VERIFIED_NAMES = '';
}

/** Gifts to a wallet on, for what `work` starts and nothing after it, also when it fails. Usernames stay off. */
export async function withWalletGifts(env, work) {
  switchesOff(env);
  env.RIG_BOUND_GIFTS = '1';
  try {
    if (!boundGiftsRequested(env) || verifiedNamesRequested(env)) throw new Error('the switches for the new features could not be set');
    return await work();
  } finally {
    switchesOff(env);
  }
}

// ---------------------------------------------------------------- what was really paid in

/** What an evidence file (a run's own, or a judged journey's) shows as paid in, in stroops. No file: nothing. */
export function paidInStroops(record, name) {
  if (!record) return 0n;
  const { transactions } = isJourneyEvidence(record) ? adaptJourneyEvidence(record, name) : record;
  if (!Array.isArray(transactions)) throw new Error(`${name} holds no list of transactions`);
  return transactions
    .filter((t) => ['gift-funding', 'transfer', 'return'].includes(t.kind) && COMMITTED_STATUSES.includes(t.status))
    .reduce((sum, t) => sum + BigInt(t.amountStroops), 0n);
}

/**
 * Why the run must stop after a part of a step, or null. `before` and `after` are its evidence file as it was and as it
 * is now (null: no file), so what an earlier run of the same date wrote there is not counted again.
 */
export function paidInProblem({ part, file, xlm: planned }, before, after) {
  if (!after) return `${part} left no evidence in ${file}, so what it paid in is not known`;
  const paid = paidInStroops(after, file) - paidInStroops(before, file);
  if (paid <= xlm(planned)) return null;
  return `${part} paid in ${formatXlm(paid)}, more than the ${formatXlm(xlm(planned))} planned for it (PAYS_IN in scripts/rehearsal/lib/live-steps.mjs)`;
}

// ---------------------------------------------------------------- the order, and where it stops

/**
 * Runs the named work in order. Once `failed()` says that something has failed, whatever sends money is passed to
 * `skip(name)` instead of being started, and never started later: nothing is sent again to repair a run. What only reads
 * (the audit, the archive) still runs.
 */
export async function runUntilFailure(names, run, { failed, skip, sending = () => true }) {
  for (const name of names) {
    if (failed() && sending(name)) skip(name);
    else await run(name);
  }
}
