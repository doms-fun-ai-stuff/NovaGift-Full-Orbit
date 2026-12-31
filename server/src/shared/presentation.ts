// Shared by Express and Vite. Keep this module pure, with no server or browser imports.
import { z } from 'zod';

// Every skin id, in catalogue order. Which skins are unlocked is decided on the
// server from Aura Points (server/src/config/skins.ts), never here.
export const skinIds = [
  'silver',
  'amethyst',
  'vaporwave',
  'coral',
  'iceglass',
  'pixelMint',
  'signature',
  'heirloom',
  'holoBlue',
  'cameo',
  'emerald',
  'sunset',
  'starlight',
  'auroraUnique',
  'solarFlare',
  'lumenBeam',
  'obsidian',
] as const;
export type SkinId = (typeof skinIds)[number];
const skinId = z.enum(skinIds);

// Edition 2 reuses the original ownership IDs. Only these combinations have
// authored artwork. The first entry in each family is an unlocked starting point.
// This table is edition 2 as it was issued and does not change: stored gifts are
// read against it, and the catalogue offers it until it moves to currentEditions.
export const familySkins = {
  wax: ['signature', 'vaporwave', 'obsidian', 'iceglass', 'starlight'],
  heirloom: ['heirloom', 'obsidian', 'amethyst', 'signature', 'coral'],
  present: ['vaporwave', 'silver', 'emerald', 'coral', 'starlight'],
  card: ['signature', 'starlight', 'vaporwave', 'emerald', 'coral'],
} as const satisfies Record<string, readonly SkinId[]>;
export type Family = keyof typeof familySkins;
export const families = Object.keys(familySkins) as Family[];
export function supports(family: Family, skin: SkinId) {
  return (familySkins[family] as readonly SkinId[]).includes(skin);
}

/**
 * The current collection: the 22 designs a NEW gift is issued in, by family
 * (Blue Seal, Heirloom, Gift, Postcard), each finish with the one edition (asset
 * version) it is issued in today. The first finish of each family is free. A
 * finish needs the same Aura Points in every edition (server/src/config/skins.ts).
 * A stored gift is never moved to this table: it keeps the edition it was issued in.
 */
export const currentEditions = {
  wax: { signature: 5, vaporwave: 5, obsidian: 5, iceglass: 5, starlight: 5, holoBlue: 3 },
  heirloom: { heirloom: 3, obsidian: 3, amethyst: 3, signature: 3, coral: 3 },
  present: { vaporwave: 3, silver: 4, emerald: 3, coral: 4, starlight: 3, auroraUnique: 3 },
  card: { iceglass: 3, silver: 3, starlight: 3, vaporwave: 3, emerald: 2 },
} as const satisfies Record<Family, Partial<Record<SkinId, 2 | 3 | 4 | 5>>>;
export type Edition = 2 | 3 | 4 | 5;
/** The edition a new gift of this shape and finish is issued in; undefined when the collection has no such design. */
export function currentEdition(wrap: Family, skin: SkinId): Edition | undefined {
  return (currentEditions[wrap] as Partial<Record<SkinId, Edition>>)[skin];
}
/** The 22 current designs, in catalogue order. */
export const currentDesigns = families.flatMap((wrap) =>
  Object.entries(currentEditions[wrap]).map(([skin, assetVersion]) => ({ wrap, skin: skin as SkinId, assetVersion }))
);

const design = z.strictObject({
  version: z.literal(1),
  // 1 is the original set. 2 to 5 are the editions of the four families.
  assetVersion: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]),
  // One capital letter on the ribbon. Only an edition 4 gift has one.
  initial: z
    .string()
    .regex(/^[A-Z]$/)
    .optional(),
  skin: skinId,
  // Missing on earlier enamel envelopes. The standalone keepsake has its own lid.
  wrap: z.enum(['envelope', 'wax', 'present', 'heirloom', 'card']).optional(),
  inside: skinId.optional(), // Existing users can unlink the two finishes.
  reveal: z.enum(['unfold', 'instant']),
  celebration: z.enum(['none', 'confetti', 'starlight']),
});

