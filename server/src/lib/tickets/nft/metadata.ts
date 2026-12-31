/**
 * What anyone may read about a saved keepsake: the public metadata, which holds
 * no guest field of any kind.
 */
import { ARTWORK_PATH } from './artwork.js';
import type { LedgerMode } from './config.js';

/** What a ledger is called everywhere, for guests and in the public metadata. */
export const LEDGER_LABELS: Record<LedgerMode, string> = {
  simulated: 'Simulation (no blockchain)',
  local: 'Local test network (not public)',
  testnet: 'Stellar Testnet',
};

export interface PublicKeepsake {
  eventName: string;
  edition: number;
  /** The web app's own origin. */
  origin: string;
  /** Of the deployment this edition was recorded on, never the current setting. */
  ledger: LedgerMode;
}

/** The JSON at base URI + edition number. A simulation says so first, in the name and in the description. */
export function publicMetadata({ eventName, edition, origin, ledger }: PublicKeepsake) {
  const simulated = ledger === 'simulated';
  const about = `A keepsake of an evening at ${eventName}. It grants no admission, re-entry, payment or perk.`;
  return {
    name: `${eventName} keepsake #${edition}${simulated ? ' (simulation)' : ''}`,
    description: simulated ? `Simulation. Not on any blockchain. ${about}` : about,
    // The same path whose file artwork.ts verifies, so the picture named here is the picture that was checked.
    image: `${origin}/${ARTWORK_PATH}`,
    attributes: [
      { trait_type: 'Event', value: eventName },
      { trait_type: 'Artwork', value: 'Midnight Vinyl' },
      { trait_type: 'Ledger', value: LEDGER_LABELS[ledger] },
      { display_type: 'number', trait_type: 'Edition', value: edition },
    ],
  };
}
