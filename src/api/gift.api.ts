/**
 * The personal gift sent from the front page: a one-recipient STANDARD project.
 * Everything after creation reuses the STANDARD project and funding clients.
 */
import { requestJson } from './http';

export type CreatedProject = { id: string; ownerWallet: string | null };

const MESSAGES: Record<string, string> = {
  idempotency_key_reused:
    'This gift was started before with another amount or recipient, and that one may already be paid. Look for it under Studio projects first. To send a new gift, press Start over.',
};

/**
 * Creates the gift's project. The same idempotency key always returns the same
 * project for as long as it exists, so a retry after a lost answer never creates a second one, however late.
 */
export async function createGiftProject(input: { name: string; budget: string; idempotencyKey: string }): Promise<CreatedProject> {
  const { project } = await requestJson<{ project: CreatedProject }>('/api/qr/projects', {
    method: 'POST',
    body: { name: input.name, assetCode: 'XLM', budget: input.budget, idempotencyKey: input.idempotencyKey },
    auth: true,
    messages: MESSAGES,
  });
  return project;
}

/** Deletes the gift's project while nothing was funded or sent (409 project_not_deletable otherwise). */
export { deleteDraftProject as deleteGiftProject } from './drafts.api';
