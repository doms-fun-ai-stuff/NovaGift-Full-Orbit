// A keepsake collection of a judge's own on Stellar Testnet, by one command on the judge's own computer.
//   node --import tsx scripts/pass-nft/judge-setup.mjs setup [--yes]      makes it, or goes on where it stopped
//   node --import tsx scripts/pass-nft/judge-setup.mjs status             what is recorded so far; no network
//   node --import tsx scripts/pass-nft/judge-setup.mjs verify <number>    reads one keepsake back from the ledger
//   node --import tsx scripts/pass-nft/judge-setup.mjs show               the finished setup's public facts; no network
//
// It drives the chain tool (chain/chain.mjs, CHAIN.md) as it is, in this process: its steps keys, plan, preflight,
// fund, upload, deploy and `status --reconcile`, in their one order, with the words of the step table (setup-steps.mjs).
// The tool alone makes keys, signs, sends and keeps the state. This file adds what the guarded launcher
// (setup-contact.mjs) gives it on one other machine and a judge does not have:
//   - the way to Testnet: a relay on 127.0.0.1 (judge-relay.mjs), open only for a step that speaks to the ledger, with
//     that step's own bounds: how many transactions, from which account, and the most they may bid. It counts each
//     transaction in a file before it leaves, three in all, and the one request to the faucet. The key pair of the bank
//     account, which signs the first one, is made here for that reason: in memory, right before the step, and kept nowhere.
//     Each opening passes its own kind of transaction alone, and none a second time: the tool sends each of the three once,
//     and after a send without an answer it only asks the ledger. So what comes again comes from another program;
//   - the collection's own count, from which its keepsakes are counted later. It is made empty before the transaction that
//     creates the collection can leave, and never again. So once that is sent, a count that is missing was removed, and
//     every command that would go on with the setup or call it finished stops (beginCount, countMustBeThere);
//   - what "finished" means: the tool believes each of the three transactions by its own bytes, readSetup does too, the
//     send record counts exactly these three, and the count is there (finishedSetup);
//   - the fixed values, the plain sentences before anything is sent, and the question whether to go on;
//   - going on after a stop. What comes next is the tool's own word (the last line of its `status`), never a guess, and
//     a step that was reserved once is never sent again;
//   - an end between two steps. Ctrl-C or SIGTERM, from the yes on, cuts no step short: the one that is under way ends by
//     itself and is recorded, and the setup then stops before the next one.
//
// Two private folders in this checkout, each of mode 700 and ignored by git:
//   .rig/keepsake-testnet         sends.json, the count of what the setup sent, and mints-<collection>.json, the count of
//     the collection's keepsakes. No key;
//   .rig/keepsake-testnet-keys    the tool's state directory `chain`: the keys of two throwaway accounts and the record of
//     the three transactions. They lie where the app's other throwaway Testnet keys lie, so whoever deletes the clone has
//     deleted them all. It is the ONE place inside the repository where the tool keeps keys, and every command asks first:
//     git has to say that it ignores that folder and tracks nothing in it, and .rig has to be this user's own and closed to
//     others' writing (placeProblem in testnet-settings.mjs). Where git cannot answer, such as in a downloaded archive,
//     nothing is made and nothing is used. The tool makes this folder itself. `setup`, `status` and `show` say where it is,
//     what it holds, and the line by which a person removes it (keyFolderSentences).
//
// One setting of the shell, for `setup` alone: KEEPSAKE_SETUP_MOST_STROOPS is the most that the three transactions may be
// charged together (before each step: what the earlier ones were charged, or their most, plus what this one bids). It is
// in the tool's state file from the keys on, or, for a setup that was begun without it, from the yes on, before anything
// is planned. So a later start without the setting is held to it too, and the lowest one named counts.
//
// No command goes on while NODE_DEBUG makes Node print what a program is started with (childDebugProblem): that could be a key.
//
// What it does not do: it mints nothing (the app's server does that), changes no setting of the app, removes nothing,
// and never prints a key: every line, the tool's too, passes a filter for anything of a secret key's form.
//
// Before it asks for a yes, `setup` reads two things from the ledger, through a relay that can send nothing: which
// network it is, and whether the contract's program is there already. A program is found by its hash, so anybody's upload
// of the same file puts it there. By itself the tool then refuses an upload (CHAIN.md, special cases). This command gives
// it the word for a second one, `--again-if-there`, because the creation needs an upload of this setup's own on record.
//
// Exit codes: 0 done; 1 stopped; 2 refused, and the step or the check that refused sent nothing itself; 3 an outcome is
// not known. None of them says what was sent: with 1 and with 2 as well, an earlier step of the same start may have sent
// its transaction. The count of what was sent is sends.json and never the exit code. `verify` ends with 0 only for a
// keepsake that was issued and whose picture is equal, and with 1 for a number that was never issued.
// Loading this file starts nothing and needs no loader for TypeScript (the tool is loaded when a command runs), so the
// demo's launcher can take `placesOf` from it.
import { createHash } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { Keypair, xdr } from '@stellar/stellar-sdk';
import { ROOT } from '../rig/lib/config.mjs';
import { PICTURE, RECORD, recordedArtwork } from '../rig/lib/keepsake-artwork.mjs';
import { mintRecordOf } from '../rig/lib/keepsake-testnet.mjs';
import { ensurePrivateDir } from '../rig/lib/private-file.mjs';
import { childDebugProblem } from '../rig/lib/processes.mjs';
import { isGitIgnored } from '../rig/lib/wallets-file.mjs';
import { SETUP_RECORD, checkPrivateFolder, openJudgeRelay, readSendRecord, recordHomeOf } from './judge-relay.mjs';
import { settingsRefused } from './reads-relay.mjs';
import { NETWORK_PASSPHRASE, PROTOCOL, STATE_DIR_NAME, STATE_FILE_NAME, STEPS, toolWords, valuesOf } from './setup-steps.mjs';
import { KEYS_FOLDER, placeProblem, readSetup } from './testnet-settings.mjs';

