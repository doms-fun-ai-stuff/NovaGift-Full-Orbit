/**
 * Third review of the USDC prototype, Serious 6, "switching networks", for a payment in plain XLM: Freighter signs for
 * whichever network it is set to, whatever the page asks. The real wallet layer (lib/wallet/kit) and the real payment
 * service (services/xlm) on a real transaction; only the extension, the submit and the server are stand-ins. (A
 * conversion is approved in the simulated wallet only, which has one network: usdcConversion.test.ts.) Then the same for
 * a sign-in (lib/auth), with a wallet that cannot be asked which network it signs for.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Account, Asset, Horizon, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

const freighter = vi.hoisted(() => ({ network: { network: 'TESTNET', networkPassphrase: 'Test SDF Network ; September 2015' }, sign: vi.fn() }));
vi.mock('@creit.tech/stellar-wallets-kit', () => ({
  StellarWalletsKit: vi.fn().mockImplementation(() => ({ setWallet: vi.fn(), signTx: freighter.sign })),
  WalletNetwork: { TESTNET: 'Test SDF Network ; September 2015', PUBLIC: 'Public Global Stellar Network ; September 2015' },
  FREIGHTER_ID: 'freighter',
  FreighterModule: vi.fn(),
  AlbedoModule: vi.fn(),
  xBullModule: vi.fn(),
  RabetModule: vi.fn(),
  LobstrModule: vi.fn(),
  HanaModule: vi.fn(),
}));
vi.mock('@stellar/freighter-api', () => ({
  getNetworkDetails: async () => ({ ...freighter.network }),
  getAddress: async () => ({ address: OWNER }),
  isConnected: async () => ({ isConnected: true }),
}));

vi.mock('./signature', async (importOriginal) =>
  (await import('@/test/signedElsewhere')).recordingLooks(await importOriginal<typeof import('@/lib/wallet/signature')>()),
);

import { sendPreparedXlm } from '@/services/xlm';
import { useWalletStore } from '@/stores/useWalletStore';
import { loginWithWallet } from '@/lib/auth';
import { expectNothingSignedIn, looks, signedForPublic } from '@/test/signedElsewhere';
import { classifyWalletError, wrongNetworkProblem } from './walletProblems';

// Stellar key operations need Node's own Uint8Array (jsdom brings another one); the wallet store needs jsdom's storage.
const jsdomUint8Array = globalThis.Uint8Array;
globalThis.Uint8Array = Object.getPrototypeOf(Buffer.prototype).constructor as Uint8ArrayConstructor;
afterAll(() => {
  globalThis.Uint8Array = jsdomUint8Array;
});

const owner = Keypair.random();
const OWNER = owner.publicKey();
const DESTINATION = Keypair.random().publicKey();
const MEMO = 'NG-ABCDEFGHIJ';
const SET_TO = {
  testnet: { network: 'TESTNET', networkPassphrase: Networks.TESTNET },
  public: { network: 'PUBLIC', networkPassphrase: Networks.PUBLIC },
};

const again = vi.fn(async () => {});
const remembered = vi.fn();
const submit = vi.fn(async () => ({ hash: 'as Horizon answers' }));
/** One press: the server's transaction, the wallet, the server again, the submit. */
const pay = () => {
  const tx = new TransactionBuilder(new Account(OWNER, '41'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: DESTINATION, asset: Asset.native(), amount: '6' })).addMemo(Memo.text(MEMO)).setTimeout(120).build();
  return sendPreparedXlm(
    {
      attempt: { txHash: tx.hash().toString('hex'), validUntil: new Date(Number(tx.timeBounds?.maxTime) * 1000).toISOString() },
      xdr: tx.toXDR(), networkPassphrase: Networks.TESTNET, horizonUrl: 'https://horizon-testnet.stellar.org', deposit: { networkFeeAtomic: '100' },
    },
    { sourcePublicKey: OWNER, destination: DESTINATION, amount: '6', memo: MEMO, networkPassphrase: Networks.TESTNET },
    { askServerAgain: again, onSigned: remembered },
  );
};
const nothingWent = () => {
  expect(remembered, 'nothing is remembered as signed').not.toHaveBeenCalled();
  expect(again, 'the server is not asked to confirm it').not.toHaveBeenCalled();
  expect(submit, 'nothing is submitted').not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.clearAllMocks();
  looks.length = 0;
  vi.spyOn(Horizon.Server.prototype, 'submitTransaction').mockImplementation(submit as never);
  freighter.network = SET_TO.testnet;
  // The extension signs for the network it is set to at that moment.
  freighter.sign.mockImplementation(async ({ xdr }: { xdr: string }) => {
    const tx = TransactionBuilder.fromXDR(xdr, freighter.network.networkPassphrase);
    tx.sign(owner);
    return { result: tx.toXDR() };
  });
  useWalletStore.setState({ connected: true, publicKey: OWNER, walletType: 'freighter' });
});

