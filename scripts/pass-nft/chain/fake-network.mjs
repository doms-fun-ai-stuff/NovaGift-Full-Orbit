// The fake network of the chain tool's tests (chain.test.mjs) and of the setup's rehearsal (../setup-rehearsal.mjs): a
// fake RPC and a fake Friendbot. It is no network and no blockchain. What it answers is modelled on the SDK's types: a
// pass against it says nothing about how a real network behaves. It was moved here from chain.test.mjs, so that the
// rehearsal can put it behind the relay; loading it starts nothing.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { Address, Keypair, SorobanDataBuilder, StrKey, Transaction, xdr } from '@stellar/stellar-sdk';

/** The hash that no transaction has: the tool asks for it to read the ledger's clock. */
export const NO_TRANSACTION = '0'.repeat(64);
export const sha256 = (data) => createHash('sha256').update(data).digest();

/** A failure of the fake that a test asked for. Any other error in it is a mistake and fails the test. */
export class Wanted extends Error {}

export const text = (value) => xdr.ScVal.scvString(value);
export const symbol = (value) => xdr.ScVal.scvSymbol(value);
export const addressValue = (value) => new Address(value).toScVal();
export const field = (key, val) => new xdr.ScMapEntry({ key, val });

export const authorization = (args, subInvocations = []) =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeCreateContractV2HostFn(args),
      subInvocations,
    }),
  });

export const furtherSigner = () =>
  new xdr.Signer({ key: xdr.SignerKey.signerKeyTypeEd25519(Keypair.random().rawPublicKey()), weight: 1 });

export const hostFunctionOf = (envelopeXdr) =>
  xdr.TransactionEnvelope.fromXDR(envelopeXdr, 'base64').v1().tx().operations()[0].body().invokeHostFunctionOp().hostFunction();

/** The bank's transaction, and no other of this tool, creates accounts. */
export const createsAccounts = (tx) => tx.operations.every(({ type }) => type === 'createAccount');

/** The ledger's key of a program: its code, by the SHA-256 of its bytes. */
export const programKeyOf = (hash) => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }));

/**
 * The 32 bytes that a successful call's result carries: the SHA-256 of the value it returned and its events, as the
 * SDK's type names them (xdr.InvokeHostFunctionSuccessPreImage). An upload returns its program's hash and has no event.
 */
export const hashOfReturned = (returnValue) =>
  sha256(new xdr.InvokeHostFunctionSuccessPreImage({ returnValue, events: [] }).toXDR());

/**
 * The result of a transaction that is in a ledger, as the base64 text that the RPC gives as `resultXdr`: the fee that was
 * charged, the outcome of the whole, and the outcome of each operation. It is made of the SDK's own types
 * (xdr.TransactionResult) and modelled on them. It is not copied from a recorded answer of a real network. `returned` is
 * the 32 bytes of a successful contract call; only a second upload gives the real ones (hashOfReturned).
 */
export function resultOf(tx, { succeeded, feeCharged, returned = Buffer.alloc(32, 1) }) {
  const bank = createsAccounts(tx);
  const { CreateAccountResult: Created, InvokeHostFunctionResult: Invoked, OperationResultTr: Of } = xdr;
  const ofOne = () => {
    if (bank) return Of.createAccount(succeeded ? Created.createAccountSuccess() : Created.createAccountLowReserve());
    return Of.invokeHostFunction(succeeded ? Invoked.invokeHostFunctionSuccess(returned) : Invoked.invokeHostFunctionTrapped());
  };
  const operations = tx.operations.map(() => xdr.OperationResult.opInner(ofOne()));
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString(String(feeCharged)),
    result: succeeded ? xdr.TransactionResultResult.txSuccess(operations) : xdr.TransactionResultResult.txFailed(operations),
    ext: new xdr.TransactionResultExt(0),
  }).toXDR('base64');
}

