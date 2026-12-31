/**
 * A draft the host deleted is gone from Projects and from the search at once, not after the next reading of the list.
 * The two places it can be deleted in: its own page, and Cancel in the wizard after a creation that stopped half way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Sidebar } from '@/components/layout/Sidebar';
import { ThemeProvider } from '@/contexts/ThemeContext';
import { ToastProvider } from '@/hooks/useToast';
import { QUERY_DEFAULTS } from '@/lib/queryDefaults';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { useWalletStore } from '@/stores/useWalletStore';
import { fakeSessionToken } from '@/test/auraFixture';
import { HOST, makeProjectResponse, mockApi, requestsOf } from '@/test/apiMocks';
import ProjectDetails from './ProjectDetails';
import ProjectsIndex from './ProjectsIndex';

vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const LIST = 'GET /api/qr/projects';
const DRAFT = 'Left half way';
const row = (id: string, name: string) => ({ id, name, kind: 'STANDARD', assetCode: 'XLM', budget: '6', status: 'DRAFT', createdAt: '2026-12-24T12:00:00Z', _count: { recipients: 0 } });

/** The server with one project, and the draft from `there` until it is deleted. `hold()`: the next readings of the list wait. */
function server(there: boolean) {
  let release!: () => void;
  let gate: Promise<void> | null = null;
  const unfinished = makeProjectResponse({ funding: null });
  const api = mockApi({
    [LIST]: () => ({ body: { projects: [...(there ? [row('proj_1', DRAFT)] : []), row('proj_2', 'Team thanks')] } }),
    'POST /api/qr/projects': () => {
      there = true;
      return { body: { project: { id: 'proj_1' } } };
    },
    'POST /api/qr/events': () => {
      throw new TypeError('Failed to fetch');
    },
    'GET /api/qr/projects/proj_1': { body: { ...unfinished, project: { ...unfinished.project, name: DRAFT, qrEvent: null } } },
    'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
    'DELETE /api/qr/projects/proj_1': () => {
      there = false;
      return { body: { deleted: true, projectId: 'proj_1' } };
    },
  });
  const answer = api.getMockImplementation()!;
  api.mockImplementation(async (input, init) => {
    const reply = await answer(input, init);
    if (gate && (init?.method ?? 'GET') === 'GET' && String(input).endsWith('/api/qr/projects')) await gate;
    return reply;
  });
  return {
    hold: () => void (gate = new Promise((done) => (release = done))),
    release: () => act(async () => release()),
    readings: () => requestsOf(api).filter(({ key }) => key === LIST).length,
  };
}

function openProjects() {
  const client = new QueryClient({ defaultOptions: { queries: { ...QUERY_DEFAULTS, retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <ToastProvider>
          <MemoryRouter initialEntries={['/studio/projects']}>
            <Sidebar />
            <Routes>
              <Route path="/studio/projects" element={<ProjectsIndex />} />
              <Route path="/studio/projects/:id" element={<ProjectDetails />} />
            </Routes>
          </MemoryRouter>
        </ToastProvider>
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return client;
}
const inList = (name: string) => screen.queryByRole('row', { name: `Open project ${name}` });
const found = (name: string) => screen.queryAllByRole('option', { name }).length;
async function searchFor(text: string) {
  const field = screen.getByRole('combobox', { name: 'Search projects' });
  await userEvent.clear(field);
  await userEvent.type(field, text);
}

beforeEach(() => {
  localStorage.clear();
  useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'freighter' });
  setSessionToken(fakeSessionToken(HOST));
});
afterEach(() => {
  cleanup();
  useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
  clearSessionToken();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('a deleted draft', () => {
  /** Before the server has answered a new reading of the list, and after it. */
  async function goneAtOnce(api: ReturnType<typeof server>, before: number) {
    await waitFor(() => expect(inList(DRAFT)).toBeNull());
    expect(inList('Team thanks')).toBeInTheDocument();
    await searchFor('a'); // in both names
    await waitFor(() => expect(found('Team thanks')).toBe(1));
    expect(found(DRAFT)).toBe(0);
    await waitFor(() => expect(api.readings(), 'the page and the search share one new reading of the list').toBe(before + 1));
    await api.release();
    expect(inList(DRAFT)).toBeNull();
    expect(inList('Team thanks')).toBeInTheDocument();
  }

  it('on its own page: gone from Projects and from the search, before the list is read again and after it', async () => {
    const api = server(true);
    openProjects();
    await waitFor(() => expect(inList(DRAFT)).toBeInTheDocument());
    await searchFor('a');
    await waitFor(() => expect(found(DRAFT)).toBe(1));
    await userEvent.click(inList(DRAFT)!);
    await userEvent.click(await screen.findByTestId('draft-delete'));
    const before = api.readings();
    api.hold();
    await userEvent.click(screen.getByTestId('draft-delete-confirm'));
    await waitFor(() => expect(inList('Team thanks')).toBeInTheDocument());
    await goneAtOnce(api, before);
  });

  it('by Cancel in the wizard after a creation that stopped half way: the same', async () => {
    const api = server(false);
    const client = openProjects();
    await waitFor(() => expect(inList('Team thanks')).toBeInTheDocument());
    await userEvent.click(screen.getAllByTestId('wizard-open')[0]);
    await userEvent.click(screen.getByTestId('wizard-kind-qr'));
    await userEvent.type(screen.getByTestId('wizard-name'), DRAFT);
    await userEvent.click(screen.getByTestId('wizard-next'));
    await userEvent.click(screen.getByTestId('wizard-next'));
    await userEvent.click(screen.getByTestId('wizard-submit'));
    await screen.findByTestId('wizard-draft-note');
    // The list behind the wizard was read meanwhile, as "Auto-refresh" does: the half-made project is in it.
    await act(() => client.invalidateQueries({ queryKey: ['studio', 'projects'] }));
    await waitFor(() => expect(document.body).toHaveTextContent(DRAFT + 'Standard'));
    const before = api.readings();
    api.hold();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await goneAtOnce(api, before);
  });
});