/** The contract's built program in the checkout. The tool takes it only when it is the one in build-record.json. */
export const PROGRAM = 'contracts/novapass-keepsake/program/novapass_keepsake.wasm';
/** The folder of the keys in a checkout. The tool takes no other inside the repository. */
export { KEYS_FOLDER };
/** The folder of the send records in a checkout, as a person reads it: what recordHomeOf answers (judge-relay.mjs). */
const RECORDS_FOLDER = '.rig/keepsake-testnet';

/**
 * The collection's three values. They are PERMANENT: the contract writes them down when it is created, on a public
 * ledger, and nobody can change them afterwards. The address text names a host that does not exist (.invalid), and holds
 * the SHA-256 of the one picture, so that `verify` can compare what the ledger says with the file in the clone.
 */
export const COLLECTION_NAME = 'NovaPass: After Hours';
export const COLLECTION_SYMBOL = 'NPASS';
export const baseUriFor = (pictureSha256) => `https://keepsake.invalid/after-hours/sha256-${pictureSha256}/`;
/** What the issuer account is born with to spend, setup and mints together: 10 test XLM. The ledger holds it to that. */
export const BUDGET_STROOPS = '100000000';
/** The most that the upload and the creation may cost, each: 3 test XLM. */
export const MAX_FEE_STROOPS = '30000000';
/** What the bank's transaction bids, always: the base fee for each of its two operations (FUNDING_FEE_STROOPS in keyless.mjs). */
const BANK_FEE_STROOPS = 200;
/** The setting that names a lower ceiling for all three together, and the highest it can name: what they may bid without it. */
const MOST_SETTING = 'KEEPSAKE_SETUP_MOST_STROOPS';
const HIGHEST_MOST_STROOPS = BANK_FEE_STROOPS + 2 * Number(MAX_FEE_STROOPS);
/** The steps that take that ceiling, as the tool's option --most-setup-stroops. */
const HELD_TO_THE_CEILING = Object.freeze(['keys', 'plan', 'preflight', 'fund', 'upload', 'deploy']);
/** The reference that the tool asks for on Testnet. It is written into the state file with each step. */
const APPROVAL = 'a judge\'s own run with throwaway keys (keepsake:testnet)';

const NEXT_COMMAND = 'npm run demo:testnet -- --events';
const EXPLORER = 'https://stellar.expert/explorer/testnet';
const USAGE = 'The commands are setup [--yes], status, verify <number> and show';
/** What asks this command from outside to end: a person's Ctrl-C, and another program's request. */
const INTERRUPTIONS = Object.freeze(['SIGINT', 'SIGTERM']);
/** What a person reads before each step. */
const SAYS = Object.freeze({
  keys: 'Makes the keys of two throwaway accounts on this computer. No network.',
  plan: 'Shows the plan. No network.',
  preflight: 'Reads the ledger and has the upload simulated. Nothing is sent.',
  fund: 'Asks the faucet once, then sends transaction 1 of 3: it creates the issuer account with its budget, and one more account.',
  upload: 'Sends transaction 2 of 3: the contract\'s program. It may cost at most 3 test XLM of the budget.',
  deploy: 'Sends transaction 3 of 3: it creates the collection. It may cost at most 3 test XLM of the budget.',
  status: 'What is recorded on this computer so far. No network.',
  reconcile: 'Looks up what became of what was sent. Nothing is sent.',
});

const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');
const xlm = (stroops) => `${(stroops / 10_000_000).toFixed(7)} test XLM`;

/** The second lock on keys: the tool prints none, and nothing of a secret key's form gets through here either. */
export const withoutSecretKeys = (line) => String(line).replace(/S[A-Z2-7]{55}/g, '(a secret key, not shown)');

/** A stop with a sentence for the person, and the exit code that goes with it. */
class Stop extends Error {
  constructor(sentence, code) {
    super(sentence);
    this.code = code;
  }
}
const stop = (sentence, code = 1) => { throw new Stop(sentence, code); };

/**
 * Where a checkout's setup lies: `records` and the `sendRecord` in it, `keys`, and the tool's `state` directory in that.
 * `keys` and `state` are whole real paths. `state` is what testnet-settings.mjs reads (readSetup, issuerSettings). It
 * makes nothing and opens no file. (Another checkout than this one is given only by the tests.)
 */
export function placesOf(root = ROOT) {
  const records = recordHomeOf(root);
  const keys = join(realpathSync(root), KEYS_FOLDER);
  return Object.freeze({ records, sendRecord: join(records, SETUP_RECORD), keys, state: join(keys, STATE_DIR_NAME) });
}

/** Whether `keys` is exactly the folder of the keys in this checkout, in a path whose every character shows. */
const isKeyFolder = (keys, checkout) =>
  [keys, checkout].every((path) => typeof path === 'string' && isAbsolute(path) && resolve(path) === path) &&
  keys === join(checkout, KEYS_FOLDER) &&
  !/[\p{C}\p{Zl}\p{Zp}]/u.test(keys);

/**
 * The lines that a person reads about the folder of the keys, for what placesOf() answered: where it is, what it holds,
 * that git ignores it, what removes the keys, and the exact line for that, for a person to copy. This command never runs
 * that line. The path stands in it as one word for a shell: in single quotes, and each single quote in the path itself
 * as '\''. For any other folder than that one of this checkout (`checkout`, its real path) there is no such line, so
 * that it can never name anything else. The README quotes these sentences.
 */
