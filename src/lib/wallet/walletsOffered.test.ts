import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The wallet library is the real one: what it was given to offer decides which remembered wallet it takes.
async function on(network: 'testnet' | 'mainnet') {
  vi.resetModules();
  vi.doMock('../../config/env', async (real) => ({ ...(await real<object>()), ENV: { NETWORK: network } }));
  const { kit, restoreConnection } = await import('./kit');
  return { names: (await kit.getSupportedWallets()).map(({ name }) => name), restoreConnection };
}
const HERS = 'GHERS';

describe('LOBSTR, in which we know of no Testnet setting', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => {
    vi.doUnmock('../../config/env');
    vi.restoreAllMocks();
  });

  it('is not offered on Testnet, and a browser that remembers it is not shown as connected', async () => {
    const { names, restoreConnection } = await on('testnet');
    expect(names).toEqual(['Varial (formerly Freighter)', 'Albedo', 'xBull', 'Rabet', 'Hana Wallet']);
    expect(await restoreConnection('lobstr', HERS)).toMatchObject({ connected: false, publicKey: '' });
    expect(await restoreConnection('rabet', HERS), 'one that is offered').toMatchObject({ connected: true, publicKey: HERS });
  });

  it('is kept for the public network', async () => {
    const { names, restoreConnection } = await on('mainnet');
    expect(names).toEqual(['Varial (formerly Freighter)', 'Albedo', 'xBull', 'Rabet', 'LOBSTR', 'Hana Wallet']);
    expect(await restoreConnection('lobstr', HERS)).toMatchObject({ connected: true, publicKey: HERS });
  });
});
