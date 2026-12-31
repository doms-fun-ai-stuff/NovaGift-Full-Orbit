import type { Presentation, SkinId } from '@/lib/presentation';
import { finishes } from './finish';
import { checks, presentPoster, waxStamp } from './wrapping';

// The poster, swatches and WebGL maps all use this small vector plate. Only
// shipped palette values enter SVG, never message text, URLs or wallet data.
export type Plate = 'pocket' | 'flap' | 'seal' | 'back' | 'note' | 'lining' | 'sealed' | 'wrap';
const flap = 'M2 29Q2 2 32 2H928Q958 2 958 29L522 333Q480 362 438 333Z';
const pocket = 'M2 30L454 343Q480 360 506 343L958 30V570Q958 598 928 598H32Q2 598 2 570Z';
const fold = 'M3 575L424 289Q480 249 536 289L957 575Q955 598 928 598H32Q5 598 3 575Z';
const nova =
  'M0-57Q4-6 49 0Q5 5 0 57Q-4 6-49 0Q-5-6 0-57M-27-29L-8-17-16-10ZM27 29L8 17 16 10ZM-27 29L-8 17-16 10ZM27-29L8-17 16-10Z';
const rect = '<rect x="2" y="2" width="956" height="596" rx="24"/>';
const series = (count: number, draw: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => draw(i)).join('');

function gradient(id: string, stops: string[], direction: string) {
  return `<linearGradient id="${id}" ${direction}>${stops
    .map((s, i) => `<stop offset="${(i / (stops.length - 1)).toFixed(3)}" stop-color="${s}"/>`)
    .join('')}</linearGradient>`;
}

function engraving(id: SkinId, dark: boolean) {
  const { metal, ink } = finishes[id];
  const line = dark ? ink : metal;
  const waves = series(
    19,
    (i) => `M-10 ${372 + i * 9} Q274 ${656 - i * 19} 460 ${466 + i * 12} T980 ${440 - i * 9}`
  );
  const ribbons = series(
    15,
    (i) => `M-40 ${70 + i * 11} C270 ${240 - i * 10} 504 ${-80 + i * 15} 1040 ${108 + i * 11}`
  );
  const aurora =
    id === 'auroraUnique'
      ? `<path fill="url(#mint)" d="M-80 511Q299 439 415 180T1040 100V-15H-80Z"/>
    <path opacity=".6" fill="url(#mint)" d="M-30 640Q392 298 551 338T1000-5L1000 248Q899 488 555 409T-70 682Z"/>`
      : '';
  return `${aurora}<g stroke="${line}" fill="none" opacity="${dark ? 0.2 : 0.38}">
    <path stroke-width="1.1" d="${waves}${ribbons}"/>
    <ellipse cx="480" cy="295" rx="511" ry="177" transform="rotate(-21 480 295)" stroke-width="1.4"/>
    <ellipse cx="480" cy="295" rx="526" ry="184" transform="rotate(-21 480 295)" stroke-dasharray="2 8" stroke-width="2"/>
    </g>
    <g fill="${line}" opacity=".85">${series(28, (i) => `<circle cx="${((i * 379 + 91) % 929) + 10}" cy="${((i * 71 + 68) % 566) + 12}" r="${(i % 3) + 1}"/>`)}
    ${[
      [159, 388],
      [832, 437],
      [753, 125],
      [307, 95],
      [361, 493],
      [702, 517],
      [123, 86],
    ]
      .map(
        ([x, y], i) =>
          `<path transform="translate(${x} ${y}) scale(${i % 2 ? 0.14 : 0.23})" d="${nova}"/>`
      )
      .join('')}</g>`;
}

