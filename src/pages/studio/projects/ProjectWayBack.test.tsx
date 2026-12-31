/** Review 4, N6: on a phone "Back to Projects" is the only way in the header, so it leads there, whatever page came before. */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, Route, Routes } from 'react-router-dom';
import { HOST, makeFunding, makeProjectResponse, makeStandardProjectResponse, mockApi } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each<[string, unknown]>([
  ['an event', makeProjectResponse({ status: 'ACTIVE' })],
  ['a gift project', { ...makeStandardProjectResponse(), project: { ...makeStandardProjectResponse().project, id: 'proj_1' } }],
])('"Back to Projects" leads to the projects from %s that was opened from another page', async (_what, project) => {
  mockApi({
    'GET /api/qr/projects/proj_1': { body: project },
    'GET /api/qr/projects/proj_1/funding': { body: { funding: makeFunding({ funded: 3 }) } },
    'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
    [`GET /accounts/${HOST}`]: { body: {} },
  });
  renderRoute(
    <Routes>
      <Route path="/activity" element={<Link to="/studio/projects/proj_1">The gift</Link>} />
      <Route path="/studio/projects" element={<p>All the projects</p>} />
      <Route path="/studio/projects/:id" element={<ProjectDetails />} />
    </Routes>,
    { path: '*', url: '/activity' },
  );
  await userEvent.click(screen.getByRole('link', { name: 'The gift' }));
  await userEvent.click(await screen.findByRole('button', { name: 'Back to Projects' }));
  expect(await screen.findByText('All the projects')).toBeInTheDocument();
});
