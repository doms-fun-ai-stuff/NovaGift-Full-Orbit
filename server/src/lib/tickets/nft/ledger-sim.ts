/**
 * The `simulated` driver: an HTTP client for the stand-in ledger
 * (scripts/pass-nft/sim-ledger.mjs). No blockchain is involved.
 *
 * The stand-in has no signatures. Its "transaction" is one canonical JSON
 * document, made here; its hash is the SHA-256 of those bytes, and `submit`
 * posts exactly the bytes that were prepared.
 *
 * A transaction's earliest and latest valid time are measured on the stand-in's
 * own clock, because that clock decides whether it can be applied (tests move
 * it). Both are in the bytes, as they are in a real transaction.
 *
 * The stand-in knows no fees: a mint always costs 0, which is under every
 * ceiling, so config.maxFeeStroops is never looked at here.
 *
 * It names no network either. That it is there, is well, says it is simulated
 * and calls itself by the stand-in's own kind is all that `ready` can verify.
 * Whoever does not is not the stand-in, and is asked and sent nothing more.
 *
 * With no signatures, a stand-in may ask who sends: config.simToken goes along
 * with a transaction, in a header, and with nothing else. No error of this file
 * holds it, and what fetch says about a failed call is never repeated.
 */
import { createHash, randomBytes } from 'node:crypto';
import { StrKey } from '@stellar/stellar-sdk';
import type { NftConfigOn } from './config.js';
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

const CALL_TIMEOUT_MS = 3_000;
const SIM_NETWORK = 'novapass-simulation';
/** What the stand-in says in its health answer that it is (`kind`, from MARK in sim-ledger.mjs). */
const STAND_IN_KIND = 'novapass-keepsake-stand-in-ledger';
/** The header that sim-ledger.mjs reads its token from. */
const TOKEN_HEADER = 'x-pass-nft-sim-token';
const MAX_TOKEN_NUMBER = 4_294_967_295;
/** The latest time a JavaScript Date can hold, in unix seconds. */
const MAX_UNIX_SECONDS = 8_640_000_000_000;

interface SimTx {
  collection: string;
  source: string;
  to: string;
  tokenNumber: number;
  minTime: number;
  maxTime: number;
  nonce: string;
}

interface TokenRead {
  issued: boolean;
  owner: string | null;
  uri: string | null;
  ledger: number;
  /** When the answer's ledger closed, in unix seconds of the stand-in's clock. */
  closedAt: number;
}

type JsonObject = Record<string, unknown>;

const isWhole = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;

/** The canonical bytes: these keys, in this order, and nothing else. */
function encode(tx: SimTx): { xdr: string; hash: string } {
  const bytes = Buffer.from(
    JSON.stringify({
      v: 1,
      network: SIM_NETWORK,
      collection: tx.collection,
      source: tx.source,
      to: tx.to,
      tokenNumber: tx.tokenNumber,
      minTime: tx.minTime,
      maxTime: tx.maxTime,
      nonce: tx.nonce,
    }),
    'utf8'
  );
  return { xdr: bytes.toString('base64'), hash: createHash('sha256').update(bytes).digest('hex') };
}

/** Throws unless the bytes are exactly what `encode` makes of the values they hold. */
function decode(xdr: string): { tx: SimTx; hash: string } {
  let value: unknown;
  try {
    value = JSON.parse(Buffer.from(xdr, 'base64').toString('utf8'));
  } catch {
    throw new Error('not_a_simulated_mint: unreadable');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('not_a_simulated_mint: shape');
  }
  const { v, network, collection, source, to, tokenNumber, minTime, maxTime, nonce } = value as JsonObject;
  if (v !== 1 || network !== SIM_NETWORK) throw new Error('not_a_simulated_mint: network');
  if (
    typeof collection !== 'string' ||
    typeof source !== 'string' ||
    typeof to !== 'string' ||
    !isWhole(tokenNumber, 0, MAX_TOKEN_NUMBER) ||
    !isWhole(maxTime, 1, MAX_UNIX_SECONDS) ||
    // Missing or 0, as in bytes of the earlier form: they do not say how far back to look for the transaction.
    !isWhole(minTime, 1, maxTime - 1) ||
    typeof nonce !== 'string' ||
    !/^[0-9a-f]{32}$/.test(nonce)
  ) {
    throw new Error('not_a_simulated_mint: values');
  }
  const tx: SimTx = { collection, source, to, tokenNumber, minTime, maxTime, nonce };
  // An extra key, another key order, other spacing or loose base64 all change the bytes.
  const canonical = encode(tx);
  if (canonical.xdr !== xdr) throw new Error('not_a_simulated_mint: encoding');
  return { tx, hash: canonical.hash };
}

