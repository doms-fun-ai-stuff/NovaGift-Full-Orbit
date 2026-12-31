/**
 * The designs a sender can still change: this device's saved default and a design handed to
 * the editor (UI integration, step S20). They are moved to the edition a new gift is issued
 * in; a gift that was issued, or is on its way, is not.
 *
 * The saved default lives under the storage key nova.gift.default, which the design preview
 * application also writes when it has been opened at the same address. The second half of this
 * file is what such a value does to a visitor of this application.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { newPresentationSchema, type Presentation } from '@/lib/presentation';
import { readGiftDraft, saveGiftDraft } from '@/lib/giftDraft';
import { readDefault, readDraft, starter } from './useDesign';

const look = (wrap: string | undefined, skin: string, assetVersion: number, extra: Record<string, unknown> = {}) => ({
  version: 1,
  assetVersion,
  skin,
  ...(wrap ? { wrap } : {}),
  reveal: 'unfold',
  celebration: 'confetti',
  ...extra,
});
const saved = (value: unknown) => {
  localStorage.setItem('nova.gift.default', typeof value === 'string' ? value : JSON.stringify(value));
  return readDefault();
};
afterEach(() => localStorage.clear());

describe('an editable design is moved to the current edition', () => {
  it.each([
    ['a Red Seal becomes the same seal in blue', look('wax', 'vaporwave', 2), look('wax', 'vaporwave', 5)],
    ['an heirloom gets the new model', look('heirloom', 'amethyst', 2), look('heirloom', 'amethyst', 3)],
    ['Silver Ribbon gives way to Midnight Vinyl', look('present', 'silver', 2), look('present', 'silver', 4)],
    ['Emerald Luxe is printed anew', look('present', 'emerald', 2), look('present', 'emerald', 3)],
    ['Starlight Card gives way to Toronto', look('card', 'starlight', 2), look('card', 'starlight', 3)],
    ['Emerald Note Card stays as it is', look('card', 'emerald', 2), look('card', 'emerald', 2)],
    ['a retired postcard gives way to the first free postcard of the collection', look('card', 'coral', 2), look('card', 'silver', 3)],
    ['the other retired postcard too', look('card', 'signature', 2), look('card', 'silver', 3)],
    ['a current design stays as it is', look('wax', 'holoBlue', 3), look('wax', 'holoBlue', 3)],
    ['an original design stays an original', look('present', 'iceglass', 1), look('present', 'iceglass', 1)],
    ['an original keepsake stays an original', look(undefined, 'heirloom', 1), look(undefined, 'heirloom', 1)],
  ])('%s', (_what, stored, expected) => {
    expect(readDraft(stored)).toEqual(expected);
    expect(saved(stored)).toEqual(expected);
    // What the editor then holds is a design a new gift may carry.
    expect(newPresentationSchema.safeParse(readDraft(stored)).success).toBe(true);
  });

  it('keeps the opening option, the reveal and the inside finish the sender chose', () => {
    expect(readDraft(look('wax', 'signature', 2, { inside: 'coral', reveal: 'instant', celebration: 'none' }))).toEqual(
      look('wax', 'signature', 5, { inside: 'coral', reveal: 'instant', celebration: 'none' })
    );
  });

  it('never gives the editor a design that is not issued, whatever it is handed', () => {
    const wraps = [undefined, 'envelope', 'wax', 'present', 'heirloom', 'card'];
    const skins = ['silver', 'signature', 'coral', 'heirloom', 'holoBlue', 'obsidian', 'auroraUnique', 'starlight'];
    let read = 0;
    for (const assetVersion of [1, 2, 3, 4, 5, 6]) {
      for (const wrap of wraps) {
        for (const skin of skins) {
          const design = readDraft(look(wrap, skin, assetVersion));
          if (!design) continue;
          read += 1;
          expect(newPresentationSchema.safeParse(design).success, [assetVersion, wrap, skin].join(' ')).toBe(true);
        }
      }
    }
    expect(read).toBeGreaterThan(40);
  });
});

describe('a gift on its way keeps the design it was started with', () => {
  it('is read back from this device with its edition 2 design, project and key untouched', () => {
    const draft = {
      owner: 'GOWNER',
      idempotencyKey: 'gift-key-1',
      amount: '3',
      email: 'ana@example.com',
      senderName: 'Dana',
      note: 'Enjoy!',
      expiresInMinutes: 1440,
      projectId: 'proj-1',
      presentation: look('wax', 'vaporwave', 2) as Presentation,
    };
    saveGiftDraft(draft);
    expect(readGiftDraft('GOWNER')).toEqual(draft);
    // A retired postcard too: the project on the server holds that design.
    saveGiftDraft({ ...draft, presentation: look('card', 'coral', 2) as Presentation });
    expect(readGiftDraft('GOWNER')?.presentation).toEqual(look('card', 'coral', 2));
    expect(readGiftDraft('GOWNER')?.projectId).toBe('proj-1');
  });
});

describe('what a default saved by the design preview application does here (same storage key)', () => {
  it('uses a design of the current collection as the visitor\'s own choice', () => {
    expect(saved(look('wax', 'vaporwave', 5))).toEqual(look('wax', 'vaporwave', 5));
    expect(saved(look('card', 'iceglass', 3, { celebration: 'starlight' }))).toEqual(look('card', 'iceglass', 3, { celebration: 'starlight' }));
  });

  it('keeps the ribbon initial of the two gifts that have a ribbon (S21b: the sender can now see and change it)', () => {
    expect(saved(look('present', 'silver', 4, { initial: 'N' }))).toEqual(look('present', 'silver', 4, { initial: 'N' }));
    expect(readDraft(look('present', 'coral', 4, { initial: 'Z' }))).toEqual(look('present', 'coral', 4, { initial: 'Z' }));
    expect(newPresentationSchema.safeParse(readDraft(look('present', 'coral', 4, { initial: 'Z' }))).success).toBe(true);
  });

  it('keeps a finish the visitor has not unlocked, so the form says it is locked instead of hiding it', () => {
    // The points check is the form's and the server's: reading a default never unlocks anything.
    expect(saved(look('wax', 'obsidian', 5))).toEqual(look('wax', 'obsidian', 5));
    expect(saved(look('wax', 'signature', 5, { inside: 'obsidian' }))).toEqual(look('wax', 'signature', 5, { inside: 'obsidian' }));
  });

  it.each([
    ['a retired accessory the preview once saved', look('heirloom', 'heirloom', 3, { charm: 'ruby-heart' })],
    ['the edition 3 print of Silver Ribbon, which this application never issued', look('present', 'silver', 3)],
    ['an edition that does not exist', look('wax', 'signature', 6)],
    ['a finish that does not exist', look('wax', 'neon', 5)],
    ['a field this application does not know', look('wax', 'signature', 5, { model: 'https://example.test/a.glb' })],
    ['an initial that is not one capital letter', look('present', 'silver', 4, { initial: 'ng' })],
    ['a list', [look('wax', 'signature', 5)]],
    ['a number', 5],
    ['a word', '"holoBlue"'],
    ['text that is not JSON', '{not json'],
    ['nothing', null],
  ])('ignores %s and starts the form as usual', (_what, value) => {
    expect(saved(value)).toBeUndefined();
  });

  it('falls back to the earlier saved skin of this device when the default is unreadable', () => {
    localStorage.setItem('soro.skin.sealed', 'coral');
    expect(saved(look('wax', 'signature', 6))).toEqual({ ...starter, skin: 'coral' });
  });
});
