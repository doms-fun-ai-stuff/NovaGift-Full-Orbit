/**
 * Puts the NovaPass keepsake contract on a local Stellar network or, with an approval, on Testnet (NG-PASS-001).
 * Read CHAIN.md beside this file first. Run it as
 *
 *   node --import tsx scripts/pass-nft/chain/chain.mjs <command> --state <folder> [options]
 *
 *   no network      keys, plan, status
 *   reads only      preflight, verify <number>, status --reconcile
 *   one transaction each, at most once and only in this order: fund, upload, deploy
 *
 * There is no command that mints. A mint goes through the app's server, so that the real request path is proven.
 *
 * How a transaction is sent, always in this order:
 *   1. the RPC has reported the planned network, and nothing earlier is unresolved;
 *   2. the exact unsigned transaction, its hash and its latest valid time are written to the state file;
 *   3. only then the key file is read, the transaction signed, its hash computed again and compared, and sent once;
 *   4. the answer to the send is never an outcome: the hash is looked up until the ledger says what became of it, or
 *      until a ledger closed after its latest valid time without it.
 * The signed form exists only inside signAndSend. It is never returned, stored or printed.
 *
 * `fund` bounds what the issuer can spend, and lets the ledger hold that bound. Friendbot gives far more than the
 * budget, so it is asked for a bank account that serves this one step. The bank's one transaction creates the issuer
 * account with an exact balance and the recipient's with the minimum. It is sent as above, with two differences: the
 * step is reserved before Friendbot is asked, which is before there can be any bytes; and the key is not read from a
 * file, because the bank's key is in no file. It is made in this process and gone when the process ends.
 *
 * What has to hold before the issuer's two steps, beside their order:
 *   - the RPC reports exactly protocol SETUP_PROTOCOL with its passphrase (every command that asks a ledger);
 *   - both accounts that `fund` created were read back, were exact, and that is recorded;
 *   - for `upload`, both are still exact at the last look before its reservation;
 *   - the fees counted so far and the most this transaction can cost are together within the budget. Anybody can pay
 *     into the issuer account, so its balance alone does not bound what the pilot spends;
 *   - they are also within the ceiling for the whole setup (--most-setup-stroops), when one is recorded. That is a second
 *     and lower bound for the fees of the setup alone: the budget pays for the mints as well.
 */
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Keypair, StrKey, Transaction } from '@stellar/stellar-sdk';
import { LedgerUnavailable } from '../../../server/src/lib/tickets/nft/ledger.ts';
import {
  FUNDING_FEE_STROOPS,
  Failed,
  MAX_TOKEN_NUMBER,
  MINIMUM_STROOPS,
  Reader,
  Refused,
  SETUP_PROTOCOL,
  VALID_SECONDS,
  checkAccess,
  checkDetails,
  checkNetwork,
  compareAccounts,
  constructorArguments,
  contractAddress,
  inspect,
  inspectRecorded,
  isoTime,
  openClient,
  preflight,
  quoted,
  readProgram,
  readRecord,
  shownAddress,
  spendable,
  startingBalances,
  verify,
  xlm,
} from './keyless.mjs';
import { KEYS_FOLDER, askGit, placeProblem } from '../testnet-settings.mjs';

const REPOSITORY = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));
/** 100 XLM: the highest ceiling the server accepts for its own mints. It can be lowered, never raised (CHAIN.md). */
export const MAX_FEE_STROOPS = 1_000_000_000;
/**
 * 10 XLM: the most that `fund` accepts as the issuer's budget. This is only the outer bound of the option. The owner's
 * own ceiling is the number given as --budget-stroops, and it can only be smaller than this one.
 */
export const MAX_BUDGET_STROOPS = 100_000_000;
/** What this tool submits, in the one order there is. Each step is reserved once, after the one before it succeeded. */
const STEPS = ['fund', 'upload', 'deploy'];
/** Submissions one state directory may ever make: one for each step. `keys` can lower it, nothing raises it. */
export const MAX_TRANSACTIONS = 3;
const TESTNET_FRIENDBOT = 'https://friendbot.stellar.org';
/**
 * How long the tool waits, and how often it looks. `wait` is the pause between two looks for the bank account, here so
 * that a test can replace it. Exported and frozen, so that a rehearsal can give `main` a copy with a shorter patience.
 */
export const TIMING = Object.freeze({ pollMs: 2_000, patienceMs: 240_000, readMs: 30_000, wait: sleep });
/** How often `fund` looks for the bank account after Friendbot was asked, and how long it waits between two looks. */
const BANK_LOOKS = 12;
const BANK_PAUSE_MS = 5_000;
const ISSUER_KEY_FILE = 'issuer.key';
const RECIPIENT_KEY_FILE = 'recipient.key';
/**
 * The one folder inside the repository that may hold a state directory, and only one of the name `chain`. The setup of a
 * judge's own (../judge-setup.mjs) keeps its throwaway keys there, beside the app's other ones (CHAIN.md, the rules).
 */
export { KEYS_FOLDER };
const PLACE_INSIDE = [...KEYS_FOLDER.split('/'), 'chain'];

/** A transaction was reserved, perhaps sent, and nobody knows yet what became of it. */
class OutcomeUnknown extends Error {
  name = 'OutcomeUnknown';
}

// ---------------------------------------------------------------- the private state directory

/** The real path, also of something that does not exist yet, so that no link leads back into the repository. */
function realPathOf(path) {
  try {
    return realpathSync(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPathOf(parent), basename(path));
  }
}

/** Whether something has this name, a link that leads nowhere too. */
const isThere = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/**
 * The state directory, by its real path. Outside the repository it may be anywhere. Inside there is one place for it
 * (PLACE_INSIDE) and no other. Every command comes through here, so whatever is made or used in that place, the folders
 * on the way have been looked at first and git has said, this time too, that no commit can take a key along
 * (placeProblem in ../testnet-settings.mjs).
 */
function stateDirectory(path, repository, git) {
  const asked = resolve(path);
  const dir = realPathOf(asked);
  const place = join(repository, ...PLACE_INSIDE);
  // By its real path, or by its name: with a link in it the name leads elsewhere, and that is refused and not followed.
  const root = resolve(asked, ...PLACE_INSIDE.map(() => '..'));
  if (dir === place || (asked === join(root, ...PLACE_INSIDE) && realPathOf(root) === repository)) {
    const problem = placeProblem(repository, git);
    if (problem) throw new Refused(problem.code, problem.sentence);
    return place;
  }
  const inside = relative(repository, dir);
  if (inside === '' || (inside !== '..' && !inside.startsWith('..' + sep) && !isAbsolute(inside))) {
    throw new Refused('state_inside_repository', 'The state directory holds keys. It has to be outside the repository.');
  }
  return dir;
}

/** Makes the folders on the way to the place inside the repository, closed to others. stateDirectory has asked everything by then. */
function makePlaceInside(repository) {
  for (const folder of [PLACE_INSIDE[0], KEYS_FOLDER]) {
    if (isThere(join(repository, folder))) continue;
    try {
      mkdirSync(join(repository, folder), { mode: 0o700 });
    } catch (error) {
      throw new Refused('state_folder', `${folder} cannot be created in this repository (${error?.code}).`);
    }
  }
}

function checkPrivate(path, isRightKind) {
  let found;
  try {
    found = lstatSync(path);
  } catch {
    throw new Refused('state_missing', `${path} is not there. \`keys\` creates a state directory.`);
  }
  if (!isRightKind(found)) throw new Refused('state_not_private', `${path} is not a plain file or folder.`);
  if ((found.mode & 0o077) !== 0) throw new Refused('state_not_private', `${path} can be opened by other users. Nothing was read from it.`);
}

function readPrivate(file) {
  checkPrivate(file, (found) => found.isFile());
  return readFileSync(file, 'utf8');
}

/** Creates a file with mode 600 and has it on the disk before returning. Never overwrites. */
function writePrivate(file, text) {
  const opened = openSync(file, 'wx', 0o600);
  try {
    writeFileSync(opened, text);
    fsyncSync(opened);
  } finally {
    closeSync(opened);
  }
}

