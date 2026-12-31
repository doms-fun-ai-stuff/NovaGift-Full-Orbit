/**
 * Take back sends the amount the sender reviewed.
 *
 * The confirmation fixes the amount it shows when it opens, and the request carries exactly that amount as
 * `expectedRefundAtomic` (whole stroops, a string). When the server answers 409 `refund_amount_changed` nothing
 * was taken back: the panel shows the server's amount and asks again. Nothing is ever sent without a press on
 * the confirmation that shows the amount being sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { HOST, makeFunding, makePayout, mockApi, requestsOf } from '@/test/apiMocks';
import { fakeSessionToken } from '@/test/auraFixture';
import { RefundPanel } from './RefundPanel';

const REFUND = 'POST /api/qr/projects/proj_std/refund';
const refund = (amountAtomic: string) => makePayout({ id: 'job_r', kind: 'REFUND', codeId: null, destination: HOST, amountAtomic });
const ok = (amountAtomic: string) => ({ body: { refundAtomic: amountAtomic, payout: refund(amountAtomic), funding: makeFunding({ required: 9, funded: 9, paid: 3 }) } });
const changed = (currentRefundAtomic: unknown) => ({
  status: 409,
  body: { error: 'refund_amount_changed', currentRefundAtomic, message: 'The amount available to take back has changed. Review it and confirm again.' },
});
/** 9 XLM deposited, 3 paid: 6 XLM can be taken back. */
const six = makeFunding({ required: 9, funded: 9, paid: 3 });
/** Another gift was collected meanwhile: 3 XLM left. */
const three = makeFunding({ required: 9, funded: 9, paid: 6 });
const view = (funding = six, onRefunded = vi.fn()) => (
  <RefundPanel projectId="proj_std" kind="STANDARD" status="ACTIVE" funding={funding} ownerWallet={HOST} payouts={[]} onRefunded={onRefunded} />
);
const sent = (api: ReturnType<typeof mockApi>) => requestsOf(api).filter((r) => r.key === REFUND);

beforeEach(() => setSessionToken(fakeSessionToken()));
afterEach(() => {
  clearSessionToken();
  vi.unstubAllGlobals();
});

