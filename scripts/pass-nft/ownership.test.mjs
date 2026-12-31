// What the scripts may remove, tested without a sandbox, a database or Docker. The folders are made in the system's own
// folder for temporary files and removed again. It starts nothing.
//   node --test scripts/pass-nft/ownership.test.mjs
import assert from 'node:assert/strict';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inOwnDatabase, refuseLinkedFolders, requireOwnDatabase, scratchList, scratchName } from './ownership.mjs';
import { MARKER_SCHEMA, insideSandbox, markerOf, readRecord, rootDigest } from './record.mjs';

function inFolder(run) {
  const folder = mkdtempSync(join(tmpdir(), 'nft-ownership-'));
  const clean = () => rmSync(folder, { recursive: true, force: true });
  return Promise.resolve()
    .then(() => run(folder))
    .finally(clean);
}

// ---------------------------------------------------------------- names and the list

test('every scratch name is new, random and good for PostgreSQL and a folder', () => {
  const names = Array.from({ length: 1000 }, () => scratchName('migration'));
  assert.equal(new Set(names).size, names.length);
  for (const name of names) assert.match(name, /^nft_migration_[0-9a-f]{32}$/);
  assert.ok(names[0].length <= 63, 'PostgreSQL would cut a longer name');
});

test('a folder is made only when its name is free, and only that folder is removed', () =>
  inFolder((root) => {
    mkdirSync(join(root, '.rig', 'somebody-elses'), { recursive: true });
    writeFileSync(join(root, '.rig', 'somebody-elses', 'work.txt'), 'theirs');

    const taken = scratchList({ root, name: () => 'somebody-elses' });
    assert.throws(() => taken.folder('picture'), { code: 'EEXIST' });
    assert.deepEqual(taken.left(), []);
    assert.throws(() => taken.remove(join(root, '.rig', 'somebody-elses')), /only what this run made/);

    const scratch = scratchList({ root });
    const [one, two] = [scratch.folder('picture'), scratch.folder('picture')];
    writeFileSync(join(one, 'file'), 'ours');
    scratch.remove(one);
    assert.throws(() => scratch.remove(one), /only what this run made/, 'only once');
    assert.ok(!existsSync(one) && existsSync(two));
    assert.deepEqual(scratch.left(), [two]);
    assert.equal(readFileSync(join(root, '.rig', 'somebody-elses', 'work.txt'), 'utf8'), 'theirs');
  }));

test('a folder is not removed when another one, a link or nothing is at its path', () =>
  inFolder((root) => {
    mkdirSync(join(root, '.rig'));
    const scratch = scratchList({ root });
    const folder = scratch.folder('picture');
    writeFileSync(join(folder, 'file'), 'ours');
    const refused = (what) => assert.throws(() => scratch.remove(folder), /only while it is the one this run made/, what);

    // The first folder goes on existing elsewhere, so no other folder can get its numbers.
    const aside = join(root, 'aside');
    renameSync(folder, aside);
    refused('nothing is there');

    mkdirSync(folder);
    writeFileSync(join(folder, 'work.txt'), 'theirs');
    refused('another folder is there');
    assert.equal(readFileSync(join(folder, 'work.txt'), 'utf8'), 'theirs');

    rmSync(folder, { recursive: true });
    symlinkSync(aside, folder);
    refused('a link is there, even one to the first folder');
    assert.equal(readFileSync(join(aside, 'file'), 'utf8'), 'ours');
    assert.deepEqual(scratch.left(), [folder], 'it stays on the list');

    unlinkSync(folder);
    renameSync(aside, folder);
    scratch.remove(folder);
    assert.ok(!existsSync(folder), 'the first folder itself is removed');
    assert.deepEqual(scratch.left(), []);
  }));

test('the one database that outside.mjs made is handed out once, and only under a name of its form', () => {
  const digits = '0123456789abcdef'.repeat(2);
  const name = `nft_migration_${digits}`;
  const scratch = scratchList({ env: { PASS_NFT_SCRATCH_DB: name } });
  assert.equal(scratch.database('migration'), name);
  assert.deepEqual(scratch.left(), [name]);
  assert.throws(() => scratch.database('migration'), /handed out once/);
  scratch.remove(name);
  assert.deepEqual(scratch.left(), []);
  assert.throws(() => scratch.database('migration'), /handed out once/, 'nor again when it is off the list');
  assert.throws(() => scratch.remove(name), /only what this run made/);

  for (const wrong of [undefined, '', 'novagift_sim', digits, `${name}0`, name.slice(0, -1), `x${name}`, `nft_migration_${digits.toUpperCase()}`, `nft_picture_${digits}`]) {
    const list = scratchList({ env: { PASS_NFT_SCRATCH_DB: wrong } });
    assert.throws(() => list.database('migration'), /no scratch database/, String(wrong));
    assert.deepEqual(list.left(), []);
  }
  assert.throws(() => scratchList({ env: { PASS_NFT_SCRATCH_DB: name } }).database('picture'), /no scratch database/, 'made for something else');
});

// ---------------------------------------------------------------- links