export function keyFolderSentences({ keys }, checkout = ROOT) {
  const removal = isKeyFolder(keys, checkout)
    ? [
      'This command removes nothing. When you are done with the keepsake, this line deletes the folder:',
      `  rm -r -- '${keys.replaceAll('\'', '\'\\\'\'')}'`,
    ]
    : ['This command removes nothing, and gives no line for it here: the path is not one that it can write safely for a shell. Delete the folder by hand.'];
  return [
    `The keys of this setup are in a folder inside this checkout: ${keys}`,
    'It holds the throwaway Stellar Testnet keys of this checkout\'s keepsake setup, with the record of that setup\'s transactions, and nothing else.',
    'Git ignores that folder. Deleting it, or the whole clone, removes the keys for good.',
    ...removal,
  ];
}

/**
 * The two folders, as far as they are there, and that git leaves both alone. Before anything else, for every command.
 * For the folder of the keys git itself has to have said so (placeProblem). `isIgnored` reads .gitignore where git cannot
 * answer, which is enough for the folder of the counts: it holds no key.
 */
function checkPlaces({ records, keys }, checkout, isIgnored, git) {
  for (const folder of [records, keys]) if (!isIgnored(folder)) stop(`Git does not ignore ${folder}. Nothing is written there.`, 2);
  try {
    checkPrivateFolder(records, `The folder of the send record, ${records},`);
    checkPrivateFolder(keys, `The folder of the keys, ${keys},`);
  } catch (error) {
    stop(`${error.message}. Nothing was started.`, 2);
  }
  const problem = placeProblem(checkout, git);
  if (problem) stop(problem.sentence, 2);
}

/** The ceiling that this shell names for the three transactions together, as a number, or null when it names none. */
function ceilingOf(env) {
  const given = (env[MOST_SETTING] ?? '').trim();
  if (given === '') return null;
  if (/^[1-9]\d{0,8}$/.test(given) && Number(given) <= HIGHEST_MOST_STROOPS) return Number(given);
  return stop(`${MOST_SETTING} has to be a whole number of stroops from 1 to ${HIGHEST_MOST_STROOPS}. Nothing was made or sent.`, 2);
}

/** The command line, or a stop that names the commands. */
function readCommandLine(words) {
  let read;
  try {
    read = parseArgs({ args: words, options: { yes: { type: 'boolean', default: false } }, allowPositionals: true });
  } catch {
    stop(`${USAGE}.`, 2);
  }
  const { values: { yes }, positionals: [command, number, ...more] } = read;
  const right = ['setup', 'status', 'verify', 'show'].includes(command) && more.length === 0 && (command === 'setup' || !yes);
  if (!right || (number !== undefined) !== (command === 'verify')) stop(`${USAGE}.`, 2);
  if (command === 'verify' && !/^[1-9]\d{0,9}$/.test(number)) stop('A keepsake\'s number is a whole number from 1.', 2);
  return { command, number, yes };
}

/** Asks a person at a terminal. Null when there is none, or when the terminal was closed instead of answered. */
async function askOnTerminal(question) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null;
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const closed = new Promise((tell) => { terminal.once('close', () => tell(null)); });
    return await Promise.race([terminal.question(question).catch(() => null), closed]);
  } finally {
    terminal.close();
  }
}

/**
 * The tool, its reading of its own state file, its client for reads and its reading of the program file. Loaded only now:
 * it needs the loader for TypeScript.
 */
async function loadTool() {
  try {
    const [{ main, recordedSetup, holdMostSetupStroops }, { openClient, readProgram, readRecord }] =
      await Promise.all([import('./chain/chain.mjs'), import('./chain/keyless.mjs')]);
    return { main, recordedSetup, holdMostSetupStroops, openClient, readProgram, readRecord };
  } catch (error) {
    return stop(
      `The setup tool could not be loaded (${error?.code ?? error?.name}). It needs \`npm ci\` first, \`node --import tsx\` as in the head of ` +
        'this file, and a shell in which NETWORK_PASSPHRASE, HORIZON_URL and SOROBAN_RPC_URL are not set for another network.',
      2
    );
  }
}

/** With one of these set, the Stellar library would send its calls for 127.0.0.1 through a proxy. By name only. */
function checkNoProxy(env) {
  const set = settingsRefused(env).filter((name) => /^(?:HTTP|HTTPS|ALL|NODE_USE_ENV)_PROXY$/.test(name));
  if (set.length === 0) return;
  stop(`This shell sets ${set.join(', ')}, and a proxy would stand between the setup and its relay on this computer. Start it again without that.`, 2);
}

/** What `value()` gives, or null when it cannot be had: a file that is missing or cannot be read. */
const orNull = (value) => {
  try {
    return value();
  } catch {
    return null;
  }
};

const setupIn = (dir) => orNull(() => readSetup(dir));

/** Whether something has this name, a link that leads nowhere too. */
const isThere = (path) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/**
 * The way out of the one crash that nobody can go on from, as one sentence for a person, or null when it is not that one:
 * the tool's directory is there and its state.json is not, because `keys` was ended between the two. It is said only when
 * nothing can have been sent: the send record is not there, or it counts no transaction and no request to the faucet, and
 * the records' folder holds nothing else (a collection's count or an offset's note there is of a collection that was created).
 * With anything counted, a record that cannot be read or another file there, this is another case, and nobody is told to
 * rename a folder in it. `places` is what placesOf() answered. The demo's launcher says the same sentence.
 */
