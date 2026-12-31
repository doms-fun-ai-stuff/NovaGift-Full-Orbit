/**
 * The half of the chain tool (chain.mjs) that has no key.
 *
 * `preflight` and `verify` live here so that they cannot submit anything, by construction and not by promise:
 *
 * - this file imports no type that can hold a signing key, and is never given the state directory;
 * - the RPC client it reads with stops every request whose method is not in READS before it leaves the process;
 * - the server's own driver, which it uses for the contract's reads, is made with canSign false and without a key.
 *
 * It also holds what both halves need: the guards on network, program and collection details, the preparation of an
 * unsigned transaction, and the check of what unsigned bytes really are.
 *
 * Doubt. Every read gives a clean value or throws LedgerUnavailable (the server's class, with a fixed reason code).
 * No caught error is passed on: an HTTP client's error holds the whole request.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import { LedgerUnavailable, ledgerFor } from '../../../server/src/lib/tickets/nft/ledger.ts';
import { isBaseUri } from '../sim-ledger.mjs';

/** The only two networks. Written out, so that the rule does not depend on a library's constants. */
const PASSPHRASES = {
  local: 'Standalone Network ; February 2017',
  testnet: 'Test SDF Network ; September 2015',
};
const PUBLIC_PASSPHRASE = 'Public Global Stellar Network ; September 2015';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

/** Every RPC method this file may call. */
const READS = new Set([
  'getHealth',
  'getNetwork',
  'getLatestLedger',
  'getLedgerEntries',
  'getTransaction',
  'simulateTransaction',
]);
const CALL_TIMEOUT_MS = 10_000;
/** No transaction has this hash. Asked about it, the RPC says only which ledgers it knows and when they closed. */
const NO_TRANSACTION = '0'.repeat(64);
/** How long a prepared transaction can land, counted on the ledger's clock. The same as the server's mints. */
export const VALID_SECONDS = 90;
export const MAX_TOKEN_NUMBER = 4_294_967_295;
/**
 * The one protocol that the setup was reviewed for. `connect` in chain.mjs refuses an RPC that reports another one with
 * its passphrase. Nothing in this file compares with it: Part One is given the protocol it expects as a word of its own.
 */
export const SETUP_PROTOCOL = 30;
/** What the bank's one transaction offers and costs: the base fee for each of its two operations. */
export const FUNDING_FEE_STROOPS = Number(BASE_FEE) * 2;
/** The one form of an RPC address for Testnet: the listener of the reviewed launcher, with no path, user or query. */
const LISTENER_ADDRESS = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/;

