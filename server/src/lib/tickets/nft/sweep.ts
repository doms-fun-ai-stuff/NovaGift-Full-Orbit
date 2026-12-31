/**
 * Recovery without a click: each API process looks at requests when it starts
 * and every 10 seconds after that. On the ledger and network its settings name
 * it takes, whatever contract they belong to:
 *
 * - Open requests. One of the contract the settings name is moved forward. One
 *   of another contract is finished by nobody any more: its transaction is
 *   resolved by reading only, and then the request is suspended.
 * - Requests that are over, but hold a transaction nobody knows the end of:
 *   only looked up, because each of them keeps its issuer's turn until then.
 *   When the attempt's record is not whole not even that: such a request is
 *   marked attempt_record_mismatch and keeps the turn until a person has looked.
 *
 * One request at a time, each under its own lease, so several processes never
 * work on the same one. A pass has a lane and a database connection of its own
 * (limit.ts, db.ts): it takes none from the door and waits for no guest.
 *
 * With the feature off and PASS_NFT_RECONCILE=1 a pass reads and records what
 * became of earlier requests, and signs and sends nothing.
 */
import { logger } from '../../log.js';
import { workConfig, type NftConfigOn } from './config.js';
import { nftDb } from './db.js';
import { sweepSlot } from './limit.js';
import { failureCode } from './log.js';
import { UNRESOLVED, advanceQuietly } from './mint.js';

const EVERY_MS = 10_000;
const BATCH = 5;
/** No further request is started after this long, so that a slow ledger cannot keep one pass going for minutes. */
const PASS_MS = 20_000;

let timer: NodeJS.Timeout | undefined;

/** The next requests to look at: the ones nobody has looked at for the longest time first, so that every one gets its turn. */
const nextRequests = ({ ledger, networkPassphrase }: NftConfigOn): Promise<Array<{ id: string }>> =>
  nftDb().ticketNftMint.findMany({
    where: {
      deployment: { ledger, networkPassphrase },
      AND: [
        { OR: [{ status: { in: ['REQUESTED', 'SUBMITTED'] } }, UNRESOLVED] },
        { OR: [{ leaseUntil: null }, { leaseUntil: { lt: new Date() } }] },
      ],
    },
    select: { id: true },
    // Every look at a request writes its lease, and with it updatedAt.
    orderBy: { updatedAt: 'asc' },
    take: BATCH,
  });

/** One pass, unless one is at work in this process already. Never throws. */
export async function sweepOnce(): Promise<void> {
  try {
    const config = workConfig();
    if (!config.on) return;
    await sweepSlot(async () => {
      const until = Date.now() + PASS_MS;
      for (const { id } of await nextRequests(config)) {
        if (Date.now() >= until) return;
        // Nobody waits for it, so the request's own lease is the only limit (work in mint.ts).
        await advanceQuietly(id, Infinity);
      }
    });
  } catch (error) {
    logger.error({ failure: failureCode(error) }, 'save as NFT sweep failed');
  }
}

/** Starts the sweep once per process, unless the sweep is switched off, or both the feature and reconciling are. */
export function startNftSweep(): void {
  if (timer || process.env.PASS_NFT_SWEEP === '0' || !workConfig().on) return;
  timer = setInterval(() => void sweepOnce(), EVERY_MS);
  timer.unref();
  void sweepOnce();
}