export class SimLedger implements NftLedger {
  readonly mode = 'simulated' as const;
  private readonly base: string;
  private readonly standIn: Readiness;

  constructor(private readonly config: NftConfigOn) {
    if (!config.simUrl) throw new Error('nft_sim_ledger_not_configured');
    this.base = config.simUrl.replace(/\/+$/, '');
    this.standIn = readinessOf('stand-in', this.base, config.networkPassphrase, async () => {
      const { status, body } = await this.request('/health');
      if (status !== 200 || body.ok !== true) throw new LedgerUnavailable('sim_refused');
      // Well and simulated, but another program: the same as an answer that does not say it is simulated (request).
      if (body.kind !== STAND_IN_KIND) {
        this.standIn.drop();
        throw new LedgerUnavailable('sim_answer');
      }
    });
  }

  ready(): Promise<void> {
    return this.standIn.establish();
  }

  async collection(): Promise<CollectionRead> {
    const body = await this.get(this.collectionPath());
    if (body.exists === false) return { exists: false };
    const { issuer, baseUri, name, symbol } = body;
    if (
      body.exists !== true ||
      typeof issuer !== 'string' ||
      typeof baseUri !== 'string' ||
      typeof name !== 'string' ||
      typeof symbol !== 'string'
    ) {
      throw new LedgerUnavailable('sim_answer');
    }
    return { exists: true, issuer, baseUri, name, symbol };
  }

  async isIssued(tokenNumber: number): Promise<IssuedRead> {
    const { issued, ledger } = await this.token(tokenNumber);
    return { issued, ledger };
  }

  async ownerOf(tokenNumber: number): Promise<OwnerRead> {
    const { owner, ledger } = await this.token(tokenNumber);
    return { owner, ledger };
  }

  async tokenUri(tokenNumber: number): Promise<UriRead> {
    const { uri, ledger } = await this.token(tokenNumber);
    return { uri, ledger };
  }

  async accountControl(_address: string): Promise<'not_checked'> {
    return 'not_checked';
  }

  async prepareMint(to: string, tokenNumber: number, validSeconds: number): Promise<PreparedMint> {
    if (!isWhole(tokenNumber, 1, MAX_TOKEN_NUMBER)) throw new MintRefused('invalid_number');
    if (!StrKey.isValidEd25519PublicKey(to) || !isWhole(validSeconds, 1, 86_400)) throw new MintRefused('other');

    // What the real driver learns from its simulation.
    const { collection, issuer } = this.config;
    const deployed = await this.collection();
    if (!deployed.exists) throw new LedgerUnavailable('no_collection');
    if (deployed.issuer !== issuer) throw new MintRefused('not_issuer');
    const current = await this.token(tokenNumber);
    if (current.issued) throw new MintRefused('already_issued');

    // Counted from the close time of the stand-in's newest ledger, never from this server's clock.
    const minTime = current.closedAt;
    const maxTime = minTime + validSeconds;
    const { xdr, hash } = encode({
      collection,
      source: issuer,
      to,
      tokenNumber,
      minTime,
      maxTime,
      nonce: randomBytes(16).toString('hex'),
    });
    return {
      unsignedXdr: xdr,
      txHash: hash,
      maxTime: new Date(maxTime * 1000),
      ledgerClosedAt: new Date(minTime * 1000),
    };
  }

  describe(unsignedXdr: string): MintFacts {
    const { tx, hash } = decode(unsignedXdr);
    return {
      hash,
      collection: tx.collection,
      source: tx.source,
      to: tx.to,
      tokenNumber: tx.tokenNumber,
      minTime: new Date(tx.minTime * 1000),
      maxTime: new Date(tx.maxTime * 1000),
    };
  }

  async submit(unsignedXdr: string, txHash: string, { notAfter, signBefore }: SubmitLimits): Promise<SubmitResult> {
    const { canSign, collection, issuer, simToken } = this.config;
    if (!this.standIn.isKnown()) return 'not_sent';
    if (!canSign) return 'unknown';
    try {
      // The hash is computed again from the very bytes that would be posted.
      const { tx, hash } = decode(unsignedXdr);
      if (hash !== txHash || tx.source !== issuer || tx.collection !== collection) return 'unknown';
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (simToken) headers[TOKEN_HEADER] = simToken;
      const init = { method: 'POST', headers, body: JSON.stringify({ xdr: unsignedXdr }) };
      // One check does for two: nothing is signed here, so "before the signature" and "before the request leaves"
      // are the same moment. No await between it and the call. Each limit on its own clock, and compared so that a
      // date or a number that is none has passed.
      if (!(Date.now() < notAfter.getTime() && performance.now() < signBefore)) return 'not_sent';
      const { status, body } = await this.request('/tx', init);
      if (status !== 200 || body.hash !== txHash) return 'unknown';
      if (body.status === 'PENDING' || body.status === 'DUPLICATE') return 'accepted';
      return body.status === 'ERROR' ? 'rejected' : 'unknown';
    } catch {
      return 'unknown';
    }
  }

