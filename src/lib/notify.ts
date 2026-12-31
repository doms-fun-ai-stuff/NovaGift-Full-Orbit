import { toast } from 'sonner';
import { getSessionToken } from './session';

interface NotifyRecipientParams {
  envelopeId: string;
  amountUsd: number;
  skinId?: string;
}

type NotifyApiEnvelope = { ok: true; data: { queued: boolean; reason?: string } };

function isNotifyEnvelope(x: unknown): x is NotifyApiEnvelope {
  return (
    typeof x === 'object' &&
    x !== null &&
    'ok' in x &&
    'data' in x &&
    (x as Record<string, unknown>).ok === true &&
    typeof ((x as Record<string, unknown>).data as Record<string, unknown>)?.queued === 'boolean'
  );
}

/**
 * Notify recipient about a funded envelope.
 * Calls server-side endpoint with JWT auth.
 * recipientEmail is derived server-side from the EmailInvite record.
 */
export async function notifyRecipient({
  envelopeId,
  amountUsd,
  skinId,
}: NotifyRecipientParams): Promise<boolean> {
  try {
    const apiUrl = import.meta.env.VITE_API_URL || 'http://localhost:4000';

    const body = JSON.stringify({
      envelopeId,
      amountUsd,
      skinId,
    });

    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = getSessionToken();
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    const response = await fetch(`${apiUrl}/api/notify/envelope-funded`, {
      method: 'POST',
      headers,
      body,
    });

    if (!response.ok) {
      return false;
    }

    const ct = response.headers.get('content-type') || '';
    if (!ct.includes('application/json')) {
      return false;
    }

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      return false;
    }

    if (!isNotifyEnvelope(json)) {
      return false;
    }

    if (json.data.queued) {
      toast.success('We emailed the recipient a claim link.');
      return true;
    }

    // no_email_invite / already_queued — silent no-op
    return false;
  } catch (error) {
    console.error('Failed to notify recipient:', error);
    return false;
  }
}
