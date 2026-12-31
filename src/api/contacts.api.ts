/** The signed-in host's private address book. Every call carries the Studio session. */
import { requestJson } from './http';

export type Contact = {
  id: string;
  displayName: string;
  email?: string | null;
  wallet?: string | null;
  tags?: string[];
  updatedAt?: string;
};
export type ContactsPage = { items: Contact[]; total: number; page: number; pageSize: number };
export type ContactInput = { displayName: string; email?: string; wallet?: string; tags?: string[] };

/** Largest page the add-recipients picker asks for. */
const CONTACTS_PAGE_SIZE = 100;

export function fetchContacts({ q = '', tag, page = 1, pageSize = CONTACTS_PAGE_SIZE }: { q?: string; tag?: string; page?: number; pageSize?: number } = {}): Promise<ContactsPage> {
  const params = new URLSearchParams({ q, page: String(page), pageSize: String(pageSize) });
  if (tag) params.set('tag', tag);
  return requestJson(`/api/contacts?${params}`, { auth: true });
}

export function saveContact(contact: ContactInput & { id?: string }): Promise<Contact> {
  const { id, ...body } = contact;
  return id
    ? requestJson(`/api/contacts/${id}`, { method: 'PUT', body, auth: true })
    : requestJson('/api/contacts', { method: 'POST', body, auth: true });
}

export function deleteContacts(ids: string[]): Promise<{ deleted: number }> {
  return requestJson(`/api/contacts?id=${ids.map(encodeURIComponent).join(',')}`, { method: 'DELETE', auth: true });
}

/** CSV with the columns name,email,wallet,tags (tags separated by |); rows already in the book are skipped. */
/** One CSV row's outcome: row is the line number in the file (the header is line 1). */
export type ImportRow = { row: number; status: 'created' | 'duplicate' | 'invalid'; name?: string; reason?: string };
export type ImportResult = { created: number; duplicates: number; invalid: number; total: number; rows: ImportRow[] };

/** Imports the valid rows and reports every row; 400 no_rows or too_many_rows when there is nothing to do. */
export async function importContacts(csv: string): Promise<ImportResult> {
  const result = await requestJson<Partial<ImportResult>>('/api/contacts/import', { method: 'POST', body: { csv }, auth: true });
  return {
    created: result.created ?? 0,
    duplicates: result.duplicates ?? 0,
    invalid: result.invalid ?? 0,
    total: result.total ?? result.created ?? 0,
    rows: Array.isArray(result.rows) ? result.rows : [],
  };
}

const FIELD_HINTS: Record<string, { label: string; hint: string }> = {
  displayName: { label: 'Full name', hint: 'enter a name of up to 100 characters.' },
  email: { label: 'Email address', hint: 'enter a valid address, such as name@example.com.' },
  wallet: { label: 'Stellar wallet address', hint: 'enter a public key that starts with G and is 56 characters long.' },
  tags: { label: 'Tags', hint: 'use short words without commas.' },
};

/** A refused save as one sentence naming the field (validation_failed carries the field in details). */
export function contactSaveError(error: unknown, fallback: string): { field?: string; message: string } {
  const body = (error as { code?: string; details?: { details?: Array<{ path?: unknown[] }> } } | null) ?? {};
  if (body.code === 'validation_failed') {
    const field = body.details?.details?.find((issue) => typeof issue.path?.[0] === 'string')?.path?.[0] as string | undefined;
    const known = field ? FIELD_HINTS[field] : undefined;
    if (known && field) return { field, message: `${known.label}: ${known.hint}` };
  }
  return { message: fallback };
}
