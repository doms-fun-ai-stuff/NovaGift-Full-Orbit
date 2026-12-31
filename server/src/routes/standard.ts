/**
 * STANDARD Studio projects: a host sends gifts to a list of recipients by email.
 *
 * The project gets the same ledger row a QR event uses (eventType DIRECT,
 * poolSize 1, amountAtomic = the recipients' total), so funding, deposits, the
 * spend gate, the float, refunds and payouts all apply unchanged. Each sent gift
 * is a ClaimPass with no ticket that holds exactly its recipient's amount, and
 * the recipient redeems it through the ordinary pass routes.
 *
 * Danger: on a DIRECT ledger amountAtomic is the WHOLE project total. Only a
 * pass's own reservedAmount is ever paid, and the QR-only routes refuse DIRECT.
 *
 * A recipient bound to a wallet (lib/bound-gift.ts) gets a bound gift instead:
 * a pass that stores the wallet, the network and a locator, with no link token.
 * BOUND_GIFTS decides here, and in the recipients route, whether one may be made.
 */
import crypto from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { Prisma, Recipient } from '@prisma/client';
import { prisma } from '../db/client.js';
import { env } from '../config/env.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { now } from '../lib/clock.js';
import { fromAtomic } from '../lib/ids.js';
import {
  HorizonUnavailableError,
  MIN_GIFT_ATOMIC,
  generateDepositMemo,
  holdCapacity,
  loadFunding,
  lockEventForSpend,
  newWalletMinAtomic,
  parseStroops,
  type Db,
} from '../lib/funding.js';
import { renderBoundGiftEmail, renderGiftEmail } from '../lib/studio-emails.js';
import {
  BINDING_MESSAGES,
  bindingRefusal,
  boundGiftLink,
  boundGiftsEnabled,
  boundNetworkOf,
  boundUsernameOf,
  withBoundNetwork,
  boundTokenMarker,
  destinationProblemFor,
  newLocator,
} from '../lib/bound-gift.js';
import { invalidGiftNames } from '../lib/gift-name.js';
import { Name } from '../lib/verified-names.js';
import { lockedSkin, skinLockedBody } from '../lib/aura.js';
import { isDeepStrictEqual } from 'node:util';
import { readPresentation, storedPresentationSchema } from '../shared/presentation.js';
import { GiftDesignSchema, giftTimeZone, giftWords, storedPresentation, withGiftDesign } from '../lib/gift-design.js';
import { INTERNAL_ERROR, validationFailed } from '../lib/api-errors.js';

const router = Router();

const DEFAULT_EXPIRY_MINUTES = 10_080; // one week
/** The most gifts one project sends. Refused in prepare, so that nobody pays for a list that cannot be sent. */
export const MAX_RECIPIENTS = 500;
/** Time for a send of MAX_RECIPIENTS on a slow computer: Prisma's default is 5 seconds. */
const SEND_TIMEOUT_MS = 30_000;

const SendSchema = z.object({
  expectedDesign: GiftDesignSchema.pick({ note: true, senderName: true }).required()
    .extend({ presentation: storedPresentationSchema }).optional(),
  expiresInMinutes: z.number().int().min(1).max(43_200).optional(),
  // What the sender is looking at: one entry per recipient of the project, sent or not.
  // A recipient bound to a wallet is listed with that wallet and its network; an ordinary one with neither.
  expected: z.array(z.object({
    email: z.string(), amountAtomic: z.string().regex(/^\d+$/), wallet: z.string().optional(), network: z.string().optional(),
    username: Name.optional(),
    // Explicit second confirmation, never inferred from an omitted username.
    walletOnly: z.literal(true).optional(),
  }).refine(e => (!e.username && !e.walletOnly) || (!!e.wallet && !!e.network && !(e.username && e.walletOnly)))),
});

/** A refused request, answered with its status and error code (plus optional fields such as ids). */
class StandardRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

