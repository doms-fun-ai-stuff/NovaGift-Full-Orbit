import { isIP } from 'node:net';
import { StrKey } from '@stellar/stellar-sdk';
import { z } from 'zod';
import { REFLECTOR_TESTNET_CEX_DEX } from '../lib/reflector-feeds.js';

const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

/** Circle's USDC on Stellar Testnet. Hundreds of other Testnet assets also use the code USDC, so the issuer is pinned. */
export const CIRCLE_TESTNET_USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

/**
 * Which proxies may tell the API the client's address through X-Forwarded-For.
 * false (the default) trusts no one: req.ip is the connecting socket. A number
 * trusts that many hops in front of the API; a list names trusted proxies by
 * address, subnet (CIDR) or Express's names loopback, linklocal and uniquelocal.
 */
export type TrustProxy = false | number | string[];

const PROXY_NAMES = new Set(['loopback', 'linklocal', 'uniquelocal']);
const MAX_PROXY_HOPS = 10;

function isProxyAddress(item: string): boolean {
  if (PROXY_NAMES.has(item)) return true;
  const [address, prefix, extra] = item.split('/');
  const family = isIP(address);
  if (!family || extra !== undefined) return false;
  if (prefix === undefined) return true;
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128);
}

/** Parses TRUST_PROXY. "true" is refused: it would let any client choose its own address. */
export function parseTrustProxy(raw: string | undefined): TrustProxy {
  const value = (raw ?? '').trim();
  if (value === '' || value === 'false' || value === '0') return false;
  if (value === 'true') {
    throw new Error('TRUST_PROXY=true would trust every client; name the proxy (loopback, uniquelocal, an address or subnet) or a hop count');
  }
  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    if (hops > MAX_PROXY_HOPS) throw new Error(`TRUST_PROXY hop count must be 1 to ${MAX_PROXY_HOPS}`);
    return hops;
  }
  const items = value.split(',').map((item) => item.trim()).filter(Boolean);
  const invalid = items.filter((item) => !isProxyAddress(item));
  if (invalid.length) throw new Error(`TRUST_PROXY has entries that are not an address, subnet or proxy name: ${invalid.join(', ')}`);
  return items;
}

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(4000),
  // The address the API and the payout worker's health server listen on. Unset or empty: every interface, which a
  // deployment in a container needs. The local rig sets 127.0.0.1. (The scheduler always listens on loopback.)
  LISTEN_HOST: z
    .string()
    .trim()
    .optional()
    .transform((value) => value || undefined)
    .refine((value) => !value || isIP(value) !== 0, 'LISTEN_HOST must be an IP address, such as 127.0.0.1'),
  APP_BASE_URL: z.string().url(),

  HORIZON_URL: z.string().url(),
  SOROBAN_RPC_URL: z.string().url(),
  NETWORK_PASSPHRASE: z.string().min(3),

  // Personal-gift escrow only. Studio events use no contract, and every reader
  // of these two fails closed (throws or returns an error) when they are empty.
  ESCROW_CONTRACT_ID: z.string().optional().default(''),
  FUNDING_SECRET_KEY: z.string().optional().default(''),

  // XLM-Only MVP Configuration
  NOVAGIFT_CONTRACT_ID: z.string().optional().default(''),
  // Reference prices from Reflector: on by default. The local simulator (loopback Horizon or RPC)
  // always answers with its own fixed prices instead, labelled "simulated".
  ENABLE_REFLECTOR: z.string().optional().default('true'),
  REFLECTOR_URL: z.string().optional().default(''), // Soroban RPC for oracle reads; unset uses SOROBAN_RPC_URL
  REFLECTOR_FALLBACK_URLS: z.string().optional().default(''), // Comma-separated fallback Soroban RPC URLs
  REFLECTOR_RPC_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(4000), // Per RPC attempt
  REFLECTOR_CONTRACT_ID: z.string().optional().default(''), // Unset: the Testnet CEX & DEX feed on Testnet
  // POST /hooks/reflector needs an HMAC signature made with this secret; unset turns the hook off (503).
  REFLECTOR_WEBHOOK_SECRET: z.string().optional().default(''),

  LINK_SIGNING_KEY: z.string().optional().default(''),
  ESCROW_WEBHOOK_SECRET: z.string().optional().default(''),
  FEE_SPONSOR: z.string().optional().default(''),
  FEE_SPONSOR_SECRET: z.string().optional().default(''),
  FEE_SPONSOR_PUBLIC: z.string().optional().default(''),

  DATABASE_URL: z.string(),
  DIRECT_URL: z.string().optional(),
  POOLING: z.string().optional().default('false'),

  RESEND_API_KEY: z.string().optional().default(''),
  // Read by the Resend SDK straight from process.env; validated here so a typo
  // fails at boot. The local rig points it at the mail sink.
  RESEND_BASE_URL: z.string().url().optional(),
  EMAIL_FROM: z.string().min(3).default('NovaGift <noreply@novagift.dev>'),

  // Read once by server.ts into Express's "trust proxy" setting; every rate limiter keys on req.ip.
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((raw, ctx) => {
      try {
        return parseTrustProxy(raw);
      } catch (error) {
        ctx.addIssue({ code: 'custom', message: (error as Error).message });
        return z.NEVER;
      }
    }),

  // Background processes (each serves GET /health on its port)
  OUTBOX_WORKER_PORT: z.coerce.number().int().min(1).max(65535).default(4002),
  SCHEDULER_PORT: z.coerce.number().int().min(1).max(65535).default(24003),
  REMINDER_INTERVAL_MS: z.coerce.number().int().min(1000).default(60000),

  // SEP-10 / Web Auth
  WEB_AUTH_HOME_DOMAIN: z.string(),
  WEB_AUTH_DOMAIN: z.string(),
  WEB_AUTH_SERVER_SECRET: z.string().optional().default(''), // Stellar secret seed

  // Sessions
  JWT_SECRET: z.string(),
  JWT_EXPIRES_IN: z.string().default('900s'),

  // Passkey support (optional, required when ENABLE_PASSKEYS=true)
  ENABLE_PASSKEYS: z
    .string()
    .transform((val) => val === 'true')
    .default(false),
  STELLAR_RPC_URL: z.string().url().optional(),
  PASSKEY_FACTORY_ID: z.string().optional(),
  MERCURY_URL: z.string().url().optional(),
  MERCURY_JWT: z.string().optional(),
  LAUNCHTUBE_URL: z.string().url().optional(),
  LAUNCHTUBE_JWT: z.string().optional(),

  // QR Events
  QR_BASE_URL: z.string().url().default('http://localhost:5173'),
  POSTER_SIGNING_KEY: z.string().min(1, 'POSTER_SIGNING_KEY is required. Set it in your environment.'),
  SPONSOR_SECRET: z.string().optional().default(''),
  DISTRIBUTION_SECRET: z.string().optional().default(''),

  // Future Multi-Asset Support (not yet enabled for MVP)
  // Swap feature and multi-asset contracts are planned for future releases
  ENABLE_AMM: z
    .string()
    .transform((val) => val === 'true')
    .default(false), // Disabled for XLM-only MVP
  SOROSWAP_ROUTER_ID: z.string().optional().default(''),
  WXLM_CONTRACT_ID: z.string().optional().default(''), // Used as XLM contract for escrow
  USDC_CONTRACT_ID: z.string().optional().default(''),
  // Guests with a USDC trustline may receive USDC, converted from the gift's XLM by a path payment.
  // Unset: Circle's issuer on Testnet, none elsewhere (the local simulator publishes its own at /__sim/assets).
  USDC_ISSUER: z
    .string()
    .trim()
    .optional()
    .refine((value) => !value || StrKey.isValidEd25519PublicKey(value), 'USDC_ISSUER must be a Stellar account address (G...)'),
  // The least USDC a guest is promised: the quote minus this many basis points (100 = 1%).
  PAYOUT_SLIPPAGE_BPS: z.coerce.number().int().min(10).max(1000).default(100),
  // USDC payouts on or off; off unless exactly "true". Validated here at boot; lib/payout-assets.ts reads it per call.
  USDC_PAYOUTS: z.enum(['true', 'false']).optional().default('false'),
  // Gifts bound to one recipient wallet (feature 04): whether a NEW one may be made; off unless exactly "true".
  // It gates creation only. Existing bound gifts stay protected, collectible and refundable whatever it says, so
  // only boundGiftsEnabled() in lib/bound-gift.ts reads it (per call), for the recipients and the send routes.
  BOUND_GIFTS: z.enum(['true', 'false']).optional().default('false'),
  VERIFIED_NAMES: z.enum(['true', 'false']).optional().default('false'),
  // Funding a Studio event from USDC (the local simulation, unless the experimental switch below is on too): its own switch and policy, independent of USDC payouts.
  // On or off, exactly "true" or "false"; how long a quote stands (10 to 300 seconds: a shorter one leaves
  // no time to prepare and sign the conversion); how far above the quoted price the conversion may go (0 to 10000
  // basis points).
  STUDIO_USDC_FUNDING: z.enum(['true', 'false']).default('false'),
  // EXPERIMENTAL: the same funding on the public Stellar Testnet instead of the local simulation. A second switch,
  // off unless exactly "true", and it does nothing unless STUDIO_USDC_FUNDING is on too. The server then accepts
  // exactly one market: Horizon Testnet's own address and Circle's Testnet USDC (lib/studio-conversion.ts,
  // studioMarket). Never Mainnet: the server refuses any other network passphrase at start (lib/stellar-net.ts).
  STUDIO_USDC_FUNDING_TESTNET: z.enum(['true', 'false']).default('false'),
  STUDIO_USDC_QUOTE_SECONDS: z.string().regex(/^[1-9]\d*$/).default('30').transform(Number).pipe(z.number().int().min(10).max(300)),
  STUDIO_USDC_TOLERANCE_BPS: z.string().regex(/^(0|[1-9]\d*)$/).default('50').transform(Number).pipe(z.number().int().max(10000)),
  EURC_ISSUER: z.string().optional().default(''), // Future: EURC issuer
  AQUA_ISSUER: z.string().optional().default(''), // Future: AQUA issuer
});

