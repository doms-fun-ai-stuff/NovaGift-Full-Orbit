import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * One request at a time for a control that moves money or sends email: `run`
 * ignores a call made while the previous one is still in flight (a double click,
 * Enter pressed twice, a tap during a re-render), and `busy` is true meanwhile so
 * the control can be disabled. The action handles its own errors; `run` never
 * rejects, so an onClick handler never leaves an unhandled rejection behind.
 */
export function useSingleFlight() {
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(async (action: () => Promise<unknown>): Promise<void> => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await action();
    } catch (err) {
      // Actions catch what they can explain; anything else is a bug, so it is logged, not lost.
      console.error('[useSingleFlight] action failed:', err instanceof Error ? err.message : err);
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }, []);

  return { busy, run };
}
