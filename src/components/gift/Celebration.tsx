import type { CSSProperties } from 'react';
import { finishes } from './finish';
import type { Presentation } from '@/lib/presentation';
import './celebration.css';

// Deterministic trajectories avoid StrictMode duplicates. Effects stay clipped
// to the stage and unmount on skip, page hide, offscreen or preference change.
export default function Celebration({ design }: { design: Presentation }) {
  const outer = finishes[design.skin];
  const inner = finishes[design.inside ?? design.skin];
  const palette =
    design.skin === 'obsidian'
      ? [outer.metal, outer.glow, '#fff5dc', '#fac568', inner.metal]
      : [
          outer.glow,
          inner.glow,
          outer.colors[2],
          inner.metal,
          '#fff',
          outer.colors[outer.colors.length - 2],
        ];
  const stars = design.celebration === 'starlight';
  return (
    <div
      aria-hidden="true"
      className={'nv-burst ' + design.celebration}
      data-effect={design.celebration}
    >
      {Array.from({ length: stars ? 31 : 64 }, (_, i) => {
        const angle = (((i * 137.508) % 360) * Math.PI) / 180;
        const radius = 24 + ((i * 73) % 30);
        return (
          <i
            key={i}
            style={
              {
                '--dx': (Math.cos(angle) * radius).toFixed(2) + 'cqw',
                '--dy': (Math.sin(angle) * radius).toFixed(2) + 'cqh',
                '--spin': (i % 2 ? -1 : 1) * (260 + ((i * 57) % 820)) + 'deg',
                '--scale': 0.55 + ((i * 19) % 11) / 10,
                color: palette[i % palette.length],
                animationDelay: ((i * 31) % (stars ? 520 : 215)) + 'ms',
              } as CSSProperties
            }
          />
        );
      })}
    </div>
  );
}
