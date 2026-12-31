import { useLayoutEffect, useRef, type PointerEvent } from 'react';
import { useMotionPreference } from '../gift/useMotionPreference';
import { cardPath, positionInFan, type DeckTransition } from './deckTransition';

type Gesture = {
  x: number;
  y: number;
  time: number;
  id: number;
  direction: number;
  width: number;
};

export function useDeckMotion(
  size: number,
  current: number,
  mode: DeckTransition,
  step: (by: number) => void
) {
  const hand = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | undefined>(undefined);
  const swiped = useRef(false);
  // The application's one motion setting (the device's reduced motion, then the choice kept under
  // nova.motion): the same one a gift's opening obeys.
  const { enabled } = useMotionPreference('recipient');
  const animations = useRef<Animation[]>([]);
  const duration = 610;

  // Avoid stale transforms after changing the group, motion setting or filter.
  function clear() {
    animations.current.forEach((animation) => animation.cancel());
    animations.current = [];
  }
  useLayoutEffect(
    () => () => {
      clear();
      gesture.current = undefined;
      swiped.current = false;
    },
    [mode, enabled, size]
  );

  function begin(target: number, direction: number, paused = false) {
    clear();
    const group = hand.current;
    if (!enabled || !group?.animate || target === current) return;
    const cards = Array.from(group.querySelectorAll<HTMLElement>('.nv-specimen'));
    const neighbour = cards.find((card) => card.dataset.position === '-1');
    if (!neighbour || !neighbour.offsetWidth) return;
    // Measure once, so the fan also meets the resting CSS positions on mobile.
    const spread =
      Math.abs(new DOMMatrix(getComputedStyle(neighbour).transform).m41) / neighbour.offsetWidth;
    const timing = { duration, easing: 'cubic-bezier(.41,.04,.39,1)' };
    cards.forEach((card, i) => {
      const from = positionInFan(i, current, size);
      const to = positionInFan(i, target, size);
      animations.current.push(
        card.animate(cardPath(mode, from, to, direction, spread, size), timing)
      );
      if (i !== current && i !== target) return;
      const enter = i === target;
      const hide = mode === 'flip' ? 0.5 : 0.24;
      const show = mode === 'flip' ? 0.5 : 0.66;
      for (const label of card.querySelectorAll<HTMLElement>('.nv-card-copy,.nv-card-no')) {
        animations.current.push(
          label.animate(
            [
              { opacity: enter ? 0 : 1 },
              { offset: hide, opacity: enter ? 0 : 1 },
              { offset: show, opacity: enter ? 1 : 0 },
              { opacity: enter ? 1 : 0 },
            ],
            timing
          )
        );
      }
    });
    if (paused) animations.current.forEach((animation) => animation.pause());
  }

  function prepare(target: number, by?: number) {
    const dir = Math.sign(by ?? positionInFan(target, current, size));
    if (swiped.current && gesture.current?.direction === dir) {
      // The user has already scrubbed the first part. Continue from that frame.
      animations.current.forEach((animation) => animation.play());
    } else begin(target, dir);
  }

  function end(e: PointerEvent<HTMLDivElement>, cancel = false) {
    const start = gesture.current;
    if (!start || e.pointerId !== start.id) return;
    const dx = e.clientX - start.x,
      dy = e.clientY - start.y;
    const flick = Math.abs(dx) > 15 && e.timeStamp - start.time < 180;
    const swipe = !cancel && Math.abs(dx) > Math.abs(dy) && (Math.abs(dx) > 36 || flick);
    // A card pulled aside and let go early slides back. That is no press, so it must not turn over too.
    swiped.current = swipe || Math.abs(dx) > 10;
    if (swipe) step(dx < 0 ? 1 : -1);
    else if (start.direction) animations.current.forEach((animation) => animation.reverse());
    gesture.current = undefined;
  }

  return {
    prepare,
    swiped,
    enabled,
    handProps: {
      ref: hand,
      onPointerDown(e: PointerEvent<HTMLDivElement>) {
        swiped.current = false;
        if (e.button || !e.isPrimary || size < 2) return;
        const front = e.currentTarget.querySelector<HTMLElement>('[data-front=true]');
        if (!front) return;
        gesture.current = {
          x: e.clientX,
          y: e.clientY,
          time: e.timeStamp,
          id: e.pointerId,
          width: front.offsetWidth,
          direction: 0,
        };
        (e.target as Element).setPointerCapture?.(e.pointerId);
      },
      onPointerMove(e: PointerEvent<HTMLDivElement>) {
        const start = gesture.current;
        if (!start || start.id !== e.pointerId || !enabled) return;
        const dx = e.clientX - start.x,
          dy = e.clientY - start.y;
        if (!start.direction && Math.abs(dx) < Math.max(6, Math.abs(dy))) return;
        const direction = dx < 0 ? 1 : -1;
        if (start.direction !== direction) {
          start.direction = direction;
          begin((current + size + direction) % size, direction, true);
        }
        const t = Math.min(0.94, Math.abs(dx) / Math.max(1, start.width));
        animations.current.forEach((animation) => {
          animation.currentTime = duration * t;
        });
      },
      onPointerUp(e: PointerEvent<HTMLDivElement>) {
        end(e);
      },
      onPointerCancel(e: PointerEvent<HTMLDivElement>) {
        end(e, true);
      },
      onLostPointerCapture(e: PointerEvent<HTMLDivElement>) {
        end(e, true);
      },
    },
  };
}
