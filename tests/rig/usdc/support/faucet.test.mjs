// node --import tsx --test tests/rig/usdc/support/faucet.test.mjs
// What a journey expects a new account to hold in USDC (tests/rig/support/usdc.ts). demo:verify's own copy gives none, so
// there the walk must fail if one does; only a copy that was already up is asked what it gives.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { faucetUsdc } from '../../support/usdc.ts';

let gives; // simulatedFriendbotUsdc on /health, as a simulator with SIM_DEMO_USDC=1 has it; undefined: not there
let asked = 0;
let rig;
const sim = createServer((req, res) => {
  asked += 1;
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, simulatedFriendbotUsdc: gives }));
});
before(async () => {
  await new Promise((done) => sim.listen(0, '127.0.0.1', done));
  rig = { mode: 'sim', horizon: `http://127.0.0.1:${sim.address().port}` };
});
after(() => {
  delete process.env.RIG_OWN_COPY;
  sim.close();
});

test('on a copy demo:verify started itself a new account must hold no USDC, whatever that copy says it gives', async () => {
  process.env.RIG_OWN_COPY = '1';
  gives = '250';
  assert.deepEqual([await faucetUsdc(rig), asked], [0n, 0]);
});

test('a copy that was already up is asked: 250 beside npm run demo, none on one that says nothing; Testnet never gives any', async () => {
  for (const own of ['0', undefined]) {
    if (own === undefined) delete process.env.RIG_OWN_COPY;
    else process.env.RIG_OWN_COPY = own;
    gives = '250';
    assert.equal(await faucetUsdc(rig), 2_500_000_000n);
    gives = undefined;
    assert.equal(await faucetUsdc(rig), 0n);
  }
  const before = asked;
  assert.deepEqual([await faucetUsdc({ ...rig, mode: 'testnet' }), asked], [0n, before]);
});

test('demo:verify says which of the two it is, either way, so that the shell it runs in cannot', () => {
  const source = readFileSync(new URL('../../../../scripts/rig/verify.mjs', import.meta.url), 'utf8');
  assert.match(source, /runJourneys\(\{[^}]*RIG_OWN_COPY: rig \? '1' : '0' \}, freshApi\)/);
});
