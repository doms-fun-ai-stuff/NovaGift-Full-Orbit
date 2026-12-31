// The USDC that Sam pays a campaign with, on the simulated ledger only. He opens a line for the simulator's own USDC, and the
// helper buys him some at the simulator's market, before the run's starting point: nothing of it is part of the story, and
// nothing of it touches NovaGift's account. Also the two figures the ledger alone can tell: how much USDC somebody holds,
// and how often the market was asked for a price.
import { Asset, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

/** More XLM than any market of the simulator asks for the USDC of one run: a price above it ends the run. */
const SPEND_AT_MOST = '5000';

/** An amount as the ledger writes it, in stroops. */
export function stroops(amount) {
  const [whole, part = ''] = String(amount).split('.');
  return BigInt(whole + part.padEnd(7, '0'));
}

async function control(horizon, name) {
  const res = await fetch(horizon + '/__sim/' + name);
  if (!res.ok) throw new Error('the simulator answered ' + res.status + ' for ' + name);
  return res.json();
}
export async function simulatedUsdc(horizon) {
  const { usdc } = await control(horizon, 'assets');
  return new Asset(usdc.code, usdc.issuer);
}
/** How often the market was asked for a price since this ledger was made. */
export async function pricesAsked(horizon) {
  const { counts } = await control(horizon, 'path-requests');
  return Object.values(counts).reduce((sum, count) => sum + count, 0);
}
/** In stroops; null without a line for it. */
export async function usdcHeld(server, account, asset) {
  const line = (await server.loadAccount(account)).balances.find((held) => held.asset_code === asset.getCode() && held.asset_issuer === asset.getIssuer());
  return line ? stroops(line.balance) : null;
}

export async function giveUsdc({ server, network, asset, from, to, amount }) {
  const send = async (keys, operation) => {
    const tx = new TransactionBuilder(await server.loadAccount(keys.publicKey()), { fee: '100', networkPassphrase: network }).addOperation(operation).setTimeout(60).build();
    tx.sign(keys);
    await server.submitTransaction(tx);
  };
  await send(to, Operation.changeTrust({ asset }));
  await send(from, Operation.pathPaymentStrictReceive({ sendAsset: Asset.native(), sendMax: SPEND_AT_MOST, destination: to.publicKey(), destAsset: asset, destAmount: amount, path: [] }));
}
