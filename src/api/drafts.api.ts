/**
 * Deleting and editing a project that is still a draft (nothing funded, paid,
 * used or sent). The New Project wizard uses them so a failed creation never
 * leaves a stray project behind and a retry can change the draft's name or budget.
 */
import { errorCode, errorText, requestJson } from './http';

const DRAFT_MESSAGES: Record<string, string> = {
  project_not_deletable: 'This project has already started (funded, paid or sent), so it cannot be deleted.',
  project_not_editable: 'This project has already started (funded, paid or sent), so its name and budget cannot change.',
  budget_exceeded: 'The budget would be smaller than the gifts already planned. Raise it, or lower the gift count or amount.',
  // DELETE first scans Stellar for a payment with the project's memo and refuses when it cannot.
  horizon_unavailable: 'NovaGift could not check Stellar for a payment to this project, so it was kept. Try again in a minute.',
};

/**
 * Why the server kept a project it was asked to delete, in words for the host.
 * `funded`: the check before deleting found and recorded a deposit, which can
 * be a part of the amount. The caller reads the funding again; that says how
 * much was paid, these words do not.
 */
export function deleteRefusal(error: unknown): { funded: boolean; message: string } {
  const code = errorCode(error);
  const reason = (error as { details?: { reason?: unknown } } | null)?.details?.reason;
  if (code === 'scan_throttled') {
    const seconds = (error as { details?: { retryAfterSeconds?: unknown } } | null)?.details?.retryAfterSeconds;
    const wait = typeof seconds === 'number' && seconds > 0 ? Math.ceil(seconds) : 15;
    return { funded: false, message: `It was checked for a payment a moment ago, so it was kept. Try again in ${wait} seconds.` };
  }
  if (code === 'horizon_unavailable') {
    return { funded: false, message: 'It was kept because NovaGift could not check Stellar for a payment to it. Try again in a minute.' };
  }
  if (code === 'project_not_deletable') {
    if (reason === 'funded') return { funded: true, message: 'A payment for it was found and recorded, so it was kept.' };
    if (reason === 'deposit_found') {
      return { funded: false, message: "A payment with its memo is on Stellar but cannot be counted (it came from another wallet), so it was kept." };
    }
    if (reason === 'deposits_unverified') {
      return { funded: false, message: "It was kept because NovaGift could not read Stellar's history far enough back to be sure no payment was made." };
    }
    // A payment the server prepared and reserved for it has not been settled yet: it can still arrive.
    if (reason === 'payment_in_progress') {
      return { funded: false, message: 'A payment for it may still be on its way, so it was kept. Try again in a few minutes.' };
    }
    // A payment prepared for it reached the ledger (it was verified, or it failed there and its fee was charged).
    if (reason === 'has_money_history') {
      return { funded: false, message: 'A payment for it reached Stellar, so it is kept.' };
    }
    return { funded: false, message: 'It has already started (funded, paid or sent), so it was kept.' };
  }
  return { funded: false, message: errorText(error) };
}

/**
 * Removes an unfunded draft (owner only). 409 project_not_deletable when it has started. A project that the server says
 * is not there counts as removed: the answer to an earlier try was lost.
 */
export async function deleteDraftProject(projectId: string): Promise<{ deleted: true; projectId: string }> {
  try {
    return await requestJson(`/api/qr/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE', auth: true, messages: DRAFT_MESSAGES });
  } catch (error) {
    if (errorCode(error) === 'project_not_found') return { deleted: true, projectId };
    throw error;
  }
}

/** Renames a draft or changes its budget (owner only). */
export function updateDraftProject(projectId: string, changes: { name?: string; budget?: string }): Promise<{ project: { id: string } }> {
  return requestJson(`/api/qr/projects/${encodeURIComponent(projectId)}`, {
    method: 'PATCH',
    body: changes,
    auth: true,
    messages: DRAFT_MESSAGES,
  });
}

