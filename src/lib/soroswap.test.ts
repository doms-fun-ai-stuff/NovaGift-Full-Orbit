// @vitest-environment node
// Key operations need Node's Uint8Array; jsdom swaps in its own.
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Account,
  Address,
  Asset,
  FeeBumpTransaction,
  Keypair,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from '@stellar/stellar-sdk';
import { REAL_SWAPS, swapAuth } from '../test/realSwaps';
import { expectNothingSignedIn, looks, signedForPublic } from '../test/signedElsewhere';
import { WalletProblemError, wrongNetworkProblem } from './wallet/walletProblems';
import {
  MAX_SWAP_FEE,
  SwapError,
  TESTNET_ROUTER_ID,
  addTrustline,
  assertSwapAsShown,
  buildSwap,
  buildTrustline,
  findOutcome,
  minimumOut,
  needsTrustline,
  parseAmount,
  quoteSwap,
  readHoldings,
  requestOf,
  signAndSubmitSwap,
  spendable,
  submitSigned,
  swapBlocker,
  swapConfig,
  swapEnabled,
  swapTokens,
  toSwapError,
  type Holdings,
} from './soroswap';

vi.mock('./wallet/signature', async (importOriginal) =>
  (await import('../test/signedElsewhere')).recordingLooks(await importOriginal<typeof import('@/lib/wallet/signature')>()),
);

const config = swapConfig({});
const [xlm, usdc, xtar] = swapTokens();
const owner = Keypair.random();
const sign = async (envelope: string) => {
  const tx = TransactionBuilder.fromXDR(envelope, Networks.TESTNET);
  tx.sign(owner);
  return tx.toXDR();
};
/** The number the network knows a transaction by. */
const hashOf = (tx: Transaction | FeeBumpTransaction) => tx.hash().toString('hex');
const XLM = 10_000_000n;
const i128s = (values: bigint[]) => xdr.ScVal.scvVec(values.map((v) => nativeToScVal(v, { type: 'i128' })));

/** A parsed simulation that succeeded; the write footprint marks it as a call that changes state. */
function simulationOk(retval: xdr.ScVal, auth: xdr.SorobanAuthorizationEntry[] = [], minResourceFee = '20000') {
  const writes = [xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: owner.xdrAccountId() }))];
  return {
    id: '1',
    latestLedger: 1,
    events: [],
    _parsed: true,
    minResourceFee,
    transactionData: new SorobanDataBuilder().setReadWrite(writes).setResourceFee(minResourceFee),
    result: { auth, retval },
  } as unknown as rpc.Api.SimulateTransactionResponse;
}
/** A swap of 5 XLM as the network simulates it, with what the wallet's signature must allow. */
const swapSimulated = (auth = swapAuth, minResourceFee?: string) => async (tx: unknown) =>
  simulationOk(i128s([5n * XLM, 28_960_891n]), auth(tx as Transaction), minResourceFee);
const simulationError = (error: string) =>
  ({ id: '1', latestLedger: 1, events: [], _parsed: true, error }) as unknown as rpc.Api.SimulateTransactionResponse;

