/**
 * A design in a real PostgreSQL jsonb column: QrEvent.metadata, where the look of a gift and of a
 * ticket is kept. PostgreSQL does not keep the order of an object's keys, so "returned as chosen"
 * is only proven where the value has really been through the database.
 *
 * Checked here: each of the 22 current designs comes back as chosen (UI integration, step S19),
 * and every sample recorded before that step (fixtures built at f97481a) is answered with the
 * same bytes as then. Also that the samples, and the other presentation tests, hold a stored
 * design in the key order PostgreSQL really returns.
 *
 * Gate: RUN_DB_TESTS=true on the throwaway, migrated database of scripts/rehearsal/db-suites.mjs.
 */
import './setup';
import { readFileSync } from 'node:fs';
import { Prisma, type PrismaClient } from '@prisma/client';
import { Keypair } from '@stellar/stellar-sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { giftWords, storedPresentation } from '../lib/gift-design.js';
import { EDITIONS_3_TO_5_ISSUED, currentDesigns, newPresentationSchema, readPresentation } from '../shared/presentation.js';

type Sample = { about: string; stored: string; returned: string };
const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/presentation-stored-editions-1-2.json', import.meta.url), 'utf8')
) as { samples: Sample[] };

let prisma: PrismaClient;
let eventId = '';
/** Writes the metadata to a ledger row and answers what the database then returns for it. */
async function throughTheDatabase(metadata: Prisma.InputJsonValue | null) {
  await prisma.qrEvent.update({ where: { id: eventId }, data: { metadata: metadata ?? Prisma.DbNull } });
  return (await prisma.qrEvent.findUniqueOrThrow({ where: { id: eventId }, select: { metadata: true } })).metadata as
    | { presentation?: Record<string, unknown> }
    | null;
}
/** The order the other tests assume: an object's keys by length, then by bytes. */
const byLengthThenBytes = (keys: string[]) => [...keys].sort((a, b) => a.length - b.length || (a < b ? -1 : 1));

describe.skipIf(process.env.RUN_DB_TESTS !== 'true')('a design kept in PostgreSQL (QrEvent.metadata, jsonb)', () => {
  beforeAll(async () => {
    ({ prisma } = await import('../db/client.js'));
    const at = new Date();
    const project = await prisma.project.create({
      data: {
        name: 'Designs',
        ownerWallet: Keypair.random().publicKey(),
        kind: 'STANDARD',
        status: 'DRAFT',
        budget: '3',
        assetCode: 'XLM',
        qrEvent: {
          create: {
            eventType: 'DIRECT', poolSize: 1, startAt: at, endAt: at, redemptionEndsAt: new Date(at.getTime() + 3_600_000),
            amountAtomic: 30_000_000n, fundedAtomic: 0n, graceMinutes: 0,
          },
        },
      },
      select: { qrEvent: { select: { id: true } } },
    });
    eventId = project.qrEvent!.id;
  });
  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it('returns each of the 22 current designs as chosen, with its edition, opening option and note', async () => {
    expect(currentDesigns).toHaveLength(22);
    for (const { wrap, skin, assetVersion } of currentDesigns) {
      for (const celebration of ['none', 'starlight', 'confetti'] as const) {
        const initial = assetVersion === 4 ? { initial: 'N' } : {};
        const chosen = newPresentationSchema.parse({ version: 1, assetVersion, ...initial, skin, wrap, reveal: 'unfold', celebration });
        const back = await throughTheDatabase({ presentation: chosen, note: 'Enjoy!', senderName: 'Dana' });
        // The database returns the keys in its own order, not the one they were written in.
        expect(Object.keys(back!.presentation!)).toEqual(byLengthThenBytes(Object.keys(chosen)));
        expect(JSON.stringify(readPresentation(back))).toBe(JSON.stringify(chosen));
        // The answer to the sender's own prepare (lib/gift-design.ts line 58) still parses with the name the
        // write sites import, so it knows a design of editions 3 to 5 only once the gate is open.
        expect(storedPresentation(back)).toEqual(EDITIONS_3_TO_5_ISSUED || chosen.assetVersion <= 2 ? chosen : null);
        expect(giftWords(back)).toEqual({ note: 'Enjoy!', senderName: 'Dana' });
      }
    }
  }, 60_000);

  it('answers every sample recorded before editions 3 to 5 with the same bytes, after a real round trip', async () => {
    const changed: Array<{ about: string; before: string; now: string }> = [];
    for (const sample of fixture.samples) {
      const stored = JSON.parse(sample.stored) as { presentation?: Record<string, unknown> } | null;
      const back = await throughTheDatabase(stored as Prisma.InputJsonValue | null);
      const now = JSON.stringify(readPresentation(back));
      if (now !== sample.returned) changed.push({ about: sample.about, before: sample.returned, now });
      // The sample holds the design in the order PostgreSQL really returns it (but for the few kept in the order a browser sends).
      const asTheDatabaseKeepsIt = !sample.about.startsWith('no readable design') && !sample.about.endsWith('keys as sent');
      if (stored?.presentation && typeof stored.presentation === 'object' && asTheDatabaseKeepsIt) {
        expect(JSON.stringify(back!.presentation), sample.about).toBe(JSON.stringify(stored.presentation));
      }
    }
    expect(changed).toEqual([]);
    expect(fixture.samples).toHaveLength(254);
  }, 120_000);
});
