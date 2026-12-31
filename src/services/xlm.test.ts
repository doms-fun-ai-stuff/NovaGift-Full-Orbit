// @vitest-environment node
// Stellar key operations need Node's Uint8Array, so this file runs in the node environment.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Account, Asset, Keypair, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';

const { serverCtor, submitTransaction, signXdr } = vi.hoisted(() => ({
  serverCtor: vi.fn(),
  submitTransaction: vi.fn(),
  signXdr: vi.fn(),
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
vi.mock('../stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({ signXdr }) } }));
vi.mock('@/lib/wallet/signature', async (importOriginal) =>
  (await import('@/test/signedElsewhere')).recordingLooks(await importOriginal<typeof import('@/lib/wallet/signature')>()),
);

import { assertPreparedPayment, PaymentAbandonedError, PaymentSubmitError, PaymentWithheldError, sendPreparedXlm } from './xlm';
import { SignNotWantedError } from '../lib/wallet/signNotWanted';
import { WalletProblemError, wrongNetworkProblem } from '../lib/wallet/walletProblems';
import { expectNothingSignedIn, looks, signedForPublic } from '../test/signedElsewhere';

const sourceKeys = Keypair.random();
const source = sourceKeys.publicKey();
/** What a wallet returns: the transaction signed by `keys`. */
const signedBy = (keys: Keypair) => async (xdr: string) => {
  const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
  tx.sign(keys);
  return tx.toXDR();
};
const destination = Keypair.random().publicKey();
const input = { sourcePublicKey: source, destination, amount: '6', memo: 'NG-ABCDEFGHIJ' };

// Deposit reservation (contract section 5): a transaction the server prepared and reserved is checked, signed, confirmed
// with the server once more and only then submitted. The service requests nothing itself.
describe('a payment the server prepared (sendPreparedXlm)', () => {
  const other = Keypair.random();
  type Over = {
    amount?: string; memo?: string; destination?: string; createAccount?: boolean; asset?: Asset; txSource?: string; opSource?: string; timeout?: number; second?: boolean;
    fee?: string; bounds?: { minTime: number; maxTime: number }; network?: string;
  };
  /** The unsigned transaction as the server would release it; `over` alters one thing. */
  function unsignedXdr(over: Over = {}) {
    const payment = Operation.payment({ destination: over.destination ?? destination, asset: over.asset ?? Asset.native(), amount: over.amount ?? '6', ...(over.opSource ? { source: over.opSource } : {}) });
    const builder = new TransactionBuilder(new Account(over.txSource ?? source, '41'), {
      fee: over.fee ?? '100',
      networkPassphrase: over.network ?? Networks.TESTNET,
      ...(over.bounds ? { timebounds: over.bounds } : {}),
    }).addOperation(over.createAccount ? Operation.createAccount({ destination, startingBalance: '6' }) : payment);
    if (!over.bounds) builder.setTimeout(over.timeout ?? 120);
    if (over.second) builder.addOperation(payment);
    if (over.memo !== '') builder.addMemo(Memo.text(over.memo ?? 'NG-ABCDEFGHIJ'));
    return builder.build().toXDR();
  }
  const hashOf = (xdr: string, network: string = Networks.TESTNET) => TransactionBuilder.fromXDR(xdr, network).hash().toString('hex');
  /** The transaction's own time limit, as the server writes it into the reservation (an ISO time). */
  const limitOf = (xdr: string, network: string = Networks.TESTNET) => {
    const tx = TransactionBuilder.fromXDR(xdr, network);
    return new Date(Number('timeBounds' in tx ? (tx.timeBounds?.maxTime ?? 0) : 0) * 1000).toISOString();
  };
  /** The server's answer: the transaction, the reservation naming its hash and its time limit, and the network fee it states. */
  const prepared = (xdr = unsignedXdr(), horizonUrl = 'https://horizon-testnet.stellar.org', network: string = Networks.TESTNET) => ({
    attempt: { txHash: hashOf(xdr, network), validUntil: limitOf(xdr, network) },
    xdr,
    networkPassphrase: network,
    horizonUrl,
    deposit: { networkFeeAtomic: '100' },
  });
  /** What the page expects: the payment, and the network its funding answer named. */
  const expected = { ...input, networkPassphrase: Networks.TESTNET };
  const stillReserved = () => vi.fn(async () => {});
  let requests: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    looks.length = 0;
    serverCtor.mockClear();
    signXdr.mockReset().mockImplementation(signedBy(sourceKeys));
    submitTransaction.mockReset().mockResolvedValue({ hash: 'abc' });
    // Any request at all would fail the payment and is counted.
    requests = vi.fn(async () => {
      throw new Error('this service must not request anything itself');
    });
    vi.stubGlobal('fetch', requests);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('accepts the transaction that was reserved, and hands it back for signing', () => {
    const answer = prepared();
    expect(assertPreparedPayment(answer, expected).hash().toString('hex')).toBe(answer.attempt.txHash);
  });

  it.each<[string, Over]>([
    ['amount', { amount: '5.9999999' }],
    ['destination', { destination: other.publicKey() }],
    ['memo', { memo: 'NG-OTHEREVENT' }],
    ['missing memo', { memo: '' }],
    ['source account (the transaction is another account\'s)', { txSource: other.publicKey() }],
    ['source account (the payment itself is drawn from another account)', { opSource: other.publicKey() }],
    ['operation type', { createAccount: true }],
    ['shape (a second operation)', { second: true }],
    ['time limit (none at all)', { timeout: 0 }],
  ])('refuses a prepared transaction with the wrong %s before the wallet is asked, and submits nothing', async (_what, over) => {
    const again = stillReserved();
    const onSigned = vi.fn();
    await expect(sendPreparedXlm(prepared(unsignedXdr(over)), expected, { askServerAgain: again, onSigned })).rejects.toThrow(/not signed/);
    expect(signXdr).not.toHaveBeenCalled();
    expect(onSigned).not.toHaveBeenCalled();
    expect(again).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  // Each for its own reason: with a second operation the fee is higher too, which another check would catch.
  it.each<[string, Over]>([
    ['asset', { asset: new Asset('USDC', other.publicKey()) }],
    ['shape', { second: true }],
  ])('refuses a payment with the wrong %s, whatever fee the server states', async (what, over) => {
    const answer = { ...prepared(unsignedXdr(over)), deposit: { networkFeeAtomic: '10000' } };
    await expect(sendPreparedXlm(answer, expected, { askServerAgain: stillReserved() })).rejects.toThrow(`has the wrong ${what}, so it was not signed`);
    expect(signXdr).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('refuses a transaction whose hash is not the reserved one (attempt.txHash), before the wallet is asked', async () => {
    const reservedOne = prepared();
    const answer = { ...reservedOne, attempt: { ...reservedOne.attempt, txHash: hashOf(unsignedXdr({ amount: '6.0000001' })) } };
    const again = stillReserved();
    await expect(sendPreparedXlm(answer, expected, { askServerAgain: again })).rejects.toThrow('does not match its reservation, so it was not signed');
    expect(signXdr).not.toHaveBeenCalled();
    expect(again).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('refuses an answer that holds no readable transaction, before the wallet is asked', async () => {
    const answer = { ...prepared(), xdr: 'not a transaction' };
    await expect(sendPreparedXlm(answer, expected, { askServerAgain: stillReserved() })).rejects.toThrow(/could not be read, so it was not signed/);
    expect(signXdr).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  // Review B1: a fee, a time window and a network the page never agreed to were shown to the wallet.
  const HOUR = 3600;
  const nowSeconds = () => Math.floor(Date.now() / 1000);
  it.each<[string, () => ReturnType<typeof prepared>, RegExp]>([
    ['a network fee of 400 XLM, far above the one NovaGift stated', () => prepared(unsignedXdr({ fee: '4000000000' })), /carries a higher network fee than NovaGift stated, so it was not signed/],
    ['a network fee one stroop above the stated one', () => prepared(unsignedXdr({ fee: '101' })), /carries a higher network fee than NovaGift stated, so it was not signed/],
    ...['10001', '4000000000'].map((fee): [string, () => ReturnType<typeof prepared>, RegExp] => [
      `a network fee of ${fee} stroops for its one operation, which NovaGift states as well`,
      () => ({ ...prepared(unsignedXdr({ fee })), deposit: { networkFeeAtomic: fee } }),
      /carries an unusually high network fee, so it was not signed/,
    ]),
    ['no readable statement of its network fee', () => ({ ...prepared(), deposit: { networkFeeAtomic: 'about 100' } }), /states no readable network fee, so it was not signed/],
    [
      'a start time: it is not valid for another hour',
      () => prepared(unsignedXdr({ bounds: { minTime: nowSeconds() + HOUR, maxTime: nowSeconds() + HOUR + 120 } })),
      /cannot be paid yet \(it starts at a later time\), so it was not signed/,
    ],
    [
      "a time limit ten years away, which is not the reservation's",
      () => {
        const answer = prepared(unsignedXdr({ bounds: { minTime: 0, maxTime: nowSeconds() + 10 * 365 * 24 * HOUR } }));
        return { ...answer, attempt: { ...answer.attempt, validUntil: new Date((nowSeconds() + 120) * 1000).toISOString() } };
      },
      /has another time limit than its reservation, so it was not signed/,
    ],
    [
      'a time limit shorter than the reservation says',
      () => {
        const answer = prepared();
        return { ...answer, attempt: { ...answer.attempt, validUntil: new Date(Date.parse(answer.attempt.validUntil) + 1000).toISOString() } };
      },
      /has another time limit than its reservation, so it was not signed/,
    ],
    ['a reservation whose time limit cannot be read', () => ({ ...prepared(), attempt: { ...prepared().attempt, validUntil: 'soon' } }), /has another time limit than its reservation, so it was not signed/],
    [
      'another Stellar network than the page was told',
      () => prepared(unsignedXdr({ network: Networks.PUBLIC }), 'https://horizon-testnet.stellar.org', Networks.PUBLIC),
      /is for another Stellar network than this page uses, so it was not signed/,
    ],
  ])('refuses a prepared transaction with %s before the wallet is asked, and submits nothing', async (_what, answer, message) => {
    const again = stillReserved();
    const onSigned = vi.fn();
    await expect(sendPreparedXlm(answer(), expected, { askServerAgain: again, onSigned })).rejects.toThrow(message);
    expect(signXdr, 'the wallet is not shown it').not.toHaveBeenCalled();
    expect(onSigned).not.toHaveBeenCalled();
    expect(again).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('accepts a network fee of exactly 10,000 stroops, the most this page shows a wallet', async () => {
    const answer = { ...prepared(unsignedXdr({ fee: '10000' })), deposit: { networkFeeAtomic: '10000' } };
    await expect(sendPreparedXlm(answer, expected, { askServerAgain: stillReserved() })).resolves.toMatchObject({ hash: answer.attempt.txHash });
    expect(signXdr).toHaveBeenCalledTimes(1);
  });

  it('accepts a network fee below the stated one, and a time limit that is exactly the reservation\'s', async () => {
    const answer = { ...prepared(), deposit: { networkFeeAtomic: '200' } };
    await expect(sendPreparedXlm(answer, expected, { askServerAgain: stillReserved() })).resolves.toMatchObject({ hash: answer.attempt.txHash });
    expect(signXdr).toHaveBeenCalledTimes(1);
  });

  it('asks the page, then the wallet, remembers the signed payment, asks the server again and only then submits, in that order', async () => {
    const order: string[] = [];
    const answer = prepared();
    signXdr.mockImplementation(async (xdr: string) => {
      order.push('wallet');
      expect(xdr, 'the wallet signs the reserved transaction as it is').toBe(answer.xdr);
      return signedBy(sourceKeys)(xdr);
    });
    submitTransaction.mockImplementation(async () => {
      order.push('submitted');
      return { hash: answer.attempt.txHash };
    });
    const result = await sendPreparedXlm(answer, expected, {
      mayAsk: () => {
        order.push('page asked');
        return true;
      },
      onStage: (stage) => order.push(stage),
      onSigned: (signed) => {
        order.push('remembered');
        expect(signed.hash).toBe(answer.attempt.txHash);
        // The reserved transaction's own limit: 120 seconds.
        expect(signed.validUntil).toBeGreaterThan(Date.now() + 100_000);
        expect(signed.validUntil).toBeLessThanOrEqual(Date.now() + 121_000);
      },
      askServerAgain: async (signed) => {
        order.push('server asked again');
        expect(signed.hash).toBe(answer.attempt.txHash);
      },
    });
    expect(order).toEqual(['page asked', 'approving', 'wallet', 'remembered', 'server asked again', 'submitting', 'submitted']);
    expect(result).toMatchObject({ hash: answer.attempt.txHash });
    expect(requests, 'nothing is requested by this service').not.toHaveBeenCalled();
  });

  it('nothing is submitted while the server has not answered the second time', async () => {
    let confirm!: () => void;
    const again = vi.fn(() => new Promise<void>((resolve) => (confirm = resolve)));
    const sent = sendPreparedXlm(prepared(), expected, { askServerAgain: again });
    await vi.waitFor(() => expect(again).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(submitTransaction).not.toHaveBeenCalled();
    confirm();
    await sent;
    expect(submitTransaction).toHaveBeenCalledTimes(1);
  });

  it('when the server does not stand behind the transaction any more, the signature is dropped and nothing is submitted', async () => {
    const answer = prepared();
    const refusal = new Error('A payment for this project is already in progress.');
    const stages: string[] = [];
    const error = await sendPreparedXlm(answer, expected, { askServerAgain: () => Promise.reject(refusal), onStage: (stage) => stages.push(stage) }).catch((e) => e);
    expect(error).toBeInstanceOf(PaymentWithheldError);
    expect(error.hash).toBe(answer.attempt.txHash);
    expect(error.reason).toBe(refusal);
    expect(error.message).toBe('A payment for this project is already in progress.');
    expect(stages, 'the page is never told the payment is being submitted').toEqual(['approving']);
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('submits nothing when the caller refuses the signed payment, and does not ask the server again', async () => {
    const again = stillReserved();
    const refuse = vi.fn(() => {
      throw new Error('another payment is pending');
    });
    await expect(sendPreparedXlm(prepared(), expected, { askServerAgain: again, onSigned: refuse })).rejects.toThrow('another payment is pending');
    expect(again).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('refuses to go on when the wallet signed with another account: nothing is remembered, asked or submitted', async () => {
    signXdr.mockImplementation(signedBy(Keypair.random()));
    const again = stillReserved();
    const onSigned = vi.fn();
    await expect(sendPreparedXlm(prepared(), expected, { askServerAgain: again, onSigned })).rejects.toMatchObject({
      problem: { kind: 'account_changed', message: expect.stringMatching(/^Your wallet signed with a different account than G.+, so NovaGift did not submit it\. Switch back to that account in your wallet and try again\.$/) },
    });
    expect(onSigned).not.toHaveBeenCalled();
    expect(again).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('refuses to go on when the right account signed for the public network, and says that it is the network', async () => {
    let signed = '';
    signXdr.mockImplementation(async (xdr: string) => (signed = signedForPublic(xdr, sourceKeys)));
    const again = stillReserved();
    const onSigned = vi.fn();
    const refusal = await sendPreparedXlm(prepared(), expected, { askServerAgain: again, onSigned }).catch((error) => error);
    expect(refusal).toBeInstanceOf(WalletProblemError);
    expect(refusal.problem).toEqual(wrongNetworkProblem('PUBLIC', true));
    expect(looks, 'only after ours was refused').toEqual(['ours', 'public']);
    expectNothingSignedIn(refusal, signed);
    expect(onSigned).not.toHaveBeenCalled();
    expect(again).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('a payment that is signed as it should be is never asked about the public network', async () => {
    await sendPreparedXlm(prepared(), expected, { askServerAgain: stillReserved() });
    expect(submitTransaction).toHaveBeenCalledTimes(1);
    expect(looks).toEqual(['ours']);
  });

  it('when it cannot be told which network was signed for, the payment stops all the same, with the sentence for another account', async () => {
    signXdr.mockImplementation(async (xdr: string) => signedForPublic(xdr, sourceKeys));
    const read = TransactionBuilder.fromXDR.bind(TransactionBuilder);
    let failed = 0;
    const answer = prepared();
    const again = stillReserved();
    const onSigned = vi.fn();
    const unreadable = vi.spyOn(TransactionBuilder, 'fromXDR').mockImplementation((xdr, network) => {
      // The stand-in wallet reads it for the public network as well, to sign it: only the page's second question fails.
      if (network === Networks.PUBLIC && looks.includes('public')) {
        failed += 1;
        throw new Error('XDR Read Error');
      }
      return read(xdr, network);
    });
    try {
      const refusal = await sendPreparedXlm(answer, expected, { askServerAgain: again, onSigned }).catch((error) => error);
      expect(failed).toBe(1);
      expect(refusal).toBeInstanceOf(WalletProblemError);
      expect(refusal.problem).toMatchObject({ kind: 'account_changed', message: expect.stringMatching(/^Your wallet signed with a different account than G.+, so NovaGift did not submit it\./) });
    } finally {
      unreadable.mockRestore();
    }
    expect(onSigned).not.toHaveBeenCalled();
    expect(again).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('another account that signed for the public network is still another account', async () => {
    signXdr.mockImplementation(async (xdr: string) => signedForPublic(xdr, other));
    const again = stillReserved();
    await expect(sendPreparedXlm(prepared(), expected, { askServerAgain: again })).rejects.toMatchObject({ problem: { kind: 'account_changed' } });
    expect(again).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('refuses to go on when the wallet hands back another transaction than the reserved one, even signed by the owner', async () => {
    // The wallet signs a payment of the same kind with one stroop more: its hash is not the reserved one.
    signXdr.mockImplementation(async () => signedBy(sourceKeys)(unsignedXdr({ amount: '6.0000001' })));
    const again = stillReserved();
    const onSigned = vi.fn();
    await expect(sendPreparedXlm(prepared(), expected, { askServerAgain: again, onSigned })).rejects.toThrow('Your wallet signed a different payment than the one NovaGift prepared, so NovaGift did not submit it.');
    expect(onSigned).not.toHaveBeenCalled();
    expect(again).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('a page that has gone is not asked for: no wallet window, no stage, nothing submitted', async () => {
    const onStage = vi.fn();
    const again = stillReserved();
    await expect(sendPreparedXlm(prepared(), expected, { askServerAgain: again, onStage, mayAsk: () => false })).rejects.toBeInstanceOf(PaymentAbandonedError);
    expect(signXdr).not.toHaveBeenCalled();
    expect(onStage).not.toHaveBeenCalled();
    expect(again).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('the wallet layer is handed the same question, and its refusal ends the payment the same way', async () => {
    const mayAsk = vi.fn(() => true);
    signXdr.mockImplementation(async (_xdr: string, key: string, ask?: () => boolean) => {
      expect(key).toBe(source);
      expect(ask).toBe(mayAsk);
      throw new SignNotWantedError();
    });
    await expect(sendPreparedXlm(prepared(), expected, { askServerAgain: stillReserved(), mayAsk })).rejects.toBeInstanceOf(PaymentAbandonedError);
    expect(mayAsk).toHaveBeenCalledTimes(1);
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('reports a decline in the wallet as a rejection, not a failure', async () => {
    signXdr.mockRejectedValue('User declined access');
    const again = stillReserved();
    await expect(sendPreparedXlm(prepared(), expected, { askServerAgain: again })).rejects.toMatchObject({ problem: { kind: 'rejected' } });
    expect(again).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('submits to the Horizon the server named', async () => {
    vi.stubEnv('VITE_HORIZON_URL', '');
    await sendPreparedXlm(prepared(unsignedXdr(), 'https://horizon-testnet.stellar.org'), expected, { askServerAgain: stillReserved() });
    expect(serverCtor).toHaveBeenCalledWith('https://horizon-testnet.stellar.org', { allowHttp: false });
  });

  it('refuses a named Horizon that is plain http on another machine before the wallet is asked: nothing is signed or submitted', async () => {
    vi.stubEnv('VITE_HORIZON_URL', '');
    await expect(sendPreparedXlm(prepared(unsignedXdr(), 'http://horizon.example.test'), expected, { askServerAgain: stillReserved() })).rejects.toThrow(/plain http is only allowed for loopback hosts/);
    expect(signXdr).not.toHaveBeenCalled();
    expect(submitTransaction).not.toHaveBeenCalled();
  });

  it('answers with the reserved hash, whatever hash the submit answer names', async () => {
    const answer = prepared();
    submitTransaction.mockResolvedValue({ hash: 'f'.repeat(64) });
    await expect(sendPreparedXlm(answer, expected, { askServerAgain: stillReserved() })).resolves.toMatchObject({ hash: answer.attempt.txHash });
  });

  it('VITE_HORIZON_URL still wins over the named one (the local rig), plain http only because it is loopback', async () => {
    vi.stubEnv('VITE_HORIZON_URL', 'http://127.0.0.1:24080');
    await sendPreparedXlm(prepared(), expected, { askServerAgain: stillReserved() });
    expect(serverCtor).toHaveBeenCalledWith('http://127.0.0.1:24080', { allowHttp: true });
  });

  it('reports the hash, an unknown outcome and the time limit when the submit times out', async () => {
    const answer = prepared();
    submitTransaction.mockRejectedValue(Object.assign(new Error('timeout'), { response: { status: 504 } }));
    const error = await sendPreparedXlm(answer, expected, { askServerAgain: stillReserved() }).catch((e) => e);
    expect(error).toBeInstanceOf(PaymentSubmitError);
    expect(error.outcome).toBe('unknown');
    expect(error.hash).toBe(answer.attempt.txHash);
    expect(error.validUntil).toBeGreaterThan(Date.now());
    expect(error.validUntil).toBeLessThanOrEqual(Date.now() + 121_000);
    expect(error.message).toBe('The payment was sent but the network did not confirm it in time.');
  });

  // tx_failed: the payment was not applied. Whether its fee was charged only the ledger's own record says, which the
  // submit's answer is not: the server's answer about its hash is (deposit_failed).
  const refusedWith = (transaction: string, operations?: string[]) =>
    submitTransaction.mockRejectedValue(Object.assign(new Error('400'), { response: { status: 400, data: { extras: { result_codes: { transaction, operations } } } } }));

  it('a payment that failed on the ledger is not said to have moved nothing: the network may have charged its fee', async () => {
    refusedWith('tx_failed', ['op_underfunded']);
    await expect(sendPreparedXlm(prepared(), expected, { askServerAgain: stillReserved() })).rejects.toMatchObject({
      outcome: 'rejected',
      notTaken: true,
      message: 'The payment failed on the Stellar network: its amount did not move; the network may have charged its fee.',
    });
  });

  // One rule for every other refusal: it is about this submit, and the same payment may have arrived before.
  it.each([
    'tx_bad_seq', 'tx_too_late', 'tx_too_early', 'tx_insufficient_fee', 'tx_insufficient_balance', 'tx_bad_auth', 'tx_bad_auth_extra', 'tx_no_source_account',
    'tx_missing_operation', 'tx_not_supported', 'tx_internal_error', 'a code nobody knows',
  ])(
    'any other refusal (%s) is no verdict on the payment: not taken, and its outcome unknown',
    async (code) => {
      refusedWith(code);
      await expect(sendPreparedXlm(prepared(), expected, { askServerAgain: stillReserved() })).rejects.toMatchObject({
        outcome: 'unknown',
        notTaken: true,
        message: 'The Stellar network did not accept the payment this time, which does not say whether it had arrived before.',
      });
    },
  );

  it('a 400 that names no code is no verdict either, malformed or not; no answer at all is not "not taken"', async () => {
    for (const data of [undefined, { type: 'https://stellar.org/horizon-errors/transaction_malformed' }]) {
      submitTransaction.mockRejectedValueOnce(Object.assign(new Error('400'), { response: { status: 400, data } }));
      await expect(sendPreparedXlm(prepared(), expected, { askServerAgain: stillReserved() })).rejects.toMatchObject({ outcome: 'unknown', notTaken: true });
    }
    submitTransaction.mockRejectedValueOnce(Object.assign(new Error('timeout'), { response: { status: 504 } }));
    await expect(sendPreparedXlm(prepared(), expected, { askServerAgain: stillReserved() })).rejects.toMatchObject({ outcome: 'unknown', notTaken: false });
  });

  it.each([403, 408, 429])("an answer that is not the network's verdict on the payment (%i) leaves its outcome unknown", async (status) => {
    submitTransaction.mockRejectedValue(Object.assign(new Error('not the ledger'), { response: { status } }));
    await expect(sendPreparedXlm(prepared(), expected, { askServerAgain: stillReserved() })).rejects.toMatchObject({ outcome: 'unknown' });
  });
});
