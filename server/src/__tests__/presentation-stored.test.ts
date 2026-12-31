/**
 * Stored gifts keep their design. What readPresentation answered for stored gift metadata
 * BEFORE the design contract learned editions 3 to 5 (UI integration, step S19) is what it
 * answers now, byte for byte.
 *
 * fixtures/presentation-stored-editions-1-2.json was built from the schema at f97481a, before
 * that schema was changed: every design it accepted (65 of the original set, 20 of edition 2),
 * each as chosen and with a different inside finish, the six opening options in turn, with the
 * keys in the order PostgreSQL returns a jsonb object, and what a gift with no readable design
 * looks like. It is never edited by hand: a contract that needs a sample changed has changed
 * what a recipient sees.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readPresentation } from '../shared/presentation.js';

type Sample = { about: string; stored: string; returned: string };
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/presentation-stored-editions-1-2.json', import.meta.url), 'utf8')
) as { builtFrom: string; acceptedDesigns: Record<string, number>; samples: Sample[] };
const unreadable = (sample: Sample) => sample.about.startsWith('no readable design');

describe('a stored gift is read as it was before editions 3 to 5 (fixtures built at f97481a)', () => {
  it('the fixture holds a sample of every design the earlier schema accepted (a check of the file, not of the code)', () => {
    expect(fixture.builtFrom).toContain('f97481a');
    expect(fixture.acceptedDesigns).toEqual({ 'edition 1': 65, 'edition 2': 20 });
    expect(fixture.samples).toHaveLength(254);
    expect(fixture.samples.filter(unreadable)).toHaveLength(12);
  });

  it('answers the same bytes for every sample', () => {
    const changed = fixture.samples
      .map((sample) => ({ about: sample.about, before: sample.returned, now: JSON.stringify(readPresentation(JSON.parse(sample.stored))) }))
      .filter(({ before, now }) => before !== now);
    expect(changed).toEqual([]);
  });

  it('answers a readable design as it was stored: design, edition, finishes and opening option', () => {
    for (const sample of fixture.samples.filter((each) => !unreadable(each))) {
      const stored = JSON.parse(sample.stored) as { presentation: unknown };
      expect(readPresentation(stored), sample.about).toEqual(stored.presentation);
    }
  });

  it('answers a gift with no readable design with the quiet default look, never one chosen today', () => {
    for (const sample of fixture.samples.filter(unreadable)) {
      const legacy = (JSON.parse(sample.stored) as { skinId?: string } | null)?.skinId;
      const skin = legacy === 'coral' || legacy === 'obsidian' || legacy === 'amethyst' ? legacy : 'silver';
      expect(readPresentation(JSON.parse(sample.stored)), sample.about).toEqual({ version: 1, assetVersion: 1, skin, reveal: 'instant', celebration: 'none' });
    }
  });
});
