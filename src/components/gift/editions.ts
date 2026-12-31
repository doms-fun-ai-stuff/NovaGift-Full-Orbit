import {
  currentEdition,
  currentEditions,
  families,
  type familySkins,
  type Family,
  type Presentation,
  type SkinId,
} from '@/lib/presentation';
import { finishes } from './finish';

// The names the pages show today, from this one place. A gift issued earlier keeps the name of its own design below.
export const familyNames = {
  wax: 'Blue Seal',
  heirloom: 'Heirloom',
  present: 'Present',
  card: 'Postcard / Card',
} satisfies Record<Family, string>;

// Edition 2 as it was issued. A gift keeps the name it was sent with, so nothing here changes.
const earlier: { [F in Family]: Record<(typeof familySkins)[F][number], [string, string]> } = {
  wax: {
    signature: ['Signature Ivory', 'Cotton paper · Champagne foil'],
    vaporwave: ['Vaporwave Red Seal', 'Duochrome foil · Crimson wax'],
    obsidian: ['Obsidian Gold Seal', 'Black vellum · Polished gold'],
    iceglass: ['Iceglass Seal', 'Pearl stock · Platinum edges'],
    starlight: ['Midnight Starlight Seal', 'Indigo linen · Star gold'],
  },
  heirloom: {
    heirloom: ['Emerald Filigree', 'Malachite enamel · Gilt lattice'],
    obsidian: ['Midnight Onyx', 'Black enamel · Gold filigree'],
    amethyst: ['Royal Amethyst', 'Violet enamel · Lilac stones'],
    signature: ['Ivory Pearl', 'Porcelain · Seed pearls'],
    coral: ['Crimson Gold', 'Ruby enamel · Gold filigree'],
  },
  present: {
    vaporwave: ['Vaporwave Present', 'Iridescent check · Satin bow'],
    silver: ['Silver Ribbon', 'Silver paper · Silk ribbon'],
    emerald: ['Emerald Luxe', 'Botanical green · Champagne bow'],
    coral: ['Coral Celebration', 'Coral paper · Blush ribbon'],
    starlight: ['Midnight Giftbox', 'Midnight blue · Gilt ribbon'],
  },
  card: {
    signature: ['Signature Foil Card', 'Ivory stock · Gold relief'],
    starlight: ['Starlight Card', 'Midnight ink · Star gold'],
    vaporwave: ['Vaporwave Card', 'Opalescent stock · Lilac foil'],
    emerald: ['Emerald Note Card', 'Forest green · Botanical foil'],
    coral: ['Celebration Postcard', 'Rose paper · Warm copper'],
  },
};

// The current collection (server/src/shared/presentation.ts, currentEditions), named as the designers' register names it.
const current: { [F in Family]: Record<keyof (typeof currentEditions)[F], [string, string]> } = {
  wax: {
    signature: ['Signature Ivory', 'Cotton paper · Champagne foil'],
    vaporwave: ['Vaporwave Blue Seal', 'Duochrome foil · Blue wax'],
    obsidian: ['Obsidian Gold Seal', 'Black vellum · Polished gold'],
    iceglass: ['Iceglass Seal', 'Pearl stock · Platinum edges'],
    starlight: ['Midnight Starlight Seal', 'Indigo linen · Star gold'],
    holoBlue: ['Holo Blue', 'Pearl paper · Sterling star seal'],
  },
  heirloom: {
    heirloom: ['Emerald Filigree', 'Malachite enamel · Gilt lattice'],
    obsidian: ['Midnight Onyx', 'Black enamel · Gold filigree'],
    amethyst: ['Royal Amethyst', 'Violet enamel · Lilac stones'],
    signature: ['Ivory Pearl', 'Porcelain · Seed pearls'],
    coral: ['Crimson Gold', 'Ruby enamel · Gold filigree'],
  },
  present: {
    vaporwave: ['Vaporwave Gift', 'Iridescent check · Satin bow'],
    silver: ['Midnight Vinyl', 'Walnut · Brass tonearm'],
    emerald: ['Emerald', 'Botanical green · Champagne bow'],
    coral: ['Velvet Bloom', 'Burgundy velvet · Silk camellia'],
    starlight: ['Midnight Giftbox', 'Midnight blue · Gilt ribbon'],
    auroraUnique: ['Aurora Crystal', 'Cut crystal · Palladium filigree'],
  },
  card: {
    iceglass: ['Christmas Eve', 'Snowy lakeside · Gold foil'],
    silver: ['Mountain High', 'Layered peaks · Gilt shoreline'],
    starlight: ['Toronto', 'Midnight blue · Gilded skyline'],
    vaporwave: ['Make a Wish', 'Birthday cake · Ruby and gold'],
    emerald: ['Emerald Note Card', 'Forest green · Botanical foil'],
  },
};