const server = rpc.Server.prototype;
afterEach(() => {
  looks.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('switch and network', () => {
  it('exists only when VITE_SOROSWAP_SWAP is true', () => {
    expect(swapEnabled({ VITE_SOROSWAP_SWAP: 'true' })).toBe(true);
    expect(swapEnabled({ VITE_SOROSWAP_SWAP: 'false' })).toBe(false);
    expect(swapEnabled({})).toBe(false);
  });

  it('uses the published Testnet router unless another is configured', () => {
    expect(config.routerId).toBe(TESTNET_ROUTER_ID);
    expect(swapConfig({ VITE_SOROSWAP_ROUTER_ID: 'CROUTER' }).routerId).toBe('CROUTER');
  });

  it('runs on Testnet only, and never against a local simulator', () => {
    expect(swapBlocker(config)).toBeNull();
    expect(swapBlocker(swapConfig({ VITE_NETWORK_PASSPHRASE: Networks.PUBLIC }))).toBe('wrong_network');
    expect(swapBlocker(swapConfig({ VITE_SOROBAN_RPC_URL: 'http://127.0.0.1:24080' }))).toBe('simulator');
    expect(swapBlocker(swapConfig({ VITE_HORIZON_URL: 'http://localhost:24080' }))).toBe('simulator');
  });

  it('refuses to quote off Testnet without asking the network', async () => {
    const simulate = vi.spyOn(server, 'simulateTransaction');
    const mainnet = swapConfig({ VITE_NETWORK_PASSPHRASE: Networks.PUBLIC });
    await expect(quoteSwap(mainnet, xlm, usdc, XLM)).rejects.toMatchObject({ kind: 'wrong_network' });
    expect(simulate).not.toHaveBeenCalled();
  });
});

describe('tokens and amounts', () => {
  it('identifies tokens by contract id, computing the asset contracts for Testnet', () => {
    expect(xlm.id).toBe('CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC');
    expect(usdc.id).toBe(new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5').contractId(Networks.TESTNET));
    expect(usdc.id).toBe('CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA');
    expect(xtar.id).toBe('CCZGLAUBDKJSQK72QOZHVU7CUWKW45OZWYWCLL27AEK74U2OIBK6LXF2');
    expect([xlm.trustline, usdc.trustline?.getIssuer(), xtar.trustline]).toEqual([
      undefined,
      'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
      undefined,
    ]);
  });

  it('reads amounts exactly and refuses anything else', () => {
    expect(parseAmount('2.5')).toBe(25_000_000n);
    expect(parseAmount('0.0000001')).toBe(1n);
    for (const bad of ['', '0', '-1', '1.12345678', 'abc', '1e3']) expect(parseAmount(bad)).toBeNull();
  });

  it('guarantees the quote less 1 percent by default, rounded down', () => {
    expect(minimumOut(57_922_297n)).toBe(57_343_074n);
    expect(minimumOut(100n, 50)).toBe(99n);
    expect(minimumOut(199n)).toBe(197n);
    expect(minimumOut(0n)).toBe(0n);
  });
});

describe('quotes', () => {
  it('simulates router_get_amounts_out and returns the expected output and route', async () => {
    const simulate = vi.spyOn(server, 'simulateTransaction').mockResolvedValue(simulationOk(i128s([5n * XLM, 28_960_891n])));
    const quote = await quoteSwap(config, xlm, usdc, 5n * XLM);
    expect(quote).toMatchObject({ amountIn: 5n * XLM, amountOut: 28_960_891n, path: [xlm.id, usdc.id] });
    const op = (simulate.mock.calls[0][0] as Transaction).operations[0] as Operation.InvokeHostFunction;
    const call = op.func.invokeContract();
    expect(call.functionName().toString()).toBe('router_get_amounts_out');
    expect(call.args().map((a) => scValToNative(a))).toEqual([5n * XLM, [xlm.id, usdc.id]]);
  });

  it('routes through XLM when it pays more than a direct pool, and says when no pool can swap', async () => {
    vi.spyOn(server, 'simulateTransaction').mockImplementation(async (tx) => {
      const path = scValToNative(((tx as Transaction).operations[0] as Operation.InvokeHostFunction).func.invokeContract().args()[1]);
      return path.length === 2 ? simulationError('HostError: Error(Storage, MissingValue)') : simulationOk(i128s([XLM, 17n * XLM, 3n * XLM]));
    });
    const quote = await quoteSwap(config, usdc, xtar, XLM);
    expect(quote.path).toEqual([usdc.id, xlm.id, xtar.id]);
    expect(quote.amountOut).toBe(3n * XLM);

    vi.spyOn(server, 'simulateTransaction').mockResolvedValue(simulationError('HostError: Error(Contract, #509)'));
    await expect(quoteSwap(config, xlm, xtar, XLM)).rejects.toMatchObject({ kind: 'no_route' });
  });
});

describe('balances and trustlines', () => {
  const accountId = owner.xdrAccountId();
  const int64 = (value: bigint) => new xdr.Int64(value);
  const account = (balance: bigint) => ({
    key: xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })),
    val: xdr.LedgerEntryData.account(
      new xdr.AccountEntry({
        accountId,
        balance: int64(balance),
        seqNum: int64(100n),
        numSubEntries: 0,
        inflationDest: null,
        flags: 0,
        homeDomain: '',
        thresholds: Buffer.from([1, 0, 0, 0]),
        signers: [],
        ext: new xdr.AccountEntryExt(0),
      }),
    ),
  });
  const line = (balance: bigint) => {
    const asset = usdc.trustline!.toTrustLineXDRObject();
    return {
      key: xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({ accountId, asset })),
      val: xdr.LedgerEntryData.trustline(
        new xdr.TrustLineEntry({ accountId, asset, balance: int64(balance), limit: int64(9n * XLM), flags: 1, ext: new xdr.TrustLineEntryExt(0) }),
      ),
    };
  };
  /** The ledger's answer to a question about entries: only those that exist are in it. */
  const ledgerHas = (...entries: rpc.Api.LedgerEntryResult[]) => vi.spyOn(server, 'getLedgerEntries').mockResolvedValue({ entries, latestLedger: 50 });
  const xtarBalance = (latestLedger = 50) =>
    vi.spyOn(server, 'simulateTransaction').mockResolvedValue({ ...simulationOk(nativeToScVal(4n * XLM, { type: 'i128' })), latestLedger });

  it('reads balances through the RPC and treats a missing trustline as cannot-hold-yet', async () => {
    ledgerHas(account(100n * XLM));
    xtarBalance();
    const holdings = await readHoldings(config, owner.publicKey(), [xlm, usdc, xtar]);
    expect(holdings.balances).toEqual({ [xlm.id]: 100n * XLM, [usdc.id]: null, [xtar.id]: 4n * XLM });
    expect(holdings.reservedXlm).toBe(XLM); // two base reserves
    expect(needsTrustline(usdc, holdings)).toBe(true);
    expect(needsTrustline(xtar, holdings)).toBe(false);
  });

  it('asks for the account and its trustline at once, and says at which ledger they were read', async () => {
    const asked = ledgerHas(line(3n * XLM), account(100n * XLM));
    xtarBalance(49); // the token was asked where the last ledger had not arrived yet
    const holdings = await readHoldings(config, owner.publicKey(), [xlm, usdc, xtar]);
    expect(holdings).toMatchObject({ balances: { [xlm.id]: 100n * XLM, [usdc.id]: 3n * XLM, [xtar.id]: 4n * XLM }, ledger: 49 });
    expect(asked.mock.calls.map((keys) => keys.map((key) => key.toXDR('base64')))).toEqual([[account(0n), line(0n)].map(({ key }) => key.toXDR('base64'))]);
  });

  it.each([
    ['is gone', () => vi.spyOn(server, 'simulateTransaction').mockResolvedValue(simulationError('HostError: Error(Storage, MissingValue)'))],
    ['does not answer', () => vi.spyOn(server, 'simulateTransaction').mockRejectedValue(new Error('Request failed with status code 429'))],
  ])('a token that %s has an unknown balance and leaves the others as they are', async (_what, fail) => {
    ledgerHas(account(100n * XLM), line(3n * XLM));
    fail();
    const holdings = await readHoldings(config, owner.publicKey(), [xlm, usdc, xtar]);
    expect(holdings.balances).toEqual({ [xlm.id]: 100n * XLM, [usdc.id]: 3n * XLM, [xtar.id]: undefined });
    expect(holdings.ledger).toBe(50);
    expect(needsTrustline(xtar, holdings)).toBe(false);
  });

  it('says when the account does not exist yet', async () => {
    ledgerHas();
    await expect(readHoldings(config, owner.publicKey(), [xlm])).rejects.toMatchObject({ kind: 'unfunded' });
  });

  it('waits for the token balance no longer than 5 seconds: the other balances wait for it', async () => {
    let limit: unknown;
    ledgerHas(account(100n * XLM), line(3n * XLM));
    vi.spyOn(server, 'simulateTransaction').mockImplementation(async function (this: rpc.Server) {
      limit = this.httpClient.defaults.timeout;
      throw new Error('timeout of 5000ms exceeded');
    });
    const holdings = await readHoldings(config, owner.publicKey(), [xlm, usdc, xtar]);
    expect(limit).toBe(5_000);
    expect(holdings.balances).toEqual({ [xlm.id]: 100n * XLM, [usdc.id]: 3n * XLM, [xtar.id]: undefined });
  });

  it('never takes a request that failed for an account or a trustline that is missing', async () => {
    vi.spyOn(server, '_getLedgerEntries').mockRejectedValue(new TypeError('Failed to fetch'));
    xtarBalance();
    await expect(readHoldings(config, owner.publicKey(), [xlm, usdc, xtar])).rejects.toMatchObject({ kind: 'rpc_unavailable' });
  });

  it('keeps the minimum balance, a new trustline reserve and a fee margin out of an XLM swap', () => {
    const holdings: Holdings = { balances: { [xlm.id]: 10n * XLM, [usdc.id]: null, [xtar.id]: 2n * XLM }, reservedXlm: 15n * XLM / 10n, ledger: 50 };
    expect(spendable(xlm, holdings, config)).toBe(10n * XLM - 15_000_000n - 500_000n);
    expect(spendable(xlm, holdings, config, true)).toBe(10n * XLM - 20_000_000n - 500_000n);
    expect(spendable(xtar, holdings, config)).toBe(2n * XLM);
    expect(spendable(usdc, holdings, config)).toBe(0n);
    expect(spendable(xlm, { ...holdings, balances: { [xlm.id]: XLM } }, config)).toBe(0n);
  });

  it('adds a trustline with one classic change-trust transaction signed by the wallet', async () => {
    vi.spyOn(server, 'getAccount').mockResolvedValue(new Account(owner.publicKey(), '100'));
    const send = vi.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'PENDING', hash: 'a'.repeat(64) } as rpc.Api.SendTransactionResponse);
    vi.spyOn(server, 'pollTransaction').mockResolvedValue({ status: 'SUCCESS', ledger: 7 } as rpc.Api.GetTransactionResponse);
    const added = await addTrustline(config, owner.publicKey(), usdc, sign);
    const sent = send.mock.calls[0][0] as Transaction;
    expect(added).toEqual({ hash: hashOf(sent), ledger: 7 });
    expect(sent.operations).toMatchObject([{ type: 'changeTrust', line: { code: 'USDC', issuer: usdc.trustline?.getIssuer() } }]);
    expect(sent.signatures).toHaveLength(1);
  });

  it('reports a declined trustline without sending anything', async () => {
    vi.spyOn(server, 'getAccount').mockResolvedValue(new Account(owner.publicKey(), '100'));
    const send = vi.spyOn(server, 'sendTransaction');
    await expect(addTrustline(config, owner.publicKey(), usdc, () => Promise.reject(new Error('User declined access')))).rejects.toMatchObject({ kind: 'declined' });
    expect(send).not.toHaveBeenCalled();
  });
});

