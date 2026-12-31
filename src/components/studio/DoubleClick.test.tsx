/**
 * Every control that moves money or sends email sends exactly one request when
 * it is clicked twice before the first answer arrives (a double click, a
 * double tap, Enter pressed twice).
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { HOST, makeFunding, makePayout, mockApi, requestsOf } from '@/test/apiMocks';
import { fakeSessionToken } from '@/test/auraFixture';
import type { QrCode } from '@/api/projects.api';
import { ActivateEventButton } from './ActivateEventButton';
import { EndEventButton } from './EndEventButton';
import { InviteForm } from './InviteForm';
import { RefundPanel } from './RefundPanel';
import { SaveMySpot } from '@/components/guest/SaveMySpot';
import { AddRecipientsModal } from '@/components/projects/AddRecipientsModal';

/** Two clicks in one go, before React has re-rendered the button as disabled. */
const clickTwice = (element: HTMLElement) =>
  act(() => {
    element.click();
    element.click();
  });
const sent = (api: ReturnType<typeof mockApi>, key: string) => requestsOf(api).filter((r) => r.key === key);

describe('a double click sends one request', () => {
  beforeEach(() => setSessionToken(fakeSessionToken()));
  afterEach(() => {
    clearSessionToken();
    vi.unstubAllGlobals();
  });

  it('Take back: one refund, and no second Take back while it is on its way', async () => {
    const funding = makeFunding({ required: 9, funded: 9, paid: 3 });
    const refund = makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST });
    const api = mockApi({ 'POST /api/qr/projects/proj_std/refund': { body: { refundAtomic: '60000000', payout: refund, funding } } });
    const onRefunded = vi.fn();
    render(
      <RefundPanel projectId="proj_std" kind="STANDARD" status="ACTIVE" funding={funding} ownerWallet={HOST} payouts={[]} onRefunded={onRefunded} />,
    );
    await userEvent.click(screen.getByTestId('refund-unspent'));
    clickTwice(screen.getByTestId('refund-confirm'));
    await waitFor(() => expect(onRefunded).toHaveBeenCalledTimes(1));
    expect(sent(api, 'POST /api/qr/projects/proj_std/refund')).toHaveLength(1);
    expect(screen.getByTestId('refund-status')).toHaveTextContent('on its way');
    expect(screen.queryByTestId('refund-unspent')).not.toBeInTheDocument();
  });

  it('Send invite: one email', async () => {
    const api = mockApi({ 'POST /api/qr/events/evt_1/invites': { body: { invited: true } } });
    const onSent = vi.fn();
    const codes = [{ id: 'code_2', code: 'TICKET2', status: 'ACTIVE', assignedContact: null }] as QrCode[];
    render(<InviteForm eventId="evt_1" codes={codes} onSent={onSent} />);
    await userEvent.type(screen.getByTestId('invite-email-input'), 'guest@example.test');
    clickTwice(screen.getByTestId('invite-send'));
    await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1));
    expect(sent(api, 'POST /api/qr/events/evt_1/invites')).toEqual([
      { key: 'POST /api/qr/events/evt_1/invites', body: { email: 'guest@example.test', codeId: 'code_2' } },
    ]);
  });

  it('Activate: one activation', async () => {
    const api = mockApi({ 'POST /api/qr/projects/proj_1/activate': { body: { project: { status: 'ACTIVE' } } } });
    const onActivated = vi.fn();
    render(<ActivateEventButton projectId="proj_1" status="FUNDED" funding={makeFunding({ funded: 6 })} onActivated={onActivated} />);
    clickTwice(screen.getByTestId('activate-project'));
    await waitFor(() => expect(onActivated).toHaveBeenCalledTimes(1));
    expect(sent(api, 'POST /api/qr/projects/proj_1/activate')).toHaveLength(1);
  });

  it('End event: one end request', async () => {
    const api = mockApi({ 'POST /api/qr/projects/proj_1/end': { body: { project: { status: 'ENDED' } } } });
    const onEnded = vi.fn();
    render(<EndEventButton projectId="proj_1" onEnded={onEnded} />);
    await userEvent.click(screen.getByTestId('end-event'));
    clickTwice(screen.getByTestId('end-event-confirm'));
    await waitFor(() => expect(onEnded).toHaveBeenCalledTimes(1));
    expect(sent(api, 'POST /api/qr/projects/proj_1/end')).toHaveLength(1);
  });

  it('Save My Spot: one pass, one email', async () => {
    const onSave = vi.fn(() => new Promise<void>(() => {})); // still waiting for the API
    render(<SaveMySpot amount="3" assetCode="XLM" onOpen={vi.fn()} onSave={onSave} />);
    await userEvent.click(screen.getByTestId('save-my-spot'));
    await userEvent.type(screen.getByTestId('save-my-spot-email'), 'b@example.test');
    clickTwice(screen.getByTestId('save-my-spot-submit'));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledWith('b@example.test');
    expect(screen.getByTestId('save-my-spot-submit')).toBeDisabled();
  });

  it('Add recipients: one batch', async () => {
    const api = mockApi({ 'POST /api/recipients/bulk': { body: { created: 1 } } });
    const onAdded = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AddRecipientsModal open projectId="proj_std" existingEmails={[]} suggestedAmount="3" onClose={vi.fn()} onAdded={onAdded} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByTestId('csv-input'));
    await user.paste('name,email,amount\nKim,kim@example.test,3');
    clickTwice(screen.getByTestId('recipients-submit'));
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect(sent(api, 'POST /api/recipients/bulk')).toHaveLength(1);
  });
});
