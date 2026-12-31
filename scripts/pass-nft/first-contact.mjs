#!/usr/bin/env node
// The read-only first contact with Stellar Testnet: Part One of the Testnet plan (README, "The first contact").
// Like outside.mjs it is NOT in the sandbox. It speaks to no Docker and needs no database.
//   node scripts/pass-nft/first-contact.mjs --approval "<reference of the approval>" --revision <the reviewed commit, 40 digits>
//        --wasm <the program file> --protocol <the expected protocol> --max-fee-stroops <the plan's ceiling for the upload>
//        --roots-sha256 <the root file's SHA-256, 64 digits> --relay-log <a new file for the relay's own log, whole path>
// It is started from a shell that holds nothing but PATH and HOME (bin/contact-block.sh does that), and refuses any other.
// What it does, in order:
//   1 checks its own start (no node option, nothing in the environment but PATH and HOME, each with its one value);
//   2 checks this checkout: the reviewed commit and nothing changed, no file that the commit does not hold in the
//     folders code is loaded from, the isolated branch, no remote (git's own exit code is asked each time: sandbox.sh
//     asks branch and remote again and would take a git that fails for "no remote", so this check is the one that
//     counts); .rig a private folder of this user's own; the two files sandbox.sh needs; the program file against
//     contracts/novapass-keepsake/build-record.json;
//   3 takes the name by which a run of this checkout is known (the database's socket name in .rig), so that no rig run
//     starts beside it and it starts beside none, and asks before the sandbox starts and again at the end whether the
//     name still holds the socket it made;
//   4 draws 32 random bytes for the source address and 32 for the salt. NO KEY IS MADE: no signing key was generated
//     or is known for that address, and Part One needs none (chain/part-one.mjs). From these bytes, the program and the
//     expected protocol it works out the run's script, the exact text of each of the ten calls (part-one-script.mjs).
//     It also draws the run's ticket, without which the relay takes no request;
//   5 makes the relay's own log as a new file, opens the reads-only relay with the script and the ticket
//     (reads-relay.mjs), puts a copy of the program where the sandbox can read it, and starts sandbox.sh with
//     first-contact-inside.mjs, which runs the tool's Part One mode: reads, and one simulation. The ticket goes to that
//     program through its standard input and nowhere else. When the relay stops the run, the sandbox is ended;
//   6 closes the relay, removes the copy IT made, and gives the name back;
//   7 ends with 0 only when all of the run was as planned (verdictOf below), and names each thing that was not.
// It removes nothing that it did not make: a socket file or a copy left by a killed run stops the start and is named.
// Nothing is funded, signed or sent. It needs its own approval and a slot.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import net from 'node:net';
import { userInfo } from 'node:os';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { RIG_DIR, ROOT } from '../rig/lib/config.mjs';
import { partOneScript } from './part-one-script.mjs';
import { OFFSET, RECORD_FILE, SOCKET_FILE } from './record.mjs';
import { RPC_SOCKET_FILE, askSocket, openReadsRelay } from './reads-relay.mjs';

/** The program's copy for the sandbox: .rig is one of the three folders it can read and write. */
export const WASM_COPY = join(RIG_DIR, 'first-contact.wasm');
const BUILD_RECORD = join(ROOT, 'contracts/novapass-keepsake/build-record.json');
/** sandbox.sh shows these two files inside and does not start without them. A rig run of this checkout leaves them. */
const SANDBOX_NEEDS = [RECORD_FILE, join(RIG_DIR, `sim-${OFFSET}.env`)];
const BRANCH = 'experiment/novapass-after-hours-nft';
const GIT = '/usr/bin/git';
const BASH = '/usr/bin/bash';
/** The sandbox is ended after this, whatever it is doing. A first contact takes a few seconds. */
const SANDBOX_SECONDS = 120;
const say = (text) => console.log(`outside · ${text}`);
const stop = (why) => { throw new Error(`${why}. Nothing is started`); };

/** git's answer, only when git itself ended with 0: a git that fails says nothing, and nothing is not "no remote". */
function git(...words) {
  const done = spawnSync(GIT, ['--no-optional-locks', ...words], { cwd: ROOT, encoding: 'utf8', timeout: 20_000 });
  if (done.error || done.status !== 0 || typeof done.stdout !== 'string') stop(`git ${words[0]} gave no answer`);
  return done.stdout.trim();
}

