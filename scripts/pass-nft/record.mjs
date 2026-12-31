// What binds this checkout to its one database container. Both sides read it here: outside.mjs, which alone speaks to
// Docker and alone writes the record, and the scripts inside the sandbox, which only compare. It starts nothing.
import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { RIG_DIR, ROOT } from '../rig/lib/config.mjs';

export const OFFSET = 7850;
/** Written by outside.mjs before it creates anything; read-only inside the sandbox. */
export const RECORD_FILE = join(RIG_DIR, `pass-nft-rig-${OFFSET}.json`);
/** The database's one port comes into the sandbox through this socket file, and nothing else comes in. */
export const SOCKET_FILE = join(RIG_DIR, `pass-nft-db-${OFFSET}.sock`);
export const MARKER_SCHEMA = 'novapass_nft_rig';
/** The stand-in ledger's process id, which sim.mjs writes. */
export const SIM_PID_FILE = join(RIG_DIR, `pass-nft-sim-${OFFSET}.pid`);

/** A digest of where this checkout really is: a copied .rig in another checkout names another place. */
export const rootDigest = (root = ROOT) => createHash('sha256').update(realpathSync(root)).digest('hex');

// owner: 128 random bits. container: the full id Docker gave the container, empty until it exists. volume: the name
// Docker made up for the volume, empty until it exists; the rig's fixed volume name for this offset is never used.
const FORM = { container: /^([0-9a-f]{64})?$/, owner: /^[0-9a-f]{32}$/, root: /^[0-9a-f]{64}$/, volume: /^([0-9a-f]{64})?$/ };
const REFUSED = 'Nothing is started, deleted or removed';

/** The record, or null when there is none. Throws when it is a link, not in its form, or another checkout's. */
export function readRecord(file = RECORD_FILE, root = ROOT) {
  let handle;
  try {
    handle = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW); // a link is an error, not a way elsewhere
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error(`The ownership record in .rig is a link or cannot be opened. ${REFUSED}`);
  }
  let record = null;
  try {
    if (fstatSync(handle).isFile()) record = JSON.parse(readFileSync(handle, 'utf8'));
  } catch {
    record = null;
  } finally {
    closeSync(handle);
  }
  const plain = record !== null && typeof record === 'object' && !Array.isArray(record);
  const formed = plain && Object.keys(record).sort().join() === Object.keys(FORM).join()
    && Object.entries(FORM).every(([name, form]) => typeof record[name] === 'string' && form.test(record[name]));
  if (!formed) throw new Error(`The ownership record in .rig cannot be read. ${REFUSED}`);
  if (record.root !== rootDigest(root)) throw new Error(`The ownership record in .rig was made by another checkout. ${REFUSED}`);
  return record;
}

/** The comment that outside.mjs puts, as the database's administrator, on a schema that the rig's own role cannot change. */
export const markerOf = ({ owner, container, root }) => `novapass-nft-rig:${owner}:${container}:${root}`;

/** True only inside sandbox.sh's sandbox: no network device but a loopback, and Docker's socket out of sight. */
export function insideSandbox() {
  const devices = readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2).map((line) => line.split(':')[0].trim()).filter(Boolean);
  return devices.join() === 'lo' && !existsSync('/run/docker.sock') && !existsSync('/var/run/docker.sock');
}
