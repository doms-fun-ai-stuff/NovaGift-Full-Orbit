/**
 * Lets the connected wallet hold USDC, from a guest's claim page: one small change to the wallet's own Stellar account
 * (a trustline), for a wallet the server says cannot take USDC yet. It is no part of a claim and cannot start one.
 *
 * The transaction is built here, so what it says is this build's own: the USDC is the pinned one (config/studioUsdc.ts),
 * never one an answer names; the network is the app's; and it goes only to the simulator on this computer or to Horizon
 * Testnet's own address. The Swap page adds a trustline too (lib/soroswap.ts), but through the Soroban RPC, which the
 * simulation does not have.
 *
 * It is submitted once. After an answer that does not say what became of it, the ledger is only read.
 */
import { Account, Asset, FeeBumpTransaction, Horizon, Networks, NotFoundError, Operation, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';
import { NETWORK_PASSPHRASE } from '@/config/stellar';
import { STUDIO_USDC_ISSUER } from '@/config/studioUsdc';
import { shortAddress } from '@/lib/stellarAddress';
import { formatXlm, xlmToStroops } from '@/lib/stellarAmount';
import { horizonEndpoint, isLoopbackUrl, isTestnetHorizon, type CheckedEndpoint } from '@/lib/stellarNet';
import { signedBy, signedForPublicNetwork } from '@/lib/wallet/signature';
import { SignNotWantedError } from '@/lib/wallet/signNotWanted';
import { classifyWalletError } from '@/lib/wallet/walletProblems';
import { announceBalanceChange } from '@/lib/walletBalance';
import { useWalletStore } from '@/stores/useWalletStore';

/** The network fee of the one operation, in stroops (0.0001 XLM; the network's base fee is 100). It is the most that can be charged. */
const FEE = '1000';
/** What Stellar keeps locked in an account for each entry it holds, in stroops (0.5 XLM). A USDC line is one entry. */
const BASE_RESERVE = 5_000_000n;
const TIME_LIMIT_S = 120;
/** The wallet is not asked, and nothing is submitted, in the last 2 seconds before the time limit (as for a conversion). */
const SUBMIT_MARGIN_MS = 2_000;
const READ_LIMIT_MS = 10_000;
/** Longer than a few ledgers take. The page holds the claim's controls until then, so it does not wait a minute for a silent server. */
const SUBMIT_LIMIT_MS = 25_000;
const LOOK_EVERY_MS = 3_000;
const LOOKS = 10;

/**
 * checking: the account is read. approving: the wallet is asked. submitting: the signed change is on its way.
 * looking: the answer was not clear, so the ledger is read for the change, which is not sent again.
 */
export type LineStage = 'checking' | 'approving' | 'submitting' | 'looking';

export type LineRequest = {
  /** The wallet connected now, whose address the page filled in: the change's source and its only signer. */
  owner: string;
  /** What the server's answer for this gift and this address named (GET /api/qr/payout-options). */
  issuer: string;
  network?: 'simulated' | 'testnet';
};

export type LineSteps = {
  /**
   * The page's own answer, without waiting: it still shows this gift and this address, and this wallet is still the
   * connected one. Asked before the wallet, by the wallet layer right before its prompt, and right before submitting.
   */
  mayAsk: () => boolean;
  onStage?: (stage: LineStage) => void;
};

/**
 * - left: the page, its address or the wallet changed. There is nobody left to tell, so the page says nothing. While
 *   NovaGift was looking for a change it had sent, that change may still arrive.
 * - unconfirmed: the change was sent and may still arrive, or an earlier one took its place and does not show yet;
 *   `hash` is what to look for.
 * Every other one ended with nothing on its way.
 */
export type LineProblem =
  | 'left' | 'not_here' | 'no_account' | 'not_enough_xlm' | 'no_answer' | 'wallet' | 'wrong_account' | 'wrong_answer' | 'too_late' | 'refused' | 'unconfirmed';

const XLM_STILL_WORKS = 'You can still take the gift as XLM.';

export class UsdcLineError extends Error {
  constructor(
    readonly problem: LineProblem,
    message: string,
    readonly hash: string | null = null,
  ) {
    super(message);
    this.name = 'UsdcLineError';
  }
}

const left = () => new UsdcLineError('left', 'This page was left, or its address or its wallet changed.');
const tooLate = () => new UsdcLineError('too_late', `The two minutes for this change ran out, so NovaGift sent nothing. Try again. ${XLM_STILL_WORKS}`);

/**
 * Where the change may be submitted and which USDC it is for, or null when this build cannot offer it: the server must
 * name exactly the pinned issuer, and its kind of ledger must be the one this browser submits to.
 */
function lineRoute(issuer: string, network: LineRequest['network']): (CheckedEndpoint & { asset: Asset }) | null {
  if (NETWORK_PASSPHRASE === Networks.PUBLIC || !STUDIO_USDC_ISSUER || issuer !== STUDIO_USDC_ISSUER) return null;
  try {
    const endpoint = horizonEndpoint();
    const same = network === 'simulated' ? isLoopbackUrl(endpoint.url) : network === 'testnet' && isTestnetHorizon(endpoint.url);
    return same ? { ...endpoint, asset: new Asset('USDC', STUDIO_USDC_ISSUER) } : null;
  } catch {
    return null; // VITE_HORIZON_URL names an address this app refuses
  }
}

/** Whether the page may offer this at all, with what the server's answer named. Checked again before anything is built. */
export const canOpenUsdcLine = (issuer: string, network: LineRequest['network']): boolean => lineRoute(issuer, network) !== null;

/** The answer, or a rejection after `ms`: no silent server holds a guest's page for good. The request itself is left alone. */
function within<T>(ms: number, answer: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('No answer in time.')), ms);
  });
  return Promise.race([answer, limit]).finally(() => clearTimeout(timer));
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const hasLine = (account: Horizon.AccountResponse, asset: Asset): boolean =>
  account.balances.some((line) => 'asset_issuer' in line && line.asset_code === asset.getCode() && line.asset_issuer === asset.getIssuer());

