/**
 * The design contract after it learns editions 3 to 5 (UI integration, step S19).
 *
 * Two schemas. storedPresentationSchema is what may be READ from a stored gift: every design
 * this server ever issued, so an old gift keeps its artwork. newPresentationSchema is what a
 * NEW gift may carry: the 22 designs of the current collection, each in the one edition it is
 * issued in, and the original set (edition 1), which every QR ticket still carries.
 *
 * The registers below are the designers' own (10-Gift-collection.csv of the design handoff),
 * typed in here by hand, so a change to the tables in shared/presentation.ts cannot move the
 * contract and its test together.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SKIN,
  EDITIONS_3_TO_5_ISSUED,
  currentDesigns,
  currentEdition,
  families,
  familySkins,
  newPresentationSchema,
  presentationSchema,
  readPresentation,
  skinIds,
  storedPresentationSchema,
  writableSchema,
} from '../shared/presentation.js';
import { SKIN_THRESHOLDS, isFreeSkin } from '../config/skins.js';
import { GiftDesignSchema, giftWords, storedPresentation, withGiftDesign } from '../lib/gift-design.js';

type Wrap = 'wax' | 'heirloom' | 'present' | 'card';
type Design = Record<string, unknown>;

/** The current collection: family on screen, shape, finish, edition, name, Aura Points a new choice needs. */
const CURRENT: ReadonlyArray<readonly [string, Wrap, (typeof skinIds)[number], 2 | 3 | 4 | 5, string, number]> = [
  ['Blue Seal', 'wax', 'signature', 5, 'Signature Ivory', 0],
  ['Blue Seal', 'wax', 'vaporwave', 5, 'Vaporwave Blue Seal', 0],
  ['Blue Seal', 'wax', 'obsidian', 5, 'Obsidian Gold Seal', 1000],
  ['Blue Seal', 'wax', 'iceglass', 5, 'Iceglass Seal', 0],
  ['Blue Seal', 'wax', 'starlight', 5, 'Midnight Starlight Seal', 70],
  ['Blue Seal', 'wax', 'holoBlue', 3, 'Holo Blue', 10],
  ['Heirloom', 'heirloom', 'heirloom', 3, 'Emerald Filigree', 0],
  ['Heirloom', 'heirloom', 'obsidian', 3, 'Midnight Onyx', 1000],
  ['Heirloom', 'heirloom', 'amethyst', 3, 'Royal Amethyst', 0],
  ['Heirloom', 'heirloom', 'signature', 3, 'Ivory Pearl', 0],
  ['Heirloom', 'heirloom', 'coral', 3, 'Crimson Gold', 0],
  ['Gift', 'present', 'vaporwave', 3, 'Vaporwave Gift', 0],
  ['Gift', 'present', 'silver', 4, 'Midnight Vinyl', 0],
  ['Gift', 'present', 'emerald', 3, 'Emerald Luxe', 50],
  ['Gift', 'present', 'coral', 4, 'Velvet Bloom', 0],
  ['Gift', 'present', 'starlight', 3, 'Midnight Giftbox', 70],
  ['Gift', 'present', 'auroraUnique', 3, 'Aurora Crystal', 100],
  ['Postcard', 'card', 'iceglass', 3, 'Christmas Eve', 0],
  ['Postcard', 'card', 'silver', 3, 'Mountain High', 0],
  ['Postcard', 'card', 'starlight', 3, 'Toronto', 70],
  ['Postcard', 'card', 'vaporwave', 3, 'Make a Wish', 0],
  ['Postcard', 'card', 'emerald', 2, 'Emerald Note Card', 50],
];

