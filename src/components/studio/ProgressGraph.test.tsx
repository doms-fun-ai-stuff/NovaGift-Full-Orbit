import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import ProgressGraph from './ProgressGraph';

describe('ProgressGraph', () => {
  it('shows percentages and counts from recipient counts', () => {
    render(<ProgressGraph stats={{ opened: 4, pending: 2, expired: 2 }} totalRecipients={8} />);
    expect(screen.getByText('50% (4)')).toBeInTheDocument();
    expect(screen.getAllByText('25% (2)')).toHaveLength(2);
    expect(screen.getByText('75%')).toBeInTheDocument(); // completion
    expect(screen.getByText('67%')).toBeInTheDocument(); // success rate
  });

  // No history per day is recorded anywhere, so a view over time would have nothing to show, or something invented.
  it('offers the two views it has data for, and no trend', () => {
    render(<ProgressGraph stats={{ opened: 1, pending: 1, expired: 0 }} totalRecipients={2} />);
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Donut', 'Bar']);
    expect(screen.queryByText('Day 1')).not.toBeInTheDocument();
  });
});
