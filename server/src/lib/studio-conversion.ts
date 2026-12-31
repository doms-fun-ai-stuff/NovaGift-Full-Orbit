/**
 * Funding a Studio event from USDC, on the deposit reservation (the local simulation; experimentally, behind a
 * second switch that is off by default, the public Testnet: see studioMarket).
 *
 * The organizer converts USDC into exactly the XLM still due, into their own wallet (the first
 * approval), and then pays the event with the ordinary deposit (the second approval, which is
 * POST .../deposits/prepare and nothing else). A conversion never credits a project: only a recorded
 * deposit does, and this file cannot record one.
 *
 * A StudioConversion holds the terms of one quote and the result of its conversion. Its transaction
 * is a row of EventDepositAttempt of kind CONVERSION, reserved here in one short transaction under
 * the event row lock, so the reservation's two indexes keep it apart from every other released
 * transaction of the project and of the wallet, and the reservation's own proof settles and expires
 * it (deposit-attempt.ts, conversion-settle.ts). No database lock is held across a Horizon wait.
 *
 * The look and its skip (R-1). The quote reads the owner's account first and then looks at the ledger
 * as a deposit's prepare does: an earlier deposit is credited before any price is asked for, and an
 * incomplete history refuses the quote with no price request. With the quote it stores the pair
 * (sequence number, ledger) of that account answer. Prepare reads the account once more: when the
 * sequence number is EQUAL and its answer's ledger is not behind the stored one, nothing of the
 * owner's can have been applied since the quote's look, and the look is skipped; otherwise it looks
 * again, under the prepare's own allowance. An answer that does not name its ledger never allows the skip.
 * Limit of the skip: it rests on the quote's look having read the history at least as far as that
 * account answer reflects. The pair is stored for the skip only when the look shows it (the account's
 * last_modified_ledger is not past the position the history was read to). A Horizon whose account
 * answer does not carry last_modified_ledger cannot show it, and then the pair is stored all the
 * same. Consequence when that history was stale: a conversion the organizer did not need, never a
 * credit (the deposit after it looks again with no skip, finds the earlier payment and releases
 * nothing for an amount no longer due).
 *
 * Stated limit: there is no lock for a wallet, so a quote can be handed out in the very instant in which
 * another project of the wallet takes the reservation. Nothing is converted with it: its prepare is refused.
 *
 * Reads of the ledger per request are listed at each function. The funding GET makes none.
 */
import { createHash } from 'node:crypto';
import type { EventDepositAttempt, PrismaClient, Project, QrEvent, StudioConversion } from '@prisma/client';
import { Networks, StrKey, TransactionBuilder } from '@stellar/stellar-sdk';
import { z } from 'zod';
import { env } from '../config/env.js';
import { now } from './clock.js';
import { TtlCache } from './ttl-cache.js';
import { HorizonUnavailableError, distributionAddress, loadFunding, lockEventForSpend, type Db, type Funding } from './funding.js';
import {
  EXPIRY_MARGIN_SECONDS,
  IDEMPOTENCY_KEY,
  LOOK_INTERVAL_MS,
  LookThrottled,
  NetworkFeeHigh,
  SequenceUsed,
  answering,
  baseFee,
  dueOf,
  fundingEnded,
  hashKey,
  lookAtLedger,
  meansOf,
  refuseUsedSequence,
  settleAttempt,
  unresolvedAttempts,
  type Means,
  type PrepareAnswer,
  type PrepareDeps,
  type ProjectScope,
} from './deposit-attempt.js';
import { HISTORY_PAGE_BUDGET, agreesWithItsLedger, type PagesLeft } from './deposit-history.js';
import { MAX_FEE_STROOPS } from './payout-reconcile.js';
import {
  CIRCLE_TESTNET_USDC,
  ConversionError,
  ConversionHorizon,
  SimulatedHorizon,
  TESTNET_HORIZON_URL,
  TestnetHorizon,
  atomicString,
  buildConversion,
  capFor,
  conversionExpiry,
  readAccount,
  type AccountData,
} from './studio-conversion-ledger.js';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const policy = () => ({ quoteSeconds: env.STUDIO_USDC_QUOTE_SECONDS, toleranceBps: env.STUDIO_USDC_TOLERANCE_BPS });
const featureOn = () => env.STUDIO_USDC_FUNDING === 'true';
const asset = (issuer: string) => ({ type: 'credit_alphanum4' as const, code: 'USDC' as const, issuer });
const latest = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];

const quoteSchema = z
  .object({
    expectedDueAtomic: atomicString,
    sourceAsset: z.object({ code: z.literal('USDC'), issuer: z.string() }).strict(),
    acknowledgeConversionId: z.string().min(1).max(128).optional(),
  })
  .strict();
const emptySchema = z.object({}).strict();

// A confirmation reads the ledger at most once per project and wallet in this long; only the preparing window, while its
// transaction may still land, asks at no pace.
const lastConfirmAt = new TtlCache<string, number>(15_000, 10_000);
// A first prepare reads the simulator's health and the owner's account, and the ledger's history when it must look: at
// most once per project and wallet in the look's interval, whatever it needs. This allowance is its own. The quote's
// look, which was usually a moment ago, neither holds it back nor is held back by it: a quote can be shorter than that
// interval, and one whose prepare had to wait for it could never be used. A prepare that reserved its conversion does
// not count against the next one: that needs a new quote, which has a look of its own under the look's pace.
const lastPrepareAt = new TtlCache<string, number>(LOOK_INTERVAL_MS, 10_000);

/** Forgets the paces of confirmations and of first prepares (for tests). */
export function forgetConfirmations(): void {
  lastConfirmAt.clear();
  lastPrepareAt.clear();
}

/**
 * The static guard: every binding of the local rig is in place. The simulator shares its passphrase
 * with a public network, so the address, the assets file, the issuer and both copies of the
 * passphrase must all say "simulation"; the live check (assertSimulator) follows before any action.
 */
export function studioSimulator(): SimulatedHorizon {
  const base = env.HORIZON_URL?.replace(/\/+$/, '');
  if (
    process.env.RIG_MODE !== 'sim' ||
    !base ||
    base !== process.env.HORIZON_URL?.replace(/\/+$/, '') ||
    process.env.SIM_ASSETS_URL !== base + '/__sim/assets' ||
    !env.USDC_ISSUER ||
    env.USDC_ISSUER !== process.env.USDC_ISSUER ||
    env.NETWORK_PASSPHRASE !== Networks.TESTNET ||
    process.env.NETWORK_PASSPHRASE !== Networks.TESTNET
  ) {
    throw new ConversionError('conversion_disabled');
  }
  return new SimulatedHorizon(base, env.USDC_ISSUER);
}

/**
 * EXPERIMENTAL: the static guard of the Testnet mode. Its own switch must be on (STUDIO_USDC_FUNDING_TESTNET,
 * default off), nothing of the local rig's simulation may be configured, and every setting must name the one
 * public market: Horizon Testnet's own address, Circle's Testnet USDC, the Testnet passphrase, in the validated
 * settings and in the process's own. Anything else is "disabled". The live check (assertLive) follows before
 * any action, as for the simulator. Mainnet cannot be reached from here: the address and the passphrase are
 * constants, and the server refuses to start on any other passphrase.
 */
