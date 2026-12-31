/**
 * How much "Save as NFT" may do at once in one process: four lanes.
 *
 * NFT work has a small pool of database connections of its own (db.ts), so none
 * of it can take one from the door. Each lane has a fixed share of that pool,
 * and the shares add up to the whole of it. One lane never waits for another: a
 * full guest queue or a flood of metadata reads cannot keep the sweep, the
 * organizer or a guest out.
 *
 * One place in a lane is one connection. Work inside a lane therefore does one
 * database call or one transaction at a time, and never asks for a second place
 * in its own lane: two calls that each hold one and wait for another would wait
 * for ever.
 */
import { TicketRefused } from '../core.js';

/** This lane is at work and its queue is full. Nothing was started. */
export class NftBusy extends TicketRefused {
  constructor() {
    super(503, 'nft_busy', 'Please try again in a moment.');
  }
}

/** How many calls work at once in each lane. Together they are NFT_DB_CONNECTIONS. */
export const AT_WORK = { guests: 2, sweep: 1, organizer: 1, metadata: 1 } as const;

/** Up to `atWork` calls at once, up to `waiting` more in order of arrival; the next one is refused. */
function queue(places: { atWork: number; waiting: number }) {
  let busy = 0;
  const line: Array<() => void> = [];
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (busy < places.atWork) {
      busy += 1;
    } else {
      if (line.length >= places.waiting) throw new NftBusy();
      // Whoever finishes hands its place over, so `busy` stays as it is and no newcomer can slip in between.
      await new Promise<void>((resolve) => line.push(resolve));
    }
    try {
      return await run();
    } finally {
      const next = line.shift();
      if (next) next();
      else busy -= 1;
    }
  };
}

/** Guests: 2 at work, 6 waiting, the 9th refused. */
export const nftSlot = queue({ atWork: AT_WORK.guests, waiting: 6 });

/** The organizer's pilot switch: 1 at work, 2 waiting, the 4th refused. */
export const organizerSlot = queue({ atWork: AT_WORK.organizer, waiting: 2 });

/** The public metadata read: 1 at work, 4 waiting, the 6th refused. */
export const metadataSlot = queue({ atWork: AT_WORK.metadata, waiting: 4 });

let sweeping = false;

/**
 * The sweep, reconciling included: 1 at work. It never waits and is never
 * refused, whatever the other lanes do. A pass that finds the lane taken does
 * not run: the answer is undefined, and the next pass comes in a few seconds.
 */
export async function sweepSlot<T>(run: () => Promise<T>): Promise<T | undefined> {
  if (sweeping) return undefined;
  sweeping = true;
  try {
    return await run();
  } finally {
    sweeping = false;
  }
}