/** Atomic: a crash leaves the old file or the new one, never half of one. */
function saveState(dir, state) {
  const next = join(dir, 'state.json.next');
  rmSync(next, { force: true });
  writePrivate(next, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(next, join(dir, 'state.json'));
  const folder = openSync(dir, 'r');
  try {
    fsyncSync(folder);
  } finally {
    closeSync(folder);
  }
}

/** Every setting `keys` writes. Each is plain text. */
const SETTINGS = ['network', 'passphrase', 'issuer', 'baseUri', 'name', 'symbol', 'wasmSha256', 'salt'];

/**
 * The recorded state. Its settings pass the same guards again, because a file can be edited. That each one is plain
 * text comes first, before any is used: a list with one word in it passes a pattern or a look-up as if it were that
 * word. Every command loads the state before it contacts anything, so a file refused here is refused for all of them.
 */
function loadState(dir) {
  checkPrivate(dir, (found) => found.isDirectory());
  const text = readPrivate(join(dir, 'state.json'));
  let state;
  try {
    state = JSON.parse(text);
  } catch {
    throw new Refused('state_unreadable', 'state.json is not readable. Do not repair it by hand while a transaction may be open.');
  }
  const { version, settings, recipient, maxTransactions, actions } = state ?? {};
  const complete =
    version === 1 &&
    typeof settings === 'object' &&
    settings !== null &&
    SETTINGS.every((name) => Object.hasOwn(settings, name) && typeof settings[name] === 'string') &&
    typeof recipient === 'string' &&
    StrKey.isValidEd25519PublicKey(settings.issuer) &&
    StrKey.isValidEd25519PublicKey(recipient) &&
    /^[0-9a-f]{64}$/.test(settings.salt) &&
    /^[0-9a-f]{64}$/.test(settings.wasmSha256) &&
    Number.isInteger(maxTransactions) &&
    maxTransactions >= 1 &&
    maxTransactions <= MAX_TRANSACTIONS &&
    // Missing in a setup that was made without a ceiling for all of its fees together.
    (state.mostSetupStroops === undefined || (isWhole(state.mostSetupStroops) && state.mostSetupStroops <= MAX_BUDGET_STROOPS)) &&
    Array.isArray(actions);
  if (!complete) throw new Refused('state_unreadable', 'state.json does not have the form this tool writes.');
  checkNetwork(settings.network, settings.passphrase);
  checkDetails(settings);
  // A step is reserved only after every earlier one succeeded, and a success never changes. So only the last action can
  // be open, failed or expired. And nothing follows `fund` before its two accounts were read back and were as planned.
  const letsFollow = (action) => action.status === 'succeeded' && (action.step !== 'fund' || action.accounts?.same === true);
  const isBelieved = (action, index) =>
    isRecorded(action, index, planOf(state)) && (index === actions.length - 1 || letsFollow(action));
  if (!actions.every(isBelieved)) {
    throw new Refused(
      'state_unreadable',
      'A recorded action in state.json is not in the form or the order this tool writes, or its own bytes say ' +
        'something else, so the whole file is refused. Find out read-only what was submitted from this issuer before ' +
        'anything else is sent from it (CHAIN.md, special cases).'
    );
  }
  if (!isReadBack(state)) {
    throw new Refused(
      'state_unreadable',
      'The read-back entry in state.json is not in the form this tool writes, so the whole file is refused. Nothing ' +
        'shows that the contract was read back and agreed (CHAIN.md, special cases).'
    );
  }
  return state;
}

/** One run at a time may write to a state directory. */
async function holding(dir, run) {
  checkPrivate(dir, (found) => found.isDirectory());
  const lock = join(dir, 'lock');
  try {
    writePrivate(lock, `${process.pid}\n`);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    // No path here: the one that this process sees is right only inside the sandbox, and the person is outside it.
    throw new Refused(
      'locked',
      'The file `lock` is in the state directory: another run uses the directory now, or an earlier one was ended from ' +
        'outside and left the file behind. It is removed by hand, and only after a person has seen that no process of ' +
        'the setup runs. Then run `status --reconcile`.'
    );
  }
  try {
    return await run();
  } finally {
    rmSync(lock, { force: true });
  }
}

// ---------------------------------------------------------------- what is recorded

/** All that a recorded transaction is compared with: the settings and the recipient, whose account `fund` creates too. */
const planOf = ({ settings, recipient }) => ({ ...settings, recipient });

/** The established outcomes. Any other word in the record counts as unknown; loadState lets only `reserved` through. */
const OUTCOMES = new Set(['succeeded', 'failed', 'expired']);

const isOneOf = (words) => (value) => typeof value === 'string' && words.some((word) => word === value);
const isText = (pattern) => (value) => typeof value === 'string' && pattern.test(value);
const isWhole = (value) => Number.isSafeInteger(value) && value >= 1;
const isHash = isText(/^[0-9a-f]{64}$/);
const isTime = isText(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
const isYesOrNo = (value) => value === true || value === false;
/** A balance as the ledger holds it, written in one way only: no sign, no leading zero. */
const isBalance = isText(/^(?:0|[1-9]\d{0,18})$/);

/** Does it have exactly these fields, no other, and does each value pass its own check? */
const hasForm = (value, form) =>
  typeof value === 'object' &&
  value !== null &&
  Object.keys(value).length === Object.keys(form).length &&
  Object.entries(form).every(([name, isRight]) => Object.hasOwn(value, name) && isRight(value[name]));

/** What readBackAccounts writes. Its `same` has to follow from the numbers beside it, so no word alone lets a step follow. */
const isAccountsRecord = (value, budgetStroops) =>
  hasForm(value, {
    at: isTime,
    same: isYesOrNo,
    issuerStroops: isBalance,
    issuerControl: isOneOf(['single_key', 'other']),
    recipientStroops: isBalance,
  }) && value.same === compareAccounts(value, budgetStroops).every((row) => row.same);

/**
 * Is this exactly what `reserve`, `fund` and `settle` write: every field, no other field, each of its own plain type?
 * An action decides whether its transaction is still open, and so whether anything may be submitted. So what is
 * recorded about a transaction is believed only when the transaction's own bytes say the same.
 *
 * Its step has to be the one that its place in the list demands. So the list is always a beginning of STEPS: no step is
 * in it twice, none is left out before another, and there are never more actions than steps.
 *
 * `fund` names the bank and the budget as well, and it is reserved before its transaction can exist: the bank's account
 * comes first. Until its bytes are recorded nothing was signed, so without them it can only be open or have failed,
 * and never have succeeded or expired. Once it has bytes they are compared like those of the other steps.
 *
 * Two fields can be missing. `feeChargedStroops`, of an action that is in a ledger: then the ledger's answer had no
 * readable fee. `accounts`, of a `fund` that succeeded: then its two accounts were not read back yet. Neither can be
 * there in any other case.
 */
function isRecorded(action, index, plan) {
  if (typeof action !== 'object' || action === null) return false;
  const { step, status, preparedAt } = action;
  const form = {
    n: (value) => value === index + 1,
    step: (value) => value === STEPS[index],
    status: isOneOf(['reserved', ...OUTCOMES]),
    at: isTime,
    approval: plan.network === 'local' ? (value) => value === null : isText(/\S/),
  };
  if (step === 'fund') {
    form.budgetStroops = (value) => isWhole(value) && value <= MAX_BUDGET_STROOPS;
    form.bank = (value) =>
      typeof value === 'string' && StrKey.isValidEd25519PublicKey(value) && value !== plan.issuer && value !== plan.recipient;
    if (Object.hasOwn(action, 'friendbotHash')) form.friendbotHash = isHash;
    if (!Object.hasOwn(action, 'unsignedXdr')) {
      form.status = isOneOf(['reserved', 'failed']);
      return hasForm(action, form);
    }
  }
  form.hash = isHash;
  form.feeStroops = (value) => isWhole(value) && value <= MAX_FEE_STROOPS;
  form.preparedAt = isWhole;
  form.maxTime = (value) => isWhole(value) && value > preparedAt;
  form.unsignedXdr = isText(/^[A-Za-z0-9+/]+={0,2}$/);
  if (status === 'succeeded' || status === 'failed') {
    form.ledger = isWhole;
    form.closedAt = isTime;
    if (Object.hasOwn(action, 'feeChargedStroops')) {
      form.feeChargedStroops = (value) => Number.isSafeInteger(value) && value >= 0 && value <= action.feeStroops;
    }
  }
  // Last in the form, so the budget that it is compared with has passed its own check by then.
  if (step === 'fund' && status === 'succeeded' && Object.hasOwn(action, 'accounts')) {
    form.accounts = (value) => isAccountsRecord(value, action.budgetStroops);
  }
  if (!hasForm(action, form)) return false;
  try {
    const facts = inspectRecorded(action, plan);
    return ['hash', 'feeStroops', 'preparedAt', 'maxTime'].every((name) => facts[name] === action[name]);
  } catch {
    return false; // not to be decoded, or another transaction than this step's
  }
}

/** `null`, or what readBack writes once there is a contract. A damaged one could pass for a read-back that agreed. */
const isReadBack = (state) =>
  state.readBack === null ||
  (done(state, 'deploy') && hasForm(state.readBack, { at: isTime, same: isYesOrNo }));

const recordedStep = (state, step) => state.actions.find((action) => action.step === step);
const done = (state, step) => recordedStep(state, step)?.status === 'succeeded';
const unresolved = (state) => state.actions.filter((action) => !OUTCOMES.has(action.status));
const nameOf = (action) => `transaction ${action.n} (${action.step}${action.hash ? `, hash ${action.hash}` : ''})`;

/**
 * What one recorded action counts for in the fees, and what that number is: the fee that the ledger charged, 0 when it
 * is established that nothing landed, and otherwise the most it can cost. A `fund` without bytes that ended has sent
 * nothing. One that is still open has no fee recorded yet, and the bank's transaction never offers another one.
 */
function feeOf({ status, unsignedXdr, feeStroops, feeChargedStroops }) {
  if (status === 'expired' || (status === 'failed' && !unsignedXdr)) return { stroops: 0, is: 'it never landed' };
  if (feeChargedStroops !== undefined) return { stroops: feeChargedStroops, is: 'charged' };
  return { stroops: feeStroops ?? FUNDING_FEE_STROOPS, is: 'its maximum' };
}

/**
 * The fees counted so far, the ceiling they have to stay within, the steps that are in the sum, and the one line that
 * says it. The ceiling is the budget that `fund` recorded, or null before there is one. The bank's own fee counts too,
 * although the bank pays it. Only the record is read here, never a balance: anybody can pay into an account.
 */
function feesOf(state) {
  const each = state.actions.map((action) => ({ step: action.step, ...feeOf(action) }));
  const counted = each.reduce((sum, { stroops }) => sum + stroops, 0);
  const ceiling = recordedStep(state, 'fund')?.budgetStroops ?? null;
  const left = Math.max(0, ceiling - counted);
  const bound =
    ceiling === null
      ? 'The ceiling is the budget, which `fund` will record'
      : `The ceiling is the budget of ${ceiling} (${xlm(ceiling)}); ${left} (${xlm(left)}) are left`;
  const list = each.map(({ step, stroops, is }) => `${step} ${stroops} (${is})`).join(', ') || 'none yet';
  return {
    counted,
    ceiling,
    used: each.map(({ step }) => step),
    line: `Fees counted so far: ${counted} stroops (${xlm(counted)}). ${bound}. By step: ${list}.`,
  };
}

/**
 * What is left for the fee of the next step under one ceiling for all of the setup's fees together, the bank's own
 * included. Each earlier step counts as it does against the budget (feeOf): its charge where that is recorded, otherwise
 * its maximum. Before `fund` its one fee is set aside. Without a ceiling there is no bound here.
 */
function leftOfSetup(state, ceiling = state.mostSetupStroops) {
  if (ceiling === undefined) return Infinity;
  const toCome = recordedStep(state, 'fund') ? 0 : FUNDING_FEE_STROOPS;
  return Math.max(0, ceiling - feesOf(state).counted - toCome);
}

/** A fee has to fit under that ceiling, or it is refused: nothing is reserved, signed or sent, and the step is not used up. */
function checkFitsSetup(state, feeStroops) {
  const { mostSetupStroops: ceiling } = state;
  if (ceiling === undefined) return;
  const { counted } = feesOf(state);
  if (counted + feeStroops <= ceiling) return;
  throw new Refused(
    'setup_ceiling',
    `The fees counted so far are ${counted} stroops, and this one could reach ${feeStroops}. Together that is above the ceiling of ` +
      `${ceiling} (${xlm(ceiling)}) that is recorded for all the fees of this setup. Nothing raises it.`
  );
}

/** Two accounts that were not read back, or were not as planned, let nothing follow. Only the first can still change. */
function checkFundingReadBack({ accounts }) {
  if (!accounts) {
    throw new Refused(
      'funding_not_read_back',
      'The two accounts that `fund` created were not read back, so nothing shows that they hold exactly what was ' +
        'planned. Run `status --reconcile`: it only reads, and records what it finds.'
    );
  }
  if (!accounts.same) {
    throw new Refused(
      'funding_differs',
      'When the two accounts that `fund` created were read back, they were not as planned. That stays recorded, and ' +
        'nothing more is sent from this state directory. Report it. What follows is a decision by the owner, not a command.'
    );
  }
}

/** The same in the words of `preflight`'s list of problems, with every other way in which a recorded `fund` stops the rest. */
function fundingProblems(state) {
  const funding = recordedStep(state, 'fund');
  if (!funding) return [];
  if (!OUTCOMES.has(funding.status)) return ['the outcome of `fund` is unknown'];
  if (funding.status !== 'succeeded') return [`\`fund\` is recorded as ${funding.status}`];
  if (!funding.accounts) return ['the two accounts that `fund` created were not read back: run `status --reconcile`'];
  return funding.accounts.same ? [] : ['the two accounts that `fund` created were not as planned when they were read back'];
}

/**
 * What the record alone can refuse. Asked before any request leaves. A step is used up by its reservation, however it
 * ended, and follows only a success of every step before it, for `fund` with its two accounts read back and exact. What
 * the ledger itself would allow makes no difference.
 */
function checkMaySubmit(state, step) {
  const [open] = unresolved(state);
  if (open) {
    throw new Refused(
      'unresolved_outcome',
      `The outcome of ${nameOf(open)} is unknown. Reconcile before anything else: \`status --reconcile\`.`
    );
  }
  if (done(state, step)) throw new Refused('already_done', `\`${step}\` is recorded as done. It is never done twice.`);
  const recorded = (name) => recordedStep(state, name);
  if (recorded(step)) {
    throw new Refused(
      'step_used',
      `\`${step}\` was reserved once in this state directory and ended as ${recorded(step).status}. A step is reserved ` +
        'once, whatever becomes of it, and it is not sent again without a new decision by the owner.'
    );
  }
  // Every step but `fund` itself: with `fund` done, the step asked about can only be a later one here.
  if (done(state, 'fund')) checkFundingReadBack(recorded('fund'));
  const missing = STEPS.slice(0, STEPS.indexOf(step)).find((earlier) => !done(state, earlier));
  if (missing) {
    const found = recorded(missing) ? `ended here as ${recorded(missing).status}` : 'is not recorded in this state directory';
    throw new Refused(
      'out_of_order',
      `\`${step}\` is not the next step: \`${missing}\` comes before it and ${found}. Only its recorded success ` +
        'lets the next step follow, whatever the ledger holds.'
    );
  }
  if (state.actions.length >= state.maxTransactions) {
    throw new Refused('transaction_limit', `This state directory has used all of its ${state.maxTransactions} submissions.`);
  }
}

/**
 * What can be submitted next, or why nothing can, in one line. It asks checkMaySubmit about each step in order, so it
 * cannot disagree with it. The record alone is asked here: the ledger can still refuse the step that is named.
 */
function nextByTheRecord(state) {
  const start = `By this state directory's record`;
  for (const step of STEPS) {
    try {
      checkMaySubmit(state, step);
      return `${start} the next submission is \`${step}\`.`;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      // These two end with `status --reconcile`, when it finds that all is well. Nothing else does.
      if (['unresolved_outcome', 'funding_not_read_back'].includes(error.code)) {
        return `${start} nothing can be submitted from it now: ${error.message}`;
      }
      if (error.code !== 'already_done') return `${start} nothing more can be submitted from it: ${error.message}`;
    }
  }
  return `${start} all ${STEPS.length} steps of this tool are done. There is nothing left for it to submit.`;
}

/** Written before a signature exists or Friendbot is asked. Every reservation uses its step up, whatever becomes of it. */
function reserve(dir, state, facts) {
  const action = { n: state.actions.length + 1, status: 'reserved', at: new Date().toISOString(), ...facts };
  state.actions.push(action);
  saveState(dir, state);
  return action;
}

function checkRecorded(settings, record) {
  if (settings.wasmSha256 !== record.sha256) {
    throw new Refused('build_record_changed', 'build-record.json names another program than the one this state directory was made for.');
  }
}

// ---------------------------------------------------------------- options

/** The options of each command; `?` marks one that may be left out. Any other option is refused. */
const OPTIONS = {
  keys: ['state', 'network', 'passphrase', 'base-uri', 'name', 'symbol', 'max-transactions?', 'most-setup-stroops?'],
  plan: ['state', 'wasm', 'max-fee-stroops?', 'most-setup-stroops?'],
  preflight: ['state', 'wasm', 'rpc-url', 'max-fee-stroops?', 'most-setup-stroops?'],
  fund: ['state', 'rpc-url', 'budget-stroops', 'friendbot-url?', 'most-setup-stroops?'],
  upload: ['state', 'wasm', 'rpc-url', 'max-fee-stroops?', 'again-if-there?', 'most-setup-stroops?'],
  deploy: ['state', 'rpc-url', 'max-fee-stroops?', 'most-setup-stroops?'],
  verify: ['state', 'rpc-url', 'tx?'],
  status: ['state', 'reconcile?', 'rpc-url?'],
};

/** The options that are a word alone and take no value. */
const WORDS_ALONE = ['reconcile', 'again-if-there'];

/** No message here repeats a word of the command line: with an option forgotten it could be the RPC address. */
function readArguments([command = '', ...rest]) {
  if (![command, ...rest].every((word) => typeof word === 'string')) {
    throw new Refused('usage', 'Every word of the command line has to be plain text.');
  }
  if (!Object.hasOwn(OPTIONS, command)) {
    throw new Refused('usage', `The commands are ${Object.keys(OPTIONS).join(', ')}. There is no command that mints.`);
  }
  const known = OPTIONS[command].map((name) => ({ name: name.replace('?', ''), optional: name.endsWith('?') }));
  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      allowPositionals: command === 'verify',
      options: Object.fromEntries(known.map(({ name }) => [name, { type: WORDS_ALONE.includes(name) ? 'boolean' : 'string' }])),
    });
  } catch {
    const taken = known.map(({ name, optional }) => `--${name}${optional ? ' (optional)' : ''}`).join(', ');
    throw new Refused('usage', `An option is unknown, or a value is missing or has no option. \`${command}\` takes ${taken}.`);
  }
  for (const { name, optional } of known) {
    if (!optional && !parsed.values[name]) throw new Refused('usage', `\`${command}\` needs --${name}.`);
  }
  if (command === 'verify' && parsed.positionals.length !== 1) throw new Refused('usage', '`verify` needs one token number.');
  return { command, options: parsed.values, positionals: parsed.positionals };
}

