import { shortAddress } from '@/lib/stellarAddress';
import { signedBy, signedForPublicNetwork } from '@/lib/wallet/signature';
import { FeeBumpTransaction, Horizon, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { useWalletStore } from '../stores/useWalletStore';
import { horizonEndpoint } from '../lib/stellarNet';
import { xlmToStroops } from '../lib/stellarAmount';
import { classifyWalletError, WalletProblemError } from '../lib/wallet/walletProblems';
import { SignNotWantedError } from '../lib/wallet/signNotWanted';

/** Where a payment is: waiting for the wallet's approval, or on its way to Stellar. */
export type PaymentStage = 'approving' | 'submitting';

export type XlmPaymentInput = {
  sourcePublicKey: string;
  destination: string;
  amount: string;
  memo?: string;
};

/**
 * The transaction was signed but Horizon did not accept it cleanly.
 * `outcome: 'rejected'` means that the network answered tx_failed. That is not always the ledger's word (a signature
 * below the account's threshold is refused with it before a ledger), so callers look the hash up all the same.
 * `outcome: 'unknown'` means it may still land (timeout, dropped connection),
 * or may have landed before this submit (`notTaken`), so callers should look
 * the hash up before asking anyone to pay again.
 * `notTaken`: the network answered and did not take this submit: it failed, or
 * for a reason it would also give for a payment that has already arrived.
 * `validUntil` (ms since epoch) is the transaction's time bound: after it, the
 * network can no longer apply it. null when the transaction has no time bound.
 */
export class PaymentSubmitError extends Error {
  constructor(
    message: string,
    readonly hash: string,
    readonly outcome: 'rejected' | 'unknown',
    readonly validUntil: number | null = null,
    readonly notTaken = false,
  ) {
    super(message);
    this.name = 'PaymentSubmitError';
  }
}

const wrong = (what: string): never => {
  throw new Error(`The payment NovaGift built has the wrong ${what}, so it was not signed. Please try again.`);
};

/**
 * The server builds the transaction, so check it says exactly what the page expects before the wallet is asked to
 * sign: one native payment, right source, destination, amount and memo. A mismatch stops here and nothing is signed.
 * Hands back the transaction and its one payment.
 */
function checkPayment(tx: Transaction | FeeBumpTransaction, input: XlmPaymentInput) {
  if (tx instanceof FeeBumpTransaction || tx.operations.length !== 1) return wrong('shape');
  const [op] = tx.operations;
  if (op.type !== 'payment') return wrong('operation type');
  if (tx.source !== input.sourcePublicKey) wrong('source account');
  if (op.destination !== input.destination) wrong('destination');
  if (!op.asset.isNative()) wrong('asset');
  if (xlmToStroops(op.amount) !== xlmToStroops(input.amount)) wrong('amount');
  const memo = tx.memo.type === 'text' ? String(tx.memo.value) : undefined;
  if (memo !== input.memo) wrong('memo');
  return { tx, op };
}

/**
 * The page that asked for this payment is gone, or another wallet took over the tab, before the wallet was
 * asked: nothing was signed and no wallet window was opened.
 */
export class PaymentAbandonedError extends Error {
  constructor() {
    super('The payment was not continued because its page was left, so your wallet was not asked.');
    this.name = 'PaymentAbandonedError';
  }
}

/**
 * The wallet must sign with the source account. If the user switched accounts
 * in the wallet app, the signature belongs to another key: stop before submitting.
 * A signature by the right account for another network stops here as well.
 */
export function assertSignedBy(tx: Transaction | FeeBumpTransaction, publicKey: string): void {
  if (!signedBy(tx, publicKey)) {
    throw new WalletProblemError(
      signedForPublicNetwork(tx, publicKey) ?? {
        kind: 'account_changed',
        message: `Your wallet signed with a different account than ${shortAddress(publicKey)}, so NovaGift did not submit it. Switch back to that account in your wallet and try again.`,
      },
    );
  }
}

async function signWithWallet(xdr: string, publicKey: string, mayAsk: () => boolean): Promise<string> {
  try {
    return await useWalletStore.getState().signXdr(xdr, publicKey, mayAsk);
  } catch (error) {
    if (error instanceof SignNotWantedError) throw new PaymentAbandonedError();
    const problem = classifyWalletError(error);
    throw problem ? new WalletProblemError(problem) : error;
  }
}

/** The transaction the wallet handed back. One that cannot be read is said in words of ours, not the library's. */
function readSigned(signedXdr: string, networkPassphrase: string): Transaction | FeeBumpTransaction {
  try {
    return TransactionBuilder.fromXDR(signedXdr, networkPassphrase);
  } catch {
    throw new Error("Your wallet's answer could not be read, so NovaGift did not submit it. Check your wallet's history before you pay again.");
  }
}

/**
 * What Horizon's answer to a submit says about the payment.
 * failed: tx_failed. Its payment was not applied. The network may have charged its fee, or refused it before a ledger
 *   (a signature below the account's threshold): the server's record of it says which (deposit_failed).
 * not_taken: a 400 with any other code, or none. The network did not take this submit, which is no word about the
 *   payment: it may have arrived before, sent from another tab or by the wallet itself (tx_bad_seq only says that the
 *   sequence number was used, possibly by this very payment). No code is trusted to rule that out.
 * no_answer: anything else (a request limit, a proxy's answer, a timeout, 5xx, no response).
 */
function verdictOf(error: unknown): 'failed' | 'not_taken' | 'no_answer' {
  const response = (error as { response?: { status?: number; data?: { extras?: { result_codes?: { transaction?: unknown } } } } })?.response;
  if (response?.status !== 400) return 'no_answer';
  return response.data?.extras?.result_codes?.transaction === 'tx_failed' ? 'failed' : 'not_taken';
}
const SUBMIT_MESSAGES = {
  failed: 'The payment failed on the Stellar network: its amount did not move; the network may have charged its fee.',
  not_taken: 'The Stellar network did not accept the payment this time, which does not say whether it had arrived before.',
  no_answer: 'The payment was sent but the network did not confirm it in time.',
} as const;

/** What is known about a signed payment before it is submitted: enough to trace it on the ledger later. */
export type SignedPayment = { hash: string; validUntil: number | null };

/** Submits a signed payment; a failure says whether the network refused it or its fate is unknown (PaymentSubmitError). */
async function submitSigned(server: Horizon.Server, tx: Transaction | FeeBumpTransaction, { hash, validUntil }: SignedPayment) {
  try {
    return await server.submitTransaction(tx);
  } catch (error) {
    const verdict = verdictOf(error);
    throw new PaymentSubmitError(
      SUBMIT_MESSAGES[verdict],
      hash,
      verdict === 'failed' ? 'rejected' : 'unknown',
      validUntil,
      verdict !== 'no_answer',
    );
  }
}

/**
 * A deposit the server prepared and reserved for one project (POST /api/qr/projects/:id/deposits/prepare): the one
 * unsigned transaction it released, the reservation naming its hash and its time limit (an ISO time), and the
 * network fee the server states for it (stroops).
 */
export type PreparedPayment = {
  attempt: { txHash: string; validUntil: string };
  xdr: string;
  networkPassphrase: string;
  horizonUrl: string;
  deposit: { networkFeeAtomic: string };
};

/**
 * The most a wallet is ever shown as the network fee of a payment, in stroops for its one operation (0.001 XLM; the
 * network's base fee is 100). This page's own bound: the server's statement beside the transaction cannot raise it.
 */
const MAX_NETWORK_FEE = 10_000n;

/** What the page expects a prepared deposit to be: the payment, and the network its funding answer named. */
export type ExpectedDeposit = XlmPaymentInput & { networkPassphrase: string };

/**
 * The wallet signed, but when the server was asked once more it no longer stood behind this transaction (or could
 * not be heard): NovaGift dropped the signature and did not submit it. `reason` is what the caller's step threw.
 */
export class PaymentWithheldError extends Error {
  constructor(
    readonly hash: string,
    readonly reason: unknown,
  ) {
    super(reason instanceof Error && reason.message ? reason.message : 'The payment you approved was not sent by NovaGift.');
    this.name = 'PaymentWithheldError';
  }
}

const notSigned = (why: string) => new Error(`The payment NovaGift prepared ${why}, so it was not signed. Please try again.`);

/**
 * The server prepared this transaction, so before any wallet sees it: it is for the network the page was told,
 * it is exactly the one payment the page expects (checkPayment), drawn from the owner's account and
 * from nowhere else, it can be paid from now until the reservation's own time limit and no longer, its network fee
 * is at most the one the server stated and at most this page's own bound, and it is the very transaction that was
 * reserved (its hash is attempt.txHash). A mismatch stops here and nothing is signed. Returns the decoded transaction.
 */
export function assertPreparedPayment(prepared: PreparedPayment, expected: ExpectedDeposit): Transaction {
  if (prepared.networkPassphrase !== expected.networkPassphrase) throw notSigned('is for another Stellar network than this page uses');
  let decoded: Transaction | FeeBumpTransaction;
  try {
    decoded = TransactionBuilder.fromXDR(prepared.xdr, prepared.networkPassphrase);
  } catch {
    throw notSigned('could not be read');
  }
  const { tx, op } = checkPayment(decoded, expected);
  if (op.source && op.source !== expected.sourcePublicKey) wrong('source account');
  // The time window: open now, and closing exactly when the reservation says (never later: a wallet's approval
  // must not outlive the reservation it was given for).
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  if (!(maxTime > 0)) throw notSigned('has no time limit');
  if (Number(tx.timeBounds?.minTime ?? 0) !== 0) throw notSigned('cannot be paid yet (it starts at a later time)');
  if (Date.parse(prepared.attempt.validUntil) !== maxTime * 1000) throw notSigned('has another time limit than its reservation');
  // The fee the wallet would approve is at most the one the server stated beside the transaction.
  const stated = prepared.deposit?.networkFeeAtomic;
  if (typeof stated !== 'string' || !/^(0|[1-9]\d*)$/.test(stated)) throw notSigned('states no readable network fee');
  if (BigInt(tx.fee) > BigInt(stated)) throw notSigned('carries a higher network fee than NovaGift stated');
  if (BigInt(tx.fee) > MAX_NETWORK_FEE) throw notSigned('carries an unusually high network fee');
  if (tx.hash().toString('hex') !== prepared.attempt.txHash.toLowerCase()) throw notSigned('does not match its reservation');
  return tx;
}

export type PreparedPaymentSteps = {
  /**
   * The wallet answered the request to sign, before its answer is read or checked: from here on a signature may exist,
   * and only the ledger can say what became of it, whatever else is wrong with the answer.
   */
  onAnswered?: () => void;
  /**
   * Asked after the wallet signed and `onSigned` ran, before anything is submitted: the caller asks the server once
   * more for this window's reservation and resolves only if it still names this very transaction. When it rejects
   * (a refusal, another transaction, an answer that cannot be read), NovaGift does not submit it (PaymentWithheldError).
   */
  askServerAgain: (signed: SignedPayment) => Promise<void>;
  onStage?: (stage: PaymentStage) => void;
  /**
   * Runs synchronously after signing, before the server is asked again and before submitting, so that the caller can
   * record the hash first: a payment must never be in flight that nothing remembers. A throw here stops the payment.
   */
  onSigned?: (signed: SignedPayment) => void;
  /**
   * Is the page that asked still there, for the same wallet? Asked before the wallet, and again by the wallet layer
   * right before the wallet's own call: when it says no, no wallet window opens (review P2).
   */
  mayAsk?: () => boolean;
};

/**
 * Pays with a transaction the server prepared and reserved; nothing is built here. Checks it (assertPreparedPayment),
 * asks the wallet to sign it, checks the signer and that what was signed is still the reserved transaction, lets the
 * caller remember it (`onSigned`), has the caller ask the server once more (`askServerAgain`), and only then submits
 * it from the browser to Horizon: the one the server named, unless VITE_HORIZON_URL names another. A submit that is
 * not accepted cleanly is a PaymentSubmitError, with the hash to look the payment up by.
 */
export async function sendPreparedXlm(prepared: PreparedPayment, expected: ExpectedDeposit, steps: PreparedPaymentSteps) {
  const { askServerAgain, onStage = () => {}, onSigned = () => {}, onAnswered = () => {}, mayAsk = () => true } = steps;
  assertPreparedPayment(prepared, expected);
  // Where it would be submitted is known already: a refused address stops here, with nothing signed.
  const { url, allowHttp } = horizonEndpoint(prepared.horizonUrl);

  if (!mayAsk()) throw new PaymentAbandonedError();
  onStage('approving');
  const signedXdr = await signWithWallet(prepared.xdr, expected.sourcePublicKey, mayAsk);
  onAnswered();
  const tx = readSigned(signedXdr, prepared.networkPassphrase);
  assertSignedBy(tx, expected.sourcePublicKey);
  // A signature does not change a transaction's hash: any other hash means the wallet handed back another transaction.
  const hash = tx.hash().toString('hex');
  if (hash !== prepared.attempt.txHash.toLowerCase()) {
    throw new Error("Your wallet signed a different payment than the one NovaGift prepared, so NovaGift did not submit it. Check your wallet's history before you pay again.");
  }
  const maxTime = Number('timeBounds' in tx ? tx.timeBounds?.maxTime : 0);
  const signed: SignedPayment = { hash, validUntil: maxTime > 0 ? maxTime * 1000 : null };
  onSigned(signed);

  try {
    await askServerAgain(signed);
  } catch (reason) {
    throw new PaymentWithheldError(hash, reason);
  }

  const server = new Horizon.Server(url, { allowHttp });
  onStage('submitting');
  const result = await submitSigned(server, tx, signed);
  return { hash, result };
}