describe('swaps', () => {
  const quote = { from: xlm, to: usdc, amountIn: 5n * XLM, amountOut: 28_960_891n, path: [xlm.id, usdc.id] };
  const now = Date.UTC(2026, 11, 19, 12, 0, 0);

  it('builds swap_exact_tokens_for_tokens with the minimum, the wallet as recipient and a short deadline', async () => {
    vi.spyOn(server, 'getAccount').mockResolvedValue(new Account(owner.publicKey(), '100'));
    vi.spyOn(server, 'simulateTransaction').mockImplementation(swapSimulated());
    const plan = await buildSwap(config, quote, owner.publicKey(), { now });
    expect(plan.amountOutMin).toBe(28_671_282n);
    expect(plan.deadline).toBe(BigInt(now / 1000 + 180));
    const call = (plan.tx.built!.operations[0] as Operation.InvokeHostFunction).func.invokeContract();
    expect(call.functionName().toString()).toBe('swap_exact_tokens_for_tokens');
    expect(call.args().map((a) => scValToNative(a))).toEqual([5n * XLM, 28_671_282n, [xlm.id, usdc.id], owner.publicKey(), plan.deadline]);
  });

  it.each([
    ['HostError: Error(Contract, #507)', 'price_moved'],
    ['HostError: Error(Contract, #13) trustline entry is missing for account', 'needs_trustline'],
    ['HostError: Error(Contract, #10) balance is not sufficient to spend', 'insufficient_balance'],
    ['HostError: Error(Contract, #503)', 'expired'],
  ])('explains a refused simulation (%s) before anything is signed', async (error, kind) => {
    vi.spyOn(server, 'getAccount').mockResolvedValue(new Account(owner.publicKey(), '100'));
    vi.spyOn(server, 'simulateTransaction').mockResolvedValue(simulationError(error));
    await expect(buildSwap(config, quote, owner.publicKey(), { now })).rejects.toMatchObject({ kind });
  });

  it('signs once with the wallet, submits through the RPC and waits for the result', async () => {
    vi.spyOn(server, 'getAccount').mockResolvedValue(new Account(owner.publicKey(), '100'));
    vi.spyOn(server, 'simulateTransaction').mockImplementation(swapSimulated());
    const send = vi.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'PENDING', hash: 'b'.repeat(64) } as rpc.Api.SendTransactionResponse);
    const poll = vi.spyOn(server, 'pollTransaction').mockResolvedValue({ status: 'SUCCESS', ledger: 9 } as rpc.Api.GetTransactionResponse);
    const wallet = vi.fn(sign);
    const plan = await buildSwap(config, quote, owner.publicKey(), { now });
    const done = await signAndSubmitSwap(config, plan, wallet);
    const sent = send.mock.calls[0][0] as Transaction;
    expect(done).toEqual({ hash: hashOf(sent), ledger: 9 });
    expect(wallet).toHaveBeenCalledTimes(1);
    expect(sent.signatures).toHaveLength(1);
    expect(poll).toHaveBeenCalledWith(hashOf(sent), expect.objectContaining({ attempts: 30 }));
  });

  it('says how much arrived when the network does, and nothing about it when it does not', async () => {
    vi.spyOn(server, 'getAccount').mockResolvedValue(new Account(owner.publicKey(), '100'));
    vi.spyOn(server, 'simulateTransaction').mockImplementation(swapSimulated());
    vi.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'PENDING' } as rpc.Api.SendTransactionResponse);
    const answer = vi.spyOn(server, 'pollTransaction');
    const swap = async () => signAndSubmitSwap(config, await buildSwap(config, quote, owner.publicKey(), { now }), sign);

    answer.mockResolvedValueOnce({ status: 'SUCCESS', ledger: 9, returnValue: i128s([5n * XLM, 28_900_000n]) } as rpc.Api.GetTransactionResponse);
    expect((await swap()).received).toBe(28_900_000n);
    const unreadable = { switch: () => { throw new Error('unknown type'); } } as unknown as xdr.ScVal;
    for (const returnValue of [undefined, xdr.ScVal.scvVoid(), i128s([]), unreadable]) {
      answer.mockResolvedValueOnce({ status: 'SUCCESS', ledger: 9, returnValue } as rpc.Api.GetTransactionResponse);
      expect((await swap()).received).toBeUndefined();
    }
  });
});

