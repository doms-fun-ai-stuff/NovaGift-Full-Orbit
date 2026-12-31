import { Keypair, Networks, TransactionBuilder, type FeeBumpTransaction, type Transaction } from '@stellar/stellar-sdk';
import { wrongNetworkProblem, type WalletProblem } from './walletProblems';

/**
 * True when the transaction carries a valid signature by this account over its
 * own hash. Wallets sign with whatever account they are using now, which can
 * differ from the one NovaGift last saw (xBull is restored from its last-seen
 * address without asking it), so every payment checks this before submitting.
 */
export function signedBy(tx: Transaction | FeeBumpTransaction, publicKey: string): boolean {
  const signer = Keypair.fromPublicKey(publicKey);
  const hash = tx.hash();
  return tx.signatures.some((s) => signer.verify(hash, s.signature()));
}

/**
 * Asked only after signedBy has refused a transaction: is it refused because this account signed it for the public
 * network (a network's name is part of what is signed)? Then the wrong-network problem to tell the person, else null.
 * The answer chooses the sentence and never accepts anything. On the public network that signature is a real one, so
 * nothing of it is handed on: the problem holds words only. When it cannot be told, the answer is null: the caller
 * refuses with its own sentence, as without this question.
 */
export function signedForPublicNetwork(refused: Transaction | FeeBumpTransaction, publicKey: string): WalletProblem | null {
  try {
    const there = TransactionBuilder.fromXDR(refused.toXDR(), Networks.PUBLIC);
    return signedBy(there, publicKey) ? wrongNetworkProblem('PUBLIC', true) : null;
  } catch {
    return null;
  }
}
