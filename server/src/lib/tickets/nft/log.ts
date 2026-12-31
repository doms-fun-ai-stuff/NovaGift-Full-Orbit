/**
 * The NFT code's own log table. Ids and outcome codes only: never an address,
 * an edition number, a name, a session, a seed or a transaction. TicketAudit is
 * not used, because its rows reference the event the door locks.
 */
import type { Db } from '../core.js';

export type NftLogCode =
  | 'PILOT_ENABLED'
  | 'PILOT_DISABLED'
  | 'KEEPSAKE_MISSING'
  | 'REQUESTED'
  | 'SAVED'
  | 'MOVED'
  | 'FAILED'
  | 'BLOCKED'
  | 'DEPLOYMENT_LOST'
  | 'DEPLOYMENT_OUT_OF_STEP';

export interface NftLogRefs {
  mintId?: string;
  admissionId?: string;
  deploymentId?: string;
  /** Outcome codes and row ids. */
  detail?: Record<string, string>;
}

/** Codes and row ids are lower case; a Stellar address, a bare number or free text is not. */
const PLAIN_CODE = /^(?=.*[a-z])[a-z0-9_-]{1,40}$/;

/** Writes one row. With `once`, at most one row of this code for this admission, however many requests ask. */
export async function nftLog(db: Db, code: NftLogCode, refs: NftLogRefs = {}, { once = false } = {}): Promise<void> {
  const { detail, ...ids } = refs;
  const codes = detail && Object.fromEntries(Object.entries(detail).map(([k, v]) => [k, PLAIN_CODE.test(v) ? v : 'omitted']));
  await db.ticketNftLog.createMany({
    data: [{ ...ids, code, ...(codes ? { detail: codes } : {}), ...(once ? { id: `${code}:${refs.admissionId}` } : {}) }],
    skipDuplicates: true,
  });
}

/** What the server log may say about an unexpected failure: its code or kind, never its message, which can quote a row. */
export function failureCode(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string') return code.slice(0, 60);
  return error instanceof Error ? error.name : 'unknown';
}
