/**
 * Settings of "Save as NFT" (NG-PASS-001). Off unless PASS_NFT=1.
 *
 * Read from the environment on every call, never at import, and kept out of
 * config/env.ts so that no other process depends on them. This code never reads
 * the general network settings (SOROBAN_RPC_URL, HORIZON_URL,
 * NETWORK_PASSPHRASE).
 *
 * A missing or contradictory ledger or artwork setting switches the feature
 * off. A key problem does not: it only sets canSign to false, so nothing new is
 * signed while the outcome of transactions already sent can still be read.
 * Problems are logged once each, by reason code, never with a value.
 *
 * nftConfig is what the routes and a new request use. workConfig is what the
 * worker and the sweep use: with the feature off, PASS_NFT_RECONCILE=1 still
 * lets them read what became of requests made before, without any key.
 */
import crypto from 'node:crypto';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { logger } from '../../log.js';

export type LedgerMode = 'simulated' | 'local' | 'testnet';
export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

export interface NftConfigOn {
  on: true;
  /** false: read outcomes only. No challenge, no new request, no reservation, no send. */
  canSign: boolean;
  ledger: LedgerMode;
  realm: 'simulation' | 'real';
  /** simulated only, without a trailing slash. */
  simUrl?: string;
  /** simulated only, and only when set: a stand-in started with a token asks for it. Never logged, never returned to a client. */
  simToken?: string;
  /** local and testnet only. */
  rpcUrl?: string;
  /** testnet only: the reference of the approval to use it. Without one there is no testnet configuration at all. */
  testnetApproval?: string;
  /** The highest total fee, in stroops, a mint transaction may carry. */
  maxFeeStroops: number;
  /**
   * Only when set: how many stroops all mint transactions that this process signs may cost together. Whoever starts the
   * server works it out from what the round has spent by then. Without it only the highest fee of each one counts. The
   * stand-in knows no fees and never looks at it.
   */
  roundLeftStroops?: number;
  /**
   * How many transactions one request may ever reserve: 1, 2 or 3. One that failed or expired counts like any other,
   * so with 1 there is never a second.
   */
  maxAttempts: number;
  /** In simulated mode the Testnet passphrase, used for the wallet challenge only. */
  networkPassphrase: string;
  collection: string;
  /** Public key of the issuer account. */
  issuer: string;
  /** local and testnet only, and only when canSign. Never logged, never returned to a client. */
  issuerSecret?: string;
  baseUri: string;
  /** Present only when canSign. Never logged, never returned to a client. */
  challengeSecret?: string;
  /** Host of APP_BASE_URL, for example 127.0.0.1:33023. */
  originHost: string;
  /** The recorded hash of the one public picture (artwork.ts). Which file that is, is not a setting. */
  artworkSha256: string;
}
export type NftConfig = NftConfigOn | { on: false; reason: 'off' | 'misconfigured' };

const PUBLIC_PASSPHRASE = 'Public Global Stellar Network ; September 2015';
const LEDGERS: readonly LedgerMode[] = ['simulated', 'local', 'testnet'];

/**
 * The kind of ledger that a setting or a database row names: exactly one of the
 * three strings, or null. Nothing is trimmed or converted. A list that holds one
 * of them, or another spelling, is not a kind, and no value is used as a property
 * key before it has passed here.
 */
