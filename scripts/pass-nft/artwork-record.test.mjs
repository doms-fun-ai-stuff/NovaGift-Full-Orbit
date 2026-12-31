// What the tracked record of the public picture is read as (artwork-record.mjs), with a small file in the picture's
// place in a temporary folder of this test's own. The real picture can be left out of a checkout, so nothing here
// needs it. Nothing is started.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { ROOT } from '../rig/lib/config.mjs';
import { PICTURE, RECORD, recordedArtwork } from './artwork-record.mjs';

const BYTES = Buffer.from('a small file that stands for the picture');
const SHA256 = createHash('sha256').update(BYTES).digest('hex');
const GOOD = { file: PICTURE, sha256: SHA256, bytes: BYTES.length };

/** A made-up checkout. A record that is not text is written as JSON; what is not given is not there. */
function inCheckout({ record, picture }, run) {
  const root = mkdtempSync(join(tmpdir(), 'pass-nft-artwork-'));
  const write = (name, content) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  };
  try {
    if (record !== undefined) write(RECORD, typeof record === 'string' ? record : JSON.stringify(record));
    if (picture !== undefined) write(PICTURE, picture);
    return run(root);
  } finally {
    rmSync(root, { recursive: true });
  }
}
const answerFor = (checkout) => inCheckout(checkout, recordedArtwork);

test('the recorded picture is answered with its hash, and a note in the record changes nothing', () => {
  assert.deepEqual(answerFor({ record: GOOD, picture: BYTES }), { sha256: SHA256 });
  assert.deepEqual(answerFor({ record: { ...GOOD, note: 'some words' }, picture: BYTES }), { sha256: SHA256 });
});

test('without the picture the answer is a reason and no hash', () => {
  assert.deepEqual(answerFor({ record: GOOD }), { reason: 'no_picture' });
  // A folder of that name is no picture either.
  inCheckout({ record: GOOD }, (root) => {
    mkdirSync(join(root, PICTURE), { recursive: true });
    assert.deepEqual(recordedArtwork(root), { reason: 'no_picture' });
  });
});

test('a file with other bytes is another picture: of the same length, longer, or empty', () => {
  const sameLength = Buffer.from(BYTES);
  sameLength[0] ^= 1;
  for (const picture of [sameLength, Buffer.concat([BYTES, Buffer.from('!')]), Buffer.alloc(0)]) {
    assert.deepEqual(answerFor({ record: GOOD, picture }), { reason: 'other_picture' });
  }
  // The hash is right and the recorded size is not: the record does not describe this file.
  assert.deepEqual(answerFor({ record: { ...GOOD, bytes: BYTES.length + 1 }, picture: BYTES }), { reason: 'other_picture' });
});

test('a missing record, or one out of its form, is no record, even beside the right picture', () => {
  const { file, sha256, bytes } = GOOD;
  const bad = [
    undefined, '', 'not json', 'null', '[]', '"text"', {},
    { sha256, bytes }, { file, bytes }, { file, sha256 },
    { ...GOOD, file: 'public/pass-nft/another.png' }, // the server never serves another file
    { ...GOOD, sha256: SHA256.toUpperCase() }, { ...GOOD, sha256: SHA256.slice(1) }, { ...GOOD, sha256: [SHA256] },
    { ...GOOD, bytes: String(bytes) }, { ...GOOD, bytes: 0 }, { ...GOOD, bytes: bytes + 0.5 },
  ];
  for (const record of bad) {
    assert.deepEqual(answerFor({ record, picture: BYTES }), { reason: 'no_record' }, JSON.stringify(record));
  }
});

test('this checkout\'s own record is in its form, whether or not the picture is here', () => {
  const record = JSON.parse(readFileSync(join(ROOT, RECORD), 'utf8'));
  assert.equal(record.file, PICTURE);
  // The picture may be left out. Whatever is or is not in its place, the record itself has to be readable.
  assert.notEqual(recordedArtwork().reason, 'no_record');
});