/** The start itself: no option of node's, and an environment of exactly two names with the one value each can have. */
export function checkStart() {
  if (process.execArgv.length) stop('node was started with options of its own');
  if (Object.keys(process.env).sort().join() !== 'HOME,PATH') stop('The environment holds more, or less, than PATH and HOME');
  if (process.env.HOME !== userInfo().homedir) stop('HOME is not this user\'s home folder');
  if (process.env.PATH !== `${dirname(process.execPath)}:/usr/bin:/bin`) stop('PATH is not node\'s own folder, /usr/bin and /bin');
}

export function checkCheckout(revision) {
  if (git('rev-parse', '--verify', 'HEAD^{commit}') !== revision) stop('This checkout is not at the reviewed revision');
  if (git('status', '--porcelain', '--untracked-files=no') !== '') stop('The working files differ from the commit');
  // A file that the commit does not hold, ignored or not, where code or the program's record is loaded from.
  if (git('status', '--porcelain', '--untracked-files=all', '--ignored', '--', 'scripts', 'server', 'contracts/novapass-keepsake') !== '') {
    stop('scripts, server or the contract\'s folder holds a file that the commit does not');
  }
  if (git('branch', '--show-current') !== BRANCH || git('remote') !== '') stop('This is not the isolated keepsake NFT checkout');
  // Before anything in .rig is asked, made or removed: it is a real folder, this user's own, and closed to others.
  const rig = lstatSync(RIG_DIR, { throwIfNoEntry: false });
  if (!rig?.isDirectory() || rig.uid !== process.getuid() || (rig.mode & 0o077) !== 0) {
    stop('.rig is not a private folder of this user\'s own (it is missing, a link, another user\'s, or open to others)');
  }
  for (const file of SANDBOX_NEEDS) {
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
      stop('sandbox.sh needs two files that a rig run of this checkout leaves in .rig, and one is missing or no plain file');
    }
  }
}

/** The program: the recorded one or nothing. The tool inside compares it again with the same record. */
export function readProgram(wasm) {
  let bytes;
  let record;
  try {
    bytes = readFileSync(wasm);
    record = JSON.parse(readFileSync(BUILD_RECORD, 'utf8'));
  } catch {
    stop('The program file or build-record.json cannot be read');
  }
  if (bytes.length !== record.bytes || createHash('sha256').update(bytes).digest('hex') !== record.sha256) {
    stop('The program file is not the one that build-record.json records');
  }
  return bytes;
}

/**
 * One thing at a time. A rig run of this checkout is known by the database's socket file in .rig: outside.mjs does
 * not start while that name answers. So a first contact listens on that name for as long as it lasts (whoever
 * connects is hung up on at once), and does not start while the name exists. The kernel gives a name to one listener.
 * Answers the listener with what the system says about the socket file it made, by which the name is known again.
 * (Another `file` than the run's name is given only by first-contact.test.mjs.)
 */
export async function takeRunName(file = SOCKET_FILE) {
  const found = lstatSync(file, { throwIfNoEntry: false });
  if (found) {
    if (!found.isSocket()) stop('The run\'s name in .rig is taken by something that is no socket');
    const answer = await askSocket(file);
    if (answer === 'answered') stop('A run of this checkout is going on');
    if (answer !== 'ECONNREFUSED') stop(`The run's socket file in .rig cannot be asked (${answer})`);
    stop('A socket file is left in .rig by a run that was killed. It is not removed here');
  }
  const holder = net.createServer((caller) => caller.destroy());
  await new Promise((taken, failed) => holder.once('error', failed).listen(file, taken));
  return { file, holder, made: lstatSync(file) };
}

/** Whether the run's name still holds the socket this invocation made. Exclusive use is that, from start to end. */
export function nameIsOurs({ file, made }) {
  const now = lstatSync(file, { throwIfNoEntry: false });
  return Boolean(now?.isSocket() && now.dev === made.dev && now.ino === made.ino);
}

/**
 * The program's copy: a new file or none, a name that exists is never written over. Answers what the file is known by
 * again. Its handle stays open until removeCopy: as long as it is, the system gives the file's number to no other file.
 * (Another `file` is given only by first-contact.test.mjs, here and in removeCopy.)
 */
