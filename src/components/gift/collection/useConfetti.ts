import { useCallback, useEffect, useRef, useState } from 'react';

export type ConfettiRun = { launch: number; shake: number };

// Seconds from the first cannon frame. Leftover foil is cosmetic, independent
// of the much shorter reveal, claim and replay timers.
export const lastSlip = 9.6;
export const fallTime = 1.85;

export function useConfetti(play: number) {
  const [run, setRun] = useState<ConfettiRun & { play: number }>();
  const [ready, setReady] = useState(false);
  const gesture = useRef<{ x: number; time: number; direction: number } | null>(null);
  const active = play && run?.play === play ? run : undefined;
  const launch = useCallback(
    (time: number) => {
      if (play) setRun({ launch: time, shake: 0, play });
    },
    [play]
  );

  useEffect(() => {
    setReady(false);
    gesture.current = null;
    if (!active) {
      setRun(undefined);
      return;
    }
    const now = performance.now();
    const expiry = active.shake || active.launch + lastSlip * 1000;
    const offer =
      !active.shake && window.setTimeout(() => setReady(true), active.launch + 1900 - now);
    const retire = window.setTimeout(() => setReady(false), expiry - now);
    const dispose = window.setTimeout(() => setRun(undefined), expiry + fallTime * 1000 - now);
    return () => {
      if (offer) clearTimeout(offer);
      clearTimeout(retire);
      clearTimeout(dispose);
    };
  }, [active]);

  const shake = () => {
    if (ready && active && !active.shake) setRun({ ...active, shake: performance.now() });
  };
  // A deliberate direction reversal, not a single swipe to look at the back.
  const drag = (x: number, time: number, down = false) => {
    if (!ready) return;
    const previous = gesture.current;
    if (down || !previous || time - previous.time > 270) {
      gesture.current = { x, time, direction: 0 };
      return;
    }
    const dx = x - previous.x;
    if (Math.abs(dx) < 24) return;
    if (previous.direction * dx < 0) shake();
    gesture.current = { x, time, direction: Math.sign(dx) };
  };
  return { launch, active, drag, shake: ready && active && !active.shake ? shake : undefined };
}