/** Issued before, no longer issued: the five red-wax seals, the earlier heirlooms and presents, two retired postcards, two earlier card prints. */
const EARLIER: ReadonlyArray<readonly [string, Wrap, (typeof skinIds)[number], 2]> = [
  ['Signature Ivory, Red Seal', 'wax', 'signature', 2],
  ['Vaporwave Red Seal', 'wax', 'vaporwave', 2],
  ['Obsidian Gold Seal, Red Seal', 'wax', 'obsidian', 2],
  ['Iceglass Seal, Red Seal', 'wax', 'iceglass', 2],
  ['Midnight Starlight Seal, Red Seal', 'wax', 'starlight', 2],
  ['Emerald Filigree, first model', 'heirloom', 'heirloom', 2],
  ['Midnight Onyx, first model', 'heirloom', 'obsidian', 2],
  ['Royal Amethyst, first model', 'heirloom', 'amethyst', 2],
  ['Ivory Pearl, first model', 'heirloom', 'signature', 2],
  ['Crimson Gold, first model', 'heirloom', 'coral', 2],
  ['Vaporwave Present', 'present', 'vaporwave', 2],
  ['Silver Ribbon', 'present', 'silver', 2],
  ['Emerald Luxe, first print', 'present', 'emerald', 2],
  ['Coral Celebration', 'present', 'coral', 2],
  ['Midnight Giftbox, first print', 'present', 'starlight', 2],
  ['Signature Foil Card (retired postcard)', 'card', 'signature', 2],
  ['Celebration Postcard (retired postcard)', 'card', 'coral', 2],
  ['Starlight Card', 'card', 'starlight', 2],
  ['Vaporwave Card', 'card', 'vaporwave', 2],
];

const openings = [
  ['unfold', 'starlight'],
  ['unfold', 'confetti'],
  ['unfold', 'none'],
  ['instant', 'starlight'],
  ['instant', 'confetti'],
  ['instant', 'none'],
] as const;
const look = (wrap: string | undefined, skin: string, assetVersion: unknown, extra: Design = {}): Design => ({
  version: 1,
  assetVersion,
  skin,
  ...(wrap === undefined ? {} : { wrap }),
  reveal: 'unfold',
  celebration: 'starlight',
  ...extra,
});
/** PostgreSQL returns a jsonb object's keys by length, then by bytes: the order a stored design is read in. */
const asStored = (value: Design): Design =>
  JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.length - b.length || (a < b ? -1 : 1)))));
const accepts = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) => schema.safeParse(value).success;
const slot = (design: Design) => [design.assetVersion, design.wrap ?? 'no wrap', design.skin].join(' ');

type Sample = { about: string; stored: string; returned: string };
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/presentation-stored-editions-1-2.json', import.meta.url), 'utf8')
) as { samples: Sample[] };
/** Every design the schema accepted before this step, as the database returns it. */
const issuedBefore = fixture.samples
  .filter((sample) => !sample.about.startsWith('no readable design'))
  .map((sample) => (JSON.parse(sample.stored) as { presentation: Design }).presentation);