function studioTestnet(): TestnetHorizon {
  const base = env.HORIZON_URL?.replace(/\/+$/, '');
  const ownIssuer = process.env.USDC_ISSUER;
  if (
    env.STUDIO_USDC_FUNDING_TESTNET !== 'true' ||
    process.env.RIG_MODE === 'sim' ||
    !!process.env.SIM_ASSETS_URL ||
    base !== TESTNET_HORIZON_URL ||
    base !== process.env.HORIZON_URL?.replace(/\/+$/, '') ||
    env.USDC_ISSUER !== CIRCLE_TESTNET_USDC ||
    (ownIssuer !== undefined && ownIssuer !== '' && ownIssuer !== CIRCLE_TESTNET_USDC) ||
    env.NETWORK_PASSPHRASE !== Networks.TESTNET ||
    process.env.NETWORK_PASSPHRASE !== Networks.TESTNET
  ) {
    throw new ConversionError('conversion_disabled');
  }
  return new TestnetHorizon(base, env.USDC_ISSUER);
}

/** The market this server converts on: the local simulator when every binding of the rig says so, else the experimental Testnet mode when it is switched on, else none (conversion_disabled). */
export function studioMarket(): ConversionHorizon {
  try {
    return studioSimulator();
  } catch (error) {
    if (!(error instanceof ConversionError)) throw error;
  }
  return studioTestnet();
}

/**
 * Whether the ledger this server is set to is the one a stored conversion was made on, told from the settings alone, with no
 * read: Circle's Testnet USDC is converted on Horizon Testnet and never on the rig's simulation, any other issuer's on
 * the simulator that this server is set to and that issues it.
 */
function onItsOwnLedger(c: StudioConversion): boolean {
  const onTestnet = env.HORIZON_URL?.replace(/\/+$/, '') === TESTNET_HORIZON_URL && process.env.RIG_MODE !== 'sim';
  return c.issuer === env.USDC_ISSUER && (c.issuer === CIRCLE_TESTNET_USDC) === onTestnet;
}

function inStudio(project: Project, event: QrEvent): boolean {
  // Studio project ids are CUIDs. The separate pool-gift service also writes QR_EVENT / POOL, with
  // UUIDs and a poolId in the event metadata.
  return (
    project.kind === 'QR_EVENT' &&
    project.assetCode === 'XLM' &&
    z.string().cuid().safeParse(project.id).success &&
    ['POOL', 'ASSIGNED', 'CHECKIN'].includes(event.eventType) &&
    !(event.metadata && typeof event.metadata === 'object' && 'poolId' in event.metadata)
  );
}
/**
 * Why this project cannot be funded from this wallet now, or null when it can: it is not a Studio
 * event, its organizer has ended it, or there is no distribution account to pay (or it is the wallet
 * itself). "Ended" is the reservation's fundingEnded, the same check the deposit's own prepare
 * refuses on (the host's End, the state from which the refund is allowed; no clock is compared here).
 * The conversion's quote, its prepare and its asking again all refuse on this one function
 * (409 not_eligible; see openScope for the two fields that say why).
 */
export function fundingIneligible(project: Project, event: QrEvent, wallet: string): 'not_studio_event' | 'project_closed' | 'no_distribution' | null {
  if (!inStudio(project, event)) return 'not_studio_event';
  if (fundingEnded(project)) return 'project_closed';
  const destination = distributionAddress();
  return !destination || destination === wallet ? 'no_distribution' : null;
}

/**
 * What a quote stands on besides the amount due: everything about the project that changes the money
 * or the schedule (its status, the kind of event, how many gifts of how much, its window and its
 * redemption rules, where and under which memo it is paid). A change to any of it between the quote
 * and an approval needs a new quote, also when the total stays the same. A cosmetic edit (the name,
 * the look, a note) is not part of it and leaves a quote usable. It is computed from these fields and
 * not from the row's updatedAt, so no write the server itself makes can end a quote.
 */
function revision(project: Project, event: QrEvent, destination: string | null): string {
  return digest(
    JSON.stringify([
      project.status,
      event.eventType,
      event.poolSize,
      String(event.amountAtomic),
      event.startAt,
      event.endAt,
      event.redemptionEndsAt,
      event.redemptionMode,
      event.graceMinutes,
      destination,
      event.depositMemo,
    ])
  );
}

// ---------------------------------------------------------------------------
// What a conversion looks like to its owner
// ---------------------------------------------------------------------------

/** What the owner must know of the converted attempt that a further conversion sets aside: it was bought, for how much. */
type Previous = Pick<StudioConversion, 'id' | 'state'> & { destAtomic: string; actualSourceAtomic: string | null };

/** The converted attempt this conversion was made in spite of (the organizer named it when asking for the quote), or null for a first one. */
async function previousOf(db: Db, c: StudioConversion): Promise<Previous | null> {
  if (!c.acknowledgeConversionId) return null;
  const earlier = await db.studioConversion.findFirst({ where: { id: c.acknowledgeConversionId, eventId: c.eventId, ownerWallet: c.ownerWallet } });
  return earlier && { id: earlier.id, state: earlier.state, destAtomic: String(earlier.destAtomic), actualSourceAtomic: earlier.actualSourceAtomic?.toString() ?? null };
}

/** A conversion with what is derived from its rows: its own transaction and the deposits that funded from it. */
function view(c: StudioConversion, rows: EventDepositAttempt[], previous: Previous | null) {
  const own = rows.find((row) => row.kind === 'CONVERSION') ?? null;
  const deposits = rows.filter((row) => row.kind === 'DEPOSIT');
  const deposit = deposits.find((row) => row.state === 'PREPARED') ?? deposits.filter((row) => row.state === 'VERIFIED').at(-1) ?? null;
  return {
    id: c.id,
    state: c.state,
    // Which ledger a stored conversion was made on is told by its issuer: the simulator's own, or Circle's on Testnet.
    simulated: c.issuer !== CIRCLE_TESTNET_USDC,
    sourceAsset: asset(c.issuer),
    destAtomic: String(c.destAtomic),
    estimatedSourceAtomic: String(c.estimatedSourceAtomic),
    sendMaxAtomic: String(c.sendMaxAtomic),
    toleranceBps: c.toleranceBps,
    networkFeeAtomic: String(c.networkFeeAtomic),
    depositNetworkFeeAtomic: String(c.depositFeeAtomic),
    quotedAt: c.quotedAt.toISOString(),
    expiresAt: c.expiresAt.toISOString(),
    txHash: own?.txHash ?? null,
    validUntil: own?.validUntil.toISOString() ?? null,
    actualSourceAtomic: c.actualSourceAtomic?.toString() ?? null,
    feeChargedAtomic: c.feeChargedAtomic?.toString() ?? null,
    ledger: c.ledger,
    failureCode: c.failureCode,
    resolvedAt: c.resolvedAt?.toISOString() ?? null,
    depositFailures: deposits
      .filter((row) => row.state === 'FAILED')
      .map((row) => ({ txHash: row.txHash, feeChargedAtomic: String(row.feeChargedAtomic ?? 0n), resultCode: row.resultCode ?? 'unknown' })),
    // No hash: a deposit's hash goes only to the window that prepared it (deposits/prepare, deposits/reconcile).
    deposit: deposit ? { state: deposit.state, amountAtomic: String(deposit.amountAtomic), validUntil: deposit.validUntil.toISOString() } : null,
    previous,
  };
}

const rowsOf = (db: Db, c: StudioConversion) => db.eventDepositAttempt.findMany({ where: { conversionId: c.id }, orderBy: { createdAt: 'asc' } });
const viewOf = async (db: Db, c: StudioConversion) => view(c, await rowsOf(db, c), await previousOf(db, c));

/** What stands open for this project and wallet: every PREPARED row in the way, and the conversion to show (prepared, else the latest converted). */
async function openState(db: Db, eventId: string, ownerWallet: string) {
  const held = await unresolvedAttempts(db as PrismaClient, eventId, ownerWallet);
  const row = held.find((attempt) => attempt.kind === 'CONVERSION' && attempt.eventId === eventId && attempt.ownerWallet === ownerWallet);
  const prepared = row?.conversionId ? await db.studioConversion.findUnique({ where: { id: row.conversionId } }) : null;
  const local = prepared ?? (await db.studioConversion.findFirst({ where: { eventId, ownerWallet, state: 'CONVERTED' }, orderBy: latest }));
  return { held, local };
}

