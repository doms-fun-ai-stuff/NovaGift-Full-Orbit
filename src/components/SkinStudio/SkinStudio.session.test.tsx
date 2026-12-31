/**
 * The studio page when the session ends while its wallet stays connected: what that session had unlocked goes at once,
 * as the points in the header do, and is not offered again until the wallet signs in.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, makeQueryClient, render, screen, waitFor } from '@/test-utils';
import { mockApi } from '@/test/apiMocks';
import { makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import { clearSessionToken, expireSession, getSessionToken, onSessionLost } from '@/lib/session';
import { dropWalletQueries } from '@/lib/walletScopeCache';
import SkinStudioRoute from './SkinStudioRoute';

const use = () => screen.getByRole('button', { name: 'Use for this gift' });
const state = () => document.querySelector('.nv-state')?.textContent;
const locked = (id: string) => screen.getAllByTestId('skin-card').find((card) => card.getAttribute('data-skin-id') === id)?.getAttribute('data-locked');
let stop: (() => void) | undefined;

beforeEach(() => {
  localStorage.clear();
  mockApi({ 'GET /api/aura': { body: makeAura(1) } });
  signInHost();
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  return () => scroll.mockRestore();
});
afterEach(() => {
  cleanup();
  stop?.();
  stop = undefined;
  signOutHost();
  localStorage.clear();
  vi.unstubAllGlobals();
});

/** Holo Blue, unlocked, in front, with the page's notice of it. */
async function studio({ cacheDropped }: { cacheDropped: boolean }) {
  const queryClient = makeQueryClient();
  if (cacheDropped) stop = onSessionLost(() => dropWalletQueries(queryClient)); // as App.tsx does
  render(<SkinStudioRoute />, { queryClient, routerProps: { initialEntries: ['/skins?reward=holoBlue'] } });
  await waitFor(() => expect(use()).toBeEnabled());
  expect([state(), locked('holoBlue')]).toEqual(['Unlocked', 'false']);
  expect(await screen.findByTestId('skin-newly-unlocked')).toHaveTextContent('Holo Blue unlocked'); // it can come one render later
}

it.each([
  ['is removed', true, () => clearSessionToken()],
  ['is refused by the server', true, () => expireSession(getSessionToken())],
  ['is removed, and what was loaded with it is still in memory', false, () => clearSessionToken()],
])('the session %s: in that same moment Holo Blue is locked, cannot be used and is not announced', async (_what, cacheDropped, end) => {
  await studio({ cacheDropped });
  act(end);
  expect([state(), locked('holoBlue')]).toEqual(['Locked', 'true']);
  expect(use()).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Favourite skin' })).toBeDisabled();
  expect(document.querySelector('.nv-lock')).toHaveTextContent('Sign in to unlock with Aura Points');
  expect(screen.queryByTestId('skin-newly-unlocked')).toBeNull();
  expect(document.querySelector('.nv-progress')).toHaveTextContent('Sign in to see your Aura Points.');

  act(() => signInHost()); // the same wallet signs in again: its designs are back, the notice it has had is not
  // The page looks for a new session every two seconds.
  await waitFor(() => expect([state(), locked('holoBlue')]).toEqual(['Unlocked', 'false']), { timeout: 4_000 });
  expect(use()).toBeEnabled();
  expect(screen.queryByTestId('skin-newly-unlocked')).toBeNull();
}, 10_000);