describe('the current collection: 22 designs in four families', () => {
  it('is the designers\' register, in catalogue order: Blue Seal 6, Heirloom 5, Gift 6, Postcard 5', () => {
    expect(currentDesigns).toEqual(CURRENT.map(([, wrap, skin, assetVersion]) => ({ wrap, skin, assetVersion })));
    expect(currentDesigns).toHaveLength(22);
    expect(families.map((wrap) => currentDesigns.filter((design) => design.wrap === wrap).length)).toEqual([6, 5, 6, 5]);
    for (const [, wrap, skin, assetVersion] of CURRENT) expect(currentEdition(wrap, skin)).toBe(assetVersion);
    expect(currentEdition('card', 'signature')).toBeUndefined();
    expect(currentEdition('wax', 'silver')).toBeUndefined();
  });

  it.each(CURRENT)('%s: %s %s, edition %i (%s) is accepted for a new gift and read back as chosen', (_family, wrap, skin, assetVersion) => {
    for (const [reveal, celebration] of openings) {
      const design = look(wrap, skin, assetVersion, { reveal, celebration });
      const fresh = newPresentationSchema.safeParse(design);
      expect(fresh.success).toBe(true);
      expect(fresh.data).toEqual(design);
      // Stored, then read: in the order it was sent and in the order the database returns it.
      for (const stored of [design, asStored(design)]) {
        const read = readPresentation({ presentation: stored, note: 'Enjoy!' });
        expect(read).toEqual(design);
        expect(JSON.stringify(read)).toBe(JSON.stringify(fresh.data));
        expect(storedPresentationSchema.safeParse(stored).data).toEqual(design);
      }
    }
  });

  it('issues each design in one edition only: the same shape and finish in any other edition is no new gift', () => {
    for (const [, wrap, skin, assetVersion] of CURRENT) {
      for (const other of [2, 3, 4, 5].filter((edition) => edition !== assetVersion)) {
        expect(accepts(newPresentationSchema, look(wrap, skin, other)), [wrap, skin, other].join(' ')).toBe(false);
      }
    }
  });

  it('asks the Aura Points of its finish, which stay in server/src/config/skins.ts', () => {
    for (const [, , skin, , name, points] of CURRENT) expect(SKIN_THRESHOLDS[skin], name).toBe(points);
    // The first design of each family is a free starting point.
    for (const wrap of families) expect(isFreeSkin(currentDesigns.find((design) => design.wrap === wrap)!.skin)).toBe(true);
  });
});

describe('retired designs and earlier editions', () => {
  it.each(EARLIER)('%s (%s %s, edition %i) is read from a stored gift as issued, and refused for a new gift', (_name, wrap, skin, assetVersion) => {
    for (const [reveal, celebration] of openings) {
      const design = look(wrap, skin, assetVersion, { reveal, celebration, inside: 'amethyst' });
      for (const stored of [design, asStored(design)]) {
        expect(storedPresentationSchema.safeParse(stored).data).toEqual(design);
        expect(readPresentation({ presentation: stored })).toEqual(design);
      }
      const fresh = newPresentationSchema.safeParse(design);
      expect(fresh.success).toBe(false);
      expect(fresh.error!.issues.map((issue) => issue.message)).toEqual(['This design is no longer issued. Choose one from the current collection.']);
    }
  });

  it('keeps an old Red Seal an edition 2 seal: reading never moves a stored gift to the current edition', () => {
    for (const skin of familySkins.wax) {
      const read = readPresentation({ presentation: asStored(look('wax', skin, 2)) });
      expect(read.assetVersion).toBe(2);
      expect(read).toEqual(look('wax', skin, 2));
    }
  });

  it('reads every design issued before this step, through the stored schema and through the name the routes import today', () => {
    expect(issuedBefore).toHaveLength(242);
    for (const stored of issuedBefore) {
      expect(storedPresentationSchema.safeParse(stored).data, slot(stored)).toEqual(stored);
      expect(presentationSchema.safeParse(stored).data, slot(stored)).toEqual(stored);
    }
  });

  it('still issues the original set (edition 1): every QR ticket carries it', () => {
    const originals = issuedBefore.filter((design) => design.assetVersion === 1);
    expect(new Set(originals.map(slot)).size).toBe(65);
    for (const design of originals) expect(newPresentationSchema.safeParse(design).data, slot(design)).toEqual(design);
    // The look the project wizard sends for a ticket today.
    expect(accepts(newPresentationSchema, { version: 1, assetVersion: 1, skin: 'silver', reveal: 'unfold', celebration: 'starlight' })).toBe(true);
  });
});

