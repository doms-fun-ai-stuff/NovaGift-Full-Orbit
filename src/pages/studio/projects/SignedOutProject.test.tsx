/**
 * Signed out on a project's page. The sentence names what the project is when the page still knows it (the sign-in ended
 * while it was open), and is neutral when it cannot: opened signed out, nothing about the project was read.
 * The sentence for an event is also pinned by ProjectDetails.signInEnded.test.tsx.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, screen } from '@testing-library/react';
import { HOST, makeProjectResponse, makeStandardProjectResponse, mockApi, requestsOf } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';

const auth = vi.hoisted(() => ({ hasSession: true, listeners: new Set<() => void>() }));
vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/components/studio/ConnectWalletPanel', () => ({ ConnectWalletPanel: () => null }));
vi.mock('@/hooks/useStudioAuthBootstrap', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (notify: () => void) => {
    auth.listeners.add(notify);
    return () => auth.listeners.delete(notify);
  };
  return { useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: useSyncExternalStore(subscribe, () => auth.hasSession), authError: null, retry: vi.fn() }) };
});

import ProjectDetails from './ProjectDetails';

const signOut = () =>
  act(() => {
    auth.hasSession = false;
    auth.listeners.forEach((notify) => notify());
  });
const open = (id: string, project: unknown) => {
  const api = mockApi({
    [`GET /api/qr/projects/${id}`]: { body: project },
    [`GET /api/qr/projects/${id}/funding`]: { body: { funding: null } },
    [`GET /api/outbox/projects/${id}/payouts`]: { body: { payouts: [] } },
    [`GET /accounts/${HOST}`]: { body: {} },
  });
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: `/studio/projects/${id}` });
  return api;
};
const heading = () => screen.getByRole('heading', { name: /^Connect your wallet/ }).textContent;

beforeEach(() => {
  auth.hasSession = true;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('the sign-in ended on a gift project: it does not call it an event', async () => {
  open('proj_std', makeStandardProjectResponse());
  await screen.findByRole('heading', { level: 1, name: 'Team Thanks' });
  await signOut();
  expect(heading()).toBe('Connect your wallet to manage this gift project');
});

it('the sign-in ended on an event: the sentence is word for word what it was', async () => {
  open('proj_1', makeProjectResponse());
  await screen.findByRole('heading', { level: 1, name: 'Volunteer Night' });
  await signOut();
  expect(heading()).toBe('Connect your wallet to manage this event');
});

it('opened signed out: the page read nothing and does not guess what the project is', async () => {
  auth.hasSession = false;
  const api = open('proj_std', makeStandardProjectResponse());
  expect(heading()).toBe('Connect your wallet to manage this project');
  expect(requestsOf(api).filter((r) => r.key.includes('/projects/'))).toEqual([]);
});