  async lookup(txHash: string): Promise<TxLookup> {
    if (!/^[0-9a-f]{64}$/.test(txHash)) throw new LedgerUnavailable('tx_hash');
    const body = await this.get('/tx/' + txHash);
    const { status, latestLedger, latestLedgerCloseTime, oldestLedgerCloseTime, hash, ledger, closedAt, code } = body;
    if (
      !isWhole(latestLedger, 1, Number.MAX_SAFE_INTEGER) ||
      !isWhole(latestLedgerCloseTime, 1, MAX_UNIX_SECONDS) ||
      // Without it nobody can tell "never landed" from "landed and forgotten".
      !isWhole(oldestLedgerCloseTime, 1, latestLedgerCloseTime)
    ) {
      throw new LedgerUnavailable('sim_answer');
    }
    // Every answer must name the transaction it is about, whatever its status.
    if (hash !== txHash) throw new LedgerUnavailable('tx_identity');
    const known = {
      latestLedger,
      latestLedgerClosedAt: new Date(latestLedgerCloseTime * 1000),
      oldestLedgerClosedAt: new Date(oldestLedgerCloseTime * 1000),
    };
    if (status === 'NOT_FOUND') {
      // Asked once only, unlike an RPC server: the stand-in answers from one consistent state.
      // Not found, and yet with an outcome: it contradicts itself.
      if (ledger !== undefined || closedAt !== undefined || code !== undefined) throw new LedgerUnavailable('tx_identity');
      return { status: 'not_found', ...known };
    }
    if (status !== 'SUCCESS' && status !== 'FAILED') throw new LedgerUnavailable('sim_answer');

    // An outcome must also name the ledger the transaction is in.
    if (!isWhole(ledger, 1, latestLedger) || !isWhole(closedAt, 1, latestLedgerCloseTime)) {
      throw new LedgerUnavailable('tx_identity');
    }
    const applied = { ...known, ledger, closedAt: new Date(closedAt * 1000) };
    if (status === 'SUCCESS') return { status: 'success', ...applied };
    // A code, never free text.
    return typeof code === 'string' && /^[a-z_]{1,40}$/.test(code)
      ? { status: 'failed', ...applied, failureCode: code }
      : { status: 'failed', ...applied };
  }

  private collectionPath(): string {
    return '/collections/' + encodeURIComponent(this.config.collection);
  }

  /** One token, everything from one answer. A missing collection is a 404 here: doubt, not "not issued". */
  private async token(tokenNumber: number): Promise<TokenRead> {
    if (!isWhole(tokenNumber, 0, MAX_TOKEN_NUMBER)) throw new LedgerUnavailable('token_number');
    const { issued, owner, uri, latestLedger, latestLedgerCloseTime } = await this.get(
      this.collectionPath() + '/tokens/' + tokenNumber
    );
    if (!isWhole(latestLedger, 1, Number.MAX_SAFE_INTEGER) || !isWhole(latestLedgerCloseTime, 1, MAX_UNIX_SECONDS)) {
      throw new LedgerUnavailable('sim_answer');
    }
    const at = { ledger: latestLedger, closedAt: latestLedgerCloseTime };
    if (issued === true && typeof owner === 'string' && typeof uri === 'string') return { issued, owner, uri, ...at };
    if (issued === false && owner === null && uri === null) return { issued, owner, uri, ...at };
    throw new LedgerUnavailable('sim_answer'); // contradicts itself
  }

  /** Every read. */
  private async get(path: string): Promise<JsonObject> {
    await this.ready();
    const { status, body } = await this.request(path);
    if (status !== 200) throw new LedgerUnavailable('sim_refused');
    return body;
  }

  /**
   * One call. Only a JSON object that says it is simulated counts as an answer
   * of the stand-in; its health answer has to name its kind as well (above).
   * Without one, nobody or somebody else is at its address, and its health has
   * to be asked for again before anything else.
   */
  private async request(path: string, init: RequestInit = {}): Promise<{ status: number; body: JsonObject }> {
    let status: number;
    let body: unknown;
    try {
      const res = await fetch(this.base + path, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
      status = res.status;
      body = await res.json();
    } catch {
      this.standIn.drop();
      throw new LedgerUnavailable('sim_unreachable');
    }
    if (typeof body !== 'object' || body === null || (body as JsonObject).simulated !== true) {
      this.standIn.drop();
      throw new LedgerUnavailable('sim_answer');
    }
    return { status, body: body as JsonObject };
  }
}
