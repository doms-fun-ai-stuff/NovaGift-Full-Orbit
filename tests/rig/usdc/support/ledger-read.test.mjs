// node --import tsx --test tests/rig/usdc/support/ledger-read.test.mjs   (npm run test:usdc:support)
// How a journey reads Horizon (tests/rig/support/ledger.ts, horizonJson) when an answer is bad, against a stand-in: on Testnet a run
// that has paid already is not given up for one HTTP 5xx, and "too many requests" is never asked again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { horizonJson } from '../../support/ledger.ts';

/** Horizon as a list of answers, one for each request; time does not pass. */
async function reading(rig, ...statuses) {
  const [fetched, waited] = [globalThis.fetch, globalThis.setTimeout];
  const asked = [];
  const waits = [];
  globalThis.fetch = async (url) => {
    asked.push(url);
    return new Response('{"id":"x"}', { status: statuses[asked.length - 1] ?? 200 });
  };
  globalThis.setTimeout = (done, ms) => {
    if ([3000, 6000].includes(ms)) waits.push(ms); // the pace of two reads a second waits too, and is not what is tested
    return waited(done, 0);
  };
  try {
    const answer = await horizonJson(rig, '/accounts/G?x=1').catch((error) => error.message);
    return { answer, asked: asked.length, waits };
  } finally {
    globalThis.fetch = fetched;
    globalThis.setTimeout = waited;
  }
}
const testnet = { mode: 'testnet', horizon: 'https://horizon.test' };

test('on Testnet an HTTP 5xx is asked again twice and no more, and nothing else is', async () => {
  assert.deepEqual(await reading(testnet), { answer: { id: 'x' }, asked: 1, waits: [] });
  assert.deepEqual(await reading(testnet, 503, 200), { answer: { id: 'x' }, asked: 2, waits: [3000] });
  assert.deepEqual(await reading(testnet, 504, 500, 200), { answer: { id: 'x' }, asked: 3, waits: [3000, 6000] });
  assert.deepEqual(await reading(testnet, 500, 500, 500), { answer: 'Horizon answered HTTP 500 for /accounts/G', asked: 3, waits: [3000, 6000] });
  assert.deepEqual(await reading(testnet, 429), { answer: 'Horizon answered HTTP 429 for /accounts/G', asked: 1, waits: [] }, 'whoever asks too much is not asked again');
  assert.deepEqual(await reading(testnet, 400), { answer: 'Horizon answered HTTP 400 for /accounts/G', asked: 1, waits: [] });
  assert.deepEqual(await reading(testnet, 404), { answer: null, asked: 1, waits: [] });
});

test('on the simulation it is as before: 429 is read again, a server error is not', async () => {
  const sim = { mode: 'sim', horizon: 'http://127.0.0.1:1' };
  assert.deepEqual(await reading(sim, 429, 200), { answer: { id: 'x' }, asked: 2, waits: [3000] });
  assert.deepEqual(await reading(sim, 500), { answer: 'Horizon answered HTTP 500 for /accounts/G', asked: 1, waits: [] });
});
