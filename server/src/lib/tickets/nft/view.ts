/**
 * What the guest page sees of "Save as NFT", built from stored state: the full
 * view for the guest's own live session, and two keys for a remembered device.
 *
 * Three rules about what it says:
 * - A request is worded from its own stored deployment, for both. A simulation
 *   is never called issued, and never sounds like a real save. Without a request
 *   the wording follows this server's settings.
 * - It never tells a guest that a check-in is disputed. A paused request says
 *   that it is paused, whatever the cause, and a refused one that it failed.
 * - Without the guest's own live session the answer is a state and one general
 *   sentence: no ledger, wallet, edition, consent text or reason, not even as an
 *   empty field. Without a request that sentence is the same for every guest.
 *
 * nftView and deviceView are pure. currentView reads the database for the first.
 * viewFor is the status read: with the guest's own live session it first moves
 * an unfinished request one step forward; with a remembered device alone it
 * calls no ledger and writes nothing at all.
 */
import type { Prisma } from '@prisma/client';
import { ledgerKind, nftConfig, type LedgerMode, type NftConfig } from './config.js';
import { nftDb } from './db.js';
import { isOpen } from './decide.js';
import { isConfigured } from './deployment.js';
import { eligibility, maySign, type NftReason } from './eligibility.js';
import type { GuestWithEvent } from './guest-auth.js';
import { LEDGER_LABELS } from './metadata.js';
import { CONSENT_VERSION, advanceQuietly } from './mint.js';

export interface NftView {
  /** A new request could be made now. */
  available: boolean;
  /**
   * Why no new request can be made. Absent when a request exists: then `state`
   * says it all. A disputed check-in reads as not_enabled.
   */
  reason?: Exclude<NftReason, 'under_review'>;
  /** From the request's own deployment when a request exists. */
  ledger: LedgerMode | null;
  simulated: boolean;
  ledgerLabel: string;
  state: 'none' | 'pending' | 'saved' | 'moved' | 'failed' | 'blocked' | 'suspended' | 'lost';
  /** Only for pending: nothing can be signed or sent now, whatever the cause. */
  paused?: true;
  editionNumber?: number;
  destination?: string;
  collection?: string;
  /** The issuance evidence: only for saved, moved and lost. */
  txHash?: string;
  /** Only for saved and moved. */
  tokenUri?: string;
  /** When the verification reads were taken: only for saved and moved. */
  checkedAt?: string;
  /** The stand-in ledger cannot check what kind of wallet it is. */
  walletCheck?: 'verified' | 'not_checked';
  consentVersion: typeof CONSENT_VERSION;
  consentText: string[];
  message: string;
}

/** All that a remembered device alone is told: these two keys and nothing else. That a token was moved is not said. */
export interface DeviceView {
  state: Exclude<NftView['state'], 'moved'>;
  message: string;
}

/** Consent text, version v2: the design's sentences (section 7), in order. */
export const CONSENT_TEXT: readonly string[] = [
  'Saving is optional and the stub stays in NovaPass either way.',
  'Anyone can see that this wallet holds an After Hours keepsake, and can look up any wallet.',
  'The time it was saved is public and may be close to the time of the event.',
  'Edition numbers show the order and rough number of requests.',
  "The record is permanent (it cannot be deleted) and is linked to the wallet's other public history, also after a transfer.",
  'Name, email and ticket are not recorded.',
  'A test network may be reset and the NFT may disappear.',
  'It grants no admission, re-entry, payment or perk.',
];

export const NFT_MESSAGES = {
  none: 'You can save this keepsake as an NFT. It is optional.',
  pending: 'Saving your keepsake. This can take a minute. You can close this and come back.',
  paused: 'Saving is paused. Nothing is being sent right now. Your stub and souvenir are safe in NovaPass.',
  saved: (edition: number) => `Edition #${edition} was issued to your wallet and was there when we checked.`,
  moved: (edition: number) =>
    `Edition #${edition} was issued to the wallet you chose. When we checked, it had already been moved.`,
  simulatedSaved: (edition: number) =>
    `Simulation: edition #${edition} is recorded for the wallet you chose. No blockchain was used.`,
  simulatedMoved: (edition: number) =>
    `Simulation: edition #${edition} was recorded for the wallet you chose and has since been moved. No blockchain was used.`,
  failed: 'We could not save it as an NFT. Your stub and souvenir are safe in NovaPass.',
  outOfStep:
    'Saving is paused because our records and the ledger do not agree. Nothing more will be sent until someone has checked. Your stub and souvenir are safe in NovaPass.',
  networkReset:
    'This test network was reset, so the NFT is no longer there. Nothing new will be issued. Your stub and souvenir are safe in NovaPass.',
  unavailable: 'Save as NFT is not available right now. Your stub and souvenir are safe in NovaPass.',
  simulatedUnavailable:
    'The simulated save as NFT is not available right now. No blockchain is used. Your stub and souvenir are safe in NovaPass.',
  otherDesign: 'Save as NFT is available for the Midnight Vinyl design only.',
  simulatedOtherDesign: 'The simulated save as NFT is available for the Midnight Vinyl design only. No blockchain is used.',
} as const;