export function artwork(
  id: SkinId,
  layer: Plate | 'previewPocket' | 'previewSealed',
  wrap?: Presentation['wrap'],
  opened = false,
  inside?: SkinId
): string {
  const { colors, metal, ink } = finishes[id];
  const gold = id === 'obsidian';
  const pearl = id === 'iceglass' || id === 'silver' || id === 'pixelMint';
  const glint = gold ? '#fff4c7' : '#ffffff';
  const base = gold ? '#835327' : pearl ? '#6e92b2' : '#38316c';
  const trim = [base, metal, glint, metal, base, metal, glint, metal, base];
  const garment = `<defs>
    ${gradient('foil', colors, 'x1="0" y1="0" x2="1" y2=".32"')}
    ${gradient('top', colors, 'x1=".04" y1=".8" x2=".97" y2=".04"')}
    ${gradient('lower', [...colors].reverse(), 'x1="-.07" y1=".4" x2=".96" y2=".8"')}
    ${gradient('rim', trim, 'x1="0" y1="0" x2=".78" y2="1"')}
    ${gradient('disc', [glint, metal, base, metal, glint, base, metal], 'x1="0" y1=".04" x2=".88" y2=".94"')}
    ${gradient('enamel', [ink, base, ink, '#0c1023'], 'x1=".1" y1="0" x2=".92" y2="1"')}
    <linearGradient id="shine" x1="0" y1="0" x2=".24" y2="1">
      <stop stop-color="white" stop-opacity=".43"/><stop offset=".28" stop-color="white" stop-opacity="0"/>
      <stop offset=".72" stop-color="${ink}" stop-opacity=".22"/><stop offset="1" stop-color="${ink}" stop-opacity=".52"/>
    </linearGradient>
    <linearGradient id="mint" x1=".37" y1="0" x2=".71" y2="1">
      <stop stop-color="#32ffe6" stop-opacity="0"/><stop offset=".7" stop-color="#32ffe6" stop-opacity=".65"/>
      <stop offset="1" stop-color="#defffa"/>
    </linearGradient>
    <pattern id="grain" width="5" height="4" patternUnits="userSpaceOnUse">
      <path d="M0 1H5" stroke="#fff" stroke-opacity=".13"/><path d="M0 2H5" stroke="#111" stroke-opacity=".09"/>
    </pattern>
    <radialGradient id="shade"><stop stop-color="#050527" stop-opacity=".8"/><stop offset="1" stop-color="#111437" stop-opacity="0"/></radialGradient>
    <clipPath id="whole">${rect}</clipPath><clipPath id="base"><path d="${pocket}"/></clipPath>
    <clipPath id="lid"><path d="${flap}"/></clipPath>
    <clipPath id="bottom"><path d="${fold}"/></clipPath>
    </defs>`;
  const etched = engraving(id, pearl);
  // Only the design viewer carries the imprint. Keep the stored edition and
  // the recipient rehearsal on the same original set of plates.
  const imprint = layer === 'previewPocket' || layer === 'previewSealed';
  const plate = layer === 'previewPocket' ? 'pocket' : layer === 'previewSealed' ? 'sealed' : layer;
  const wordmark = `<text x="480" y="507" text-anchor="middle" font-family="sans-serif"
    font-size="48" font-weight="bold" letter-spacing="4" fill="${pearl ? ink : glint}"
    paint-order="stroke" stroke="${pearl ? glint : ink}" stroke-width="4" stroke-opacity=".48">NOVA·GIFT</text>`;
  const stamp =
    wrap === 'wax'
      ? waxStamp(nova)
      : `<circle r="85" fill="url(#disc)" stroke="${base}" stroke-width="4"/>
    <circle r="81" fill="url(#rim)" stroke="${glint}" stroke-width="1.8"/>
    <circle r="72" fill="url(#enamel)" stroke="${base}" stroke-width="2"/>
    <circle r="69" fill="none" stroke="${metal}" stroke-width="2" stroke-dasharray="1 4"/>
    <circle r="62" fill="none" stroke="url(#disc)" stroke-width="1.8"/>
    <path d="${nova}" fill="url(#disc)" stroke="${glint}" stroke-width=".8"/>`;
  const front = `<g clip-path="url(#base)">
    <g fill="url(#foil)">${rect}</g><g fill="url(#shine)">${rect}</g>
    <path d="${fold}" stroke="${ink}" stroke-width="10" stroke-opacity=".21" fill="url(#lower)"/>
    <path d="${fold}" stroke="url(#rim)" stroke-width="3" fill="url(#shine)"/>
    ${etched}<g fill="url(#grain)">${rect}</g>
    ${imprint ? wordmark : ''}
    <path d="M24 542V564Q24 576 38 576H922Q936 576 936 564V542" fill="none" stroke="${metal}" stroke-width="1.6"/>
    <path d="${pocket}" fill="none" stroke="url(#rim)" stroke-width="7"/>
  </g>`;
  const top = `<g clip-path="url(#lid)"><path d="${flap}" fill="url(#top)"/>
    <path d="${flap}" fill="url(#shine)"/>${etched}<path d="${flap}" fill="url(#grain)" stroke="url(#rim)" stroke-width="9"/>
    <path d="M11 20L451 318Q480 342 509 318L949 20" stroke="${ink}" stroke-opacity=".36" stroke-width="2" fill="none"/>
    <path d="M14 21L451 315Q480 336 509 315L946 21" stroke="${metal}" stroke-width="1.7" fill="none"/>
  </g>`;
  const emblem = `<g fill="none" stroke="${pearl ? ink : metal}" stroke-width="2">
    <ellipse rx="164" ry="38" transform="rotate(-20)"/><circle r="105" stroke-dasharray="2 7"/>
    <circle r="96"/><circle cx="76" cy="-74" r="6" fill="${metal}"/></g>
    <path d="${nova}" fill="${pearl ? ink : metal}" stroke="${glint}" stroke-width="1.4" transform="scale(1.4)"/>`;
  const lining = `<g fill="url(#enamel)" stroke="url(#rim)" stroke-width="6">${rect}</g>`;
  const note = `<g fill="url(#foil)">${rect}</g>${etched}
    <rect x="22" y="22" width="916" height="556" rx="19" fill="url(#shine)" stroke="${metal}" stroke-width="3"/>
    <g transform="translate(480 161) scale(.85)">${emblem}</g>`;
  const back = `<g fill="url(#lower)">${rect}</g><g fill="url(#shine)">${rect}</g>${etched}
    <rect x="22" y="22" width="916" height="556" rx="19" fill="none" stroke="${metal}" stroke-width="2"/>
    <g transform="translate(480 242)">${emblem}</g>
    <text x="480" y="427" text-anchor="middle" fill="${pearl ? ink : metal}" font-size="46" font-weight="bold" font-family="sans-serif">NovaGift</text>`;
  const plates = {
    wrap: `<rect width="960" height="600" fill="url(#foil)"/>${etched}${checks}<rect width="960" height="600" fill="url(#checks)"/><rect width="960" height="600" fill="url(#grain)"/>`,
    pocket: front,
    flap: top,
    seal: stamp,
    note,
    back,
    lining,
    sealed: `${lining}${front}<path d="${flap}" stroke="${ink}" stroke-width="26" opacity=".24" fill="none"/>
      ${top}<ellipse cx="480" cy="336" rx="120" ry="109" fill="url(#shade)"/>
      <g transform="translate(480 316) scale(.82)">${stamp}</g>`,
  };
  const size =
    layer === 'seal'
      ? 'viewBox="-88 -88 176 176" width="256" height="256"'
      : 'viewBox="0 0 960 600" width="960" height="600"';
  const art =
    layer === 'wrap'
      ? plates.wrap
      : wrap === 'present'
        ? presentPoster(plates.wrap, opened, finishes[inside ?? id].colors)
        : layer === 'seal'
          ? stamp
          : `<g clip-path="url(#whole)">${plates[plate]}</g>`;
  return (
    'data:image/svg+xml,' +
    encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" ${size}>${garment}${art}</svg>`)
  );
}
