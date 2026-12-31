// Whose is it? The one place that decides what the scripts of this folder may remove. This machine holds many databases
// and folders of other people's work.
//   A folder:   only one that this very run made, while the same folder is still at its path.
//   A database: none. outside.mjs makes the one scratch database of a run and drops it.
//   Rows:       only in the database that carries this checkout's marker (record.mjs), looked at in the transaction that
//               deletes them.
//   Files:      only in real folders of this checkout, never through a link.
// It reads no setting and loads no database client when it is loaded, so that ownership.test.mjs starts nothing.
import { randomBytes } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, rigNames, rigPorts } from '../rig/lib/config.mjs';
import { MARKER_SCHEMA, OFFSET, insideSandbox, markerOf, readRecord } from './record.mjs';

export { OFFSET };
const { database } = rigNames('sim', OFFSET); // novagift_sim
const OWN_HOST = `127.0.0.1:${rigPorts(OFFSET).db}`; // port 33282

// ---------------------------------------------------------------- folders

/** Every folder of this checkout that the rig or these scripts write to or remove from. */
export const FOLDERS = [
  `.rig/logs/sim-${OFFSET}`, `.rig/mail/sim-${OFFSET}`, '.rig/vite', '.rig/sim-ledger',
  'test-results/pass-nft/proof', 'test-results/pass-nft/clip', 'public/pass-nft',
];

/**
 * Stops unless each of these, and every folder on the way to it, is a folder of its own in this checkout or does not
 * exist yet. A symbolic link leads somewhere else, wherever that is; without one on the way no path leaves the checkout.
 */
export function refuseLinkedFolders(folders = FOLDERS, root = ROOT) {
  const start = realpathSync(root);
  for (const folder of folders) {
    const parts = folder.split('/');
    for (let depth = 1; depth <= parts.length; depth++) {
      const part = parts.slice(0, depth).join('/');
      const found = lstatSync(join(start, part), { throwIfNoEntry: false }); // looks at a link itself, not behind it
      if (!found) break;
      if (!found.isDirectory()) throw new Error(`The rig's folder ${part} is a link or no folder. Nothing is written or removed there`);
    }
  }
}

// ---------------------------------------------------------------- what one run makes and takes away again

/** What it is for and 128 random bits: nobody else has this name. */
export const scratchName = (purpose) => `nft_${purpose}_${randomBytes(16).toString('hex')}`;

/** The name that outside.mjs gives the one empty database it makes for a run. */
const SCRATCH_DATABASE = /^nft_migration_[0-9a-f]{32}$/;

/**
 * Removes this folder only while a real folder with the device and inode numbers it was made with is at its path. A
 * link, or another folder that was put there since, is left alone.
 */
function removeSameFolder(path, { dev, ino }) {
  const found = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!found?.isDirectory() || found.dev !== dev || found.ino !== ino) {
    throw new Error('The rig\'s scripts remove a folder only while it is the one this run made. Nothing is removed');
  }
  rmSync(path, { recursive: true });
}

/**
 * The folders and the one database of a run. A folder is created under a new random name and in a way that fails when
 * the name exists. Only what is on the list can be removed. The parameters are for the tests.
 */
export function scratchList({ root = ROOT, name = scratchName, env = process.env } = {}) {
  const made = new Map(); // what this run has -> how that one thing is removed
  let handedOut = false;
  return {
    /** An empty folder in .rig. Answers its path. */
    folder(purpose) {
      refuseLinkedFolders(['.rig'], root);
      const path = join(root, '.rig', name(purpose));
      mkdirSync(path, { mode: 0o700 }); // not recursive, so an existing one is an error
      const asMade = lstatSync(path, { bigint: true });
      made.set(path, () => removeSameFolder(path, asMade));
      return path;
    },
    /** The empty database that outside.mjs made for this run, once. Answers its name. Nothing is created here. */
    database(purpose) {
      const given = env.PASS_NFT_SCRATCH_DB ?? '';
      if (!SCRATCH_DATABASE.test(given) || !given.startsWith(`nft_${purpose}_`)) {
        throw new Error(`The rig's scripts were given no scratch database for "${purpose}". outside.mjs makes it and names it`);
      }
      if (handedOut) throw new Error('The rig\'s scratch database is handed out once in a run');
      handedOut = true;
      made.set(given, () => {}); // only off the list: outside.mjs drops it when the run has ended
      return given;
    },
    remove(what) {
      const removeIt = made.get(what);
      if (!removeIt) throw new Error('The rig\'s scripts remove only what this run made');
      removeIt();
      made.delete(what);
    },
    /** What is still there. */
    left: () => [...made.keys()],
  };
}

// ---------------------------------------------------------------- whose database this is

const NOT_OURS = 'The rig\'s scripts stop here and delete nothing';

/**
 * The address is compared as a whole, with only the user and the password taken from it. So nothing can be in it that
 * another reader would understand differently: no `host` or second `schema` among its parameters, and nothing after them.
 */
function requireOwnAddress(address) {
  const { username, password } = URL.canParse(address) ? new URL(address) : {};
  if (address !== `postgresql://${username}:${password}@${OWN_HOST}/${database}?schema=public`) {
    throw new Error(`${NOT_OURS}: the address is not ${database} on ${OWN_HOST} with schema=public and nothing else`);
  }
}

async function prismaClient(address) {
  const { PrismaClient } = await import('@prisma/client');
  return new PrismaClient({ datasourceUrl: address, log: [] });
}

/**
 * The only way these scripts delete rows. It makes a client of its own from this address, opens one transaction, which
 * has one connection, asks in it where that connection leads and which marker is there, and calls `work` with the same
 * transaction only when all three answers are this checkout's own. Otherwise it throws and `work` is never called. It
 * answers what `work` answers. An error in `work` undoes what it did. The last parameter is for the tests.
 */
export async function inOwnDatabase(
  address,
  work = async () => {},
  { record = readRecord, makeClient = prismaClient, sandboxed = insideSandbox } = {}
) {
  if (!sandboxed()) throw new Error(`${NOT_OURS}: this does not run in the sandbox that outside.mjs starts`);
  requireOwnAddress(address);
  const own = record(); // throws when it is another checkout's
  if (!own) throw new Error(`${NOT_OURS}: this checkout has no ownership record. outside.mjs writes it`);

  const client = await makeClient(address);
  try {
    return await client.$transaction(
      async (tx) => {
        const [found] = await tx.$queryRaw`
          SELECT current_database()::text AS "database", current_schema()::text AS "schema",
            (SELECT obj_description(oid, 'pg_namespace') FROM pg_namespace WHERE nspname = ${MARKER_SCHEMA}::text) AS "marker"`;
        if (found.database !== database || found.schema !== 'public') {
          throw new Error(`${NOT_OURS}: the connection does not lead to schema public of ${database}`);
        }
        if (found.marker !== markerOf(own)) throw new Error(`${NOT_OURS}: the database does not carry this checkout's marker`);
        return work(tx);
      },
      { maxWait: 10_000, timeout: 30_000 }
    );
  } finally {
    await client.$disconnect();
  }
}

/** The check alone: it returns only when the database is this checkout's own. */
export const requireOwnDatabase = (address) => inOwnDatabase(address);
