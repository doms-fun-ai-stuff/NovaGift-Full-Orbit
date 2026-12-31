/**
 * USDC payouts: a guest whose wallet already trusts Circle's Testnet USDC may
 * receive the gift converted from its XLM by a strict-send path payment. The
 * host still funds in XLM and the ledger still debits exactly the gift's XLM,
 * so funding, the spend gate, refunds and Aura Points are unchanged.
 *
 * Behind one switch, USDC_PAYOUTS (default off). Off: USDC is never offered, a
 * request for it is refused before anything is consumed, and the worker never
 * builds a path payment.
 *
 * Eligibility is read from the ledger (the destination account and its USDC
 * trustline for the pinned issuer); quotes come from Horizon's strict-send paths
 * and are cached briefly. Horizon trouble, a 429 included, only means USDC is
 * not offered right now: XLM always works.
 */
import { Asset, Operation, type xdr } from '@stellar/stellar-sdk';
import { env } from '../config/env.js';
import { HorizonUnavailableError, horizonGet, parseStroops } from './funding.js';
import { TtlCache } from './ttl-cache.js';
import { fromAtomic } from './ids.js';
import type { PayoutPayload } from './payout-reconcile.js';

const QUOTE_CACHE_MS = 15_000;

interface PayoutAssetSpec {
  code: string;
  /** The pinned issuer, or null when none is configured (the asset is then never offered). */
  issuer(): string | null;
  /** The asset's switch. */
  enabled(): boolean;
}

/**
 * Every classic asset a guest may receive instead of XLM: its code, its pinned
 * issuer and the switch that enables it. Eligibility, quotes and the worker's
 * path payment all read the asset from here, so adding one (EURC, say) is an
 * entry here, its settings in config/env.ts, the claim schemas' enum, and tests.
 *
 * USDC_PAYOUTS=true turns USDC on. config/env.ts validates the value at boot;
 * it is read here on each call so the QA harness can run its other scenarios
 * with the switch off and its USDC scenarios with it on.
 */
export const PAYOUT_ASSETS = {
  USDC: {
    code: 'USDC',
    issuer: () => env.USDC_ISSUER || null,
    enabled: () => process.env.USDC_PAYOUTS === 'true',
  },
} as const satisfies Record<string, PayoutAssetSpec>;

export type PayoutAssetCode = keyof typeof PAYOUT_ASSETS;
export type ReceiveAsset = 'XLM' | PayoutAssetCode;
export type TrustProblem = 'no_account' | 'no_trustline' | 'not_authorized' | 'line_full';
export type UsdcUnavailableReason = TrustProblem | 'no_path' | 'unavailable';

export const USDC_CODE = PAYOUT_ASSETS.USDC.code;

/** The registry entry for a requested asset, or null for XLM or anything not in the registry. */
function payoutAssetSpec(code: string | undefined): PayoutAssetSpec | null {
  return code && Object.prototype.hasOwnProperty.call(PAYOUT_ASSETS, code) ? PAYOUT_ASSETS[code as PayoutAssetCode] : null;
}

/** The asset when its switch is on and its issuer is pinned, else null. */
function liveAsset(spec: PayoutAssetSpec): Asset | null {
  const issuer = spec.issuer();
  return spec.enabled() && issuer ? new Asset(spec.code, issuer) : null;
}

export function usdcPayoutsEnabled(): boolean {
  return PAYOUT_ASSETS.USDC.enabled();
}

/** The pinned USDC issuer (Circle's on Testnet unless configured), or null: USDC is then never offered. */
export function usdcIssuer(): string | null {
  return PAYOUT_ASSETS.USDC.issuer();
}

/** The slippage allowance under a quote, in basis points (PAYOUT_SLIPPAGE_BPS, validated at boot). */
export function slippageBps(): number {
  return env.PAYOUT_SLIPPAGE_BPS;
}

export function usdcAsset(issuer: string): Asset {
  return new Asset(PAYOUT_ASSETS.USDC.code, issuer);
}

/** The least the guest is promised for a quote: the estimate less the slippage allowance, rounded down. */
export function minReceiveAtomic(estimateAtomic: bigint, bps = slippageBps()): bigint {
  return (estimateAtomic * BigInt(10_000 - bps)) / 10_000n;
}

export interface HorizonBalance {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
  balance: string;
  limit?: string;
  buying_liabilities?: string;
  is_authorized?: boolean;
}

