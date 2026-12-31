import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Horizon, Keypair, Networks } from '@stellar/stellar-sdk';
import { startSimHorizon } from '../../rig/sim-horizon.mjs';
import { giveUsdc, pricesAsked, simulatedUsdc, stroops, usdcHeld } from './six-people-usdc.mjs';

async function simulator(t) {
  const dir = mkdtempSync(join(tmpdir(), 'six-people-usdc-'));
  const sim = await startSimHorizon({ port: 0, stateFile: join(dir, 'ledger.json') });
  t.after(async () => {
    await sim.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const horizon = sim.url;
  const person = async () => {
    const keys = Keypair.random();
    assert.equal((await fetch(horizon + '/friendbot?addr=' + keys.publicKey())).status, 200);
    return keys;
  };
  return { horizon, server: new Horizon.Server(horizon, { allowHttp: true }), person };
}

test('an amount is read into stroops exactly', () => {
  assert.equal(stroops('9.0000000'), 90_000_000n);
  assert.equal(stroops('1.809'), 18_090_000n);
  assert.equal(stroops('250'), 2_500_000_000n);
});

test('somebody gets simulated USDC from the helper, and the market is not asked for a price by it', async (t) => {
  const { horizon, server, person } = await simulator(t);
  const [helper, sam] = [await person(), await person()];
  const asset = await simulatedUsdc(horizon);
  assert.equal(asset.getCode(), 'USDC');
  assert.equal(await usdcHeld(server, sam.publicKey(), asset), null, 'no line for USDC yet');
  await giveUsdc({ server, network: Networks.TESTNET, asset, from: helper, to: sam, amount: '250' });
  assert.equal(await usdcHeld(server, sam.publicKey(), asset), 2_500_000_000n);
  assert.equal(await pricesAsked(horizon), 0);
});

test('every price that was asked for is counted, whichever way the market was asked', async (t) => {
  const { horizon, person } = await simulator(t);
  const sam = await person();
  await fetch(horizon + '/paths/strict-receive?source_account=' + sam.publicKey() + '&destination_asset_type=native&destination_amount=9');
  await fetch(horizon + '/paths/strict-send?source_asset_type=native&source_amount=9&destination_account=' + sam.publicKey());
  assert.equal(await pricesAsked(horizon), 2);
});
