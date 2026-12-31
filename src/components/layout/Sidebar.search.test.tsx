// The search over the host's projects in the side navigation (2.11): it answers every question, also with "none".
import { cleanup, render, screen, waitFor, within } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { Sidebar } from './Sidebar';

const LIST = 'GET /api/qr/projects';
const row = (id: string, name: string) => ({ id, name, kind: 'STANDARD', status: 'ACTIVE', assetCode: 'XLM', budget: '9', _count: { recipients: 3 } });
const ROWS = [row('p1', 'Team lunch'), row('p2', 'Team thanks'), row('p3', 'Volunteer Night')];
const Address = () => <output data-testid="address">{useLocation().pathname}</output>;
const open = (onNavigate?: () => void) =>
  render(<><Sidebar onNavigate={onNavigate} /><Address /></>, {
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } }),
  });
const address = () => screen.getByTestId('address').textContent;
const search = () => screen.getByLabelText('Search projects');

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  signOutHost();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('asks a signed-out visitor to connect, and asks the server nothing', async () => {
  const api = mockApi({});
  open();
  await userEvent.setup().type(search(), 'team');
  expect(await screen.findByText('Connect your wallet to search your projects.')).toBeVisible();
  expect(requestsOf(api)).toEqual([]);
});

it('says when no project has the name; Enter then goes nowhere', async () => {
  signInHost();
  mockApi({ [LIST]: { body: { projects: ROWS } } });
  open();
  const user = userEvent.setup();
  await user.type(search(), 'zebra');
  expect(await screen.findByText('No project has that name.')).toBeVisible();
  await user.keyboard('{Enter}');
  expect(address()).toBe('/');
  await user.keyboard('{Escape}');
  expect(search()).toHaveValue('');
});

it('Enter opens the first match, the arrows choose another, and one read serves it all', async () => {
  signInHost();
  const api = mockApi({ [LIST]: { body: { projects: ROWS } } });
  const onNavigate = vi.fn();
  open(onNavigate);
  const user = userEvent.setup();
  await user.type(search(), 'TEAM');
  const list = await screen.findByRole('listbox', { name: 'Projects found' });
  await waitFor(() => expect(within(list).getAllByRole('option').map((one) => one.textContent)).toEqual(['Team lunch', 'Team thanks']));
  await user.keyboard('{Enter}');
  expect(address()).toBe('/studio/projects/p1');
  expect(search()).toHaveValue('');
  await user.type(search(), 'team');
  await user.keyboard('{ArrowDown}{Enter}');
  expect(address()).toBe('/studio/projects/p2');
  await user.type(search(), 'night');
  await user.click(screen.getByRole('option', { name: 'Volunteer Night' }));
  expect(address()).toBe('/studio/projects/p3');
  expect(onNavigate).toHaveBeenCalledTimes(3);
  expect(requestsOf(api)).toHaveLength(1);
});

it('keeps the chosen result in view in a list longer than its box', async () => {
  signInHost();
  mockApi({ [LIST]: { body: { projects: Array.from({ length: 12 }, (_, n) => row('n' + n, 'Party ' + n)) } } });
  const shown = vi.fn();
  Element.prototype.scrollIntoView = shown; // jsdom has none
  onTestFinished(() => void Reflect.deleteProperty(Element.prototype, 'scrollIntoView'));
  open();
  const user = userEvent.setup();
  await user.type(search(), 'party');
  await waitFor(() => expect(screen.getAllByRole('option')).toHaveLength(12));
  await user.keyboard('{ArrowDown}{ArrowDown}{ArrowDown}');
  expect(shown.mock.contexts.at(-1)).toBe(screen.getByRole('option', { selected: true }));
  expect(screen.getByRole('option', { selected: true })).toHaveTextContent('Party 3');
  expect(shown).toHaveBeenLastCalledWith({ block: 'nearest' });
});

it('gives the reason when the projects cannot be read', async () => {
  signInHost();
  mockApi({ [LIST]: { status: 500, body: { error: 'internal' } } });
  open();
  await userEvent.setup().type(search(), 'team');
  // The rail says it as well, for its count of the projects.
  const answer = within(search().parentElement!);
  expect(await answer.findByText('A temporary issue occurred. Please try again shortly.', undefined, { timeout: 4000 })).toBeVisible();
});
