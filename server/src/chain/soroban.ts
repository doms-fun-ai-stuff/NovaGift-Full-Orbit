/**
 * Soroban RPC utilities for contract interactions
 *
 * This module provides helpers for building and submitting Soroban transactions
 */

import {
  Transaction,
  TransactionBuilder,
  BASE_FEE,
  Account,
  Contract,
  xdr,
} from '@stellar/stellar-sdk';
import { Server } from '@stellar/stellar-sdk/rpc';
import { env } from '../config/env.js';

/**
 * Get configured Soroban RPC server instance
 */
export function getServer(): Server {
  return new Server(env.SOROBAN_RPC_URL);
}

/**
 * Build a contract invocation transaction
 */
export async function buildInvokeTx(params: {
  contractId: string;
  method: string;
  args: xdr.ScVal[];
  source: Account;
  server?: Server;
}): Promise<Transaction> {
  const { contractId, method, args, source, server = getServer() } = params;

  // Create contract instance
  const contract = new Contract(contractId);

  // Build transaction with contract call
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: env.NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(30)
    .build();

  // Prepare transaction (simulate and add resource estimation)
  try {
    const prepared = await server.prepareTransaction(tx);
    return prepared as Transaction;
  } catch (error) {
    console.error('Failed to prepare transaction:', error);
    throw error;
  }
}

/**
 * Submit a signed transaction to the network
 */
export async function submitTx(signedTx: Transaction, server?: Server): Promise<string> {
  const rpcServer = server || getServer();
  const response = await rpcServer.sendTransaction(signedTx);

  if (response.status === 'ERROR') {
    throw new Error(`Transaction submission failed: ${response.errorResult}`);
  }

  return response.hash;
}
