/**
 * "Run it again": a new draft made from a project the host ran before.
 * POST   /api/qr/projects/:id/run-again { name }, with an Idempotency-Key -> { project }
 * PATCH  /api/qr/projects/:id/run-again { note, senderName } -> { startsFrom }
 * DELETE /api/qr/projects/:id/run-again -> { cleared: true }
 *
 * POST writes one row: a draft project of the same kind and asset, owned by
 * the caller, under the name typed now, with the suggested total as its
 * budget, as POST /api/qr/projects stores a project made by hand, and with
 * what it starts from in its own column, Project.startsFrom: the look, a
 * reusable message and signature, a suggested gift amount and count. That
 * value comes from lib/run-again.ts alone and passes its schema before it is
 * stored; the request cannot supply any of it. The draft has no ledger row,
 * so no dates, no memo, no recipients and nothing to send: the host gives it
 * a roster or a schedule, reviews it and funds it by the same routes as any
 * draft.
 *
 * The stored start is a note for the Studio page. It is returned with the
 * project by the project routes, to its owner (and, as for every project
 * column, an administrator). No route, job or library that funds, sends or
 * pays reads it. It is kept after the event is set up or funding is
 * prepared, as a record of where the draft began; DELETE empties it, for a
 * host who would rather start from a blank draft, and only while the project
 * is still a draft.
 *
 * PATCH is the host's own decision about the words: the message and the
 * signature of the start are replaced by what the host typed, or dropped
 * (null), and nothing else of the start changes. The typed words pass the
 * same rule and the same schema as carried ones: plain words that name nobody
 * on the draft's list. Owner only, and only while the draft has nothing set
 * up (no event, no funding ledger).
 *
 * The original is read once, by the columns named in SOURCE, and never
 * written. Only its owner may run it again: for anyone else, an administrator
 * included, it is answered as a project that does not exist. And only a
 * project that was set up: one with its event (QR) or its prepared funding
 * (Standard), whatever happened to it since. A draft with nothing set up is
 * refused, 409 nothing_to_run_again.
 *
 * POST is safe to repeat, by the same rule and table as project creation: the
 * key row is written with the draft in one statement, a repeat of the key
 * answers with the first draft, and the key for anything else is refused. A
 * key is honoured for as long as its draft exists, however old it is. A new
 * key is a new draft.
 */
import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import type { Prisma as PrismaTypes, Project } from '@prisma/client';
import { prisma } from '../db/client.js';
import { Prisma } from '../db/prisma-exports.js';
import { requireAuth } from '../middlewares/requireAuth.js';
import { INTERNAL_ERROR, failureSummary, validationFailed } from '../lib/api-errors.js';
import { carriedFrom, startsFromSchema, whyNotReusable } from '../lib/run-again.js';

const router = Router();

// The same budget as creating a project by hand: 10 a minute.
const runAgainLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many project creation requests, please try again later',
});

const BodySchema = z.strictObject({ name: z.string().trim().min(1).max(100) });
const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/);
const NOT_FOUND = { error: 'project_not_found', message: 'Project not found' } as const;

/** Every column of the original that is read. Whatever is not named here cannot reach the draft or the answer. */
const SOURCE = {
  kind: true,
  assetCode: true,
  qrEvent: { select: { eventType: true, poolSize: true, amountAtomic: true, metadata: true } },
  recipients: { select: { name: true, email: true, wallet: true, amount: true } },
} as const;

type DraftColumns = Pick<Project, 'name' | 'kind' | 'assetCode' | 'status' | 'ownerWallet'> & { budget: string; startsFrom?: PrismaTypes.InputJsonObject };
type Outcome = { project: Project; replayed: boolean } | { conflict: true };

/**
 * Creates the draft together with its key row. When the key is already taken,
 * answers as the first request did: the same draft, or a conflict when the key
 * was used for something else, whatever its age: it can be the key of a gift
 * that is paid by now, and with its row gone a late retry of that gift would
 * make a second one. Only a key whose project was deleted is free again: its
 * row went with the project.
 */
