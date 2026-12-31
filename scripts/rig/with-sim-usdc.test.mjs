import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkAssetsUrl, readSimIssuer } from './with-sim-usdc.mjs';

const ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

async function serve(handler) {
  const server = createServer(handler);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${server.address().port}/__sim/assets`, close: () => new Promise((done) => server.close(done)) };
}

test('waits for the simulated Horizon and returns its USDC issuer', async () => {
  let calls = 0;
  const sim = await serve((req, res) => {
    calls += 1;
    if (calls < 3) return res.writeHead(503).end();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ usdc: { code: 'USDC', issuer: ISSUER }, market: {} }));
  });
  try {
    assert.equal(await readSimIssuer(sim.url, { intervalMs: 20 }), ISSUER);
    assert.equal(calls, 3);
  } finally {
    await sim.close();
  }
});

test('refuses an answer without a valid issuer, and gives up after the timeout', async () => {
  const sim = await serve((req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ usdc: { issuer: 'nope' } })));
  try {
    await assert.rejects(readSimIssuer(sim.url, { intervalMs: 20 }), /without a valid usdc.issuer/);
  } finally {
    await sim.close();
  }
  const down = await serve((req, res) => res.writeHead(503).end());
  try {
    await assert.rejects(readSimIssuer(down.url, { timeoutMs: 150, intervalMs: 20 }), /did not publish its USDC issuer.*HTTP 503/);
  } finally {
    await down.close();
  }
});

test('the process it starts gets the simulator\'s issuer in place of the empty one a rig process is given', async () => {
  const sim = await serve((req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ usdc: { issuer: ISSUER } })));
  try {
    const wrapper = fileURLToPath(new URL('./with-sim-usdc.mjs', import.meta.url));
    const child = spawn(process.execPath, [wrapper, process.execPath, '--print', '"started with " + process.env.USDC_ISSUER'], { env: { PATH: process.env.PATH, USDC_ISSUER: '', SIM_ASSETS_URL: sim.url } });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    assert.equal(await new Promise((done) => child.on('close', done)), 0);
    assert.match(output, new RegExp(`^started with ${ISSUER}$`, 'm'));
  } finally {
    await sim.close();
  }
});

test('only a loopback http URL is accepted', () => {
  assert.equal(checkAssetsUrl('http://127.0.0.1:24080/__sim/assets'), 'http://127.0.0.1:24080/__sim/assets');
  assert.throws(() => checkAssetsUrl('https://horizon-testnet.stellar.org/__sim/assets'), /loopback/);
  assert.throws(() => checkAssetsUrl('http://10.0.0.5:24080/__sim/assets'), /loopback/);
  assert.throws(() => checkAssetsUrl('not a url'), /not a URL/);
});
