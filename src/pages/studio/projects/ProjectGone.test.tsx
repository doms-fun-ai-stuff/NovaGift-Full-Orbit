/**
 * Review 6, B2: a project page that is open while the project is removed elsewhere (Change the amount or Discard in
 * another tab). Once the server has said that the project is gone, the page may not go on offering its destination and
 * memo: a payment made after that finds no project to credit or refund it. A reading that merely failed changes nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { ToastProvider } from '@/hooks/useToast';
import { QUERY_DEFAULTS } from '@/lib/queryDefaults';
import { DISTRIBUTION, GUEST_A, makeFunding, makeProjectResponse, mockApi } from '@/test/apiMocks';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: false }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

type Answer = { status?: number; body: unknown };
const NOT_FOUND: Answer = { status: 404, body: { error: 'project_not_found', message: 'Project not found' } };
const FORBIDDEN: Answer = { status: 403, body: { error: 'forbidden', message: 'You do not have access to this project' } };
const LIST = ['studio', 'projects', 'list', 'page'];
const funding = makeFunding();
const event = makeProjectResponse({ funding });
const gifts = {
  ...event,
  project: {
    ...event.project,
    kind: 'STANDARD',
    qrEvent: null,
    recipients: [{ id: 'rec_1', name: 'Maya', wallet: GUEST_A, email: null, amount: '6', status: 'draft', gift: null }],
  },
};

/** The server with one project that is prepared and not paid; `answers` replaces what a route says from then on. */
function open(project: unknown) {
  const answers: Record<string, Answer | 'offline'> = {
    'GET /api/qr/projects/proj_1': { body: project },
    'GET /api/qr/projects/proj_1/funding': { body: { funding } },
    'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
    'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
  };
  mockApi(
    Object.fromEntries(
      Object.keys(answers).map((key) => [
        key,
        () => {
          const answer = answers[key];
          if (answer === 'offline') throw new TypeError('Failed to fetch');
          return answer;
        },
      ]),
    ),
  );
  const client = new QueryClient({ defaultOptions: { queries: { ...QUERY_DEFAULTS, retry: false } } });
  client.setQueryData(LIST, [{ id: 'proj_1' }, { id: 'proj_2' }]);
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/studio/projects/proj_1']}>
            <Routes>
              <Route path="/studio/projects/:id" element={<ProjectDetails />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  /** What the server says of a project that was deleted: the payouts route has only "forbidden" for it. */
  const removed = () => {
    for (const key of Object.keys(answers)) answers[key] = NOT_FOUND;
    answers['GET /api/outbox/projects/proj_1/payouts'] = FORBIDDEN;
  };
  return { client, answers, removed };
}

const offered = () => [DISTRIBUTION, funding.deposit!.memo].filter((text) => document.body.textContent!.includes(text));
const held = (client: QueryClient) =>
  ['project', 'funding', 'payouts', 'saved-spots'].filter((part) => client.getQueryData([part, 'proj_1']) !== undefined);
const paymentShown = async () => {
  await screen.findByTestId('funding-status');
  await waitFor(() => expect(offered()).toHaveLength(2));
};
const refresh = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: /Refresh/ }));

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the project was removed elsewhere while its page is open', () => {
  const waysToLearn: Array<[string, (client: QueryClient) => Promise<unknown>]> = [
    ['Refresh', refresh],
    ["the page's own reading (its tab has the focus again)", (client) => act(() => client.refetchQueries({ queryKey: ['project', 'proj_1'] }))],
    ['the next reading of the money', () => act(() => vi.advanceTimersByTimeAsync(31_000))],
  ];
  it.each([
    ...waysToLearn.map(([how, learn]) => ['gifts', how, gifts, learn] as const),
    ...waysToLearn.map(([how, learn]) => ['an event', how, event, learn] as const),
  ])('%s, learned by %s: it says so and shows no way to pay, and nothing of it is kept', async (_kind, _how, project, learn) => {
    const { client, removed } = open(project);
    await paymentShown();
    removed();
    await learn(client);
    expect(await screen.findByTestId('project-not-found')).toHaveTextContent('Project not found');
    expect(offered()).toEqual([]);
    expect(screen.queryByTestId('funding-status')).toBeNull();
    await waitFor(() => expect(held(client)).toEqual([]));
    expect(client.getQueryData(LIST)).toEqual([{ id: 'proj_2' }]);
    await act(() => vi.advanceTimersByTimeAsync(65_000));
    expect(screen.getByTestId('project-not-found'), 'and it stays so').toBeVisible();
    expect(held(client)).toEqual([]);
  });

  it('the project is another wallet\'s: the same, with the words for that', async () => {
    const { client, answers } = open(gifts);
    await paymentShown();
    for (const key of Object.keys(answers)) answers[key] = FORBIDDEN;
    await refresh();
    expect(await screen.findByTestId('project-forbidden')).toBeVisible();
    expect(offered()).toEqual([]);
    await waitFor(() => expect(held(client)).toEqual([]));
  });
});

describe('a reading that failed is no answer about the project: the page stays as it was', () => {
  it.each<[string, Answer | 'offline']>([
    ['no network', 'offline'],
    ['too many requests', { status: 429, body: { error: 'rate_limited', message: 'Too many requests' } }],
    ['an error of the server', { status: 500, body: { error: 'internal_error', message: 'Something went wrong' } }],
    ['a session that ended', { status: 401, body: { error: 'unauthorized', message: 'Sign in' } }],
  ])('%s', async (_what, answer) => {
    const { client, answers } = open(gifts);
    await paymentShown();
    for (const key of Object.keys(answers)) answers[key] = answer;
    void client.refetchQueries({ queryKey: ['project', 'proj_1'] }); // tries again by itself, so not waited for
    await refresh();
    await act(() => vi.advanceTimersByTimeAsync(35_000));
    expect(screen.queryByTestId('project-not-found')).toBeNull();
    expect(screen.queryByTestId('project-forbidden')).toBeNull();
    expect(offered()).toHaveLength(2);
    expect(held(client)).toEqual(expect.arrayContaining(['project', 'funding']));
    expect(client.getQueryData(LIST)).toHaveLength(2);
  });

  it('the payouts route alone refuses: the project itself still answers, so the page stays', async () => {
    const { answers } = open(gifts);
    await paymentShown();
    answers['GET /api/outbox/projects/proj_1/payouts'] = FORBIDDEN;
    await refresh();
    await act(() => vi.advanceTimersByTimeAsync(35_000));
    expect(screen.queryByTestId('project-forbidden')).toBeNull();
    expect(offered()).toHaveLength(2);
  });
});