test('a folder that is a link is refused, wherever on the way it is and wherever it leads', () =>
  inFolder((root) => {
    mkdirSync(join(root, 'elsewhere', 'logs'), { recursive: true });
    const own = join(root, 'checkout');
    mkdirSync(own);
    const folders = ['.rig/logs/sim', 'test-results/proof'];
    assert.doesNotThrow(() => refuseLinkedFolders(folders, own), 'folders that do not exist yet');
    mkdirSync(join(own, '.rig', 'logs', 'sim'), { recursive: true });
    assert.doesNotThrow(() => refuseLinkedFolders(folders, own));

    for (const [link, target] of [
      ['test-results', '../elsewhere'], // out of the checkout
      ['test-results', '.rig'], // to another folder in it
      ['test-results', 'nowhere'], // to nothing
    ]) {
      symlinkSync(target, join(own, link));
      assert.throws(() => refuseLinkedFolders(folders, own), /^Error: The rig's folder test-results is a link/);
      unlinkSync(join(own, link));
    }

    rmSync(join(own, '.rig'), { recursive: true });
    symlinkSync('../elsewhere', join(own, '.rig'));
    assert.throws(() => refuseLinkedFolders(folders, own), /\.rig is a link/);
    assert.throws(() => scratchList({ root: own }).folder('picture'), /\.rig is a link/);
    assert.deepEqual(readdirSync(join(root, 'elsewhere')), ['logs'], 'nothing was made behind the link');
    unlinkSync(join(own, '.rig'));

    mkdirSync(join(own, '.rig'));
    symlinkSync('../../elsewhere/logs', join(own, '.rig', 'logs'));
    assert.throws(() => refuseLinkedFolders(folders, own), /\.rig\/logs is a link/);
    unlinkSync(join(own, '.rig', 'logs'));
    writeFileSync(join(own, '.rig', 'logs'), '');
    assert.throws(() => refuseLinkedFolders(folders, own), /no folder/);
  }));

test('a checkout that is itself reached through a link is accepted', () =>
  inFolder((root) => {
    mkdirSync(join(root, 'checkout', '.rig'), { recursive: true });
    symlinkSync('checkout', join(root, 'link'));
    assert.doesNotThrow(() => refuseLinkedFolders(['.rig'], join(root, 'link')));
  }));

// ---------------------------------------------------------------- whose database it is

const OWN = 'postgresql://someone:hidden@127.0.0.1:33282/novagift_sim?schema=public';

/** A checkout as a folder of its own, with a record that names it. */
function checkoutIn(folder) {
  const root = join(folder, 'checkout');
  mkdirSync(join(root, '.rig'), { recursive: true });
  const file = join(root, '.rig', 'record.json');
  const record = { container: 'c'.repeat(64), owner: 'a'.repeat(32), root: rootDigest(root), volume: 'd'.repeat(64) };
  writeFileSync(file, JSON.stringify(record));
  return { folder, root, file, record };
}

/**
 * Stands in for the database client and writes down, in order, what is asked of it. `live` is what the database would
 * say about itself. Statements exist only inside its transaction: one that is made outside of it is an error here.
 */
function standInClient(live) {
  const asked = [];
  const statements = [];
  const tx = {
    $queryRaw: async (strings, ...values) => {
      asked.push('look');
      statements.push({ text: strings.join('?'), values });
      return [live];
    },
    ticketNftPilot: {
      deleteMany: async () => {
        asked.push('delete');
        return { count: 3 };
      },
    },
  };
  const client = {
    $transaction: async (run) => {
      asked.push('begin');
      try {
        const answer = await run(tx);
        asked.push('commit');
        return answer;
      } catch (error) {
        asked.push('undo');
        throw error;
      }
    },
    $disconnect: async () => asked.push('disconnect'),
  };
  const makeClient = async (address) => {
    asked.push(`client for ${address}`);
    return client;
  };
  return { asked, statements, makeClient };
}

/**
 * One attempt to delete rows. Everything is right except what is given: `sandboxed`, `address`, `read` (how the record
 * is read, from the checkout) and `live` (what the database says about itself, from the checkout's record).
 */
const attempt = ({ sandboxed = true, address = OWN, read = ({ file, root }) => readRecord(file, root), live = () => ({}), work } = {}) =>
  inFolder(async (folder) => {
    const checkout = checkoutIn(folder);
    const { asked, statements, makeClient } = standInClient({
      database: 'novagift_sim', schema: 'public', marker: markerOf(checkout.record), ...live(checkout.record),
    });
    const erase = (tx) => {
      asked.push('work');
      return tx.ticketNftPilot.deleteMany();
    };
    let answer;
    let refusal = null;
    try {
      answer = await inOwnDatabase(address, work ?? erase, { record: () => read(checkout), makeClient, sandboxed: () => sandboxed });
    } catch (error) {
      refusal = error.message;
    }
    return { answer, refusal, asked, statements };
  });

const CLIENT = `client for ${OWN}`;

test('in the sandbox, with the exact address, this checkout\'s record and its marker, the rows are deleted in the transaction that looked', async () => {
  const { answer, refusal, asked, statements } = await attempt();
  assert.equal(refusal, null);
  assert.deepEqual(asked, [CLIENT, 'begin', 'look', 'work', 'delete', 'commit', 'disconnect']);
  assert.deepEqual(answer, { count: 3 }, 'and what the work answers comes back');
  assert.equal(statements.length, 1, 'all three values are read in one statement');
  for (const part of [/current_database\(\)/, /current_schema\(\)/, /obj_description\(oid, 'pg_namespace'\)/]) assert.match(statements[0].text, part);
  assert.deepEqual(statements[0].values, [MARKER_SCHEMA]);
});

test('an error in the work undoes the transaction and comes back as it is', async () => {
  const { refusal, asked } = await attempt({
    work: async () => {
      throw new Error('the work failed');
    },
  });
  assert.equal(refusal, 'the work failed');
  assert.deepEqual(asked, [CLIENT, 'begin', 'look', 'undo', 'disconnect']);
});

const NO_CLIENT = []; // not even a client was made
const LOOKED_ONLY = [CLIENT, 'begin', 'look', 'undo', 'disconnect'];
const WRONG_ADDRESS = /the address is not novagift_sim on 127\.0\.0\.1:33282 with schema=public and nothing else/;
const WRONG_PLACE = /does not lead to schema public of novagift_sim/;
const WRONG_MARKER = /does not carry this checkout's marker/;

/** The record of `checkout`, copied with its whole .rig folder into another checkout and read there. */
function readInAnotherCheckout({ folder, root }) {
  const other = join(folder, 'another-checkout');
  mkdirSync(other);
  cpSync(join(root, '.rig'), join(other, '.rig'), { recursive: true });
  return readRecord(join(other, '.rig', 'record.json'), other);
}

// One thing is wrong in each. The work is never called: it would be in the list of what was asked.
for (const [what, wrong, reason, expected] of [
  ['outside the sandbox', { sandboxed: false }, /does not run in the sandbox/, NO_CLIENT],

  ['another port of this machine', { address: OWN.replace('33282', '25432') }, WRONG_ADDRESS, NO_CLIENT],
  ['another name for this machine', { address: OWN.replace('127.0.0.1', 'localhost') }, WRONG_ADDRESS, NO_CLIENT],
  ['another host', { address: OWN.replace('127.0.0.1', 'elsewhere.invalid') }, WRONG_ADDRESS, NO_CLIENT],
  ['another database in the path', { address: OWN.replace('/novagift_sim', '/postgres') }, WRONG_ADDRESS, NO_CLIENT],
  ['a longer path', { address: OWN.replace('/novagift_sim', '/novagift_sim/') }, WRONG_ADDRESS, NO_CLIENT],
  ['a host among the parameters, where Prisma would go', { address: `${OWN}&host=elsewhere.invalid` }, WRONG_ADDRESS, NO_CLIENT],
  ['a second schema', { address: `${OWN}&schema=other` }, WRONG_ADDRESS, NO_CLIENT],
  ['another schema', { address: OWN.replace('schema=public', 'schema=other') }, WRONG_ADDRESS, NO_CLIENT],
  ['no schema', { address: OWN.replace('?schema=public', '') }, WRONG_ADDRESS, NO_CLIENT],
  ['any other parameter', { address: `${OWN}&connection_limit=3` }, WRONG_ADDRESS, NO_CLIENT],
  ['no address at all', { address: '' }, WRONG_ADDRESS, NO_CLIENT],

  ['no record', { read: ({ root }) => readRecord(join(root, '.rig', 'none.json'), root) }, /has no ownership record/, NO_CLIENT],
  ['another checkout\'s record', { read: readInAnotherCheckout }, /made by another checkout/, NO_CLIENT],

  ['a connection to another database', { live: () => ({ database: 'postgres' }) }, WRONG_PLACE, LOOKED_ONLY],
  ['a connection to another schema', { live: () => ({ schema: 'other' }) }, WRONG_PLACE, LOOKED_ONLY],
  ['a database without a marker', { live: () => ({ marker: null }) }, WRONG_MARKER, LOOKED_ONLY],
  ['a marker with another owner value', { live: (own) => ({ marker: markerOf({ ...own, owner: 'b'.repeat(32) }) }) }, WRONG_MARKER, LOOKED_ONLY],
  ['a marker with another container', { live: (own) => ({ marker: markerOf({ ...own, container: 'd'.repeat(64) }) }) }, WRONG_MARKER, LOOKED_ONLY],
  ['a marker with another checkout', { live: (own) => ({ marker: markerOf({ ...own, root: 'e'.repeat(64) }) }) }, WRONG_MARKER, LOOKED_ONLY],
]) {
  test(`nothing is deleted: ${what}`, async () => {
    const { refusal, asked } = await attempt(wrong);
    assert.match(refusal ?? 'it was accepted', reason);
    assert.ok(!refusal.includes('hidden'), 'and the password is not quoted');
    assert.deepEqual(asked, expected);
  });
}

test('the check alone refuses outside the sandbox, before it looks at anything', { skip: insideSandbox() }, async () => {
  await assert.rejects(requireOwnDatabase(OWN), /delete nothing: this does not run in the sandbox/);
});
