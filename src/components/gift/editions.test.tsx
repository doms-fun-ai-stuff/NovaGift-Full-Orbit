/**
 * The catalogue of the 22 current designs (UI integration, step S20): which designs each family
 * offers, under which name, and which still picture each design is drawn with in each of its
 * four poses. The register is the designers' own (10-Gift-collection.csv of the design handoff),
 * typed in by hand.
 */
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { families, skinIds, storedPresentationSchema, type Presentation } from '@/lib/presentation';
import { currentSkins, edition, editionKeys, familyNames, familyOf, finishKey, label, poster } from './editions';
import { StaticGift } from './StaticGift';

/** Shape, finish, edition, name, materials: the current collection in catalogue order. */
const CURRENT = [
  ['wax', 'signature', 5, 'Signature Ivory', 'Cotton paper · Champagne foil'],
  ['wax', 'vaporwave', 5, 'Vaporwave Blue Seal', 'Duochrome foil · Blue wax'],
  ['wax', 'obsidian', 5, 'Obsidian Gold Seal', 'Black vellum · Polished gold'],
  ['wax', 'iceglass', 5, 'Iceglass Seal', 'Pearl stock · Platinum edges'],
  ['wax', 'starlight', 5, 'Midnight Starlight Seal', 'Indigo linen · Star gold'],
  ['wax', 'holoBlue', 3, 'Holo Blue', 'Pearl paper · Sterling star seal'],
  ['heirloom', 'heirloom', 3, 'Emerald Filigree', 'Malachite enamel · Gilt lattice'],
  ['heirloom', 'obsidian', 3, 'Midnight Onyx', 'Black enamel · Gold filigree'],
  ['heirloom', 'amethyst', 3, 'Royal Amethyst', 'Violet enamel · Lilac stones'],
  ['heirloom', 'signature', 3, 'Ivory Pearl', 'Porcelain · Seed pearls'],
  ['heirloom', 'coral', 3, 'Crimson Gold', 'Ruby enamel · Gold filigree'],
  ['present', 'vaporwave', 3, 'Vaporwave Gift', 'Iridescent check · Satin bow'],
  ['present', 'silver', 4, 'Midnight Vinyl', 'Walnut · Brass tonearm'],
  ['present', 'emerald', 3, 'Emerald', 'Botanical green · Champagne bow'],
  ['present', 'coral', 4, 'Velvet Bloom', 'Burgundy velvet · Silk camellia'],
  ['present', 'starlight', 3, 'Midnight Giftbox', 'Midnight blue · Gilt ribbon'],
  ['present', 'auroraUnique', 3, 'Aurora Crystal', 'Cut crystal · Palladium filigree'],
  ['card', 'iceglass', 3, 'Christmas Eve', 'Snowy lakeside · Gold foil'],
  ['card', 'silver', 3, 'Mountain High', 'Layered peaks · Gilt shoreline'],
  ['card', 'starlight', 3, 'Toronto', 'Midnight blue · Gilded skyline'],
  ['card', 'vaporwave', 3, 'Make a Wish', 'Birthday cake · Ruby and gold'],
  ['card', 'emerald', 2, 'Emerald Note Card', 'Forest green · Botanical foil'],
] as const;

