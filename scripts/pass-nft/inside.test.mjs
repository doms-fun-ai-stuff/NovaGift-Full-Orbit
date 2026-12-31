// The three parts of inside.mjs that can be tested without starting anything: what its lines may hold, which names
// count as a killed run's half-written copy of one file, and which record of the public picture counts. The last one
// with small files in the picture's place, in temporary folders of this test's own.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { PICTURE, RECORD } from './artwork-record.mjs';
import { leftoverOf, pictureFits, plain } from './inside.mjs';

test('several lines become one', () => {
  assert.equal(plain('Invalid call:\n\n  no answer\n'), 'Invalid call: | no answer');
});

test('an absolute path loses every folder, a user\'s name included', () => {
  assert.equal(plain('EROFS: open \'/home/someone/work/app/file.json\''), 'EROFS: open \'…/file.json\'');
  assert.equal(plain('at file:///home/someone/app/sim.mjs:30'), 'at …/sim.mjs:30');
  assert.equal(plain('no such folder: /home/someone'), 'no such folder: …');
});

test('a path inside the checkout and a local address stay readable', () => {
  for (const text of ['see .rig/logs/sim-7850/api.log', 'http://127.0.0.1:31850/api/health', '127.0.0.1:33282']) assert.equal(plain(text), text);
});

test('a half-written copy is the file\'s own name, a process id and .tmp, and nothing else', () => {
  const leftover = leftoverOf('/home/someone/app/.rig/run.sim.json');
  for (const name of ['run.sim.json.7.tmp', 'run.sim.json.4194304.tmp']) assert.equal(leftover(name), true, name);
  const others = [
    'run.sim.json', 'run.sim.json.tmp', 'run.sim.json..tmp', 'run.sim.json.12a.tmp', 'run.sim.json.-1.tmp',
    'run.sim.json.7.tmp.bak', 'xrun.sim.json.7.tmp', 'other.123.tmp', 'sim-7850.env.123.tmp', 'run.sim.jsonx7.tmp',
    'run.sim.json.7.TMP', '.7.tmp',
  ];
  for (const name of others) assert.equal(leftover(name), false, name);
});

test('of the picture only its half-written copies are leftovers: never the picture itself, nor the spare names of the proof that changes it', () => {
  const leftover = leftoverOf(join('/home/someone/app', PICTURE));
  const picture = basename(PICTURE);
  assert.equal(leftover(`${picture}.7.tmp`), true);
  for (const name of [picture, `nft_picture_${'a'.repeat(32)}-recorded.png`, `nft_picture_${'a'.repeat(32)}-changed.png`]) assert.equal(leftover(name), false, name);
});

const digest = (text) => createHash('sha256').update(text).digest('hex');
const [TRACKED, PAINTED] = ['the tracked picture', 'a picture painted here'];
const PAINTED_RECORD = '.rig/pass-nft-artwork.json';
const trackedRecord = JSON.stringify({ file: PICTURE, sha256: digest(TRACKED), bytes: TRACKED.length });
const paintedRecord = (text) => JSON.stringify({ file: PICTURE, sha256: digest(text) });

/** What pictureFits says of a made-up checkout with these files, when the settings name the hash of `named`. */
function fits(files, named, change = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'inside-test-'));
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    change(root);
    return pictureFits(named === null ? {} : { PASS_NFT_ARTWORK_SHA256: digest(named) }, root);
  } finally {
    rmSync(root, { recursive: true });
  }
}

test('the tracked record counts where the picture is the one it names, with no record of run paint or with an old one', () => {
  const files = { [RECORD]: trackedRecord, [PICTURE]: TRACKED };
  assert.equal(fits(files, TRACKED), true);
  assert.equal(fits({ ...files, [PAINTED_RECORD]: paintedRecord(PAINTED) }, TRACKED), true, 'an old record of a painted picture');
  // The settings have to name this very picture all the same.
  assert.equal(fits(files, null), false);
  assert.equal(fits(files, PAINTED), false);
  assert.equal(fits({ ...files, [PAINTED_RECORD]: paintedRecord(PAINTED) }, PAINTED), false);
});

test('any other picture needs the record that run paint wrote, and has to be the one it names', () => {
  const files = { [RECORD]: trackedRecord, [PICTURE]: PAINTED, [PAINTED_RECORD]: paintedRecord(PAINTED) };
  assert.equal(fits(files, PAINTED), true);
  assert.equal(fits({ [PICTURE]: PAINTED, [PAINTED_RECORD]: paintedRecord(PAINTED) }, PAINTED), true, 'a checkout without the tracked record');
  assert.equal(fits({ [RECORD]: trackedRecord, [PICTURE]: PAINTED }, PAINTED), false, 'no record of it');
  assert.equal(fits({ [PICTURE]: TRACKED }, TRACKED), false, 'no record at all');
  assert.equal(fits({ ...files, [PICTURE]: 'a third picture' }, PAINTED), false);
  assert.equal(fits({ ...files, [PICTURE]: 'a third picture' }, 'a third picture'), false);
  assert.equal(fits({ ...files, [PAINTED_RECORD]: JSON.stringify({ file: 'public/pass-nft/another.png', sha256: digest(PAINTED) }) }, PAINTED), false, 'a record of another file');
  assert.equal(fits({ ...files, [PAINTED_RECORD]: 'not json' }, PAINTED), false);
});

test('no picture, and a link in its place or in the place of the record in .rig, fit nothing', () => {
  assert.equal(fits({ [RECORD]: trackedRecord, [PAINTED_RECORD]: paintedRecord(TRACKED) }, TRACKED), false);
  const linked = (path) => (root) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    symlinkSync(join(root, 'elsewhere'), join(root, path));
  };
  assert.equal(fits({ [RECORD]: trackedRecord, elsewhere: TRACKED }, TRACKED, linked(PICTURE)), false, 'a link to the very bytes');
  assert.equal(fits({ [PICTURE]: PAINTED, elsewhere: paintedRecord(PAINTED) }, PAINTED, linked(PAINTED_RECORD)), false);
});
