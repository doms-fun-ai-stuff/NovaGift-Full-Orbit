// The project list for the places beside the Projects page: the same request as that page's, so it is asked once.
import { act, cleanup, render, screen, waitFor } from '@/test-utils';
import { QueryClient, useQuery } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchProjects } from '@/api/projects.api';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { useProjectList } from './useProjectList';

const row = (n: number) => ({ id: 'p' + n, name: 'Project ' + n, kind: 'STANDARD', status: 'ACTIVE', assetCode: 'XLM', budget: '9', _count: { recipients: 3 } });
const LIST = 'GET /api/qr/projects';
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } });
const reads = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter(({ key }) => key === LIST).length;

function Beside() {
  const { signedIn, projects, problem, again } = useProjectList();
  return <p data-testid="beside" data-again={again}>{signedIn ? (problem ?? (projects ? projects.map(({ name }) => name).join() : 'loading')) : 'signed out'}</p>;
}
/** What the Projects page asks (its own code is not touched here). */
function Page() {
  const { data } = useQuery({ queryKey: ['studio', 'projects', 'list', 'page'], queryFn: fetchProjects });
  return <p data-testid="page">{data?.length ?? 'loading'}</p>;
}
const beside = () => screen.getByTestId('beside');

afterEach(() => {
  cleanup();
  signOutHost();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the project list beside the Projects page', () => {
  it('signed out: nothing is asked and nothing is given', async () => {
    const api = mockApi({});
    render(<Beside />);
    expect(beside()).toHaveTextContent('signed out');
    expect(requestsOf(api)).toEqual([]);
  });

  it('is one read for the page and for everything beside it', async () => {
    signInHost();
    const api = mockApi({ [LIST]: { body: { projects: [row(1), row(2)] } } });
    render(<><Beside /><Page /></>, { queryClient: client() });
    await waitFor(() => expect(beside()).toHaveTextContent('Project 1,Project 2'));
    expect(screen.getByTestId('page')).toHaveTextContent('2');
    expect(reads(api)).toBe(1);
  });

  it('is not read again by a timer, and what it gave goes with the session', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signInHost();
    const api = mockApi({ [LIST]: { body: { projects: [row(1)] } } });
    render(<Beside />, { queryClient: client() });
    await waitFor(() => expect(beside()).toHaveTextContent('Project 1'));
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
    expect(reads(api)).toBe(1);
    act(() => signOutHost());
    expect(beside()).toHaveTextContent('signed out');
  });

  it('refused for too many reads: says so with the time, and does not ask again by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signInHost();
    const api = mockApi({ [LIST]: { status: 429, body: { error: 'rate_limited' }, headers: { 'Retry-After': '20' } } });
    render(<Beside />, { queryClient: client() });
    await waitFor(() => expect(beside()).toHaveTextContent(/^Too many requests came from your internet address\. Try again after .*\d\d:\d\d.*\.$/));
    const again = Number(beside().dataset.again);
    expect(again - Date.now()).toBeGreaterThan(15_000);
    expect(again - Date.now()).toBeLessThanOrEqual(20_000);
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(reads(api)).toBe(1);
  });

  it('refused: the drawer or a page that opens meanwhile does not ask either, and one that opens after the wait does', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signInHost();
    const api = mockApi({ [LIST]: [{ status: 429, body: { error: 'rate_limited' }, headers: { 'Retry-After': '20' } }, { body: { projects: [row(1)] } }] });
    const Opened = () => <i data-testid="opened">{useProjectList({ onOpen: true }).problem}</i>;
    const page = (open: number) => <><Beside />{open > 0 && <Opened key={open} />}</>;
    const { rerender } = render(page(0), { queryClient: client() });
    await waitFor(() => expect(beside()).toHaveTextContent('Too many requests'));
    for (const time of [1, 2, 3]) {
      rerender(page(time));
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(screen.getByTestId('opened')).toHaveTextContent('Too many requests');
    }
    expect(reads(api)).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(12_000));
    rerender(page(4));
    await waitFor(() => expect(beside()).toHaveTextContent('Project 1'));
    expect(reads(api)).toBe(2);
  });

  it('refused: a page with a clock that opens meanwhile does not ask before the wait is over, and then does by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    signInHost();
    const api = mockApi({ [LIST]: [{ status: 429, body: { error: 'rate_limited' }, headers: { 'Retry-After': '20' } }, { body: { projects: [row(1)] } }] });
    const Watched = () => <i>{useProjectList({ onOpen: true, every: 5_000 }).problem}</i>;
    const page = (open: boolean) => <><Beside />{open && <Watched />}</>;
    const { rerender } = render(page(false), { queryClient: client() });
    await waitFor(() => expect(beside()).toHaveTextContent('Too many requests'));
    rerender(page(true));
    await act(() => vi.advanceTimersByTimeAsync(18_000));
    expect(reads(api)).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(reads(api)).toBe(2);
    expect(beside()).toHaveTextContent('Project 1');
  });

  it('any other failure: a short reason a visitor can act on', async () => {
    signInHost();
    mockApi({ [LIST]: { status: 404, body: { error: 'not_found' } } });
    render(<Beside />, { queryClient: client() });
    await waitFor(() => expect(beside()).toHaveTextContent('Projects are not available right now.'));
  });
});
