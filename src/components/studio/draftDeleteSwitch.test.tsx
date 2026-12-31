/**
 * Deleting a draft waits for the browser to say whether a payment for it is in progress (paymentLock,
 * paymentInProgress). Another wallet can take over the tab during that wait. The delete request is then not sent:
 * it would name wallet A's project with wallet B's session (fourth review, B2, the two waits before a draft is deleted).
 *
 * The real wallet store, wallet scope and session are used; only fetch and the browser's lock query are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ToastProvider } from '@/hooks/useToast';
import { useToast } from '@/hooks/useToast.helpers';
import { unfinishedDraft } from '@/lib/projectDraft';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { watchWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { GUEST_A as OTHER, HOST, mockApi, requestsOf } from '@/test/apiMocks';
import { fakeSessionToken } from '@/test/auraFixture';
import { NewProjectModal } from '@/components/projects/NewProjectModal';
import { UnfinishedDraftPanel } from './UnfinishedDraftPanel';

vi.mock('@/lib/eventTime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/eventTime')>()),
  deviceTimeZone: () => 'America/Toronto',
}));

const DELETE = 'DELETE /api/qr/projects/proj_1';
const deleted = { body: { deleted: true, projectId: 'proj_1' } };
const keys = (api: ReturnType<typeof mockApi>) => requestsOf(api).map((r) => r.key);
const settle = (ms = 50) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const networkDown = () => {
  throw new TypeError('Failed to fetch');
};

/** The browser's answer to "which locks are held?" is on its way until `answer()`. */
function slowLockQuery() {
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  let asked = 0;
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: async (_name: string, _options: unknown, run: (lock: unknown) => Promise<unknown>) => run({}),
      query: async () => {
        asked += 1;
        await answered;
        return { held: [] };
      },
    },
  });
  return { answer, asked: () => asked };
}
/** Wallet B takes over the tab and signs in, as the pages are about to be mounted afresh for it. */
const walletBTakesOver = () =>
  act(() => {
    useWalletStore.setState({ publicKey: OTHER });
    setSessionToken(fakeSessionToken(OTHER));
  });

function Toasts() {
  const { toasts } = useToast();
  return (
    <ul data-testid="toasts">
      {toasts.map((t) => (
        <li key={t.id}>{t.message}</li>
      ))}
    </ul>
  );
}

beforeEach(() => {
  localStorage.clear();
  useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'freighter' });
  watchWalletScope();
  setSessionToken(fakeSessionToken(HOST));
});
afterEach(() => {
  cleanup();
  useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
  clearSessionToken();
  delete (navigator as { locks?: unknown }).locks;
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('Delete draft on the unfinished draft panel', () => {
  const panel = () =>
    render(
      <MemoryRouter>
        <UnfinishedDraftPanel projectId="proj_1" kind="QR_EVENT" onFinish={vi.fn()} onUseAsStandard={vi.fn()} />
      </MemoryRouter>,
    );

  it("another wallet takes over while the browser is asked about a payment in progress: no delete request is sent with that wallet's session", async () => {
    const api = mockApi({ [DELETE]: deleted });
    const locks = slowLockQuery();
    panel();
    await userEvent.click(screen.getByTestId('draft-delete'));
    await userEvent.click(screen.getByTestId('draft-delete-confirm'));
    await waitFor(() => expect(locks.asked()).toBe(1));
    walletBTakesOver();
    locks.answer();
    await settle();
    expect(keys(api)).not.toContain(DELETE);
    expect(screen.queryByRole('alert'), "nothing about A's draft is said to B").toBeNull();
  });

  // Walk 3.17: one press deleted the draft at once.
  it('asks once: nothing is deleted by the first press, and Keep it goes back to the button', async () => {
    const api = mockApi({ [DELETE]: deleted });
    panel();
    await userEvent.click(screen.getByTestId('draft-delete'));
    const question = screen.getByRole('alertdialog', { name: 'Delete this draft?' });
    expect(question).toHaveTextContent('Delete this draft? This cannot be undone.');
    expect(screen.getByText('Keep it')).toHaveFocus();
    await userEvent.click(screen.getByText('Keep it'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByTestId('draft-delete')).toHaveFocus();
    await settle();
    expect(keys(api)).not.toContain(DELETE);
  });

  it('with the wallet unchanged, the same wait is followed by the delete', async () => {
    const api = mockApi({ [DELETE]: deleted });
    const locks = slowLockQuery();
    panel();
    await userEvent.click(screen.getByTestId('draft-delete'));
    await userEvent.click(screen.getByTestId('draft-delete-confirm'));
    await waitFor(() => expect(locks.asked()).toBe(1));
    locks.answer();
    await waitFor(() => expect(keys(api)).toContain(DELETE));
  });
});

describe('closing the wizard after a failed creation', () => {
  /** Volunteer Night (2 x 3 XLM) whose event step fails, leaving the half-made project proj_1; then Cancel. */
  async function cancelAfterFailure() {
    const api = mockApi({
      'POST /api/qr/projects': { body: { project: { id: 'proj_1' } } },
      'POST /api/qr/events': networkDown,
      [DELETE]: deleted,
    });
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <MemoryRouter>
            <NewProjectModal isOpen onClose={vi.fn()} />
            <Toasts />
          </MemoryRouter>
        </ToastProvider>
      </QueryClientProvider>,
    );
    await user.click(screen.getByTestId('wizard-kind-qr'));
    await user.type(screen.getByTestId('wizard-name'), 'Volunteer Night');
    await user.type(screen.getByTestId('wizard-budget'), '6');
    await user.click(screen.getByTestId('wizard-next'));
    await user.clear(screen.getByTestId('wizard-pool-size'));
    await user.type(screen.getByTestId('wizard-pool-size'), '2');
    await user.clear(screen.getByTestId('wizard-amount'));
    await user.type(screen.getByTestId('wizard-amount'), '3');
    await user.click(screen.getByTestId('wizard-next'));
    await user.click(screen.getByTestId('wizard-submit'));
    await screen.findByTestId('wizard-draft-note');
    const locks = slowLockQuery();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(locks.asked()).toBe(1));
    return { api, locks };
  }

  it("another wallet takes over during that wait: the half-made project is not deleted with that wallet's session, it is kept as a draft, and nothing about it is said to the new wallet", async () => {
    const { api, locks } = await cancelAfterFailure();
    walletBTakesOver();
    locks.answer();
    await settle();
    expect(keys(api)).not.toContain(DELETE);
    expect(unfinishedDraft('proj_1'), 'its owner finds it labelled as a draft on return').toEqual({ id: 'proj_1', name: 'Volunteer Night', budget: '6' });
    expect(screen.getByTestId('toasts')).not.toHaveTextContent('Volunteer Night');
  });

  it('with the wallet unchanged, the same wait is followed by the delete and its message', async () => {
    const { api, locks } = await cancelAfterFailure();
    locks.answer();
    await waitFor(() => expect(screen.getByTestId('toasts')).toHaveTextContent('The unfinished project "Volunteer Night" was removed.'));
    expect(keys(api)).toContain(DELETE);
    expect(unfinishedDraft('proj_1')).toBeNull();
  });
});