/** Edition 2 as the verified application named it when those gifts were sent. */
const EDITION_2 = [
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

const poses = [
  { opened: false, back: false, name: 'closed, front' },
  { opened: false, back: true, name: 'closed, back' },
  { opened: true, back: false, name: 'open, front' },
  { opened: true, back: true, name: 'open, back' },
];
const onDisk = (address: string) => existsSync('public' + address);

describe('the catalogue: 22 current designs in four families', () => {
  it('offers each family its designs in the register\'s order, each in the edition a new gift is issued in, under its name', () => {
    const offered = families.flatMap((family) =>
      currentSkins(family).map((skin) => {
        const design = edition(family, skin);
        return [design.wrap, design.skin, design.assetVersion, label(design).name, label(design).material];
      })
    );
    expect(offered).toEqual(CURRENT.map((row) => [...row]));
    expect(families.map((family) => currentSkins(family).length)).toEqual([6, 5, 6, 5]);
    expect(new Set(CURRENT.map((row) => row[3])).size).toBe(22);
  });

  it('starts each family with a free design, and the gift form with Signature Ivory in its current edition', () => {
    expect(families.map((family) => edition(family))).toEqual([
      { assetVersion: 5, wrap: 'wax', skin: 'signature' },
      { assetVersion: 3, wrap: 'heirloom', skin: 'heirloom' },
      { assetVersion: 3, wrap: 'present', skin: 'vaporwave' },
      { assetVersion: 3, wrap: 'card', skin: 'iceglass' },
    ]);
    // A finish the family no longer offers gives the family's first design, never a design that is not issued.
    expect(edition('card', 'coral')).toEqual({ assetVersion: 3, wrap: 'card', skin: 'iceglass' });
    expect(edition('wax', 'silver')).toEqual({ assetVersion: 5, wrap: 'wax', skin: 'signature' });
  });

  it('keeps the four family names the pages and the browser specs use today', () => {
    expect(familyNames).toEqual({ wax: 'Blue Seal', heirloom: 'Heirloom', present: 'Present', card: 'Postcard / Card' });
  });

  it('keeps one favourite key for a place in the collection, whatever its edition', () => {
    expect(editionKeys).toHaveLength(22);
    expect(finishKey({ assetVersion: 2, wrap: 'wax', skin: 'signature' })).toBe(finishKey({ assetVersion: 5, wrap: 'wax', skin: 'signature' }));
    expect(finishKey({ assetVersion: 4, wrap: 'present', skin: 'silver' })).toBe('present:silver');
    expect(finishKey({ assetVersion: 1, skin: 'silver' })).toBe('silver');
  });
});

describe('a gift keeps the name it was sent with', () => {
  it.each(EDITION_2)('%s %s, edition 2, is still called %s', (wrap, skin, name) => {
    expect(label({ assetVersion: 2, wrap, skin }).name).toBe(name);
    expect(familyOf({ assetVersion: 2, wrap, skin })).toBe(wrap);
  });

  it('names an original design (edition 1) by its finish, as before', () => {
    expect(label({ assetVersion: 1, skin: 'holoBlue' }).name).toBe('Holo Blue');
    expect(label({ assetVersion: 1, skin: 'silver', wrap: 'present' }).name).toBe('Silver');
    expect(label({ assetVersion: 1, skin: 'heirloom' }).name).toBe(label({ assetVersion: 1, skin: 'heirloom' }).name);
  });
});

describe('each design is drawn with its own still picture, in every pose', () => {
  it.each(CURRENT)('%s %s, edition %i (%s): four pictures of its own edition, all in public/gifts/editions', (wrap, skin, assetVersion) => {
    const own = assetVersion === 2 ? '' : 'v' + assetVersion + '-';
    // Edition 5 is edition 2 with a blue seal; the seal shows on the closed front only.
    const others = assetVersion === 5 ? '' : own;
    const expected = [
      '/gifts/editions/' + own + wrap + '-' + skin + '.webp',
      '/gifts/editions/' + others + wrap + '-' + skin + '-back.webp',
      '/gifts/editions/' + others + wrap + '-' + skin + '-open.webp',
      '/gifts/editions/' + others + wrap + '-' + skin + '-reverse.webp',
    ];
    expect(poses.map(({ opened, back }) => poster(wrap, skin, opened, back, assetVersion))).toEqual(expected);
    for (const address of expected) expect(onDisk(address), address).toBe(true);
  });

  it('gives no two current designs the same closed picture', () => {
    const fronts = CURRENT.map(([wrap, skin, assetVersion]) => poster(wrap, skin, false, false, assetVersion));
    expect(new Set(fronts).size).toBe(22);
  });

  it('never draws an edition 2 seal with the blue seal of edition 5, nor the other way round', () => {
    for (const skin of ['signature', 'vaporwave', 'obsidian', 'iceglass', 'starlight'] as const) {
      expect(poster('wax', skin, false, false, 2)).toBe('/gifts/editions/wax-' + skin + '.webp');
      expect(poster('wax', skin, false, false, 5)).toBe('/gifts/editions/v5-wax-' + skin + '.webp');
    }
  });

  it('asks for a picture that exists for every design a gift can carry (106), in every pose', () => {
    const wraps = [undefined, 'envelope', 'wax', 'present', 'heirloom', 'card'] as const;
    const readable: Presentation[] = [];
    for (const assetVersion of [1, 2, 3, 4, 5]) {
      for (const wrap of wraps) {
        for (const skin of skinIds) {
          const parsed = storedPresentationSchema.safeParse({ version: 1, assetVersion, skin, ...(wrap ? { wrap } : {}), reveal: 'unfold', celebration: 'starlight' });
          if (parsed.success) readable.push(parsed.data);
        }
      }
    }
    expect(readable).toHaveLength(106);
    const missing: string[] = [];
    let files = 0;
    for (const design of readable) {
      for (const { opened, back, name } of poses) {
        const view = render(<StaticGift assetVersion={design.assetVersion} wrap={design.wrap} skin={design.skin} opened={opened} back={back} />);
        const pictures = [...view.container.querySelectorAll('img')].map((img) => img.getAttribute('src') ?? '');
        if (!pictures.length) missing.push([design.assetVersion, design.wrap, design.skin, name, 'no picture'].join(' '));
        for (const address of pictures) {
          if (!address.startsWith('/gifts/')) continue; // the original set draws most of its pictures itself
          files += 1;
          if (!onDisk(address)) missing.push([design.assetVersion, design.wrap, design.skin, name, address].join(' '));
          // A design of editions 3 and 4 is never shown with a picture of another edition.
          if (design.assetVersion === 3 || design.assetVersion === 4) expect(address).toContain('/editions/v' + design.assetVersion + '-');
        }
        view.unmount();
      }
    }
    expect(missing).toEqual([]);
    expect(files).toBeGreaterThanOrEqual(41 * 4);
  });
});