function wholeOption(text, fallback, most, what) {
  if (text === undefined) return fallback;
  const value = /^\d{1,10}$/.test(text) ? Number(text) : 0;
  if (value < 1 || value > most) throw new Refused('usage', `${what} is a whole number from 1 to ${most}.`);
  return value;
}

const feeCeiling = (options) => wholeOption(options['max-fee-stroops'], MAX_FEE_STROOPS, MAX_FEE_STROOPS, '--max-fee-stroops');

/**
 * The ceiling for all of the setup's fees together, as this command was given it, or undefined. `keys` writes it into
 * the state file, so it holds for every later command, whether that is given it or not. A later one can only lower it.
 */
const setupCeiling = (options) => wholeOption(options['most-setup-stroops'], undefined, MAX_BUDGET_STROOPS, '--most-setup-stroops');

/** The lower one of what is recorded and what this command was given, or undefined with neither. */
function lowestSetupCeiling({ mostSetupStroops }, options) {
  const lowest = Math.min(mostSetupStroops ?? Infinity, setupCeiling(options) ?? Infinity);
  return lowest === Infinity ? undefined : lowest;
}

/** Under the lock: a lower ceiling is on the disk before anything is asked, so no later run forgets it. */
function holdSetupCeiling(dir, state, options) {
  const lowest = lowestSetupCeiling(state, options);
  if (lowest === state.mostSetupStroops) return;
  state.mostSetupStroops = lowest;
  saveState(dir, state);
}

