import { expect } from '@playwright/test';
import { Account, Asset, Horizon, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { SETTLE_MS, horizonJson, toStroops, waitForTransaction } from './ledger';
import { countFaucet, stopLive, submitGuarded } from './ledger-guard';
import type { Rig } from './rig';

/** Circle's USDC on Stellar Testnet (pinned: many other Testnet assets use the code USDC). */
export const CIRCLE_TESTNET_USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

/** The USDC the rig's payouts deliver: the simulator's own (with its fixed rate), or Circle's on Testnet. */
export async function usdcAsset(rig: Rig): Promise<{ issuer: string; usdcPerXlm: number | null }> {
  if (rig.mode === 'testnet') return { issuer: CIRCLE_TESTNET_USDC_ISSUER, usdcPerXlm: null };
  const res = await fetch(`${rig.horizon}/__sim/assets`);
  if (!res.ok) throw new Error(`the simulated Horizon answered HTTP ${res.status} for /__sim/assets`);
  const { usdc, market } = (await res.json()) as { usdc: { issuer: string }; market: { usdcPerXlm: string } };
  return { issuer: usdc.issuer, usdcPerXlm: Number(market.usdcPerXlm) };
}

/** The one account a test asks the public faucet for. It is counted against the session's twelve, and HTTP 429 there ends the run. */
async function fundNewAccount(rig: Rig, accountId: string): Promise<void> {
  countFaucet(rig, accountId);
  const url = rig.mode === 'sim' ? `${rig.horizon}/friendbot?addr=${accountId}` : `https://friendbot.stellar.org/?addr=${accountId}`;
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetch(url);
    if (res.ok) return;
    if (res.status === 429 && rig.mode === 'testnet') {
      stopLive(rig, 'Friendbot answered HTTP 429', { ledger: true });
      throw new Error('Friendbot answered HTTP 429: the run ends here');
    }
    if (attempt === 4) throw new Error(`Friendbot answered HTTP ${res.status} four times`);
    await new Promise((done) => setTimeout(done, attempt * 3000));
  }
}

/** The sequence of an account that the faucet has just made: the ledger's reader may not show it at once. */
async function newSequence(rig: Rig, accountId: string): Promise<string> {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const account = await horizonJson<{ sequence: string }>(rig, `/accounts/${accountId}`);
    if (account) return account.sequence;
    if (Date.now() > deadline) throw new Error(`the account the faucet made is not on Horizon after ${SETTLE_MS / 1000} s`);
    await new Promise((done) => setTimeout(done, 1500));
  }
}

/**
 * The USDC an account has from the faucet that made it: none on Testnet and on a copy that demo:verify started itself
 * (RIG_OWN_COPY=1, scripts/rig/verify.mjs), whatever that copy says. Any other simulated copy can be one that gives some
 * (npm run demo and the walkthrough; demo:verify also runs on a copy that is already up) and says so on /health.
 */
export async function faucetUsdc(rig: Rig): Promise<bigint> {
  if (rig.mode === 'testnet' || process.env.RIG_OWN_COPY === '1') return 0n;
  const res = await fetch(`${rig.horizon}/health`);
  if (!res.ok) throw new Error(`the simulated Horizon answered HTTP ${res.status} for /health`);
  const { simulatedFriendbotUsdc } = (await res.json()) as { simulatedFriendbotUsdc?: string };
  return toStroops(simulatedFriendbotUsdc ?? '0');
}

/**
 * A new guest wallet that can hold USDC: created by Friendbot, then the guest signs its own change-trust for `issuer`
 * (as a wallet app would). It comes back once the transaction, its one operation and the line, holding what the faucet
 * gives and nothing else, are all to be seen: what is missing is read again, reading only; what contradicts fails at once.
 */
export async function openUsdcWallet(rig: Rig, issuer: string): Promise<Keypair> {
  const wallet = Keypair.random();
  await fundNewAccount(rig, wallet.publicKey());
  const server = new Horizon.Server(rig.horizon, { allowHttp: rig.mode === 'sim' });
  const account = new Account(wallet.publicKey(), await newSequence(rig, wallet.publicKey()));
  const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: rig.networkPassphrase })
    .addOperation(Operation.changeTrust({ asset: new Asset('USDC', issuer) }))
    .setTimeout(60)
    .build();
  tx.sign(wallet);
  const hash = await submitGuarded(rig, server, tx, { signer: wallet, trustline: issuer });
  const seen = await waitForTransaction(rig, hash);
  expect([seen.successful, seen.source, seen.operations.map(({ type }) => type)], 'the guest opened one trustline').toEqual([true, wallet.publicKey(), ['change_trust']]);
  await expectUsdcArrived(rig, wallet.publicKey(), issuer, await faucetUsdc(rig));
  return wallet;
}

/** Waits until the account's USDC line holds exactly this much. No line or less is read again until the time is up; more fails at once. */
export async function expectUsdcArrived(rig: Rig, accountId: string, issuer: string, want: bigint): Promise<void> {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const now = await usdcBalance(rig, accountId, issuer);
    if (now === want) return;
    if ((now ?? 0n) > want || Date.now() > deadline) expect(now, 'the USDC line holds what it was sent').toBe(want);
    await new Promise((done) => setTimeout(done, 1500));
  }
}

/** The account's USDC balance for `issuer` in 7-decimal units, or null without a trustline. */
export async function usdcBalance(rig: Rig, accountId: string, issuer: string): Promise<bigint | null> {
  const account = await horizonJson<{ balances: Array<{ asset_code?: string; asset_issuer?: string; balance: string }> }>(rig, `/accounts/${accountId}`);
  const line = account?.balances.find((b) => b.asset_code === 'USDC' && b.asset_issuer === issuer);
  return line ? toStroops(line.balance) : null;
}

/** A path payment as Horizon records it: XLM sent, the asset and amount delivered. */
export interface PathPayment {
  successful: boolean;
  ledger: number;
  source: string;
  type: string;
  destination: string;
  sentXlm: bigint;
  delivered: bigint;
  assetCode: string | null;
  assetIssuer: string | null;
}

/** Null while Horizon does not know it, or not its operation yet. */
export async function readPathPayment(rig: Rig, hash: string): Promise<PathPayment | null> {
  const tx = await horizonJson<{ successful: boolean; ledger: number; source_account: string }>(rig, `/transactions/${hash}`);
  if (!tx) return null;
  const ops = await horizonJson<{
    _embedded: { records: Array<{ type: string; to?: string; amount?: string; source_amount?: string; source_asset_type?: string; asset_code?: string; asset_issuer?: string }> };
  }>(rig, `/transactions/${hash}/operations?limit=10`);
  const records = ops?._embedded.records ?? [];
  if (!records.length && tx.successful) return null;
  if (records.length !== 1) throw new Error(`${hash} has ${records.length} operations, expected one path payment`);
  const [op] = records;
  return {
    successful: tx.successful,
    ledger: Number(tx.ledger),
    source: tx.source_account,
    type: op.type,
    destination: op.to ?? '',
    sentXlm: op.source_asset_type === 'native' ? toStroops(op.source_amount ?? '0') : -1n,
    delivered: toStroops(op.amount ?? '0'),
    assetCode: op.asset_code ?? null,
    assetIssuer: op.asset_issuer ?? null,
  };
}
