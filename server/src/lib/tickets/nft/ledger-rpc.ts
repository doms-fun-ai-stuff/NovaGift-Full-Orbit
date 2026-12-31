/**
 * The `local` and `testnet` driver: the keepsake contract through a Soroban RPC
 * server.
 *
 * One hash per attempt. A Stellar transaction's hash covers everything except
 * the envelope's signatures: network, source, sequence, fee, time bounds, memo,
 * the operation with its Soroban authorization entries, and the resource data.
 * So the hash of the assembled transaction is final before it is signed,
 * provided nothing inside the hashed part still needs a signature. That holds
 * only while the issuer is the transaction's source account, because then its
 * authorization is a source-account credential, which the envelope signature
 * covers. An address credential carries its own signature, nonce and expiry
 * inside the hashed part, so it is refused here, at both ends: `prepareMint`
 * never returns such a transaction and `describe` never accepts one.
 *
 * Doubt. Every read either yields a clean value with the ledger it was read at,
 * or throws LedgerUnavailable. A simulation that only succeeds by restoring
 * archived entries counts as doubt, and so does an answer about a transaction
 * that does not itself prove which transaction it is about.
 *
 * One clock. A mint is valid from the close time of the newest ledger until the
 * validity asked for has passed, and `lookup` reports ledger close times only.
 * This server's own clock never decides whether a transaction can still land.
 * Both times are in the hashed bytes, so the bytes alone say in which ledgers
 * the transaction can be; `describe` refuses bytes that leave the start open.
 *
 * Limited memory. An RPC server forgets old ledgers, and then does not find a
 * transaction that did land in one of them. So `lookup` also reports when the
 * oldest ledger the server still remembers closed, and an answer that does not
 * say so is doubt.
 *
 * Two looks. The server looks for a transaction first and reads which ledgers it
 * holds afterwards (get_transaction.go of stellar-rpc). A ledger committed in
 * between is then named as the newest one although it was not searched. So a
 * "not found" is asked for a second time, and counts only up to the ledger that
 * the first answer named: the server held that one before the second look. This
 * holds for one server. Behind an address that several share, the second answer
 * may come from another one that is itself catching up. An answer that does not
 * fit the first as the same history a moment later is doubt, which shows an
 * obvious switch and not every one.
 *
 * One network. Nothing is read, prepared or sent until the RPC has said that it
 * serves the configured one. It is asked again after 60 seconds, and after every
 * call that ended without an answer of the server: another one may stand behind
 * the same address by then.
 *
 * No wait before a signature. `submit` runs without a single await until the
 * request leaves, so that the permission it was called with, and the two limits
 * it checks itself, still hold when the key is used. The limits are checked once
 * more after the signature. If one has passed by then, a signature did exist in
 * memory, and it is thrown away unsent.
 *
 * One count. What a round may still spend (config.roundLeftStroops) is a limit on
 * all its mints together, so the fee of every transaction is counted immediately
 * before it is signed. It stays counted whatever happens afterwards: only the
 * ledger knows what a signed transaction has cost, so each counts with the most
 * it can cost. The count lives as long as this process. After a restart it begins
 * at nothing, and the setting has to say what is left by then.
 *
 * Nothing is logged here, and no caught error is passed on: an HTTP client's
 * error object holds the request, and the request of a send holds the signed
 * transaction.
 */
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  StrKey,
  Transaction,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { isLoopbackUrl } from '../../stellar-net.js';
import type { LedgerMode, NftConfigOn } from './config.js';
import { LedgerUnavailable, MintRefused, readinessOf } from './ledger.js';
import type {
  CollectionRead,
  IssuedRead,
  MintFacts,
  NftLedger,
  OwnerRead,
  PreparedMint,
  Readiness,
  SubmitLimits,
  SubmitResult,
  TxLookup,
  UriRead,
} from './ledger.js';

