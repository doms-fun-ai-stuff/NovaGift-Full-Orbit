#!/usr/bin/env node
// One step of the setup on Stellar Testnet: Part Two of the Testnet plan (README, "The setup"). One run is one step,
// and one step is one command of the chain tool (chain/chain.mjs, CHAIN.md), run in sandbox.sh's sandbox. Like
// first-contact.mjs this file is NOT in the sandbox; it speaks to no Docker and needs no database.
//   node scripts/pass-nft/setup-contact.mjs --step <keys|plan|preflight|fund|upload|deploy|status|reconcile>
//        --approval "<reference of the approval>" --revision <the reviewed commit, 40 digits>
//        --state-home <the private folder that holds the tool's state directory, whole path>
//        --send-record <the file that counts what is sent, whole path>
//        --state-sha256 <SHA-256 of the tool's state file as the witness last took it, 64 digits, or the word new>
//        --record-sha256 <the same of the send record>
//        the step's own values (setup-steps.mjs): keys --name --symbol --base-uri; fund --budget-stroops;
//          plan, preflight, upload and deploy --max-fee-stroops; and --wasm <the program file> for plan, preflight, upload
//        for a step that speaks to the ledger (preflight, fund, upload, deploy, reconcile) also
//          --roots-sha256 <the root file's SHA-256, 64 digits> --relay-log <a new file for the relay's own log, whole path>
//          --sends <the most that the send record allows, 3 at most>
// It is started from a shell that holds nothing but PATH and HOME (bin/contact-block.sh does that), and refuses any other.
// What it does, in order:
//   1 checks its own start and this checkout, exactly as first-contact.mjs does (the reviewed commit and nothing
//     changed, the isolated branch, no remote, .rig private), and the step's values against their forms;
//   2 checks the state folder: a real folder of this user's own with mode 700, named by its whole real path, outside
//     this checkout. It holds the pilot's two disposable keys. sandbox.sh shows the folder to the tool, and the tool
//     alone writes it. Of its files this command reads one, the state file, which holds no key, and only to take its
//     SHA-256; it never opens a key file;
//   3 takes the name by which a run of this checkout is known, so that no rig run starts beside it, and the setup's
//     lock, a file made beside the send record that is there as long as this command runs: a second step, started
//     from this checkout or any other, stops at it. A lock that a run left behind stops every later step until a
//     person has looked;
//     then compares the two histories with what their witness gave: the state file and the send record each have to
//     be exactly the bytes whose SHA-256 was given, or not be there when the word was `new`. The witness is whoever
//     took both sums after the step before, from outside and by their own reading. A history that is missing, put
//     back or changed stops the step here. Only `keys` begins: for it both words are `new`, and the state folder and
//     the send record's folder hold nothing at all;
//   4 for a step that speaks to the ledger: draws the run's ticket, makes the relay's own log as a new file, and opens
//     the relay in its send mode (reads-relay.mjs) with THIS step's bound: how many transactions it may send (one for
//     fund, upload and deploy; none for the others), its one place among the sends (fund only on a record that
//     counts none, upload one, deploy two) and whether it may ask Friendbot (fund only, once for a record).
//     The relay counts every send in the send record before it leaves, across runs; the record's number can only be
//     lowered. The record and the relay's log lie outside this checkout and outside the state folder, so nothing in
//     the sandbox can reach them. A step that needs no ledger (keys, plan, status) gets no relay and no ticket: the
//     sandbox then has no way out at all;
//   5 puts a copy of the program where the sandbox can read it, when the step needs it, and starts sandbox.sh with
//     setup-inside.mjs. The ticket goes to that program through its standard input and nowhere else. When the relay
//     stops the run it passes nothing more, and the tool is LEFT TO END BY ITSELF: it does when its patience with an
//     outcome is over (240 seconds), says that the outcome is not known, and gives back its own lock in the state
//     directory, so that `reconcile` can follow. (Ending it at once left that lock behind: the first rehearsal showed
//     it.) Only this command's clock, or a signal, ends the sandbox from outside. The tool's lock then stays, and
//     every later step is refused until a person has seen that no process of the setup runs and has removed the file
//     `lock` in the state directory by hand. What a step had sent by then is in the tool's own record;
//   6 closes the relay, removes the copy IT made, gives the name back, takes both sums again and prints them (the
//     witness compares them with its own), and removes its lock;
//   7 ends with 0 only when all of the run was as planned (verdictOfStep below), and names each thing that was not.
// It makes no key and reads none. It removes nothing that it did not make.
// Every step needs its approval and a slot. The rehearsal (setup-rehearsal.mjs) runs all of it with no network.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ROOT } from '../rig/lib/config.mjs';
import {
  checkCheckout, checkStart, makeCopy, nameIsOurs, openRelayLog, readProgram, removeCopy, takeRunName,
} from './first-contact.mjs';
import { LIMITS, RPC_SOCKET_FILE, openReadsRelay } from './reads-relay.mjs';
import { FORMS, MOST_SETUP_SENDS, PROTOCOL, STATE_DIR_NAME, STATE_FILE_NAME, STEPS, stepOf, valuesOf } from './setup-steps.mjs';

