// Optional tmux process manager: one session per mode with one window per
// process, so a person can attach and watch each log live.
//
// A session is named after the mode and the port offset, so its name does not say
// which run or which checkout started it. A new session is therefore tagged with
// its run (a user option holding a random id, which the launcher also writes into
// the run file), and sessionMatches says whether a session is that very run's.
// It also carries its checkout's mark (config.mjs checkoutId). A name proves
// nothing on a machine with several checkouts, so the rig stops a session only
// when it carries THIS checkout's mark, and, where the run file records a run,
// that run's tag. A session with another checkout's mark is that checkout's rig
// under this offset's name, and one with no mark is nobody's that can be named.
// Neither is stopped or replaced, and the command says so.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { ROOT, anotherCheckoutLine, checkoutId, portOffset } from './config.mjs';

const tmux = (...args) => spawnSync('tmux', args, { encoding: 'utf8' });
const RUN_TAG = '@novagift_run';
const CHECKOUT_TAG = '@novagift_checkout';
// tmux 3.4 reaches a session's option only through a window target: '=NAME:' works where '=NAME' is
// refused ("no such session").
const optionTarget = (session) => `=${session}:`;

export const tmuxAvailable = () => tmux('-V').status === 0;
export const sessionExists = (session) => tmux('has-session', '-t', `=${session}`).status === 0;

/**
 * Why tmux could not say whether a session is there, or null when it did. It ends with 1 for one that is not there, and
 * says so in one of these ways; anything else is no answer, and no absence. Without tmux there is no session.
 */
const NOT_THERE = /can't find session|no such session|no server running|No such file or directory/;
function unanswered({ status, stderr, error }) {
  const said = (stderr ?? '').trim();
  if (status === 0 || error?.code === 'ENOENT' || (status === 1 && (said === '' || NOT_THERE.test(said)))) return null;
  return said.split('\n')[0] || error?.message || `it ended with ${status}`;
}

/** A session's option of the rig, or null when the session has none of that name (or is not there). */
function readTag(session, tag) {
  const result = tmux('show-options', '-v', '-t', optionTarget(session), tag);
  return result.status === 0 ? result.stdout.trim() : null;
}

/**
 * The line to stop with when the session exists and carries another checkout's mark, else null. A
 * session with no checkout mark (every one started before the mark) is not known to be somebody
 * else's; killSession leaves it alone all the same.
 */
export function foreignSessionProblem(session, offset = portOffset()) {
  if (!sessionExists(session)) return null;
  const mark = readTag(session, CHECKOUT_TAG);
  return mark && mark !== checkoutId() ? anotherCheckoutLine('tmux session', session, offset, 'tag') : null;
}

/** Single-quotes a word for the shell tmux runs each window command in. */
const shq = (word) => `'${String(word).replaceAll("'", "'\\''")}'`;

/** The command of one window: run-in-env.mjs with what this start was asked for (a window does not inherit the shell's environment). */
export const windowCommand = (name, { mode, offset, realMail = false, noReload = false }) =>
  [process.execPath, 'scripts/rig/lib/run-in-env.mjs', '--mode', mode, '--offset', offset, '--proc', name, ...(realMail ? ['--real-mail'] : []), ...(noReload ? ['--no-reload'] : [])]
    .map(shq)
    .join(' ');

/**
 * In the same tmux command sequence as the window's creation (before the process can
 * exit): keeps its pane open after exit so a crash's last output stays readable.
 */
const keepPane = (target) => [';', 'set-option', '-p', '-t', target, 'remain-on-exit', 'on'];

function checkOpened(result, target) {
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`tmux could not open ${target}: ${(result.stderr ?? '').trim()}`);
}

/**
 * Creates the session with a db window (container logs) and one window per
 * process. Each window runs run-in-env.mjs, which loads the mode's env file
 * (and, for the mail sink with realMail, the relay file) itself, so no secret
 * ever appears on a tmux or ps command line. Returns the run's tag, which the
 * session carries (see sessionMatches).
 */
