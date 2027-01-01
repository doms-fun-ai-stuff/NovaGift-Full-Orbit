// What the frame gives every page: the way past the navigation, and its name in the browser's tab.
import { useState } from 'react';
import { Route, Routes, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { cleanup, render, screen } from '@/test-utils';
import { mockApi } from '@/test/apiMocks';
import { AppLayout } from './AppLayout';

const PAGES = {
  '/create': 'Create a gift · NovaGift',
  '/open': 'Open a gift · NovaGift',
  '/overview': 'Overview · NovaGift',
  '/verify': 'Testnet records · NovaGift',
  '/contacts': 'Contacts · NovaGift',
  '/activity': 'Activity · NovaGift',
  '/studio/projects': 'Projects · NovaGift',
  '/studio/projects/abc': 'Project · NovaGift',
  '/skins': 'Gift Studio · NovaGift',
  '/guide': 'Guide · NovaGift',
  '/settings': 'Settings · NovaGift',
  '/nowhere': 'Page not found · NovaGift',
};
function Go() {
  const navigate = useNavigate();
  const [to, setTo] = useState('');
  return (
    <form onSubmit={(event) => { event.preventDefault(); navigate(to); }}>
      <input aria-label="to" value={to} onChange={(event) => setTo(event.target.value)} />
    </form>
  );
}
const go = async (to: string) => {
  const user = userEvent.setup();
  await user.clear(screen.getByLabelText('to'));
  await user.type(screen.getByLabelText('to'), to + '{Enter}');
};

beforeEach(() => {
  document.title = 'NovaGift';
  mockApi({});
  vi.stubGlobal('scrollTo', vi.fn());
  render(<><Go /><Routes><Route path="/gift/:locator" element={<p>a gift</p>} /><Route path="*" element={<AppLayout />} /></Routes></>);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('names each page in the tab, and none on a page outside the frame (4.1)', async () => {
  for (const [address, title] of Object.entries(PAGES)) {
    await go(address);
    expect(document.title, address).toBe(title);
  }
  await go('/gift/0123');
  expect(document.title).toBe('NovaGift');
});

it('names the ticket events in the tab where they are switched on, and only there', async () => {
  await go('/studio/events');
  expect(document.title).toBe('Page not found · NovaGift');
  await go('/create');
  vi.stubEnv('VITE_TICKET_EVENTS', 'true');
  await go('/studio/events');
  expect(document.title).toBe('Ticket events · NovaGift');
  await go('/studio/events/abc');
  expect(document.title).toBe('Ticket event · NovaGift');
});

it('"Skip to content" stands before the entries it skips (4.15)', async () => {
  const links = screen.getAllByRole('link');
  expect(links[0]).toHaveTextContent('Skip to content');
  expect(links[0]).toHaveAttribute('href', '#main');
  expect(screen.getAllByRole('link', { name: 'Skip to content' })).toHaveLength(1);
});
