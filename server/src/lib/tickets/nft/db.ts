/**
 * The database connections of "Save as NFT": a small pool of its own.
 *
 * The door, the wallet and everything else in this process share one pool. NFT
 * work never takes a connection from it, so however many guests save, however
 * often a wallet asks for metadata and however long a ledger call takes, a scan
 * at the door finds the same connections as without the feature.
 *
 * The lanes in limit.ts share these connections out: no more callers work at
 * once than there are connections here, so nobody waits inside the pool either.
 * For that to hold, code inside a transaction uses its `tx` only and never asks
 * for nftDb() again: that would be a second connection for one place in a lane.
 */
import { PrismaClient } from '@prisma/client';

/** Guests 2, the sweep 1, the organizer 1, public metadata 1. */
export const NFT_DB_CONNECTIONS = 5;
/** What these connections call themselves, so that PostgreSQL's own list (pg_stat_activity) tells the two pools apart. */
const APPLICATION_NAME = 'novapass-nft';

let client: PrismaClient | undefined;

/** The same database as the rest of the server, with this pool's own size and name. Never logged, never quoted in an error. */
function ownAddress(): string {
  try {
    const url = new URL(process.env.DATABASE_URL ?? '');
    // Both replace what the shared address may say about the shared pool. Everything else in it stays.
    url.searchParams.set('connection_limit', String(NFT_DB_CONNECTIONS));
    url.searchParams.set('application_name', APPLICATION_NAME);
    return url.href;
  } catch {
    // The original error quotes the address, so it is neither passed on nor kept as the cause.
    throw new Error('save as NFT: the database address cannot be read');
  }
}

/** Created on first use. With the feature and its reconcile mode both off there is no second pool at all. */
export function nftDb(): PrismaClient {
  if (!client) {
    if (process.env.PASS_NFT !== '1' && process.env.PASS_NFT_RECONCILE !== '1') {
      throw new Error('save as NFT is switched off');
    }
    // No log of its own: Prisma's messages can name the database host. Callers log a code.
    client = new PrismaClient({ datasourceUrl: ownAddress(), log: [] });
  }
  return client;
}