/**
 * For a remembered device, chosen from the request's own stored deployment. A
 * simulated save is called one here too, so that nobody reads it as an NFT.
 */
export const DEVICE_MESSAGES = {
  real: {
    pending: 'A save as NFT is in progress for this keepsake. Sign in again to see it.',
    paused: 'A save as NFT is paused for this keepsake. Sign in again to see it.',
    saved: 'This keepsake was saved as an NFT. Sign in again to see the details.',
    unfinished:
      'Saving this keepsake as an NFT did not finish. Your stub and souvenir are safe in NovaPass. Sign in again to see more.',
  },
  simulated: {
    pending: 'A simulated save is in progress for this keepsake. No blockchain is used. Sign in again to see it.',
    paused: 'A simulated save is paused for this keepsake. No blockchain is used. Sign in again to see it.',
    saved: 'A simulated save is on record for this keepsake. No blockchain was used. Sign in again to see the details.',
    unfinished:
      'A simulated save of this keepsake did not finish. Your stub and souvenir are safe in NovaPass. Sign in again to see more.',
  },
} as const;

export type NftRow = Prisma.TicketNftMintGetPayload<{ include: { deployment: true } }>;

export interface StoredRequest {
  row: NftRow;
  /** Nothing can be signed for it now. Looked at only while it is unfinished. */
  paused: boolean;
}

export type ViewInput = { config: NftConfig } & (
  | StoredRequest
  /** No request exists. `refusal`: why none can be made now, or null when one can. */
  | { row: null; refusal: NftReason | null }
);

/**
 * The database allows these three values only (TicketNftDeployment_ledger_check). The stored text still passes the
 * fixed list before it is compared or used as a key: anything else is no kind, has no label and is never "simulated".
 */
const ledgerOf = (row: NftRow): LedgerMode | null => ledgerKind(row.deployment.ledger);

function stateOf(row: NftRow): NftView['state'] {
  switch (row.status) {
    case 'REQUESTED':
    case 'SUBMITTED':
      return 'pending';
    case 'SAVED':
      return row.deployment.state === 'LOST' ? 'lost' : 'saved';
    case 'MOVED':
      return row.deployment.state === 'LOST' ? 'lost' : 'moved';
    case 'FAILED':
      return 'failed';
    case 'BLOCKED':
      return 'blocked';
    case 'SUSPENDED':
      return 'suspended';
  }
}

function messageOf(state: NftView['state'], row: NftRow, paused: boolean): string {
  const edition = Number(row.tokenNumber);
  const simulated = ledgerOf(row) === 'simulated';
  switch (state) {
    case 'none':
      return NFT_MESSAGES.none;
    case 'pending':
      return paused ? NFT_MESSAGES.paused : NFT_MESSAGES.pending;
    case 'saved':
      return simulated ? NFT_MESSAGES.simulatedSaved(edition) : NFT_MESSAGES.saved(edition);
    case 'moved':
      return simulated ? NFT_MESSAGES.simulatedMoved(edition) : NFT_MESSAGES.moved(edition);
    case 'failed':
      return NFT_MESSAGES.failed;
    case 'blocked':
      // A person has to look first, so there is neither a failure nor a time to promise.
      return NFT_MESSAGES.paused;
    case 'suspended':
      // A deployment found out of step may be found lost later. Lost is the stronger statement and is for ever.
      if (row.deployment.state === 'LOST' || row.failure === 'deployment_lost') return NFT_MESSAGES.networkReset;
      // Only the settings moved on to another collection: no record disagrees with any ledger.
      return row.failure === 'deployment_not_configured' ? NFT_MESSAGES.paused : NFT_MESSAGES.outOfStep;
    case 'lost':
      return NFT_MESSAGES.networkReset;
  }
}

const onLedger = (ledger: LedgerMode | null) => ({
  ledger,
  simulated: ledger === 'simulated',
  ledgerLabel: ledger ? LEDGER_LABELS[ledger] : '',
  consentVersion: CONSENT_VERSION,
  consentText: [...CONSENT_TEXT],
});

