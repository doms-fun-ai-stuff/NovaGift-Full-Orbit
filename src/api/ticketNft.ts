/**
 * "Save as NFT" for an admitted guest's keepsake (NG-PASS-001, private pilot).
 * Two endpoints, the guest's and the organizer's, called only when the web half of the opt-in flag
 * is on.
 */
import { ApiError } from '@/lib/api/errors';
import { errorCode, errorText, requestJson } from './http';
import { guestStore } from './tickets';

/** The web half of the opt-in pilot flag (the API has PASS_NFT=1). */
export function passNftEnabled(): boolean {
  return import.meta.env.VITE_PASS_NFT === 'true';
}

/**
 * This copy's keepsake ledger is the local stand-in. The launcher writes the setting only for such a
 * copy, so that a host reads it before anything is offered. It says nothing about the network of the
 * gifts. After an offer the server's own answer decides what the notice says (setNftPilot).
 */
export function passNftSimulated(): boolean {
  return import.meta.env.VITE_PASS_NFT_SIMULATED === 'true';
}

export type NftState =
  | 'none'
  | 'pending'
  | 'saved'
  | 'moved'
  | 'failed'
  | 'blocked'
  | 'suspended'
  | 'lost';

export type NftReason =
  | 'not_enabled'
  | 'misconfigured'
  | 'not_admitted'
  | 'keepsake_missing'
  | 'other_design'
  | 'ledger_unavailable'
  | 'artwork_unverified'
  | 'deployment_lost'
  | 'out_of_step'
  | 'editions_exhausted';

/**
 * The only shape the page sees; mirrors the server's NftView (server/src/lib/tickets/nft/view.ts).
 * Without the guest's own live session exactly `state` and `message` are sent. That message says
 * itself when the request, or without one this server's ledger, is a simulation.
 */
export type NftView = {
  state: NftState;
  message: string;
  /** A new request could be made now. */
  available?: boolean;
  reason?: NftReason;
  /** Pending, but nothing can be sent at the moment. The server's message says so. */
  paused?: true;
  ledger?: 'simulated' | 'local' | 'testnet' | null;
  simulated?: boolean;
  ledgerLabel?: string;
  editionNumber?: number;
  destination?: string;
  collection?: string;
  txHash?: string;
  tokenUri?: string;
  /** When the server took the readings behind "saved" or "moved". */
  checkedAt?: string;
  walletCheck?: 'verified' | 'not_checked';
  consentVersion?: 'v2';
  consentText?: string[];
};

/** The answer without the guest's own live session. The page shows its sentence and no more. */
export const isSentenceOnly = (nft: NftView): boolean => nft.available === undefined;

export type NftChallenge = { xdr: string; networkPassphrase: string; expiresAt: string };
export type NftAnswer = { nft: NftView; challenge?: NftChallenge };

export type NftCall =
  | { action: 'status'; edition: string }
  | { action: 'challenge'; edition: string; destination: string }
  | {
      action: 'request';
      edition: string;
      destination: string;
      consent: NonNullable<NftView['consentVersion']>;
      signedXdr: string;
    };

/** `edition` is the pass's private edition id: it picks the pass and is never made public. */
export function nftCall(body: NftCall, signal?: AbortSignal): Promise<NftAnswer> {
  return requestJson<NftAnswer>('/api/tickets/guest/wallet/nft', {
    method: 'POST',
    signal,
    body: { session: guestStore.get('session') ?? undefined, ...body },
  });
}

/** On names the one guest of the event who may save a keepsake. Off is for the event as a whole. */
export type NftPilotCall =
  | { eventId: string; guestId: string; enabled: true }
  | { eventId: string; enabled: false };

/**
 * The organizer's switch, with the host's session. The server keeps one guest at a time over all
 * events and has no call that says who it is. The same guest again changes nothing. Another one is
 * refused (409 pilot_already_set) until the first is switched off.
 *
 * `simulated`: the keepsake's ledger is the stand-in. It is the server's only word about that ledger
 * to a host's page: the network in the app's settings is that of the gifts, and the two can differ.
 * An older server does not send it. Then it is not known.
 */
export function setNftPilot(
  body: NftPilotCall
): Promise<{ pilot: { eventId: string; enabled: boolean; simulated?: boolean } }> {
  return requestJson('/api/tickets/nft/pilot', { method: 'POST', body, auth: true });
}

/** 503: the server had no room for the call. */
export const NFT_BUSY = 'nft_busy';
/** 429: too many calls from this address in the last minute. */
export const NFT_LIMITED = 'rate_limited';

/** The call was turned away before the server did anything with it. It can simply be made again. */
export const nothingDone = (code?: string): boolean => code === NFT_BUSY || code === NFT_LIMITED;

export type NftRefusal = {
  message: string;
  code?: string;
  /** Where things stand; nft_unavailable and ledger_unavailable carry it. */
  nft?: NftView;
  /** destination_conflict: the wallet of the request that exists, shortened by the server. */
  conflictWallet?: string;
};

/** Everything the page can use from a failed nftCall. */
export function nftRefusal(error: unknown): NftRefusal {
  const body = (error instanceof ApiError ? error.details : undefined) as
    | { message?: unknown; nft?: Partial<NftView> | null; conflict?: { wallet?: unknown } | null }
    | null
    | undefined;
  const code = errorCode(error);
  const wallet = body?.conflict?.wallet;
  // errorText has one sentence of the app's own for every 429. Here the guest reads the server's.
  const sentence = code === NFT_LIMITED ? body?.message : undefined;
  return {
    message: typeof sentence === 'string' && sentence ? sentence : errorText(error),
    code,
    nft: typeof body?.nft?.state === 'string' ? (body.nft as NftView) : undefined,
    conflictWallet: typeof wallet === 'string' ? wallet : undefined,
  };
}
