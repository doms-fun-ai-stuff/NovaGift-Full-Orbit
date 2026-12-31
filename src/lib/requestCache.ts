import type { QueryClient } from '@tanstack/react-query';

/**
 * "Clear cached data" in Settings: forgets the answers this tab has read from the server and reads again what is on
 * screen. Only that. A request still on its way is left to whoever asked for it, payments being sent (the mutation
 * cache) are not touched, and nothing stored in the browser is: drafts, reply keys, pending payments, preferences
 * and the wallet's session all live there.
 */
export function clearRequestCache(client: QueryClient): void {
  client.removeQueries({ type: 'inactive', fetchStatus: 'idle' });
  void client.refetchQueries({ type: 'active' });
}
