// Test helper (not a test): an in-process simulated Horizon from
// scripts/rig/sim-horizon.mjs on a free loopback port with a throwaway ledger
// file, plus a few direct moves the tests use to set up or disturb a run.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { startSimHorizon } from '../../rig/sim-horizon.mjs';
import { createHorizonClient } from './horizon-client.mjs';

export async function startFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'ng-rehearsal-'));
  const sim = await startSimHorizon({ port: 0, stateFile: join(dir, 'ledger.json') });
  const fixture = {
    dir,
    url: sim.url,
    ledger: sim.ledger,
    networkPassphrase: Networks.TESTNET,
    txCount: () => Object.keys(sim.ledger.state.transactions).length,
    balance: (publicKey) => (sim.ledger.account(publicKey) ? BigInt(sim.ledger.account(publicKey).balance) : null),
    client: (options = {}) => createHorizonClient({ baseUrl: sim.url, ratePerSecond: 1000, budget: 10_000, ...options }),
    async fund(publicKey) {
      const res = await fetch(`${sim.url}/friendbot?addr=${publicKey}`);
      if (res.status !== 200) throw new Error(`friendbot HTTP ${res.status}`);
      return res.json();
    },
    async fault(name, times = 1) {
      await fetch(`${sim.url}/__sim/faults`, { method: 'POST', body: JSON.stringify({ fault: name, times }) });
    },
    /** Signs and applies a payment straight on the sim ledger (outside the runner). */
    pay(fromKeypair, to, amount, { sequence } = {}) {
      const account = sim.ledger.account(fromKeypair.publicKey());
      const tx = new TransactionBuilder(new Account(fromKeypair.publicKey(), sequence ?? account.sequence), { fee: '100', networkPassphrase: Networks.TESTNET })
        .addOperation(Operation.payment({ destination: to, asset: Asset.native(), amount: String(amount) }))
        .setTimeout(60)
        .build();
      tx.sign(fromKeypair);
      return sim.ledger.submit(tx.toEnvelope().toXDR('base64'));
    },
    /** Signs and applies any one operation straight on the sim ledger; returns the ledger record. */
    run(keypair, operation, memo) {
      const account = sim.ledger.account(keypair.publicKey());
      const builder = new TransactionBuilder(new Account(keypair.publicKey(), account.sequence), { fee: '100', networkPassphrase: Networks.TESTNET }).addOperation(operation);
      if (memo) builder.addMemo(Memo.text(memo));
      const tx = builder.setTimeout(60).build();
      tx.sign(keypair);
      const outcome = sim.ledger.submit(tx.toEnvelope().toXDR('base64'));
      if (outcome.kind !== 'included') throw new Error(`sim refused the transaction: ${outcome.code ?? outcome.kind}`);
      return outcome.record;
    },
    async usdc() {
      return (await (await fetch(`${sim.url}/__sim/assets`)).json()).usdc;
    },
    async close() {
      await sim.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return fixture;
}

/** n random keypairs by role name. */
export const keypairs = (...roles) => Object.fromEntries(roles.map((role) => [role, Keypair.random()]));

/** wallet-set entries from keypairs (test only). */
export const entriesOf = (pairs) => Object.fromEntries(Object.entries(pairs).map(([role, pair]) => [role, { publicKey: pair.publicKey(), secret: pair.secret() }]));
