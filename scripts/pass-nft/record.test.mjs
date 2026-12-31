// The ownership record's rules, with files in a temporary folder of this test's own. Nothing is started.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { markerOf, readRecord, rootDigest } from './record.mjs';

const OWNER = 'ab'.repeat(16);
const CONTAINER = 'cd'.repeat(32);
const VOLUME = '12'.repeat(32);

/** A made-up checkout and a second one, each a real folder; `run` gets the first one's record path. */
function withCheckouts(run) {
  const base = mkdtempSync(join(tmpdir(), 'pass-nft-record-'));
  try {
    const [here, elsewhere] = ['here', 'elsewhere'].map((name) => join(base, name));
    for (const folder of [here, elsewhere]) mkdirSync(folder);
    return run({ here, elsewhere, file: join(here, 'record.json') });
  } finally {
    rmSync(base, { recursive: true });
  }
}
const write = (file, record) => writeFileSync(file, typeof record === 'string' ? record : JSON.stringify(record));

test('no record answers null', () => {
  withCheckouts(({ here, file }) => assert.equal(readRecord(file, here), null));
});

test('this checkout\'s record is answered as it is: before anything exists, with a volume, with both', () => {
  withCheckouts(({ here, file }) => {
    for (const [container, volume] of [['', ''], ['', VOLUME], [CONTAINER, VOLUME]]) {
      const record = { container, owner: OWNER, root: rootDigest(here), volume };
      write(file, record);
      assert.deepEqual(readRecord(file, here), record);
    }
  });
});

test('a record that another checkout made is refused: a copied .rig names another place', () => {
  withCheckouts(({ here, elsewhere, file }) => {
    write(file, { container: CONTAINER, owner: OWNER, root: rootDigest(elsewhere), volume: VOLUME });
    assert.throws(() => readRecord(file, here), /made by another checkout/);
    assert.notEqual(rootDigest(here), rootDigest(elsewhere));
  });
});

test('a link in the record\'s place is refused, even to a record that would be right', () => {
  withCheckouts(({ here, file }) => {
    const real = join(here, 'real.json');
    write(real, { container: CONTAINER, owner: OWNER, root: rootDigest(here), volume: VOLUME });
    symlinkSync(real, file);
    assert.throws(() => readRecord(file, here), /a link or cannot be opened/);
  });
});

test('a record out of its form is refused', () => {
  withCheckouts(({ here, file }) => {
    const good = { container: CONTAINER, owner: OWNER, root: rootDigest(here), volume: VOLUME };
    const bad = [
      'not json', '[]', 'null', '"text"',
      { ...good, owner: OWNER.slice(2) }, { ...good, owner: OWNER.toUpperCase() }, { ...good, container: 'cd' },
      { ...good, container: null }, { ...good, root: 'x' }, { ...good, extra: '1' },
      { ...good, volume: 'novagift-orbit-pgdata-7850' }, { ...good, volume: null }, // never a name that somebody chose
      { container: CONTAINER, owner: OWNER, root: rootDigest(here) }, // the form before the volume was recorded
      { container: CONTAINER, owner: OWNER, volume: VOLUME },
    ];
    for (const record of bad) {
      write(file, record);
      assert.throws(() => readRecord(file, here), /cannot be read/, JSON.stringify(record));
    }
  });
});

test('a folder in the record\'s place is refused', () => {
  withCheckouts(({ here, file }) => {
    mkdirSync(file);
    assert.throws(() => readRecord(file, here), /cannot be read/);
  });
});

test('the marker names the owner value, the container and the checkout, in that order', () => {
  assert.equal(markerOf({ owner: OWNER, container: CONTAINER, root: 'ef'.repeat(32) }), `novapass-nft-rig:${OWNER}:${CONTAINER}:${'ef'.repeat(32)}`);
});
