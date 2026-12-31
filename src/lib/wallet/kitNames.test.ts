import { describe, it, expect, vi } from 'vitest';

const made = vi.hoisted(() => ({ options: [] as { selectedWalletId?: string; modules: { productId: string; productName: string; productUrl: string }[] }[] }));

// The wallet modules are the library's own; only the window with the list is not opened here.
vi.mock('@creit.tech/stellar-wallets-kit', async (original) => ({
  ...(await original<typeof import('@creit.tech/stellar-wallets-kit')>()),
  StellarWalletsKit: vi.fn().mockImplementation((options) => {
    made.options.push(options);
    return {};
  }),
}));

import './kit';

describe('the wallet list', () => {
  it('names Varial, formerly Freighter, by its new name and address, and keeps the id that stored sign-ins use', () => {
    expect(made.options).toHaveLength(1);
    const [{ modules, selectedWalletId }] = made.options;
    expect(modules[0]).toMatchObject({
      productId: 'freighter',
      productName: 'Varial (formerly Freighter)',
      productUrl: 'https://varialwallet.com',
    });
    expect(selectedWalletId).toBe('freighter');
    expect(modules.map((m) => m.productName).slice(1)).toEqual(['Albedo', 'xBull', 'Rabet', 'Hana Wallet']);
  });

  it('keeps the methods of the library\'s module: only the two texts are replaced', () => {
    const [varial] = made.options[0].modules as unknown as Record<string, unknown>[];
    for (const method of ['isAvailable', 'getPublicKey', 'signTx']) expect(typeof varial[method]).toBe('function');
  });
});
