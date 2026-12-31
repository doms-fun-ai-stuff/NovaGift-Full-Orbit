import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { QrCode } from '@/api/projects.api';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { messageForError } from '@/api/errorMessages';
import { noGiftWords } from '@/lib/giftsFree';
import { useTicketLock, type TicketLock } from '@/lib/ticketLock';
import { InviteForm } from './InviteForm';

const INVITES = 'POST /api/qr/events/evt_1/invites';
const codes: QrCode[] = [
  { id: 'code_1', code: 'TICKET1', status: 'ACTIVE', assignedContact: 'a@example.com' },
  { id: 'code_2', code: 'TICKET2', status: 'ACTIVE', assignedContact: null },
  { id: 'code_3', code: 'TICKET3', status: 'USED' },
];

describe('InviteForm', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('emails the chosen ticket, defaulting to one nobody was invited to', async () => {
    const api = mockApi({ [INVITES]: { body: { invited: true } } });
    const onSent = vi.fn();
    const user = userEvent.setup();
    render(<InviteForm eventId="evt_1" codes={codes} onSent={onSent} />);

    expect(screen.getByTestId('invite-send')).toBeDisabled();
    expect(screen.queryByRole('option', { name: /TICKET3/ })).not.toBeInTheDocument();
    // TICKET1 was already emailed to a@example.com: one ticket goes to one guest only.
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['TICKET2']);
    await user.type(screen.getByTestId('invite-email-input'), 'b@example.com');
    await user.click(screen.getByTestId('invite-send'));

    expect(await screen.findByRole('status')).toHaveTextContent('Invitation for ticket TICKET2 sent to b@example.com.');
    expect(requestsOf(api)[0].body).toEqual({ email: 'b@example.com', codeId: 'code_2' });
    // The page is told which ticket went to whom, so it can take it out of the shareable set at once.
    expect(onSent).toHaveBeenCalledWith({ codeId: 'code_2', email: 'b@example.com' });
  });

  describe('a second ticket to an address that was already asked to get one', () => {
    const SAID = 'This address is already listed on another ticket for this event. Send this one only if you intend another gift.';
    const free: QrCode = { id: 'code_2', code: 'TICKET2', status: 'ACTIVE', assignedContact: null };
    const said = () => screen.queryByTestId('invite-second-ticket');

    it.each(['ACTIVE', 'USED', 'RESERVED', 'EXPIRED'] as const)('is said, whatever became of the first (%s), and is left to the host', async (status) => {
      const api = mockApi({ [INVITES]: { body: { invited: true } } });
      const user = userEvent.setup();
      render(<InviteForm eventId="evt_1" codes={[{ id: 'code_1', code: 'TICKET1', status, assignedContact: 'Guest@Example.com' }, free]} onSent={vi.fn()} />);
      const field = screen.getByTestId('invite-email-input');
      await user.type(field, 'other@example.com');
      expect(said()).toBeNull();
      await user.clear(field);
      await user.type(field, ' guest@EXAMPLE.com');
      expect(said()?.textContent).toBe(SAID);
      await user.click(screen.getByTestId('invite-send'));
      await waitFor(() => expect(requestsOf(api)).toHaveLength(1));
      expect(requestsOf(api)[0].body).toMatchObject({ codeId: 'code_2' });
    });

    it.each([[false], [true]])('stands beside "no gift is free" and promises none (some are held: %s)', async (held) => {
      const user = userEvent.setup();
      render(<InviteForm eventId="evt_1" codes={codes} onSent={vi.fn()} noGift={noGiftWords(held)} />);
      await user.type(screen.getByTestId('invite-email-input'), 'a@example.com');
      expect(screen.getByTestId('invite-no-gift')).toBeVisible();
      expect(said()?.textContent).toBe(SAID);
    });

    it('appears in a place that was there before, so that a screen reader hears it', async () => {
      const user = userEvent.setup();
      const { container } = render(<InviteForm eventId="evt_1" codes={codes} onSent={vi.fn()} />);
      const live = container.querySelector('[aria-live="polite"]');
      expect(live).toBeEmptyDOMElement();
      await user.type(screen.getByTestId('invite-email-input'), 'a@example.com');
      expect(live).toContainElement(said());
    });
  });

  it('explains a refused invitation', async () => {
    mockApi({ [INVITES]: { status: 409, body: { error: 'code_reserved' } } });
    const user = userEvent.setup();
    render(<InviteForm eventId="evt_1" codes={codes} onSent={vi.fn()} />);
    await user.type(screen.getByTestId('invite-email-input'), 'b@example.com');
    await user.click(screen.getByTestId('invite-send'));
    expect(await screen.findByRole('alert')).toHaveTextContent(/held for a guest who saved their spot/);
  });

  const exportedAt = '2026-12-20T10:00:00Z';
  const handedOut = (id: string, code: string, over: Partial<QrCode> = {}): QrCode => ({ id, code, status: 'ACTIVE', assignedContact: null, exportedAt, ...over });

  it('a confirmation is for the ticket it was given for: when that one is gone, no other exported ticket is sent in its place', async () => {
    const api = mockApi({ [INVITES]: { body: { invited: true } } });
    const user = userEvent.setup();
    const [a, b] = [handedOut('code_a', 'TICKETA'), handedOut('code_b', 'TICKETB')];
    const view = render(<InviteForm eventId="evt_1" codes={[a, b]} onSent={vi.fn()} />);
    await user.click(screen.getByTestId('invite-allow-exported'));
    expect(screen.getByTestId('invite-ticket-select')).toHaveValue('code_a');
    await user.type(screen.getByTestId('invite-email-input'), 'b@example.com');
    expect(screen.getByTestId('invite-send')).toBeEnabled();
    // Another tab emails ticket A; this page reads its tickets again.
    view.rerender(<InviteForm eventId="evt_1" codes={[{ ...a, assignedContact: 'someone@example.com' }, b]} onSent={vi.fn()} />);
    expect(screen.getByTestId('invite-send')).toBeDisabled();
    expect(screen.getByTestId('invite-allow-exported')).not.toBeChecked();
    await user.click(screen.getByTestId('invite-send'));
    expect(requestsOf(api)).toEqual([]);
    // Confirmed anew, for the ticket that is shown now, it can be sent; the address is still there.
    await user.click(screen.getByTestId('invite-allow-exported'));
    expect(screen.getByTestId('invite-ticket-select')).toHaveValue('code_b');
    await user.click(screen.getByTestId('invite-send'));
    await waitFor(() => expect(requestsOf(api).map((r) => r.body)).toEqual([{ email: 'b@example.com', codeId: 'code_b', allowExported: true }]));
  });

  it('another exported ticket chosen after the tick: the page says why it cannot be sent yet, and a new tick sends that one', async () => {
    const api = mockApi({ [INVITES]: { body: { invited: true } } });
    const user = userEvent.setup();
    render(<InviteForm eventId="evt_1" codes={[handedOut('code_a', 'TICKETA'), handedOut('code_b', 'TICKETB')]} onSent={vi.fn()} />);
    await user.click(screen.getByTestId('invite-allow-exported'));
    expect(screen.queryByTestId('invite-needs-yes')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByTestId('invite-ticket-select'), 'code_b');
    await user.type(screen.getByTestId('invite-email-input'), 'b@example.com');
    expect(screen.getByTestId('invite-send')).toBeDisabled();
    expect(screen.getByTestId('invite-needs-yes')).toHaveTextContent(
      'Ticket TICKETB was already exported. If you have not given it to anyone, tick the box above to send it.',
    );
    await user.click(screen.getByTestId('invite-allow-exported'));
    expect(screen.getByTestId('invite-ticket-select')).toHaveValue('code_b');
    expect(screen.queryByTestId('invite-needs-yes')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('invite-send'));
    await waitFor(() => expect(requestsOf(api).map((r) => r.body)).toEqual([{ email: 'b@example.com', codeId: 'code_b', allowExported: true }]));
  });

  it('a ticket exported meanwhile: says whether the list was read again, and does not offer that ticket as a free one', async () => {
    mockApi({ [INVITES]: { status: 409, body: { error: 'ticket_already_exported' } } });
    const user = userEvent.setup();
    const two: QrCode[] = [codes[1], { ...codes[1], id: 'code_9', code: 'TICKET9' }];
    const onStale = vi.fn(async () => false);
    render(<InviteForm eventId="evt_1" codes={two} onSent={vi.fn()} onStale={onStale} />);
    await user.type(screen.getByTestId('invite-email-input'), 'b@example.com');
    await user.click(screen.getByTestId('invite-send'));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This ticket was already exported');
    expect(alert).toHaveTextContent('The list of tickets could not be refreshed. Reload the page before you email another one.');
    expect(alert).not.toHaveTextContent('has been refreshed');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['TICKET9']);
    expect(screen.getByTestId('invite-exported-note')).toHaveTextContent('Some tickets were already exported');
  });

  it('before any ticket exists, says to make them first, not that they were all sent', () => {
    render(<InviteForm eventId="evt_1" codes={[]} onSent={vi.fn()} />);
    expect(screen.getByTestId('invite-none-left').textContent).toBe('There are no tickets to email yet. Choose Generate Codes first.');
    expect(screen.getByTestId('invite-send')).toBeDisabled();
  });

  it('before any ticket exists and with no gift free, also says that a new ticket could not be used', () => {
    render(<InviteForm eventId="evt_1" codes={[]} onSent={vi.fn()} noGift={noGiftWords(false)} />);
    expect(screen.getByTestId('invite-none-left').textContent).toBe(
      'There are no tickets to email yet. Choose Generate Codes first. No gift is free now: every gift of this event is claimed. A new ticket could not be used.',
    );
  });

  it('once every ticket has been invited, offers none, says so and disables sending', async () => {
    const api = mockApi({});
    const user = userEvent.setup();
    const allTaken: QrCode[] = [
      { id: 'code_1', code: 'TICKET1', status: 'ACTIVE', assignedContact: 'a@example.com' },
      { id: 'code_2', code: 'TICKET2', status: 'RESERVED', assignedContact: 'b@example.com' },
      { id: 'code_3', code: 'TICKET3', status: 'USED' },
    ];
    render(<InviteForm eventId="evt_1" codes={allTaken} onSent={vi.fn()} />);
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    expect(screen.getByTestId('invite-none-left')).toHaveTextContent('Every ticket has already been emailed to a guest, used or held for a saved spot, so none is left to send.');
    expect(screen.getByTestId('invite-send')).toBeDisabled();
    await user.click(screen.getByTestId('invite-send'));
    expect(requestsOf(api)).toEqual([]);
  });

  it('shows the message the API error carries when the server refuses a second guest for a ticket', async () => {
    const serverMessage = 'This ticket was already emailed to another guest.';
    mockApi({ [INVITES]: { status: 409, body: { error: 'ticket_already_invited', message: serverMessage } } });
    const user = userEvent.setup();
    render(<InviteForm eventId="evt_1" codes={codes} onSent={vi.fn()} />);
    await user.type(screen.getByTestId('invite-email-input'), 'c@example.com');
    await user.click(screen.getByTestId('invite-send'));
    expect(await screen.findByRole('alert')).toHaveTextContent(messageForError('ticket_already_invited', 409, serverMessage));
  });

  it('says why Send is disabled when the email is not a full address (bug bash m9)', async () => {
    mockApi({});
    const user = userEvent.setup();
    render(<InviteForm eventId="evt_1" codes={codes} onSent={vi.fn()} />);
    await user.type(screen.getByTestId('invite-email-input'), 'guest');
    expect(screen.queryByTestId('invite-email-hint')).toBeNull(); // still typing
    await user.type(screen.getByTestId('invite-email-input'), '@example');
    expect(screen.getByTestId('invite-email-hint')).toHaveTextContent('Enter a full email address, such as guest@example.com.');
    expect(screen.getByTestId('invite-send')).toBeDisabled();
    await user.type(screen.getByTestId('invite-email-input'), '.com');
    expect(screen.queryByTestId('invite-email-hint')).toBeNull();
    expect(screen.getByTestId('invite-send')).toBeEnabled();
  });
});

