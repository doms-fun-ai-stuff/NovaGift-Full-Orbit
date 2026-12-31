import { useLayoutEffect, useRef, useState } from 'react';
import { identityGeneration, identitySession } from '@/lib/identitySession';
import { getSessionToken, sessionGeneration } from '@/lib/session';
import { walletScopeNow } from '@/lib/walletScope';

const scope = () => `${walletScopeNow()}:${sessionGeneration()}`;

// Keep feedback above the session-keyed views. An expiry can unmount the
// button before approval returns, and renewal always remounts the book.
export function useWalletRecheck<T = undefined>(generation: string) {
  const [late, setLate] = useState('');
  const [unchecked, setUnchecked] = useState('');
  const handoff = useRef<{ generation: string; draft: T } | undefined>(undefined);
  useLayoutEffect(() => {
    // The new book has consumed its initial state. Nothing survives a later switch.
    handoff.current = undefined;
  }, [generation]);

  const message = late === scope() && !getSessionToken()
    ? 'Your session ended before approval arrived. Please sign in again.'
    : unchecked === generation
      ? 'We still couldn’t read the ledger. You’re signed in and can check again later.'
      : null;

  return {
    message,
    late: () => setLate(scope()),
    renewed: (draft: T) => {
      const next = identityGeneration();
      handoff.current = { generation: next, draft };
      if (identitySession()?.accountStatus === 'not checked') setUnchecked(next);
    },
    initialDraft: () => handoff.current?.generation === generation ? handoff.current.draft : undefined,
  };
}