describe('the last look before the wallet is asked', () => {
  const [A, B] = ['GDOEFDBG6Q6IHDMNTGCXWSP6NY3TLGRHF7O3QIZ635QUNLFUCK4HO7BM', 'GC546TUDRELU2IUPTRI6QG2TSHMCZEW5FDT6H34NARP2GVJECZLBGXFX'];
  /** What the page showed for each of them, written down from the ledger by another reader than this app's code. */
  const shown = (owner: string, from: typeof xlm, amountIn: bigint, amountOutMin: bigint, deadline: bigint) => {
    const to = from === xlm ? usdc : xlm;
    return { owner, quote: { from, to, amountIn, amountOut: 0n, path: [from.id, to.id] }, amountOutMin, deadline };
  };
  const SHOWN = [
    shown(A, xlm, 1_000_000_000n, 369_248_845n, 1_798_518_047n),
    shown(A, usdc, 50_000_000n, 131_925_705n, 1_798_518_057n),
    shown(B, xlm, 1_000_000_000n, 368_693_801n, 1_798_525_902n),
    shown(B, usdc, 50_000_000n, 132_124_302n, 1_798_525_912n),
  ];
  const [plan] = SHOWN;
  const [{ envelope }] = REAL_SWAPS;
  const check = (over: object, asked = envelope) => {
    try {
      assertSwapAsShown(config, { ...plan, ...over }, asked);
      return 'let through';
    } catch (error) {
      return (error as SwapError).kind;
    }
  };

  it('lets the four swaps through that the page has really made', () => {
    REAL_SWAPS.forEach(({ hash, envelope }, i) => {
      expect(hashOf(TransactionBuilder.fromXDR(envelope, Networks.TESTNET))).toBe(hash);
      expect(() => assertSwapAsShown(config, SHOWN[i], envelope)).not.toThrow();
    });
  });

  it.each([
    ['another owner', { owner: B }],
    ['another amount given', { quote: { ...plan.quote, amountIn: 1_000_000_001n } }],
    ['a higher minimum', { amountOutMin: 369_248_846n }],
    ['another route', { quote: { ...plan.quote, path: [xlm.id, xtar.id, usdc.id] } }],
    ['another deadline', { deadline: 1_798_518_048n }],
  ])('refuses a real swap where the page shows %s', (_what, over) => {
    expect(check(over)).toBe('not_as_shown');
  });

  it('refuses a real swap through another router than the configured one', () => {
    expect(() => assertSwapAsShown({ ...config, routerId: xtar.id }, plan, envelope)).toThrow(SwapError);
  });

  type Parts = { tx: xdr.Transaction; call: xdr.InvokeContractArgs; auth: xdr.SorobanAuthorizationEntry[]; allowed: xdr.SorobanAuthorizedInvocation; transfer: xdr.SorobanAuthorizedInvocation };
  /** The first real swap with one thing in it changed. */
  const changed = (change: (parts: Parts) => void) => {
    const whole = xdr.TransactionEnvelope.fromXDR(envelope, 'base64');
    const tx = whole.v1().tx();
    const operation = tx.operations()[0].body().invokeHostFunctionOp();
    const allowed = operation.auth()[0].rootInvocation();
    change({ tx, call: operation.hostFunction().invokeContract(), auth: operation.auth(), allowed, transfer: allowed.subInvocations()[0] });
    return whole.toXDR('base64');
  };
  const again = <T extends { toXDR(): Buffer }>(type: { fromXDR(bytes: Buffer): T }, value: T) => type.fromXDR(value.toXDR());
  const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' });
  const muxed = (address: string) => xdr.MuxedAccount.keyTypeEd25519(Keypair.fromPublicKey(address).rawPublicKey());
  const inTransfer = ({ transfer }: Parts) => transfer.function().contractFn();

  it('lets a network fee of exactly 0.5 XLM through and refuses one stroop more', () => {
    expect(MAX_SWAP_FEE).toBe(5_000_000n);
    expect(check({}, changed(({ tx }) => tx.fee(5_000_000)))).toBe('let through');
    expect(check({}, changed(({ tx }) => tx.fee(5_000_001)))).toBe('fee_too_high');
  });

  it.each<[string, (parts: Parts) => void]>([
    ['another source account', ({ tx }) => tx.sourceAccount(muxed(B))],
    ['a second operation', ({ tx }) => tx.operations().push(tx.operations()[0])],
    ['no operation', ({ tx }) => tx.operations([])],
    ['an operation of another account', ({ tx }) => tx.operations()[0].sourceAccount(muxed(B))],
    ['an operation of another kind', ({ tx }) => tx.operations()[0].body(xdr.OperationBody.inflation())],
    ['a memo', ({ tx }) => tx.memo(xdr.Memo.memoText('for you'))],
    ['no time limit', ({ tx }) => tx.cond(xdr.Preconditions.precondNone())],
    ['another contract', ({ call }) => call.contractAddress(new Address(xtar.id).toScAddress())],
    ['another function', ({ call }) => call.functionName('swap_tokens_for_exact_tokens')],
    ['another amount given', ({ call }) => call.args().splice(0, 1, i128(1_000_000_001n))],
    ['a lower minimum', ({ call }) => call.args().splice(1, 1, i128(369_248_844n))],
    ['another route', ({ call }) => call.args().splice(2, 1, xdr.ScVal.scvVec([xlm.id, xtar.id].map((id) => new Address(id).toScVal())))],
    ['another receiver', ({ call }) => call.args().splice(3, 1, new Address(B).toScVal())],
    ['another deadline', ({ call }) => call.args().splice(4, 1, nativeToScVal(1_798_518_048n, { type: 'u64' }))],
    ['one more argument', ({ call }) => call.args().push(xdr.ScVal.scvVoid())],
    ['the amount as another type', ({ call }) => call.args().splice(0, 1, nativeToScVal(1_000_000_000n, { type: 'u128' }))],
    ['nothing allowed', ({ auth }) => auth.splice(0)],
    ['a second permission', ({ auth }) => auth.push(again(xdr.SorobanAuthorizationEntry, auth[0]))],
    [
      "another account's permission",
      ({ auth }) => {
        const signature = xdr.ScVal.scvVoid();
        const address = new Address(B).toScAddress();
        const other = new xdr.SorobanAddressCredentials({ address, nonce: new xdr.Int64(1n), signatureExpirationLedger: 1, signature });
        auth[0].credentials(xdr.SorobanCredentials.sorobanCredentialsAddress(other));
      },
    ],
    ['permission for another call', ({ allowed }) => allowed.function().contractFn().args().splice(0, 1, i128(2_000_000_000n))],
    ['no transfer allowed', ({ allowed }) => allowed.subInvocations([])],
    ['a second transfer allowed', ({ allowed, transfer }) => allowed.subInvocations().push(again(xdr.SorobanAuthorizedInvocation, transfer))],
    ['something allowed below the transfer', ({ transfer }) => transfer.subInvocations([again(xdr.SorobanAuthorizedInvocation, transfer)])],
    ['a transfer of another token', (parts) => inTransfer(parts).contractAddress(new Address(usdc.id).toScAddress())],
    ['another function of the token', (parts) => inTransfer(parts).functionName('approve')],
    ["a transfer from another account's balance", (parts) => inTransfer(parts).args().splice(0, 1, new Address(B).toScVal())],
    ['a transfer of more', (parts) => inTransfer(parts).args().splice(2, 1, i128(1_000_000_001n))],
    ['a transfer with one more argument', (parts) => inTransfer(parts).args().push(xdr.ScVal.scvVoid())],
  ])('refuses a real swap that has %s', (_what, change) => {
    expect(changed(change)).not.toBe(envelope);
    expect(check({}, changed(change))).toBe('not_as_shown');
  });

  it('leaves one thing to the ledger: whom the transfer names as its receiver, which it refuses if the router pays anybody else', () => {
    const elsewhere = changed((parts) => inTransfer(parts).args().splice(1, 1, new Address(xtar.id).toScVal()));
    expect(elsewhere).not.toBe(envelope);
    expect(check({}, elsewhere)).toBe('let through');
  });

  it('refuses a fee bump around a real swap, and what cannot be read', () => {
    const inner = TransactionBuilder.fromXDR(envelope, Networks.TESTNET) as Transaction;
    const bump = TransactionBuilder.buildFeeBumpTransaction(owner, '100000', inner, Networks.TESTNET);
    expect(check({}, bump.toXDR())).toBe('not_as_shown');
    expect(check({}, 'not a transaction')).toBe('not_as_shown');
  });

  const swap = { from: xlm, to: usdc, amountIn: 5n * XLM, amountOut: 28_960_891n, path: [xlm.id, usdc.id] };
  it.each([
    ['allows a second transfer', swapSimulated((tx) => swapAuth(tx).map((entry) => (entry.rootInvocation().subInvocations().push(...swapAuth(tx)[0].rootInvocation().subInvocations()), entry))), 'not_as_shown', /is not the swap shown here, so your wallet was not asked and nothing was swapped/],
    ['asks for a fee of about 1 XLM', swapSimulated(swapAuth, '10000000'), 'fee_too_high', /^This swap was prepared with a network fee of more than 0\.5 XLM, so your wallet was not asked and nothing was swapped\. Try again in a few minutes\.$/],
  ] as const)('does not ask the wallet and sends nothing when the network service %s', async (_what, simulation, kind, words) => {
    vi.spyOn(server, 'getAccount').mockResolvedValue(new Account(owner.publicKey(), '100'));
    vi.spyOn(server, 'simulateTransaction').mockImplementation(simulation);
    const send = vi.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'ERROR' } as rpc.Api.SendTransactionResponse);
    const wallet = vi.fn(sign);
    const prepared = await buildSwap(config, swap, owner.publicKey());
    await expect(signAndSubmitSwap(config, prepared, wallet)).rejects.toMatchObject({ kind, message: expect.stringMatching(words), hash: undefined });
    expect(wallet).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });
});