// Parse base environment; the USDC issuer and the Reflector feed default per network.
const parsed = Env.parse(process.env);
const onTestnet = parsed.NETWORK_PASSPHRASE === TESTNET_PASSPHRASE;
const baseEnv = {
  ...parsed,
  USDC_ISSUER: parsed.USDC_ISSUER || (onTestnet ? CIRCLE_TESTNET_USDC_ISSUER : ''),
  REFLECTOR_URL: parsed.REFLECTOR_URL || parsed.SOROBAN_RPC_URL,
  REFLECTOR_CONTRACT_ID: parsed.REFLECTOR_CONTRACT_ID || (onTestnet ? REFLECTOR_TESTNET_CEX_DEX : ''),
};

// Additional validation when passkeys are enabled
if (baseEnv.ENABLE_PASSKEYS) {
  const requiredPasskeyVars = [
    'STELLAR_RPC_URL',
    'NETWORK_PASSPHRASE',
    'PASSKEY_FACTORY_ID',
    'MERCURY_URL',
    'MERCURY_JWT',
    'LAUNCHTUBE_URL',
    'LAUNCHTUBE_JWT',
  ];

  const missing = requiredPasskeyVars.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`ENABLE_PASSKEYS=true but missing required vars: ${missing.join(', ')}`);
  }
}

export const env = baseEnv;
export const isProd = env.NODE_ENV === 'production';
