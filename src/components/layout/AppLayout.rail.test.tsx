// The shell: the rail beside the page, and its narrow form, which is a choice of this device.
import { act, cleanup, render, screen, waitFor, within } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Toast } from '@/components/ui/Toast';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { CONSENT_STORAGE_KEY, CONSENT_VERSION } from '@/contexts/ConsentContext.helpers';
import { defaults, preferencesKey, readPreferences } from '@/contexts/PreferencesContext.helpers';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { AppLayout } from './AppLayout';

const open = () =>
  render(<><Routes><Route path="/" element={<AppLayout />}><Route index element={<h1>The page</h1>} /></Route></Routes><Toast /></>);
const allow = () =>
  localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({ version: CONSENT_VERSION, preferences: { necessary: true, functional: true, analytics: false, marketing: false }, timestamp: 1 }));
const shell = () => document.querySelector('.nova-shell');

beforeEach(() => {
  localStorage.clear();
  mockApi({});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('is wide until the visitor makes it narrow, and says which it is', async () => {
  open();
  const user = userEvent.setup();
  expect(shell()).toHaveAttribute('data-rail', 'wide');
  const handle = screen.getByRole('button', { name: 'Collapse sidebar' });
  expect(handle).toHaveAttribute('aria-expanded', 'true');
  await user.click(handle);
  expect(shell()).toHaveAttribute('data-rail', 'narrow');
  expect(screen.getByRole('button', { name: 'Expand sidebar' })).toHaveAttribute('aria-expanded', 'false');
  expect(screen.getByRole('button', { name: 'Expand sidebar' })).toHaveFocus();
  await user.click(screen.getByRole('button', { name: 'Search projects' }));
  expect(shell()).toHaveAttribute('data-rail', 'wide');
  expect(screen.getByRole('combobox', { name: 'Search projects' })).toHaveFocus();
});

it('starts folded in a window under 1280 px, and stays as the visitor puts it there', async () => {
  allow();
  const real = window.matchMedia;
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({ ...real(query), matches: query === '(max-width: 1279.98px)' }));
  const first = open();
  expect(shell()).toHaveAttribute('data-rail', 'narrow');
  expect(shell()).not.toHaveAttribute('data-moves', 'true');
  expect(localStorage.getItem(preferencesKey)).toBeNull();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Expand sidebar' }));
  expect(shell()).toHaveAttribute('data-rail', 'wide');
  first.unmount();
  open();
  expect(shell()).toHaveAttribute('data-rail', 'wide');
});

it('on a phone, where the drawer stands for it, the hidden rail reads nothing, and the drawer reads the list once', async () => {
  signInHost();
  onTestFinished(signOutHost);
  const api = mockApi({ 'GET /api/qr/projects': { body: { projects: [] } } });
  const reads = () => requestsOf(api).filter(({ key }) => key === 'GET /api/qr/projects').length;
  const real = window.matchMedia;
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({ ...real(query), matches: /max-width: (990|1279\.98)px/.test(query) }));
  localStorage.setItem(preferencesKey, JSON.stringify({ ...defaults, narrowRail: false })); // left open on a wide window
  allow();
  open();
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(shell()).toHaveAttribute('data-rail', 'wide');
  expect(reads()).toBe(0);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Open navigation' }));
  await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('link', { name: 'Projects' })).toHaveAccessibleDescription('0 projects'));
  expect(reads()).toBe(1);
});

it('is kept on this device, with the other preferences and only when they may be kept', async () => {
  const first = open();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
  expect(localStorage.getItem(preferencesKey)).toBeNull();
  first.unmount();

  allow();
  localStorage.setItem(preferencesKey, JSON.stringify({ ...defaults, expiryMinutes: 1440 }));
  const second = open();
  await user.click(screen.getByRole('button', { name: 'Collapse sidebar' }));
  expect(readPreferences()).toEqual({ ...defaults, expiryMinutes: 1440, narrowRail: true });
  second.unmount();
  open();
  expect(shell()).toHaveAttribute('data-rail', 'narrow');
});

it('moves only when it is pressed: a rail that was left narrow does not fold up on every page load', async () => {
  allow();
  localStorage.setItem(preferencesKey, JSON.stringify({ ...defaults, narrowRail: true }));
  open();
  expect(shell()).not.toHaveAttribute('data-moves', 'true');
  await userEvent.setup().click(screen.getByRole('button', { name: 'Expand sidebar' }));
  expect(shell()).toHaveAttribute('data-moves', 'true');
});

it('does not move at all when motion is off', async () => {
  localStorage.setItem('nova.motion', 'off');
  open();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Collapse sidebar' }));
  expect(shell()).not.toHaveAttribute('data-moves', 'true');
});

it('a browser that refuses to save says that the choice lasts for this visit, and does not speak of the expiry', async () => {
  allow();
  open();
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Storage unavailable');
  });
  await userEvent.setup().click(screen.getByRole('button', { name: 'Collapse sidebar' }));
  expect(shell()).toHaveAttribute('data-rail', 'narrow');
  expect(await screen.findByText('This choice will last for this visit only.')).toBeVisible();
});

// The rail stands beside the page above 990 px, and up to there the header has the button for the drawer. With browser zoom a
// window can be 990.5 px wide: "min-width: 991px" would leave it without either.
it('leaves no width without a navigation: what is not "up to 990" is "over 990"', () => {
  const src = resolve(__dirname, '../..');
  const sheets = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.css'));
  expect(sheets.length).toBeGreaterThan(10);
  for (const name of sheets) expect(readFileSync(resolve(src, name), 'utf8'), name).not.toMatch(/min-width:\s*991px/);
});