const RECORD_FILE = new URL('../../../contracts/novapass-keepsake/build-record.json', import.meta.url);
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** A guard said no before anything was signed or sent. */
export class Refused extends Error {
  name = 'Refused';

  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Something was read, or happened, that has to stop a person. */
export class Failed extends Error {
  name = 'Failed';

  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// ---------------------------------------------------------------- words

/** A text from outside, on one line and with control characters escaped. */
export const quoted = (value) => JSON.stringify(String(value).slice(0, 300));

export const isoTime = (unixSeconds) => new Date(unixSeconds * 1000).toISOString();

export function xlm(stroops) {
  const digits = BigInt(stroops).toString().padStart(8, '0');
  return `${digits.slice(0, -7)}.${digits.slice(-7)} XLM`;
}

// ---------------------------------------------------------------- guards without a network

/**
 * Exactly one of the two words, as plain text. This comes before the name is used for anything: as a property key the
 * list ["testnet"] becomes the word `testnet`, but it is not equal to it, so it would pass a look-up by key and then
 * miss every comparison that guards Testnet.
 */
const isNetwork = (value) => typeof value === 'string' && (value === 'local' || value === 'testnet');

export function checkNetwork(network, passphrase) {
  if (passphrase === PUBLIC_PASSPHRASE) {
    throw new Refused('public_network', 'That is the passphrase of the public Stellar network. This tool never works there.');
  }
  if (!isNetwork(network)) throw new Refused('network', 'The network is `local` or `testnet`, nothing else.');
  if (typeof passphrase !== 'string' || passphrase !== PASSPHRASES[network]) {
    throw new Refused('passphrase', `The passphrase of ${network} is ${quoted(PASSPHRASES[network])}, not the one given.`);
  }
}

/**
 * Where the RPC is and, for Testnet, under which approval it is asked. Needed before any request, reads included.
 * Only the local network goes without an approval: whatever else gets this far needs one. No message here repeats the
 * address, because a provider's credential can be part of it.
 *
 * After the rules for every network there is one more for Testnet: it is reached only through the listener that the
 * reviewed launcher opens on 127.0.0.1, so only through the relay behind it, which counts what is sent. The text itself
 * is compared, because several spellings give the same parsed address.
 */
export function checkAccess({ network, passphrase }, rpcUrlText, env) {
  checkNetwork(network, passphrase);
  const reference = env.PASS_NFT_TESTNET_APPROVAL;
  const approval = network === 'local' ? null : typeof reference === 'string' ? reference.trim() : '';
  if (approval === '') {
    throw new Refused(
      'testnet_not_approved',
      'Testnet is refused, reads included, unless PASS_NFT_TESTNET_APPROVAL holds the reference of the approval.'
    );
  }
  if (typeof rpcUrlText !== 'string') throw new Refused('rpc_url', '--rpc-url is not an address.');
  let rpcUrl;
  try {
    rpcUrl = new URL(rpcUrlText);
  } catch {
    throw new Refused('rpc_url', '--rpc-url is not an address.');
  }
  const loopback = LOOPBACK_HOSTS.has(rpcUrl.hostname);
  if (network === 'local' && !loopback) {
    throw new Refused('rpc_url_not_loopback', 'The RPC of a local network has to be on 127.0.0.1 or localhost.');
  }
  if (rpcUrl.protocol !== 'https:' && !(rpcUrl.protocol === 'http:' && loopback)) {
    throw new Refused('rpc_url', 'The RPC address has to be https (http only on 127.0.0.1 or localhost).');
  }
  if (rpcUrl.username || rpcUrl.password || rpcUrl.search || rpcUrl.hash) {
    throw new Refused('rpc_url', 'The RPC address may not carry a user, a password, a query or a fragment.');
  }
  if (network !== 'local' && !LISTENER_ADDRESS.test(rpcUrlText)) {
    throw new Refused(
      'rpc_not_the_listener',
      'Testnet is reached only through the listener that the reviewed launcher opens. Its address is exactly ' +
        'http://127.0.0.1:<port>, with nothing after the port.'
    );
  }
  return { rpcUrl, approval };
}

/** The only form in which an RPC address is ever printed: scheme, host and port. The rest can hold a credential. */
export const shownAddress = (url) => `${url.protocol}//${url.host}`;

/** The rules of the contract's own constructor, so that no fee is paid for a creation it would refuse. */
export function checkDetails({ baseUri, name, symbol }) {
  if (!isBaseUri(baseUri)) {
    throw new Refused('base_uri', 'The base URI is not one the contract accepts: https://<host>[:<port>]/.../, no ? or #, 200 bytes.');
  }
  const within = (text, most) => typeof text === 'string' && text !== '' && Buffer.byteLength(text, 'utf8') <= most;
  if (!within(name, 40) || !within(symbol, 10)) {
    throw new Refused('details', 'The name has to be 1 to 40 bytes long and the symbol 1 to 10.');
  }
}

/** What the gate in contracts/novapass-keepsake/README.md recorded about the one file that may be uploaded. */
export function readRecord() {
  const { bytes, sha256 } = JSON.parse(readFileSync(RECORD_FILE, 'utf8'));
  if (!Number.isInteger(bytes) || !SHA256_HEX.test(sha256)) throw new Refused('build_record', 'build-record.json is not readable as a build record.');
  return { bytes, sha256 };
}

const sha256Of = (data) => createHash('sha256').update(data).digest();

/** The program file, only if it is the recorded one. */
export function readProgram(file, record) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch {
    // The word is not repeated: with two options mixed up it could be the RPC address.
    throw new Refused('wasm_unreadable', 'The program file given as --wasm cannot be read.');
  }
  const sha256 = sha256Of(bytes).toString('hex');
  if (bytes.length !== record.bytes || sha256 !== record.sha256) {
    throw new Refused(
      'wasm_not_recorded',
      `This is not the recorded program. The file: ${bytes.length} bytes, SHA-256 ${sha256}. ` +
        `build-record.json: ${record.bytes} bytes, SHA-256 ${record.sha256}.`
    );
  }
  return { file, bytes, sha256 };
}

// ---------------------------------------------------------------- the three transactions

/**
 * What an account without any entry of its own has to hold: two base reserves of 0.5 XLM. This is an assumption about
 * the network and nothing the tool asks for. `fund` checks it afterwards by reading both new accounts: the ledger
 * creates none with less than its real minimum. That would not show a minimum that is lower than this one, and the
 * issuer could then spend the difference on top of its budget.
 */
export const MINIMUM_STROOPS = 10_000_000;

/**
 * What the bank's one transaction gives each new account. The minimum stays locked in the issuer's: the ledger takes no
 * fee out of it. So the budget is the most the issuer can spend, whatever a later step asks for.
 */
export const startingBalances = (budgetStroops) => ({
  issuer: budgetStroops + MINIMUM_STROOPS,
  recipient: MINIMUM_STROOPS,
});

/**
 * What was read of the two accounts (`Reader.fundedAccounts`), each thing beside the planned one. It is exact, to the
 * stroop. `fund` compares with it, and so does everything that asks later whether the accounts were as planned.
 */
export function compareAccounts({ issuerStroops, issuerControl, recipientStroops }, budgetStroops) {
  const starting = startingBalances(budgetStroops);
  return [
    ['balance of the issuer account', xlm(issuerStroops), xlm(starting.issuer)],
    ['kind of issuer account', issuerControl, 'single_key'],
    ['balance of the recipient account', xlm(recipientStroops), xlm(starting.recipient)],
  ].map(([what, found, wanted]) => ({ what, found, wanted, same: found === wanted }));
}

/** What an account can pay a fee with. Below zero when it holds less than the minimum. */
export const spendable = ({ balance }) => balance - BigInt(MINIMUM_STROOPS);

/** The constructor's arguments, in its order (contracts/novapass-keepsake/expected-interface.txt). */
export const constructorArguments = ({ issuer, baseUri, name, symbol }) => [
  ['issuer', issuer],
  ['base_uri', baseUri],
  ['name', name],
  ['symbol', symbol],
];

/**
 * The address the contract will have. It follows from the network, the issuer and the salt, all fixed by `keys`. So
 * a second creation from the same state directory would meet the first one. The tool stops it before anything is
 * sent: by its record of the success, or, when that record was rolled back, by the instance it finds at the address
 * when it looks before it submits. A creation that failed or expired made no contract of its own, which does not
 * guarantee that the address is vacant; where the tool finds nothing there, only its record refuses a second attempt.
 */
export function contractAddress({ passphrase, issuer, salt }) {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: sha256Of(Buffer.from(passphrase, 'utf8')),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(issuer).toScAddress(),
          salt: Buffer.from(salt, 'hex'),
        })
      ),
    })
  );
  return StrKey.encodeContract(sha256Of(preimage.toXDR()));
}

