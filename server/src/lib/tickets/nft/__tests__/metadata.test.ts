import { describe, expect, it } from 'vitest';
import { ARTWORK_PATH } from '../artwork.js';
import type { LedgerMode } from '../config.js';
import { publicMetadata } from '../metadata.js';

const of = (ledger: LedgerMode) =>
  publicMetadata({ eventName: 'After Hours', edition: 12, origin: 'https://app.example', ledger });

const ledgerNamed = ({ attributes }: ReturnType<typeof of>) =>
  attributes.filter(({ trait_type }) => trait_type === 'Ledger').map(({ value }) => value);

describe('public metadata', () => {
  it('says first that a simulation is one', () => {
    const metadata = of('simulated');
    expect(metadata.name).toBe('After Hours keepsake #12 (simulation)');
    expect(metadata.description.startsWith('Simulation. Not on any blockchain. ')).toBe(true);
    expect(ledgerNamed(metadata)).toEqual(['Simulation (no blockchain)']);
  });

  it('names the ledger of a real one and does not call it a simulation', () => {
    for (const [ledger, label] of [['local', 'Local test network (not public)'], ['testnet', 'Stellar Testnet']] as const) {
      const metadata = of(ledger);
      expect(metadata.name).toBe('After Hours keepsake #12');
      expect(ledgerNamed(metadata)).toEqual([label]);
      expect(JSON.stringify(metadata)).not.toMatch(/simulat/i);
    }
  });

  it('has these fields and no other', () => {
    for (const ledger of ['simulated', 'local', 'testnet'] as const) {
      const metadata = of(ledger);
      expect(Object.keys(metadata).sort()).toEqual(['attributes', 'description', 'image', 'name']);
      expect(metadata.attributes.map(({ trait_type }) => trait_type)).toEqual(['Event', 'Artwork', 'Ledger', 'Edition']);
    }
  });

  it('names the picture at the one path that is verified', () => {
    expect(ARTWORK_PATH).toBe('pass-nft/after-hours-midnight-vinyl.png');
    expect(of('testnet').image).toBe(`https://app.example/${ARTWORK_PATH}`);
  });
});
