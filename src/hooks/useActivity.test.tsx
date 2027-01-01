import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render, screen } from '@/test-utils';
import { ActivityView } from '@/components/activity/ActivityView';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { mockApi } from '@/test/apiMocks';

vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ hasSession: true, bootstrapping: false, authError: null, retry: vi.fn() }),
}));

beforeEach(() => signInHost());
afterEach(() => {
  signOutHost();
  vi.unstubAllGlobals();
});

it.each([
  ['a refusal', { status: 500, body: { error: 'internal_server_error' } }],
  ['an answer that is not ok', { body: { ok: false, error: 'internal_server_error' } }],
])('says in words that the older gifts could not be read, without the code of the server: %s', async (_, reply) => {
  mockApi({ 'GET /api/activity': reply, 'GET /api/qr/projects': { body: { projects: [] } }, 'GET /api/activity/received': { body: { gifts: [] } } });
  render(<ActivityView />);
  const alert = await screen.findByRole('alert', {}, { timeout: 8_000 }); // asked three times before it gives up
  expect(alert).toHaveTextContent('Older gifts could not be read.');
  expect(alert).toHaveTextContent('Something went wrong. Please try again.');
  expect(document.body).not.toHaveTextContent('internal_server_error');
}, 15_000);
