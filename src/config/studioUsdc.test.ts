import { describe, it, expect } from 'vitest';
import { Networks } from '@stellar/stellar-sdk';
import { CIRCLE_TESTNET_USDC_ISSUER, pinnedUsdcIssuer, STUDIO_USDC_ISSUER } from './studioUsdc';

const SIMULATOR = 'GDQYNIO73N6NTKGN6NEDYOWSHVATOPQL3QZ5KN6QOIUPXOGUR7ALM46B';

// The one USDC issuer this build accepts is pinned in the build,
// never taken from an answer. Null means the USDC choice is never offered.
describe('the pinned USDC issuer of Studio funding', () => {
  it("a simulated copy's settings name the simulator's issuer, and that is the pinned one", () => {
    expect(pinnedUsdcIssuer({ VITE_STUDIO_USDC_ISSUER: SIMULATOR }, Networks.TESTNET)).toBe(SIMULATOR);
  });

  it("a Testnet build that names none pins Circle's Testnet issuer", () => {
    expect(CIRCLE_TESTNET_USDC_ISSUER).toBe('GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
    expect(pinnedUsdcIssuer({}, Networks.TESTNET)).toBe(CIRCLE_TESTNET_USDC_ISSUER);
    expect(pinnedUsdcIssuer({ VITE_STUDIO_USDC_ISSUER: '' }, Networks.TESTNET)).toBe(CIRCLE_TESTNET_USDC_ISSUER);
  });

  it.each(['GNOTANACCOUNT', ' ' + SIMULATOR, SIMULATOR.toLowerCase(), 'SBAD', '0'])('a setting that is not an account id (%j) pins nothing: it is never replaced by a default', (value) => {
    expect(pinnedUsdcIssuer({ VITE_STUDIO_USDC_ISSUER: value }, Networks.TESTNET)).toBeNull();
  });

  it('on any other network than Testnet nothing is pinned by default', () => {
    expect(pinnedUsdcIssuer({}, Networks.PUBLIC)).toBeNull();
    expect(pinnedUsdcIssuer({}, 'Some other network')).toBeNull();
  });

  it('the constant the app uses is the pinned issuer of this build', () => {
    expect(STUDIO_USDC_ISSUER).toBe(pinnedUsdcIssuer());
  });
});
