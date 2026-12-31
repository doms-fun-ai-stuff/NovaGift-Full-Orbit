import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

// A proof only assigns a rate budget. It never authorizes a payment, substitutes
// for the ticket itself or changes any event, wallet or funding check.
type Ticket = { id: string; qrEvent: { projectId: string } };
export type TicketScope = { project: string; ticket: string };
const fingerprint = (id: string) => createHash('sha256').update(id).digest('base64url');
const lifetime = 15 * 60_000;

export function scopeOf(row: Ticket): TicketScope {
  return { project: fingerprint(row.qrEvent.projectId), ticket: fingerprint(row.id) };
}

// Also bind the database identities in case a deleted code is ever reissued.
export function matchesTicket(scope: TicketScope | undefined, row: Ticket): boolean {
  if (!scope) return true;
  const current = scopeOf(row);
  return current.ticket === scope.ticket && current.project === scope.project;
}

function signature(secret: string, code: string, fields: string) {
  // Domain separation from session tokens. No JWT parser accepts a ticket proof.
  return createHmac('sha256', secret)
    .update(JSON.stringify(['novagift/qr-budget/v1', code, fields]))
    .digest('base64url');
}

// Each successful ticket GET refreshes the proof, including receipt polls.
// Inactive tickets receive read-only proofs.
export function issueTicketProof(code: string, row: Ticket, active: boolean): string | undefined {
  const secret = process.env.JWT_SECRET;
  if (!secret || row.qrEvent.projectId == null || !row.id) return undefined;
  const { project, ticket } = scopeOf(row);
  const fields = [Date.now() + lifetime, active ? 'open' : 'read', project, ticket].join('.');
  return fields + '.' + signature(secret, code, fields);
}

/**
 * Whose ticket this is, for the counters alone. The time in the proof is when a page renews it, and no reason to refuse:
 * whoever holds an old one knows the code, so they are still counted by their own ticket.
 */
export function verifyTicketProof(proof: string | undefined, code: string, readOnly: boolean): TicketScope | undefined {
  const secret = process.env.JWT_SECRET;
  if (!secret || !proof || proof.length > 160) return;
  const parts = /^(\d{13})\.(open|read)\.([\w-]{43})\.([\w-]{43})\.([\w-]{43})$/.exec(proof);
  if (!parts) return;
  const [, , permission, project, ticket, mac] = parts;
  if (!readOnly && permission !== 'open') return;
  const expected = signature(secret, code, proof.slice(0, -44));
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return;
  return { project, ticket };
}
