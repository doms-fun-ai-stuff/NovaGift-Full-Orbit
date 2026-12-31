import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@/test-utils';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import ProjectsIndex from './ProjectsIndex';
import { ApiError } from '@/lib/api/errors';
import { rememberUnfinishedDraft } from '@/lib/projectDraft';

// ---------- mocks ----------

const mockRetryAuth = vi.fn();
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: vi.fn(() => ({
    bootstrapping: false,
    hasSession: true,
    authError: null,
    retry: mockRetryAuth,
  })),
}));

import { useStudioAuthBootstrap } from '@/hooks/useStudioAuthBootstrap';
const mockUseStudioAuthBootstrap = vi.mocked(useStudioAuthBootstrap);

// Mock wallet store — controls `connected` state for banner gating
const mockWalletConnected = { value: false };
vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign(
    vi.fn((selector: (s: { connected: boolean }) => boolean) => selector({ connected: mockWalletConnected.value })),
    { getState: () => ({}), subscribe: () => () => {} }, // the sign-in panel listens for wallet changes
  ),
}));

vi.mock('@/api/projects.api', () => ({
  fetchProjects: vi.fn(),
}));
import { fetchProjects } from '@/api/projects.api';
import { withStop } from '@/lib/formatTime';
const mockFetchProjects = vi.mocked(fetchProjects);

// Mock recharts to avoid canvas issues in jsdom
vi.mock('recharts', () => ({
  PieChart: ({ children }: { children: React.ReactNode }) => <div data-testid="pie-chart">{children}</div>,
  Pie: () => null,
  Cell: () => null,
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

// Mock PageHeader to keep tests focused
vi.mock('@/components/PageHeader', () => ({
  PageHeader: ({ title, children }: { title: string; children?: React.ReactNode }) => (
    <div data-testid="page-header">
      <h1>{title}</h1>
      {children}
    </div>
  ),
}));

// ---------- helpers ----------

function makeQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, retryDelay: 0 } },
  });
}

function renderPage() {
  const qc = makeQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ProjectsIndex />
      </MemoryRouter>
    </QueryClientProvider>,
    { withRouter: false },
  );
}

// ---------- tests ----------