const BASH = '/usr/bin/bash';
/**
 * The sandbox is ended after this, whatever it is doing. The longest step is fund: Friendbot's answer (30 seconds at
 * most), the wait for the bank account (60), and the tool's patience with an outcome (240, TIMING in chain.mjs). A
 * tool that the relay has stopped serving ends by itself within that patience, so within this time too.
 */
const SANDBOX_SECONDS = 420;
/**
 * The relay's bounds for one step, and the listener's inside. The relay stays open longer than the sandbox may live,
 * so it is never the relay's clock that ends a step. While the tool waits for an outcome it asks every two seconds.
 * The tool asks one thing after the other, but a connection that has had its answer is still counted until it is
 * closed, so eight at once are allowed where a first contact has four.
 */
export const SETUP_LIMITS = Object.freeze({ ...LIMITS, calls: 240, seconds: 480, connections: 8, friendbotMs: 25_000 });
const say = (text) => console.log(`outside · ${text}`);
const stop = (why) => { throw new Error(`${why}. Nothing is started`); };

const wholePath = (text) => typeof text === 'string' && isAbsolute(text) && normalize(text) === text && !text.endsWith('/');
/** Whether `path` is `folder` or lies in it. Both are whole real paths. */
const within = (path, folder) => `${path}/`.startsWith(`${folder}/`);

/** A real folder of this user's own that nobody else can open, named by its whole real path. */
function privateFolder(folder, what) {
  const found = lstatSync(folder, { throwIfNoEntry: false });
  if (!found?.isDirectory() || found.uid !== process.getuid() || (found.mode & 0o777) !== 0o700) {
    stop(`${what} is not a real folder of this user's own with mode 700 (it is missing, a link, another user's, or open to others)`);
  }
  if (realpathSync(folder) !== folder) stop(`${what} is not named by its whole real path`);
}

/**
 * The folder that holds the tool's state directory: private, and no part of this checkout, which the sandbox shows
 * whole. Nothing in it is opened here. (Another `root` is given only by setup-contact.test.mjs.)
 */
export function checkStateHome(folder, root = ROOT) {
  if (!wholePath(folder)) stop('--state-home is the whole path of a folder');
  privateFolder(folder, 'The folder of --state-home');
  if (within(folder, realpathSync(root))) stop('--state-home lies in this checkout');
  return folder;
}

/**
 * Where the sends are counted. The relay makes the file, or reads and checks it (reads-relay.mjs); here only its
 * place is judged: a private folder that the sandbox cannot see, so neither this checkout nor the state folder.
 */
export function checkSendRecord(file, stateHome, root = ROOT) {
  if (!wholePath(file)) stop('--send-record is the whole path of a file');
  const folder = dirname(file);
  privateFolder(folder, 'The folder of --send-record');
  if (within(folder, realpathSync(root)) || within(folder, stateHome) || within(stateHome, folder)) {
    stop('--send-record lies in this checkout, or in or around the state folder, which the sandbox can see');
  }
  return file;
}

/** A history that is not there yet, as its witness says it. */
const NEW = 'new';
const WITNESS_BYTES = 1024 * 1024; // far above what a state file or a send record of three sends can be
const isWitness = (text) => typeof text === 'string' && (text === NEW || /^[0-9a-f]{64}$/.test(text));

/**
 * What a witness would say of this file now: the word `new` when nothing is under its name, otherwise the SHA-256 of
 * its bytes. Anything that is not a plain file of this user's own (a link, a folder, a file too large to be one of
 * the two) is an error, and so is a state directory that is a link. An error here names no path.
 */
