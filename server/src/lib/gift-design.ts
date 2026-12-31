/**
 * The personal touch a STANDARD gift carries: the look the sender chose, a short
 * note and an optional display name. They live in the project's DIRECT ledger
 * row metadata (QrEvent.metadata), where the pass lookup already reads a QR
 * event's look, so a gift and a ticket are shown the same way.
 */
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { newPresentationSchema, storedPresentationSchema, type Presentation } from '../shared/presentation.js';
import { isValidTimeZone } from './timezone.js';

export const GIFT_NOTE_MAX = 500;
export const SENDER_NAME_MAX = 60;

/** What POST /projects/:id/standard/prepare accepts; an omitted field keeps the stored one, "" removes it. */
export const GiftDesignSchema = z.object({
  presentation: newPresentationSchema.optional(),
  note: z.string().trim().max(GIFT_NOTE_MAX).optional(),
  senderName: z.string().trim().max(SENDER_NAME_MAX).optional(),
  /** The sender's IANA time zone, so the gift email shows times as the sender saw them. */
  timeZone: z
    .string()
    .trim()
    .max(64)
    .refine((zone) => zone === '' || isValidTimeZone(zone), 'Use an IANA time zone such as America/New_York')
    .optional(),
});
export type GiftDesign = z.infer<typeof GiftDesignSchema>;

/**
 * The ledger metadata with this design applied, or null when nothing would
 * change (so an unchanged repeat writes nothing).
 */
export function withGiftDesign(stored: Prisma.JsonValue | null | undefined, design: GiftDesign): Prisma.JsonObject | null {
  const before = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Prisma.JsonObject) : {};
  const next: Prisma.JsonObject = { ...before };
  if (design.presentation) next.presentation = design.presentation as unknown as Prisma.JsonObject;
  for (const key of ['note', 'senderName', 'timeZone'] as const) {
    const value = design[key];
    if (value === undefined) continue;
    if (value) next[key] = value;
    else delete next[key];
  }
  return JSON.stringify(next) === JSON.stringify(before) ? null : next;
}

/** The sender's note and display name stored with a gift (null for a QR event, or when none was given). */
export function giftWords(metadata: unknown): { note: string | null; senderName: string | null } {
  const m = (metadata && typeof metadata === 'object' ? metadata : {}) as { note?: unknown; senderName?: unknown };
  return {
    note: typeof m.note === 'string' && m.note ? m.note : null,
    senderName: typeof m.senderName === 'string' && m.senderName ? m.senderName : null,
  };
}

/** The look stored on the ledger row, or null when the sender chose none (readers fall back to the default). */
export function storedPresentation(metadata: unknown): Presentation | null {
  const parsed = storedPresentationSchema.safeParse((metadata as { presentation?: unknown } | null)?.presentation);
  return parsed.success ? parsed.data : null;
}

/** The sender's time zone stored with a gift, or null (emails then show UTC). */
export function giftTimeZone(metadata: unknown): string | null {
  const zone = (metadata && typeof metadata === 'object' ? (metadata as { timeZone?: unknown }).timeZone : null) ?? null;
  return typeof zone === 'string' && zone ? zone : null;
}
