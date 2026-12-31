import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { HOST, mockApi, requestsOf } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { RunAgainButton } from './RunAgainButton';

// The scope of the connected wallet, which a test can move as a wallet switch would.
const scope = vi.hoisted(() => ({ now: 1 }));
vi.mock('@/lib/walletScope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/walletScope')>()),
  walletScopeNow: () => scope.now,
}));

const ROUTE = 'POST /api/qr/projects/proj_1/run-again';
const START = { presentation: null, note: null, senderName: null, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: null };
const made = (id: string) => ({ body: { project: { id, name: 'Second round', kind: 'QR_EVENT', ownerWallet: HOST, startsFrom: START } } });

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}
function open() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/studio/projects/proj_1']}>
        <RunAgainButton projectId="proj_1" />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
/** Two clicks in one go, before React has re-rendered the button as disabled. */
const clickTwice = (element: HTMLElement) =>
  act(() => {
    element.click();
    element.click();
  });
/** Anything this browser's storage holds about a draft or what it starts from: there must be none. */
const keptHere = () => Object.entries({ ...localStorage }).filter(([key, value]) => key.includes('run-again') || /startsFrom|suggestedAmount|suggestedCount|presentation/.test(String(value)));
const keysSent = (api: ReturnType<typeof mockApi>) => api.mock.calls.filter(([, init]) => init?.method === 'POST').map(([, init]) => new Headers(init?.headers).get('Idempotency-Key'));

