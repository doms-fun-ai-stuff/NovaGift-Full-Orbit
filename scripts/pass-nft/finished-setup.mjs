// For the tests of what reads a finished setup and for testnet-rehearsal.mjs only: a state directory in the form in which
// a finished setup leaves it (chain/chain.mjs, CHAIN.md), with keys made here and now and for nothing else. No network has
// ever heard of any of its accounts, and no contract exists at the address that follows from it.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Account, BASE_FEE, Keypair, SorobanDataBuilder, Transaction, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { NETWORK, NETWORK_PASSPHRASE } from './setup-steps.mjs';
import { collectionAddress, plannedOperations } from './testnet-settings.mjs';

/** The budget that the made-up setup was "made with", and what its three transactions were "charged" in all. */
export const SETUP_BUDGET_STROOPS = 100_000_000;
export const SETUP_CHARGED_STROOPS = 200 + 15_200_000 + 420_000;

/** The latest valid time of each made-up transaction, in unix seconds, and when its ledger "closed". */
const MAX_TIME = 1_798_761_600;
const CLOSED_AT = new Date((MAX_TIME - 60) * 1_000).toISOString();

/** One unsigned transaction of the made-up setup, with the fee that it offers. A call of a contract carries resource data. */
function unsignedOf(source, operations, feeStroops, callsContract) {
  const builder = new TransactionBuilder(new Account(source, '41'), {
    fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE, timebounds: { minTime: 0, maxTime: MAX_TIME },
  });
  for (const operation of operations) builder.addOperation(operation);
  if (callsContract) builder.setSorobanData(new SorobanDataBuilder().build());
  const envelope = xdr.TransactionEnvelope.fromXDR(builder.build().toXDR(), 'base64');
  envelope.v1().tx().fee(feeStroops);
  return envelope.toXDR('base64');
}

/**
 * Writes state.json and the two key files into `dir`, which it makes itself: modes 700 and 600, as the tool does.
 * `change` gets the state before it is written, for a test that wants one thing of it different. Answers the two key
 * pairs, the state as it was written, and the address of its collection.
 *
 * Each of the three actions is whole: every field that the tool records, with the unsigned transaction and the hash that
 * follows from it. So the chain tool itself reads this setup, as testnet-settings.mjs does (chain.test.mjs holds that).
 *
 * With `sendRecord`, the path of sends.json, it also writes the two records that a judge's own setup leaves beside the
 * keys (judge-setup.mjs), and makes their folder with mode 700 if it is not there: the setup's own, with the request to
 * the faucet and one entry for each of the three transactions with the fee that it bid, and the collection's count,
 * mints-<collection>.json, with nothing in it. The hashes in the entries are random: nothing here was signed.
 */
export function writeFinishedSetup(dir, { change = () => {}, sendRecord } = {}) {
  const issuer = Keypair.random();
  const recipient = Keypair.random();
  const bank = Keypair.random().publicKey();
  const wasm = Buffer.concat([Buffer.from('\0asm', 'latin1'), randomBytes(32)]);
  const who = {
    settings: {
      network: NETWORK,
      passphrase: NETWORK_PASSPHRASE,
      issuer: issuer.publicKey(),
      baseUri: 'https://novapass.invalid/after-hours/',
      name: 'After Hours',
      symbol: 'AFTR',
      wasmSha256: createHash('sha256').update(wasm).digest('hex'),
      salt: randomBytes(32).toString('hex'),
    },
    recipient: recipient.publicKey(),
  };
  const at = new Date().toISOString();
  const action = (n, step, source, feeStroops, feeChargedStroops, more = {}) => {
    const unsignedXdr = unsignedOf(source, plannedOperations(step, who, { budgetStroops: SETUP_BUDGET_STROOPS, wasm }), feeStroops, step !== 'fund');
    return {
      n, status: 'succeeded', at, step, approval: 'a made-up setup, for a test', ...more,
      hash: new Transaction(unsignedXdr, NETWORK_PASSPHRASE).hash().toString('hex'),
      feeStroops, preparedAt: MAX_TIME - 90, maxTime: MAX_TIME, unsignedXdr, ledger: 1_000 + n, closedAt: CLOSED_AT, feeChargedStroops,
    };
  };
  const state = {
    version: 1,
    ...who,
    maxTransactions: 3,
    // The fees are those of a setup that went as planned: the bank's 200, an upload and a creation below their highest.
    actions: [
      action(1, 'fund', bank, 200, 200, {
        budgetStroops: SETUP_BUDGET_STROOPS,
        bank,
        accounts: { at, same: true, issuerStroops: String(SETUP_BUDGET_STROOPS + 10_000_000), issuerControl: 'single_key', recipientStroops: '10000000' },
      }),
      action(2, 'upload', who.settings.issuer, 16_700_000, 15_200_000),
      action(3, 'deploy', who.settings.issuer, 500_000, 420_000),
    ],
    readBack: { at, same: true },
  };
  const collection = collectionAddress(who.settings);
  const sent = state.actions.map(({ feeStroops }) => ({ sha256: randomBytes(32).toString('hex'), first: at, times: 1, bidStroops: feeStroops }));
  change(state);
  mkdirSync(dir, { mode: 0o700 });
  const write = (file, text) => writeFileSync(file, `${text}\n`, { mode: 0o600, flag: 'wx' });
  write(join(dir, 'state.json'), JSON.stringify(state, null, 2));
  write(join(dir, 'issuer.key'), issuer.secret());
  write(join(dir, 'recipient.key'), recipient.secret());
  if (sendRecord !== undefined) {
    mkdirSync(dirname(sendRecord), { recursive: true, mode: 0o700 });
    write(sendRecord, JSON.stringify({ version: 1, friendbot: true, sent }));
    write(join(dirname(sendRecord), `mints-${collection.toLowerCase()}.json`), JSON.stringify({ version: 1, friendbot: false, sent: [] }));
  }
  return { issuer, recipient, state, collection };
}
