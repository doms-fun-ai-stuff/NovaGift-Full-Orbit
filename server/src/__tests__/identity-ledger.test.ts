import { Keypair } from '@stellar/stellar-sdk';
import { afterEach, expect, it, vi } from 'vitest';

const wallet = Keypair.random().publicKey();
const ledger = () => import('../lib/identity-ledger.js');
const read = vi.hoisted(() => vi.fn());
vi.mock('../lib/funding.js', () => ({ horizonGet: read }));

afterEach(() => {
  vi.unstubAllEnvs();
  read.mockReset();
});

it('A-11 counts starts before completion, across wallets and the wall-clock second boundary', async () => {
  vi.stubEnv('VERIFIED_NAMES', 'true');
  let time = 995;
  const get = (await ledger()).makeAccountReader(() => time);
  let release!: () => void;
  read.mockReturnValue(new Promise<null>((resolve) => { release = () => resolve(null); }));
  const pending = [get(wallet), get(Keypair.random().publicKey())];
  time = 1_001;
  const third = get(wallet);
  expect(read).toHaveBeenCalledTimes(2);
  release();
  expect((await third).status).toBe('not checked');
  expect((await Promise.all(pending)).map(x => x.status)).toEqual(['pending activation', 'pending activation']);
  time = 1_995;
  expect((await get(wallet)).status).toBe('pending activation');
  expect(read).toHaveBeenCalledTimes(3);
});

it('A-11 keeps 150 of 1500 starts for recovery in every rolling hour, counting failures too', async () => {
  vi.stubEnv('VERIFIED_NAMES', 'true');
  let time = 90_000;
  const get = (await ledger()).makeAccountReader(() => time);
  const starts: number[] = [];
  read.mockImplementation(async () => {
    starts.push(time);
    throw new Error('offline');
  });
  for (let i = 0; i < 1_350; i++) {
    expect((await get(wallet)).status).toBe('not checked');
    time += 500;
  }
  time = 3_689_999;
  expect((await get(wallet)).status).toBe('not checked');
  expect(starts).toHaveLength(1_350);
  time++;
  await Promise.all([get(wallet), get(wallet)]);
  expect(starts).toHaveLength(1_351);
  for (let i = 2; i < starts.length; i++) expect(starts[i] - starts[i - 2]).toBeGreaterThanOrEqual(1_000);
  expect(starts[1350] - starts[0]).toBe(3_600_000);
});

it('A-12 starts no request when disabled, including after rollback', async () => {
  const { readIdentityAccount } = await ledger();
  vi.stubEnv('VERIFIED_NAMES', 'false');
  expect((await readIdentityAccount(wallet)).status).toBe('not checked');
  expect(read).not.toHaveBeenCalled();
});

it('U10 accepts only a record for this account, and only a 404 means pending activation', async () => {
  vi.stubEnv('VERIFIED_NAMES', 'true');
  let time = 0;
  const get = (await ledger()).makeAccountReader(() => time += 1000);
  read.mockResolvedValueOnce({ account_id: wallet }).mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ account_id: Keypair.random().publicKey() }).mockResolvedValueOnce({})
    .mockRejectedValueOnce(new Error('timeout'));
  for (const status of ['active', 'pending activation', 'not checked', 'not checked', 'not checked']) {
    expect((await get(wallet)).status).toBe(status);
  }
  expect(read.mock.calls.map(([path]) => path)).toEqual(Array(5).fill('/accounts/' + wallet));
});

it('shares one rolling start per second between sign-ins and contact checks in either order', async () => {
  vi.stubEnv('VERIFIED_NAMES', 'true');
  const other = Keypair.random().publicKey();
  const signIn = { signIn: 'client' };
  read.mockResolvedValue(null);
  for (const [first, next] of [[signIn, 'contact'], ['contact', signIn]] as const) {
    let time = 950;
    const get = (await ledger()).makeAccountReader(() => time);
    read.mockClear();
    expect((await get(wallet, first)).status).toBe('pending activation');
    time += 999;
    expect((await get(other, next)).status).toBe('not checked');
    expect(read).toHaveBeenCalledTimes(1);
    expect((await get(other, 'required')).status).toBe('pending activation');
    time++;
    expect((await get(other, next)).status).toBe('pending activation');
    expect(read).toHaveBeenCalledTimes(3);
  }
});

