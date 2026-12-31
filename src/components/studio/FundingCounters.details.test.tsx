import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeFunding } from '@/test/apiMocks';
import { FundingCounters } from './FundingCounters';

// Walk 3.7: the operator's float, the account reserve and the spending cap stood between the host and the gifts.
describe('the gift budget keeps the workings behind Details', () => {
  it('they are there, closed, and open with one press; the five figures and the XLM note stay in sight', async () => {
    render(<FundingCounters funding={makeFunding({ funded: 6 })} />);
    const details = screen.getByTestId('studio-workings') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details).toContainElement(screen.getByTestId('studio-fee-float'));
    expect(details).toHaveTextContent('Account reserve');
    expect(details).toContainElement(screen.getByTestId('studio-trust-note'));
    for (const id of ['studio-funded', 'studio-paid', 'studio-reserved', 'studio-available', 'studio-refunded', 'studio-xlm-note']) {
      expect(details).not.toContainElement(screen.getByTestId(id));
    }
    await userEvent.click(within(details).getByText('Details'));
    expect(details.open).toBe(true);
  });
});
