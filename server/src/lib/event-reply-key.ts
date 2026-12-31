import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * The proof that a browser collected a ticket's gift, given out once: in the answer to the collection that was
 * accepted (a scan, or a saved spot). It is worked out from the claim, not stored, so booking a claim writes nothing
 * for it. A ticket's code, link, picture, receipt or payout never contain it, and no other answer repeats it.
 *
 * It names its claim (the ticket of a scan, the pass of a saved spot), which is no secret, followed by the part only
 * this server can make. It proves who may thank, and nothing else: whether there is a paid gift is decided from the
 * server's own records (lib/event-thanks.ts).
 */
const PREFIX = 'novagift/event-reply/v1:'; // no session token or ticket proof is ever signed over this

const macOf = (secret: string, claimId: string) => createHmac('sha256', secret).update(PREFIX + claimId).digest('hex');

/**
 * The key of a claim, or none. It is made after the collection was booked, so it never throws: whatever is missing or
 * fails here, the guest gets the answer of the gift that is being paid, without the optional key.
 */
export function eventReplyKey(claimId: string): string | undefined {
  try {
    const secret = process.env.JWT_SECRET;
    return secret ? claimId + '.' + macOf(secret, claimId) : undefined;
  } catch {
    return undefined;
  }
}

/** The claim a request proves it collected, from its Authorization header; undefined for anything else. */
export function claimProvenBy(authorization: string | undefined): string | undefined {
  const secret = process.env.JWT_SECRET;
  const parts = /^EventReply ([\w-]{1,64})\.([a-f0-9]{64})$/.exec(authorization ?? '');
  if (!secret || !parts) return undefined;
  const [, claimId, mac] = parts;
  return timingSafeEqual(Buffer.from(mac, 'hex'), Buffer.from(macOf(secret, claimId), 'hex')) ? claimId : undefined;
}