export class FakeNetwork {
  ledger = 1_000;
  /** Far from this computer's clock on purpose: the tool may never compare the two. */
  closedAt = 1_500_000_000;
  oldestClosedAt = 1_400_000_000;
  secondsPerLedger = 5;
  /** Every getTransaction closes a ledger, unless false. */
  clockRuns = true;
  /** What the RPC reports with its passphrase and with the newest ledger. The setup accepts this one and no other. */
  protocolVersion = 30;
  resourceFee = 2_000_000;
  /**
   * What the ledger charges for a transaction that lands, in stroops. A bank's costs exactly what it offers; one of the
   * issuer's costs 1,000 less than its maximum, so that a test can tell the two numbers apart.
   */
  feeCharged = (tx) => (createsAccounts(tx) ? Number(tx.fee) : Math.max(0, Number(tx.fee) - 1_000));
  accounts = new Map();
  programs = new Map();
  /** Until which ledger a program's entry lives, by the program's hash. One that is not in here lives until 9,000,000. */
  programsLiveUntil = new Map();
  /** The hashes of the programs that an upload wrote, in order. An upload of one that is there already writes nothing. */
  programsWritten = [];
  contracts = new Map();
  transactions = new Map();
  calls = [];
  /** The path of every request, as it arrived. */
  paths = new Set();
  /** What the issuer sent: the upload and the creation. */
  sent = [];
  /** What a bank sent: the one transaction of `fund`. */
  bankSent = [];
  errors = [];
  /** 'apply', 'fail' (in a ledger, without effect), 'swallow' (says PENDING, never lands) or 'reject'. */
  onSend = 'apply';
  loseReply = false;
  unreadable = false;
  beforeSend = () => {};
  lookupAnswer = (answer) => answer;
  /** What the ledger holds instead of what the constructor was given. */
  contractSays = {};
  authorize = { upload: () => [], create: (args) => [authorization(args)] };
  friendbotAsked = 0;
  /** The method, the address and the body of each of those requests. */
  friendbotRequests = [];
  /** 'fund', 'fund and lose the reply' or 'refuse'. */
  friendbotDoes = 'fund';

  constructor(passphrase) {
    this.passphrase = passphrase;
  }

  async start() {
    this.server = createServer((request, response) => void this.handle(request, response));
    this.server.listen(0, '127.0.0.1');
    await once(this.server, 'listening');
    this.url = `http://127.0.0.1:${this.server.address().port}`;
    this.friendbotUrl = `${this.url}/friendbot`;
  }

  stop() {
    return new Promise((resolve) => {
      this.server.close(resolve);
      this.server.closeAllConnections();
    });
  }

  async handle(request, response) {
    let body = '';
    for await (const chunk of request) body += chunk;
    const reply = (status, value) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    const url = new URL(request.url, this.url);
    this.paths.add(url.pathname);
    if (url.pathname === '/friendbot') {
      this.friendbotAsked += 1;
      this.friendbotRequests.push([request.method, url.search, body]);
      if (this.friendbotDoes === 'refuse') return reply(400, { detail: 'not now' });
      this.createAccount(url.searchParams.get('addr'));
      if (this.friendbotDoes !== 'fund') return request.socket.destroy();
      return reply(200, { hash: 'f'.repeat(64), successful: true });
    }
    const { id, method, params } = JSON.parse(body);
    this.calls.push(method);
    let result;
    try {
      result = this[method](params);
    } catch (error) {
      if (!(error instanceof Wanted)) this.errors.push(error.stack);
      return reply(200, { jsonrpc: '2.0', id, error: { code: -32603, message: 'internal error' } });
    }
    if (method === 'sendTransaction' && this.loseReply) return request.socket.destroy();
    return reply(200, { jsonrpc: '2.0', id, result });
  }

  closeLedger() {
    this.ledger += 1;
    this.closedAt += this.secondsPerLedger;
  }

  createAccount(address, { signers = [], balance = '100000000000' } = {}) {
    this.accounts.set(address, { signers, balance, sequence: '4294967296' });
  }

  // ---- the RPC's methods

  getHealth() {
    return { status: 'healthy', latestLedger: this.ledger, oldestLedger: 1, ledgerRetentionWindow: 17_280 };
  }

  getNetwork() {
    return { friendbotUrl: this.friendbotUrl, passphrase: this.passphrase, protocolVersion: this.protocolVersion };
  }

  getLatestLedger() {
    return { id: 'a'.repeat(64), sequence: this.ledger, protocolVersion: this.protocolVersion };
  }

  getLedgerEntries({ keys }) {
    const entries = keys.flatMap((key) => {
      const ledgerKey = xdr.LedgerKey.fromXDR(key, 'base64');
      const data = this.entry(ledgerKey);
      const ttl = ledgerKey.switch().name === 'account' ? {} : { liveUntilLedgerSeq: this.liveUntil(ledgerKey) };
      return data ? [{ key, xdr: data.toXDR('base64'), lastModifiedLedgerSeq: 1, ...ttl }] : [];
    });
    return { entries, latestLedger: this.ledger };
  }

