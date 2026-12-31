/**
 * Transaction utilities for Stellar operations
 */

import {
  Transaction,
  FeeBumpTransaction,
  Keypair,
  xdr,
  TransactionBuilder,
} from '@stellar/stellar-sdk';

/**
 * Get the inner source account from a transaction
 * Handles both regular transactions and fee bump transactions
 */
export function getInnerSource(
  tx: Transaction | FeeBumpTransaction | xdr.TransactionEnvelope
): string {
  // If it's an XDR envelope, parse it first
  if (tx instanceof xdr.TransactionEnvelope) {
    const parsed = TransactionBuilder.fromXDR(tx.toXDR('base64'), '') as Transaction;
    return getInnerSource(parsed);
  }

  // If it's a fee bump transaction, get the inner transaction source
  if (tx instanceof FeeBumpTransaction) {
    return tx.innerTransaction.source;
  }

  // Regular transaction
  if (tx instanceof Transaction) {
    return tx.source;
  }

  throw new Error('Invalid transaction type');
}

/**
 * Check if a transaction has a signature from a specific account
 */
export function hasSignatureFrom(tx: Transaction | FeeBumpTransaction, publicKey: string): boolean {
  try {
    const keypair = Keypair.fromPublicKey(publicKey);
    const signatures = tx.signatures;

    // Check each signature
    for (const sig of signatures) {
      try {
        // Verify the signature belongs to this public key
        const hint = keypair.signatureHint().toString('hex');
        const sigHint = sig.hint().toString('hex');

        if (hint === sigHint) {
          return true;
        }
      } catch {
        // Signature doesn't match, continue checking
        continue;
      }
    }

    return false;
  } catch (err) {
    console.error('Error checking signature:', err);
    return false;
  }
}

/**
 * Extract memo from transaction
 */
export function extractMemo(tx: Transaction | FeeBumpTransaction): string | null {
  const innerTx = tx instanceof FeeBumpTransaction ? tx.innerTransaction : tx;

  if (!innerTx.memo || innerTx.memo.type === 'none') {
    return null;
  }

  switch (innerTx.memo.type) {
    case 'text':
      return innerTx.memo.value?.toString() || null;
    case 'id':
      return String(innerTx.memo.value) || null;
    case 'hash':
    case 'return':
      // Ensure Buffer is converted to hex string
      if (
        innerTx.memo.value &&
        typeof innerTx.memo.value === 'object' &&
        'toString' in innerTx.memo.value
      ) {
        return innerTx.memo.value.toString('hex');
      }
      return null;
    default:
      return null;
  }
}

/**
 * Get transaction hash
 */
export function getTxHash(tx: Transaction | FeeBumpTransaction): string {
  return tx.hash().toString('hex');
}