describe('Take back sends the amount the sender reviewed', () => {
  it('sends the amount shown in the confirmation, in whole stroops as a string', async () => {
    const api = mockApi({ [REFUND]: ok('60000000') });
    const user = userEvent.setup();
    render(view());
    await user.click(screen.getByTestId('refund-unspent'));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Send 6 XLM back to your wallet');
    await user.click(screen.getByTestId('refund-confirm'));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(sent(api)[0].body).toEqual({ expectedRefundAtomic: '60000000' });
  });

  it('keeps showing and sending the reviewed amount when the page\'s figures refresh while the confirmation is open', async () => {
    const api = mockApi({ [REFUND]: changed('30000000') });
    const user = userEvent.setup();
    const { rerender } = render(view());
    await user.click(screen.getByTestId('refund-unspent'));
    rerender(view(three)); // a background refresh: another gift was collected
    // The confirmation still shows what the sender read when it opened, and that is what a press sends.
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Send 6 XLM back to your wallet');
    expect(screen.getByTestId('refund-confirm')).toHaveTextContent('Send 6 XLM back');
    await user.click(screen.getByTestId('refund-confirm'));
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    expect(sent(api)[0].body).toEqual({ expectedRefundAtomic: '60000000' });
  });

  it('when the amount changed: shows the new amount, says nothing was taken back, and sends nothing until it is confirmed again', async () => {
    const api = mockApi({ [REFUND]: [changed('30000000'), ok('30000000')] });
    const onRefunded = vi.fn();
    const user = userEvent.setup();
    render(view(six, onRefunded));
    await user.click(screen.getByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));

    const notice = await screen.findByTestId('refund-amount-changed');
    expect(notice).toHaveTextContent('The amount you can take back changed while you were reviewing it: it is now 3 XLM, not 6 XLM. Nothing was taken back.');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('Send 3 XLM back to your wallet');
    expect(screen.getByTestId('refund-confirm')).toHaveTextContent('Send 3 XLM back');
    expect(screen.getByTestId('refund-confirm')).toBeEnabled();
    expect(screen.queryByTestId('refund-status'), 'no refund is shown as on its way').toBeNull();
    expect(onRefunded, 'the page reads its figures again').toHaveBeenCalledTimes(1);
    // Nothing is sent by itself with the new amount.
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 30))));
    expect(sent(api)).toHaveLength(1);

    await user.click(screen.getByTestId('refund-confirm'));
    await waitFor(() => expect(sent(api)).toHaveLength(2));
    expect(sent(api)[1].body).toEqual({ expectedRefundAtomic: '30000000' });
    expect(await screen.findByTestId('refund-status')).toHaveTextContent('Refund of 3 XLM: on its way');
    expect(screen.queryByTestId('refund-amount-changed')).toBeNull();
  });

  it('the second confirmation asks for the server\'s amount even when the page\'s own figures have not caught up', async () => {
    const api = mockApi({ [REFUND]: [changed('100000000'), ok('100000000')] });
    const user = userEvent.setup();
    render(view()); // the page still says 6 XLM; the server says 10 XLM (a hold was released)
    await user.click(screen.getByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    expect(await screen.findByTestId('refund-amount-changed')).toHaveTextContent('it is now 10 XLM, not 6 XLM');
    await user.click(screen.getByTestId('refund-confirm'));
    await waitFor(() => expect(sent(api)).toHaveLength(2));
    expect(sent(api)[1].body).toEqual({ expectedRefundAtomic: '100000000' });
  });

  it('can change more than once: each answer is shown and confirmed on its own', async () => {
    const api = mockApi({ [REFUND]: [changed('30000000'), changed('20000000'), ok('20000000')] });
    const user = userEvent.setup();
    render(view());
    await user.click(screen.getByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    expect(await screen.findByTestId('refund-amount-changed')).toHaveTextContent('it is now 3 XLM, not 6 XLM');
    await user.click(screen.getByTestId('refund-confirm'));
    await waitFor(() => expect(screen.getByTestId('refund-amount-changed')).toHaveTextContent('it is now 2 XLM, not 3 XLM'));
    await user.click(screen.getByTestId('refund-confirm'));
    await waitFor(() => expect(sent(api)).toHaveLength(3));
    expect(sent(api).map((r) => r.body.expectedRefundAtomic)).toEqual(['60000000', '30000000', '20000000']);
  });

  it('Cancel after a change takes nothing back', async () => {
    const api = mockApi({ [REFUND]: changed('30000000') });
    const user = userEvent.setup();
    render(view());
    await user.click(screen.getByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    await screen.findByTestId('refund-amount-changed');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByTestId('refund-amount-changed')).toBeNull();
    expect(sent(api)).toHaveLength(1);
  });

  it('a double press on the second confirmation sends one request', async () => {
    const api = mockApi({ [REFUND]: [changed('30000000'), ok('30000000')] });
    const user = userEvent.setup();
    render(view());
    await user.click(screen.getByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    await screen.findByTestId('refund-amount-changed');
    const again = screen.getByTestId('refund-confirm');
    act(() => {
      again.click();
      again.click();
    });
    await screen.findByTestId('refund-status');
    expect(sent(api)).toHaveLength(2);
  });

  it('when nothing is left: says so, offers no confirmation, and reads the figures again', async () => {
    const api = mockApi({ [REFUND]: changed('0') });
    const onRefunded = vi.fn();
    const user = userEvent.setup();
    render(view(six, onRefunded));
    await user.click(screen.getByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    expect(await screen.findByRole('alert')).toHaveTextContent('There is now nothing to take back, so nothing was taken back.');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByTestId('refund-confirm')).toBeNull();
    expect(onRefunded).toHaveBeenCalledTimes(1);
    expect(sent(api)).toHaveLength(1);
  });

  it.each([[undefined], ['abc'], ['-5'], [30000000], ['3.5'], ['']])('an answer without a usable new amount (%j) offers no amount to confirm', async (current) => {
    const api = mockApi({ [REFUND]: changed(current) });
    const onRefunded = vi.fn();
    const user = userEvent.setup();
    render(view(six, onRefunded));
    await user.click(screen.getByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    expect(await screen.findByRole('alert')).toHaveTextContent('The amount you can take back has changed, so nothing was taken back. Check the amount and try again.');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onRefunded).toHaveBeenCalledTimes(1);
    expect(sent(api)).toHaveLength(1);
  });

  it('a server failure without a reason is as unclear: it may have taken the funds back', async () => {
    const api = mockApi({ [REFUND]: { status: 500, body: { error: 'internal_server_error', message: 'Something went wrong on our side. Please try again.' } } });
    const onRefunded = vi.fn();
    const user = userEvent.setup();
    render(view(six, onRefunded));
    await user.click(screen.getByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not confirm whether the funds were taken back. Check for a new refund before trying again.');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onRefunded).toHaveBeenCalledTimes(1);
    expect(sent(api)).toHaveLength(1);
  });

  it('an unclear answer (the connection dropped) closes the confirmation and asks the page once to read its figures again', async () => {
    const onRefunded = vi.fn();
    const fetchMock = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(view(six, onRefunded));
    await user.click(screen.getByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not confirm whether the funds were taken back. Check for a new refund before trying again.');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(onRefunded).toHaveBeenCalledTimes(1);
  });
});

// Independent frontend review, P6: the page reuses this panel when the host goes from one project straight to
// another (sidebar search), and both can have the same amount to take back.
describe('a confirmation belongs to the project it was opened for (review P6)', () => {
  const panelFor = (projectId: string) => (
    <RefundPanel projectId={projectId} kind="STANDARD" status="ACTIVE" funding={six} ownerWallet={HOST} payouts={[]} onRefunded={vi.fn()} />
  );

  it("a confirmation opened for project A is gone on project B, and B's own press sends B's request only after B's own review", async () => {
    const OTHER = 'POST /api/qr/projects/proj_other/refund';
    const api = mockApi({ [REFUND]: ok('60000000'), [OTHER]: ok('60000000') });
    const user = userEvent.setup();
    const { rerender } = render(panelFor('proj_std'));
    await user.click(screen.getByTestId('refund-unspent'));
    expect(screen.getByTestId('refund-confirm')).toBeInTheDocument(); // reviewing A's 6 XLM
    rerender(panelFor('proj_other')); // straight to project B, which also has 6 XLM to take back
    expect(screen.queryByTestId('refund-confirm'), "A's open confirmation must not become a button that refunds B").not.toBeInTheDocument();
    expect(requestsOf(api).filter((r) => r.key === REFUND || r.key === OTHER)).toEqual([]);
    await user.click(screen.getByTestId('refund-unspent'));
    await user.click(screen.getByTestId('refund-confirm'));
    await waitFor(() => expect(requestsOf(api).filter((r) => r.key === OTHER)).toHaveLength(1));
    expect(sent(api)).toHaveLength(0);
  });
});
