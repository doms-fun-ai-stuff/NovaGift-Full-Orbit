/**
 * What a draft made by Run it again starts from, for the Studio pages. It is
 * stored with the draft on the server (the project's `startsFrom`) and comes
 * back with every read of the project, so it is the same on every device.
 * Nothing about it is kept in this browser.
 *
 * The pages use it only while the draft has nothing set up: no event (QR) and
 * no funding ledger (Standard). After that the event or the ledger holds the
 * look and the message, and the stored start is a record the pages leave alone.
 */
import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { editStartWords, startBlank, type StartsFrom, type StartWords } from '@/api/runAgain.api';
import type { GiftDesign } from '@/api/standard.api';
import { readDraft } from '@/components/gift/useDesign';
import type { Presentation, SkinId } from '@/lib/presentation';

/** The parts of a project this module reads. */
type DraftLike = { id: string; status: string; qrEvent?: unknown; funding?: unknown; startsFrom?: unknown };

const REASONS = ['not_to_several', 'names_recipient', 'private_detail'] as const;
const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

/** The stored start as the pages use it: a value that is not what it should be is read as absent, an empty start as none. */
function checked(stored: unknown): StartsFrom | null {
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
  const s = stored as Record<string, unknown>;
  const start: StartsFrom = {
    // The earlier look in the edition a new gift is issued in today: the server stores no other on a new gift.
    presentation: readDraft(s.presentation) ?? null,
    note: text(s.note),
    senderName: text(s.senderName),
    suggestedAmount: text(s.suggestedAmount),
    suggestedCount: typeof s.suggestedCount === 'number' && Number.isInteger(s.suggestedCount) && s.suggestedCount > 0 ? s.suggestedCount : null,
    wordsLeftBehind: REASONS.find((reason) => reason === s.wordsLeftBehind) ?? null,
  };
  return Object.values(start).some((value) => value !== null) ? start : null;
}

/** A draft nothing was set up on yet: no event, no funding ledger. Only such a draft still uses its start. */
const untouched = (project: DraftLike) => project.status === 'DRAFT' && !project.qrEvent && !project.funding;

/** What this draft starts from, while nothing was set up on it. */
export function carriedFor(project: DraftLike | null | undefined): StartsFrom | null {
  return project && untouched(project) ? checked(project.startsFrom) : null;
}

/**
 * For a project page: what the draft starts from, a way to drop it, and a way to change its words. Each
 * asks the server first and then shows the project as the server stored it; when the server refuses,
 * the promise rejects with words for the host and the draft stays as it was.
 */
export function useCarried(project: DraftLike | null | undefined): {
  carried: StartsFrom | null;
  forget: () => Promise<void>;
  saveWords: (words: StartWords) => Promise<void>;
} {
  const queryClient = useQueryClient();
  const id = project?.id;
  const forget = useCallback(async () => {
    if (!id) return;
    await startBlank(id);
    queryClient.setQueryData<DraftLike>(['project', id], (shown) => (shown ? { ...shown, startsFrom: null } : shown));
  }, [id, queryClient]);
  const saveWords = useCallback(
    async (words: StartWords) => {
      if (!id) return;
      const { startsFrom } = await editStartWords(id, words);
      queryClient.setQueryData<DraftLike>(['project', id], (shown) => (shown ? { ...shown, startsFrom } : shown));
    },
    [id, queryClient],
  );
  return { carried: carriedFor(project), forget, saveWords };
}

/** The values the event wizard starts from: how many gifts, how much each, and the ticket design. */
export type WizardSuggestion = { poolSize: number; perClaimAmount: string; skin?: SkinId; presentation?: Presentation };

export function wizardSuggestion(carried: StartsFrom | null): WizardSuggestion | null {
  if (!carried?.suggestedAmount || !carried.suggestedCount) return null;
  const design = carried.presentation;
  return {
    poolSize: carried.suggestedCount,
    perClaimAmount: carried.suggestedAmount,
    skin: design?.skin,
    // An original design is its finish; one of the collection is more than that, and is carried whole.
    ...(design && design.assetVersion !== 1 ? { presentation: design } : {}),
  };
}

/** What Prepare funding sends for a Standard draft: the look and the words that were carried. Nothing when there are none. */
export function carriedDesign(carried: StartsFrom | null): GiftDesign {
  if (!carried) return {};
  return {
    ...(carried.presentation ? { presentation: carried.presentation } : {}),
    ...(carried.note ? { note: carried.note } : {}),
    ...(carried.senderName ? { senderName: carried.senderName } : {}),
  };
}