// Round 3, defect 3: a ticket exported as a file may already be in someone's hands.
describe('InviteForm and exported tickets', () => {
  afterEach(() => vi.unstubAllGlobals());
  const AT = '2026-12-20T10:00:00.000Z';

  it('offers only free tickets: never one already exported, while a free one exists', () => {
    mockApi({});
    const list: QrCode[] = [
      { id: 'code_1', code: 'TICKET1', status: 'ACTIVE', exportedAt: AT },
      { id: 'code_2', code: 'TICKET2', status: 'ACTIVE', exportedAt: null },
    ];
    render(<InviteForm eventId="evt_1" codes={list} onSent={vi.fn()} />);
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['TICKET2']);
    // Review round 4 (E): the confirmation is shown, unticked; the exported ticket is not offered without it.
    expect(screen.getByTestId('invite-allow-exported')).not.toBeChecked();
  });

  it('when only exported tickets are left, says so and offers them only after the explicit checkbox; then sends allowExported', async () => {
    const api = mockApi({ [INVITES]: { body: { invited: true } } });
    const onSent = vi.fn();
    const user = userEvent.setup();
    const list: QrCode[] = [
      { id: 'code_1', code: 'TICKET1', status: 'ACTIVE', assignedContact: 'a@example.com' },
      { id: 'code_2', code: 'TICKET2', status: 'ACTIVE', exportedAt: AT },
    ];
    render(<InviteForm eventId="evt_1" codes={list} onSent={onSent} />);
    expect(screen.getByTestId('invite-only-exported')).toHaveTextContent(
      "Every ticket left was already exported (downloaded or in a CSV), so it may already be in someone's hands.",
    );
    expect(screen.queryByTestId('invite-none-left')).not.toBeInTheDocument();
    expect(screen.queryByRole('option')).not.toBeInTheDocument();
    expect(screen.queryByTestId('invite-email-input')).not.toBeInTheDocument();
    expect(screen.getByTestId('invite-send')).toBeDisabled();
    await user.click(screen.getByTestId('invite-send'));
    expect(requestsOf(api)).toEqual([]);

    await user.click(screen.getByLabelText('Email a ticket I already exported. I have not given it to anyone.'));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['TICKET2']);
    await user.type(screen.getByTestId('invite-email-input'), 'b@example.com');
    await user.click(screen.getByTestId('invite-send'));
    expect(await screen.findByRole('status')).toHaveTextContent('Invitation for ticket TICKET2 sent to b@example.com.');
    expect(requestsOf(api)[0].body).toEqual({ email: 'b@example.com', codeId: 'code_2', allowExported: true });
    expect(onSent).toHaveBeenCalledWith({ codeId: 'code_2', email: 'b@example.com' });
  });

  it('a free ticket is sent without allowExported', async () => {
    const api = mockApi({ [INVITES]: { body: { invited: true } } });
    const user = userEvent.setup();
    render(<InviteForm eventId="evt_1" codes={[{ id: 'code_2', code: 'TICKET2', status: 'ACTIVE', exportedAt: null }]} onSent={vi.fn()} />);
    await user.type(screen.getByTestId('invite-email-input'), 'b@example.com');
    await user.click(screen.getByTestId('invite-send'));
    await screen.findByRole('status');
    expect(requestsOf(api)[0].body).toEqual({ email: 'b@example.com', codeId: 'code_2' });
  });

  it('a ticket exported meanwhile (another tab) is refused: the form explains it and asks for the ticket list again', async () => {
    mockApi({
      [INVITES]: {
        status: 409,
        body: { error: 'ticket_already_exported', message: "This ticket was already exported, so it may be in someone else's hands" },
      },
    });
    const onStale = vi.fn(async () => true);
    const onSent = vi.fn();
    const user = userEvent.setup();
    render(<InviteForm eventId="evt_1" codes={[{ id: 'code_2', code: 'TICKET2', status: 'ACTIVE', exportedAt: null }]} onSent={onSent} onStale={onStale} />);
    await user.type(screen.getByTestId('invite-email-input'), 'b@example.com');
    await user.click(screen.getByTestId('invite-send'));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "This ticket was already exported (downloaded or in a CSV), so it may already be in someone else's hands. The list of tickets has been refreshed.",
    );
    expect(onStale).toHaveBeenCalledTimes(1);
    expect(onSent).not.toHaveBeenCalled();
  });

  it('shares one busy state with the exports: no invite is sent while an export holds the tickets', async () => {
    const api = mockApi({ [INVITES]: { body: { invited: true } } });
    const user = userEvent.setup();
    let lock!: TicketLock;
    function WithLock() {
      lock = useTicketLock();
      return <InviteForm eventId="evt_1" codes={[{ id: 'code_2', code: 'TICKET2', status: 'ACTIVE' }]} onSent={vi.fn()} lock={lock} />;
    }
    render(<WithLock />);
    await user.type(screen.getByTestId('invite-email-input'), 'b@example.com');
    act(() => void lock.acquire('export'));
    expect(screen.getByTestId('invite-send')).toBeDisabled();
    fireEvent.submit(screen.getByTestId('invite-send').closest('form')!);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(requestsOf(api)).toEqual([]);
    act(() => lock.release());
    await user.click(screen.getByTestId('invite-send'));
    await screen.findByRole('status');
    expect(requestsOf(api)).toHaveLength(1);
  });
});

