import { buildAuthError } from '@/lib/api/projects';
import { ApiError } from '@/lib/api/errors';
import { differentNetwork, identityGeneration, identitySession } from '@/lib/identitySession';
import { getSessionToken } from '@/lib/session';
import { isValidStellarAddress } from '@/lib/stellarAddress';
import { saveContact, type Contact, type ContactInput } from './contacts.api';
import { requestJson } from './http';

export type NameMatch = { name: string; wallet: string; network: string };
export type NameOwner = {
  wallet: string;
  network: string;
  profile: { name: string; discoverable: boolean } | null;
};
export type BookContact = Contact & {
  network?: string;
  ownerWallet?: string | null;
  label?: 'email only' | 'pending activation' | 'active' | 'verified' | 'not checked';
  name?: string;
  /** The username this contact was saved with now belongs to another wallet. */
  nameMoved?: true;
  ageSeconds?: number | null;
};

// Record the server's age once, when the book receives a list, save or check.
// Remounting a label must never start its lifetime over.
export type ContactSnapshot = BookContact & { checkedAt?: number };
export function contactSnapshot(row: BookContact): ContactSnapshot {
  const age = row.label === 'not checked' ? null : row.ageSeconds;
  const checkedAt = typeof age === 'number' && Number.isFinite(age) && age >= 0
    ? Date.now() - age * 1000 : undefined;
  return { ...row, checkedAt };
}

export const validName = (name: string) => /^[A-Za-z0-9_]{2,24}$/.test(name);

const mismatch = () => new Error('The wallet, name or network could not be confirmed. Please check again.');

async function checked<T extends { network?: string }>(request: () => Promise<T>, owner = false) {
  const session = identitySession();
  if (!session) throw mismatch();
  const generation = identityGeneration();
  const sent = getSessionToken();
  const result = await request();
  if (generation !== identityGeneration() || sent !== getSessionToken() || result.network !== session.network ||
      (owner && (!('wallet' in result) || result.wallet !== session.wallet))) throw mismatch();
  return result;
}

// Cache only a negative capability, never the owner's profile.
let disabledFor: string | undefined;
export async function fetchNameOwner(signal?: AbortSignal): Promise<NameOwner | null> {
  const generation = identityGeneration();
  if (disabledFor === generation) return null;
  try {
    return await checked(() => requestJson<NameOwner>('/api/names/me', { auth: true, signal }), true);
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 404)) throw error;
    if (!signal?.aborted && generation === identityGeneration()) disabledFor = generation;
    return null;
  }
}

export function reserveName(name: string, signal?: AbortSignal) {
  return checked(() => requestJson<NameOwner>('/api/names/me', {
    auth: true, method: 'POST', body: { name }, signal,
  }), true);
}

export function setNameVisibility(discoverable: boolean, signal?: AbortSignal) {
  return checked(() => requestJson<NameOwner>('/api/names/visibility', {
    auth: true, method: 'PUT', body: { discoverable }, signal,
  }), true);
}

/** A preview only. A gift must resolve the displayed tuple again on the server before its first hold. */
export async function lookupName(name: string, signal?: AbortSignal): Promise<NameMatch> {
  const result = await checked(() => requestJson<NameMatch>('/api/names/lookup', {
    auth: true, method: 'POST', body: { name }, signal,
  }));
  if (!validName(name) || !validName(result.name) || result.name.toLowerCase() !== name.toLowerCase() || !isValidStellarAddress(result.wallet)) throw mismatch();
  return result;
}

export async function saveNamedContact(input: Omit<ContactInput, 'wallet'>, match: NameMatch) {
  if (match.network !== identitySession()?.network) throw mismatch();
  const contact = { ...input, name: match.name, wallet: match.wallet };
  const saved = await checked<BookContact>(() => saveContact(contact));
  checkContactOwner(saved);
  return saved;
}

export function checkContactOwner(contact: BookContact) {
  const session = identitySession();
  if ((contact.ownerWallet && contact.ownerWallet !== session?.wallet) ||
      ((contact.label || contact.network !== undefined) && contact.network !== session?.network)) {
    throw new Error('This contact belongs to a different wallet or network. Please sign in again.');
  }
}

/** Unlike the shared recipient picker, this page cancels reads on filter and session changes. */
export async function readContactPage(
  { q, tag, page = 1 }: { q: string; tag?: string; page?: number },
  signal: AbortSignal,
) {
  if (differentNetwork()) throw buildAuthError('Sign in on Testnet to continue.');
  const params = new URLSearchParams({ q, page: String(page), pageSize: '20' });
  if (tag) params.set('tag', tag);
  const generation = identityGeneration();
  const sent = getSessionToken();
  const result = await requestJson<{ items: BookContact[]; total: number; book?: { total: number; vip: number; team: number } }>(`/api/contacts?${params}`, { auth: true, signal });
  if (signal.aborted || generation !== identityGeneration() || sent !== getSessionToken()) {
    throw buildAuthError('Please sign in again.');
  }
  result.items.forEach(checkContactOwner);
  return result;
}


export async function refreshContact(contact: BookContact, signal: AbortSignal) {
  const result = await checked(() => requestJson<BookContact>(`/api/contacts/${encodeURIComponent(contact.id)}/check`, {
    auth: true, method: 'POST', signal,
    messages: { contact_changed: 'This contact has changed. Reload your contacts and try again.' },
  }));
  checkContactOwner(result);
  if (signal.aborted || result.id !== contact.id || result.wallet !== contact.wallet) {
    throw new Error('This contact has changed. Reload your contacts and try again.');
  }
  return result;
}