/** The project, when the signed-in wallet may manage it (its owner, or an administrator). */
async function managedProject(req: Request) {
  const project = await prisma.project.findUnique({ where: { id: req.params.id }, include: { qrEvent: true } });
  if (!project) throw new StandardRefused(404, 'project_not_found', 'Project not found');
  const allowed = req.auth?.role === 'admin' || (project.ownerWallet !== null && project.ownerWallet === req.auth?.wallet);
  if (!allowed) throw new StandardRefused(403, 'forbidden', 'You do not have access to this project');
  if (project.kind !== 'STANDARD') throw new StandardRefused(400, 'not_standard', 'This is not a standard project');
  return project;
}

const projectChanged = () => new StandardRefused(
  409, 'project_changed', 'This project changed. Refresh it and check the gifts before trying again.'
);

// Lock a row that exists even on first preparation. NO KEY UPDATE still allows child FK checks.
async function lockStandardLedger(tx: Prisma.TransactionClient, project: Awaited<ReturnType<typeof managedProject>>) {
  const [current] = await tx.$queryRaw<Array<{ kind: string; status: string; ownerWallet: string | null }>>`
    SELECT "kind", "status", "ownerWallet" FROM "Project" WHERE id = ${project.id} FOR NO KEY UPDATE`;
  if (current?.kind !== 'STANDARD' || current.ownerWallet !== project.ownerWallet ||
      current.status === 'ENDED') throw projectChanged();
  if (!project.qrEvent) {
    if (await tx.qrEvent.findUnique({ where: { projectId: project.id }, select: { id: true } })) throw projectChanged();
    return null;
  }
  const ledger = await lockEventForSpend(tx, project.qrEvent.id).catch(error => {
    if (error instanceof Error && error.message === 'event_not_found') throw projectChanged();
    throw error;
  });
  if (ledger.id !== project.qrEvent.id || ledger.projectId !== project.id ||
      ledger.eventType !== 'DIRECT' || ledger.poolSize !== 1) throw projectChanged();
  return ledger;
}

const normalizedEmail = (recipient: Recipient) => recipient.email?.trim().toLowerCase() ?? '';

/** A recipient's gift in stroops, or null when the stored amount has more than 7 decimals. */
function giftStroops(recipient: Recipient): bigint | null {
  try {
    return parseStroops(recipient.amount.toFixed());
  } catch {
    return null;
  }
}

/**
 * Checks every recipient can be sent a gift and returns the total in stroops:
 * an email (unique within the project, compared trimmed and lower-cased) and an
 * exact amount of at least 1 XLM. A recipient bound to a wallet needs no email.
 */
function checkRecipients(recipients: Recipient[]): bigint {
  if (recipients.length === 0) throw new StandardRefused(400, 'no_recipients', 'Add at least one recipient first');
  const missing = recipients.filter((r) => !normalizedEmail(r) && !boundNetworkOf(r)).map((r) => r.id);
  if (missing.length) {
    throw new StandardRefused(400, 'recipient_email_required', 'Every recipient needs an email address', { ids: missing });
  }
  const byEmail = new Map<string, string[]>();
  for (const r of recipients.filter(normalizedEmail)) byEmail.set(normalizedEmail(r), [...(byEmail.get(normalizedEmail(r)) ?? []), r.id]);
  const duplicates = [...byEmail.values()].filter((ids) => ids.length > 1).flat();
  if (duplicates.length) {
    throw new StandardRefused(409, 'duplicate_email', 'Two recipients share an email address', { ids: duplicates });
  }
  const amounts = recipients.map((r) => ({ id: r.id, stroops: giftStroops(r) }));
  const inexact = amounts.filter((a) => a.stroops === null).map((a) => a.id);
  if (inexact.length) {
    throw new StandardRefused(400, 'invalid_amount', 'Amounts can have at most 7 decimal places', { ids: inexact });
  }
  const small = amounts.filter((a) => (a.stroops as bigint) < MIN_GIFT_ATOMIC).map((a) => a.id);
  if (small.length) {
    throw new StandardRefused(400, 'amount_below_minimum', 'Each gift must be at least 1 XLM', { ids: small });
  }
  return amounts.reduce((sum, a) => sum + (a.stroops as bigint), 0n);
}

