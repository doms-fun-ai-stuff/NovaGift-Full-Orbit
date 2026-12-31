import { describe, expect, it } from 'vitest';
import { TicketRefused } from '../../core.js';
import { NFT_DB_CONNECTIONS } from '../db.js';
import { AT_WORK, NftBusy, metadataSlot, nftSlot, organizerSlot, sweepSlot } from '../limit.js';

/** Lets everything that can go on without us go on. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Pieces of work that run until they are told to end, and what was seen of them. */
function workshop() {
  const started: number[] = [];
  const ends: Array<() => void> = [];
  const seen = { atWork: 0, most: 0 };
  const piece = (name: number) => async () => {
    started.push(name);
    seen.atWork += 1;
    seen.most = Math.max(seen.most, seen.atWork);
    await new Promise<void>((resolve) => (ends[name] = resolve));
    seen.atWork -= 1;
    return name;
  };
  /** Ends everything, what only starts on the way included. */
  const finish = async () => {
    for (let i = 0; i < started.length; i += 1) {
      ends[started[i]]();
      await settle();
    }
  };
  return { started, ends, seen, piece, finish };
}

const upTo = (count: number) => Array.from({ length: count }, (_, name) => name);

const queues = [
  { name: 'guests', slot: nftSlot, atWork: 2, waiting: 6 },
  { name: 'the organizer', slot: organizerSlot, atWork: 1, waiting: 2 },
  { name: 'public metadata', slot: metadataSlot, atWork: 1, waiting: 4 },
];

describe.each(queues)('the lane of $name', ({ slot, atWork, waiting }) => {
  it(`works on ${atWork}, keeps ${waiting} waiting in order and refuses the next`, async () => {
    const { started, ends, seen, piece, finish } = workshop();
    const places = atWork + waiting;
    const calls = upTo(places).map((name) => slot(piece(name)));
    await settle();
    expect(started).toEqual(upTo(atWork));

    const refused = await slot(piece(places)).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(NftBusy);
    expect(refused).toBeInstanceOf(TicketRefused);
    expect(refused).toMatchObject({ status: 503, code: 'nft_busy', message: 'Please try again in a moment.' });

    ends[0]();
    await settle();
    expect(started).toEqual(upTo(atWork + 1));
    // One place in the queue is free again, and only one.
    const late = slot(piece(places));
    await expect(slot(piece(places + 1))).rejects.toBeInstanceOf(NftBusy);

    await finish();
    expect(await Promise.all([...calls, late])).toEqual(upTo(places + 1));
    expect(started).toEqual(upTo(places + 1));
    expect(seen).toEqual({ atWork: 0, most: atWork });
  });

  it('gives the place of failed work to the next one', async () => {
    const fail = () => slot(async () => Promise.reject(new Error('broken')));
    const failures = await Promise.allSettled([fail(), fail(), fail()]);
    expect(failures.map((failure) => failure.status)).toEqual(Array(3).fill('rejected'));

    const { started, piece, finish } = workshop();
    const calls = upTo(atWork).map((name) => slot(piece(name)));
    await settle();
    expect(started).toEqual(upTo(atWork));
    await finish();
    expect(await Promise.all(calls)).toEqual(upTo(atWork));
  });
});

describe('a place that is handed over', () => {
  it('does not let a newcomer in between', async () => {
    const { ends, seen, piece, finish } = workshop();
    const calls = upTo(3).map((name) => nftSlot(piece(name)));
    await settle();
    // The newcomer asks in the same moment in which the first piece ends.
    ends[0]();
    calls.push(nftSlot(piece(3)));
    await settle();
    expect(seen).toEqual({ atWork: 2, most: 2 });
    await finish();
    expect(await Promise.all(calls)).toEqual([0, 1, 2, 3]);
    expect(seen.most).toBe(2);
  });
});

describe('the lane of the sweep', () => {
  it('runs one pass at a time, and a pass that finds it taken does not run', async () => {
    const { started, ends, piece } = workshop();
    const first = sweepSlot(piece(0));
    await settle();
    // Answered at once: it neither waits nor is refused.
    expect(await sweepSlot(piece(1))).toBeUndefined();
    expect(started).toEqual([0]);

    ends[0]();
    expect(await first).toBe(0);
    const next = sweepSlot(piece(2));
    await settle();
    expect(started).toEqual([0, 2]);
    ends[2]();
    expect(await next).toBe(2);
  });

  it('is free again after a pass that failed', async () => {
    await expect(sweepSlot(async () => Promise.reject(new Error('broken')))).rejects.toThrow('broken');
    expect(await sweepSlot(async () => 'the next pass')).toBe('the next pass');
  });
});

describe('the lanes together', () => {
  interface Lane {
    name: string;
    slot: <T>(run: () => Promise<T>) => Promise<T | undefined>;
    /** At work and waiting: with this many it is full. */
    places: number;
  }
  const lanes: Lane[] = [
    ...queues.map(({ name, slot, atWork, waiting }) => ({ name, slot, places: atWork + waiting })),
    { name: 'the sweep', slot: sweepSlot, places: 1 },
  ];

  it.each(lanes)('let $name in at once while every other lane is full', async ({ name, slot }) => {
    const { started, ends, piece, finish } = workshop();
    let next = 1;
    const others = lanes
      .filter((lane) => lane.name !== name)
      .flatMap((lane) => upTo(lane.places).map(() => lane.slot(piece(next++))));
    await settle();

    const mine = slot(piece(0));
    await settle();
    expect(started).toContain(0);
    ends[0]();
    expect(await mine).toBe(0);

    await finish();
    expect(await Promise.all(others)).toHaveLength(next - 1);
  });

  it('never need more connections than the pool of the NFT code has', async () => {
    const { seen, piece, finish } = workshop();
    let next = 0;
    const all = lanes.flatMap((lane) => upTo(lane.places).map(() => lane.slot(piece(next++))));
    await settle();
    expect(seen.atWork).toBe(NFT_DB_CONNECTIONS);
    await finish();
    await Promise.all(all);
    expect(seen).toEqual({ atWork: 0, most: NFT_DB_CONNECTIONS });
    expect(Object.values(AT_WORK).reduce<number>((sum, places) => sum + places, 0)).toBe(NFT_DB_CONNECTIONS);
  });
});
