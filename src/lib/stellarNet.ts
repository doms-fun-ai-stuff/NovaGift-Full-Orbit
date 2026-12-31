/**
 * Which Stellar endpoints the browser talks to. The local rig points these at a
 * simulated Horizon on a loopback port, so plain http is allowed there and
 * nowhere else: a typo must never send signed transactions over the open
 * internet unencrypted.
 */
const DEFAULT_HORIZON_URL = 'https://horizon-testnet.stellar.org';
const DEFAULT_FRIENDBOT_URL = 'https://friendbot.stellar.org';

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

interface StellarEnv {
  VITE_HORIZON_URL?: string;
  VITE_FRIENDBOT_URL?: string;
}

export type CheckedEndpoint = { url: string; allowHttp: boolean };

/** Accepts https anywhere and http only on loopback hosts; throws otherwise. */
export function checkStellarUrl(raw: string): CheckedEndpoint {
  const parsed = new URL(raw);
  if (parsed.protocol === 'https:') return { url: raw, allowHttp: false };
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) return { url: raw, allowHttp: true };
  throw new Error(`Refusing Stellar endpoint ${raw}: plain http is only allowed for loopback hosts.`);
}

/** VITE_HORIZON_URL wins; otherwise the URL the API reported, otherwise public Testnet. */
export function horizonEndpoint(serverUrl?: string, env: StellarEnv = import.meta.env): CheckedEndpoint {
  return checkStellarUrl(env.VITE_HORIZON_URL || serverUrl || DEFAULT_HORIZON_URL);
}

/** A URL on this machine: http or https on localhost, 127.0.0.1 or [::1], with no user name or password in it. */
export function isLoopbackUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw) return false;
  try {
    const parsed = new URL(raw);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && LOOPBACK_HOSTS.has(parsed.hostname) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

const endpointKey = (raw: string): string => {
  const parsed = new URL(raw);
  return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
};

/** Two addresses of one endpoint: same scheme, host, port and path (a trailing slash aside). Nothing else is equal. */
export function sameEndpoint(a: string, b: string): boolean {
  try {
    return endpointKey(a) === endpointKey(b);
  } catch {
    return false;
  }
}

/** Why a conversion may not be submitted to an address; each is said before any wallet is asked. */
export type LocalSubmissionProblem = 'not_loopback' | 'browser_elsewhere' | 'unknown';

/**
 * Option C, prototype isolation: the one address a conversion or the deposit
 * after it may be submitted to. `serverUrl` is the simulator address the server verified, as its funding answer
 * names it; an answer that names none (null, or the empty address the server sends when it verified no
 * simulator) allows nothing: this browser's own address never stands in for it. The address must be a loopback
 * address, and it must be the address this browser would submit to: when VITE_HORIZON_URL is set it wins
 * everywhere else in the app (horizonEndpoint), so here the two must be equal.
 * Unlike horizonEndpoint this never accepts another host, https or not, and never falls back to public Testnet.
 */
export function localSubmissionEndpoint(serverUrl: string | null | undefined, env: StellarEnv = import.meta.env): { ok: true; url: string } | { ok: false; problem: LocalSubmissionProblem } {
  const own = env.VITE_HORIZON_URL || null;
  const named = serverUrl || null;
  if (!named) return { ok: false, problem: 'unknown' };
  if (!isLoopbackUrl(named)) return { ok: false, problem: 'not_loopback' };
  if (own && !sameEndpoint(own, named)) return { ok: false, problem: 'browser_elsewhere' };
  return { ok: true, url: named };
}

/** Why a conversion may not be submitted to Stellar Testnet; each is said before any wallet is asked. */
export type TestnetSubmissionProblem = 'not_testnet' | 'browser_elsewhere' | 'unknown';

/**
 * Exactly Horizon Testnet's own address and nothing that merely looks like it: https, that host, the default port,
 * no path, no user name or password, no query and no fragment.
 */
export function isTestnetHorizon(raw: unknown): raw is string {
  if (typeof raw !== 'string' || !raw) return false;
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'horizon-testnet.stellar.org' &&
      parsed.port === '' &&
      (parsed.pathname === '/' || parsed.pathname === '') &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash
    );
  } catch {
    return false;
  }
}

/**
 * Funding from USDC on Stellar Testnet (a test build's switch, config/studioUsdcTestnet.ts): the one address a
 * conversion may be submitted to there. `serverUrl` is the address the server's funding answer names for its
 * market; it must be exactly Horizon Testnet's (isTestnetHorizon), and so must the address this browser would
 * submit to when VITE_HORIZON_URL is set. An answer that names none allows nothing. What is returned is the
 * address as this build writes it, never the text an answer carried.
 */
export function testnetSubmissionEndpoint(serverUrl: string | null | undefined, env: StellarEnv = import.meta.env): { ok: true; url: string } | { ok: false; problem: TestnetSubmissionProblem } {
  const own = env.VITE_HORIZON_URL || null;
  const named = serverUrl || null;
  if (!named) return { ok: false, problem: 'unknown' };
  if (!isTestnetHorizon(named)) return { ok: false, problem: 'not_testnet' };
  if (own && !isTestnetHorizon(own)) return { ok: false, problem: 'browser_elsewhere' };
  return { ok: true, url: DEFAULT_HORIZON_URL };
}

export function friendbotUrl(env: StellarEnv = import.meta.env): string {
  return checkStellarUrl(env.VITE_FRIENDBOT_URL || DEFAULT_FRIENDBOT_URL).url;
}
