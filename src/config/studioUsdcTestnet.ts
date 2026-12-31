/**
 * Funding from USDC on Stellar Testnet: a TEST BUILD's switch, off by default.
 *
 * Without it, paying an event from USDC can be approved only on the local simulation (services/usdcConversion.ts).
 * With it, the same two approvals may also be made on Stellar Testnet, and only when ALL of these hold:
 *   - this is the development server (import.meta.env.DEV; a production build never has it);
 *   - VITE_STUDIO_USDC_TESTNET_ROUTE is exactly 'true';
 *   - the app is set to the Testnet passphrase;
 *   - the one USDC this build pins (config/studioUsdc.ts) is Circle's Testnet issuer.
 * The wallet stays the rig's dev wallet, which exists on the development server only: no person's wallet can sign
 * this route, switch or no switch. The address stays one address: Horizon Testnet's own (lib/stellarNet.ts).
 * This file decides nothing else: it is asked by usdcConversion.ts, where every other check of the route stays.
 */
import { Networks } from '@stellar/stellar-sdk';
import { NETWORK_PASSPHRASE } from './stellar';
import { STUDIO_USDC_ISSUER } from './studioUsdc';

/** Circle's USDC issuer on Stellar Testnet, written out here too: a test holds it equal to config/studioUsdc.ts. */
export const TESTNET_ROUTE_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

type TestnetRouteEnv = { DEV?: boolean; VITE_STUDIO_USDC_TESTNET_ROUTE?: string };

/** True only when every condition above holds. Anything missing, misspelt or of another type: false. */
export function testnetRouteSwitchedOn(
  env: TestnetRouteEnv = import.meta.env,
  networkPassphrase: string = NETWORK_PASSPHRASE,
  pinnedIssuer: string | null = STUDIO_USDC_ISSUER,
): boolean {
  return env.DEV === true && env.VITE_STUDIO_USDC_TESTNET_ROUTE === 'true' && networkPassphrase === Networks.TESTNET && pinnedIssuer === TESTNET_ROUTE_ISSUER;
}