/**
 * Refuses unsent recipients that may not become bound gifts: while the setting forbids new bound gifts (an existing
 * bound gift is never affected, and a bound draft is never sent as an ordinary one), with an unsound binding, or
 * with a wallet two bound recipients share. A project with no bound recipient passes untouched.
 */
function checkBound(recipients: Recipient[], ownerWallet: string | null): void {
  const bound = recipients.filter((r) => boundNetworkOf(r));
  const drafts = bound.filter((r) => r.claimPassId === null);
  if (drafts.length === 0) return;
  if (!boundGiftsEnabled()) {
    throw new StandardRefused(403, 'bound_gifts_disabled', BINDING_MESSAGES.bound_gifts_disabled, { ids: drafts.map((r) => r.id) });
  }
  for (const r of drafts) {
    const refusal = bindingRefusal({ wallet: r.wallet, network: boundNetworkOf(r) as string, ownerWallet });
    if (refusal) throw new StandardRefused(400, refusal, BINDING_MESSAGES[refusal], { ids: [r.id] });
  }
  const shared = bound.filter((r) => bound.some((other) => other.id !== r.id && other.wallet === r.wallet)).map((r) => r.id);
  if (shared.length) throw new StandardRefused(409, 'duplicate_wallet', BINDING_MESSAGES.duplicate_wallet, { ids: shared });
}

/**
 * Keys of a multiset of (trimmed, lower-cased email, exact stroops), with the wallet and network of an entry that
 * is bound; an inexact amount matches nothing.
 */
type Expected = z.infer<typeof SendSchema>['expected'];

function recipientKey(email: string, amount: bigint | null, wallet?: string, network?: string, username?: string) {
  return JSON.stringify([email.trim().toLowerCase(), amount?.toString(), wallet, network, username]);
}

/** Compare the entire displayed tuple. Only an explicit wallet-only review of
 * this same address allows a draft to lose its name in the send transaction. */
function sameRecipients(recipients: Recipient[], expected: Expected, walletOnly: Set<string>): boolean {
  const current = recipients.map(r => {
    const network = boundNetworkOf(r);
    if (!network) return recipientKey(normalizedEmail(r), giftStroops(r));
    const wallet = r.wallet ?? '';
    const clear = r.claimPassId === null && walletOnly.has(wallet);
    return recipientKey(normalizedEmail(r), giftStroops(r), wallet, network, clear ? undefined : boundUsernameOf(r));
  }).sort();
  const shown = expected.map(e => recipientKey(e.email, BigInt(e.amountAtomic), e.wallet, e.network, e.username)).sort();
  return current.length === shown.length && current.every((key, i) => key === shown[i]);
}

async function checkGiftNames(tx: Prisma.TransactionClient, drafts: Recipient[], walletOnly: Set<string>, res: Response) {
  const named = drafts.flatMap(row => {
    const username = boundUsernameOf(row);
    const network = boundNetworkOf(row);
    return username && network && row.wallet ? [{ row, username, network, wallet: row.wallet }] : [];
  });
  if (!named.length) return;
  const keep = named.filter(n => !walletOnly.has(n.wallet));
  const invalid = await invalidGiftNames(tx, keep).catch(() => {
    res.set('Retry-After', '5');
    throw new StandardRefused(503, 'not_checked', 'Usernames not checked. Nothing was sent. Try again shortly.', {
      ids: keep.map(n => n.row.id), retryAfterSeconds: 5,
    });
  });
  if (invalid.length) {
    throw new StandardRefused(409, 'username_changed', 'A username could not be confirmed. Nothing was sent. Check the wallet again.', {
      ids: invalid.map(n => n.row.id),
    });
  }
  for (const { row, wallet, network } of named) {
    if (!walletOnly.has(wallet)) continue;
    await tx.recipient.update({
      where: { id: row.id },
      data: { metadata: withBoundNetwork(row.metadata, network) as Prisma.InputJsonObject },
    });
  }
}