describe('ProjectsIndex', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockWalletConnected.value = true; // Default: wallet connected
    // Default: authenticated, session ready
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: false,
      hasSession: true,
      authError: null,
      retry: mockRetryAuth,
    });
  });

  // ===== Bootstrap race-condition tests =====

  it('does NOT call fetchProjects while bootstrap is in progress', () => {
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: true,
      hasSession: false,
      authError: null,
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    // Query is disabled (enabled: hasSession && !bootstrapping) — fetchProjects must not fire
    expect(mockFetchProjects).not.toHaveBeenCalled();
    expect(screen.getByTestId('auth-bootstrapping')).toBeInTheDocument();
  });

  it('starts query only after bootstrap succeeds (hasSession becomes true)', async () => {
    // Start: bootstrapping
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: true,
      hasSession: false,
      authError: null,
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    const { rerender } = render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter>
          <ProjectsIndex />
        </MemoryRouter>
      </QueryClientProvider>,
      { withRouter: false },
    );

    expect(mockFetchProjects).not.toHaveBeenCalled();

    // Simulate bootstrap completing successfully
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: false,
      hasSession: true,
      authError: null,
      retry: mockRetryAuth,
    });

    rerender(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter>
          <ProjectsIndex />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(mockFetchProjects).toHaveBeenCalled();
    });
  });

  it('shows auth-error state (not empty-state) when bootstrap fails', () => {
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: false,
      hasSession: false,
      authError: { message: 'Wallet rejected the request' },
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    expect(screen.getByTestId('auth-error')).toBeInTheDocument();
    expect(screen.getByText('Wallet authorization failed')).toBeInTheDocument();
    expect(screen.getByText('Wallet rejected the request')).toBeInTheDocument();
    // Must NOT show empty state
    expect(screen.queryByTestId('projects-empty')).not.toBeInTheDocument();
    expect(screen.queryByText('No projects yet')).not.toBeInTheDocument();
  });

  it('auth-error retry button calls retryAuth', () => {
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: false,
      hasSession: false,
      authError: { message: 'Connection timeout' },
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    fireEvent.click(screen.getByText('Retry'));
    expect(mockRetryAuth).toHaveBeenCalledOnce();
  });

  // ===== Auth-required state (no session, no error) =====

  it('shows auth-required UI when no session and not bootstrapping', () => {
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: false,
      hasSession: false,
      authError: null,
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    expect(screen.getByTestId('auth-required')).toBeInTheDocument();
    expect(screen.getByText('Wallet authentication required')).toBeInTheDocument();
    // Must NOT show empty state or loading
    expect(screen.queryByTestId('projects-empty')).not.toBeInTheDocument();
    expect(screen.queryByText('Loading projects...')).not.toBeInTheDocument();
  });

  // ===== Bootstrapping UI =====

  it('shows bootstrapping message when auth is in progress', () => {
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: true,
      hasSession: false,
      authError: null,
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    renderPage();
    expect(screen.getByTestId('auth-bootstrapping')).toBeInTheDocument();
    expect(screen.getByText('Authorizing wallet...')).toBeInTheDocument();
  });

  // ===== Loading =====

  it('shows loading state when query is pending', () => {
    mockFetchProjects.mockReturnValue(new Promise(() => {})); // never resolves
    renderPage();
    expect(screen.getByText('Loading projects...')).toBeInTheDocument();
  });

  // ===== Fetch error =====

  it('shows friendly error card on fetch failure (generic error)', async () => {
    mockFetchProjects.mockRejectedValue(new Error('Network error'));

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('projects-error')).toBeInTheDocument();
    });
    // Generic Error (not ApiError) shows the temporary-issue message
    expect(screen.getByText("Couldn't load projects")).toBeInTheDocument();
    expect(screen.getByText('A temporary issue occurred. Please try again shortly.')).toBeInTheDocument();
  });

  it('retry button on error card triggers refetch', async () => {
    // Use a non-retryable error so auto-retry does not inflate the call count
    mockFetchProjects.mockRejectedValueOnce(
      new ApiError({ message: 'Not Found', status: 404 }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('projects-error')).toBeInTheDocument();
    });

    mockFetchProjects.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByTestId('projects-retry-btn'));

    await waitFor(() => {
      expect(mockFetchProjects).toHaveBeenCalledTimes(2);
    });
  });

  // ===== Empty success =====

  it('renders empty state with CTA button', async () => {
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('projects-empty')).toHaveTextContent('A project sends gifts to several people, or gives them out at an event. For one gift to one person, use Create.');
    });
    expect(screen.getByText('No projects yet')).toBeInTheDocument();
    expect(screen.getByText('Create your first project')).toBeInTheDocument();
  });

  it('clicking CTA in empty state opens the modal dialog', async () => {
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Create your first project')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByText('Create your first project'));

    await waitFor(() => {
      const modal = screen.getByTestId('new-project-modal');
      expect(modal).toBeInTheDocument();
      expect(modal).toHaveAttribute('role', 'dialog');
    });
  });

  // ===== Success with data =====

  it('renders project rows when data is present', async () => {
    mockFetchProjects.mockResolvedValue([
      {
        id: '1',
        name: 'Test Project',
        kind: 'STANDARD' as const,
        recipientsCount: 5,
        assetCode: 'XLM',
        budget: 100,
        schedule: { issueAt: '2025-01-01' },
        status: 'ACTIVE' as const,
        stats: { opened: 2, pending: 3, expired: 0 },
      },
    ]);

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Test Project')).toBeInTheDocument();
    });
    expect(screen.getByText('5 recipients')).toBeInTheDocument();
    // The overview shows real counts with their share (it printed the counts as percentages: "2%").
    expect(screen.getByTestId('overview-opened')).toHaveTextContent('Opened40% (2)');
    expect(screen.getByTestId('overview-pending')).toHaveTextContent('Pending60% (3)');
    expect(screen.getByTestId('overview-expired')).toHaveTextContent('Expired0% (0)');
  });

  it('says "1 recipient" for one recipient, not "1 recipients"', async () => {
    mockFetchProjects.mockResolvedValue([
      {
        id: '1', name: 'Solo gift', kind: 'STANDARD' as const, recipientsCount: 1, assetCode: 'XLM', budget: 3,
        schedule: { issueAt: '2025-01-01' }, status: 'ACTIVE' as const, stats: { opened: 0, pending: 1, expired: 0 },
      },
    ]);
    renderPage();
    expect(await screen.findByText('1 recipient')).toBeInTheDocument();
    expect(screen.queryByText('1 recipients')).not.toBeInTheDocument();
  });

  it('labels a draft whose event setup did not finish, and only that one', async () => {
    const row = (id: string, name: string) => ({
      id,
      name,
      kind: 'STANDARD' as const,
      recipientsCount: 0,
      assetCode: 'XLM',
      budget: 6,
      schedule: { issueAt: '2026-12-19' },
      status: 'DRAFT' as const,
      stats: { opened: 0, pending: 0, expired: 0 },
    });
    rememberUnfinishedDraft({ id: 'p_draft', name: 'Volunteer Night', budget: '6' });
    mockFetchProjects.mockResolvedValue([row('p_draft', 'Volunteer Night'), row('p_other', 'Team Thanks')]);
    renderPage();
    await waitFor(() => expect(screen.getByText('Team Thanks')).toBeInTheDocument());
    expect(screen.getAllByTestId('project-unfinished')).toHaveLength(1);
    expect(screen.getByText('Volunteer Night').closest('td')).toHaveTextContent('Setup not finished');
    localStorage.clear();
  });

  it.each([
    ['America/Toronto', '2026-12-28T00:30:00.000Z', '2026-12-27'],
    ['Asia/Tokyo', '2026-12-27T20:00:00.000Z', '2026-12-28'],
  ])('gives the date of a project in the time zone of the host (%s)', async (zone, startsAt, date) => {
    vi.stubEnv('TZ', zone);
    try {
      const row = { kind: 'QR_EVENT' as const, recipientsCount: 2, assetCode: 'XLM', budget: 6, status: 'ACTIVE' as const, stats: { opened: 0, pending: 2, expired: 0 } };
      mockFetchProjects.mockResolvedValue([
        { ...row, id: 'p1', name: 'Volunteer Night', schedule: { issueAt: startsAt.slice(0, 10), startsAt } },
        { ...row, id: 'p2', name: 'Team Thanks', schedule: { issueAt: 'Not scheduled' } },
      ]);
      renderPage();
      const cell = (name: string) => screen.getByText(name).closest('tr')!.querySelector('[data-label="Schedule"]');
      await screen.findByText('Volunteer Night');
      expect(cell('Volunteer Night')).toHaveTextContent(date);
      expect(cell('Team Thanks')).toHaveTextContent('Not scheduled');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('says on a gift project that all its gifts are collected, and counts and finds it by the word it shows', async () => {
    const row = (id: string, name: string, allCollected: boolean) => ({
      id, name, kind: 'STANDARD' as const, recipientsCount: 1, assetCode: 'XLM', budget: 3,
      schedule: { issueAt: '2026-12-23' }, status: 'ACTIVE' as const, stats: { opened: allCollected ? 1 : 0, pending: allCollected ? 0 : 1, expired: 0 }, allCollected,
      shown: allCollected ? ('ENDED' as const) : ('ACTIVE' as const),
    });
    mockFetchProjects.mockResolvedValue([row('p1', 'For Maya', true), row('p2', 'For Ari', false)]);
    renderPage();
    const maya = (await screen.findByText('For Maya')).closest('tr')!;
    expect(screen.getAllByTestId('project-all-collected')).toHaveLength(1);
    expect(maya).toHaveTextContent('All gifts collected');
    expect(maya).toHaveTextContent('Ended');
    expect(screen.getByText('1 active')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filter projects by status'), { target: { value: 'ACTIVE' } });
    expect(screen.queryByText('For Maya')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Filter projects by status'), { target: { value: 'ENDED' } });
    expect(screen.getByText('For Maya')).toBeInTheDocument();
  });

  it('an event past its end that the host has not ended reads Closed and is found by that word', async () => {
    const row = {
      id: 'e1', name: 'Last week', kind: 'QR_EVENT' as const, recipientsCount: 2, assetCode: 'XLM', budget: 6,
      schedule: { issueAt: '2026-12-16' }, status: 'ACTIVE' as const, stats: { opened: 1, pending: 0, expired: 1 },
    };
    mockFetchProjects.mockResolvedValue([{ ...row, shown: 'CLOSED' as const }, { ...row, id: 'e2', name: 'Tonight' }]);
    renderPage();
    expect((await screen.findByText('Last week')).closest('tr')).toHaveTextContent('Closed');
    fireEvent.change(screen.getByLabelText('Filter projects by status'), { target: { value: 'CLOSED' } });
    expect(screen.queryByText('Tonight')).not.toBeInTheDocument();
    expect(screen.getByText('Last week')).toBeInTheDocument();
  });

  // ===== Keyboard (E12): a row was opened by a click only =====

  it('a project row is reached with Tab and opened with Enter, like a link, and says what it opens', async () => {
    mockFetchProjects.mockResolvedValue([
      {
        id: 'p1', name: 'Gift for maya@example.test', kind: 'STANDARD' as const, recipientsCount: 1, assetCode: 'XLM', budget: 3,
        schedule: { issueAt: '2026-12-23' }, status: 'ACTIVE' as const, stats: { opened: 1, pending: 0, expired: 0 },
      },
    ]);
    const Where = () => <output data-testid="where">{useLocation().pathname}</output>;
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter initialEntries={['/studio/projects']}>
          <ProjectsIndex />
          <Where />
        </MemoryRouter>
      </QueryClientProvider>,
      { withRouter: false },
    );
    const row = (await screen.findByText('Gift for maya@example.test')).closest('tr')!;
    for (let i = 0; i < 10 && document.activeElement !== row; i += 1) await user.tab();
    expect(row, 'Tab reaches the row').toHaveFocus();
    // Still a row of the table (its cells keep their columns), now with a name that says what Enter does.
    expect(screen.getByRole('row', { name: 'Open project Gift for maya@example.test' })).toBe(row);
    // It goes to another page, so it answers the keys a link answers: Space is left to scroll the page.
    await user.keyboard(' ');
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/studio\/projects$/);
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/studio\/projects\/p1$/);
  });

  it('a project row still opens with a click', async () => {
    mockFetchProjects.mockResolvedValue([
      {
        id: 'p1', name: 'Team Thanks', kind: 'STANDARD' as const, recipientsCount: 3, assetCode: 'XLM', budget: 9,
        schedule: { issueAt: '2026-12-23' }, status: 'DRAFT' as const, stats: { opened: 0, pending: 3, expired: 0 },
      },
    ]);
    const Where = () => <output data-testid="where">{useLocation().pathname}</output>;
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <MemoryRouter initialEntries={['/studio/projects']}>
          <ProjectsIndex />
          <Where />
        </MemoryRouter>
      </QueryClientProvider>,
      { withRouter: false },
    );
    fireEvent.click(await screen.findByText('Team Thanks'));
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/studio\/projects\/p1$/);
  });

  // ===== Backend-unreachable banner =====

  it('shows backend-unreachable banner with connected wallet + BACKEND_UNREACHABLE code', () => {
    mockWalletConnected.value = true;
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: false,
      hasSession: false,
      authError: { message: 'Studio API is not reachable', code: 'BACKEND_UNREACHABLE' },
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    expect(screen.getByTestId('backend-unreachable')).toBeInTheDocument();
    // For a visitor: what is wrong and what to do. No command, and no server to start.
    expect(screen.getByTestId('backend-unreachable')).toHaveTextContent(/^Studio cannot reach its server right nowYour wallet is connected\. Try again in a moment\.\s*Retry$/);
    expect(screen.queryByTestId('auth-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('auth-required')).not.toBeInTheDocument();
  });

  it('does NOT show backend-unreachable banner when wallet is disconnected', () => {
    mockWalletConnected.value = false;
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: false,
      hasSession: false,
      authError: { message: 'Studio API is not reachable', code: 'BACKEND_UNREACHABLE' },
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    // Should fall through to generic auth-error, not backend-unreachable
    expect(screen.queryByTestId('backend-unreachable')).not.toBeInTheDocument();
    expect(screen.getByTestId('auth-error')).toBeInTheDocument();
  });

  it('does NOT show backend-unreachable banner for generic auth failure', () => {
    mockWalletConnected.value = true;
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: false,
      hasSession: false,
      authError: { message: 'Wallet rejected the request', code: 'WALLET_DISCONNECTED' },
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    expect(screen.queryByTestId('backend-unreachable')).not.toBeInTheDocument();
    expect(screen.getByTestId('auth-error')).toBeInTheDocument();
  });

  it('retry button on backend-unreachable banner triggers retryAuth', () => {
    mockWalletConnected.value = true;
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: false,
      hasSession: false,
      authError: { message: 'Studio API is not reachable', code: 'BACKEND_UNREACHABLE' },
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    fireEvent.click(screen.getByTestId('retry-auth'));
    expect(mockRetryAuth).toHaveBeenCalledOnce();
  });

  // ===== Re-authorize UI state =====

  it('shows re-authorize card for AUTH_REQUIRED auth error', () => {
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: false,
      hasSession: false,
      authError: { message: 'Session expired', code: 'AUTH_REQUIRED' },
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    expect(screen.getByTestId('auth-reauthorize')).toBeInTheDocument();
    expect(screen.getByText('Session expired')).toBeInTheDocument();
    expect(screen.getByText('Re-authorize')).toBeInTheDocument();
    expect(screen.queryByTestId('auth-error')).not.toBeInTheDocument();
  });

  it('shows stale-session card for WALLET_SESSION_STALE auth error', () => {
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: false,
      hasSession: false,
      authError: { message: 'Wallet session expired', code: 'WALLET_SESSION_STALE' },
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    expect(screen.getByTestId('auth-reauthorize')).toBeInTheDocument();
    expect(screen.getByText('Wallet session expired')).toBeInTheDocument();
    expect(screen.getByText(/reconnect your wallet/i)).toBeInTheDocument();
    expect(screen.getByText('Re-authorize')).toBeInTheDocument();
  });

  it('shows re-authorize card for VERIFY_FAILED auth error', () => {
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: false,
      hasSession: false,
      authError: { message: 'Verify failed', code: 'VERIFY_FAILED' },
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    expect(screen.getByTestId('auth-reauthorize')).toBeInTheDocument();
    expect(screen.getByText('Re-authorize')).toBeInTheDocument();
  });

  it('re-authorize button calls retryAuth', () => {
    mockUseStudioAuthBootstrap.mockReturnValue({
      bootstrapping: false,
      hasSession: false,
      authError: { message: 'Session expired', code: 'AUTH_REQUIRED' },
      retry: mockRetryAuth,
    });
    mockFetchProjects.mockResolvedValue([]);

    renderPage();

    fireEvent.click(screen.getByTestId('reauthorize-btn'));
    expect(mockRetryAuth).toHaveBeenCalledOnce();
  });

  // ===== Friendly error copy by status =====

  it('shows session-expired message for 401 ApiError', async () => {
    mockFetchProjects.mockRejectedValue(
      new ApiError({ message: 'Unauthorized', status: 401, code: 'AUTH_REQUIRED' }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('projects-error')).toBeInTheDocument();
    });
    expect(screen.getByText('Session expired')).toBeInTheDocument();
    expect(screen.getByText('Please reconnect your wallet to continue.')).toBeInTheDocument();
  });

  it('shows session-expired message for 403 ApiError', async () => {
    mockFetchProjects.mockRejectedValue(
      new ApiError({ message: 'Forbidden', status: 403 }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('projects-error')).toBeInTheDocument();
    });
    expect(screen.getByText('Session expired')).toBeInTheDocument();
  });

  it('shows not-available message for 404 ApiError', async () => {
    mockFetchProjects.mockRejectedValue(
      new ApiError({ message: 'Not Found', status: 404 }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('projects-error')).toBeInTheDocument();
    });
    expect(screen.getByText('Projects not available')).toBeInTheDocument();
    expect(
      screen.getByText('The projects endpoint could not be found. Please try again later.'),
    ).toBeInTheDocument();
  });

  it('shows network-error message for ApiError with isNetworkError', async () => {
    mockFetchProjects.mockRejectedValue(
      new ApiError({ message: 'Failed to fetch', isNetworkError: true }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('projects-error')).toBeInTheDocument();
    });
    expect(screen.getByText("Couldn't load projects")).toBeInTheDocument();
    expect(
      screen.getByText('Unable to reach the server. Check your connection and try again.'),
    ).toBeInTheDocument();
  });

  it('a list refused for too many reads says so and when it loads again, asks nothing before that, and then loads', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mockFetchProjects.mockClear();
      const again = Date.now() + 20_000;
      mockFetchProjects
        .mockRejectedValueOnce(new ApiError({ message: 'Too many requests', status: 429, code: 'rate_limited', retryAt: again }))
        .mockResolvedValue([]);

      renderPage();

      expect(await screen.findByTestId('projects-error-detail')).toHaveTextContent(
        'Too many requests came from your internet address in a short time. The list loads again by itself at ' + withStop(new Date(again).toLocaleTimeString())
      );
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(mockFetchProjects).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(6_000));
      expect(mockFetchProjects).toHaveBeenCalledTimes(2);
      expect(await screen.findByTestId('projects-empty')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a list refused again after it loaded by itself waits for a press, however long the page stays open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mockFetchProjects.mockClear();
      const refusal = (seconds: number) =>
        new ApiError({ message: 'Too many requests', status: 429, code: 'rate_limited', retryAt: Date.now() + seconds * 1000 });
      mockFetchProjects.mockRejectedValueOnce(refusal(20)).mockImplementationOnce(() => Promise.reject(refusal(30))).mockResolvedValue([]);

      renderPage();
      await screen.findByTestId('projects-error-detail');
      await act(() => vi.advanceTimersByTimeAsync(21_000));
      expect(mockFetchProjects).toHaveBeenCalledTimes(2);

      expect(await screen.findByTestId('projects-error-detail')).toHaveTextContent(
        /^Too many requests came from your internet address in a short time\. Press Retry at .+ or later\.$/
      );
      await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
      expect(mockFetchProjects, 'no third read without a press').toHaveBeenCalledTimes(2);

      fireEvent.click(screen.getByTestId('projects-retry-btn'));
      expect(await screen.findByTestId('projects-empty')).toBeInTheDocument();
      expect(mockFetchProjects).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  // Review 4, N5: with rows on the page a refusal stays beside them, and the clock is still running.
  const twoRows = [
    { id: 'p1', name: 'Volunteer Night', kind: 'QR_EVENT' as const, recipientsCount: 2, assetCode: 'XLM', budget: 6, schedule: { issueAt: '2026-12-23' }, status: 'ACTIVE' as const, stats: { opened: 0, pending: 2, expired: 0 } },
  ];
  const refusedFor = (seconds: number) => () =>
    Promise.reject(new ApiError({ message: 'Too many requests', status: 429, code: 'rate_limited', retryAt: Date.now() + seconds * 1000 }));
  const wait = (seconds: number) => act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

  it('with Auto-refresh on, a list refused twice is not read by the clock again, and is after it loaded', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mockFetchProjects.mockReset();
      mockFetchProjects.mockResolvedValueOnce(twoRows).mockImplementationOnce(refusedFor(20)).mockImplementationOnce(refusedFor(30)).mockResolvedValue(twoRows);
      renderPage();
      await screen.findByText('Volunteer Night');
      expect(screen.getByRole('checkbox', { name: /Auto-refresh/ })).toBeChecked();
      await wait(61);
      expect(mockFetchProjects, 'the tick of a minute').toHaveBeenCalledTimes(2);
      await wait(21);
      expect(mockFetchProjects, 'the one reading by itself').toHaveBeenCalledTimes(3);
      await wait(10 * 60);
      expect(mockFetchProjects, 'ten more ticks').toHaveBeenCalledTimes(3);

      fireEvent.click(screen.getByTestId('projects-retry-btn'));
      expect(await screen.findByText('Volunteer Night')).toBeInTheDocument();
      expect(mockFetchProjects).toHaveBeenCalledTimes(4);
      await wait(61);
      expect(mockFetchProjects, 'the clock goes on').toHaveBeenCalledTimes(5);
    } finally {
      vi.useRealTimers();
    }
  });

  // The organizer keeps this page open while guests collect.
  describe('the list keeps itself up to date', () => {
    const collected = [{ ...twoRows[0], stats: { opened: 2, pending: 0, expired: 0 } }];
    const offline = () => Promise.reject(new ApiError({ message: 'Failed to fetch', isNetworkError: true }));
    const auto = () => screen.getByRole('checkbox', { name: 'Auto-refresh (60s)' });
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      mockFetchProjects.mockReset();
    });
    afterEach(() => {
      cleanup(); // unmount first, so restoring focus cannot start a reading
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    });

    it('is read again once a minute without a press, until the person unticks the box', async () => {
      mockFetchProjects.mockResolvedValueOnce(twoRows).mockResolvedValue(collected);
      renderPage();
      await screen.findByText('Volunteer Night');
      expect(auto()).toBeChecked();
      expect(screen.getByTestId('overview-opened')).toHaveTextContent('Opened0% (0)');
      await wait(61);
      expect(screen.getByTestId('overview-opened')).toHaveTextContent('Opened100% (2)');
      expect(mockFetchProjects).toHaveBeenCalledTimes(2);

      fireEvent.click(auto());
      await wait(10 * 60);
      expect(mockFetchProjects, 'turned off').toHaveBeenCalledTimes(2);
    });

    it('says how old it is, second by second', async () => {
      mockFetchProjects.mockResolvedValue(twoRows);
      renderPage();
      await screen.findByText('Volunteer Night');
      await wait(30);
      expect(screen.getByText(/^Updated (29|30|31)s ago$/)).toBeVisible();
      expect(mockFetchProjects).toHaveBeenCalledTimes(1);
      await wait(31);
      expect(screen.getByText(/^Updated [01]s ago$/), 'read again').toBeVisible();
      fireEvent.click(auto());
      await wait(5 * 60);
      expect(screen.getByText('Updated 5m ago'), 'turned off').toBeVisible();
    });

    it('is not read in a hidden tab, and is when the person comes back to it, unless that is turned off', async () => {
      mockFetchProjects.mockResolvedValueOnce(twoRows).mockResolvedValue(collected);
      renderPage();
      await screen.findByText('Volunteer Night');
      act(() => focusManager.setFocused(false));
      await wait(10 * 60);
      expect(mockFetchProjects, 'hidden').toHaveBeenCalledTimes(1);
      act(() => focusManager.setFocused(true));
      await wait(1);
      expect(mockFetchProjects, 'looked at again').toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('overview-opened')).toHaveTextContent('Opened100% (2)');

      fireEvent.click(auto());
      act(() => focusManager.setFocused(false));
      await wait(60);
      act(() => focusManager.setFocused(true));
      await wait(1);
      expect(mockFetchProjects, 'turned off').toHaveBeenCalledTimes(2);
    });

    it('disturbs nothing: the filters, the row, the open wizard and the place of the cursor stay as they are', async () => {
      mockFetchProjects.mockResolvedValueOnce(twoRows).mockResolvedValue(collected);
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      renderPage();
      const row = (await screen.findByText('Volunteer Night')).closest('tr');
      await user.selectOptions(screen.getByRole('combobox', { name: 'Filter projects by status' }), 'ACTIVE');
      const search = screen.getByRole('searchbox', { name: 'Filter projects by name' });
      await user.type(search, 'volun');
      await wait(61);
      expect(screen.getByTestId('overview-opened'), 'it was read').toHaveTextContent('Opened100% (2)');
      expect(search).toHaveFocus();
      expect(search).toHaveValue('volun');
      expect(screen.getByRole('combobox', { name: 'Filter projects by status' })).toHaveValue('ACTIVE');
      expect(screen.getByText('Volunteer Night').closest('tr'), 'the same row, so the page does not jump').toBe(row);

      await user.click(screen.getByTestId('wizard-open'));
      await user.click(await screen.findByTestId('wizard-kind-standard'));
      const name = await screen.findByTestId('wizard-name');
      await user.clear(name);
      await user.type(name, 'Harvest supper');
      const read = mockFetchProjects.mock.calls.length;
      await wait(61);
      expect(mockFetchProjects.mock.calls.length).toBeGreaterThan(read);
      expect(screen.getByTestId('wizard-name')).toBe(name);
      expect(name).toHaveValue('Harvest supper');
      expect(name).toHaveFocus();
    });

    it('a reading that fails takes nothing away: the rows and the filter stay, with the reason, and the next one clears it', async () => {
      mockFetchProjects
        .mockResolvedValueOnce(twoRows)
        .mockImplementationOnce(offline).mockImplementationOnce(offline).mockImplementationOnce(offline)
        .mockResolvedValue(collected);
      renderPage();
      const row = (await screen.findByText('Volunteer Night')).closest('tr');
      const search = screen.getByRole('searchbox', { name: 'Filter projects by name' });
      fireEvent.change(search, { target: { value: 'volun' } });
      await wait(61);
      expect(await screen.findByTestId('projects-error-detail')).toHaveTextContent('Unable to reach the server. Check your connection and try again.');
      expect(screen.getByTestId('projects-error')).toHaveTextContent(/The figures and rows below are from .+\d/);
      expect(screen.getByText('Volunteer Night').closest('tr')).toBe(row);
      expect(screen.getByRole('searchbox', { name: 'Filter projects by name' })).toBe(search);
      expect(screen.getByTestId('wizard-open')).toBeInTheDocument();
      await wait(61);
      expect(screen.queryByTestId('projects-error')).toBeNull();
      expect(search).toHaveValue('volun');
      expect(screen.getByTestId('overview-opened')).toHaveTextContent('Opened100% (2)');
    });

    it('a list this wallet may not read any more does not stay on the screen', async () => {
      mockFetchProjects.mockResolvedValueOnce(twoRows).mockRejectedValue(new ApiError({ message: 'Forbidden', status: 403 }));
      renderPage();
      await screen.findByText('Volunteer Night');
      await wait(61);
      expect(await screen.findByText('Session expired')).toBeInTheDocument();
      expect(screen.queryByText('Volunteer Night')).toBeNull();
    });
  });

  it('no reading by itself starts beside one that a press started', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let answer!: (rows: typeof twoRows) => void;
      mockFetchProjects.mockReset();
      mockFetchProjects
        .mockResolvedValueOnce(twoRows)
        .mockImplementationOnce(refusedFor(20))
        .mockImplementationOnce(refusedFor(30))
        .mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }))
        .mockResolvedValue([]);
      renderPage();
      await screen.findByText('Volunteer Night');
      fireEvent.click(screen.getByRole('checkbox', { name: /Auto-refresh/ })); // the clock is off: this is about the reading after a refusal
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      await screen.findByTestId('projects-retry-btn');
      await wait(21);
      expect(mockFetchProjects).toHaveBeenCalledTimes(3);
      await wait(60); // past the time of the second refusal as well

      fireEvent.click(screen.getByTestId('projects-retry-btn'));
      expect(mockFetchProjects).toHaveBeenCalledTimes(4);
      await wait(30);
      expect(mockFetchProjects, 'while the answer is on its way').toHaveBeenCalledTimes(4);
      await act(async () => answer(twoRows));
      expect(await screen.findByText('Volunteer Night')).toBeInTheDocument();
      await wait(60);
      expect(mockFetchProjects).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a refused list is not read by itself once the sign-in has ended', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const auth = { bootstrapping: false, hasSession: true, authError: null, retry: mockRetryAuth };
    try {
      mockFetchProjects.mockReset();
      mockFetchProjects.mockResolvedValueOnce(twoRows).mockImplementationOnce(refusedFor(20)).mockResolvedValue(twoRows);
      const qc = makeQueryClient();
      const page = () => <QueryClientProvider client={qc}><MemoryRouter><ProjectsIndex /></MemoryRouter></QueryClientProvider>;
      const { rerender } = render(page(), { withRouter: false });
      await screen.findByText('Volunteer Night');
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      await screen.findByTestId('projects-retry-btn');
      expect(mockFetchProjects).toHaveBeenCalledTimes(2);

      mockUseStudioAuthBootstrap.mockReturnValue({ ...auth, hasSession: false });
      rerender(page());
      await screen.findByTestId('auth-required');
      await wait(120);
      expect(mockFetchProjects).toHaveBeenCalledTimes(2);
    } finally {
      mockUseStudioAuthBootstrap.mockReturnValue(auth);
      vi.useRealTimers();
    }
  });

  it('does not spam retries for non-retryable 401 error', async () => {
    mockFetchProjects.mockRejectedValue(
      new ApiError({ message: 'Unauthorized', status: 401, code: 'AUTH_REQUIRED' }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('projects-error')).toBeInTheDocument();
    });

    // fetchProjects should have been called exactly once (no automatic retries)
    expect(mockFetchProjects).toHaveBeenCalledTimes(1);
  });

  it('retry button still triggers refetch after non-retryable error', async () => {
    mockFetchProjects.mockRejectedValueOnce(
      new ApiError({ message: 'Unauthorized', status: 401 }),
    );

    renderPage();

    await waitFor(() => {
      expect(screen.getByTestId('projects-error')).toBeInTheDocument();
    });

    mockFetchProjects.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByTestId('projects-retry-btn'));

    await waitFor(() => {
      expect(mockFetchProjects).toHaveBeenCalledTimes(2);
    });
  });
});

