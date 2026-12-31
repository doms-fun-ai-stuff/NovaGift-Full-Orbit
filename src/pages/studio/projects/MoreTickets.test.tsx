import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { makeFunding, makeProjectResponse, mockApi, requestsOf } from '@/test/apiMocks';
import { renderRoute } from '@/test/renderRoute';
import ProjectDetails from './ProjectDetails';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: true }), { getState: () => ({}) }),
}));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: true, authError: null, retry: vi.fn() }),
}));

type Reply = { status?: number; body?: unknown };
/** The fixture's event: 2 gifts of 3 XLM, one ticket used and one still out. */
function open(status: string, money: Parameters<typeof makeFunding>[0], { held = 0, codes, reply }: { held?: number; codes?: unknown[]; reply?: Reply | Reply[] } = {}) {
  const funding = makeFunding(money);
  const response = makeProjectResponse({ status, funding });
  response.claimPassStats = { ...response.claimPassStats, issued: held, total: held };
  if (codes) (response.project.qrEvent as { codes: unknown[] }).codes = codes;
  const more = structuredClone(response);
  more.project.qrEvent.codes.push(
    { id: 'code_3', code: 'TICKET3', status: 'ACTIVE', claimTxHash: null, assignedContact: null } as never,
    { id: 'code_4', code: 'TICKET4', status: 'ACTIVE', claimTxHash: null, assignedContact: null } as never,
  );
  const api = mockApi({
    'GET /api/qr/projects/proj_1': [{ body: response }, { body: more }],
    'GET /api/qr/projects/proj_1/funding': { body: { funding } },
    'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
    'GET /api/qr/projects/proj_1/claim-passes': { body: { claimPasses: [] } },
    'POST /api/qr/events/evt_1/codes': reply ?? { body: { created: 2, codes: ['TICKET3', 'TICKET4'] } },
  });
  renderRoute(<ProjectDetails />, { path: '/studio/projects/:id', url: '/studio/projects/proj_1' });
  return api;
}
const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: 'Generate More' }));
  return screen.findByRole('dialog', { name: 'More tickets' });
};
const made = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key === 'POST /api/qr/events/evt_1/codes');

