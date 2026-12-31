// @vitest-environment node
// Stellar key operations need Node's Uint8Array, so this file runs in the node environment.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

const { serverCtor, submitTransaction, signXdr, pinned, rig } = vi.hoisted(() => ({
  serverCtor: vi.fn(),
  submitTransaction: vi.fn(),
  signXdr: vi.fn(),
  pinned: { issuer: null as string | null },
  rig: { inUse: true },
}));

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  class Server {
    constructor(url: string, opts: unknown) {
      serverCtor(url, opts);
    }
    submitTransaction = submitTransaction;
  }
  return { ...actual, Horizon: { ...actual.Horizon, Server } };
});
// The wallet is asked through the wallet store, exactly as the deposit asks it (sendPreparedXlm): the store runs the
// page's own mayAsk first and hands it, with the account, to the simulated wallet. signXdr stands in for the store.
vi.mock('../stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({ signXdr }) } }));
vi.mock('@/lib/wallet/signature', async (importOriginal) =>
  (await import('@/test/signedElsewhere')).recordingLooks(await importOriginal<typeof import('@/lib/wallet/signature')>()),
);
vi.mock('@/lib/wallet/rigWallet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/wallet/rigWallet')>()),
  rigWalletInUse: () => rig.inUse,
}));
// The pinned issuer is the build's, never an answer's (config/studioUsdc.ts).
vi.mock('@/config/studioUsdc', () => ({
  get STUDIO_USDC_ISSUER() {
    return pinned.issuer;
  },
}));

import { ApprovalNotSentError, approveConversion, assertBuiltConversion, SUBMIT_MARGIN_MS, type ConversionExpectation, type ConversionSteps } from './usdcConversion';
import * as service from './usdcConversion';
import { ApiError } from '@/lib/api/errors';
import { RigWalletOnlyError } from '@/lib/wallet/rigWallet';
import { SignNotWantedError } from '@/lib/wallet/signNotWanted';
import { WalletProblemError, wrongNetworkProblem } from '@/lib/wallet/walletProblems';
import { expectNothingSignedIn, looks, signedForPublic } from '@/test/signedElsewhere';

const PASSPHRASE: string = Networks.TESTNET;
const HORIZON = 'http://127.0.0.1:8000';
const ownerKeys = Keypair.random();
const owner = ownerKeys.publicKey();
const otherKeys = Keypair.random();
const issuer = Keypair.random().publicKey();
const distribution = Keypair.random().publicKey();
const NOW = Date.parse('2026-12-23T12:00:00.000Z');
const MAX_TIME = NOW / 1000 + 30;
const VALID_UNTIL = new Date(MAX_TIME * 1000).toISOString();

type SwapOver = {
  source?: string;
  opSource?: string;
  destination?: string;
  sendAsset?: Asset;
  sendMax?: string;
  destAsset?: Asset;
  destAmount?: string;
  path?: Asset[];
  memo?: string;
  fee?: string;
  minTime?: number;
  maxTime?: number;
  strictSend?: boolean;
  payment?: boolean;
  second?: boolean;
  passphrase?: string;
  presigned?: Keypair;
  extraSigner?: string;
};

/** The conversion the organizer agreed to: 6 XLM for at most 1.206 USDC, from and to the owner. */
function swap(over: SwapOver = {}) {
  const sendAsset = over.sendAsset ?? new Asset('USDC', issuer);
  const destination = over.destination ?? owner;
  const builder = new TransactionBuilder(new Account(over.source ?? owner, '41'), { fee: over.fee ?? '100', networkPassphrase: over.passphrase ?? PASSPHRASE });
  const common = { source: over.opSource, destination, sendAsset, destAsset: over.destAsset ?? Asset.native(), path: over.path ?? [] };
  builder.addOperation(
    over.payment
      ? Operation.payment({ destination, asset: Asset.native(), amount: '6' })
      : over.strictSend
        ? Operation.pathPaymentStrictSend({ ...common, sendAmount: over.sendMax ?? '1.206', destMin: over.destAmount ?? '6' })
        : Operation.pathPaymentStrictReceive({ ...common, sendMax: over.sendMax ?? '1.206', destAmount: over.destAmount ?? '6' }),
  );
  if (over.second) builder.addOperation(Operation.payment({ destination: distribution, asset: Asset.native(), amount: '1' }));
  if (over.memo) builder.addMemo(Memo.text(over.memo));
  builder.setTimebounds(over.minTime ?? 0, over.maxTime ?? MAX_TIME);
  if (over.extraSigner) builder.setExtraSigners([over.extraSigner]);
  const tx = builder.build();
  if (over.presigned) tx.sign(over.presigned);
  return { xdr: tx.toXDR(), hash: tx.hash().toString('hex') };
}

