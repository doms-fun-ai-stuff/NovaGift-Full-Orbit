import { Server, Api } from '@stellar/stellar-sdk/rpc';
import { Transaction, xdr, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { logger } from './log.js';
import { config } from '../config.js';
import { createHash } from 'node:crypto';

interface VerifyClaimTxParams {
  txHash: string;
  envelopeId: string;
  contractId: string;
  recipient: string;
  rpcUrl: string;
  escrowPreimage?: string;
}

interface VerifyClaimTxResult {
  success: boolean;
  error?: string;
  details?: {
    ledger: number;
    createdAt: string;
    operations: number;
  };
}

/**
 * Verify that a transaction hash represents a valid claim for a specific envelope
 * @param params Verification parameters
 * @returns Verification result with details or error
 */
export async function verifyClaimTransaction(
  params: VerifyClaimTxParams
): Promise<VerifyClaimTxResult> {
  const { txHash, envelopeId, contractId, recipient, rpcUrl } = params;

  try {
    const server = new Server(rpcUrl);

    // Get the transaction from the network
    const response = await server.getTransaction(txHash);

    // Check if transaction was successful
    if (response.status !== Api.GetTransactionStatus.SUCCESS) {
      return {
        success: false,
        error: `Transaction status: ${response.status}`,
      };
    }

    // Get the transaction envelope
    if (!response.envelopeXdr) {
      return {
        success: false,
        error: 'Transaction envelope not found',
      };
    }

    // Parse the transaction envelope once
    // response.envelopeXdr might be a string or already parsed
    const envelope =
      typeof response.envelopeXdr === 'string'
        ? xdr.TransactionEnvelope.fromXDR(response.envelopeXdr, 'base64')
        : response.envelopeXdr;

    // Extract the inner transaction (handle fee bump transactions)
    let tx: Transaction;
    if (envelope.switch() === xdr.EnvelopeType.envelopeTypeTxFeeBump()) {
      const feeBumpEnvelope = envelope.feeBump();
      const innerEnvelope = feeBumpEnvelope.tx().innerTx();
      // Convert inner envelope to transaction
      tx = TransactionBuilder.fromXDR(
        innerEnvelope.toXDR('base64'),
        config.networkPassphrase
      ) as Transaction;
    } else {
      // Reuse the parsed envelope
      tx = TransactionBuilder.fromXDR(
        envelope.toXDR('base64'),
        config.networkPassphrase
      ) as Transaction;
    }

    // Check operations for contract invocation
    let hasValidClaimOp = false;
    let operationCount = 0;

    for (const op of tx.operations) {
      operationCount++;

      // Check if this is an invokeHostFunction operation (all contract calls are this type)
      if (op.type === 'invokeHostFunction') {
        const hostFunc = (op as any).func as xdr.HostFunction;

        // Check if this is a contract invocation (not other host function types)
        if (
          hostFunc.switch().value === xdr.HostFunctionType.hostFunctionTypeInvokeContract().value
        ) {
          const invokeArgs = hostFunc.invokeContract();

          // Extract contract address - convert from ScAddress to string
          const raw = invokeArgs.contractAddress().contractId();
          // Convert Hash to Buffer - Hash is already a valid byte array
          const contractAddress = StrKey.encodeContract(raw as any);

          // Extract function name
          const functionName = invokeArgs.functionName().toString();

          // Verify the contract ID matches
          if (contractAddress === contractId) {
            // Check if the function is 'claim' or 'open'
            if (functionName === 'claim' || functionName === 'open') {
              const args = invokeArgs.args();
              if (params.escrowPreimage) {
                // The shared escrow contract hosts many gifts. A successful
                // invocation for a different gift or wallet is not a receipt.
                if (functionName !== 'claim' || args.length !== 3 ||
                    !Buffer.from(args[0].bytes()).equals(createHash('sha256').update(envelopeId).digest()) ||
                    StrKey.encodeEd25519PublicKey(args[1].address().accountId().ed25519()) !== recipient ||
                    Buffer.from(args[2].bytes()).toString('hex') !== params.escrowPreimage) continue;
              } else if (args.length > 0) {
                // Existing per-gift contracts use either (recipient) or (id, recipient).
                const address = args[args.length - 1].address();
                if (StrKey.encodeEd25519PublicKey(address.accountId().ed25519()) !== recipient) continue;
              }

              hasValidClaimOp = true;

              logger.info(
                {
                  txHash,
                  contractId,
                  contractAddress,
                  function: functionName,
                  envelopeId,
                },
                'Found valid claim operation in transaction'
              );
            }
          }
        }
      }
    }

    if (!hasValidClaimOp) {
      return {
        success: false,
        error: 'Transaction does not contain a valid claim operation for this envelope',
      };
    }

    // Additional verification: Check if the transaction source matches recipient
    // This helps ensure the right person is claiming
    const txSource = tx.source;
    if (txSource !== recipient) {
      logger.warn(
        {
          txHash,
          expectedRecipient: recipient,
          actualSource: txSource,
        },
        'Transaction source does not match expected recipient'
      );

      return { success: false, error: 'Unexpected transaction source' };
    }

    return {
      success: true,
      details: {
        ledger: response.ledger || 0,
        createdAt: response.createdAt ? String(response.createdAt) : new Date().toISOString(),
        operations: operationCount,
      },
    };
  } catch (error) {
    logger.error(
      {
        error,
        txHash,
        envelopeId,
      },
      'Failed to verify claim transaction'
    );

    return {
      success: false,
      error: error instanceof Error ? error.message : 'Transaction verification failed',
    };
  }
}

/**
 * Extract contract invocation details from a transaction
 * Useful for debugging and detailed verification
 */
export function extractContractInvocation(
  envelopeXdr: string,
  networkPassphrase?: string
): { contractId?: string; functionName?: string; args?: any[] } | null {
  try {
    const envelope = xdr.TransactionEnvelope.fromXDR(envelopeXdr, 'base64');

    // Parse the transaction directly from the envelope
    let tx: Transaction;
    if (envelope.switch() === xdr.EnvelopeType.envelopeTypeTxFeeBump()) {
      const feeBump = envelope.feeBump();
      const innerTx = feeBump.tx().innerTx();
      // Convert inner transaction to Transaction object
      tx = TransactionBuilder.fromXDR(
        innerTx.toXDR('base64'),
        networkPassphrase || config.networkPassphrase
      ) as Transaction;
    } else {
      // Parse the regular transaction
      tx = TransactionBuilder.fromXDR(
        envelope.toXDR('base64'),
        networkPassphrase || config.networkPassphrase
      ) as Transaction;
    }

    // Find contract invocation operations
    for (const op of tx.operations) {
      if (op.type === 'invokeHostFunction') {
        const hostFunc = (op as any).func as xdr.HostFunction;

        // Check if this is a contract invocation
        if (
          hostFunc.switch().value === xdr.HostFunctionType.hostFunctionTypeInvokeContract().value
        ) {
          const invokeArgs = hostFunc.invokeContract();

          // Extract contract address
          const raw = invokeArgs.contractAddress().contractId();
          // Convert Hash to Buffer - Hash is already a valid byte array
          const contractId = StrKey.encodeContract(raw as any);

          // Extract function name
          const functionName = invokeArgs.functionName().toString();

          // Extract arguments (as XDR ScVal objects)
          const args = invokeArgs.args();

          return {
            contractId,
            functionName,
            args: args ? args.map((arg) => arg) : [],
          };
        }
      }
    }

    return null;
  } catch (error) {
    logger.error({ error }, 'Failed to extract contract invocation');
    return null;
  }
}
