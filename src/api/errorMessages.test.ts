import { describe, it, expect, vi, afterEach } from 'vitest';
import { mockApi } from '@/test/apiMocks';
import { claimTicket, redeemPass } from './guest.api';
import { sendTicketInvite } from './funding.api';
import { messageForError } from './errorMessages';

const GUEST = 'GAGDBQADRAQIMTQNAKTFBFCJ7PD2F4ELRBTACGN5BRHB4EWQDKGHQ2BS';

describe('error messages', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows only the claim-specific wait and preserves ordinary throttling messages', async () => {
    const message = 'Too many claim attempts on this network. Try again in 28 seconds.';
    mockApi({ 'POST /api/qr/claim': { status: 429, body: { error: 'claim_rate_limited', message } } });
    await expect(claimTicket('TICKET1', GUEST)).rejects.toMatchObject({ status: 429, code: 'claim_rate_limited', message });
    const generic = 'Too many requests right now. Others on the same internet connection may count too. Wait a minute, then try again.';
    expect(messageForError('rate_limited', 429, message)).toBe(generic);
    expect(messageForError(undefined, 429, message)).toBe(generic);
    expect(messageForError('claim_rate_limited', 429)).toBe(generic);
    expect(messageForError('rate_limited', 400, message)).toBe(generic);
    expect(messageForError('rate_limited', 429, message, {}, Date.now() + 50_000)).toBe(generic);
    expect(messageForError('rate_limited', 429, message, {}, Date.now() + 290_000)).toContain('Wait 5 minutes, then try again.');
  });

  it('words an invite refused because the event ended (409 project_ended)', async () => {
    mockApi({ 'POST /api/qr/events/evt_1/invites': { status: 409, body: { error: 'project_ended', message: 'Project has ended' } } });
    await expect(sendTicketInvite('evt_1', { codeId: 'code_2', email: 'a@example.test' } as Parameters<typeof sendTicketInvite>[1])).rejects.toThrow(
      'This event has ended, so it cannot be activated again and no more tickets can be generated or emailed.',
    );
  });

  it('says a gift was already collected when a revoke or resend comes too late', () => {
    expect(messageForError('pass_redeemed', 400)).toBe('This gift was already collected, so it can no longer be revoked or resent.');
  });

  // O2: a refund that was asked for and then failed for good is not "already refunded".
  it('says what nothing_to_refund means without claiming every refund went through (O2)', () => {
    expect(messageForError('nothing_to_refund', 409)).toBe(
      'There is nothing to take back: every unit of this budget is paid, held for a claim, or already asked back to your wallet.',
    );
  });

  it('explains the minimum gift size', () => {
    expect(messageForError('amount_below_minimum', 400)).toBe(
      'Each gift must be at least 1 XLM: a smaller payment cannot open a new Stellar account.',
    );
  });

  it('tells a guest to use a personal wallet when the address needs a memo', async () => {
    mockApi({ 'POST /api/qr/claim': { status: 400, body: { error: 'destination_requires_memo' } } });
    await expect(claimTicket('TICKET1', GUEST)).rejects.toThrow(/needs a memo \(often an exchange\).*personal wallet/);
  });

  it('says nothing was claimed when Stellar could not be reached, for tickets and passes', async () => {
    mockApi({
      'POST /api/qr/claim': { status: 503, body: { error: 'horizon_unavailable' } },
      'POST /api/qr/passes/tok/redeem': { status: 503, body: { error: 'horizon_unavailable' } },
    });
    const untouched = /Nothing was claimed and your ticket is untouched: try again in a minute/;
    await expect(claimTicket('TICKET1', GUEST)).rejects.toThrow(untouched);
    await expect(redeemPass('tok', GUEST)).rejects.toThrow(untouched);
  });

  it('keeps the host wording for the same code elsewhere', () => {
    expect(messageForError('horizon_unavailable', 502)).toMatch(/Nothing was recorded/);
  });

  it('tells a guest that the distribution address cannot receive a gift, for tickets and passes', async () => {
    mockApi({
      'POST /api/qr/claim': { status: 400, body: { error: 'destination_is_distribution' } },
      'POST /api/qr/passes/tok/redeem': { status: 400, body: { error: 'destination_is_distribution' } },
    });
    const own = "That is NovaGift's own address for paying out gifts, so nothing would reach you. Enter the address of your own Stellar wallet.";
    await expect(claimTicket('TICKET1', GUEST)).rejects.toThrow(own);
    await expect(redeemPass('tok', GUEST)).rejects.toThrow(own);
  });

  it('explains an invite for a ticket already emailed to a different address', async () => {
    mockApi({ 'POST /api/qr/events/evt_1/invites': { status: 409, body: { error: 'ticket_already_invited' } } });
    await expect(sendTicketInvite('evt_1', { email: 'b@example.com', codeId: 'code_1' })).rejects.toThrow(
      'This ticket was already emailed to a different address. Choose a ticket that has not been sent yet.',
    );
  });

  it('explains why Save My Spot is refused on a ticket set aside for a named guest', () => {
    expect(messageForError('code_bound_to_contact', 409)).toBe(
      "This ticket is set aside for a named guest, so its spot cannot be saved by email. Claim it with that guest's wallet instead.",
    );
  });

  it("refuses sign-in as the server's own account in plain words", () => {
    expect(messageForError('server_account', 400)).toBe("That is NovaGift's own sign-in account, not a wallet. Sign in with your own Stellar wallet.");
  });

  it('explains that an Assigned event\'s tickets are not emailed', async () => {
    mockApi({ 'POST /api/qr/events/evt_1/invites': { status: 409, body: { error: 'assigned_event_no_invites' } } });
    await expect(sendTicketInvite('evt_1', { email: 'a@example.com', codeId: 'code_1' })).rejects.toThrow(
      'Tickets of an Assigned event cannot be emailed. Give each guest their QR ticket instead.',
    );
  });

  it('tells a guest a ticket for a named guest without a recorded wallet cannot be claimed yet', async () => {
    mockApi({ 'POST /api/qr/claim': { status: 403, body: { error: 'contact_wallet_missing' } } });
    await expect(claimTicket('TICKET1', GUEST)).rejects.toThrow(
      'This ticket is set aside for a named guest whose wallet the host has not recorded yet, so it cannot be claimed. Ask the host.',
    );
  });

  it('explains an invite for a ticket assigned to a contact', async () => {
    mockApi({ 'POST /api/qr/events/evt_1/invites': { status: 409, body: { error: 'code_assigned' } } });
    await expect(sendTicketInvite('evt_1', { email: 'a@example.com', codeId: 'code_1' })).rejects.toThrow(
      'This ticket is already assigned to a contact, so it cannot be emailed to someone else.',
    );
  });
});

describe('round 4: answers the server words itself', () => {
  it('email_not_sent shows each server sentence as it is (refused and timed out read differently)', () => {
    const refused = 'We could not send the email, so your spot was not saved. Check the address and try again.';
    const timedOut = 'The email service did not answer in time, so your spot was not saved. If an email arrives anyway, its link will not work. Please try again.';
    expect(messageForError('email_not_sent', 502, refused)).toBe(refused);
    expect(messageForError('email_not_sent', 502, timedOut)).toBe(timedOut);
  });

  it('pass_ended shows the server sentence as it is; pass_exists keeps its own', () => {
    const ended = 'The spot saved for this email has ended and cannot be saved again for this event. Ask the host if you need help.';
    expect(messageForError('pass_ended', 409, ended)).toBe(ended);
    expect(messageForError('pass_exists', 400, 'A Claim Pass for this email already exists. Ask the host for a new link.')).toBe('A Claim Pass for this email already exists. Check your inbox, or ask the host for a new link.');
  });
});
