import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { StrKey } from '@stellar/stellar-sdk';
import type { Prisma } from '@prisma/client';
import { prisma } from '../db/client.js';
import { invalidGiftNames, resolveNamesForGift, type GiftMatch, type GiftName } from '../lib/gift-name.js';
import { namesRefused } from '../lib/signer-policy.js';
import { ACCOUNT_STARTS_PER_SECOND } from '../lib/identity-ledger.js';
import { verifiedNamesEnabled } from '../lib/verified-names-enabled.js';
import { Name } from '../lib/verified-names.js';
import { nameLookupLimit } from '../middlewares/nameLookupLimit.js';
import { contactsOf } from '../lib/own-contacts.js';
import { notChecked } from '../lib/identity-retry.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { HorizonUnavailableError, MIN_GIFT_ATOMIC, newWalletMinAtomic } from '../lib/funding.js';
import { BINDING_MESSAGES, bindingRefusal, boundGiftsEnabled, boundNetworkOf, boundUsernameOf, destinationProblemFor, withBoundNetwork } from '../lib/bound-gift.js';

/**
 * Recipients of a Studio project (the gift list of a STANDARD project).
 *
 * Only the project's owner, or an administrator, can read or change them.
 * Status, claimPassId and envelopeId belong to the send and claim flows and are
 * never writable here. Once the project's ledger holds any funding or any gift
 * has been sent, the list is locked, so the funded total and the emailed links
 * keep matching the recipients.
 *
 * A recipient given a network is bound to its wallet on that network (rule G1,
 * lib/bound-gift.ts): its gift will be readable and collectible by that wallet
 * only. Without a network a recipient is ordinary, wallet or not, as before.
 *
 * A bound recipient is also asked about on the ledger when it is added (rule G9): a gift too small to open a
 * wallet that is not there, or a wallet that takes payments only with a memo, is refused here, before anything
 * can be prepared or paid for it. The send route keeps its own check: the ledger can change in between.
 */

const router = Router();
router.use(requireAuth);

const STROOPS_PER_XLM = 10_000_000n;

/** Stroops as an XLM amount without trailing zeros: 10000000n -> "1". */
function xlmText(stroops: bigint): string {
  const fraction = (stroops % STROOPS_PER_XLM).toString().padStart(7, '0').replace(/0+$/, '');
  return (stroops / STROOPS_PER_XLM).toString() + (fraction ? '.' + fraction : '');
}

type Db = typeof prisma | Prisma.TransactionClient;

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(code);
  }
}

/** Blank strings (an empty CSV cell) mean "not given". */
const blankToUndefined = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? undefined : value);
const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess(blankToUndefined, schema.optional());

const Amount = z.string().trim().regex(/^\d+(\.\d{1,7})?$/, 'amount must be a number with at most 7 decimals');
const Email = z.string().trim().toLowerCase().email().max(254);
const Wallet = z
  .string()
  .trim()
  .refine((value) => StrKey.isValidEd25519PublicKey(value), 'wallet must be a Stellar account address (G...)');
const Channel = z.enum(['EMAIL', 'QR', 'LINK']);
// The network passphrase the sender confirmed with the wallet. Giving it is what binds the recipient.
const Network = z.string().trim().min(3).max(100);

// Strict objects: status, claimPassId, envelopeId or any other field is refused, not silently kept.
const RecipientInput = z
  .object({
    contactId: optional(z.string().cuid()),
    name: z.string().trim().min(1).max(100),
    email: optional(Email),
    wallet: optional(Wallet),
    network: optional(Network),
    username: Name.optional(),
    amount: Amount,
    channel: Channel.default('EMAIL'),
  })
  .strict();

const AddRecipientSchema = RecipientInput.extend({ projectId: z.string().cuid() }).strict();

const BulkAddRecipientsSchema = z
  .object({ projectId: z.string().cuid(), recipients: z.array(RecipientInput).min(1).max(1000) })
  .strict();

const UpdateRecipientSchema = z
  .object({
    contactId: optional(z.string().cuid()),
    name: z.string().trim().min(1).max(100).optional(),
    email: optional(Email),
    wallet: optional(Wallet),
    network: optional(Network),
    amount: Amount.optional(),
    channel: Channel.optional(),
  })
  .strict();