describe("the wallet's answer", () => {
  const quote = { from: xlm, to: usdc, amountIn: 5n * XLM, amountOut: 28_960_891n, path: [xlm.id, usdc.id] };
  const read = (envelope: string) => TransactionBuilder.fromXDR(envelope, Networks.TESTNET) as Transaction;
  const ACTIONS: Array<[string, (wallet: (envelope: string) => Promise<string>) => Promise<unknown>]> = [
    ['a swap', async (wallet) => signAndSubmitSwap(config, await buildSwap(config, quote, owner.publicKey()), wallet)],
    ['a new line', (wallet) => addTrustline(config, owner.publicKey(), usdc, wallet)],
  ];
  const ANSWERS: Array<[string, (envelope: string) => Promise<string>, string, RegExp]> = [
    [
      'another transaction of the same account, signed by it',
      async () => {
        const other = new TransactionBuilder(new Account(owner.publicKey(), '100'), { fee: '1000', networkPassphrase: Networks.TESTNET })
          .addOperation(Operation.payment({ destination: Keypair.random().publicKey(), asset: Asset.native(), amount: '50' }))
          .setTimeout(180)
          .build();
        other.sign(owner);
        return other.toXDR();
      },
      'wallet',
      /returned a different transaction than the one it was asked to sign, so NovaGift did not send it/,
    ],
    [
      'the transaction inside a fee bump',
      async (envelope) => {
        const inner = read(envelope);
        inner.sign(owner);
        const bump = TransactionBuilder.buildFeeBumpTransaction(owner, String(BigInt(inner.fee) * 10n), inner, Networks.TESTNET);
        bump.sign(owner);
        return bump.toXDR();
      },
      'wallet',
      /returned a different transaction/,
    ],
    ['nothing that can be read', async () => 'not a transaction', 'wallet', /answer could not be read, so NovaGift did not send it/],
    [
      "another account's signature",
      async (envelope) => {
        const tx = read(envelope);
        tx.sign(Keypair.random());
        return tx.toXDR();
      },
      'account_changed',
      /signed with a different account than/,
    ],
    ['no signature', async (envelope) => envelope, 'account_changed', /signed with a different account than/],
    [
      "the owner's signature and another one",
      async (envelope) => {
        const tx = read(envelope);
        tx.sign(owner, Keypair.random());
        return tx.toXDR();
      },
      'wallet',
      /returned more than the one signature it was asked for, so NovaGift did not send it/,
    ],
  ];

  it.each(ACTIONS.flatMap(([action, run]) => ANSWERS.map(([what, answer, kind, words]) => [action, what, run, answer, kind, words] as const)))(
    'to %s is not sent when it is %s',
    async (_action, _what, run, answer, kind, words) => {
      vi.spyOn(server, 'getAccount').mockImplementation(async () => new Account(owner.publicKey(), '100'));
      vi.spyOn(server, 'simulateTransaction').mockImplementation(swapSimulated());
      const send = vi.spyOn(server, 'sendTransaction');
      await expect(run(answer)).rejects.toMatchObject({ kind, message: expect.stringMatching(words), hash: undefined });
      expect(send).not.toHaveBeenCalled();
    },
  );

  it.each(ACTIONS)("to %s is not sent when it is the owner's signature for the public network, and the page says that it is the network", async (_action, run) => {
    vi.spyOn(server, 'getAccount').mockImplementation(async () => new Account(owner.publicKey(), '100'));
    vi.spyOn(server, 'simulateTransaction').mockImplementation(swapSimulated());
    const send = vi.spyOn(server, 'sendTransaction');
    let signed = '';
    const refusal = await run(async (envelope) => (signed = signedForPublic(envelope, owner))).catch((error) => error);
    expect(refusal).toBeInstanceOf(SwapError);
    expect(refusal).toMatchObject({ kind: 'wrong_network', message: wrongNetworkProblem('PUBLIC', true).message, hash: undefined });
    expect(looks, 'only after ours was refused').toEqual(['ours', 'public']);
    expectNothingSignedIn(refusal, signed);
    expect(send).not.toHaveBeenCalled();
  });

  it.each(ACTIONS)('to %s is not asked about the public network when it is signed as it should be', async (_action, run) => {
    vi.spyOn(server, 'getAccount').mockImplementation(async () => new Account(owner.publicKey(), '100'));
    vi.spyOn(server, 'simulateTransaction').mockImplementation(swapSimulated());
    const send = vi.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'PENDING' } as rpc.Api.SendTransactionResponse);
    vi.spyOn(server, 'pollTransaction').mockResolvedValue({ status: 'SUCCESS', ledger: 9 } as rpc.Api.GetTransactionResponse);
    await run(sign);
    expect(send).toHaveBeenCalledTimes(1);
    // Looked at when the wallet answers, and once more right before it is sent.
    expect(looks).toEqual(['ours', 'ours']);
  });
});

