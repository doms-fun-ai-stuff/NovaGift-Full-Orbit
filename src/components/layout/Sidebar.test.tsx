// The rail: the ways through the application, and the host's own project list for its search, its count and its reason.
import { act, cleanup, render, screen, waitFor, within } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { QueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { giftMade, giftsChanged } from '@/lib/projectLists';
import { Sidebar } from './Sidebar';

const LIST = 'GET /api/qr/projects';
const row = (id: string, name: string) => ({ id, name, kind: 'STANDARD', status: 'ACTIVE', assetCode: 'XLM', budget: '9', _count: { recipients: 3 } });
const ROWS = [row('p1', 'Team lunch'), row('p2', 'Team thanks'), row('p3', 'Volunteer Night')];
const Address = () => <output data-testid="address">{useLocation().pathname}</output>;
const open = (props: Partial<Parameters<typeof Sidebar>[0]> = {}, at = '/') =>
  render(<><Sidebar {...props} /><Address /></>, {
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } }),
    routerProps: { initialEntries: [at] },
  });
const address = () => screen.getByTestId('address').textContent;
const search = () => screen.getByRole('combobox', { name: 'Search projects' });
const found = () => within(screen.getByRole('listbox', { name: 'Projects found' })).getAllByRole('option').map((one) => one.textContent);

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  signOutHost();
  localStorage.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the ways through', () => {
  it('has every link by its own name, once, and none to a page that does not exist', () => {
    mockApi({});
    open();
    const places = { 'NovaGift home': '/home', Overview: '/overview', Create: '/create', Open: '/open', Contacts: '/contacts', Activity: '/activity', Projects: '/studio/projects', 'Gift Studio': '/skins', Guide: '/guide', Settings: '/settings' };
    for (const [name, href] of Object.entries(places)) expect(screen.getByRole('link', { name })).toHaveAttribute('href', href);
    // The card with the picture is the one other link; it leads to the list of projects.
    const others = screen.getAllByRole('link').filter((link) => !(( link.getAttribute('aria-label') ?? link.textContent!.trim()) in places));
    expect(others.map((link) => link.getAttribute('href'))).toEqual(['/studio/projects']);
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument();
  });

  it('marks the page that is open, also inside a project', () => {
    mockApi({});
    open({}, '/studio/projects/p1');
    expect(screen.getByRole('link', { name: 'Projects' })).toHaveAttribute('aria-current', 'page');
    for (const name of ['Create', 'Gift Studio', 'Activity']) expect(screen.getByRole('link', { name })).not.toHaveAttribute('aria-current');
  });

  it('the Studio group closes and opens; closed, its links cannot be reached', async () => {
    mockApi({});
    open();
    const user = userEvent.setup();
    const studio = screen.getByRole('button', { name: 'Studio' });
    expect(studio).toHaveAttribute('aria-expanded', 'true');
    const group = document.getElementById(studio.getAttribute('aria-controls')!)!;
    expect(within(group).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual(['/studio/projects', '/skins']);
    await user.click(studio);
    expect(studio).toHaveAttribute('aria-expanded', 'false');
    expect(group.querySelector('[inert]')).toContainElement(group.querySelector('a'));
    await user.click(studio);
    expect(studio).toHaveAttribute('aria-expanded', 'true');
    expect(group.querySelector('[inert]')).toBeNull();
  });

  it('a closed Studio group says that the page that is open is in it', async () => {
    mockApi({});
    open({}, '/studio/projects/p1');
    const user = userEvent.setup();
    const studio = screen.getByRole('button', { name: 'Studio' });
    expect(studio, 'open, the link itself says it').not.toHaveAttribute('aria-current');
    await user.click(studio);
    expect(studio).toHaveAttribute('aria-current', 'true');
    await user.click(screen.getByRole('link', { name: 'Activity' }));
    expect(studio).not.toHaveAttribute('aria-current');
  });

  it('tells its drawer when a link is followed', async () => {
    mockApi({});
    const onNavigate = vi.fn();
    open({ onNavigate });
    const user = userEvent.setup();
    const links = screen.getAllByRole('link');
    for (const link of links) await user.click(link);
    expect(onNavigate).toHaveBeenCalledTimes(links.length);
  });

  it('shows Debug tools only when they are switched on', () => {
    mockApi({});
    vi.stubEnv('VITE_ENABLE_DEBUG', 'true');
    open();
    expect(screen.getByRole('link', { name: 'Debug tools' })).toHaveAttribute('href', '/debug');
  });

  it('and not in a build, which has no such page (App.tsx)', () => {
    mockApi({});
    vi.stubEnv('VITE_ENABLE_DEBUG', 'true');
    vi.stubEnv('DEV', false);
    open();
    expect(screen.queryByRole('link', { name: 'Debug tools' })).toBeNull();
  });
});

