/**
 * Going straight from one Studio project to another (the projects in the sidebar, Back, Run it again): the address
 * changes and the page stays. Nothing of the first project may be on the second one's page: not a gift's link, not an
 * open question, not a list of people typed for it, not an answer that arrives late.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useNavigate } from 'react-router-dom';
import { GUEST_A, GUEST_B, HOST, makeFunding, makeProjectResponse, makeRecipientRow, makeStandardProjectResponse, mockApi, requestsOf, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { readPendingDeposit, storePendingDeposit } from '@/components/studio/pendingDeposit';
import { fakeSessionToken } from '@/test/auraFixture';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

const NETWORK = 'Test SDF Network ; September 2015';
const EXPIRES = '2026-12-31T12:00:00.000Z';
const LINK_A = 'http://127.0.0.1:30873/gift/' + 'a'.repeat(32);
const LINK_B = 'http://127.0.0.1:30873/gift/' + 'b'.repeat(32);
const walletRow = (id: string, name: string, wallet: string, sent = false) => ({
  id, name, email: null, wallet, amount: '3', assetCode: 'XLM', channel: 'EMAIL', metadata: { bound: { network: NETWORK } },
  status: sent ? 'ISSUED' : 'DRAFT', claimPassId: sent ? 'pass_' + id : null,
  pass: sent ? { status: 'ISSUED', expiresAt: EXPIRES, redeemedAt: null, walletAddress: null, payout: null } : null,
});
const sentRecord = (id: string, name: string, wallet: string, link: string) => ({
  recipientId: id, name, wallet, network: NETWORK, email: null, amount: '3', assetCode: 'XLM', status: 'ISSUED', expiresAt: EXPIRES, link, redeemedAt: null, payout: null, reply: null,
});

type Project = { name: string; rows: Record<string, unknown>[]; gifts?: unknown[]; funded?: number };
/** Two projects of one host, each with its own list, ledger and record; an answer can be held on its way. */
function server(projects: Record<'proj_a' | 'proj_b', Project>, extra: Parameters<typeof mockApi>[0] = {}) {
  const ledger = (p: Project) => makeFunding({ required: 3 * p.rows.length, funded: p.funded ?? 3 * p.rows.length });
  const api = mockApi({
    [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true } },
    [`GET /accounts/${HOST}`]: { body: {} },
    ...Object.fromEntries(Object.entries(projects).flatMap(([id, p]) => {
      const answer = () => {
        const made = makeStandardProjectResponse({ status: 'ACTIVE', recipients: p.rows, funding: ledger(p) });
        return { body: { ...made, project: { ...made.project, id, name: p.name } } };
      };
      return [
        [`GET /api/qr/projects/${id}`, answer],
        [`GET /api/recipients/${id}`, () => ({ body: { recipients: p.rows } })],
        [`GET /api/qr/projects/${id}/funding`, () => ({ body: { funding: ledger(p) } })],
        [`GET /api/outbox/projects/${id}/payouts`, { body: { payouts: [] } }],
        [`GET /api/bound-gifts/sent/${id}`, { body: { gifts: p.gifts ?? [] } }],
      ];
    })),
    ...extra,
  });
  const held = new Map<string, Promise<void>>();
  const answer = api.getMockImplementation()!;
  api.mockImplementation(async (input, init) => {
    await held.get(`${init?.method ?? 'GET'} ${new URL(String(input), 'http://localhost').pathname}`);
    return answer(input, init);
  });
  const hold = (key: string) => {
    let release!: () => void;
    held.set(key, new Promise<void>((done) => (release = done)));
    return async () => {
      held.delete(key);
      await act(async () => release());
    };
  };
  const asked = (key: string) => requestsOf(api).filter((r) => r.key === key);
  return { hold, asked };
}