function toStroops(amount: string): bigint {
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole) * STROOPS_PER_XLM + BigInt(fraction.padEnd(7, '0'));
}

function assertMinimumAmounts(amounts: string[]): void {
  if (amounts.some((amount) => toStroops(amount) < MIN_GIFT_ATOMIC)) {
    throw new HttpError(400, 'amount_below_minimum', { message: `Each gift must be at least ${xlmText(MIN_GIFT_ATOMIC)} XLM` });
  }
}

/** The project, if the signed-in wallet owns it or is an administrator. */
async function loadOwnedProject(db: Db, projectId: string, req: Request) {
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: { id: true, ownerWallet: true, assetCode: true },
  });
  if (!project) throw new HttpError(404, 'project_not_found');
  const { wallet, role } = req.auth!;
  const isOwner = project.ownerWallet !== null && project.ownerWallet === wallet;
  if (!isOwner && role !== 'admin') throw new HttpError(403, 'forbidden');
  return project;
}

/**
 * Refuses changes once a gift was sent. Funds alone do not lock the list:
 * prepare re-syncs the ledger to the new total (the spend gate never pays more
 * than was funded). Locks the ledger row first, so a concurrent send waits for
 * this change to finish.
 */
async function assertUnlocked(tx: Prisma.TransactionClient, projectId: string): Promise<void> {
  await tx.$queryRaw`SELECT "id" FROM "QrEvent" WHERE "projectId" = ${projectId} FOR UPDATE`;
  await assertNoGiftsSent(tx, projectId);
}

async function assertNoGiftsSent(db: Db, projectId: string): Promise<void> {
  const sent = await db.recipient.count({
    where: { projectId, OR: [{ claimPassId: { not: null } }, { status: { not: 'DRAFT' } }] },
  });
  if (sent > 0) throw new HttpError(409, 'recipients_locked');
}

/** Which contact somebody was chosen from is only a note: kept for a contact of the project's owner, left out for any other id. */
async function withOwnContacts<T extends { contactId?: string }>(tx: Prisma.TransactionClient, ownerWallet: string | null, people: T[]): Promise<T[]> {
  const own = await contactsOf(tx, ownerWallet, people.map((person) => person.contactId));
  return people.map((person) => (own.has(person.contactId) ? person : { ...person, contactId: undefined }));
}

/** Refuses an address listed twice in the request or already on the project. */
async function assertNewEmails(
  tx: Prisma.TransactionClient,
  projectId: string,
  emails: Array<string | undefined>,
  exceptRecipientId?: string
): Promise<void> {
  const seen = new Set<string>();
  for (const email of emails) {
    if (!email) continue;
    if (seen.has(email)) throw new HttpError(409, 'duplicate_email', { email });
    seen.add(email);
  }
  if (seen.size === 0) return;
  const existing = await tx.recipient.findMany({
    where: { projectId, email: { not: null }, ...(exceptRecipientId ? { id: { not: exceptRecipientId } } : {}) },
    select: { email: true },
  });
  const clash = existing.map((row) => row.email!.trim().toLowerCase()).find((email) => seen.has(email));
  if (clash) throw new HttpError(409, 'duplicate_email', { email: clash });
}

/**
 * Refuses recipients that cannot be bound: while the setting forbids new bound gifts, without a wallet, on another
 * network than this server's, to the sender's own wallet or the distribution account, or to a wallet another bound
 * recipient of the project already has. An empty list (ordinary recipients only) asks nothing.
 */
async function assertBindable(
  tx: Prisma.TransactionClient,
  project: { id: string; ownerWallet: string | null },
  bound: Array<{ wallet?: string | null; network: string }>,
  exceptRecipientId?: string
): Promise<void> {
  if (bound.length === 0) return;
  const wallets = bindableWallets(project, bound);
  const sameWallet = await tx.recipient.findMany({
    where: { projectId: project.id, wallet: { in: [...wallets] }, ...(exceptRecipientId ? { id: { not: exceptRecipientId } } : {}) },
  });
  if (sameWallet.some((row) => boundNetworkOf(row))) {
    throw new HttpError(409, 'duplicate_wallet', { message: BINDING_MESSAGES.duplicate_wallet });
  }
}

/**
 * The refusals of a binding that need neither the database nor the ledger: the setting, the binding rules, and a
 * wallet named twice in one request. Returns the wallets, each once.
 */