/** Per call. A send must have ended when the lease does, so `notAfter` lies at least this long before its end. */
const CALL_TIMEOUT_MS = 5_000;
const MAX_TOKEN_NUMBER = 4_294_967_295;
/** The latest time a JavaScript Date can hold, in unix seconds. */
const MAX_UNIX_SECONDS = 8_640_000_000_000;
/** No transaction has this hash. Asked about it, the RPC says only which ledger is the newest and when it closed. */
const NO_TRANSACTION = '0'.repeat(64);
/**
 * The first line of the one simulation error that can mean "there is no such
 * contract". The host loads the called contract's instance before anything
 * else, and reports an entry that was never written as Storage, MissingValue.
 * It is an answer only together with an absent instance entry. Nothing else is:
 * a resource limit (Budget), an archived entry, an error of the contract or a
 * wording this code does not know must never retire a deployment.
 */
const NO_SUCH_CONTRACT = /^(?:HostError: )?Error\(Storage, MissingValue\)\s*$/;
/**
 * What only a transaction that is in a ledger has. One of these beside NOT_FOUND
 * contradicts it. An RPC server may also write such a field empty or as zero
 * when it has nothing to say, and that is no contradiction: no ledger, time or
 * place in a ledger is 0. Counting zeros as values would turn every "not found"
 * into doubt, and no transaction could ever be known to have expired.
 */
const OUTCOME_FIELDS = [
  'ledger',
  'createdAt',
  'applicationOrder',
  'feeBump',
  'envelopeXdr',
  'resultXdr',
  'resultMetaXdr',
] as const;
const NO_VALUE: ReadonlySet<unknown> = new Set([undefined, null, '', 0, '0', false]);

/**
 * The total fee, in stroops, of every transaction that this process has signed,
 * by hash. One count for all driver objects, because the worker makes a new one
 * for every pass: a count of its own would begin at nothing each time. An entry
 * is made immediately before the signature and never taken out again.
 */
const signedFees = new Map<string, number>();

type SimulationSuccess = rpc.Api.SimulateTransactionSuccessResponse;
type AccountControl = 'single_key' | 'not_created' | 'other';

/** A ledger, and when it closed in unix seconds. */
interface LedgerAt {
  sequence: number;
  closedAt: number;
}

/** What one request says about a transaction, and the first and the last ledger that the server held. */
interface Look {
  found: TxLookup;
  newest: LedgerAt;
  oldest: LedgerAt;
  /** Every ledger whose close time the answer gives: these two, and the transaction's own if it is in one. */
  points: LedgerAt[];
}

/** Both can be in one history: a ledger has one close time only, and no ledger closed later than one after it. */
const fitTogether = (one: LedgerAt, other: LedgerAt): boolean => {
  if (one.sequence === other.sequence) return one.closedAt === other.closedAt;
  return one.sequence < other.sequence ? one.closedAt <= other.closedAt : other.closedAt <= one.closedAt;
};

/** The same, and the second is not the earlier one. */
const canFollow = (second: LedgerAt, first: LedgerAt): boolean =>
  second.sequence >= first.sequence && fitTogether(second, first);

/** Every two of them fit together, whichever answer they come from. */
const isOneHistory = (points: LedgerAt[]): boolean =>
  points.every((one, index) => points.slice(index + 1).every((other) => fitTogether(one, other)));

/**
 * An error in the server's own words: the SDK throws the error object of the
 * JSON-RPC answer as it is. The server is there and has answered. Every other
 * failure (no connection, a cut one, an error page of something in between) is
 * an Error, and leaves open who answers next.
 */
const isServersAnswer = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  !(error instanceof Error) &&
  typeof (error as { code?: unknown }).code === 'number';

const isWhole = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/**
 * A ledger sequence or a unix time. The RPC writes sequences as numbers but
 * close times as strings of digits, whatever the SDK's types say.
 */
function wholeNumber(value: unknown, max: number, reason: string): number {
  const parsed = typeof value === 'string' && /^\d{1,16}$/.test(value) ? Number(value) : value;
  if (!isWhole(parsed, 1, max)) throw new LedgerUnavailable(reason);
  return parsed;
}

const ledgerSequence = (value: unknown, reason = 'rpc_answer'): number => wholeNumber(value, 4_294_967_295, reason);
const closeTime = (value: unknown, reason = 'rpc_answer'): number => wholeNumber(value, MAX_UNIX_SECONDS, reason);
const dateOf = (unixSeconds: number): Date => new Date(unixSeconds * 1000);