/** The fields of a Horizon account record the destination checks read. */
export interface DestinationAccount {
  balances: HorizonBalance[];
  data?: Record<string, string>;
}

/**
 * Why the account cannot receive amountAtomic more of this asset, or null when
 * it can. A missing account, no trustline, an unauthorized trustline and a
 * full line all make the payment fail on the ledger.
 */
export function trustProblem(account: DestinationAccount | null, asset: Asset, amountAtomic = 0n): TrustProblem | null {
  if (!account) return 'no_account';
  const line = account.balances.find(
    (b) => b.asset_type.startsWith('credit_alphanum') && b.asset_code === asset.code && b.asset_issuer === asset.issuer
  );
  if (!line) return 'no_trustline';
  if (line.is_authorized === false) return 'not_authorized';
  const room = parseStroops(line.limit ?? '0') - parseStroops(line.balance) - parseStroops(line.buying_liabilities ?? '0');
  return room < amountAtomic ? 'line_full' : null;
}

export function usdcTrustProblem(account: DestinationAccount | null, issuer: string, amountAtomic = 0n): TrustProblem | null {
  return trustProblem(account, usdcAsset(issuer), amountAtomic);
}

export interface UsdcQuote {
  estimateAtomic: bigint;
  /** Intermediate assets of the best route, excluding XLM and USDC themselves. */
  path: Asset[];
  quotedAt: Date;
}

interface HorizonPathAsset {
  asset_type: string;
  asset_code?: string;
  asset_issuer?: string;
}
interface HorizonPathRecord {
  destination_amount: string;
  destination_asset_code?: string;
  destination_asset_issuer?: string;
  path: HorizonPathAsset[];
}

const toAsset = (a: HorizonPathAsset) => (a.asset_type === 'native' ? Asset.native() : new Asset(a.asset_code!, a.asset_issuer!));

// Bounded, so callers varying the amount or the address cannot grow them without limit.
const QUOTE_CACHE_MAX = 500;
const ACCOUNT_CACHE_MS = 15_000;
// An account that is not there yet, or has no line for the USDC, can change the next second: the guest's page opens the
// line and asks again. Kept only long enough to answer a repeated question from one read.
const NOT_YET_CACHE_MS = 2_000;
const ACCOUNT_CACHE_MAX = 1_000;
const quoteCache = new TtlCache<string, UsdcQuote | null>(QUOTE_CACHE_MS, QUOTE_CACHE_MAX);
const accountCache = new TtlCache<string, DestinationAccount | null>(ACCOUNT_CACHE_MS, ACCOUNT_CACHE_MAX);

/** Forgets cached quotes and account reads (the QA harness does this after it moves the simulated market). */
export function forgetQuotes(): void {
  quoteCache.clear();
  accountCache.clear();
}

/**
 * An account record for offering USDC, cached about 15 seconds per address so a
 * guest typing or refreshing does not read Horizon each time, but only about 2
 * seconds while there is no account or no USDC line. Only for the
 * payout options a guest is shown: claims and the worker always read fresh.
 */
export async function readAccountCached(address: string): Promise<DestinationAccount | null> {
  const hit = accountCache.get(address);
  if (hit !== undefined) return hit;
  const account = await horizonGet<DestinationAccount>(`/accounts/${address}`);
  const issuer = usdcIssuer();
  const notYet = !account || (issuer !== null && usdcTrustProblem(account, issuer) === 'no_trustline');
  // Entered as if it had been read earlier, so that it runs out after NOT_YET_CACHE_MS.
  accountCache.set(address, account, Date.now() - (notYet ? ACCOUNT_CACHE_MS - NOT_YET_CACHE_MS : 0));
  return account;
}

/**
 * The best strict-send quote for converting amountAtomic of XLM into this
 * asset, or null when Horizon finds no path. Cached per asset and amount for
 * QUOTE_CACHE_MS unless fresh is asked for (the worker re-quotes at signing
 * time). Throws HorizonUnavailableError when Horizon cannot answer.
 */