/** The one operation of a step, made from the plan alone and never from an answer of the network. */
function operationFor(step, settings, wasm) {
  if (step === 'upload') return Operation.uploadContractWasm({ wasm });
  return Operation.createCustomContract({
    address: new Address(settings.issuer),
    wasmHash: Buffer.from(settings.wasmSha256, 'hex'),
    salt: Buffer.from(settings.salt, 'hex'),
    constructorArgs: [
      new Address(settings.issuer).toScVal(),
      xdr.ScVal.scvString(settings.baseUri),
      xdr.ScVal.scvString(settings.name),
      xdr.ScVal.scvString(settings.symbol),
    ],
  });
}

/**
 * The bank's two operations, made from the plan alone: first the issuer account with its exact balance, then the
 * recipient's. Both are in one transaction, so the ledger creates both accounts or neither.
 */
function fundingOperations({ issuer, recipient }, budgetStroops) {
  const starting = startingBalances(budgetStroops);
  // The library takes an amount as text in XLM, with seven decimals at most, and makes exact stroops of it.
  const create = (destination, stroops) =>
    Operation.createAccount({ destination, startingBalance: xlm(stroops).replace(' XLM', '') });
  return [create(issuer, starting.issuer), create(recipient, starting.recipient)];
}

const check = (holds, what) => {
  if (!holds) throw new Refused('not_the_planned_transaction', `The prepared transaction is not the planned one (${what}).`);
};

/** What every transaction of this tool has to be: unsigned, from this source, with no memo and with time bounds only. */
function inspectEnvelope(unsignedXdr, source, passphrase) {
  const envelope = xdr.TransactionEnvelope.fromXDR(unsignedXdr, 'base64');
  check(envelope.toXDR('base64') === unsignedXdr, 'encoding');
  check(envelope.switch().name === 'envelopeTypeTx', 'envelope type');
  check(envelope.v1().signatures().length === 0, 'it is already signed');

  const raw = envelope.v1().tx();
  const tx = new Transaction(envelope, passphrase);
  check(tx.source === source, 'source account');
  check(raw.memo().switch().name === 'memoNone', 'memo');
  check(raw.cond().switch().name === 'precondTime', 'time bounds');
  const facts = {
    hash: tx.hash().toString('hex'),
    feeStroops: Number(tx.fee),
    maxTime: Number(raw.cond().timeBounds().maxTime().toString()),
  };
  return { raw, facts };
}

/**
 * The same question about the bank's transaction: exactly the two planned accounts, in order, each with its planned
 * balance, from this bank, at the base fee for each of the two. It calls no contract, so it carries no resource data.
 */