/**
 * The guards on network and approval, then the RPC's own word on which network it serves and on which protocol. Every
 * command that asks a ledger comes through here, and before anything else is read. The setup was reviewed for one
 * protocol: under another one a transaction can cost or do something that nobody has looked at.
 */
async function connect(state, options, env) {
  const plan = planOf(state);
  const access = checkAccess(plan, options['rpc-url'], env);
  const reader = await Reader.open(plan, access);
  if (reader.networkProtocol !== String(SETUP_PROTOCOL)) {
    throw new Refused(
      'rpc_protocol',
      `The RPC reports protocol ${quoted(reader.networkProtocol)}. This setup is for protocol ${SETUP_PROTOCOL} and no other. ` +
        'Report it. Another protocol needs a new review.'
    );
  }
  return { access, reader };
}

// ---------------------------------------------------------------- signing, sending, finding out

/** The only function that reads the issuer key. It is called only by signAndSend, after the reservation. */
function readIssuerKey(dir, { issuer }) {
  let issuerKey;
  try {
    issuerKey = Keypair.fromSecret(readPrivate(join(dir, ISSUER_KEY_FILE)).trim());
  } catch (error) {
    throw error instanceof Refused ? error : new Refused('issuer_key', 'The issuer key file does not hold a key.');
  }
  if (issuerKey.publicKey() !== issuer) throw new Refused('issuer_key', 'The issuer key file holds another key.');
  return issuerKey;
}

/**
 * The only function that signs. `signer` gives the key of the source account and is called only here: the issuer's
 * comes from its file, the bank's from the memory of `fund`. Returns a word about the RPC's answer, which is not an
 * outcome.
 */
async function signAndSend({ plan, action, signer, rpcUrl }) {
  // From the bytes that were written down, checked once more against the plan.
  if (inspectRecorded(action, plan).hash !== action.hash) {
    throw new Refused('hash_changed', 'The recorded transaction does not have its recorded hash.');
  }
  const tx = new Transaction(action.unsignedXdr, plan.passphrase);
  tx.sign(signer());
  if (tx.hash().toString('hex') !== action.hash) throw new Failed('hash_changed', 'Signing changed the hash. Nothing was sent.');
  try {
    const answer = await openClient(rpcUrl, new Set(['sendTransaction'])).sendTransaction(tx);
    if (answer.hash !== action.hash) return 'an answer about another transaction';
    return ['PENDING', 'DUPLICATE', 'TRY_AGAIN_LATER', 'ERROR'].includes(answer.status) ? answer.status : 'an unknown answer';
  } catch {
    return 'no answer'; // never the error itself: it holds the signed transaction
  }
}

/**
 * A `fund` without bytes was stopped between its reservation and the record of its transaction. Nothing is signed
 * before that record, and the bank's key ended with the run that held it (one run at a time holds the lock). So
 * nothing was sent, nothing ever can be, and there is nothing to ask the ledger: the step has failed. Only
 * `status --reconcile` comes here with such an action.
 */
async function outcomeOf(reader, action) {
  return action.unsignedXdr ? reader.outcome(action) : { status: 'failed' };
}

/** Looks until the outcome is established and recorded, or stops with OutcomeUnknown. It only reads the ledger. */
async function settle({ dir, state, reader, action, timing }) {
  const giveUpAt = Date.now() + timing.patienceMs;
  for (;;) {
    let last = 'not found yet, and it could still land';
    try {
      const found = await outcomeOf(reader, action);
      if (found.status !== 'pending') {
        Object.assign(action, found);
        saveState(dir, state);
        return;
      }
    } catch (error) {
      if (!(error instanceof LedgerUnavailable)) throw error;
      last = `the ledger could not be read (${error.message})`;
    }
    if (Date.now() >= giveUpAt) throw new OutcomeUnknown(`${nameOf(action)}: ${last}.`);
    await sleep(timing.pollMs);
  }
}

