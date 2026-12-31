import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchAura, type Aura, type SkinLock } from '@/api/aura.api';
import { errorText } from '@/api/http';
import { loginWithWallet } from '@/lib/auth';
import type { SkinId } from '@/lib/presentation';
import { getSessionToken, onSessionChanged, setSessionToken } from '@/lib/session';
import { sessionWallet } from '@/lib/sessionWallet';
import { isStarterSkin } from '@/store/skins';
import { useWalletStore } from '@/stores/useWalletStore';

export const AURA_QUERY_KEY = ['aura'] as const;
// Modest polling while the tab is visible; the server caches each wallet's view for 15 seconds.
const REFRESH_MS = 30_000;
// Without a session nothing is requested, so checking often for a new sign-in costs nothing.
const SESSION_CHECK_MS = 2_000;
// A mark of the session the points were last asked for with (null: none), never the session itself: it is only
// compared. A session that appears afterwards has another mark and has not been read yet.
let askedWith: number | null = null;

/** A 32-bit hash of a session token (FNV-1a): it tells one session from another, and no token can be had back from it. */
function markOf(token: string): number {
  let mark = 0x811c9dc5;
  for (let i = 0; i < token.length; i += 1) mark = Math.imul(mark ^ token.charCodeAt(i), 0x01000193);
  return mark;
}

/**
 * signed-out: no wallet, or no session for the connected wallet.
 * ready: the server's view is loaded (and kept while a background refresh fails).
 */
export type AuraStatus = 'signed-out' | 'loading' | 'error' | 'ready';

export type AuraView = {
  status: AuraStatus;
  /** The connected wallet, or null when none is connected. */
  wallet: string | null;
  /** The server's view; set only when status is 'ready'. */
  aura: Aura | null;
  error: string | null;
  /** Server decision once loaded; before that only free skins count as unlocked. */
  isUnlocked: (id: SkinId) => boolean;
  /** The server's threshold and lock state for a skin, once loaded. */
  lockOf: (id: SkinId) => SkinLock | undefined;
  /** Connects the wallet if needed, signs in, then reloads the points. */
  signIn: () => Promise<void>;
  refresh: () => Promise<void>;
};

/** null means signed out for this wallet: no session, an expired one, or one that belongs to another wallet. */
async function readAura(wallet: string): Promise<Aura | null> {
  const session = getSessionToken();
  askedWith = session ? markOf(session) : null;
  if (!session) return null;
  try {
    const aura = await fetchAura();
    return aura.wallet === wallet ? aura : null;
  } catch (error) {
    if ((error as { code?: string } | null)?.code === 'AUTH_REQUIRED') return null;
    throw error;
  }
}

/** The signed-in host's Aura Points and skin unlocks, as GET /api/aura reports them. */
export function useAura(): AuraView {
  const wallet = useWalletStore((s) => (s.connected && s.publicKey) || '');
  // Renders again the moment the session ends, wherever this is used: what was read with it is nobody's to show, also
  // when the wallet stays connected and its last answer is still held.
  const signedIn = useSyncExternalStore(onSessionChanged, sessionWallet) === wallet;
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: [...AURA_QUERY_KEY, wallet],
    queryFn: () => readAura(wallet),
    enabled: !!wallet,
    staleTime: 15_000,
    refetchOnWindowFocus: true,
    // React Query pauses intervals while the tab is hidden (refetchIntervalInBackground stays off).
    // Signed out, the quick check goes on until the points were asked for with the session there is now: the page
    // can sign in by itself, and slowing down as soon as a session existed left "Sign in" in the header for up to
    // 30 seconds. Each session is asked for once this way; whatever the answer, the modest pace follows.
    refetchInterval: (q) => {
      const session = getSessionToken();
      return q.state.data === null && (!session || markOf(session) !== askedWith) ? SESSION_CHECK_MS : REFRESH_MS;
    },
  });

  const aura = (signedIn && query.data) || null;
  let status: AuraStatus = 'signed-out';
  if (aura) status = 'ready';
  else if (signedIn && query.isPending) status = 'loading';
  else if (signedIn && query.isError) status = 'error';

  const locks = useMemo(
    () => new Map<string, SkinLock>(aura?.skins.map((skin) => [skin.id, skin])),
    [aura]
  );
  const isUnlocked = useCallback(
    (id: SkinId) => (aura ? !!locks.get(id)?.unlocked : isStarterSkin(id)),
    [aura, locks]
  );
  const lockOf = useCallback((id: SkinId) => locks.get(id), [locks]);
  const refresh = useCallback(async () => {
    // A read that started before a sign-in would answer "signed out": start a new one rather than join it.
    await queryClient.cancelQueries({ queryKey: AURA_QUERY_KEY });
    await queryClient.invalidateQueries({ queryKey: AURA_QUERY_KEY });
  }, [queryClient]);
  const signIn = useCallback(async () => {
    const { token } = await loginWithWallet();
    setSessionToken(token); // refused when the wallet changed meanwhile: the points then read as signed out
    await refresh();
  }, [refresh]);

  return {
    status,
    wallet: wallet || null,
    aura,
    error: status === 'error' ? errorText(query.error) : null,
    isUnlocked,
    lockOf,
    signIn,
    refresh,
  };
}

/**
 * Whether the current host may use a skin, for any screen that offers skins
 * (for example a skin picker). Locked until the server says otherwise, except
 * the free skins.
 */
export function useSkinUnlocked(id: SkinId): boolean {
  return useAura().isUnlocked(id);
}
