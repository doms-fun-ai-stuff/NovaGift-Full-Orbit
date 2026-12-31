// The last look at a payment that a browser test is about to send on Testnet. It knows nothing of the application: it
// reads the signed bytes themselves, and lets them pass only when they are one XLM payment from a wallet of this session
// to this rig's distribution account, with a small fee, a near time limit and the memo of a deposit, within what the
// running part may still pay and not for something that was paid before (lib/live-session.mjs). The amount is taken off
// that allowance before the request leaves, also when nobody ever learns what became of it.
//
// tests/rig/support/ledger-guard.ts puts it in front of every request a page makes to the ledger, and in front of the
// payments the tests send themselves. The transaction runner (tx-runner.mjs, the round trip) has rules of its own.
import { FeeBumpTransaction, Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { TESTNET_HORIZON, TESTNET_PASSPHRASE } from '../../rig/lib/config.mjs';
import { toStroops } from '../../rig/lib/horizon.mjs';
import { leftStroops, noteOperation, readSession, runningPart, takeAllowance, takeFaucet } from './live-session.mjs';
import { MAX_FEE_STROOPS, MAX_VALIDITY_SECONDS } from './policy.mjs';

/** Circle's USDC on Testnet: the one line a test guest may open. */
export const CIRCLE_TESTNET_USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
/** The memo the application gives a deposit (generateDepositMemo in server/src/lib/funding.ts). */
const DEPOSIT_MEMO = /^NG-[A-HJ-NP-Z2-9]{10}$/;
/** Roles that never pay in: the distribution account is the payee, and webAuth has no account. */
const NEVER_PAYS = ['distribution', 'webAuth'];
/** By whom the USDC guest's account is counted in the session (takeFaucet). */
export const USDC_GUEST = 'the USDC guest';

export class PaymentRefused extends Error {}
const refuse = (why) => {
  throw new PaymentRefused(`Payment refused before it reached the ledger: ${why}`);
};

/** The signed envelope in the body of a POST /transactions, or null. */
export const envelopeIn = (body) => new URLSearchParams(body ?? '').get('tx');

const signedBy = (tx, account) => {
  const key = Keypair.fromPublicKey(account);
  return tx.signatures.some((one) => key.verify(tx.hash(), one.signature()));
};

/**
 * Nothing may arrive long after anybody looks: the application's payments are valid for 120 seconds (PAYMENT_VALID_SECONDS
 * in server/src/lib/deposit-attempt.ts), the tests' own for 60.
 */
function checkTime(tx, now) {
  const until = Number(tx.timeBounds?.maxTime ?? 0) * 1000;
  if (until === 0) refuse('it has no upper time limit');
  if (until <= now) refuse('its time limit is past');
  if (until - now > MAX_VALIDITY_SECONDS * 1000) refuse(`its time limit is more than ${MAX_VALIDITY_SECONDS} seconds ahead`);
}

/**
 * What the envelope does, if every rule but the amount allows it: { hash, source, stroops, feeStroops, memo, trustline }.
 *   url          where it is about to be sent
 *   horizon      the one ledger address of this run (Testnet's; the simulator's own when the guard is proved there)
 *   passphrase   the network it has to be signed for: the signature is checked, the address alone proves nothing
 *   payers       the session's public keys that may pay
 *   distribution the account every payment has to go to
 *   trustline    { account, issuer }: the one other operation, a USDC line that this account opens for itself
 *   memos        the deposit memos of the projects this part made; null: only the form of the memo is looked at
 */
export function checkEnvelope({ url, envelope, horizon = TESTNET_HORIZON, passphrase = TESTNET_PASSPHRASE, payers, distribution, trustline = null, memos = null, now = Date.now() }) {
  if (passphrase !== TESTNET_PASSPHRASE) refuse('the network is not Testnet');
  let target = null;
  try {
    target = new URL(url);
  } catch {
    target = null;
  }
  if (target?.origin !== new URL(horizon).origin) refuse(`it goes to ${target?.host ?? 'no address'}, not to ${new URL(horizon).host}`);
  if (target.pathname !== '/transactions') refuse('it goes to another address of the ledger than /transactions');
  let tx = null;
  try {
    tx = TransactionBuilder.fromXDR(envelope ?? '', passphrase);
  } catch {
    refuse('its bytes are no transaction');
  }
  if (tx instanceof FeeBumpTransaction) refuse('it is a fee bump');
  if (tx.operations.length !== 1) refuse(`it holds ${tx.operations.length} operations, not one`);
  const [op] = tx.operations;
  if (op.source && op.source !== tx.source) refuse('its operation has a source of its own');
  const hash = tx.hash().toString('hex');
  const feeStroops = BigInt(tx.fee); // the most the network may charge, for the one operation there is
  if (feeStroops > MAX_FEE_STROOPS) refuse(`its fee of ${feeStroops} stroops is more than ${MAX_FEE_STROOPS} for one operation`);
  checkTime(tx, now);
  if (trustline && op.type === 'changeTrust') {
    if (tx.source !== trustline.account) refuse('the trustline is not the USDC guest\'s own');
    if (op.line?.code !== 'USDC' || op.line?.issuer !== trustline.issuer) refuse('the trustline is not for the USDC of this run');
    if (!signedBy(tx, tx.source)) refuse('it is not signed for Testnet by its source');
    return { hash, source: tx.source, stroops: 0n, feeStroops, memo: null, trustline: true };
  }
  if (op.type !== 'payment') refuse(`it is a ${op.type}, not a payment`);
  if (!op.asset.isNative()) refuse(`it pays ${op.asset.getCode()}, not XLM`);
  if (!payers.includes(tx.source)) refuse('its source is no wallet of this session that may pay');
  if (op.destination !== distribution) refuse('it does not go to the distribution account of this rig');
  if (!signedBy(tx, tx.source)) refuse('it is not signed for Testnet by its source');
  const stroops = toStroops(op.amount);
  if (stroops <= 0n) refuse('it pays nothing');
  const memo = tx.memo.type === 'text' ? String(tx.memo.value) : '';
  if (!DEPOSIT_MEMO.test(memo)) refuse('it carries no text memo in the form of a deposit');
  if (memos && !memos.includes(memo)) refuse('its memo belongs to no project that this part made');
  return { hash, source: tx.source, stroops, feeStroops, memo, trustline: false };
}

/**
 * Checks an envelope against the session file and takes its amount. Returns { hash, stroops, again }: again is true for
 * the same bytes a second time, which the ledger applies once at most. Throws PaymentRefused, and then nothing is sent.
 */
export function allowPayment({ session: path, part, url, envelope, horizon, passphrase, trustline = false, usdcIssuer = CIRCLE_TESTNET_USDC_ISSUER, memos = /** @type {string[] | null} */ (null), now = Date.now() }) {
  const session = readSession(path);
  try {
    runningPart(session, part);
  } catch (error) {
    refuse(error.message);
  }
  const { accounts, faucet } = session;
  const payers = Object.entries(accounts).filter(([role]) => !NEVER_PAYS.includes(role)).map(([, key]) => key);
  const usdcGuest = faucet.find(({ by }) => by === USDC_GUEST)?.account;
  const checked = checkEnvelope({
    url, envelope, horizon, passphrase, payers, distribution: accounts.distribution,
    trustline: trustline && usdcGuest ? { account: usdcGuest, issuer: usdcIssuer } : null,
    memos, now,
  });
  if (checked.trustline) {
    noteOperation(path, part, { hash: checked.hash, type: 'change_trust', feeStroops: checked.feeStroops, source: checked.source });
    return { hash: checked.hash, stroops: 0n, again: false };
  }
  try {
    const { again } = takeAllowance(path, part, checked);
    return { hash: checked.hash, stroops: checked.stroops, again };
  } catch (error) {
    return refuse(error.message);
  }
}

/** The faucet, for the one account a test may ask for: the USDC guest's, counted with the wallet scripts' own. */
export function allowFaucet({ session: path, part, account }) {
  try {
    const session = readSession(path);
    runningPart(session, part);
    const other = session.faucet.find((one) => one.by === USDC_GUEST && one.account !== account);
    if (other) throw new Error('this session has its one USDC guest already');
    return takeFaucet(path, account, USDC_GUEST);
  } catch (error) {
    throw new PaymentRefused(`The faucet was not asked: ${error.message}`);
  }
}

/** What a part may still pay, for messages and tests. */
export const allowanceLeft = (path, part) => leftStroops(readSession(path).parts[part]);