/** Repeats a read for a short time while it is in doubt: an RPC may trail the ledger the transaction is in. */
async function reading(run, timing) {
  const giveUpAt = Date.now() + timing.readMs;
  for (;;) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof LedgerUnavailable) || Date.now() >= giveUpAt) throw error;
      await sleep(timing.pollMs);
    }
  }
}

/** What differs between two accounts that were read and the plan, each difference named. */
const namedDifferences = (rows) =>
  rows
    .filter((row) => !row.same)
    .map(({ what, found, wanted }) => `the ${what} is ${quoted(found)}, planned ${quoted(wanted)}`)
    .join('; ');

/**
 * The last look before the upload is reserved: both accounts still hold exactly what `fund` gave them. What `fund` read
 * back is recorded, but anybody can pay into an account afterwards. The creation has no such look, because the fee
 * charged for the upload leaves no exact number to compare with; the sum of the fees bounds it.
 */
async function checkAccountsUnchanged(state, reader) {
  const { budgetStroops } = recordedStep(state, 'fund');
  const held = await reader.fundedAccounts();
  const rows = held && compareAccounts(held, budgetStroops);
  if (rows?.every((row) => row.same)) return;
  throw new Refused(
    'accounts_changed',
    `The two accounts are not what \`fund\` made them: ${rows ? namedDifferences(rows) : 'one of them does not exist any more'}. ` +
      'Nothing is reserved, and the step is not used up. This is a stop. Anybody can pay test XLM into an account, so ' +
      'report it: what follows is a decision by the owner.'
  );
}

/** Prepares, reserves, signs, sends once and finds out: a step of the issuer's. Returns only when it succeeded. */
async function submit({ dir, state, link, step, wasm, ceiling, print, timing }) {
  const { settings } = state;
  const { access, reader } = link;
  const account = await reader.account();
  if (!account) throw new Refused('issuer_missing', 'The issuer account does not exist on this network, although `fund` is recorded as done here.');
  if (account.control !== 'single_key') {
    throw new Refused('issuer_not_plain', 'The issuer is not a plain account: another signer, or thresholds its own key does not meet.');
  }
  checkPrivate(join(dir, ISSUER_KEY_FILE), (found) => found.isFile());

  const { unsigned, operation, preparedAt, maxTime, feeStroops } = await reader.prepare(step, wasm, account);
  // Before toXDR, which cannot write a fee above 32 bits. Compared so that a fee that is no number refuses.
  if (!(feeStroops <= ceiling)) {
    throw new Refused('fee_over_ceiling', `The fee could reach ${feeStroops} stroops (${xlm(feeStroops)}). The ceiling is ${ceiling} (${xlm(ceiling)}).`);
  }
  checkFitsSetup(state, feeStroops);
  // The ledger takes no fee out of the minimum balance, so only what is above it counts.
  if (spendable(account) < BigInt(feeStroops)) {
    throw new Refused(
      'balance',
      `The issuer holds ${xlm(account.balance)}. ${xlm(MINIMUM_STROOPS)} of it is locked, and what is above that is less ` +
        `than the ${xlm(feeStroops)} that the fee could be.`
    );
  }
  // The balance bounds one fee and not their sum: somebody may have paid into the account. The sum is the tool's own.
  const { counted, ceiling: budget } = feesOf(state);
  if (!(counted + feeStroops <= budget)) {
    throw new Refused(
      'fee_budget',
      `The fees counted so far are ${counted} stroops, and this one could reach ${feeStroops}. Together that is above the ` +
        `budget of ${budget} (${xlm(budget)}) that \`fund\` recorded, whatever the issuer account holds.`
    );
  }
  if (step === 'deploy') {
    print(`The issuer holds ${xlm(account.balance)}. For information only: after the upload's fee there is no exact number to compare it with.`);
  }
  const unsignedXdr = unsigned.toXDR();
  const facts = inspect(unsignedXdr, operation, settings);
  if (facts.maxTime !== maxTime || facts.feeStroops !== feeStroops) {
    throw new Refused('not_the_planned_transaction', 'The prepared transaction has another fee or latest valid time.');
  }
  if (step === 'upload') await checkAccountsUnchanged(state, reader); // last, so that nothing is asked between it and the reservation

  const { approval } = access;
  const action = reserve(dir, state, { step, approval, hash: facts.hash, feeStroops, preparedAt, maxTime, unsignedXdr });
  print(`Reserved ${nameOf(action)}, submission ${action.n} of at most ${state.maxTransactions}.`);
  await sendRecorded({ dir, state, link, action, signer: () => readIssuerKey(dir, settings), print, timing });
}

/**
 * Signs a reserved transaction whose bytes are on the disk, sends it once and finds out what became of it. Returns only
 * when it succeeded. It serves the issuer's two steps and the bank's one transaction alike.
 */
async function sendRecorded({ dir, state, link: { access, reader }, action, signer, print, timing }) {
  const { feeStroops, maxTime } = action;
  print(`  Fee at most ${feeStroops} stroops (${xlm(feeStroops)}). It can land until ${isoTime(maxTime)} on the ledger's clock.`);
  const answer = await signAndSend({ plan: planOf(state), action, signer, rpcUrl: access.rpcUrl });
  print(`Signed and sent once. The RPC said: ${answer}. That is not an outcome; looking the transaction up.`);

  await settle({ dir, state, reader, action, timing });
  if (action.status === 'succeeded') {
    print(`It succeeded, in ledger ${action.ledger}, closed ${action.closedAt}.`);
    return;
  }
  if (action.status === 'failed') {
    throw new Failed(
      'transaction_failed',
      `It is in ledger ${action.ledger} and failed. A fee was charged. This step is used up, and nothing more is sent from ` +
        'this state directory. Find out why, read-only, and report it. A repeat is a new decision by the owner, not a command.'
    );
  }
  throw new Failed(
    'transaction_expired',
    'It did not land and never can: a ledger closed after its latest valid time. This step is used up, and nothing more ' +
      'is sent from this state directory. Report it. A repeat is a new decision by the owner, not a command.'
  );
}

// ---------------------------------------------------------------- commands without a network

function keys({ options, record, print, repository, git }) {
  const { network, passphrase, name, symbol, 'base-uri': baseUri } = options;
  checkNetwork(network, passphrase);
  checkDetails({ baseUri, name, symbol });
  const maxTransactions = wholeOption(options['max-transactions'], MAX_TRANSACTIONS, MAX_TRANSACTIONS, '--max-transactions');
  const mostSetupStroops = setupCeiling(options);
  const dir = stateDirectory(options.state, repository, git);
  if (dir === join(repository, ...PLACE_INSIDE)) makePlaceInside(repository);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (error?.code === 'EEXIST') throw new Refused('state_exists', `${dir} exists. Nothing is overwritten: choose a new folder.`);
    throw new Refused('state_folder', `${dir} cannot be created (${error?.code}). Its parent folder has to exist.`);
  }
  const issuer = Keypair.random();
  const recipient = Keypair.random();
  writePrivate(join(dir, ISSUER_KEY_FILE), `${issuer.secret()}\n`);
  writePrivate(join(dir, RECIPIENT_KEY_FILE), `${recipient.secret()}\n`);
  const settings = {
    network,
    passphrase,
    issuer: issuer.publicKey(),
    baseUri,
    name,
    symbol,
    wasmSha256: record.sha256,
    salt: randomBytes(32).toString('hex'),
  };
  const ceiling = mostSetupStroops === undefined ? {} : { mostSetupStroops };
  saveState(dir, { version: 1, settings, recipient: recipient.publicKey(), maxTransactions, ...ceiling, actions: [], readBack: null });
  print(`Created ${dir}, readable by you only. No network was contacted.`);
  print(`Issuer public key:    ${issuer.publicKey()}`);
  print(`Recipient public key: ${recipient.publicKey()} (a test key)`);
  print(`The secret keys are in ${ISSUER_KEY_FILE} and ${RECIPIENT_KEY_FILE} there and are never printed.`);
}