const good = swap();
const terms = (over: Partial<ConversionExpectation> = {}): ConversionExpectation => ({
  owner,
  networkPassphrase: PASSPHRASE,
  destAtomic: '60000000',
  sendMaxAtomic: '12060000',
  networkFeeAtomic: '100',
  attemptId: 'att_1',
  txHash: good.hash,
  validUntil: VALID_UNTIL,
  simulated: true,
  submitTo: HORIZON,
  ...over,
});
const signable = (built: { xdr: string }, passphrase: string = PASSPHRASE) => ({ xdr: built.xdr, networkPassphrase: passphrase, horizonUrl: HORIZON });
/** What the server answers when it is asked again with the same key: the same bytes, the same hash. */
const sameAgain = (built: { xdr: string; hash: string } = good) => ({ ...signable(built), attempt: { id: 'att_1', txHash: built.hash } });
/** What a wallet returns: the transaction signed by `keys`. */
const signedBy = (...keys: Keypair[]) => async (xdr: string) => {
  const tx = TransactionBuilder.fromXDR(xdr, PASSPHRASE);
  keys.forEach((k) => tx.sign(k));
  return tx.toXDR();
};

let recheck: ReturnType<typeof vi.fn<ConversionSteps['recheck']>>;
const steps = (over: Partial<ConversionSteps> = {}): ConversionSteps => ({ recheck, ...over });
const nothingSigned = () => {
  expect(signXdr, 'the wallet was not asked').not.toHaveBeenCalled();
  expect(recheck, 'the server was not asked again').not.toHaveBeenCalled();
  expect(submitTransaction, 'nothing was submitted').not.toHaveBeenCalled();
};
const nothingSent = () => expect(submitTransaction, 'nothing was submitted').not.toHaveBeenCalled();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  pinned.issuer = issuer;
  rig.inUse = true;
  looks.length = 0;
  serverCtor.mockClear();
  signXdr.mockReset().mockImplementation(signedBy(ownerKeys));
  submitTransaction.mockReset().mockResolvedValue({ hash: good.hash });
  recheck = vi.fn<ConversionSteps['recheck']>(async () => sameAgain());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

// Every item of assertBuiltConversion's list, each refused before the wallet is asked.
describe('the conversion transaction is checked before the wallet is asked: one test for every item of the list', () => {
  it('accepts exactly the agreed conversion, and hands the decoded transaction back', () => {
    expect(assertBuiltConversion(signable(good), terms()).hash().toString('hex')).toBe(good.hash);
  });

  it.each<[string, SwapOver, string]>([
    ['one operation: a second operation beside it', { second: true }, 'shape'],
    ['its type: a strict-send instead of a strict-receive', { strictSend: true }, 'operation type'],
    ['its type: a plain payment', { payment: true }, 'operation type'],
    ['the transaction source: another account', { source: otherKeys.publicKey() }, 'source account'],
    ['the operation source: another account', { opSource: otherKeys.publicKey() }, 'operation source'],
    ['the destination: not the owner', { destination: otherKeys.publicKey() }, 'destination'],
    ['the send asset: USDC of another issuer than the pinned one', { sendAsset: new Asset('USDC', otherKeys.publicKey()) }, 'asset to convert'],
    ['the send asset: another asset of the pinned issuer', { sendAsset: new Asset('USDT', issuer) }, 'asset to convert'],
    ['the send asset: XLM (the reverse direction)', { sendAsset: Asset.native(), destAsset: new Asset('USDC', issuer) }, 'asset to convert'],
    ['sendMax: higher by one stroop', { sendMax: '1.2060001' }, 'maximum to spend'],
    ['sendMax: lower by one stroop', { sendMax: '1.2059999' }, 'maximum to spend'],
    ['the destination asset: not XLM', { destAsset: new Asset('USDC', issuer) }, 'asset to receive'],
    ['destAmount: one stroop less XLM', { destAmount: '5.9999999' }, 'amount to receive'],
    ['destAmount: one stroop more XLM', { destAmount: '6.0000001' }, 'amount to receive'],
    ['the path: through another asset', { path: [new Asset('AQUA', otherKeys.publicKey())] }, 'conversion route'],
    ['the memo: one is set', { memo: 'NG-ABCDEFGHIJ' }, 'memo'],
    ['the fee: higher than stated', { fee: '101' }, 'network fee'],
    ['the fee: lower than stated, by one stroop', { fee: '99' }, 'network fee'],
    ['the fee: none, although the server states none', { fee: '0' }, 'network fee'],
    ["the fee: above the page's own bound of 10,000 stroops, although the server states it", { fee: '10001' }, 'network fee'],
    ['minTime: not 0 (it starts later)', { minTime: NOW / 1000 + 5 }, 'time limit'],
    ["maxTime: one second later than the attempt's validUntil", { maxTime: MAX_TIME + 1 }, 'time limit'],
    ["maxTime: one second earlier than the attempt's validUntil", { maxTime: MAX_TIME - 1 }, 'time limit'],
    ['maxTime: none at all', { maxTime: 0 }, 'time limit'],
    ['a signature already on it', { presigned: otherKeys }, 'signatures'],
    ["another signer asked for beside the owner (extraSigners)", { extraSigner: otherKeys.publicKey() }, 'signatures'],
  ])('%s: the wallet is not asked', async (_what, over, wrong) => {
    const built = swap(over);
    // The terms name this transaction's own hash, so each case is refused for its own reason, not for the hash.
    // Nor because of the fee the server states: it states whatever this one carries, except where the case is about that.
    const stated = over.fee === '10001' || over.fee === '0' ? over.fee : '100';
    const error = await approveConversion(signable(built), terms({ txHash: built.hash, networkFeeAtomic: stated }), steps()).catch((e) => e);
    expect(error.message).toBe(`The conversion NovaGift built has the wrong ${wrong}, so your wallet was not asked. Please try again.`);
    nothingSigned();
  });

  it("the fee: exactly the page's own bound, 10,000 stroops, is accepted when the server states it", () => {
    const built = swap({ fee: '10000' });
    expect(assertBuiltConversion(signable(built), terms({ txHash: built.hash, networkFeeAtomic: '10000' })).fee).toBe('10000');
    expect(() => assertBuiltConversion(signable(built), terms({ txHash: built.hash, networkFeeAtomic: '9999' })), 'and never more than the server states').toThrow('has the wrong network fee');
  });

  it('the hash: not the one the server reserved (attempt.txHash): the wallet is not asked', async () => {
    await expect(approveConversion(signable(good), terms({ txHash: 'e'.repeat(64) }), steps())).rejects.toThrow('has the wrong transaction hash, so your wallet was not asked');
    nothingSigned();
  });

  it('the network: another than this app is set to, and never the public network: the wallet is not asked', async () => {
    const elsewhere = swap({ passphrase: 'Some Other Network' });
    await expect(approveConversion(signable(elsewhere, 'Some Other Network'), terms({ txHash: elsewhere.hash }), steps())).rejects.toThrow('has the wrong network, so your wallet was not asked');
    const live = swap({ passphrase: Networks.PUBLIC });
    await expect(approveConversion(signable(live, Networks.PUBLIC), terms({ txHash: live.hash, networkPassphrase: Networks.PUBLIC }), steps())).rejects.toThrow('has the wrong network, so your wallet was not asked');
    nothingSigned();
  });

  it('the wallet is switched to another network while it is open, and signs for that one: nothing is asked or submitted', async () => {
    signXdr.mockImplementation(async (xdr: string) => {
      const tx = TransactionBuilder.fromXDR(xdr, Networks.PUBLIC);
      tx.sign(ownerKeys);
      return tx.toXDR();
    });
    await expect(approveConversion(signable(good), terms(), steps())).rejects.toThrow();
    expect(signXdr).toHaveBeenCalledTimes(1);
    expect(recheck, 'the server was not asked to confirm it').not.toHaveBeenCalled();
    nothingSent();
  });

  it('text that is not a transaction: the wallet is not asked', async () => {
    await expect(approveConversion(signable({ xdr: 'not-xdr' }), terms(), steps())).rejects.toThrow('has the wrong shape, so your wallet was not asked');
    nothingSigned();
  });

  // The issuer is the build's. What the server says about the issuer is not part of what is checked at all.
  it('the pinned issuer is the only one: the terms carry no issuer, and a build that pins none accepts no conversion', async () => {
    expect(terms()).not.toHaveProperty('issuer');
    const fromElsewhere = swap({ sendAsset: new Asset('USDC', otherKeys.publicKey()) });
    // Even terms that tried to name the transaction's own issuer change nothing.
    const insisting = { ...terms({ txHash: fromElsewhere.hash }), issuer: otherKeys.publicKey() } as ConversionExpectation;
    await expect(approveConversion(signable(fromElsewhere), insisting, steps())).rejects.toThrow('has the wrong asset to convert, so your wallet was not asked');
    pinned.issuer = null;
    await expect(approveConversion(signable(good), terms(), steps())).rejects.toThrow('has the wrong asset to convert, so your wallet was not asked');
    nothingSigned();
  });
});