export function makeCopy(bytes, file = WASM_COPY) {
  let handle;
  try {
    handle = openSync(file, 'wx', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    stop('A copy of the program is left in .rig by another run. It is not removed here');
  }
  const { dev, ino } = fstatSync(handle);
  const copy = { handle, dev, ino };
  try {
    appendFileSync(handle, bytes);
  } catch (error) {
    // A copy that could not be written whole is taken away again. What went wrong first stays the answer.
    try { removeCopy(copy, file); } catch (left) { error.message += `; and ${left.message}`; }
    throw error;
  }
  return copy;
}

/** Removes the copy while its name still holds the file that makeCopy made. Anything else is left as it is, and said. */
export function removeCopy({ handle, dev, ino }, file = WASM_COPY) {
  try {
    const now = lstatSync(file, { throwIfNoEntry: false });
    if (!now) throw new Error('it was gone already');
    if (!now.isFile() || now.dev !== dev || now.ino !== ino) {
      throw new Error('its name no longer holds the file this run made, and what is there is left as it is');
    }
    rmSync(file);
  } finally {
    closeSync(handle);
  }
}

/**
 * The relay's own log: a new file, in a real folder of this user's own that nobody else can write in, and outside
 * this checkout, because the sandbox can write in some of its folders. Its first line names the revision and the
 * phase. `write` throws when a line cannot be kept; the relay then stops the run. The file is evidence: nothing
 * here removes it.
 */
export function openRelayLog(file, { revision, phase }) {
  if (typeof file !== 'string' || !isAbsolute(file) || normalize(file) !== file || file.endsWith('/')) {
    stop('--relay-log is the whole path of a new file');
  }
  const folder = dirname(file);
  const found = lstatSync(folder, { throwIfNoEntry: false });
  if (!found?.isDirectory() || found.uid !== process.getuid() || (found.mode & 0o022) !== 0) {
    stop('The folder of --relay-log is not a real folder of this user\'s own (it is missing, a link, another user\'s, or others can write in it)');
  }
  if (`${realpathSync(folder)}/`.startsWith(`${realpathSync(ROOT)}/`)) stop('--relay-log lies in this checkout, which the sandbox can see');
  let handle;
  try {
    handle = openSync(file, 'wx', 0o600);
  } catch (error) {
    stop(error.code === 'EEXIST' ? 'The file of --relay-log exists. It is not written over' : `The file of --relay-log cannot be made (${error.code})`);
  }
  const write = (line) => {
    if (handle === null) throw new Error('The relay\'s log is closed'); // its number may be another file's by now
    appendFileSync(handle, `${line}\n`);
  };
  const close = () => {
    if (handle === null) return;
    const open = handle;
    handle = null;
    closeSync(open);
  };
  write(`revision ${revision} phase ${phase}`);
  return { write, close };
}

/**
 * What the command ends with, and why not with 0. It is 0 only when every one of these held: the sandbox ended by
 * itself with 0, nobody asked it to end, the relay did not stop the run, the relay counted every call of the script as
 * passed and answered and none as anything else, every line of its own log was written, and the tidying was complete.
 * Otherwise it is the sandbox's own code, or 1 when that was 0. A value that is missing here counts as not held.
 */
export function verdictOf({ code, asked, stoppedBy, counts, calls, unrecorded, tidied }) {
  const why = [
    [code === 0, 'the sandbox did not end with 0'],
    [asked === false, 'the sandbox, or this command, was asked to end'],
    [stoppedBy === null, 'the relay stopped the run'],
    [calls > 0 && counts?.passed === calls, 'not exactly the script\'s calls were passed on and answered'],
    [counts?.refused === 0, 'the relay refused something'],
    [counts?.unanswered === 0, 'a call was not answered'],
    [counts?.cancelled === 0, 'a call was still out when the relay closed'],
    [unrecorded === 0, 'a line of the relay\'s own log was not written'],
    [tidied === true, 'the tidying was not complete'],
  ].filter(([held]) => !held).map(([, what]) => what);
  if (why.length === 0) return { code: 0, why };
  return { code: Number.isSafeInteger(code) && code !== 0 ? code : 1, why };
}

/**
 * One first contact. Answers what the command ends with (verdictOf): 0, or the inside program's own code (the mode's:
 * 1 stopped by something that was read or no answer, 2 refused by a guard), or 1 when the mode ended with 0 and
 * something else of the run was not as planned. `seam` has values only in the rehearsal (first-contact-rehearsal.mjs),
 * which puts a stand-in on this machine in the place of the network, and for one of its shows changes the script that
 * was made (`spoil`): no option of the command line below and no setting of the environment reaches it. `heard` is
 * filled for a caller that wants more than the code: the sandbox's own code (`sandbox`; 1 when it was killed), the
 * relay's four counts, the word by which the relay stopped the run or null, whether the sandbox was ended from outside, how many lines and digests the relay's own log did not take
 * (`unrecorded`), and whether every step of the tidying was done (the relay closed, the copy removed, the name given
 * back while it still held this run's socket, the relay's log closed).
 */
export async function firstContact(
  { approval, revision, wasm, protocol, maxFeeStroops, rootsSha256, relayLog }, seam = {}, heard = {}
) {
  const { spoil = (made) => made, ...given } = seam;
  const phase = given.phase ?? 'part-one';
  if (typeof approval !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9 .,:;#()/-]{2,119}$/.test(approval)) {
    stop('--approval is the reference of the approval for this step: 3 to 120 letters, digits, spaces and . , : ; # ( ) / -');
  }
  if (typeof revision !== 'string' || !/^[0-9a-f]{40}$/.test(revision)) stop('--revision is the reviewed commit, all 40 digits');
  if (typeof protocol !== 'string' || !/^[1-9]\d{0,2}$/.test(protocol)) stop('--protocol is the expected protocol, a whole number');
  if (typeof maxFeeStroops !== 'string' || !/^[1-9]\d{0,9}$/.test(maxFeeStroops)) stop('--max-fee-stroops is a whole number of stroops');
  if (typeof wasm !== 'string' || wasm === '') stop('--wasm is the program file');
  // The rehearsal gives it too: its relay trusts the stand-in's certificate, and reads and checks the real root file.
  if (typeof rootsSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(rootsSha256)) {
    stop('--roots-sha256 is the SHA-256 of this system\'s root file, all 64 digits');
  }
  if (typeof relayLog !== 'string' || relayLog === '') stop('--relay-log is the whole path of a new file');
  checkStart();
  process.umask(0o077);
  checkCheckout(revision);
  const program = readProgram(wasm);

  let name; // the listener on the run's name, and what the system said about its socket file
  let kept; // the relay's own log
  let relay;
  let copy = null; // the copy this invocation made, and what it is known by
  let child;
  let asked = false;
  let stoppedBy = null; // the relay's word, when it stopped the run
  let calls = null; // how many calls the script has
  let code = 1; // the sandbox's own
  const end = () => { asked = true; child?.kill('SIGKILL'); };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, end);
  try {
    name = await takeRunName();
    // Public by nature, and drawn anew each time. No signing key was generated or is known for it. (About half of all
    // strings of 32 bytes are points of the curve, so a key for such an address can exist; nobody here has one.)
    const source = randomBytes(32);
    const salt = randomBytes(32);
    say('drew 32 random bytes for the source address and 32 for the salt; no signing key was generated or is known for that address');
    // What the run may say to the node, worked out here from these bytes, the program and the expected protocol, before
    // the sandbox exists. The script also hears the node's answers, and ends the run when one names another network.
    const script = spoil(partOneScript({ source, salt, program, protocol }));
    calls = script.length;
    // What the relay knows this run's own program by. It is on no command line, in no environment and in no file, and
    // nothing prints it: the relay gets it here, and the program inside through its standard input.
    const ticket = randomBytes(32).toString('hex');
    kept = openRelayLog(relayLog, { revision, phase });
    relay = await openReadsRelay({
      roots: { sha256: rootsSha256 },
      ...given,
      phase,
      ticket,
      script,
      log: (line) => console.log(`relay · ${line}`),
      record: kept.write,
      onStop: (word) => {
        stoppedBy = word;
        say(`NOTE: the relay stopped the run (${word})`);
        end();
      },
    });
    copy = makeCopy(program);
    if (asked) throw new Error('Asked to end before the sandbox started');
    if (!nameIsOurs(name)) throw new Error('The run\'s name in .rig no longer holds this run\'s socket. The sandbox is not started');
    say('the reads-only relay is open; starting the sandbox');
    child = spawn(
      BASH,
      [
        'scripts/pass-nft/sandbox.sh', 'node', '--import', 'tsx', 'scripts/pass-nft/first-contact-inside.mjs',
        approval, source.toString('hex'), salt.toString('hex'), protocol, maxFeeStroops,
      ],
      { cwd: ROOT, stdio: ['pipe', 'inherit', 'inherit'], env: { PATH: process.env.PATH, HOME: process.env.HOME } }
    );
    // The ticket, and the end of the input. A sandbox that ended before it read it is known by its exit. (sandbox.sh
    // hands its standard input on to the program as it is. Without a child there is no input: then 'error' comes below.)
    child.stdin?.on('error', () => {}).end(ticket);
    // Ending the sandbox's first process ends every process in it: the kernel sees to that.
    const clock = setTimeout(() => { say(`NOTE: the sandbox was ended after ${SANDBOX_SECONDS} seconds`); end(); }, SANDBOX_SECONDS * 1000);
    code = await new Promise((ended) => child.once('error', () => ended(1)).once('exit', (exit) => ended(exit ?? 1)));
    clearTimeout(clock);
    heard.sandbox = code; // the sandbox's own, before anything else of the run is weighed
    heard.endedFromOutside = asked;
    say(`the sandbox ended with ${code}${asked ? ' (it was ended from outside)' : ''}`);
  } finally {
    // What went wrong above stays the answer. A step of the tidying that fails is named, and verdictOf hears of it.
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
      // The relay closes its listener, and writes its line with the four counts, only while its socket name still
      // holds its own socket. A name that is gone or holds something else leaves the listener open: that is no closing.
      const how = await relay.close();
      if (how?.listenerClosed !== true || how.why !== 'closed') throw new Error('it did not close in the normal way: its listener was left, or it had closed by its clock before');
      if (lstatSync(RPC_SOCKET_FILE, { throwIfNoEntry: false })) throw new Error('something is under its socket name after it closed, and is left as it is');
    });
    await tidy('the program\'s copy was not removed', () => { if (copy) removeCopy(copy); });
    await tidy('the run\'s name was not given back', async () => {
      if (!name) return;
      if (!nameIsOurs(name)) {
        // Closing the listener removes whatever holds its name. So it is not closed: it ends with this process.
        name.holder.unref();
        throw new Error('it no longer holds this run\'s socket, so the run did not have it to itself to the end; what is there is left as it is');
      }
      await new Promise((closed) => name.holder.close(closed));
    });
    await tidy('the relay\'s own log was not closed', () => kept?.close());
    if (relay) {
      const { passed, refused, unanswered, cancelled } = relay.counts;
      heard.relay = { passed, refused, unanswered, cancelled };
      heard.unrecorded = relay.evidence.failed;
      say(`the relay: ${passed} passed and answered, ${unanswered} passed and not answered, ${cancelled} cancelled when it closed, ${refused} refused`);
      if (heard.unrecorded !== 0) say(`the relay: ${heard.unrecorded} lines or digests are missing in its own log`);
    }
    heard.stoppedBy = stoppedBy;
  }
  // Whatever the sandbox ended with: 0 is said only of a run that was as planned in every one of these.
  const verdict = verdictOf({ code, asked, stoppedBy, counts: heard.relay, calls, unrecorded: heard.unrecorded, tidied: heard.tidied });
  for (const why of verdict.why) say(`NOTE: ${why}`);
  return verdict.code;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: {
        approval: { type: 'string' }, revision: { type: 'string' }, wasm: { type: 'string' },
        protocol: { type: 'string' }, 'max-fee-stroops': { type: 'string' },
        'roots-sha256': { type: 'string' }, 'relay-log': { type: 'string' },
      },
    });
    process.exitCode = await firstContact({
      approval: values.approval, revision: values.revision, wasm: values.wasm,
      protocol: values.protocol, maxFeeStroops: values['max-fee-stroops'],
      rootsSha256: values['roots-sha256'], relayLog: values['relay-log'],
    });
  } catch (error) {
    console.error(`outside · STOPPED: ${error.message}`);
    process.exitCode = 1;
  }
}
