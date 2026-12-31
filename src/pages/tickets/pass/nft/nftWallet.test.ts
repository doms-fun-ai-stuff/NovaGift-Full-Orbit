// @vitest-environment node
// Stellar key operations need Node's Uint8Array; jsdom swaps in its own. Storage is a stand-in.
import {
  Account,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  type Transaction,
} from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const openModal = vi.hoisted(() => vi.fn());
vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: vi.fn().mockImplementation(() => ({ openModal, setWallet: vi.fn() })),
  WalletNetwork: { TESTNET: 'TESTNET', PUBLIC: 'PUBLIC' },
  FREIGHTER_ID: 'freighter',
  FreighterModule: vi.fn(),
  AlbedoModule: vi.fn(),
  xBullModule: vi.fn(),
  RabetModule: vi.fn(),
  LobstrModule: vi.fn(),
  HanaModule: vi.fn(),
}));

import { DEV_WALLET_ID, getDevKeypair } from '@/lib/wallet/devWallet';
import { rememberDevDisconnect } from '@/lib/wallet/devWalletSession';
import { useWalletStore } from '@/stores/useWalletStore';
import { chooseNftWallet, signWithNftWallet } from './nftWallet';

function memoryStorage(name: 'localStorage' | 'sessionStorage') {
  const data = new Map<string, string>();
  vi.stubGlobal(name, {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, String(value)),
    removeItem: (key: string) => void data.delete(key),
  });
  return data;
}

/** A proof as the server makes it: sequence 0, one "Manage data" line, never sent anywhere. */
function proofFor(address: string): string {
  return new TransactionBuilder(new Account(Keypair.random().publicKey(), '-1'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.manageData({ name: 'keepsake', value: 'proof', source: address }))
    .setTimeout(300)
    .build()
    .toXDR();
}

describe('the development wallet for a keepsake', () => {
  let local: Map<string, string>;
  let session: Map<string, string>;

  beforeEach(() => {
    local = memoryStorage('localStorage');
    session = memoryStorage('sessionStorage');
    vi.stubEnv('VITE_DEV_WALLET', 'true');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 200 }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('signs the proof and leaves a signed-out store and its storage as they were', async () => {
    const mine = getDevKeypair();
    rememberDevDisconnect(true); // an organizer pressed Disconnect in this tab
    const state = useWalletStore.getState();
    const before = [[...local], [...session]];
    expect(session.size).toBe(1);
    const stepAside = vi.fn();

    const { wallet } = await chooseNftWallet(stepAside);
    expect(wallet).toEqual({ address: mine.publicKey(), type: DEV_WALLET_ID, test: true });
    const signed = await signWithNftWallet(proofFor(mine.publicKey()), wallet!);

    const proof = TransactionBuilder.fromXDR(signed, Networks.TESTNET) as Transaction;
    expect(proof.signatures).toHaveLength(1);
    expect(mine.verify(proof.hash(), proof.signatures[0].signature())).toBe(true);

    expect(useWalletStore.getState()).toBe(state);
    expect(state.connected).toBe(false);
    expect([[...local], [...session]]).toEqual(before);
    // There is no chooser to make room for.
    expect(stepAside).not.toHaveBeenCalled();
    expect(openModal).not.toHaveBeenCalled();
  });
});
