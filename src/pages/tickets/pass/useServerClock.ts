import { useCallback, useEffect, useReducer, useState } from 'react';
import type { GuestEvent } from '@/api/tickets';
import { instant } from '../../../../server/src/shared/eventTime';
import { nextBoundary } from './passPhase';

const TICK = 15_000;

/** Samples are independent of ticket state. A timer never replaces a ticket
 * object or dismisses a sheet. Call now() again in time-sensitive handlers. */
export function useServerClock(event: GuestEvent | undefined, onBoundary: () => void) {
  const [anchor, setAnchor] = useState<{ time: number; received: number }>();
  const [, repaint] = useReducer((n) => n + 1, 0);
  const sample = useCallback((serverTime: string) => {
    const time = instant(serverTime);
    if (!Number.isFinite(time)) return;
    const received = performance.now();
    // A repeated or older snapshot cannot reopen a deadline we already passed.
    setAnchor((previous) =>
      previous && time <= previous.time + (received - previous.received)
        ? previous
        : { time, received }
    );
  }, []);
  const now = useCallback(
    () => (anchor ? anchor.time + (performance.now() - anchor.received) : NaN),
    [anchor]
  );

  useEffect(() => {
    if (!event || !anchor || event.status !== 'OPEN') return;
    let timer: number;
    function arm(current: GuestEvent) {
      const time = now();
      if (time >= instant(current.endsAt)) return;
      const boundary = nextBoundary(current, time, time + TICK);
      timer = window.setTimeout(
        () => {
          repaint();
          if (now() >= boundary) onBoundary();
          arm(current);
        },
        Math.min(TICK, Math.max(1, Math.ceil(boundary - time)))
      );
    }
    arm(event);
    window.addEventListener('focus', repaint);
    window.addEventListener('pageshow', repaint);
    document.addEventListener('visibilitychange', repaint);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', repaint);
      window.removeEventListener('pageshow', repaint);
      document.removeEventListener('visibilitychange', repaint);
    };
  }, [anchor, event, now, onBoundary]);

  return { now, sample };
}
