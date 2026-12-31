/**
 * The keepsake contract the settings point at, as this server recorded it.
 *
 * A deployment is recorded only after the ledger confirmed the contract, its
 * issuer and its base URI. LOST (the ledger says the contract is gone) and
 * OUT_OF_STEP (a number was issued that this database does not know) are for
 * ever: nothing new is issued there. Marking either suspends every unfinished
 * request and raises its version, so a worker in flight cannot write.
 *
 * Marking never clears a reserved transaction. It may still land, so its
 * request keeps the issuer's turn until the ledger has answered (see
 * issuerBusy in mint.ts).
 *
 * Marking is for good, so it asks once more, in the transaction that marks,
 * whether the settings still name the deployment. A worker must also still hold
 * its request: what it read before its lease ran out marks nothing.
 */
import type { TicketNftDeployment } from '@prisma/client';
import { TX_OPTIONS, isUniqueViolation, type Db } from '../core.js';
import { ledgerKind, warnOnce, workConfig, type NftConfigOn } from './config.js';
import { nftDb } from './db.js';
import { LedgerUnavailable, ledgerFor, type CollectionRead } from './ledger.js';
import { nftLog } from './log.js';

const CACHE_MS = 10_000;
let cached: { until: number; deployment: TicketNftDeployment } | null = null;

export type DeploymentAnswer =
  | { ok: true; deployment: TicketNftDeployment }
  | {
      ok: false;
      reason: 'misconfigured' | 'ledger_unavailable' | 'deployment_lost' | 'out_of_step';
      /** The recorded deployment, when there is one. */
      deployment: TicketNftDeployment | null;
    };

/**
 * Whether a recorded deployment is on the ledger and network the settings name.
 * The transactions of its requests can then be looked up there, also after the
 * settings have moved on to another contract. A recorded kind that is not one of
 * the known three is on no ledger at all.
 */
export const isReachable = (config: NftConfigOn, deployment: TicketNftDeployment): boolean =>
  ledgerKind(deployment.ledger) === config.ledger && deployment.networkPassphrase === config.networkPassphrase;

/** Whether it is the contract the settings name, whatever issuer and base URI they give with it. */
export const isNamed = (config: NftConfigOn, deployment: TicketNftDeployment): boolean =>
  isReachable(config, deployment) && deployment.collection === config.collection;

/** Whether a recorded deployment is the one the settings name, issuer and base URI included. */
export const isConfigured = (config: NftConfigOn, deployment: TicketNftDeployment): boolean =>
  isNamed(config, deployment) && deployment.issuer === config.issuer && deployment.baseUri === config.baseUri;

const recorded = ({ ledger, networkPassphrase, collection }: NftConfigOn) =>
  nftDb().ticketNftDeployment.findUnique({
    where: { ledger_networkPassphrase_collection: { ledger, networkPassphrase, collection } },
  });

function judge(config: NftConfigOn, deployment: TicketNftDeployment): DeploymentAnswer {
  if (!isConfigured(config, deployment)) {
    warnOnce('deployment_differs');
    return { ok: false, reason: 'misconfigured', deployment };
  }
  if (deployment.state === 'LOST') return { ok: false, reason: 'deployment_lost', deployment };
  if (deployment.state !== 'ACTIVE') return { ok: false, reason: 'out_of_step', deployment };
  cached = { until: Date.now() + CACHE_MS, deployment };
  return { ok: true, deployment };
}

/**
 * The current deployment. With `storedOnly` the ledger is never asked and
 * nothing is written: without a record the answer is ledger_unavailable.
 */
export async function currentDeployment(config: NftConfigOn, { storedOnly = false } = {}): Promise<DeploymentAnswer> {
  if (cached && cached.until > Date.now() && isConfigured(config, cached.deployment)) {
    return { ok: true, deployment: cached.deployment };
  }
  const known = await recorded(config);
  if (known) return judge(config, known);
  if (storedOnly) return { ok: false, reason: 'ledger_unavailable', deployment: null };

  let read: CollectionRead;
  try {
    read = await ledgerFor(config).collection();
  } catch (error) {
    if (error instanceof LedgerUnavailable) return { ok: false, reason: 'ledger_unavailable', deployment: null };
    throw error;
  }
  if (!read.exists || read.issuer !== config.issuer || read.baseUri !== config.baseUri) {
    warnOnce(read.exists ? 'collection_differs' : 'collection_missing');
    return { ok: false, reason: 'misconfigured', deployment: null };
  }
  const { ledger, networkPassphrase, collection, issuer, baseUri } = config;
  try {
    return judge(config, await nftDb().ticketNftDeployment.create({ data: { ledger, networkPassphrase, collection, issuer, baseUri } }));
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // Another process recorded it first.
    const winner = await recorded(config);
    if (!winner) throw error;
    return judge(config, winner);
  }
}

async function retire(tx: Db, deploymentId: string, state: 'LOST' | 'OUT_OF_STEP'): Promise<void> {
  const lost = state === 'LOST';
  // LOST is the stronger statement: it may replace OUT_OF_STEP, never the reverse.
  const { count } = await tx.ticketNftDeployment.updateMany({
    where: { id: deploymentId, state: lost ? { not: 'LOST' } : 'ACTIVE' },
    data: { state, stateAt: new Date() },
  });
  await tx.ticketNftMint.updateMany({
    where: { deploymentId, status: { in: ['REQUESTED', 'SUBMITTED'] } },
    // txXdr, txHash and txMaxTime are left alone on purpose: they hold the issuer's turn.
    data: {
      status: 'SUSPENDED',
      failure: lost ? 'deployment_lost' : 'out_of_step',
      version: { increment: 1 },
      leaseUntil: null,
      leaseToken: null,
    },
  });
  if (count === 1) await nftLog(tx, lost ? 'DEPLOYMENT_LOST' : 'DEPLOYMENT_OUT_OF_STEP', { deploymentId });
}

/**
 * Locks the deployment's row, then asks whether the settings still name it.
 * The deployment always comes before its requests: everything that locks both
 * keeps this order, so two that mark at the same time cannot block each other.
 */
async function mayMark(tx: Db, deploymentId: string): Promise<boolean> {
  await tx.$queryRaw`SELECT "id" FROM "TicketNftDeployment" WHERE "id" = ${deploymentId} FOR UPDATE`;
  const deployment = await tx.ticketNftDeployment.findUnique({ where: { id: deploymentId } });
  const config = workConfig();
  return deployment !== null && config.on && isConfigured(config, deployment);
}

/**
 * The ledger positively said the contract is gone. Transaction fields, attempts
 * and history stay. `stillHeld` is a worker's own fence, asked in the same
 * transaction: false marks nothing. The answer says whether it was marked.
 */
export async function markLost(deploymentId: string, stillHeld: (tx: Db) => Promise<boolean> = async () => true): Promise<boolean> {
  const marked = await nftDb().$transaction(
    async (tx) => {
      if (!(await mayMark(tx, deploymentId)) || !(await stillHeld(tx))) return false;
      await retire(tx, deploymentId, 'LOST');
      return true;
    },
    // Each statement must see what was committed before its lock was granted.
    { ...TX_OPTIONS, isolationLevel: 'ReadCommitted' }
  );
  if (marked) cached = null;
  return marked;
}

/** A number this database does not know was issued. Joins the caller's transaction. False: the settings have moved on, nothing is marked. */
export async function markOutOfStep(deploymentId: string, tx: Db): Promise<boolean> {
  if (!(await mayMark(tx, deploymentId))) return false;
  await retire(tx, deploymentId, 'OUT_OF_STEP');
  cached = null;
  return true;
}
