import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { render } from '@/test-utils';
import Welcome from './Welcome';

const answer = (network: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ network }))));
beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

it('leads only to pages of the application', () => {
  answer('simulated');
  render(<Welcome />);
  expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/home', '/open', '/home', '/create', '/verify']);
  expect(screen.getByRole('link', { name: 'View Testnet records' })).toHaveAttribute('href', '/verify');
  expect(document.title).toBe('Welcome · NovaGift');
});

it.each([['simulated', 'Local simulation'], ['testnet', 'Stellar Testnet']])('names the network that the server names: %s', async (network, name) => {
  answer(network);
  render(<Welcome />);
  expect(screen.queryByText(name)).toBeNull();
  expect(await screen.findByText(name)).toBeVisible();
});

it('stops and starts its lights', () => {
  answer('simulated');
  const { container } = render(<Welcome />);
  const page = container.querySelector('.welcome-city')!;
  const before = page.getAttribute('data-moving');
  fireEvent.click(screen.getByRole('button'));
  expect(page.getAttribute('data-moving')).not.toBe(before);
});
