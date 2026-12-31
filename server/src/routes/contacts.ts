import { identityLimit, notChecked } from '../lib/identity-retry.js';
import { Router, type Request, type RequestHandler, type Response } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { sessionNetwork } from "../lib/jwt.js";
import { readIdentityAccount } from "../lib/identity-ledger.js";
import { namesRefused } from "../lib/signer-policy.js";
import { contactViews } from "../lib/contact-labels.js";
import { Name, publicName } from "../lib/verified-names.js";
import { verifiedNamesEnabled } from "../lib/verified-names-enabled.js";
import { nameLookupLimit } from "../middlewares/nameLookupLimit.js";
import { privateResponse } from "../middlewares/privateResponse.js";
import { requireAuth } from "../middlewares/requireAuth.js";
import { ContactUpsert, ContactQuery, ContactIds, MAX_CONTACTS_PAGE_SIZE } from "../schemas/contact.js";

/**
 * A host's private address book. Every route needs a signed-in wallet and only
 * ever sees that wallet's contacts; new contacts belong to it. Rows created
 * before contacts had owners (ownerWallet null) are visible to administrators only.
 */

const r = Router();
r.use((req, res, next) => verifiedNamesEnabled() ? privateResponse(req, res, next) : next());
r.use(requireAuth);

const limitLookup: RequestHandler = (req, res, next) => {
  if (verifiedNamesEnabled() && req.body?.name !== undefined) return nameLookupLimit(req, res, next);
  next();
};

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, readonly readable?: string) {
    super(code);
  }
}

/** Prisma filter for the contacts the signed-in wallet may see and change. */
function visibleTo(req: Request) {
  const { wallet, role } = req.auth!;
  const network = sessionNetwork();
  return role === "admin" ? { network, OR: [{ ownerWallet: wallet }, { ownerWallet: null }] } : { network, ownerWallet: wallet };
}

const isUniqueViolation = (error: unknown) => (error as { code?: unknown } | null)?.code === "P2002";

function requireAddress(body: ContactUpsert): void {
  if (!body.email && !body.wallet) throw new HttpError(400, "email_or_wallet_required");
}

/** Resolve a supplied name ourselves. Hidden, absent and mismatched names give the same refusal. */
async function lookupSource(req: Request, res: Response, wallet: string | null | undefined) {
  if (!verifiedNamesEnabled() || req.body.name === undefined) return undefined;
  const refused = namesRefused(res.locals.session.accountStatus);
  if (refused) throw new HttpError(403, refused.error, refused.message);
  const name = Name.parse(req.body.name);
  const match = await publicName(sessionNetwork(), name).catch(() => { throw new HttpError(503, "not_checked"); });
  if (!match || match.wallet !== wallet) throw new HttpError(409, "name_mismatch");
  return match.name;
}

/** Runs a handler and turns validation, ownership and uniqueness errors into { error } responses. */
function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: "validation_failed", details: error.issues });
      } else if (error instanceof HttpError) {
        if (error.status === 503) return notChecked(res);
        res.status(error.status).json(error.readable ? { error: error.code, message: error.readable } : { error: error.code });
      } else if (isUniqueViolation(error)) {
        res.status(409).json({ error: "duplicate_contact" });
      } else {
        console.error("[contacts] unexpected error:", error instanceof Error ? error.message : String(error));
        res.status(500).json({ error: "internal_server_error" });
      }
    }
  };
}