export function startSession(session, { container, mode, offset, rows, realMail = false, noReload = false }) {
  if (sessionExists(session)) {
    throw new Error(foreignSessionProblem(session, offset) ?? `tmux session ${session} already exists. Run npm run rig:down first.`);
  }
  const instance = randomUUID();
  const db = `=${session}:db`;
  // -P prints the new session's id. A new-session that failed, also by losing a race for the name, prints
  // none: then nothing of this call exists, and nothing is removed.
  const created = tmux('new-session', '-d', '-P', '-F', '#{session_id}', '-s', session, '-n', 'db', '-c', ROOT, `docker logs -f --tail 20 ${shq(container)}`,
    ';', 'set-option', '-t', optionTarget(session), RUN_TAG, instance,
    ';', 'set-option', '-t', optionTarget(session), CHECKOUT_TAG, checkoutId(), ...keepPane(db));
  try {
    checkOpened(created, db);
    for (const row of rows) {
      const target = `=${session}:${row.name}`;
      checkOpened(tmux('new-window', '-d', '-t', `=${session}:`, '-n', row.name, '-c', ROOT, windowCommand(row.name, { mode, offset, realMail, noReload }), ...keepPane(target)), target);
    }
  } catch (error) {
    // Only the session this call created, by the id tmux gave it: never one that merely has the name.
    const id = (created.stdout ?? '').trim();
    if (/^\$\d+$/.test(id)) {
      try {
        tmux('kill-session', '-t', id);
      } catch {
        // the reason the start failed is what the caller needs
      }
    }
    throw error;
  }
  return instance;
}

/** Whether the session is the one that run started: it exists and carries that run's tag. No tag given, no match. */
export function sessionMatches(session, instance) {
  return Boolean(instance) && readTag(session, RUN_TAG) === instance;
}

/** The process id of a window's pane, or null when there is no such window. */
export function panePid(session, name) {
  const result = tmux('list-panes', '-t', `=${session}:${name}`, '-F', '#{pane_pid}');
  const pid = result.status === 0 ? Number(result.stdout.trim().split('\n')[0]) : NaN;
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

/** True while the window's command is still running. */
export function windowAlive(session, name) {
  const result = tmux('list-panes', '-t', `=${session}:${name}`, '-F', '#{pane_dead}');
  return result.status === 0 && result.stdout.trim() === '0';
}

/** One line for each session: its id, the two marks and, last because it may hold spaces, its name. A mark that is not there is empty. */
const LISTING = `#{session_id} #{${CHECKOUT_TAG}} #{${RUN_TAG}} #{session_name}`;

/**
 * Stops this checkout's session; false when there is none. One that is not provably this checkout's, or, with an instance
 * given (the run that the run file records), not that run's, is not stopped: this throws the one line that says so. The
 * marks and the id come from one listing, and the id is what is stopped: tmux never gives an id to a second session, while
 * a name can pass to another one between the look and the order.
 */
export function killSession(session, offset = portOffset(), { instance } = {}) {
  const ask = (...question) => {
    const answer = tmux(...question);
    const why = unanswered(answer);
    if (why) throw new Error(`tmux could not be asked about the session ${session} (${why}). It was not stopped.`);
    return answer.status === 0 ? answer.stdout : null;
  };
  const isThere = () => ask('has-session', '-t', `=${session}`) !== null;
  if (!isThere()) return false; // most often, and then nothing more is asked
  const seen = (ask('list-sessions', '-F', LISTING) ?? '').split('\n').map((line) => /^(\$\d+) (\S*) (\S*) (.*)$/.exec(line)).find((found) => found?.[4] === session);
  if (!seen) {
    if (!isThere()) return false; // it ended by itself meanwhile
    throw new Error(`tmux has a session ${session} and does not list it, so nothing shows whose it is. It was not stopped.`);
  }
  const [, id, checkout, run] = seen;
  if (checkout && checkout !== checkoutId()) throw new Error(anotherCheckoutLine('tmux session', session, offset, 'tag'));
  const byHand = `It was not stopped. Look at it with tmux attach -t ${session}, and if it is this copy's, stop it with tmux kill-session -t ${session}.`;
  if (!checkout) throw new Error(`The tmux session ${session} carries no checkout tag, so nothing shows whose it is. ${byHand}`);
  if (instance && run !== instance) throw new Error(`The tmux session ${session} is not the run that this copy recorded. ${byHand}`);
  const told = tmux('kill-session', '-t', id);
  if (told.status === 0) return true;
  // It was there a moment ago, so only words that say it is gone mean that; an order that fails without a word is no answer.
  const refused = (told.stderr ?? '').trim() ? unanswered(told) : `it ended with ${told.status} and said nothing`;
  if (refused) throw new Error(`tmux did not say that it stopped the session ${session} (${refused}). Look whether it is still there with tmux ls.`);
  return false;
}
