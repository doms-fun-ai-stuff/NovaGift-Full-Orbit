/** A STANDARD project's recipients (owner only). */
import { requestJson } from './http';

export type RecipientInput = { name: string; email: string; amount: string; wallet?: string };

// The API refuses unknown fields, so only these four are ever sent.
const fieldsOf = <T extends Partial<RecipientInput>>({ name, email, amount, wallet }: T) => ({
  name,
  email,
  amount,
  ...(wallet ? { wallet } : {}),
});

export function addRecipients(projectId: string, recipients: RecipientInput[]): Promise<{ created: number }> {
  return requestJson('/api/recipients/bulk', {
    method: 'POST',
    body: { projectId, recipients: recipients.map(fieldsOf) },
    auth: true,
  });
}

/** Changes only the fields given: the server leaves the others as they are, whoever changed them last. */
export function updateRecipient(id: string, changes: Partial<RecipientInput>): Promise<unknown> {
  return requestJson(`/api/recipients/${id}`, { method: 'PATCH', body: fieldsOf(changes), auth: true });
}

export function removeRecipient(id: string): Promise<unknown> {
  return requestJson(`/api/recipients/${id}`, { method: 'DELETE', auth: true });
}