  getTransaction({ hash }) {
    if (this.unreadable) throw new Wanted();
    if (this.clockRuns) this.closeLedger();
    const answer = {
      status: 'NOT_FOUND',
      txHash: hash,
      latestLedger: this.ledger,
      latestLedgerCloseTime: String(this.closedAt), // the RPC writes close times as text
      oldestLedger: 1,
      oldestLedgerCloseTime: String(this.oldestClosedAt),
      ...this.transactions.get(hash),
    };
    return hash === NO_TRANSACTION ? answer : this.lookupAnswer(answer);
  }

  simulateTransaction({ transaction }) {
    const call = hostFunctionOf(transaction);
    const kind = call.switch().name;
    if (kind === 'hostFunctionTypeUploadContractWasm') {
      const again = this.programUploadedAgain(call);
      return this.simulated(xdr.ScVal.scvBytes(sha256(call.wasm())), this.authorize.upload(), again ? this.nothingToWrite(again) : undefined);
    }
    if (kind === 'hostFunctionTypeCreateContractV2') {
      const args = call.createContractV2();
      return this.simulated(addressValue(this.addressOf(args)), this.authorize.create(args));
    }
    const invocation = call.invokeContract();
    const contract = this.contracts.get(Address.fromScAddress(invocation.contractAddress()).toString());
    if (!contract) return { latestLedger: this.ledger, error: 'HostError: Error(Storage, MissingValue)' };
    return this.simulated(this.read({ ...contract, ...this.contractSays }, invocation));
  }

  sendTransaction({ transaction }) {
    const tx = new Transaction(transaction, this.passphrase);
    const hash = tx.hash().toString('hex');
    this.beforeSend(hash);
    assert.equal(tx.signatures.length, 1);
    assert.ok(Keypair.fromPublicKey(tx.source).verify(tx.hash(), tx.signatures[0].signature()), 'signed by its source');
    (createsAccounts(tx) ? this.bankSent : this.sent).push(transaction);
    if (this.onSend === 'apply' || this.onSend === 'fail') this.apply(tx, transaction, hash);
    const status = this.onSend === 'reject' ? 'ERROR' : 'PENDING';
    return { status, hash, latestLedger: this.ledger, latestLedgerCloseTime: String(this.closedAt) };
  }

  // ---- what is behind them

  simulated(retval, auth = [], { resourceFee = this.resourceFee, resources = new SorobanDataBuilder() } = {}) {
    return {
      latestLedger: this.ledger,
      transactionData: resources.setResourceFee(resourceFee).build().toXDR('base64'),
      minResourceFee: String(resourceFee),
      results: [{ auth: auth.map((entry) => entry.toXDR('base64')), xdr: retval.toXDR('base64') }],
    };
  }

  /**
   * What the simulation of an upload says when the program is on the ledger already: its key is only READ, nothing is
   * written, and the call still returns the hash. That is what the ledger's own source does (soroban-env-host,
   * upload_contract_wasm), as the lead session read it; it is not copied from an answer of a real network. It costs less
   * here, because no entry is written and none is rented. The quarter, and the number of instructions, are made up.
   */
  nothingToWrite(hash) {
    return {
      resourceFee: Math.ceil(this.resourceFee / 4),
      resources: new SorobanDataBuilder().setFootprint([programKeyOf(hash)], []).setResources(1_000_000, 0, 0),
    };
  }

  /** Until which ledger the entry behind this key lives: a program's own number, or the one that everything else has. */
  liveUntil(key) {
    const program = key.switch().name === 'contractCode' ? key.contractCode().hash().toString('hex') : null;
    return this.programsLiveUntil.get(program) ?? 9_000_000;
  }

