import { describe, it, expect } from 'vitest';
import { render, screen } from '@/test-utils';
import App from './App';

describe('App', () => {
  it('renders header with NovaGift logo', () => {
    render(<App />, { withRouter: false });
    const logo = screen.getByRole('img', { name: /NovaGift/i });
    expect(logo).toBeInTheDocument();
  });

  it('renders sidebar navigation', () => {
    render(<App />, { withRouter: false });
    const createLinks = screen.getAllByText(/Create/i);
    expect(createLinks.length).toBeGreaterThan(0);
  });
});