function bindableWallets(project: { ownerWallet: string | null }, bound: Array<{ wallet?: string | null; network: string }>): Set<string> {
  if (!boundGiftsEnabled()) throw new HttpError(403, 'bound_gifts_disabled', { message: BINDING_MESSAGES.bound_gifts_disabled });
  const wallets = new Set<string>();
  for (const { wallet, network } of bound) {
    const refusal = bindingRefusal({ wallet, network, ownerWallet: project.ownerWallet });
    if (refusal) throw new HttpError(400, refusal, { message: BINDING_MESSAGES[refusal] });
    if (wallets.has(wallet as string)) throw new HttpError(409, 'duplicate_wallet', { message: BINDING_MESSAGES.duplicate_wallet });
    wallets.add(wallet as string);
  }
  return wallets;
}

/**
 * How many recipients one request may bind to a wallet. Each one costs a read of the ledger before anything is
 * stored (assertPayableNow), made one after another, so this is also the most reads one request can make: 10, which
 * at the 5 second limit of each read holds a request open for 50 seconds at the very most. The screens bind one
 * recipient in a request (the gift form, and Studio's "To a wallet", after the sender has read the whole address);
 * ten leaves room for a caller that adds a few at once. Recipients by email are not counted: they ask the ledger
 * nothing and keep the request's own limit of 1,000.
 */
const MAX_BOUND_PER_REQUEST = 10;

const nameChanged = () => new HttpError(409, 'username_changed', {
  message: 'This username no longer matches the wallet you confirmed. Look it up again.',
});
const unchecked = () => new HttpError(503, 'not_checked', {
  message: 'Username not checked. Try again shortly.',
});

async function lockNames(tx: Prisma.TransactionClient, rows: RecipientFields[]) {
  const named = rows.filter((r): r is RecipientFields & GiftName => !!r.username);
  if (!named.length) return;
  const invalid = await invalidGiftNames(tx, named).catch(() => { throw unchecked(); });
  if (invalid.length) throw nameChanged();
}

/**
 * Rule G9 when a bound recipient is added: could a payment of its amount reach its wallet now? Asked on the ledger
 * with the check the send route uses (destinationProblemFor), and refused with the send route's reasons, so a gift
 * that cannot be made is refused before funding can be prepared or anything paid. Called before the transaction:
 * no network call is made under the ledger lock. The refusals that need no ledger (not the owner, the setting, the
 * binding rules) come first, so nothing is asked of the ledger for a request that is refused anyway. When the
 * ledger cannot say, nothing is added. An ordinary recipient asks nothing.
 */