/** How many of an event's payments from USDC its owner is still told of: the latest few. */
const HISTORY_SHOWN = 5;

/**
 * What stays to be said once a payment from USDC is over: the owner's COMPLETE conversions of this event, each with
 * its own transaction and the VERIFIED deposit that funded from it. A conversion that funded nothing (CONVERTED,
 * CLOSED, FAILED) is not a payment and is not here, and neither is one whose deposit cannot be shown. The XLM bought and
 * the XLM deposited can differ (the amount due can change between the approvals): each is given as it is stored.
 */
async function paidFromUsdc(db: Db, eventId: string, ownerWallet: string) {
  const done = await db.studioConversion.findMany({ where: { eventId, ownerWallet, state: 'COMPLETE' }, orderBy: latest, take: HISTORY_SHOWN });
  if (done.length === 0) return [];
  const rows = await db.eventDepositAttempt.findMany({ where: { eventId, state: 'VERIFIED', conversionId: { in: done.map((c) => c.id) } }, orderBy: { createdAt: 'asc' } });
  return done.flatMap((c) => {
    const own = rows.find((row) => row.conversionId === c.id && row.kind === 'CONVERSION');
    const deposit = rows.find((row) => row.conversionId === c.id && row.kind === 'DEPOSIT');
    const completedAt = c.resolvedAt ?? deposit?.resolvedAt;
    if (!own || !deposit || !completedAt || c.actualSourceAtomic === null) return [];
    return [{
      id: c.id,
      simulated: c.issuer !== CIRCLE_TESTNET_USDC, // as in view(): the issuer tells which ledger it was made on
      actualSourceAtomic: String(c.actualSourceAtomic),
      destAtomic: String(c.destAtomic),
      txHash: own.txHash,
      // Verified, so its hash is no secret of the window that prepared it any more: the deposits list names it too.
      deposit: { amountAtomic: String(deposit.amountAtomic), txHash: deposit.txHash },
      completedAt: completedAt.toISOString(),
    }];
  });
}

async function fundingView(
  db: Db,
  project: Project,
  event: QrEvent,
  ownerWallet: string,
  funding: Funding,
  net: ConversionHorizon | null,
  { held, local }: Awaited<ReturnType<typeof openState>>
) {
  if (!featureOn() && !local) return funding;
  const enabled = featureOn() && net !== null;
  let reason: string | null = null;
  if (!enabled) reason = 'disabled';
  else if (fundingEnded(project)) reason = 'project_closed';
  else if (!funding.deposit || funding.deposit.destination === ownerWallet) reason = 'no_distribution';
  else if (held.length > 0) reason = 'unresolved_attempt';
  else if (funding.shortfallAtomic === '0') reason = 'nothing_due';
  else if (local) reason = 'awaiting_deposit';
  return {
    ...funding,
    conversion: {
      enabled,
      eligible: reason === null,
      reason,
      // With no market (a switch is off, or the settings changed) the block describes the ledger of the conversion it
      // still shows, if any, so that the block and the attempt inside it never name two different ledgers.
      simulated: net ? net.kind === 'simulation' : !(local && local.issuer === CIRCLE_TESTNET_USDC),
      network: {
        label: net?.label ?? (local && local.issuer === CIRCLE_TESTNET_USDC ? 'Stellar Testnet' : 'Local simulation'),
        passphrase: Networks.TESTNET,
        horizonUrl: net?.base ?? '',
      },
      ownerWallet,
      sourceAsset: net ? asset(net.issuer) : null,
      policy: policy(),
      serverNow: now().toISOString(),
      attempt: local ? await viewOf(db, local) : null,
    },
  };
}

/**
 * Unsigned quotes of this wallet whose time is up by the business clock (or whose start lies ahead of
 * it: the clock was set back) are over, whichever project they are for: a wallet has one live quote, so
 * one that was abandoned on another project would otherwise stand in the way until that is opened again.
 * The quote is read first and the time after it, and that one row is ended: with the time read first, a
 * quote made an instant later would look like one from the future.
 */
async function expireQuotes(db: Db, ownerWallet: string): Promise<void> {
  for (const c of await db.studioConversion.findMany({ where: { ownerWallet, state: 'QUOTED' } })) {
    if (expiredQuote(c, now())) await expire(db, c);
  }
}

/**
 * A converted attempt nobody is paying from, on a project that needs nothing more (or has ended), is
 * closed: one short transaction under the event row lock, which a deposit's reserve takes too, so no
 * deposit can be reserved from it between the check and the close.
 */
async function closeConverted(db: Db, eventId: string, ownerWallet: string): Promise<void> {
  await (db as PrismaClient).$transaction(async (tx) => {
    await lockEventForSpend(tx, eventId);
    for (const c of await tx.studioConversion.findMany({ where: { eventId, ownerWallet, state: 'CONVERTED' } })) {
      const paying = await tx.eventDepositAttempt.findMany({ where: { conversionId: c.id, kind: 'DEPOSIT', state: 'PREPARED' } });
      if (paying.length > 0) continue;
      await tx.studioConversion.updateMany({ where: { id: c.id, state: 'CONVERTED' }, data: { state: 'CLOSED', resolvedAt: now() } });
    }
  });
}

const simulatorOrNull = (): ConversionHorizon | null => {
  try {
    return studioMarket();
  } catch (error) {
    if (!(error instanceof ConversionError)) throw error;
    return null;
  }
};

/**
 * The funding summary of the two authenticated project reads, with the conversion block for the
 * project's owner when there is something to say (the flag is on, or an attempt is PREPARED or
 * CONVERTED). Reads of the ledger: none of its own. It asks no price, looks nothing up and settles
 * nothing; what a prepared conversion or deposit became is found by confirm, by the deposit's
 * prepare and by "Check again", each under its pace.
 *
 * Beside the block, and not in it, stands "usdcHistory": what this event was paid with from USDC. The block goes when
 * the event has ended or the flag is off; the record does not. Without such a payment there is no such key.
 */
