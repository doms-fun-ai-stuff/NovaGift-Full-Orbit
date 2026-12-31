import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Account,
  Address,
  Contract,
  Keypair,
  Memo,
  Networks,
  Operation,
  SorobanDataBuilder,
  StrKey,
  Transaction,
  TransactionBuilder,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import type { NftConfigOn } from '../config.js';
import { LedgerUnavailable, MintRefused, ledgerFor, type NftLedger, type SubmitLimits } from '../ledger.js';
import { RpcLedger } from '../ledger-rpc.js';

const ISSUER = Keypair.random();
const MAYA = Keypair.random().publicKey();
const COLLECTION = StrKey.encodeContract(Buffer.alloc(32, 7));
const OTHER_COLLECTION = StrKey.encodeContract(Buffer.alloc(32, 8));
const PASSPHRASE: string = Networks.STANDALONE;
const BASE_URI = 'https://novapass.invalid/after-hours/';
const CLOSED_AT = 1_800_000_000; // when the newest ledger closed; no driver may compare it with the real time
const OLDEST_AT = CLOSED_AT - 5_000; // when the oldest ledger the server still remembers closed
const MAX_FEE = 50_000_000;

/** A new address for every test: what one test found out about a network must not reach the next one. */
let rpcUrl: string;
let addresses = 0;

/** What a ledger driver uses. Where the picture is does not matter here, hence the cast. */
const config = (over: Partial<NftConfigOn> = {}): NftConfigOn =>
  ({
    on: true,
    canSign: true,
    ledger: 'local',
    realm: 'real',
    rpcUrl,
    networkPassphrase: PASSPHRASE,
    collection: COLLECTION,
    issuer: ISSUER.publicKey(),
    issuerSecret: ISSUER.secret(),
    baseUri: BASE_URI,
    originHost: '127.0.0.1:33023',
    artworkSha256: '0'.repeat(64),
    maxFeeStroops: MAX_FEE,
    ...over,
  }) as NftConfigOn;
const testnet: Partial<NftConfigOn> = {
  ledger: 'testnet',
  rpcUrl: 'https://rpc.example.test',
  networkPassphrase: Networks.TESTNET,
  testnetApproval: 'approval-1',
};

// ------------------------------------------------------------ transactions

const call = (over: { contract?: string; name?: string; args?: xdr.ScVal[] } = {}) =>
  new xdr.InvokeContractArgs({
    contractAddress: new Address(over.contract ?? COLLECTION).toScAddress(),
    functionName: over.name ?? 'mint',
    args: over.args ?? [new Address(MAYA).toScVal(), xdr.ScVal.scvU32(1)],
  });

const invocation = (args = call(), subInvocations: xdr.SorobanAuthorizedInvocation[] = []) =>
  new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(args),
    subInvocations,
  });

const bySource = (root = invocation()) =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: root,
  });

/** The kind that carries its own signature, nonce and expiry inside the hashed part. */
const byAddress = (root = invocation()) =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(ISSUER.publicKey()).toScAddress(),
        nonce: new xdr.Int64(1),
        signatureExpirationLedger: 600,
        signature: xdr.ScVal.scvVoid(),
      })
    ),
    rootInvocation: root,
  });

const mintOperation = (over: { args?: xdr.InvokeContractArgs; auth?: xdr.SorobanAuthorizationEntry[]; source?: string } = {}) => {
  const args = over.args ?? call();
  return Operation.invokeHostFunction({
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(args),
    auth: over.auth ?? [bySource(invocation(args))],
    source: over.source,
  });
};

interface Shape {
  /** The total fee in stroops: there is one operation, and the resource data asks for nothing more. */
  fee?: number;
  source?: string;
  operations?: xdr.Operation[];
  memo?: Memo;
  minTime?: number;
  maxTime?: number;
  minAccountSequence?: string;
  resources?: boolean;
  signers?: Keypair[];
}

/** An assembled mint, as prepareMint makes it, with one thing changed. */
function build(shape: Shape = {}): Transaction {
  const builder = new TransactionBuilder(new Account(shape.source ?? ISSUER.publicKey(), '41'), {
    fee: String(shape.fee ?? 100),
    networkPassphrase: PASSPHRASE,
    memo: shape.memo,
    timebounds: { minTime: shape.minTime ?? CLOSED_AT, maxTime: shape.maxTime ?? CLOSED_AT + 90 },
    minAccountSequence: shape.minAccountSequence,
  });
  for (const operation of shape.operations ?? [mintOperation()]) builder.addOperation(operation);
  if (shape.resources !== false) builder.setSorobanData(new SorobanDataBuilder().build());
  const tx = builder.build();
  if (shape.signers) tx.sign(...shape.signers);
  return tx;
}

const hashOf = (tx: Transaction) => tx.hash().toString('hex');

/** The same transaction with something changed in its raw envelope. */
function edited(change: (envelope: xdr.TransactionEnvelope) => void): string {
  const envelope = xdr.TransactionEnvelope.fromXDR(build().toXDR(), 'base64');
  change(envelope);
  return envelope.toXDR('base64');
}

// ------------------------------------------------------------- RPC answers

const simulated = (retval: xdr.ScVal, over: Record<string, unknown> = {}) => ({
  _parsed: true,
  id: '1',
  latestLedger: 500,
  events: [],
  transactionData: new SorobanDataBuilder(),
  minResourceFee: '1000',
  result: { auth: [], retval },
  ...over,
});
const simulationError = (error: string) => ({ _parsed: true, id: '1', latestLedger: 500, events: [], error });
const mintSimulated = (auth: xdr.SorobanAuthorizationEntry[]) =>
  simulated(xdr.ScVal.scvVoid(), { result: { auth, retval: xdr.ScVal.scvVoid() } });

/** The mint's simulation with this resource fee. The total adds the inclusion fee of 100 stroops. */
const withResourceFee = (stroops: number) => ({
  ...mintSimulated([bySource()]),
  transactionData: new SorobanDataBuilder().setResourceFee(stroops),
});

const archivedInData = () => {
  const data = new SorobanDataBuilder().build();
  data.ext(new xdr.SorobanTransactionDataExt(1, new xdr.SorobanResourcesExtV0({ archivedSorobanEntries: [0] })));
  return new SorobanDataBuilder(data);
};
const restorePreamble = () => ({ minResourceFee: '5', transactionData: new SorobanDataBuilder() });

const text = (value: string) => xdr.ScVal.scvString(value);
const symbol = (value: string) => xdr.ScVal.scvSymbol(value);
const flag = (value: boolean) => xdr.ScVal.scvBool(value);

const methodOf = (tx: unknown) =>
  (tx as { operations: Array<{ func: xdr.HostFunction }> }).operations[0].func.invokeContract().functionName().toString();

/** Answers each simulated contract function with this. */
function contractAnswers(answers: Record<string, unknown>) {
  return vi.mocked(rpc.Server.prototype.simulateTransaction).mockImplementation((async (tx: unknown) => {
    const method = methodOf(tx);
    if (!(method in answers)) throw new Error('unexpected call: ' + method);
    const answer = answers[method];
    if (answer instanceof Error) throw answer;
    return answer;
  }) as never);
}

/** A raw answer to getTransaction: no such transaction, and the ledgers the server holds. */
const notFound = (txHash: string) => ({
  status: 'NOT_FOUND',
  txHash,
  latestLedger: 500,
  latestLedgerCloseTime: String(CLOSED_AT), // the RPC writes close times as text
  oldestLedger: 10,
  oldestLedgerCloseTime: String(OLDEST_AT),
});
const answering = (over: Record<string, unknown>) => (async (txHash: string) => ({ ...notFound(txHash), ...over })) as never;

/** Every getTransaction is answered with this, however often it is asked. */
const transactionAnswer = (over: Record<string, unknown> = {}) =>
  vi.mocked(rpc.Server.prototype._getTransaction).mockImplementation(answering(over));

/** The requests are answered with these, one after the other. One more request than answers fails. */
function transactionAnswers(...overs: Array<Record<string, unknown>>) {
  const asked = vi.mocked(rpc.Server.prototype._getTransaction);
  for (const over of overs) asked.mockImplementationOnce(answering(over));
  return asked;
}

const networkAnswer = (answer: unknown) =>
  vi.mocked(rpc.Server.prototype.getNetwork).mockImplementation((async () => answer) as never);

/** What every preparation reads first: the issuer's account and the newest ledger's close time. */
const issuerAccount = () => {
  transactionAnswer();
  return vi
    .mocked(rpc.Server.prototype.getAccount)
    .mockImplementation(async () => new Account(ISSUER.publicKey(), '41'));
};

const instanceKey = () => new Contract(COLLECTION).getFootprint();

function instanceEntry(storage: xdr.ScMapEntry[] | null, liveUntilLedgerSeq = 9_000) {
  const val = xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: new Address(COLLECTION).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({ executable: xdr.ContractExecutable.contractExecutableStellarAsset(), storage })
      ),
    })
  );
  return { key: instanceKey(), val, liveUntilLedgerSeq };
}

const metadata = () => [
  new xdr.ScMapEntry({
    key: xdr.ScVal.scvVec([symbol('Owner')]),
    val: new Address(ISSUER.publicKey()).toScVal(),
  }),
  new xdr.ScMapEntry({
    key: xdr.ScVal.scvVec([symbol('Metadata')]),
    val: xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: symbol('base_uri'), val: text(BASE_URI) }),
      new xdr.ScMapEntry({ key: symbol('name'), val: text('After Hours') }),
      new xdr.ScMapEntry({ key: symbol('symbol'), val: text('AFTR') }),
    ]),
  }),
];

const ledgerEntries = (answer: unknown) =>
  vi.mocked(rpc.Server.prototype.getLedgerEntries).mockResolvedValue(answer as never);

const collectionAnswers = () => ({
  issuer: simulated(new Address(ISSUER.publicKey()).toScVal()),
  name: simulated(text('After Hours')),
  symbol: simulated(text('AFTR')),
});

const sendAnswers = (status: string, hash?: string) =>
  vi.mocked(rpc.Server.prototype.sendTransaction).mockImplementation((async (tx: Transaction) => ({
    status,
    hash: hash ?? hashOf(tx),
    latestLedger: 500,
    latestLedgerCloseTime: CLOSED_AT,
  })) as never);

// ----------------------------------------------------------------- sending

/** A permission that lasts longer than the test, on both clocks. */
const inTime = (): SubmitLimits => ({ notAfter: new Date(Date.now() + 60_000), signBefore: performance.now() + 60_000 });

