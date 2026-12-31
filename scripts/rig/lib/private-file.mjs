// Files that hold secrets: written whole (temp file then rename, so a crash
// never leaves half a file) with mode 0600, inside 0700 directories.
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';

export function writePrivateFile(path, content) {
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, content, { mode: 0o600, flag: 'wx' });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
}

export function ensurePrivateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}