/** XLM the account can part with: its balance less its open sell offers and the reserves of what it holds and sponsors already. */
function freeXlm(account: Horizon.AccountResponse): bigint {
  const native = account.balances.find((line) => line.asset_type === 'native');
  if (!native) return 0n;
  const entries = 2 + account.subentry_count + (account.num_sponsoring ?? 0) - (account.num_sponsored ?? 0);
  const selling = 'selling_liabilities' in native ? native.selling_liabilities : '0';
  return xlmToStroops(native.balance) - xlmToStroops(selling ?? '0') - BigInt(entries) * BASE_RESERVE;
}

const NEEDED = BASE_RESERVE + BigInt(FEE);
const NEEDS = `${formatXlm(NEEDED)} free: ${formatXlm(BASE_RESERVE)} that Stellar keeps locked as a reserve, and the network fee`;

/** What the wallet's refusal, silence or state means here, in the shared words where they fit a guest. */
function walletProblem(error: unknown, owner: string): UsdcLineError {
  if (error instanceof SignNotWantedError) return left();
  const known = classifyWalletError(error);
  // The shared sentence for another account speaks of a host's event.
  const said =
    known?.kind === 'account_changed'
      ? `Your wallet is using another account than ${shortAddress(owner)}, so nothing was signed. Switch back to that account in your wallet, then try again.`
      : (known?.message ?? 'Your wallet could not sign the change, so NovaGift sent nothing.');
  return new UsdcLineError('wallet', `${said} ${XLM_STILL_WORKS}`);
}

