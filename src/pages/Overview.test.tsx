// /overview: the designs a gift can be made in, the ways to begin, and the host's own projects. What it says about
// projects is counted from the project list and nothing else; without a session there is no figure and no sample.
import { act, cleanup, render, screen, waitFor, within } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { focusManager, QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentDesigns, families } from '@/lib/presentation';
import { QUERY_DEFAULTS } from '@/lib/queryDefaults';
import { finishKey, label } from '@/components/gift/editions';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import { useProjectList } from '@/hooks/useProjectList';
import { useWalletStore } from '@/stores/useWalletStore';
import Overview from './Overview';
import { withStop } from '@/lib/formatTime';

const LIST = 'GET /api/qr/projects';
const AURA = { 'GET /api/aura': { body: makeAura(0) } };
/** Rows as GET /api/qr/projects gives them: one with 3 gifts (1 paid, 1 expired), one event with 4 codes (2 paid). */
const ROWS = [
  { id: 'new', name: 'Volunteer Night', kind: 'QR_EVENT', status: 'ACTIVE', assetCode: 'XLM', budget: '12', _count: { recipients: 0 },
    qrEvent: { startAt: '2026-12-20T09:00:00.000Z', endAt: '2026-12-31T09:00:00.000Z', _count: { codes: 4 }, generated: 4, redeemed: 2, amountAtomic: '30000000', paidAtomic: '60000000' } },
  { id: 'old', name: 'Team Thanks', kind: 'STANDARD', status: 'ENDED', assetCode: 'XLM', budget: '9', _count: { recipients: 3 }, paidGifts: 1, expiredGifts: 1 },
];
/** With the app's own cache settings: the library's would read on coming back to the tab whatever the page asks for. */
const open = () =>
  render(<Overview />, { queryClient: new QueryClient({ defaultOptions: { queries: { ...QUERY_DEFAULTS, retry: false } } }), routerProps: { initialEntries: ['/overview'] } });
const projects = () => screen.getByRole('region', { name: 'Your projects' });
const reads = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter(({ key }) => key === LIST).length;

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  signOutHost();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the designs', () => {
  it('has a link for each design of the current collection, and for no other', async () => {
    mockApi({});
    open();
    const user = userEvent.setup();
    const designs = screen.getByRole('list', { name: 'Designs' });
    const seen = new Map<string, string>();
    for (const tab of within(screen.getByRole('group', { name: 'Gift type' })).getAllByRole('button')) {
      await user.click(tab);
      expect(tab).toHaveAttribute('aria-pressed', 'true');
      for (const link of within(designs).getAllByRole('link')) seen.set(link.getAttribute('href')!, link.textContent!);
    }
    expect(new Set(seen.keys())).toEqual(new Set(currentDesigns.map((one) => '/skins?finish=' + finishKey(one))));
    for (const one of currentDesigns) expect(seen.get('/skins?finish=' + finishKey(one))).toBe(label(one).name);
    expect(screen.getByRole('link', { name: 'Browse all ' + currentDesigns.length })).toHaveAttribute('href', '/skins');
  });

  it('opens on one design of each kind, and the link under the fan follows the card in front', async () => {
    mockApi({});
    open();
    const designs = screen.getByRole('list', { name: 'Designs' });
    expect(within(designs).getAllByRole('link')).toHaveLength(families.length);
    const user = userEvent.setup();
    const follow = () => screen.getByRole('link', { name: /^View .* in Gift Studio$/ });
    const first = follow().getAttribute('href');
    await user.click(screen.getByRole('button', { name: 'Next finish' }));
    expect(follow().getAttribute('href')).not.toBe(first);
    expect(within(designs).getAllByRole('link').map((link) => link.getAttribute('href'))).toContain(follow().getAttribute('href'));
    expect(localStorage.getItem('nova.gift.default')).toBeNull();
  });
});

it('leads to making a gift, opening one, and the pages of the host', () => {
  mockApi({});
  open();
  expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Create' })).toHaveAttribute('href', '/create');
  expect(screen.getByRole('link', { name: 'Open a gift' })).toHaveAttribute('href', '/open');
  const places = within(screen.getByRole('region', { name: 'Studio' })).getAllByRole('link');
  expect(places.map((link) => link.getAttribute('href'))).toEqual(['/studio/projects', '/contacts', '/activity']);
});

