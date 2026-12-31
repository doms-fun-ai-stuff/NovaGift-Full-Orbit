// node --import tsx --test tests/rig/usdc/support/test-browser.test.mjs   (npm run test:usdc:support)
// The engine of the journeys (tests/rig/support/test-browser.ts). No browser, no rig and no network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathOf, phoneIn, testBrowser } from '../../support/test-browser.ts';

test('without RIG_BROWSER the journeys run in Chromium, on Testnet too, and an unknown engine is refused', () => {
  for (const env of [{}, { RIG_BROWSER: '' }, { RIG_BROWSER: 'chromium' }, { RIG_MODE: 'testnet' }, { RIG_JUDGE_TESTNET: '1', RIG_BROWSER: 'chromium' }]) assert.equal(testBrowser(env), 'chromium');
  for (const engine of ['firefox', 'webkit']) assert.equal(testBrowser({ RIG_BROWSER: engine, RIG_MODE: 'sim' }), engine);
  for (const other of ['safari', 'Firefox', 'chromium ']) assert.throws(() => testBrowser({ RIG_BROWSER: other }), /is one of chromium, firefox, webkit/);
});

test('on Testnet no other engine runs: what limits the browser there is made for Chromium', () => {
  for (const env of [{ RIG_MODE: 'testnet' }, { RIG_JUDGE_TESTNET: '1' }]) {
    for (const engine of ['firefox', 'webkit']) assert.throws(() => testBrowser({ ...env, RIG_BROWSER: engine }), /for the local simulation/);
  }
});

test('the phone of each engine is one that the engine can play', () => {
  assert.match(phoneIn('webkit').userAgent, /iPhone/);
  assert.match(phoneIn('chromium').userAgent, /Pixel 5/);
  const firefox = phoneIn('firefox');
  assert.deepEqual([firefox.isMobile, firefox.userAgent, firefox.hasTouch, firefox.viewport.width], [undefined, undefined, true, 393]);
});

test('a path in the log carries no id, code or query', () => {
  const at = 'http://127.0.0.1:5173';
  assert.equal(pathOf(`${at}/api/qr/projects/cmj4x0k2v0001/deposits/prepare?key=1`), '/api/qr/projects/:id/deposits/prepare');
  assert.equal(pathOf(`${at}/qr-claim?code=K7MNP4QX`), '/qr-claim');
  assert.equal(pathOf(`${at}/api/qr/codes/K7MNP4QX/status`), '/api/qr/codes/:id/status');
  assert.equal(pathOf('about:blank'), 'blank');
});