describe('the request the wallet is given', () => {
  const quote = { from: xlm, to: usdc, amountIn: 5n * XLM, amountOut: 28_960_891n, path: [xlm.id, usdc.id] };
  it.each([
    ['a swap', async (wallet: typeof sign) => signAndSubmitSwap(config, await buildSwap(config, quote, owner.publicKey()), wallet)],
    ['a new line', (wallet: typeof sign) => addTrustline(config, owner.publicKey(), usdc, wallet)],
  ])('names, before %s is sent, the number and the time limit it is sent with', async (_what, run) => {
    vi.spyOn(server, 'getAccount').mockResolvedValue(new Account(owner.publicKey(), '100'));
    vi.spyOn(server, 'simulateTransaction').mockImplementation(swapSimulated());
    const send = vi.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'PENDING' } as rpc.Api.SendTransactionResponse);
    vi.spyOn(server, 'pollTransaction').mockResolvedValue({ status: 'SUCCESS', ledger: 9 } as rpc.Api.GetTransactionResponse);
    let request: ReturnType<typeof requestOf> = null;
    const { hash } = await run((envelope) => {
      request = requestOf(config, envelope);
      return sign(envelope);
    });
    const sent = send.mock.calls[0][0] as Transaction;
    expect(request).toEqual({ hash, validUntil: Number(sent.timeBounds!.maxTime) });
    expect(hash).toBe(hashOf(sent));
    expect(Math.abs(Number(sent.timeBounds!.maxTime) - Date.now() / 1000 - 180)).toBeLessThan(10);
  });
});

describe('preparing', () => {
  const quote = { from: xlm, to: usdc, amountIn: 5n * XLM, amountOut: 28_960_891n, path: [xlm.id, usdc.id] };
  it.each([
    ['a swap', () => buildSwap(config, quote, owner.publicKey())],
    ['a new line', () => buildTrustline(config, owner.publicKey(), usdc)],
  ])('%s that fails because a request failed says so, and never that the wallet is not funded', async (_what, prepare) => {
    // The balances were read just before, so the account exists; the SDK says "Account not found" of any request that failed.
    vi.spyOn(server, '_getLedgerEntries').mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(prepare()).rejects.toMatchObject({ kind: 'rpc_unavailable', message: expect.stringMatching(/^The Stellar network service is not answering right now\./) });
  });
});