/**
 * What may be READ from a stored gift: every design a gift was ever issued with.
 * The original set and edition 2 exactly as they were accepted before editions 3
 * to 5 existed, and the current collection. Retired postcards and earlier
 * editions stay readable for good, so an old gift keeps its artwork.
 */
export const storedPresentationSchema = design
  .refine(
    ({ assetVersion, skin, wrap }) => {
      if (assetVersion === 1) {
        if (skin === 'heirloom') return wrap === undefined;
        return wrap !== 'heirloom' && wrap !== 'card';
      }
      if (!wrap || wrap === 'envelope') return false;
      if (assetVersion === 2) return supports(wrap, skin);
      return currentEdition(wrap, skin) === assetVersion;
    },
    {
      path: ['wrap'],
      message: 'Unavailable gift shape or finish for this edition.',
    }
  )
  .refine(({ initial, assetVersion }) => initial === undefined || assetVersion === 4, {
    path: ['initial'],
    message: 'Only an edition 4 gift has an initial on its ribbon.',
  });
export type Presentation = z.infer<typeof storedPresentationSchema>;

/**
 * What a NEW gift may carry: a design of the current collection in its current
 * edition, or one of the original set (edition 1), which every QR ticket still
 * carries. A retired postcard or an earlier edition is refused here and read above.
 */
export const newPresentationSchema = storedPresentationSchema.refine(
  ({ assetVersion, skin, wrap }) =>
    assetVersion === 1 || (wrap !== undefined && wrap !== 'envelope' && currentEdition(wrap, skin) === assetVersion),
  {
    path: ['assetVersion'],
    message: 'This design is no longer issued. Choose one from the current collection.',
  }
);

/**
 * The gate on editions 3 to 5. While it is false nothing is ISSUED in them: no
 * route stores one and the gift form takes none from this device. The browser of
 * this build draws them as something else (a Blue Seal with red wax, a keepsake as
 * a plain envelope), so a gift stored now would change its look once the catalogue
 * and the models arrive. Reading is not gated: a stored one is always read.
 * Set it to true in the commit after which every one of the 22 current designs is
 * drawn with its own artwork wherever a gift is shown.
 */
export const EDITIONS_3_TO_5_ISSUED: boolean = true;

/** What a site that stores a design accepts, with the gate closed or open. */
export function writableSchema(issued: boolean) {
  if (issued) return storedPresentationSchema;
  return storedPresentationSchema.refine(({ assetVersion }) => assetVersion <= 2, {
    path: ['assetVersion'],
    message: 'This edition is not issued yet.',
  });
}

/**
 * The name every caller imported while one schema served reads and writes.
 * Nothing in the application imports it any more: a read takes
 * storedPresentationSchema, and a route that issues a NEW gift takes
 * newPresentationSchema. Only its own tests are left; it can go with the gate.
 */
export const presentationSchema = writableSchema(EDITIONS_3_TO_5_ISSUED);

export function selectedSkins(value: Presentation) {
  return value.inside ? [value.skin, value.inside] : [value.skin];
}

/**
 * The look of a gift or ticket with no saved design. It must be a free skin
 * (server/src/config/skins.ts gives it 0 Aura Points), so no host ever appears
 * to use a finish they have not unlocked.
 */
export const DEFAULT_SKIN: SkinId = 'silver';

// Writes fail closed. On read, unknown editions always get the same look.
// Never consult today's equipped skin, eligibility or client-side preferences here.
// A stored design is returned in the edition it was issued in, never a newer one.
export function readPresentation(metadata: unknown): Presentation {
  const record = metadata as { presentation?: unknown; skinId?: unknown } | null;
  const saved = storedPresentationSchema.safeParse(record?.presentation);
  if (saved.success) return saved.data;
  const legacy = skinId.safeParse(record?.skinId);
  return {
    version: 1,
    assetVersion: 1,
    skin: legacy.success ? legacy.data : DEFAULT_SKIN,
    reveal: 'instant',
    celebration: 'none',
  };
}
