import { Account, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

// An unsigned testnet transaction for exercising serialization in mocked payment flows.
// No wallet keys, signatures or live submission.
export const publicAddress = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const transaction = new TransactionBuilder(new Account(publicAddress, '0'), {
  fee: '100',
  networkPassphrase: Networks.TESTNET,
})
  .addOperation(Operation.manageData({ name: 'fixture', value: 'offline' }))
  .setTimeout(30)
  .build();
export const testXdr = transaction.toXDR();
export const testHash = transaction.hash().toString('hex');
