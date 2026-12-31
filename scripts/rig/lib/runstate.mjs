// .rig/run.<mode>[-<offset>].json records what one copy of the launcher
// started, so rig:down can stop exactly those processes (or that tmux session)
// and nothing else, and never another copy's. Beside each pid it says when that
// process started and its group: a pid alone is given out again (stop-recorded.mjs).
import { existsSync, readFileSync } from 'node:fs';
import { relative } from 'node:path';
import { ROOT, portOffset, rigFiles } from './config.mjs';
import { lookAt, removeOwn } from './own-files.mjs';
import { writePrivateFile } from './private-file.mjs';
import { readProcess } from './proc.mjs';

/** A launcher writes its own record, so its own start is asked for here. */
export function writeRunState(mode, state, offset = portOffset()) {
  const own = state.launcherPid === process.pid ? { launcherStart: readProcess(process.pid)?.start ?? null } : {};
  writePrivateFile(rigFiles(mode, offset).run, JSON.stringify({ ...state, ...own }, null, 2) + '\n');
}

export function readRunState(mode, offset = portOffset()) {
  const path = rigFiles(mode, offset).run;
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

/** Where the run file is, as a person finds it from the checkout. */
export const runFilePlace = (mode, offset = portOffset()) => relative(ROOT, rigFiles(mode, offset).run);

/**
 * Removes this run's file. A later run's is left quietly, by its run id. A file without one (older versions, and
 * scripts/pass-nft/inside.mjs) is removed as before.
 * Answers null, or why it was left: a link on the way (.rig itself, or the file) leads to
 * another place, and what lies there is not known to be this copy's (own-files.mjs).
 */
export function clearRunState(mode, offset = portOffset(), runId) {
  const place = runFilePlace(mode, offset);
  const seen = lookAt(place, 'file');
  if (seen.absent) return null;
  let why = seen.problem;
  if (!why) {
    try {
      const current = readRunState(mode, offset);
      if (!current || (current.runId !== undefined && current.runId !== runId)) return null;
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      why = 'cannot be looked at';
    }
  }
  why ??= removeOwn(seen);
  return why && `The run file ${place} was not removed: it ${why}.`;
}