it('leaves a start each second and 300 an hour for fresh reservation and gift checks', async () => {
  vi.stubEnv('VERIFIED_NAMES', 'true');
  let time = 0;
  const get = (await ledger()).makeAccountReader(() => time);
  read.mockResolvedValue(null);
  for (let i = 0; i < 900; i++, time += 1000) {
    await get(wallet, { signIn: 'client-' + i });
    await get(wallet, { signIn: 'other-' + i });
  }
  expect(read).toHaveBeenCalledTimes(900);
  await get(wallet, { signIn: 'another' });
  for (let i = 0; i < 150; i++, time += 1000) await get(wallet, 'contact');
  await get(wallet, 'contact');
  expect(read).toHaveBeenCalledTimes(1050);
  for (let i = 0; i < 300; i++, time += 500) await get(wallet);
  expect(read).toHaveBeenCalledTimes(1350);
  await get(wallet);
  expect(read).toHaveBeenCalledTimes(1350);
});

it('limits ledger starts for new signers sharing an IP across a rolling minute and hour', async () => {
  vi.stubEnv('VERIFIED_NAMES', 'true');
  let time = 0;
  const get = (await ledger()).makeAccountReader(() => time);
  read.mockResolvedValue(null);
  for (let i = 0; i < 3600; i++, time += 1000) {
    await get(wallet, { signIn: 'same source' });
    if (i === 59) expect(read).toHaveBeenCalledTimes(10);
  }
  expect(read).toHaveBeenCalledTimes(120);
  await get(wallet, { signIn: 'same source' });
  expect(read).toHaveBeenCalledTimes(121);
});

it('keeps one viewer’s checks of two rows for the same wallet separate', async () => {
  vi.stubEnv('VERIFIED_NAMES', 'true');
  const get = (await ledger()).makeAccountReader(() => 0);
  const viewer = { sub: Keypair.random().publicKey(), network: process.env.NETWORK_PASSPHRASE!, accountStatus: 'active' as const };
  read.mockResolvedValue(null);
  await get.checkContact(viewer, 'first', wallet, 'gateway');
  expect(get.contactReading(viewer, 'first', wallet)?.status).toBe('pending activation');
  expect(get.contactReading(viewer, 'second', wallet)).toBeUndefined();
});

it('uses the viewer’s own signer reading only for matching status and removes expired entries from both maps', async () => {
  vi.stubEnv('VERIFIED_NAMES', 'true');
  let time = 0;
  const get = (await ledger()).makeAccountReader(() => time);
  const viewer = { sub: wallet, network: process.env.NETWORK_PASSPHRASE!, accountStatus: 'active' as const };
  const account = { account_id: wallet, signers: [{ key: wallet, weight: 1, type: 'ed25519_public_key' }],
    thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 } };
  read.mockResolvedValue(account);
  await get.readSigner(wallet);
  await get.checkContact(viewer, 'first', wallet, 'gateway');
  expect(get.contactReading(viewer, 'second', wallet)).toMatchObject({ status: 'active', passes: true });
  expect(get.contactReading({ ...viewer, accountStatus: 'unsupported signers' }, 'second', wallet)).toBeUndefined();
  expect(get.contactReading({ ...viewer, accountStatus: 'pending activation' }, 'second', wallet)).toBeUndefined();
  time = 900_000;
  const remove = vi.spyOn(Map.prototype, 'delete');
  try {
    await get(wallet);
    expect(remove).toHaveBeenCalledWith(JSON.stringify([viewer.network, wallet]));
    expect(remove).toHaveBeenCalledWith(JSON.stringify([viewer.network, wallet, 'first', wallet]));
  } finally {
    remove.mockRestore();
  }
});