describe('more tickets for an event (walk 1.1, 2.8)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks in the app's own dialog, never with a box of the browser, and says what was made", async () => {
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('2');
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    const user = userEvent.setup();
    const api = open('ACTIVE', { funded: 6, paid: 3 });
    const dialog = await openDialog(user);
    const count = within(dialog).getByLabelText('How many new tickets?');
    await user.clear(count);
    await user.type(count, '2');
    await user.click(within(dialog).getByRole('button', { name: 'Generate 2 tickets' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(made(api).map((r) => r.body)).toEqual([{ count: 2 }]);
    expect(await screen.findByTestId('tickets-added')).toHaveTextContent('2 new tickets were added at the end of the list.');
    expect(await screen.findByText('QR-004')).toBeInTheDocument();
    expect([prompt.mock.calls.length, alert.mock.calls.length]).toEqual([0, 0]);
  });

  it('says how many gifts are free and how many tickets wait for them, and warns when there would be more tickets than gifts', async () => {
    const user = userEvent.setup();
    open('ACTIVE', { required: 12, funded: 12, paid: 3 });
    const dialog = await openDialog(user);
    expect(within(dialog).getByTestId('more-tickets-free')).toHaveTextContent('3 gifts are still free, and 1 ticket is waiting to be used.');
    // One ticket for each gift that has none yet: nothing to warn about.
    expect(within(dialog).getByLabelText('How many new tickets?')).toHaveValue(2);
    expect(within(dialog).queryByTestId('more-tickets-over')).toBeNull();
    await user.clear(within(dialog).getByLabelText('How many new tickets?'));
    await user.type(within(dialog).getByLabelText('How many new tickets?'), '5');
    expect(within(dialog).getByTestId('more-tickets-over')).toHaveTextContent('That makes 6 tickets for 3 gifts. The first 3 guests who claim or save a spot can get one.');
  });

  it('with no gift free but one held: a new ticket is promised nothing, here and beside the invitations', async () => {
    const user = userEvent.setup();
    open('ACTIVE', { funded: 6, paid: 3, reserved: 3 }, { held: 1, codes: [
      { id: 'code_1', code: 'TICKET1', status: 'USED', assignedContact: null },
      { id: 'code_2', code: 'TICKET2', status: 'RESERVED', assignedContact: null },
    ] });
    const words = 'No gift is free now: every gift of this event is claimed or held. A new ticket gets a gift only if a held spot is released or runs out while tickets can still be claimed, and only the first guest gets it.';
    expect(await screen.findByTestId('invite-none-left')).toHaveTextContent(words);
    expect(screen.queryByText(/Generate more tickets to invite someone else/)).toBeNull();
    const dialog = await openDialog(user);
    expect(within(dialog).getByTestId('more-tickets-none')).toHaveTextContent(words);
    expect(within(dialog).getByRole('button', { name: 'Generate 1 ticket' })).toBeEnabled(); // allowed, but not in silence
  });

  // Review 6, S10: "claimed" and not "collected", because a payment can still be on its way or have failed.
  it('with every gift claimed: no held gift is promised', async () => {
    const user = userEvent.setup();
    open('ACTIVE', { funded: 6, paid: 6 });
    // A ticket is still out: emailing it says the same.
    expect(await screen.findByTestId('invite-no-gift')).toHaveTextContent('No gift is free now: every gift of this event is claimed.');
    const dialog = await openDialog(user);
    expect(within(dialog).getByTestId('more-tickets-none')).toHaveTextContent('No gift is free now: every gift of this event is claimed. A new ticket could not be used.');
  });

  it('a ticket exported in another tab is refused, and the list cannot be read again: the page does not say that it was', async () => {
    const user = userEvent.setup();
    const api = open('ACTIVE', { funded: 6, paid: 3 });
    let down = false;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const refuse = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      if (String(input).endsWith('/invites')) return refuse(409, { error: 'ticket_already_exported' });
      if (down && String(input).endsWith('/api/qr/projects/proj_1') && (init?.method ?? 'GET') === 'GET') return refuse(500, {});
      return api(input, init);
    });
    await user.type(await screen.findByTestId('invite-email-input'), 'b@example.com');
    down = true;
    await user.click(screen.getByTestId('invite-send'));
    const words = await screen.findByText(/This ticket was already exported/);
    await waitFor(() => expect(words).toHaveTextContent('The list of tickets could not be refreshed.'), { timeout: 6000 });
    expect(screen.queryByText(/has been refreshed/)).toBeNull();
  }, 10_000);

  it('before the event is active: names the gifts it is set up for', async () => {
    const user = userEvent.setup();
    open('DRAFT', {});
    const dialog = await openDialog(user);
    expect(within(dialog).getByTestId('more-tickets-free')).toHaveTextContent('This event is set up for 2 gifts, and 1 ticket is waiting to be used.');
  });

  it('refuses a number it cannot make beside the field, and keeps the dialog when the server says no', async () => {
    const user = userEvent.setup();
    const api = open('ACTIVE', { funded: 6, paid: 3 }, { reply: { status: 409, body: { error: 'project_ended', message: 'ended' } } });
    const dialog = await openDialog(user);
    const count = within(dialog).getByLabelText('How many new tickets?');
    await user.clear(count);
    await user.type(count, '2001');
    expect(within(dialog).getByText('Enter a whole number from 1 to 2000.')).toBeInTheDocument();
    expect(within(dialog).getByTestId('more-tickets-submit')).toBeDisabled();
    expect(made(api)).toHaveLength(0);
    await user.clear(count);
    await user.type(count, '1{Enter}');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/ended/i);
    expect(screen.queryByTestId('tickets-added')).toBeNull();
  });
});
