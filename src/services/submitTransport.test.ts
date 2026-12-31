// @vitest-environment node
// Stellar key operations need Node's Uint8Array, so this file runs in the node environment.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Account, Asset, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

/**
 * Third review of the prototype, Serious 1: the SDK's submitTransaction runs its
 * memo-required check by default, and that check loads the destination account from Horizon BEFORE the POST, after
 * the page's last check. A sign-out, an edit or an ended event in that pause would not stop the transaction.
 *
 * Here the SDK's own Horizon.Server runs unchanged, with its real submitTransaction and its real memo-required check;
 * only its transport is replaced, so every request it would make is seen, in order, and the POST can be held.
 */
const { requests, transport, signXdr, pinned } = vi.hoisted(() => ({
  requests: [] as string[],
  transport: { held: null as Promise<void> | null },
  signXdr: vi.fn(),
  pinned: { issuer: null as string | null },
}));

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  class Server extends actual.Horizon.Server {
    constructor(url: string, opts?: ConstructorParameters<typeof actual.Horizon.Server>[1]) {
      super(url, opts);
      const seen = (method: string, address: string) => requests.push(`${method} ${new URL(address).pathname}`);
      (this as unknown as { httpClient: unknown }).httpClient = {
        get: async (address: string) => {
          seen('GET', address);
          const id = new URL(address).pathname.split('/').pop();
          return { data: { id, account_id: id, sequence: '1', balances: [], data_attr: {}, _links: {} } };
        },
        post: async (address: string) => {
          seen('POST', address);
          if (transport.held) await transport.held;
          return { data: { hash: 'accepted' } };
        },
      };
    }
  }
  return { ...actual, Horizon: { ...actual.Horizon, Server } };
});
vi.mock('../stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({ signXdr }) } }));
vi.mock('@/lib/wallet/rigWallet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/wallet/rigWallet')>()),
  rigWalletInUse: () => true,
}));
vi.mock('@/config/studioUsdc', () => ({
  get STUDIO_USDC_ISSUER() {
    return pinned.issuer;
  },
}));

import { approveConversion } from './usdcConversion';
import { sendPreparedXlm } from './xlm';

const PASSPHRASE: string = Networks.TESTNET;
const HORIZON = 'http://127.0.0.1:8000';
const ownerKeys = Keypair.random();
const owner = ownerKeys.publicKey();
const issuer = Keypair.random().publicKey();
const distribution = Keypair.random().publicKey();
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const MAX_TIME = NOW / 1000 + 30;
const VALID_UNTIL = new Date(MAX_TIME * 1000).toISOString();

function conversion() {
  const tx = new TransactionBuilder(new Account(owner, '41'), { fee: '100', networkPassphrase: PASSPHRASE })
    .addOperation(Operation.pathPaymentStrictReceive({ destination: owner, sendAsset: new Asset('USDC', issuer), sendMax: '1.206', destAsset: Asset.native(), destAmount: '6', path: [] }))
    .setTimebounds(0, MAX_TIME)
    .build();
  return { xdr: tx.toXDR(), hash: tx.hash().toString('hex') };
}
function deposit() {
  const tx = new TransactionBuilder(new Account(owner, '42'), { fee: '100', networkPassphrase: PASSPHRASE })
    .addOperation(Operation.payment({ destination: distribution, asset: Asset.native(), amount: '6' }))
    .addMemo(Memo.text('NG-ABCDEFGHIJ'))
    .setTimebounds(0, MAX_TIME)
    .build();
  return { xdr: tx.toXDR(), hash: tx.hash().toString('hex') };
}
const signed = async (xdr: string) => {
  const tx = TransactionBuilder.fromXDR(xdr, PASSPHRASE);
  tx.sign(ownerKeys);
  return tx.toXDR();
};
/** Lets everything that can run without the held POST run: many turns of the microtask queue and one of the timers. */
const settle = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
};

describe('what reaches Horizon when a signed transaction is submitted', () => {
  let release: () => void;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    requests.length = 0;
    pinned.issuer = issuer;
    transport.held = new Promise<void>((resolve) => (release = resolve));
    signXdr.mockReset().mockImplementation(signed);
  });
  afterEach(() => {
    release();
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("(control) the SDK's default: for a transaction without a memo it loads the destination account before the POST, and this harness sees it", async () => {
    const tx = TransactionBuilder.fromXDR(await signed(conversion().xdr), PASSPHRASE);
    const pending = new Horizon.Server(HORIZON, { allowHttp: true }).submitTransaction(tx);
    await settle();
    expect(requests).toEqual([`GET /accounts/${owner}`, 'POST /transactions']);
    release();
    await pending;
  });

  it('the conversion: a submit whose transport is delayed makes no account request first; the POST is the only request', async () => {
    const built = conversion();
    const prepared = { xdr: built.xdr, networkPassphrase: PASSPHRASE, horizonUrl: HORIZON };
    const expected = { owner, networkPassphrase: PASSPHRASE, destAtomic: '60000000', sendMaxAtomic: '12060000', networkFeeAtomic: '100', attemptId: 'att_1', txHash: built.hash, validUntil: VALID_UNTIL, simulated: true, submitTo: HORIZON };
    const recheck = vi.fn(async () => {
      expect(requests, 'nothing reaches Horizon before the server was asked again').toEqual([]);
      return { ...prepared, attempt: { id: 'att_1', txHash: built.hash } };
    });
    const pending = approveConversion(prepared, expected, { recheck });
    await settle();
    // The transport has not answered yet: the POST is out, and nothing was asked of Horizon before it.
    expect(requests).toEqual(['POST /transactions']);
    release();
    expect(await pending).toEqual({ hash: built.hash, submitted: 'accepted' });
    expect(requests).toEqual(['POST /transactions']);
  });

  it('the deposit (sendPreparedXlm): it carries a memo, so the SDK loads no account either; the POST is the only request', async () => {
    const built = deposit();
    const prepared = { attempt: { txHash: built.hash, validUntil: VALID_UNTIL }, xdr: built.xdr, networkPassphrase: PASSPHRASE, horizonUrl: HORIZON, deposit: { networkFeeAtomic: '100' } };
    const expected = { sourcePublicKey: owner, destination: distribution, amount: '6', memo: 'NG-ABCDEFGHIJ', networkPassphrase: PASSPHRASE };
    const askServerAgain = vi.fn(async () => {
      expect(requests, 'nothing reaches Horizon before the server was asked again').toEqual([]);
    });
    const pending = sendPreparedXlm(prepared, expected, { askServerAgain });
    await settle();
    expect(requests).toEqual(['POST /transactions']);
    release();
    expect((await pending).hash).toBe(built.hash);
    expect(requests).toEqual(['POST /transactions']);
  });
});