/**
 * The project's unsent bound recipients whose wallet the ledger says can be paid now, as recipient id to wallet.
 * Asked before the send transaction, so no network call is made under the ledger lock; under the lock each bound
 * draft must be one that was asked about here. Refuses the first wallet that could not be paid (rule G9), and lets
 * HorizonUnavailableError through when the ledger cannot say: then nothing is sent.
 */
async function payableBoundDrafts(project: { id: string; ownerWallet: string | null }): Promise<Map<string, string>> {
  const drafts = (await prisma.recipient.findMany({ where: { projectId: project.id, claimPassId: null } }))
    .filter((r) => boundNetworkOf(r));
  checkBound(drafts, project.ownerWallet);
  const payable = new Map<string, string>();
  for (const r of drafts) {
    const stroops = giftStroops(r);
    if (stroops === null) continue; // refused as invalid_amount under the lock
    const problem = await destinationProblemFor(r.wallet as string, stroops);
    if (problem === 'wallet_not_activated') {
      const minimum = fromAtomic(newWalletMinAtomic());
      throw new StandardRefused(
        400, problem,
        `This wallet does not exist on Stellar yet, and a new wallet needs at least ${minimum} XLM to open. ` +
          `Send at least ${minimum} XLM, or ask the recipient to use a wallet that has already received XLM.`,
        { ids: [r.id], newWalletMinAtomic: newWalletMinAtomic().toString() }
      );
    }
    if (problem) {
      throw new StandardRefused(
        400, problem,
        'This wallet only accepts payments with a memo (usually an exchange account). Ask the recipient for a personal Stellar wallet.',
        { ids: [r.id] }
      );
    }
    payable.set(r.id, r.wallet as string);
  }
  return payable;
}

const recipientsOf = (tx: Db, projectId: string) =>
  tx.recipient.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } });

/** Answers a refusal or an unexpected error. */
function fail(res: Response, error: unknown, label: string): void {
  if (error instanceof StandardRefused) {
    res.status(error.status).json({ error: error.code, message: error.message, ...error.extra });
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json(validationFailed(error));
    return;
  }
  console.error(`${label} error:`, error instanceof Error ? error.message : String(error));
  res.status(500).json(INTERNAL_ERROR);
}

/**
 * Create or refresh the project's ledger from its recipients, so the host can fund it.
 * POST /api/qr/projects/:id/standard/prepare { presentation?, note?, senderName? }
 *   -> { funding, totalAtomic, recipients, presentation, note, senderName, newWalletMinAtomic }
 *
 * Can be repeated until a gift is sent, even after money arrives: until then the
 * ledger follows the recipients' total and any shortfall is due. After that the
 * recipients are locked, and a repeat with an unchanged total changes nothing.
 * The look, note and display name can change until a gift is sent; the look
 * must be unlocked by the owner's Aura Points, as on POST /api/qr/events.
 */