describe('the wallet is switched to another network around a payment', () => {
  it('before its window opens (while the payment was prepared): the window never opens, and the page says which network to go back to', async () => {
    freighter.network = SET_TO.public;
    const refusal = await pay().catch((error) => error);
    expect(classifyWalletError(refusal)).toMatchObject({ kind: 'wrong_network', message: expect.stringMatching(/set to PUBLIC\. Switch it to Testnet.*Nothing was signed/) });
    expect(freighter.sign, 'no window').not.toHaveBeenCalled();
    nothingWent();
  });

  it('while its window is open: a signature for the other network is thrown away', async () => {
    const signs = freighter.sign.getMockImplementation()!;
    freighter.sign.mockImplementationOnce(async (asked) => {
      freighter.network = SET_TO.public;
      return signs(asked);
    });
    const refusal = await pay().catch((error) => error);
    expect(classifyWalletError(refusal)).toEqual(wrongNetworkProblem('PUBLIC', true));
    expect(freighter.sign).toHaveBeenCalledTimes(1);
    nothingWent();
  });

  it('back on Testnet the next press pays once', async () => {
    freighter.network = SET_TO.public;
    await pay().catch(() => {});
    freighter.network = SET_TO.testnet;
    await pay();
    expect([freighter.sign, again, submit].map((step) => step.mock.calls.length)).toEqual([1, 1, 1]);
  });
});

// LOBSTR is not told the network (kit.ts), so what it signed for is only seen in its answer. Signing in is the first
// thing a wallet is asked for: the page looks before the server is sent anything.
describe('a sign-in with a wallet that is not told the network', () => {
  const REFUSED_BY_SERVER = 'The challenge was not signed by the wallet that asked to sign in. Sign with that wallet.';
  const studio = Keypair.random();
  /** The sign-in request as the server makes it (server/src/lib/sep10.ts): its own signature is on it already. */
  const challenge = () => {
    const tx = new TransactionBuilder(new Account(studio.publicKey(), '0'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.manageData({ name: 'localhost auth', value: 'nonce', source: OWNER })).setTimeout(300).build();
    tx.sign(studio);
    return tx.toXDR();
  };
  const signedHere = (xdr: string, keys: Keypair) => {
    const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
    tx.sign(keys);
    return tx.toXDR();
  };
  /** One sign-in: what the wallet last answered, what the server was sent to verify, and how it ended. */
  const signIn = async (answer: (xdr: string) => string, verdict: Response) => {
    let answered = '';
    freighter.sign.mockImplementation(async ({ xdr }: { xdr: string }) => ({ result: (answered = answer(xdr)) }));
    const asked = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      String(url).endsWith('/challenge') ? new Response(JSON.stringify({ xdr: challenge(), networkPassphrase: Networks.TESTNET })) : verdict,
    );
    const end = await loginWithWallet().catch((error) => error);
    const verified = asked.mock.calls.filter(([url]) => String(url).endsWith('/verify')).map(([, init]) => JSON.parse(String(init?.body)).signedXDR);
    return { answered, verified, end, requests: asked.mock.calls.length };
  };
  const refusal = () => new Response(JSON.stringify({ error: 'wrong_signer', message: REFUSED_BY_SERVER }), { status: 401 });
  const said = (['log', 'info', 'debug', 'warn', 'error'] as const).map((level) => [level, vi.fn()] as const);

  beforeEach(async () => {
    useWalletStore.setState({ connected: true, publicKey: OWNER, walletType: 'lobstr' });
    for (const [level, spy] of said) vi.spyOn(console, level).mockImplementation(spy);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('the right account for the public network: the page says that it is the network, and the server is sent nothing', async () => {
    const { answered, verified, end, requests } = await signIn((xdr) => signedForPublic(xdr, owner), refusal());
    expect(classifyWalletError(end)).toEqual(wrongNetworkProblem('PUBLIC', true));
    expect(verified).toEqual([]);
    expect(requests, 'the challenge alone').toBe(1);
    expect(looks, 'only after ours was refused').toEqual(['ours', 'public']);
    expectNothingSignedIn(end, answered);
    for (const [, spy] of said) for (const call of spy.mock.calls) expectNothingSignedIn(call, answered);
  });

  // The first answer was sent, so the page may not say that nothing was: it speaks of this signature.
  it('the first request expired and the wallet signs the next one for the public network: only the first was sent, and the page says no more than that', async () => {
    const sent: string[] = [];
    const expired = new Response(JSON.stringify({ error: 'challenge_expired', message: 'This sign-in request expired. Start signing in again.' }), { status: 401 });
    const { answered, verified, end } = await signIn((xdr) => {
      if (sent.length) return signedForPublic(xdr, owner);
      sent.push(signedHere(xdr, owner));
      return sent[0];
    }, expired);
    expect(freighter.sign).toHaveBeenCalledTimes(2);
    expect(verified).toEqual(sent);
    expect(classifyWalletError(end)?.message).toMatch(/try again\. NovaGift did not send this signature\.$/);
    expectNothingSignedIn(end, answered);
  });

  it('the right account for our network: the server is sent it, as before, and nothing is asked about the public one', async () => {
    const { answered, verified } = await signIn((xdr) => signedHere(xdr, owner), refusal());
    expect(verified).toEqual([answered]);
    expect(looks).toEqual(['ours']);
  });

  it.each<[string, (xdr: string) => string]>([
    ['another account for our network', (xdr) => signedHere(xdr, Keypair.random())],
    ['another account for the public network', (xdr) => signedForPublic(xdr, Keypair.random())],
    ['no signature of the wallet at all', (xdr) => xdr],
    ['something that cannot be read', () => 'not a transaction'],
  ])('%s: the server judges it and its sentence is shown, as before', async (_what, answer) => {
    const { answered, verified, end } = await signIn(answer, refusal());
    expect(verified).toEqual([answered]);
    expect(end.message).toBe(REFUSED_BY_SERVER);
  });
});
