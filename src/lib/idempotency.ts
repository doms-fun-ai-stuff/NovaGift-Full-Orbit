/**
 * A fresh key for the server's Idempotency-Key check (8 to 128 safe characters):
 * repeating a creation with the same key returns the same record instead of a second one.
 */
export function newIdempotencyKey(prefix: string): string {
  const random =
    globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${random}`;
}