export function witnessOf(file) {
  const folder = lstatSync(dirname(file), { throwIfNoEntry: false });
  if (folder === undefined) return NEW;
  if (!folder.isDirectory()) throw new Error('what should be its folder is a link or no folder');
  if (lstatSync(file, { throwIfNoEntry: false }) === undefined) return NEW;
  let handle;
  try {
    handle = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    throw new Error(`it is a link or cannot be opened (${error.code})`);
  }
  try {
    const is = fstatSync(handle);
    if (!is.isFile() || is.uid !== process.getuid() || is.size > WITNESS_BYTES) throw new Error('it is no plain file of this user\'s own, or too large');
    return createHash('sha256').update(readFileSync(handle)).digest('hex');
  } finally {
    closeSync(handle);
  }
}

/** The state file in the state folder: the one file of the tool's that holds no key. */
export const stateFileIn = (stateHome) => join(stateHome, STATE_DIR_NAME, STATE_FILE_NAME);

/**
 * Compares the two histories with what the witness gave, before anything of the step is started. `keys` begins both:
 * nothing may be there. Every other step goes on from a state that exists.
 */
export function checkWitness({ name, stateHome, sendRecord, lock, stateSha256, recordSha256 }) {
  const histories = [['The state file', stateFileIn(stateHome), stateSha256], ['The send record', sendRecord, recordSha256]];
  if (name === 'keys') {
    if (stateSha256 !== NEW || recordSha256 !== NEW) stop('The step keys begins the setup: both witness words are `new`');
    const left = [...readdirSync(stateHome), ...readdirSync(dirname(sendRecord)).filter((entry) => entry !== basename(lock))];
    if (left.length > 0) stop('The step keys begins the setup, and the state folder or the send record\'s folder holds something already');
  } else if (stateSha256 === NEW) {
    stop(`The step ${name} goes on from a state: only keys takes the word \`new\` for it`);
  }
  for (const [what, file, given] of histories) {
    let found;
    try {
      found = witnessOf(file);
    } catch (error) {
      stop(`${what} cannot be witnessed: ${error.message}`);
    }
    if (found === given) continue;
    if (given === NEW) stop(`${what} is there, and its witness says that it is not there yet`);
    stop(`${what} is ${found === NEW ? 'not there' : 'not the bytes that its witness took: its SHA-256 is another'}`);
  }
}

/**
 * The setup's lock: a new file beside the send record, made only when nothing is under its name. It says which process
 * made it and when. Answers the function that removes it, which removes only a file that still says exactly that: a
 * file's number can be given to the next file under the same name, its words cannot.
 * (`whose` and `what` are other words only for the run of the app's mints, which locks its own record the same way.)
 */