// Review round 4, item E: the one ticket the host downloaded can be emailed while others are still free.
describe('InviteForm: an exported ticket while free ones are left (review round 4, E)', () => {
  afterEach(() => vi.unstubAllGlobals());
  const AT = '2026-12-20T10:00:00.000Z';
  const list: QrCode[] = [
    { id: 'code_1', code: 'TICKET1', status: 'ACTIVE', exportedAt: AT },
    { id: 'code_2', code: 'TICKET2', status: 'ACTIVE', exportedAt: null },
    { id: 'code_3', code: 'TICKET3', status: 'ACTIVE', assignedContact: 'c@example.com', exportedAt: AT },
  ];

  it('shows the confirmation whenever an exported ticket is otherwise free; ticked, offers it after the free ones', async () => {
    mockApi({});
    const user = userEvent.setup();
    render(<InviteForm eventId="evt_1" codes={list} onSent={vi.fn()} />);
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['TICKET2']);
    expect(screen.getByTestId('invite-exported-note')).toHaveTextContent(
      "Some tickets were already exported (downloaded or in a CSV), so they may already be in someone's hands. They are offered only if you confirm below.",
    );
    await user.click(screen.getByLabelText('Email a ticket I already exported. I have not given it to anyone.'));
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['TICKET2', 'TICKET1']);
  });

  it('sends allowExported only for an exported ticket', async () => {
    const api = mockApi({ [INVITES]: { body: { invited: true } } });
    const user = userEvent.setup();
    render(<InviteForm eventId="evt_1" codes={list} onSent={vi.fn()} />);
    await user.click(screen.getByLabelText('Email a ticket I already exported. I have not given it to anyone.'));
    await user.type(screen.getByTestId('invite-email-input'), 'b@example.com');
    await user.click(screen.getByTestId('invite-send')); // TICKET2, the free one, comes first
    await screen.findByRole('status');
    // Each exported ticket needs its own confirmation (review round 5, item 4).
    await user.click(screen.getByLabelText('Email a ticket I already exported. I have not given it to anyone.'));
    await user.selectOptions(screen.getByTestId('invite-ticket-select'), 'code_1');
    await user.type(screen.getByTestId('invite-email-input'), 'a@example.com');
    await user.click(screen.getByTestId('invite-send'));
    await waitFor(() => expect(requestsOf(api)).toHaveLength(2));
    expect(requestsOf(api).map((r) => r.body)).toEqual([
      { email: 'b@example.com', codeId: 'code_2' },
      { email: 'a@example.com', codeId: 'code_1', allowExported: true },
    ]);
  });
});

