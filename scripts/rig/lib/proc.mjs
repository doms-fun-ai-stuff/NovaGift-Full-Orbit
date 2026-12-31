// What the kernel says of one process (/proc: the rig runs on Linux and WSL2), to tell whether a live pid is still the
// process that a start of this copy recorded. The pid proves nothing by itself: it is given out again once its process has
// ended. The start does: /proc/<pid>/stat field 22 is set when the process is made, in clock ticks since the machine
// started. It is the same for the process's whole life, also when it runs another program, and setting the computer's clock
// does not move it (ps works out a time of day from it, which does move). The ticks begin again at 0 when the machine
// restarts, so the kernel's name for this run of the machine (boot_id) stands beside them.
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';

const attempt = (read) => {
  try {
    return read();
  } catch {
    return null; // it ended meanwhile, or belongs to someone else
  }
};

/** This run of the machine, or null where there is no /proc to read: then nothing can be proven of any process. */
export const bootOf = (proc = '/proc') => attempt(() => readFileSync(`${proc}/sys/kernel/random/boot_id`, 'utf8').trim()) || null;

/** The start and the group of a live process, or null. One that has ended and only waits for its parent (Z, X) is gone. */
function statOf(pid, proc) {
  const text = attempt(() => readFileSync(`${proc}/${pid}/stat`, 'utf8'));
  const boot = bootOf(proc);
  if (!text || !boot) return null;
  // "pid (name) state parent group ...": the name may hold spaces and brackets, so count from its end (field 3 is the first).
  const fields = text.slice(text.lastIndexOf(') ') + 2).split(' ');
  return 'ZX'.includes(fields[0]) ? null : { group: Number(fields[2]), start: `${fields[19]}@${boot}` };
}

/** A live process as { pid, start, group, folder, words }: folder is its working folder, words its command line. Null when there is none. */
export function readProcess(pid, proc = '/proc') {
  if (!Number.isSafeInteger(pid) || pid <= 1) return null;
  const seen = statOf(pid, proc);
  if (!seen) return null;
  const folder = attempt(() => readlinkSync(`${proc}/${pid}/cwd`));
  const words = attempt(() => readFileSync(`${proc}/${pid}/cmdline`, 'utf8').split('\0').slice(0, -1)) ?? [];
  // Asked again: the folder and the words may be those of the next process that was given this pid.
  return statOf(pid, proc)?.start === seen.start ? { pid, ...seen, folder, words } : null;
}

/**
 * Whether anything has this pid, for a system without a /proc. Signal 0 is only the question: it reaches no process. "No such
 * process" is a certain answer; any other one (somebody else's process) means that there is one.
 */
export function pidExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

/** The live processes of one process group. */
export function groupMembers(group, proc = '/proc') {
  const pids = (attempt(() => readdirSync(proc)) ?? []).filter((name) => /^\d+$/.test(name)).map(Number);
  return pids.filter((pid) => statOf(pid, proc)?.group === group).map((pid) => readProcess(pid, proc)).filter(Boolean);
}
