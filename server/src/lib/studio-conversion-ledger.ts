/**
 * The ledger side of funding a Studio event from USDC: the one market it uses (the pinned local
 * simulation or, behind its own experimental switch, the public Testnet's), the conversion transaction,
 * and how a conversion's ledger record is read.
 *
 * Nothing here submits, signs, credits a project or pays anyone, and nothing here decides that a
 * prepared conversion is over: a released conversion is a row of EventDepositAttempt and is settled
 * and expired by the reservation's own proof (deposit-attempt.ts), which calls decodeConversion for
 * what a found record means.
 */
import { Account, Asset, FeeBumpTransaction, Networks, Operation, StrKey, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { z } from 'zod';
import { HorizonUnavailableError, parseStroops } from './funding.js';
import type { LedgerTransaction } from './deposit-history.js';

const MAX = 9223372036854775807n;
const MAX_FEE = 4_294_967_295n;
const BASE_RESERVE = 5000000n;
const problems = {
  conversion_disabled: [403, 'USDC funding is unavailable on this network.'],
  forbidden: [403, 'Only the event owner can manage this conversion.'],
  not_eligible: [409, 'This event cannot be funded from USDC right now.'],
  funding_changed: [409, 'The event changed. Review the current funding instructions.'],
  nothing_due: [409, 'No more funding is needed.'],
  conversion_pending: [409, 'A conversion from this wallet is still being checked.'],
  funding_in_progress: [409, 'A payment from this wallet is still in progress.'],
  conversion_awaiting_deposit: [409, 'Your wallet already received XLM. Resume funding or confirm another conversion.'],
  conversion_settled: [409, 'This conversion has already reached the ledger. Nothing more needs to be signed for it.'],
  quote_expired: [409, 'This quote expired. Request a new quote to continue.'],
  history_incomplete: [409, "This wallet's payment history is still being read, so no price was requested. Try again in a moment."],
  history_unreachable: [409, "The ledger's history does not reach back far enough to rule out an earlier payment, so no price was requested."],
  wrong_issuer: [422, 'Select USDC from the configured issuer.'],
  account_not_found: [422, 'This wallet has no account on this ledger.'],
  no_trustline: [422, 'This wallet has no trustline for this USDC.'],
  not_authorized: [422, 'This USDC trustline is not fully authorized.'],
  insufficient_usdc: [422, 'This wallet has too little spendable USDC.'],
  insufficient_fee_balance: [422, 'This wallet needs enough spendable XLM for both network fees.'],
  no_route: [422, 'No direct USDC route is available for this amount.'],
  horizon_unavailable: [502, 'The ledger could not confirm the requested information. Try again shortly.'],
  idempotency_conflict: [409, 'This request key was already used for different instructions.'],
  validation_failed: [400, 'Check the request fields and amounts.'],
  invalid_idempotency_key: [400, 'Send a valid Idempotency-Key.'],
} as const;

export type ConversionCode = keyof typeof problems;

/** A refusal of a conversion request: its code, and what the answer carries beside error and message. */
export class ConversionError extends Error {
  constructor(
    readonly code: ConversionCode,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(code);
  }
  get status(): number {
    return problems[this.code][0];
  }
  get body(): Record<string, unknown> {
    return { error: this.code, message: problems[this.code][1], ...this.extra };
  }
}

/** A ledger answer that does not say what it must say proves nothing. */
function requireEvidence(value: unknown): asserts value {
  if (!value) throw new HorizonUnavailableError();
}

/**
 * A transaction is on the ledger under a conversion's hash, and what the ledger says of it is not the
 * conversion that was released. Unlike an answer that could not be read, this does not get better by
 * asking again: the reservation answers it as it answers a deposit the rules refuse
 * (attempt_unverifiable), and the row stays as it is.
 */
export class ConversionUnverifiable extends Error {}

function requireConversion(value: unknown): asserts value {
  if (!value) throw new ConversionUnverifiable();
}

// Horizon's names for the results of a strict-receive path payment (result_codes.operations), by the XDR
// name of the result. A failed conversion is reported under these, as the page sees them from a submission.
const HORIZON_RESULT: Record<string, string> = {
  pathPaymentStrictReceiveMalformed: 'op_malformed',
  pathPaymentStrictReceiveUnderfunded: 'op_underfunded',
  pathPaymentStrictReceiveSrcNoTrust: 'op_src_no_trust',
  pathPaymentStrictReceiveSrcNotAuthorized: 'op_src_not_authorized',
  pathPaymentStrictReceiveNoDestination: 'op_no_destination',
  pathPaymentStrictReceiveNoTrust: 'op_no_trust',
  pathPaymentStrictReceiveNotAuthorized: 'op_not_authorized',
  pathPaymentStrictReceiveLineFull: 'op_line_full',
  pathPaymentStrictReceiveNoIssuer: 'op_no_issuer',
  pathPaymentStrictReceiveTooFewOffers: 'op_too_few_offers',
  pathPaymentStrictReceiveOfferCrossSelf: 'op_cross_self',
  pathPaymentStrictReceiveOverSendmax: 'op_over_source_max',
};

export const atomicString = z
  .string()
  .regex(/^(0|[1-9]\d{0,18})$/)
  .refine((s) => /^\d{1,19}$/.test(s) && BigInt(s) <= MAX);

export function parseAmount(text: unknown): bigint {
  requireEvidence(typeof text === 'string' && /^(0|[1-9]\d{0,11})(\.\d{1,7})?$/.test(text));
  const value = parseStroops(text);
  requireEvidence(value <= MAX);
  return value;
}

const decimal = (n: bigint) => {
  if (n <= 0n || n > MAX) throw new ConversionError('validation_failed');
  return (n / 10000000n).toString() + '.' + (n % 10000000n).toString().padStart(7, '0');
};

/** The most a conversion may spend: the estimate plus the allowance, rounded up once, in whole stroops. */
export function capFor(estimate: bigint, bps: number): bigint {
  if (estimate <= 0n || !Number.isInteger(bps) || bps < 0 || bps > 10000) throw new ConversionError('no_route');
  const cap = (estimate * (10000n + BigInt(bps)) + 9999n) / 10000n;
  if (cap > MAX) throw new ConversionError('no_route');
  return cap;
}

function pair(issuer: string) {
  return {
    source_asset_type: z.literal('credit_alphanum4'),
    source_asset_code: z.literal('USDC'),
    source_asset_issuer: z.literal(issuer),
    source_amount: z.string(),
    path: z.tuple([]),
  };
}

/** The cheapest direct USDC route that delivers exactly the amount due. */
export function bestSource(records: unknown[], issuer: string, due: bigint): bigint {
  const direct = z.object({
    ...pair(issuer),
    destination_asset_type: z.literal('native'),
    destination_amount: z.string(),
    destination_asset_code: z.undefined().optional(),
    destination_asset_issuer: z.undefined().optional(),
  });
  let best: bigint | undefined;
  for (const row of records) {
    const result = direct.safeParse(row);
    if (!result.success) continue;
    try {
      const cost = parseAmount(result.data.source_amount);
      if (parseAmount(result.data.destination_amount) === due && cost > 0n && (best === undefined || cost < best)) best = cost;
    } catch {
      // A malformed record disqualifies itself, even when other routes are usable.
    }
  }
  if (!best) throw new ConversionError('no_route');
  return best;
}

/** The one fee a liquidity pool can have on Stellar, in basis points. */
const POOL_FEE_BP = 30;
const reserve = z.object({ asset: z.string(), amount: z.string() });
const poolShape = z.object({ type: z.literal('constant_product'), fee_bp: z.literal(POOL_FEE_BP), reserves: z.tuple([reserve, reserve]) });

/**
 * What exactly `due` of the XLM in the pool of XLM and this USDC costs, by the ledger's own rule (stellar-core,
 * exchangeWithPool): a constant product, the fee taken from what goes in, and one rounding, up. records is Horizon's
 * answer about the pool of exactly these two assets. No such pool, one that holds too little, or one that could not take
 * the payment in (an amount on the ledger ends at 64 bits): no route. Anything else than that one pool says nothing about a price.
 */
export function poolSource(records: unknown[], issuer: string, due: bigint): bigint {
  if (records.length === 0) throw new ConversionError('no_route');
  requireEvidence(records.length === 1);
  const pool = poolShape.safeParse(records[0]);
  requireEvidence(pool.success);
  const held = (asset: string) => pool.data.reserves.find((one) => one.asset === asset);
  const [xlm, usdc] = [held('native'), held('USDC:' + issuer)];
  requireEvidence(xlm && usdc);
  const [reserveXlm, reserveUsdc] = [parseAmount(xlm.amount), parseAmount(usdc.amount)];
  if (due <= 0n || reserveXlm <= due || reserveUsdc <= 0n) throw new ConversionError('no_route');
  const whole = 10_000n * reserveUsdc * due;
  const share = (reserveXlm - due) * BigInt(10_000 - POOL_FEE_BP);
  const cost = (whole + share - 1n) / share;
  if (cost > MAX - reserveUsdc) throw new ConversionError('no_route');
  return cost;
}

/** What every path of Horizon's list has, whatever it goes through. */
const listedPath = z.object({ source_amount: z.string(), destination_amount: z.string(), path: z.array(z.unknown()) });

// Ledger maxTime is inclusive for the whole second. Exclude the second
// containing the deadline, even when the deadline is on a second boundary.
export function lastLedgerSecond(deadlineMs: number): Date {
  return new Date((Math.floor(deadlineMs / 1000) - 1) * 1000);
}

/** The conversion's time limit: the quote's end on the business clock, carried over to real time. */
export function conversionExpiry(expiresAt: Date, businessNow: Date, realNow: number): Date {
  const end = lastLedgerSecond(realNow + expiresAt.getTime() - businessNow.getTime());
  if (+end <= realNow) throw new ConversionError('quote_expired');
  return end;
}

export interface ConversionTerms {
  ownerWallet: string;
  issuer: string;
  destAtomic: bigint;
  sendMaxAtomic: bigint;
  networkFeeAtomic: bigint;
  network: string;
}

/**
 * The one conversion: a strict-receive path payment from the owner to the owner, USDC of the pinned
 * issuer into exactly the XLM due, with no memo and an empty path. No field comes from the browser.
 */
export function buildConversion(terms: ConversionTerms & { sequence: bigint; validUntil: Date }, distribution: string) {
  if (terms.ownerWallet === distribution || !distribution) throw new ConversionError('not_eligible', { reason: 'no_distribution' });
  const { sequence, validUntil } = terms;
  requireEvidence(
    terms.network === Networks.TESTNET && terms.networkFeeAtomic > 0n && terms.networkFeeAtomic <= MAX_FEE &&
      sequence > 0n && sequence <= MAX && +validUntil > 0 && +validUntil % 1000 === 0
  );
  return new TransactionBuilder(new Account(terms.ownerWallet, (sequence - 1n).toString()), {
    fee: terms.networkFeeAtomic.toString(), // one operation: the fee is the network base fee read at the quote
    networkPassphrase: Networks.TESTNET, // also the local simulator's passphrase
  })
    .setTimebounds(0, validUntil.getTime() / 1000)
    .addOperation(
      Operation.pathPaymentStrictReceive({
        source: terms.ownerWallet,
        destination: terms.ownerWallet,
        sendAsset: new Asset('USDC', terms.issuer),
        sendMax: decimal(terms.sendMaxAtomic),
        destAsset: Asset.native(),
        destAmount: decimal(terms.destAtomic),
        path: [],
      })
    )
    .build();
}

const accountShape = z.object({
  account_id: z.string(),
  sequence: atomicString,
  subentry_count: z.number().int().nonnegative(),
  num_sponsored: z.number().int().nonnegative(),
  num_sponsoring: z.number().int().nonnegative(),
  last_modified_ledger: z.number().int().positive().optional(),
  balances: z.array(
    z.object({
      asset_type: z.string(),
      asset_code: z.string().optional(),
      asset_issuer: z.string().optional(),
      balance: z.string(),
      selling_liabilities: z.string(),
      is_authorized: z.boolean().optional(),
    })
  ),
});
export type AccountData = z.infer<typeof accountShape>;

/** An account answer, checked: it is that wallet's, with the fields the conversion reads. */
export function readAccount(body: unknown, wallet: string): AccountData {
  const parsed = accountShape.safeParse(body);
  requireEvidence(parsed.success);
  requireEvidence(parsed.data.account_id === wallet && BigInt(parsed.data.sequence) < MAX);
  return parsed.data;
}

function spendableXlm(account: AccountData): bigint {
  const native = account.balances.find((b) => b.asset_type === 'native');
  const entries = 2n + BigInt(account.subentry_count) + BigInt(account.num_sponsoring) - BigInt(account.num_sponsored);
  requireEvidence(native && entries >= 0n);
  return parseAmount(native.balance) - parseAmount(native.selling_liabilities) - entries * BASE_RESERVE;
}

const collection = z.object({ _embedded: z.object({ records: z.array(z.unknown()) }) });

/** Horizon Testnet's own address: the only public market the experimental Testnet mode accepts. */
export const TESTNET_HORIZON_URL = 'https://horizon-testnet.stellar.org';
/** Circle's USDC on Testnet: the only asset the experimental Testnet mode converts. The same value as config/env.ts's default (a test holds them together). */
export const CIRCLE_TESTNET_USDC = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';

/**
 * The one market a conversion is quoted on and checked against: a Horizon at a pinned address, with the
 * pinned USDC issuer. Two kinds exist, and each proves what it is before any action (assertLive): the
 * local simulator, and the public Testnet (experimental, behind its own switch). Everything else a
 * conversion needs of the ledger (its record, the history, the fee) is read by the reservation's reader.
 */
export abstract class ConversionHorizon {
  abstract readonly kind: 'simulation' | 'testnet';
  /** How long one read may take. */
  protected abstract readonly timeoutMs: number;

  protected constructor(
    readonly base: string,
    readonly issuer: string
  ) {
    if (!StrKey.isValidEd25519PublicKey(issuer)) throw new ConversionError('conversion_disabled');
  }

  /**
   * The live check: the server at that address is the market this object stands for. Throws conversion_disabled when
   * it is not. When it cannot be asked: the simulator throws conversion_disabled too (it is on this machine: no answer
   * means it is not there); the public Testnet lets the read's own HorizonUnavailableError through, which the caller
   * answers as a retryable 502 (a public Horizon's bad minute is not a refusal).
   */
  abstract assertLive(): Promise<void>;

  /** What the pages are told this ledger is. */
  get label(): string {
    return this.kind === 'simulation' ? 'Local simulation' : 'Stellar Testnet';
  }

  protected async read(path: string): Promise<{ data: unknown } | null> {
    let res: Response;
    try {
      res = await fetch(this.base + path, {
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { Accept: 'application/json' },
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error('not ok');
      return { data: (await res.json()) as unknown };
    } catch {
      throw new HorizonUnavailableError();
    }
  }

  async account(wallet: string): Promise<AccountData> {
    const response = await this.read('/accounts/' + wallet);
    if (!response) throw new ConversionError('account_not_found');
    return readAccount(response.data, wallet);
  }

  /**
   * Whether the account can convert: an authorized trustline for this USDC, enough spendable XLM for
   * the fees named, and enough spendable USDC (the cap once a price is known; before that only a
   * minimum, and then the refusal names no amount). Returns the account's sequence number.
   */
  checkConversion(account: AccountData, needed: bigint | { minimum: bigint }, feesAtomic: bigint): bigint {
    const line = account.balances.find(
      (b) => b.asset_type === 'credit_alphanum4' && b.asset_code === 'USDC' && b.asset_issuer === this.issuer
    );
    if (!line) throw new ConversionError('no_trustline');
    if (line.is_authorized !== true) throw new ConversionError('not_authorized');
    if (spendableXlm(account) < feesAtomic) throw new ConversionError('insufficient_fee_balance', { neededAtomic: String(feesAtomic) });
    const available = parseAmount(line.balance) - parseAmount(line.selling_liabilities);
    if (typeof needed === 'bigint') {
      if (available < needed) throw new ConversionError('insufficient_usdc', { neededAtomic: String(needed) });
    } else if (available < needed.minimum) {
      throw new ConversionError('insufficient_usdc');
    }
    return BigInt(account.sequence);
  }

  /**
   * What exactly `due` of XLM costs in this USDC by the direct route, the only one the conversion takes. One path request, the
   * same query as strictReceivePaths([usdc], native, due); no redirects and no retries.
   *
   * Horizon keeps only its five cheapest paths for each asset (stellar-horizon, internal/simplepath/inmemory.go,
   * maxAssetsPerPath); its documentation does not say so. When five detours through other assets are cheaper, the direct route is
   * there and not in the list, as on Testnet on 28 December 2026. Only then the pool between the two is asked itself, in one
   * request more. On the same state of the ledger the conversion costs that much or less, because the ledger takes the order book
   * instead when that is cheaper. Until it is approved the price can move, and the ledger never takes more than the signed maximum.
   */
  async quote(due: bigint): Promise<bigint> {
    const query = new URLSearchParams({
      source_assets: 'USDC:' + this.issuer,
      destination_amount: decimal(due),
      destination_asset_type: 'native',
    });
    const reply = await this.read('/paths/strict-receive?' + query);
    const parsed = collection.safeParse(reply?.data);
    requireEvidence(parsed.success);
    const { records } = parsed.data._embedded;
    try {
      return bestSource(records, this.issuer, due);
    } catch (error) {
      if (!(error instanceof ConversionError && error.code === 'no_route')) throw error;
    }
    // A list with a record that is no path at all does not say that the direct route is missing.
    for (const record of records) {
      const listed = listedPath.safeParse(record);
      requireEvidence(listed.success);
      parseAmount(listed.data.source_amount);
      parseAmount(listed.data.destination_amount);
    }
    const pools = collection.safeParse((await this.read('/liquidity_pools?' + new URLSearchParams({ reserves: 'native,USDC:' + this.issuer })))?.data);
    requireEvidence(pools.success); // an answer that did not come, or that nobody can read, is no "no route"
    return poolSource(pools.data._embedded.records, this.issuer, due);
  }
}

/** The simulator, by its loopback address and the USDC issuer it must report. */
export class SimulatedHorizon extends ConversionHorizon {
  readonly kind = 'simulation' as const;
  protected readonly timeoutMs = 2500;

  constructor(base: string, issuer: string) {
    super(base, issuer);
    if (!/^http:\/\/127\.0\.0\.1(?::\d{1,5})?$/.test(base)) throw new ConversionError('conversion_disabled');
  }

  /** The server at that address says it is the simulator, on this network, with this issuer. */
  async assertLive(): Promise<void> {
    const identity = z.object({
      ok: z.literal(true),
      role: z.literal('sim-horizon'),
      networkPassphrase: z.literal(Networks.TESTNET),
      usdcIssuer: z.literal(this.issuer),
    });
    let answer: { data: unknown } | null;
    try {
      answer = await this.read('/health');
    } catch {
      throw new ConversionError('conversion_disabled');
    }
    if (!identity.safeParse(answer?.data).success) throw new ConversionError('conversion_disabled');
  }
}

/**
 * EXPERIMENTAL. The public Stellar Testnet, by Horizon Testnet's own address and nothing else, with the
 * issuer the caller pinned (Circle's Testnet USDC: studio-conversion.ts checks that before this is made).
 * A public Horizon answers more slowly than a simulator on the same machine, so a read is given longer.
 */
export class TestnetHorizon extends ConversionHorizon {
  readonly kind = 'testnet' as const;
  protected readonly timeoutMs = 8000;

  constructor(base: string, issuer: string) {
    super(base, issuer);
    if (base !== TESTNET_HORIZON_URL || issuer !== CIRCLE_TESTNET_USDC) throw new ConversionError('conversion_disabled');
  }

  /**
   * Horizon's root answer names the network it serves: it must be Testnet's, read now. A root that names another
   * network, or is not there at all (404), is not this market: conversion_disabled. A Horizon that cannot be asked
   * just now (a timeout, a 429, a 5xx, a redirect) throws the read's HorizonUnavailableError: nothing is priced or
   * prepared, and the page is told to try again, not that the feature is refused.
   */
  async assertLive(): Promise<void> {
    const identity = z.object({ network_passphrase: z.literal(Networks.TESTNET) });
    const answer = await this.read('/');
    if (!identity.safeParse(answer?.data).success) throw new ConversionError('conversion_disabled');
  }
}

export type ConversionOutcome =
  | { state: 'CONVERTED'; ledger: number; feeChargedAtomic: bigint; actualSourceAtomic: bigint }
  | { state: 'FAILED'; ledger: number; feeChargedAtomic: bigint; failureCode: string };

/**
 * What a conversion's ledger record means. transaction is the record Horizon gave for the conversion's
 * hash; operations is the answer to GET /transactions/{hash}/operations, which only a successful one
 * needs (it says what was actually spent).
 *   FAILED     the network included it, charged its fee and applied nothing; failureCode is Horizon's
 *              name for the result (op_over_source_max, op_too_few_offers, ...)
 *   CONVERTED  exactly the XLM of the terms arrived in the owner's own wallet, for at most sendMax
 * Two different ways of not knowing, and nothing is settled in either:
 *   HorizonUnavailableError  the answer could not be read (no fee or result in the record, no
 *                            operations answer): asking again can help;
 *   ConversionUnverifiable   the answer was read and is not the conversion that was released (another
 *                            operation, a flag its own result contradicts, other amounts, another
 *                            destination or asset): asking again will not change it.
 */
export function decodeConversion(
  transaction: LedgerTransaction,
  operations: unknown | null,
  terms: ConversionTerms & { txHash: string }
): ConversionOutcome {
  const { record } = transaction;
  requireEvidence(transaction.feeCharged !== null && transaction.resultXdr);
  requireConversion(transaction.innerHash === terms.txHash && transaction.feeCharged > 0n);
  const receipt = { ledger: record.ledger, feeChargedAtomic: transaction.feeCharged };
  let code: string;
  let delivered: xdr.SimplePaymentResult | null = null;
  try {
    // The envelope is the reserved transaction (or a fee bump around it): one path payment, no memo.
    const envelope = TransactionBuilder.fromXDR(record.envelope_xdr, terms.network);
    const inner = envelope instanceof FeeBumpTransaction ? envelope.innerTransaction : envelope;
    requireConversion(
      inner.hash().toString('hex') === terms.txHash && inner.source === terms.ownerWallet && inner.operations.length === 1 &&
        inner.operations[0].type === 'pathPaymentStrictReceive' && inner.memo.type === 'none'
    );
    let outcome: xdr.TransactionResultResult | xdr.InnerTransactionResultResult = xdr.TransactionResult.fromXDR(transaction.resultXdr, 'base64').result();
    if (outcome.switch().name === 'txFeeBumpInnerFailed' || outcome.switch().name === 'txFeeBumpInnerSuccess') {
      outcome = (outcome as xdr.TransactionResultResult).innerResultPair().result().result();
    }
    requireConversion((outcome.switch().name === 'txSuccess' || outcome.switch().name === 'txFailed') && outcome.results().length === 1);
    const payment = outcome.results()[0].tr().pathPaymentStrictReceiveResult();
    code = payment.switch().name;
    // Never call a conversion failed, or converted, on a flag its own result contradicts.
    requireConversion(record.successful === (outcome.switch().name === 'txSuccess') && record.successful === (code === 'pathPaymentStrictReceiveSuccess'));
    if (record.successful) delivered = payment.success().last();
  } catch (error) {
    if (error instanceof ConversionUnverifiable) throw error;
    throw new ConversionUnverifiable(); // a result that cannot be read as this conversion's is not this conversion's
  }
  if (!delivered) {
    const failureCode = HORIZON_RESULT[code];
    requireConversion(failureCode);
    return { state: 'FAILED', ...receipt, failureCode };
  }
  requireConversion(
    delivered.asset().switch().name === 'assetTypeNative' && delivered.amount().toString() === String(terms.destAtomic) &&
      StrKey.encodeEd25519PublicKey(delivered.destination().ed25519()) === terms.ownerWallet
  );
  // What was actually spent is in the transaction's one operation.
  const listed = collection.safeParse(operations);
  requireEvidence(listed.success);
  requireConversion(listed.data._embedded.records.length === 1);
  const op = z
    .object({
      ...pair(terms.issuer),
      type: z.literal('path_payment_strict_receive'),
      transaction_hash: z.union([z.literal(record.hash), z.literal(terms.txHash)]),
      transaction_successful: z.literal(true),
      source_account: z.literal(terms.ownerWallet),
      from: z.literal(terms.ownerWallet),
      to: z.literal(terms.ownerWallet),
      asset_type: z.literal('native'),
      asset_issuer: z.undefined().optional(),
      asset_code: z.undefined().optional(),
      amount: z.string(),
      source_max: z.string(),
    })
    .safeParse(listed.data._embedded.records[0]);
  requireConversion(op.success);
  let actualSourceAtomic: bigint;
  try {
    actualSourceAtomic = parseAmount(op.data.source_amount);
    requireConversion(
      parseAmount(op.data.amount) === terms.destAtomic && parseAmount(op.data.source_max) === terms.sendMaxAtomic &&
        actualSourceAtomic > 0n && actualSourceAtomic <= terms.sendMaxAtomic
    );
  } catch {
    throw new ConversionUnverifiable();
  }
  return { state: 'CONVERTED', ...receipt, actualSourceAtomic };
}
