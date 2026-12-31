/**
 * GET /api/prices and GET /api/prices/single/:symbol: USD reference prices for
 * what a wallet holds.
 *
 * Every price says where it came from and when; nothing is invented:
 * - the local simulator (loopback Horizon or RPC) answers fixed prices, labelled "simulated";
 * - XLM, and USDC when the oracle lists it, come from the Reflector oracle ("reflector");
 * - USDC the oracle does not list is pegged at 1 ("pegged");
 * - tokens with no reference price (test tokens, unknown symbols) get "none";
 * - when the oracle cannot be read the price is null ("unavailable"), never a stand-in.
 * Oracle answers are cached for 60 seconds per asset and served for up to 10
 * minutes more, marked stale, while a single background refresh runs.
 */
import { Router, type Request, type Response } from 'express';
import { fetchReflectorPrice, isOracleEnabled, isSimulatedNetwork } from '../lib/oracle.js';

const router = Router();
/** One price by its own path: no page calls it and server.ts does not mount it. */
export const olderPriceRoutes = Router();

type PriceSource = 'reflector' | 'pegged' | 'simulated' | 'none' | 'unavailable';

export interface PriceView {
  symbol: string;
  /** USD per unit as an exact decimal string; null when there is no price. */
  priceUsd: string | null;
  source: PriceSource;
  /** When the source recorded the price; null when it did not say. */
  asOf: string | null;
  stale: boolean;
  /** Kept for older clients: asOf, or the time of this answer. */
  updatedAt: string;
}

/**
 * The simulator's fixed prices: not market data, and always labelled "simulated". XLM costs what the simulator's own
 * market sells it for (DEFAULT_USDC_PER_XLM in scripts/rig/sim-horizon.mjs), so the header and a quote agree.
 */
export const SIMULATED_PRICES_USD: Readonly<Record<string, string>> = { XLM: '0.25', USDC: '1' };
// Assets the app holds that the oracle may quote; anything else has no reference price.
const ORACLE_SYMBOLS = new Set(['XLM', 'USDC']);
const PEGGED_USD: Readonly<Record<string, string>> = { USDC: '1' };
const FRESH_MS = 60_000;
const STALE_MS = 10 * 60_000;
const MAX_SYMBOLS = 20;
const SYMBOL_PATTERN = /^[A-Z0-9]{1,12}$/;

interface CacheEntry {
  view: PriceView;
  fetchedAt: number;
}
const cache = new Map<string, CacheEntry>();
const refreshing = new Map<string, Promise<PriceView | null>>();

/** Forgets every cached price (tests). */
export function clearPriceCache(): void {
  cache.clear();
  refreshing.clear();
}

/** A price whose source recorded it more than the stale window ago is marked stale, wherever it came from. */
function view(symbol: string, source: PriceSource, priceUsd: string | null = null, asOf: string | null = null): PriceView {
  const stale = asOf !== null && Date.now() - Date.parse(asOf) > STALE_MS;
  return { symbol, priceUsd, source, asOf, stale, updatedAt: asOf ?? new Date().toISOString() };
}

/** Asks the oracle once (shared by concurrent callers) and caches what it says; null when it could not be read. */
function refresh(symbol: string): Promise<PriceView | null> {
  const inFlight = refreshing.get(symbol);
  if (inFlight) return inFlight;
  const task = fetchReflectorPrice(symbol)
    .then((answer) => {
      if (answer.status === 'unavailable') return null;
      const fresh =
        answer.status === 'price'
          ? view(symbol, 'reflector', answer.price.priceUsd, answer.price.asOf)
          : PEGGED_USD[symbol]
            ? view(symbol, 'pegged', PEGGED_USD[symbol])
            : view(symbol, 'none');
      cache.set(symbol, { view: fresh, fetchedAt: Date.now() });
      return fresh;
    })
    .catch((error: unknown) => {
      console.error('[prices] oracle read failed:', error instanceof Error ? error.message : String(error));
      return null;
    })
    .finally(() => refreshing.delete(symbol));
  refreshing.set(symbol, task);
  return task;
}

/** Fresh from the cache, stale while a refresh runs (up to 10 minutes), else a new read. */
async function oraclePrice(symbol: string): Promise<PriceView> {
  const entry = cache.get(symbol);
  const age = entry ? Date.now() - entry.fetchedAt : Infinity;
  if (entry && age < FRESH_MS) return entry.view;
  if (entry && age < STALE_MS) {
    void refresh(symbol);
    return { ...entry.view, stale: true };
  }
  return (await refresh(symbol)) ?? view(symbol, 'unavailable');
}

async function priceFor(symbol: string): Promise<PriceView> {
  if (isSimulatedNetwork()) {
    return SIMULATED_PRICES_USD[symbol] ? view(symbol, 'simulated', SIMULATED_PRICES_USD[symbol]) : view(symbol, 'none');
  }
  return ORACLE_SYMBOLS.has(symbol) ? oraclePrice(symbol) : view(symbol, 'none');
}

/** "xlm, usdc" -> ["XLM", "USDC"]; XLM when none are given. Entries that cannot be asset codes are dropped. */
function parseSymbols(raw: unknown): string[] {
  const symbols = String(raw ?? '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => SYMBOL_PATTERN.test(s));
  return symbols.length ? [...new Set(symbols)].slice(0, MAX_SYMBOLS) : ['XLM'];
}

/** The fields every answer shares: the network, a note a UI can show as is, and the older summary fields. */
function envelope(prices: PriceView[]) {
  const simulated = isSimulatedNetwork();
  const ok = prices.every((p) => p.source !== 'unavailable');
  return {
    network: simulated ? ('simulated' as const) : ('testnet' as const),
    note: simulated
      ? 'Simulated prices for the local test ledger; they are not market data.'
      : 'Reference prices from the Reflector oracle; Testnet balances have no real value.',
    // Older clients read one source and an ok flag: the first price's source stands for the answer.
    source: prices[0]?.source ?? 'none',
    ok,
    ...(ok ? {} : { reason: isOracleEnabled() ? 'oracle_unavailable' : 'oracle_disabled' }),
  };
}

router.get('/', async (req: Request, res: Response) => {
  const prices = await Promise.all(parseSymbols(req.query.symbols).map(priceFor));
  res.json({ ...envelope(prices), prices });
});

olderPriceRoutes.get('/single/:symbol', async (req: Request, res: Response) => {
  const symbol = req.params.symbol.trim().toUpperCase();
  const price = SYMBOL_PATTERN.test(symbol) ? await priceFor(symbol) : view(symbol.slice(0, 12), 'none');
  res.json({ ...envelope([price]), ...price });
});

export default router;
