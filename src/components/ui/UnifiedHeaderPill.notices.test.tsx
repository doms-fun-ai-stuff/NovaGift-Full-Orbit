/**
 * S10 (b): the bell's panel in the new look. The words, the names, the test ids and what a press does are kept by
 * UnifiedHeaderPill.bell.test.tsx and UnifiedHeaderPill.unlock.test.tsx; this file holds what the new look adds and
 * what it must leave for the browser journeys. jsdom has no layout, so the style sheet's rules are guarded as text.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@/test-utils';
import { mockApi } from '@/test/apiMocks';
import { formatDateTime } from '@/lib/formatTime';
import { UnifiedHeaderPill } from './UnifiedHeaderPill';

type Item = { id: string; type: string; title: string; message: string; timestamp: number; read: boolean; actionUrl?: string; amountUsd?: number };
const bell = vi.hoisted(() => ({
  state: {
    summary: { totalUnread: 0, pendingEnvelopes: 0, recentNotifications: [] as unknown[] },
    access: 'signed-in' as 'signed-in' | 'signing-in' | 'signed-out',
    ready: true,
    error: null as string | null,
    signIn: vi.fn(async () => undefined),
    markAsRead: vi.fn(),
    markAllAsRead: vi.fn(),
    refetch: vi.fn(),
  },
}));
vi.mock('@/hooks/useNotifications', () => ({ useNotifications: () => bell.state }));
vi.mock('@/hooks/usePrices', () => ({
  usePrices: () => ({ isLoading: false, isError: false, prices: [], network: null, note: null, priceOf: () => undefined }),
}));
vi.mock('@/hooks/useBalances', () => ({ useBalances: () => ({ xlm: '45', balances: [], loading: false }) }));

const AT = Date.UTC(2026, 11, 22, 15, 0, 0);
const WHEN = formatDateTime(new Date(AT).toISOString());
const thankYou: Item = { id: 'ty', type: 'thank_you', title: 'Thank-you', message: 'You received a thank-you', timestamp: AT, read: false };
const unlock: Item = { id: 'un', type: 'system', title: 'Holo Blue unlocked', message: 'You reached 10 Aura Points. Use it on your next gift.', timestamp: AT, read: true, actionUrl: '/skins?reward=holoBlue' };
const gift: Item = { id: 'gi', type: 'envelope_received', title: 'New Gift Received!', message: 'You received a XLM gift envelope', timestamp: AT, read: false, amountUsd: 12 };

const set = (over: Partial<typeof bell.state>) => Object.assign(bell.state, over);
const list = (...items: Item[]) =>
  set({ access: 'signed-in', ready: true, error: null, summary: { totalUnread: items.filter((i) => !i.read).length, pendingEnvelopes: 0, recentNotifications: items } });
const open = () => {
  render(<UnifiedHeaderPill wallet={{ connected: true, publicKey: 'GTESTWALLETFIXTURE' }} onConnect={vi.fn()} onDisconnect={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: /^Notifications, / }));
  return screen.getByRole('region', { name: 'Notifications' });
};
const css = () => fs.readFileSync(path.resolve(__dirname, './notifications.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** The rules of the bell's panel: everything from the first of them to the end of the file. */
const bellRules = () => css().slice(css().indexOf('.nh-menu:has(.nh-notices)'));

