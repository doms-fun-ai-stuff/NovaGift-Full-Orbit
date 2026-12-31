/**
 * Ticket only credentials. Three separate kinds, never interchangeable:
 *
 * - invite: a one-time link secret (/ticket#<invite>), 256 random bits.
 * - session: the private guest session the invite is exchanged for, 256 random bits.
 * - entry code: the opaque value the QR code carries. It is derived from a
 *   per-ticket random salt with a server key, so it can be shown again on every
 *   view without being stored; replacing the salt rotates it and clearing the
 *   salt revokes it. It holds no name, address, URL or guest access authority.
 *
 * Only SHA-256 hashes of invites, sessions and entry codes are stored. None of
 * these values may be logged.
 */
import crypto from 'node:crypto';
import { env } from '../../config/env.js';

const TOKEN_BYTES = 32;
/** base64url of 32 bytes, unpadded. */
const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;
const ENTRY_PREFIX = 'NGT1';

/** A fresh invite or session secret. */
export function newToken(): string {
  return crypto.randomBytes(TOKEN_BYTES).toString('base64url');
}

/** Whether a value has the shape of an invite or session secret (checked before any lookup). */
export function isTokenShape(value: unknown): value is string {
  return typeof value === 'string' && TOKEN_SHAPE.test(value);
}

/** The stored form of an invite, session or entry code. */
export function hashSecret(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

export const WALLET_COOKIE = 'ng.pass.device';
export function deviceToken(cookie?: string): string | undefined {
  const value = cookie?.split(/;\s*/).find(c => c.startsWith(WALLET_COOKIE + '='))?.slice(WALLET_COOKIE.length + 1);
  return isTokenShape(value) ? value : undefined;
}
export const binding = (token: string) => hashSecret('pass-device:' + token);

let entryKey: Buffer | null = null;

/** A key used only for entry codes, separated from every other use of the server secret. */
function entryKeyBytes(): Buffer {
  if (!entryKey) {
    const secret = process.env.TICKET_ENTRY_KEY || env.POSTER_SIGNING_KEY;
    if (!secret) throw new Error('No key is configured for ticket entry codes');
    entryKey = crypto.createHmac('sha256', secret).update('novagift:ticket-entry-code:v1').digest();
  }
  return entryKey;
}

/** A fresh per-ticket salt; storing a new one rotates the entry code. */
export function newEntrySalt(): string {
  return crypto.randomBytes(16).toString('base64url');
}

/** The entry code for a ticket's current salt. */
export function entryCode(guestId: string, salt: string): string {
  const mac = crypto.createHmac('sha256', entryKeyBytes()).update(`${guestId}:${salt}`, 'utf8').digest('base64url');
  return `${ENTRY_PREFIX}${mac}`;
}

/** Salt and stored hash for a newly issued or rotated entry code. */
export function issueEntry(guestId: string): { entrySalt: string; entryCodeHash: string } {
  const entrySalt = newEntrySalt();
  return { entrySalt, entryCodeHash: hashSecret(entryCode(guestId, entrySalt)) };
}

/** Columns that revoke a ticket's entry code. */
export const REVOKED_ENTRY = { entrySalt: null, entryCodeHash: null } as const;