router.post('/projects/:id/standard/prepare', requireAuth, async (req: Request, res: Response) => {
  try {
    const design = GiftDesignSchema.parse(req.body ?? {});
    const project = await managedProject(req);
    const lock = await lockedSkin(project.ownerWallet, design.presentation);
    if (lock) {
      res.status(403).json(skinLockedBody(lock));
      return;
    }
    const { ledgerId, total, count, metadata } = await prisma.$transaction(async (tx) => {
      const current = await lockStandardLedger(tx, project);
      const recipients = await recipientsOf(tx, project.id);
      const total = checkRecipients(recipients);
      checkBound(recipients, project.ownerWallet);
      const sent = recipients.some((r) => r.claimPassId !== null);
      const stored = current ? (await tx.qrEvent.findUnique({ where: { id: current.id }, select: { metadata: true } }))?.metadata : null;
      const changed = withGiftDesign(stored, design);
      if (changed && sent) {
        throw new StandardRefused(409, 'gift_sent', 'The gift has been sent, so its look and note can no longer change');
      }
      const metadata = changed ?? stored ?? null;
      // Funds alone do not lock the ledger: until the first gift is sent it follows the
      // recipients' total (the spend gate never pays more than was funded, and any
      // shortfall is simply due). Once a gift is sent or anything spent, it is fixed.
      const locked = sent || BigInt(current?.spentAtomic ?? 0n) > 0n;
      if (current && locked) {
        if (BigInt(current.amountAtomic) === total) {
          if (changed) await tx.qrEvent.update({ where: { id: current.id }, data: { metadata: changed } });
          return { ledgerId: current.id, total, count: recipients.length, metadata };
        }
        throw new StandardRefused(409, 'recipients_locked', 'Recipients cannot change once a gift has been sent');
      }
      if (recipients.length > MAX_RECIPIENTS) {
        throw new StandardRefused(
          400, 'too_many_recipients',
          `One project can send up to ${MAX_RECIPIENTS} gifts, and this list has ${recipients.length}. ` +
            `Nothing was changed. Keep up to ${MAX_RECIPIENTS} here and start another project for the others.`
        );
      }
      const at = now();
      const ledger = {
        eventType: 'DIRECT' as const,
        poolSize: 1,
        amountAtomic: total,
        startAt: at,
        endAt: at,
        graceMinutes: 0,
        redemptionMode: 'DURING_EVENT_AND_AFTER' as const,
      };
      const data = { ...ledger, ...(changed ? { metadata: changed } : {}) };
      const event = current
        ? await tx.qrEvent.update({ where: { id: current.id }, data })
        : await tx.qrEvent.create({ data: { projectId: project.id, depositMemo: generateDepositMemo(), ...data } })
            .catch(error => {
              if (error?.code === 'P2002') throw projectChanged();
              throw error;
            });
      await tx.project.update({ where: { id: project.id }, data: { budget: fromAtomic(total) } });
      return { ledgerId: event.id, total, count: recipients.length, metadata };
    });
    res.json({
      funding: await loadFunding(prisma, ledgerId),
      totalAtomic: total.toString(),
      recipients: count,
      presentation: storedPresentation(metadata),
      ...giftWords(metadata),
      timeZone: giftTimeZone(metadata),
      newWalletMinAtomic: newWalletMinAtomic().toString(),
    });
  } catch (error) {
    fail(res, error, 'Standard prepare');
  }
});

/**
 * Send every unsent recipient their gift: one pass and one email each, all in
 * one transaction under the ledger lock. Sending again sends nothing new.
 * POST /api/qr/projects/:id/standard/send { expiresInMinutes?, expected } -> { sent, expiresAt, funding }
 * expected lists the recipients the sender sees (email and amountAtomic, sent or not); any other list
 * is refused with 409 recipients_changed and the current recipients, and nothing is held or sent.
 */