describe('the projects', () => {
  it('without a wallet: says what is missing and where to begin; asks nothing, shows no figure and no sample', () => {
    const api = mockApi({});
    open();
    expect(projects()).toHaveTextContent('Connect your wallet to see your own projects here.');
    expect(projects().textContent).not.toMatch(/\d/);
    expect(within(projects()).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/studio/projects']);
    expect(reads(api)).toBe(0);
  });

  it('with a wallet that is not signed in: does not ask it to sign, says where that is done', () => {
    const api = mockApi({});
    useWalletStore.setState({ connected: true, publicKey: 'GAPWPEZ5IMHAH7KO5QVJENKN2PMRC6ILAFX75RLF52C6EG6ULPFP23JP' });
    open();
    expect(projects()).toHaveTextContent('Sign in on the Projects page to see your own projects here.');
    expect(requestsOf(api).filter(({ key }) => /auth|projects/.test(key))).toEqual([]);
  });

  it('signed in: totals counted from the list, and a link to each of the latest', async () => {
    signInHost();
    const api = mockApi({ ...AURA, [LIST]: { body: { projects: ROWS } } });
    open();
    await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
    const figures = within(projects()).getAllByRole('definition').map((one) => one.textContent);
    const names = within(projects()).getAllByRole('term').map((one) => one.textContent);
    expect(Object.fromEntries(names.map((name, i) => [name, figures[i]]))).toEqual({ Projects: '2', Active: '1', 'Gifts opened': '3', Pending: '3' });
    expect(within(projects()).getByRole('link', { name: /Volunteer Night/ })).toHaveAttribute('href', '/studio/projects/new');
    expect(within(projects()).getByRole('link', { name: /Team Thanks/ })).toHaveTextContent('Ended · 1 opened, 1 pending');
    expect(reads(api)).toBe(1);
  });

  it('calls each project what the Projects page calls it, and counts as active what that page does', async () => {
    signInHost();
    const gift = { kind: 'STANDARD', status: 'ACTIVE', assetCode: 'XLM', budget: '3', _count: { recipients: 1 } };
    const event = { ...ROWS[0], id: 'past', name: 'Last week', windowStatus: 'ended' };
    mockApi({ ...AURA, [LIST]: { body: { projects: [{ ...gift, id: 'done', name: 'For Ana', paidGifts: 1 }, { ...gift, id: 'waits', name: 'For Ben' }, event] } } });
    open();
    await waitFor(() => expect(projects()).toHaveTextContent('For Ana'));
    const says = (name: string) => within(projects()).getByRole('link', { name: new RegExp(name) });
    expect(says('For Ana')).toHaveTextContent('Ended · 1 opened, 0 pending');
    expect(says('For Ben')).toHaveTextContent('Active · 0 opened, 1 pending');
    expect(says('Last week')).toHaveTextContent('Closed · ');
    expect(within(projects()).getAllByRole('definition').map((one) => one.textContent).slice(0, 2)).toEqual(['3', '1']);
  });

  it('no project yet: says so', async () => {
    signInHost();
    mockApi({ ...AURA, [LIST]: { body: { projects: [] } } });
    open();
    await waitFor(() => expect(projects()).toHaveTextContent('No projects yet.'));
    expect(projects().textContent).not.toMatch(/\d/);
  });

  describe('while the page stays open', () => {
    const wait = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000));
    const offline = { status: 502, body: {} };
    /** Holds every request back until it is released. */
    const hold = () => {
      const answer = globalThis.fetch;
      const slow = { release: () => {} };
      const held = new Promise<void>((done) => { slow.release = done; });
      vi.stubGlobal('fetch', async (...asked: Parameters<typeof fetch>) => { await held; return answer(...asked); });
      return slow;
    };
    /** The event of ROWS once all four codes were collected and paid. */
    const collected = { body: { projects: [{ ...ROWS[0], qrEvent: { ...ROWS[0].qrEvent, redeemed: 4, paidAtomic: '120000000' } }, ROWS[1]] } };
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      signInHost();
    });
    afterEach(() => {
      cleanup(); // unmount first, so restoring focus cannot start a reading
      focusManager.setFocused(undefined);
    });

    it('one read when it opens, then one every half minute: a gift collected meanwhile appears by itself', async () => {
      const api = mockApi({ ...AURA, [LIST]: [{ body: { projects: ROWS } }, collected] });
      open();
      await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
      const link = within(projects()).getByRole('link', { name: /Volunteer Night/ });
      expect(link).toHaveTextContent('Active · 2 opened, 2 pending');
      expect(reads(api)).toBe(1);
      await wait(31);
      expect(within(projects()).getByRole('link', { name: /Volunteer Night/ }), 'the same link, so nothing jumps').toBe(link);
      expect(link).toHaveTextContent('4 opened, 0 pending');
      expect(reads(api)).toBe(2);
      await wait(60);
      expect(reads(api)).toBe(4);
    });

    it('no read while the tab is hidden, and one when it is looked at again', async () => {
      const api = mockApi({ ...AURA, [LIST]: [{ body: { projects: ROWS } }, collected] });
      open();
      await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
      act(() => focusManager.setFocused(false));
      await wait(10 * 60);
      expect(reads(api)).toBe(1);
      act(() => focusManager.setFocused(true));
      await wait(1);
      expect(reads(api)).toBe(2);
      expect(projects()).toHaveTextContent('4 opened, 0 pending');
    });

    it('a read that fails takes no figure away: it says why, and the next one clears it', async () => {
      mockApi({ ...AURA, [LIST]: [{ body: { projects: ROWS } }, offline, offline, offline, collected] });
      open();
      await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
      await wait(34); // the read and its two repeats, 1 and 2 seconds later
      expect(within(projects()).getByRole('status')).toHaveTextContent('A temporary issue occurred. Please try again shortly.');
      expect(projects()).toHaveTextContent('2 opened, 2 pending');
      expect(projects()).toHaveTextContent(/These figures are from .+\d/);
      await wait(34);
      expect(within(projects()).queryByRole('status')).toBeNull();
      expect(projects()).toHaveTextContent('4 opened, 0 pending');
    });

    describe('refused for too many reads', () => {
      const refused = (seconds: number) => ({ status: 429, body: { error: 'rate_limited' }, headers: { 'Retry-After': String(seconds) } });
      const tryAgain = () => within(projects()).queryByRole('button', { name: 'Try again' });

      it('once: the figures stay, it is read again by itself when the wait is over and not before, and the clock goes on', async () => {
        const api = mockApi({ ...AURA, [LIST]: [{ body: { projects: ROWS } }, refused(50), collected] });
        open();
        await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
        await wait(31);
        expect(within(projects()).getByRole('status')).toHaveTextContent('Too many requests came from your internet address. Try again after');
        expect(projects()).toHaveTextContent('2 opened, 2 pending');
        await wait(45);
        expect(reads(api), 'neither the clock').toBe(2);
        act(() => focusManager.setFocused(false));
        act(() => focusManager.setFocused(true));
        await wait(1);
        expect(reads(api), 'nor coming back to the tab').toBe(2);
        await wait(5);
        expect(reads(api), 'the wait is over').toBe(3);
        expect(projects()).toHaveTextContent('4 opened, 0 pending');
        expect(within(projects()).queryByRole('status')).toBeNull();
        await wait(31);
        expect(reads(api), 'the clock goes on').toBe(4);
      });

      it('while it is read by itself after the wait, no button offers to ask beside that', async () => {
        const api = mockApi({ ...AURA, [LIST]: [{ body: { projects: ROWS } }, refused(20), collected] });
        open();
        await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
        await wait(31);
        const slow = hold();
        await wait(25);
        expect(within(projects()).getByRole('status')).toHaveTextContent('Too many requests came from your internet address.');
        expect(tryAgain()).toBeNull();
        await act(async () => slow.release());
        await waitFor(() => expect(projects()).toHaveTextContent('4 opened, 0 pending'));
        expect(reads(api)).toBe(3);
      });

      it('the wait ends in a hidden tab: it is read when the person comes back', async () => {
        const api = mockApi({ ...AURA, [LIST]: [{ body: { projects: ROWS } }, refused(20), collected] });
        open();
        await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
        await wait(31);
        act(() => focusManager.setFocused(false));
        await wait(10 * 60);
        expect(reads(api)).toBe(2);
        act(() => focusManager.setFocused(true));
        await wait(1);
        expect(reads(api)).toBe(3);
        expect(projects()).toHaveTextContent('4 opened, 0 pending');
      });

      it('twice in a row: the figures stay, and the next read is the person\'s press', async () => {
        const api = mockApi({ ...AURA, [LIST]: [{ body: { projects: ROWS } }, refused(20), refused(20), collected] });
        open();
        await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
        await wait(31);
        expect(reads(api)).toBe(2);
        await wait(21);
        expect(reads(api), 'the one read by itself').toBe(3);
        expect(within(projects()).getByRole('status')).toHaveTextContent('Too many requests came from your internet address. Try again after');
        expect(projects()).toHaveTextContent('2 opened, 2 pending');
        await wait(10 * 60);
        act(() => focusManager.setFocused(false));
        act(() => focusManager.setFocused(true));
        await wait(1);
        expect(reads(api)).toBe(3);
        act(() => tryAgain()!.click());
        await waitFor(() => expect(projects()).toHaveTextContent('4 opened, 0 pending'));
        expect(reads(api)).toBe(4);
        await wait(31);
        expect(reads(api), 'and the clock goes on').toBe(5);
      });

      it('a press gives it its one read by itself back, and so does a list that loaded', async () => {
        const list = { body: { projects: ROWS } };
        const api = mockApi({ ...AURA, [LIST]: [list, refused(20), refused(20), refused(20), list, refused(20), collected] });
        open();
        await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
        await wait(31 + 21 + 60);
        expect(reads(api)).toBe(3);
        act(() => tryAgain()!.click());
        await wait(1);
        expect(reads(api), 'the press, refused').toBe(4);
        await wait(21);
        expect(reads(api), 'by itself, and it loads').toBe(5);
        await wait(31);
        expect(reads(api), 'the clock, refused').toBe(6);
        await wait(21);
        expect(reads(api), 'by itself').toBe(7);
        expect(projects()).toHaveTextContent('4 opened, 0 pending');
      });
    });

    describe('with the server down, the reason and "Try again" stand still while the clock reads', () => {
      const reason = 'A temporary issue occurred. Please try again shortly.';
      const status = () => within(projects()).getByRole('status');
      const tryAgain = () => within(projects()).getByRole('button', { name: 'Try again' });
      const list = { body: { projects: ROWS } };
      const none = { body: { projects: [] } };

      it.each([
        ['figures to show', [list, offline], 'These figures are from'],
        ['no project', [none, offline], reason],
        ['no list yet', [offline], reason],
      ])('%s', async (_, answers, shown) => {
        const api = mockApi({ ...AURA, [LIST]: answers });
        open();
        await wait(35); // the failed read and its repeats, 1 and 2 seconds later
        expect(status()).toHaveTextContent(reason);
        expect(projects()).toHaveTextContent(shown);
        const line = status();
        const button = tryAgain();
        const before = reads(api);
        const said: string[] = [];
        const watch = new MutationObserver(() => said.push(projects().textContent ?? ''));
        watch.observe(projects(), { childList: true, characterData: true, subtree: true });
        await wait(100);
        act(() => focusManager.setFocused(false));
        act(() => focusManager.setFocused(true));
        await wait(1);
        watch.disconnect();
        expect(reads(api), 'it was read meanwhile').toBeGreaterThan(before + 6);
        expect(said).toEqual([]);
        expect(status()).toBe(line);
        expect(tryAgain()).toBe(button);
      });

      it('a press does show that the list is being read', async () => {
        mockApi({ ...AURA, [LIST]: [list, offline, offline, offline, collected] });
        open();
        await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
        await wait(34);
        expect(status()).toHaveTextContent(reason);
        const slow = hold();
        act(() => tryAgain().click());
        await wait(1);
        expect(within(projects()).queryByRole('button', { name: 'Try again' })).toBeNull();
        expect(projects()).toHaveTextContent('Reading the list again. These figures are from');
        await act(async () => slow.release());
        await waitFor(() => expect(projects()).toHaveTextContent('4 opened, 0 pending'));
        expect(projects()).not.toHaveTextContent('Reading the list again');
      });

      it('and a host whose list was empty is told that it is loading, not that there is no project', async () => {
        mockApi({ ...AURA, [LIST]: [none, offline, offline, offline, list] });
        open();
        await waitFor(() => expect(projects()).toHaveTextContent('No projects yet.'));
        await wait(34);
        const slow = hold();
        act(() => tryAgain().click());
        await wait(1);
        expect(status()).toHaveTextContent('Loading your projects…');
        await act(async () => slow.release());
        await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
      });
    });

    it('a host without projects is not told "Loading" every half minute', async () => {
      const api = mockApi({ ...AURA, [LIST]: { body: { projects: [] } } });
      open();
      await waitFor(() => expect(projects()).toHaveTextContent('No projects yet.'));
      const said: string[] = [];
      const watch = new MutationObserver(() => said.push(projects().textContent ?? ''));
      watch.observe(projects(), { childList: true, characterData: true, subtree: true });
      await wait(61);
      watch.disconnect();
      expect(reads(api)).toBe(3);
      expect(said).toEqual([]);
    });
  });

  it('opened with a list at hand that the rail read a moment ago: reads it again, and never calls the old one empty', async () => {
    signInHost();
    const api = mockApi({ ...AURA, [LIST]: [{ body: { projects: [] } }, { body: { projects: ROWS } }] });
    const Rail = () => <p>{useProjectList().projects ? 'The rail has its list' : ''}</p>;
    const page = (open: boolean) => <><Rail />{open && <Overview />}</>;
    const { rerender } = render(page(false), { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }), routerProps: { initialEntries: ['/overview'] } });
    await screen.findByText('The rail has its list');
    rerender(page(true));
    expect(projects()).toHaveTextContent('Loading your projects…');
    await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
    expect(reads(api)).toBe(2);
  });

  it('says when its figures were read, and while it reads them again that it does', async () => {
    signInHost();
    const slow = { release: () => {} };
    const api = mockApi({ ...AURA, [LIST]: [{ body: { projects: ROWS.slice(1) } }, { body: { projects: ROWS } }] });
    const Rail = () => <p>{useProjectList().projects ? 'The rail has its list' : ''}</p>;
    const page = (open: boolean) => <><Rail />{open && <Overview />}</>;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(page(false), { queryClient, routerProps: { initialEntries: ['/overview'] } });
    await screen.findByText('The rail has its list');
    const key = ['studio', 'projects', 'list', 'page'];
    queryClient.setQueryData(key, queryClient.getQueryData(key), { updatedAt: new Date(2026, 11, 24, 9, 5, 7).getTime() });
    const held = new Promise<void>((done) => { slow.release = done; });
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', async (...asked: Parameters<typeof fetch>) => { await held; return answer(...asked); });
    rerender(page(true));
    expect(projects()).toHaveTextContent('Team Thanks');
    expect(projects()).toHaveTextContent(`Reading the list again. These figures are from ${withStop(new Date(2026, 11, 24, 9, 5, 7).toLocaleTimeString())}`);
    act(() => slow.release());
    await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
    expect(projects()).not.toHaveTextContent('Reading the list again');
    expect(projects()).toHaveTextContent(`These figures are from ${withStop(new Date(queryClient.getQueryState(key)!.dataUpdatedAt).toLocaleTimeString())}`);
    // Where the time brings a full stop of its own, the sentence has no second one.
    const canadian = vi.spyOn(Date.prototype, 'toLocaleTimeString').mockReturnValue('1:56:03 p.m.');
    rerender(page(false));
    rerender(page(true));
    expect(projects().textContent).toMatch(/These figures are from 1:56:03 p\.m\.(?!\.)/);
    canadian.mockRestore();
    expect(reads(api)).toBe(2);
  });

  it('refused for too many reads: the reason, and a button only from the moment it can help', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signInHost();
    const refused = { status: 429, body: { error: 'rate_limited' }, headers: { 'Retry-After': '20' } };
    const api = mockApi({ ...AURA, [LIST]: [refused, refused, { body: { projects: ROWS } }] });
    open();
    // The first wait ends in a read by itself: a button would only ask beside it.
    for (const read of [1, 2]) {
      await waitFor(() => expect(within(projects()).getByRole('status')).toHaveTextContent('Too many requests came from your internet address. Try again after'));
      expect(within(projects()).queryByRole('button', { name: 'Try again' })).toBeNull();
      expect(reads(api)).toBe(read);
      await act(() => vi.advanceTimersByTimeAsync(21_000));
    }
    expect(reads(api)).toBe(2);
    act(() => within(projects()).getByRole('button', { name: 'Try again' }).click());
    await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
    expect(reads(api)).toBe(3);
  });

  it('the session ends: nothing of the projects stays on the page', async () => {
    signInHost();
    mockApi({ ...AURA, [LIST]: { body: { projects: ROWS } } });
    open();
    await waitFor(() => expect(projects()).toHaveTextContent('Volunteer Night'));
    act(() => signOutHost());
    expect(document.body.textContent).not.toMatch(/Volunteer Night|Team Thanks/);
    expect(projects()).toHaveTextContent('Connect your wallet to see your own projects here.');
  });
});
