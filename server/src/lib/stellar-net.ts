import { Config } from '@stellar/stellar-sdk';

/**
 * Stellar network safety. Import this module before anything that constructs a
 * Horizon or RPC server: the API, the payout worker and the scheduler all do.
 *
 * Two rules are enforced at startup:
 *
 * 1. Testnet only. This build signs payouts with a server-held key, and it has
 *    only ever been run with test funds. A passphrase naming any other network
 *    stops the process before it can sign anything.
 * 2. No clear-text endpoints. The Stellar SDK refuses plain-http servers unless
 *    told otherwise. The local test rig runs a simulated Horizon on loopback
 *    over http, so http is allowed for loopback hosts only.
 */

// Written out rather than read from the SDK so the rule holds even where a
// test replaces the SDK module.
export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

export function assertTestnetOnly(passphrase: string | undefined = process.env.NETWORK_PASSPHRASE): void {
  if (passphrase && passphrase !== TESTNET_PASSPHRASE) {
    throw new Error('NETWORK_PASSPHRASE names a network other than Stellar Testnet: refusing to start');
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export function isLoopbackUrl(url: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

export function configureStellarNetwork(
  urls: Array<string | undefined> = [process.env.HORIZON_URL, process.env.SOROBAN_RPC_URL]
): void {
  let allowHttp = false;
  for (const url of urls) {
    if (!url || !url.startsWith('http://')) continue;
    if (!isLoopbackUrl(url)) {
      throw new Error('Refusing a plain-http Stellar endpoint that is not loopback');
    }
    allowHttp = true;
  }
  Config.setAllowHttp(allowHttp);
}

assertTestnetOnly();
configureStellarNetwork();
