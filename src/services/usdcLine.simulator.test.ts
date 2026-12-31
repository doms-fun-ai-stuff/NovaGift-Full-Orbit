// @vitest-environment node
// The change against the local simulator itself (scripts/rig/sim-horizon.mjs, in this process on a loopback port): real
// signatures, real answers and the SDK's own errors. What each answer must lead to is in usdcLine.test.ts.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
// @ts-expect-error The rig publishes this JavaScript simulator without declarations.
import { SIM_USDC_ISSUER, startSimHorizon } from '../../scripts/rig/sim-horizon.mjs';

const { signXdr } = vi.hoisted(() => ({ signXdr: vi.fn() }));
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({ signXdr }) } }));
vi.mock('@/config/studioUsdc', () => ({ STUDIO_USDC_ISSUER: SIM_USDC_ISSUER }));

import { openUsdcLine, type LineStage } from './usdcLine';

const PASSPHRASE = Networks.TESTNET;
const stateDir = mkdtempSync(join(tmpdir(), 'usdc-line-'));
let sim: { url: string; ledger: { friendbot: (address: string) => unknown }; close: () => Promise<void> };
let server: Horizon.Server;
/** How far the ledger's clock is ahead of this device's, in milliseconds. */
let ahead = 0;

beforeAll(async () => {
  sim = await startSimHorizon({ port: 0, stateFile: join(stateDir, 'ledger.json'), networkPassphrase: PASSPHRASE, now: () => Date.now() + ahead });
  server = new Horizon.Server(sim.url, { allowHttp: true });
  vi.stubEnv('VITE_HORIZON_URL', sim.url);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await sim.close();
  rmSync(stateDir, { recursive: true, force: true });
});
afterEach(() => {
  ahead = 0;
  vi.clearAllMocks();
});

/** A wallet with this much XLM, opened by a payment as on Stellar; it signs whatever it is asked to. */
async function wallet(xlm: string): Promise<string> {
  const [funder, keys] = [Keypair.random(), Keypair.random()];
  sim.ledger.friendbot(funder.publicKey());
  const opening = new TransactionBuilder(await server.loadAccount(funder.publicKey()), { fee: '100', networkPassphrase: PASSPHRASE })
    .addOperation(Operation.createAccount({ destination: keys.publicKey(), startingBalance: xlm }))
    .setTimeout(60)
    .build();
  opening.sign(funder);
  await server.submitTransaction(opening);
  signXdr.mockImplementation(async (xdr: string) => {
    const tx = TransactionBuilder.fromXDR(xdr, PASSPHRASE);
    tx.sign(keys);
    return tx.toXDR();
  });
  return keys.publicKey();
}
const open = (owner: string, onStage?: (stage: LineStage) => void) =>
  openUsdcLine({ owner, issuer: SIM_USDC_ISSUER, network: 'simulated' }, { mayAsk: () => true, onStage });
const balances = async (owner: string) => (await server.loadAccount(owner)).balances;
const usdcLine = expect.objectContaining({ asset_code: 'USDC', asset_issuer: SIM_USDC_ISSUER, balance: '0.0000000' });
const fault = (name: string) => fetch(sim.url + '/__sim/faults', { method: 'POST', body: JSON.stringify({ fault: name }) });
/** How often each transaction was handed to the simulator, the wallet's opening aside. */
const submissions = async (): Promise<Record<string, number>> => (await (await fetch(sim.url + '/__sim/submissions')).json()).counts;
const askedHash = () => TransactionBuilder.fromXDR(signXdr.mock.calls[0][0], PASSPHRASE).hash().toString('hex');

describe('opening a USDC line on the local simulation', () => {
  it('gives a wallet with just enough XLM the line, and costs it the network fee only', async () => {
    const owner = await wallet('1.5001');
    await open(owner);
    expect(await balances(owner)).toEqual(
      expect.arrayContaining([usdcLine, expect.objectContaining({ asset_type: Asset.native().getAssetType(), balance: '1.5000900' })]),
    );
    // A second time there is nothing to sign.
    signXdr.mockClear();
    await open(owner);
    expect(signXdr).not.toHaveBeenCalled();
  });

  it('does not ask a wallet that cannot keep the reserve, or that is not on the ledger', async () => {
    await expect(open(await wallet('1.5'))).rejects.toMatchObject({ problem: 'not_enough_xlm' });
    await expect(open(Keypair.random().publicKey())).rejects.toMatchObject({ problem: 'no_account' });
    expect(signXdr).not.toHaveBeenCalled();
  });

  it('finds the line after an answer that never came, with the change submitted once', async () => {
    const owner = await wallet('5');
    await fault('apply-then-drop');
    await open(owner);
    expect(await balances(owner)).toEqual(expect.arrayContaining([usdcLine]));
    expect((await submissions())[askedHash()]).toBe(1);
  });

  it('does not call it refused when its sequence number was used meanwhile: the other change is looked for, and found', async () => {
    const owner = await wallet('5');
    await fault('tx_bad_seq');
    let other: Promise<unknown> | undefined;
    await open(owner, (stage) => {
      if (stage !== 'looking') return;
      // An earlier change for the same line reaches the ledger only now.
      other = server.loadAccount(owner).then(async (account) => {
        const change = new TransactionBuilder(account, { fee: '100', networkPassphrase: PASSPHRASE })
          .addOperation(Operation.changeTrust({ asset: new Asset('USDC', SIM_USDC_ISSUER) }))
          .setTimeout(60)
          .build();
        const signed = TransactionBuilder.fromXDR(await signXdr.getMockImplementation()!(change.toXDR()), PASSPHRASE);
        return server.submitTransaction(signed);
      });
    });
    expect(other).toBeDefined();
    await other;
    expect(await balances(owner)).toEqual(expect.arrayContaining([usdcLine]));
    expect((await submissions())[askedHash()]).toBe(1);
  }, 15_000);

  it('names the clock when the two minutes are over for the ledger but not for this device', async () => {
    const owner = await wallet('5');
    ahead = 180_000;
    await expect(open(owner)).rejects.toMatchObject({ problem: 'refused', message: expect.stringContaining("this device's clock may be behind") });
    expect(await balances(owner)).toHaveLength(1);
    expect((await submissions())[askedHash()]).toBe(1);
  });
});