describe('exactly these designs and no other', () => {
  const wraps = [undefined, 'envelope', 'wax', 'present', 'heirloom', 'card'];
  const grid = [1, 2, 3, 4, 5].flatMap((assetVersion) => wraps.flatMap((wrap) => skinIds.map((skin) => look(wrap, skin, assetVersion))));
  const current = CURRENT.map(([, wrap, skin, assetVersion]) => slot(look(wrap, skin, assetVersion)));
  const before = [...new Set(issuedBefore.map(slot))];

  it('reads the 85 designs issued before and the 22 current ones (Emerald Note Card is both): 106 of 510', () => {
    expect(grid).toHaveLength(510);
    const read = grid.filter((design) => accepts(storedPresentationSchema, design)).map(slot);
    expect(read.sort()).toEqual([...new Set([...before, ...current])].sort());
    expect(read).toHaveLength(106);
  });

  it('issues the 65 originals and the 22 current designs: 87 of 510', () => {
    const issued = grid.filter((design) => accepts(newPresentationSchema, design)).map(slot);
    expect(issued.sort()).toEqual([...before.filter((each) => each.startsWith('1 ')), ...current].sort());
    expect(issued).toHaveLength(87);
  });

  it('knows no edition 0, 6, 2.5 or "3", and no edition 3 of Silver Ribbon or Coral Celebration (never issued here)', () => {
    for (const assetVersion of [0, 6, 2.5, '3', null]) {
      for (const [, wrap, skin] of CURRENT) {
        expect(accepts(storedPresentationSchema, look(wrap, skin, assetVersion))).toBe(false);
        expect(accepts(newPresentationSchema, look(wrap, skin, assetVersion))).toBe(false);
      }
    }
    for (const skin of ['silver', 'coral']) {
      expect(accepts(storedPresentationSchema, look('present', skin, 3))).toBe(false);
      expect(accepts(newPresentationSchema, look('present', skin, 3))).toBe(false);
    }
  });
});

describe('the gate on editions 3 to 5: none is issued until the browser draws them', () => {
  const wraps = [undefined, 'envelope', 'wax', 'present', 'heirloom', 'card'];
  const grid = [1, 2, 3, 4, 5].flatMap((assetVersion) => wraps.flatMap((wrap) => skinIds.map((skin) => look(wrap, skin, assetVersion))));
  const before = [...new Set(issuedBefore.map(slot))].sort();
  const newer = CURRENT.filter(([, , , assetVersion]) => assetVersion >= 3);

  it('closed, lets a write site store exactly the 85 designs it stored before, and says why it refuses the 21 others', () => {
    const closed = writableSchema(false);
    expect(grid.filter((design) => accepts(closed, design)).map(slot).sort()).toEqual(before);
    expect(before).toHaveLength(85);
    expect(newer).toHaveLength(21);
    for (const [, wrap, skin, assetVersion] of newer) {
      const refused = closed.safeParse(look(wrap, skin, assetVersion));
      expect(refused.success, [wrap, skin, assetVersion].join(' ')).toBe(false);
      expect(refused.error!.issues.map((issue) => [issue.path.join('.'), issue.message])).toEqual([['assetVersion', 'This edition is not issued yet.']]);
    }
    // An initial belongs to an edition 4 gift, so none passes a closed gate either.
    expect(accepts(closed, look('present', 'silver', 4, { initial: 'N' }))).toBe(false);
  });

  it('open, lets a write site store every readable design: the 85 and the 21', () => {
    const open = writableSchema(true);
    expect(grid.filter((design) => accepts(open, design))).toHaveLength(106);
    for (const [, wrap, skin, assetVersion] of CURRENT) expect(open.safeParse(look(wrap, skin, assetVersion)).data).toEqual(look(wrap, skin, assetVersion));
    expect(accepts(open, look('present', 'silver', 4, { initial: 'N' }))).toBe(true);
  });

  it('is open as built since the catalogue draws all 22 (S20): the name every write site imports stores every readable design', () => {
    expect(EDITIONS_3_TO_5_ISSUED).toBe(true);
    expect(grid.filter((design) => accepts(presentationSchema, design))).toHaveLength(106);
  });

  it('never asks the gate when a stored gift is read', () => {
    for (const [, wrap, skin, assetVersion] of newer) {
      const stored = asStored(look(wrap, skin, assetVersion, { celebration: 'confetti' }));
      expect(readPresentation({ presentation: stored })).toEqual(look(wrap, skin, assetVersion, { celebration: 'confetti' }));
      expect(accepts(storedPresentationSchema, stored)).toBe(true);
    }
  });
});