export function cutShortSentence({ keys, records, sendRecord, state }) {
  if (!isThere(state) || isThere(join(state, STATE_FILE_NAME))) return null;
  const held = orNull(() => readSendRecord(sendRecord));
  if (held?.sends !== 0 || held.friendbot) return null;
  const others = isThere(records) ? orNull(() => readdirSync(records).filter((name) => name !== basename(sendRecord))) : [];
  if (others === null || others.length > 0) return null;
  const folders = [[keys, KEYS_FOLDER], [records, RECORDS_FOLDER]].filter(([path]) => isThere(path)).map(([, name]) => name);
  return (
    `Making the keys was cut short: ${KEYS_FOLDER}/${STATE_DIR_NAME} holds no ${STATE_FILE_NAME}, and nothing is recorded as sent. ` +
    `To begin again, stop this copy, rename ${folders.join(' and ')} of this checkout by hand, for example with .old at the end, ` +
    'and run `npm run keepsake:testnet -- setup`.'
  );
}

/**
 * The SHA-256 in the address text that the ledger returned (null: it returned none), beside that of the picture file in
 * this clone. Answers the line to print, and `equal`: true only when both were read and are the same. Which side is off is
 * said only by the tracked record of the picture; without it that stays open.
 */
export function compareWithPicture(uri, root = ROOT) {
  const say = (line, equal = false) => ({ line: `The picture: ${line}`, equal });
  if (uri === null) return say('nothing to compare, because the ledger returned no address text for this number.');
  const [, onLedger] = /\/sha256-([0-9a-f]{64})\/[1-9]\d*$/.exec(uri) ?? [];
  if (!onLedger) return say('NOT compared: the address text from the ledger holds no SHA-256.');
  const inClone = orNull(() => sha256Of(readFileSync(join(root, PICTURE))));
  if (!inClone) return say(`NOT compared: ${PICTURE} is not in this clone.`);
  if (onLedger === inClone) {
    return say(`equal. The address text from the ledger and ${PICTURE} in this clone have the same SHA-256, ${onLedger}.`, true);
  }
  const tracked = orNull(() => JSON.parse(readFileSync(join(root, RECORD), 'utf8')).sha256);
  const off = [
    ...(onLedger === tracked ? [] : ['the address text on the ledger']),
    ...(inClone === tracked ? [] : ['the picture file in this clone']),
  ];
  const which = tracked
    ? `What is not as in the tracked record of the picture: ${off.join(', and ')}.`
    : 'The tracked record of the picture cannot be read, so which side is right is not known.';
  return say(`DIFFERENT. On the ledger ${onLedger}, in this clone ${inClone}. ${which}`);
}

/**
 * One command. Answers its exit code. Everything in the second argument has another value only in the tests: another
 * checkout (`root`), another network (`upstream`, as openJudgeRelay takes it), the answer to the question (`ask`), the
 * tool's patience (`timing`), its record of the program (`record`) and its way to ask git (`git`), the shell's settings
 * (`env`), git's word before anything else (`isIgnored`), and what opens the relay (`open`, so that a test can see with
 * what it was opened). No option of the command line and no setting reaches them.
 */