describe('narrow', () => {
  it('keeps every link and its name, and says it on the screen when pointed at', () => {
    mockApi({});
    open({ compact: true, onExpand: vi.fn() });
    for (const name of ['NovaGift home', 'Create', 'Open', 'Contacts', 'Activity', 'Projects', 'Gift Studio', 'Guide', 'Settings'])
      expect(screen.getByRole('link', { name })).toBeInTheDocument();
    for (const name of ['Open', 'Projects', 'Create']) expect(screen.getByRole('link', { name })).toHaveAttribute('title', name);
  });

  it('has a button for the search that opens the rail and puts the cursor in the field', async () => {
    mockApi({});
    const onExpand = vi.fn();
    const view = open({ compact: true, onExpand });
    expect(screen.queryByRole('combobox')).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Search projects' }));
    expect(onExpand).toHaveBeenCalledOnce();
    view.rerender(<><Sidebar onExpand={onExpand} /><Address /></>);
    expect(search()).toHaveFocus();
  });

  it('does not read the project list, of which it shows nothing; opened, it reads it once', async () => {
    signInHost();
    const api = mockApi({ [LIST]: { body: { projects: ROWS } } });
    const view = open({ compact: true, onExpand: vi.fn() });
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(requestsOf(api)).toEqual([]);
    view.rerender(<><Sidebar onExpand={vi.fn()} /><Address /></>);
    await waitFor(() => expect(screen.getByRole('link', { name: 'Projects' })).toHaveAccessibleDescription('3 projects'));
    expect(requestsOf(api)).toHaveLength(1);
  });

  it('a Studio group closed before stays within reach', async () => {
    mockApi({});
    const view = open();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Studio' }));
    view.rerender(<><Sidebar compact onExpand={vi.fn()} /><Address /></>);
    expect(screen.getByRole('link', { name: 'Projects' }).closest('[inert]')).toBeNull();
  });
});

