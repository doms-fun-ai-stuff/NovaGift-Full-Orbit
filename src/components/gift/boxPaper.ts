import { checks } from './wrapping';
import type { SkinId } from '@/lib/presentation';

// Matching edge repeats keep the weave registered across the lid and side panels.
const cloth = {
  vaporwave: ['#5461cf', '#94d7eb', '#ca86df', '#f4bcb4'],
  silver: ['#7d889e', '#d7dce7', '#a7b7cb', '#b4c4da'],
  starlight: ['#141733', '#222e58', '#142444', '#0f1126'],
  emerald: ['#003e34', '#087659', '#006046', '#002e2c'],
  coral: ['#b9394c', '#e96759', '#eb7965', '#af374a'],
};
export const ribbons: Partial<Record<SkinId, string>> = {
  vaporwave: '#fff5fc',
  silver: '#e3ecff',
  emerald: '#ffd47f',
  coral: '#ffceb5',
  starlight: '#efbd67',
};
const patterns = {
  vaporwave: checks + '<rect width="960" height="600" fill="url(#checks)" opacity=".53"/>',
  silver:
    '<path d="M0 0L60 60L120 0M0 60L60 120L120 60" stroke="#fff" opacity=".38" fill="none" stroke-width="4"/>',
  emerald:
    '<path d="M60 0Q60 60 0 60Q60 60 60 120Q60 60 120 60Q60 60 60 0Z" stroke="#facd78" stroke-width="2" opacity=".51" fill="none"/><path d="M60 46L67 60L60 74L53 60Z" fill="#ecc274"/>',
  coral:
    '<path d="M10 24L20 30M95 71L82 81M33 88L34 107" stroke="#ffce8e" stroke-width="6"/><circle cx="64" cy="40" r="6" fill="#ffe7bb"/>',
  starlight:
    '<path d="M60 37Q61 60 78 60Q61 60 60 83Q59 60 42 60Q59 60 60 37" fill="#ffda93"/><circle cx="10" cy="12" r="2.7" fill="#ffdb88"/>',
};
export function boxPaper(id: SkinId) {
  const key = id as keyof typeof cloth;
  const tones = cloth[key];
  const stops = tones
    .map((c, i) => `<stop offset="${i / (tones.length - 1)}" stop-color="${c}"/>`)
    .join('');
  const pattern =
    key === 'vaporwave'
      ? patterns[key]
      : `<pattern id="fabric" width="120" height="120" patternUnits="userSpaceOnUse">${patterns[key]}</pattern><rect width="960" height="600" fill="url(#fabric)"/>`;
  return (
    'data:image/svg+xml,' +
    encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600">
    <linearGradient id="dye" x2="1" y2=".45">${stops}</linearGradient>
    <rect width="960" height="600" fill="url(#dye)"/>${pattern}
    <pattern id="weave" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M0 0H5M0 0V5" stroke="white" opacity=".1"/></pattern>
    <rect width="960" height="600" fill="url(#weave)"/></svg>`)
  );
}