async function assertPayableNow(
  req: Request, res: Response, projectId: string, rows: RecipientFields[]
): Promise<void> {
  const named = rows.filter((r): r is RecipientFields & GiftName => !!r.username);
  if (named.length) {
    if (!verifiedNamesEnabled()) throw new HttpError(403, 'usernames_disabled', { message: 'Usernames are switched off. Enter a wallet address instead.' });
    if (named.some(r => !r.network || !r.wallet)) {
      throw new HttpError(400, 'username_binding_required', { message: 'Confirm the wallet and network with the username.' });
    }
    const refused = namesRefused(res.locals.session?.accountStatus);
    if (refused) throw new HttpError(403, refused.error, { message: refused.message });
  }
  const bound = rows.filter((r): r is RecipientFields & { network: string } => !!r.network);
  if (bound.length === 0) return;
  // Before anything is read, from the database or the ledger: a request that asks too much is refused as a whole.
  if (bound.length > MAX_BOUND_PER_REQUEST) {
    throw new HttpError(400, 'too_many_wallet_recipients', {
      message: `At most ${MAX_BOUND_PER_REQUEST} recipients can be added by wallet in one request. Add the others in a further request.`,
      limit: MAX_BOUND_PER_REQUEST,
    });
  }
  // Only usernames need the shared account reader. It has no queue for a larger batch.
  if (named.length > ACCOUNT_STARTS_PER_SECOND) {
    throw new HttpError(400, 'too_many_username_recipients', {
      message: `Add up to ${ACCOUNT_STARTS_PER_SECOND} recipients by username at a time.`,
      limit: ACCOUNT_STARTS_PER_SECOND,
    });
  }
  const project = await loadOwnedProject(prisma, projectId, req);
  let matches: GiftMatch[] = [];
  if (named.length) {
    // These reads take no locks. The transaction repeats them after the network calls.
    await assertBindable(prisma, project, bound);
    await assertNoGiftsSent(prisma, project.id);
    await assertNewEmails(prisma, project.id, rows.map(r => r.email));
    const result = await resolveNamesForGift(named, res.locals.session);
    if (result.status === 'wallet limit') {
      res.set('Retry-After', String(result.retryAfterSeconds));
      throw new HttpError(429, 'username_wallet_limit', { retryAfterSeconds: result.retryAfterSeconds });
    }
    if (result.status === 'not checked') throw unchecked();
    if (result.status === 'not verified') {
      throw new HttpError(409, 'username_not_verified', {
        message: 'This username no longer counts as verified, because its wallet has changed how it signs. Use the wallet address instead.',
      });
    }
    if (result.status !== 'match') throw nameChanged();
    matches = result.matches;
  } else {
    bindableWallets(project, bound);
  }
  for (const { wallet, amount, username } of bound) {
    let problem;
    try {
      if (username) {
        // Apply the same G9 rules to the fresh, budgeted account read. Never read twice.
        const result = matches.find(match => match.name === username && match.wallet === wallet);
        if (!result) throw nameChanged();
        if (result.memoRequired) problem = 'destination_requires_memo';
        if (result.accountStatus === 'pending activation' && toStroops(amount) < newWalletMinAtomic()) problem = 'wallet_not_activated';
      } else {
        problem = await destinationProblemFor(wallet as string, toStroops(amount));
      }
    } catch (error) {
      if (!(error instanceof HorizonUnavailableError)) throw error;
      if (named.length) res.set('Retry-After', '5');
      throw new HttpError(503, 'horizon_unavailable', {
        ...(named.length ? { retryAfterSeconds: 5 } : {}),
        message: 'Could not check the wallet on the Stellar network, so the recipient was not added. Try again shortly.',
      });
    }
    if (problem === 'wallet_not_activated') {
      const minimum = xlmText(newWalletMinAtomic());
      throw new HttpError(400, problem, {
        message:
          `This wallet does not exist on Stellar yet, and a new wallet needs at least ${minimum} XLM to open. ` +
          `Send at least ${minimum} XLM, or ask the recipient to use a wallet that has already received XLM.`,
        newWalletMinAtomic: newWalletMinAtomic().toString(),
      });
    }
    if (problem) {
      throw new HttpError(400, problem, {
        message: 'This wallet only accepts payments with a memo (usually an exchange account). Ask the recipient for a personal Stellar wallet.',
      });
    }
  }
}

type RecipientFields = z.infer<typeof RecipientInput>;

/** The row to store. A bound recipient keeps its network in metadata; its wallet is the wallet column. */
function newRecipient(projectId: string, assetCode: string, { network, username, ...fields }: RecipientFields) {
  return {
    ...fields, projectId, assetCode, status: 'DRAFT' as const,
    ...(network ? { metadata: withBoundNetwork(null, network, username) as Prisma.InputJsonObject } : {}),
  };
}

/** Runs a handler and turns validation and HTTP errors into this codebase's error shape. */
function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: 'validation_failed', details: error.issues });
      } else if (error instanceof HttpError) {
        if (error.code === 'not_checked') return notChecked(res, String(error.extra.message));
        res.status(error.status).json({ error: error.code, ...error.extra });
      } else {
        // The message only: a Prisma error can echo recipients' emails.
        console.error('[recipients] unexpected error:', error instanceof Error ? error.message : String(error));
        res.status(500).json({ error: 'internal_server_error' });
      }
    }
  };
}

/** GET /api/recipients/:projectId */
router.get(
  '/:projectId',
  handle(async (req, res) => {
    const project = await loadOwnedProject(prisma, req.params.projectId, req);
    const recipients = await prisma.recipient.findMany({
      where: { projectId: project.id },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ recipients });
  })
);