describe('submission outcomes', () => {
  // Signed by its source account, as the wallet returns it.
  const tx = () => {
    const built = new TransactionBuilder(new Account(owner.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.bumpSequence({ bumpTo: '2' })).setTimeout(30).build();
    built.sign(owner);
    return built;
  };

  it('never submits a transaction its source account did not sign (the wallet switched accounts)', async () => {
    const send = vi.spyOn(server, 'sendTransaction');
    const other = Keypair.random();
    const signedByOther = new TransactionBuilder(new Account(owner.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.bumpSequence({ bumpTo: '2' })).setTimeout(30).build();
    signedByOther.sign(other);
    await expect(submitSigned(config, signedByOther)).rejects.toMatchObject({ kind: 'account_changed' });
    expect(send).not.toHaveBeenCalled();
  });

  it('says when the network is busy, rejected, or still deciding', async () => {
    const signed = tx();
    vi.spyOn(server, 'sendTransaction').mockResolvedValueOnce({ status: 'TRY_AGAIN_LATER', hash: hashOf(signed) } as rpc.Api.SendTransactionResponse);
    await expect(submitSigned(config, signed)).rejects.toMatchObject({ kind: 'not_taken', hash: hashOf(signed) });

    vi.spyOn(server, 'sendTransaction').mockResolvedValueOnce({ status: 'ERROR', hash: hashOf(signed) } as rpc.Api.SendTransactionResponse);
    await expect(submitSigned(config, signed)).rejects.toMatchObject({ kind: 'rejected', hash: hashOf(signed) });

    vi.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'PENDING', hash: hashOf(signed) } as rpc.Api.SendTransactionResponse);
    vi.spyOn(server, 'pollTransaction').mockResolvedValueOnce({ status: 'FAILED' } as rpc.Api.GetTransactionResponse);
    await expect(submitSigned(config, signed)).rejects.toMatchObject({ kind: 'rejected', hash: hashOf(signed) });

    vi.spyOn(server, 'pollTransaction').mockResolvedValueOnce({ status: 'NOT_FOUND' } as rpc.Api.GetTransactionResponse);
    await expect(submitSigned(config, signed)).rejects.toMatchObject({ kind: 'pending', hash: hashOf(signed) });
  });

  it('says that this transaction was not taken when the service answers "try again later", and invites no further press', async () => {
    vi.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'TRY_AGAIN_LATER' } as rpc.Api.SendTransactionResponse);
    const poll = vi.spyOn(server, 'pollTransaction');
    const refused = (await submitSigned(config, tx()).catch((error: unknown) => error)) as SwapError;
    expect(refused.message).toBe(
      "Stellar did not take this transaction just now; another one from your account may still be waiting. Check your wallet's history before you try again.",
    );
    expect(refused.message).not.toMatch(/not answering|nothing was swapped/i);
    expect(poll).not.toHaveBeenCalled();
  });

  it.each([
    ['txInsufficientFee', xdr.TransactionResultResult.txInsufficientFee(), 'fee_too_low', /asks for a higher network fee than this transaction offered.*Your balance is not the reason/],
    ['txInsufficientBalance', xdr.TransactionResultResult.txInsufficientBalance(), 'insufficient_balance', /^Your balance is too low/],
    ['txBadSeq', xdr.TransactionResultResult.txBadSeq(), 'rejected', /^The network rejected this transaction/],
  ])('tells a refusal at the door by its own cause: %s', async (_code, result, kind, words) => {
    const errorResult = new xdr.TransactionResult({ feeCharged: new xdr.Int64(0n), result, ext: new xdr.TransactionResultExt(0) });
    vi.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'ERROR', errorResult } as rpc.Api.SendTransactionResponse);
    const signed = tx();
    await expect(submitSigned(config, signed)).rejects.toMatchObject({ kind, hash: hashOf(signed), message: expect.stringMatching(words) });
  });

  describe('a transaction whose outcome is not known yet', () => {
    const HASH = 'c'.repeat(64);
    const LIMIT = 1_800_000_000;
    // The service writes its times as text, which the SDK passes on.
    const notFound = (latest: number, oldest = LIMIT - 90_000) =>
      ({ status: 'NOT_FOUND', latestLedgerCloseTime: String(latest), oldestLedgerCloseTime: String(oldest) }) as unknown as rpc.Api.GetTransactionResponse;
    const look = (answer: rpc.Api.GetTransactionResponse) => {
      vi.spyOn(server, 'getTransaction').mockResolvedValue(answer);
      return findOutcome(config, HASH, LIMIT);
    };

    it('carries its time limit, and so does the request the wallet was given', async () => {
      const signed = tx();
      const limit = Number(signed.timeBounds!.maxTime);
      vi.spyOn(server, 'sendTransaction').mockResolvedValue({ status: 'PENDING' } as rpc.Api.SendTransactionResponse);
      vi.spyOn(server, 'pollTransaction').mockResolvedValue(notFound(limit)); // a ledger at the very limit could still take it
      await expect(submitSigned(config, signed)).rejects.toMatchObject({ kind: 'pending', hash: hashOf(signed), validUntil: limit });
      expect(requestOf(config, signed.toXDR())).toEqual({ hash: hashOf(signed), validUntil: limit });
      expect(requestOf(config, 'not a transaction')).toBeNull();
    });

    it('can no longer go through once the limit passed while it was being looked for', async () => {
      const signed = tx();
      vi.spyOn(server, 'sendTransaction').mockRejectedValue(new TypeError('Failed to fetch'));
      const limit = Number(signed.timeBounds!.maxTime);
      vi.spyOn(server, 'pollTransaction').mockResolvedValue(notFound(limit + 1, limit - 90_000));
      await expect(submitSigned(config, signed)).rejects.toMatchObject({ kind: 'too_late', hash: hashOf(signed) });
    });

    it('is done or failed when the ledger has it, also after its time limit', async () => {
      const at = { latestLedgerCloseTime: String(LIMIT + 60), oldestLedgerCloseTime: '1' };
      expect(await look({ status: 'SUCCESS', ledger: 9, returnValue: i128s([5n * XLM, 28_900_000n]), ...at } as unknown as rpc.Api.GetTransactionResponse)).toEqual({ hash: HASH, ledger: 9, received: 28_900_000n });
      expect(await look({ status: 'FAILED', ledger: 9, ...at } as unknown as rpc.Api.GetTransactionResponse)).toMatchObject({ kind: 'rejected', hash: HASH });
    });

    it("can no longer go through only when a ledger was closed after its time limit, by the ledger's own clock", async () => {
      vi.useFakeTimers({ now: (LIMIT + 3_600) * 1000, toFake: ['Date'] }); // this device's clock decides nothing
      expect(await look(notFound(LIMIT - 1))).toBeNull();
      expect(await look(notFound(LIMIT))).toBeNull();
      expect(await look(notFound(LIMIT + 1))).toMatchObject({ kind: 'too_late', hash: HASH, message: expect.stringMatching(/it can no longer go through, and nothing was exchanged\./) });
    });

    it('is not called undone when the service no longer has the ledgers it could be in', async () => {
      const old = await look(notFound(LIMIT + 90_000, LIMIT - 60));
      expect(old).toMatchObject({ kind: 'too_late', hash: HASH, message: expect.stringMatching(/can no longer go through now, but it is too old .* to say whether it did before/) });
      expect((old as SwapError).message).not.toMatch(/nothing was exchanged/i);
    });

    it('stays not known when a look fails, without a time limit, or when the answer has no time', async () => {
      vi.spyOn(server, 'getTransaction').mockRejectedValue(new TypeError('Failed to fetch'));
      expect(await findOutcome(config, HASH, LIMIT)).toBeNull();
      expect(await look({ status: 'NOT_FOUND' } as rpc.Api.GetTransactionResponse)).toBeNull();
      expect(await findOutcome(config, HASH)).toBeNull();
      vi.spyOn(server, 'getTransaction').mockResolvedValue(notFound(LIMIT + 1));
      expect(await findOutcome(config, HASH)).toBeNull();
    });
  });

  // The request may have arrived all the same: the ledger is asked, and nothing is sent a second time.
  describe.each([
    ['the connection dropped', new TypeError('Failed to fetch')],
    ['the service failed', new Error('Request failed with status code 502')],
    ['nothing came in time', new Error('timeout of 20000ms exceeded')],
    ['the answer made no sense', { code: -32603, message: 'internal error' }],
  ])('when the answer to the submission is lost (%s)', (_what, lost) => {
    it.each([
      ['done', { status: 'SUCCESS', ledger: 9 }, null],
      ['failed', { status: 'FAILED', ledger: 9 }, 'rejected'],
      ['not known yet', { status: 'NOT_FOUND' }, 'pending'],
    ])('looks the transaction up by its own number: %s', async (_known, found, kind) => {
      const signed = tx();
      const send = vi.spyOn(server, 'sendTransaction').mockRejectedValue(lost);
      const poll = vi.spyOn(server, 'pollTransaction').mockResolvedValue(found as rpc.Api.GetTransactionResponse);
      const submitted = submitSigned(config, signed);
      if (kind) await expect(submitted).rejects.toMatchObject({ kind, hash: hashOf(signed) });
      else await expect(submitted).resolves.toEqual({ hash: hashOf(signed), ledger: 9 });
      expect(poll).toHaveBeenCalledWith(hashOf(signed), expect.anything());
      expect(send).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps looking when a look gets no answer either', async () => {
    vi.useFakeTimers();
    const signed = tx();
    const send = vi.spyOn(server, 'sendTransaction').mockRejectedValue(new TypeError('Failed to fetch'));
    const poll = vi.spyOn(server, 'pollTransaction').mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValue({ status: 'SUCCESS', ledger: 9 } as rpc.Api.GetTransactionResponse);
    const submitted = submitSigned(config, signed);
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(submitted).resolves.toEqual({ hash: hashOf(signed), ledger: 9 });
    expect([send.mock.calls.length, poll.mock.calls.length]).toEqual([1, 2]);
  });

  it('gives up looking after half a minute without any answer, and then does not know', async () => {
    vi.useFakeTimers();
    const signed = tx();
    const send = vi.spyOn(server, 'sendTransaction').mockRejectedValue(new TypeError('Failed to fetch'));
    vi.spyOn(server, 'pollTransaction').mockRejectedValue(new TypeError('Failed to fetch'));
    const outcome = submitSigned(config, signed).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await outcome).toMatchObject({ kind: 'pending', hash: hashOf(signed), message: expect.stringMatching(/^It is not known yet whether this transaction went through\./) });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('waits for no answer longer than 20 seconds', async () => {
    const limits: unknown[] = [];
    const answer = <T,>(value: T) => async function (this: rpc.Server) { limits.push(this.httpClient.defaults.timeout); return value; };
    vi.spyOn(server, 'sendTransaction').mockImplementation(answer({ status: 'PENDING' } as rpc.Api.SendTransactionResponse));
    vi.spyOn(server, 'pollTransaction').mockImplementation(answer({ status: 'SUCCESS', ledger: 9 } as rpc.Api.GetTransactionResponse));
    vi.spyOn(server, 'simulateTransaction').mockImplementation(answer(simulationOk(i128s([5n * XLM, 28_960_891n]))));
    await submitSigned(config, tx());
    await quoteSwap(config, xlm, usdc, 5n * XLM);
    expect(limits).toEqual([20_000, 20_000, 20_000]);
  });
});

describe('error words', () => {
  it.each([
    [new Error('User declined access'), 'declined'],
    [new WalletProblemError(wrongNetworkProblem('PUBLIC')), 'wrong_network'],
    [new WalletProblemError({ kind: 'no_answer', message: 'no answer' }), 'wallet'],
    ['HostError: Error(Contract, #511)', 'no_route'],
    ['HostError: Error(Storage, MissingValue)', 'no_route'],
    ['HostError: Error(Contract, #513)', 'price_moved'],
    [new Error('Request failed with status code 503'), 'rpc_unavailable'],
    [new Error('Request failed with status code 429'), 'rpc_unavailable'],
    [new Error('timeout of 20000ms exceeded'), 'rpc_unavailable'],
    [new Error('Account not found: GABC'), 'unfunded'],
    [new Error('something odd'), 'unknown'],
  ])('maps %s to %s', (error, kind) => {
    expect(toSwapError(error).kind).toBe(kind);
  });

  it('keeps a SwapError and the wallet message as they are', () => {
    const original = new SwapError('pending', 'd'.repeat(64));
    expect(toSwapError(original)).toBe(original);
    expect(toSwapError(new WalletProblemError(wrongNetworkProblem('PUBLIC'))).message).toMatch(/Switch it to Testnet/);
  });
});