describe('approveConversion: check, sign only, ask the server again, then submit', () => {
  it('asks the wallet through the store for the checked transaction, then submits the signed one to the loopback Horizon', async () => {
    const stages: string[] = [];
    const mayAsk = vi.fn(() => true);
    const outcome = await approveConversion(signable(good), terms(), steps({ onStage: (s) => stages.push(s), mayAsk }));
    expect(outcome).toEqual({ hash: good.hash, submitted: 'accepted' });
    // The account the transaction was prepared for, and the page's own answer, go to the wallet layer with it.
    expect(signXdr).toHaveBeenCalledWith(good.xdr, owner, expect.any(Function));
    const asked = mayAsk.mock.calls.length;
    expect((signXdr.mock.calls[0][2] as () => boolean)()).toBe(true);
    expect(mayAsk, "the page's own answer").toHaveBeenCalledTimes(asked + 1);
    expect(serverCtor).toHaveBeenCalledWith(HORIZON, { allowHttp: true });
    expect(submitTransaction.mock.calls[0][0].hash().toString('hex')).toBe(good.hash);
    expect(stages).toEqual(['approving', 'verifying', 'submitting']);
  });

  it('that the wallet has answered is said only when it gave something to check', async () => {
    const stages: string[] = [];
    signXdr.mockRejectedValue(new Error('no answer'));
    await expect(approveConversion(signable(good), terms(), steps({ onStage: (s) => stages.push(s) }))).rejects.toThrow();
    expect(stages).toEqual(['approving']);
  });

  // Third review of the prototype, Serious 1: the SDK's memo-required check loads the destination account before
  // the POST, after the page's last check. The conversion has no memo and pays its own source: the check is skipped.
  it('is submitted with skipMemoRequiredCheck, so the SDK reads no account between the last check and the POST', async () => {
    await approveConversion(signable(good), terms(), steps());
    expect(submitTransaction).toHaveBeenCalledTimes(1);
    expect(submitTransaction.mock.calls[0][1]).toEqual({ skipMemoRequiredCheck: true });
  });

  it('the order: the wallet, the account, the server once more, the page once more (without waiting), and only then Stellar', async () => {
    const order: string[] = [];
    signXdr.mockImplementation(async (xdr: string) => {
      order.push('wallet');
      return signedBy(ownerKeys)(xdr);
    });
    recheck.mockImplementation(async () => {
      order.push('server asked again');
      return sameAgain();
    });
    submitTransaction.mockImplementation(async () => {
      order.push('submitted');
      return {};
    });
    const afterWalletAnswer = vi.fn(async () => void order.push('account'));
    const mayAsk = vi.fn(() => {
      order.push('may ask');
      return true;
    });
    await approveConversion(signable(good), terms(), steps({ afterWalletAnswer, mayAsk }));
    expect(order).toEqual(['may ask', 'wallet', 'account', 'may ask', 'server asked again', 'may ask', 'submitted']);
    // Nothing that waits runs after the server's last answer: the account is read once, before it.
    expect(afterWalletAnswer).toHaveBeenCalledTimes(1);
  });

  it('a transaction that fails the check never reaches the wallet', async () => {
    await expect(approveConversion(signable(swap({ sendMax: '2' })), terms(), steps())).rejects.toThrow(/wallet was not asked/);
    nothingSigned();
  });

  it('a signature by another account is never submitted', async () => {
    signXdr.mockImplementation(signedBy(otherKeys));
    const error = await approveConversion(signable(good), terms(), steps()).catch((e) => e);
    expect(error).toBeInstanceOf(WalletProblemError);
    expect(error.problem.kind).toBe('account_changed');
    expect(error.message).toMatch(/^Your wallet signed with a different account than .*, so NovaGift did not submit it\. Switch back to that account/);
    expect(recheck).not.toHaveBeenCalled();
    nothingSent();
  });

  it("the owner's signature for the public network is never submitted, and the page says that it is the network", async () => {
    let signed = '';
    signXdr.mockImplementation(async (xdr: string) => (signed = signedForPublic(xdr, ownerKeys)));
    const error = await approveConversion(signable(good), terms(), steps()).catch((e) => e);
    expect(error).toBeInstanceOf(WalletProblemError);
    expect(error.problem).toEqual(wrongNetworkProblem('PUBLIC', true));
    expect(looks, 'only after ours was refused').toEqual(['ours', 'public']);
    expectNothingSignedIn(error, signed);
    expect(recheck).not.toHaveBeenCalled();
    nothingSent();
  });

  it("the owner's signature for our network is never asked about the public one", async () => {
    await approveConversion(signable(good), terms(), steps());
    expect(submitTransaction).toHaveBeenCalledTimes(1);
    expect(looks).toEqual(['ours']);
  });

  // Only a decline, or a wallet that says that it closed the request unsigned, is evidence that no signature was given. A wallet that never answered may still sign, or have signed.
  it.each<[string, () => unknown, boolean]>([
    ['it signed', () => signXdr.mockImplementation(signedBy(ownerKeys)), true],
    ['it answered something unreadable', () => signXdr.mockResolvedValue(''), true],
    ['it never answered', () => signXdr.mockRejectedValue(new WalletProblemError({ kind: 'no_answer', message: 'Your wallet did not answer.' })), true],
    ['it failed in a way nobody knows', () => signXdr.mockRejectedValue(new Error('something else')), true],
    ['the person declined', () => signXdr.mockRejectedValue('User declined access'), false],
    ['it closed the request unsigned, because its time was over', () => signXdr.mockRejectedValue(new WalletProblemError({ kind: 'expired', message: 'closed' })), false],
  ])('the page is told whether the wallet may have signed: %s', async (_what, answer, maySigned) => {
    answer();
    const afterWalletAnswer = vi.fn(async () => {});
    await approveConversion(signable(good), terms(), steps({ afterWalletAnswer })).catch(() => {});
    expect(afterWalletAnswer.mock.calls).toEqual([[maySigned]]);
  });

  it("a second signature beside the owner's is never submitted", async () => {
    signXdr.mockImplementation(signedBy(ownerKeys, otherKeys));
    await expect(approveConversion(signable(good), terms(), steps())).rejects.toThrow(/so NovaGift did not submit it/);
    nothingSent();
  });

  it('a wallet that returns a different transaction than it was given is never submitted', async () => {
    const dearer = swap({ sendMax: '100' });
    signXdr.mockImplementation(async () => signedBy(ownerKeys)(dearer.xdr));
    await expect(approveConversion(signable(good), terms(), steps())).rejects.toThrow('Your wallet returned a different transaction than the one it was asked to sign, so NovaGift did not submit it.');
    expect(recheck).not.toHaveBeenCalled();
    nothingSent();
  });

  it('a wallet that returns something unreadable is never submitted', async () => {
    signXdr.mockResolvedValue('');
    await expect(approveConversion(signable(good), terms(), steps())).rejects.toThrow(/so NovaGift did not submit it/);
    nothingSent();
  });

  it('declining in the wallet is a wallet problem; the account is still read, and nothing is submitted', async () => {
    signXdr.mockRejectedValue('User declined access');
    const afterWalletAnswer = vi.fn(async () => {});
    const error = await approveConversion(signable(good), terms(), steps({ afterWalletAnswer })).catch((e) => e);
    expect(error).toBeInstanceOf(WalletProblemError);
    expect(error.problem.kind).toBe('rejected');
    expect(afterWalletAnswer).toHaveBeenCalledTimes(1);
    nothingSent();
  });

  // Only a record on the ledger is a verdict, and only the server reads it (confirm). What Horizon answers to a submit
  // is not one, whatever its code: the same conversion may have arrived before, sent by the wallet itself or from
  // another tab, and tx_failed can also mean a signature refused before any ledger.
  it.each<[string, unknown, 'not_taken' | 'unknown']>([
    ['tx_bad_seq', { status: 400, data: { extras: { result_codes: { transaction: 'tx_bad_seq' } } } }, 'not_taken'],
    ['tx_too_late', { status: 400, data: { extras: { result_codes: { transaction: 'tx_too_late' } } } }, 'not_taken'],
    ['tx_failed with op_bad_auth', { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_bad_auth'] } } } }, 'not_taken'],
    ['tx_failed with op_over_source_max', { status: 400, data: { extras: { result_codes: { transaction: 'tx_failed', operations: ['op_over_source_max'] } } } }, 'not_taken'],
    ['a 400 without a code', { status: 400 }, 'not_taken'],
    ['403', { status: 403 }, 'unknown'],
    ['408', { status: 408 }, 'unknown'],
    ['429', { status: 429 }, 'unknown'],
    ['504', { status: 504 }, 'unknown'],
    ['no answer at all', undefined, 'unknown'],
  ])('a submit that is not accepted (%s) is reported without a verdict, and never thrown', async (_what, response, submitted) => {
    submitTransaction.mockRejectedValue(Object.assign(new Error('not accepted'), { response }));
    expect(await approveConversion(signable(good), terms(), steps())).toEqual({ hash: good.hash, submitted });
  });
});

describe('local simulation only: anything else is refused before the wallet is asked', () => {
  it.each<[string, Partial<ConversionExpectation>, string | undefined]>([
    ['the funding answer does not say simulated', { simulated: false }, undefined],
    ['the funding answer names no address', { submitTo: null }, undefined],
    ['the funding answer names a host that is not this machine', { submitTo: 'https://horizon-testnet.stellar.org' }, undefined],
    ['the prepared transaction names another address than the funding answer', {}, 'http://127.0.0.1:8001'],
    ['the prepared transaction names a host that is not this machine', {}, 'http://horizon.example.org'],
  ])('%s', async (_what, over, preparedUrl) => {
    const prepared = preparedUrl ? { ...signable(good), horizonUrl: preparedUrl } : signable(good);
    await expect(approveConversion(prepared, terms(over), steps())).rejects.toThrow(/only on the local simulation on this computer, so your wallet was not asked/);
    nothingSigned();
  });

  it("this browser submits elsewhere (VITE_HORIZON_URL is another address than the server's)", async () => {
    vi.stubEnv('VITE_HORIZON_URL', 'http://127.0.0.1:9999');
    await expect(approveConversion(signable(good), terms(), steps())).rejects.toThrow(/only on the local simulation/);
    nothingSigned();
  });

  it("the wallet in use is not the local rig's test wallet: no wallet at all is asked", async () => {
    rig.inUse = false;
    await expect(approveConversion(signable(good), terms(), steps())).rejects.toBeInstanceOf(RigWalletOnlyError);
    nothingSigned();
  });
});

// A test build's switch, off by default (config/studioUsdcTestnet.ts): the same approval on Stellar Testnet. Still the
// rig's test wallet and no other; one address and no other; and every way of not being exactly that is refused
// before the wallet is asked.
describe("a test build switched to Testnet: Horizon Testnet's own address, the rig's test wallet, and nothing else", () => {
  const CIRCLE = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  const TESTNET = 'https://horizon-testnet.stellar.org';
  const onTestnet = swap({ sendAsset: new Asset('USDC', CIRCLE) });
  const testnetTerms = (over: Partial<ConversionExpectation> = {}) => terms({ simulated: false, submitTo: TESTNET, txHash: onTestnet.hash, ...over });
  const testnetSignable = (horizonUrl: string = TESTNET) => ({ ...signable(onTestnet), horizonUrl });
  const switchOn = () => {
    vi.stubEnv('VITE_STUDIO_USDC_TESTNET_ROUTE', 'true');
    pinned.issuer = CIRCLE;
  };

  beforeEach(() => {
    recheck = vi.fn<ConversionSteps['recheck']>(async () => ({ ...testnetSignable(), attempt: { id: 'att_1', txHash: onTestnet.hash } }));
    submitTransaction.mockReset().mockResolvedValue({ hash: onTestnet.hash });
  });

  it('switched on: signed once by the test wallet, the server asked again, and submitted to Horizon Testnet over https', async () => {
    switchOn();
    await expect(approveConversion(testnetSignable(), testnetTerms(), steps())).resolves.toEqual({ hash: onTestnet.hash, submitted: 'accepted' });
    expect(signXdr).toHaveBeenCalledTimes(1);
    expect(recheck).toHaveBeenCalledTimes(1);
    expect(serverCtor).toHaveBeenCalledWith(TESTNET, { allowHttp: false });
    expect(submitTransaction).toHaveBeenCalledTimes(1);
  });

  it("switched on, and this browser's own setting names Horizon Testnet too: allowed", async () => {
    switchOn();
    vi.stubEnv('VITE_HORIZON_URL', 'https://horizon-testnet.stellar.org/');
    await expect(approveConversion(testnetSignable(), testnetTerms(), steps())).resolves.toMatchObject({ submitted: 'accepted' });
    expect(serverCtor).toHaveBeenCalledWith(TESTNET, { allowHttp: false });
  });

  it.each<[string, () => void, Partial<ConversionExpectation>, string | undefined]>([
    ['the switch is not set, as in every ordinary build', () => { pinned.issuer = CIRCLE; }, {}, undefined],
    ['the setting is not exactly true', () => { vi.stubEnv('VITE_STUDIO_USDC_TESTNET_ROUTE', 'TRUE'); pinned.issuer = CIRCLE; }, {}, undefined],
    ['the setting is 1', () => { vi.stubEnv('VITE_STUDIO_USDC_TESTNET_ROUTE', '1'); pinned.issuer = CIRCLE; }, {}, undefined],
    ["another issuer than Circle's is pinned", () => { vi.stubEnv('VITE_STUDIO_USDC_TESTNET_ROUTE', 'true'); }, {}, undefined],
    ['the funding answer names no address', switchOn, { submitTo: null }, undefined],
    ['the funding answer names Mainnet Horizon', switchOn, { submitTo: 'https://horizon.stellar.org' }, undefined],
    ['the funding answer names another https host', switchOn, { submitTo: 'https://horizon-testnet.example.org' }, undefined],
    ['the funding answer names a host that only begins like it', switchOn, { submitTo: 'https://horizon-testnet.stellar.org.example.org' }, undefined],
    ['the funding answer names it over plain http', switchOn, { submitTo: 'http://horizon-testnet.stellar.org' }, undefined],
    ['the funding answer names it with a path', switchOn, { submitTo: 'https://horizon-testnet.stellar.org/other' }, undefined],
    ['the funding answer names it with a port', switchOn, { submitTo: 'https://horizon-testnet.stellar.org:8443' }, undefined],
    ['the funding answer names it with a user name', switchOn, { submitTo: 'https://someone@horizon-testnet.stellar.org' }, undefined],
    ['the funding answer names it with a query', switchOn, { submitTo: 'https://horizon-testnet.stellar.org/?to=elsewhere' }, undefined],
    ['the funding answer names a loopback address', switchOn, { submitTo: HORIZON }, undefined],
    ['the prepared transaction names Mainnet Horizon', switchOn, {}, 'https://horizon.stellar.org'],
    ['the prepared transaction names a loopback address', switchOn, {}, HORIZON],
    ['the prepared transaction names Horizon Testnet with a path', switchOn, {}, 'https://horizon-testnet.stellar.org/other'],
  ])('refused, and no wallet asked: %s', async (_what, arrange, over, preparedUrl) => {
    arrange();
    await expect(approveConversion(testnetSignable(preparedUrl), testnetTerms(over), steps())).rejects.toThrow(/so your wallet was not asked/);
    nothingSigned();
  });

  it("switched on, but this browser would submit elsewhere (VITE_HORIZON_URL is not Horizon Testnet's address)", async () => {
    switchOn();
    vi.stubEnv('VITE_HORIZON_URL', 'http://127.0.0.1:9999');
    await expect(approveConversion(testnetSignable(), testnetTerms(), steps())).rejects.toThrow(/so your wallet was not asked/);
    nothingSigned();
  });

  it("switched on, but the wallet in use is not the rig's test wallet: no wallet at all is asked", async () => {
    switchOn();
    rig.inUse = false;
    await expect(approveConversion(testnetSignable(), testnetTerms(), steps())).rejects.toBeInstanceOf(RigWalletOnlyError);
    nothingSigned();
  });

  it('switched on, an answer that says simulated is held to this machine as before, and never to Testnet', async () => {
    switchOn();
    expect(service.localRouteAddress({ simulated: true, submitTo: HORIZON })).toBe(HORIZON);
    expect(() => service.localRouteAddress({ simulated: true, submitTo: TESTNET })).toThrow(/so your wallet was not asked/);
    await expect(approveConversion(testnetSignable(), testnetTerms({ simulated: true }), steps())).rejects.toThrow(/so your wallet was not asked/);
    nothingSigned();
  });

  it('switched on, the transaction is still checked whole: another issuer than the pinned one is refused before the wallet', async () => {
    switchOn();
    const other = swap({ sendAsset: new Asset('USDC', issuer) });
    await expect(approveConversion({ ...signable(other), horizonUrl: TESTNET }, testnetTerms({ txHash: other.hash }), steps())).rejects.toThrow(/wrong asset to convert/);
    nothingSigned();
  });

  it('says what this test build allows when it refuses, and the ordinary sentence in every other build', () => {
    expect(new service.ConversionIsolationError('not_simulated').message).toMatch(/works only on the local simulation on this computer, so your wallet was not asked/);
    expect(new service.ConversionIsolationError('not_simulated').message, 'true of this copy only: another one pays from USDC on Stellar Testnet').toMatch(/^In this copy of NovaGift, /);
    switchOn();
    expect(new service.ConversionIsolationError('not_testnet').message).toMatch(/In this test build it works only on the local simulation on this computer or on Stellar Testnet with the test wallet, so your wallet was not asked/);
  });
});

// Third review of the prototype, Serious 6, and the base's rule for every wallet request: the page's own answer
// (the wallet, the session and the panel are still the ones this was prepared for) is asked before the wallet.
describe('mayAsk: the page says whether the wallet may still be asked', () => {
  it("the rig's wallet is looked for once more in the turn that asks it: gone by then, no other wallet is asked", async () => {
    const mayAsk = () => {
      rig.inUse = false; // after the first check, right before the wallet
      return true;
    };
    await expect(approveConversion(signable(good), terms(), steps({ mayAsk }))).rejects.toBeInstanceOf(RigWalletOnlyError);
    nothingSigned();
  });

  it('when it says no before the wallet, the wallet is not asked and nothing is submitted', async () => {
    const error = await approveConversion(signable(good), terms(), steps({ mayAsk: () => false })).catch((e) => e);
    expect(error).toBeInstanceOf(ApprovalNotSentError);
    expect([error.reason, error.walletAnswered]).toEqual(['left', false]);
    expect(error.message).toBe('This page was left, or the wallet or the session changed, so your wallet was not asked.');
    nothingSigned();
  });

  it('when the wallet layer says the request is no longer wanted (the account changed while it was preparing), nothing is signed or submitted', async () => {
    signXdr.mockRejectedValue(new SignNotWantedError());
    const error = await approveConversion(signable(good), terms(), steps()).catch((e) => e);
    expect(error).toBeInstanceOf(ApprovalNotSentError);
    expect([error.reason, error.walletAnswered]).toEqual(['left', false]);
    expect(recheck).not.toHaveBeenCalled();
    nothingSent();
  });

  // Review 10, finding 12: a wallet can take its time before it opens its prompt.
  it('the time left is part of it: when the prompt would open in the last two seconds or later, it does not, and that is what is said', async () => {
    let left = 20_000;
    signXdr.mockImplementation(async (xdr: string, _account: string, wanted: () => boolean) => {
      left = SUBMIT_MARGIN_MS; // the wallet was slow to open
      if (!wanted()) throw new SignNotWantedError();
      return signedBy(ownerKeys)(xdr);
    });
    const afterWalletAnswer = vi.fn(async () => {});
    const error = await approveConversion(signable(good), terms(), steps({ msLeft: () => left, afterWalletAnswer })).catch((e) => e);
    expect(error).toBeInstanceOf(ApprovalNotSentError);
    expect([error.reason, error.walletAnswered]).toEqual(['too_late', false]);
    expect(error.message).toBe('Less than 2 seconds are left before the time limit, so your wallet was not asked.');
    expect(afterWalletAnswer, 'nothing was signed').toHaveBeenCalledWith(false);
    expect(recheck).not.toHaveBeenCalled();
    nothingSent();
  });

  it('when it says no after the server answered again, the signature is discarded and nothing is submitted', async () => {
    let asked = 0;
    const mayAsk = () => ++asked < 3; // yes before the wallet and right after it, no at the last moment
    const error = await approveConversion(signable(good), terms(), steps({ mayAsk })).catch((e) => e);
    expect(error).toBeInstanceOf(ApprovalNotSentError);
    expect([error.reason, error.walletAnswered]).toEqual(['left', true]);
    expect(error.message).toBe('This page was left, or the wallet or the session changed, after your wallet answered. NovaGift did not send the conversion (if your wallet sent it by itself, NovaGift finds it on Stellar).');
    expect(recheck).toHaveBeenCalledTimes(1);
    nothingSent();
  });

  it('when it says no as soon as the wallet has answered, the server is not even asked, and nothing is submitted', async () => {
    let asked = 0;
    const error = await approveConversion(signable(good), terms(), steps({ mayAsk: () => ++asked < 2 })).catch((e) => e);
    expect([error.reason, error.walletAnswered]).toEqual(['left', true]);
    expect(recheck).not.toHaveBeenCalled();
    nothingSent();
  });
});

describe('after the wallet answers the server is asked again, and anything but the same transaction discards the signature', () => {
  const notSent = async (run: Promise<unknown>, reason: string) => {
    const error = await run.then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApprovalNotSentError);
    expect([(error as ApprovalNotSentError).reason, (error as ApprovalNotSentError).walletAnswered]).toEqual([reason, true]);
    expect(signXdr).toHaveBeenCalledTimes(1);
    nothingSent();
    return error as ApprovalNotSentError;
  };

  it('another hash', async () => {
    const other = swap({ maxTime: MAX_TIME - 1 });
    recheck.mockResolvedValue({ ...signable(good), attempt: { id: 'att_1', txHash: other.hash } });
    const error = await notSent(approveConversion(signable(good), terms(), steps()), 'another');
    expect(error.message).toBe('NovaGift no longer stands behind the transaction your wallet approved. NovaGift did not send the conversion (if your wallet sent it by itself, NovaGift finds it on Stellar).');
  });

  it('another attempt under the same hash and bytes', async () => {
    recheck.mockResolvedValue({ ...signable(good), attempt: { id: 'att_9', txHash: good.hash } });
    await notSent(approveConversion(signable(good), terms(), steps()), 'another');
  });

  it('other bytes under the same hash', async () => {
    const other = swap({ sendMax: '100' });
    recheck.mockResolvedValue({ ...signable(other), attempt: { id: 'att_1', txHash: good.hash } });
    await notSent(approveConversion(signable(good), terms(), steps()), 'another');
  });

  it('another network or another address for the same bytes', async () => {
    recheck.mockResolvedValueOnce({ ...sameAgain(), networkPassphrase: 'Some Other Network' });
    await notSent(approveConversion(signable(good), terms(), steps()), 'another');
    signXdr.mockClear();
    recheck.mockResolvedValueOnce({ ...sameAgain(), horizonUrl: 'http://127.0.0.1:8001' });
    await notSent(approveConversion(signable(good), terms(), steps()), 'another');
  });

  it('no hash at all in the answer', async () => {
    recheck.mockResolvedValue({ ...signable(good), attempt: { id: 'att_1', txHash: null } });
    await notSent(approveConversion(signable(good), terms(), steps()), 'another');
  });

  it("a refusal: the server's own reason is kept for the page to word", async () => {
    const refusal = new ApiError({ message: 'This quote has expired.', status: 409, code: 'quote_expired' });
    recheck.mockRejectedValue(refusal);
    const error = await notSent(approveConversion(signable(good), terms(), steps()), 'refused');
    expect(error.cause).toBe(refusal);
  });

  it.each([
    ['no answer', new ApiError({ message: 'offline', isNetworkError: true })],
    ['an answer that cannot be read', new Error("NovaGift's answer about the conversion could not be read")],
    ['a server failure', new ApiError({ message: 'oops', status: 500 })],
    ['a session that ended', Object.assign(new Error('sign in'), { code: 'AUTH_REQUIRED' })],
  ])('%s: not confirmed, so nothing is submitted', async (_what, thrown) => {
    recheck.mockRejectedValue(thrown);
    const error = await notSent(approveConversion(signable(good), terms(), steps()), 'unconfirmed');
    expect(error.cause).toBe(thrown);
    expect(error.message).toBe('NovaGift could not confirm that this approval is still good. NovaGift did not send the conversion (if your wallet sent it by itself, NovaGift finds it on Stellar).');
  });

  it('the account check after the wallet answered throws: the server is not even asked, and nothing is submitted', async () => {
    const afterWalletAnswer = vi.fn(async () => {
      throw new Error('account changed');
    });
    await expect(approveConversion(signable(good), terms(), steps({ afterWalletAnswer }))).rejects.toThrow('account changed');
    expect(recheck).not.toHaveBeenCalled();
    nothingSent();
  });
});

describe('the last two seconds before a limit', () => {
  const tooLate = async (run: Promise<unknown>, walletAnswered: boolean) => {
    const error = await run.then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ApprovalNotSentError);
    expect([(error as ApprovalNotSentError).reason, (error as ApprovalNotSentError).walletAnswered]).toEqual(['too_late', walletAnswered]);
    nothingSent();
    return error as ApprovalNotSentError;
  };

  it('the wallet is not asked at all; one millisecond earlier there is still time', async () => {
    vi.setSystemTime(Date.parse(VALID_UNTIL) - SUBMIT_MARGIN_MS);
    const error = await tooLate(approveConversion(signable(good), terms(), steps()), false);
    expect(error.message).toBe('Less than 2 seconds are left before the time limit, so your wallet was not asked.');
    nothingSigned();
    vi.setSystemTime(Date.parse(VALID_UNTIL) - SUBMIT_MARGIN_MS - 1);
    expect((await approveConversion(signable(good), terms(), steps())).submitted).toBe('accepted');
  });

  it('the wallet answers inside them: the answer is discarded without asking the server', async () => {
    signXdr.mockImplementation(async (xdr: string) => {
      vi.setSystemTime(Date.parse(VALID_UNTIL) - 1_000); // the person took 29 seconds
      return signedBy(ownerKeys)(xdr);
    });
    const error = await tooLate(approveConversion(signable(good), terms(), steps()), true);
    expect(error.message).toBe('Less than 2 seconds were left before the time limit when your wallet answered. NovaGift did not send the conversion (if your wallet sent it by itself, NovaGift finds it on Stellar).');
    expect(recheck).not.toHaveBeenCalled();
  });

  it("the server's second answer arrives inside them: nothing is submitted", async () => {
    recheck.mockImplementation(async () => {
      vi.setSystemTime(Date.parse(VALID_UNTIL) - 1_500); // a slow request
      return sameAgain();
    });
    await tooLate(approveConversion(signable(good), terms(), steps()), true);
  });

  it("the time left is the caller's when it has a better clock (the server's)", async () => {
    const msLeft = vi.fn(() => SUBMIT_MARGIN_MS);
    await tooLate(approveConversion(signable(good), terms(), steps({ msLeft })), false);
    expect(signXdr).not.toHaveBeenCalled();
    msLeft.mockReturnValue(SUBMIT_MARGIN_MS + 1);
    expect((await approveConversion(signable(good), terms(), steps({ msLeft }))).submitted).toBe('accepted');
    // Read before the wallet, after its answer, and after the server's: three times.
    expect(msLeft).toHaveBeenCalledTimes(1 + 3);
  });
});

it('the deposit is not approved here any more: it is the deposit hook\'s own path', () => {
  for (const gone of ['approveDeposit', 'assertBuiltDeposit']) expect(service, gone).not.toHaveProperty(gone);
});