// Review round 5, item 4: each exported ticket needs its own confirmation.
describe('InviteForm: one confirmation per exported ticket (review round 5, item 4)', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('unticks the confirmation after each successful send', async () => {
    mockApi({ [INVITES]: { body: { invited: true } } });
    const user = userEvent.setup();
    const AT = '2026-12-20T10:00:00.000Z';
    const list: QrCode[] = [
      { id: 'code_1', code: 'TICKET1', status: 'ACTIVE', exportedAt: AT },
      { id: 'code_2', code: 'TICKET2', status: 'ACTIVE', exportedAt: AT },
      { id: 'code_3', code: 'TICKET3', status: 'ACTIVE', exportedAt: null },
    ];
    render(<InviteForm eventId="evt_1" codes={list} onSent={vi.fn()} />);
    const box = screen.getByLabelText('Email a ticket I already exported. I have not given it to anyone.');
    await user.click(box);
    await user.selectOptions(screen.getByTestId('invite-ticket-select'), 'code_1');
    await user.type(screen.getByTestId('invite-email-input'), 'a@example.com');
    await user.click(screen.getByTestId('invite-send'));
    await screen.findByRole('status');
    expect(screen.getByLabelText('Email a ticket I already exported. I have not given it to anyone.')).not.toBeChecked();
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['TICKET3']);
  });

  const AT = '2026-12-20T10:00:00.000Z';
  const box = () => screen.getByLabelText('Email a ticket I already exported. I have not given it to anyone.');
  const offered = () => screen.queryAllByRole('option').map((o) => o.textContent);
  const three = (exportedAt: string | null): QrCode[] => [
    { id: 'code_1', code: 'TICKET1', status: 'ACTIVE', exportedAt: AT },
    { id: 'code_2', code: 'TICKET2', status: 'ACTIVE', exportedAt: AT },
    { id: 'code_3', code: 'TICKET3', status: 'ACTIVE', exportedAt },
  ];

  it('another exported ticket chosen in the list wants its own confirmation', async () => {
    const api = mockApi({ [INVITES]: { body: { invited: true } } });
    const user = userEvent.setup();
    render(<InviteForm eventId="evt_1" codes={three(null)} onSent={vi.fn()} />);
    await user.click(box());
    await user.type(screen.getByTestId('invite-email-input'), 'a@example.com');
    await user.selectOptions(screen.getByTestId('invite-ticket-select'), 'code_1');
    expect(box()).toBeChecked();
    await user.selectOptions(screen.getByTestId('invite-ticket-select'), 'code_2');
    expect(box()).not.toBeChecked();
    expect(screen.getByTestId('invite-send')).toBeDisabled();
    expect(offered()).toEqual(['TICKET3', 'TICKET1', 'TICKET2']);
    await user.click(box());
    expect(screen.getByTestId('invite-ticket-select')).toHaveValue('code_2');
    await user.click(screen.getByTestId('invite-send'));
    await screen.findByRole('status');
    expect(requestsOf(api).map((r) => r.body)).toEqual([{ email: 'a@example.com', codeId: 'code_2', allowExported: true }]);
  });

  it('a free ticket that was exported meanwhile does not inherit a confirmation', async () => {
    const api = mockApi({ [INVITES]: { body: { invited: true } } });
    const user = userEvent.setup();
    const { rerender } = render(<InviteForm eventId="evt_1" codes={three(null)} onSent={vi.fn()} />);
    await user.click(box());
    await user.type(screen.getByTestId('invite-email-input'), 'a@example.com');
    expect(screen.getByTestId('invite-ticket-select')).toHaveValue('code_3');
    expect(screen.getByTestId('invite-send')).toBeEnabled();
    rerender(<InviteForm eventId="evt_1" codes={three(AT)} onSent={vi.fn()} />);
    expect(box()).not.toBeChecked();
    expect(screen.getByTestId('invite-send')).toBeDisabled();
    expect(requestsOf(api)).toEqual([]);
  });

  it('every ticket the server refused counts as exported, not only the last one', async () => {
    mockApi({ [INVITES]: { status: 409, body: { error: 'ticket_already_exported', message: 'exported' } } });
    const user = userEvent.setup();
    const free = ['3', '4'].map((n) => ({ id: `code_${n}`, code: `TICKET${n}`, status: 'ACTIVE' as const, exportedAt: null }));
    render(<InviteForm eventId="evt_1" codes={free} onSent={vi.fn()} onStale={async () => false} />);
    await user.type(screen.getByTestId('invite-email-input'), 'a@example.com');
    await user.click(screen.getByTestId('invite-send'));
    await waitFor(() => expect(offered()).toEqual(['TICKET4']));
    await waitFor(() => expect(screen.getByTestId('invite-send')).toBeEnabled());
    await user.click(screen.getByTestId('invite-send'));
    await waitFor(() => expect(offered()).toEqual([]));
    expect(screen.getByTestId('invite-only-exported')).toBeInTheDocument();
  });
});

