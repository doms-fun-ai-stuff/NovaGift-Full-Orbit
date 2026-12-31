import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { makeFunding } from '@/test/apiMocks';
import { steadyNow } from '@/lib/moneyFreshness';
import { FundingCounters } from './FundingCounters';

/**
 * "Figures as of" arrives with the first reading, a moment after the page. The panel under these counters holds the
 * button that takes money back: a line put in above it moved it 32 pixels, and a press begun on it ended beside it.
 */
describe('the line that says when the figures were read', () => {
  afterEach(cleanup);
  const freshness = { asOf: null, failure: null, live: true, staleAfterMs: 60_000 };

  it('has its place before the first reading, so that nothing below it moves when it arrives', () => {
    const { container, rerender } = render(<FundingCounters funding={makeFunding({ funded: 6 })} freshness={freshness} />);
    const blocks = () => [...container.querySelector('section')!.children].map((child) => child.className);
    const before = blocks();
    expect(screen.queryByTestId('money-as-of')).toBeNull();
    rerender(<FundingCounters funding={makeFunding({ funded: 6 })} freshness={{ ...freshness, asOf: steadyNow() }} />);
    expect(blocks()).toEqual(before);
    expect(screen.getByTestId('money-as-of').closest('.min-h-4'), 'as high as one line of its text').not.toBeNull();
  });
});

// Nothing simulated is presented as real: on the local simulation this card said "Payouts confirmed on Stellar".
describe('the ledger the payouts are on', () => {
  afterEach(cleanup);
  it.each([
    ['the local simulation', 'simulated', 'Payouts confirmed on the local simulation', 'The local simulation confirms deposits and payouts, each with a transaction hash.'],
    ['Stellar Testnet', 'testnet', 'Payouts confirmed on Stellar', 'Stellar confirms deposits and payouts, each with a transaction hash.'],
    ['a ledger not known yet', null, 'Payouts confirmed', 'The ledger confirms deposits and payouts, each with a transaction hash.'],
  ] as const)('%s', (_ledger, network, hint, note) => {
    const { container } = render(<FundingCounters funding={makeFunding({ funded: 6, paid: 3 })} network={network} />);
    expect(screen.getByTestId('studio-paid').parentElement!.textContent).toBe(`Paid3 XLM${hint}`);
    expect(screen.getByTestId('studio-trust-note')).toHaveTextContent(note);
    if (network !== 'testnet') expect(container).not.toHaveTextContent('Stellar');
    if (network !== 'simulated') expect(container).not.toHaveTextContent('simulation');
  });
});
