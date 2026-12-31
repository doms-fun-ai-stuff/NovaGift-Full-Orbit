// What rig:reset removes on the disk. A name proves nothing: a link on the way leads elsewhere, and something else may lie
// at the place. So each thing is looked at before anything is wiped, and looked at once more right before it is removed.
import { lstatSync, realpathSync, rmSync } from 'node:fs';
import { join, sep } from 'node:path';
import { ROOT } from './config.mjs';

/**
 * What lies at a place (relative to the checkout) under .rig/: { absent } when there is nothing, { problem } when it is not
 * a plain file or folder (kind) that lies in this checkout's own .rig with no link on the way, else what it is, with the
 * number the disk gives it (id), so that a second look knows whether it is still the same one.
 */
export function lookAt(place, kind, root = ROOT) {
  let entry;
  try {
    entry = lstatSync(join(root, place), { bigint: true });
  } catch (error) {
    return error.code === 'ENOENT' ? { place, kind, absent: true } : { place, kind, problem: 'cannot be looked at' };
  }
  if (!(kind === 'folder' ? entry.isDirectory() : entry.isFile())) return { place, kind, problem: `is not a plain ${kind}` };
  let checkout, real;
  try {
    [checkout, real] = [realpathSync(root), realpathSync(join(root, place))];
  } catch {
    return { place, kind, problem: 'cannot be looked at' };
  }
  if (real !== join(checkout, place) || !real.startsWith(join(checkout, '.rig') + sep)) return { place, kind, problem: 'does not lie in this checkout' };
  return { place, kind, real, id: `${entry.dev}:${entry.ino}`, size: Number(entry.size) };
}

/** Removes what was looked at, after a second look (look: the first one's own). Answers null, or why it was left alone. */
export function removeOwn(seen, look = () => lookAt(seen.place, seen.kind)) {
  const now = look();
  if (now.absent) return null;
  if (now.problem) return now.problem;
  if (now.id !== seen.id || now.real !== seen.real) return 'is not what lay there when the reset looked at it';
  try {
    rmSync(now.real, { recursive: seen.kind === 'folder' });
    return null;
  } catch (error) {
    return `could not be removed (${error.code})`;
  }
}