describe('the opening option: None, Starlight or Confetti', () => {
  it('is stored with the gift and returned as chosen, on every current design', () => {
    for (const [, wrap, skin, assetVersion] of CURRENT) {
      for (const celebration of ['none', 'starlight', 'confetti']) {
        const design = look(wrap, skin, assetVersion, { celebration });
        expect(readPresentation({ presentation: asStored(newPresentationSchema.parse(design)) }).celebration).toBe(celebration);
      }
    }
  });

  it('is never filled in or replaced by the server: a design without it, or with another word, is refused', () => {
    const without = look('wax', 'signature', 5);
    delete without.celebration;
    for (const design of [without, look('wax', 'signature', 5, { celebration: 'fire' }), look('wax', 'signature', 5, { celebration: 'Starlight' })]) {
      expect(accepts(newPresentationSchema, design)).toBe(false);
      expect(accepts(storedPresentationSchema, design)).toBe(false);
    }
  });
});

describe('personalization: the initial on the ribbon of an edition 4 gift', () => {
  const vinyl = (extra: Design) => look('present', 'silver', 4, extra);

  it('is one capital letter, stored and returned with the two edition 4 gifts', () => {
    for (const skin of ['silver', 'coral']) {
      for (const initial of ['A', 'N', 'Z']) {
        const design = look('present', skin, 4, { initial });
        expect(newPresentationSchema.safeParse(design).data).toEqual(design);
        expect(readPresentation({ presentation: asStored(design) })).toEqual(design);
        expect(JSON.stringify(readPresentation({ presentation: asStored(design) }))).toBe(
          '{"version":1,"assetVersion":4,"initial":"' + initial + '","skin":"' + skin + '","wrap":"present","reveal":"unfold","celebration":"starlight"}'
        );
      }
    }
    // An edition 4 gift needs no initial.
    expect(accepts(newPresentationSchema, vinyl({}))).toBe(true);
  });

  it.each([['a'], ['AB'], [''], [' '], ['1'], ['É'], ['A\n'], [7], [null], [['A']], [{ letter: 'A' }]])(
    'refuses %j as an initial, for a new gift and on read',
    (initial) => {
      expect(accepts(newPresentationSchema, vinyl({ initial }))).toBe(false);
      expect(accepts(storedPresentationSchema, vinyl({ initial }))).toBe(false);
      expect(accepts(presentationSchema, vinyl({ initial }))).toBe(false);
      // An unreadable stored design falls back to the quiet default, as before.
      expect(readPresentation({ presentation: vinyl({ initial }) })).toEqual(readPresentation(null));
    }
  );

  it('refuses an initial on every design that is not an edition 4 gift', () => {
    const others = [
      ...CURRENT.filter(([, , , assetVersion]) => assetVersion !== 4).map(([, wrap, skin, assetVersion]) => look(wrap, skin, assetVersion)),
      ...issuedBefore,
    ];
    expect(others.length).toBe(20 + 242);
    for (const design of others) {
      for (const schema of [newPresentationSchema, storedPresentationSchema, presentationSchema]) {
        expect(accepts(schema, { ...design, initial: 'A' }), slot(design)).toBe(false);
      }
    }
  });

  it.each([{ charm: 'ruby-heart' }, { charm: 'gold-clover' }, { url: 'https://example.test/a.glb' }, { model: 'toronto' }, { initials: 'AB' }])(
    'refuses the unknown field %j on a current design',
    (extra) => {
      for (const [, wrap, skin, assetVersion] of CURRENT) {
        expect(accepts(newPresentationSchema, look(wrap, skin, assetVersion, extra))).toBe(false);
        expect(accepts(storedPresentationSchema, look(wrap, skin, assetVersion, extra))).toBe(false);
      }
    }
  );
});