/** The wallet's answer must be the very transaction it was given (its hash covers all of it), signed by the owner alone. */
function readSigned(answer: unknown, hash: string, owner: string): Transaction {
  let signed: Transaction | FeeBumpTransaction | null = null;
  try {
    signed = TransactionBuilder.fromXDR(String(answer), NETWORK_PASSPHRASE);
  } catch {
    // Said below: an answer that cannot be read is not the change.
  }
  const wrong = () => new UsdcLineError('wrong_answer', `Your wallet's answer is not the change it was asked to sign, so NovaGift did not send it. ${XLM_STILL_WORKS}`);
  if (!signed || signed instanceof FeeBumpTransaction || signed.hash().toString('hex') !== hash) throw wrong();
  if (!signedBy(signed, owner)) {
    const elsewhere = signedForPublicNetwork(signed, owner);
    if (elsewhere) throw new UsdcLineError('wallet', `${elsewhere.message} ${XLM_STILL_WORKS}`);
    throw new UsdcLineError(
      'wrong_account',
      `Your wallet signed with a different account than ${shortAddress(owner)}, so NovaGift did not send it. Switch back to that account in your wallet, then try again. ${XLM_STILL_WORKS}`,
    );
  }
  if (signed.signatures.length !== 1) throw wrong();
  return signed;
}

/**
 * Asks the connected wallet for one signature and gives its account a line for the pinned USDC. Resolves once Stellar
 * has the line (also when it was there already, with nothing signed); anything else is a UsdcLineError.
 */