export async function quoteStrictSend(amountAtomic: bigint, asset: Asset, fresh = false): Promise<UsdcQuote | null> {
  const key = `${asset.code}:${asset.issuer}:${amountAtomic}`;
  if (!fresh) {
    const cached = quoteCache.get(key);
    if (cached !== undefined) return cached;
  }
  const query = new URLSearchParams({
    source_asset_type: 'native',
    source_amount: fromAtomic(amountAtomic),
    destination_assets: `${asset.code}:${asset.issuer}`,
  });
  const page = await horizonGet<{ _embedded?: { records?: HorizonPathRecord[] } }>(`/paths/strict-send?${query}`);
  const best = (page?._embedded?.records ?? [])
    .filter((r) => r.destination_asset_code === asset.code && r.destination_asset_issuer === asset.issuer)
    .map((r) => ({ estimateAtomic: parseStroops(r.destination_amount), path: r.path.map(toAsset) }))
    .reduce<{ estimateAtomic: bigint; path: Asset[] } | null>(
      (top, r) => (!top || r.estimateAtomic > top.estimateAtomic ? r : top),
      null
    );
  const quote = best && best.estimateAtomic > 0n ? { ...best, quotedAt: new Date() } : null;
  quoteCache.set(key, quote);
  return quote;
}

export function quoteUsdc(amountAtomic: bigint, issuer: string, fresh = false): Promise<UsdcQuote | null> {
  return quoteStrictSend(amountAtomic, usdcAsset(issuer), fresh);
}

export type AssetOffer<C extends PayoutAssetCode = PayoutAssetCode> =
  | { asset: C; available: true; estimateAtomic: string; minReceiveAtomic: string; quotedAt: string }
  | { asset: C; available: false; reason: UsdcUnavailableReason };
export type UsdcOffer = AssetOffer<'USDC'>;

/**
 * Whether this asset can be offered to this account for this gift, with the
 * estimate and the promised minimum when it can. Never throws for Horizon
 * trouble: that only means the asset is not offered right now.
 */
export async function assetOffer<C extends PayoutAssetCode>(
  code: C,
  account: DestinationAccount | null,
  amountAtomic: bigint
): Promise<AssetOffer<C>> {
  const unavailable = (reason: UsdcUnavailableReason): AssetOffer<C> => ({ asset: code, available: false, reason });
  const asset = liveAsset(PAYOUT_ASSETS[code]);
  if (!asset) return unavailable('unavailable');
  const trust = trustProblem(account, asset);
  if (trust) return unavailable(trust);
  let quote: UsdcQuote | null;
  try {
    quote = await quoteStrictSend(amountAtomic, asset);
  } catch (error) {
    if (error instanceof HorizonUnavailableError) return unavailable('unavailable');
    throw error;
  }
  if (!quote) return unavailable('no_path');
  // A quote so small that its minimum rounds down to nothing promises nothing, and the worker would never
  // sign for it (planUsdcPayout pays XLM for a promise of zero): it is not an offer.
  const promised = minReceiveAtomic(quote.estimateAtomic);
  if (promised <= 0n) return unavailable('no_path');
  const room = trustProblem(account, asset, quote.estimateAtomic);
  if (room) return unavailable(room);
  return {
    asset: code,
    available: true,
    estimateAtomic: quote.estimateAtomic.toString(),
    minReceiveAtomic: promised.toString(),
    quotedAt: quote.quotedAt.toISOString(),
  };
}

export function usdcOffer(account: DestinationAccount | null, amountAtomic: bigint): Promise<UsdcOffer> {
  return assetOffer('USDC', account, amountAtomic);
}

/** True for the reasons a guest can fix with a trustline (answered 400), as opposed to no route or no answer (503). */
export function isTrustReason(reason: UsdcUnavailableReason): reason is TrustProblem {
  return reason === 'no_account' || reason === 'no_trustline' || reason === 'not_authorized' || reason === 'line_full';
}

// ---------------------------------------------------------------------------
// The worker's side: sign a path payment, re-quote, or pay in XLM instead
// ---------------------------------------------------------------------------

/** USDC attempts allowed before paying in XLM: the first and at most two rebuilds. */
export const USDC_MAX_TRIES = 3;

/**
 * Why a USDC request was paid in XLM. under_minimum: quotes or the ledger stayed
 * under the promised minimum; too_few_offers: not enough liquidity; no_path: no
 * route; unavailable: Horizon could not quote; disabled: the switch is off;
 * issuer_changed: the USDC configured now is not the one the minimum was quoted
 * for; and the trustline reasons (no_account, no_trustline, not_authorized, line_full).
 */
export type FallbackReason = TrustProblem | 'under_minimum' | 'too_few_offers' | 'no_path' | 'unavailable' | 'disabled' | 'issuer_changed';

