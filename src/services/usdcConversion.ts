/**
 * Option C, the browser's side of the first approval (it mirrors xlm.ts's sendPreparedXlm): the server builds the
 * unsigned conversion and reserves it; this file checks that the transaction says exactly what the organizer was
 * shown before the wallet is asked, asks the wallet to sign only, checks that the signed transaction is the same
 * one and is signed by the owner alone, asks the server once more, and only then submits it to Horizon. The server
 * never sees a signed transaction.
 *
 * The second approval is not here: it is the ordinary deposit (useEventDeposit, sendPreparedXlm), prepared and
 * reserved by POST /deposits/prepare like any other payment.
 *
 * Local simulation only, enforced here whatever the caller is: the conversion is signed only by the local rig's
 * test wallet and submitted only to the loopback simulator address the server verified, which must also be the
 * address this browser would submit to. Anything else is refused before any wallet is asked.
 *
 * One exception, a test build's switch that is off by default (config/studioUsdcTestnet.ts): with it, the same
 * approval may be made on Stellar Testnet, still only by the rig's test wallet, and submitted only to Horizon
 * Testnet's own address, which the server's funding answer and the prepared transaction must both name.
 *
 * Nothing here decides whether money moved: the caller asks the server to confirm against the ledger.
 */
import { FeeBumpTransaction, Horizon, Networks, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { NOT_SENT_BY_NOVAGIFT, type Signable } from '@/api/conversion.api';
import { STUDIO_USDC_ISSUER } from '@/config/studioUsdc';
import { testnetRouteSwitchedOn } from '@/config/studioUsdcTestnet';
import { ApiError } from '@/lib/api/errors';
import { shortAddress } from '@/lib/stellarAddress';
import { isTestnetHorizon, localSubmissionEndpoint, sameEndpoint, testnetSubmissionEndpoint } from '@/lib/stellarNet';
import { xlmToStroops } from '@/lib/stellarAmount';
import { rigWalletInUse, RigWalletOnlyError } from '@/lib/wallet/rigWallet';
import { signedBy, signedForPublicNetwork } from '@/lib/wallet/signature';
import { SignNotWantedError } from '@/lib/wallet/signNotWanted';
import { classifyWalletError, WalletProblemError } from '@/lib/wallet/walletProblems';
import { useWalletStore } from '../stores/useWalletStore';

/** Where and on what network the approval of this route may happen: the local simulation, or Stellar Testnet where the build's switch is on. */
export type LocalRoute = {
  /** `funding.conversion.simulated`: must be exactly true; exactly false only in a test build switched to Testnet. */
  simulated: boolean;
  /**
   * `funding.conversion.network.horizonUrl`: the loopback simulator address the server verified. null when the
   * funding answer names none: then nothing of this route may be signed or submitted, whatever address a
   * prepared transaction carries.
   */
  submitTo: string | null;
};

/**
 * What the organizer agreed to on screen, and what the server reserved. There is no issuer here: the one USDC a
 * conversion may sell is the build's pinned issuer (config/studioUsdc.ts), never one an answer names.
 */
export type ConversionExpectation = LocalRoute & {
  /** The project owner: the transaction's source, the operation's source and the destination. */
  owner: string;
  /** The network this app is set to; the transaction must be for it. */
  networkPassphrase: string;
  /** XLM bought, exactly. */
  destAtomic: string;
  /** USDC spent, at most. */
  sendMaxAtomic: string;
  /** The XLM network fee shown, exactly. */
  networkFeeAtomic: string;
  /** The attempt this transaction was prepared for: the server's second answer must be about the same one. */
  attemptId: string;
  /** The hash the server reserved before it returned the transaction (attempt.txHash). */
  txHash: string;
  /** The transaction's time limit as the attempt records it (attempt.validUntil): the transaction's own must equal it. */
  validUntil: string;
};

/** The built transaction is not what was agreed: the wallet is not asked and nothing is signed. */
export class BuiltTransactionError extends Error {
  constructor(subject: string, what: string) {
    super(`The ${subject} NovaGift built has the wrong ${what}, so your wallet was not asked. Please try again.`);
    this.name = 'BuiltTransactionError';
  }
}

/**
 * The wallet's answer is not the transaction it was given, signed by the owner alone: NovaGift submits nothing, and
 * cannot say what the wallet did with whatever it signed.
 */
export class SignedTransactionError extends Error {
  constructor(why: string) {
    super(`${why}, so NovaGift did not submit it. Check your wallet's history before you try again; NovaGift keeps checking Stellar for this conversion.`);
    this.name = 'SignedTransactionError';
  }
}

/** This is not a place where this route may be used (LocalRoute): no wallet is asked and nothing is signed. */
export class ConversionIsolationError extends Error {
  constructor(readonly problem: 'not_simulated' | 'not_loopback' | 'not_testnet' | 'browser_elsewhere' | 'address_changed' | 'unknown') {
    super(
      testnetRouteSwitchedOn()
        ? 'Paying from USDC uses test money only. In this test build it works only on the local simulation on this computer or on Stellar Testnet with the test wallet, so your wallet was not asked. You can pay with XLM.'
        : 'In this copy of NovaGift, paying from USDC works only on the local simulation on this computer, so your wallet was not asked. You can pay with XLM.',
    );
    this.name = 'ConversionIsolationError';
  }
}

/**
 * The one address the approval of this route may be submitted to, or a refusal. Used before the choice is
 * offered (with what the funding answer says) and again before the wallet is asked (with the prepared
 * transaction's own address, which must be the same one).
 */
export function localRouteAddress(route: LocalRoute, preparedUrl?: string): string {
  // A test build switched to Testnet, and a server that says in so many words that its market is not simulated.
  if (route.simulated === false && testnetRouteSwitchedOn()) return testnetRouteAddress(route, preparedUrl);
  if (route.simulated !== true) throw new ConversionIsolationError('not_simulated');
  if (!rigWalletInUse()) throw new RigWalletOnlyError();
  const checked = localSubmissionEndpoint(route.submitTo);
  if (!checked.ok) throw new ConversionIsolationError(checked.problem);
  // The prepared transaction must name the address the funding answer verified, not merely another local one.
  if (preparedUrl !== undefined && !sameEndpoint(preparedUrl, checked.url)) throw new ConversionIsolationError('address_changed');
  return checked.url;
}

/**
 * The Testnet way (a test build's switch): the rig's test wallet and no other, and Horizon Testnet's own address and
 * no other, named by the funding answer, by this browser's own setting when it has one, and by the prepared
 * transaction. Everything else about the approval is checked exactly as on the simulation.
 */
function testnetRouteAddress(route: LocalRoute, preparedUrl?: string): string {
  if (!rigWalletInUse()) throw new RigWalletOnlyError();
  const checked = testnetSubmissionEndpoint(route.submitTo);
  if (!checked.ok) throw new ConversionIsolationError(checked.problem);
  if (preparedUrl !== undefined && !isTestnetHorizon(preparedUrl)) throw new ConversionIsolationError('address_changed');
  return checked.url;
}

/**
 * The most network fee, in stroops, that this page lets a wallet be asked for a conversion's one operation, whatever
 * fee the server states: 0.001 XLM, a hundred times the network's minimum. The server has the same bound of its own
 * (503 network_fee_high).
 */
export const MAX_NETWORK_FEE = 10_000n;

/** verifying: the wallet gave an answer, and it, the account and the server are asked before anything is sent. */
export type ApprovalStage = 'approving' | 'verifying' | 'submitting';

/**
 * What became of handing the signed transaction to Horizon. None of it is a verdict: only a record on the ledger is,
 * and only the server reads it (confirm).
 * accepted: Horizon took it. not_taken: a 400, whatever its code: the network did not take this submit, which says
 * nothing about the conversion, because the same transaction may have arrived before (sent by the wallet itself or
 * from another tab; tx_bad_seq only says that the sequence number was used), and tx_failed can also mean a signature
 * refused before any ledger. unknown: any other answer, or none, so it may still land. The codes are not kept: nothing
 * may be decided or said on them.
 */
export type SubmitOutcome = { hash: string; submitted: 'accepted' | 'not_taken' | 'unknown' };

const hashOf = (tx: Transaction | FeeBumpTransaction) => tx.hash().toString('hex');

function parse(xdr: string, networkPassphrase: string): Transaction | FeeBumpTransaction | null {
  try {
    return TransactionBuilder.fromXDR(xdr, networkPassphrase);
  } catch {
    return null;
  }
}

/**
 * The conversion transaction must be exactly the agreed one: for this app's
 * network; a single strict-receive path payment; from the owner (the transaction's source and the operation's)
 * to the owner; selling the pinned issuer's USDC for at most `sendMax` and buying exactly `dest` XLM, with no
 * intermediate asset and no memo; exactly the quoted fee, above zero and within this page's own bound; payable from now (minTime 0) until exactly
 * the attempt's time limit; and the very transaction the server reserved (its hash). Anything else stops here and
 * the wallet is not asked. Returns the decoded transaction.
 */
export function assertBuiltConversion(signable: Signable, expected: ConversionExpectation): Transaction {
  const fail = (what: string): never => {
    throw new BuiltTransactionError('conversion', what);
  };
  // Testnet or the local simulation only, and the same network the app and the wallet are set to.
  if (signable.networkPassphrase !== expected.networkPassphrase || signable.networkPassphrase === Networks.PUBLIC) fail('network');
  const tx = parse(signable.xdr, signable.networkPassphrase);
  if (!tx || tx instanceof FeeBumpTransaction || tx.operations.length !== 1) return fail('shape');
  if (tx.source !== expected.owner) fail('source account');
  const [op] = tx.operations;
  if (op.type !== 'pathPaymentStrictReceive') return fail('operation type');
  if (op.source !== undefined && op.source !== expected.owner) fail('operation source');
  if (tx.signatures.length !== 0 || (tx.extraSigners?.length ?? 0) !== 0) fail('signatures');
  if (op.destination !== expected.owner) fail('destination');
  // The build's pinned issuer, read here and nowhere else; a build that pins none accepts no conversion.
  const issuer = STUDIO_USDC_ISSUER;
  if (!issuer || op.sendAsset.isNative() || op.sendAsset.getCode() !== 'USDC' || op.sendAsset.getIssuer() !== issuer) fail('asset to convert');
  if (!op.destAsset.isNative()) fail('asset to receive');
  if (xlmToStroops(op.sendMax) !== BigInt(expected.sendMaxAtomic)) fail('maximum to spend');
  if (xlmToStroops(op.destAmount) !== BigInt(expected.destAtomic)) fail('amount to receive');
  if (op.path.length !== 0) fail('conversion route');
  if (tx.memo.type !== 'none') fail('memo');
  const fee = BigInt(tx.fee);
  if (fee <= 0n || fee !== BigInt(expected.networkFeeAtomic) || fee > MAX_NETWORK_FEE) fail('network fee');
  // Open now, and closing exactly when the reservation says: an approval must not outlive what it was given for.
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  if (Number(tx.timeBounds?.minTime ?? 0) !== 0 || !(maxTime > 0) || maxTime * 1000 !== Date.parse(expected.validUntil)) fail('time limit');
  // The server reserved this hash before it answered: what is signed is what it will look for on the ledger.
  if (hashOf(tx) !== expected.txHash.toLowerCase()) fail('transaction hash');
  return tx;
}

/** "The browser neither asks the wallet nor submits in the last 2 seconds before a limit." */
export const SUBMIT_MARGIN_MS = 2_000;

/**
 * Stopped on this side of Stellar: NovaGift submitted nothing. `walletAnswered` false: the wallet was not even asked.
 * - too_late: inside the last two seconds before a limit, or past it.
 * - left: the page says the wallet may no longer be asked, or its answer no longer used (the panel is gone, the wallet
 *   or the session is no longer the owner's, or whatever else its mayAsk looks at: the page knows which).
 * - refused: asked again, the server refused (`cause` is its refusal).
 * - another: asked again, the server answered with another transaction than the one the wallet signed.
 * - unconfirmed: the server could not be asked, or its answer could not be read (`cause`).
 */
export class ApprovalNotSentError extends Error {
  constructor(
    readonly reason: 'too_late' | 'left' | 'refused' | 'another' | 'unconfirmed',
    readonly walletAnswered: boolean,
    readonly cause?: unknown,
  ) {
    super(
      reason === 'too_late'
        ? walletAnswered
          ? `Less than 2 seconds were left before the time limit when your wallet answered. ${NOT_SENT_BY_NOVAGIFT}`
          : 'Less than 2 seconds are left before the time limit, so your wallet was not asked.'
        : reason === 'left'
          ? walletAnswered
            ? `This page was left, or the wallet or the session changed, after your wallet answered. ${NOT_SENT_BY_NOVAGIFT}`
            : 'This page was left, or the wallet or the session changed, so your wallet was not asked.'
          : reason === 'another'
            ? `NovaGift no longer stands behind the transaction your wallet approved. ${NOT_SENT_BY_NOVAGIFT}`
            : `NovaGift could not confirm that this approval is still good. ${NOT_SENT_BY_NOVAGIFT}`,
    );
    this.name = 'ApprovalNotSentError';
  }
}

/** What the server answers when it is asked again for the same conversion with the same key (prepareConversion). */
export type PreparedAgain = Signable & { attempt: { id: string; txHash: string | null } };

export type ConversionSteps = {
  /**
   * Asked after the wallet signed and before anything is submitted: `prepareConversion` once more with the same
   * key. It must return the same transaction (the same bytes, hash, network and address); a refusal, another
   * transaction, no answer or an answer that cannot be read discards the signature (ApprovalNotSentError).
   */
  recheck: () => Promise<PreparedAgain>;
  onStage?: (stage: ApprovalStage) => void;
  /**
   * The page's own answer, without waiting: the panel is still there and the wallet and the session are still the
   * owner's, and its press may still go on. Asked before the wallet, again by the wallet layer right before its prompt
   * opens (with the account this was prepared for), as soon as the wallet has answered, and once more after the
   * server's last answer, immediately before the submission.
   */
  mayAsk?: () => boolean;
  /**
   * Runs once after the wallet answered (also when it declined, or gave no usable answer), before the server is asked
   * again. It may wait (it may read the wallet's account); a throw here discards the signature. `maySigned` is false
   * only when the wallet was not asked after all, the person declined, or the wallet closed the request itself: every other end of the request may have left
   * a signature with the wallet.
   */
  afterWalletAnswer?: (maySigned: boolean) => Promise<void>;
  /**
   * The time left before the nearest limit (the quote's expiry and the transaction's own time limit), on the best
   * clock the caller has. Without it the transaction's time limit is compared with this device's clock.
   */
  msLeft?: () => number;
};

/** Asks the wallet as the deposit does: through the wallet store, with the account and the page's own answer. */
async function signWithWallet(xdr: string, owner: string, mayAsk: () => boolean): Promise<string> {
  // Never another wallet than the local rig's: checked again here, in the same turn as the request.
  if (!rigWalletInUse()) throw new RigWalletOnlyError();
  try {
    return await useWalletStore.getState().signXdr(xdr, owner, mayAsk);
  } catch (error) {
    if (error instanceof SignNotWantedError) throw new ApprovalNotSentError('left', false);
    const problem = classifyWalletError(error);
    throw problem ? new WalletProblemError(problem) : error;
  }
}

/** The wallet's answer must be the same transaction (same hash), signed by the owner and by nobody else. */
function readSigned(signedXdr: unknown, networkPassphrase: string, owner: string, txHash: string): Transaction {
  const tx = typeof signedXdr === 'string' && signedXdr ? parse(signedXdr, networkPassphrase) : null;
  if (!tx || tx instanceof FeeBumpTransaction) throw new SignedTransactionError("Your wallet's answer could not be read");
  if (hashOf(tx) !== txHash.toLowerCase()) throw new SignedTransactionError('Your wallet returned a different transaction than the one it was asked to sign');
  if (!signedBy(tx, owner)) {
    throw new WalletProblemError(
      signedForPublicNetwork(tx, owner) ?? {
        kind: 'account_changed',
        message: `Your wallet signed with a different account than ${shortAddress(owner)}, so NovaGift did not submit it. Switch back to that account in your wallet and try again.`,
      },
    );
  }
  if (tx.signatures.length !== 1) throw new SignedTransactionError("Your wallet added a signature that is not the event owner's");
  return tx;
}

/**
 * First approval: the conversion. Throws before anything is submitted; afterwards it reports what Horizon said.
 *
 * In order: the address and the transaction are checked; the time; the page (`mayAsk`); the wallet signs; the
 * account (`afterWalletAnswer`); the signature; the time and the page; the server is asked again (`recheck`) and must
 * answer with the same transaction, byte for byte, for the same network and address; then, with nothing to wait for in between, the page once more, the time once more,
 * and the POST. The transaction is submitted with skipMemoRequiredCheck: it has no memo and pays its own source,
 * and the SDK's memo-required check would otherwise load an account from Horizon between the last check and the
 * POST (third review of the prototype, Serious 1).
 */
export async function approveConversion(prepared: Signable, expected: ConversionExpectation, steps: ConversionSteps): Promise<SubmitOutcome> {
  const { recheck, onStage = () => {}, mayAsk = () => true, afterWalletAnswer = async () => {} } = steps;
  // Checked before the wallet is asked, so a wrong network, address or transaction never costs an approval.
  const url = localRouteAddress(expected, prepared.horizonUrl);
  assertBuiltConversion(prepared, expected);
  const msLeft = steps.msLeft ?? (() => Date.parse(expected.validUntil) - Date.now());
  const inTime = () => msLeft() > SUBMIT_MARGIN_MS;
  // Not in the last two seconds before a limit: an approval asked for now could not be used.
  if (!inTime()) throw new ApprovalNotSentError('too_late', false);
  if (!mayAsk()) throw new ApprovalNotSentError('left', false);
  onStage('approving');
  // Asked by the wallet layer right before its prompt opens, which can be a good while from now: the page's own answer,
  // and that an approval given then could still be used.
  let late = false;
  const stillWanted = () => {
    if (!mayAsk()) return false;
    late = !inTime();
    return !late;
  };
  let answer: string;
  try {
    answer = await signWithWallet(prepared.xdr, expected.owner, stillWanted);
  } catch (failed) {
    const error = late && failed instanceof ApprovalNotSentError ? new ApprovalNotSentError('too_late', false) : failed;
    // Declined, closed or never answered: the account is read again all the same, and a change wins.
    const neverSigned = error instanceof ApprovalNotSentError || (error instanceof WalletProblemError && ['rejected', 'expired'].includes(error.problem.kind));
    await afterWalletAnswer(!neverSigned);
    throw error;
  }
  onStage('verifying');
  await afterWalletAnswer(true);
  const signed = readSigned(answer, prepared.networkPassphrase, expected.owner, expected.txHash);
  // The wallet may have been open for a long time: the time first (no request is spent on an answer that came
  // too late), then the server is asked again.
  if (!inTime()) throw new ApprovalNotSentError('too_late', true);
  // Nor is the server asked for a page that is gone, for another wallet's tab or for a press that lost its turn.
  if (!mayAsk()) throw new ApprovalNotSentError('left', true);
  // Made before the server is asked, so that nothing at all stands between its answer and the POST.
  const server = new Horizon.Server(url, { allowHttp: new URL(url).protocol === 'http:' });
  let again: PreparedAgain;
  try {
    again = await recheck();
  } catch (cause) {
    const refused = cause instanceof ApiError && typeof cause.code === 'string' && typeof cause.status === 'number' && cause.status >= 400 && cause.status < 500 && cause.status !== 429;
    throw new ApprovalNotSentError(refused ? 'refused' : 'unconfirmed', true, cause);
  }
  // The same transaction, byte for byte, for the same network and the same address: anything else is another one.
  if (
    !again ||
    again.attempt?.id !== expected.attemptId ||
    again.xdr !== prepared.xdr ||
    again.attempt?.txHash?.toLowerCase() !== expected.txHash.toLowerCase() ||
    again.networkPassphrase !== prepared.networkPassphrase ||
    !sameEndpoint(again.horizonUrl, prepared.horizonUrl)
  ) {
    throw new ApprovalNotSentError('another', true);
  }
  // From here to the POST nothing waits: the page's own answer and the time, both read at once.
  if (!mayAsk()) throw new ApprovalNotSentError('left', true);
  if (!inTime()) throw new ApprovalNotSentError('too_late', true);
  onStage('submitting');
  try {
    await server.submitTransaction(signed, { skipMemoRequiredCheck: true });
    return { hash: hashOf(signed), submitted: 'accepted' };
  } catch (error) {
    const status = (error as { response?: { status?: number } } | null)?.response?.status;
    return { hash: hashOf(signed), submitted: status === 400 ? 'not_taken' : 'unknown' };
  }
}