/** The page as the app routes it, with a way to change the address that leaves the route in place. */
function Page() {
  const navigate = useNavigate();
  return (
    <>
      {['proj_a', 'proj_b', 'proj_a?addRecipients=1'].map((id) => <button key={id} data-testid={'go-' + id} onClick={() => navigate('/studio/projects/' + id)} />)}
      <button data-testid="go-back" onClick={() => navigate(-1)} />
      <ProjectDetails />
    </>
  );
}
const open = (id: string) => renderRoute(<Page />, { path: '/studio/projects/:id', url: '/studio/projects/' + id });
/** Changes the address, as Back does, also while a dialog covers the page; waits for the project's own name. */
async function go(to: string, name: string) {
  fireEvent.click(screen.getByTestId('go-' + to));
  await screen.findByRole('heading', { name, level: 1, hidden: true });
}

describe('going straight from one Studio project to another', () => {
  afterEach(() => {
    storePendingDeposit('proj_a', null);
    clearSessionToken();
    vi.unstubAllGlobals();
  });

  it("a gift's link is never shown among another project's gifts", async () => {
    const page = server({
      proj_a: { name: 'Thanks to Maya', rows: [walletRow('rec_a', 'Maya', GUEST_A, true)], gifts: [sentRecord('rec_a', 'Maya', GUEST_A, LINK_A)] },
      proj_b: { name: 'Thanks to Lee', rows: [walletRow('rec_b', 'Lee', GUEST_B, true)], gifts: [sentRecord('rec_b', 'Lee', GUEST_B, LINK_B)] },
    });
    // The record of B's gifts is slow: B is left before it has arrived, and opened again while it is still on its way.
    const release = page.hold('GET /api/bound-gifts/sent/proj_b');
    open('proj_b');
    await screen.findByTestId('bound-records');
    await go('proj_a', 'Thanks to Maya');
    expect(await screen.findByTestId('bound-share-link')).toHaveTextContent(LINK_A);
    await go('proj_b', 'Thanks to Lee');
    expect(within(screen.getByTestId('bound-records')).queryByText(LINK_A)).toBeNull();
    expect(screen.queryByTestId('bound-record')).toBeNull();
    await release();
    expect(await screen.findByTestId('bound-share-link')).toHaveTextContent(LINK_B);
  });

  it('an open confirmation is not carried to another project, whose wallets nobody asked to confirm', async () => {
    const page = server({
      proj_a: { name: 'Thanks to Maya', rows: [walletRow('rec_a', 'Maya', GUEST_A)] },
      proj_b: { name: 'Thanks to Lee', rows: [walletRow('rec_b', 'Lee', GUEST_B)] },
    });
    open('proj_b');
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await go('proj_a', 'Thanks to Maya');
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(await screen.findByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
    await go('proj_b', 'Thanks to Lee');
    expect(screen.queryByTestId('bound-confirm')).toBeNull();
    expect(screen.getByTestId('standard-send')).toBeInTheDocument();
    expect(page.asked('POST /api/qr/projects/proj_b/standard/send')).toEqual([]);
  });

  it('people typed for one project are not offered to another', async () => {
    const page = server({
      proj_a: { name: 'Book club', rows: [makeRecipientRow(1)] },
      proj_b: { name: 'Choir', rows: [makeRecipientRow(2)] },
    }, { 'POST /api/recipients/bulk': { body: { created: 1 } } });
    open('proj_b');
    await screen.findByTestId('add-recipients');
    await go('proj_a', 'Book club');
    const user = userEvent.setup();
    await user.click(screen.getByTestId('add-recipients'));
    await user.click(screen.getByTestId('recipients-mode-manual'));
    await user.type(screen.getByTestId('manual-name'), 'Maya');
    await user.type(screen.getByTestId('manual-email'), 'maya@example.test');
    await user.type(screen.getByTestId('manual-amount'), '3');
    await user.click(screen.getByTestId('manual-add'));
    expect(screen.getByTestId('recipients-submit')).toBeEnabled();
    // Back, with the dialog still open.
    fireEvent.click(screen.getByTestId('go-back'));
    await screen.findByRole('heading', { name: 'Choir', level: 1, hidden: true });
    expect(screen.queryByText(/maya@example.test/)).toBeNull();
    expect(screen.queryByTestId('recipients-submit')).toBeNull();
    await user.click(screen.getByTestId('add-recipients'));
    expect(screen.queryByText(/maya@example.test/)).toBeNull();
    expect(screen.getByTestId('recipients-submit')).toBeDisabled();
    expect(page.asked('POST /api/recipients/bulk')).toEqual([]);
  });

  it('an answer that arrives late says nothing on the other project, and the first one shows what became of it', async () => {
    const rows = { a: [makeRecipientRow(1)] as Record<string, unknown>[] };
    const projects = { proj_a: { name: 'Book club', rows: rows.a }, proj_b: { name: 'Choir', rows: [makeRecipientRow(2)] } };
    const page = server(projects, {
      'POST /api/qr/projects/proj_a/standard/send': () => {
        projects.proj_a.rows = [{ ...makeRecipientRow(1), status: 'ISSUED', pass: walletRow('x', 'x', GUEST_A, true).pass }];
        return { body: { sent: 1, expiresAt: EXPIRES, funding: makeFunding({ required: 3, funded: 3 }) } };
      },
    });
    open('proj_b');
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await go('proj_a', 'Book club');
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    const release = page.hold('POST /api/qr/projects/proj_a/standard/send');
    await userEvent.click(screen.getByTestId('standard-send'));
    await go('proj_b', 'Choir');
    // B's own Send is not held up by A's.
    expect(screen.getByTestId('standard-send')).toHaveTextContent('Send 1 gift');
    await release();
    await waitFor(() => expect(projects.proj_a.rows[0].status).toBe('ISSUED'));
    await act(async () => {});
    expect(screen.queryByText(/Sent 1 gift/)).toBeNull();
    expect(screen.getByTestId('standard-send')).toHaveTextContent('Send 1 gift');
    expect(page.asked('POST /api/qr/projects/proj_b/standard/send')).toEqual([]);
    await go('proj_a', 'Book club');
    expect(await screen.findByText('Every gift has been sent.')).toBeInTheDocument();
  });

  const EDIT = 'PATCH /api/recipients/rec_1';
  const REMOVE = 'DELETE /api/recipients/rec_1';
  const SEND = 'POST /api/qr/projects/proj_a/standard/send';
  const WAITS = 'Sending waits until the changed list of recipients has been read again.';
  /** Two emailed-gift projects, both opened before, with the first one on screen and ready to send. */
  async function bookClub(extra: Parameters<typeof mockApi>[0] = {}) {
    const projects: Record<'proj_a' | 'proj_b', Project> = {
      proj_a: { name: 'Book club', rows: [makeRecipientRow(1), makeRecipientRow(3)] }, proj_b: { name: 'Choir', rows: [makeRecipientRow(2)] },
    };
    const page = server(projects, {
      [EDIT]: (body) => {
        projects.proj_a.rows = projects.proj_a.rows.map((row) => (row.id === 'rec_1' ? { ...row, ...(body as object) } : row));
        return { body: { recipient: projects.proj_a.rows[0] } };
      },
      [REMOVE]: () => {
        projects.proj_a.rows = projects.proj_a.rows.filter((row) => row.id !== 'rec_1');
        return { body: { success: true } };
      },
      [SEND]: () => {
        const sent = projects.proj_a.rows.length;
        projects.proj_a.rows = projects.proj_a.rows.map((row) => ({ ...row, status: 'ISSUED', pass: walletRow('x', 'x', GUEST_A, true).pass }));
        return { body: { sent, expiresAt: EXPIRES, funding: makeFunding({ required: 6, funded: 6 }) } };
      },
      ...extra,
    });
    open('proj_b');
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await go('proj_a', 'Book club');
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    const change = (id: 'proj_a' | 'proj_b', how: (rows: Project['rows']) => Project['rows']) => { projects[id].rows = how(projects[id].rows); };
    return { ...page, change };
  }
  const firstRow = () => within(screen.getAllByTestId('recipient-row')[0]);
  async function correctFirst(email: string) {
    await userEvent.click(firstRow().getByRole('button', { name: 'Edit' }));
    await userEvent.clear(firstRow().getByLabelText('Email'));
    await userEvent.type(firstRow().getByLabelText('Email'), email);
    await userEvent.click(firstRow().getByRole('button', { name: 'Save' }));
  }

  it('a correction still being saved holds Send back after a visit to another project, until the list shows it', async () => {
    const page = await bookClub();
    const save = page.hold(EDIT);
    await correctFirst('maya@example.test');
    await go('proj_b', 'Choir');
    expect(screen.getByTestId('standard-send')).toBeEnabled();
    await go('proj_a', 'Book club');
    // The list still has the address from before: nothing may go there, and the row takes no second change meanwhile.
    expect(firstRow().getByText('guest1@example.test')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(page.asked(SEND), 'sent to an address the host has corrected').toEqual([]);
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    expect(screen.getByText(WAITS)).toBeInTheDocument();
    expect(firstRow().queryByRole('button', { name: 'Edit' })).toBeNull();

    await save();
    await waitFor(() => expect(firstRow().getByText('maya@example.test')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    expect(screen.queryByText(WAITS)).toBeNull();
    await userEvent.click(screen.getByTestId('standard-send'));
    await waitFor(() => expect(page.asked(SEND)).toHaveLength(1));
    expect((page.asked(SEND)[0].body as { expected: { email: string }[] }).expected.map((r) => r.email)).toEqual(['maya@example.test', 'guest3@example.test']);
    expect(page.asked(EDIT)).toHaveLength(1);
  });

  it('a correction the list has shown is over: changed back in another window, the list is again the one to send', async () => {
    const projects: Record<'proj_a' | 'proj_b', Project> = {
      proj_a: { name: 'Book club', rows: [makeRecipientRow(1), makeRecipientRow(3)] }, proj_b: { name: 'Choir', rows: [makeRecipientRow(2)] },
    };
    const before = projects.proj_a.rows;
    server(projects, { [EDIT]: (body) => {
      projects.proj_a.rows = before.map((row) => (row.id === 'rec_1' ? { ...row, ...(body as object) } : row));
      return { body: { recipient: projects.proj_a.rows[0] } };
    } });
    open('proj_a');
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await correctFirst('maya@example.test');
    await waitFor(() => expect(firstRow().getByText('maya@example.test')).toBeInTheDocument());
    projects.proj_a.rows = before;
    await userEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[0]);
    await waitFor(() => expect(firstRow().getByText('guest1@example.test')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
  });

  it('a correction saved while the host was elsewhere is read before Send is offered', async () => {
    const page = await bookClub();
    const save = page.hold(EDIT);
    await correctFirst('maya@example.test');
    await go('proj_b', 'Choir');
    await save();
    const read = page.hold('GET /api/qr/projects/proj_a');
    await go('proj_a', 'Book club');
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    expect(screen.getByText(WAITS)).toBeInTheDocument();
    await read();
    await waitFor(() => expect(firstRow().getByText('maya@example.test')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
  });

  const GOES_TO = /^As the list stands, the gift for Guest 1 is 3 XLM and goes to (.+)\.$/;
  const sentTo = (page: Awaited<ReturnType<typeof bookClub>>) =>
    page.asked(SEND).map((r) => (r.body as { expected: { email: string }[] }).expected.map((e) => e.email));

  it.each(['elsewhere', 'back'])('a correction that was not saved, answered while the host was %s: the page says so, the old address stands, and Send names it', async (where) => {
    const page = await bookClub({ [EDIT]: { status: 409, body: { error: 'duplicate_email' } } });
    const save = page.hold(EDIT);
    await correctFirst('guest3@example.test');
    await go('proj_b', 'Choir');
    if (where === 'elsewhere') {
      await save();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText(GOES_TO)).toBeNull();
    }
    await go('proj_a', 'Book club');
    if (where === 'back') {
      expect(screen.getByTestId('standard-send')).toBeDisabled();
      await save();
    }
    expect(await screen.findByRole('alert')).toHaveTextContent(/^The change to Guest 1 was not saved\. .*already on the list/);
    expect(firstRow().getByText('guest1@example.test')).toBeInTheDocument();
    expect(screen.getByText(GOES_TO)).toHaveTextContent('goes to guest1@example.test.');
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    // Told once: the next visits are ordinary ones.
    await go('proj_b', 'Choir');
    await go('proj_a', 'Book club');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(GOES_TO)).toBeNull();
    await userEvent.click(screen.getByTestId('standard-send'));
    await waitFor(() => expect(sentTo(page)).toEqual([['guest1@example.test', 'guest3@example.test']]));
  });

  it('a correction whose answer was lost: the page does not claim to know, and Send names the address the list shows once it was read', async () => {
    let saved = () => {};
    const page = await bookClub({ [EDIT]: () => {
      saved();
      return { status: 502, body: { error: 'bad_gateway' } };
    } });
    // The server did save it; only its answer never arrived.
    saved = () => page.change('proj_a', (rows) => rows.map((row) => (row.id === 'rec_1' ? { ...row, email: 'maya@example.test' } : row)));
    const save = page.hold(EDIT);
    await correctFirst('maya@example.test');
    await go('proj_b', 'Choir');
    await save();
    await go('proj_a', 'Book club');
    expect(screen.getByRole('alert')).toHaveTextContent(/^The change to Guest 1 was not confirmed\. .* Check the list before you send\.$/);
    await waitFor(() => expect(firstRow().getByText('maya@example.test')).toBeInTheDocument());
    expect(screen.getByText(GOES_TO)).toHaveTextContent('goes to maya@example.test.');
    await userEvent.click(screen.getByTestId('standard-send'));
    await waitFor(() => expect(sentTo(page)).toEqual([['maya@example.test', 'guest3@example.test']]));
  });

  it('another wallet signed in between two visits sees nothing of it; back on the first one, the wait and the result are there (review 4)', async () => {
    setSessionToken(fakeSessionToken(HOST));
    const page = await bookClub({ [EDIT]: { status: 409, body: { error: 'duplicate_email' } } });
    const save = page.hold(EDIT);
    await correctFirst('guest3@example.test');
    await go('proj_b', 'Choir');
    // The second wallet is an administrator's: the server opens any project for it.
    setSessionToken(fakeSessionToken(GUEST_A));
    await go('proj_a', 'Book club');
    expect(screen.queryByText(WAITS)).toBeNull();
    expect(screen.getByTestId('standard-send')).toBeEnabled();
    await go('proj_b', 'Choir');
    setSessionToken(fakeSessionToken(HOST));
    await go('proj_a', 'Book club');
    expect(screen.getByText(WAITS)).toBeInTheDocument();
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    await go('proj_b', 'Choir');

    // Answered while the second wallet is signed in: told to the first one only, and not used up by the other's visit.
    setSessionToken(fakeSessionToken(GUEST_A));
    await save();
    await go('proj_a', 'Book club');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(GOES_TO)).toBeNull();
    await go('proj_b', 'Choir');
    setSessionToken(fakeSessionToken(HOST));
    await go('proj_a', 'Book club');
    expect(screen.getByRole('alert')).toHaveTextContent(/^The change to Guest 1 was not saved\./);
    expect(screen.getByText(GOES_TO)).toHaveTextContent('goes to guest1@example.test.');
  });

  it('a list that shows the change before its answer has arrived is not enough: Send waits for the answer too (review 4)', async () => {
    const page = await bookClub();
    const save = page.hold(EDIT);
    await correctFirst('maya@example.test');
    // The server has made the change, and its answer is still on its way; the page reads the list again meanwhile.
    page.change('proj_a', (rows) => rows.map((row) => (row.id === 'rec_1' ? { ...row, email: 'maya@example.test' } : row)));
    await go('proj_b', 'Choir');
    await go('proj_a', 'Book club');
    await userEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[0]);
    await waitFor(() => expect(firstRow().getByText('maya@example.test')).toBeInTheDocument());
    await act(async () => {});
    expect(screen.getByText(WAITS)).toBeInTheDocument();
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    expect(firstRow().queryByRole('button', { name: 'Edit' })).toBeNull();
    await save();
    await waitFor(() => expect(screen.getByTestId('standard-send')).toBeEnabled());
    await userEvent.click(screen.getByTestId('standard-send'));
    await waitFor(() => expect(sentTo(page)).toEqual([['maya@example.test', 'guest3@example.test']]));
  });

  it('a removal still on its way holds Send back after a visit to another project', async () => {
    const page = await bookClub();
    const remove = page.hold(REMOVE);
    await userEvent.click(firstRow().getByRole('button', { name: 'Remove' }));
    await userEvent.click(firstRow().getByRole('button', { name: 'Remove Guest 1?' }));
    await go('proj_b', 'Choir');
    await go('proj_a', 'Book club');
    await userEvent.click(screen.getByTestId('standard-send'));
    expect(page.asked(SEND), 'sent to someone the host has removed').toEqual([]);
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    await remove();
    await waitFor(() => expect(screen.getAllByTestId('recipient-row')).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText(WAITS)).toBeNull());
  });

  it('a send still running is still running on return: no second one, and its answer is shown with the list and the money read again', async () => {
    const page = await bookClub();
    const send = page.hold(SEND);
    await userEvent.click(screen.getByTestId('standard-send'));
    await go('proj_b', 'Choir');
    await go('proj_a', 'Book club');
    expect(screen.getByTestId('standard-send')).toHaveTextContent('Sending…');
    await userEvent.click(screen.getByTestId('standard-send'));
    const money = page.asked('GET /api/qr/projects/proj_a/funding').length;
    await send();
    expect(await screen.findByText('Every gift has been sent.')).toBeInTheDocument();
    expect(screen.getByText(/^Sent 2 gifts\./)).toBeInTheDocument();
    expect(page.asked(SEND)).toHaveLength(1);
    expect(page.asked('GET /api/qr/projects/proj_a/funding').length).toBeGreaterThan(money);
  });

  it('a send answered while the host was elsewhere: the return shows its result once, and Send is not offered meanwhile', async () => {
    const page = await bookClub();
    const send = page.hold(SEND);
    await userEvent.click(screen.getByTestId('standard-send'));
    await go('proj_b', 'Choir');
    await send();
    expect(screen.queryByText(/^Sent 2 gifts/)).toBeNull();
    const read = page.hold('GET /api/qr/projects/proj_a');
    await go('proj_a', 'Book club');
    expect(screen.getByText(/^Sent 2 gifts\./)).toBeInTheDocument();
    expect(screen.getByTestId('standard-send')).toBeDisabled();
    expect(screen.getByText(WAITS)).toBeInTheDocument();
    await read();
    expect(await screen.findByText('Every gift has been sent.')).toBeInTheDocument();
    await go('proj_b', 'Choir');
    await go('proj_a', 'Book club');
    expect(screen.getByText('Every gift has been sent.')).toBeInTheDocument();
    expect(screen.queryByText(/^Sent 2 gifts/)).toBeNull();
    expect(page.asked(SEND)).toHaveLength(1);
  });

  it('a send refused while the host was elsewhere: the return says why, reads the list again and offers Send', async () => {
    const page = await bookClub({ [SEND]: { status: 503, body: { error: 'horizon_unavailable' } } });
    const send = page.hold(SEND);
    await userEvent.click(screen.getByTestId('standard-send'));
    await go('proj_b', 'Choir');
    await send();
    const reads = page.asked('GET /api/qr/projects/proj_a').length;
    await go('proj_a', 'Book club');
    expect(screen.getByRole('alert')).toHaveTextContent('The Stellar network could not be reached to check this.');
    await waitFor(() => expect(page.asked('GET /api/qr/projects/proj_a').length).toBeGreaterThan(reads));
    expect(screen.getByTestId('standard-send')).toBeEnabled();
  });

  it('a new draft that is ready only after the host went back does not carry the host away', async () => {
    const AGAIN = 'POST /api/qr/projects/proj_a/run-again';
    const page = await bookClub({ [AGAIN]: { body: { project: { id: 'draft_1', name: 'Book club 2', kind: 'STANDARD', ownerWallet: HOST, startsFrom: null } } } });
    await userEvent.click(screen.getByTestId('run-again'));
    await userEvent.type(screen.getByTestId('run-again-name'), 'Book club 2');
    const made = page.hold(AGAIN);
    await userEvent.click(screen.getByTestId('run-again-create'));
    fireEvent.click(screen.getByTestId('go-back'));
    await screen.findByRole('heading', { name: 'Choir', level: 1, hidden: true });
    await made();
    await act(async () => {});
    expect(screen.getByRole('heading', { name: 'Choir', level: 1 })).toBeInTheDocument();
    expect(page.asked('GET /api/qr/projects/draft_1')).toEqual([]);
  });

  it('people added while the host went back: that page stays, and the project has them on return', async () => {
    const ADD = 'POST /api/recipients/bulk';
    const rows = [makeRecipientRow(1)];
    const page = server({ proj_a: { name: 'Book club', rows }, proj_b: { name: 'Choir', rows: [makeRecipientRow(2)] } }, {
      [ADD]: () => {
        rows.push(makeRecipientRow(3));
        return { body: { created: 1 } };
      },
    });
    open('proj_b');
    await screen.findByRole('heading', { name: 'Choir', level: 1 });
    fireEvent.click(screen.getByTestId('go-proj_a?addRecipients=1'));
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('csv-input'));
    await user.paste('name,email,amount\nGuest 3,guest3@example.test,3');
    const added = page.hold(ADD);
    await user.click(screen.getByTestId('recipients-submit'));
    fireEvent.click(screen.getByTestId('go-back'));
    await screen.findByRole('heading', { name: 'Choir', level: 1, hidden: true });
    await added();
    await act(async () => {});
    expect(screen.getByRole('heading', { name: 'Choir', level: 1 })).toBeInTheDocument();
    await go('proj_a', 'Book club');
    expect(await screen.findByText('guest3@example.test')).toBeInTheDocument();
  });

  it.each(['closed', 'used'])('the dialog that "Add now" opened does not open again with Back once it was %s', async (how) => {
    const page = server({ proj_a: { name: 'Book club', rows: [makeRecipientRow(1)] }, proj_b: { name: 'Choir', rows: [makeRecipientRow(2)] } }, { 'POST /api/recipients/bulk': { body: { created: 1 } } });
    open('proj_a?addRecipients=1');
    await screen.findByTestId('recipients-submit');
    const user = userEvent.setup();
    if (how === 'closed') await user.keyboard('{Escape}');
    else {
      await user.click(screen.getByTestId('csv-input'));
      await user.paste('name,email,amount\nLee,lee@example.test,3');
      await user.click(screen.getByTestId('recipients-submit'));
    }
    await waitFor(() => expect(screen.queryByTestId('recipients-submit')).toBeNull());
    await go('proj_b', 'Choir');
    fireEvent.click(screen.getByTestId('go-back'));
    await screen.findByRole('heading', { name: 'Book club', level: 1, hidden: true });
    expect(screen.queryByTestId('recipients-submit')).toBeNull();
    expect(page.asked('POST /api/recipients/bulk')).toHaveLength(how === 'used' ? 1 : 0);
  });

  it('a payment being confirmed stays with its project, and its late answer is recorded there', async () => {
    const hash = 'c'.repeat(64);
    storePendingDeposit('proj_a', { hash, validUntil: Date.now() + 60_000 });
    const projects = { proj_a: { name: 'Book club', rows: [makeRecipientRow(1)], funded: 0 }, proj_b: { name: 'Choir', rows: [makeRecipientRow(2)], funded: 0 } };
    const page = server(projects, {
      'POST /api/qr/projects/proj_a/deposits': () => {
        projects.proj_a.funded = 3;
        return { body: { deposit: { txHash: hash, amountAtomic: '30000000' }, funding: makeFunding({ required: 3, funded: 3 }) } };
      },
    });
    open('proj_b');
    await screen.findByTestId('fund-with-wallet');
    await go('proj_a', 'Book club');
    const release = page.hold('POST /api/qr/projects/proj_a/deposits');
    await userEvent.click(await screen.findByTestId('deposit-check-again'));
    await go('proj_b', 'Choir');
    expect(screen.queryByTestId('funding-pending')).toBeNull();
    expect(screen.getByTestId('funding-status')).toHaveTextContent('Not funded');
    expect(readPendingDeposit('proj_a')?.hash).toBe(hash);
    await go('proj_a', 'Book club');
    expect(screen.getByTestId('funding-pending')).toBeInTheDocument();
    await go('proj_b', 'Choir');
    await release();
    await waitFor(() => expect(readPendingDeposit('proj_a')).toBeNull());
    expect(screen.getByTestId('funding-status')).toHaveTextContent('Not funded');
    expect(screen.queryByTestId('funding-verified')).toBeNull();
    await go('proj_a', 'Book club');
    expect(screen.getByTestId('funding-status')).toHaveTextContent('Funded');
    expect(screen.queryByTestId('funding-pending')).toBeNull();
  });

  it('an event: neither the question whether to end it nor the address typed for a ticket is carried to the next event', async () => {
    const event = (id: string, name: string) => {
      const made = makeProjectResponse({ status: 'ACTIVE' });
      return { ...made, project: { ...made.project, id, name, qrEvent: { ...made.project.qrEvent, id: 'evt_' + id } } };
    };
    const api = mockApi(Object.fromEntries([['proj_a', 'Open day'], ['proj_b', 'Harvest fair']].flatMap(([id, name]) => [
      ['GET /api/qr/projects/' + id, { body: event(id, name) }],
      [`GET /api/qr/projects/${id}/funding`, { body: { funding: makeFunding({ funded: 3 }) } }],
      [`GET /api/outbox/projects/${id}/payouts`, { body: { payouts: [] } }],
      [`GET /api/qr/projects/${id}/saved-spots`, { body: { spots: [] } }],
      [`POST /api/qr/projects/${id}/end`, { body: { success: true } }],
    ])));
    open('proj_b');
    await screen.findByTestId('end-event');
    await go('proj_a', 'Open day');
    const user = userEvent.setup();
    await user.type(screen.getByLabelText(/email/i, { selector: 'input[type="email"]' }), 'maya@example.test');
    await user.click(screen.getByTestId('end-event'));
    expect(screen.getByTestId('end-event-confirm')).toBeInTheDocument();
    await go('proj_b', 'Harvest fair');
    expect(screen.queryByTestId('end-event-confirm')).toBeNull();
    expect(screen.queryByDisplayValue('maya@example.test')).toBeNull();
    expect(requestsOf(api).filter((r) => r.key.startsWith('POST'))).toEqual([]);
  });
});