describe('Run it again', () => {
  beforeEach(() => {
    localStorage.clear();
    scope.now = 1;
    signInHost();
  });
  afterEach(() => {
    cleanup();
    signOutHost();
    vi.unstubAllGlobals();
  });

  it('asks first: it says what is and is not copied, wants a name, and makes nothing until one is given', async () => {
    const api = mockApi({ [ROUTE]: made('draft_1') });
    const user = userEvent.setup();
    open();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('run-again'));
    const dialog = screen.getByRole('dialog', { name: 'Run it again' });
    expect(dialog).toHaveTextContent('its design, its message when it was not written to one person, and the gift amount and count as suggestions');
    expect(dialog).toHaveTextContent('Recipients, dates, tickets, links, payments and history are not copied');
    expect(dialog).toHaveTextContent('Nothing is sent or paid');
    expect(screen.getByTestId('run-again-name')).toHaveValue('');
    expect(screen.getByTestId('run-again-create')).toBeDisabled();
    await user.type(screen.getByTestId('run-again-name'), '   ');
    expect(screen.getByTestId('run-again-create')).toBeDisabled();
    await user.click(screen.getByTestId('run-again-cancel'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(requestsOf(api)).toEqual([]);
  });

  it('I-1 makes the draft under the typed name and opens it; what it starts from stays on the server, and nothing is kept in this browser', async () => {
    const api = mockApi({ [ROUTE]: made('draft_1') });
    const user = userEvent.setup();
    open();
    await user.click(screen.getByTestId('run-again'));
    await user.type(screen.getByTestId('run-again-name'), '  Second round ');
    await user.click(screen.getByTestId('run-again-create'));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/studio/projects/draft_1'));
    expect(requestsOf(api)).toEqual([{ key: ROUTE, body: { name: 'Second round' } }]);
    expect(keptHere()).toEqual([]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('I-6 a double click on Create draft sends one request', async () => {
    const api = mockApi({ [ROUTE]: made('draft_1') });
    const user = userEvent.setup();
    open();
    await user.click(screen.getByTestId('run-again'));
    await user.type(screen.getByTestId('run-again-name'), 'Second round');
    clickTwice(screen.getByTestId('run-again-create'));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/studio/projects/draft_1'));
    expect(requestsOf(api)).toHaveLength(1);
  });

  it('I-6 a retry after a failed answer reuses the key of this press; pressing Run it again another time uses a new one', async () => {
    const api = mockApi({ [ROUTE]: [{ status: 500, body: { error: 'internal_server_error', message: 'Something went wrong on our side. Please try again.' } }, made('draft_1'), made('draft_2')] });
    const user = userEvent.setup();
    open();
    await user.click(screen.getByTestId('run-again'));
    await user.type(screen.getByTestId('run-again-name'), 'Second round');
    await user.click(screen.getByTestId('run-again-create'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong on our side');
    // The dialog stays, with the name, and nothing was kept or opened.
    expect(screen.getByTestId('run-again-name')).toHaveValue('Second round');
    expect(screen.getByTestId('where')).toHaveTextContent('/studio/projects/proj_1');
    await user.click(screen.getByTestId('run-again-create'));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/studio/projects/draft_1'));

    await user.click(screen.getByTestId('run-again'));
    expect(screen.getByTestId('run-again-name')).toHaveValue('');
    await user.type(screen.getByTestId('run-again-name'), 'Third round');
    await user.click(screen.getByTestId('run-again-create'));
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/studio/projects/draft_2'));
    const [first, retry, second] = keysSent(api);
    expect(first).toMatch(/^again-.{8,}$/);
    expect(retry).toBe(first);
    expect(second).toMatch(/^again-.{8,}$/);
    expect(second).not.toBe(first);
  });

  it('says so when the project is not this wallet\'s, and makes nothing', async () => {
    mockApi({ [ROUTE]: { status: 404, body: { error: 'project_not_found', message: 'Project not found' } } });
    const user = userEvent.setup();
    open();
    await user.click(screen.getByTestId('run-again'));
    await user.type(screen.getByTestId('run-again-name'), 'Second round');
    await user.click(screen.getByTestId('run-again-create'));
    expect(await screen.findByRole('alert')).toHaveTextContent('not found for the wallet you are signed in with');
    expect(screen.getByTestId('where')).toHaveTextContent('/studio/projects/proj_1');
  });

  it('says so, in the server\'s words, when the project was never set up, and makes nothing', async () => {
    mockApi({ [ROUTE]: { status: 409, body: { error: 'nothing_to_run_again', message: 'This project has not been set up yet, so there is nothing to run again. Set up its event or prepare its funding first.' } } });
    const user = userEvent.setup();
    open();
    await user.click(screen.getByTestId('run-again'));
    await user.type(screen.getByTestId('run-again-name'), 'Second round');
    await user.click(screen.getByTestId('run-again-create'));
    expect(await screen.findByRole('alert')).toHaveTextContent('This project has not been set up yet, so there is nothing to run again.');
    expect(screen.getByTestId('where')).toHaveTextContent('/studio/projects/proj_1');
  });

  it('Escape closes the dialog; Enter in the name field creates', async () => {
    const api = mockApi({ [ROUTE]: made('draft_1') });
    const user = userEvent.setup();
    open();
    await user.click(screen.getByTestId('run-again'));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('run-again'));
    await user.type(screen.getByTestId('run-again-name'), 'Second round{Enter}');
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/studio/projects/draft_1'));
    expect(requestsOf(api)).toHaveLength(1);
  });

  it('holds the keyboard while it is open, starts in the name field and gives the focus back', async () => {
    const api = mockApi({ [ROUTE]: made('draft_1') });
    const user = userEvent.setup();
    open();
    for (const leave of [() => user.keyboard('{Escape}'), () => user.click(screen.getByTestId('run-again-cancel'))]) {
      await user.click(screen.getByTestId('run-again'));
      const dialog = screen.getByRole('dialog', { name: 'Run it again' });
      expect(dialog).toHaveAttribute('aria-modal', 'true');
      expect(screen.getByTestId('run-again-name')).toHaveFocus();
      for (let i = 0; i < 6; i += 1) {
        await user.tab();
        expect(dialog).toContainElement(document.activeElement as HTMLElement);
      }
      await leave();
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(screen.getByTestId('run-again')).toHaveFocus();
    }
    expect(requestsOf(api)).toEqual([]);
  });

  it('an answer that arrives after the wallet was switched is dropped: no page is opened', async () => {
    mockApi({
      [ROUTE]: () => {
        scope.now = 2; // another wallet took over the tab while the request was on its way
        return made('draft_1');
      },
    });
    const user = userEvent.setup();
    open();
    await user.click(screen.getByTestId('run-again'));
    await user.type(screen.getByTestId('run-again-name'), 'Second round');
    await user.click(screen.getByTestId('run-again-create'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('where')).toHaveTextContent('/studio/projects/proj_1');
    expect(keptHere()).toEqual([]);
  });
});
