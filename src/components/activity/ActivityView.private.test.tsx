import { afterEach, expect, it, vi } from 'vitest';
import { render, screen } from '@/test-utils';
import { HOST } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { ActivityView } from './ActivityView';

const inbox = 'maya+9ce4268fe1@inbox.test';
const sent = (id: string, name: string) => ({
  id, ownerWallet: HOST, name, status: 'ACTIVE', recipientsCount: 1, budget: '3', assetCode: 'XLM',
  stats: { opened: 1, pending: 0, expired: 0 }, schedule: { startsAt: '2026-12-24T12:00:00.000Z' },
});

vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));
vi.mock('@/hooks/useActivity', () => ({
  useActivity: () => ({ isLoading: false, isError: false, data: { items: [] }, refetch: vi.fn() }),
  useReceivedGifts: () => ({ data: [], error: null, isFetching: false, refetch: vi.fn() }),
}));
vi.mock('@/hooks/useProjectList', () => ({
  useProjectList: () => ({
    projects: [sent('p1', 'Gift for ' + inbox), sent('p2', 'Lunch (ask ' + inbox + ') on Friday'), sent('p3', 'Volunteer night')],
    problem: null, refetch: vi.fn(),
  }),
}));

afterEach(signOutHost);

// The list is what somebody beside her sees too. The address is on the gift's own page, one press away.
it("names no recipient's email address, in the words or for a screen reader (1.5)", () => {
  signInHost();
  const { container } = render(<ActivityView />);
  expect(container.innerHTML).not.toContain(inbox);
  expect(screen.getByRole('link', { name: 'Open Gift for an email address' })).toHaveAttribute('href', '/studio/projects/p1');
  expect(screen.getByText('Lunch (ask an email address) on Friday')).toBeVisible();
  expect(screen.getByText('Volunteer night')).toBeVisible();
});
