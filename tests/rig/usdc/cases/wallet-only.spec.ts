import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { Asset, Horizon, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { portOffset } from '../../../../scripts/rig/lib/config.mjs';
import { balance } from '../../support/ledger';
import { usdcBalance } from '../../support/usdc';
import { EVIDENCE, FEE, HOST_USDC, HOST_XLM, RATE_USDC_PER_XLM, fixed7, setMarket, simAssets, stranger } from '../support/fixture';
import { localRig } from '../support/local';
import { writeOpening } from '../support/records.mjs';

/**
 * The reverse conversion (exactly 10 USDC for XLM, with a spending cap), done by the team's own wallet script and never
 * by the app: there is no screen for it, on purpose. The script writes this case's evidence itself.
 */
test('case wallet-only', async () => {
  const rig = localRig();
  const script = (...args: string[]) => {
    const out = spawnSync(process.execPath, ['scripts/optc/wallet-reverse.mjs', EVIDENCE, ...args], { encoding: 'utf8', env: process.env });
    const text = `${out.stdout}${out.stderr}`.trim().split('\n').filter((l) => l.startsWith('[optc]')).join(' | ');
    console.log(`[wallet-only] exit ${out.status} ${text}`);
    expect(out.status, text).toBe(0);
    return text;
  };
  const began = Date.now();
  script('--init');
  // The key stays in the rehearsal's private role file: it is read here only to open the wallet's USDC line.
  const roles = JSON.parse(readFileSync(resolve(`.rig/rehearsal/wallets.sim-${portOffset()}.json`), 'utf8')) as { wallets: { roundTripA: { secret: string } } };
  const wallet = Keypair.fromSecret(roles.wallets.roundTripA.secret);
  const host = wallet.publicKey();
  const { issuer } = await simAssets(rig);
  await setMarket(rig, { usdcPerXlm: RATE_USDC_PER_XLM });
  const usdc = new Asset('USDC', issuer);
  const funder = await stranger(rig);
  const server = new Horizon.Server(rig.horizon, { allowHttp: true });
  for (const [signer, operation] of [
    [funder, Operation.createAccount({ destination: host, startingBalance: fixed7(HOST_XLM + FEE) })],
    [wallet, Operation.changeTrust({ asset: usdc })],
    [funder, Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: '5000', destination: host, destAsset: usdc, destAmount: fixed7(HOST_USDC), path: [] })],
  ] as const) {
    const tx = new TransactionBuilder(await server.loadAccount(signer.publicKey()), { fee: FEE.toString(), networkPassphrase: rig.networkPassphrase }).addOperation(operation).setTimeout(60).build();
    tx.sign(signer);
    await server.submitTransaction(tx);
  }
  const holds = async () => ({ xlm: (await balance(rig, host))!, usdc: (await usdcBalance(rig, host, issuer))! });
  const before = await holds();
  expect(before).toEqual({ xlm: HOST_XLM, usdc: HOST_USDC });
  writeOpening(EVIDENCE);
  const started = Date.now();
  const said = script();
  const after = await holds();
  const dir = resolve(EVIDENCE, 'wallet-only');
  mkdirSync(dir, { recursive: true });
  const milestones = readFileSync(resolve(dir, 'milestones.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { t: string; name: string });
  const spent = /([\d.]+) spent/.exec(said)?.[1];
  const agree = after.usdc - before.usdc === 100_000_000n && fixed7(before.xlm - after.xlm - FEE) === spent;
  writeFileSync(resolve(dir, 'run.json'), `${JSON.stringify({ case: 'wallet-only', outcome: agree ? 'ran' : 'failed', trace: milestones.map((m) => m.name), missing: [], journeyMs: Date.now() - started, totalMs: Date.now() - began, milestones, notes: [said] }, null, 2)}\n`);
  expect(agree, 'the balances read here agree with what the script reported').toBe(true);
});