router.post('/projects/:id/standard/send', requireAuth, async (req: Request, res: Response) => {
  let ledgerId: string | null = null;
  try {
    const body = SendSchema.parse(req.body ?? {});
    const project = await managedProject(req);
    if (project.qrEvent?.eventType !== 'DIRECT') {
      throw new StandardRefused(400, 'not_prepared', 'Prepare the project for funding first');
    }
    const ledgerRow = project.qrEvent;
    ledgerId = ledgerRow.id;
    const minutes = body.expiresInMinutes ?? DEFAULT_EXPIRY_MINUTES;
    // Only a request that lists a wallet can have bound gifts to send: their wallets are checked on the ledger here.
    const payable = body.expected.some(e => e.wallet !== undefined)
      ? await payableBoundDrafts(project).catch(error => {
          if (!(error instanceof HorizonUnavailableError) || !body.expected.some(e => e.username || e.walletOnly)) throw error;
          res.set('Retry-After', '5');
          throw new StandardRefused(503, 'horizon_unavailable', 'Could not check the wallet on the Stellar network; nothing was sent', {
            retryAfterSeconds: 5,
          });
        })
      : new Map<string, string>();

    const result = await prisma.$transaction(async (tx) => {
      const ledger = await lockStandardLedger(tx, project);
      if (!ledger) throw projectChanged();
      const recipients = await recipientsOf(tx, project.id);
      // An edit made elsewhere (another tab, Studio) since the sender's page loaded is refused here, under the
      // ledger lock and before every other check, so a stale page never leads to a hold, a payment or a gift.
      const walletOnly = new Set(body.expected.flatMap(e => e.walletOnly && e.wallet ? [e.wallet] : []));
      if (!sameRecipients(recipients, body.expected, walletOnly)) {
        throw new StandardRefused(409, 'recipients_changed', 'The recipients changed since this page was loaded', {
          recipients: recipients.map((r) => ({
            id: r.id,
            email: r.email,
            amountAtomic: giftStroops(r)?.toString() ?? null,
            sent: r.claimPassId !== null,
            ...(boundNetworkOf(r) ? { wallet: r.wallet, network: boundNetworkOf(r), username: boundUsernameOf(r) } : {}),
          })),
        });
      }
      const stored = await tx.qrEvent.findUnique({ where: { id: ledgerRow.id }, select: { metadata: true } });
      const currentWords = giftWords(stored?.metadata);
      const shown = body.expectedDesign;
      if (shown && (shown.note !== (currentWords.note ?? '') || shown.senderName !== (currentWords.senderName ?? '') ||
          !isDeepStrictEqual(shown.presentation, readPresentation(stored?.metadata)))) {
        throw new StandardRefused(409, 'design_changed', 'The message, signature or design changed. Nothing was sent. Review the gift and send again.');
      }
      checkBound(recipients, project.ownerWallet);
      if (checkRecipients(recipients) !== BigInt(ledger.amountAtomic)) {
        throw new StandardRefused(409, 'prepare_again', 'The recipients changed since the project was prepared');
      }
      // What the ledger may still spend: a refund taken before sending makes that amount due again.
      if (BigInt(ledger.fundedAtomic) - BigInt(ledger.refundedAtomic) < BigInt(ledger.amountAtomic)) {
        throw new StandardRefused(409, 'funding_required', 'Deposit the full total before sending');
      }
      const drafts = recipients.filter((r) => r.claimPassId === null);
      if (drafts.length === 0) return { sent: 0, expiresAt: ledger.redemptionEndsAt };
      // A bound draft is sent only with the wallet the ledger was asked about before this transaction.
      if (drafts.some((r) => boundNetworkOf(r) && payable.get(r.id) !== r.wallet)) throw projectChanged();

      await checkGiftNames(tx, drafts, walletOnly, res);
      const at = now();
      await holdCapacity(tx, ledger, drafts.reduce((sum, r) => sum + (giftStroops(r) as bigint), 0n), { at });
      const expiresAt = new Date(at.getTime() + minutes * 60_000);
      const words = { ...currentWords, timeZone: giftTimeZone(stored?.metadata) };
      for (const recipient of drafts) await sendGift(tx, project, recipient, expiresAt, words);

      const latest = ledger.redemptionEndsAt && ledger.redemptionEndsAt > expiresAt ? ledger.redemptionEndsAt : expiresAt;
      await tx.qrEvent.update({ where: { id: ledgerRow.id }, data: { endAt: at, redemptionEndsAt: latest } });
      await tx.project.update({ where: { id: project.id }, data: { status: 'ACTIVE', issueAt: at } });
      return { sent: drafts.length, expiresAt };
    }, { timeout: SEND_TIMEOUT_MS });

    res.json({
      sent: result.sent,
      expiresAt: result.expiresAt?.toISOString() ?? null,
      funding: await loadFunding(prisma, ledgerRow.id),
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'budget_exhausted') {
      res.status(400).json({ error: 'budget_exhausted', message: 'The unspent funds no longer cover these gifts' });
      return;
    }
    if (error instanceof HorizonUnavailableError) {
      res.status(503).json({ error: 'horizon_unavailable', message: 'Could not check the wallet on the Stellar network; nothing was sent' });
      return;
    }
    if (error instanceof StandardRefused && error.code === 'funding_required' && ledgerId) {
      res.status(409).json({ error: error.code, message: error.message, funding: await loadFunding(prisma, ledgerId) });
      return;
    }
    fail(res, error, 'Standard send');
  }
});

/** One gift: a pass holding the recipient's own amount, the link in an email job, and the recipient marked ISSUED. */
async function sendGift(
  tx: Prisma.TransactionClient,
  project: { id: string; name: string; assetCode: string },
  recipient: Recipient,
  expiresAt: Date,
  words: { note: string | null; senderName: string | null; timeZone: string | null }
): Promise<void> {
  const network = boundNetworkOf(recipient);
  if (network) return sendBoundGift(tx, project, recipient, network, expiresAt, words.timeZone);
  const rawToken = crypto.randomBytes(32).toString('hex');
  const pass = await tx.claimPass.create({
    data: {
      projectId: project.id,
      email: normalizedEmail(recipient),
      tokenHash: crypto.createHash('sha256').update(rawToken).digest('hex'),
      status: 'ISSUED',
      reservedAmount: recipient.amount,
      expiresAt,
    },
  });
  await tx.recipient.update({ where: { id: recipient.id }, data: { status: 'ISSUED', claimPassId: pass.id } });
  const email = renderGiftEmail({
    projectName: project.name,
    senderName: words.senderName,
    message: words.note,
    amount: fromAtomic(giftStroops(recipient) as bigint),
    assetCode: project.assetCode,
    claimUrl: `${env.QR_BASE_URL}/claim-pass/${rawToken}`,
    expiresAt,
    timeZone: words.timeZone,
    referenceId: pass.id,
  });
  await tx.outbox.create({
    data: {
      type: 'EMAIL_SEND',
      payload: { template: 'standard_gift', to: normalizedEmail(recipient), data: { ...email } },
      dedupeKey: `standard_gift:${recipient.id}`,
      runAfter: new Date(),
    },
  });
}

/**
 * One bound gift (rules G1 to G3): a pass that stores the recipient's wallet and network and a locator, written once
 * and never changed, and that has no link token. The recipient is marked ISSUED. An email goes out only when the
 * recipient has an address, and holds the same link as the sender's and nothing private.
 */
async function sendBoundGift(
  tx: Prisma.TransactionClient,
  project: { id: string },
  recipient: Recipient,
  network: string,
  expiresAt: Date,
  timeZone: string | null
): Promise<void> {
  const locator = newLocator();
  const email = normalizedEmail(recipient) || null;
  const pass = await tx.claimPass.create({
    data: {
      projectId: project.id,
      email,
      tokenHash: boundTokenMarker(locator),
      status: 'ISSUED',
      reservedAmount: recipient.amount,
      expiresAt,
      boundWallet: recipient.wallet as string,
      boundNetwork: network,
      boundLocator: locator,
    },
  });
  await tx.recipient.update({ where: { id: recipient.id }, data: { status: 'ISSUED', claimPassId: pass.id } });
  if (!email) return;
  const mail = renderBoundGiftEmail({ link: boundGiftLink(env.QR_BASE_URL, locator), expiresAt, timeZone });
  await tx.outbox.create({
    data: {
      type: 'EMAIL_SEND',
      payload: { template: 'bound_gift', to: email, data: { ...mail } },
      dedupeKey: `bound_gift:${recipient.id}`,
      runAfter: new Date(),
    },
  });
}

export default router;
