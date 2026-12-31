// Unit checks for claim-throughput.mjs: what it refuses, and how it names the limiter behind a 429.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readArgs, refusedBy, stats } from './claim-throughput.mjs';

const base = ['--config', 'normal', '--out', '/tmp/x.json'];

test('refuses offset 0, a missing offset and another offset in RIG_PORT_OFFSET', () => {
  assert.throws(() => readArgs(['--offset', '0', ...base], {}), /offset 0/);
  assert.throws(() => readArgs(base, {}), /--offset/);
  assert.throws(() => readArgs(['--offset', '4500', ...base], { RIG_PORT_OFFSET: '1000' }), /another offset/);
  assert.equal(readArgs(['--offset', '4500', ...base], { RIG_PORT_OFFSET: '4500' }).offset, 4500);
});

test('refuses any mode but sim, from the flag or from RIG_MODE', () => {
  assert.throws(() => readArgs(['--offset', '4500', '--mode', 'testnet', ...base], {}), /sim/);
  assert.throws(() => readArgs(['--offset', '4500', ...base], { RIG_MODE: 'testnet' }), /sim/);
});

test('needs a known configuration and an output file', () => {
  assert.throws(() => readArgs(['--offset', '4500', '--config', 'fast', '--out', '/tmp/x.json'], {}), /normal or judge/);
  assert.throws(() => readArgs(['--offset', '4500', '--config', 'judge'], {}), /--out/);
  assert.deepEqual(readArgs(['--offset', '4500', '--paces', '6,60', ...base], {}).paces, [6, 60]);
});

test('names the limiter behind a 429 from its body', () => {
  assert.equal(refusedBy({ status: 200, json: {}, text: '{}' }), null);
  assert.equal(refusedBy({ status: 429, json: { error: 'rate_limited', message: 'Too many requests' }, text: '' }), 'claim');
  assert.equal(refusedBy({ status: 429, json: { error: 'claim_rate_limited' }, text: '' }), 'claim');
  assert.equal(refusedBy({ status: 429, json: null, text: 'Too many requests, please try again later.' }), 'general');
  assert.equal(refusedBy({ status: 429, json: null, text: 'Too many payout option requests, please try again later' }), 'payout-options');
  assert.equal(refusedBy({ status: 429, json: { error: 'scan_throttled' }, text: '' }), 'other');
});

test('stats gives the median, the 90th percentile and the slowest', () => {
  assert.deepEqual(stats([3, 1, 2]), { n: 3, median: 2, p90: 3, max: 3 });
  assert.deepEqual(stats([4, 1, 2, 3]), { n: 4, median: 2.5, p90: 4, max: 4 });
  assert.equal(stats([]), null);
});
