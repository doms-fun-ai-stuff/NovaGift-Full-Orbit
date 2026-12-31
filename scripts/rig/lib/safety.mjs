// Safety rules the launcher and the doctor both enforce: Testnet only (in sim
// mode, this machine only), local services only, never production. Each rule
// returns the problems it found so callers decide whether a problem is fatal.
import { TESTNET_PASSPHRASE } from './config.mjs';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const TESTNET_HOSTS = {
  horizon: 'horizon-testnet.stellar.org',
  friendbot: 'friendbot.stellar.org',
  soroban: 'soroban-testnet.stellar.org',
};

export const isLoopbackHost = (hostname) => LOOPBACK_HOSTS.has(hostname);

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function endpointProblem(name, url, testnetHost) {
  if (!url) return null;
  const host = hostOf(url);
  if (!host) return `${name} is not a valid URL`;
  return host === testnetHost || isLoopbackHost(host) ? null : `${name} points at ${host}, not Testnet or loopback`;
}

// Every spelling a URL reader follows: https:/host and https:host reach the same place as https://host.
const ADDRESS = /\b(?:(?:https?|wss?):|[a-z][a-z0-9+.-]*:\/\/)[^\s,]+/gi;
// databaseProblems judges these.
const DATABASE_NAMES = new Set(['DATABASE_URL', 'DIRECT_URL']);
const STELLAR_ENDPOINTS = new Set(['HORIZON_URL', 'VITE_HORIZON_URL', 'VITE_FRIENDBOT_URL', 'SOROBAN_RPC_URL', 'VITE_SOROBAN_RPC_URL']);

/**
 * A web address with a user part: anything before an "@" where the host is expected. ADDRESS stops at a comma and at
 * white space, but a URL reader takes all of it as the user name, so https://127.0.0.1,x@example.org/ looks like this
 * machine here and leads to example.org there. The rig writes no such address (envfile.test.mjs), so none is accepted,
 * wherever it leads.
 */
export const USER_PART = /\b(?:https?|wss?):[\\/]*[^\\/?#]*@/i;

/** Whether this setting holds one. The two database addresses are read whole by databaseProblems, and theirs belongs there. */
export const hasUserPart = (name, value) => !DATABASE_NAMES.has(name) && USER_PART.test(String(value));

/**
 * The keepsake's base address, exactly as envfile.mjs (passNftSettings) generates PASS_NFT_BASE_URI for a simulated
 * copy with the keepsake on. No name under .invalid ever resolves, so nothing can be contacted there. The two texts
 * must stay the same; safety.test.mjs holds them together.
 */
export const KEEPSAKE_BASE_URI = 'https://novapass.invalid/after-hours/';

/**
 * A check that was narrowed, for one value of one setting: without this, the settings that a start with the keepsake
 * writes stop the next start and fail the doctor. The settings must say that the keepsake is on (PASS_NFT=1, as that
 * start wrote it), and PASS_NFT_BASE_URI must be the generated address, whole and character for character. The setting
 * is then skipped before any address is looked for in it, so nothing can ride on it: no second address after a comma,
 * no user name, no port. Every other value, and this one without the keepsake, is judged like every other setting.
 */
const isKeepsakeBase = (env, name, value) => env.PASS_NFT === '1' && name === 'PASS_NFT_BASE_URI' && value === KEEPSAKE_BASE_URI;

/**
 * Sim mode stays on this machine: every web address in the settings must be loopback, Testnet included. The exceptions
 * are RIG_PUBLIC_ORIGIN, the app's own address when the owner lets a phone in, never a Stellar endpoint; and the one
 * value isKeepsakeBase knows. A user part in a web address is a problem of its own, in every setting, a Stellar endpoint
 * included. Its text names the setting only: what stands before the "@" can be a password.
 */
function simProblems(env) {
  const own = hostOf(env.RIG_PUBLIC_ORIGIN);
  return Object.entries(env).filter(([name, value]) => !DATABASE_NAMES.has(name) && !isKeepsakeBase(env, name, value)).flatMap(([name, value]) => [
    ...(String(value).match(ADDRESS) ?? [])
      .map(hostOf)
      .filter((host) => !host || (!isLoopbackHost(host) && (host !== own || STELLAR_ENDPOINTS.has(name))))
      .map((host) => ({ name, text: !host ? `${name} is not a valid URL` : `${name} points at ${host}, but sim mode uses this machine only (set it to a 127.0.0.1 address; the next start writes the right one)` })),
    ...(hasUserPart(name, value) ? [{ name, text: `${name} has a user part before an "@" in a web address, which a copy in sim mode does not accept` }] : []),
  ]);
}

/** Network rules: the Testnet passphrase only, and endpoints on Testnet or loopback; in sim mode, on loopback only. */
export function networkProblems(env) {
  const problems = [];
  for (const name of ['NETWORK_PASSPHRASE', 'VITE_NETWORK_PASSPHRASE']) {
    if (env[name] !== undefined && env[name] !== TESTNET_PASSPHRASE) problems.push(`${name} is not the Testnet passphrase`);
  }
  if (!env.NETWORK_PASSPHRASE) problems.push('NETWORK_PASSPHRASE is not set');
  for (const [name, host] of [
    ['HORIZON_URL', TESTNET_HOSTS.horizon],
    ['VITE_HORIZON_URL', TESTNET_HOSTS.horizon],
    ['VITE_FRIENDBOT_URL', TESTNET_HOSTS.friendbot],
    ['SOROBAN_RPC_URL', TESTNET_HOSTS.soroban],
    ['VITE_SOROBAN_RPC_URL', TESTNET_HOSTS.soroban],
  ]) {
    const problem = endpointProblem(name, env[name], host);
    if (problem) problems.push(problem);
  }
  // A host the rules above already refused is not reported twice.
  if (env.RIG_MODE === 'sim') problems.push(...simProblems(env).filter(({ name }) => !problems.some((p) => p.startsWith(`${name} `))).map(({ text }) => text));
  if (env.VITE_NETWORK && env.VITE_NETWORK !== 'testnet') problems.push('VITE_NETWORK is not testnet');
  // Outside sim mode the keepsake's server speaks to Testnet through a relay on this computer and never by itself
  // (keepsake-testnet.mjs). The pilot's own sandbox passes too: its listener is also http://127.0.0.1:<port>.
  if (env.RIG_MODE !== 'sim' && env.PASS_NFT_RPC_URL && !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(env.PASS_NFT_RPC_URL)) problems.push('PASS_NFT_RPC_URL is not the keepsake relay on this computer');
  return problems;
}

export function productionProblems(env) {
  return env.NODE_ENV === 'production' ? ['NODE_ENV is production'] : [];
}

/** The rig database must be a loopback PostgreSQL server. */
export function databaseProblems(env) {
  const problems = [];
  for (const name of ['DATABASE_URL', 'DIRECT_URL']) {
    if (!env[name]) continue;
    let url;
    try {
      url = new URL(env[name]);
    } catch {
      problems.push(`${name} is not a valid URL`);
      continue;
    }
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) problems.push(`${name} is not PostgreSQL`);
    if (!isLoopbackHost(url.hostname)) problems.push(`${name} is not on loopback`);
  }
  return problems;
}

export function allSafetyProblems(env) {
  return [...networkProblems(env), ...productionProblems(env), ...databaseProblems(env)];
}