function inspectFunding(unsignedXdr, { bank, budgetStroops }, plan) {
  const { raw, facts } = inspectEnvelope(unsignedXdr, bank, plan.passphrase);
  const planned = fundingOperations(plan, budgetStroops);
  check(raw.ext().switch() === 0, 'resource data');
  check(raw.operations().length === planned.length, 'operation count');
  raw.operations().forEach((operation, index) => {
    check(operation.toXDR('base64') === planned[index].toXDR('base64'), 'new accounts or their balances');
  });
  check(facts.feeStroops === Number(BASE_FEE) * planned.length, 'fee');
  return facts;
}

/**
 * What unsigned bytes really are. Refuses unless they are exactly the planned transaction: the issuer as source, one
 * operation, the planned program or creation, and no authorization that would carry a signature of its own (that
 * signature would be inside the hashed part; the envelope signature of the source account is not).
 */
export function inspect(unsignedXdr, operation, settings) {
  const { raw, facts } = inspectEnvelope(unsignedXdr, settings.issuer, settings.passphrase);
  check(raw.ext().switch() === 1, 'resource data');
  check(raw.operations().length === 1, 'operation count');
  const [only] = raw.operations();
  check(!only.sourceAccount(), 'operation source');
  check(only.body().switch().name === 'invokeHostFunction', 'operation type');

  const call = only.body().invokeHostFunctionOp();
  const planned = operation.body().invokeHostFunctionOp().hostFunction();
  check(call.hostFunction().toXDR('base64') === planned.toXDR('base64'), 'program, address or constructor arguments');
  if (planned.switch().name === 'hostFunctionTypeUploadContractWasm') {
    check(call.auth().length === 0, 'authorization');
  } else {
    check(call.auth().length === 1, 'authorization count');
    const [authorization] = call.auth();
    check(authorization.credentials().switch().name === 'sorobanCredentialsSourceAccount', 'credentials');
    const root = authorization.rootInvocation();
    check(root.subInvocations().length === 0, 'sub-invocations');
    check(root.function().switch().name === 'sorobanAuthorizedFunctionTypeCreateContractV2HostFn', 'authorized function');
    check(
      root.function().createContractV2HostFn().toXDR('base64') === planned.createContractV2().toXDR('base64'),
      'authorized creation'
    );
  }
  return facts;
}

/**
 * What the bytes of a recorded action say about it. Throws unless they are, whole, the unsigned transaction that this
 * step of this plan prepares. An upload's program is taken from the bytes themselves and must have the planned hash.
 * The bank's transaction has to be from the bank and for the budget that are recorded beside it; `plan` is the settings
 * and, for this one, the recipient's address. `preparedAt` follows from the bytes too: `prepare` and `prepareFunding`
 * set the latest valid time VALID_SECONDS after it.
 */
export function inspectRecorded({ step, unsignedXdr, bank, budgetStroops }, plan) {
  const withStart = (facts) => ({ ...facts, preparedAt: facts.maxTime - VALID_SECONDS });
  if (step === 'fund') return withStart(inspectFunding(unsignedXdr, { bank, budgetStroops }, plan));
  let wasm = null;
  if (step === 'upload') {
    const [only] = xdr.TransactionEnvelope.fromXDR(unsignedXdr, 'base64').v1().tx().operations();
    wasm = only.body().invokeHostFunctionOp().hostFunction().wasm();
    if (sha256Of(wasm).toString('hex') !== plan.wasmSha256) {
      throw new Refused('not_the_planned_transaction', 'The recorded upload holds another program than the planned one.');
    }
  }
  return withStart(inspect(unsignedXdr, operationFor(step, plan, wasm), plan));
}

// ---------------------------------------------------------------- reading a ledger

/** An RPC client that can send the named methods only. A redirect could carry a request to another host: none is followed. */
export function openClient(rpcUrl, methods) {
  const client = new rpc.Server(rpcUrl.href, { allowHttp: LOOPBACK_HOSTS.has(rpcUrl.hostname) });
  // The SDK (14.6.1) accepts a `timeout` option but does not use it, so it is set on the HTTP client.
  client.httpClient.defaults.timeout = CALL_TIMEOUT_MS;
  client.httpClient.defaults.maxRedirects = 0;
  client.httpClient.interceptors.request.use((request) => {
    if (!methods.has(request.data?.method)) throw new Error('this client may not call that method');
    return request;
  });
  return client;
}

/** A ledger sequence or a unix time. The RPC writes close times as strings of digits, whatever the SDK's types say. */
function whole(value) {
  const parsed = typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new LedgerUnavailable('rpc_answer');
  return parsed;
}

/** True when the simulated transaction only works by restoring archived entries (as in the server's ledger-rpc.ts). */
function needsRestoring(sim) {
  if (rpc.Api.isSimulationRestore(sim)) return true;
  const ext = sim.transactionData.build().ext();
  return ext.switch() === 1 && ext.resourceExt().archivedSorobanEntries().length > 0;
}