/** The line of a simulation error that names the failure. The lines after it are the host's event log. */
const firstLineOf = (simulationError: string): string => simulationError.split('\n', 1)[0];

function u32(tokenNumber: number): xdr.ScVal {
  if (!isWhole(tokenNumber, 0, MAX_TOKEN_NUMBER)) throw new LedgerUnavailable('token_number');
  return xdr.ScVal.scvU32(tokenNumber);
}

function asBool(value: xdr.ScVal): boolean {
  if (value.switch().name !== 'scvBool') throw new LedgerUnavailable('rpc_answer');
  return value.b();
}

function asAddress(value: xdr.ScVal): string {
  if (value.switch().name !== 'scvAddress') throw new LedgerUnavailable('rpc_answer');
  return Address.fromScVal(value).toString();
}

function asText(value: xdr.ScVal): string {
  if (value.switch().name !== 'scvString') throw new LedgerUnavailable('rpc_answer');
  return value.str().toString();
}

/**
 * True when the simulated call only works by restoring archived entries: older
 * protocols say so in a restore preamble, protocol 23 and later in the resource
 * data itself.
 */
function needsRestoring(sim: SimulationSuccess): boolean {
  if (rpc.Api.isSimulationRestore(sim)) return true;
  const ext = sim.transactionData.build().ext();
  return ext.switch() === 1 && ext.resourceExt().archivedSorobanEntries().length > 0;
}

/**
 * Why a simulated mint failed, by its first line (the event log below it may
 * mention other errors). Only the contract's own codes and an authorization
 * error are refusals: anything else (a missing or archived entry, a resource
 * limit) is doubt, so the request waits instead of ending.
 */
