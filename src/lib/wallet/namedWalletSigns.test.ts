/**
 * The wallet that is asked to sign is the one the page names. The list of wallets stays open when the page has stopped
 * waiting for a choice (60 seconds), and a wallet picked in it can decline or answer late: none of that may put another
 * wallet in the place of the connected one. The real store and the real wallet layer; only the wallet kit is a stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Modal = { onWalletSelected: (option: { id: string }) => Promise<void>; onClosed: () => void };
const kitSays = vi.hoisted(() => ({
  selected: 'freighter',
  modal: null as unknown,
  getPublicKey: null as unknown as () => Promise<string>,
  askedForAccount: [] as string[],
  askedToSign: [] as { wallet: string; accounts?: string[] }[],
}));

vi.mock('@creit.tech/stellar-wallets-kit', () => {
  const Module = vi.fn();
  return {
    StellarWalletsKit: vi.fn().mockImplementation(() => ({
      openModal: (params: unknown) => {
        kitSays.modal = params;
        return Promise.resolve();
      },
      setWallet: (id: string) => {
        if (!['freighter', 'xbull', 'rabet'].includes(id)) throw new Error(`Wallet id "${id}" is not and existing module`);
        kitSays.selected = id;
      },
      getPublicKey: () => {
        kitSays.askedForAccount.push(kitSays.selected);
        return kitSays.getPublicKey();
      },
      signTx: ({ publicKeys }: { publicKeys?: string[] }) => {
        kitSays.askedToSign.push({ wallet: kitSays.selected, accounts: publicKeys });
        return Promise.resolve({ result: 'signed' });
      },
    })),
    WalletNetwork: { TESTNET: 'TESTNET', PUBLIC: 'PUBLIC' },
    FREIGHTER_ID: 'freighter',
    FreighterModule: Module,
    AlbedoModule: Module,
    xBullModule: Module,
    RabetModule: Module,
    LobstrModule: Module,
    HanaModule: Module,
  };
});
vi.mock('../../config/env', async (real) => ({ ...(await real<object>()), ENV: { NETWORK: 'testnet' } }));
vi.mock('./devWalletSession', async (real) => ({ ...(await real<object>()), devWalletActive: () => false, usesDevWallet: () => false }));

import { useWalletStore } from '../../stores/useWalletStore';
import { chooseNftWallet } from '../../pages/tickets/pass/nft/nftWallet';
import { signXdr } from './kit';

const HERS = 'GHERS';
const pick = (id: string) => (kitSays.modal as Modal).onWalletSelected({ id });

/** The browser remembers her xBull: the page shows it as connected, as after a reload or on the claim page. */
async function herWalletIsConnected() {
  localStorage.setItem('wallet_type', 'xbull');
  localStorage.setItem('wallet_connected', 'true');
  localStorage.setItem('wallet_address', HERS);
  await useWalletStore.getState().restore();
  expect(useWalletStore.getState()).toMatchObject({ connected: true, publicKey: HERS, walletType: 'xbull' });
}

async function whoIsAskedToSign() {
  await useWalletStore.getState().signXdr('AAAA', HERS);
  return kitSays.askedToSign;
}
const HER_WALLET = [{ wallet: 'xbull', accounts: [HERS] }];

/** Whatever wallet the list touched last: a request that names no wallet reaches none. */
async function nothingStandsBetweenRequests() {
  const before = kitSays.askedToSign.length;
  await expect(signXdr('AAAA', HERS)).rejects.toThrow('No wallet connected');
  expect(kitSays.askedToSign).toHaveLength(before);
}