/** The clock that never jumps, from now on moved by the test alone. A whole number, so that sums are exact. */
function monotonicClock() {
  let now = Math.ceil(performance.now());
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  return {
    now: () => now,
    pass: (ms: number) => {
      now += ms;
    },
  };
}

/** A driver whose network is known, as the worker has it before a send. */
async function readyLedger(over: Partial<NftConfigOn> = {}) {
  const ledger = ledgerFor(config(over));
  await ledger.ready();
  return ledger;
}

// ------------------------------------------------------------------- setup

const logs = ['log', 'info', 'warn', 'error', 'debug'] as const;

beforeEach(() => {
  addresses += 1;
  rpcUrl = 'http://127.0.0.1:' + (20_000 + addresses) + '/rpc';
  for (const level of logs) vi.spyOn(console, level).mockImplementation(() => {});
  // Nothing in this file may reach a network: every method a test does not answer fails. The tests change
  // these spies through vi.mocked; a second spy on the same method would not be taken off cleanly.
  const methods = rpc.Server.prototype as unknown as Record<string, () => Promise<unknown>>;
  const answered = ['getAccount', 'simulateTransaction', 'getLedgerEntries', '_getTransaction', 'sendTransaction', 'getNetwork'];
  for (const method of answered) {
    vi.spyOn(methods, method).mockRejectedValue(new Error('not answered in this test: ' + method));
  }
  networkAnswer({ passphrase: PASSPHRASE, protocolVersion: '23' });
});