export type UsdcPlan =
  | { kind: 'pay'; operation: xdr.Operation }
  | { kind: 'fallback'; payload: PayoutPayload }
  | { kind: 'wait'; payload: PayoutPayload; message: string };

/** True while a payout still asks for a registry asset such as USDC (it has not fallen back to XLM). */
export function wantsUsdc(payload: PayoutPayload): boolean {
  return payoutAssetSpec(payload.requestedAsset) !== null && !payload.fallbackReason;
}

/** One more attempt that could not meet the minimum; the last one allowed turns into an XLM fallback. */
function countUsdcTry(payload: PayoutPayload, reason: 'under_minimum' | 'too_few_offers' | 'unavailable'): UsdcPlan {
  const usdcTries = (payload.usdcTries ?? 0) + 1;
  if (usdcTries >= USDC_MAX_TRIES) return { kind: 'fallback', payload: { ...payload, usdcTries, fallbackReason: reason } };
  return { kind: 'wait', payload: { ...payload, usdcTries }, message: `usdc_${reason}` };
}

/**
 * How to pay a USDC payout now. It re-quotes at signing time and signs a
 * strict-send path payment for exactly the gift's XLM with destMin = the
 * minimum promised at claim time (never lower). A quote under that minimum, or
 * no answer from Horizon, counts a try; a missing trustline or no path at all
 * pays in XLM at once, as does the feature being switched off.
 */
export async function planUsdcPayout(payload: PayoutPayload, destination: DestinationAccount | null): Promise<UsdcPlan> {
  const fallback = (reason: FallbackReason): UsdcPlan => ({ kind: 'fallback', payload: { ...payload, fallbackReason: reason } });
  const spec = payoutAssetSpec(payload.requestedAsset);
  const asset = spec ? liveAsset(spec) : null;
  const promised = BigInt(payload.minReceiveAtomic ?? 0);
  if (!asset || promised <= 0n) return fallback('disabled');
  // The promise was made in one issuer's USDC. If the configured issuer is another one now (a changed setting and a
  // restart between claim and payout), that is a different asset, whatever it is called: it is never substituted.
  if (payload.requestedIssuer && payload.requestedIssuer !== asset.issuer) return fallback('issuer_changed');
  const trust = trustProblem(destination, asset, promised);
  if (trust) return fallback(trust);
  let quote: UsdcQuote | null;
  try {
    quote = await quoteStrictSend(parseStroops(payload.amount), asset, true);
  } catch (error) {
    if (error instanceof HorizonUnavailableError) return countUsdcTry(payload, 'unavailable');
    throw error;
  }
  if (!quote) return fallback('no_path');
  if (quote.estimateAtomic < promised) return countUsdcTry(payload, 'under_minimum');
  return {
    kind: 'pay',
    operation: Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(),
      sendAmount: payload.amount,
      destination: payload.recipient,
      destAsset: asset,
      destMin: fromAtomic(promised),
      path: quote.path,
    }),
  };
}

/** Path payment results that another quote might fix, and those that mean USDC cannot reach this wallet. */
const RETRYABLE_FAILURES: Record<string, 'under_minimum' | 'too_few_offers'> = {
  pathPaymentStrictSendUnderDestmin: 'under_minimum',
  pathPaymentStrictSendTooFewOffers: 'too_few_offers',
  pathPaymentStrictSendOfferCrossSelf: 'too_few_offers',
};
const PERMANENT_FAILURES: Record<string, FallbackReason> = {
  pathPaymentStrictSendNoTrust: 'no_trustline',
  pathPaymentStrictSendNoDestination: 'no_account',
  pathPaymentStrictSendLineFull: 'line_full',
  pathPaymentStrictSendNotAuthorized: 'not_authorized',
  pathPaymentStrictSendNoIssuer: 'no_path',
};

/**
 * The payload after a USDC path payment failed on the ledger with this
 * operation result: one more counted try (re-quote and rebuild), or an XLM
 * fallback. Null when the failure is not about USDC, so the usual failure rules
 * apply.
 */
export function usdcAfterFailure(payload: PayoutPayload, failureCode: string | null): PayoutPayload | null {
  if (!failureCode) return null;
  const permanent = PERMANENT_FAILURES[failureCode];
  if (permanent) return { ...payload, fallbackReason: permanent };
  const retryable = RETRYABLE_FAILURES[failureCode];
  if (!retryable) return null;
  const plan = countUsdcTry(payload, retryable);
  return plan.kind === 'pay' ? null : plan.payload;
}
