import { beforeEach, describe, it, expect } from 'vitest';
import userEvent from '@testing-library/user-event';
import { render, screen } from '@/test-utils';
import App from './App';

describe('App', () => {
  beforeEach(() => window.history.pushState({}, '', '/create'));

  it('opens on the welcome page, whose link leads to Create', async () => {
    window.history.pushState({}, '', '/');
    render(<App />, { withRouter: false });
    expect(await screen.findByRole('heading', { level: 1, name: 'Open a little joy.' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Create a gift' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Create a gift' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/create');
  });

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
