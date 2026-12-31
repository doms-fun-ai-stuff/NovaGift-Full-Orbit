// The account of the app's mints on Stellar Testnet: one small file beside the mints' send record that holds, for the
// whole life of one setup, how many journeys were started and what they may have cost. The launcher (runTestnet in
// outside.mjs) reads and writes it under the record's lock, and nothing else does.
//
// Two limits are kept here, because nothing else keeps them:
//   - THE ATTEMPTS. A journey is an attempt from the moment its line is in this file, which is before its sandbox
//     starts: whether or not anything was prepared, signed or sent afterwards. The relay's send record cannot say that:
//     it counts what reached it. At most MOST_ATTEMPTS over the life of the file, and each one named by its exact
//     number on the command line, so that whoever approves a line approves that attempt and no other.
//   - THE FEES. The first line holds the approved budget for the setup and all mints together and what the setup was
//     charged. Each attempt reserves its whole highest fee. It is settled only by a later line of the launcher that
//     names what it was charged, as somebody else read it from the ledger; until then the whole reservation stays.
//     What is left is the budget less the setup less, for each attempt, its charge or else its reservation. A journey
//     starts only when its highest fee fits in that. No balance is read for this: a deposit changes nothing.
//
// The file, every line ended by a newline:
//   mint-account 1 budget <stroops> setup <stroops>
//   <time> attempt <k> reserved <stroops>          k from 1, each one more than the one before
//   <time> attempt <k> charged <stroops>           once for an attempt, at most its reservation
// A file in any other form is no account, and nothing is started on it. Lines are only ever added, each written and
// synced before the launcher goes on. Nothing here prints, and nothing here holds a key, an address or a hash.
import { closeSync, constants, fsyncSync, lstatSync, openSync, readFileSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';

/** The most journeys over the life of one account, the ones that failed included. */
export const MOST_ATTEMPTS = 10;
/** The highest budget, and so the highest of every amount here: 1,000 XLM in stroops. */
export const MOST_STROOPS = 10_000_000_000;
const MOST_BYTES = 4096; // a first line and at most twenty more

const AMOUNT = '(0|[1-9]\\d{0,10})';
const TIME = '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z';
const FIRST = new RegExp(`^mint-account 1 budget ${AMOUNT} setup ${AMOUNT}$`);
const LATER = new RegExp(`^${TIME} attempt ([1-9]|10) (reserved|charged) ${AMOUNT}$`);

const stop = (why) => { throw new Error(`${why}. Nothing is started`); };
const isAmount = (value) => Number.isSafeInteger(value) && value >= 0 && value <= MOST_STROOPS;

/** A whole number of stroops written as its digits, or undefined. */
export function stroopsOf(text) {
  const value = typeof text === 'string' && new RegExp(`^${AMOUNT}$`).test(text) ? Number(text) : undefined;
  return isAmount(value) ? value : undefined;
}

/**
 * What `--settle` names: `none`, or pairs `<attempt>=<stroops>` joined by commas, each attempt once. Answers a list of
 * { attempt, charged }, or undefined for any other text.
 */
export function settlesOf(text) {
  if (text === 'none') return [];
  if (typeof text !== 'string' || text === '') return undefined;
  const pairs = [];
  for (const one of text.split(',')) {
    const [, attempt, amount] = /^([1-9]|10)=(0|[1-9]\d{0,10})$/.exec(one) ?? [];
    const charged = stroopsOf(amount);
    if (attempt === undefined || charged === undefined || pairs.some((pair) => pair.attempt === Number(attempt))) return undefined;
    pairs.push({ attempt: Number(attempt), charged });
  }
  return pairs;
}

/**
 * The account in `file`, or null when nothing is under that name. Answers { budget, setup, attempts }, each attempt
 * { reserved, charged } with `charged` null until it is settled; attempt k is attempts[k - 1]. Throws for a file that
 * is a link, not a plain file of this user's own with mode 600, or not in the form that this file writes.
 */
export function readAccount(file) {
  const found = lstatSync(file, { throwIfNoEntry: false });
  if (found === undefined) return null;
  if (!found.isFile() || found.uid !== process.getuid() || (found.mode & 0o7777) !== 0o600 || found.nlink !== 1) {
    stop('The mints\' account is a link, has a second name, or is no plain file of this user\'s own with mode 600');
  }
  if (found.size > MOST_BYTES) stop('The mints\' account is larger than an account can be');
  const lines = readFileSync(file, 'utf8').split('\n');
  if (lines.pop() !== '') stop('The mints\' account does not end with the end of a line: a line was not written whole');
  const [, budgetText, setupText] = FIRST.exec(lines[0] ?? '') ?? [];
  const [budget, setup] = [stroopsOf(budgetText), stroopsOf(setupText)];
  if (budget === undefined || setup === undefined || budget === 0 || setup > budget) stop('The mints\' account does not begin as an account does');
  const attempts = [];
  for (const line of lines.slice(1)) {
    const [, numberText, kind, amountText] = LATER.exec(line) ?? [];
    const [number, amount] = [Number(numberText), stroopsOf(amountText)];
    if (kind === undefined || amount === undefined) stop('The mints\' account holds a line that is not in its form');
    if (kind === 'reserved') {
      if (number !== attempts.length + 1 || number > MOST_ATTEMPTS || amount === 0) stop('The mints\' account holds an attempt out of its order, or one that reserves nothing');
      attempts.push({ reserved: amount, charged: null });
    } else {
      const attempt = attempts[number - 1];
      if (attempt === undefined || attempt.charged !== null || amount > attempt.reserved) {
        stop('The mints\' account settles an attempt that it does not hold, settles one twice, or with more than was reserved');
      }
      attempt.charged = amount;
    }
  }
  const account = { budget, setup, attempts };
  if (leftIn(account) < 0) stop('The mints\' account holds more than its budget');
  return account;
}

/** What is left of the budget: less the setup, less each attempt's charge, or its whole reservation while it is not settled. */
export function leftIn({ budget, setup, attempts }) {
  return attempts.reduce((left, { reserved, charged }) => left - (charged ?? reserved), budget - setup);
}

/**
 * What one invocation of the launcher would add to the account, or a refusal. `account` is what readAccount gave (null:
 * there is none yet). `budget` and `setup` are the line's own two amounts: a new account begins with them, and one that
 * is there has to hold exactly them. `settles` is what settlesOf gave. `attempt` is 0 for the run that only reads,
 * and otherwise the number of this journey, exactly one more than the account holds; `maxFee` is then its highest fee.
 * Answers { lines, account }: the lines without their times, in the order in which they are written, and the account
 * as it will be after them. Throws, with the reason, when anything does not fit; nothing is written by this function.
 */
export function planFor(account, { budget, setup, settles, attempt, maxFee }) {
  if (!isAmount(budget) || budget === 0 || !isAmount(setup)) stop('The budget and the setup\'s charge are whole numbers of stroops, the budget above 0');
  if (setup > budget) stop('The setup was charged more than the whole budget');
  if (!Array.isArray(settles)) stop('--settle is the word none, or pairs of an attempt and its charge');
  if (!Number.isSafeInteger(attempt) || attempt < 0 || attempt > MOST_ATTEMPTS) stop(`--attempt is 0 for the run that only reads, or the number of this journey, 1 to ${MOST_ATTEMPTS}`);
  const lines = [];
  let next;
  if (account === null) {
    lines.push(`mint-account 1 budget ${budget} setup ${setup}`);
    next = { budget, setup, attempts: [] };
  } else {
    if (account.budget !== budget || account.setup !== setup) stop('The mints\' account was begun with another budget or another charge of the setup than this line names');
    next = { budget, setup, attempts: account.attempts.map((one) => ({ ...one })) };
  }
  for (const { attempt: number, charged } of settles) {
    const one = next.attempts[number - 1];
    if (one === undefined) stop(`--settle names attempt ${number}, which the account does not hold`);
    if (one.charged !== null) stop(`--settle names attempt ${number}, which is settled already`);
    if (charged > one.reserved) stop(`--settle names a charge for attempt ${number} that is above what it reserved`);
    one.charged = charged;
    lines.push(`attempt ${number} charged ${charged}`);
  }
  if (attempt === 0) return { lines, account: next };
  if (next.attempts.length >= MOST_ATTEMPTS) stop(`The account holds all ${MOST_ATTEMPTS} attempts that it can hold: no further journey on this setup`);
  if (attempt !== next.attempts.length + 1) {
    stop(`--attempt is ${attempt}, and the account holds ${next.attempts.length}: the next journey is attempt ${next.attempts.length + 1}`);
  }
  if (!isAmount(maxFee) || maxFee === 0) stop('The highest fee of a mint is a whole number of stroops above 0');
  const left = leftIn(next);
  if (maxFee > left) {
    stop(`The budget does not hold this mint: its highest fee is ${maxFee} stroops, and ${left} are left of the budget of ${budget} `
      + `(the setup was charged ${setup}; ${next.attempts.length} attempts before this one, each counted with its charge, or with its whole reservation while it is not settled)`);
  }
  next.attempts.push({ reserved: maxFee, charged: null });
  lines.push(`attempt ${attempt} reserved ${maxFee}`);
  return { lines, account: next };
}

/**
 * Adds `lines` (as planFor gave them) to the account in `file`, each with the time of this moment, and answers only
 * when they are on the disk. A new account is made here, with mode 600, and only when nothing is under its name; an
 * account that is there is opened without following a link and only added to. `isNew` says which of the two the
 * caller found: when that is no longer so, nothing is written.
 */
export function addToAccount(file, lines, isNew) {
  if (lines.length === 0) return;
  const how = constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | (isNew ? constants.O_CREAT | constants.O_EXCL : 0);
  let handle;
  try {
    handle = openSync(file, how, 0o600);
  } catch (error) {
    stop(`The mints' account cannot be ${isNew ? 'made' : 'opened'} (${error.code})`);
  }
  try {
    const at = new Date().toISOString();
    const text = lines.map((line, index) => (isNew && index === 0 ? `${line}\n` : `${at} ${line}\n`)).join('');
    const bytes = Buffer.from(text, 'utf8');
    if (writeSync(handle, bytes) !== bytes.length) throw new Error('not every byte was written');
    fsyncSync(handle);
  } catch (error) {
    // What is on the disk now is not known. The next reading of the file says whether it is still an account.
    throw new Error(`The mints' account could not be written whole and synced (${error.code ?? error.message}). Nothing is started, and a person looks at the file before the next line`);
  } finally {
    closeSync(handle);
  }
  if (isNew) {
    // The name itself has to be on the disk, too.
    const folder = openSync(dirname(file), constants.O_RDONLY | constants.O_DIRECTORY);
    try { fsyncSync(folder); } finally { closeSync(folder); }
  }
}

/** One sentence on an account, for the launcher's own output: numbers only. */
export function sayOf(account) {
  const settled = account.attempts.filter(({ charged }) => charged !== null);
  const open = account.attempts.length - settled.length;
  return `budget ${account.budget} stroops, the setup charged ${account.setup}, ${account.attempts.length} of at most ${MOST_ATTEMPTS} attempts `
    + `(${settled.length} settled with ${settled.reduce((sum, { charged }) => sum + charged, 0)} charged, ${open} not settled with `
    + `${account.attempts.reduce((sum, { reserved, charged }) => sum + (charged === null ? reserved : 0), 0)} reserved), ${leftIn(account)} left`;
}
