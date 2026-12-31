// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Account, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { fundWithFriendbot, getDevKeypair, isDevWalletEnabled, signWithDevWallet } from './devWallet';

// Stellar key operations need Node's Uint8Array; jsdom swaps in its own, so this
// file runs in the node environment with a minimal in-memory localStorage.
function installMemoryLocalStorage() {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  });
}

function unsignedTx(publicKey: string): string {
  return new TransactionBuilder(new Account(publicKey, '0'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.manageData({ name: 'dev-wallet-test', value: 'x' }))
    .setTimeout(30)
    .build()
    .toXDR();
}

describe('isDevWalletEnabled', () => {
  it('is on only on the dev server, with the flag, on testnet', () => {
    expect(isDevWalletEnabled({ DEV: true, VITE_DEV_WALLET: 'true' })).toBe(true);
    expect(isDevWalletEnabled({ DEV: true, VITE_DEV_WALLET: 'true', VITE_NETWORK: 'testnet' })).toBe(true);
  });

  it('is off for production builds, a missing flag or mainnet', () => {
    expect(isDevWalletEnabled({ DEV: false, VITE_DEV_WALLET: 'true' })).toBe(false);
    expect(isDevWalletEnabled({ DEV: true })).toBe(false);
    expect(isDevWalletEnabled({ DEV: true, VITE_DEV_WALLET: 'false' })).toBe(false);
    expect(isDevWalletEnabled({ DEV: true, VITE_DEV_WALLET: 'true', VITE_NETWORK: 'mainnet' })).toBe(false);
  });
});

describe('getDevKeypair', () => {
  beforeEach(() => installMemoryLocalStorage());

  it('creates one keypair per browser, funds it once and reuses it', () => {
    const fund = vi.fn().mockResolvedValue(undefined);
    const first = getDevKeypair(fund);
    const second = getDevKeypair(fund);
    expect(second.publicKey()).toBe(first.publicKey());
    expect(fund).toHaveBeenCalledTimes(1);
    expect(fund).toHaveBeenCalledWith(first.publicKey());
  });

  it('replaces an unreadable stored secret', () => {
    localStorage.setItem('novagift_dev_wallet_secret', 'not-a-secret');
    const fund = vi.fn().mockResolvedValue(undefined);
    const keypair = getDevKeypair(fund);
    expect(keypair.publicKey()).toMatch(/^G[A-Z2-7]{55}$/);
    expect(fund).toHaveBeenCalledTimes(1);
  });

  it('keeps working when Friendbot funding fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const keypair = getDevKeypair(() => Promise.reject(new Error('offline')));
    expect(keypair.publicKey()).toMatch(/^G/);
    await Promise.resolve();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

// npm run demo and npm run demo:testnet open on one address, and a simulation can be reset: the key outlives its ledger.
describe('fundIfMissing', () => {
  const HORIZON = 'http://127.0.0.1:24080';
  const SECRET = 'novagift_dev_wallet_secret';
  const fetchMock = vi.fn();
  /** What the ledger in use answers about an account (null: nothing at all), and what its faucet answers. */
  const answers: { ledger: number | null; faucet: number } = { ledger: 404, faucet: 200 };
  let warn: ReturnType<typeof vi.spyOn>;

  /** A page is a new copy of these modules: what it has done is forgotten, what the browser stored is not. */
  const openPage = async () => {
    vi.resetModules();
    return { ...(await import('./devWallet')), ...(await import('../walletBalance')) };
  };
  /** A page opened later in the browser that made the key at an earlier visit. */
  const openLaterPage = async () => {
    const account = (await openPage()).getDevKeypair(vi.fn().mockResolvedValue(undefined)).publicKey();
    return { account, page: await openPage() };
  };
  const requests = () => fetchMock.mock.calls.map(([url]) => String(url).replace(HORIZON, ''));

  beforeEach(() => {
    installMemoryLocalStorage();
    Object.assign(answers, { ledger: 404, faucet: 200 });
    fetchMock.mockReset().mockImplementation(async (url: string) => {
      const status = url.startsWith(HORIZON + '/friendbot') ? answers.faucet : answers.ledger;
      if (status === null) throw new TypeError('fetch failed');
      return { ok: status === 200, status };
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    vi.stubEnv('VITE_HORIZON_URL', HORIZON);
    vi.stubEnv('VITE_FRIENDBOT_URL', HORIZON + '/friendbot');
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('asks the faucet of the ledger in use when that ledger has no such account, and says that its balance changed', async () => {
    const { account, page } = await openLaterPage();
    const changed = vi.fn();
    page.onBalanceChange(account, changed);
    await page.fundIfMissing(account);
    expect(requests()).toEqual(['/accounts/' + account, '/friendbot?addr=' + account]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    ['is there', 200],
    ['cannot be asked for: too many requests', 429],
    ['cannot be asked for: the ledger service is broken', 500],
    ['cannot be asked for: nothing answers', null],
  ])('asks no faucet when the account %s', async (_, ledger) => {
    answers.ledger = ledger;
    const { account, page } = await openLaterPage();
    const changed = vi.fn();
    page.onBalanceChange(account, changed);
    await page.fundIfMissing(account);
    expect(requests()).toEqual(['/accounts/' + account]);
    expect(changed).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('asks once while a page is open, also when the faucet refuses; that is a quiet warning, and the next page may ask again', async () => {
    answers.faucet = 503;
    const { account, page } = await openLaterPage();
    const changed = vi.fn();
    page.onBalanceChange(account, changed);
    await Promise.all([page.fundIfMissing(account), page.fundIfMissing(account)]);
    await page.fundIfMissing(account);
    expect(requests()).toEqual(['/accounts/' + account, '/friendbot?addr=' + account]);
    expect(changed).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('the account stays unfunded'), expect.any(Error));

    answers.faucet = 200;
    await (await openPage()).fundIfMissing(account);
    expect(requests().slice(2)).toEqual(['/accounts/' + account, '/friendbot?addr=' + account]);
  });

  it('does not ask a second time for the key this page has just made', async () => {
    const page = await openPage();
    const account = page.getDevKeypair().publicKey();
    const changed = vi.fn();
    page.onBalanceChange(account, changed);
    await page.fundIfMissing(account);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(requests()).toEqual(['/friendbot?addr=' + account]);
  });

  // The rig's journeys plant keys, and many of them are about a wallet whose account the gift itself opens.
  it('leaves alone every account whose key this browser did not make, without so much as looking for it', async () => {
    const { account, page } = await openLaterPage();
    await page.fundIfMissing(Keypair.random().publicKey()); // a person's own wallet
    const planted = Keypair.random();
    localStorage.setItem(SECRET, planted.secret()); // over the key that was made here
    await page.fundIfMissing(page.getDevKeypair().publicKey());
    installMemoryLocalStorage(); // a new browser in which a key was planted before anything was made
    localStorage.setItem(SECRET, planted.secret());
    await page.fundIfMissing(page.getDevKeypair().publicKey());
    await page.fundIfMissing(account);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['in a production build', 'DEV', false],
    ['with the dev wallet switched off', 'VITE_DEV_WALLET', 'false'],
    ['off Testnet', 'VITE_NETWORK', 'mainnet'],
  ] as const)('does nothing %s', async (_, name, value) => {
    const { account, page } = await openLaterPage();
    // Two overloads: a boolean for DEV, text for the rest.
    if (typeof value === 'boolean') vi.stubEnv(name as 'DEV', value);
    else vi.stubEnv(name, value);
    await page.fundIfMissing(account);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('fundWithFriendbot', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('uses VITE_FRIENDBOT_URL when set, so the local rig funds on its simulated ledger', async () => {
    vi.stubEnv('VITE_FRIENDBOT_URL', 'http://127.0.0.1:24080/friendbot');
    await fundWithFriendbot('GTEST');
    expect(fetchMock).toHaveBeenCalledWith('http://127.0.0.1:24080/friendbot?addr=GTEST');
  });

  it('keeps public Testnet Friendbot as the default', async () => {
    vi.stubEnv('VITE_FRIENDBOT_URL', '');
    await fundWithFriendbot('GTEST');
    expect(fetchMock).toHaveBeenCalledWith('https://friendbot.stellar.org?addr=GTEST');
  });

  it('refuses a plain http Friendbot that is not on this machine', async () => {
    vi.stubEnv('VITE_FRIENDBOT_URL', 'http://friendbot.example');
    await expect(fundWithFriendbot('GTEST')).rejects.toThrow(/loopback/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('signWithDevWallet', () => {
  it('adds a valid signature from the dev keypair', () => {
    const keypair = Keypair.random();
    const signed = TransactionBuilder.fromXDR(
      signWithDevWallet(unsignedTx(keypair.publicKey()), Networks.TESTNET, keypair),
      Networks.TESTNET,
    );
    expect(signed.signatures).toHaveLength(1);
    expect(keypair.verify(signed.hash(), signed.signatures[0].signature())).toBe(true);
  });
});