describe('the project list', () => {
  it('signed out: no figure, no request, and the search says what is missing', async () => {
    const api = mockApi({});
    open();
    expect(screen.getByRole('complementary').textContent).not.toMatch(/\d/);
    await userEvent.setup().type(search(), 'team');
    expect(await screen.findByText('Connect your wallet to search your projects.')).toBeVisible();
    expect(requestsOf(api)).toEqual([]);
  });

  it('signed in: the number of projects beside the link, whose name stays Projects', async () => {
    signInHost();
    mockApi({ [LIST]: { body: { projects: ROWS } } });
    open();
    const link = screen.getByRole('link', { name: 'Projects' });
    await waitFor(() => expect(link).toHaveAccessibleDescription('3 projects'));
    expect(link).toHaveTextContent('Projects3');
    expect(link).toHaveAccessibleName('Projects');
    act(() => signOutHost());
    expect(link).toHaveTextContent(/^Projects$/);
  });

  it('searches only what is loaded: one read, by keyboard and by pointer', async () => {
    signInHost();
    const api = mockApi({ [LIST]: { body: { projects: ROWS } } });
    const onNavigate = vi.fn();
    open({ onNavigate });
    const user = userEvent.setup();
    await waitFor(() => expect(screen.getByRole('link', { name: 'Projects' })).toHaveTextContent('3'));
    await user.type(search(), 'TEAM');
    expect(found()).toEqual(['Team lunch', 'Team thanks']);
    expect(screen.getByRole('option', { name: 'Team lunch' })).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(search()).toHaveAttribute('aria-activedescendant', screen.getByRole('option', { name: 'Team thanks', selected: true }).id);
    await user.keyboard('{Enter}');
    expect(address()).toBe('/studio/projects/p2');
    expect(search()).toHaveValue('');
    expect(screen.queryByRole('listbox')).toBeNull();
    await user.type(search(), 'night');
    await user.click(screen.getByRole('option', { name: 'Volunteer Night' }));
    expect(address()).toBe('/studio/projects/p3');
    expect(onNavigate).toHaveBeenCalledTimes(2);
    expect(requestsOf(api).map(({ key }) => key)).toEqual([LIST]);
  });

  it('Enter opens the first one found; Escape empties the field; nothing found is said', async () => {
    signInHost();
    mockApi({ [LIST]: { body: { projects: ROWS } } });
    open();
    const user = userEvent.setup();
    await user.type(search(), 'zebra');
    expect(await screen.findByText('No project has that name.')).toBeVisible();
    await user.keyboard('{Escape}');
    expect(search()).toHaveValue('');
    expect(screen.queryByText('No project has that name.')).toBeNull();
    await user.type(search(), 'lunch{Enter}');
    expect(address()).toBe('/studio/projects/p1');
  });

  it('a list that cannot be read: the reason of the Projects page, short, in the rail and nowhere else; one read', async () => {
    signInHost();
    const api = mockApi({ [LIST]: { status: 429, body: { error: 'rate_limited' }, headers: { 'Retry-After': '20' } } });
    open();
    const reason = await screen.findByText(/^Too many requests came from your internet address\. Try again after .*\d\d:\d\d.*\.$/);
    expect(screen.getByRole('complementary')).toContainElement(reason);
    expect(screen.getByRole('link', { name: 'Projects' })).toHaveTextContent(/^Projects$/);
    expect(screen.queryByText(/Unable to load projects/)).toBeNull();
    await userEvent.setup().type(search(), 'team');
    expect(screen.queryByText('No project has that name.')).toBeNull();
    expect(requestsOf(api)).toHaveLength(1);
  });

  // The Overview and the Projects page read the list by a clock: one of those readings can fail while somebody searches.
  it('a later reading that fails takes away neither the count nor the results, and says why', async () => {
    signInHost();
    mockApi({ [LIST]: [{ body: { projects: ROWS } }, { status: 429, body: { error: 'rate_limited' }, headers: { 'Retry-After': '20' } }] });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } });
    render(<Sidebar />, { queryClient });
    await waitFor(() => expect(screen.getByRole('link', { name: 'Projects' })).toHaveTextContent('Projects3 projects'));
    await userEvent.setup().type(search(), 'lunch');
    expect(await screen.findByRole('option')).toBeVisible();
    await act(() => queryClient.refetchQueries({ queryKey: ['studio', 'projects', 'list'] }));
    expect(await screen.findByText(/^Too many requests came from your internet address/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Projects' })).toHaveTextContent('Projects3 projects');
    expect(screen.getByRole('option')).toBeVisible();
  });

  it('opened after something was sent: no figure until the list is read again, and the search does not deny what is new', async () => {
    signInHost();
    let answer = () => {};
    const later = new Promise<void>((done) => (answer = done));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } });
    mockApi({ [LIST]: { body: { projects: ROWS } } });
    const before = render(<Sidebar />, { queryClient });
    await waitFor(() => expect(screen.getByRole('link', { name: 'Projects' })).toHaveTextContent('Projects3 projects'));
    before.unmount(); // the menu is closed
    act(() => giftsChanged(queryClient));
    vi.stubGlobal('fetch', async () => {
      await later;
      return new Response(JSON.stringify({ projects: [...ROWS, row('p4', 'Gift for Ines')] }), { headers: { 'Content-Type': 'application/json' } });
    });
    render(<Sidebar />, { queryClient });
    expect(screen.getByRole('link', { name: 'Projects' })).toHaveTextContent(/^Projects$/);
    await userEvent.setup().type(search(), 'ines');
    expect(screen.getByText('Loading your projects…')).toBeVisible();
    expect(screen.getByRole('link', { name: 'Projects' })).toHaveTextContent(/^Projects$/);
    await act(async () => answer());
    await waitFor(() => expect(screen.getByRole('link', { name: 'Projects' })).toHaveTextContent('Projects4 projects'));
    expect(found()).toEqual(['Gift for Ines']);
  });

  it('open while a gift is made: the list is read at once, "Loading" stands there only while it is, and a failure gives its reason', async () => {
    signInHost();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } });
    mockApi({ [LIST]: { body: { projects: ROWS } } });
    render(<Sidebar />, { queryClient });
    const link = screen.getByRole('link', { name: 'Projects' });
    await waitFor(() => expect(link).toHaveTextContent('Projects3 projects'));
    await userEvent.setup().type(search(), 'ines');
    expect(screen.getByText('No project has that name.')).toBeVisible();
    const answers: Array<(response: Response) => void> = [];
    vi.stubGlobal('fetch', () => new Promise<Response>((answer) => answers.push(answer)));
    act(() => giftMade(queryClient)); // says that the list is old, and reads nothing
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(queryClient.isFetching()).toBe(1);
    expect(screen.getByText('Loading your projects…')).toBeVisible();
    expect(link).toHaveTextContent(/^Projects$/);
    await act(async () => answers[0](new Response('{}', { status: 404, headers: { 'Content-Type': 'application/json' } })));
    expect(await screen.findAllByText('Projects are not available right now.')).toHaveLength(2);
    expect(screen.queryByText('Loading your projects…')).toBeNull();
    expect(link, 'no figure of before the gift').toHaveTextContent(/^Projects$/);
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(answers, 'it does not ask again by itself').toHaveLength(1);
  });

  it('a reading by the clock, with nothing changed, takes no figure away', async () => {
    signInHost();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } });
    mockApi({ [LIST]: { body: { projects: ROWS } } });
    const before = render(<Sidebar />, { queryClient });
    await waitFor(() => expect(screen.getByRole('link', { name: 'Projects' })).toHaveTextContent('Projects3 projects'));
    before.unmount();
    render(<Sidebar />, { queryClient }); // opened on a list that is fresh: nothing is read for it
    const link = screen.getByRole('link', { name: 'Projects' });
    expect(link).toHaveTextContent('Projects3 projects');
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    act(() => void queryClient.refetchQueries({ queryKey: ['studio', 'projects', 'list'] }));
    await waitFor(() => expect(queryClient.isFetching()).toBe(1));
    expect(link).toHaveTextContent('Projects3 projects');
    await userEvent.setup().type(search(), 'zebra');
    expect(screen.getByText('No project has that name.')).toBeVisible();
  });

  // The clock of the Overview reads for the rail too, and with the server down it does so every half minute.
  it('while a failed list is read again by a clock, the rail and the search keep the reason', async () => {
    signInHost();
    mockApi({ [LIST]: [{ body: { projects: ROWS } }, { status: 404, body: {} }] });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } });
    render(<Sidebar />, { queryClient });
    await waitFor(() => expect(screen.getByRole('link', { name: 'Projects' })).toHaveTextContent('Projects3 projects'));
    const again = () => queryClient.refetchQueries({ queryKey: ['studio', 'projects', 'list'] });
    await act(again);
    const reason = 'Projects are not available right now.';
    await userEvent.setup().type(search(), 'zebra');
    expect(screen.getAllByText(reason)).toHaveLength(2);
    vi.stubGlobal('fetch', () => new Promise(() => {}));
    act(() => void again());
    await act(() => new Promise((done) => setTimeout(done, 20)));
    expect(queryClient.isFetching()).toBe(1);
    expect(screen.getAllByText(reason)).toHaveLength(2);
    expect(screen.queryByText('Loading your projects…')).toBeNull();
  });

  it('the rail and the drawer over it read one list', async () => {
    signInHost();
    const api = mockApi({ [LIST]: { body: { projects: ROWS } } });
    render(<><Sidebar /><Sidebar onNavigate={vi.fn()} /></>, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } }) });
    await waitFor(() => expect(screen.getAllByRole('link', { name: 'Projects' }).map((link) => link.textContent)).toEqual(['Projects3 projects', 'Projects3 projects']));
    expect(requestsOf(api)).toHaveLength(1);
  });
});