afterEach(() => {
  // The drivers never log, least of all an error object that holds a signed transaction.
  for (const level of logs) expect(console[level]).not.toHaveBeenCalled();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('RPC ledger: which network', () => {
  it('is the driver for a local network and for Testnet', () => {
    expect(ledgerFor(config()).mode).toBe('local');
    expect(ledgerFor(config(testnet)).mode).toBe('testnet');
  });

  it.each([
    ['a local network that is not on loopback', { rpcUrl: 'https://rpc.example.test' }],
    ['an address that only begins like loopback', { rpcUrl: 'https://127.0.0.1.example.test/rpc' }],
    ['a local network with the Testnet passphrase', { networkPassphrase: Networks.TESTNET }],
    ['the same with an approval', { networkPassphrase: Networks.TESTNET, testnetApproval: 'approval-1' }],
    ['Testnet with another passphrase', { ...testnet, networkPassphrase: PASSPHRASE }],
    ['a local network with the public passphrase', { networkPassphrase: Networks.PUBLIC }],
    ['the public network called Testnet', { ...testnet, networkPassphrase: Networks.PUBLIC }],
  ] as Array<[string, Partial<NftConfigOn>]>)('refuses %s', (_what, over) => {
    expect(() => ledgerFor(config(over))).toThrow('nft_network_refused');
  });

  it.each([
    ['a list that holds the name', ['testnet']],
    ['an object that turns into the name', { toString: () => 'testnet' }],
    ['a text object', Object('testnet')],
    ['other letters', 'Testnet'],
    ['a space in front', ' testnet'],
    ['a name that every object has', '__proto__'],
    ['a number', 1],
    ['nothing', undefined],
  ])('takes a kind only as one of the plain names, and never past the question for the approval: %s', (_what, kind) => {
    const settings = config({ ...testnet, testnetApproval: undefined, ledger: kind as never });
    expect(() => ledgerFor(settings)).toThrow('nft_ledger_kind_refused');
    expect(() => new RpcLedger(settings)).toThrow('nft_ledger_kind_refused'); // the code that signs asks by itself
  });

  it.each([undefined, '', '  '])('refuses Testnet when the configuration carries no approval (%j)', (testnetApproval) => {
    expect(() => ledgerFor(config({ ...testnet, testnetApproval }))).toThrow('nft_testnet_not_approved');
  });

  it('refuses plain http outside loopback and a missing URL', () => {
    expect(() => ledgerFor(config({ ...testnet, rpcUrl: 'http://rpc.example.test' }))).toThrow(/insecure|allowHttp/i);
    expect(() => ledgerFor(config({ rpcUrl: undefined }))).toThrow('nft_rpc_not_configured');
  });
});

describe('RPC ledger: the network the RPC says it serves', () => {
  const HASH = 'c'.repeat(64);

  /** Everything is answered as if all were well, so that only the network can be what stops a call. */
  function allWell() {
    issuerAccount();
    contractAnswers({
      ...collectionAnswers(),
      is_issued: simulated(flag(false)),
      mint: mintSimulated([bySource()]),
    });
    ledgerEntries({ entries: [], latestLedger: 500 });
    sendAnswers('PENDING');
  }

  it.each([
    ['another network', { passphrase: Networks.TESTNET }],
    ['the public network', { passphrase: Networks.PUBLIC }],
    ['no passphrase', {}],
    ['nothing', undefined],
  ])('nothing is read, prepared or sent when it reports %s', async (_what, answer) => {
    allWell();
    networkAnswer(answer);
    const ledger = ledgerFor(config());
    const reads = [
      () => ledger.ready(),
      () => ledger.collection(),
      () => ledger.isIssued(1),
      () => ledger.ownerOf(1),
      () => ledger.tokenUri(1),
      () => ledger.accountControl(MAYA),
      () => ledger.lookup(HASH),
      () => ledger.prepareMint(MAYA, 1, 90),
    ];
    for (const run of reads) await expect(run()).rejects.toBeInstanceOf(LedgerUnavailable);
    const tx = build();
    await expect(ledger.submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('not_sent');

    const server = rpc.Server.prototype;
    for (const method of [server.getAccount, server.simulateTransaction, server.getLedgerEntries, server._getTransaction]) {
      expect(method).not.toHaveBeenCalled();
    }
    expect(server.sendTransaction).not.toHaveBeenCalled();
  });

  it('is asked for once for all driver objects, and again after a doubt', async () => {
    allWell();
    const asked = vi.mocked(rpc.Server.prototype.getNetwork).mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(ledgerFor(config()).ready()).rejects.toBeInstanceOf(LedgerUnavailable);
    networkAnswer({ passphrase: Networks.TESTNET });
    await expect(ledgerFor(config()).ready()).rejects.toBeInstanceOf(LedgerUnavailable);
    expect(asked).toHaveBeenCalledTimes(2); // neither failure was remembered

    networkAnswer({ passphrase: PASSPHRASE });
    // Two driver objects at the same moment share the one question.
    await Promise.all([ledgerFor(config()).ready(), ledgerFor(config()).isIssued(1)]);
    expect(asked).toHaveBeenCalledTimes(3);

    await ledgerFor(config()).ready();
    await expect(ledgerFor(config()).isIssued(1)).resolves.toEqual({ issued: false, ledger: 500 });
    await expect(ledgerFor(config()).prepareMint(MAYA, 1, 90)).resolves.toMatchObject({ maxTime: expect.any(Date) as Date });
    const tx = build();
    await expect(ledgerFor(config()).submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('accepted');
    expect(asked).toHaveBeenCalledTimes(3);
  });

  it('is known for that address and that passphrase only', async () => {
    allWell();
    await ledgerFor(config()).ready();
    const tx = build();
    const others: Array<Partial<NftConfigOn>> = [
      { rpcUrl: rpcUrl + '/other' },
      { networkPassphrase: Networks.SANDBOX },
    ];
    for (const over of others) {
      await expect(ledgerFor(config(over)).submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('not_sent');
    }
    // The server of the known address does not serve the other network, and it is asked again to find out.
    await expect(ledgerFor(config({ networkPassphrase: Networks.SANDBOX })).ready()).rejects.toBeInstanceOf(LedgerUnavailable);
    expect(rpc.Server.prototype.getNetwork).toHaveBeenCalledTimes(2);
  });

  it('is known for 60 seconds: after that a read asks again, and a send does not', async () => {
    const clock = monotonicClock();
    allWell();
    const { getNetwork, sendTransaction } = rpc.Server.prototype;
    const ledger = await readyLedger();
    const tx = build();
    const submit = () => ledger.submit(tx.toXDR(), hashOf(tx), inTime());
    clock.pass(59_999);
    await ledger.ready();
    await expect(submit()).resolves.toBe('accepted');
    expect(getNetwork).toHaveBeenCalledTimes(1);

    clock.pass(1);
    await expect(submit()).resolves.toBe('not_sent');
    expect(getNetwork).toHaveBeenCalledTimes(1);
    expect(sendTransaction).toHaveBeenCalledTimes(1);
    await expect(ledger.isIssued(1)).resolves.toEqual({ issued: false, ledger: 500 });
    expect(getNetwork).toHaveBeenCalledTimes(2);
    await expect(submit()).resolves.toBe('accepted');
  });

  it('the 60 seconds count from the question, not from its answer', async () => {
    const clock = monotonicClock();
    vi.mocked(rpc.Server.prototype.getNetwork).mockImplementation((async () => {
      clock.pass(4_000);
      return { passphrase: PASSPHRASE };
    }) as never);
    const ledger = await readyLedger();
    clock.pass(55_999);
    await ledger.ready();
    expect(rpc.Server.prototype.getNetwork).toHaveBeenCalledTimes(1);
    clock.pass(1);
    await ledger.ready();
    expect(rpc.Server.prototype.getNetwork).toHaveBeenCalledTimes(2);
  });

  it('another server behind the same address is refused once the 60 seconds are over', async () => {
    const clock = monotonicClock();
    allWell();
    const ledger = await readyLedger();
    networkAnswer({ passphrase: Networks.TESTNET });
    clock.pass(60_000);
    await expect(ledger.isIssued(1)).rejects.toThrow('network_mismatch');
    expect(rpc.Server.prototype.simulateTransaction).not.toHaveBeenCalled();
  });

  const never = () => new Promise(() => {});
  const failing = (code: string) => async () => {
    throw Object.assign(new Error(code), { code });
  };

  it.each([
    ['cannot be made', failing('ECONNREFUSED')],
    ['is cut', failing('ECONNRESET')],
    ['gets no answer in time', never],
  ])('is forgotten at once when a connection %s, and another server behind the address is refused', async (_what, fail) => {
    allWell();
    const { getNetwork, sendTransaction, simulateTransaction } = rpc.Server.prototype;
    const ledger = await readyLedger();
    vi.useFakeTimers();
    vi.mocked(simulateTransaction).mockImplementationOnce(fail as never);
    const failed = expect(ledger.isIssued(1)).rejects.toThrow('rpc_unavailable');
    await vi.advanceTimersByTimeAsync(5_000);
    await failed;

    const other = ledgerFor(config()); // what one driver object met holds for all of them
    const tx = build();
    await expect(other.submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('not_sent');
    expect(sendTransaction).not.toHaveBeenCalled();
    networkAnswer({ passphrase: Networks.TESTNET });
    await expect(other.isIssued(1)).rejects.toThrow('network_mismatch');
    expect(simulateTransaction).toHaveBeenCalledTimes(1); // the one that failed

    networkAnswer({ passphrase: PASSPHRASE });
    await expect(other.isIssued(1)).resolves.toEqual({ issued: false, ledger: 500 });
    expect(getNetwork).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['simulateTransaction', (ledger) => ledger.isIssued(1)],
    ['_getTransaction', (ledger) => ledger.lookup(HASH)],
    ['getLedgerEntries', (ledger) => ledger.accountControl(MAYA)],
    ['getAccount', (ledger) => ledger.prepareMint(MAYA, 1, 90)],
  ] as Array<['simulateTransaction' | '_getTransaction' | 'getLedgerEntries' | 'getAccount', (ledger: NftLedger) => Promise<unknown>]>)(
    'is forgotten whichever read was cut: %s',
    async (method, read) => {
      allWell();
      const ledger = await readyLedger();
      vi.mocked(rpc.Server.prototype[method]).mockImplementationOnce(failing('ECONNRESET') as never);
      await expect(read(ledger)).rejects.toBeInstanceOf(LedgerUnavailable);
      const tx = build();
      await expect(ledger.submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('not_sent');
    }
  );

  it('is forgotten when a send was cut', async () => {
    allWell();
    const ledger = await readyLedger();
    const send = vi.mocked(rpc.Server.prototype.sendTransaction).mockImplementationOnce(failing('ECONNRESET') as never);
    const tx = build();
    await expect(ledger.submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('unknown');
    await expect(ledger.submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('not_sent');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('stays known when the server itself answers with an error', async () => {
    allWell();
    const ledger = await readyLedger();
    vi.mocked(rpc.Server.prototype.simulateTransaction).mockRejectedValueOnce({ code: -32603, message: 'internal error' });
    await expect(ledger.isIssued(1)).rejects.toBeInstanceOf(LedgerUnavailable);
    const tx = build();
    await expect(ledger.submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('accepted');
    expect(rpc.Server.prototype.getNetwork).toHaveBeenCalledTimes(1);
  });

  it('an answer that was asked for before a connection was lost is not remembered', async () => {
    const clock = monotonicClock();
    allWell();
    const { getNetwork, simulateTransaction } = rpc.Server.prototype;
    const ledger = await readyLedger();
    let cut: (error: Error) => void = () => {};
    let answer: (value: unknown) => void = () => {};
    vi.mocked(simulateTransaction).mockReturnValueOnce(new Promise((_, reject) => (cut = reject)) as never);
    const read = expect(ledger.isIssued(1)).rejects.toThrow('rpc_unavailable');
    await vi.waitFor(() => expect(simulateTransaction).toHaveBeenCalledTimes(1));

    clock.pass(60_000);
    vi.mocked(getNetwork).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)) as never);
    const ready = expect(ledger.ready()).rejects.toThrow('connection_lost');
    cut(new Error('ECONNRESET'));
    await read;
    answer({ passphrase: PASSPHRASE });
    await ready;

    const tx = build();
    await expect(ledger.submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('not_sent');
    await ledger.ready();
    expect(getNetwork).toHaveBeenCalledTimes(3);
    await expect(ledger.submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('accepted');
  });

  it('needs no key', async () => {
    await expect(ledgerFor(config({ canSign: false, issuerSecret: undefined })).ready()).resolves.toBeUndefined();
  });

  it('is doubt when the RPC does not answer', async () => {
    vi.useFakeTimers();
    vi.mocked(rpc.Server.prototype.getNetwork).mockReturnValue(new Promise(() => {}) as never);
    const ready = expect(ledgerFor(config()).ready()).rejects.toBeInstanceOf(LedgerUnavailable);
    await vi.advanceTimersByTimeAsync(5_000);
    await ready;
  });
});

describe('RPC ledger: reads', () => {
  const doubts: Array<[string, unknown]> = [
    ['a network error', new Error('ECONNREFUSED')],
    ['a missing entry', simulationError('HostError: Error(Storage, MissingValue)')],
    ['"no such token" from the library', simulationError('HostError: Error(Contract, #200)')],
    ['entries that need restoring first', simulated(flag(false), { restorePreamble: restorePreamble() })],
    ['entries that would be restored on the way', simulated(flag(false), { transactionData: archivedInData() })],
    ['a value of another type', simulated(xdr.ScVal.scvU32(0))],
    ['no value', simulated(flag(false), { result: undefined })],
    ['no ledger sequence', simulated(flag(false), { latestLedger: undefined })],
  ];

  it('reads is_issued with the ledger of that same answer', async () => {
    const spy = contractAnswers({ is_issued: simulated(flag(true)) });
    await expect(ledgerFor(config()).isIssued(7)).resolves.toEqual({ issued: true, ledger: 500 });
    contractAnswers({ is_issued: simulated(flag(false), { latestLedger: 501 }) });
    await expect(ledgerFor(config()).isIssued(7)).resolves.toEqual({ issued: false, ledger: 501 });
    const asked = spy.mock.calls[0][0] as unknown as { source: string };
    expect(asked.source).toBe(ISSUER.publicKey());
  });

  it.each(doubts)('is_issued: %s is doubt, never "not issued"', async (_what, answer) => {
    contractAnswers({ is_issued: answer });
    await expect(ledgerFor(config()).isIssued(1)).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(ledgerFor(config()).ownerOf(1)).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(ledgerFor(config()).tokenUri(1)).rejects.toBeInstanceOf(LedgerUnavailable);
  });

  it.each(doubts)('owner_of and token_uri: %s is doubt, never "no owner"', async (_what, answer) => {
    contractAnswers({ is_issued: simulated(flag(true)), owner_of: answer, token_uri: answer });
    await expect(ledgerFor(config()).ownerOf(1)).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(ledgerFor(config()).tokenUri(1)).rejects.toBeInstanceOf(LedgerUnavailable);
  });

  it('a number that was not issued has no owner and no address, and is not asked for', async () => {
    const spy = contractAnswers({ is_issued: simulated(flag(false)) });
    await expect(ledgerFor(config()).ownerOf(1)).resolves.toEqual({ owner: null, ledger: 500 });
    await expect(ledgerFor(config()).tokenUri(1)).resolves.toEqual({ uri: null, ledger: 500 });
    expect(spy.mock.calls.map(([tx]) => methodOf(tx))).toEqual(['is_issued', 'is_issued']);
  });

  it('reads the owner and the address at their own ledger', async () => {
    contractAnswers({
      is_issued: simulated(flag(true)),
      owner_of: simulated(new Address(MAYA).toScVal(), { latestLedger: 502 }),
      token_uri: simulated(text(BASE_URI + '1'), { latestLedger: 503 }),
    });
    await expect(ledgerFor(config()).ownerOf(1)).resolves.toEqual({ owner: MAYA, ledger: 502 });
    await expect(ledgerFor(config()).tokenUri(1)).resolves.toEqual({ uri: BASE_URI + '1', ledger: 503 });
  });

  it('gives up on a server that does not answer', async () => {
    vi.useFakeTimers();
    vi.mocked(rpc.Server.prototype.simulateTransaction).mockReturnValue(new Promise(() => {}) as never);
    const read = expect(ledgerFor(config()).isIssued(1)).rejects.toBeInstanceOf(LedgerUnavailable);
    await vi.advanceTimersByTimeAsync(5_000);
    await read;
  });
});

describe('RPC ledger: the collection', () => {
  it('reads the issuer, name and symbol from the contract and the base URI from its storage', async () => {
    ledgerEntries({ entries: [instanceEntry(metadata())], latestLedger: 500 });
    contractAnswers(collectionAnswers());
    await expect(ledgerFor(config()).collection()).resolves.toEqual({
      exists: true,
      issuer: ISSUER.publicKey(),
      baseUri: BASE_URI,
      name: 'After Hours',
      symbol: 'AFTR',
    });
  });

  it('does not exist only when the entry is missing and the simulator cannot call it either', async () => {
    ledgerEntries({ entries: [], latestLedger: 500 });
    const missing = 'HostError: Error(Storage, MissingValue)';
    for (const error of [missing, missing + '\n\nEvent log (newest first):\n   0: [Diagnostic Event] topics:[error]']) {
      contractAnswers({ issuer: simulationError(error) });
      await expect(ledgerFor(config()).collection()).resolves.toEqual({ exists: false });
    }
  });

  it.each([
    ['a contract that still answers', simulated(new Address(ISSUER.publicKey()).toScVal())],
    ['a contract that needs restoring', simulated(xdr.ScVal.scvVoid(), { restorePreamble: restorePreamble() })],
    ['a simulator that cannot be reached', new Error('ECONNREFUSED')],
    ['a resource limit', simulationError('HostError: Error(Budget, ExceededLimit)')],
    ['an error of the contract', simulationError('HostError: Error(Contract, #1)')],
    ['another storage error', simulationError('HostError: Error(Storage, InvalidAction)')],
    ['an internal error', simulationError('internal error')],
    ['an error without a reason', simulationError('')],
    [
      'a missing value that only the event log mentions',
      simulationError('HostError: Error(Budget, ExceededLimit)\n\nEvent log:\n   0: Error(Storage, MissingValue)'),
    ],
  ])('a missing entry beside %s is doubt', async (_what, issuer) => {
    ledgerEntries({ entries: [], latestLedger: 500 });
    contractAnswers({ issuer });
    await expect(ledgerFor(config()).collection()).rejects.toBeInstanceOf(LedgerUnavailable);
  });

  it.each([
    ['an answer without a ledger', () => ({ entries: [] })],
    ['an instance whose time has run out', () => ({ entries: [instanceEntry(metadata(), 499)], latestLedger: 500 })],
    ['storage without the details', () => ({ entries: [instanceEntry([])], latestLedger: 500 })],
    ['no storage', () => ({ entries: [instanceEntry(null)], latestLedger: 500 })],
    [
      'an entry nobody asked for',
      () => ({
        entries: [{ ...instanceEntry(metadata()), key: new Contract(OTHER_COLLECTION).getFootprint() }],
        latestLedger: 500,
      }),
    ],
  ])('%s is doubt', async (_what, answer) => {
    ledgerEntries(answer());
    contractAnswers(collectionAnswers());
    await expect(ledgerFor(config()).collection()).rejects.toBeInstanceOf(LedgerUnavailable);
  });

  it('a failed read of the entry is doubt', async () => {
    vi.mocked(rpc.Server.prototype.getLedgerEntries).mockRejectedValue({ code: -32603, message: 'internal error' });
    await expect(ledgerFor(config()).collection()).rejects.toBeInstanceOf(LedgerUnavailable);
  });
});

describe('RPC ledger: the kind of account', () => {
  const furtherSigner = (weight: number) =>
    new xdr.Signer({ key: xdr.SignerKey.signerKeyTypeEd25519(Keypair.random().rawPublicKey()), weight });

  const accountEntry = (thresholds: number[], signers: xdr.Signer[] = []) => {
    const accountId = Keypair.fromPublicKey(MAYA).xdrAccountId();
    return {
      key: xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })),
      val: xdr.LedgerEntryData.account(
        new xdr.AccountEntry({
          accountId,
          balance: new xdr.Int64(100_000_000),
          seqNum: new xdr.Int64(1),
          numSubEntries: signers.length,
          inflationDest: null,
          flags: 0,
          homeDomain: '',
          thresholds: Buffer.from(thresholds),
          signers,
          ext: new xdr.AccountEntryExt(0),
        })
      ),
    };
  };

  it.each([
    ['single_key', [1, 0, 0, 0]],
    ['single_key', [10, 1, 5, 10]],
    ['other', [1, 0, 0, 2]],
    ['other', [1, 2, 0, 0]],
    ['other', [0, 0, 0, 0]],
  ])('%s for master weight and thresholds %j', async (kind, thresholds) => {
    ledgerEntries({ entries: [accountEntry(thresholds)], latestLedger: 500 });
    await expect(ledgerFor(config()).accountControl(MAYA)).resolves.toBe(kind);
  });

  it.each([1, 10, 0])('a further signer of weight %i makes it other, although the master key alone is enough', async (weight) => {
    ledgerEntries({ entries: [accountEntry([10, 1, 5, 10], [furtherSigner(weight)])], latestLedger: 500 });
    await expect(ledgerFor(config()).accountControl(MAYA)).resolves.toBe('other');
  });

  it('tells an account that does not exist from one that could not be read', async () => {
    ledgerEntries({ entries: [], latestLedger: 500 });
    await expect(ledgerFor(config()).accountControl(MAYA)).resolves.toBe('not_created');
    vi.mocked(rpc.Server.prototype.getLedgerEntries).mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(ledgerFor(config()).accountControl(MAYA)).rejects.toBeInstanceOf(LedgerUnavailable);
  });

  it('a contract address is not a single key', async () => {
    await expect(ledgerFor(config()).accountControl(COLLECTION)).resolves.toBe('other');
  });
});

describe('RPC ledger: preparing a mint', () => {
  it('returns the final transaction, unsigned, with the hash and the time read back from it', async () => {
    issuerAccount();
    const simulate = contractAnswers({ mint: mintSimulated([bySource()]) });
    // Only the public key is needed.
    const ledger = ledgerFor(config({ issuerSecret: undefined, canSign: false }));
    const prepared = await ledger.prepareMint(MAYA, 1, 90);

    const tx = new Transaction(prepared.unsignedXdr, PASSPHRASE);
    expect(tx.signatures).toEqual([]);
    expect(tx.source).toBe(ISSUER.publicKey());
    expect(tx.sequence).toBe('42');
    expect(tx.operations).toHaveLength(1);
    expect(prepared.txHash).toBe(hashOf(tx));
    expect(prepared.maxTime).toEqual(new Date(Number(tx.timeBounds?.maxTime) * 1000));
    expect(prepared.ledgerClosedAt).toEqual(new Date(Number(tx.timeBounds?.minTime) * 1000));
    expect(ledger.describe(prepared.unsignedXdr)).toEqual({
      hash: prepared.txHash,
      collection: COLLECTION,
      source: ISSUER.publicKey(),
      to: MAYA,
      tokenNumber: 1,
      minTime: prepared.ledgerClosedAt,
      maxTime: prepared.maxTime,
    });
    expect(simulate).toHaveBeenCalledTimes(1);
    expect(rpc.Server.prototype.sendTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ['years behind', 1_500_000_000],
    ['years ahead of', 4_000_000_000],
  ])('counts the validity from the newest ledger, also when its clock is %s this server', async (_what, closedAt) => {
    issuerAccount();
    transactionAnswer({ latestLedgerCloseTime: String(closedAt) });
    contractAnswers({ mint: mintSimulated([bySource()]) });
    const ledger = ledgerFor(config());
    const prepared = await ledger.prepareMint(MAYA, 1, 90);
    expect(prepared.ledgerClosedAt).toEqual(new Date(closedAt * 1000));
    expect(prepared.maxTime).toEqual(new Date((closedAt + 90) * 1000));
    // It starts with that ledger too: the bytes alone say in which ledgers it can be.
    const { timeBounds } = new Transaction(prepared.unsignedXdr, PASSPHRASE);
    expect(timeBounds).toEqual({ minTime: String(closedAt), maxTime: String(closedAt + 90) });
    expect(ledger.describe(prepared.unsignedXdr)).toMatchObject({
      minTime: prepared.ledgerClosedAt,
      maxTime: prepared.maxTime,
    });
  });

  it.each([
    ['missing', undefined],
    ['0', '0'],
    ['no time', 'yesterday'],
  ])('waits when the newest close time is %s, instead of using its own clock', async (_what, latestLedgerCloseTime) => {
    issuerAccount();
    transactionAnswer({ latestLedgerCloseTime });
    contractAnswers({ mint: mintSimulated([bySource()]) });
    await expect(ledgerFor(config()).prepareMint(MAYA, 1, 90)).rejects.toBeInstanceOf(LedgerUnavailable);
  });

  it('accepts a total fee of exactly the ceiling', async () => {
    issuerAccount();
    contractAnswers({ mint: withResourceFee(MAX_FEE - 100) });
    const { unsignedXdr } = await ledgerFor(config()).prepareMint(MAYA, 1, 90);
    expect(new Transaction(unsignedXdr, PASSPHRASE).fee).toBe(String(MAX_FEE));
  });

  it.each([
    ['one stroop above the ceiling', MAX_FEE - 99, MAX_FEE],
    ['one stroop above a lower ceiling', 900, 999],
    ['more than an envelope can carry', 5_000_000_000, MAX_FEE],
  ])('refuses a total fee of %s', async (_what, resourceFee, maxFeeStroops) => {
    issuerAccount();
    contractAnswers({ mint: withResourceFee(resourceFee) });
    const refused = ledgerFor(config({ maxFeeStroops })).prepareMint(MAYA, 1, 90);
    await expect(refused).rejects.toBeInstanceOf(MintRefused);
    await expect(refused).rejects.toMatchObject({ code: 'fee_over_ceiling' });
  });

  const eventLog = '\n\nEvent log (newest first):\n   0: [Diagnostic Event] topics:[error, Error(Contract, #1)]';

  it.each([
    ['already_issued', 'HostError: Error(Contract, #1)'],
    ['invalid_number', 'HostError: Error(Contract, #2)'],
    ['other', 'HostError: Error(Contract, #200)'],
    ['other', 'HostError: Error(Contract, #12)'],
    ['not_issuer', 'HostError: Error(Auth, InvalidAction)'],
  ])('is refused with %s for %s', async (code, firstLine) => {
    issuerAccount();
    contractAnswers({ mint: simulationError(firstLine + eventLog) });
    const refused = ledgerFor(config()).prepareMint(MAYA, 1, 90);
    await expect(refused).rejects.toBeInstanceOf(MintRefused);
    await expect(refused).rejects.toMatchObject({ code });
  });

  it.each([
    ['a missing entry, whatever the event log mentions', simulationError('HostError: Error(Storage, MissingValue)' + eventLog)],
    ['a resource limit', simulationError('HostError: Error(Budget, ExceededLimit)')],
    ['entries that need restoring first', { ...mintSimulated([bySource()]), restorePreamble: restorePreamble() }],
    ['entries that would be restored on the way', { ...mintSimulated([bySource()]), transactionData: archivedInData() }],
    ['no result', simulated(xdr.ScVal.scvVoid(), { result: undefined })],
    ['a network error', new Error('ECONNREFUSED')],
  ])('waits, instead of ending the request, for %s', async (_what, answer) => {
    issuerAccount();
    contractAnswers({ mint: answer });
    await expect(ledgerFor(config()).prepareMint(MAYA, 1, 90)).rejects.toBeInstanceOf(LedgerUnavailable);
  });

  it('waits when the issuer account cannot be read', async () => {
    issuerAccount();
    contractAnswers({ mint: mintSimulated([bySource()]) });
    vi.mocked(rpc.Server.prototype.getAccount).mockRejectedValue(new Error('Account not found'));
    await expect(ledgerFor(config()).prepareMint(MAYA, 1, 90)).rejects.toBeInstanceOf(LedgerUnavailable);
  });

  it.each([
    ['an address credential, which signs inside the hashed part', [byAddress()]],
    ['no authorization', []],
    ['a second authorization', [bySource(), bySource()]],
    ['an address credential beside the right one', [bySource(), byAddress()]],
    ['a sub-invocation', [bySource(invocation(call(), [invocation(call({ name: 'transfer' }))]))]],
    ['the authorization of another call', [bySource(invocation(call({ name: 'approve' })))]],
    ['the authorization of another number', [bySource(invocation(call({ args: [new Address(MAYA).toScVal(), xdr.ScVal.scvU32(2)] })))]],
    ['the authorization of another contract', [bySource(invocation(call({ contract: OTHER_COLLECTION })))]],
  ])('refuses %s', async (_what, auth) => {
    issuerAccount();
    contractAnswers({ mint: mintSimulated(auth) });
    await expect(ledgerFor(config()).prepareMint(MAYA, 1, 90)).rejects.toMatchObject({ name: 'MintRefused', code: 'other' });
  });

  it.each(['40', '42', '4294967337'])('refuses a final transaction with another sequence number: built on %s instead of 41', async (before) => {
    issuerAccount();
    contractAnswers({ mint: mintSimulated([bySource()]) });
    const { cloneFrom } = TransactionBuilder; // what the SDK assembles the final transaction with
    vi.spyOn(TransactionBuilder, 'cloneFrom').mockImplementation((tx, options) => {
      const builder = cloneFrom(tx, options);
      (builder as unknown as { source: Account }).source = new Account(ISSUER.publicKey(), before);
      return builder;
    });
    await expect(ledgerFor(config()).prepareMint(MAYA, 1, 90)).rejects.toMatchObject({ name: 'MintRefused', code: 'other' });
    expect(TransactionBuilder.cloneFrom).toHaveBeenCalledTimes(1);
  });

  it('refuses a final transaction with another source account', async () => {
    issuerAccount();
    contractAnswers({ mint: mintSimulated([bySource()]) });
    vi.mocked(rpc.Server.prototype.getAccount).mockResolvedValue(new Account(MAYA, '41'));
    await expect(ledgerFor(config()).prepareMint(MAYA, 1, 90)).rejects.toMatchObject({ name: 'MintRefused', code: 'other' });
  });

  it('refuses numbers, destinations and validities that make no sense, without asking the network', async () => {
    const ledger = ledgerFor(config());
    for (const n of [0, -1, 1.5, 4_294_967_296]) {
      await expect(ledger.prepareMint(MAYA, n, 90)).rejects.toMatchObject({ code: 'invalid_number' });
    }
    await expect(ledger.prepareMint(COLLECTION, 1, 90)).rejects.toMatchObject({ code: 'other' });
    await expect(ledger.prepareMint(MAYA, 1, 0)).rejects.toMatchObject({ code: 'other' }); // 0 would mean "for ever"
    expect(rpc.Server.prototype.getAccount).not.toHaveBeenCalled();
  });
});

describe('RPC ledger: describe', () => {
  it('says what the bytes are', () => {
    const tx = build();
    expect(ledgerFor(config()).describe(tx.toXDR())).toEqual({
      hash: hashOf(tx),
      collection: COLLECTION,
      source: ISSUER.publicKey(),
      to: MAYA,
      tokenNumber: 1,
      minTime: new Date(CLOSED_AT * 1000),
      maxTime: new Date((CLOSED_AT + 90) * 1000),
    });
  });

  it('gives another hash on another network', () => {
    const tx = build();
    const other = ledgerFor(config({ networkPassphrase: Networks.SANDBOX }));
    expect(other.describe(tx.toXDR()).hash).not.toBe(hashOf(tx));
  });

  const wrongCall = (args: xdr.InvokeContractArgs) => build({ operations: [mintOperation({ args })] }).toXDR();
  const wrongAuth = (auth: xdr.SorobanAuthorizationEntry[]) => build({ operations: [mintOperation({ auth })] }).toXDR();
  const to = new Address(MAYA).toScVal();

  it.each([
    ['nothing', () => ''],
    ['bytes that are no envelope', () => Buffer.from('mint please').toString('base64')],
    ['loose base64', () => build().toXDR() + '\n'],
    ['a signed envelope', () => build({ signers: [ISSUER] }).toXDR()],
    ['a signature by anyone', () => build({ signers: [Keypair.random()] }).toXDR()],
    ['a fee bump', () => TransactionBuilder.buildFeeBumpTransaction(ISSUER, '1000', build(), PASSPHRASE).toXDR()],
    ['another source account', () => build({ source: MAYA }).toXDR()],
    ['a memo', () => build({ memo: Memo.text('hello') }).toXDR()],
    ['no time bounds', () => edited((envelope) => envelope.v1().tx().cond(xdr.Preconditions.precondNone()))],
    ['no latest valid time', () => build({ maxTime: 0 }).toXDR()],
    ['an earliest valid time of 0: the earlier form of these bytes', () => build({ minTime: 0 }).toXDR()],
    ['an earliest valid time that is the latest one', () => build({ minTime: CLOSED_AT + 90 }).toXDR()],
    ['an earliest valid time after the latest one', () => build({ minTime: CLOSED_AT + 91 }).toXDR()],
    ['another precondition', () => build({ minAccountSequence: '5' }).toXDR()],
    ['no resource data: never assembled', () => build({ resources: false }).toXDR()],
    ['no operation', () => edited((envelope) => envelope.v1().tx().operations([]))],
    ['an extra operation', () => build({ operations: [mintOperation(), mintOperation()] }).toXDR()],
    ['an operation with its own source', () => build({ operations: [mintOperation({ source: MAYA })] }).toXDR()],
    ['another kind of operation', () => build({ operations: [Operation.bumpSequence({ bumpTo: '99' })] }).toXDR()],
    ['another function', () => wrongCall(call({ name: 'transfer' }))],
    ['too few arguments', () => wrongCall(call({ args: [to] }))],
    ['too many arguments', () => wrongCall(call({ args: [to, xdr.ScVal.scvU32(1), xdr.ScVal.scvU32(1)] }))],
    ['a number of another type', () => wrongCall(call({ args: [to, xdr.ScVal.scvI32(1)] }))],
    ['a destination of another type', () => wrongCall(call({ args: [text(MAYA), xdr.ScVal.scvU32(1)] }))],
    ['an address credential', () => wrongAuth([byAddress()])],
    ['no authorization', () => wrongAuth([])],
    ['two authorizations', () => wrongAuth([bySource(), bySource()])],
    ['a sub-invocation', () => wrongAuth([bySource(invocation(call(), [invocation()]))])],
    ['the authorization of another call', () => wrongAuth([bySource(invocation(call({ contract: OTHER_COLLECTION })))])],
  ])('throws for %s', (_what, bytes) => {
    const xdrBytes = bytes(); // made outside the assertion, so that a mistake in the fixture is not taken for a refusal
    expect(() => ledgerFor(config()).describe(xdrBytes)).toThrow(/^not_an_unsigned_mint/);
  });
});

describe('RPC ledger: submit', () => {
  it.each([
    ['PENDING', 'accepted'],
    ['DUPLICATE', 'accepted'],
    ['ERROR', 'rejected'],
    ['TRY_AGAIN_LATER', 'unknown'],
    ['SOMETHING_NEW', 'unknown'],
  ])('%s is %s', async (status, result) => {
    sendAnswers(status);
    const tx = build();
    const ledger = await readyLedger();
    await expect(ledger.submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe(result);
  });

  it('signs and sends nothing while the network is not known, and does not ask for it', async () => {
    const send = sendAnswers('PENDING');
    const sign = vi.spyOn(Transaction.prototype, 'sign');
    const tx = build();
    await expect(ledgerFor(config()).submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('not_sent');
    expect(rpc.Server.prototype.getNetwork).not.toHaveBeenCalled();
    expect(sign).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('waits for nothing before the signature, nor between the signature and the send', async () => {
    const send = sendAnswers('PENDING');
    const sign = vi.spyOn(Transaction.prototype, 'sign');
    const tx = build();
    const ledger = await readyLedger();
    const result = ledger.submit(tx.toXDR(), hashOf(tx), inTime());
    // Not awaited yet: whatever ran, ran in the same turn as the call itself.
    expect(sign).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    await expect(result).resolves.toBe('accepted');
  });

  it('signs nothing once the wall clock has reached notAfter, to the millisecond', async () => {
    const send = sendAnswers('PENDING');
    const sign = vi.spyOn(Transaction.prototype, 'sign');
    const tx = build();
    const ledger = await readyLedger();
    vi.useFakeTimers();
    const now = Date.now();
    const submit = (notAfter: Date) => ledger.submit(tx.toXDR(), hashOf(tx), { ...inTime(), notAfter });
    for (const notAfter of [new Date(now), new Date(now - 1), new Date(Number.NaN)]) {
      await expect(submit(notAfter)).resolves.toBe('not_sent');
    }
    expect(sign).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    await expect(submit(new Date(now + 1))).resolves.toBe('accepted');
  });

  it('signs nothing once the clock that never jumps has reached signBefore, to the millisecond', async () => {
    const send = sendAnswers('PENDING');
    const sign = vi.spyOn(Transaction.prototype, 'sign');
    const tx = build();
    const ledger = await readyLedger();
    const clock = monotonicClock();
    // The wall clock still allows it for a minute: it may have been set back.
    const submit = (signBefore: number) => ledger.submit(tx.toXDR(), hashOf(tx), { ...inTime(), signBefore });
    const signBefore = clock.now() + 2_000;
    clock.pass(2_000);
    for (const limit of [signBefore, signBefore - 1, Number.NaN]) {
      await expect(submit(limit)).resolves.toBe('not_sent');
    }
    expect(sign).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    await expect(submit(signBefore + 1)).resolves.toBe('accepted');
  });

  /** Really signs, and lets this happen before the signature is finished. */
  function signSlowly(meanwhile: () => void) {
    const { sign: reallySign } = Transaction.prototype;
    return vi.spyOn(Transaction.prototype, 'sign').mockImplementation(function (this: Transaction, ...keys: Keypair[]) {
      reallySign.apply(this, keys);
      meanwhile();
    });
  }

  it('drops the signed bytes when the wall clock reaches notAfter during the signature', async () => {
    const send = sendAnswers('PENDING');
    const tx = build();
    const ledger = await readyLedger();
    vi.useFakeTimers();
    const notAfter = new Date(Date.now() + 1_000);
    const sign = signSlowly(() => vi.setSystemTime(notAfter));
    await expect(ledger.submit(tx.toXDR(), hashOf(tx), { ...inTime(), notAfter })).resolves.toBe('not_sent');
    expect(sign).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it('drops the signed bytes when the clock that never jumps reaches signBefore during the signature', async () => {
    const send = sendAnswers('PENDING');
    const tx = build();
    const ledger = await readyLedger();
    const clock = monotonicClock();
    const sign = signSlowly(() => clock.pass(2_000));
    const signBefore = clock.now() + 2_000;
    await expect(ledger.submit(tx.toXDR(), hashOf(tx), { ...inTime(), signBefore })).resolves.toBe('not_sent');
    expect(sign).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses a transaction whose fee is above a ceiling that was lowered after it was prepared', async () => {
    const send = sendAnswers('PENDING');
    issuerAccount();
    contractAnswers({ mint: withResourceFee(1_000) }); // 1100 in total
    const { unsignedXdr, txHash } = await ledgerFor(config()).prepareMint(MAYA, 1, 90);
    const sign = vi.spyOn(Transaction.prototype, 'sign');

    const lowered = ledgerFor(config({ maxFeeStroops: 1_099 }));
    const refused = lowered.submit(unsignedXdr, txHash, inTime());
    await expect(refused).rejects.toBeInstanceOf(MintRefused);
    await expect(refused).rejects.toMatchObject({ code: 'fee_over_ceiling' });
    expect(sign).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    await expect(lowered.lookup(txHash)).resolves.toMatchObject({ status: 'not_found' }); // outcomes are still read

    const exact = ledgerFor(config({ maxFeeStroops: 1_100 }));
    await expect(exact.submit(unsignedXdr, txHash, inTime())).resolves.toBe('accepted');
  });

  it('sends the stored transaction itself, signed once by the issuer, and never prepares it again', async () => {
    const send = sendAnswers('PENDING');
    const stored = build();
    await (await readyLedger()).submit(stored.toXDR(), hashOf(stored), inTime());

    expect(send).toHaveBeenCalledTimes(1);
    const sent = send.mock.calls[0][0] as Transaction;
    expect(hashOf(sent)).toBe(hashOf(stored));
    expect(sent.signatures).toHaveLength(1);
    expect(ISSUER.verify(stored.hash(), sent.signatures[0].signature())).toBe(true);
    const envelope = sent.toEnvelope();
    envelope.v1().signatures([]);
    expect(envelope.toXDR('base64')).toBe(stored.toXDR());
    expect(rpc.Server.prototype.simulateTransaction).not.toHaveBeenCalled();
    expect(rpc.Server.prototype.getAccount).not.toHaveBeenCalled();
  });

  it('sends nothing when the bytes do not have the expected hash', async () => {
    const send = sendAnswers('PENDING');
    const stored = build();
    const other = build({ maxTime: CLOSED_AT + 60 });
    const ledger = await readyLedger();
    await expect(ledger.submit(stored.toXDR(), 'b'.repeat(64), inTime())).resolves.toBe('unknown');
    await expect(ledger.submit(other.toXDR(), hashOf(stored), inTime())).resolves.toBe('unknown');
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing when the hash is another one after signing', async () => {
    const send = sendAnswers('PENDING');
    const stored = build();
    const sign = vi.spyOn(Transaction.prototype, 'sign').mockImplementation(function (this: Transaction) {
      const { tx } = this as unknown as { tx: xdr.Transaction };
      tx.fee(tx.fee() + 1);
    });
    const ledger = await readyLedger();
    await expect(ledger.submit(stored.toXDR(), hashOf(stored), inTime())).resolves.toBe('unknown');
    expect(sign).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    ['signing is switched off', { canSign: false }],
    ['there is no issuer key', { issuerSecret: undefined }],
    ['the key is not the issuer’s', { issuerSecret: Keypair.random().secret() }],
    ['the key is not a key', { issuerSecret: 'unused' }],
    ['the mint is for another collection', { collection: OTHER_COLLECTION }],
  ] as Array<[string, Partial<NftConfigOn>]>)('sends nothing when %s', async (_what, over) => {
    const send = sendAnswers('PENDING');
    const tx = build();
    const ledger = await readyLedger(over);
    await expect(ledger.submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('unknown');
    expect(send).not.toHaveBeenCalled();
  });

  it('sends nothing for bytes that are already signed', async () => {
    const send = sendAnswers('PENDING');
    const tx = build({ signers: [ISSUER] });
    const ledger = await readyLedger();
    await expect(ledger.submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('unknown');
    expect(send).not.toHaveBeenCalled();
  });

  it('an error is unknown, and neither thrown nor logged', async () => {
    const tx = build();
    const failure = Object.assign(new Error('Request failed'), { config: { data: 'a signed envelope' } });
    vi.mocked(rpc.Server.prototype.sendTransaction).mockRejectedValue(failure);
    const ledger = await readyLedger();
    await expect(ledger.submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('unknown');
    // afterEach checks that nothing was written to the console.
  });

  it('a server that does not answer is unknown after 5 seconds, not "not sent": the request did leave', async () => {
    vi.mocked(rpc.Server.prototype.sendTransaction).mockReturnValue(new Promise(() => {}) as never);
    const tx = build();
    const ledger = await readyLedger();
    vi.useFakeTimers();
    const result = ledger.submit(tx.toXDR(), hashOf(tx), { ...inTime(), notAfter: new Date(Date.now() + 1) });
    await vi.advanceTimersByTimeAsync(5_000);
    await expect(result).resolves.toBe('unknown');
  });

  it('an answer about another transaction is unknown', async () => {
    sendAnswers('PENDING', 'b'.repeat(64));
    const tx = build();
    const ledger = await readyLedger();
    await expect(ledger.submit(tx.toXDR(), hashOf(tx), inTime())).resolves.toBe('unknown');
  });

  describe('what the round may still spend', () => {
    // By name and code: a fresh copy of the driver has an error class of its own.
    const OVER = { name: 'MintRefused', code: 'fee_over_ceiling' };

    /**
     * A server that has just started. The fees of what was signed are counted for as long as a process runs, so every
     * test needs a fresh copy of the driver, which has signed nothing. As in the worker, each step has a driver object
     * of its own, and the network is asked for before a send.
     */
    async function startedServer(roundLeftStroops?: number) {
      vi.resetModules();
      const fresh = await import('../ledger.js');
      const driver = () => fresh.ledgerFor(config({ roundLeftStroops }));
      return {
        prepare: () => driver().prepareMint(MAYA, 1, 90),
        submit: async (tx: Transaction, limits = inTime()) => {
          const ledger = driver();
          await ledger.ready();
          return ledger.submit(tx.toXDR(), hashOf(tx), limits);
        },
      };
    }

    /** What preparing a mint meets: a simulation after which its total fee is this. */
    function mintWillCost(stroops: number) {
      issuerAccount();
      contractAnswers({ mint: withResourceFee(stroops - 100) });
    }

    it('prepares nothing that costs more than the round has left, although the ceiling allows it', async () => {
      const send = sendAnswers('PENDING');
      mintWillCost(1_100);
      await expect((await startedServer(1_099)).prepare()).rejects.toMatchObject(OVER);
      expect(send).not.toHaveBeenCalled();
      const { unsignedXdr } = await (await startedServer(1_100)).prepare();
      expect(new Transaction(unsignedXdr, PASSPHRASE).fee).toBe('1100');
    });

    it('prepares only what fits beside the transactions signed before', async () => {
      sendAnswers('PENDING');
      const server = await startedServer(1_700);
      await expect(server.submit(build({ fee: 600 }))).resolves.toBe('accepted');
      mintWillCost(1_101);
      await expect(server.prepare()).rejects.toMatchObject(OVER);
      mintWillCost(1_100);
      await expect(server.prepare()).resolves.toMatchObject({ txHash: expect.any(String) as string });
    });

    it('signs one of two prepared transactions that fit alone and not together, and refuses the other before any signature', async () => {
      const send = sendAnswers('PENDING');
      const sign = vi.spyOn(Transaction.prototype, 'sign');
      const server = await startedServer(1_000);
      mintWillCost(600);
      const first = new Transaction((await server.prepare()).unsignedXdr, PASSPHRASE);
      mintWillCost(401);
      const second = new Transaction((await server.prepare()).unsignedXdr, PASSPHRASE);

      await expect(server.submit(first)).resolves.toBe('accepted');
      await expect(server.submit(second)).rejects.toMatchObject(OVER);
      expect(sign).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledTimes(1);
      expect(hashOf(send.mock.calls[0][0] as Transaction)).toBe(hashOf(first));
    });

    it('counts a transaction once, however often it is sent', async () => {
      const send = sendAnswers('TRY_AGAIN_LATER');
      const server = await startedServer(1_000);
      const stored = build({ fee: 600 });
      for (let sent = 0; sent < 3; sent += 1) await expect(server.submit(stored)).resolves.toBe('unknown');
      await expect(server.submit(build({ fee: 401 }))).rejects.toMatchObject(OVER);
      await expect(server.submit(build({ fee: 400 }))).resolves.toBe('unknown');
      // Nothing is left now. What is in the count already may still be sent again, and nothing else.
      await expect(server.submit(stored)).resolves.toBe('unknown');
      await expect(server.submit(build({ fee: 100 }))).rejects.toMatchObject(OVER);
      expect(send).toHaveBeenCalledTimes(5);
    });

    it.each([
      ['the network rejected', 'rejected', () => sendAnswers('ERROR')],
      ['the network put off', 'unknown', () => sendAnswers('TRY_AGAIN_LATER')],
      [
        'nobody answered for',
        'unknown',
        () => vi.mocked(rpc.Server.prototype.sendTransaction).mockRejectedValue(new Error('ECONNRESET')),
      ],
    ])('goes on counting a transaction that %s', async (_what, result, answer) => {
      answer();
      const server = await startedServer(1_000);
      await expect(server.submit(build({ fee: 600 }))).resolves.toBe(result);
      const send = sendAnswers('PENDING');
      send.mockClear();
      await expect(server.submit(build({ fee: 401 }))).rejects.toMatchObject(OVER);
      expect(send).not.toHaveBeenCalled();
      await expect(server.submit(build({ fee: 400 }))).resolves.toBe('accepted');
    });

    it('counts a signature that was thrown away unsent, and not a transaction that was never signed', async () => {
      const send = sendAnswers('PENDING');
      const server = await startedServer(1_000);
      const clock = monotonicClock();
      const sign = signSlowly(() => clock.pass(2_000));
      const until = (signBefore: number): SubmitLimits => ({ ...inTime(), signBefore });
      await expect(server.submit(build({ fee: 700 }), until(clock.now()))).resolves.toBe('not_sent');
      expect(sign).not.toHaveBeenCalled();
      await expect(server.submit(build({ fee: 400 }), until(clock.now() + 2_000))).resolves.toBe('not_sent');
      expect(sign).toHaveBeenCalledTimes(1);
      expect(send).not.toHaveBeenCalled();

      await expect(server.submit(build({ fee: 601 }))).rejects.toMatchObject(OVER);
      await expect(server.submit(build({ fee: 600 }))).resolves.toBe('accepted');
    });

    it('has no such bound when none is set: every transaction up to the ceiling is prepared, signed and sent', async () => {
      const send = sendAnswers('PENDING');
      const server = await startedServer();
      for (const maxTime of [CLOSED_AT + 60, CLOSED_AT + 90, CLOSED_AT + 120]) {
        await expect(server.submit(build({ fee: MAX_FEE, maxTime }))).resolves.toBe('accepted');
      }
      expect(send).toHaveBeenCalledTimes(3);
      mintWillCost(MAX_FEE);
      await expect(server.prepare()).resolves.toMatchObject({ txHash: expect.any(String) as string });
    });
  });
});

describe('RPC ledger: lookup', () => {
  const sent = build({ signers: [ISSUER] });
  const hash = hashOf(sent);
  const known = {
    latestLedger: 500,
    latestLedgerClosedAt: new Date(CLOSED_AT * 1000),
    oldestLedgerClosedAt: new Date(OLDEST_AT * 1000),
  };
  /** What the RPC says about `sent` once it is in a ledger: its own envelope, ledger and close time. */
  const own = {
    txHash: hash,
    envelopeXdr: sent.toXDR(),
    ledger: 480,
    createdAt: String(CLOSED_AT - 100),
    applicationOrder: 1,
    feeBump: false,
  };
  const outcomes = [
    ['SUCCESS', 'success'],
    ['FAILED', 'failed'],
  ];

  it.each(outcomes)('%s is %s, with its own ledger apart from the newest and the oldest one', async (status, expected) => {
    const parsed = vi.spyOn(rpc.Server.prototype, 'getTransaction');
    // The result and its metadata are never read: a newer protocol may have changed them.
    transactionAnswer({ status, ...own, resultMetaXdr: 'metadata of a newer protocol', resultXdr: '????' });
    await expect(ledgerFor(config()).lookup(hash)).resolves.toEqual({
      status: expected,
      ...known,
      ledger: 480,
      closedAt: new Date((CLOSED_AT - 100) * 1000),
    });
    expect(vi.mocked(rpc.Server.prototype._getTransaction).mock.calls).toEqual([[hash]]); // one request is enough
    expect(parsed).not.toHaveBeenCalled();
  });

  it.each(outcomes)('%s without a txHash is still proven by the envelope', async (status, expected) => {
    for (const txHash of [undefined, '']) {
      transactionAnswer({ status, ...own, txHash });
      await expect(ledgerFor(config()).lookup(hash)).resolves.toMatchObject({ status: expected });
    }
  });

  const another = build({ signers: [ISSUER], maxTime: CLOSED_AT + 60 });

  it.each([
    ['the hash of another transaction', { txHash: hashOf(another) }],
    ['the envelope of another transaction', { envelopeXdr: another.toXDR() }],
    ['everything of another transaction', { txHash: hashOf(another), envelopeXdr: another.toXDR() }],
    ['no envelope', { envelopeXdr: undefined }],
    ['an empty envelope', { envelopeXdr: '' }],
    ['an unreadable envelope', { envelopeXdr: '????' }],
    [
      'a fee bump around the transaction',
      { envelopeXdr: TransactionBuilder.buildFeeBumpTransaction(ISSUER, '1000', sent, PASSPHRASE).toXDR() },
    ],
    ['no ledger', { ledger: undefined }],
    ['no close time', { createdAt: undefined }],
    ['a close time of 0', { createdAt: '0' }],
    ['a ledger after the newest one', { ledger: 501 }],
    ['a close time after the newest one', { createdAt: String(CLOSED_AT + 1) }],
  ] as Array<[string, Record<string, unknown>]>)('an outcome with %s is doubt, never success and never failure', async (_what, over) => {
    for (const [status] of outcomes) {
      transactionAnswer({ status, ...own, ...over });
      const refused = ledgerFor(config()).lookup(hash);
      await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
      await expect(refused).rejects.toThrow('tx_identity');
    }
  });

  it('the envelope is hashed with the configured passphrase: the same bytes on another network prove nothing', async () => {
    networkAnswer({ passphrase: Networks.SANDBOX });
    transactionAnswer({ status: 'SUCCESS', ...own });
    const elsewhere = ledgerFor(config({ networkPassphrase: Networks.SANDBOX }));
    await expect(elsewhere.lookup(hash)).rejects.toThrow('tx_identity');
  });

  it('"not found" is an answer when it names the transaction that was asked about', async () => {
    transactionAnswer({ txHash: hash });
    await expect(ledgerFor(config()).lookup(hash)).resolves.toEqual({ status: 'not_found', ...known });
  });

  it.each([
    ['the hash of another transaction', hashOf(another)],
    ['an empty hash', ''],
    ['no hash', undefined],
    ['null for a hash', null],
  ])('"not found" with %s is doubt, in the first answer and in the second', async (_what, txHash) => {
    for (const answers of [[{ txHash }], [{}, { txHash }]]) {
      vi.mocked(rpc.Server.prototype._getTransaction).mockClear();
      const asked = transactionAnswers(...answers);
      const refused = ledgerFor(config()).lookup(hash);
      await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
      await expect(refused).rejects.toThrow('tx_identity');
      expect(asked).toHaveBeenCalledTimes(answers.length);
    }
  });

  it.each([
    ['a ledger', { ledger: 480 }],
    ['a close time', { createdAt: String(CLOSED_AT - 100) }],
    ['a place in a ledger', { applicationOrder: 1 }],
    ['a fee bump', { feeBump: true }],
    ['an envelope', { envelopeXdr: sent.toXDR() }],
    ['a result', { resultXdr: 'AAAAAAAAAGQ=' }],
    ['result metadata', { resultMetaXdr: 'AAAAAw==' }],
  ] as Array<[string, Record<string, unknown>]>)('"not found" with %s contradicts itself and is doubt', async (_what, over) => {
    transactionAnswer({ txHash: hash, ...over });
    const refused = ledgerFor(config()).lookup(hash);
    await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(refused).rejects.toThrow('tx_identity');
  });

  it('"not found" with these fields empty or zero is plainly not found: a server may write them so', async () => {
    transactionAnswer({ txHash: hash, ledger: 0, createdAt: '0', applicationOrder: 0, feeBump: false, envelopeXdr: '' });
    await expect(ledgerFor(config()).lookup(hash)).resolves.toEqual({ status: 'not_found', ...known });
  });

  it.each(outcomes)('"not found" and then %s is %s: it landed between the two reads of the first answer', async (status, expected) => {
    // The first answer names ledger 480 as the newest, and yet it was made without looking into it.
    const asked = transactionAnswers(
      { latestLedger: 480, latestLedgerCloseTime: String(CLOSED_AT - 100) },
      { status, ...own }
    );
    await expect(ledgerFor(config()).lookup(hash)).resolves.toEqual({
      status: expected,
      ...known,
      ledger: 480,
      closedAt: new Date((CLOSED_AT - 100) * 1000),
    });
    expect(asked.mock.calls).toEqual([[hash], [hash]]);
  });

  it('"not found" twice reports the newest ledger of the first answer and the oldest one of the second', async () => {
    const asked = transactionAnswers(
      {},
      {
        latestLedger: 503,
        latestLedgerCloseTime: String(CLOSED_AT + 15),
        oldestLedger: 13,
        oldestLedgerCloseTime: String(OLDEST_AT + 15),
      }
    );
    await expect(ledgerFor(config()).lookup(hash)).resolves.toEqual({
      status: 'not_found',
      latestLedger: 500,
      latestLedgerClosedAt: new Date(CLOSED_AT * 1000),
      oldestLedgerClosedAt: new Date((OLDEST_AT + 15) * 1000),
    });
    expect(asked.mock.calls).toEqual([[hash], [hash]]);
  });

  /** What a server says that has moved on to ledger 503, and whose oldest ledger is this one. */
  const laterRange = (oldestLedger: number, oldestClosedAt: number) => ({
    latestLedger: 503,
    latestLedgerCloseTime: String(CLOSED_AT + 15),
    oldestLedger,
    oldestLedgerCloseTime: String(oldestClosedAt),
  });

  /** Each of these answers is sound by itself. Only beside the first one does it show another history. */
  const otherHistories: Array<[string, Record<string, unknown>]> = [
    ['an older newest ledger', { latestLedger: 499, latestLedgerCloseTime: String(CLOSED_AT - 5) }],
    ['an older newest ledger that closed at the same time', { latestLedger: 499 }],
    ['the same newest ledger, closed later', { latestLedgerCloseTime: String(CLOSED_AT + 1) }],
    ['the same newest ledger, closed earlier', { latestLedgerCloseTime: String(CLOSED_AT - 1) }],
    ['a newer newest ledger that closed earlier', { latestLedger: 501, latestLedgerCloseTime: String(CLOSED_AT - 1) }],
    ['an older oldest ledger', { oldestLedger: 9, oldestLedgerCloseTime: String(OLDEST_AT - 5) }],
    ['an older oldest ledger that closed at the same time', { oldestLedger: 9 }],
    ['the same oldest ledger, closed later', { oldestLedgerCloseTime: String(OLDEST_AT + 1) }],
    ['the same oldest ledger, closed earlier', { oldestLedgerCloseTime: String(OLDEST_AT - 1) }],
    ['a newer oldest ledger that closed earlier', { oldestLedger: 11, oldestLedgerCloseTime: String(OLDEST_AT - 1) }],
    // Its oldest ledger against both ends of the first answer, which are 10 and 500.
    ['the first newest ledger as its oldest, closed later', laterRange(500, CLOSED_AT + 1)],
    ['the first newest ledger as its oldest, closed earlier', laterRange(500, CLOSED_AT - 1)],
    ['an oldest ledger between the first two that closed before both', laterRange(255, OLDEST_AT - 1)],
    ['an oldest ledger between the first two that closed after both', laterRange(255, CLOSED_AT + 1)],
    ['an oldest ledger after the first newest one that closed before it', laterRange(501, CLOSED_AT - 1)],
  ];

  it.each(otherHistories)('a second answer with %s is another history and doubt, whatever it says', async (_what, over) => {
    // The transaction is in the newest ledger of the same answer, so that this answer does not contradict itself.
    const { latestLedger: ledger, latestLedgerCloseTime: createdAt } = { ...notFound(hash), ...over };
    const landed = { ...own, ledger, createdAt };
    for (const second of [{}, { status: 'SUCCESS', ...landed }, { status: 'FAILED', ...landed }]) {
      vi.mocked(rpc.Server.prototype._getTransaction).mockClear();
      const asked = transactionAnswers({}, { ...second, ...over });
      const refused = ledgerFor(config()).lookup(hash);
      await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
      await expect(refused).rejects.toThrow('rpc_answer');
      expect(asked).toHaveBeenCalledTimes(2);
    }
  });

  it.each(otherHistories)('the same answer alone, with %s, is fine: only the comparison refuses it', async (_what, over) => {
    transactionAnswer(over);
    await expect(ledgerFor(config()).lookup(hash)).resolves.toMatchObject({ status: 'not_found' });
  });

  it.each([
    ['the first newest one with the same close time', 500, CLOSED_AT],
    ['the one before it, closed in the same second', 499, CLOSED_AT],
    ['the one after it, closed in the same second', 501, CLOSED_AT],
    ['the first oldest one with the same close time', 10, OLDEST_AT],
  ])('a second answer whose oldest ledger is %s fits the first, whatever it says', async (_what, sequence, closedAt) => {
    const range = laterRange(sequence, closedAt);
    const oldestLedgerClosedAt = new Date(closedAt * 1000);
    transactionAnswers({}, range);
    await expect(ledgerFor(config()).lookup(hash)).resolves.toEqual({ status: 'not_found', ...known, oldestLedgerClosedAt });
    for (const [status, expected] of outcomes) {
      transactionAnswers({}, { status, ...own, ledger: 502, createdAt: String(CLOSED_AT + 10), ...range });
      await expect(ledgerFor(config()).lookup(hash)).resolves.toEqual({
        status: expected,
        latestLedger: 503,
        latestLedgerClosedAt: new Date((CLOSED_AT + 15) * 1000),
        oldestLedgerClosedAt,
        ledger: 502,
        closedAt: new Date((CLOSED_AT + 10) * 1000),
      });
    }
  });

  /** The answer names ledger 10 as its oldest and 500 as its newest, with their close times. This is where `sent` is. */
  const landedIn = (ledger: number, closedAt: number) => ({ ...own, ledger, createdAt: String(closedAt) });

  it.each([
    ['in the newest ledger, closed earlier', 500, CLOSED_AT - 1],
    ['in the newest ledger, closed later', 500, CLOSED_AT + 1],
    ['in the oldest ledger, closed later', 10, OLDEST_AT + 1],
    ['in the oldest ledger, closed earlier', 10, OLDEST_AT - 1],
    ['between the two, closed before the oldest', 255, OLDEST_AT - 1],
    ['between the two, closed after the newest', 255, CLOSED_AT + 1],
    ['before the oldest ledger, closed after it', 9, OLDEST_AT + 1],
  ])('an outcome that contradicts the times of its own answer is doubt: %s', async (_what, ledger, closedAt) => {
    for (const [status] of outcomes) {
      const outcome = { status, ...landedIn(ledger, closedAt) };
      for (const answers of [[outcome], [{}, outcome]]) {
        vi.mocked(rpc.Server.prototype._getTransaction).mockClear();
        const asked = transactionAnswers(...answers);
        const refused = ledgerFor(config()).lookup(hash);
        await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
        await expect(refused).rejects.toThrow('tx_identity');
        expect(asked).toHaveBeenCalledTimes(answers.length);
      }
    }
  });

  it.each([
    ['in the first newest ledger, closed later', 500, CLOSED_AT + 1],
    ['in the first newest ledger, closed earlier', 500, CLOSED_AT - 1],
    ['before the first newest ledger, closed after it', 499, CLOSED_AT + 1],
    ['after the first newest ledger, closed before it', 501, CLOSED_AT - 1],
    ['in the first oldest ledger, closed later', 10, OLDEST_AT + 1],
  ])('an outcome that contradicts only the times of the first answer is doubt: %s', async (_what, ledger, closedAt) => {
    for (const [status, expected] of outcomes) {
      // This server has moved on at both ends, so its own answer leaves room for that time.
      const outcome = { status, ...landedIn(ledger, closedAt), ...laterRange(20, OLDEST_AT + 50) };
      transactionAnswers(outcome);
      await expect(ledgerFor(config()).lookup(hash)).resolves.toMatchObject({ status: expected, ledger });

      vi.mocked(rpc.Server.prototype._getTransaction).mockClear();
      const asked = transactionAnswers({}, outcome);
      const refused = ledgerFor(config()).lookup(hash);
      await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
      await expect(refused).rejects.toThrow('rpc_answer');
      expect(asked).toHaveBeenCalledTimes(2);
    }
  });

  it.each([
    ['in the newest ledger, with its close time', 500, CLOSED_AT],
    ['in the oldest ledger, with its close time', 10, OLDEST_AT],
    ['between the two, with a time between', 255, CLOSED_AT - 2_500],
    ['just before the newest ledger, closed in the same second', 499, CLOSED_AT],
    ['just after the oldest ledger, closed in the same second', 11, OLDEST_AT],
    ['before the oldest ledger, which the server has only just forgotten', 9, OLDEST_AT - 5],
  ])('an outcome that fits the times of the answers is one, in the first answer and in the second: %s', async (_what, ledger, closedAt) => {
    for (const [status, expected] of outcomes) {
      const outcome = { status, ...landedIn(ledger, closedAt) };
      for (const answers of [[outcome], [{}, outcome]]) {
        transactionAnswers(...answers);
        await expect(ledgerFor(config()).lookup(hash)).resolves.toEqual({
          status: expected,
          ...known,
          ledger,
          closedAt: new Date(closedAt * 1000),
        });
      }
    }
  });

  it.each([
    ['contradicts itself', { ledger: 480 }, 'tx_identity'],
    ['does not say how far back it reaches', { oldestLedgerCloseTime: undefined }, 'rpc_answer'],
    ['has no oldest ledger', { oldestLedger: undefined }, 'rpc_answer'],
    ['has no newest ledger', { latestLedger: undefined }, 'rpc_answer'],
    ['has another status', { status: 'PENDING' }, 'rpc_answer'],
    ['is a success of another transaction', { status: 'SUCCESS', ...own, envelopeXdr: another.toXDR() }, 'tx_identity'],
  ] as Array<[string, Record<string, unknown>, string]>)('"not found" is doubt when the second answer %s', async (_what, over, code) => {
    const asked = transactionAnswers({}, over);
    const refused = ledgerFor(config()).lookup(hash);
    await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(refused).rejects.toThrow(code);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('"not found" is doubt when the second request fails', async () => {
    const asked = transactionAnswers({}).mockRejectedValueOnce(new Error('ECONNREFUSED'));
    const refused = ledgerFor(config()).lookup(hash);
    await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(refused).rejects.toThrow('rpc_unavailable');
    expect(asked).toHaveBeenCalledTimes(2);
  });

  const afterFourSeconds = (txHash: string) =>
    new Promise((resolve) => setTimeout(() => resolve(notFound(txHash)), 4_000));

  it('each request has a time limit of its own: two answers that take 4 seconds each are enough', async () => {
    const ledger = await readyLedger();
    vi.useFakeTimers();
    const asked = vi.mocked(rpc.Server.prototype._getTransaction).mockImplementation(afterFourSeconds as never);
    const answered = expect(ledger.lookup(hash)).resolves.toEqual({ status: 'not_found', ...known });
    await vi.advanceTimersByTimeAsync(8_000);
    await answered;
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('a second request without an answer is doubt after its own 5 seconds', async () => {
    const ledger = await readyLedger();
    vi.useFakeTimers();
    const asked = vi.mocked(rpc.Server.prototype._getTransaction);
    asked.mockReturnValue(new Promise(() => {}) as never).mockImplementationOnce(afterFourSeconds as never);
    const startedAt = Date.now();
    const gaveUp = ledger.lookup(hash).catch((error: unknown) => ({ error, after: Date.now() - startedAt }));
    await vi.advanceTimersByTimeAsync(20_000);
    await expect(gaveUp).resolves.toEqual({ error: new LedgerUnavailable('rpc_unavailable'), after: 9_000 });
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('accepts close times written as numbers', async () => {
    const asNumbers = { createdAt: CLOSED_AT, latestLedgerCloseTime: CLOSED_AT + 1, oldestLedgerCloseTime: OLDEST_AT };
    transactionAnswer({ status: 'SUCCESS', ...own, ...asNumbers });
    await expect(ledgerFor(config()).lookup(hash)).resolves.toMatchObject({
      closedAt: new Date(CLOSED_AT * 1000),
      latestLedgerClosedAt: new Date((CLOSED_AT + 1) * 1000),
      oldestLedgerClosedAt: new Date(OLDEST_AT * 1000),
    });
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['0', '0'],
    ['no time', 'yesterday'],
    ['later than the newest one', String(CLOSED_AT + 1)],
  ])('an oldest close time that is %s is doubt, whatever the status', async (_what, oldestLedgerCloseTime) => {
    for (const answer of [{ status: 'SUCCESS', ...own }, { status: 'FAILED', ...own }, { status: 'NOT_FOUND' }]) {
      transactionAnswer({ ...answer, oldestLedgerCloseTime });
      const refused = ledgerFor(config()).lookup(hash);
      await expect(refused).rejects.toBeInstanceOf(LedgerUnavailable);
      await expect(refused).rejects.toThrow('rpc_answer');
    }
  });

  it('the oldest ledger may be the newest one: a server that has only just started', async () => {
    transactionAnswer({ oldestLedger: 500, oldestLedgerCloseTime: String(CLOSED_AT) });
    await expect(ledgerFor(config()).lookup(hash)).resolves.toEqual({
      status: 'not_found',
      ...known,
      oldestLedgerClosedAt: known.latestLedgerClosedAt,
    });
  });

  it.each([
    ['another status', { status: 'PENDING' }],
    ['no status', { status: undefined }],
    ['no newest ledger', { latestLedger: undefined }],
    ['no newest close time', { latestLedgerCloseTime: undefined }],
    ['a newest close time of 0', { latestLedgerCloseTime: '0' }],
    ['a newest close time that is no time', { latestLedgerCloseTime: 'yesterday' }],
    ['no oldest ledger', { oldestLedger: undefined }],
    ['an oldest ledger after the newest one', { oldestLedger: 501 }],
    ['one ledger with two close times', { oldestLedger: 500 }],
  ])('%s is doubt', async (_what, over) => {
    transactionAnswer(over);
    await expect(ledgerFor(config()).lookup(hash)).rejects.toBeInstanceOf(LedgerUnavailable);
  });

  it('a failed read or a malformed hash is doubt, never "not found"', async () => {
    vi.mocked(rpc.Server.prototype._getTransaction).mockRejectedValue({ code: -32602, message: 'not found' });
    await expect(ledgerFor(config()).lookup(hash)).rejects.toBeInstanceOf(LedgerUnavailable);
    await expect(ledgerFor(config()).lookup('abc')).rejects.toBeInstanceOf(LedgerUnavailable);
  });
});
