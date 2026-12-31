import { useEffect, useRef } from 'react';
import { drawBurst } from './cannon';
import barrel from './party-cannon.webp?inline';
import { confettiMs } from './stageModel';
import '../celebration.css';
import './stage.css';

// The confetti of editions 3 to 5: a cannon drawn on a canvas over the stage. Gifts of editions 1 and 2
// keep the burst they were issued with (../Celebration.tsx).
export default function Confetti({ onLaunch }: { onLaunch: (now: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const cannon = new Image();
    cannon.src = barrel;
    let frame = 0;
    let start: number | undefined;
    const paint = (now: number) => {
      if (start === undefined) {
        start = now;
        onLaunch(now);
      }
      const elapsed = now - start;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (w && h) {
        const width = Math.round(dpr * w),
          height = Math.round(dpr * h);
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width;
          canvas.height = height;
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
        drawBurst(ctx, cannon, elapsed / 1000, w, h);
      }
      if (elapsed < confettiMs) frame = requestAnimationFrame(paint);
    };
    frame = requestAnimationFrame(paint);
    return () => cancelAnimationFrame(frame);
  }, [onLaunch]);
  return (
    <div className="nv-burst confetti" data-effect="confetti" aria-hidden="true">
      <canvas ref={ref} />
    </div>
  );
}