type Style = Pick<Presentation, 'skin' | 'assetVersion' | 'wrap'>;
export function familyOf(style: Style): Family {
  if (style.wrap === 'heirloom' || style.skin === 'heirloom') return 'heirloom';
  if (style.wrap === 'present' || style.wrap === 'card') return style.wrap;
  return 'wax';
}
/** The finishes a family offers for a new gift, in catalogue order. */
export function currentSkins(family: Family): SkinId[] {
  return Object.keys(currentEditions[family]) as SkinId[];
}
/**
 * A design of the current collection: this family and finish in the edition a new gift is
 * issued in. A finish the family no longer offers gives the family's first design.
 */
export function edition(wrap: Family, skin: SkinId = currentSkins(wrap)[0]): Style {
  const assetVersion = currentEdition(wrap, skin);
  return assetVersion ? { assetVersion, wrap, skin } : edition(wrap);
}
/** The name and materials of a design in the edition it was issued in: an earlier gift keeps the name it was sent with. */
export function label(style: Style) {
  if (style.assetVersion === 1) return finishes[style.skin];
  const names: Partial<Record<SkinId, [string, string]>> = (style.assetVersion === 2 ? earlier : current)[familyOf(style)];
  const item = names[style.skin];
  return item ? { name: item[0], material: item[1] } : finishes[style.skin];
}
/** The colours a design's card in the catalogue is tinted with: its own artwork's for the pieces that are not a plain finish. */
export function palette(style: Style) {
  if (style.assetVersion === 4)
    return style.skin === 'coral'
      ? ['#f1dcd9', '#e3acaa', '#860f34', '#da9b6b']
      : ['#c6d0ea', '#9cb0d4', '#213459', '#d7a265'];
  if (style.assetVersion === 3 && style.wrap === 'card') {
    if (style.skin === 'starlight') return ['#c1d5f0', '#e9edf7', '#173762', '#c07e32'];
    if (style.skin === 'vaporwave') return ['#f4ccc2', '#fff2df', '#720c25', '#c38d44'];
    return style.skin === 'iceglass'
      ? ['#83afcf', '#d7edf6', '#16375c', '#f1bf70']
      : ['#d5a16b', '#ffecd3', '#95263d', '#511a23'];
  }
  return finishes[style.skin].colors;
}
/** One key for a place in the collection, whatever its edition: a favourite stays one when a design is issued anew. */
export function finishKey(style: Style) {
  return style.assetVersion !== 1 ? familyOf(style) + ':' + style.skin : style.skin;
}
export const editionKeys = families.flatMap((f) => currentSkins(f).map((s) => finishKey(edition(f, s))));
/**
 * The still picture of a design in its own edition: closed front, back, open, and open from behind.
 * Edition 2 has no prefix; editions 3 and 4 have their own four pictures. Edition 5 is edition 2
 * with a blue seal, and the seal shows on the closed front only, so its three other pictures are edition 2's.
 */
export function poster(
  family: Family,
  skin: SkinId,
  opened = false,
  back = false,
  version: Exclude<Presentation['assetVersion'], 1> = 2
) {
  const pose = opened ? (back ? '-reverse' : '-open') : back ? '-back' : '';
  const plate = version === 5 && (opened || back) ? 2 : version;
  const stem = (plate === 2 ? '' : 'v' + plate + '-') + family;
  return '/gifts/editions/' + stem + '-' + skin + pose + '.webp';
}
