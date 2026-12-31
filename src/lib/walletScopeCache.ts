import type { QueryClient } from '@tanstack/react-query';

/**
 * Requests that belong to the guest's pages (an emailed gift link, a QR ticket), by the first part of their key.
 * They are answered for the link or the ticket itself, never for a wallet session, so a wallet change has nothing
 * of the previous wallet to remove from them.
 */
const GUEST_QUERIES = new Set<unknown>(['claim-pass', 'qr-ticket']);

/**
 * Another wallet (or none) took over this tab: nothing cached for the previous one may be shown or filled in
 * late. Every request is dropped (and cancelled if still on its way) except the guest's own, whose pages stay
 * mounted across the change (see App.tsx).
 */
export function dropWalletQueries(client: QueryClient): void {
  client.removeQueries({ predicate: (query) => !GUEST_QUERIES.has(query.queryKey[0]) });
  client.getMutationCache().clear();
}