/** The three accounts and what each will hold. The budget is given to `fund`, so before it is recorded it has no number. */
function printAccounts({ settings, recipient, actions }, print) {
  const funding = actions.find(({ step }) => step === 'fund');
  const minimum = xlm(MINIMUM_STROOPS);
  const start = funding
    ? `${xlm(startingBalances(funding.budgetStroops).issuer)}: the budget of ${funding.budgetStroops} stroops (${xlm(funding.budgetStroops)}) and ${minimum}`
    : `the budget given to \`fund\` as --budget-stroops (at most ${xlm(MAX_BUDGET_STROOPS)}) and ${minimum}`;
  print('Accounts, all three made by `fund`:');
  print(`  bank: ${funding ? funding.bank : 'an address made at `fund`'}. Its key is never kept. It holds what Friendbot gives it, less what it pays out; nobody can spend the rest.`);
  print(`  issuer: ${settings.issuer}. It starts with ${start}, the minimum that stays locked. It can spend the budget and no more.`);
  print(`  recipient: ${recipient}. It starts with ${minimum}, the minimum.`);
}

function plan({ options, record, print, repository, git }) {
  const state = loadState(stateDirectory(options.state, repository, git));
  const { settings } = state;
  const ceiling = feeCeiling(options);
  const program = readProgram(options.wasm, record);
  checkRecorded(settings, record);
  print('PLAN. No network was contacted. Nothing was signed or sent.');
  print(`Network: ${settings.network}, passphrase ${quoted(settings.passphrase)}.`);
  print(`Program: ${program.bytes.length} bytes, SHA-256 ${program.sha256}, as in build-record.json.`);
  print('Constructor arguments, fixed for ever once created:');
  for (const [name, value] of constructorArguments(settings)) print(`  ${name}: ${quoted(value)}`);
  print(`Contract address, fixed by the above: ${contractAddress(settings)}`);
  printAccounts(state, print);
  print('Transactions, in this order:');
  const steps = [
    ['fund', "Friendbot is asked once to create the bank account. The bank's one transaction then creates the issuer account and the recipient's, with the balances above. The bank signs and pays."],
    ['upload', 'The issuer uploads the program.'],
    ['deploy', 'The issuer creates the contract, with the constructor arguments above.'],
  ];
  steps.forEach(([step, text], index) => print(`  ${index + 1}. ${step}: ${text}${done(state, step) ? ' DONE.' : ''}`));
  print(`  ${steps.length + 1}. One mint of one token, by the app's server and not by this tool.`);
  print(`Total: ${steps.length + 2} transactions for one token: Friendbot's own one for the bank, ${steps.length} by this tool, 1 by the app's server.`);
  print(`Submissions recorded so far: ${state.actions.length}. This state directory stops at ${state.maxTransactions}. Each step is reserved once and never repeated.`);
  print(`Fee ceiling for upload and for creation, each: ${ceiling} stroops (${xlm(ceiling)}), rent included. The mint has the server's own ceiling.`);
  const together = lowestSetupCeiling(state, options);
  if (together !== undefined) {
    print(`Fee ceiling for ${STEPS.join(', ')} together: ${together} stroops (${xlm(together)}). A step may cost no more than the ones before it leave of that.`);
  }
  print(`Each transaction can land for ${VALID_SECONDS} seconds on the ledger's clock and is sent once.`);
}

/** What the record says about the two accounts of a `fund` that succeeded. */
function accountsLine({ accounts, budgetStroops }) {
  if (!accounts) return 'its two accounts were not read back yet';
  if (accounts.same) return `its two accounts were read back ${accounts.at}: as planned`;
  return `its two accounts were read back ${accounts.at}: DIFFERENT FROM THE PLAN: ${namedDifferences(compareAccounts(accounts, budgetStroops))}`;
}

function printState(state, print) {
  const { settings, actions, maxTransactions, readBack } = state;
  print(`Network: ${settings.network}. Issuer: ${settings.issuer}. Recipient test key: ${state.recipient}.`);
  print(`Submissions: ${actions.length} of at most ${maxTransactions}.`);
  for (const action of actions) {
    print(`  ${action.n}. ${action.step}: ${OUTCOMES.has(action.status) ? action.status : 'OUTCOME UNKNOWN'}, reserved ${action.at}`);
    if (action.step === 'fund') {
      const { issuer: start } = startingBalances(action.budgetStroops);
      print(`     bank ${action.bank}, whose key is not kept; the issuer's budget is ${action.budgetStroops} stroops (${xlm(action.budgetStroops)}), its starting balance ${xlm(start)}`);
      if (!action.hash) print("     the bank's transaction is not recorded, and nothing is signed or sent before it is");
    }
    if (action.hash) print(`     hash ${action.hash}, fee at most ${action.feeStroops} stroops, valid until ${isoTime(action.maxTime)}`);
    if (action.friendbotHash) print(`     Friendbot named transaction ${action.friendbotHash} (its word, not checked)`);
    if (action.ledger) print(`     in ledger ${action.ledger}, closed ${action.closedAt}`);
    if (action.step === 'fund' && action.status === 'succeeded') print(`     ${accountsLine(action)}`);
    if (action.approval) print(`     approval: ${quoted(action.approval)}`);
  }
  print(feesOf(state).line);
  print(`Contract: ${done(state, 'deploy') ? contractAddress(settings) : 'none recorded'}.`);
  if (readBack) print(`Read back ${readBack.at}: ${readBack.same ? 'as planned' : 'DIFFERENT FROM THE PLAN. Do not use this contract'}.`);
  else if (done(state, 'deploy')) print('Not read back yet. Do not use the contract before `status --reconcile` has done it.');
  print(nextByTheRecord(state));
}

// ---------------------------------------------------------------- commands that only read a network

async function runPreflight({ options, env, record, print, repository, git }) {
  const state = loadState(stateDirectory(options.state, repository, git));
  const { settings } = state;
  const maxFeeStroops = Math.min(feeCeiling(options), leftOfSetup(state, lowestSetupCeiling(state, options)));
  const program = readProgram(options.wasm, record);
  checkRecorded(settings, record);
  const { reader } = await connect(state, options, env);
  try {
    const known = { recorded: fundingProblems(state), fees: feesOf(state) };
    await preflight({ reader, settings: planOf(state), program, maxFeeStroops, ...known, print });
  } finally {
    print(nextByTheRecord(state)); // for information, also beside a "not ready": it changes neither that nor the exit code
  }
}

async function runVerify({ options, positionals, env, print, repository, git }) {
  const number = /^\d{1,10}$/.test(positionals[0]) ? Number(positionals[0]) : 0;
  if (number < 1 || number > MAX_TOKEN_NUMBER) throw new Refused('usage', `A token number is 1 to ${MAX_TOKEN_NUMBER}.`);
  if (options.tx !== undefined && !/^[0-9a-f]{64}$/.test(options.tx)) throw new Refused('usage', '--tx is a hash of 64 hex digits.');
  const state = loadState(stateDirectory(options.state, repository, git));
  if (!done(state, 'deploy')) throw new Refused('no_contract', 'No contract is recorded in this state directory.');
  const { settings, recipient } = state;
  const { reader } = await connect(state, options, env);
  await verify({ reader, settings, recipient, number, hash: options.tx, print });
}

async function status({ options, env, print, timing, repository, git }) {
  const dir = stateDirectory(options.state, repository, git);
  if (!options.reconcile) {
    printState(loadState(dir), print);
    return;
  }
  if (!options['rpc-url']) throw new Refused('usage', '`status --reconcile` needs --rpc-url.');
  await holding(dir, async () => {
    const state = loadState(dir);
    const { access, reader } = await connect(state, options, env);
    // One look at each open transaction. What is still open stays open, and the run ends as unknown.
    for (const action of unresolved(state)) {
      await settle({ dir, state, reader, action, timing: { ...timing, patienceMs: 0 } });
    }
    // The run that sent the bank's transaction may have ended before it read the two accounts back. What was recorded
    // about them is not read again: a difference stays one, whatever the accounts hold by now.
    if (done(state, 'fund') && !recordedStep(state, 'fund').accounts) {
      await readBackAccounts({ dir, state, reader, print, timing });
    }
    if (done(state, 'deploy') && !state.readBack?.same) {
      await readBack({ dir, state, link: { access, reader }, print, timing });
    }
    printState(state, print);
    if (recordedStep(state, 'fund')?.accounts?.same === false) throw accountsDiffer(state);
  });
}

// ---------------------------------------------------------------- commands that submit