  /** The address of a contract, worked out here from the transaction itself, not with the tool's own function. */
  addressOf(args) {
    const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
      new xdr.HashIdPreimageContractId({
        networkId: sha256(Buffer.from(this.passphrase)),
        contractIdPreimage: args.contractIdPreimage(),
      })
    );
    return StrKey.encodeContract(sha256(preimage.toXDR()));
  }

  /** The hash of the program that this call uploads although it is on the ledger already, or null for every other call. */
  programUploadedAgain(call) {
    if (call.switch().name !== 'hostFunctionTypeUploadContractWasm') return null;
    const hash = sha256(call.wasm());
    return this.programs.has(hash.toString('hex')) ? hash : null;
  }

  apply(tx, envelopeXdr, hash) {
    this.closeLedger();
    const status = this.onSend === 'fail' ? 'FAILED' : 'SUCCESS';
    const feeCharged = this.feeCharged(tx);
    const again = createsAccounts(tx) ? null : this.programUploadedAgain(hostFunctionOf(envelopeXdr));
    const returned = again ? hashOfReturned(xdr.ScVal.scvBytes(again)) : undefined;
    const resultXdr = resultOf(tx, { succeeded: status === 'SUCCESS', feeCharged, returned });
    this.transactions.set(hash, { status, ledger: this.ledger, createdAt: String(this.closedAt), envelopeXdr, resultXdr });
    const source = this.accounts.get(tx.source);
    const pay = (stroops) => {
      source.balance = String(BigInt(source.balance) - BigInt(stroops));
    };
    source.sequence = tx.sequence;
    pay(feeCharged);
    if (status === 'FAILED') return;
    if (createsAccounts(tx)) {
      for (const { destination, startingBalance } of tx.operations) {
        assert.ok(!this.accounts.has(destination), 'only an account that does not exist is created');
        const balance = String(BigInt(startingBalance.replace('.', ''))); // seven decimals, so these are stroops
        pay(balance);
        this.createAccount(destination, { balance });
      }
      return;
    }
    if (again) return; // the program is there already: the fee is charged, and no entry and no live-until changes
    const call = hostFunctionOf(envelopeXdr);
    if (call.switch().name === 'hostFunctionTypeUploadContractWasm') {
      const program = sha256(call.wasm()).toString('hex');
      this.programs.set(program, call.wasm());
      this.programsLiveUntil.set(program, 9_000_000);
      this.programsWritten.push(program);
      return;
    }
    const args = call.createContractV2();
    const [issuer, baseUri, name, sign] = args.constructorArgs();
    this.contracts.set(this.addressOf(args), {
      wasmSha256: args.executable().wasmHash().toString('hex'),
      issuer: Address.fromScVal(issuer).toString(),
      baseUri: baseUri.str().toString(),
      name: name.str().toString(),
      symbol: sign.str().toString(),
      owners: new Map(),
    });
  }

  read(contract, invocation) {
    const number = invocation.args()[0]?.u32();
    const answers = {
      issuer: () => addressValue(contract.issuer),
      name: () => text(contract.name),
      symbol: () => text(contract.symbol),
      is_issued: () => xdr.ScVal.scvBool(contract.owners.has(number)),
      owner_of: () => addressValue(contract.owners.get(number)),
      token_uri: () => text(contract.baseUri + number),
    };
    return answers[invocation.functionName().toString()]();
  }

  entry(key) {
    const kind = key.switch().name;
    if (kind === 'account') {
      const accountId = key.account().accountId();
      const account = this.accounts.get(StrKey.encodeEd25519PublicKey(accountId.ed25519()));
      if (!account) return null;
      return xdr.LedgerEntryData.account(
        new xdr.AccountEntry({
          accountId,
          balance: xdr.Int64.fromString(account.balance),
          seqNum: xdr.Int64.fromString(account.sequence),
          numSubEntries: account.signers.length,
          inflationDest: null,
          flags: 0,
          homeDomain: '',
          thresholds: Buffer.from([1, 0, 0, 0]),
          signers: account.signers,
          ext: new xdr.AccountEntryExt(0),
        })
      );
    }
    if (kind === 'contractCode') {
      const hash = key.contractCode().hash();
      const code = this.programs.get(hash.toString('hex'));
      if (!code) return null;
      return xdr.LedgerEntryData.contractCode(
        new xdr.ContractCodeEntry({ ext: new xdr.ContractCodeEntryExt(0), hash, code })
      );
    }
    const address = key.contractData().contract();
    const found = this.contracts.get(Address.fromScAddress(address).toString());
    if (!found) return null;
    const contract = { ...found, ...this.contractSays };
    const metadata = xdr.ScVal.scvMap([
      field(symbol('base_uri'), text(contract.baseUri)),
      field(symbol('name'), text(contract.name)),
      field(symbol('symbol'), text(contract.symbol)),
    ]);
    return xdr.LedgerEntryData.contractData(
      new xdr.ContractDataEntry({
        ext: new xdr.ExtensionPoint(0),
        contract: address,
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability: xdr.ContractDataDurability.persistent(),
        val: xdr.ScVal.scvContractInstance(
          new xdr.ScContractInstance({
            executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.from(contract.wasmSha256, 'hex')),
            storage: [
              field(xdr.ScVal.scvVec([symbol('Metadata')]), metadata),
              field(xdr.ScVal.scvVec([symbol('Owner')]), addressValue(contract.issuer)),
            ],
          })
        ),
      })
    );
  }
}
