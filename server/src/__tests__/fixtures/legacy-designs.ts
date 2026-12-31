// Frozen from the pre-renewal presentation schema, skin thresholds and editions.
// Edition 1 used finish.ts directly. Keep these literals independent of the live catalogue.
const originals = {
  silver: 'Silver',
  amethyst: 'Amethyst',
  vaporwave: 'Vaporwave',
  coral: 'Coral',
  iceglass: 'Iceglass',
  pixelMint: 'Pixel Mint',
  signature: 'Signature',
  heirloom: 'Heirloom',
  holoBlue: 'Holo Blue',
  cameo: 'Cameo',
  emerald: 'Emerald',
  sunset: 'Sunset',
  starlight: 'Starlight',
  auroraUnique: 'Aurora',
  solarFlare: 'Solar Flare',
  lumenBeam: 'Lumen Beam',
  obsidian: 'Obsidian Gold',
};
type Finish = keyof typeof originals;
const finishes = Object.keys(originals) as Finish[];
const second = [
  ['wax', 'signature', 'Signature Ivory'],
  ['wax', 'vaporwave', 'Vaporwave Red Seal'],
  ['wax', 'obsidian', 'Obsidian Gold Seal'],
  ['wax', 'iceglass', 'Iceglass Seal'],
  ['wax', 'starlight', 'Midnight Starlight Seal'],
  ['heirloom', 'heirloom', 'Emerald Filigree'],
  ['heirloom', 'obsidian', 'Midnight Onyx'],
  ['heirloom', 'amethyst', 'Royal Amethyst'],
  ['heirloom', 'signature', 'Ivory Pearl'],
  ['heirloom', 'coral', 'Crimson Gold'],
  ['present', 'vaporwave', 'Vaporwave Present'],
  ['present', 'silver', 'Silver Ribbon'],
  ['present', 'emerald', 'Emerald Luxe'],
  ['present', 'coral', 'Coral Celebration'],
  ['present', 'starlight', 'Midnight Giftbox'],
  ['card', 'signature', 'Signature Foil Card'],
  ['card', 'starlight', 'Starlight Card'],
  ['card', 'vaporwave', 'Vaporwave Card'],
  ['card', 'emerald', 'Emerald Note Card'],
  ['card', 'coral', 'Celebration Postcard'],
] as const;

const wraps = [undefined, 'envelope', 'wax', 'present'] as const;
export const shapes = [
  ...finishes.flatMap((skin) =>
    wraps
      .filter((wrap) => skin !== 'heirloom' || !wrap)
      .map((wrap) => ({
        name: originals[skin],
        assetVersion: 1 as const,
        skin,
        wrap,
      }))
  ),
  ...second.map(([wrap, skin, name]) => ({ name, assetVersion: 2 as const, skin, wrap })),
];

const quiet = { version: 1, reveal: 'instant', celebration: 'none' } as const;
// The reader also handled older rows with just skinId, or with no design at all.
const fallback = [...finishes, undefined].map((skinId) => ({
  id: skinId ? 'skinId ' + skinId : 'no design',
  metadata: skinId ? { skinId } : {},
  design: { ...quiet, assetVersion: 1 as const, skin: skinId ?? 'silver' },
  name: originals[skinId ?? 'silver'],
}));

const openings = (['instant', 'unfold'] as const).flatMap((reveal) =>
  (['none', 'confetti', 'starlight'] as const).map((celebration) => ({ reveal, celebration }))
);
const insides = [undefined, ...finishes];

// Exercise every shape twice through the UI and HTTP. First omit optional fields,
// then rotate all inside finishes and opening effects. The pure checks take the full product.
export const oldGifts = [
  ...shapes.flatMap(({ name, assetVersion, skin, wrap }, i) => {
    const base = { ...quiet, assetVersion, skin, ...(wrap ? { wrap } : {}) };
    const custom = {
      ...base,
      inside: finishes[(i + 1) % finishes.length],
      ...openings[i % openings.length],
    };
    return [base, custom].map((design, index) => ({
      id: [assetVersion, skin, wrap ?? 'no wrap', index ? 'custom' : 'default'].join(' '),
      metadata: { presentation: design },
      design,
      name,
    }));
  }),
  ...fallback,
];

export function* allDesigns() {
  for (const { name, assetVersion, skin, wrap } of shapes) {
    for (const inside of insides) {
      for (const opening of openings) {
        const presentation = {
          version: 1 as const,
          assetVersion,
          skin,
          ...(wrap && { wrap }),
          ...(inside && { inside }),
          ...opening,
        };
        yield { name, presentation };
      }
    }
  }
}