/**
 * Where Friendbot is asked. For Testnet that is its own address, or exactly the path /friendbot beside the RPC when
 * the RPC is on 127.0.0.1. Inside the sandbox nothing but a listener is there, and a relay outside passes that one
 * request on to Testnet's Friendbot and counts it.
 */
function friendbotAddress(network, text, rpcUrl) {
  let address;
  try {
    address = new URL(text);
  } catch {
    throw new Refused('friendbot_url', 'The RPC names no Friendbot for this network, and --friendbot-url gives none.');
  }
  const loopback = ['127.0.0.1', 'localhost'].includes(address.hostname);
  // The whole address is compared, so no other port, user, query or fragment gets through.
  const besideTheRpc = rpcUrl.hostname === '127.0.0.1' && address.href === `${rpcUrl.origin}/friendbot`;
  const right = network === 'testnet' ? address.origin === TESTNET_FRIENDBOT || besideTheRpc : loopback;
  if (!right || address.username || address.password) {
    throw new Refused(
      'friendbot_url',
      network === 'testnet'
        ? `Testnet's Friendbot is ${TESTNET_FRIENDBOT}, or the path /friendbot beside an RPC on 127.0.0.1.`
        : 'The Friendbot of a local network has to be on 127.0.0.1 or localhost.'
    );
  }
  return address;
}

/**
 * One request for one new account, as the relay outside the sandbox takes it: a GET without a body. Whatever comes of
 * it, any status, a late answer or none, is not an outcome; the transaction hash it names is kept as Friendbot's word.
 */
async function askFriendbot(address, account) {
  const url = new URL(address);
  url.searchParams.set('addr', account);
  try {
    const response = await fetch(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000) });
    const body = await response.json().catch(() => null);
    return { said: `HTTP ${response.status}`, hash: isHash(body?.hash) ? body.hash : null };
  } catch {
    return { said: 'no answer', hash: null };
  }
}

/** Looks for the bank account until it exists, and gives it back, or null when it never appeared. It only reads. */
async function lookForBank(reader, bank, timing) {
  for (let look = 1; ; look += 1) {
    try {
      const account = await reader.accountAt(bank);
      if (account) return account;
    } catch (error) {
      if (!(error instanceof LedgerUnavailable)) throw error; // a ledger that cannot be read shows no account either
    }
    if (look === BANK_LOOKS) return null;
    await timing.wait(BANK_PAUSE_MS);
  }
}

async function fund({ options, env, print, timing, repository, git, newBank }) {
  const dir = stateDirectory(options.state, repository, git);
  const budgetStroops = wholeOption(options['budget-stroops'], undefined, MAX_BUDGET_STROOPS, '--budget-stroops');
  // The budget is the ceiling for every fee of the setup, the bank's own included. Below that one fee it would be
  // broken by this very step: said here, before anything is reserved or asked.
  if (budgetStroops < FUNDING_FEE_STROOPS) {
    throw new Refused('usage', `--budget-stroops is at least ${FUNDING_FEE_STROOPS}, the fee of the bank's own transaction, which counts against it.`);
  }
  await holding(dir, async () => {
    const state = loadState(dir);
    const { settings, recipient } = state;
    checkMaySubmit(state, 'fund');
    holdSetupCeiling(dir, state, options);
    checkFitsSetup(state, FUNDING_FEE_STROOPS);
    const link = await connect(state, options, env);
    const { access, reader } = link;
    const friendbot = friendbotAddress(settings.network, options['friendbot-url'] ?? reader.friendbotUrl, access.rpcUrl);
    if (await reader.account()) throw new Refused('issuer_exists', 'The issuer account exists already. Friendbot is not asked.');
    if (await reader.accountAt(recipient)) {
      throw new Refused('recipient_exists', "The recipient's account exists already. Friendbot is not asked.");
    }

    // The one key that this tool does not keep. No file, no printed line and no message ever holds it, so what the bank
    // account still holds afterwards is out of everybody's reach, this tool's too. `newBank` makes the pair here and now,
    // unless the program that runs `main` in its own process made it a moment ago (see there).
    const bank = newBank();
    const action = reserve(dir, state, { step: 'fund', approval: access.approval, budgetStroops, bank: bank.publicKey() });
    print(`Reserved ${nameOf(action)}, submission ${action.n} of at most ${state.maxTransactions}.`);
    print(`  Budget ${budgetStroops} stroops (${xlm(budgetStroops)}). Bank account, made for this step alone: ${action.bank}.`);
    const { said, hash } = await askFriendbot(friendbot, action.bank);
    if (hash) {
      action.friendbotHash = hash;
      saveState(dir, state);
    }
    print(`Friendbot was asked once, for the bank account, and said: ${said}. That is not an outcome; reading the account.`);

    await recordFunding({ dir, state, reader, action, timing });
    print(`The bank account exists. Its one transaction is written down, unsigned: hash ${action.hash}.`);
    await sendRecorded({ dir, state, link, action, signer: () => bank, print, timing });
    await readBackAccounts({ dir, state, reader, print, timing });
  });
}

/**
 * Waits for the bank account, prepares its one transaction and writes the bytes down. Nothing is signed before this
 * returns. So when it cannot, the step has failed with nothing sent, and that is recorded: no later look could show
 * anything else.
 */
async function recordFunding({ dir, state, reader, action, timing }) {
  let why = `the bank account did not appear in ${BANK_LOOKS} looks, ${BANK_PAUSE_MS / 1_000} seconds apart, whatever Friendbot said`;
  try {
    const account = await lookForBank(reader, action.bank, timing);
    if (account) {
      // Repeated while the ledger's clock cannot be read: these are reads only, and the step cannot be had again.
      const unsigned = await reading(() => reader.prepareFunding(action, account), timing);
      const unsignedXdr = unsigned.toXDR();
      // What is recorded about the bytes is read from the bytes, once they are found to be the planned transaction.
      const facts = inspectRecorded({ ...action, unsignedXdr }, planOf(state));
      Object.assign(action, facts, { unsignedXdr });
      saveState(dir, state);
      return;
    }
  } catch (error) {
    if (!(error instanceof LedgerUnavailable || error instanceof Refused)) throw error;
    why = `the bank's transaction could not be prepared (${error.message})`;
  }
  action.status = 'failed';
  saveState(dir, state);
  throw new Failed(
    'funding_not_sent',
    `No transaction was signed or sent: ${why}. The bank's key ends with this process, so whatever Friendbot gave the ` +
      'bank is out of reach. This step is used up, and nothing more is sent from this state directory. Report it. A ' +
      'repeat is a new decision by the owner, not a command.'
  );
}

/**
 * Compares the two accounts that the bank's transaction created with the plan, and writes down what it found before it
 * says anything. The transaction's success stays recorded either way, and it alone lets nothing follow: `upload` and
 * `deploy` need this record too, and need it to say that both were as planned. It is made once and never replaced.
 */
async function readBackAccounts({ dir, state, reader, print, timing }) {
  const action = recordedStep(state, 'fund');
  const held = await reading(async () => {
    const found = await reader.fundedAccounts();
    if (!found) throw new LedgerUnavailable('account_not_there_yet');
    return found;
  }, timing);
  const rows = compareAccounts(held, action.budgetStroops);
  action.accounts = { at: new Date().toISOString(), same: rows.every((row) => row.same), ...held };
  saveState(dir, state);
  print('Read back from the ledger:');
  printRows(rows, print);
  print("The bank's key existed only in the process that ran `fund`. It was written nowhere and is gone with that process.");
  if (!action.accounts.same) throw accountsDiffer(state);
}

/** The stop for two accounts that are recorded as different from the plan, now or at an earlier read-back. */
function accountsDiffer(state) {
  const { accounts, budgetStroops } = recordedStep(state, 'fund');
  return new Failed(
    'read_back_differs',
    `The accounts are not as planned: ${namedDifferences(compareAccounts(accounts, budgetStroops))}. The bank's transaction ` +
      'itself succeeded and stays recorded so, and so does this difference. Nothing more is sent from this state ' +
      'directory. Report it. What follows is a decision by the owner, not a command.'
  );
}

/**
 * Uploads the program, once from one state directory. A program that is on the ledger without a record of it here is a
 * refusal, unless the command line holds `--again-if-there`: then it is uploaded once more, exactly as a first time.
 */