/**
 * A protocol number in one of the two forms an RPC gives it: a whole number, or its digits as text. It is given back
 * as text. Anything else is no answer: turned into text, a list holding the right number would read like the number.
 */
function protocolOf(value) {
  if (Number.isSafeInteger(value) && value > 0 && value < 1000) return String(value);
  if (typeof value === 'string' && /^[1-9]\d{0,2}$/.test(value)) return value;
  throw new LedgerUnavailable('rpc_answer');
}

/** Reads one network. It exists only after that network's RPC has reported the planned passphrase. */
export class Reader {
  #settings;
  #client;
  #driver;
  #networkProtocol;

  static async open(settings, access) {
    const reader = new Reader(settings, access);
    const network = await reader.#ask((client) => client.getNetwork());
    if (network?.passphrase !== settings.passphrase) {
      throw new Refused(
        'rpc_on_another_network',
        `The RPC reports the network ${quoted(network?.passphrase)}, not ${quoted(settings.passphrase)}.`
      );
    }
    reader.friendbotUrl = typeof network.friendbotUrl === 'string' ? network.friendbotUrl : null;
    // The protocol that came with the passphrase. health() gives it back beside the newest ledger's.
    reader.#networkProtocol = protocolOf(network.protocolVersion);
    return reader;
  }

