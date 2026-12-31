import { useCallback, useMemo, useRef, useState } from 'react';

/** What a ticket action is doing: making a file (export) or emailing a ticket (invite). */
export type TicketAction = 'export' | 'invite';

/**
 * One busy state for every action that hands a ticket out, so a ticket cannot be emailed
 * while a file of it is being made, or the other way round.
 */
export type TicketLock = {
  /** The action running now, if any (to disable the other buttons). */
  holder: TicketAction | null;
  /** Takes the lock at once (not on the next render); false when another action holds it. */
  acquire: (action: TicketAction) => boolean;
  release: () => void;
};

export function useTicketLock(): TicketLock {
  const held = useRef<TicketAction | null>(null);
  const [holder, setHolder] = useState<TicketAction | null>(null);
  const acquire = useCallback((action: TicketAction) => {
    if (held.current) return false;
    held.current = action;
    setHolder(action);
    return true;
  }, []);
  const release = useCallback(() => {
    held.current = null;
    setHolder(null);
  }, []);
  return useMemo(() => ({ holder, acquire, release }), [holder, acquire, release]);
}