async function upload({ options, env, record, print, timing, repository, git }) {
  const dir = stateDirectory(options.state, repository, git);
  const ceiling = feeCeiling(options);
  const program = readProgram(options.wasm, record);
  await holding(dir, async () => {
    const state = loadState(dir);
    checkRecorded(state.settings, record);
    checkMaySubmit(state, 'upload');
    holdSetupCeiling(dir, state, options);
    const link = await connect(state, options, env);
    if (await link.reader.program()) {
      if (!options['again-if-there']) {
        throw new Refused(
          'already_uploaded',
          'The program is on this ledger already, and its upload is not recorded here. `deploy` cannot follow without a ' +
            'recorded upload. What comes next is a decision by the owner.'
        );
      }
      print(
        "The program is on this ledger already (anybody's upload of the same file has this effect). It is uploaded again " +
          'from this account, so that this setup has an upload of its own on record; the ledger keeps one copy.'
      );
    }

    await submit({ dir, state, link, step: 'upload', wasm: program.bytes, ceiling, print, timing });
    const { liveUntil } = await reading(async () => {
      const onLedger = await link.reader.program();
      if (!onLedger) throw new LedgerUnavailable('program_not_there_yet');
      return onLedger;
    }, timing);
    print(`Read back: the program with SHA-256 ${program.sha256} is on the ledger, until ledger ${liveUntil}.`);
  });
}

async function deploy({ options, env, record, print, timing, repository, git }) {
  const dir = stateDirectory(options.state, repository, git);
  const ceiling = feeCeiling(options);
  await holding(dir, async () => {
    const state = loadState(dir);
    checkRecorded(state.settings, record);
    checkMaySubmit(state, 'deploy');
    holdSetupCeiling(dir, state, options);
    const link = await connect(state, options, env);
    const { reader } = link;
    if (!(await reader.program())) throw new Refused('not_uploaded', 'The program is not on this ledger, although `upload` is recorded as done here.');
    if (await reader.instance()) throw new Refused('contract_exists', `Something exists at ${reader.contract} already, and it is not recorded here.`);

    await submit({ dir, state, link, step: 'deploy', wasm: null, ceiling, print, timing });
    print(`Contract address: ${reader.contract}`);
    await readBack({ dir, state, link, print, timing });
  });
}

/** Each thing that was read back, beside the planned one. */
function printRows(rows, print) {
  for (const row of rows) {
    print(row.same ? `  as planned  ${row.what}: ${quoted(row.found)}` : `  DIFFERENT   ${row.what}: ${quoted(row.found)}, planned ${quoted(row.wanted)}`);
  }
}

/** Compares what the ledger holds with the plan. The server's settings are printed only when everything is equal. */
async function readBack({ dir, state, link: { access, reader }, print, timing }) {
  const rows = await reading(() => reader.readBack(), timing);
  const same = rows.every((row) => row.same);
  state.readBack = { at: new Date().toISOString(), same };
  saveState(dir, state);
  print('Read back from the ledger:');
  printRows(rows, print);
  if (!same) throw new Failed('read_back_differs', 'The contract is not what was planned. Do not use it and mint nothing.');

  const { settings } = state;
  print('Settings for the server:');
  print(`PASS_NFT_LEDGER=${settings.network}`);
  // An address with a path is not printed as a setting: cut short it would be a wrong one, and whole it could hold a
  // provider's credential.
  const shown = shownAddress(access.rpcUrl);
  if (access.rpcUrl.pathname === '/') print(`PASS_NFT_RPC_URL=${shown}`);
  else print(`# PASS_NFT_RPC_URL: set by hand to the whole address given as --rpc-url. It is on ${shown}; its path is not printed.`);
  print(`PASS_NFT_NETWORK_PASSPHRASE="${settings.passphrase}"`);
  print(`PASS_NFT_COLLECTION=${reader.contract}`);
  print(`PASS_NFT_ISSUER=${settings.issuer}`);
  print(`PASS_NFT_BASE_URI=${settings.baseUri}`);
  print(`# PASS_NFT_ISSUER_SECRET: set by hand from ${ISSUER_KEY_FILE} in the state directory. It is not printed.`);
  if (settings.network === 'testnet') print('# PASS_NFT_TESTNET_APPROVAL: the reference of the approval that covers the mint.');
}

// ---------------------------------------------------------------- what the setup of a judge's own asks of the record

/**
 * What a state directory records, as loadState believes it or not at all: every recorded transaction is held against its
 * own bytes. It opens state.json and no key, and asks no network. Throws Refused, with a fixed sentence. Answers
 *   collection        the address that the contract has or will have; it follows from the settings, so it is known early;
 *   issuer            the issuer's address;       steps   the names of the steps that were reserved, in their order;
 *   bidStroops        the highest fee of each reserved transaction whose bytes are recorded, in their order;
 *   countedStroops    the fees as they are counted against the budget and the ceiling (feesOf);
 *   mostSetupStroops  the recorded ceiling for all of them together, or null.
 */
export function recordedSetup(path, { repository = REPOSITORY, git = askGit } = {}) {
  const state = loadState(stateDirectory(path, repository, git));
  const { settings, actions, mostSetupStroops = null } = state;
  return Object.freeze({
    collection: contractAddress(settings),
    issuer: settings.issuer,
    steps: actions.map(({ step }) => step),
    bidStroops: actions.filter(({ unsignedXdr }) => unsignedXdr).map(({ feeStroops }) => feeStroops),
    countedStroops: feesOf(state).counted,
    mostSetupStroops,
  });
}

/**
 * Writes the ceiling for all of the setup's fees together into the state file, under its lock, unless a lower one is there
 * already. That setup calls it as soon as a person has confirmed one for a setup that was begun before: a plan or a
 * preflight that then refuses writes nothing, and a later start would know nothing of it. It asks no network.
 */
export async function holdMostSetupStroops(path, stroops, { repository = REPOSITORY, git = askGit } = {}) {
  const dir = stateDirectory(path, repository, git);
  await holding(dir, async () => holdSetupCeiling(dir, loadState(dir), { 'most-setup-stroops': String(stroops) }));
}

// ---------------------------------------------------------------- the command line

const COMMANDS = { keys, plan, preflight: runPreflight, fund, upload, deploy, verify: runVerify, status };

/**
 * Exit codes: 0 done; 1 stopped by something that was read or happened; 2 refused before anything was signed or
 * sent; 3 the outcome of a transaction is unknown. The options in the last argument exist for the tests and for the
 * setup of a judge's own (../judge-setup.mjs), which runs this function in its own process: no command line option and
 * no environment variable reaches them. Two of them are for the place inside the repository: which repository that is,
 * by its real path, and how git is asked about it (askGit in ../testnet-settings.mjs). `newBank` gives `fund` the key
 * pair of its bank account: that setup makes it itself, right before, because its relay has to know the address.
 */
export async function main(argv, {
  env = process.env, print = console.log, record, timing = TIMING, repository = REPOSITORY, git = askGit, newBank = () => Keypair.random(),
} = {}) {
  try {
    const { command, options, positionals } = readArguments(argv);
    await COMMANDS[command]({ options, positionals, env, print, timing, repository, git, newBank, record: record ?? readRecord() });
    return 0;
  } catch (error) {
    if (error instanceof Refused) {
      print(`REFUSED (${error.code}): ${error.message} This command signed and sent nothing.`);
      return 2;
    }
    if (error instanceof OutcomeUnknown) {
      print(`OUTCOME UNKNOWN, reconcile before anything else. ${error.message}`);
      print('Every command that submits refuses until `status --reconcile` has established what happened. Only after a success can the next step follow.');
      return 3;
    }
    if (error instanceof Failed) {
      print(`STOP (${error.code}): ${error.message}`);
      return 1;
    }
    if (error instanceof LedgerUnavailable) {
      print(`STOP: the ledger could not be read (${error.message}). That is no answer, neither yes nor no.`);
      return 1;
    }
    // Only its kind and place: the text of an unknown error could hold anything.
    const [place = 'an unknown place'] = String(error?.stack).match(/(?:chain|keyless)\.mjs:\d+/) ?? [];
    print(`STOP: unexpected ${error?.name ?? 'error'} ${error?.code ?? ''} at ${place}. Look at \`status\` before anything else.`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
