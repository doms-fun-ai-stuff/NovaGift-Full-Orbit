import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderRoute } from '@/test/renderRoute';
import { GUEST_A, makeTicket, mockApi, requestsOf } from '@/test/apiMocks';
import { QrClaimPage } from './QrClaimPage';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: { getState: () => ({ connected: false, publicKey: null, restore: async () => ({ connected: false, publicKey: '' }) }) },
}));

const TICKET_URL = 'GET /api/qr/TICKET1';
const renderPage = () => renderRoute(<QrClaimPage />, { path: '/qr-claim', url: '/qr-claim?code=TICKET1' });
const none = makeTicket({ giftFree: false });

describe('a ticket for which no gift is free at the moment (walk 1.1)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('says so on opening, before any address: claimed or held, and it can change', async () => {
    mockApi({ [TICKET_URL]: { body: none } });
    renderPage();
    const notice = await screen.findByTestId('ticket-no-gift');
    expect(notice).toHaveTextContent('No gift is free right now');
    expect(notice).toHaveTextContent('Every gift of Volunteer Night is claimed or held at the moment.');
    // Two ways back: the host releases a saved spot, or it runs out. Neither promises this guest anything (review 6, S6).
    expect(notice).toHaveTextContent('Your ticket has not been used. If a held spot is released or runs out while tickets can still be claimed, that gift goes to the first guest who claims it.');
    expect(notice.textContent).not.toMatch(/(already|was) claimed/); // not this ticket
    for (const id of ['wallet-address-input', 'claim-confirm', 'save-my-spot', 'claim-amount']) expect(screen.queryByTestId(id)).toBeNull();
  });

  it('looks again when asked, and opens the gift once one is free', async () => {
    const api = mockApi({ [TICKET_URL]: [{ body: none }, { body: none }, { body: makeTicket({ giftFree: true }) }] });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Look again' }));
    expect(await screen.findByText(/Still none free/)).toHaveAttribute('role', 'status');
    await user.click(screen.getByRole('button', { name: 'Look again' }));
    expect(await screen.findByTestId('wallet-address-input')).toBeInTheDocument();
    expect(requestsOf(api).map((r) => r.key)).toEqual([TICKET_URL, TICKET_URL, TICKET_URL]);
  });

  it.each(['pool_exhausted', 'budget_exhausted'])('the last gift goes while the guest types (%s): the page stops offering it', async (error) => {
    mockApi({ [TICKET_URL]: [{ body: makeTicket({ giftFree: true }) }, { body: none }], 'POST /api/qr/claim': { status: 400, body: { error } } });
    const user = userEvent.setup();
    renderPage();
    await user.type(await screen.findByTestId('wallet-address-input'), GUEST_A);
    await user.click(screen.getByTestId('claim-confirm'));
    expect(await screen.findByTestId('ticket-no-gift')).toBeInTheDocument();
    expect(screen.queryByTestId('claim-confirm')).toBeNull();
  });

  it('the same when the spot cannot be saved any more', async () => {
    mockApi({ [TICKET_URL]: [{ body: makeTicket({ giftFree: true }) }, { body: none }], 'POST /api/qr/passes/issue': { status: 400, body: { error: 'pool_exhausted' } } });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByTestId('save-my-spot'));
    await user.type(screen.getByTestId('save-my-spot-email'), 'b@example.com');
    await user.click(screen.getByTestId('save-my-spot-submit'));
    expect(await screen.findByTestId('ticket-no-gift')).toBeInTheDocument();
  });

  it('a server that does not say, or a closed ticket, changes nothing', async () => {
    mockApi({ [TICKET_URL]: { body: makeTicket() } });
    renderPage();
    expect(await screen.findByTestId('wallet-address-input')).toBeInTheDocument();
    expect(screen.queryByTestId('ticket-no-gift')).toBeNull();
  });
});