/** POST /api/recipients */
router.post(
  '/',
  (req, res, next) => req.body?.username !== undefined && verifiedNamesEnabled() ? nameLookupLimit(req, res, next) : next(),
  handle(async (req, res) => {
    const { projectId, ...fields } = AddRecipientSchema.parse(req.body);
    assertMinimumAmounts([fields.amount]);
    await assertPayableNow(req, res, projectId, [fields]);
    const recipient = await prisma.$transaction(async (tx) => {
      const project = await loadOwnedProject(tx, projectId, req);
      await assertUnlocked(tx, projectId);
      await assertNewEmails(tx, projectId, [fields.email]);
      await assertBindable(tx, project, fields.network ? [{ wallet: fields.wallet, network: fields.network }] : []);
      await lockNames(tx, [fields]);
      const [person] = await withOwnContacts(tx, project.ownerWallet, [fields]);
      return tx.recipient.create({ data: newRecipient(projectId, project.assetCode, person) });
    });
    res.json({ recipient });
  })
);

/** POST /api/recipients/bulk */
router.post(
  '/bulk',
  (req, res, next) => Array.isArray(req.body?.recipients) && verifiedNamesEnabled() &&
    req.body.recipients.some((row: { username?: unknown }) => row?.username !== undefined) ? nameLookupLimit(req, res, next) : next(),
  handle(async (req, res) => {
    const body = BulkAddRecipientsSchema.parse(req.body);
    assertMinimumAmounts(body.recipients.map((r) => r.amount));
    await assertPayableNow(req, res, body.projectId, body.recipients);
    const recipients = await prisma.$transaction(async (tx) => {
      const project = await loadOwnedProject(tx, body.projectId, req);
      await assertUnlocked(tx, project.id);
      await assertNewEmails(tx, project.id, body.recipients.map((r) => r.email));
      await assertBindable(tx, project, body.recipients.flatMap((r) => (r.network ? [{ wallet: r.wallet, network: r.network }] : [])));
      await lockNames(tx, body.recipients);
      const people = await withOwnContacts(tx, project.ownerWallet, body.recipients);
      return tx.recipient.createManyAndReturn({
        data: people.map((fields) => newRecipient(project.id, project.assetCode, fields)),
      });
    });
    res.json({ created: recipients.length, recipients });
  })
);

/** PATCH /api/recipients/:id */
router.patch(
  '/:id',
  handle(async (req, res) => {
    const changes = UpdateRecipientSchema.parse(req.body);
    if (changes.amount) assertMinimumAmounts([changes.amount]);
    const recipient = await prisma.$transaction(async (tx) => {
      const existing = await tx.recipient.findUnique({ where: { id: req.params.id } });
      if (!existing) throw new HttpError(404, 'recipient_not_found');
      const project = await loadOwnedProject(tx, existing.projectId, req);
      await assertUnlocked(tx, existing.projectId);
      // The same id sent again, or one that is not the owner's, changes nothing: not what another edit has just written either.
      if (changes.contactId === existing.contactId || !(await contactsOf(tx, project.ownerWallet, [changes.contactId])).has(changes.contactId)) {
        delete changes.contactId;
      }
      await assertNewEmails(tx, existing.projectId, [changes.email], existing.id);
      // A recipient that is bound, or becomes bound, must be bindable with the wallet it will have.
      const { network, ...columns } = changes;
      const username = boundUsernameOf(existing);
      if (username && ((changes.wallet && changes.wallet !== existing.wallet) || (network && network !== boundNetworkOf(existing)))) {
        throw new HttpError(409, 'binding_locked', { message: 'The wallet and network confirmed with a username cannot change.' });
      }
      const boundTo = network ?? boundNetworkOf(existing);
      if (boundTo && (network || changes.wallet)) {
        await assertBindable(tx, project, [{ wallet: changes.wallet ?? existing.wallet, network: boundTo }], existing.id);
      }
      return tx.recipient.update({
        where: { id: existing.id },
        data: network ? { ...columns, metadata: withBoundNetwork(existing.metadata, network, username) as Prisma.InputJsonObject } : columns,
      });
    });
    res.json({ recipient });
  })
);

/** DELETE /api/recipients/:id */
router.delete(
  '/:id',
  handle(async (req, res) => {
    await prisma.$transaction(async (tx) => {
      const existing = await tx.recipient.findUnique({ where: { id: req.params.id } });
      if (!existing) throw new HttpError(404, 'recipient_not_found');
      await loadOwnedProject(tx, existing.projectId, req);
      await assertUnlocked(tx, existing.projectId);
      await tx.recipient.delete({ where: { id: existing.id } });
    });
    res.json({ success: true });
  })
);

export default router;
