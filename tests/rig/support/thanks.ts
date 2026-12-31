import { Keypair } from '@stellar/stellar-sdk';
import type { Rig } from './rig';

/**
 * Setup only (sim): the recipient of a personal gift claims it and sends a thank-you with the same requests the
 * recipient's page makes under thank-you contract revision 2: the redemption answer carries a reply key once,
 * and the reply is authorised by that key alone. The link and the key stay in memory; nothing here prints one.
 * Returns null when the thank-you was saved, or a short reason (no secrets) when this build could not do it.
 */
export async function claimAndThankWithReplyKey(rig: Rig, link: string, text: string, timeoutMs = 90_000): Promise<string | null> {
  const token = new URL(link).pathname.split('/').pop() ?? '';
  const json = { 'content-type': 'application/json' };
  const redeem = await fetch(`${rig.web}/api/qr/passes/${token}/redeem`, { method: 'POST', headers: json, body: JSON.stringify({ wallet: Keypair.random().publicKey() }) });
  if (redeem.status !== 200) return `the gift could not be claimed (HTTP ${redeem.status})`;
  const { replyKey } = (await redeem.json()) as { replyKey?: string };
  if (!replyKey) return 'the redemption answer carried no reply key';
  let payoutId = '';
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const pass = (await (await fetch(`${rig.web}/api/qr/passes/${token}`)).json()) as { payout?: { id: string; status: string } | null };
    payoutId = pass.payout?.id ?? '';
    if (pass.payout?.status === 'confirmed') break;
    if (Date.now() > deadline) return 'the payout was not confirmed in time';
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  const reply = await fetch(`${rig.web}/api/thanks/gifts/${encodeURIComponent(payoutId)}`, { method: 'POST', headers: { ...json, authorization: `GiftReply ${replyKey}` }, body: JSON.stringify({ text }) });
  return reply.status === 200 ? null : `the thank-you was not saved (HTTP ${reply.status})`;
}
