// The file that the door phone's simulated camera plays, and what a failed door step may print. It starts no browser.
//   node --test scripts/pass-nft/door.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// support.mjs, which door.mjs uses, refuses to be loaded for any other rig.
Object.assign(process.env, { NOVAGIFT_PASS_NFT: '1', RIG_PORT_OFFSET: '7850' });
const { DARK, HEADER, PLANE_AT, doorSays, showIn, videoOf } = await import('./door.mjs');

const PLANE = 1280 * 720;
/** A picture in which every row and most neighbours differ, so that a shifted copy is not the same. */
const PICTURE = Buffer.from(Uint8Array.from({ length: PLANE }, (_, at) => at % 251));

test('the header is one that Chromium reads: one line, a colour it knows, and FRAME within the first 200 bytes', () => {
  const text = HEADER.toString('latin1');
  assert.equal(text.indexOf('\n'), text.length - 1);
  const words = text.trim().split(' ');
  assert.deepEqual(words.slice(0, 3), ['YUV4MPEG2', 'W1280', 'H720']);
  const colours = words.filter((word) => word.startsWith('C'));
  assert.equal(colours.length, 1);
  assert.ok(['C420', 'C420jpeg', 'C420mpeg2', 'C420paldv'].includes(colours[0]), colours[0]);
  const at = videoOf([DARK]).indexOf('FRAME');
  assert.equal(at, HEADER.length);
  assert.ok(at + 'FRAME'.length <= 200);
  assert.equal(PLANE_AT, HEADER.length + 'FRAME\n'.length);
});

test('each frame has its word, its grey values and half as many bytes without colour', () => {
  for (const planes of [[DARK], [DARK, PICTURE, DARK]]) {
    assert.equal(videoOf(planes).length, HEADER.length + planes.length * (6 + (PLANE * 3) / 2));
  }
  const second = videoOf([DARK, PICTURE]).subarray(HEADER.length + 6 + (PLANE * 3) / 2);
  assert.equal(second.subarray(0, 6).toString('latin1'), 'FRAME\n');
  assert.ok(second.subarray(6, 6 + PLANE).equals(PICTURE));
  assert.ok(second.subarray(6 + PLANE).every((value) => value === 128));
});

test('another picture replaces exactly the grey values, and one of a wrong size changes nothing', () => {
  const folder = mkdtempSync(join(tmpdir(), 'pass-nft-door-test-'));
  const file = join(folder, 'camera.y4m');
  try {
    const before = videoOf([DARK]);
    writeFileSync(file, before, { mode: 0o600 });
    showIn(file, PICTURE);
    const after = readFileSync(file);
    assert.equal(after.length, before.length);
    assert.ok(after.subarray(0, PLANE_AT).equals(before.subarray(0, PLANE_AT)), 'what comes before');
    assert.ok(after.subarray(PLANE_AT, PLANE_AT + PLANE).equals(PICTURE), 'the picture');
    assert.ok(after.subarray(PLANE_AT + PLANE).equals(before.subarray(PLANE_AT + PLANE)), 'what comes after');

    for (const wrong of [PICTURE.subarray(1), Buffer.alloc(PLANE + 1), Buffer.alloc(0), undefined]) {
      assert.throws(() => showIn(file, wrong), /^Error: Check failed at a picture for the camera/);
      assert.throws(() => videoOf([wrong]), /^Error: Check failed at a picture for the camera/);
    }
    assert.ok(readFileSync(file).equals(after), 'nothing was written');

    showIn(file, DARK);
    assert.ok(readFileSync(file).equals(before), 'dark again');
  } finally {
    rmSync(file, { force: true });
    rmdirSync(folder);
  }
});

const PAUSED = { status: 'Scanning paused', step: null, marks: ['', 'Offline'], result: null, unanswered: false, online: false };

test('a failed door step says what the door page showed', () => {
  assert.equal(
    doorSays(PAUSED, 0, 'Ready to scan'),
    'the door page reads "Scanning paused" (mark: Offline; told it is online: false; scans sent: 0; result: none), not "Ready to scan"'
  );
  const refused = { ...PAUSED, status: 'Ready to scan', marks: ['Live'], result: 'DO NOT ADMIT', online: true };
  assert.match(doorSays(refused, 1, 'ADMIT'), /mark: Live; told it is online: true; scans sent: 1; result: "DO NOT ADMIT"\), not "ADMIT"$/);
  assert.match(doorSays({ ...PAUSED, unanswered: true }, 1, 'ADMIT'), /result: STOP, a scan without an answer/);
  const unpaired = { ...PAUSED, status: null, step: 'pairFailed', marks: [] };
  assert.match(doorSays(unpaired, 0, 'Ready to scan'), /shows no status, so it is not paired or not ready \(its step: pairFailed\) \(mark: none/);
  assert.match(doorSays(null, 0, 'Ready to scan'), /could not be read/);
});

test('words of the page that are not on the lists are never printed', () => {
  const unlisted = 'NGT1-somebody';
  for (const status of [unlisted, null]) {
    const said = doorSays({ status, step: unlisted, marks: [unlisted], result: unlisted, unanswered: false, online: unlisted }, 1, 'ADMIT');
    assert.ok(!said.includes(unlisted), status ? 'with a status' : 'without one');
  }
});
