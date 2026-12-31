// Shared by the skin library, fallback and the textured box. Coordinates
// and colours are generated locally, with no user-provided SVG or URLs.
export const checks = `<pattern id="checks" width="120" height="120" patternUnits="userSpaceOnUse">
  <rect width="60" height="120" fill="#fff" opacity=".21"/>
  <rect width="120" height="60" fill="#fff" opacity=".21"/>
  <path d="M60 0V120M0 60H120" stroke="#fff" stroke-opacity=".32" stroke-width="3"/>
</pattern>`;

export function presentPoster(wrap: string, opened: boolean, inside: string[]) {
  const card = `<rect width="320" height="213" x="264" y="43" rx="14" fill="url(#card)"/>
    <rect width="302" height="195" x="273" y="52" rx="10" fill="none" stroke="#fff" stroke-width="2"/>
    <path d="M425 65Q430 118 483 120Q430 125 425 178Q420 125 367 120Q420 118 425 65Z" fill="white"/>`;
  return `<defs>
    <linearGradient id="card">${inside.map((c, i) => `<stop offset="${i / (inside.length - 1)}" stop-color="${c}"/>`).join('')}</linearGradient>
    <linearGradient id="silk" x2=".15" y2="1">
      <stop stop-color="#fcfbfe"/><stop offset=".3" stop-color="#fff"/>
      <stop offset=".66" stop-color="#c6c8dd"/><stop offset="1" stop-color="#fff"/>
    </linearGradient>
    <clipPath id="crop"><rect width="960" height="600"/></clipPath>
    <g id="paper" clip-path="url(#crop)">${wrap}</g>
    <g id="ribbon"><use href="#paper"/><rect x="416" width="128" height="600" fill="url(#silk)"/></g>
    <path id="loop" d="M0 0C95-173 196-80 102-27Q81-15 0 0Q93-28 96-56Q67-83 0 0" stroke="#abb1cd" stroke-width="2" fill="url(#silk)"/>
  </defs>
  <path fill="#21183b" d="M210 242L389 153L750 209L576 293Z"/>
  ${opened ? card : ''}
  <use href="#ribbon" transform="matrix(.381 .055 0 .473 210 242)"/>
  <use href="#ribbon" transform="matrix(.181 -.09 0 .473 576 295)"/>
  <path d="M576 295L750 209V493L576 579Z" fill="#110d44" opacity=".23"/>
  ${
    opened
      ? ''
      : `<path d="M202 182L387 99L759 147L577 237Z" fill="url(#foil)"/>
    <path d="M202 182L387 99L759 147L577 237Z" fill="url(#checks)" />
    <path fill="url(#silk)" d="M356 205L539 119L601 127L417 214ZM280 147L332 123L702 176L649 203Z"/>
    <use href="#ribbon" transform="matrix(.391 .057 0 .127 202 182)"/>
    <use href="#ribbon" transform="matrix(.19 -.094 0 .127 577 237)"/>
    <path d="M577 237L759 147V223L577 313Z" fill="#110d44" opacity=".23"/>
    <path d="M210 258L577 313L750 228" stroke="#100924" opacity=".33" stroke-width="7" fill="none"/>
    <g transform="translate(474 161)">
      <path d="M0-12Q-85 12-179-3L-131 54Q-45 47 0 9Q84 70 154 50L133 0Q98 17 0-12Z" fill="url(#silk)"/>
      <use href="#loop" transform="scale(-1.24 1.3)"/><use href="#loop" transform="scale(1.12 1.2)"/>
      <rect x="-32" y="-37" width="64" height="57" rx="19" fill="url(#silk)"/>
    </g>`
  }`;
}

export function waxStamp(nova: string) {
  return `<radialGradient id="wax" cx=".38" cy=".26" r=".74">
   <stop stop-color="#ff5348"/><stop offset=".68" stop-color="#c41623"/>
   <stop offset=".89" stop-color="#87091a"/><stop offset="1" stop-color="#540b16"/>
 </radialGradient>
 <circle r="87" fill="url(#wax)"/>
 <circle r="62" fill="#7f0318" stroke="#ff8470" stroke-width="3"/>
 <circle r="59" cy="4" fill="url(#wax)"/>
 <circle r="54" cy="4" fill="none" stroke="#ff9f83" stroke-width="1.5" stroke-dasharray="2 4"/>
 <path d="${nova}" transform="translate(0 6) scale(.83)" fill="#68001b" stroke="#ff9485" stroke-width="2"/>
 <path d="${nova}" transform="translate(0 2) scale(.81)" fill="#ff5a48" stroke="#ffd1ac" stroke-width="1.1"/>`;
}
