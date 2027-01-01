// The shell: the header with its tabs over every page, and the menu (the former rail) that its button opens.
import { act, cleanup, render, screen, waitFor, within } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { CONSENT_STORAGE_KEY, CONSENT_VERSION } from '@/contexts/ConsentContext.helpers';
import { defaults, preferencesKey, readPreferences } from '@/contexts/PreferencesContext.helpers';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import App from '@/App';
import { AppLayout } from './AppLayout';

const open = (at = '/') =>
  render(<Routes><Route path="/" element={<AppLayout />}><Route path="*" element={<h1>The page</h1>} /></Route></Routes>, { routerProps: { initialEntries: [at] } });
const allow = () =>
  localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({ version: CONSENT_VERSION, preferences: { necessary: true, functional: true, analytics: false, marketing: false }, timestamp: 1 }));
const tabs = () => screen.getByRole('navigation', { name: 'Personal' });
/** The tabs that say their page is open. */
const current = () => within(tabs()).getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page').map((link) => link.textContent);
const menu = async () => {
  await userEvent.setup().click(screen.getByRole('button', { name: 'Open navigation' }));
  return screen.getByRole('dialog', { name: 'Navigation' });
};
/** Each link of a navigation: its name and where it leads. */
const links = (place: HTMLElement) => within(place).getAllByRole('link').map((link) => [link.getAttribute('aria-label') ?? link.textContent, link.getAttribute('href')]);

// The routes (App.tsx) and the menu (config/nav.ts) read the switch of ticket events when they are loaded: it is off before they are.
vi.hoisted(() => vi.stubEnv('VITE_TICKET_EVENTS', 'false'));
beforeEach(() => {
  vi.stubEnv('VITE_TICKET_EVENTS', 'false'); // a test that wants them says so
  localStorage.clear();
  mockApi({});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('has the tabs of the design in their order; Clover Passes only where ticket events are on', () => {
  vi.stubEnv('VITE_TICKET_EVENTS', 'false');
  const first = open();
  const without = [['Home', '/home'], ['Gift Studio', '/skins'], ['Contacts', '/contacts'], ['Activity', '/activity'], ['Studio', '/studio/projects']];
  expect(links(tabs())).toEqual(without);
  first.unmount();
  vi.stubEnv('VITE_TICKET_EVENTS', 'true');
  open();
  expect(links(tabs())).toEqual([...without.slice(0, 3), ['Clover Passes', '/passes'], ...without.slice(3)]);
});

it.each([
  ['/home', ['Home']],
  ['/skins', ['Gift Studio']],
  ['/contacts', ['Contacts']],
  ['/activity', ['Activity']],
  ['/studio/projects', ['Studio']],
  ['/studio/projects/abc', ['Studio']],
  ['/projects', ['Studio']],
  ['/projects/abc', ['Studio']],
  ['/create', []],
  ['/overview', []],
  ['/studiously', []],
])('%s: marks %j as the page that is open', (address, marked) => {
  vi.stubEnv('VITE_TICKET_EVENTS', 'false');
  open(address);
  expect(current()).toEqual(marked);
});

it.each([['/studio/events'], ['/studio/events/abc']])('%s: is a page of Studio only where ticket events are on', (address) => {
  vi.stubEnv('VITE_TICKET_EVENTS', 'false');
  const first = open(address);
  expect(current()).toEqual([]);
  first.unmount();
  vi.stubEnv('VITE_TICKET_EVENTS', 'true');
  open(address);
  expect(current()).toEqual(['Studio']);
});

// The application itself, with its own routes: what it has no page for is no tab's page either.
it.each(['/contacts/missing', '/home/missing', '/skins/missing', '/activity/missing', '/studio/nonsense', '/studio/projects/abc/def', '/projects/abc/def', '/studio/events', '/studio/events/abc'])(
  '%s: "Page not found" stands there, and no tab says that it is its page',
  async (address) => {
    vi.stubEnv('VITE_TICKET_EVENTS', 'false');
    mockApi({});
    window.history.pushState({}, '', address);
    onTestFinished(() => window.history.pushState({}, '', '/'));
    render(<App />, { withRouter: false });
    expect(await screen.findByTestId('not-found')).toHaveTextContent('Page not found');
    expect(current()).toEqual([]);
  }
);

it('keeps the menu and the arrow of Studio still when motion is off', async () => {
  const first = open();
  expect((await menu()).querySelector('.ng-menu')).toHaveAttribute('data-motion', 'true');
  first.unmount();
  localStorage.setItem('nova.motion', 'off');
  open();
  expect((await menu()).querySelector('.ng-menu')).toHaveAttribute('data-motion', 'false'); // what it does: tests/rig/rehearsal/rail.spec.ts
});

it('has one navigation beside the page until the menu is opened, and everything the rail had is in the menu', async () => {
  open('/guide');
  expect(screen.getAllByRole('navigation')).toEqual([tabs()]);
  expect(screen.getByRole('link', { name: 'NovaGift home' })).toHaveAttribute('href', '/home');
  const drawer = await menu();
  expect(within(drawer).getByRole('button', { name: 'Studio' })).toHaveAttribute('aria-expanded', 'true');
  expect(links(drawer)).toEqual([
    ['NovaGift home', '/home'],
    ['Studio ProjectsView all projects', '/studio/projects'],
    ['Overview', '/overview'],
    ['Projects', '/studio/projects'],
    ['Gift Studio', '/skins'],
    ['Open', '/open'],
    ['Contacts', '/contacts'],
    ['Activity', '/activity'],
    ['Guide', '/guide'],
    ['Settings', '/settings'],
    ['Create', '/create'],
  ]);
  expect(within(drawer).getByRole('link', { name: 'Guide' })).toHaveAttribute('aria-current', 'page');
});

it('closes on the link that is followed, and the page is there', async () => {
  open('/home');
  await userEvent.click(within(await menu()).getByRole('link', { name: 'Settings' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  await userEvent.click(within(await menu()).getByRole('link', { name: 'Gift Studio' }));
  expect(within(tabs()).getByRole('link', { name: 'Gift Studio' })).toHaveAttribute('aria-current', 'page');
});

it('closed, it reads nothing; opened, it reads the list of projects once', async () => {
  signInHost();
  onTestFinished(signOutHost);
  const api = mockApi({ 'GET /api/qr/projects': { body: { projects: [] } } });
  const reads = () => requestsOf(api).filter(({ key }) => key === 'GET /api/qr/projects').length;
  open();
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(reads()).toBe(0);
  const drawer = await menu();
  await waitFor(() => expect(within(drawer).getByRole('link', { name: 'Projects' })).toHaveAccessibleDescription('0 projects'));
  expect(reads()).toBe(1);
});

it('a rail that was left folded by an earlier version neither folds the menu nor is forgotten', async () => {
  allow();
  localStorage.setItem(preferencesKey, JSON.stringify({ ...defaults, narrowRail: true }));
  open();
  expect((await menu()).querySelector('.ng-menu')).toHaveAttribute('data-compact', 'false');
  expect(readPreferences()).toEqual({ ...defaults, narrowRail: true });
});

// What changes between a phone and a desktop changes at 990 px. With browser zoom a window can be 990.5 px wide:
// "min-width: 991px" would leave it without either.
it('leaves no width without a layout: what is not "up to 990" is "over 990"', () => {
  const src = resolve(__dirname, '../..');
  const sheets = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.css'));
  expect(sheets.length).toBeGreaterThan(10);
  for (const name of sheets) expect(readFileSync(resolve(src, name), 'utf8'), name).not.toMatch(/min-width:\s*991px/);
});