export function takeLock(lock, whose = 'The setup\'s lock', what = 'a step of the setup') {
  let handle;
  try {
    handle = openSync(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') stop(`${whose} cannot be made (${error.code})`);
    stop(`${whose} is there: ${what} runs now, from this checkout or another, or one ended without tidying. A person looks at what it left before the lock is removed by hand`);
  }
  const words = `${process.pid} ${new Date().toISOString()} ${randomBytes(8).toString('hex')}\n`;
  try {
    writeSync(handle, words);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  return () => {
    let found = null;
    try {
      const again = openSync(lock, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (fstatSync(again).isFile()) found = readFileSync(again, 'utf8');
      } finally {
        closeSync(again);
      }
    } catch { /* nothing under its name, or something that is no file: said below */ }
    if (found !== words) throw new Error('what is under its name is not the file that this run made, and is left as it is');
    unlinkSync(lock);
  };
}

/**
 * What the command ends with, and why not with 0. It is 0 only when every one of these held: the sandbox ended by
 * itself with 0, nobody asked it to end, and the tidying was complete; and, for a step that had a relay: the relay
 * did not stop the run, refused nothing, left no call unanswered or out when it closed, and wrote every line of its
 * own log. Otherwise it is the sandbox's own code (the tool's: 1 stopped or failed, 2 refused by a guard, 3 an
 * outcome is not known), or 1 when that was 0. A value that is missing here counts as not held.
 * How many calls a step makes is not fixed, so no number of them is asked for: the tool's own 0 says that it read
 * and sent what the step needed, and the send record says what was sent.
 */
export function verdictOfStep({ code, asked, withRelay, stoppedBy, counts, unrecorded, tidied }) {
  const why = [
    [code === 0, 'the sandbox did not end with 0'],
    [asked === false, 'the sandbox, or this command, was asked to end'],
    [tidied === true, 'the tidying was not complete'],
    ...(withRelay === false ? [] : [
      [withRelay === true, 'it is not known whether a relay was open'],
      [stoppedBy === null, 'the relay stopped the run'],
      [counts?.refused === 0, 'the relay refused something'],
      [counts?.unanswered === 0, 'a call was not answered'],
      [counts?.cancelled === 0, 'a call was still out when the relay closed'],
      [unrecorded === 0, 'a line of the relay\'s own log was not written'],
    ]),
  ].filter(([held]) => !held).map(([, what]) => what);
  if (why.length === 0) return { code: 0, why };
  return { code: Number.isSafeInteger(code) && code !== 0 ? code : 1, why };
}

/**
 * One step. Answers what the command ends with (verdictOfStep). `seam` has values only in the rehearsal
 * (setup-rehearsal.mjs), which puts a stand-in on this machine in the place of the network: no option of the command
 * line below and no setting of the environment reaches it. Its `patienceMs` is not the relay's: it is handed to the
 * program inside as the tool's patience with an outcome, so that a rehearsed failure does not take four minutes. `heard` is filled for a caller that wants more than the
 * code: the sandbox's own code (`sandbox`; 1 when it was killed), whether it was ended from outside, the relay's four
 * counts and the word by which it stopped the run or null (both only when a relay was open), how many lines and
 * digests the relay's own log did not take, and whether every step of the tidying was done.
 */
export async function setupStep(
  { step: name, approval, revision, stateHome, wasm, rootsSha256, relayLog, sendRecord, sends, stateSha256, recordSha256, ...given },
  seam = {}, heard = {}
) {
  const step = stepOf(name);
  if (typeof approval !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 .,:;#()/-]{2,119}$/.test(approval)) {
    stop('--approval is the reference of the approval for this step: 3 to 120 letters, digits, spaces and . , : ; # ( ) / -');
  }
  if (typeof revision !== 'string' || !/^[0-9a-f]{40}$/.test(revision)) stop('--revision is the reviewed commit, all 40 digits');
  let values;
  try {
    values = valuesOf(name, given);
  } catch (error) {
    stop(error.message);
  }
  if (step.wasm ? typeof wasm !== 'string' || wasm === '' : wasm !== undefined) stop(`The step ${name} ${step.wasm ? 'needs' : 'does not take'} --wasm, the program file`);
  if (step.rpc) {
    if (typeof rootsSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(rootsSha256)) stop('--roots-sha256 is the SHA-256 of this system\'s root file, all 64 digits');
    if (!wholePath(relayLog)) stop('--relay-log is the whole path of a new file');
    if (typeof sends !== 'string' || !/^[1-9]$/.test(sends) || Number(sends) > MOST_SETUP_SENDS) {
      stop(`--sends is the most transactions the send record allows, 1 to ${MOST_SETUP_SENDS}`);
    }
  } else if ([rootsSha256, relayLog, sends].some((value) => value !== undefined)) {
    stop(`The step ${name} speaks to no ledger: it takes none of --roots-sha256, --relay-log and --sends`);
  }
  if (!isWitness(stateSha256) || !isWitness(recordSha256)) {
    stop('--state-sha256 and --record-sha256 are what the witness last took of the state file and of the send record: 64 digits each, or the word new');
  }
  checkStart();
  process.umask(0o077);
  checkCheckout(revision);
  checkStateHome(stateHome);
  checkSendRecord(sendRecord, stateHome);
  if (step.rpc && within(dirname(relayLog), stateHome)) stop('--relay-log lies in the state folder, which the sandbox can see');
  const program = step.wasm ? readProgram(wasm) : null;
  const lock = `${sendRecord}.lock`;

  let taken; // the listener on the run's name, and what the system said about its socket file
  let unlock; // removes the setup's lock, when this run made it
  let kept; // the relay's own log
  let relay;
  let copy = null; // the copy this invocation made, and what it is known by
  let child;
  let asked = false;
  let stoppedBy = null; // the relay's word, when it stopped the run
  let code = 1; // the sandbox's own
  const end = () => { asked = true; child?.kill('SIGKILL'); };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.on(signal, end);
  try {
    taken = await takeRunName();
    unlock = takeLock(lock);
    // Under the lock: the two histories are what their witness took, or the step ends here.
    checkWitness({ name, stateHome, sendRecord, lock, stateSha256, recordSha256 });
    // What the relay knows this run's own program by. It is on no command line, in no environment and in no file, and
    // nothing prints it: the relay gets it here, and the program inside through its standard input.
    const ticket = step.rpc ? randomBytes(32).toString('hex') : null;
    const { patienceMs, ...standIn } = seam;
    if (patienceMs !== undefined && !(Number.isSafeInteger(patienceMs) && patienceMs >= 1_000 && patienceMs <= 240_000)) {
      throw new Error('A rehearsal\'s patience is a whole number of milliseconds from 1000 to 240000');
    }
    if (step.rpc) {
      const phase = standIn.phase ?? `setup-${name}`;
      kept = openRelayLog(relayLog, { revision, phase });
      relay = await openReadsRelay({
        roots: { sha256: rootsSha256 },
        limits: SETUP_LIMITS,
        ...standIn,
        phase,
        ticket,
        // This step's bound, and the record that counts across steps. A setup record may hold one request to Friendbot.
        // A step that sends has its one place among the sends: the relay opens only when the record counts exactly
        // the sends before it.
        sends: {
          file: sendRecord, most: Number(sends), run: step.sends, ...(step.sends > 0 ? { before: step.before } : {}),
          protocol: PROTOCOL, friendbotEver: true, friendbot: step.friendbot,
        },
        log: (line) => console.log(`relay · ${line}`),
        record: kept.write,
        // The sandbox is not ended for this: the relay passes nothing more, and the tool ends by itself.
        onStop: (word) => {
          stoppedBy = word;
          say(`NOTE: the relay stopped the run (${word}); it passes nothing more, and the tool is left to end by itself`);
        },
      });
    }
    if (program) copy = makeCopy(program);
    if (asked) throw new Error('Asked to end before the sandbox started');
    if (!nameIsOurs(taken)) throw new Error('The run\'s name in .rig no longer holds this run\'s socket. The sandbox is not started');
    say(step.rpc
      ? `the relay is open for the step ${name}: it may send ${step.sends} and ${step.friendbot ? 'may' : 'may not'} ask Friendbot; starting the sandbox`
      : `the step ${name} needs no ledger: no relay is open and the sandbox has no way out; starting the sandbox`);
    child = spawn(
      BASH,
      [
        'scripts/pass-nft/sandbox.sh', 'node', '--import', 'tsx', 'scripts/pass-nft/setup-inside.mjs', name, approval, ...values,
        ...(patienceMs === undefined ? [] : [`rehearsal-patience-ms=${patienceMs}`]), // a rehearsal's word, never a run's
      ],
      {
        cwd: ROOT,
        stdio: [step.rpc ? 'pipe' : 'ignore', 'inherit', 'inherit'],
        env: { PATH: process.env.PATH, HOME: process.env.HOME, PASS_NFT_STATE_HOME: stateHome },
      }
    );
    // The ticket, and the end of the input. A sandbox that ended before it read it is known by its exit.
    if (ticket !== null) child.stdin?.on('error', () => {}).end(ticket);
    // Ending the sandbox's first process ends every process in it: the kernel sees to that.
    const clock = setTimeout(() => { say(`NOTE: the sandbox was ended after ${SANDBOX_SECONDS} seconds`); end(); }, SANDBOX_SECONDS * 1000);
    code = await new Promise((ended) => child.once('error', () => ended(1)).once('exit', (exit) => ended(exit ?? 1)));
    clearTimeout(clock);
    heard.sandbox = code; // the sandbox's own, before anything else of the run is weighed
    heard.endedFromOutside = asked;
    say(`the sandbox ended with ${code}${asked ? ' (it was ended from outside)' : ''}`);
  } finally {
    for (const signal of signals) process.off(signal, end);
    // What went wrong above stays the answer. A step of the tidying that fails is named, and the verdict hears of it.
    heard.tidied = true;
    const tidy = async (failure, work) => {
      try {
        await work();
      } catch (error) {
        say(`NOTE: ${failure}: ${error.message}`);
        heard.tidied = false;
      }
    };
    await tidy('the relay was not closed', async () => {
      if (!relay) return;
      const how = await relay.close();
      if (how?.listenerClosed !== true || how.why !== 'closed') throw new Error('it did not close in the normal way: its listener was left, or it had closed by its clock before');
      if (lstatSync(RPC_SOCKET_FILE, { throwIfNoEntry: false })) throw new Error('something is under its socket name after it closed, and is left as it is');
    });
    await tidy('the program\'s copy was not removed', () => { if (copy) removeCopy(copy); });
    await tidy('the run\'s name was not given back', async () => {
      if (!taken) return;
      if (!nameIsOurs(taken)) {
        // Closing the listener removes whatever holds its name. So it is not closed: it ends with this process.
        taken.holder.unref();
        throw new Error('it no longer holds this run\'s socket, so the run did not have it to itself to the end; what is there is left as it is');
      }
      await new Promise((closed) => taken.holder.close(closed));
    });
    await tidy('the relay\'s own log was not closed', () => kept?.close());
    // What a witness finds now. It is printed for comparison only: the witness takes both sums by its own reading.
    await tidy('the two histories could not be read at the end', () => {
      heard.witness = { state: witnessOf(stateFileIn(stateHome)), record: witnessOf(sendRecord) };
      say(`at the end of this step: the state file ${heard.witness.state}, the send record ${heard.witness.record}`);
    });
    await tidy('the setup\'s lock was not removed', () => unlock?.());
    heard.withRelay = Boolean(relay);
    if (relay) {
      const { passed, refused, unanswered, cancelled } = relay.counts;
      heard.relay = { passed, refused, unanswered, cancelled };
      heard.unrecorded = relay.evidence.failed;
      say(`the relay: ${passed} passed and answered, ${unanswered} passed and not answered, ${cancelled} cancelled when it closed, ${refused} refused`);
      if (heard.unrecorded !== 0) say(`the relay: ${heard.unrecorded} lines or digests are missing in its own log`);
    }
    heard.stoppedBy = stoppedBy;
  }
  // Whatever the sandbox ended with: 0 is said only of a run that was as planned in every one of these. A step that
  // was to have a relay and never opened one did not get this far.
  const verdict = verdictOfStep({
    code, asked, withRelay: step.rpc, stoppedBy, counts: heard.relay, unrecorded: heard.unrecorded, tidied: heard.tidied,
  });
  for (const why of verdict.why) say(`NOTE: ${why}`);
  return verdict.code;
}

/**
 * The words of the command line, as what setupStep takes. An option that is not one of these, an option given twice,
 * a word that belongs to no option and an option without its value are errors. (The rehearsal reads its steps' words
 * through this too, so that what it rehearses is what a command line gives.)
 */
export function readCommandLine(words) {
  const names = [
    'step', 'approval', 'revision', 'state-home', 'wasm', 'roots-sha256', 'relay-log', 'send-record', 'sends',
    'state-sha256', 'record-sha256', ...Object.keys(FORMS),
  ];
  for (const name of names) {
    if (words.filter((word) => word === `--${name}` || word.startsWith(`--${name}=`)).length > 1) stop(`--${name} is given more than once`);
  }
  let values;
  try {
    ({ values } = parseArgs({ args: words, options: Object.fromEntries(names.map((name) => [name, { type: 'string' }])), allowPositionals: false, strict: true }));
  } catch (error) {
    stop(`The command line is not as the head of this file says (${error.code ?? 'not read'})`);
  }
  const {
    step, approval, revision, wasm, sends, 'state-home': stateHome, 'roots-sha256': rootsSha256, 'relay-log': relayLog,
    'send-record': sendRecord, 'state-sha256': stateSha256, 'record-sha256': recordSha256, ...given
  } = values;
  if (!Object.hasOwn(STEPS, step ?? '')) stop(`--step is one of ${Object.keys(STEPS).join(', ')}`);
  return { step, approval, revision, stateHome, wasm, rootsSha256, relayLog, sendRecord, sends, stateSha256, recordSha256, ...given };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    process.exitCode = await setupStep(readCommandLine(process.argv.slice(2)));
  } catch (error) {
    console.error(`outside · STOPPED: ${error.message}`);
    process.exitCode = 1;
  }
}