export async function openUsdcLine({ owner, issuer, network }: LineRequest, { mayAsk, onStage = () => {} }: LineSteps): Promise<void> {
  const route = lineRoute(issuer, network);
  if (!route) throw new UsdcLineError('not_here', `This page cannot add USDC to your wallet, so your wallet was not asked. ${XLM_STILL_WORKS}`);
  if (!mayAsk()) throw left();
  const server = new Horizon.Server(route.url, { allowHttp: route.allowHttp });

  onStage('checking');
  let account: Horizon.AccountResponse;
  try {
    account = await within(READ_LIMIT_MS, server.loadAccount(owner));
  } catch (error) {
    throw error instanceof NotFoundError
      ? new UsdcLineError('no_account', 'Stellar has no account for this wallet yet, so it cannot hold USDC. Your wallet was not asked.')
      : new UsdcLineError('no_answer', `Stellar did not answer, so your wallet was not asked. Try again in a moment. ${XLM_STILL_WORKS}`);
  }
  // Opened elsewhere since the server looked: there is nothing left to sign.
  if (hasLine(account, route.asset)) return announceBalanceChange(owner);
  const free = freeXlm(account);
  if (free < NEEDED) {
    const has = free > 0n ? formatXlm(free) : 'none';
    throw new UsdcLineError('not_enough_xlm', `This wallet needs ${NEEDS}. It has ${has} free, so it was not asked to sign. ${XLM_STILL_WORKS}`);
  }

  // One operation, no memo, open from now (minTime 0) for two minutes. The line's limit is the SDK's default, the highest there is.
  const change = new TransactionBuilder(new Account(owner, account.sequenceNumber()), { fee: FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(Operation.changeTrust({ asset: route.asset }))
    .setTimeout(TIME_LIMIT_S)
    .build();
  const hash = change.hash().toString('hex');
  const closesAt = Number(change.timeBounds?.maxTime) * 1000;
  const inTime = () => closesAt - Date.now() > SUBMIT_MARGIN_MS;

  if (!mayAsk()) throw left();
  onStage('approving');
  // Asked by the wallet layer right before its prompt opens, which can be a good while from now.
  let late = false;
  const stillWanted = () => {
    if (!mayAsk()) return false;
    late = !inTime();
    return !late;
  };
  let answer: string;
  try {
    answer = await useWalletStore.getState().signXdr(change.toXDR(), owner, stillWanted);
  } catch (error) {
    throw late && error instanceof SignNotWantedError ? tooLate() : walletProblem(error, owner);
  }
  const signed = readSigned(answer, hash, owner);

  // The wallet may have been open for a long time. From here to the POST nothing waits.
  if (!mayAsk()) throw left();
  if (!inTime()) throw tooLate();
  onStage('submitting');
  try {
    await within(SUBMIT_LIMIT_MS, server.submitTransaction(signed, { skipMemoRequiredCheck: true }));
  } catch (error) {
    await afterUnclearSubmit(server, error, { owner, asset: route.asset, hash, mayAsk, onStage });
  }
  announceBalanceChange(owner);
}

type ResultCodes = { transaction?: string; operations?: string[] };

const refused = () => new UsdcLineError('refused', `Stellar did not accept the change, so this wallet cannot hold USDC yet. You can try again. ${XLM_STILL_WORKS}`);

/**
 * What the network's reason for refusing means, once a reading shows no line. Null when it settles nothing: tx_bad_seq says
 * that the sequence number was used, which an earlier change for this very line may have done (one that ended "unconfirmed").
 */
function refusalFor(codes: ResultCodes | undefined): UsdcLineError | null {
  if (!codes?.transaction || codes.transaction === 'tx_bad_seq') return null;
  if (codes.transaction === 'tx_insufficient_balance' || codes.operations?.includes('op_low_reserve')) {
    return new UsdcLineError('not_enough_xlm', `Stellar did not accept the change: this wallet needs ${NEEDS}. ${XLM_STILL_WORKS}`);
  }
  if (codes.transaction === 'tx_too_late') {
    // The time limit is set by this device's clock. One that is minutes behind makes every try too late.
    return new UsdcLineError(
      'refused',
      `For Stellar, the two minutes for this change were already over, so it was not accepted. If your wallet signed quickly, this device's clock may be behind: set it to the right time, then try again. ${XLM_STILL_WORKS}`,
    );
  }
  return refused();
}

type Sent = { owner: string; asset: Asset; hash: string; mayAsk: () => boolean; onStage: (stage: LineStage) => void };

/** Horizon did not answer that the change is on the ledger. Returns once a reading shows that it is; never submits. */
async function afterUnclearSubmit(server: Horizon.Server, error: unknown, { owner, asset, hash, mayAsk, onStage }: Sent): Promise<void> {
  const read = <T>(answer: Promise<T>): Promise<T | null> => within(READ_LIMIT_MS, answer).catch(() => null);

  const response = (error as { response?: { status?: number; data?: { extras?: { result_codes?: ResultCodes } } } } | null)?.response;
  let refusal: UsdcLineError | null = null;
  if (response?.status === 400) {
    // The network did not take this submit. The line may be there all the same, opened from another tab meanwhile.
    refusal = refusalFor(response.data?.extras?.result_codes);
    const account = await read(server.loadAccount(owner));
    if (account && hasLine(account, asset)) return;
    if (account && refusal) throw refusal;
  }

  // A timeout, a dropped connection, a busy server: the change may have arrived, or still arrive. Or it was refused in a
  // way that leaves the line possible, or the account could not be read: a refusal alone does not say what the wallet holds.
  onStage('looking');
  for (let look = 0; look < LOOKS; look += 1) {
    if (look > 0) await pause(LOOK_EVERY_MS);
    if (!mayAsk()) throw left();
    const [record, account] = await Promise.all([read(server.transactions().transaction(hash).call()), read(server.loadAccount(owner))]);
    if (record?.successful || (account && hasLine(account, asset))) return;
    if (record?.successful === false || (account && refusal)) throw refusal ?? refused();
  }
  throw new UsdcLineError(
    'unconfirmed',
    `Your wallet signed the change, but Stellar has not confirmed it, and NovaGift does not send it again by itself. Press the button again in a minute: Stellar is asked first whether the change has arrived. ${XLM_STILL_WORKS}`,
    hash,
  );
}
