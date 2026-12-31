// Stops the processes that this copy's run file records, and no other (rig:down). Several copies and checkouts run on one
// machine, and a pid is given out again, so a recorded pid is signalled only while the live process is provably the recorded
// one: it started when the record says (proc.mjs), its command line is the rig's, it runs in this checkout, and, for a signal
// to a group, the group is the recorded one and holds nothing that runs elsewhere. All of it is asked again right before every
// signal. What cannot be proven is not signalled: it is named, and a person looks. A pid that no process has any more needs
// no proof: that one is gone.
// A record from an older version says no start. Nothing is stopped by it, and it is over when none of its pids is left.
import { realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { ROOT, rigNames } from './config.mjs';
import { bootOf, groupMembers, pidExists, readProcess } from './proc.mjs';
import { runFilePlace } from './runstate.mjs';

/** What every launcher of the rig has in its command line. Any other program that started a rig is not stopped, as ever. */
const LAUNCHER = 'scripts/rig/';
const command = (seen) => seen.words.join(' ');
const realOf = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

/** Every process of the rig runs in the checkout's own folder. Below it is not enough: another checkout can lie there. */
const runsIn = (seen, root) => seen.folder === root;
/** A launcher may also have been started from another folder: then the script it was given lies in this checkout's scripts/rig. */
const launchesIn = (seen, root) =>
  runsIn(seen, root) || (seen.folder !== null && seen.words.some((word) => realOf(resolve(seen.folder, word)) === join(root, LAUNCHER, basename(word))));

/** For as long as a process ends, its command line and its folder read as empty. */
const isEnding = (seen) => !seen.words.length;

/**
 * Why a run file is not this copy's, in words, or null when it is: one that names another checkout, offset, mode or session
 * is not. A folder that was moved, renamed or copied together with its .rig has one that names the old place, and only a
 * person can tell whether that copy still runs: so nothing here removes the file (down.mjs says that a person may).
 */
function notThisCopys(state, { mode, offset, root }) {
  const place = runFilePlace(mode, offset);
  const other = Object.entries({ mode, offset, session: rigNames(mode, offset).tmuxSession }).find(([name, value]) => state[name] !== undefined && state[name] !== value)?.[0];
  if (!other && (state.root === undefined || realOf(state.root) === root)) return null;
  const names = other ? `another ${other} (${state[other]})` : `another folder than this one: ${state.root}. The copy that wrote it was started there, or this folder was moved, renamed or copied since`;
  return `Nothing was stopped by the run file ${place}, which notes what a start began: it names ${names}.`;
}

/**
 * Stops the recorded launcher, which stops its own children, and then every recorded process that it left. Answers
 * { stopped, unproven, over }: the names of what ran and has ended, one line for each thing that was left alone and why, and
 * whether nothing of the recorded run can still be there, so that its run file may go. The rest is for tests.
 */
export async function stopRecorded(state, mode, offset, { root = realpathSync(ROOT), proc = '/proc', kill = process.kill.bind(process), exists = pidExists, launcherMs = 15_000, graceMs = 8000, lastMs = 2000, endingMs = 200, stepMs = 100 } = {}) {
  const notOurs = notThisCopys(state, { mode, offset, root });
  if (notOurs) return { stopped: [], unproven: [notOurs], over: false };
  const boot = bootOf(proc);
  const unproven = [];
  let over = true;
  /** gone: the recorded process itself has certainly ended, whatever has its pid now. */
  function leave(pid, name, why, gone = false) {
    unproven.push(`Not stopped: pid ${pid}, recorded as ${name}: ${why}.`);
    if (!gone) over = false;
    return null;
  }
  // A record that does not name its checkout is from another program or an older version, whatever else it says.
  const recorded = (one, start) => ({ ...one, start: (state.root !== undefined && start) || null });
  const launcher = recorded({ name: 'the launcher', pid: state.launcherPid, marker: LAUNCHER }, state.launcherStart);
  const rows = (state.processes ?? []).map((row) => recorded(row, row.start));
  const beforeRestart = (one) => one.start !== null && !one.start.endsWith(`@${boot}`);
  const alive = (one) => one.start !== null && readProcess(one.pid, proc)?.start === one.start;
  async function until(done, timeoutMs, everyMs = stepMs) {
    for (const deadline = Date.now() + timeoutMs; !done(); await pause(everyMs)) if (Date.now() >= deadline) return false;
    return true;
  }

  /** The live process, when it is provably the recorded one, else null: then it is named, but for one that has ended. */
  function proven(one, isOwn) {
    if (!Number.isSafeInteger(one.pid)) return null; // a run in tmux records no pid, and a program that did not start has none
    if (boot === null) return exists(one.pid) ? leave(one.pid, one.name, 'this system has no /proc to read, so nothing can be proven of it') : null;
    const seen = beforeRestart(one) ? null : readProcess(one.pid, proc); // no process outlives a restart of the machine
    if (!seen) return null;
    if (one.start === null) return leave(one.pid, one.name, 'its record does not say when and where it started (an older version wrote it), so this may be another one');
    if (seen.start !== one.start) return leave(one.pid, one.name, 'that process has ended, and its number belongs to another program now', true);
    return isOwn(seen, root) ? seen : leave(one.pid, one.name, 'it does not run in this checkout');
  }

  /** A process that is just ending cannot be proven to be anything, and is gone in a moment: that moment is waited for, once. */
  async function lookOnce(one) {
    const ending = () => [readProcess(one.pid, proc), ...(one.group ? groupMembers(one.group, proc) : [])].some((seen) => seen && isEnding(seen));
    if (boot !== null && one.start !== null && alive(one) && ending()) await until(() => !ending(), endingMs, Math.min(stepMs, 10));
  }

  /** Sends a signal, right after the proof. True when it was sent, or came too late. */
  function send(one, target, signal) {
    try {
      kill(target, signal);
    } catch (error) {
      if (error.code !== 'ESRCH') return Boolean(leave(one.pid, one.name, `the system refused the signal (${error.code})`));
    }
    return true;
  }

  /** One signal to the group of a recorded process: only to the recorded group, and only while all of it runs in this checkout. */
  async function sendToGroup(one, signal) {
    await lookOnce(one);
    const seen = proven(one, runsIn);
    if (!seen) return false;
    if (!one.marker || !command(seen).includes(one.marker)) return Boolean(leave(one.pid, one.name, 'its command line is not the recorded one'));
    if (one.group !== one.pid || seen.group !== one.group) return Boolean(leave(one.pid, one.name, 'it is not in the group that was recorded'));
    const stranger = groupMembers(one.group, proc).find((member) => !runsIn(member, root));
    if (stranger) return Boolean(leave(one.pid, one.name, `its group also holds pid ${stranger.pid}, which does not run in this checkout`));
    return send(one, -one.group, signal);
  }

  async function stopRow(one) {
    const ended = () => !alive(one);
    if ((await sendToGroup(one, 'SIGTERM')) && !(await until(ended, graceMs)) && (await sendToGroup(one, 'SIGKILL')) && !(await until(ended, lastMs))) {
      leave(one.pid, one.name, 'it was told to stop and has not ended');
    }
    if (boot === null || one.start === null || beforeRestart(one) || readProcess(one.pid, proc)) return;
    // What it had started may outlive it, in the group that keeps its number for as long as one is left.
    const left = () => groupMembers(one.group, proc);
    await until(() => !left().length, lastMs);
    for (const { pid } of left()) leave(pid, `a part of ${one.name}`, 'the process that started it has ended, so nothing proves whose it is');
  }

  const running = rows.filter(alive);
  await lookOnce(launcher);
  const seen = proven(launcher, (it) => !command(it).includes(LAUNCHER) || launchesIn(it, root));
  const told = Boolean(seen) && command(seen).includes(LAUNCHER) && send(launcher, launcher.pid, 'SIGTERM');
  if (told) await until(() => !alive(launcher), launcherMs);
  await Promise.all(rows.map(stopRow));
  // One that was still at work ends by itself once its processes have. After that it is a run that somebody has to look at.
  if (told && !(await until(() => !alive(launcher), lastMs))) leave(launcher.pid, launcher.name, 'it was told to stop and has not ended');
  return { stopped: running.filter((one) => !alive(one)).map(({ name }) => name), unproven, over };
}