export function ledgerKind(value: unknown): LedgerMode | null {
  if (typeof value !== 'string') return null;
  return LEDGERS.find((kind) => kind === value) ?? null;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const SIM_COLLECTION = /^[a-z0-9-]{3,40}$/;
/**
 * The rule of the contract's own constructor (contracts/novapass-keepsake/src/lib.rs): a host name of letters,
 * digits, dots and hyphens that starts with a letter or digit, optionally ":" and a port of 1 to 5 digits, then a
 * path of printable ASCII without "?" and "#" that ends with "/". isBaseUri adds the port's range and the length.
 */
const BASE_URI = /^https:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(?::(\d{1,5}))?\/(?:[\x21\x22\x24-\x3e\x40-\x7e]*\/)?$/;
const MAX_BASE_URI = 200;
/** 5 XLM. */
const DEFAULT_MAX_FEE_STROOPS = 50_000_000;
const HIGHEST_MAX_FEE_STROOPS = 1_000_000_000;
/** Also the most the database allows (TicketNftMint_attempts_check). */
const DEFAULT_MAX_ATTEMPTS = 3;
const SHA256_HEX = /^[0-9a-f]{64}$/;
/**
 * The issuer of the stand-in ledger (scripts/rig/lib/envfile.mjs makes the same one). Its key comes from this public
 * phrase, so anyone can sign for it: it must never issue anything on a real network.
 */
const STAND_IN_ISSUER = Keypair.fromRawEd25519Seed(
  crypto.createHash('sha256').update('NovaPass pilot stand-in issuer. Not a real account.').digest()
).publicKey();

class Misconfigured extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

const logged = new Set<string>();

/** One log line per reason code and process: the code only, never a value. */
export function warnOnce(code: string): void {
  if (logged.has(code)) return;
  logged.add(code);
  logger.warn({ code }, 'save as NFT is misconfigured');
}

const text = (value: string | undefined): string => (value ?? '').trim();

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/** The public key of a seed, or null for anything that is not a seed (such as the placeholder "unused"). */
function publicKeyOf(seed: string | undefined): string | null {
  const value = text(seed);
  return StrKey.isValidEd25519SecretSeed(value) ? Keypair.fromSecret(value).publicKey() : null;
}

/** Whether the contract's constructor would take this base URI. The pattern allows ASCII only, so characters are bytes. */
function isBaseUri(value: string): boolean {
  const match = BASE_URI.exec(value);
  if (!match || value.length > MAX_BASE_URI) return false;
  const port = match[1] === undefined ? null : Number(match[1]);
  return port === null || (port >= 1 && port <= 65_535);
}

/** A whole number of stroops from 1 to the highest fee that can be set. Anything else is refused with this code. */
function readStroops(value: string, code: string): number {
  const stroops = /^\d{1,10}$/.test(value) ? Number(value) : 0;
  if (stroops < 1 || stroops > HIGHEST_MAX_FEE_STROOPS) throw new Misconfigured(code);
  return stroops;
}

function readMaxFee(env: NodeJS.ProcessEnv): number {
  const value = text(env.PASS_NFT_MAX_FEE_STROOPS);
  return value ? readStroops(value, 'max_fee') : DEFAULT_MAX_FEE_STROOPS;
}

/**
 * Undefined, which is no bound, only when the setting is not there or empty. Blanks alone are refused, unlike for the
 * highest fee: there they mean the default, here they would take the bound away without a word.
 */
function readRoundLeft(env: NodeJS.ProcessEnv): number | undefined {
  const value = env.PASS_NFT_ROUND_LEFT_STROOPS;
  return value ? readStroops(text(value), 'round_left') : undefined;
}

/** Exactly "1", "2" or "3", with nothing trimmed or converted. An empty setting is one that is not there, as above. */
function readMaxAttempts(env: NodeJS.ProcessEnv): number {
  const value = env.PASS_NFT_MAX_ATTEMPTS;
  if (!value) return DEFAULT_MAX_ATTEMPTS;
  if (!/^[123]$/.test(value)) throw new Misconfigured('max_attempts');
  return Number(value);
}

/** Where the ledger is, the passphrase of its network, and for Testnet the approval to use it. */
function readNetwork(
  env: NodeJS.ProcessEnv,
  ledger: LedgerMode
): Pick<NftConfigOn, 'simUrl' | 'simToken' | 'rpcUrl' | 'networkPassphrase' | 'testnetApproval'> {
  if (ledger === 'simulated') {
    const raw = text(env.PASS_NFT_SIM_URL);
    const url = parseUrl(raw);
    if (!url || url.protocol !== 'http:' || !LOOPBACK_HOSTS.has(url.hostname)) throw new Misconfigured('sim_url');
    // Without one nothing is sent along: a stand-in that asks for a token then refuses every transaction.
    const tokenText = text(env.PASS_NFT_SIM_TOKEN);
    return { simUrl: raw.replace(/\/+$/, ''), ...(tokenText ? { simToken: tokenText } : {}), networkPassphrase: TESTNET_PASSPHRASE };
  }

  const rpcUrl = text(env.PASS_NFT_RPC_URL);
  const url = parseUrl(rpcUrl);
  const loopback = url !== null && LOOPBACK_HOSTS.has(url.hostname);
  // Clear-text http is for loopback only, as everywhere else in this server.
  if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))) throw new Misconfigured('rpc_url');
  if (ledger === 'local' && !loopback) throw new Misconfigured('rpc_url_not_loopback');

  const networkPassphrase = text(env.PASS_NFT_NETWORK_PASSPHRASE);
  if (!networkPassphrase) throw new Misconfigured('network_passphrase');
  // Testnet or a private local network only, as in lib/stellar-net.ts: never the public network.
  if (networkPassphrase === PUBLIC_PASSPHRASE) throw new Misconfigured('public_network');
  if ((ledger === 'testnet') !== (networkPassphrase === TESTNET_PASSPHRASE)) throw new Misconfigured('network_passphrase_mismatch');
  if (ledger === 'local') return { rpcUrl, networkPassphrase };
  const testnetApproval = text(env.PASS_NFT_TESTNET_APPROVAL);
  if (!testnetApproval) throw new Misconfigured('testnet_not_approved');
  return { rpcUrl, networkPassphrase, testnetApproval };
}

/** The hash the published picture must have. A setting that names a file is refused: another file could then pass the check. */
function readArtworkHash(env: NodeJS.ProcessEnv): string {
  if (env.PASS_NFT_ARTWORK_FILE !== undefined) throw new Misconfigured('artwork_file_setting');
  const sha256 = text(env.PASS_NFT_ARTWORK_SHA256);
  if (!SHA256_HEX.test(sha256)) throw new Misconfigured('artwork_sha256');
  return sha256;
}

