/** The host's offer of "Save as NFT" in the guest list: one guest, and only what the page can know. */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TicketGuest } from '@/api/tickets';
import { setNftPilot } from '@/api/ticketNft';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { GuestRoster } from './GuestRoster';

const PILOT = 'POST /api/tickets/nft/pilot';
/** The server's sentence (server/src/routes/ticketNft.ts). */
const ALREADY_SET = 'Save as NFT is already switched on for another event or guest. Switch that off first.';
/** The page's own words after that sentence, and after a withdrawal. */
const WAY_OUT =
  'To switch it off in this event, press "Withdraw Save as NFT for this event" above the list. Then offer it again. If the same message comes back, it is offered on another event and has to be withdrawn in that event\'s guest list, by the host who made it.';
const SAVES =
  'A save that was not sent yet is paused. One that was already sent, or is being sent right now, cannot be taken back and may still finish.';
/** After every withdrawal, from a row as from above the list: the call is for the event as a whole. */
const NOBODY_HAS_IT = `Save as NFT is not offered to anyone in this event now. ${SAVES}`;
/** The hint above the list, and what is added to it on a copy whose settings say that its ledger is the stand-in. */
const HINT =
  'Save as NFT is for one guest at a time. A guest can be offered it once they are confirmed. After check-in they see it under View keepsake on their ticket. It needs the Midnight Vinyl design.';
const SIMULATION = ' On this copy it is a simulation: no blockchain is used.';
const WITHDRAW = 'Withdraw Save as NFT for this event';
const OFF = { key: PILOT, body: { eventId: 'event-1', enabled: false } };

const guest = (id: string, name: string, over: Partial<TicketGuest> = {}): TicketGuest => ({
  id,
  name,
  email: `${id}@example.test`,
  status: 'CONFIRMED',
  delivery: 'SENT',
  checkedInAt: null,
  ...over,
});
const MAYA = guest('guest-maya', 'Maya Chen');
const BEN = guest('guest-ben', 'Ben Ortiz');
const CHECKED_IN = { checkedInAt: '2026-12-28T01:05:00.000Z' };

const onChanged = vi.fn();
const roster = (guests: TicketGuest[] = [MAYA, BEN], open = true) => (
  <GuestRoster guests={guests} eventId="event-1" timeZone="America/Toronto" open={open} onChanged={onChanged} />
);

const row = (name: string) => within(screen.getByText(name).closest('li')!);
const offer = (name: string) => fireEvent.click(row(name).getByTestId('guest-nft-offer'));
const withdraw = (name: string) => fireEvent.click(row(name).getByTestId('guest-nft-withdraw'));
/** The one control above the list. More than one of it on the page would fail here. */
const clearAll = () => screen.getByTestId('guest-nft-clear');

/** The server's switch as the route has it: one guest at a time, the same guest again changes nothing. */
function mockSwitch(first: string | null = null) {
  let pilot = first;
  return mockApi({
    [PILOT]: (body) => {
      const { eventId, guestId, enabled } = body as { eventId: string; guestId?: string; enabled: boolean };
      if (enabled && pilot !== null && pilot !== guestId) {
        return { status: 409, body: { error: 'pilot_already_set', message: ALREADY_SET } };
      }
      pilot = enabled ? (guestId ?? null) : null;
      return { body: { pilot: { eventId, enabled } } };
    },
  });
}

