/**
 * Run it again: makes a new draft from a project the host ran before. The server
 * decides what the draft starts from (server/src/lib/run-again.ts) and stores it
 * with the draft, in the project's `startsFrom`; every read of the project
 * returns it to its owner. The draft itself is an ordinary draft with nothing set up.
 */
import type { Presentation } from '@/lib/presentation';
import type { ProjectKind } from './projects.api';
import { requestJson } from './http';

/** What a draft starts from, as the server stores it. The amount and the count are suggestions the host reviews. */
export type StartsFrom = {
  presentation: Presentation | null;
  /** A message the earlier project sent to several people and that named none of them. */
  note: string | null;
  senderName: string | null;
  /** Decimal XLM for one gift, when every earlier gift had the same amount. */
  suggestedAmount: string | null;
  suggestedCount: number | null;
  /** Why an earlier message or signature was not copied, when one was left behind. */
  wordsLeftBehind: 'not_to_several' | 'names_recipient' | 'private_detail' | null;
};

export type RunAgainResult = {
  project: { id: string; name: string; kind: ProjectKind; ownerWallet: string | null; startsFrom: StartsFrom | null };
};

const MESSAGES: Record<string, string> = {
  project_not_found: 'This project was not found for the wallet you are signed in with, so no draft was made.',
  idempotency_key_reused: 'A draft was already made from this press, under the first name you entered. Close this and open it from Projects.',
};

/**
 * Makes the draft, under the name the host typed. The same key always answers with
 * the same draft, so a retry after a lost answer never makes a second one.
 */
export function runProjectAgain(projectId: string, name: string, idempotencyKey: string): Promise<RunAgainResult> {
  return requestJson(`/api/qr/projects/${encodeURIComponent(projectId)}/run-again`, {
    method: 'POST',
    body: { name },
    headers: { 'Idempotency-Key': idempotencyKey },
    auth: true,
    messages: MESSAGES,
  });
}

/** The host starts from a blank draft instead: the server empties what the draft starts from (owner only, drafts only). */
export function startBlank(projectId: string): Promise<{ cleared: true }> {
  return requestJson(`/api/qr/projects/${encodeURIComponent(projectId)}/run-again`, {
    method: 'DELETE',
    auth: true,
    messages: {
      project_not_found: 'This draft was not found for the wallet you are signed in with.',
      not_a_draft: 'This project is no longer a draft, so the record of what it started from is kept.',
    },
  });
}

/** The words a host may edit on a draft: its message and its signature. Null (or empty) leaves one out. */
export type StartWords = { note: string | null; senderName: string | null };

/**
 * The host edits the message and signature a draft starts from, or leaves them out. The server stores them only when
 * they pass the rule carried words pass (plain words that name nobody on the draft's list) and answers the stored
 * start; a refusal carries the server's own sentence for the host.
 */
export function editStartWords(projectId: string, words: StartWords): Promise<{ startsFrom: StartsFrom | null }> {
  return requestJson(`/api/qr/projects/${encodeURIComponent(projectId)}/run-again`, {
    method: 'PATCH',
    body: words,
    auth: true,
    messages: { project_not_found: 'This draft was not found for the wallet you are signed in with.' },
  });
}