function readOriginHost(env: NodeJS.ProcessEnv): string {
  const host = parseUrl(text(env.APP_BASE_URL))?.host ?? '';
  // It is written into the wallet challenge, where a value holds 64 bytes at most.
  if (!host || Buffer.byteLength(host) > 64) throw new Misconfigured('app_base_url');
  return host;
}

/** Why the signing keys cannot be used, or null when they can. Keys are compared by their public half. */
function keyProblem(env: NodeJS.ProcessEnv, ledger: LedgerMode, issuer: string): string | null {
  const challengeKey = publicKeyOf(env.PASS_NFT_CHALLENGE_SECRET);
  if (!challengeKey) return 'challenge_key_unusable';
  if (ledger !== 'simulated') {
    const issuerKey = publicKeyOf(env.PASS_NFT_ISSUER_SECRET);
    if (!issuerKey) return 'issuer_key_unusable';
    if (issuerKey !== issuer) return 'issuer_key_mismatch';
  }
  // Every other seed this server can hold: sign-in, payouts, funding and both fee sponsors.
  const appKeys = [
    env.WEB_AUTH_SERVER_SECRET,
    env.DISTRIBUTION_SECRET,
    env.FUNDING_SECRET_KEY,
    env.SPONSOR_SECRET,
    env.FEE_SPONSOR_SECRET,
  ]
    .map(publicKeyOf)
    .filter((key): key is string => key !== null);
  if (challengeKey === issuer || appKeys.includes(challengeKey)) return 'challenge_key_shared';
  if (appKeys.includes(issuer)) return 'issuer_key_shared';
  return null;
}

/** `withKeys` false: no key is read at all, so nothing can be signed whatever the environment holds. */
function readConfig(env: NodeJS.ProcessEnv, withKeys: boolean): NftConfigOn {
  const ledger = ledgerKind(env.PASS_NFT_LEDGER);
  if (!ledger) throw new Misconfigured('ledger');
  const network = readNetwork(env, ledger);

  const collection = text(env.PASS_NFT_COLLECTION);
  const named = ledger === 'simulated' ? SIM_COLLECTION.test(collection) : StrKey.isValidContract(collection);
  if (!named) throw new Misconfigured('collection');

  const issuer = text(env.PASS_NFT_ISSUER);
  if (!StrKey.isValidEd25519PublicKey(issuer)) throw new Misconfigured('issuer');
  if (ledger !== 'simulated' && issuer === STAND_IN_ISSUER) throw new Misconfigured('stand_in_issuer');

  const baseUri = text(env.PASS_NFT_BASE_URI);
  if (!isBaseUri(baseUri)) throw new Misconfigured('base_uri');
  const maxFeeStroops = readMaxFee(env);
  const roundLeftStroops = readRoundLeft(env);
  const maxAttempts = readMaxAttempts(env);
  const artworkSha256 = readArtworkHash(env);
  const originHost = readOriginHost(env);

  const problem = withKeys ? keyProblem(env, ledger, issuer) : null;
  if (problem) warnOnce(problem);
  const canSign = withKeys && problem === null;
  return {
    on: true,
    canSign,
    ledger,
    realm: ledger === 'simulated' ? 'simulation' : 'real',
    ...network,
    maxFeeStroops,
    ...(roundLeftStroops === undefined ? {} : { roundLeftStroops }),
    maxAttempts,
    collection,
    issuer,
    baseUri,
    originHost,
    artworkSha256,
    ...(canSign ? { challengeSecret: text(env.PASS_NFT_CHALLENGE_SECRET) } : {}),
    ...(canSign && ledger !== 'simulated' ? { issuerSecret: text(env.PASS_NFT_ISSUER_SECRET) } : {}),
  };
}

function configOrProblem(env: NodeJS.ProcessEnv, withKeys: boolean): NftConfig {
  try {
    return readConfig(env, withKeys);
  } catch (error) {
    if (!(error instanceof Misconfigured)) throw error;
    warnOnce(error.code);
    return { on: false, reason: 'misconfigured' };
  }
}

/** The feature itself: the routes, a new request and every permission to sign. */
export function nftConfig(env: NodeJS.ProcessEnv = process.env): NftConfig {
  return env.PASS_NFT === '1' ? configOrProblem(env, true) : { on: false, reason: 'off' };
}

/**
 * What the worker and the sweep run with. The feature's own settings while it
 * is on. While it is off, PASS_NFT_RECONCILE=1 gives the same settings without
 * any key: outcomes are read and recorded, nothing is prepared, signed or sent.
 */
export function workConfig(env: NodeJS.ProcessEnv = process.env): NftConfig {
  const reconcileOnly = env.PASS_NFT !== '1' && env.PASS_NFT_RECONCILE === '1';
  return reconcileOnly ? configOrProblem(env, false) : nftConfig(env);
}