beforeEach(() => {
  onChanged.mockClear();
  vi.stubEnv('VITE_PASS_NFT', 'true');
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('with the feature off', () => {
  it.each(['', 'false', '1'])('the list has nothing of it and asks for nothing (VITE_PASS_NFT="%s")', (value) => {
    vi.stubEnv('VITE_PASS_NFT', value);
    const api = mockSwitch();
    const { container } = render(roster([MAYA, guest('guest-ada', 'Ada Moss', CHECKED_IN)]));
    expect(screen.getAllByTestId('guest-row')).toHaveLength(2);
    expect(screen.queryAllByTestId(/nft/)).toHaveLength(0);
    expect(container.innerHTML).not.toMatch(/nft/i);
    cleanup();
    expect(render(roster([])).container.innerHTML).not.toMatch(/nft/i);
    expect(api).not.toHaveBeenCalled();
  });

  it('the list is the one with the feature on, less the part about the event and the offers', () => {
    vi.stubEnv('VITE_PASS_NFT', 'false');
    const off = render(roster()).container.innerHTML;
    cleanup();
    vi.stubEnv('VITE_PASS_NFT', 'true');
    const { container } = render(roster());
    const added = container.querySelectorAll('[data-testid^="guest-nft-"]');
    expect(Array.from(added, (node) => node.getAttribute('data-testid'))).toEqual([
      'guest-nft-event',
      'guest-nft-hint',
      'guest-nft-clear',
      'guest-nft-offer',
      'guest-nft-offer',
    ]);
    added.forEach((node) => node.remove());
    expect(container.innerHTML).toBe(off);
  });
});

describe('offering "Save as NFT"', () => {
  it('names the event and the guest to the server, and the row then says that it is offered', async () => {
    const api = mockSwitch();
    render(roster());
    expect(api).not.toHaveBeenCalled();
    offer('Maya Chen');
    expect(await row('Maya Chen').findByTestId('guest-nft-offered')).toHaveTextContent('This page offered Save as NFT to Maya Chen.');
    expect(requestsOf(api)).toEqual([{ key: PILOT, body: { eventId: 'event-1', guestId: 'guest-maya', enabled: true } }]);
    expect(row('Maya Chen').queryByTestId('guest-nft-offer')).toBeNull();
    expect(row('Maya Chen').getByTestId('guest-resend')).toBeEnabled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  const ONE_AT_A_TIME = 'No other guest can be offered it until it is withdrawn.';
  it.each<[string, { simulated?: boolean }, string]>([
    [
      'the stand-in',
      { simulated: true },
      `This page offered Save as NFT to Maya Chen. On this copy it is a simulation: no blockchain is used. ${ONE_AT_A_TIME}`,
    ],
    ['another one', { simulated: false }, `This page offered Save as NFT to Maya Chen. ${ONE_AT_A_TIME}`],
    ['not named, by an older server', {}, `This page offered Save as NFT to Maya Chen. ${ONE_AT_A_TIME}`],
  ])('calls the offer a simulation only when the server does: the ledger is %s', async (_ledger, said, words) => {
    mockApi({
      [PILOT]: (body) => ({ body: { pilot: { eventId: 'event-1', enabled: (body as { enabled: boolean }).enabled, ...said } } }),
    });
    render(roster());
    offer('Maya Chen');
    // The last words are the notice's own button.
    expect((await row('Maya Chen').findByTestId('guest-nft-offered')).textContent).toBe(`${words}${WITHDRAW}`);
    // The hint goes by this copy's own setting, which is not there: the server's answer changes nothing in it.
    expect(screen.getByTestId('guest-nft-hint').textContent).toBe(HINT);
    // A withdrawal says the same on every ledger, and nothing about any.
    withdraw('Maya Chen');
    expect((await row('Maya Chen').findByTestId('guest-action-result')).textContent).toBe(NOBODY_HAS_IT);
    fireEvent.click(clearAll());
    expect((await screen.findByTestId('guest-nft-clear-result')).textContent).toBe(NOBODY_HAS_IT);
  });

  it('follows the server and not the setting of the copy, when the two differ', async () => {
    vi.stubEnv('VITE_PASS_NFT_SIMULATED', 'true');
    mockApi({ [PILOT]: () => ({ body: { pilot: { eventId: 'event-1', enabled: true, simulated: false } } }) });
    render(roster());
    offer('Maya Chen');
    expect((await row('Maya Chen').findByTestId('guest-nft-offered')).textContent).toBe(
      `This page offered Save as NFT to Maya Chen. ${ONE_AT_A_TIME}${WITHDRAW}`
    );
  });

  // From a tab that has been open for a while this can take the offer from another guest, so no guest is named.
  it('is withdrawn by a button that names the event, also when another tab has offered it to another guest since', async () => {
    const api = mockSwitch();
    render(roster());
    offer('Maya Chen');
    await screen.findByTestId('guest-nft-offered');
    // The host's other tab: withdrawn there, and offered to Ben.
    await setNftPilot({ eventId: 'event-1', enabled: false });
    await setNftPilot({ eventId: 'event-1', guestId: BEN.id, enabled: true });
    // This page still knows only its own offer, says it as that, and does not promise to act on Maya alone.
    const notice = row('Maya Chen').getByTestId('guest-nft-offered');
    expect(notice).toHaveTextContent('This page offered Save as NFT to Maya Chen.');
    const button = within(notice).getByRole('button');
    expect(button).toHaveAccessibleName(WITHDRAW);
    fireEvent.click(button);
    expect((await row('Maya Chen').findByTestId('guest-action-result')).textContent).toBe(NOBODY_HAS_IT);
    expect(requestsOf(api).at(-1)).toEqual(OFF);
  });

  it('can be withdrawn in the row, which says that nobody in the event has it and what that cannot take back', async () => {
    const api = mockSwitch();
    render(roster());
    offer('Maya Chen');
    await screen.findByTestId('guest-nft-offered');
    withdraw('Maya Chen');
    expect((await row('Maya Chen').findByTestId('guest-action-result')).textContent).toBe(NOBODY_HAS_IT);
    expect(requestsOf(api).at(-1)).toEqual(OFF);
    expect(screen.queryByTestId('guest-nft-offered')).toBeNull();
    expect(row('Maya Chen').getByTestId('guest-nft-offer')).toBeEnabled();
    // The answer stands in the row that asked, and nowhere else.
    expect(screen.queryByTestId('guest-nft-clear-result')).toBeNull();
  });

  it("shows the server's sentence when another guest has it, and does not call that guest offered", async () => {
    mockSwitch('a guest of another event');
    render(roster());
    offer('Ben Ortiz');
    // The first sentence is the server's own; the way out follows it (the next tests).
    expect(await row('Ben Ortiz').findByRole('alert')).toHaveTextContent(ALREADY_SET);
    expect(screen.queryByTestId('guest-nft-offered')).toBeNull();
    expect(row('Ben Ortiz').getByTestId('guest-nft-offer')).toBeEnabled();
  });

  it('gives the way out with that refusal: off for this event, and then the offer goes through', async () => {
    // After a reload the list does not know that Maya has it, and her row may have no button any more.
    const api = mockSwitch(MAYA.id);
    render(roster([guest(MAYA.id, MAYA.name, { status: 'CANCELLED' }), BEN]));
    expect(row('Maya Chen').queryByTestId('guest-nft-offer')).toBeNull();
    offer('Ben Ortiz');
    expect((await row('Ben Ortiz').findByTestId('guest-action-result')).textContent).toBe(`${ALREADY_SET} ${WAY_OUT}`);
    // It names the one control above the list and has none of its own.
    expect(within(row('Ben Ortiz').getByTestId('guest-action-result')).queryByRole('button')).toBeNull();

    fireEvent.click(clearAll());
    expect((await screen.findByTestId('guest-nft-clear-result')).textContent).toBe(NOBODY_HAS_IT);
    expect(requestsOf(api).at(-1)).toEqual(OFF);
    // "Already switched on" is not true any more, so it does not stay.
    expect(screen.queryByTestId('guest-action-result')).toBeNull();
    expect(screen.queryByTestId('guest-nft-offered')).toBeNull();

    offer('Ben Ortiz');
    expect(await row('Ben Ortiz').findByTestId('guest-nft-offered')).toBeInTheDocument();
    // Nor is "not offered to anyone" now.
    expect(screen.queryByTestId('guest-nft-clear-result')).toBeNull();
  });

  it('says where to look when the same refusal comes back: the offer is on another event', async () => {
    const api = mockApi({
      [PILOT]: (body) =>
        (body as { enabled: boolean }).enabled
          ? { status: 409, body: { error: 'pilot_already_set', message: ALREADY_SET } }
          : { body: { pilot: { eventId: 'event-1', enabled: false } } },
    });
    render(roster());
    offer('Ben Ortiz');
    await row('Ben Ortiz').findByTestId('guest-action-result');
    fireEvent.click(clearAll());
    await screen.findByTestId('guest-nft-clear-result');
    offer('Ben Ortiz');
    expect(await row('Ben Ortiz').findByTestId('guest-action-result')).toHaveTextContent(
      "If the same message comes back, it is offered on another event and has to be withdrawn in that event's guest list, by the host who made it."
    );
    expect(requestsOf(api).map(({ body }) => (body as { enabled: boolean }).enabled)).toEqual([true, false, true]);
  });

  it('names that way out for no other refusal', async () => {
    mockApi({ [PILOT]: () => ({ status: 404, body: { error: 'not_found', message: 'We could not find that guest on this event.' } }) });
    render(roster());
    offer('Ben Ortiz');
    expect((await row('Ben Ortiz').findByRole('alert')).textContent).toBe('We could not find that guest on this event.');
  });

  it('is shown in one row only, also after a refusal, a search and a move to another guest', async () => {
    mockSwitch();
    render(roster());
    offer('Maya Chen');
    await row('Maya Chen').findByTestId('guest-nft-offered');

    offer('Ben Ortiz');
    expect(await row('Ben Ortiz').findByTestId('guest-action-result')).toHaveTextContent(ALREADY_SET);
    expect(screen.getAllByTestId('guest-nft-offered')).toHaveLength(1);

    const search = screen.getByLabelText('Search guests');
    fireEvent.change(search, { target: { value: 'Ben' } });
    expect(screen.queryByTestId('guest-nft-offered')).toBeNull();
    fireEvent.change(search, { target: { value: '' } });
    expect(row('Maya Chen').getByTestId('guest-nft-offered')).toBeInTheDocument();

    withdraw('Maya Chen');
    await row('Maya Chen').findByTestId('guest-nft-offer');
    offer('Ben Ortiz');
    expect(await row('Ben Ortiz').findByTestId('guest-nft-offered')).toBeInTheDocument();
    expect(screen.getAllByTestId('guest-nft-offered')).toHaveLength(1);
    expect(row('Maya Chen').getByTestId('guest-nft-offer')).toBeEnabled();
  });

  it('is not known after a reload; the same guest again is no refusal', async () => {
    const api = mockSwitch();
    render(roster());
    offer('Maya Chen');
    await screen.findByTestId('guest-nft-offered');
    cleanup();
    render(roster());
    expect(screen.queryByTestId('guest-nft-offered')).toBeNull();
    expect(requestsOf(api)).toHaveLength(1);
    offer('Maya Chen');
    expect(await row('Maya Chen').findByTestId('guest-nft-offered')).toBeInTheDocument();
    expect(requestsOf(api)).toHaveLength(2);
  });

  it('stays withdrawable when the guest is cancelled', async () => {
    mockSwitch();
    const { rerender } = render(roster());
    offer('Maya Chen');
    await screen.findByTestId('guest-nft-offered');
    rerender(roster([{ ...MAYA, status: 'CANCELLED' }, BEN]));
    withdraw('Maya Chen');
    await row('Maya Chen').findByTestId('guest-action-result');
    expect(screen.queryByTestId('guest-nft-offered')).toBeNull();
    expect(row('Maya Chen').queryByTestId('guest-nft-offer')).toBeNull();
  });

  it("is the host's own call: an ended session is said as in the rest of Studio", async () => {
    mockApi({ [PILOT]: { status: 401, body: { error: 'unauthorized' } } });
    render(roster());
    offer('Maya Chen');
    expect((await row('Maya Chen').findByRole('alert')).textContent).toBe('Session expired. Please re-authorize your wallet.');
    expect(screen.queryByTestId('guest-nft-offered')).toBeNull();
  });
});

describe('withdrawing it for the event as a whole', () => {
  it.each<[string, TicketGuest[], boolean]>([
    ['an empty list', [], true],
    ['a guest who has not replied', [{ ...MAYA, status: 'INVITED' }], true],
    ['a cancelled guest', [{ ...MAYA, status: 'CANCELLED' }], true],
    ['guests who can be offered it', [MAYA, BEN], true],
    ['an event that is over', [MAYA], false],
  ])('is always possible, also after a reload: %s', async (_list, guests, open) => {
    // Maya was offered it before this page was loaded, so no row says so.
    const api = mockSwitch(MAYA.id);
    render(roster(guests, open));
    expect(screen.queryByTestId('guest-nft-offered')).toBeNull();
    expect(clearAll().textContent).toBe(WITHDRAW);
    expect(api).not.toHaveBeenCalled();

    fireEvent.click(clearAll());
    expect((await screen.findByTestId('guest-nft-clear-result')).textContent).toBe(NOBODY_HAS_IT);
    expect(requestsOf(api)).toEqual([OFF]);
    expect(clearAll()).toBeEnabled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it('says the same when nobody had it', async () => {
    mockSwitch();
    render(roster());
    fireEvent.click(clearAll());
    expect((await screen.findByTestId('guest-nft-clear-result')).textContent).toBe(NOBODY_HAS_IT);
  });

  it('takes the offer away from the row that has it', async () => {
    mockSwitch();
    render(roster());
    offer('Maya Chen');
    await screen.findByTestId('guest-nft-offered');
    fireEvent.click(clearAll());
    await screen.findByTestId('guest-nft-clear-result');
    expect(screen.queryByTestId('guest-nft-offered')).toBeNull();
    expect(row('Maya Chen').getByTestId('guest-nft-offer')).toBeEnabled();
  });

  it('does not say so when the call failed: the row keeps its offer', async () => {
    mockApi({
      [PILOT]: [
        { body: { pilot: { eventId: 'event-1', enabled: true } } },
        { status: 500, body: { error: 'server_error', message: 'Something went wrong here.' } },
      ],
    });
    render(roster());
    offer('Maya Chen');
    await screen.findByTestId('guest-nft-offered');
    fireEvent.click(clearAll());
    const answer = await screen.findByTestId('guest-nft-clear-result');
    expect(answer).toHaveAttribute('role', 'alert');
    expect(answer).not.toHaveTextContent(/not offered|paused/);
    expect(row('Maya Chen').getByTestId('guest-nft-offered')).toBeInTheDocument();
  });

  it('waits for an offer that is on its way, and an offer waits for it', async () => {
    mockSwitch();
    render(roster());
    offer('Maya Chen');
    expect(clearAll()).toBeDisabled();
    expect(row('Ben Ortiz').getByTestId('guest-nft-offer')).toBeDisabled();
    // What has nothing to do with it can still be done in another row.
    expect(row('Ben Ortiz').getByTestId('guest-resend')).toBeEnabled();
    await screen.findByTestId('guest-nft-offered');
    expect(clearAll()).toBeEnabled();

    fireEvent.click(clearAll());
    expect(row('Maya Chen').getByTestId('guest-nft-withdraw')).toBeDisabled();
    expect(row('Ben Ortiz').getByTestId('guest-nft-offer')).toBeDisabled();
    await screen.findByTestId('guest-nft-clear-result');
    expect(row('Ben Ortiz').getByTestId('guest-nft-offer')).toBeEnabled();
  });
});

describe('that it is a simulation', () => {
  it.each<[string, TicketGuest[]]>([
    ['the list', [MAYA]],
    ['an empty list', []],
  ])('is said above %s before anything is pressed, and again after a reload', (_where, guests) => {
    vi.stubEnv('VITE_PASS_NFT_SIMULATED', 'true');
    const api = mockSwitch();
    for (let time = 0; time < 2; time += 1) {
      render(roster(guests));
      expect(screen.getByTestId('guest-nft-hint').textContent).toBe(HINT + SIMULATION);
      cleanup();
    }
    expect(api).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'false', 'TRUE', '1', ' true'])('is not said there when the setting of the copy is %o', (value) => {
    if (value !== undefined) vi.stubEnv('VITE_PASS_NFT_SIMULATED', value);
    mockSwitch();
    render(roster());
    expect(screen.getByTestId('guest-nft-hint')).not.toHaveTextContent(/simulat|blockchain/i);
  });
});

describe('who can be offered it', () => {
  it.each<[string, TicketGuest[]]>([
    ['the list', [MAYA]],
    ['an empty list', []],
  ])('is said above %s', (_where, guests) => {
    mockSwitch();
    render(roster(guests));
    expect(screen.getByTestId('guest-nft-hint').textContent).toBe(HINT);
  });

  it('is a guest from the moment the list has them as confirmed', () => {
    mockSwitch();
    const { rerender } = render(roster([{ ...MAYA, status: 'INVITED' }]));
    expect(screen.queryByTestId('guest-nft-offer')).toBeNull();
    rerender(roster([MAYA]));
    expect(row('Maya Chen').getByTestId('guest-nft-offer')).toBeEnabled();
  });

  it.each<[string, boolean, Partial<TicketGuest>, boolean]>([
    ['a confirmed guest', true, {}, true],
    ['an invited guest, who has not accepted yet', true, { status: 'INVITED' }, false],
    ['a guest who was checked in', true, CHECKED_IN, true],
    ['a guest who declined', true, { status: 'DECLINED' }, false],
    ['a cancelled guest', true, { status: 'CANCELLED' }, false],
    ['a guest who was checked in, after the event', false, CHECKED_IN, true],
    ['a confirmed guest who never came, after the event', false, {}, false],
  ])('%s (event open: %s)', (_who, open, over, can) => {
    mockSwitch();
    render(roster([{ ...MAYA, ...over }], open));
    expect(screen.queryAllByTestId('guest-nft-offer')).toHaveLength(can ? 1 : 0);
  });
});