describe('the look of a gift with no saved design, and Holo Blue', () => {
  it('stays the free silver envelope: never Holo Blue, which is locked until 10 Aura Points', () => {
    expect(DEFAULT_SKIN).toBe('silver');
    expect(isFreeSkin(DEFAULT_SKIN)).toBe(true);
    expect(JSON.stringify(readPresentation(null))).toBe('{"version":1,"assetVersion":1,"skin":"silver","reveal":"instant","celebration":"none"}');
    expect(SKIN_THRESHOLDS.holoBlue).toBe(10);
    expect(isFreeSkin('holoBlue')).toBe(false);
  });

  it('makes Holo Blue a current Blue Seal (wax, edition 3) and nothing else', () => {
    expect(currentEdition('wax', 'holoBlue')).toBe(3);
    expect(accepts(newPresentationSchema, look('wax', 'holoBlue', 3))).toBe(true);
    for (const assetVersion of [2, 4, 5]) expect(accepts(storedPresentationSchema, look('wax', 'holoBlue', assetVersion))).toBe(false);
    for (const wrap of ['heirloom', 'present', 'card']) {
      for (const assetVersion of [2, 3, 4, 5]) expect(accepts(storedPresentationSchema, look(wrap, 'holoBlue', assetVersion))).toBe(false);
    }
    // As an original (edition 1) envelope it stays what it was.
    expect(accepts(newPresentationSchema, { version: 1, assetVersion: 1, skin: 'holoBlue', reveal: 'unfold', celebration: 'starlight' })).toBe(true);
  });
});

describe('a standard gift (lib/gift-design, which routes/standard.ts parses with)', () => {
  it('accepts each design a write site stores as built, with its note, stores it and reads it back as chosen', () => {
    const storable = [...EARLIER, ...CURRENT.map(([name, wrap, skin, assetVersion]) => [name, wrap, skin, assetVersion] as const)].filter(([, wrap, skin, assetVersion]) =>
      accepts(newPresentationSchema, look(wrap, skin, assetVersion))
    );
    expect(storable.length).toBe(22);
    for (const [, wrap, skin, assetVersion] of storable) {
      const presentation = look(wrap, skin, assetVersion, { celebration: 'confetti' });
      const design = GiftDesignSchema.parse({ presentation, note: '  Enjoy!  ', senderName: 'Dana' });
      const metadata = withGiftDesign(null, design);
      expect(metadata).toEqual({ presentation, note: 'Enjoy!', senderName: 'Dana' });
      const stored = { ...metadata, presentation: asStored(presentation) };
      expect(storedPresentation(stored)).toEqual(presentation);
      expect(giftWords(stored)).toEqual({ note: 'Enjoy!', senderName: 'Dana' });
      // A repeat that sends no design changes nothing. (One that sends the same design again is
      // compared as JSON text, which differs from what PostgreSQL returns: existing behaviour of
      // lib/gift-design.ts, not asserted here.)
      expect(withGiftDesign(stored, GiftDesignSchema.parse({ note: 'Enjoy!', senderName: 'Dana' }))).toBeNull();
    }
  });

  it('answers the stored design of every earlier gift back to its sender, never "no design"', () => {
    for (const stored of issuedBefore) expect(storedPresentation({ presentation: stored }), slot(stored)).toEqual(stored);
  });

  it('refuses an invalid personalization before anything is stored', () => {
    expect(GiftDesignSchema.safeParse({ presentation: look('present', 'silver', 4, { initial: 'ab' }) }).success).toBe(false);
    expect(GiftDesignSchema.safeParse({ presentation: look('wax', 'signature', 5, { initial: 'A' }) }).success).toBe(false);
    expect(GiftDesignSchema.safeParse({ presentation: look('wax', 'holoBlue', 5) }).success).toBe(false);
  });
});
