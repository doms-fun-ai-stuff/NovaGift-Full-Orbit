import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { PaymentToggle } from './PaymentToggle';

describe('PaymentToggle (XLM-only mode)', () => {
  it('renders XLM as the only payment method', () => {
    render(<PaymentToggle />);

    expect(screen.getByText('Paying with')).toBeInTheDocument();
    expect(screen.getByText('XLM')).toBeInTheDocument();
  });

  it('does not render USDC option', () => {
    render(<PaymentToggle />);

    expect(screen.queryByText('USDC')).not.toBeInTheDocument();
  });

  it('displays XLM in a styled badge', () => {
    render(<PaymentToggle />);

    const xlmBadge = screen.getByText('XLM');
    expect(xlmBadge).toHaveClass('bg-gradient-to-r');
    expect(xlmBadge).toHaveClass('text-white');
    expect(xlmBadge).toHaveClass('font-semibold');
  });

  it('has appropriate accessibility attributes', () => {
    const { container } = render(<PaymentToggle />);

    const wrapper = container.querySelector('[role="status"]');
    expect(wrapper).toBeInTheDocument();
    expect(wrapper).toHaveAttribute('aria-label', 'Payment method');
  });
});
