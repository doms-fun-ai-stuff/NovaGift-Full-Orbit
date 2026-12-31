/**
 * Token swaps through Soroswap from the user's own wallet, on Stellar Testnet only.
 *
 * A quote simulates the router's router_get_amounts_out (nothing is signed); a
 * swap calls swap_exact_tokens_for_tokens, is signed by the wallet and goes to
 * the network through the Soroban RPC. Tokens are identified by contract id,
 * never by code: Soroswap's own Testnet "USDC" is a different token from Circle's.
 */
import {
  Address,
  Asset,
  FeeBumpTransaction,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  contract,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import { xlmToStroops } from './stellarAmount';
import { shortAddress } from './stellarAddress';
import { signedBy, signedForPublicNetwork } from './wallet/signature';
import { classifyWalletError } from './wallet/walletProblems';

/** Soroswap's Testnet router, as published in github.com/soroswap/core (public/testnet.contracts.json). */
export const TESTNET_ROUTER_ID = 'CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD';
const CIRCLE_TESTNET_USDC = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
// Dogstar, from Soroswap's published Testnet token list: a Soroban token (no trustline) with a live XLM pool.
const XTAR_CONTRACT_ID = 'CCZGLAUBDKJSQK72QOZHVU7CUWKW45OZWYWCLL27AEK74U2OIBK6LXF2';

const DEFAULT_SLIPPAGE_BPS = 100; // 1 percent
// The router refuses the swap after this, and the envelope expires with it, so a stale quote cannot fill.
const DEADLINE_SECONDS = 180;
// Maximum inclusion fee in stroops; the resource fee comes from simulation.
const INCLUSION_FEE = '1000';
/**
 * The most a wallet is asked to offer as a swap's whole network fee, in stroops (0.5 XLM; the page names it). Nearly all of
 * that fee is what the network service says the swap needs. Stellar keeps only what it uses.
 */
export const MAX_SWAP_FEE = 5_000_000n;
const BASE_RESERVE = 5_000_000n; // 0.5 XLM per ledger entry the account holds
// Kept back from an XLM swap so the network fees can still be paid (a swap costs about 0.02 XLM).
const FEE_MARGIN = 500_000n;
const POLL_ATTEMPTS = 30;
// A request without an answer for this long has failed: no press waits for ever, and a submission is looked up instead.
const ANSWER_LIMIT_MS = 20_000;
// A contract token is asked by itself, after the account: the other balances wait for it, so it gets less.
const TOKEN_ANSWER_LIMIT_MS = 5_000;

export type SwapEnv = {
  VITE_SOROSWAP_SWAP?: string;
  VITE_SOROSWAP_ROUTER_ID?: string;
  VITE_SOROBAN_RPC_URL?: string;
  VITE_HORIZON_URL?: string;
  VITE_NETWORK_PASSPHRASE?: string;
};

export type SwapConfig = { routerId: string; rpcUrl: string; horizonUrl: string; networkPassphrase: string };

/** The Swap page, its route and its menu entry exist only when this is true. */
export const swapEnabled = (env: SwapEnv = import.meta.env): boolean => env.VITE_SOROSWAP_SWAP === 'true';

export function swapConfig(env: SwapEnv = import.meta.env): SwapConfig {
  return {
    routerId: env.VITE_SOROSWAP_ROUTER_ID || TESTNET_ROUTER_ID,
    rpcUrl: env.VITE_SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org',
    horizonUrl: env.VITE_HORIZON_URL || 'https://horizon-testnet.stellar.org',
    networkPassphrase: env.VITE_NETWORK_PASSPHRASE || Networks.TESTNET,
  };
}

const isLoopback = (url: string) => /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/.test(new URL(url).hostname);

/** Why swaps cannot run with this configuration: only real Testnet has Soroswap's pools. */
export function swapBlocker(config: SwapConfig): 'wrong_network' | 'simulator' | null {
  if (config.networkPassphrase !== Networks.TESTNET) return 'wrong_network';
  if (isLoopback(config.rpcUrl) || isLoopback(config.horizonUrl)) return 'simulator';
  return null;
}

// ---- Problems, in words a user can act on ----

export type SwapProblem =
  | 'not_connected'
  | 'wrong_network'
  | 'simulator'
  | 'unfunded'
  | 'insufficient_balance'
  | 'needs_trustline'
  | 'no_route'
  | 'price_moved'
  | 'expired'
  | 'declined'
  | 'wallet'
  | 'rpc_unavailable'
  | 'pending'
  | 'too_late'
  | 'rejected'
  | 'not_taken'
  | 'fee_too_low'
  | 'account_changed'
  | 'not_as_shown'
  | 'fee_too_high'
  | 'unknown';

export const SWAP_MESSAGES: Record<SwapProblem, string> = {
  not_connected: 'Connect your wallet to swap.',
  wrong_network: 'Swaps run on Stellar Testnet only. Switch the app and your wallet to Testnet.',
  simulator: 'Swaps need Stellar Testnet. This app is running against a local network simulator, which has no Soroswap pools.',
  unfunded: 'Your wallet account is not funded on Testnet yet. Get free test XLM from Friendbot, then try again.',
  insufficient_balance: 'Your balance is too low for this swap. Stellar keeps part of every account as its minimum balance.',
  needs_trustline: 'Add this token to your wallet first, so your account can hold it.',
  no_route: 'No Soroswap pool can make this swap right now. Try another pair or a smaller amount.',
  price_moved: 'The price moved beyond your guaranteed minimum, so nothing was swapped. Get a new quote and try again.',
  expired: 'The quote expired before the swap was approved, so nothing was swapped. Try again.',
  declined: 'You declined in your wallet, so nothing was signed or swapped.',
  wallet: 'Your wallet could not sign this swap.',
  rpc_unavailable: 'The Stellar network service is not answering right now. Nothing was swapped; try again in a minute.',
  pending: 'It is not known yet whether this transaction went through. Check the explorer link for its final result before you try again.',
  too_late: "This transaction's time limit has passed and Stellar did not take it: it can no longer go through, and nothing was exchanged. You can try again.",
  rejected: 'The network rejected this transaction, so nothing was exchanged.',
  not_taken: "Stellar did not take this transaction just now; another one from your account may still be waiting. Check your wallet's history before you try again.",
  fee_too_low: 'Stellar Testnet is busy and asks for a higher network fee than this transaction offered, so it was not taken and nothing was exchanged. Your balance is not the reason. Try again in a few minutes.',
  account_changed: 'Your wallet signed with a different account than the one connected here, so nothing was sent. Switch back to that account in your wallet and try again.',
  not_as_shown: 'What was prepared for your wallet is not the swap shown here, so your wallet was not asked and nothing was swapped. Get a new quote and try again.',
  fee_too_high: 'This swap was prepared with a network fee of more than 0.5 XLM, so your wallet was not asked and nothing was swapped. Try again in a few minutes.',
  unknown: 'Something went wrong before anything was sent, so nothing was swapped. Try again.',
};

export class SwapError extends Error {
  constructor(
    readonly kind: SwapProblem,
    readonly hash?: string,
    message: string = SWAP_MESSAGES[kind],
    /** For a transaction whose outcome is not known yet: its time limit, in seconds. No ledger closed later can take it. */
    readonly validUntil?: number,
  ) {
    super(message);
    this.name = 'SwapError';
  }
}

const textOf = (error: unknown): string =>
  error instanceof Error ? `${error.name} ${error.message}` : typeof error === 'string' ? error : String(error);

// Router error codes from the deployed router's CombinedRouterError; SAC errors 10 and 13 are balance and trustline.
const PROBLEM_PATTERNS: Array<[RegExp, SwapProblem]> = [
  [/Error\(Contract, #(507|513)\)/, 'price_moved'],
  [/Error\(Contract, #503\)/, 'expired'],
  [/Error\(Contract, #(509|510|511|512|514)\)|Error\(Storage, MissingValue\)/, 'no_route'],
  [/Error\(Contract, #13\)|trustline entry is missing/i, 'needs_trustline'],
  [/Error\(Contract, #10\)|balance is not sufficient|InsufficientBalance|Underfunded/i, 'insufficient_balance'],
  [/Account not found/i, 'unfunded'],
  [/Failed to fetch|NetworkError|Network Error|ECONNREFUSED|ETIMEDOUT|timeout of|status code (429|5\d\d)/i, 'rpc_unavailable'],
];

/** Explains any failure along the way: simulation, wallet, network or RPC. */
export function toSwapError(error: unknown): SwapError {
  if (error instanceof SwapError) return error;
  const wallet = classifyWalletError(error);
  if (wallet?.kind === 'rejected') return new SwapError('declined');
  if (wallet?.kind === 'wrong_network') return new SwapError('wrong_network', undefined, wallet.message);
  if (wallet) return new SwapError('wallet', undefined, wallet.message);
  const text = textOf(error);
  const match = PROBLEM_PATTERNS.find(([pattern]) => pattern.test(text));
  return new SwapError(match ? match[1] : 'unknown');
}

function assertTestnet(config: SwapConfig) {
  const blocker = swapBlocker(config);
  if (blocker) throw new SwapError(blocker);
}

// ---- Tokens and amounts ----

export type SwapToken = {
  /** The token's contract id: the only identity that counts. */
  id: string;
  code: string;
  name: string;
  /** The classic asset behind a Stellar Asset Contract; holding it needs a trustline. */
  trustline?: Asset;
};

/** XLM, Circle's Testnet USDC and Dogstar (XTAR). Every one has 7 decimals, like XLM. */
export function swapTokens(networkPassphrase: string = Networks.TESTNET): SwapToken[] {
  return [
    { id: Asset.native().contractId(networkPassphrase), code: 'XLM', name: 'Stellar Lumens' },
    {
      id: CIRCLE_TESTNET_USDC.contractId(networkPassphrase),
      code: 'USDC',
      name: 'Circle USD Coin',
      trustline: CIRCLE_TESTNET_USDC,
    },
    { id: XTAR_CONTRACT_ID, code: 'XTAR', name: 'Dogstar test token' },
  ];
}

/** Circle's Testnet USDC: the one an event can be paid from. */
export const isUsdc = (token: SwapToken): boolean => !!token.trustline?.equals(CIRCLE_TESTNET_USDC);

/** "2.5" to 25000000n; null for anything that is not a positive amount with at most 7 decimals. */
export function parseAmount(text: string): bigint | null {
  try {
    const units = xlmToStroops(text);
    return units > 0n ? units : null;
  } catch {
    return null;
  }
}


/** The least the swap may pay out: the quote less the slippage allowance, rounded down. */
export function minimumOut(expected: bigint, slippageBps = DEFAULT_SLIPPAGE_BPS): bigint {
  return (expected * BigInt(10_000 - slippageBps)) / 10_000n;
}

// ---- Router and token clients (the SDK's contract client over the methods used here) ----

const SWAP = 'swap_exact_tokens_for_tokens';

const spec = {
  i128: xdr.ScSpecTypeDef.scSpecTypeI128(),
  u64: xdr.ScSpecTypeDef.scSpecTypeU64(),
  address: xdr.ScSpecTypeDef.scSpecTypeAddress(),
  vec: (elementType: xdr.ScSpecTypeDef) => xdr.ScSpecTypeDef.scSpecTypeVec(new xdr.ScSpecTypeVec({ elementType })),
  result: (okType: xdr.ScSpecTypeDef) =>
    xdr.ScSpecTypeDef.scSpecTypeResult(new xdr.ScSpecTypeResult({ okType, errorType: xdr.ScSpecTypeDef.scSpecTypeError() })),
  fn: (name: string, inputs: Array<[string, xdr.ScSpecTypeDef]>, output: xdr.ScSpecTypeDef) =>
    xdr.ScSpecEntry.scSpecEntryFunctionV0(
      new xdr.ScSpecFunctionV0({
        doc: '',
        name,
        inputs: inputs.map(([input, type]) => new xdr.ScSpecFunctionInputV0({ doc: '', name: input, type })),
        outputs: [output],
      }),
    ),
};

/** The router functions used here, as the deployed router declares them. */
export const ROUTER_SPEC = new contract.Spec([
  spec.fn('router_get_amounts_out', [['amount_in', spec.i128], ['path', spec.vec(spec.address)]], spec.result(spec.vec(spec.i128))),
  spec.fn(
    SWAP,
    [
      ['amount_in', spec.i128],
      ['amount_out_min', spec.i128],
      ['path', spec.vec(spec.address)],
      ['to', spec.address],
      ['deadline', spec.u64],
    ],
    spec.result(spec.vec(spec.i128)),
  ),
]);

/** The one token function used here (SEP-41), for tokens without a trustline. */
export const TOKEN_SPEC = new contract.Spec([spec.fn('balance', [['id', spec.address]], spec.i128)]);

type Call<Args, T> = (args: Args, options?: contract.MethodOptions) => Promise<contract.AssembledTransaction<T>>;
type RouterClient = {
  router_get_amounts_out: Call<{ amount_in: bigint; path: string[] }, contract.Result<bigint[]>>;
  swap_exact_tokens_for_tokens: Call<
    { amount_in: bigint; amount_out_min: bigint; path: string[]; to: string; deadline: bigint },
    contract.Result<bigint[]>
  >;
};
type TokenClient = { balance: Call<{ id: string }, bigint> };

const rpcServer = (config: SwapConfig, limit = ANSWER_LIMIT_MS) => {
  const server = new rpc.Server(config.rpcUrl);
  server.httpClient.defaults.timeout = limit; // The SDK takes a `timeout` option, too, and ignores it.
  return server;
};

const clientOptions = (config: SwapConfig, contractId: string, publicKey?: string): contract.ClientOptions => ({
  contractId,
  publicKey,
  networkPassphrase: config.networkPassphrase,
  rpcUrl: config.rpcUrl,
  server: rpcServer(config),
});

const routerClient = (config: SwapConfig, publicKey?: string) =>
  new contract.Client(ROUTER_SPEC, clientOptions(config, config.routerId, publicKey)) as contract.Client & RouterClient;

const tokenClient = (config: SwapConfig, tokenId: string) =>
  new contract.Client(TOKEN_SPEC, { ...clientOptions(config, tokenId), server: rpcServer(config, TOKEN_ANSWER_LIMIT_MS) }) as contract.Client & TokenClient;

/** The simulated outcome, or the reason the simulation refused it. */
function simulated<T>(tx: contract.AssembledTransaction<T>): T {
  const simulation = tx.simulation;
  if (simulation && rpc.Api.isSimulationError(simulation)) throw toSwapError(simulation.error);
  // Archived pool state would need a separate restore transaction first.
  if (simulation && rpc.Api.isSimulationRestore(simulation)) throw new SwapError('no_route');
  return tx.result;
}

const unwrap = (result: contract.Result<bigint[]>) => {
  if (result.isErr()) throw toSwapError(result.unwrapErr().message);
  return result.unwrap();
};

// ---- Quote, balances, trustline, swap ----

export type Quote = { from: SwapToken; to: SwapToken; amountIn: bigint; amountOut: bigint; path: string[] };

async function amountOut(config: SwapConfig, amountIn: bigint, path: string[]): Promise<bigint> {
  const amounts = unwrap(simulated(await routerClient(config).router_get_amounts_out({ amount_in: amountIn, path })));
  return amounts[amounts.length - 1];
}

/**
 * What Soroswap would pay out right now, by simulation only (no account or
 * signature needed). Pairs without a direct pool are tried through XLM, and
 * the route that pays more wins.
 */
export async function quoteSwap(config: SwapConfig, from: SwapToken, to: SwapToken, amountIn: bigint): Promise<Quote> {
  assertTestnet(config);
  if (from.id === to.id) throw new SwapError('no_route');
  const xlm = Asset.native().contractId(config.networkPassphrase);
  const paths = [[from.id, to.id]];
  if (from.id !== xlm && to.id !== xlm) paths.push([from.id, xlm, to.id]);
  const outcomes = await Promise.allSettled(paths.map((path) => amountOut(config, amountIn, path)));
  const best = outcomes
    .map((outcome, i) => (outcome.status === 'fulfilled' ? { path: paths[i], out: outcome.value } : null))
    .filter((route) => route !== null)
    .sort((a, b) => (a.out < b.out ? 1 : -1))[0];
  if (!best) {
    const first = outcomes[0];
    throw toSwapError(first.status === 'rejected' ? first.reason : undefined);
  }
  return { from, to, amountIn, amountOut: best.out, path: best.path };
}

export type Holdings = {
  /** Base units per token id; null when the account cannot hold the token yet (no trustline), undefined when it could not be read. */
  balances: Record<string, bigint | null | undefined>;
  /** XLM the account must keep: its minimum balance plus XLM locked in offers. */
  reservedXlm: bigint;
  /** The ledger these are from: what a later one confirmed is not in them. */
  ledger: number;
};

/** The minimum balance Stellar requires for this account, plus XLM committed to its open offers. */
function reservedXlm(account: xdr.AccountEntry): bigint {
  let entries = 2n + BigInt(account.numSubEntries());
  let selling = 0n;
  if (account.ext().switch() === 1) {
    const v1 = account.ext().v1();
    selling = v1.liabilities().selling().toBigInt();
    if (v1.ext().switch() === 2) {
      const v2 = v1.ext().v2();
      entries += BigInt(v2.numSponsoring()) - BigInt(v2.numSponsored());
    }
  }
  return entries * BASE_RESERVE + selling;
}

/**
 * The wallet's balances for these tokens and the XLM it must keep, all read through the Soroban RPC.
 *
 * The account and its trustlines are asked for in one request, so one that is not in the answer does not exist. (The
 * SDK's getAccountEntry and getTrustline say "not found" for a request that failed, too.) A contract token is asked
 * itself: when it does not answer, only its own balance is unknown.
 */
export async function readHoldings(config: SwapConfig, owner: string, tokens: SwapToken[]): Promise<Holdings> {
  assertTestnet(config);
  try {
    const native = Asset.native().contractId(config.networkPassphrase);
    const accountId = Keypair.fromPublicKey(owner).xdrAccountId();
    const accountKey = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId }));
    const lineKey = (asset: Asset) => xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({ accountId, asset: asset.toTrustLineXDRObject() }));
    const keys = [accountKey, ...tokens.flatMap(({ trustline }) => (trustline ? [lineKey(trustline)] : []))];
    const answer = await rpcServer(config).getLedgerEntries(...keys);
    const found = new Map(answer.entries.map(({ key, val }) => [key.toXDR('base64'), val]));
    const account = found.get(accountKey.toXDR('base64'))?.account();
    if (!account) throw new SwapError('unfunded');

    let ledger = answer.latestLedger;
    const balanceOf = async (token: SwapToken): Promise<bigint | null | undefined> => {
      if (token.id === native) return account.balance().toBigInt();
      if (token.trustline) return found.get(lineKey(token.trustline).toXDR('base64'))?.trustLine().balance().toBigInt() ?? null;
      try {
        const tx = await tokenClient(config, token.id).balance({ id: owner });
        const units = simulated(tx);
        ledger = Math.min(ledger, tx.simulation?.latestLedger ?? ledger);
        return units;
      } catch {
        return undefined;
      }
    };
    const balances = Object.fromEntries(await Promise.all(tokens.map(async (token) => [token.id, await balanceOf(token)] as const)));
    return { balances, reservedXlm: reservedXlm(account), ledger };
  } catch (error) {
    throw toSwapError(error);
  }
}

export const needsTrustline = (token: SwapToken, holdings: Holdings): boolean =>
  !!token.trustline && holdings.balances[token.id] === null;

/**
 * The most of a token the wallet can swap. For XLM that is what stays above
 * the minimum balance (one more reserve when a trustline is about to be added)
 * less a margin for network fees.
 */
export function spendable(token: SwapToken, holdings: Holdings, config: SwapConfig, addingTrustline = false): bigint {
  const balance = holdings.balances[token.id] ?? 0n;
  if (token.id !== Asset.native().contractId(config.networkPassphrase)) return balance;
  const kept = holdings.reservedXlm + (addingTrustline ? BASE_RESERVE : 0n) + FEE_MARGIN;
  return balance > kept ? balance - kept : 0n;
}

/** Signs an envelope with the user's wallet and returns the signed envelope. */
export type SignXdr = (envelope: string) => Promise<string>;
export type Submitted = {
  hash: string;
  ledger: number;
  /** What a swap paid out, when the network's answer says it. */
  received?: bigint;
};

const hashOf = (tx: Transaction | FeeBumpTransaction) => tx.hash().toString('hex');

function assertSignedBy(tx: Transaction, account: string) {
  if (signedBy(tx, account)) return;
  const elsewhere = signedForPublicNetwork(tx, account);
  if (elsewhere) throw new SwapError('wrong_network', undefined, elsewhere.message);
  throw new SwapError(
    'account_changed',
    undefined,
    `Your wallet signed with a different account than ${shortAddress(account)}, so nothing was sent. Switch back to that account in your wallet and try again.`,
  );
}

/**
 * One wallet approval. Its answer counts only when it is the very transaction the wallet was given (a signature does
 * not change the hash), not another one or one wrapped in a fee bump, and signed by the connected account and by
 * nobody else.
 */
async function approvedByOwner(config: SwapConfig, owner: string, envelope: string, sign: SignXdr): Promise<Transaction> {
  const refused = (why: string) => new SwapError('wallet', undefined, `${why}, so NovaGift did not send it. Check your wallet's history before you try again.`);
  const answer = await sign(envelope);
  let signed: Transaction | FeeBumpTransaction;
  try {
    signed = TransactionBuilder.fromXDR(answer, config.networkPassphrase);
  } catch {
    throw refused("Your wallet's answer could not be read");
  }
  const asked = hashOf(TransactionBuilder.fromXDR(envelope, config.networkPassphrase));
  if (signed instanceof FeeBumpTransaction || hashOf(signed) !== asked) {
    throw refused('Your wallet returned a different transaction than the one it was asked to sign');
  }
  assertSignedBy(signed, owner);
  if (signed.signatures.length !== 1) throw refused('Your wallet returned more than the one signature it was asked for');
  return signed;
}

/** The last of the amounts the router returns is what it paid out; undefined when they cannot be read (the swap is confirmed all the same). */
function paidOut(returned: xdr.ScVal | undefined): bigint | undefined {
  try {
    const amounts: unknown = returned && scValToNative(returned);
    const last: unknown = Array.isArray(amounts) ? amounts[amounts.length - 1] : undefined;
    return typeof last === 'bigint' ? last : undefined;
  } catch {
    return undefined;
  }
}

/** What the network has decided about a transaction, looking for about half a minute; null when no look was answered. */
async function lookUp(server: rpc.Server, hash: string): Promise<rpc.Api.GetTransactionResponse | null> {
  const until = Date.now() + POLL_ATTEMPTS * 1000;
  do {
    const found = await server.pollTransaction(hash, { attempts: POLL_ATTEMPTS, sleepStrategy: () => 1000 }).catch(() => null);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 1000)); // A look that failed says nothing: look again.
  } while (Date.now() < until);
  return null;
}

/** A transaction's time limit in seconds; undefined when it has none. */
const timeLimit = (tx: Transaction): number | undefined => Number(tx.timeBounds?.maxTime) || undefined;

/**
 * The number and the time limit of what the wallet was asked to sign: enough to look it up, and nothing that could be
 * sent. Null when the envelope cannot be read; such a one is never sent either (approvedByOwner).
 */
export function requestOf(config: SwapConfig, envelope: string): { hash: string; validUntil?: number } | null {
  try {
    const tx = TransactionBuilder.fromXDR(envelope, config.networkPassphrase);
    return tx instanceof FeeBumpTransaction ? null : { hash: hashOf(tx), validUntil: timeLimit(tx) };
  } catch {
    return null;
  }
}

/** What an answer of the ledger decides about a transaction: done, or why it never will be; null while it can still go either way. */
function decided(found: rpc.Api.GetTransactionResponse | null, hash: string, validUntil?: number): Submitted | SwapError | null {
  if (found?.status === rpc.Api.GetTransactionStatus.SUCCESS) return { hash, ledger: found.ledger, received: paidOut(found.returnValue) };
  if (found?.status === rpc.Api.GetTransactionStatus.FAILED) return new SwapError('rejected', hash);
  // By the ledger's own clock, not this device's: a ledger closed after the time limit, so no later one takes this
  // transaction, and it is in none so far. (The service writes these times as text.)
  if (!found || !validUntil || !(Number(found.latestLedgerCloseTime) > validUntil)) return null;
  // The service keeps only the last days. When it no longer has the minutes in which the transaction could go through,
  // "not found" is no proof.
  if (Number(found.oldestLedgerCloseTime) <= validUntil - DEADLINE_SECONDS) return new SwapError('too_late', hash);
  return new SwapError(
    'too_late',
    hash,
    'This transaction can no longer go through now, but it is too old for the network service to say whether it did before. Check the explorer link and your balances before you try again.',
  );
}

/** One more look at a transaction whose outcome was not known: only a look, nothing is sent. Null: still not known. */
export async function findOutcome(config: SwapConfig, hash: string, validUntil?: number): Promise<Submitted | SwapError | null> {
  assertTestnet(config);
  return decided(await rpcServer(config).getTransaction(hash).catch(() => null), hash, validUntil);
}

/** Sends a signed transaction through the RPC, once, and waits for its final result. */
export async function submitSigned(config: SwapConfig, tx: Transaction): Promise<Submitted> {
  // The wallet may be using another account than the one connected here: never send a transaction
  // its own source account did not sign (it could only fail, or worse, act for someone else).
  assertSignedBy(tx, tx.source);
  const server = rpcServer(config);
  // Known before anything is sent. When the answer is lost, the transaction may have arrived all the same: it is
  // looked up by this number, and never sent a second time.
  const hash = hashOf(tx);
  const sent = await server.sendTransaction(tx).catch(() => null);
  // The service answered: it did not take this transaction into its queue.
  if (sent?.status === 'TRY_AGAIN_LATER') throw new SwapError('not_taken', hash);
  if (sent?.status === 'ERROR') {
    const code = sent.errorResult?.result().switch().name ?? '';
    throw new SwapError(/InsufficientBalance/.test(code) ? 'insufficient_balance' : /InsufficientFee/.test(code) ? 'fee_too_low' : 'rejected', hash);
  }
  const validUntil = timeLimit(tx);
  const outcome = decided(await lookUp(server, hash), hash, validUntil) ?? new SwapError('pending', hash, undefined, validUntil);
  if (outcome instanceof SwapError) throw outcome;
  return outcome;
}

/**
 * Why a transaction could not be prepared. The wallet's balances were read just before, so its account exists: here
 * "Account not found" is what the SDK's getAccount says of any request that failed.
 */
function preparingFailed(error: unknown): SwapError {
  const problem = toSwapError(error);
  return problem.kind === 'unfunded' ? new SwapError('rpc_unavailable') : problem;
}

/** A classic change-trust transaction so the account can hold the token. */
export async function buildTrustline(config: SwapConfig, owner: string, token: SwapToken): Promise<Transaction> {
  assertTestnet(config);
  if (!token.trustline) throw new Error(`${token.code} needs no trustline`);
  try {
    const account = await rpcServer(config).getAccount(owner);
    return new TransactionBuilder(account, { fee: INCLUSION_FEE, networkPassphrase: config.networkPassphrase })
      .addOperation(Operation.changeTrust({ asset: token.trustline }))
      .setTimeout(DEADLINE_SECONDS)
      .build();
  } catch (error) {
    throw preparingFailed(error);
  }
}

/** Adds the trustline with one wallet approval. */
export async function addTrustline(config: SwapConfig, owner: string, token: SwapToken, sign: SignXdr): Promise<Submitted> {
  const tx = await buildTrustline(config, owner, token);
  const signed = await approvedByOwner(config, owner, tx.toXDR(), sign).catch((error) => {
    throw toSwapError(error);
  });
  return submitSigned(config, signed);
}

export type SwapPlan = {
  /** The connected account: the swap's payer and recipient, and the only one whose signature counts. */
  owner: string;
  /** What the page shows: the amount given and the route. */
  quote: Quote;
  tx: contract.AssembledTransaction<contract.Result<bigint[]>>;
  amountOutMin: bigint;
  deadline: bigint;
};

/**
 * Prepares swap_exact_tokens_for_tokens for the quoted amounts, paying out at
 * least the quote less slippage, before a short deadline. Simulation catches
 * a moved price, a low balance or a missing trustline before anything is signed.
 */
export async function buildSwap(
  config: SwapConfig,
  quote: Quote,
  owner: string,
  { slippageBps = DEFAULT_SLIPPAGE_BPS, now = Date.now() }: { slippageBps?: number; now?: number } = {},
): Promise<SwapPlan> {
  assertTestnet(config);
  const amountOutMin = minimumOut(quote.amountOut, slippageBps);
  const deadline = BigInt(Math.floor(now / 1000) + DEADLINE_SECONDS);
  try {
    const tx = await routerClient(config, owner).swap_exact_tokens_for_tokens(
      { amount_in: quote.amountIn, amount_out_min: amountOutMin, path: quote.path, to: owner, deadline },
      { fee: INCLUSION_FEE, timeoutInSeconds: DEADLINE_SECONDS },
    );
    unwrap(simulated(tx));
    return { owner, quote, tx, amountOutMin, deadline };
  } catch (error) {
    throw preparingFailed(error);
  }
}

/** Whether a transaction is the planned swap and nothing besides. It throws when a part of it is of another kind. */
function isPlannedSwap(config: SwapConfig, { owner, quote, amountOutMin, deadline }: Omit<SwapPlan, 'tx'>, tx: Transaction): boolean {
  const [operation] = tx.operations;
  if (tx.source !== owner || tx.operations.length !== 1 || tx.memo.type !== 'none' || !timeLimit(tx)) return false;
  if (operation.type !== 'invokeHostFunction' || (operation.source ?? owner) !== owner) return false;
  const planned = new xdr.InvokeContractArgs({
    contractAddress: new Address(config.routerId).toScAddress(),
    functionName: SWAP,
    args: ROUTER_SPEC.funcArgsToScVals(SWAP, { amount_in: quote.amountIn, amount_out_min: amountOutMin, path: quote.path, to: owner, deadline }),
  }).toXDR('base64');
  if (operation.func.invokeContract().toXDR('base64') !== planned) return false;

  // What the signature allows, too: this very call and, for it, one transfer of exactly the amount given. Whom that transfer
  // names as its receiver is left to the ledger. The permission holds only inside this call to our router, and the ledger
  // refuses the whole swap if the router pays anybody else: a wrong name can cost a failed swap's network fee, never the token.
  const [allowed, ...others] = operation.auth ?? [];
  if (!allowed || others.length || allowed.credentials().switch().name !== 'sorobanCredentialsSourceAccount') return false;
  const call = allowed.rootInvocation();
  const [transfer, ...more] = call.subInvocations();
  if (call.function().contractFn().toXDR('base64') !== planned || !transfer || more.length || transfer.subInvocations().length) return false;
  const taken = transfer.function().contractFn();
  const [from, , amount, ...rest] = taken.args().map((value): unknown => scValToNative(value));
  return (
    Address.fromScAddress(taken.contractAddress()).toString() === quote.path[0] &&
    taken.functionName().toString() === 'transfer' &&
    from === owner && amount === quote.amountIn && rest.length === 0
  );
}

/**
 * The last look before the wallet is asked, at the very envelope it is given: the network service had a hand in it (it
 * names the fee and what the signature allows), and the wallet shows a contract call in terms few people can check.
 */
export function assertSwapAsShown(config: SwapConfig, plan: Omit<SwapPlan, 'tx'>, envelope: string): void {
  let tx: Transaction | FeeBumpTransaction;
  try {
    tx = TransactionBuilder.fromXDR(envelope, config.networkPassphrase);
    if (tx instanceof FeeBumpTransaction || !isPlannedSwap(config, plan, tx)) throw new SwapError('not_as_shown');
  } catch {
    throw new SwapError('not_as_shown');
  }
  if (BigInt(tx.fee) > MAX_SWAP_FEE) throw new SwapError('fee_too_high');
}

/** Signs the prepared swap with the wallet (one approval) and waits for the network's answer. */
export async function signAndSubmitSwap(config: SwapConfig, plan: SwapPlan, sign: SignXdr): Promise<Submitted> {
  try {
    await plan.tx.sign({
      signTransaction: async (envelope) => {
        assertSwapAsShown(config, plan, envelope);
        return { signedTxXdr: (await approvedByOwner(config, plan.owner, envelope, sign)).toXDR() };
      },
    });
  } catch (error) {
    throw toSwapError(error);
  }
  return submitSigned(config, plan.tx.signed as Transaction);
}

export const explorerTxUrl = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