// Step S14 of the new look: figures over the list and two filters, all from the rows that were loaded.
describe('ProjectsIndex in the new look (S14)', () => {
  const two = [
    {
      id: 'p1', name: 'Team Thanks', kind: 'STANDARD' as const, recipientsCount: 3, assetCode: 'XLM', budget: 9, fundedAtomic: '0',
      schedule: { issueAt: '2026-12-23' }, status: 'DRAFT' as const, stats: { opened: 0, pending: 3, expired: 0 },
    },
    {
      id: 'p2', name: 'Volunteer Night', kind: 'QR_EVENT' as const, recipientsCount: 40, assetCode: 'XLM', budget: 6.5, fundedAtomic: '65000000',
      schedule: { issueAt: '2026-12-19' }, status: 'ACTIVE' as const, stats: { opened: 12, pending: 25, expired: 3 },
    },
  ];
  beforeEach(() => {
    vi.clearAllMocks();
    mockWalletConnected.value = true;
    mockUseStudioAuthBootstrap.mockReturnValue({ bootstrapping: false, hasSession: true, authError: null, retry: mockRetryAuth });
    mockFetchProjects.mockResolvedValue(two);
  });

  it('adds the four figures up from the loaded rows', async () => {
    renderPage();
    await screen.findByText('Team Thanks');
    const figures = screen.getByRole('region', { name: 'Project overview' });
    expect(figures).toHaveTextContent('Total projects21 active');
    // Walk 1.4: what was really deposited, so an unpaid draft adds nothing.
    expect(figures).toHaveTextContent(`Total funded${(6.5).toLocaleString()} XLMDeposits, less what you asked back`);
    expect(figures).toHaveTextContent('Recipients & codes4328 pending');
    expect(figures).toHaveTextContent('Gifts opened123 expired');
    expect(screen.getByRole('progressbar', { name: 'Open rate' })).toHaveAttribute('aria-valuenow', '28');
    // The three counts the journeys read are still there, over every project.
    expect(screen.getByTestId('overview-opened')).toHaveTextContent('Opened28% (12)');
    expect(screen.getByTestId('overview-pending')).toHaveTextContent('Pending65% (28)');
    expect(screen.getByTestId('overview-expired')).toHaveTextContent('Expired7% (3)');
  });

  // The sidebar reads this same list on every page, so opening Projects nearly always finds an earlier reading.
  describe('opened with a list that something else read a moment ago', () => {
    const openWith = (qc: QueryClient) =>
      render(<QueryClientProvider client={qc}><MemoryRouter><ProjectsIndex /></MemoryRouter></QueryClientProvider>, { withRouter: false });
    const earlier = (rows: unknown[]) => {
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 10_000 } } });
      qc.setQueryData(['studio', 'projects', 'list', 'page'], rows, { updatedAt: Date.now() - 6_000 });
      return qc;
    };
    const answerLater = () => {
      let answer!: (rows: unknown[]) => void;
      mockFetchProjects.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve as typeof answer; }));
      return (rows: unknown[]) => act(async () => answer(rows));
    };

    it('reads it again, shows the rows it has meanwhile, and says that their figures are the earlier ones', async () => {
      const answer = answerLater();
      openWith(earlier([two[0]]));
      expect(screen.getByRole('row', { name: 'Open project Team Thanks' })).toBeVisible();
      expect(mockFetchProjects).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('group', { name: 'Gift Status Overview' })).toHaveTextContent(/Reading the list again\. These figures are from .+\d/);
      expect(screen.getByText(/^Updated [67]s ago$/)).toBeVisible();
      await answer(two);
      expect(await screen.findByRole('row', { name: 'Open project Volunteer Night' })).toBeVisible();
      expect(screen.queryByText(/Reading the list again/)).toBeNull();
      expect(screen.getByText(/^Updated [01]s ago$/)).toBeVisible();
      expect(mockFetchProjects).toHaveBeenCalledTimes(1);
    });

    it('does not say that there are no projects before it knows', async () => {
      const answer = answerLater();
      openWith(earlier([]));
      expect(screen.getByText('Loading projects...')).toBeVisible();
      expect(screen.queryByTestId('projects-empty')).toBeNull();
      await answer([]);
      expect(await screen.findByTestId('projects-empty')).toBeVisible();
    });

    it('refused on opening, it is read by itself once and then waits for a press, as ever', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        const refused = () => Promise.reject(new ApiError({ message: 'Too many requests', status: 429, code: 'rate_limited', retryAt: Date.now() + 20_000 }));
        mockFetchProjects.mockImplementationOnce(refused).mockImplementationOnce(refused);
        openWith(earlier(two));
        expect(await screen.findByTestId('projects-error-detail')).toHaveTextContent('The list loads again by itself at');
        await act(() => vi.advanceTimersByTimeAsync(21_000));
        expect(await screen.findByTestId('projects-error-detail')).toHaveTextContent('Press Retry at');
        await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
        expect(mockFetchProjects).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('a name or a status narrows the rows on screen, changes no figure and asks the server nothing', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Team Thanks');
    const asked = mockFetchProjects.mock.calls.length;
    const name = screen.getByRole('searchbox', { name: 'Filter projects by name' });
    const status = screen.getByRole('combobox', { name: 'Filter projects by status' });

    await user.type(name, 'VOLUN');
    expect(screen.queryByText('Team Thanks')).not.toBeInTheDocument();
    expect(screen.getByRole('row', { name: 'Open project Volunteer Night' })).toBeInTheDocument();

    await user.clear(name);
    await user.selectOptions(status, 'Draft');
    expect(screen.getByRole('row', { name: 'Open project Team Thanks' })).toBeInTheDocument();
    expect(screen.queryByText('Volunteer Night')).not.toBeInTheDocument();

    await user.type(name, 'zzz');
    expect(screen.getByText('No projects match these filters.')).toBeInTheDocument();
    expect(screen.getByTestId('overview-opened'), 'the counts are of every project, not of the rows shown').toHaveTextContent('Opened28% (12)');

    await user.clear(name);
    await user.selectOptions(status, 'All statuses');
    expect(screen.getAllByRole('row', { name: /^Open project / })).toHaveLength(2);
    expect(mockFetchProjects.mock.calls.length).toBe(asked);
  });

  // Walk 1.9
  it('a project whose money is there reads Funded and is found by that filter; one that is not active yet says so', async () => {
    const row = { kind: 'STANDARD' as const, recipientsCount: 1, assetCode: 'XLM', budget: 3, schedule: { issueAt: '2026-12-23' }, stats: { opened: 0, pending: 1, expired: 0 } };
    mockFetchProjects.mockResolvedValue([
      { ...row, id: 'a', name: 'Paid gifts', status: 'DRAFT' as const, shown: 'FUNDED' as const },
      { ...row, id: 'b', name: 'Paid event', kind: 'QR_EVENT' as const, status: 'FUNDED' as const, shown: 'FUNDED' as const },
      { ...row, id: 'c', name: 'Unpaid', status: 'DRAFT' as const, shown: 'DRAFT' as const },
      { ...row, id: 'e', name: 'Over', kind: 'QR_EVENT' as const, status: 'DRAFT' as const, shown: 'FUNDED' as const, windowState: 'redemption-only' },
      { ...row, id: 'd', name: 'Refunded', status: 'FUNDED' as const, shown: 'DRAFT' as const },
    ]);
    const user = userEvent.setup();
    renderPage();
    const paid = await screen.findByRole('row', { name: 'Open project Paid gifts' });
    expect(within(paid).getByText('Funded')).toBeInTheDocument();
    expect(within(paid).queryByTestId('project-needs-activating')).toBeNull();
    const event = screen.getByRole('row', { name: 'Open project Paid event' });
    expect(within(event).getByTestId('project-needs-activating')).toHaveTextContent('Activate it to open claims');
    // Activating opens nothing once the end time has passed.
    expect(within(screen.getByRole('row', { name: 'Open project Over' })).getByTestId('project-needs-activating')).toHaveTextContent('Never activated, and past its end time');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter projects by status' }), 'Funded');
    expect(screen.getAllByRole('row', { name: /^Open project / }).map((r) => r.getAttribute('aria-label'))).toEqual(['Open project Paid gifts', 'Open project Paid event', 'Open project Over']);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Filter projects by status' }), 'Draft');
    expect(screen.getAllByRole('row', { name: /^Open project / }).map((r) => r.getAttribute('aria-label'))).toEqual(['Open project Unpaid', 'Open project Refunded']);
  });
});
