import assert from 'node:assert/strict';
import test from 'node:test';
import { STUDIO_READS_A_MINUTE, createPace, isStudioRead } from './six-people-room.mjs';

test('the reads the server counts against its 100 a minute, and no others', () => {
  for (const path of ['/api/qr/projects', '/api/qr/projects/cm1', '/api/qr/projects/cm1/funding', '/api/qr/projects/cm1/claim-passes', '/api/outbox/projects/cm1/payouts']) assert.equal(isStudioRead('GET', path, true), true, path);
  assert.equal(isStudioRead('GET', '/api/qr/projects', false), false);
  assert.equal(isStudioRead('POST', '/api/qr/projects', true), false);
  for (const path of ['/api/notifications', '/api/bound-gifts/x', '/api/qr/settings', '/api/aura']) assert.equal(isStudioRead('GET', path, true), false, path);
});

test('what needs a look at an account comes more than a second after the last one was ANSWERED, however slow that was', async () => {
  let now = 5000;
  const slept = [];
  const pace = createPace({ now: () => now, sleep: async (ms) => { slept.push(ms); now += ms; } });
  assert.equal(await pace.accountLook(async () => { now += 1600; return 'one'; }), 'one'); // a loaded machine
  now += 200;
  await assert.rejects(pace.accountLook(async () => { now += 10; throw new Error('refused'); }), /refused/);
  await pace.accountLook(async () => {});
  now += 3000;
  await pace.accountLook(async () => {});
  assert.deepEqual(slept, [1000, 1200]);
});

test('a page reads by itself: a person waits before opening it until all its reads fit, and what it read is counted', async () => {
  let now = 0;
  const waits = [];
  const pace = createPace({ now: () => now, sleep: async (ms) => { now += ms; }, waited: (why, ms) => waits.push(ms) });
  for (let i = 0; i < STUDIO_READS_A_MINUTE - 20; i += 1) { pace.noteStudioRead(); now += 100; }
  await pace.roomForStudio(20);
  assert.deepEqual(waits, []);
  for (let i = 0; i < 20; i += 1) pace.noteStudioRead();
  await pace.roomForStudio(5); // the five oldest have to be more than a minute old
  assert.equal(now, 400 + 61_000);
  assert.equal(waits.length, 1);
  await assert.rejects(pace.roomForStudio(STUDIO_READS_A_MINUTE + 1), /can never fit/);
  assert.equal(pace.busiest(), STUDIO_READS_A_MINUTE);
});

test('six people in one room: the next read waits until a place in the last minute is free, and the wait is said', async () => {
  let now = 0;
  const waits = [];
  const pace = createPace({ now: () => now, sleep: async (ms) => { now += ms; }, waited: (why, ms) => waits.push([why, ms]) });
  for (let i = 0; i < STUDIO_READS_A_MINUTE; i += 1) { await pace.studioRead(); now += 100; }
  assert.deepEqual(waits, []);
  await pace.studioRead();
  assert.equal(waits.length, 1);
  assert.match(waits[0][0], /Studio reads/);
  assert.equal(now, 61_000);
  assert.ok(STUDIO_READS_A_MINUTE < 100);
  assert.equal(pace.busiest(), STUDIO_READS_A_MINUTE);
});