function refusalFor(simulationError: string): Error {
  const firstLine = firstLineOf(simulationError);
  const contractCode = /Error\(Contract, #(\d+)\)/.exec(firstLine)?.[1];
  if (contractCode === '1') return new MintRefused('already_issued');
  if (contractCode === '2') return new MintRefused('invalid_number');
  if (contractCode) return new MintRefused('other');
  if (/Error\(Auth, /.test(firstLine)) return new MintRefused('not_issuer');
  return new LedgerUnavailable('simulation_failed');
}

/**
 * The base URI from the contract instance's own storage. The contract has no
 * function that returns it alone (token_uri needs an issued token). The
 * OpenZeppelin base keeps { base_uri, name, symbol } under the key `Metadata`.
 */
function storedBaseUri(storage: xdr.ScMapEntry[] | null): string {
  for (const item of storage ?? []) {
    const key: unknown = scValToNative(item.key());
    if (!Array.isArray(key) || key.length !== 1 || key[0] !== 'Metadata') continue;
    const baseUri: unknown = scValToNative(item.val())?.base_uri;
    if (typeof baseUri === 'string') return baseUri;
  }
  throw new LedgerUnavailable('base_uri_unreadable');
}

function notAMint(reason: string): never {
  throw new Error('not_an_unsigned_mint: ' + reason);
}

export class RpcLedger implements NftLedger {
  readonly mode: LedgerMode;
  private readonly server: rpc.Server;
  private readonly network: Readiness;

  constructor(private readonly config: NftConfigOn) {
    const { ledger, rpcUrl, networkPassphrase, testnetApproval } = config;
    // Not "anything but the stand-in": a kind that is neither would get past the question for Testnet's approval.
    if (ledger !== 'local' && ledger !== 'testnet') throw new Error('nft_ledger_kind_refused');
    if (!rpcUrl) throw new Error('nft_rpc_not_configured');
    const loopback = isLoopbackUrl(rpcUrl);
    // The configuration refuses these too. Checked again because this is the code that signs. `local` is a private
    // network on this machine: a loopback address that serves Testnet would be a way around Testnet's approval.
    const allowed =
      ledger === 'local'
        ? loopback && networkPassphrase !== Networks.TESTNET && networkPassphrase !== Networks.PUBLIC
        : networkPassphrase === Networks.TESTNET;
    if (!allowed) throw new Error('nft_network_refused');
    if (ledger === 'testnet' && !testnetApproval?.trim()) throw new Error('nft_testnet_not_approved');
    this.mode = ledger;
    this.server = new rpc.Server(rpcUrl, { allowHttp: loopback });
    // The SDK (14.6.1) accepts a `timeout` option but does not use it, so it is set on the HTTP client.
    this.server.httpClient.defaults.timeout = CALL_TIMEOUT_MS;
    // A redirect could carry a signed transaction to another host.
    this.server.httpClient.defaults.maxRedirects = 0;
    this.network = readinessOf('rpc', rpcUrl, networkPassphrase, async () => {
      const answer = await this.timed(() => this.server.getNetwork());
      if (answer?.passphrase !== networkPassphrase) throw new LedgerUnavailable('network_mismatch');
    });
  }

  /** The RPC itself must report the configured network. */
  ready(): Promise<void> {
    return this.network.establish();
  }

  // ------------------------------------------------------------------ reads

  collection(): Promise<CollectionRead> {
    return this.read(async () => {
      const { entry, ledger } = await this.ledgerEntry(new Contract(this.config.collection).getFootprint());
      if (!entry) {
        // "No such contract" suspends every open request for good, so the simulator must say the same: a call
        // that still works, or works after restoring, contradicts the missing entry, and one that failed for
        // another reason proves nothing.
        const sim = await this.call(() => this.server.simulateTransaction(this.readCall('issuer', [])));
        if (!rpc.Api.isSimulationError(sim)) throw new LedgerUnavailable('contradicting_answers');
        if (!NO_SUCH_CONTRACT.test(firstLineOf(sim.error))) throw new LedgerUnavailable('read_failed');
        return { exists: false };
      }
      if (entry.liveUntilLedgerSeq !== undefined && entry.liveUntilLedgerSeq < ledger) {
        throw new LedgerUnavailable('needs_restoring');
      }
      const baseUri = storedBaseUri(entry.val.contractData().val().instance().storage());
      const [issuer, name, symbol] = await Promise.all([
        this.simulate('issuer'),
        this.simulate('name'),
        this.simulate('symbol'),
      ]);
      return {
        exists: true,
        issuer: asAddress(issuer.value),
        baseUri,
        name: asText(name.value),
        symbol: asText(symbol.value),
      };
    });
  }

  isIssued(tokenNumber: number): Promise<IssuedRead> {
    return this.read(async () => {
      const { value, ledger } = await this.simulate('is_issued', u32(tokenNumber));
      return { issued: asBool(value), ledger };
    });
  }

  ownerOf(tokenNumber: number): Promise<OwnerRead> {
    return this.read(async () => {
      const first = await this.isIssued(tokenNumber);
      if (!first.issued) return { owner: null, ledger: first.ledger };
      const { value, ledger } = await this.simulate('owner_of', u32(tokenNumber));
      return { owner: asAddress(value), ledger };
    });
  }

  tokenUri(tokenNumber: number): Promise<UriRead> {
    return this.read(async () => {
      const first = await this.isIssued(tokenNumber);
      if (!first.issued) return { uri: null, ledger: first.ledger };
      const { value, ledger } = await this.simulate('token_uri', u32(tokenNumber));
      return { uri: asText(value), ledger };
    });
  }

  async accountControl(address: string): Promise<AccountControl> {
    if (!StrKey.isValidEd25519PublicKey(address)) return 'other';
    return this.read<AccountControl>(async () => {
      const accountId = Keypair.fromPublicKey(address).xdrAccountId();
      const { entry } = await this.ledgerEntry(xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId })));
      if (!entry) return 'not_created';
      const account = entry.val.account();
      // Any further signer, however small its weight, means that more than one key has a say in this account.
      if (account.signers().length > 0) return 'other';
      const thresholds = account.thresholds();
      if (thresholds.length !== 4) throw new LedgerUnavailable('rpc_answer');
      const [masterWeight, low, medium, high] = thresholds;
      return masterWeight > 0 && masterWeight >= Math.max(low, medium, high) ? 'single_key' : 'other';
    });
  }

  async lookup(txHash: string): Promise<TxLookup> {
    if (!/^[0-9a-f]{64}$/.test(txHash)) throw new LedgerUnavailable('tx_hash');
    // Each look has a time limit of its own: a slow server must not make every "not found" impossible to confirm.
    const first = await this.lookOnce(txHash);
    if (first.found.status !== 'not_found') return first.found;
    const second = await this.lookOnce(txHash);
    // Not the same history a moment later, so not the same server: it cannot confirm what the first one said. Each
    // end is compared with its counterpart, and then every ledger that either answer names with all the others: the
    // second answer's oldest ledger, or the transaction's own, can be the first one's newest.
    if (
      !canFollow(second.newest, first.newest) ||
      !canFollow(second.oldest, first.oldest) ||
      !isOneHistory([...first.points, ...second.points])
    ) {
      throw new LedgerUnavailable('rpc_answer');
    }
    if (second.found.status !== 'not_found') return second.found; // it is in a ledger that the first look did not reach
    // Proven up to the first answer's newest ledger, and only as far back as the server still remembers.
    return { ...first.found, oldestLedgerClosedAt: second.found.oldestLedgerClosedAt };
  }

  /** One request, and everything that its answer has to prove by itself. */
  private lookOnce(txHash: string): Promise<Look> {
    return this.read(async () => {
      const { raw, newest } = await this.transactionAnswer(txHash);
      // An answer that names another transaction says nothing about this one, whatever its status.
      if (raw.txHash && raw.txHash !== txHash) throw new LedgerUnavailable('tx_identity');
      const oldest = { sequence: ledgerSequence(raw.oldestLedger), closedAt: closeTime(raw.oldestLedgerCloseTime) };
      if (!canFollow(newest, oldest)) throw new LedgerUnavailable('rpc_answer');
      const known = {
        latestLedger: newest.sequence,
        latestLedgerClosedAt: dateOf(newest.closedAt),
        oldestLedgerClosedAt: dateOf(oldest.closedAt),
      };
      const status: string = raw.status;
      if (status === 'NOT_FOUND') {
        // It may end a transaction, and with it the issuer's turn. The hash is all that says which one was looked
        // for, so it must be there, and the answer must not contradict itself.
        if (raw.txHash !== txHash || OUTCOME_FIELDS.some((field) => !NO_VALUE.has(raw[field]))) {
          throw new LedgerUnavailable('tx_identity');
        }
        return { found: { status: 'not_found', ...known }, newest, oldest, points: [oldest, newest] };
      }
      if (status !== 'SUCCESS' && status !== 'FAILED') throw new LedgerUnavailable('rpc_answer');

      // The proof: the returned envelope itself has the hash that was asked for, on the configured network.
      if (this.envelopeHash(raw.envelopeXdr) !== txHash) throw new LedgerUnavailable('tx_identity');
      const ledger = ledgerSequence(raw.ledger, 'tx_identity');
      const closedAt = closeTime(raw.createdAt, 'tx_identity');
      // In a ledger newer than the newest one: the two halves of the answer were not read together.
      if (ledger > newest.sequence || closedAt > newest.closedAt) throw new LedgerUnavailable('tx_identity');
      // Its ledger must have the close time that the same answer leaves for it. It may lie before the oldest one: the
      // server looks for the transaction first, and can have forgotten that ledger by the time it reads which it holds.
      const points = [oldest, newest, { sequence: ledger, closedAt }];
      if (!isOneHistory(points)) throw new LedgerUnavailable('tx_identity');
      const outcome = status === 'SUCCESS' ? 'success' : 'failed';
      return { found: { status: outcome, ...known, ledger, closedAt: dateOf(closedAt) }, newest, oldest, points };
    });
  }

  // ------------------------------------------------------------------- mint

  async prepareMint(to: string, tokenNumber: number, validSeconds: number): Promise<PreparedMint> {
    if (!isWhole(tokenNumber, 1, MAX_TOKEN_NUMBER)) throw new MintRefused('invalid_number');
    if (!StrKey.isValidEd25519PublicKey(to) || !isWhole(validSeconds, 1, 86_400)) throw new MintRefused('other');
    const { collection, issuer, networkPassphrase } = this.config;
    let unsignedXdr: string;
    let closedAt: number;
    let sequence: string;
    try {
      const [source, { newest }] = await Promise.all([
        this.call(() => this.server.getAccount(issuer)),
        this.transactionAnswer(NO_TRANSACTION),
      ]);
      closedAt = newest.closedAt;
      // Worked out before the builder has the account: building counts its number up.
      sequence = (BigInt(source.sequenceNumber()) + 1n).toString();
      // The bounds are set here and not with the builder's setTimeout, which counts from this server's clock and
      // leaves the start open. The network takes a transaction from minTime itself on, so it can be sent at once.
      const timebounds = { minTime: closedAt, maxTime: closedAt + validSeconds };
      const draft = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase, timebounds })
        .addOperation(new Contract(collection).call('mint', new Address(to).toScVal(), u32(tokenNumber)))
        .build();
      // The two halves of the SDK's prepareTransaction, taken apart: it drops the reason of a refusal into
      // a plain Error and assembles without a word when entries need restoring.
      const sim = await this.call(() => this.server.simulateTransaction(draft));
      if (rpc.Api.isSimulationError(sim)) throw refusalFor(sim.error);
      if (!sim.result) throw new LedgerUnavailable('rpc_answer');
      if (needsRestoring(sim)) throw new LedgerUnavailable('needs_restoring');
      const assembled = rpc.assembleTransaction(draft, sim).build();
      this.assertFeeAllowed(assembled); // before toXDR, which cannot write a fee above 32 bits
      unsignedXdr = assembled.toXDR();
    } catch (error) {
      if (error instanceof MintRefused || error instanceof LedgerUnavailable) throw error;
      throw new LedgerUnavailable('prepare_failed');
    }

    // Read back from the final bytes, never from what was asked for.
    let facts: MintFacts;
    let final: Transaction;
    try {
      facts = this.describe(unsignedXdr);
      final = new Transaction(unsignedXdr, networkPassphrase);
    } catch {
      throw new MintRefused('other');
    }
    const ledgerClosedAt = dateOf(closedAt);
    const maxTime = dateOf(closedAt + validSeconds);
    if (
      final.source !== issuer ||
      final.sequence !== sequence ||
      facts.collection !== collection ||
      facts.to !== to ||
      facts.tokenNumber !== tokenNumber ||
      facts.minTime.getTime() !== ledgerClosedAt.getTime() ||
      facts.maxTime?.getTime() !== maxTime.getTime()
    ) {
      throw new MintRefused('other');
    }
    return { unsignedXdr, txHash: facts.hash, maxTime, ledgerClosedAt };
  }

  describe(unsignedXdr: string): MintFacts {
    let envelope: xdr.TransactionEnvelope;
    let canonical: string;
    try {
      envelope = xdr.TransactionEnvelope.fromXDR(unsignedXdr, 'base64');
      canonical = envelope.toXDR('base64');
    } catch {
      return notAMint('unreadable');
    }
    if (canonical !== unsignedXdr) notAMint('encoding');
    if (envelope.switch().name !== 'envelopeTypeTx') notAMint('envelope type');
    if (envelope.v1().signatures().length !== 0) notAMint('signed');

    const raw = envelope.v1().tx();
    const tx = new Transaction(envelope, this.config.networkPassphrase);
    if (tx.source !== this.config.issuer) notAMint('source account');
    if (raw.memo().switch().name !== 'memoNone') notAMint('memo');
    // Time bounds and nothing more: any other precondition was not put there by prepareMint.
    if (raw.cond().switch().name !== 'precondTime') notAMint('time bounds');
    const bounds = raw.cond().timeBounds();
    const maxTime = Number(bounds.maxTime().toString());
    if (!isWhole(maxTime, 1, MAX_UNIX_SECONDS)) notAMint('latest valid time');
    // 0 means "since ever": such bytes do not say how far back one would have to look for the transaction.
    const minTime = Number(bounds.minTime().toString());
    if (!isWhole(minTime, 1, maxTime - 1)) notAMint('earliest valid time');
    if (raw.ext().switch() !== 1) notAMint('resource data');

    if (raw.operations().length !== 1) notAMint('operation count');
    const [operation] = raw.operations();
    if (operation.sourceAccount()) notAMint('operation source');
    if (operation.body().switch().name !== 'invokeHostFunction') notAMint('operation type');
    const call = operation.body().invokeHostFunctionOp();
    if (call.hostFunction().switch().name !== 'hostFunctionTypeInvokeContract') notAMint('host function');
    const invocation = call.hostFunction().invokeContract();
    if (invocation.functionName().toString() !== 'mint') notAMint('contract function');
    const args = invocation.args();
    if (args.length !== 2 || args[0].switch().name !== 'scvAddress' || args[1].switch().name !== 'scvU32') {
      notAMint('arguments');
    }

    if (call.auth().length !== 1) notAMint('authorization count');
    const [authorization] = call.auth();
    if (authorization.credentials().switch().name !== 'sorobanCredentialsSourceAccount') notAMint('credentials');
    const root = authorization.rootInvocation();
    if (root.subInvocations().length !== 0) notAMint('sub-invocations');
    if (root.function().switch().name !== 'sorobanAuthorizedFunctionTypeContractFn') notAMint('authorized function');
    // The authorization must be for this very call: same contract, same function, same arguments.
    if (root.function().contractFn().toXDR('base64') !== invocation.toXDR('base64')) notAMint('authorized call');

    const collection = Address.fromScAddress(invocation.contractAddress()).toString();
    if (!StrKey.isValidContract(collection)) notAMint('contract address');
    return {
      hash: tx.hash().toString('hex'),
      collection,
      source: tx.source,
      to: Address.fromScVal(args[0]).toString(),
      tokenNumber: args[1].u32(),
      minTime: dateOf(minTime),
      maxTime: dateOf(maxTime),
    };
  }

  async submit(unsignedXdr: string, txHash: string, { notAfter, signBefore }: SubmitLimits): Promise<SubmitResult> {
    const { canSign, collection, issuer, issuerSecret, networkPassphrase } = this.config;
    if (!this.network.isKnown()) return 'not_sent'; // asking now would be a wait before the signature
    if (!canSign || !issuerSecret) return 'unknown';
    // Each limit on its own clock, and compared so that a date or a number that is none has passed.
    const isPast = () => !(Date.now() < notAfter.getTime() && performance.now() < signBefore);
    try {
      const facts = this.describe(unsignedXdr);
      if (facts.hash !== txHash || facts.collection !== collection) return 'unknown';
      const key = Keypair.fromSecret(issuerSecret);
      if (key.publicKey() !== issuer) return 'unknown';
      const tx = new Transaction(unsignedXdr, networkPassphrase);
      // The ceiling may have been lowered since this transaction was reserved, and others may have been signed. This is
      // the check that binds: two prepared transactions can each fit into what the round has left, and not both.
      this.assertFeeAllowed(tx);

      // From here to the call that hands the request over there must never be an await. Nor between the check above and
      // the count below: a second transaction could be checked before this one is counted.
      if (isPast()) return 'not_sent'; // nothing is signed, so nothing is counted
      signedFees.set(txHash, Number(tx.fee)); // before the signature, so that none exists without its fee being counted
      tx.sign(key);
      // Computed again from what is about to leave: it must still be the one stored transaction.
      if (tx.hash().toString('hex') !== txHash) return 'unknown';
      if (isPast()) return 'not_sent'; // signed by now: the signature is thrown away with `tx`, unsent
      const answer = await this.timed(() => this.server.sendTransaction(tx));

      if (answer.hash !== txHash) return 'unknown'; // an answer about something else
      if (answer.status === 'PENDING' || answer.status === 'DUPLICATE') return 'accepted';
      return answer.status === 'ERROR' ? 'rejected' : 'unknown';
    } catch (error) {
      if (error instanceof MintRefused) throw error; // made here, before any signature: a code and nothing else
      return 'unknown'; // never the error itself: it holds the signed transaction
    }
  }

  // ---------------------------------------------------------------- helpers

  /**
   * The total fee is the most this transaction can cost the issuer, resources
   * included. It has to be within the ceiling and, when the round has a bound,
   * fit into it together with every other transaction signed so far. One that was
   * signed before is in the count already and is not added to itself: it may be
   * sent again. Compared so that a fee or a limit that is no number refuses.
   */
  private assertFeeAllowed(tx: Transaction): void {
    const { maxFeeStroops, roundLeftStroops } = this.config;
    let total = Number(tx.fee);
    if (!(total <= maxFeeStroops)) throw new MintRefused('fee_over_ceiling');
    if (roundLeftStroops === undefined) return;
    const txHash = tx.hash().toString('hex');
    for (const [signedHash, fee] of signedFees) if (signedHash !== txHash) total += fee;
    if (!(total <= roundLeftStroops)) throw new MintRefused('fee_over_ceiling');
  }

  /** One RPC call, on the right network and under a time limit. Every call except the question for the network and a send. */
  private async call<T>(run: () => Promise<T>): Promise<T> {
    await this.ready();
    return this.timed(run);
  }

  /**
   * One request, under its own time limit. `run` is called at once. Whatever goes
   * wrong is doubt, and the cause stays here. Unless the server itself answered,
   * its network has to be asked for again before anything else.
   */
  private async timed<T>(run: () => Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), CALL_TIMEOUT_MS);
    });
    try {
      return await Promise.race([run(), timeout]);
    } catch (error) {
      if (!isServersAnswer(error)) this.network.drop();
      throw new LedgerUnavailable('rpc_unavailable');
    } finally {
      clearTimeout(timer);
    }
  }

  /** A read: an answer that cannot be taken apart as expected is doubt as well. */
  private async read<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof LedgerUnavailable) throw error;
      throw new LedgerUnavailable('rpc_answer');
    }
  }

  /**
   * What the RPC knows about a hash, with the newest ledger and its close time.
   * The raw answer: the parsed form would decode result metadata of a protocol
   * newer than this SDK. These are also the only fields from which the SDK's
   * types give the newest close time (getLatestLedger has none), and it is the
   * same reading that later decides whether a transaction has expired.
   */
  private async transactionAnswer(
    txHash: string
  ): Promise<{ raw: rpc.Api.RawGetTransactionResponse; newest: LedgerAt }> {
    const raw = await this.call(() => this.server._getTransaction(txHash));
    const newest = { sequence: ledgerSequence(raw.latestLedger), closedAt: closeTime(raw.latestLedgerCloseTime) };
    return { raw, newest };
  }

  /** The hash of an envelope on the configured network, or null when there is none or it is not a plain transaction. */
  private envelopeHash(envelopeXdr: string | undefined): string | null {
    if (!envelopeXdr) return null;
    try {
      return new Transaction(envelopeXdr, this.config.networkPassphrase).hash().toString('hex');
    } catch {
      return null;
    }
  }

  /** A read-only call. It is only ever simulated, so its sequence number and time bounds mean nothing. */
  private readCall(method: string, args: xdr.ScVal[]): Transaction {
    const { collection, issuer, networkPassphrase } = this.config;
    const timebounds = { minTime: 0, maxTime: 0 };
    return new TransactionBuilder(new Account(issuer, '0'), { fee: BASE_FEE, networkPassphrase, timebounds })
      .addOperation(new Contract(collection).call(method, ...args))
      .build();
  }

  /** The value a read-only contract call returns, and the ledger it was read at. */
  private async simulate(method: string, ...args: xdr.ScVal[]): Promise<{ value: xdr.ScVal; ledger: number }> {
    const sim = await this.call(() => this.server.simulateTransaction(this.readCall(method, args)));
    if (rpc.Api.isSimulationError(sim)) throw new LedgerUnavailable('read_failed');
    if (!sim.result) throw new LedgerUnavailable('rpc_answer');
    if (needsRestoring(sim)) throw new LedgerUnavailable('needs_restoring');
    return { value: sim.result.retval, ledger: ledgerSequence(sim.latestLedger) };
  }

  /** One ledger entry, or null when the RPC answers that there is none. */
  private async ledgerEntry(
    key: xdr.LedgerKey
  ): Promise<{ entry: rpc.Api.LedgerEntryResult | null; ledger: number }> {
    const { entries, latestLedger } = await this.call(() => this.server.getLedgerEntries(key));
    const ledger = ledgerSequence(latestLedger);
    if (entries.length === 0) return { entry: null, ledger };
    if (entries.length !== 1 || entries[0].key.toXDR('base64') !== key.toXDR('base64')) {
      throw new LedgerUnavailable('rpc_answer');
    }
    return { entry: entries[0], ledger };
  }
}
