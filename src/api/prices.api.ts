/**
 * Reference prices in USD from GET /api/prices. Every price says where it came
 * from and when; a price without a known source is treated as unavailable, so
 * no unlabelled number ever reaches the screen.
 */
import { API_BASE_URL } from '@/config/stellar';
import { isDecimal } from '@/lib/decimal';

/** About once a minute: the server caches each price for 60 seconds and the oracle updates every 5 minutes. */
export const PRICE_REFRESH_MS = 60_000;

/** reflector: the Reflector oracle; pegged: USDC held at 1.00; none: no reference price exists (test tokens). */
export type PriceSource = 'reflector' | 'pegged' | 'simulated' | 'none' | 'unavailable';
const SOURCES: readonly string[] = ['reflector', 'pegged', 'simulated', 'none', 'unavailable'];

export type MarketPrice = {
  symbol: string;
  /** Exact decimal string, or null when there is no usable price. */
  priceUsd: string | null;
  /** 'unknown' when the API did not say (an older server): shown as unavailable. */
  source: PriceSource | 'unknown';
  /** When the source reported this price (not when it was fetched). */
  asOf: string | null;
  stale: boolean;
};

export type MarketPrices = {
  network: 'testnet' | 'simulated' | null;
  prices: MarketPrice[];
  note: string | null;
};

type RawPrice = { symbol?: unknown; priceUsd?: unknown; source?: unknown; asOf?: unknown; stale?: unknown };

/** Sources whose price may be shown as a number. */
export const isUsable = (price: MarketPrice | undefined): price is MarketPrice & { priceUsd: string } =>
  !!price && price.priceUsd !== null && (price.source === 'reflector' || price.source === 'pegged' || price.source === 'simulated');

function normalize(raw: RawPrice): MarketPrice | null {
  if (typeof raw.symbol !== 'string') return null;
  const source = typeof raw.source === 'string' && SOURCES.includes(raw.source) ? (raw.source as PriceSource) : 'unknown';
  // Prices are decimal strings; a number (an older server) is accepted only when it prints as one.
  const price = typeof raw.priceUsd === 'number' ? String(raw.priceUsd) : raw.priceUsd;
  return {
    symbol: raw.symbol.toUpperCase(),
    priceUsd: isDecimal(price) ? price.trim() : null,
    source,
    asOf: typeof raw.asOf === 'string' && !Number.isNaN(Date.parse(raw.asOf)) ? raw.asOf : null,
    stale: raw.stale === true,
  };
}

export async function fetchPrices(symbols: string[], signal?: AbortSignal): Promise<MarketPrices> {
  const query = encodeURIComponent(symbols.join(','));
  const res = await fetch(`${API_BASE_URL}/api/prices?symbols=${query}`, { headers: { Accept: 'application/json' }, signal });
  if (!res.ok) throw new Error(`Prices are unavailable right now (${res.status}).`);
  const body = (await res.json()) as { network?: unknown; prices?: unknown; note?: unknown };
  if (!Array.isArray(body.prices)) throw new Error('Prices are unavailable right now.');
  return {
    network: body.network === 'testnet' || body.network === 'simulated' ? body.network : null,
    prices: (body.prices as RawPrice[]).map(normalize).filter((p): p is MarketPrice => p !== null),
    note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null,
  };
}
