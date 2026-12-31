// @vitest-environment node
// Stellar key operations need Node's Uint8Array, so this file runs in the node environment.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Account, Asset, FeeBumpTransaction, Keypair, Networks, NotFoundError, Operation, TransactionBuilder, type Transaction } from '@stellar/stellar-sdk';

const { serverCtor, loadAccount, submitTransaction, lookUp, signXdr, build } = vi.hoisted(() => ({
  serverCtor: vi.fn(),
  loadAccount: vi.fn(),
  submitTransaction: vi.fn(),
  lookUp: vi.fn(),
  signXdr: vi.fn(),
  build: { issuer: null as string | null, passphrase: '' },
}));

vi.mock('@stellar/stellar-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@stellar/stellar-sdk')>();
  class Server {
    constructor(url: string, opts: unknown) {
      serverCtor(url, opts);
    }
    loadAccount = loadAccount;
    submitTransaction = submitTransaction;
    transactions = () => ({ transaction: (hash: string) => ({ call: () => lookUp(hash) }) });
  }
  return { ...actual, Horizon: { ...actual.Horizon, Server } };
});
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({ signXdr }) } }));
vi.mock('@/lib/wallet/signature', async (importOriginal) =>
  (await import('@/test/signedElsewhere')).recordingLooks(await importOriginal<typeof import('@/lib/wallet/signature')>()),
);
vi.mock('@/config/studioUsdc', () => ({
  get STUDIO_USDC_ISSUER() {
    return build.issuer;
  },
}));
vi.mock('@/config/stellar', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/config/stellar')>()),
  get NETWORK_PASSPHRASE() {
    return build.passphrase;
  },
}));

import { canOpenUsdcLine, openUsdcLine, UsdcLineError, type LineRequest, type LineStage } from './usdcLine';
import { SignNotWantedError } from '@/lib/wallet/signNotWanted';
import { WALLET_MESSAGES, WalletProblemError, wrongNetworkProblem, type WalletProblemKind } from '@/lib/wallet/walletProblems';
import { onBalanceChange } from '@/lib/walletBalance';
import { expectNothingSignedIn, looks, signedForPublic } from '@/test/signedElsewhere';

const NOW = Date.parse('2026-12-28T20:00:00.000Z');
const SIMULATOR = 'http://127.0.0.1:8000';
const TESTNET = 'https://horizon-testnet.stellar.org';
const ownerKeys = Keypair.random();
const owner = ownerKeys.publicKey();
const otherKeys = Keypair.random();
const issuer = Keypair.random().publicKey();
const otherIssuer = Keypair.random().publicKey();
const XLM_STILL_WORKS = 'You can still take the gift as XLM.';

const native = (over = {}) => ({ asset_type: 'native', balance: '100.0000000', buying_liabilities: '0.0000000', selling_liabilities: '0.0000000', ...over });
const line = (over = {}) => ({ asset_type: 'credit_alphanum4', asset_code: 'USDC', asset_issuer: issuer, balance: '0.0000000', limit: '922337203685.4775807', ...over });
const account = (over = {}) => ({ sequenceNumber: () => '41', subentry_count: 0, num_sponsoring: 0, num_sponsored: 0, balances: [native()], ...over });
const withLine = () => account({ subentry_count: 1, balances: [line(), native()] });

const parse = (xdr: string) => TransactionBuilder.fromXDR(xdr, Networks.TESTNET) as Transaction;
/** A wallet that asks the page first, as the wallet layer does, and signs with these keys. */
const signsWith = (...keys: Keypair[]) => async (xdr: string, _account: string, mayAsk: () => boolean) => {
  if (!mayAsk()) throw new SignNotWantedError();
  const tx = parse(xdr);
  tx.sign(...keys);
  return tx.toXDR();
};
const notInLedger = () => Promise.reject(new NotFoundError('Not Found', { response: { status: 404 } } as never));
const refusal = (transaction: string, operations?: string[]) => ({ response: { status: 400, data: { extras: { result_codes: { transaction, operations } } } } });

