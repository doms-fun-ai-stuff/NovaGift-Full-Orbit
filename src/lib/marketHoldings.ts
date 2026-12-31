/**
 * The Market prices panel's rows: what the connected wallet holds, priced by
 * reference prices with exact decimal arithmetic. Assets are identified by
 * code AND issuer, so a look-alike "USDC" from another issuer is never priced
 * as Circle's.
 */
import { isUsable, type MarketPrice } from '@/api/prices.api';
import { addDecimals, compareDecimals, isDecimal, multiplyDecimals } from './decimal';

/** Circle's USDC on Stellar Testnet (the asset the swap and the USDC payouts use). */
export const CIRCLE_TESTNET_USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

/** A balance as GET /api/wallet/balances/:account returns it (Horizon: classic assets only). */
export type Balance = { code: string; issuer: string | null; balance: string };

export type MarketRow = {
  code: string;
  issuer: string | null;
  /** Set for a Soroban token (XTAR), which has no issuer: its contract id is its identity. */
  contractId?: string;
  balance: string;
  /** The symbol to price it by, or null when it has no reference price. */
  priceSymbol: string | null;
  price: MarketPrice | undefined;
  /** balance x price, exact; null without a usable price. */
  valueUsd: string | null;
};

/**
 * The reference price symbol for an asset: XLM, USDC, or nothing. USDC is Circle's
 * Testnet issuer, or the issuer the server names in GET /api/qr/settings (the local
 * simulator's own USDC); any other "USDC" is a look-alike and stays unpriced.
 */
export function priceSymbolOf(code: string, issuer: string | null, usdcIssuer: string | null = null): string | null {
  if (code === 'XLM' && issuer === null) return 'XLM';
  if (code === 'USDC' && issuer !== null && (issuer === CIRCLE_TESTNET_USDC_ISSUER || issuer === usdcIssuer)) return 'USDC';
  return null;
}

type Holding = Pick<MarketRow, 'code' | 'issuer' | 'balance' | 'priceSymbol' | 'contractId'>;

/**
 * XLM always (an empty or unfunded wallet holds 0), then every other asset with a
 * balance above zero, then the contract tokens read through the Soroban RPC
 * (which have no reference price).
 */
export function holdingsOf(
  xlm: string,
  balances: Balance[],
  contractTokens: { contractId: string; code: string; balance: string }[] = [],
  usdcIssuer: string | null = null,
): Holding[] {
  const others = balances
    .filter((b) => !(b.code === 'XLM' && b.issuer === null))
    .filter((b) => isDecimal(b.balance) && compareDecimals(b.balance, '0') > 0)
    .map((b) => ({ code: b.code, issuer: b.issuer, balance: b.balance.trim(), priceSymbol: priceSymbolOf(b.code, b.issuer, usdcIssuer) }));
  const tokens = contractTokens
    .filter((t) => isDecimal(t.balance) && compareDecimals(t.balance, '0') > 0)
    .map((t) => ({ code: t.code, issuer: null, contractId: t.contractId, balance: t.balance, priceSymbol: null }));
  return [{ code: 'XLM', issuer: null, balance: isDecimal(xlm) ? xlm.trim() : '0', priceSymbol: 'XLM' }, ...others, ...tokens];
}

/** The symbols to ask prices for: XLM always, plus whatever the holdings can be priced by. */
export function priceSymbolsFor(holdings: Pick<MarketRow, 'priceSymbol'>[]): string[] {
  return [...new Set(['XLM', ...holdings.flatMap((h) => (h.priceSymbol ? [h.priceSymbol] : []))])];
}

/** Rows with exact values, largest value first; holdings without a price follow, by code. */
export function marketRows(
  holdings: Holding[],
  priceOf: (symbol: string) => MarketPrice | undefined,
): MarketRow[] {
  const rows = holdings.map((h) => {
    const price = h.priceSymbol ? priceOf(h.priceSymbol) : undefined;
    return { ...h, price, valueUsd: isUsable(price) ? multiplyDecimals(h.balance, price.priceUsd) : null };
  });
  const priced = rows.filter((r) => r.valueUsd !== null).sort((a, b) => compareDecimals(b.valueUsd!, a.valueUsd!));
  const unpriced = rows.filter((r) => r.valueUsd === null).sort((a, b) => (a.code === 'XLM' ? -1 : b.code === 'XLM' ? 1 : a.code.localeCompare(b.code)));
  return [...priced, ...unpriced];
}

/** The exact total of the priced rows, or null when nothing could be priced. */
export function pricedTotal(rows: MarketRow[]): string | null {
  const values = rows.flatMap((r) => (r.valueUsd !== null ? [r.valueUsd] : []));
  return values.length ? addDecimals(values) : null;
}

function age(asOf: string | null, now: number): string {
  if (!asOf) return '';
  const seconds = Math.max(0, Math.floor((now - Date.parse(asOf)) / 1000));
  if (seconds < 60) return ', just now';
  if (seconds < 3600) return `, ${Math.floor(seconds / 60)} min ago`;
  return `, ${Math.floor(seconds / 3600)} h ago`;
}

const DEFAULT_NOTE = 'Reference prices in USD. Testnet balances have no real value.';
const SIMULATED_NOTE = 'Simulated prices on the local simulation. Its balances have no real value.';

/** What stands under a list of prices: the server's own sentence, or this app's. */
export const priceNote = ({ note, network }: { note: string | null; network: string | null }): string =>
  note ?? (network === 'simulated' ? SIMULATED_NOTE : DEFAULT_NOTE);

/** Where a price came from and how old it is, in a few words ("Reflector, 2 min ago"). */
export function sourceText(priceSymbol: string | null, price: MarketPrice | undefined, now: number): string {
  if (!priceSymbol || price?.source === 'none') return 'No reference price';
  if (!isUsable(price)) return 'Unavailable right now';
  const stale = price.stale ? ' (stale)' : '';
  if (price.source === 'simulated') return `Simulated${stale}`;
  if (price.source === 'pegged') return `Pegged to USD${stale}`;
  return `Reflector${age(price.asOf, now)}${stale}`;
}