/**
 * There is no request and none can be made. The kind of ledger comes from this server's settings alone, so it tells
 * nothing about any guest. Settings that name no usable ledger do not call anything a simulation.
 */
function refusalMessage(config: NftConfig, refusal?: NftReason): string {
  const simulated = config.on && config.ledger === 'simulated';
  if (refusal === 'other_design') return simulated ? NFT_MESSAGES.simulatedOtherDesign : NFT_MESSAGES.otherDesign;
  return simulated ? NFT_MESSAGES.simulatedUnavailable : NFT_MESSAGES.unavailable;
}

export function nftView(input: ViewInput): NftView {
  if (input.row === null) {
    const { refusal } = input;
    const view = { ...onLedger(input.config.on ? input.config.ledger : null), state: 'none' as const };
    if (refusal === null) return { ...view, available: true, message: NFT_MESSAGES.none };
    const message = refusalMessage(input.config, refusal);
    // No page of this app tells a guest about a dispute, so neither does this answer.
    return { ...view, available: false, reason: refusal === 'under_review' ? 'not_enabled' : refusal, message };
  }

  const { row } = input;
  const state = stateOf(row);
  const paused = state === 'pending' && input.paused;
  const ledger = ledgerOf(row);
  const editionNumber = Number(row.tokenNumber);
  const observed = state === 'saved' || state === 'moved';
  return {
    ...onLedger(ledger),
    available: false,
    state,
    ...(paused ? { paused: true as const } : {}),
    editionNumber,
    destination: row.destination,
    collection: row.deployment.collection,
    ...((observed || state === 'lost') && row.issuedTxHash ? { txHash: row.issuedTxHash } : {}),
    ...(observed ? { tokenUri: `${row.deployment.baseUri}${editionNumber}` } : {}),
    ...(observed && row.savedAt ? { checkedAt: row.savedAt.toISOString() } : {}),
    walletCheck: ledger === 'simulated' ? 'not_checked' : 'verified',
    message: messageOf(state, row, paused),
  };
}

/**
 * What a caller without the guest's own live session may know. Without a request it is one general sentence, whatever
 * the reason: the page shows it in a sheet that is already open and offers no entry.
 */
export function deviceView(config: NftConfig, request: StoredRequest | null): DeviceView {
  if (!request) return { state: 'none', message: refusalMessage(config) };
  const { row, paused } = request;
  const messages = DEVICE_MESSAGES[ledgerOf(row) === 'simulated' ? 'simulated' : 'real'];
  const state = stateOf(row);
  switch (state) {
    case 'pending':
      return { state, message: paused ? messages.paused : messages.pending };
    case 'saved':
    case 'moved':
      return { state: 'saved', message: messages.saved };
    default:
      return { state, message: messages.unfinished };
  }
}

/** This guest's request on the configured kind of ledger. */
async function storedRow(config: NftConfig, guestId: string): Promise<NftRow | null> {
  if (!config.on) return null;
  const admission = await nftDb().ticketAdmission.findUnique({
    where: { guestId },
    select: { nftMints: { where: { realm: config.realm }, include: { deployment: true } } },
  });
  return admission?.nftMints[0] ?? null;
}

const withPause = async (row: NftRow): Promise<StoredRequest> => ({
  row,
  paused: isOpen(row.status) && (await maySign(row)) !== 'yes',
});

/**
 * The full view as things stand, for the guest's own live session, without
 * moving anything. `refusal`: the reason a request was just refused, shown when
 * there is still no request to show.
 */
export async function currentView(guest: GuestWithEvent, refusal?: NftReason): Promise<NftView> {
  const config = nftConfig();
  const row = await storedRow(config, guest.id);
  if (row) return nftView({ config, ...(await withPause(row)) });
  if (refusal) return nftView({ config, row, refusal });
  const answer = await eligibility(config, guest, { live: true });
  return nftView({ config, row, refusal: answer.ok ? null : answer.reason });
}

/** The status read. Saved, moved, failed and blocked requests are final and are never read from the ledger again. */
export async function viewFor(guest: GuestWithEvent, { live }: { live: boolean }): Promise<NftView | DeviceView> {
  const config = nftConfig();
  const row = await storedRow(config, guest.id);
  if (!live) return deviceView(config, row && (await withPause(row)));
  if (config.on && row && isOpen(row.status) && isConfigured(config, row.deployment)) await advanceQuietly(row.id, 4_000);
  return currentView(guest);
}
