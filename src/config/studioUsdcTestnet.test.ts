import { describe, it, expect } from 'vitest';
import { Networks } from '@stellar/stellar-sdk';
import { CIRCLE_TESTNET_USDC_ISSUER } from './studioUsdc';
import { TESTNET_ROUTE_ISSUER, testnetRouteSwitchedOn } from './studioUsdcTestnet';

const ON = { DEV: true, VITE_STUDIO_USDC_TESTNET_ROUTE: 'true' };

describe("funding from USDC on Testnet: a test build's switch", () => {
  it("names the same issuer as the build's pin for Testnet", () => {
    expect(TESTNET_ROUTE_ISSUER).toBe(CIRCLE_TESTNET_USDC_ISSUER);
  });

  it('is on only on the development server, with the setting exactly true, on the Testnet passphrase, with Circle pinned', () => {
    expect(testnetRouteSwitchedOn(ON, Networks.TESTNET, CIRCLE_TESTNET_USDC_ISSUER)).toBe(true);
  });

  it('is off by default: a build that names no setting', () => {
    expect(testnetRouteSwitchedOn({ DEV: true }, Networks.TESTNET, CIRCLE_TESTNET_USDC_ISSUER)).toBe(false);
    expect(testnetRouteSwitchedOn({}, Networks.TESTNET, CIRCLE_TESTNET_USDC_ISSUER)).toBe(false);
  });

  it.each<[string, { DEV?: boolean; VITE_STUDIO_USDC_TESTNET_ROUTE?: string }, string, string | null]>([
    ['a production build (no development server), whatever the setting says', { DEV: false, VITE_STUDIO_USDC_TESTNET_ROUTE: 'true' }, Networks.TESTNET, CIRCLE_TESTNET_USDC_ISSUER],
    ['no word about the development server', { VITE_STUDIO_USDC_TESTNET_ROUTE: 'true' }, Networks.TESTNET, CIRCLE_TESTNET_USDC_ISSUER],
    ['the setting in capitals', { DEV: true, VITE_STUDIO_USDC_TESTNET_ROUTE: 'TRUE' }, Networks.TESTNET, CIRCLE_TESTNET_USDC_ISSUER],
    ['the setting as 1', { DEV: true, VITE_STUDIO_USDC_TESTNET_ROUTE: '1' }, Networks.TESTNET, CIRCLE_TESTNET_USDC_ISSUER],
    ['the setting with a space', { DEV: true, VITE_STUDIO_USDC_TESTNET_ROUTE: 'true ' }, Networks.TESTNET, CIRCLE_TESTNET_USDC_ISSUER],
    ['the setting empty', { DEV: true, VITE_STUDIO_USDC_TESTNET_ROUTE: '' }, Networks.TESTNET, CIRCLE_TESTNET_USDC_ISSUER],
    ['the setting false', { DEV: true, VITE_STUDIO_USDC_TESTNET_ROUTE: 'false' }, Networks.TESTNET, CIRCLE_TESTNET_USDC_ISSUER],
    ['the Mainnet passphrase', ON, Networks.PUBLIC, CIRCLE_TESTNET_USDC_ISSUER],
    ['another passphrase', ON, 'Standalone Network ; February 2017', CIRCLE_TESTNET_USDC_ISSUER],
    ["another issuer pinned (a simulated copy's)", ON, Networks.TESTNET, 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'],
    ['no issuer pinned', ON, Networks.TESTNET, null],
  ])('is off with %s', (_what, env, passphrase, issuer) => {
    expect(testnetRouteSwitchedOn(env, passphrase, issuer)).toBe(false);
  });
});
