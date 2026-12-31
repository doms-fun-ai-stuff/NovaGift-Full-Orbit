import { useState } from 'react';
import { leathers } from '../passModel';
import { cloverPlate, imprintFit, pocketSizes } from './pocket';

export function ImprintDetail({ leather }: { leather: number }) {
  const [angled, setAngled] = useState(false);
  const [, , w, h] = pocketSizes[leather];
  const { centre, unit } = imprintFit(leather, w, h);
  const name = leathers[leather];
  // The die includes projected sidewalls. Tilt the supporting leather plane
  // by the same amount and never copy ticket data into the close-up.
  const tilt = ((angled ? 46 : 12) * Math.PI) / 180;
  return (
    <>
      <svg
        className="pw-closeup"
        role="img"
        aria-label={`Raised ivory clover with gold rim and rainbow NovaGift lettering on ${name} leather, ${angled ? 'angled' : 'front'} view`}
        viewBox={angled ? '-216 -144 432 288' : '-252 -168 504 336'}
      >
        <g
          transform={`rotate(${angled ? 22.35 : 0}) scale(1 ${Math.cos(tilt)}) translate(0 ${angled ? 6 : 0})`}
        >
          <image
            href={`/pass-art/front${leather}.webp`}
            x={-w / (2 * unit)}
            y={-centre / unit}
            width={w / unit}
            height={h / unit}
            preserveAspectRatio="none"
          />
          <image href={`/pass-art/clover-${angled ? 'angle' : 'detail'}.webp`} {...cloverPlate} />
        </g>
      </svg>
      <div className="pw-row">
        <strong>{name}</strong>
        <div className="pw-imprints" role="group" aria-label="Viewing angle">
          <button aria-pressed={!angled} onClick={() => setAngled(false)}>
            Front
          </button>
          <button aria-pressed={angled} onClick={() => setAngled(true)}>
            Angle
          </button>
        </div>
      </div>
    </>
  );
}