export async function ownerFunding(db: Db, project: Project, event: QrEvent, wallet?: string) {
  const loaded = await loadFunding(db, event.id);
  if (!project || !wallet || project.ownerWallet !== wallet || !inStudio(project, event)) return loaded;
  const usdcHistory = await paidFromUsdc(db, event.id, wallet);
  const funding = usdcHistory.length > 0 ? { ...loaded, usdcHistory } : loaded;
  if (featureOn()) await expireQuotes(db, wallet);
  let open = await openState(db, event.id, wallet);
  if (!featureOn() && !open.local) return funding;
  if (open.local?.state === 'CONVERTED' && (fundingEnded(project) || funding.shortfallAtomic === '0')) {
    await closeConverted(db, event.id, wallet);
    open = await openState(db, event.id, wallet);
  }
  if (fundingEnded(project) && !open.local) return funding;
  return fundingView(db, project, event, wallet, funding, simulatorOrNull(), open);
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export interface ConversionScope {
  /** The project with its ledger row, already checked to belong to the signed-in wallet. */
  project: Project;
  event: QrEvent;
  wallet: string;
}
export interface QuoteInput extends ConversionScope {
  /** The quote's own Idempotency-Key. */
  key: string;
  body: unknown;
}
export interface PrepareConversionInput extends ConversionScope {
  attemptId: string;
  /** The preparing window's key; only its SHA-256 is stored, with the conversion's transaction. */
  key: string;
  body: unknown;
}
export interface ConfirmConversionInput extends ConversionScope {
  attemptId: string;
  key?: string;
  body: unknown;
}

const WORDS = {
  unavailable: 'The ledger could not confirm the requested information, so nothing was prepared. Try again shortly.',
  unverifiable: 'A transaction prepared earlier is on the ledger but is not what was prepared, so nothing new was prepared. Trying again will not change this.',
  feeHigh: 'The Stellar network asks for an unusually high fee right now, so nothing was prepared. Try again later.',
};

/** Runs one request: a ConversionError is its refusal; the reservation's own failures are answered as its prepare answers them. */
function run(means: Means, eventId: string, work: () => Promise<PrepareAnswer>): Promise<PrepareAnswer> {
  return answering(
    means,
    eventId,
    async () => {
      try {
        return await work();
      } catch (error) {
        if (error instanceof ConversionError) return { status: error.status, body: error.body };
        throw error;
      }
    },
    WORDS
  );
}

/** The project as the reservation's look needs it, refusing one that is closed or has nowhere to be paid. */
function openScope(project: Project, event: QrEvent, wallet: string): ProjectScope {
  const reason = fundingIneligible(project, event, wallet);
  // reason is the one field a page reads for "not eligible" on both routes, and for an ended event it carries
  // the word deposits/prepare uses (event_ended). eligibilityReason is the funding block's own word
  // (conversion.reason), which for an ended event is project_closed.
  if (reason) throw new ConversionError('not_eligible', { reason: reason === 'project_closed' ? 'event_ended' : reason, eligibilityReason: reason });
  return { project: { id: project.id, ownerWallet: wallet, createdAt: project.createdAt }, eventId: event.id, distributionAddress: distributionAddress() as string };
}

/** The project and its ledger row as they are now (the request's copy was read before its ledger reads). */
async function current(db: Db, projectId: string, wallet: string): Promise<{ project: Project; event: QrEvent }> {
  const project = await db.project.findUnique({ where: { id: projectId }, include: { qrEvent: true } });
  if (!project || project.ownerWallet !== wallet || !project.qrEvent) throw new ConversionError('forbidden');
  return { project, event: project.qrEvent };
}

async function summary(db: Db, project: Project, event: QrEvent, wallet: string, funding?: Funding) {
  return fundingView(db, project, event, wallet, funding ?? (await loadFunding(db, event.id)), simulatorOrNull(), await openState(db, event.id, wallet));
}

const mayStillLand = (attempt: EventDepositAttempt, realNow: number) => realNow <= attempt.validUntil.getTime() + EXPIRY_MARGIN_SECONDS * 1000;

/**
 * Refuses when a released transaction stands in the way: a PREPARED row of this project, or of this
 * wallet for another project. From the database alone, with no read. With insideLimitOnly a row past
 * its time limit and margin is left to the look that follows (only the reservation's proof ends it);
 * returns whether there is such a row.
 */
async function refuseHeld(db: Db, realNow: number, eventId: string, wallet: string, insideLimitOnly: boolean): Promise<boolean> {
  const held = await unresolvedAttempts(db as PrismaClient, eventId, wallet);
  for (const row of [...held.filter((attempt) => attempt.eventId === eventId), ...held.filter((attempt) => attempt.eventId !== eventId)]) {
    if (insideLimitOnly && !mayStillLand(row, realNow)) continue;
    const code = row.kind === 'CONVERSION' ? 'conversion_pending' : 'funding_in_progress';
    if (row.eventId !== eventId) {
      const other = await db.qrEvent.findUnique({ where: { id: row.eventId }, select: { projectId: true } });
      throw new ConversionError(code, { otherProjectId: other?.projectId ?? null });
    }
    if (row.kind === 'CONVERSION' && row.conversionId && row.ownerWallet === wallet) {
      const conversion = await db.studioConversion.findUnique({ where: { id: row.conversionId } });
      if (conversion) throw new ConversionError(code, { attempt: await viewOf(db, conversion) });
    }
    throw new ConversionError(code, {
      attempt: { kind: row.kind, route: row.route, state: row.state, amountAtomic: String(row.amountAtomic), validUntil: row.validUntil.toISOString() },
    });
  }
  return held.length > 0;
}

/** A converted attempt waits for its deposit: a new quote must name it (the organizer chose to convert again). */
async function refuseAwaiting(db: Db, eventId: string, wallet: string, acknowledged: string | null): Promise<void> {
  const converted = await db.studioConversion.findFirst({ where: { eventId, ownerWallet: wallet, state: 'CONVERTED' }, orderBy: latest });
  if (converted && converted.id !== acknowledged) throw new ConversionError('conversion_awaiting_deposit', { attempt: await viewOf(db, converted) });
  if (!converted && acknowledged) throw new ConversionError('idempotency_conflict');
}

/**
 * The two checks above once more, inside the short transaction that stores a quote or reserves a
 * conversion: under the event row lock, and after the look and every other wait of the request. What
 * another window did meanwhile is then either committed and seen, or waits for this lock. Without this
 * a second window could be quoted, or could convert, for an amount the first has just converted.
 * The order matters: a conversion that settles between the two reads is seen by the second.
 * (For the reserve the first check is redundant: the reservation's two unique indexes refuse the same.)
 */
async function refuseSecondConversion(tx: Db, realNow: number, eventId: string, wallet: string, acknowledged: string | null): Promise<void> {
  await refuseHeld(tx, realNow, eventId, wallet, false);
  await refuseAwaiting(tx, eventId, wallet, acknowledged);
}

const expiredQuote = (c: Pick<StudioConversion, 'quotedAt' | 'expiresAt'>, at: Date) => at < c.quotedAt || at >= c.expiresAt;

async function expire(db: Db, c: StudioConversion): Promise<void> {
  await db.studioConversion.updateMany({ where: { id: c.id, state: 'QUOTED' }, data: { state: 'EXPIRED', resolvedAt: now() } });
}

/**
 * Ends a live quote whose own terms no longer hold: compared with the project as it is now, under the
 * event row lock, and never with what the asking request read earlier. That may be older than the quote.
 */
async function endOutdated(db: PrismaClient, c: StudioConversion, projectId: string, issuer: string, destination: string): Promise<void> {
  await db.$transaction(async (tx) => {
    await lockEventForSpend(tx, c.eventId);
    const { project, event } = await current(tx, projectId, c.ownerWallet);
    const converted = await tx.studioConversion.findFirst({ where: { eventId: c.eventId, ownerWallet: c.ownerWallet, state: 'CONVERTED' }, orderBy: latest });
    const holds = c.destAtomic === dueOf(event) && c.revision === revision(project, event, destination) &&
      c.issuer === issuer && c.network === Networks.TESTNET && c.acknowledgeConversionId === (converted?.id ?? null);
    if (!holds) await expire(tx, c);
  });
}

/**
 * The owner's account, read with the ledger its answer reflects. An answer that does not name its
 * ledger, or contradicts the one it names, still says what the account holds, and never allows the look to be skipped (ledger null).
 */
async function ownerAccount(means: Means, wallet: string): Promise<{ account: AccountData; ledger: number | null }> {
  let named: { body: unknown; latestLedger: number } | null;
  try {
    named = await means.horizon.accountWithLedger(wallet);
  } catch (error) {
    if (!(error instanceof HorizonUnavailableError)) throw error;
    const body = await means.horizon.account(wallet);
    if (body === null) throw new ConversionError('account_not_found');
    return { account: readAccount(body, wallet), ledger: null };
  }
  if (named === null) throw new ConversionError('account_not_found');
  return { account: readAccount(named.body, wallet), ledger: agreesWithItsLedger(named) ? named.latestLedger : null };
}

/**
 * The ledger to store with the quote for the skip, or 0 for "never skip": the account answer's
 * ledger, when the look that followed it can show it was not behind that answer (see the header).
 */
async function skipLedger(db: Db, eventId: string, before: { account: AccountData; ledger: number | null }): Promise<number> {
  if (before.ledger === null) return 0;
  const modified = before.account.last_modified_ledger;
  if (modified === undefined) return before.ledger; // this Horizon cannot show it: stored all the same, see the header
  const position = await db.eventDepositCursor.findUnique({ where: { eventId } });
  const readTo = position && /^\d{1,19}$/.test(position.cursor) ? BigInt(position.cursor) >> 32n : 0n;
  return readTo >= BigInt(modified) ? before.ledger : 0;
}

/**
 * A quote: the price of exactly the XLM still due, in USDC, for a limited time. Nothing is released.
 * 201 { attempt, funding }.
 *
 * Reads of the ledger: none when the same key is answered again from the stored reply. Otherwise, all
 * under the look's pace, one health read, one account read, the look (at most 10 history pages), at
 * most one lookup of the hash of the latest conversion that was called over, one fee read and one path
 * request, and one more for the pool of the two when the paths do not name the direct route. An event that has ended, and a project with a transaction in the way inside its limit, are
 * refused before any of them; an incomplete history, an earlier deposit that changes what is due, a wallet that
 * cannot convert are all refused before the path request.
 */
export function quoteConversion(input: QuoteInput, deps: PrepareDeps): Promise<PrepareAnswer> {
  const means = meansOf(deps);
  return run(means, input.event.id, async () => {
    const answer = await quote(input, means);
    // Whatever the request waited for last (its commit), no quote goes out that has run out. What is stored stays: it is over.
    const { quotedAt, expiresAt } = (answer.body.attempt ?? {}) as { quotedAt: string; expiresAt: string };
    if (answer.status === 201 && expiredQuote({ quotedAt: new Date(quotedAt), expiresAt: new Date(expiresAt) }, now())) throw new ConversionError('quote_expired');
    return answer;
  });
}

/** The answer this quote key was given before, exactly as it was given (a stored refusal is thrown), or null. */
async function storedReply(db: Db, key: { ownerWallet: string; requestHash: string }, fingerprint: string): Promise<PrepareAnswer | null> {
  const stored = await db.studioQuoteReply.findUnique({ where: { ownerWallet_requestHash: key } });
  if (!stored) return null;
  const at = now();
  if (stored.fingerprint !== fingerprint) throw new ConversionError('idempotency_conflict');
  if (at < stored.issuedAt || at >= stored.expiresAt) throw new ConversionError('quote_expired');
  if (stored.errorCode) throw new ConversionError(stored.errorCode as ConversionError['code'], stored.answer as Record<string, unknown>);
  return { status: 201, body: stored.answer as Record<string, unknown> };
}

async function quote(input: QuoteInput, means: Means): Promise<PrepareAnswer> {
  const { db } = means;
  const { wallet } = input;
  if (!featureOn()) throw new ConversionError('conversion_disabled');
  const net = studioMarket();
  if (!StrKey.isValidEd25519PublicKey(wallet)) throw new ConversionError('forbidden');
  const parsed = quoteSchema.safeParse(input.body);
  if (!parsed.success) throw new ConversionError('validation_failed');
  if (!IDEMPOTENCY_KEY.test(input.key)) throw new ConversionError('invalid_idempotency_key');
  const { expectedDueAtomic, sourceAsset, acknowledgeConversionId = null } = parsed.data;

  // From the rows the route has just read, in front of everything else: an event its organizer has ended is
  // offered nothing, neither a new quote nor the replay of one it was given before the end.
  const scope = openScope(input.project, input.event, wallet);

  // The same key again: the stored answer, with no read.
  const requestHash = hashKey(input.key);
  const key = { ownerWallet: wallet, requestHash };
  const fingerprint = digest(JSON.stringify([input.event.id, net.base, net.issuer, parsed.data]));
  const issuedAt = now();
  const stored = await storedReply(db, key, fingerprint);
  if (stored) return stored;

  if (sourceAsset.issuer !== net.issuer) throw new ConversionError('wrong_issuer');
  const eventId = scope.eventId;
  await expireQuotes(db, wallet);
  await refuseHeld(db, means.clock(), eventId, wallet, true);

  // The simulator's health and the account first, then the look (R-1), all three under the look's pace: an
  // earlier deposit is credited before any price is asked for.
  const looked = await lookAtLedger(scope, means, async () => {
    await net.assertLive();
    return ownerAccount(means, wallet);
  });
  if (looked.history === 'unreachable') throw new ConversionError('history_unreachable');
  if (looked.history === 'incomplete') throw new ConversionError('history_incomplete');
  const before = looked.before;
  const recorded = looked.recorded;
  const lookLedger = await skipLedger(db, eventId, before);

  // A conversion that was called over is looked up once more before another is priced: the latest one whose
  // transaction was released. It is found by that transaction, not as the latest EXPIRED conversion: a quote
  // that only ran out released nothing, and it must not hide an earlier one that did.
  const released = await db.eventDepositAttempt.findMany({
    where: { eventId, ownerWallet: wallet, kind: 'CONVERSION', state: 'EXPIRED' },
    orderBy: { createdAt: 'asc' },
  });
  const lapsed = released.at(-1);
  if (lapsed) await settleAttempt(db, means.horizon, lapsed, scope.distributionAddress, { proveExpiry: false });

  await refuseHeld(db, means.clock(), eventId, wallet, false);
  const { project, event } = await current(db, input.project.id, wallet);
  openScope(project, event, wallet);
  await refuseAwaiting(db, eventId, wallet, acknowledgeConversionId);
  const funding = await loadFunding(db, eventId);
  const version = revision(project, event, scope.distributionAddress);
  const live = await db.studioConversion.findFirst({ where: { state: 'QUOTED', OR: [{ ownerWallet: wallet }, { eventId }] } });
  const due = BigInt(funding.shortfallAtomic);
  // A live quote of this project is over when ITS OWN terms no longer hold, and only then: a window that still shows
  // an old amount says nothing about the correct quote another window was given, nor does what this request has read.
  const own = live !== null && live.eventId === eventId && live.ownerWallet === wallet ? live : null;
  const outdated = own !== null &&
    (own.revision !== version || own.destAtomic !== due || own.issuer !== net.issuer || own.network !== Networks.TESTNET ||
      own.acknowledgeConversionId !== acknowledgeConversionId);
  /** The page is told what is due now, read with no lock held (the funding summary may wait for Horizon). */
  const changed = async (): Promise<never> => {
    if (own) await endOutdated(db, own, input.project.id, net.issuer, scope.distributionAddress);
    const latestFunding = await loadFunding(db, eventId);
    throw new ConversionError(latestFunding.shortfallAtomic === '0' ? 'nothing_due' : 'funding_changed',
      { funding: await summary(db, project, event, wallet, latestFunding), recorded });
  };
  if (funding.shortfallAtomic === '0' || expectedDueAtomic !== funding.shortfallAtomic) return changed();
  if (live && (live.eventId !== eventId || live.ownerWallet !== wallet)) {
    if (live.ownerWallet !== wallet) throw new ConversionError('not_eligible', { reason: 'unresolved_attempt' });
    const other = await db.qrEvent.findUnique({ where: { id: live.eventId }, select: { projectId: true } });
    // Only a quote: nothing was reserved there, so nothing is being checked. The page can say until when it is open.
    throw new ConversionError('conversion_pending', { otherProjectId: other?.projectId ?? null, quoteExpiresAt: live.expiresAt.toISOString() });
  }
  if (outdated) return changed();

  /** Stores what this key is answered from now on, until the given time. */
  const keep = (tx: Db, until: Date, answer: object, errorCode: string | null = null) =>
    tx.studioQuoteReply.create({ data: { ...key, fingerprint, issuedAt, eventId, expiresAt: until, errorCode, answer: JSON.parse(JSON.stringify(answer)) } });
  /**
   * One short transaction under the event row lock, with no wait for the ledger inside, that stores this
   * key's one answer together with whatever it is about. Of two requests with the same key the first to
   * come stores it, and the other is given that answer.
   */
  const answerOnce = async (work: (tx: Db, fresh: { project: Project; event: QrEvent }) => Promise<PrepareAnswer>): Promise<PrepareAnswer> => {
    try {
      return await db.$transaction(async (tx) => {
        await lockEventForSpend(tx, eventId);
        // The event may have ended while this request read its price: then nothing is answered from a quote, old or new.
        const fresh = await current(tx, input.project.id, wallet);
        openScope(fresh.project, fresh.event, wallet);
        return (await storedReply(tx, key, fingerprint)) ?? work(tx, fresh);
      });
    } catch (error) {
      if (error instanceof Moved) return changed();
      if ((error as { code?: unknown } | null)?.code !== 'P2002') throw error;
      // A request for another project of the wallet, under another lock, made the wallet's live quote a moment ago.
      throw new ConversionError('conversion_pending', { otherProjectId: null });
    }
  };

  /**
   * Under that lock, before a quote is stored or joined: no other conversion came first, and the project is
   * still what the quote was made for (the same amount due, the same revision).
   */
  const stillOffered = async (tx: Db, fresh: { project: Project; event: QrEvent }) => {
    await refuseSecondConversion(tx, means.clock(), eventId, wallet, acknowledgeConversionId);
    if (dueOf(fresh.event) !== due || revision(fresh.project, fresh.event, scope.distributionAddress) !== version) throw new Moved();
  };

  const { toleranceBps, quoteSeconds } = policy();
  if (live) {
    // Another window's live quote for the same terms: this key becomes one more name for it.
    net.checkConversion(before.account, live.sendMaxAtomic, live.networkFeeAtomic + live.depositFeeAtomic);
    return answerOnce(async (tx, fresh) => {
      await stillOffered(tx, fresh);
      // Asked of the row this write has locked, after the wait for it: if the quote is taken or over, the write goes too.
      const joined = await tx.studioConversion.update({ where: { id: live.id }, data: { requestAliases: { push: requestHash } } });
      if (joined.state !== 'QUOTED' || expiredQuote(joined, now())) throw new ConversionError('quote_expired');
      const answer = { attempt: await viewOf(tx, live), funding: await summary(tx, project, event, wallet, funding) };
      await keep(tx, live.expiresAt, answer);
      return { status: 201, body: answer };
    });
  }
  net.checkConversion(before.account, { minimum: capFor(1n, toleranceBps) }, 0n);

  // One fee read gives both fees (the conversion's and the deposit's after it), then the one price request.
  const quotedAt = now();
  const expiresAt = new Date(+quotedAt + quoteSeconds * 1000);
  const feeAtomic = baseFee(await means.horizon.feeStats());
  // A wallet without XLM for both fees cannot convert at any price, so none is asked for. As with every refusal before the
  // price nothing is kept for the key: the same request works once the XLM is there.
  net.checkConversion(before.account, { minimum: capFor(1n, toleranceBps) }, 2n * feeAtomic);
  let estimatedSourceAtomic: bigint;
  let sendMaxAtomic: bigint;
  try {
    estimatedSourceAtomic = await net.quote(due);
    const received = now(); // redundant: the quote's time is asked again after it is stored
    if (received < quotedAt || received >= expiresAt) throw new ConversionError('quote_expired');
    sendMaxAtomic = capFor(estimatedSourceAtomic, toleranceBps);
    net.checkConversion(before.account, sendMaxAtomic, 2n * feeAtomic);
  } catch (error) {
    // Only a refusal made by the price read is kept for the key: a passing outage is not replayed.
    if (!(error instanceof ConversionError)) throw error;
    return answerOnce(async (tx) => {
      await keep(tx, expiresAt, error.extra, error.code);
      return { status: error.status, body: error.body };
    });
  }

  return answerOnce(async (tx, fresh) => {
    await stillOffered(tx, fresh);
    // A second live quote of the project or the wallet is refused by the table's own two unique indexes.
    const attempt = await tx.studioConversion.create({
      data: {
        eventId,
        ownerWallet: wallet,
        requestHash,
        acknowledgeConversionId,
        network: Networks.TESTNET,
        issuer: net.issuer,
        revision: version,
        destAtomic: due,
        estimatedSourceAtomic,
        sendMaxAtomic,
        toleranceBps,
        networkFeeAtomic: feeAtomic,
        depositFeeAtomic: feeAtomic,
        lookSequence: BigInt(before.account.sequence),
        lookLedger,
        quotedAt,
        expiresAt,
      },
    });
    // After the event row lock and this write, for both may have been waited for: the quote itself has not run out.
    if (expiredQuote(attempt, now())) throw new ConversionError('quote_expired');
    const answer = { attempt: await viewOf(tx, attempt), funding: await summary(tx, project, event, wallet, funding) };
    await keep(tx, expiresAt, answer);
    return { status: 201, body: answer };
  });
}

/** The amount due moved, or the project changed, between the checks and the reserve under the event lock. */
class Moved extends Error {}
/** Another request took the quote first. */
class Taken extends Error {}

/**
 * Prepares the conversion of a live quote and reserves it, or hands the stored transaction to the
 * window that prepared it. 200 { attempt, xdr, networkPassphrase, horizonUrl }; only this answer
 * carries a transaction, and it is stored (a row of EventDepositAttempt, kind CONVERSION) before it is
 * returned. Any key but the preparing one gets no transaction.
 *
 * Reads of the ledger, none before every refusal the database can make. First prepare, under one
 * allowance of its own per project and wallet: one health read, one account read, and the look only
 * when the account's sequence number is not the quote's, its answer's ledger is behind, the quote says
 * "never skip", or a transaction past its limit is in the way. The preparing key again: one health read, one
 * lookup of its own hash and one account read, never held back by a pace; past the transaction's time
 * limit or the quote's end, none.
 */
export function prepareConversion(input: PrepareConversionInput, deps: PrepareDeps): Promise<PrepareAnswer> {
  const means = meansOf(deps);
  return run(means, input.event.id, () => prepare(input, means));
}

/** Its transaction is on the ledger and there is nothing left to sign: what confirm says of it. */
async function refuseSettled(db: Db, input: PrepareConversionInput, c: StudioConversion): Promise<never> {
  throw new ConversionError('conversion_settled', await asItStands(db, input, c));
}

async function prepare(input: PrepareConversionInput, means: Means): Promise<PrepareAnswer> {
  const { db } = means;
  const { wallet } = input;
  if (!featureOn()) throw new ConversionError('conversion_disabled');
  const net = studioMarket();
  if (!emptySchema.safeParse(input.body).success) throw new ConversionError('validation_failed');
  if (!IDEMPOTENCY_KEY.test(input.key)) throw new ConversionError('invalid_idempotency_key');
  const c = await db.studioConversion.findFirst({ where: { id: input.attemptId, eventId: input.event.id, ownerWallet: wallet } });
  if (!c) throw new ConversionError('forbidden');
  if (c.issuer !== net.issuer || c.network !== Networks.TESTNET) throw new ConversionError('conversion_disabled');
  if (c.state === 'QUOTED' && expiredQuote(c, now())) {
    await expire(db, c);
    throw new ConversionError('quote_expired');
  }
  if (c.state === 'EXPIRED') throw new ConversionError('quote_expired');
  if (c.state === 'PREPARED') return prepareAgain(input, c, net, means);
  // Another window of the owner's may still show the quote it shares with the one that converted: it is told what
  // became of it. Before the check for an ended event, for this offers nothing and says what already happened.
  if (c.state !== 'QUOTED') return refuseSettled(db, input, c);
  const quoted = c;
  const eventId = input.event.id;
  const scope = openScope(input.project, input.event, wallet);

  const pastLimit = await refuseHeld(db, means.clock(), eventId, wallet, true);
  await refuseAwaiting(db, eventId, wallet, quoted.acknowledgeConversionId);
  const slot = eventId + ':' + wallet;
  const askedAt = means.clock();
  const last = lastPrepareAt.get(slot, askedAt);
  if (last !== undefined && askedAt >= last && askedAt - last < means.lookIntervalMs) {
    throw new LookThrottled(Math.max(1, Math.ceil((means.lookIntervalMs - (askedAt - last)) / 1000)));
  }
  lastPrepareAt.set(slot, askedAt, askedAt);
  await net.assertLive();
  return readAndReserve(input, quoted, scope, net, means, { pastLimit, recorded: 0, pages: { left: HISTORY_PAGE_BUDGET }, usedUpTo: null });
}

/**
 * The rest of a first prepare: the account, the look when it is needed, the checks, and the reserve. It
 * runs a second time, once and inside the same allowance, when the sequence number was used meanwhile,
 * by another project of the wallet or by a payment by hand that this request's look saw (usedUpTo: up to
 * which number, null in the first round), as the deposit's prepare does (lookAndReserve in
 * deposit-attempt.ts, with its stated limit for what only another request saw).
 */
async function readAndReserve(
  input: PrepareConversionInput,
  quoted: StudioConversion,
  scope: ProjectScope,
  net: ConversionHorizon,
  means: Means,
  round: { pastLimit: boolean; recorded: number; pages: PagesLeft; usedUpTo: bigint | null }
): Promise<PrepareAnswer> {
  const { db } = means;
  const { wallet } = input;
  const eventId = scope.eventId;
  const slot = eventId + ':' + wallet;
  const previous = await previousOf(db, quoted);

  // One account answer. An equal sequence number, in an answer not behind the quote's, means nothing of
  // the owner's was applied since the quote's look: the look is skipped. Otherwise it looks again.
  const later = await ownerAccount(means, wallet);
  // Behind what the wallet has used, once more: a server that lags. No usable answer.
  if (round.usedUpTo !== null && BigInt(later.account.sequence) < round.usedUpTo) throw new HorizonUnavailableError();
  const skip =
    !round.pastLimit && quoted.lookLedger > 0 && later.ledger !== null && later.ledger >= quoted.lookLedger &&
    BigInt(later.account.sequence) === quoted.lookSequence;
  let recorded = round.recorded;
  let usedUpTo: bigint | null = null;
  if (!skip) {
    const looked = await lookAtLedger(scope, means, async () => later, round.pages);
    if (looked.history === 'unreachable') throw new ConversionError('history_unreachable');
    if (looked.history === 'incomplete') {
      lastPrepareAt.delete(slot); // as under the look's pace: the next request goes on reading at once
      throw new ConversionError('history_incomplete');
    }
    recorded += looked.recorded;
    usedUpTo = looked.usedUpTo;
    await refuseHeld(db, means.clock(), eventId, wallet, false); // redundant: the reserve asks it again under the lock
  }

  const { project, event } = await current(db, input.project.id, wallet);
  openScope(project, event, wallet);
  const funding = await loadFunding(db, eventId);
  const changed = async (code: 'nothing_due' | 'funding_changed'): Promise<never> => {
    await expire(db, quoted);
    throw new ConversionError(code, { funding: await summary(db, project, event, wallet), recorded });
  };
  if (funding.shortfallAtomic === '0') return changed('nothing_due');
  if (funding.shortfallAtomic !== String(quoted.destAtomic) || revision(project, event, scope.distributionAddress) !== quoted.revision) {
    return changed('funding_changed');
  }
  /** Nothing was reserved: from the account again, once, while this request may still read a history page. */
  const startAgain = (upTo: bigint): Promise<PrepareAnswer> | null =>
    round.usedUpTo === null && round.pages.left > 0 ? readAndReserve(input, quoted, scope, net, means, { ...round, recorded, usedUpTo: upTo }) : null;
  /** Another transaction came first: this project's, this wallet's elsewhere, or one of this very quote. */
  const cameFirst = async (): Promise<never> => {
    await refuseHeld(db, means.clock(), eventId, wallet, false);
    const c = await db.studioConversion.findUnique({ where: { id: quoted.id } });
    if (c && !['QUOTED', 'PREPARED', 'EXPIRED'].includes(c.state)) return refuseSettled(db, input, c); // converted by another window, and over already
    throw c && c.state !== 'EXPIRED' ? new ConversionError('conversion_pending', { attempt: await viewOf(db, c) }) : new ConversionError('quote_expired');
  };
  // The look saw a transaction of the owner's that was applied after that account answer: its next number is used.
  if (usedUpTo !== null && BigInt(later.account.sequence) < usedUpTo) return startAgain(usedUpTo) ?? cameFirst();
  const sequence = net.checkConversion(later.account, quoted.sendMaxAtomic, quoted.networkFeeAtomic + quoted.depositFeeAtomic) + 1n;
  const realNow = means.clock();
  const at = now();
  if (expiredQuote(quoted, at)) {
    await expire(db, quoted);
    throw new ConversionError('quote_expired');
  }
  // The quote's own fee read is bounded (baseFee); this is the last look before the transaction is built with it.
  if (quoted.networkFeeAtomic > BigInt(MAX_FEE_STROOPS)) throw new NetworkFeeHigh();
  const validUntil = conversionExpiry(quoted.expiresAt, at, realNow);
  const tx = buildConversion({ ...quoted, sequence, validUntil }, scope.distributionAddress);

  // Reserve, then release: one short transaction under the event row lock, as a deposit's.
  let row: EventDepositAttempt;
  try {
    row = await db.$transaction(async (reserving) => {
      const locked = await lockEventForSpend(reserving, eventId);
      const fresh = await current(reserving, project.id, wallet);
      // fundingEnded is redundant here: the revision holds the project's status.
      if (dueOf(locked) !== quoted.destAtomic || fundingEnded(fresh.project) ||
          revision(fresh.project, fresh.event, scope.distributionAddress) !== quoted.revision) {
        throw new Moved();
      }
      await refuseSecondConversion(reserving, means.clock(), eventId, wallet, quoted.acknowledgeConversionId);
      // The lock may have been waited for: the quote, and the time limit built from it, must still lie ahead.
      if (expiredQuote(quoted, now()) || validUntil.getTime() <= means.clock()) throw new ConversionError('quote_expired');
      const taken = await reserving.studioConversion.updateMany({ where: { id: quoted.id, state: 'QUOTED' }, data: { state: 'PREPARED' } });
      if (taken.count !== 1) throw new Taken();
      const reserved = await reserving.eventDepositAttempt.create({
        data: {
          eventId,
          ownerWallet: wallet,
          network: quoted.network,
          kind: 'CONVERSION',
          route: 'USDC',
          conversionId: quoted.id,
          keyHash: hashKey(input.key),
          txHash: tx.hash().toString('hex'),
          unsignedXdr: tx.toXDR(),
          sequence,
          amountAtomic: quoted.destAtomic,
          feeAtomic: BigInt(tx.fee),
          validUntil,
        },
      });
      await refuseUsedSequence(reserving, reserved);
      return reserved;
    });
  } catch (error) {
    if (error instanceof Moved) return changed('funding_changed');
    if (error instanceof SequenceUsed) return startAgain(error.upTo) ?? cameFirst();
    if (!(error instanceof Taken) && (error as { code?: unknown } | null)?.code !== 'P2002') throw error;
    return cameFirst();
  }
  // And so may the commit: the transaction's own limit may have passed by the real clock, or the quote's end by the
  // business clock. The reservation then stands, and is ended by the ledger's evidence like any other; its bytes are
  // not handed out.
  if (row.validUntil.getTime() <= means.clock() || expiredQuote(quoted, now())) throw new ConversionError('quote_expired');
  lastPrepareAt.delete(slot); // reserved: see lastPrepareAt
  const preparedConversion = { ...quoted, state: 'PREPARED' as const };
  return { status: 200, body: { attempt: view(preparedConversion, [row], previous), xdr: row.unsignedXdr, networkPassphrase: quoted.network, horizonUrl: net.base } };
}

/** A prepared conversion asked for again: its stored transaction to the window that prepared it, after every fresh check; nothing to anyone else. */
async function prepareAgain(input: PrepareConversionInput, c: StudioConversion, net: ConversionHorizon, means: Means): Promise<PrepareAnswer> {
  const { db } = means;
  const { wallet } = input;
  const row = (await rowsOf(db, c)).find((attempt) => attempt.kind === 'CONVERSION');
  if (!row) throw new HorizonUnavailableError();
  const previous = await previousOf(db, c); // here, before the last waits: nothing is awaited once the project is read again
  // Any other window: no transaction, and no read of the ledger.
  if (row.keyHash !== hashKey(input.key)) throw new ConversionError('conversion_pending', { attempt: view(c, [row], previous) });
  // Nor for an event that has ended, also to the window that prepared it.
  openScope(input.project, input.event, wallet);
  // Past the limit nothing is released any more, so nothing is read for it: what became of it is confirm's to find.
  if (row.validUntil.getTime() <= means.clock() || expiredQuote(c, now())) throw new ConversionError('quote_expired');
  await net.assertLive();

  // Its own hash, once. On the ledger: settled here, and there is nothing left to sign.
  const state = await settleAttempt(db, means.horizon, row, distributionAddress() ?? '', { proveExpiry: false });
  if (state !== 'PREPARED') {
    const settled = (await db.studioConversion.findUnique({ where: { id: c.id } })) ?? c;
    if (settled.state === 'EXPIRED') throw new ConversionError('quote_expired');
    return refuseSettled(db, input, settled);
  }

  // Not on the ledger: the stored bytes, while everything they stand on still holds. The account is the last
  // wait of this request: the project's rows are read after it, once, and nothing is awaited between that
  // reading and the answer that carries the bytes (the organizer may have ended the event meanwhile).
  const { account } = await ownerAccount(means, wallet);
  const { project, event } = await current(db, input.project.id, wallet);
  const scope = openScope(project, event, wallet);
  const due = dueOf(event);
  if (due === 0n) throw new ConversionError('nothing_due', { funding: await summary(db, project, event, wallet), recorded: 0 });
  if (due !== c.destAtomic || revision(project, event, scope.distributionAddress) !== c.revision) {
    throw new ConversionError('funding_changed', { funding: await summary(db, project, event, wallet), recorded: 0 });
  }
  const sequence = net.checkConversion(account, c.sendMaxAtomic, c.networkFeeAtomic + c.depositFeeAtomic) + 1n;
  if (row.validUntil.getTime() <= means.clock() || expiredQuote(c, now())) throw new ConversionError('quote_expired');
  let hash: string;
  try {
    hash = TransactionBuilder.fromXDR(row.unsignedXdr, row.network).hash().toString('hex');
  } catch {
    throw new HorizonUnavailableError();
  }
  // The account has moved past its sequence number, or the stored bytes are not the reserved transaction: nothing is released.
  if (sequence !== row.sequence || hash !== row.txHash) throw new ConversionError('conversion_pending', { attempt: view(c, [row], previous) });
  return { status: 200, body: { attempt: view(c, [row], previous), xdr: row.unsignedXdr, networkPassphrase: row.network, horizonUrl: net.base } };
}

/**
 * What became of a conversion: settles a prepared one from ledger evidence and answers the attempt as
 * it stands. 200 { attempt, funding }. It works with the flag off: a conversion that was released is
 * always followed to its end.
 *
 * Reads of the ledger, for a prepared conversion: one lookup of its hash; past its time limit plus 5
 * seconds by the server's clock also the reservation's proof (the account with its ledger and that
 * ledger, or the slot's history); one read of the transaction's operations when it succeeded. The
 * lookup by the preparing key, until that same moment: every time. Everything for any other caller,
 * and for everybody after it: at most once per 15 seconds per project and wallet, otherwise none. For
 * any other state: none.
 */
export function confirmConversion(input: ConfirmConversionInput, deps: PrepareDeps): Promise<PrepareAnswer> {
  const means = meansOf(deps);
  return run(means, input.event.id, () => confirm(input, means));
}

async function confirm(input: ConfirmConversionInput, means: Means): Promise<PrepareAnswer> {
  const { db } = means;
  const { wallet } = input;
  if (!emptySchema.safeParse(input.body).success) throw new ConversionError('validation_failed');
  if (input.key !== undefined && !IDEMPOTENCY_KEY.test(input.key)) throw new ConversionError('invalid_idempotency_key');
  const eventId = input.event.id;
  const c = await db.studioConversion.findFirst({ where: { id: input.attemptId, eventId, ownerWallet: wallet } });
  if (!c) throw new ConversionError('forbidden');
  if (c.state === 'QUOTED' && expiredQuote(c, now())) await expire(db, c);
  if (c.state === 'PREPARED') {
    // A stored conversion belongs to the ledger it was made on. Where this server is set to another one, nothing is read
    // or settled for it here: that ledger's silence would call it over. The switch does not matter: a conversion already
    // released is settled on its own ledger after the feature is switched off, too.
    if (!onItsOwnLedger(c)) throw new ConversionError('conversion_disabled');
    const row = (await rowsOf(db, c)).find((attempt) => attempt.kind === 'CONVERSION');
    if (!row) throw new HorizonUnavailableError();
    const realNow = means.clock();
    // The preparing window is waiting for its own transaction: it asks at no pace, while that one may still land.
    const mayLand = mayStillLand(row, realNow);
    const waiting = mayLand && input.key !== undefined && row.keyHash === hashKey(input.key);
    const slot = eventId + ':' + wallet;
    const last = lastConfirmAt.get(slot, realNow);
    const paced = last !== undefined && realNow >= last && realNow - last < means.heldLookupIntervalMs;
    if (waiting || !paced) {
      if (!waiting) lastConfirmAt.set(slot, realNow, realNow);
      await settleAttempt(db, means.horizon, row, distributionAddress() ?? '', { proveExpiry: !mayLand });
    }
  }
  return { status: 200, body: await asItStands(db, input, c) };
}

/** The conversion as it stands and the funding as it is now. A converted one that nothing can be paid from any more is closed first. */
async function asItStands(db: Db, input: ConversionScope, conversion: StudioConversion) {
  const { wallet } = input;
  const { project, event } = await current(db, input.project.id, wallet);
  const funding = await loadFunding(db, event.id);
  const reload = async () => (await db.studioConversion.findFirst({ where: { id: conversion.id, eventId: event.id, ownerWallet: wallet } })) ?? conversion;
  let c = await reload();
  if (c.state === 'CONVERTED' && (fundingEnded(project) || funding.shortfallAtomic === '0')) {
    await closeConverted(db, event.id, wallet);
    c = await reload();
  }
  return { attempt: await viewOf(db, c), funding: await summary(db, project, event, wallet, funding) };
}