async function createOrFind(slot: string, fingerprint: string, draft: DraftColumns): Promise<Outcome> {
  for (let round = 0; round < 2; round++) {
    try {
      const project = await prisma.project.create({ data: { ...draft, createKey: { create: { slot, fingerprint } } } });
      return { project, replayed: false };
    } catch (error) {
      if ((error as { code?: unknown } | null)?.code !== 'P2002') throw error;
    }
    const held = await prisma.projectCreateKey.findUnique({ where: { slot } });
    if (!held) continue; // its project was deleted meanwhile
    if (held.fingerprint !== fingerprint) return { conflict: true };
    const project = await prisma.project.findUnique({ where: { id: held.projectId } });
    if (project) return { project, replayed: true };
  }
  throw new Error('idempotency_key_unsettled');
}

router.post('/projects/:id/run-again', requireAuth, runAgainLimiter as never, async (req: Request, res: Response) => {
  try {
    const { idempotencyKey: bodyKey, ...fields } = (req.body ?? {}) as Record<string, unknown>;
    const body = BodySchema.parse(fields);
    const rawKey = req.get('Idempotency-Key') ?? bodyKey;
    if (rawKey === undefined) {
      res.status(400).json({ error: 'idempotency_key_required', message: 'Send an Idempotency-Key, so a repeated request cannot make a second draft' });
      return;
    }
    const key = IdempotencyKeySchema.safeParse(rawKey);
    if (!key.success) {
      res.status(400).json({
        error: 'invalid_idempotency_key',
        message: 'Idempotency-Key must be 8 to 128 letters, digits, dots, dashes, colons or underscores',
      });
      return;
    }

    // Asked for by id and owner together: a project of another wallet (or of nobody) is never loaded, and is
    // answered as a project that does not exist.
    const wallet = req.auth?.wallet;
    const source = wallet ? await prisma.project.findFirst({ where: { id: req.params.id, ownerWallet: wallet }, select: SOURCE }) : null;
    if (!wallet || !source) {
      res.status(404).json(NOT_FOUND);
      return;
    }
    // "From a previous campaign": only a project that was set up can be run again, which is one that has its ledger
    // row, the event of a QR project or the prepared funding of a Standard one. Funded, sent, live or ended, it has
    // one. A draft with nothing set up has nothing to start from.
    if (!source.qrEvent) {
      res.status(409).json({
        error: 'nothing_to_run_again',
        message: 'This project has not been set up yet, so there is nothing to run again. Set up its event or prepare its funding first.',
      });
      return;
    }

    const carried = carriedFrom({ kind: source.kind, assetCode: source.assetCode, event: source.qrEvent, recipients: source.recipients });
    // The start is stored only in its one shape: six keys, nothing else. A value that does not fit is not stored at
    // all: the draft is then a plain draft, which is never the host's mistake.
    const fits = carried.startsFrom ? startsFromSchema.safeParse(carried.startsFrom) : null;
    const start = fits?.success ? fits.data : null;
    // What was asked for, as a digest: the key row then names neither project.
    const fingerprint = createHash('sha256').update(JSON.stringify(['run-again', req.params.id, body.name])).digest('hex');
    const outcome = await createOrFind(`${wallet}:${key.data}`, fingerprint, {
      name: body.name,
      kind: carried.kind,
      assetCode: carried.assetCode,
      budget: carried.budget,
      status: 'DRAFT',
      ownerWallet: wallet,
      ...(start ? { startsFrom: start } : {}),
    });
    if ('conflict' in outcome) {
      res.status(409).json({
        error: 'idempotency_key_reused',
        message: 'This Idempotency-Key was already used to create a different project',
      });
      return;
    }
    if (outcome.replayed) res.set('Idempotent-Replayed', 'true');
    res.json({ project: outcome.project });
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json(validationFailed(error));
      return;
    }
    console.error('Run it again error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

const WordsSchema = z.strictObject({ note: z.string().nullable(), senderName: z.string().nullable() });
const NOT_A_DRAFT = {
  error: 'not_a_draft',
  message: 'This project already has its event or funding set up, or is no longer a draft, so what it started from is kept as a record',
} as const;
const WORDS_REFUSED = {
  names_recipient: 'A message for everyone cannot name one of the recipients on this draft. Change it, or leave it out.',
  private_detail: 'A message or a signature can hold plain words only: no number, address, link or payment reference. Change it, or leave it out.',
  too_long: 'A message can be up to 500 characters and a signature up to 60.',
} as const;

/**
 * The host edits the message and the signature of their draft's start, or drops them. Nothing else of the start
 * can be changed here, and the words pass the rule and the schema that carried words pass.
 */
router.patch('/projects/:id/run-again', requireAuth, async (req: Request, res: Response) => {
  try {
    const body = WordsSchema.parse(req.body ?? {});
    const wallet = req.auth?.wallet;
    const draft = wallet
      ? await prisma.project.findFirst({
          where: { id: req.params.id, ownerWallet: wallet },
          select: { status: true, startsFrom: true, qrEvent: { select: { id: true } }, recipients: { select: { name: true, email: true, wallet: true } } },
        })
      : null;
    if (!wallet || !draft) {
      res.status(404).json(NOT_FOUND);
      return;
    }
    if (draft.status !== 'DRAFT' || draft.qrEvent) {
      res.status(409).json(NOT_A_DRAFT);
      return;
    }
    const stored = startsFromSchema.safeParse(draft.startsFrom);
    if (!stored.success) {
      res.status(409).json({ error: 'no_start', message: 'This draft was not started from an earlier project, so it has no message to edit here' });
      return;
    }
    const note = body.note?.trim() || null;
    const senderName = body.senderName?.trim() || null;
    const refusal = [note, senderName].map((text) => (text ? whyNotReusable(text, draft.recipients) : null)).find(Boolean);
    const edited = startsFromSchema.safeParse({ ...stored.data, note, senderName, wordsLeftBehind: null });
    if (refusal || !edited.success) {
      const reason = refusal ?? 'too_long';
      res.status(400).json({ error: 'words_not_reusable', reason, message: WORDS_REFUSED[reason] });
      return;
    }
    // A start with nothing left in it is no start.
    const next = Object.values(edited.data).every((value) => value === null) ? null : edited.data;
    const written = await prisma.project.updateMany({
      where: { id: req.params.id, ownerWallet: wallet, status: 'DRAFT', qrEvent: null },
      data: { startsFrom: next ?? Prisma.DbNull },
    });
    if (written.count === 0) {
      res.status(409).json(NOT_A_DRAFT);
      return;
    }
    res.json({ startsFrom: next });
  } catch (error) {
    if (error instanceof z.ZodError) {
      res.status(400).json(validationFailed(error));
      return;
    }
    console.error('Run it again error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

/**
 * The host starts from a blank draft instead: the stored start is emptied.
 * The draft's owner only, and only while the project is a draft; afterwards
 * the start is a record and stays. Nothing else of the row is changed.
 */
router.delete('/projects/:id/run-again', requireAuth, async (req: Request, res: Response) => {
  try {
    const wallet = req.auth?.wallet;
    const project = wallet ? await prisma.project.findFirst({ where: { id: req.params.id, ownerWallet: wallet }, select: { id: true } }) : null;
    if (!wallet || !project) {
      res.status(404).json(NOT_FOUND);
      return;
    }
    const cleared = await prisma.project.updateMany({
      where: { id: req.params.id, ownerWallet: wallet, status: 'DRAFT' },
      data: { startsFrom: Prisma.DbNull },
    });
    if (cleared.count === 0) {
      res.status(409).json({ error: 'not_a_draft', message: 'This project is no longer a draft, so the record of what it started from is kept' });
      return;
    }
    res.json({ cleared: true });
  } catch (error) {
    console.error('Run it again error:', failureSummary(error));
    res.status(500).json(INTERNAL_ERROR);
  }
});

export default router;
