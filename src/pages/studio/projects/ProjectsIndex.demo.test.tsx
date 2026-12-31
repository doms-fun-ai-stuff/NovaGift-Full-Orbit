import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '@/hooks/useToast';
import ProjectsIndex from './ProjectsIndex';

vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));
vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: (select: (s: { connected: boolean }) => unknown) => select({ connected: true }),
}));
vi.mock('@/api/projects.api', () => ({ fetchProjects: vi.fn().mockResolvedValue([]) }));
vi.mock('@/lib/eventTime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/eventTime')>()),
  deviceTimeZone: () => 'America/Toronto',
}));

function renderAt(url: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-19T15:05:30Z')); // 10:05 in Toronto
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ToastProvider>
        <MemoryRouter initialEntries={[url]}>
          <ProjectsIndex />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const summary = () => screen.getByText('Summary').parentElement!;

describe('Volunteer Night demo shortcut', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('is never shown without VITE_DEMO_SHORTCUT, and the demo URL does nothing', async () => {
    vi.stubEnv('VITE_DEMO_SHORTCUT', '');
    renderAt('/studio/projects?demo=volunteer-night');
    expect(await screen.findByTestId('projects-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('demo-shortcut')).not.toBeInTheDocument();
    expect(screen.queryByTestId('new-project-modal')).not.toBeInTheDocument();
  });

  it('opens the wizard on the review step, prefilled, so the host only clicks Create', async () => {
    vi.stubEnv('VITE_DEMO_SHORTCUT', 'true');
    renderAt('/studio/projects');
    await userEvent.click(await screen.findByTestId('demo-shortcut'));

    expect(summary()).toHaveTextContent('Event: Volunteer Night');
    expect(summary()).toHaveTextContent('Budget: 6 XLM');
    expect(summary()).toHaveTextContent('When: 2026-12-19 10:05 to 2026-12-19 10:10 (America/Toronto)');
    expect(summary()).toHaveTextContent('Pool Size: 2 claims');
    expect(summary()).toHaveTextContent('Per Claim: 3 XLM');
    expect(summary()).toHaveTextContent('Codes to Generate: 2');
    expect(summary()).toHaveTextContent('Grace Period: 0 minutes');
    expect(screen.getByTestId('wizard-submit')).toBeEnabled();
  });

  it('opens the same prefill from the URL, keeping the length between 2 and 120 minutes', async () => {
    vi.stubEnv('VITE_DEMO_SHORTCUT', 'true');
    renderAt('/studio/projects?demo=volunteer-night&minutes=1');
    expect(await screen.findByTestId('new-project-modal')).toBeInTheDocument();
    expect(summary()).toHaveTextContent('When: 2026-12-19 10:05 to 2026-12-19 10:07 (America/Toronto)');
  });

  it('honours a longer URL length', async () => {
    vi.stubEnv('VITE_DEMO_SHORTCUT', 'true');
    renderAt('/studio/projects?demo=volunteer-night&minutes=30');
    expect(await screen.findByTestId('new-project-modal')).toBeInTheDocument();
    expect(summary()).toHaveTextContent('to 2026-12-19 10:35');
  });
});