  constructor(settings, { rpcUrl, approval }) {
    this.#settings = settings;
    this.contract = contractAddress(settings);
    this.#client = openClient(rpcUrl, READS);
    // The server's own driver, without a key: it cannot sign, and it asks for the network's passphrase itself.
    this.#driver = ledgerFor({
      on: true,
      canSign: false,
      ledger: settings.network,
      realm: 'real',
      rpcUrl: rpcUrl.href,
      testnetApproval: approval ?? undefined,
      networkPassphrase: settings.passphrase,
      collection: this.contract,
      issuer: settings.issuer,
      baseUri: settings.baseUri,
      maxFeeStroops: 0,
      originHost: '',
      artworkFile: '',
      artworkSha256: '',
    });
  }

  /** The protocol that the RPC reported with its passphrase, as text. Known without another request. */
  get networkProtocol() {
    return this.#networkProtocol;
  }

  async #ask(run) {
    try {
      return await run(this.#client);
    } catch (error) {
      if (error instanceof LedgerUnavailable || error instanceof Refused) throw error;
      throw new LedgerUnavailable('rpc_unavailable');
    }
  }

  /**
   * What the RPC says of itself, and the protocol twice: the newest ledger's (`protocol`) and the one it reported
   * with its passphrase when this reader was opened (`networkProtocol`). Each is taken only in the form an RPC gives
   * it: the health as text, a protocol as a whole number or its digits.
   */
  health() {
    return this.#ask(async (client) => {
      const { status } = await client.getHealth();
      const { protocolVersion } = await client.getLatestLedger();
      if (typeof status !== 'string') throw new LedgerUnavailable('rpc_answer');
      return { status, protocol: protocolOf(protocolVersion), networkProtocol: this.#networkProtocol };
    });
  }

  /**
   * The same for the commands that run behind the relay's send mode (reads-relay.mjs), which does not pass
   * getLatestLedger: that call's answer carries a whole ledger and the node sets it no bound. The protocol here is the
   * one that the RPC reported with its passphrase. Part One keeps `health`, with both, as it was reviewed and run.
   */
  nodeHealth() {
    return this.#ask(async (client) => {
      const { status } = await client.getHealth();
      if (typeof status !== 'string') throw new LedgerUnavailable('rpc_answer');
      return { status, protocol: this.#networkProtocol };
    });
  }

  /** The newest ledger, when it closed, and how far back this RPC remembers. */
  newest() {
    return this.#ask(async (client) => {
      const raw = await client._getTransaction(NO_TRANSACTION);
      return {
        ledger: whole(raw.latestLedger),
        closedAt: whole(raw.latestLedgerCloseTime),
        oldestClosedAt: whole(raw.oldestLedgerCloseTime),
      };
    });
  }

  /** One ledger entry, or null when the RPC answers that there is none. */
  #entry(key) {
    return this.#ask(async (client) => {
      const { entries, latestLedger } = await client.getLedgerEntries(key);
      const ledger = whole(latestLedger);
      if (entries.length === 0) return null;
      if (entries.length !== 1 || entries[0].key.toXDR('base64') !== key.toXDR('base64')) {
        throw new LedgerUnavailable('rpc_answer');
      }
      const { liveUntilLedgerSeq } = entries[0];
      if (liveUntilLedgerSeq !== undefined && liveUntilLedgerSeq < ledger) throw new LedgerUnavailable('needs_restoring');
      return entries[0];
    });
  }

  /** The issuer account, or null when it does not exist. `control` is the server's own rule for a plain account. */
  account() {
    return this.#ask(async () => {
      const { issuer } = this.#settings;
      const control = await this.#driver.accountControl(issuer);
      if (control === 'not_created') return null;
      const accountId = new Address(issuer).toScAddress().accountId();
      const entry = await this.#entry(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })));
      if (!entry) throw new LedgerUnavailable('contradicting_answers');
      const account = entry.val.account();
      return { control, balance: BigInt(account.balance().toString()), sequence: account.seqNum().toString() };
    });
  }

  /**
   * Any one account, or null when it does not exist, read as `account` reads the issuer's. That one is written out for
   * itself and stays as it is, because Part One reads with it.
   */
  accountAt(address) {
    return this.#ask(async () => {
      const control = await this.#driver.accountControl(address);
      if (control === 'not_created') return null;
      const accountId = new Address(address).toScAddress().accountId();
      const entry = await this.#entry(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })));
      if (!entry) throw new LedgerUnavailable('contradicting_answers');
      const account = entry.val.account();
      return { control, balance: BigInt(account.balance().toString()), sequence: account.seqNum().toString() };
    });
  }

  /**
   * The two accounts that the bank's transaction created, as the ledger holds them now, in the form that is recorded:
   * balances in stroops as text. Null when one of the two does not exist. `compareAccounts` puts them beside the plan.
   */
  fundedAccounts() {
    return this.#ask(async () => {
      const { issuer, recipient } = this.#settings;
      const issuerHeld = await this.accountAt(issuer);
      const recipientHeld = await this.accountAt(recipient);
      if (!issuerHeld || !recipientHeld) return null;
      return {
        issuerStroops: issuerHeld.balance.toString(),
        issuerControl: issuerHeld.control,
        recipientStroops: recipientHeld.balance.toString(),
      };
    });
  }

  /** The recorded program on the ledger, or null. The bytes are hashed again here: the key alone is not evidence. */
  program() {
    return this.#ask(async () => {
      const { wasmSha256 } = this.#settings;
      const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmSha256, 'hex') }));
      const entry = await this.#entry(key);
      if (!entry) return null;
      if (sha256Of(entry.val.contractCode().code()).toString('hex') !== wasmSha256) {
        throw new LedgerUnavailable('program_differs_from_its_hash');
      }
      return { liveUntil: entry.liveUntilLedgerSeq ?? null };
    });
  }

  /** What runs at the contract's address, or null when nothing is there. */
  instance() {
    return this.#ask(async () => {
      const entry = await this.#entry(new Contract(this.contract).getFootprint());
      if (!entry) return null;
      const executable = entry.val.contractData().val().instance().executable();
      const isWasm = executable.switch().name === 'contractExecutableWasm';
      return {
        wasmSha256: isWasm ? executable.wasmHash().toString('hex') : 'not a program of its own',
        liveUntil: entry.liveUntilLedgerSeq ?? null,
      };
    });
  }

  /** Design section 10, items 9 and 10: each deployment input as the ledger holds it, beside the planned one. */
  readBack() {
    return this.#ask(async () => {
      const { issuer, baseUri, name, symbol, wasmSha256 } = this.#settings;
      const collection = await this.#driver.collection();
      const instance = await this.instance();
      const account = await this.account();
      if (!collection.exists || !instance || !account) throw new LedgerUnavailable('contradicting_answers');
      return [
        ['issuer()', collection.issuer, issuer],
        ['name()', collection.name, name],
        ['symbol()', collection.symbol, symbol],
        ['base URI in the contract storage', collection.baseUri, baseUri],
        ['SHA-256 of the program', instance.wasmSha256, wasmSha256],
        ['kind of issuer account', account.control, 'single_key'],
      ].map(([what, found, wanted]) => ({ what, found, wanted, same: found === wanted }));
    });
  }

  /** Simulates and assembles a step's transaction. It is unsigned, and the fee it carries is the most it can cost. */
  prepare(step, wasm, account) {
    return this.#ask(async (client) => {
      const { issuer, passphrase } = this.#settings;
      const { closedAt } = await this.newest();
      const maxTime = closedAt + VALID_SECONDS;
      const operation = operationFor(step, this.#settings, wasm);
      // The bounds are set here and not with the builder's setTimeout, which counts from this computer's clock.
      const draft = new TransactionBuilder(new Account(issuer, account?.sequence ?? '0'), {
        fee: BASE_FEE,
        networkPassphrase: passphrase,
        timebounds: { minTime: 0, maxTime },
      })
        .addOperation(operation)
        .build();
      const sim = await client.simulateTransaction(draft);
      if (rpc.Api.isSimulationError(sim)) {
        throw new Refused('simulation_refused', `The simulation says it would fail: ${quoted(sim.error.split('\n', 1)[0])}.`);
      }
      if (!sim.result) throw new LedgerUnavailable('rpc_answer');
      if (needsRestoring(sim)) throw new Refused('needs_restoring', 'It would first have to restore archived entries.');
      const unsigned = rpc.assembleTransaction(draft, sim).build();
      const resources = sim.transactionData.build().resources();
      return {
        unsigned,
        operation,
        preparedAt: closedAt,
        maxTime,
        feeStroops: Number(unsigned.fee),
        resources: {
          instructions: resources.instructions(),
          readBytes: resources.diskReadBytes(),
          writeBytes: resources.writeBytes(),
        },
      };
    });
  }

  /**
   * The bank's one transaction, unsigned: it creates the two accounts. `account` is the bank's, as it was read. The
   * latest valid time follows the same rule as in `prepare`, by the ledger's clock. It is NOT simulated, because there
   * is nothing to simulate: a simulation works out the resources and the rent of a contract call, and this transaction
   * calls none. All it can cost is the base fee for each of its two operations, which the builder multiplies itself.
   */
  async prepareFunding({ bank, budgetStroops }, account) {
    const { closedAt } = await this.newest();
    const builder = new TransactionBuilder(new Account(bank, account.sequence), {
      fee: BASE_FEE,
      networkPassphrase: this.#settings.passphrase,
      timebounds: { minTime: 0, maxTime: closedAt + VALID_SECONDS },
    });
    for (const operation of fundingOperations(this.#settings, budgetStroops)) builder.addOperation(operation);
    return builder.build();
  }

  /** The server's own lookup: success and failure only when the answer's envelope has the hash that was asked for. */
  lookup(hash) {
    return this.#driver.lookup(hash);
  }

  /**
   * The fee that the ledger charged for a transaction whose outcome is established, in stroops, or null when it cannot
   * be read for certain. The driver's lookup drops the result, so the answer is asked for once more, raw. It counts only
   * when it gives the same outcome and its envelope has the hash that was asked for, and only as a whole number that is
   * not above the most this transaction can cost. Whatever is wrong with it, a missing answer included, gives null and
   * never doubt about the outcome: without a charged fee the maximum is counted (chain.mjs, feeOf).
   */
  async #feeCharged(hash, status, mostStroops) {
    try {
      const raw = await this.#client._getTransaction(hash);
      if (raw.status !== status || (raw.txHash && raw.txHash !== hash)) return null;
      const landed = new Transaction(raw.envelopeXdr, this.#settings.passphrase);
      if (landed.hash().toString('hex') !== hash) return null;
      const charged = xdr.TransactionResult.fromXDR(raw.resultXdr, 'base64').feeCharged().toString();
      return /^\d{1,15}$/.test(charged) && Number(charged) <= mostStroops ? Number(charged) : null;
    } catch {
      return null;
    }
  }

  /**
   * What became of a reserved transaction: `succeeded`, `failed`, `expired` (it can never land) or `pending`. Its hash
   * and its times are read from its own bytes, never from the fields recorded beside them. One that landed has its
   * charged fee beside its ledger, when that can be read.
   */
  async outcome(action) {
    const { hash, feeStroops, preparedAt, maxTime } = inspectRecorded(action, this.#settings);
    const seen = await this.lookup(hash);
    if (seen.status !== 'not_found') {
      const [status, word] = seen.status === 'success' ? ['succeeded', 'SUCCESS'] : ['failed', 'FAILED'];
      const feeChargedStroops = await this.#feeCharged(hash, word, feeStroops);
      return {
        status,
        ledger: seen.ledger,
        closedAt: seen.closedAt.toISOString(),
        ...(feeChargedStroops === null ? {} : { feeChargedStroops }),
      };
    }
    if (seen.latestLedgerClosedAt.getTime() <= maxTime * 1000) return { status: 'pending' };
    // An RPC forgets old ledgers. "Not found" counts only from one that still has every ledger it could be in.
    const { oldestClosedAt } = await this.newest();
    if (oldestClosedAt > preparedAt) throw new LedgerUnavailable('rpc_history_too_short');
    return { status: 'expired' };
  }

  /** What the contract says about one token number. */
  async token(number) {
    const { issued, ledger } = await this.#driver.isIssued(number);
    if (!issued) return { issued, ledger };
    const { owner } = await this.#driver.ownerOf(number);
    const { uri } = await this.#driver.tokenUri(number);
    return { issued, ledger, owner, uri };
  }
}

// ---------------------------------------------------------------- the two read-only commands

/**
 * `recorded` and `fees` come from the state directory's record, which this file never sees: what stands against going on
 * after `fund`, in words for the list of problems, and the fees counted so far (chain.mjs, fundingProblems and feesOf).
 */
export async function preflight({ reader, settings, program, maxFeeStroops, recorded, fees, print }) {
  const problems = [...recorded];
  const { status, protocol } = await reader.nodeHealth(); // no getLatestLedger: the relay's send mode does not pass it
  const newest = await reader.newest();
  print(`RPC: ${quoted(status)}, protocol ${quoted(protocol)}, and it reports the planned network ${quoted(settings.passphrase)}.`);
  print(`Newest ledger: ${newest.ledger}, closed ${isoTime(newest.closedAt)}. This RPC remembers back to ${isoTime(newest.oldestClosedAt)}.`);
  if (status !== 'healthy') problems.push('the RPC does not call itself healthy');

  const account = await reader.account();
  if (!account) {
    print(`Issuer ${settings.issuer}: no such account yet. \`fund\` creates it with an exact balance, out of a bank account made for that alone.`);
  } else {
    const single = account.control === 'single_key';
    print(`Issuer ${settings.issuer}: exists, ${xlm(account.balance)}, ${single ? 'its own key only' : 'NOT a plain single-key account'}.`);
    print(`  ${xlm(MINIMUM_STROOPS)} of it is the minimum that stays locked; only what is above it can pay fees and rent.`);
    if (!single) problems.push('the issuer is not a plain account');
  }
  const recipient = await reader.accountAt(settings.recipient);
  print(`Recipient ${settings.recipient}: ${recipient ? `exists, ${xlm(recipient.balance)}` : 'no such account yet. `fund` creates it in the same transaction'}.`);

  const onLedger = await reader.program();
  const instance = await reader.instance();
  print(onLedger ? `Program: already on the ledger, until ledger ${onLedger.liveUntil}.` : 'Program: not on the ledger yet.');
  print(`Contract ${reader.contract}: ${instance ? `exists already, until ledger ${instance.liveUntil}` : 'not created yet'}.`);
  print(fees.line);

  const estimate = async (step, label) => {
    let prepared;
    try {
      prepared = await reader.prepare(step, program.bytes, account);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      print(`${label}: ${error.message}`);
      problems.push(`${label.toLowerCase()} could not be simulated`);
      return;
    }
    const { feeStroops, resources } = prepared;
    const over = !(feeStroops <= maxFeeStroops);
    print(`${label}, simulated now: at most ${feeStroops} stroops (${xlm(feeStroops)}), rent included. ${over ? 'ABOVE' : 'Within'} the ceiling of ${maxFeeStroops} (${xlm(maxFeeStroops)}).`);
    print(`  ${BASE_FEE} stroops of it are for inclusion. Resources: ${resources.instructions} instructions, ${resources.readBytes} bytes read, ${resources.writeBytes} bytes written.`);
    if (over) problems.push(`${label.toLowerCase()} costs more than the ceiling`);
    if (account && spendable(account) < BigInt(feeStroops)) problems.push(`the issuer cannot pay for ${label.toLowerCase()}`);
    // Before `fund` there is no budget to compare with. A step that is reserved already is in the sum, and is never sent again.
    const canFollow = fees.ceiling !== null && !fees.used.includes(step);
    if (canFollow && !(fees.counted + feeStroops <= fees.ceiling)) {
      problems.push(`${label.toLowerCase()} does not fit what is left of the budget`);
    }
  };
  await estimate('upload', 'Upload');
  if (onLedger && !instance) await estimate('deploy', 'Creation');
  else print(instance ? 'Creation: not simulated, the contract exists.' : 'Creation: cannot be simulated before the program is on the ledger.');

  print('Only reads and simulations were made. Nothing was signed or sent.');
  if (problems.length > 0) throw new Failed('not_ready', `Not ready: ${problems.join('; ')}.`);
}

export async function verify({ reader, settings, recipient, number, hash, print }) {
  const found = await reader.token(number);
  if (!found.issued) {
    print(`Token ${number} of ${reader.contract}: never issued, read at ledger ${found.ledger}.`);
  } else {
    print(`Token ${number} of ${reader.contract}: issued, read at ledger ${found.ledger}.`);
    print(`  owner_of: ${quoted(found.owner)}${found.owner === recipient ? ' (the recipient test key of this state directory)' : ''}`);
    print(`  token_uri: ${quoted(found.uri)}`);
  }
  if (hash) {
    const seen = await reader.lookup(hash);
    print(
      seen.status === 'not_found'
        ? `Transaction ${hash}: not known to this RPC, whose newest ledger is ${seen.latestLedger}. That alone is no outcome.`
        : `Transaction ${hash}: ${seen.status}, in ledger ${seen.ledger}, closed ${seen.closedAt.toISOString()}.`
    );
  }
  if (found.issued && found.uri !== `${settings.baseUri}${number}`) {
    throw new Failed('token_uri_differs', `token_uri is not the planned base URI and the number (${quoted(settings.baseUri + number)}).`);
  }
}