describe('the wallet that is asked to sign is the one the page names', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.clear();
    useWalletStore.setState({ publicKey: '', connected: false, walletType: undefined, connecting: false, accountUnconfirmed: false });
    Object.assign(kitSays, { selected: 'freighter', modal: null, askedForAccount: [], askedToSign: [], getPublicKey: () => Promise.resolve('GOTHER') });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('after a choice in the list when the page no longer waits for one', async () => {
    await herWalletIsConnected();
    const waiting = useWalletStore.getState().connect();
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await waiting).outcome).toBe('timed_out');

    await pick('rabet');
    expect(useWalletStore.getState()).toMatchObject({ connected: true, publicKey: HERS, walletType: 'xbull' });
    expect(await whoIsAskedToSign()).toEqual(HER_WALLET);
  });

  it('a choice that comes too late asks that wallet for nothing', async () => {
    const waiting = useWalletStore.getState().connect();
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await waiting).outcome).toBe('timed_out');

    await pick('rabet');
    expect(kitSays.askedForAccount).toEqual([]);
    expect(useWalletStore.getState()).toMatchObject({ connected: false, publicKey: '', walletType: undefined });
    await expect(useWalletStore.getState().signXdr('AAAA', HERS)).rejects.toThrow('No wallet connected');
    expect(kitSays.askedToSign).toEqual([]);
  });

  it('after a wallet picked in time has declined', async () => {
    await herWalletIsConnected();
    kitSays.getPublicKey = () => Promise.reject(new Error('User declined access'));
    const waiting = useWalletStore.getState().connect();
    await pick('rabet');
    expect((await waiting).outcome).toBe('error');
    expect(useWalletStore.getState()).toMatchObject({ connected: true, publicKey: HERS, walletType: 'xbull' });
    await nothingStandsBetweenRequests();
    expect(await whoIsAskedToSign()).toEqual(HER_WALLET);
  });

  it('after a wallet picked in time has answered too late', async () => {
    await herWalletIsConnected();
    kitSays.getPublicKey = () => new Promise((answer) => setTimeout(() => answer('GOTHER'), 70_000));
    const waiting = useWalletStore.getState().connect();
    void pick('rabet');
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await waiting).outcome).toBe('timed_out');
    await vi.advanceTimersByTimeAsync(20_000); // its answer has come by now
    expect(useWalletStore.getState()).toMatchObject({ publicKey: HERS, walletType: 'xbull' });
    await nothingStandsBetweenRequests();
    expect(await whoIsAskedToSign()).toEqual(HER_WALLET);
  });

  it("after a late choice in the keepsake's own list", async () => {
    await herWalletIsConnected();
    const waiting = chooseNftWallet(() => () => {});
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await waiting).wallet).toBeNull();

    await pick('rabet');
    await nothingStandsBetweenRequests();
    expect(await whoIsAskedToSign()).toEqual(HER_WALLET);
  });

  it('while another list is still open when the signature is asked for', async () => {
    await herWalletIsConnected();
    const waiting = useWalletStore.getState().connect();
    let asked = false;
    const signing = useWalletStore.getState().signXdr('AAAA', HERS, () => {
      asked = true;
      return true;
    });
    const picking = pick('rabet');
    await Promise.all([signing, picking]);
    expect(asked).toBe(true);
    expect(kitSays.askedToSign).toEqual(HER_WALLET);
    // The other wallet did connect meanwhile: from now on the page names that one, and it is asked.
    expect((await waiting).outcome).toBe('connected');
    expect(useWalletStore.getState()).toMatchObject({ publicKey: 'GOTHER', walletType: 'rabet' });
    await nothingStandsBetweenRequests();
    await useWalletStore.getState().signXdr('AAAA', 'GOTHER');
    expect(kitSays.askedToSign).toEqual([...HER_WALLET, { wallet: 'rabet', accounts: ['GOTHER'] }]);
  });

  it("after the keepsake's list has connected another wallet for the guest", async () => {
    await herWalletIsConnected();
    const waiting = chooseNftWallet(() => () => {});
    await pick('rabet');
    expect((await waiting).wallet).toMatchObject({ address: 'GOTHER', type: 'rabet' });
    await nothingStandsBetweenRequests();
    expect(await whoIsAskedToSign()).toEqual(HER_WALLET);
  });

  it('a request that names a wallet and no account asks that wallet for its account', async () => {
    const signing = signXdr('AAAA', undefined, 'xbull');
    void useWalletStore.getState().connect();
    const picking = pick('rabet');
    await Promise.all([signing, picking]);
    expect(kitSays.askedForAccount).toEqual(['rabet', 'xbull']);
    expect(kitSays.askedToSign).toEqual([{ wallet: 'xbull', accounts: ['GOTHER'] }]);
  });

  // LOBSTR was offered on Testnet once: a browser may still remember it.
  it.each(['ledger', 'lobstr'])('a remembered wallet that is not offered here (%s) is not shown as connected, and another can be chosen', async (id) => {
    localStorage.setItem('wallet_type', id);
    localStorage.setItem('wallet_connected', 'true');
    localStorage.setItem('wallet_address', HERS);
    await useWalletStore.getState().restore();
    expect(useWalletStore.getState()).toMatchObject({ connected: false, publicKey: '', walletType: undefined });
    const waiting = useWalletStore.getState().connect();
    await pick('rabet');
    expect((await waiting).outcome).toBe('connected');
    expect(localStorage.getItem('wallet_type')).toBe('rabet');
  });

  it('a wallet that is picked and answers in time is the one that signs from then on', async () => {
    await herWalletIsConnected();
    const waiting = useWalletStore.getState().connect();
    await pick('rabet');
    expect((await waiting).outcome).toBe('connected');
    expect(useWalletStore.getState()).toMatchObject({ publicKey: 'GOTHER', walletType: 'rabet' });
    await useWalletStore.getState().signXdr('AAAA', 'GOTHER');
    expect(kitSays.askedToSign).toEqual([{ wallet: 'rabet', accounts: ['GOTHER'] }]);
  });
});
