// What the ledger itself says about a keepsake NFT, asked by other code than the app's server: for the end of the Testnet
// journey (testnet-journey.mjs), and before it, so that the server is not made to find out that a number is taken.
// It has no key and cannot send: the chain tool's reader is made without one (chain/keyless.mjs), and the client of the
// second read stops every method but the two it names. Loading this file asks nothing.
//
// Two reads, because the first is not wholly other code. The tool's reader asks owner_of and token_uri through the
// server's own driver class, in this process, without a key, and with its own check of the network. A mistake in that
// class would be in both. So the same three facts are read once more with nothing of the server's: the calls are built
// here with the Stellar library, and the transaction's status is the word in the RPC's own answer.
import { Account, BASE_FEE, Contract, TransactionBuilder, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { Reader, checkAccess, openClient } from './chain/keyless.mjs';

/** The way to the ledger, judged by the chain tool's own rules: loopback, and the approval's reference for Testnet. */
const accessOf = ({ setup, rpcUrl, approval }) => checkAccess(setup.settings, rpcUrl, { PASS_NFT_TESTNET_APPROVAL: approval });

/** Whether the contract has issued this number already. */
export async function isIssued({ tokenNumber, ...way }) {
  const reader = await Reader.open(way.setup.settings, accessOf(way));
  return (await reader.token(tokenNumber)).issued;
}

/**
 * Answers { collection, byTheTool, byItself }: the contract's address as the tool works it out, and twice
 * { owner, uri, status, ledger } for this number and this transaction. `status` is "success" in the tool's words and
 * "SUCCESS" in the RPC's. The tool counts a transaction as successful only when the answer's envelope has its hash.
 */
export async function readIndependently({ tokenNumber, txHash, ...way }) {
  const { settings } = way.setup;
  const access = accessOf(way);
  const reader = await Reader.open(settings, access);
  const issued = await reader.token(tokenNumber);
  const transaction = await reader.lookup(txHash);

  const client = openClient(access.rpcUrl, new Set(['simulateTransaction', 'getTransaction']));
  const ask = async (name) => {
    // A call that is only ever simulated, so its sequence number and its missing time limit mean nothing.
    const call = new TransactionBuilder(new Account(settings.issuer, '0'), { fee: BASE_FEE, networkPassphrase: settings.passphrase })
      .addOperation(new Contract(way.setup.collection).call(name, xdr.ScVal.scvU32(tokenNumber)))
      .setTimeout(0)
      .build();
    const answer = await client.simulateTransaction(call);
    return rpc.Api.isSimulationError(answer) || !answer.result ? null : scValToNative(answer.result.retval);
  };
  const [owner, uri] = [await ask('owner_of'), await ask('token_uri')];
  // The raw answer: the library's own reading of it would also take the result apart, which nobody asks here.
  const { status, ledger = null } = await client._getTransaction(txHash);
  return {
    collection: reader.contract,
    byTheTool: { owner: issued.owner ?? null, uri: issued.uri ?? null, status: transaction.status, ledger: transaction.ledger ?? null },
    byItself: { owner, uri, status, ledger },
  };
}
