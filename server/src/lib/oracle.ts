/**
 * Reflector price oracle (the SEP-40 "pulse" interface), read through a Soroban
 * RPC simulation: no account, no signature, no fee and no Horizon request.
 *
 * The External CEXs & DEXs feed quotes crypto assets against USD. It names an
 * asset as Asset::Other(Symbol), keeps 14 decimals and records a new price
 * every 300 seconds. lastprice(asset) returns Option<PriceData { price: i128,
 * timestamp: u64 }>: None when the feed does not list the asset. Prices stay
 * exact: the scaled value is a decimal string, never a floating-point number.
 */
import { Account, BASE_FEE, Contract, TransactionBuilder, rpc, scValToNative, xdr } from '@stellar/stellar-sdk';
import { env } from '../config/env.js';
import { REFLECTOR_MAINNET_CEX_DEX, REFLECTOR_TESTNET_CEX_DEX } from './reflector-feeds.js';
import { isLoopbackUrl } from './stellar-net.js';

// A simulation needs a source account but never loads or signs for it.
const SIMULATION_SOURCE = new Account('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '0');

// Reflector documents that a live feed's decimals never change, so known feeds skip the extra read.
const KNOWN_DECIMALS = new Map<string, number>([
  [REFLECTOR_TESTNET_CEX_DEX, 14],
  [REFLECTOR_MAINNET_CEX_DEX, 14],
]);
const readDecimals = new Map<string, number>();

export interface ReflectorPrice {
  /** USD per unit, as an exact decimal string. */
  priceUsd: string;
  /** When the oracle recorded the price (ISO time). */
  asOf: string;
}

export type ReflectorAnswer =
  | { status: 'price'; price: ReflectorPrice }
  | { status: 'not_listed' }
  | { status: 'unavailable'; reason: 'disabled' | 'timeout' | 'rpc_error' | 'malformed' };

const isContractId = (id: string | undefined): id is string => !!id && /^C[A-Z2-7]{55}$/.test(id);

/** The RPC URLs to try in order: REFLECTOR_URL (SOROBAN_RPC_URL when unset), then the fallbacks. */
export function buildRpcList(): string[] {
  const fallbacks = (env.REFLECTOR_FALLBACK_URLS ?? '').split(',').map((url) => url.trim());
  return [...new Set([env.REFLECTOR_URL, ...fallbacks].filter((url): url is string => Boolean(url)))];
}

/** Configured and switched on: ENABLE_REFLECTOR, a contract id and at least one RPC URL. */
export function isOracleEnabled(): boolean {
  return env.ENABLE_REFLECTOR === 'true' && isContractId(env.REFLECTOR_CONTRACT_ID) && buildRpcList().length > 0;
}

/** A local test network: Horizon or the oracle RPC on a loopback address. Its prices are the simulator's, never the oracle's. */
export function isSimulatedNetwork(): boolean {
  return isLoopbackUrl(env.HORIZON_URL ?? '') || isLoopbackUrl(buildRpcList()[0] ?? env.SOROBAN_RPC_URL ?? '');
}

/** Where prices come from right now, for health reports. */
export function priceMode(): 'simulated' | 'reflector' | 'unavailable' {
  if (isSimulatedNetwork()) return 'simulated';
  return isOracleEnabled() ? 'reflector' : 'unavailable';
}

/** price / 10^decimals as an exact decimal string, without trailing zeros: 11858125504796n, 14 -> "0.11858125504796". */
export function scaledDecimal(raw: bigint, decimals: number): string {
  const sign = raw < 0n ? '-' : '';
  const digits = (raw < 0n ? -raw : raw).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return sign + whole + (fraction ? '.' + fraction : '');
}

/** How this feed names an asset: Asset::Other(Symbol). */
const otherAsset = (symbol: string) => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Other'), xdr.ScVal.scvSymbol(symbol)]);

class OracleTimeout extends Error {}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new OracleTimeout(`no answer within ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** One read-only contract call; resolves the return value or throws. */
async function simulate(url: string, contractId: string, method: string, args: xdr.ScVal[] = []): Promise<xdr.ScVal> {
  // Plain http only for a loopback RPC (a local test node); a public endpoint must be https.
  const server = new rpc.Server(url, { allowHttp: isLoopbackUrl(url), timeout: env.REFLECTOR_RPC_TIMEOUT_MS });
  const tx = new TransactionBuilder(SIMULATION_SOURCE, { fee: BASE_FEE, networkPassphrase: env.NETWORK_PASSPHRASE })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await withTimeout(server.simulateTransaction(tx), env.REFLECTOR_RPC_TIMEOUT_MS);
  if (rpc.Api.isSimulationError(sim)) throw new Error('simulation failed: ' + sim.error.split('\n')[0]);
  if (!sim.result) throw new Error('simulation returned no result');
  return sim.result.retval;
}

class MalformedAnswer extends Error {}

async function feedDecimals(url: string, contractId: string): Promise<number> {
  const known = KNOWN_DECIMALS.get(contractId) ?? readDecimals.get(contractId);
  if (known !== undefined) return known;
  const value = scValToNative(await simulate(url, contractId, 'decimals'));
  if (!Number.isInteger(value) || value < 0 || value > 38) throw new MalformedAnswer('decimals');
  readDecimals.set(contractId, value);
  return value;
}

/** Option<PriceData>: None means the feed does not list the asset. */
function readPrice(retval: xdr.ScVal, decimals: number): ReflectorAnswer {
  if (retval.switch().name === 'scvVoid') return { status: 'not_listed' };
  let data: { price?: unknown; timestamp?: unknown } | null;
  try {
    data = scValToNative(retval);
  } catch {
    throw new MalformedAnswer('lastprice');
  }
  const { price, timestamp } = data ?? {};
  if (typeof price !== 'bigint' || typeof timestamp !== 'bigint' || price <= 0n) throw new MalformedAnswer('lastprice');
  const asOf = new Date(Number(timestamp) * 1000);
  if (Number.isNaN(asOf.getTime())) throw new MalformedAnswer('lastprice');
  return { status: 'price', price: { priceUsd: scaledDecimal(price, decimals), asOf: asOf.toISOString() } };
}

// One log line per URL per minute: a down RPC must not flood the logs.
const lastLogged = new Map<string, number>();
function logFailure(url: string, error: unknown): void {
  if (Date.now() - (lastLogged.get(url) ?? 0) < 60_000) return;
  lastLogged.set(url, Date.now());
  console.error(`[oracle] ${url} failed: ${error instanceof Error ? error.message : String(error)}`);
}

/**
 * The feed's last USD price for a symbol. Tries each RPC URL in turn; one
 * simulation per URL (plus one decimals read, once, for an unknown feed).
 */
export async function fetchReflectorPrice(symbol: string): Promise<ReflectorAnswer> {
  if (!isOracleEnabled()) return { status: 'unavailable', reason: 'disabled' };
  const contractId = env.REFLECTOR_CONTRACT_ID;
  let reason: 'timeout' | 'rpc_error' = 'rpc_error';
  for (const url of buildRpcList()) {
    try {
      const decimals = await feedDecimals(url, contractId);
      return readPrice(await simulate(url, contractId, 'lastprice', [otherAsset(symbol)]), decimals);
    } catch (error) {
      // The same contract answers the same way on every RPC: a malformed answer ends the search.
      if (error instanceof MalformedAnswer) return { status: 'unavailable', reason: 'malformed' };
      reason = error instanceof OracleTimeout ? 'timeout' : 'rpc_error';
      logFailure(url, error);
    }
  }
  return { status: 'unavailable', reason };
}