const announced = vi.fn();
let stopListening = () => {};
let here = true;
let stages: LineStage[] = [];
const open = (over: Partial<LineRequest> = {}) =>
  openUsdcLine({ owner, issuer, network: 'simulated', ...over }, { mayAsk: () => here, onStage: (stage) => stages.push(stage) });
/** How it ended, with the clock run as far as it needs. */
async function ending(run: Promise<void>, ms = 0): Promise<UsdcLineError | 'open'> {
  const end = run.then(() => 'open' as const, (error) => error as UsdcLineError);
  await vi.advanceTimersByTimeAsync(ms);
  const got = await end;
  if (got !== 'open') expect(got).toBeInstanceOf(UsdcLineError);
  return got;
}
const problemOf = async (run: Promise<void>, ms = 0) => {
  const got = await ending(run, ms);
  return got === 'open' ? got : got.problem;
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubEnv('VITE_HORIZON_URL', SIMULATOR);
  build.issuer = issuer;
  build.passphrase = Networks.TESTNET;
  here = true;
  stages = [];
  looks.length = 0;
  loadAccount.mockImplementation(async () => account());
  signXdr.mockImplementation(signsWith(ownerKeys));
  submitTransaction.mockResolvedValue({ successful: true });
  lookUp.mockImplementation(notInLedger);
  stopListening = onBalanceChange(owner, announced);
});
afterEach(() => {
  stopListening();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

describe('where a USDC line may be opened', () => {
  it.each<[string, Partial<LineRequest>, string, boolean]>([
    ['the simulator on this computer', { network: 'simulated' }, SIMULATOR, true],
    ['Horizon Testnet, the address this browser uses unless told otherwise', { network: 'testnet' }, '', true],
    ['Horizon Testnet, named', { network: 'testnet' }, TESTNET + '/', true],
    ['a simulated answer in a browser that submits to Testnet', { network: 'simulated' }, TESTNET, false],
    ['a Testnet answer in a browser that submits to the simulator', { network: 'testnet' }, SIMULATOR, false],
    ['the public network', { network: 'testnet' }, 'https://horizon.stellar.org', false],
    ['an address that merely looks like Testnet', { network: 'testnet' }, 'https://horizon-testnet.stellar.org.example.com', false],
    ['an address this app refuses', { network: 'simulated' }, 'http://192.0.2.1:8000', false],
    ['an answer that names no ledger', { network: undefined }, SIMULATOR, false],
    ['another issuer than the build pins', { issuer: otherIssuer }, SIMULATOR, false],
    ['an answer without an issuer', { issuer: '' }, SIMULATOR, false],
  ])('%s', async (_where, over, horizon, offered) => {
    vi.stubEnv('VITE_HORIZON_URL', horizon);
    const request = { issuer, network: 'simulated' as const, ...over };
    expect(canOpenUsdcLine(request.issuer, request.network)).toBe(offered);
    const got = await ending(open(over));
    if (offered) return expect(got).toBe('open');
    // Asked for all the same, it reads nothing, asks nobody and sends nothing.
    expect(got).toMatchObject({ problem: 'not_here', message: expect.stringContaining(XLM_STILL_WORKS) });
    for (const nothing of [serverCtor, loadAccount, signXdr, submitTransaction, announced]) expect(nothing).not.toHaveBeenCalled();
  });

  it('nowhere when the build pins no issuer, or is set to the public network', async () => {
    build.issuer = null;
    expect(canOpenUsdcLine(issuer, 'simulated')).toBe(false);
    build.issuer = issuer;
    build.passphrase = Networks.PUBLIC;
    expect(canOpenUsdcLine(issuer, 'simulated')).toBe(false);
    expect(await problemOf(open())).toBe('not_here');
    expect(signXdr).not.toHaveBeenCalled();
  });
});

describe('the change the wallet is asked to sign', () => {
  it('is one ordinary transaction with one operation: a line for the pinned USDC, for two minutes, with a small fee and no memo', async () => {
    expect(await ending(open())).toBe('open');
    expect(serverCtor).toHaveBeenCalledWith(SIMULATOR, { allowHttp: true });
    expect(loadAccount).toHaveBeenCalledWith(owner);

    expect(signXdr).toHaveBeenCalledTimes(1);
    const [xdr, asked] = signXdr.mock.calls[0];
    expect(asked).toBe(owner);
    const tx = parse(xdr);
    expect(tx).not.toBeInstanceOf(FeeBumpTransaction);
    expect(tx.source).toBe(owner);
    expect(tx.sequence).toBe('42'); // the sequence read just now, and one
    expect(tx.memo.type).toBe('none');
    expect(tx.signatures).toHaveLength(0);
    expect(tx.timeBounds).toEqual({ minTime: '0', maxTime: String(NOW / 1000 + 120) });
    expect(Number(tx.fee)).toBeGreaterThan(0);
    expect(Number(tx.fee)).toBeLessThanOrEqual(10_000);
    expect(tx.operations).toHaveLength(1);
    const [op] = tx.operations;
    if (op.type !== 'changeTrust') throw new Error(op.type);
    expect(op.source).toBeUndefined();
    expect(op.line).toBeInstanceOf(Asset);
    expect([(op.line as Asset).getCode(), (op.line as Asset).getIssuer()]).toEqual(['USDC', issuer]);
    expect(Number(op.limit)).toBeGreaterThan(0);

    // What was signed is what is submitted, once; then whoever shows this wallet's balance reads it again.
    expect(submitTransaction).toHaveBeenCalledTimes(1);
    expect(submitTransaction.mock.calls[0][0].hash()).toEqual(tx.hash());
    expect(submitTransaction.mock.calls[0][0].signatures).toHaveLength(1);
    expect(announced).toHaveBeenCalledTimes(1);
    expect(stages).toEqual(['checking', 'approving', 'submitting']);
  });

  it('goes to Horizon Testnet itself, over https only, when the answer is about Stellar Testnet', async () => {
    vi.stubEnv('VITE_HORIZON_URL', '');
    expect(await ending(open({ network: 'testnet' }))).toBe('open');
    expect(serverCtor).toHaveBeenCalledWith(TESTNET, { allowHttp: false });
  });
});

describe('before the wallet is asked', () => {
  afterEach(() => {
    expect(signXdr).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('a line that is there already needs no signature: the wallet can hold USDC', async () => {
    loadAccount.mockResolvedValue(withLine());
    expect(await ending(open())).toBe('open');
    expect(announced).toHaveBeenCalledTimes(1);
  });

  it('says so when Stellar cannot be read, or says nothing for ten seconds', async () => {
    loadAccount.mockRejectedValueOnce(new Error('Network Error'));
    const failed = await ending(open());
    expect(failed).toMatchObject({ problem: 'no_answer', message: `Stellar did not answer, so your wallet was not asked. Try again in a moment. ${XLM_STILL_WORKS}` });
    loadAccount.mockReturnValueOnce(new Promise(() => {}));
    expect(await problemOf(open(), 10_000)).toBe('no_answer');
  });

  it('says so when Stellar has no account for the wallet', async () => {
    loadAccount.mockImplementation(notInLedger);
    expect(await ending(open())).toMatchObject({ problem: 'no_account', message: expect.stringContaining('Stellar has no account for this wallet yet') });
  });

  it.each<[string, object]>([
    ['one stroop short of the reserve and the fee', { balances: [native({ balance: '1.5000999' })] }],
    ['with three entries of its own', { subentry_count: 3, balances: [native({ balance: '3.0000999' })] }],
    ['sponsoring two entries, with one of its own sponsored', { num_sponsoring: 2, num_sponsored: 1, balances: [native({ balance: '2.0000999' })] }],
    ['with XLM promised to an open offer', { balances: [native({ balance: '51.5000999', selling_liabilities: '50.0000000' })] }],
    ['with less than it must keep already', { balances: [native({ balance: '0.9000000' })] }],
  ])('refuses when the free XLM does not cover it: %s', async (_how, over) => {
    loadAccount.mockResolvedValue(account(over));
    const got = await ending(open());
    expect(got).toMatchObject({ problem: 'not_enough_xlm', message: expect.stringContaining('needs 0.5001 XLM free: 0.5 XLM that Stellar keeps locked as a reserve, and the network fee') });
    expect((got as UsdcLineError).message).toContain(XLM_STILL_WORKS);
  });

  it('asks nothing for a page that was left, before the reading or during it', async () => {
    here = false;
    expect(await problemOf(open())).toBe('left');
    expect(loadAccount).not.toHaveBeenCalled();
    here = true;
    loadAccount.mockImplementation(async () => {
      here = false;
      return account();
    });
    expect(await problemOf(open())).toBe('left');
  });
});

describe('the reserve, to the stroop', () => {
  it.each<[string, object]>([
    ['nothing else held', { balances: [native({ balance: '1.5001000' })] }],
    ['three entries', { subentry_count: 3, balances: [native({ balance: '3.0001000' })] }],
    ['sponsoring', { num_sponsoring: 2, num_sponsored: 1, balances: [native({ balance: '2.0001000' })] }],
    ['an open offer', { balances: [native({ balance: '51.5001000', selling_liabilities: '50.0000000' })] }],
    ['USDC of another issuer is not this line', { subentry_count: 1, balances: [line({ asset_issuer: otherIssuer }), native({ balance: '2.0001000' })] }],
  ])('exactly enough is enough: %s', async (_how, over) => {
    loadAccount.mockResolvedValue(account(over));
    expect(await ending(open())).toBe('open');
    expect(signXdr).toHaveBeenCalledTimes(1);
  });
});

describe('the wallet', () => {
  it('is asked only while the page still wants it and the time limit leaves room, both looked at right before its prompt', async () => {
    let mayAsk = () => true;
    let answer = (_xdr: string) => {};
    signXdr.mockImplementation((_xdr: string, _account: string, ask: () => boolean) => {
      mayAsk = ask;
      return new Promise<string>((resolve) => (answer = resolve));
    });
    const run = open();
    await vi.advanceTimersByTimeAsync(0);
    expect(mayAsk()).toBe(true);
    here = false;
    expect(mayAsk()).toBe(false);
    here = true;
    vi.setSystemTime(NOW + 117_999);
    expect(mayAsk()).toBe(true);
    vi.setSystemTime(NOW + 118_000);
    expect(mayAsk()).toBe(false); // the last two seconds
    answer('nothing');
    expect(await problemOf(run)).toBe('wrong_answer');
  });

  it('was not asked: the page was left, or the time ran out before its prompt opened', async () => {
    signXdr.mockImplementation((xdr: string, asked: string, mayAsk: () => boolean) => {
      here = false;
      return signsWith(ownerKeys)(xdr, asked, mayAsk);
    });
    expect(await problemOf(open())).toBe('left');
    here = true;
    signXdr.mockImplementation((xdr: string, asked: string, mayAsk: () => boolean) => {
      vi.setSystemTime(NOW + 119_000);
      return signsWith(ownerKeys)(xdr, asked, mayAsk);
    });
    expect(await ending(open())).toMatchObject({ problem: 'too_late', message: expect.stringContaining('NovaGift sent nothing') });
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  const problem = (kind: WalletProblemKind, message: string) => new WalletProblemError({ kind, message });
  it.each<[string, unknown, string]>([
    ['declined', problem('rejected', WALLET_MESSAGES.rejected), WALLET_MESSAGES.rejected],
    ['declined, in a wallet app\'s own words', 'User declined access', WALLET_MESSAGES.rejected],
    ['closed its window at the time limit', problem('expired', WALLET_MESSAGES.expired), WALLET_MESSAGES.expired],
    ['never answered', problem('no_answer', WALLET_MESSAGES.no_answer), WALLET_MESSAGES.no_answer],
    ['is on another network', problem('wrong_network', wrongNetworkProblem('Mainnet').message), 'Your wallet is set to Mainnet'],
    ['changed its account', problem('account_changed', 'The Studio session changed.'), 'Your wallet is using another account than'],
    ['failed in a way of its own', new Error('boom'), 'Your wallet could not sign the change, so NovaGift sent nothing.'],
  ])('%s: said in plain words, with nothing sent', async (_what, error, said) => {
    signXdr.mockRejectedValue(error);
    const got = (await ending(open())) as UsdcLineError;
    expect(got.problem).toBe('wallet');
    expect(got.message).toContain(said);
    expect(got.message).toContain(XLM_STILL_WORKS);
    expect(got.message).not.toMatch(/Studio|event|boom/);
    expect(submitTransaction).not.toHaveBeenCalled();
    expect(announced).not.toHaveBeenCalled();
  });

  const resign = (change: (tx: Transaction) => { toXDR: () => string }) => async (xdr: string) => change(parse(xdr)).toXDR();
  it.each<[string, (xdr: string) => Promise<unknown>, string]>([
    ['something that is not a transaction', async () => 'AAAA', 'wrong_answer'],
    ['nothing', async () => undefined, 'wrong_answer'],
    [
      'another transaction',
      resign(() => {
        const other = new TransactionBuilder(new Account(owner, '41'), { fee: '1000', networkPassphrase: Networks.TESTNET })
          .addOperation(Operation.changeTrust({ asset: new Asset('USDC', otherIssuer) }))
          .setTimeout(120)
          .build();
        other.sign(ownerKeys);
        return other;
      }),
      'wrong_answer',
    ],
    [
      'the change inside a fee bump',
      resign((tx) => {
        tx.sign(ownerKeys);
        const bump = TransactionBuilder.buildFeeBumpTransaction(ownerKeys, '2000', tx, Networks.TESTNET);
        bump.sign(ownerKeys);
        return bump;
      }),
      'wrong_answer',
    ],
    ['a second signature beside the owner\'s', signsWith(ownerKeys, otherKeys) as never, 'wrong_answer'],
    ['the signature of another account', signsWith(otherKeys) as never, 'wrong_account'],
    ['no signature at all', resign((tx) => tx), 'wrong_account'],
  ])('answers with %s: not submitted', async (_what, answers, expected) => {
    signXdr.mockImplementation((xdr: string, asked: string, mayAsk: () => boolean) => (answers as (...args: unknown[]) => Promise<unknown>)(xdr, asked, mayAsk));
    const got = (await ending(open())) as UsdcLineError;
    expect(got.problem).toBe(expected);
    expect(got.message).toContain('NovaGift did not send it');
    expect(got.message).toContain(XLM_STILL_WORKS);
    expect(submitTransaction).not.toHaveBeenCalled();
  });
});

describe("the owner's signature for the public network", () => {
  it('is not submitted, and the page says that it is the network, not the account', async () => {
    let signed = '';
    signXdr.mockImplementation(async (xdr: string) => (signed = signedForPublic(xdr, ownerKeys)));
    const got = (await ending(open())) as UsdcLineError;
    // As when the wallet layer finds the wallet on another network before it asks.
    expect(got).toMatchObject({ problem: 'wallet', message: `${wrongNetworkProblem('PUBLIC', true).message} ${XLM_STILL_WORKS}`, hash: null });
    expect(looks, 'only after ours was refused').toEqual(['ours', 'public']);
    expectNothingSignedIn(got, signed);
    expect(submitTransaction).not.toHaveBeenCalled();
    expect(announced).not.toHaveBeenCalled();
  });

  it('is not asked about when the change is signed as it should be', async () => {
    expect(await ending(open())).toBe('open');
    expect(submitTransaction).toHaveBeenCalledTimes(1);
    expect(looks).toEqual(['ours']);
  });
});

describe('after the wallet signed', () => {
  it('nothing is submitted for a page that was left meanwhile', async () => {
    signXdr.mockImplementation(async (xdr: string, asked: string, mayAsk: () => boolean) => {
      const signed = await signsWith(ownerKeys)(xdr, asked, mayAsk);
      here = false;
      return signed;
    });
    expect(await problemOf(open())).toBe('left');
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('nothing is submitted in the last two seconds before the time limit', async () => {
    signXdr.mockImplementation(async (xdr: string, asked: string, mayAsk: () => boolean) => {
      const signed = await signsWith(ownerKeys)(xdr, asked, mayAsk);
      vi.setSystemTime(NOW + 118_000);
      return signed;
    });
    expect(await problemOf(open())).toBe('too_late');
    expect(submitTransaction).not.toHaveBeenCalled();
  });
});

describe('what Stellar answers', () => {
  // Whatever the answer, the change is submitted once.
  afterEach(() => expect(submitTransaction).toHaveBeenCalledTimes(1));

  it.each([
    ['tx_failed', ['op_low_reserve']],
    ['tx_insufficient_balance', undefined],
  ])('refused for the reserve (%s): the sentence names what is needed', async (transaction, operations) => {
    submitTransaction.mockRejectedValue(refusal(transaction, operations));
    expect(await ending(open())).toMatchObject({ problem: 'not_enough_xlm', message: `Stellar did not accept the change: this wallet needs 0.5001 XLM free: 0.5 XLM that Stellar keeps locked as a reserve, and the network fee. ${XLM_STILL_WORKS}` });
  });

  it('refused for another reason: said so, unless the line is there after all', async () => {
    submitTransaction.mockRejectedValue(refusal('tx_failed', ['op_no_issuer']));
    expect(await ending(open())).toMatchObject({ problem: 'refused', message: expect.stringContaining('Stellar did not accept the change') });
    expect(announced).not.toHaveBeenCalled();
    submitTransaction.mockClear();
    loadAccount.mockResolvedValueOnce(account()).mockResolvedValue(withLine()); // opened from another tab meanwhile
    expect(await ending(open())).toBe('open');
    expect(announced).toHaveBeenCalledTimes(1);
  });

  it('too late for the ledger although this device saw time left: the sentence names the clock, which "try again" alone would never put right', async () => {
    submitTransaction.mockRejectedValue(refusal('tx_too_late'));
    expect(await ending(open())).toMatchObject({
      problem: 'refused',
      message: `For Stellar, the two minutes for this change were already over, so it was not accepted. If your wallet signed quickly, this device's clock may be behind: set it to the right time, then try again. ${XLM_STILL_WORKS}`,
    });
  });

  // An earlier press ended without an answer, and its change took the sequence number of this one.
  it('a sequence number that is used already is no refusal: the earlier change is looked for, and the wallet can hold USDC', async () => {
    submitTransaction.mockRejectedValue(refusal('tx_bad_seq'));
    // Before signing; then a reading that fails, one from before the change, and one that shows it.
    loadAccount.mockResolvedValueOnce(account()).mockRejectedValueOnce(new Error('Network Error')).mockResolvedValueOnce(account()).mockResolvedValue(withLine());
    expect(await ending(open(), 3_000)).toBe('open');
    expect(stages).toEqual(['checking', 'approving', 'submitting', 'looking']);
    expect(announced).toHaveBeenCalledTimes(1);
  });

  it.each<[string, unknown]>([
    ['the sequence number is used already', refusal('tx_bad_seq')],
    ['a refusal that gives no reason', { response: { status: 400, data: {} } }],
  ])('%s, and no line shows in ten looks: it is unconfirmed, and never said that the wallet cannot hold USDC', async (_what, error) => {
    submitTransaction.mockRejectedValue(error);
    const got = (await ending(open(), 27_000)) as UsdcLineError;
    expect(got.problem).toBe('unconfirmed');
    expect(got.message).not.toMatch(/cannot hold|did not accept/);
    expect(got.message).toContain('Stellar is asked first whether the change has arrived');
    expect(lookUp).toHaveBeenCalledTimes(10);
    expect(announced).not.toHaveBeenCalled();
  });

  it.each<[string, object, UsdcLineError['problem'] | 'open', RegExp]>([
    ['the line', withLine(), 'open', /^$/],
    ['no line', account(), 'not_enough_xlm', /this wallet needs 0.5001 XLM free/],
  ])('refused while the account cannot be read: nothing is said about the wallet before a reading answers, here with %s', async (_what, later, expected, says) => {
    submitTransaction.mockRejectedValue(refusal('tx_failed', ['op_low_reserve']));
    const silent = () => Promise.reject(new Error('Network Error'));
    loadAccount.mockResolvedValueOnce(account()).mockImplementationOnce(silent).mockImplementationOnce(silent).mockResolvedValue(later);
    const got = await ending(open(), 3_000);
    expect(got === 'open' ? got : got.problem).toBe(expected);
    if (got !== 'open') expect(got.message).toMatch(says);
    expect(loadAccount).toHaveBeenCalledTimes(4);
  });

  it.each<[string, unknown]>([
    ['a dropped connection', new Error('Network Error')],
    ['a gateway timeout', { response: { status: 504 } }],
    ['a request limit', { response: { status: 429 } }],
  ])('%s is no answer: the ledger is read until the line shows, and the wallet can hold USDC', async (_what, error) => {
    submitTransaction.mockRejectedValue(error);
    loadAccount.mockResolvedValueOnce(account()).mockResolvedValueOnce(account()).mockRejectedValueOnce(new Error('Network Error')).mockResolvedValue(withLine());
    expect(await ending(open(), 6_000)).toBe('open');
    expect(stages).toEqual(['checking', 'approving', 'submitting', 'looking']);
    expect(loadAccount).toHaveBeenCalledTimes(4); // before signing, and three looks 3 seconds apart
    expect(announced).toHaveBeenCalledTimes(1);
  });

  it('a silent server is given 25 seconds, then the ledger is read: by the record of the change itself, too', async () => {
    submitTransaction.mockReturnValue(new Promise(() => {}));
    lookUp.mockResolvedValue({ successful: true });
    const run = ending(open(), 25_000);
    expect(await run).toBe('open');
    const signed = submitTransaction.mock.calls[0][0] as Transaction;
    expect(lookUp).toHaveBeenCalledWith(signed.hash().toString('hex'));
  });

  it('a change that is on the ledger and failed is refused, not waited for', async () => {
    submitTransaction.mockRejectedValue(new Error('Network Error'));
    lookUp.mockResolvedValue({ successful: false });
    expect(await problemOf(open())).toBe('refused');
  });

  it('never confirmed: after ten looks it says so with the hash, and nothing was submitted again', async () => {
    submitTransaction.mockRejectedValue(new Error('Network Error'));
    const got = (await ending(open(), 27_000)) as UsdcLineError;
    expect(got.problem).toBe('unconfirmed');
    expect(got.message).toContain('Stellar has not confirmed it, and NovaGift does not send it again by itself');
    expect(got.message).toContain(XLM_STILL_WORKS);
    expect(got.hash).toBe((submitTransaction.mock.calls[0][0] as Transaction).hash().toString('hex'));
    expect(lookUp).toHaveBeenCalledTimes(10);
    expect(announced).not.toHaveBeenCalled();
  });

  it('stops looking once the page is left', async () => {
    submitTransaction.mockRejectedValue(new Error('Network Error'));
    lookUp.mockImplementation(() => {
      here = false;
      return notInLedger();
    });
    expect(await problemOf(open(), 3_000)).toBe('left');
    expect(lookUp).toHaveBeenCalledTimes(1);
  });
});
