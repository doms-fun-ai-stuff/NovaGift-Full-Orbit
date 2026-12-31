/**
 * The design contract as the browser sees it. src/lib/presentation.ts re-exports the server's
 * module (server/src/shared/presentation.ts): there is no second copy to keep in step.
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SKIN,
  EDITIONS_3_TO_5_ISSUED,
  currentDesigns,
  newPresentationSchema,
  presentationSchema,
  readPresentation,
  storedPresentationSchema,
} from '@/lib/presentation';
import { readDefault, starter } from '@/components/gift/useDesign';
import { edition } from '@/components/gift/editions';

describe('the shared design contract in the browser', () => {
  it('is the server module: both schemas, the 22 current designs and the free default', () => {
    expect(currentDesigns).toHaveLength(22);
    expect(DEFAULT_SKIN).toBe('silver');
    const blueSeal = { version: 1, assetVersion: 5, skin: 'signature', wrap: 'wax', reveal: 'unfold', celebration: 'starlight' };
    expect(newPresentationSchema.safeParse(blueSeal).success).toBe(true);
    expect(readPresentation({ presentation: blueSeal })).toEqual(blueSeal);
    const redSeal = { ...blueSeal, assetVersion: 2 };
    expect(storedPresentationSchema.safeParse(redSeal).success).toBe(true);
    expect(readPresentation({ presentation: redSeal })).toEqual(redSeal);
  });

  it('issues editions 3 to 5 now that every one of the 22 designs is drawn with its own picture', () => {
    expect(EDITIONS_3_TO_5_ISSUED).toBe(true);
    // The preview keeps its saved default under the same storage key as this application: a design of the
    // collection found there is used like the visitor's own choice (the rest is in useDesign.test.ts).
    localStorage.setItem('nova.gift.default', JSON.stringify({ version: 1, assetVersion: 5, skin: 'signature', wrap: 'wax', reveal: 'unfold', celebration: 'starlight' }));
    try {
      expect(readDefault()).toEqual({ version: 1, assetVersion: 5, skin: 'signature', wrap: 'wax', reveal: 'unfold', celebration: 'starlight' });
    } finally {
      localStorage.removeItem('nova.gift.default');
    }
  });

  it('starts every new design with Starlight on open', () => {
    expect(starter.celebration).toBe('starlight');
    expect(starter.reveal).toBe('unfold');
  });

  it('starts the gift form with Signature Ivory in its current edition, a design the new-gift schema accepts', () => {
    // Until S20 this was an edition 2 seal, which the new-gift schema refuses: that was the reason the
    // write routes could not take newPresentationSchema. The catalogue has moved; the reason is gone.
    const start = { ...starter, ...edition('wax') };
    expect(start).toMatchObject({ assetVersion: 5, wrap: 'wax', skin: 'signature' });
    expect(presentationSchema.safeParse(start).success).toBe(true);
    expect(newPresentationSchema.safeParse(start).success).toBe(true);
  });
});