export async function judgeSetup(argv, {
  root = ROOT, upstream = {}, print = console.log, ask = askOnTerminal, timing, record, git,
  env = process.env, isIgnored = isGitIgnored, open = openJudgeRelay,
} = {}) {
  const say = (line) => print(withoutSecretKeys(line));
  const checkout = realpathSync(root);
  let places;
  let tool;
  const useTool = async () => { tool ??= await loadTool(); };
  /** The ceiling that this start was given for the three transactions together, or null. */
  let ceiling = null;

  const again = () => {
    const there = [[places.keys, KEYS_FOLDER], [places.records, RECORDS_FOLDER]].filter(([path]) => isThere(path)).map(([, name]) => name);
    return (
      'To begin again with new keys, one more request to the faucet and three new transactions, first rename ' +
      `${there.length > 1 ? 'both folders' : 'this folder'} of this checkout by hand, for example with .old at the end: ${there.join(' and ')}`
    );
  };
  const sayKeyFolder = () => say(`\n${keyFolderSentences(places, checkout).join('\n')}`);
  /** What the send record counts so far, or a stop when it cannot be believed. */
  const countedSoFar = () => {
    try {
      return readSendRecord(places.sendRecord);
    } catch (error) {
      return stop(`${error.message} (${places.sendRecord}). Nothing more is sent.`, 2);
    }
  };

  /** The file that counts a collection's keepsakes: the one that the demo's relay is started on (mintRecordOf). */
  const countOf = (collection) => join(places.records, basename(mintRecordOf(collection)));

  /**
   * Makes that file, empty, before the collection can exist. Never in the place of another one: what an earlier start
   * made has to be a count of nothing. (That start then stopped before the creation was reserved.)
   */
  const beginCount = (collection) => {
    const file = countOf(collection);
    if (isThere(file)) {
      const counted = orNull(() => readSendRecord(file));
      if (counted?.sends === 0 && !counted.friendbot) return;
      stop(`${file} is there before the collection, and it is not an empty count. Nothing more is sent. ${again()}`, 2);
    }
    try {
      const opened = openSync(file, 'wx', 0o600);
      try {
        writeFileSync(opened, '{"version":1,"friendbot":false,"sent":[]}\n');
        fsyncSync(opened);
      } finally {
        closeSync(opened);
      }
      const folder = openSync(places.records, 'r');
      try {
        fsyncSync(folder); // with its name in the folder, too
      } finally {
        closeSync(folder);
      }
    } catch (error) {
      stop(`The count of the collection's keepsakes, ${file}, could not be made (${error?.code}). Nothing more is sent.`, 2);
    }
  };

  /** Once the creation is sent, the count has to be there. None is made then: it would begin at 0 whatever was minted. */
  const countMustBeThere = (collection) => {
    const file = countOf(collection);
    if (!isThere(file)) {
      stop(
        `The creation of the collection was sent, and the file that counts its keepsakes is not there: ${file}. No new one is made, because ` +
          `it would forget what was minted. Nothing more is sent. If you moved the file, put it back. ${again()}`,
        2
      );
    }
    try {
      readSendRecord(file);
    } catch (error) {
      stop(`${error.message} (${file}). Nothing more is sent.`, 2);
    }
  };

  /**
   * What this checkout's setup records, as the tool believes it (recordedSetup in chain.mjs), and `held`, what the send
   * record counts. A stop when either cannot be believed, or when the creation was sent and the count is gone.
   */
  const recordedHere = () => {
    let recorded;
    try {
      recorded = tool.recordedSetup(places.state, { repository: checkout, git });
    } catch (error) {
      if (error?.name !== 'Refused') throw error;
      stop(`What is recorded of this setup is not believed (${error.code}): ${error.message} Nothing was sent by this start.`, 2);
    }
    const held = countedSoFar();
    if (recorded.steps.includes('deploy') || held.sends > STEPS.deploy.before) countMustBeThere(recorded.collection);
    return { ...recorded, held };
  };

  /**
   * The finished setup, as readSetup answers it, or null as long as a step or a look at the ledger is still to come. The
   * words "succeeded" and "same" in the state file are not enough for it: the tool and readSetup have both held each
   * transaction against its own bytes by then. A stop when the send record does not count these three.
   */
  const finishedSetup = () => {
    const { held } = recordedHere();
    const done = setupIn(places.state);
    if (done && !done.isAllSent(held)) {
      stop(
        `${places.sendRecord} does not count the three transactions of the setup in ${places.keys} and its one request to the faucet, so this ` +
          `setup is not taken for finished. Nothing more is sent. If you moved the file, put it back. ${again()}`,
        2
      );
    }
    return done;
  };

  /** The way to the ledger, with one step's own bounds. Whoever opens it closes it. */
  const openRelay = async (bounds) => {
    try {
      return await open({ sendRecord: places.sendRecord, ...bounds, ...upstream });
    } catch (error) {
      return stop(`The relay on this computer did not open: ${error.message}. Nothing was sent through it.`, 2);
    }
  };

  /**
   * An interruption (INTERRUPTIONS) while `setup` makes something. It ends no step: one that sends would leave an outcome
   * unknown. It is remembered, and no further step is begun. A second one changes nothing more and gets a short answer,
   * also because npm passes a signal on to what it runs, so that one Ctrl-C can arrive here twice.
   */
  let interrupted = false;
  const noteInterruption = () => {
    say(
      interrupted
        ? 'Noted already. Please wait until this step has ended.'
        : 'Noted. This step ends by itself, within about six minutes at most, and no other is begun after it. Ended now, it could leave an outcome unknown.'
    );
    interrupted = true;
  };
  const stopIfInterrupted = () => {
    if (!interrupted) return;
    stop(
      'The setup was interrupted, so nothing more is sent. Start `setup` again to go on: it begins where this start stopped, and nothing ' +
        `that was sent is sent again. What was sent so far is counted in ${RECORDS_FOLDER}/${SETUP_RECORD} of this checkout.`
    );
  };
  /** What `run` gives, with an interruption remembered while it runs, instead of ending this process in the middle. */
  const toItsEnd = async (run) => {
    for (const signal of INTERRUPTIONS) process.on(signal, noteInterruption);
    try {
      return await run();
    } finally {
      for (const signal of INTERRUPTIONS) process.off(signal, noteInterruption);
    }
  };

  /**
   * The ceiling that a person just confirmed for a setup that was begun before is in its record before anything else is
   * done, so that it holds for every later start, whatever becomes of this one. (A new setup gets it with its keys.)
   */
  const holdTheCeiling = async () => {
    if (ceiling === null) return;
    try {
      await toItsEnd(() => tool.holdMostSetupStroops(places.state, ceiling, { repository: checkout, git }));
    } catch (error) {
      if (error?.name !== 'Refused') throw error;
      const lock = error.code === 'locked' ? ` The file it means is ${join(places.state, 'lock')}.` : '';
      stop(
        `The ceiling could not be written into the record of this setup (${error.code}): ${error.message}${lock} Nothing was sent by this start.`,
        2
      );
    }
  };

  /**
   * One command of the tool, with the lines it printed. `bounds` opens the relay for it, and only for as long as it
   * runs. Nothing here ends it early: the tool ends by itself, and knows then what became of what it sent. `bank` is the
   * key pair of the bank account, for `fund` alone.
   */
  const runTool = async (wordsFor, bounds = null, bank = null) => {
    const lines = [];
    const relay = bounds ? await openRelay(bounds) : null;
    try {
      if (bounds?.mostSends > 0) stopIfInterrupted(); // it came while the relay was opening, and nothing of this step was sent
      const code = await tool.main(wordsFor(relay?.url), {
        env: { PASS_NFT_TESTNET_APPROVAL: APPROVAL },
        timing,
        record,
        repository: checkout,
        git,
        ...(bank ? { newBank: () => bank } : {}),
        print: (line) => {
          lines.push(String(line));
          say(line);
        },
      });
      const { refused, why } = relay?.counts() ?? {};
      if (refused > 0) say(`The relay on this computer refused ${refused} of this step's requests (${why.join(', ')}).`);
      return { code, lines };
    } finally {
      await relay?.close();
    }
  };

  /**
   * What the relay may pass for a step that sends, after everything that has to be right before it: the transactions from
   * the one account that signs this step (`bank`, or the issuer), of this step's own kind and not one that is recorded
   * already, and the bids of the ones before it plus the most that this one may bid. `fund` alone may ask the faucet, and
   * for the bank alone. The tool never sends one a second time (signAndSend in chain.mjs), so a repeat is not its own.
   */
  const boundsOfSending = (name, bank) => {
    const { sends, before, friendbot } = STEPS[name];
    const { held, collection, issuer, steps, bidStroops, countedStroops, mostSetupStroops } = recordedHere();
    // The send record and the tool's own record have to tell the same story, or one of them is not this setup's.
    if (held.sends !== before || held.friendbot !== (before > 0)) {
      stop(
        `${places.sendRecord} counts ${held.sends} transactions, and ${name} is the one after exactly ${before}. ` +
          `It does not belong to the setup in ${places.keys}, so nothing is sent. ${again()}`,
        2
      );
    }
    if (held.sent.some((one, index) => one.bidStroops !== bidStroops[index])) {
      stop(
        `${places.sendRecord} counts other fees than the setup in ${places.keys} records for its transactions. ` +
          `It does not belong to that setup, so nothing is sent. ${again()}`,
        2
      );
    }
    if (name === 'deploy' && !steps.includes('deploy')) beginCount(collection);
    // The tool refuses a higher fee before it signs. The relay is told the same number, as a second lock.
    const left = Math.max(0, Math.min(mostSetupStroops ?? Infinity, ceiling ?? Infinity) - countedStroops);
    const mostHere = name === 'fund' ? BANK_FEE_STROOPS : Math.min(Number(MAX_FEE_STROOPS), left);
    return {
      mostSends: before + sends,
      mayAskFriendbot: friendbot,
      recordMustBeThere: before > 0, // from the second transaction on, a new record would be a wrong one
      mostBidStroops: bidStroops.reduce((sum, bid) => sum + bid, 0) + mostHere,
      intended: {
        signers: [bank ? bank.publicKey() : issuer], friendbot: bank ? bank.publicKey() : null, contract: null, call: null,
        step: name, mayRepeat: false,
      },
    };
  };

  /** One step of the table, by its own words. The tool's state directory stands in the place of the sandbox's. */
  const runStep = (name, values) => {
    const { takes, rpc, sends } = STEPS[name];
    say(`\n${name}: ${SAYS[name]}`);
    const bank = name === 'fund' ? Keypair.random() : null; // its secret half is in this process's memory only, and `fund` signs once
    const reading = rpc ? { mostSends: 0, mayAskFriendbot: false } : null;
    const bounds = sends > 0 ? boundsOfSending(name, bank) : reading;
    const given = valuesOf(name, Object.fromEntries(takes.map((key) => [key, values[key]])));
    const wordsFor = (url) => {
      const words = toolWords(name, given, { url, wasm: join(root, PROGRAM) });
      words[words.indexOf('--state') + 1] = places.state;
      if (name === 'upload') words.push('--again-if-there'); // `explain` has said what that means
      if (ceiling !== null && HELD_TO_THE_CEILING.includes(name)) words.push('--most-setup-stroops', String(ceiling));
      return words;
    };
    return runTool(wordsFor, bounds, bank);
  };

  /**
   * The same, and a stop with a sentence of this command's own unless it ended with 0. After an interruption it is not
   * begun. The one look at an unknown outcome below is made all the same: it only reads, and belongs to the step before it.
   */
  const mustRun = async (name, values) => {
    stopIfInterrupted();
    const { code, lines } = await runStep(name, values);
    const printed = (start) => lines.some((line) => line.startsWith(start));
    if (code === 0) return lines;
    if (code === 3 && name !== 'reconcile') await runStep('reconcile', values);
    if (code === 3) {
      stop(
        'What became of the last transaction was not known when that step ended. Nothing is sent a second time. Wait a minute and start ' +
          '`setup` again: it looks once more, and goes on only if the transaction succeeded.',
        3
      );
    }
    if (printed('REFUSED (locked)')) stop(`The file it means is ${join(places.state, 'lock')}.`, code);
    return stop(
      `The step ${name} did not end as planned, and the tool's own line above says why. Nothing is repeated by itself. ` +
        '`setup` can be started again: it goes on only where the record allows it.',
      code
    );
  };

  /** The step that the tool's own record allows next, or null when all three are done and read back. */
  const nextStep = async (values) => {
    for (let looked = false; ; looked = true) {
      const last = (await mustRun('status', values)).at(-1) ?? '';
      const [, next] = /the next submission is `(fund|upload|deploy)`\.$/.exec(last) ?? [];
      if (next) return next;
      if (finishedSetup()) return null;
      if (looked || last.includes('nothing more can be submitted')) stop(`This setup cannot go on: the last line above says why. ${again()}`);
      await mustRun('reconcile', values); // an open outcome, or accounts or a contract not read back yet: one look, reads only
    }
  };

  /**
   * Says whether the contract's program is on the ledger already, or stops when that cannot be read. It is asked with the
   * tool's own client for reads, through a relay that can send nothing. What it says is for the person: the tool looks
   * again by itself right before its upload.
   */
  const sayWhetherProgramIsThere = async (openClient, programSha256) => {
    say('\nLooking on the ledger whether the contract\'s program is there already. This only reads.');
    const relay = await openRelay({ mostSends: 0, mayAskFriendbot: false });
    let there = null;
    try {
      const client = openClient(new URL(relay.url), new Set(['getNetwork', 'getLedgerEntries']));
      const { passphrase } = await client.getNetwork();
      const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(programSha256, 'hex') }));
      if (passphrase === NETWORK_PASSPHRASE && !relay.counts().stopped) there = (await client.getLedgerEntries(key)).entries.length > 0;
    } catch { /* said below, without the library's own words */ }
    const { stopped } = relay.counts();
    await relay.close();
    if (stopped) stop(`The network does not report protocol ${PROTOCOL}, the only one this setup was reviewed for. Nothing was made or sent by this start.`);
    if (there === null) {
      stop('Nothing that answers as Stellar Testnet could be read just now. Nothing was made or sent by this start. Try again in a few minutes.');
    }
    say(
      there
        ? 'The program is on this ledger already, because somebody uploaded the very same file before. Transaction 2 will be a second upload of ' +
          'that file, from your own issuer account: the setup needs an upload of its own on record, and the ledger keeps one copy.'
        : 'The program is not on this ledger yet. Transaction 2 will put it there.'
    );
  };

  /** The values, or a stop before anything exists: the picture that the address text names, and the program. */
  const readyValues = ({ readProgram, readRecord }) => {
    const picture = recordedArtwork(root);
    const missing = {
      no_record: `the tracked record of the keepsake's picture, ${RECORD}, is missing or not in its form`,
      no_picture: `the keepsake's picture, ${PICTURE}, is not in this checkout`,
      other_picture: `${PICTURE} is not the picture in the tracked record`,
    }[picture.reason];
    if (!picture.sha256) stop(`The collection's address text holds the picture's SHA-256 for good, and ${missing}. Nothing was made or sent.`, 2);
    let program;
    try {
      program = readProgram(join(root, PROGRAM), record ?? readRecord());
    } catch (error) {
      stop(`The contract's program, ${PROGRAM}: ${error.message} Nothing was made or sent.`, 2);
    }
    const values = Object.freeze({
      name: COLLECTION_NAME, symbol: COLLECTION_SYMBOL, 'base-uri': baseUriFor(picture.sha256),
      'budget-stroops': BUDGET_STROOPS, 'max-fee-stroops': MAX_FEE_STROOPS,
    });
    return { values, programSha256: program.sha256 };
  };

  /** `most` is the lowest ceiling that is named or recorded for the three transactions together, or Infinity. */
  const explain = (values, goesOn, most) => {
    say('This makes a keepsake collection of your own on Stellar TESTNET, the public test network. Test XLM is worth nothing.');
    say('What is sent, each once. All of it is public there and permanent for as long as that network keeps its history:');
    say('  - one request to the faucet (Friendbot), which creates a bank account for this setup alone;');
    say('  - transaction 1, from that bank account: it creates the issuer account with exactly the budget of');
    say(`    ${xlm(Number(values['budget-stroops']))} and the 1 test XLM that stays locked as its minimum,`);
    say('    and one more account with only that minimum;');
    say('  - transaction 2, from the issuer: the upload of the contract\'s program;');
    say('  - transaction 3, from the issuer: the creation of the collection.');
    say('The issuer account is born with that budget and cannot spend more, because it holds no more (unless somebody pays into it).');
    if (most !== Infinity) {
      say(`The three transactions together may cost at most ${most} stroops (${xlm(most)}).`);
      say('A step that could cost more than what the ones before it leave of that is not sent.');
      say('From your yes on, that is in the record of this setup and holds for every later start of it. Nothing raises it.');
    }
    say('Three values are written into the collection and can never be changed:');
    say(`  name          ${values.name}`);
    say(`  symbol        ${values.symbol}`);
    say(`  address text  ${values['base-uri']}<number>`);
    say('The keys are throwaway keys, made on this computer and kept inside this checkout, in a folder that git ignores:');
    say(`  ${places.keys}`);
    say(`Never use them for anything of value, on any network. What was sent is counted in ${RECORDS_FOLDER} of this checkout.`);
    if (goesOn) say('A setup was begun here before. It goes on where it stopped, and nothing that was sent is sent again.');
  };

  /** The public facts of a finished setup. readSetup has checked the state file, which holds no key. */
  const showSetup = ({ settings, collection, budgetStroops, countedStroops }) => {
    const { actions } = JSON.parse(readFileSync(join(places.state, STATE_FILE_NAME), 'utf8'));
    say('\nYour keepsake collection on Stellar Testnet:');
    say(`  Network      Stellar Testnet (${NETWORK_PASSPHRASE})`);
    say(`  Collection   ${collection}`);
    say(`               ${EXPLORER}/contract/${collection}`);
    say(`  Issuer       ${settings.issuer}`);
    say(`               ${EXPLORER}/account/${settings.issuer}`);
    say(`  Program      SHA-256 ${settings.wasmSha256}`);
    for (const { step, hash } of actions) {
      if (!/^[0-9a-f]{64}$/.test(hash)) continue; // nothing of another form is shown or linked
      say(`  ${step.padEnd(12)} transaction ${hash}`);
      say(`               ${EXPLORER}/tx/${hash}`);
    }
    say(`  Fees         ${countedStroops} stroops (${xlm(countedStroops)}) counted, of a budget of ${budgetStroops} (${xlm(budgetStroops)})`);
    say(`Next: ${NEXT_COMMAND}`);
    sayKeyFolder();
  };

  /** Everything that `setup` makes and sends, after the yes: all steps that are still to come, in their one order. */
  const makeIt = async (values, begun) => {
    if (!begun) await mustRun('keys', values); // the tool asks git about the folder of the keys, and then makes it itself
    if (!isThere(places.records)) ensurePrivateDir(places.records); // after that, so that a refusal there leaves nothing behind
    // The tool prints what is recorded for good. A setup that was begun with other values is not gone on with.
    const plan = await mustRun('plan', values);
    const permanent = { base_uri: values['base-uri'], name: values.name, symbol: values.symbol };
    if (!Object.entries(permanent).every(([name, value]) => plan.includes(`  ${name}: ${JSON.stringify(value)}`))) {
      stop(`This setup was begun with other permanent values than this checkout gives now (another picture, for example), so it stops here. ${again()}`);
    }

    const next = await nextStep(values);
    if (next === 'fund') await mustRun('preflight', values); // before the faucet's one request is used up
    const sending = ['fund', 'upload', 'deploy'];
    for (const name of next ? sending.slice(sending.indexOf(next)) : []) await mustRun(name, values);

    const done = finishedSetup();
    if (!done) stop('All three transactions were made, but the setup does not read as finished. Start `setup` again: it only reads then.');
    say('\nThe setup is finished. The lines "Settings for the server" above need no copying by hand.');
    showSetup(done);
    return 0;
  };

  const setup = async (yes) => {
    ceiling = ceilingOf(env);
    const begun = isThere(places.state);
    if (begun) await useTool();
    const finished = begun ? finishedSetup() : null;
    if (finished) {
      say('The setup is finished. Nothing was asked of any network and nothing was sent.');
      showSetup(finished);
      return 0;
    }
    checkNoProxy(env);
    await useTool();
    const { values, programSha256 } = readyValues(tool);
    const { held, mostSetupStroops } = begun ? recordedHere() : { held: countedSoFar(), mostSetupStroops: null };
    if (!begun && (held.sends > 0 || held.friendbot)) {
      stop(`${places.sendRecord} counts what an earlier setup sent, and that setup's keys are not in ${places.keys}. ${again()}`, 2);
    }

    explain(values, begun, Math.min(ceiling ?? Infinity, mostSetupStroops ?? Infinity));
    if (begun && yes) await holdTheCeiling(); // the yes was on the command line already
    if (held.sends <= STEPS.upload.before) await sayWhetherProgramIsThere(tool.openClient, programSha256); // the upload is still to come
    if (!yes) {
      const answer = await ask('\nType testnet to go on, anything else to stop: ');
      if (answer === null) stop('There is no terminal to ask on. Start it with --yes to say yes to the above. Nothing was made or sent.', 2);
      if (answer.trim() !== 'testnet') stop('Not confirmed. Nothing was made or sent.', 2);
      if (begun) await holdTheCeiling();
    }
    // Until here an interruption ends the command at once (but for the moment in which a ceiling is written down): this
    // start has made and sent nothing. From here on it is remembered.
    return await toItsEnd(() => makeIt(values, begun));
  };

  const mustBeBegun = () => {
    if (!isThere(places.state)) stop('There is no setup of this checkout yet. `setup` makes one.');
  };

  const show = async () => {
    mustBeBegun();
    await useTool();
    const finished = finishedSetup();
    if (!finished) {
      let why = 'The setup is not finished';
      try {
        readSetup(places.state);
      } catch (error) {
        why = error.message;
      }
      stop(`${why}. \`status\` says how far it is, and \`setup\` goes on.`);
    }
    showSetup(finished);
    return 0;
  };

  const status = async () => {
    mustBeBegun();
    await useTool();
    const { code } = await runStep('status', {});
    sayKeyFolder();
    return code;
  };

  /** 0 only for a keepsake that was issued and whose picture is equal. The tool itself ends with 0 for one never issued too. */
  const verify = async (number) => {
    mustBeBegun();
    checkNoProxy(env);
    await useTool();
    const { code, lines } = await runTool(
      (url) => ['verify', number, '--state', places.state, '--rpc-url', url],
      { mostSends: 0, mayAskFriendbot: false } // reads only: this relay can send nothing
    );
    /** A text of the ledger's, as the tool prints it: in JSON's quotes. */
    const read = (what) => {
      const [, text] = lines.map((line) => new RegExp(`^ {2}${what}: ("(?:[^"\\\\]|\\\\.)*")`).exec(line)).find(Boolean) ?? [];
      return text === undefined ? null : JSON.parse(text);
    };
    // The tool's one finding, in its own words (`verify` in keyless.mjs). No text of the ledger's can pass for it: the tool
    // prints those in quotes, further in on lines of their own. Any other words than these two count as not read.
    const finding = new RegExp(`^Token ${number} of C[A-Z2-7]{55}: (issued|never issued), read at ledger \\d+\\.$`);
    const found = lines.map((line) => finding.exec(line)?.[1]).find(Boolean);
    const { line, equal } = compareWithPicture(read('token_uri'), root);
    say(line);
    const owner = read('owner_of');
    const finished = setupIn(places.state);
    const links = [
      ...(finished ? [`the collection ${EXPLORER}/contract/${finished.collection}`] : []),
      ...(/^G[A-Z2-7]{55}$/.test(owner ?? '') ? [`the owner ${EXPLORER}/account/${owner}`] : []),
    ];
    say(`On a public explorer: ${links.join(' , ') || 'nothing to link'}`);
    const good = code === 0 && found === 'issued' && equal;
    const notGood = {
      'never issued': `Keepsake ${number} does not exist: this number was never issued in your collection.`,
      issued: `Keepsake ${number} was issued, but something about it is not equal or could not be compared. The lines above say what.`,
    }[found] ?? `Whether keepsake ${number} was issued could not be read. The lines above say why.`;
    say(good ? `Keepsake ${number} was issued, and its picture is the one in this clone.` : notGood);
    return good ? 0 : code || 1;
  };

  try {
    const { command, number, yes } = readCommandLine(argv);
    const debugging = childDebugProblem(env); // before anything is started, git too, and before any key is made or read
    if (debugging) stop(debugging.sentence, 2);
    places = placesOf(root);
    checkPlaces(places, checkout, isIgnored, git);
    const cutShort = cutShortSentence(places);
    if (cutShort) stop(cutShort, 2);
    if (command === 'setup') return await setup(yes);
    if (command === 'verify') return await verify(number);
    return command === 'status' ? await status() : await show();
  } catch (error) {
    if (error instanceof Stop) {
      say(`\nSTOPPED: ${error.message}`);
      return error.code;
    }
    // Only its kind: the text of an error that nobody planned for could hold anything.
    say(`\nSTOPPED: unexpected ${error?.name ?? 'error'} ${error?.code ?? ''}. Look at \`status\` before anything else.`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  process.exitCode = await judgeSetup(process.argv.slice(2));
}
