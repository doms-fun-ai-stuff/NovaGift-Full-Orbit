import { Keypair, Networks } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { read, find } = vi.hoisted(() => ({ read: vi.fn(), find: vi.fn() }));
vi.mock('../lib/funding.js', () => ({ horizonGet: read }));
vi.mock('../db/client.js', () => ({ prisma: { $queryRaw: find } }));

const network = Networks.TESTNET;
const name = 'Gift_2';
const wallet = Keypair.random().publicKey();
const sender = { sub: Keypair.random().publicKey(), network, accountStatus: 'active' } as const;
const match = { network, name, wallet };
const account = (...others: string[]) => ({
  account_id: wallet, thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
  signers: [wallet, ...others].map(key => ({ key, weight: 1, type: 'ed25519_public_key' })),
});
const helper = async () => (await import('../lib/gift-name.js')).resolveNameForGift;
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('VERIFIED_NAMES', 'true');
  find.mockReset().mockResolvedValue([match]);
  read.mockReset().mockResolvedValue(account());
});
afterEach(() => vi.unstubAllEnvs());

it('U9 rechecks the exact public name, network and displayed address without building a gift', async () => {
  const resolve = await helper();
  expect(await resolve(name, wallet, network, sender)).toEqual({ status: 'match', ...match, accountStatus: 'active' });
  const [sql, net, letters] = find.mock.calls[0];
  expect(sql.join('?')).toContain('"discoverable" = true');
  expect(sql.join('?')).not.toContain('normalized');
  expect([net, letters]).toEqual([network, 'gift_2']);
  expect(read.mock.calls[0][0]).toBe('/accounts/' + wallet);
  read.mockResolvedValue(null);
  expect(await resolve(name, wallet, network, sender)).toEqual({ status: 'match', ...match, accountStatus: 'pending activation' });
});

it('U9 distinguishes another network, a changed address and a hidden or missing name', async () => {
  const resolve = await helper();
  expect(await resolve(name, wallet, 'local simulation', sender)).toEqual({ status: 'network changed' });
  expect(await resolve(name, Keypair.random().publicKey(), network, sender)).toEqual({ status: 'address changed' });
  find.mockResolvedValue([]);
  expect(await resolve(name, wallet, network, sender)).toEqual({ status: 'no match' });
  expect(read).not.toHaveBeenCalled();
});

it('U9 fails closed if lookup is switched off while Horizon answers', async () => {
  const resolve = await helper();
  read.mockImplementation(async () => {
    find.mockResolvedValue([]);
    return account();
  });
  expect(await resolve(name, wallet, network, sender)).toEqual({ status: 'no match' });
});

it('A-7 gives no binding result on directory or ledger failure, or after two starts', async () => {
  const resolve = await helper();
  find.mockRejectedValueOnce(new Error('offline'));
  expect(await resolve(name, wallet, network, sender)).toEqual({ status: 'not checked' });
  read.mockRejectedValueOnce(new Error('offline'));
  expect(await resolve(name, wallet, network, sender)).toEqual({ status: 'not checked' });
  expect((await resolve(name, wallet, network, sender)).status).toBe('match');
  expect(await resolve(name, wallet, network, sender)).toEqual({ status: 'not checked' });
  expect(read).toHaveBeenCalledTimes(2);
});

it('A-4 a name whose wallet has another signer now is not a match, and one without a signer list is not checked', async () => {
  const resolve = await helper();
  read.mockResolvedValueOnce(account(Keypair.random().publicKey()));
  expect(await resolve(name, wallet, network, sender)).toEqual({ status: 'not verified' });
  read.mockResolvedValueOnce({ account_id: wallet });
  expect(await resolve(name, wallet, network, sender)).toEqual({ status: 'not checked' });
});

it('A-12 makes no lookup after rollback', async () => {
  const resolve = await helper();
  vi.stubEnv('VERIFIED_NAMES', 'false');
  expect(await resolve(name, wallet, network, sender)).toEqual({ status: 'not checked' });
  expect(read).not.toHaveBeenCalled();
  expect(find).not.toHaveBeenCalled();
});

it('requires the displayed network and a checked sender on that network before a name can bind', async () => {
  const resolve = await helper();
  expect(await resolve(name, wallet, undefined as unknown as string, sender)).toEqual({ status: 'network changed' });
  for (const accountStatus of ['not checked', 'unsupported signers', undefined] as const) {
    expect(await resolve(name, wallet, network, { ...sender, accountStatus })).toEqual({ status: 'not checked' });
  }
  expect(await resolve(name, wallet, network, { ...sender, network: 'local simulation' })).toEqual({ status: 'network changed' });
  expect(read).not.toHaveBeenCalled();
  expect(find).not.toHaveBeenCalled();
});

it('U9 requires the spelling actually displayed even though search ignores case', async () => {
  const resolve = await helper();
  expect(await resolve(name.toLowerCase(), wallet, network, sender)).toEqual({ status: 'no match' });
  expect(read).not.toHaveBeenCalled();
  find.mockResolvedValueOnce([match]).mockResolvedValueOnce([{ ...match, name: name.toUpperCase() }]);
  expect(await resolve(name, wallet, network, sender)).toEqual({ status: 'no match' });
  expect(read).toHaveBeenCalledTimes(1);
});