// The server takes the ticket before it answers: when the answer is lost, the guest may have it.
describe('InviteForm: an invitation whose answer was lost', () => {
  afterEach(() => vi.unstubAllGlobals());
  const lost = () => {
    throw new TypeError('Failed to fetch');
  };
  const two = (assignedContact: string | null): QrCode[] => [
    { id: 'code_1', code: 'TICKET1', status: 'ACTIVE', exportedAt: null, assignedContact },
    { id: 'code_2', code: 'TICKET2', status: 'ACTIVE', exportedAt: null },
  ];
  const sentOnce = async (answers: unknown[]) => {
    const api = mockApi({ [INVITES]: answers as Parameters<typeof mockApi>[0][string] });
    const user = userEvent.setup();
    const view = render(<InviteForm eventId="evt_1" codes={two(null)} onSent={vi.fn()} />);
    await user.type(screen.getByTestId('invite-email-input'), 'A@example.com');
    await user.click(screen.getByTestId('invite-send'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Ticket TICKET1 may have been emailed all the same.');
    return { user, codes: () => requestsOf(api).map((r) => r.body.codeId), again: (list: QrCode[]) => view.rerender(<InviteForm eventId="evt_1" codes={list} onSent={vi.fn()} />) };
  };

  it('is not made up for with a second ticket: the fresh list shows it was sent, and that is said', async () => {
    const { user, codes, again } = await sentOnce([lost, { body: { invited: true } }]);
    again(two('a@example.com'));
    expect(await screen.findByRole('status')).toHaveTextContent('Invitation for ticket TICKET1 sent to a@example.com.');
    expect(screen.getByTestId('invite-email-input')).toHaveValue('');
    await user.click(screen.getByTestId('invite-send'));
    expect(codes()).toEqual(['code_1']);
  });

  it('when that ticket went elsewhere, the guest is not given another one by itself', async () => {
    const { user, codes, again } = await sentOnce([lost, { body: { invited: true } }]);
    again(two('someone@example.com'));
    expect(await screen.findByText('Ticket TICKET1 is no longer free. Look for it in the list of tickets before you email this guest again.')).toBeInTheDocument();
    expect(screen.getByTestId('invite-email-input')).toHaveValue('');
    await user.click(screen.getByTestId('invite-send'));
    expect(codes()).toEqual(['code_1']);
  });

  // 408: a server or a proxy that gave up waiting. The invitation may have gone out all the same.
  it.each([500, 408])('the same ticket can be sent to the same address again; another ticket can not (HTTP %i)', async (status) => {
    const { user, codes } = await sentOnce([{ status, body: { error: 'internal' } }, { body: { invited: true } }]);
    await user.selectOptions(screen.getByTestId('invite-ticket-select'), 'code_2');
    expect(screen.getByTestId('invite-send')).toBeDisabled();
    expect(screen.getByTestId('invite-unsure')).toHaveTextContent('Ticket TICKET1 may already have been emailed to this address. Choose that ticket to send it again, or reload the page.');
    await user.selectOptions(screen.getByTestId('invite-ticket-select'), 'code_1');
    await user.click(screen.getByTestId('invite-send'));
    expect(await screen.findByRole('status')).toHaveTextContent('Invitation for ticket TICKET1 sent to A@example.com.');
    expect(codes()).toEqual(['code_1', 'code_1']);
  });

  it('while it is being sent, ticket, confirmation and address stay what was sent', async () => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const api = mockApi({ [INVITES]: { body: { invited: true } } });
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      await held;
      return api(input, init);
    });
    const user = userEvent.setup();
    const list: QrCode[] = [...two(null), { id: 'code_3', code: 'TICKET3', status: 'ACTIVE', exportedAt: '2026-12-20T10:00:00.000Z' }];
    render(<InviteForm eventId="evt_1" codes={list} onSent={vi.fn()} />);
    const typed = screen.getByTestId('invite-email-input');
    await user.type(typed, 'a@example.com');
    await user.keyboard('{Enter}');
    expect(await screen.findByText('Sending…')).toBeInTheDocument();
    await user.type(typed, 'b');
    expect(typed).toHaveValue('a@example.com');
    expect(typed).toHaveFocus();
    expect(screen.getByTestId('invite-ticket-select')).toBeDisabled();
    expect(screen.getByTestId('invite-allow-exported')).toBeDisabled();
    act(() => answer());
    expect(await screen.findByRole('status')).toHaveTextContent('Invitation for ticket TICKET1 sent to a@example.com.');
    expect(screen.getByTestId('invite-ticket-select')).toBeEnabled();
  });

  const refusedWith = (status: number, error: string) => ({ status, body: { error, message: error } });
  it.each([
    ['another guest is refused that ticket: the first one has it', 'b@example.com', refusedWith(409, 'ticket_already_invited')],
    ['the answer for another guest is lost as well', 'b@example.com', lost],
    ['the same guest has used it already', 'a@example.com', refusedWith(409, 'code_used')],
    ['the second try came too soon', 'a@example.com', refusedWith(429, 'rate_limited')],
  ])('stays open when a second try is refused: %s', async (_, second, answer) => {
    const { user, codes } = await sentOnce([lost, answer]);
    const typed = screen.getByTestId('invite-email-input');
    await user.clear(typed);
    await user.type(typed, second);
    await user.click(screen.getByTestId('invite-send'));
    await waitFor(() => expect(codes()).toEqual(['code_1', 'code_1']));
    await user.clear(typed);
    await user.type(typed, 'a@example.com');
    await user.selectOptions(screen.getByTestId('invite-ticket-select'), 'code_2');
    expect(screen.getByTestId('invite-send')).toBeDisabled();
    expect(screen.getByTestId('invite-unsure')).toBeInTheDocument();
  });

  it.each(['ticket_already_invited', 'ticket_already_exported'])('is over when the server says that the ticket went elsewhere: %s', async (error) => {
    const { user, codes } = await sentOnce([lost, refusedWith(409, error), { body: { invited: true } }]);
    await user.click(screen.getByTestId('invite-send'));
    await waitFor(() => expect(codes()).toHaveLength(2));
    await user.selectOptions(screen.getByTestId('invite-ticket-select'), 'code_2');
    await waitFor(() => expect(screen.getByTestId('invite-send')).toBeEnabled());
    await user.click(screen.getByTestId('invite-send'));
    expect(await screen.findByText('Invitation for ticket TICKET2 sent to A@example.com.')).toBeInTheDocument();
    expect(codes()).toEqual(['code_1', 'code_1', 'code_2']);
  });

  it('another guest is not held up by it', async () => {
    const { user, codes, again } = await sentOnce([lost, { body: { invited: true } }]);
    await user.clear(screen.getByTestId('invite-email-input'));
    await user.type(screen.getByTestId('invite-email-input'), 'b@example.com');
    again(two('a@example.com'));
    await screen.findByText('Invitation for ticket TICKET1 sent to a@example.com.');
    expect(screen.getByTestId('invite-email-input')).toHaveValue('b@example.com');
    await user.click(screen.getByTestId('invite-send'));
    expect(await screen.findByText('Invitation for ticket TICKET2 sent to b@example.com.')).toBeInTheDocument();
    expect(codes()).toEqual(['code_1', 'code_2']);
  });
});
