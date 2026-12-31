import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { formatDateTime } from '@/lib/formatTime';
import { renderRoute } from '@/test/renderRoute';
import { makeTicket, mockApi } from '@/test/apiMocks';
import { ClaimPassPage } from './ClaimPassPage';
import { QrClaimPage } from './QrClaimPage';

vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: { getState: () => ({ connected: false, publicKey: null, restore: async () => ({ connected: false, publicKey: '' }) }) },
}));

const TICKET_URL = 'GET /api/qr/TICKET1';
const PASS_URL = 'GET /api/qr/passes/tok123';
const renderTicket = () => renderRoute(<QrClaimPage />, { path: '/qr-claim', url: '/qr-claim?code=TICKET1' });
const renderPass = () => renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: '/claim-pass/tok123' });
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const spot = { kind: 'PASS', status: 'ISSUED', amount: '3', assetCode: 'XLM', projectName: 'Volunteer Night', canRedeem: false, windowMessage: 'Redemption opens after event ends.', expiresAt: at(6 * 24 * 60) };

describe('a guest reads which event it was and when (walk 3.2 and 3.3)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('a late guest: that the event ended, its name and when, and where a saved spot is collected', async () => {
    const endedAt = at(-40);
    mockApi({ [TICKET_URL]: { body: makeTicket({ active: false, windowStatus: 'redemption-only', endedAt }) } });
    renderTicket();
    const notice = (await screen.findByRole('heading', { name: 'This event has ended' })).parentElement!;
    expect(notice).toHaveTextContent(`Volunteer Night ended on ${formatDateTime(endedAt)}, so this ticket can no longer be claimed.`);
    expect(notice).toHaveTextContent('If you saved a spot, collect your gift with the link in your email.');
  });

  it('an event the host ended before its time: ended, without a time that is still ahead', async () => {
    mockApi({ [TICKET_URL]: { body: makeTicket({ active: false, windowStatus: 'ended' }) } });
    renderTicket();
    expect((await screen.findByRole('heading', { name: 'This event has ended' })).parentElement).toHaveTextContent('Volunteer Night has ended, so this ticket can no longer be claimed.');
  });

  it('an early guest: when it starts', async () => {
    const startsAt = at(90);
    mockApi({ [TICKET_URL]: { body: makeTicket({ active: false, windowStatus: 'upcoming', startsAt }) } });
    renderTicket();
    expect((await screen.findByRole('heading', { name: 'Not started yet' })).parentElement).toHaveTextContent(`Volunteer Night starts on ${formatDateTime(startsAt)}. Open this ticket again then.`);
  });

  it('an event that is not activated: not open, with its name', async () => {
    mockApi({ [TICKET_URL]: { body: makeTicket({ active: false }) } });
    renderTicket();
    expect((await screen.findByRole('heading', { name: 'Event not open' })).parentElement).toHaveTextContent('Volunteer Night is not open for claims right now.');
  });

  it('a spot just saved: from when and until when', async () => {
    const [opensAt, expiresAt] = [at(50), at(6 * 24 * 60)];
    mockApi({ [TICKET_URL]: { body: makeTicket() }, 'POST /api/qr/passes/issue': { body: { success: true, opensAt, expiresAt } } });
    const user = userEvent.setup();
    renderTicket();
    await user.click(await screen.findByTestId('save-my-spot'));
    await user.type(screen.getByTestId('save-my-spot-email'), 'b@example.com');
    await user.click(screen.getByTestId('save-my-spot-submit'));
    expect(await screen.findByTestId('spot-saved')).toHaveTextContent(`Use the link in that email to claim your 3 XLM from ${formatDateTime(opensAt)}, and before `);
  });

  it('the link of a saved spot: from when, instead of "after event ends"', async () => {
    const opensAt = at(50);
    mockApi({ [PASS_URL]: { body: { ...spot, opensAt } } });
    renderPass();
    expect(await screen.findByTestId('pass-opens')).toHaveTextContent(`You can collect it from ${formatDateTime(opensAt)}. Until then it is held for you.`);
    expect(screen.queryByText('Redemption opens after event ends.')).toBeNull();
  });

  it('a released spot: that the host released it, and at which event', async () => {
    mockApi({ [PASS_URL]: { body: { ...spot, status: 'EXPIRED', endedEarly: true } } });
    renderPass();
    expect((await screen.findByRole('heading', { name: 'Pass ended' })).parentElement).toHaveTextContent('The host of Volunteer Night released the spot you saved, so this link cannot be used any more.');
  });

  it('a held ticket: what to do when it is held for the person looking', async () => {
    mockApi({ [TICKET_URL]: { body: makeTicket({ active: false, status: 'RESERVED', reserved: true }) } });
    renderTicket();
    expect(await screen.findByTestId('ticket-reserved')).toHaveTextContent('If that was you, open the link in your email.');
  });
});