beforeEach(() => {
  mockApi({});
  list();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("the bell's panel in the new look", () => {
  it.each(['light', 'dark'])('wears one set of classes in every state, so its colours come from the panel palette alone (%s)', (theme) => {
    localStorage.setItem('novagift_theme', theme);
    const states: Array<() => void> = [
      () => list(),
      () => list(thankYou, unlock, gift),
      () => set({ ready: false }),
      () => set({ ready: false, error: 'Failed to load notifications' }),
      () => set({ access: 'signing-in' }),
      () => set({ access: 'signed-out' }),
    ];
    for (const state of states) {
      list();
      state();
      const panel = open();
      expect(panel).toHaveClass('nh-notices', 'max-h-80'); // the second is how the browser journeys find the list
      expect(panel.closest('div.fixed.nh-menu')).not.toBeNull();
      expect(panel.innerHTML).not.toMatch(/amber|slate|gradient|sky-|gray-|emerald|animate-|transition/);
      cleanup();
    }
  });

  it('draws the picture of the design an unlock is about, and a sign for every other row; neither is part of the name', () => {
    list(thankYou, unlock, gift);
    open();
    const [first, second, third] = screen.getAllByTestId('bell-item');
    expect(second.querySelector('.nh-thumb img')?.getAttribute('src')).toMatch(/holoBlue/i);
    for (const row of [first, third]) {
      expect(row.querySelector('.nh-thumb svg')).not.toBeNull();
      expect(row.querySelector('.nh-thumb img')).toBeNull();
    }
    for (const row of [first, second, third]) expect(row.querySelector('.nh-thumb')).toHaveAttribute('aria-hidden', 'true');
  });

  it('keeps the name of every row, word for word', () => {
    list(thankYou, unlock, gift);
    open();
    expect(screen.getAllByTestId('bell-item').map((row) => row.querySelector('.nh-thumb') && [...row.children[1].childNodes].map((part) => part.textContent))).toEqual([
      ['Thank-you', 'unread', 'You received a thank-you', WHEN],
      ['Holo Blue unlocked', 'You reached 10 Aura Points. Use it on your next gift.', WHEN],
      ['New Gift Received!', 'unread', 'You received a XLM gift envelope', WHEN, '$12.00'],
    ]);
  });

  // 200 guests of one event can thank within minutes: five rows stand for all of them, and the panel says so.
  it('says that there are more than the five it lists, and how many of those are unread', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ ...thankYou, id: 'ty' + i, timestamp: AT - i }));
    list(...many);
    bell.state.summary.totalUnread = 200;
    const panel = open();
    expect(screen.getAllByTestId('bell-item')).toHaveLength(5);
    expect(within(panel).getByTestId('bell-more')).toHaveTextContent(/^These are the 5 newest\. 195 more are unread\.$/);
    expect(within(panel).getByRole('link', { name: 'All thank-yous' })).toHaveAttribute('href', '/activity#thank-yous');
    cleanup();

    list(...many.slice(0, 6));
    expect(within(open()).getByTestId('bell-more')).toHaveTextContent(/^These are the 5 newest\. 1 more is unread\.$/);
    cleanup();
    list(...many.map((item) => ({ ...item, read: true })));
    expect(within(open()).getByTestId('bell-more')).toHaveTextContent(/^These are the 5 newest\.$/);
    cleanup();
    list(...many.slice(0, 5));
    expect(within(open()).queryByTestId('bell-more')).toBeNull();
    cleanup();
    // More arrived between the server's two reads, the rows and the count.
    bell.state.summary.totalUnread = 12;
    expect(within(open()).getByTestId('bell-more')).toHaveTextContent(/^These are the 5 newest\. 7 more are unread\.$/);
  });

  it('gives the sign-in the panel\'s one filled button, and the way to every thank-you its foot', () => {
    list(thankYou);
    expect(within(open()).getByRole('link', { name: 'All thank-yous' })).toHaveClass('nh-read');
    cleanup();
    set({ access: 'signed-out' });
    expect(within(open()).getByRole('button', { name: 'Sign in to see notifications' })).toHaveClass('nh-primary');
  });
});

describe('the rules of the panel', () => {
  it('stand under the rules of the notices, and raise nothing', () => {
    const rules = css();
    expect(rules.indexOf('.nh-menu:has(.nh-notices)')).toBeGreaterThan(rules.lastIndexOf('.nv-toast'));
    expect(bellRules()).not.toMatch(/z-index/);
  });

  it('move nothing, with motion on or off', () => {
    expect(bellRules()).toMatch(/\.nh-notice/);
    expect(bellRules()).not.toMatch(/animation|transition|@keyframes/);
  });

  it('set the width only where the panel is not a sheet (601 px and below stays controls.css\'s)', () => {
    const rules = bellRules();
    const wide = rules.match(/@media \(min-width: 602px\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
    expect(wide).toMatch(/\.nh-menu:has\(\.nh-notices\) \{[^}]*width: \d+px !important;/);
    expect(rules.replace(wide, '')).not.toMatch(/!important/);
  });
});