/** List with search + tag */
r.get(
  "/",
  handle(async (req, res) => {
    const { q, tag, page, pageSize } = ContactQuery.parse(req.query);
    const mine = visibleTo(req);
    const where = {
      AND: [
        mine,
        q
          ? {
              OR: [
                { displayName: { contains: q, mode: "insensitive" as const } },
                { email: { contains: q, mode: "insensitive" as const } },
                { wallet: { contains: q, mode: "insensitive" as const } },
              ],
            }
          : {},
        tag ? { tags: { array_contains: tag } } : {},
      ],
    };
    const tagged = (name: string) => prisma.contact.count({ where: { AND: [mine, { tags: { array_contains: name } }] } });
    const [items, total, all, vip, team] = await Promise.all([
      prisma.contact.findMany({ where, orderBy: { updatedAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize }),
      prisma.contact.count({ where }),
      prisma.contact.count({ where: mine }),
      tagged("VIP"),
      tagged("Team"),
    ]);
    // book: the figures of the whole book, which a search or a tag must not change.
    res.json({ items: await contactViews(items, res.locals.session), total, page, pageSize, book: { total: all, vip, team } });
  })
);

// One wallet can check ten rows in an hour, across all its sessions.
const contactCheckLimit = rateLimit({
  windowMs: 3_600_000,
  limit: 10,
  skip: () => !verifiedNamesEnabled(),
  keyGenerator: (_req, res) => res.locals.session.sub,
  legacyHeaders: false,
  handler: identityLimit,
  standardHeaders: 'draft-7',
  message: { error: 'contact_check_limit' },
});

// Only an explicit check starts a contact read. Resolve the saved row under
// the same ownership filter again after waiting, before returning any label.
r.post("/:id/check", contactCheckLimit, handle(async (req, res) => {
  if (!verifiedNamesEnabled()) { res.sendStatus(404); return; }
  const where = { id: z.string().cuid().parse(req.params.id), ...visibleTo(req) };
  const row = await prisma.contact.findFirst({ where });
  if (!row) throw new HttpError(404, "contact_not_found");
  const { wallet } = row;
  const attempt = wallet ? await readIdentityAccount.checkContact(res.locals.session, row.id, wallet, req.ip ? ipKeyGenerator(req.ip) : 'unknown') : null;
  const current = await prisma.contact.findFirst({ where });
  if (!current || current.wallet !== wallet) throw new HttpError(409, "contact_changed");
  res.json((await contactViews([current], res.locals.session, attempt))[0]);
}));

/** Create */
r.post(
  "/",
  limitLookup,
  handle(async (req, res) => {
    const body = ContactUpsert.parse(req.body);
    requireAddress(body);
    const network = sessionNetwork();
    const sourceName = await lookupSource(req, res, body.wallet);
    const created = await prisma.contact.create({ data: { ...body, network, sourceName, ownerWallet: req.auth!.wallet } });
    res.status(201).json((await contactViews([created], res.locals.session))[0]);
  })
);

/** Update */
r.put(
  "/:id",
  limitLookup,
  handle(async (req, res) => {
    const id = z.string().cuid().parse(req.params.id);
    const body = ContactUpsert.parse(req.body);
    requireAddress(body);
    const where = { id, ...visibleTo(req) };
    const existing = await prisma.contact.findFirst({ where, select: { wallet: true } });
    if (!existing) throw new HttpError(404, "contact_not_found");
    const wallet = body.wallet === undefined ? existing.wallet : body.wallet;
    const sourceName = wallet !== existing.wallet ? null : await lookupSource(req, res, wallet);
    const updated = await prisma.contact.update({ where, data: { ...body, sourceName } });
    res.json((await contactViews([updated], res.locals.session))[0]);
  })
);

/** Delete (single or bulk via ids query) */
r.delete(
  "/",
  handle(async (req, res) => {
    const ids = ContactIds.parse(req.query.id);
    const result = await prisma.contact.deleteMany({ where: { id: { in: ids }, ...visibleTo(req) } });
    res.json({ deleted: result.count });
  })
);

// ---------------------------------------------------------------------------
// CSV import
// ---------------------------------------------------------------------------

const MAX_IMPORT_ROWS = MAX_CONTACTS_PAGE_SIZE;
type Column = "displayName" | "email" | "wallet" | "tags";
const POSITIONAL: Column[] = ["displayName", "email", "wallet", "tags"];
const HEADER_NAMES: Record<string, Column> = {
  displayname: "displayName",
  "display name": "displayName",
  name: "displayName",
  email: "email",
  "e-mail": "email",
  wallet: "wallet",
  "wallet address": "wallet",
  tags: "tags",
};

/** One CSV line into cells; quoted cells may hold commas and doubled quotes. */
function csvCells(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (ch === ",") {
      cells.push(cell.trim());
      cell = "";
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

const FIELD_PROBLEMS: Record<string, (code: string) => string> = {
  displayName: (code) => (code === "too_big" ? "Name is longer than 80 characters." : "Name is missing."),
  email: () => "Email is not a valid email address.",
  wallet: () => "Wallet is not a valid Stellar public key (56 characters starting with G).",
  tags: () => "Tags are not valid.",
};

function readableIssues(error: z.ZodError): string {
  const messages = error.issues.map((issue) => FIELD_PROBLEMS[String(issue.path[0])]?.(issue.code) ?? "This row is not valid.");
  return [...new Set(messages)].join(" ");
}

export type ImportRowResult = {
  /** Line number in the file; the header is line 1. */
  row: number;
  status: "created" | "duplicate" | "invalid";
  name?: string;
  reason?: string;
};

/**
 * CSV import. Columns come from the header (displayName or name, email, wallet,
 * tags; tags separated by | or ;); a file without a header is read as
 * displayName,email,wallet,tags. Valid rows are imported; every row gets a
 * result with its line number, and the reason when it was not imported.
 */
r.post(
  "/import",
  handle(async (req, res) => {
    const body = z.object({ csv: z.string() }).safeParse(req.body);
    if (!body.success) throw new HttpError(400, "validation_failed", "Send the file's text as csv.");
    const ownerWallet = req.auth!.wallet;
    const network = sessionNetwork();

    const lines = body.data.csv.split(/\r?\n/).map((text, i) => ({ row: i + 1, cells: csvCells(text), blank: text.trim() === "" }));
    const nonBlank = lines.filter((line) => !line.blank);
    const first = nonBlank[0];
    const headerColumns = first?.cells.map((cell) => HEADER_NAMES[cell.toLowerCase()]);
    const hasHeader = !!headerColumns?.some(Boolean);
    const columns: (Column | undefined)[] = hasHeader ? headerColumns! : POSITIONAL;
    const dataLines = hasHeader ? nonBlank.slice(1) : nonBlank;
    if (dataLines.length === 0) throw new HttpError(400, "no_rows", "The file has no contact rows.");
    if (dataLines.length > MAX_IMPORT_ROWS) {
      throw new HttpError(400, "too_many_rows", `Import at most ${MAX_IMPORT_ROWS} contacts at a time; this file has ${dataLines.length}.`);
    }

    const results: ImportRowResult[] = [];
    const candidates: Array<{ result: ImportRowResult; contact: ContactUpsert }> = [];
    const seenEmail = new Map<string, number>();
    const seenWallet = new Map<string, number>();
    for (const { row, cells } of dataLines) {
      const value = (column: Column) => cells[columns.indexOf(column)] ?? "";
      const name = value("displayName").slice(0, 80) || undefined;
      const result: ImportRowResult = { row, status: "invalid", ...(name ? { name } : {}) };
      results.push(result);
      const parsed = ContactUpsert.safeParse({
        displayName: value("displayName"),
        email: value("email") || undefined,
        wallet: value("wallet") || undefined,
        tags: value("tags").split(/[|;]/).map((t) => t.trim()).filter(Boolean),
      });
      if (!parsed.success) {
        result.reason = readableIssues(parsed.error);
        continue;
      }
      const contact = parsed.data;
      if (!contact.email && !contact.wallet) {
        result.reason = "Needs an email or a wallet.";
        continue;
      }
      const sameEmail = contact.email ? seenEmail.get(contact.email) : undefined;
      const sameWallet = contact.wallet ? seenWallet.get(contact.wallet) : undefined;
      if (sameEmail || sameWallet) {
        result.status = "duplicate";
        result.reason = sameEmail ? `Same email as row ${sameEmail}.` : `Same wallet as row ${sameWallet}.`;
        continue;
      }
      if (contact.email) seenEmail.set(contact.email, row);
      if (contact.wallet) seenWallet.set(contact.wallet, row);
      candidates.push({ result, contact });
    }

    // Rows whose email or wallet is already in this wallet's book.
    const emails = candidates.flatMap(({ contact }) => (contact.email ? [contact.email] : []));
    const wallets = candidates.flatMap(({ contact }) => (contact.wallet ? [contact.wallet] : []));
    const existing = candidates.length
      ? await prisma.contact.findMany({
          where: { ownerWallet, network, OR: [{ email: { in: emails } }, { wallet: { in: wallets } }] },
          select: { email: true, wallet: true },
        })
      : [];
    const bookEmails = new Set(existing.map((c) => c.email).filter(Boolean));
    const bookWallets = new Set(existing.map((c) => c.wallet).filter(Boolean));
    const toCreate = candidates.filter(({ result, contact }) => {
      const inBook = (contact.email && bookEmails.has(contact.email)) || (contact.wallet && bookWallets.has(contact.wallet));
      if (inBook) {
        result.status = "duplicate";
        result.reason = contact.email && bookEmails.has(contact.email) ? "Already in your contacts (same email)." : "Already in your contacts (same wallet).";
      } else {
        result.status = "created";
      }
      return !inBook;
    });
    // skipDuplicates covers a contact added by another request in the meantime.
    const created = toCreate.length
      ? await prisma.contact.createMany({ data: toCreate.map(({ contact }) => ({ ...contact, ownerWallet, network })), skipDuplicates: true })
      : { count: 0 };

    const count = (status: ImportRowResult["status"]) => results.filter((result) => result.status === status).length;
    res.json({ created: created.count, duplicates: count("duplicate"), invalid: count("invalid"), total: results.length, rows: results });
  })
);

export default r;
