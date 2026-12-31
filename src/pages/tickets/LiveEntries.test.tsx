/** Settling a disputed entry while somebody else can settle the same one. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DoorEntry } from '@/api/ticketHost';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { LiveEntries } from './LiveEntries';

const RESOLVE = 'POST /api/tickets/events/event-1/resolve';
const MAYA: DoorEntry = {
  guestId: 'guest-maya',
  name: 'Maya Chen',
  gate: 'Main entrance',
  operator: 'Sam',
  checkedInAt: '2026-12-29T01:05:00.000Z',
  method: 'QR',
  attemptId: '11111111-2222-4333-8444-555555555555',
  deviceId: 'device-1',
  resolution: null,
};
const BEN: DoorEntry = { ...MAYA, guestId: 'guest-ben', name: 'Ben Ortiz', attemptId: '99999999-2222-4333-8444-555555555555' };

const onChanged = vi.fn();
const list = (entries: DoorEntry[]) => (
  <LiveEntries allowPassage eventId="event-1" timeZone="America/Toronto" entries={entries} devices={[]} deviceFilter={null} onClearDevice={vi.fn()} onChanged={onChanged} sectionId="entries" />
);
const settle = (name: string) => fireEvent.click(screen.getByRole('button', { name: `Settle ${name}'s entry` }));
const decide = (decision: 'honor' | 'deny' | 'hold') => {
  fireEvent.click(screen.getByTestId(`live-resolve-${decision}`));
  fireEvent.change(screen.getByTestId('live-resolve-reason'), { target: { value: 'Checked the list.' } });
  fireEvent.click(screen.getByTestId('live-resolve-confirm'));
};
const dialog = () => screen.queryByTestId('live-resolve-dialog');

beforeEach(() => onChanged.mockClear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('takes the question back, and says why, when the entry was settled for good somewhere else', () => {
  const { rerender } = render(list([MAYA, BEN]));
  settle('Maya Chen');
  expect(screen.getByRole('button', { name: 'Record decision' })).toBeEnabled();
  rerender(list([{ ...MAYA, resolution: 'HONOR' }, BEN]));
  expect(screen.queryByTestId('live-resolve-confirm')).toBeNull();
  expect(dialog()).toHaveTextContent('Maya Chen');
  expect(screen.getByTestId('live-resolve-settled').textContent).toBe('The decision is honored, and it is final.');
  const close = screen.getByRole('button', { name: 'Close' });
  expect(close).toHaveFocus();
  fireEvent.click(close);
  expect(dialog()).toBeNull();
  settle('Ben Ortiz');
  expect(screen.getByTestId('live-resolve-confirm')).toBeEnabled();
  expect(dialog()).toHaveTextContent('Ben Ortiz');
});

it('goes on with the newest state of an entry that was put on hold somewhere else', () => {
  const { rerender } = render(list([MAYA]));
  settle('Maya Chen');
  fireEvent.change(screen.getByTestId('live-resolve-reason'), { target: { value: 'Checked' } });
  rerender(list([{ ...MAYA, resolution: 'HOLD' }]));
  expect(screen.queryByTestId('live-resolve-hold')).toBeNull();
  expect(screen.getByTestId('live-resolve-honor')).toBeInTheDocument();
  expect(screen.getByTestId('live-resolve-reason')).toHaveValue('Checked');
});

it('takes no further decision once the server says that the entry was already decided', async () => {
  mockApi({ [RESOLVE]: { status: 409, body: { error: 'already_resolved', message: 'A final decision was already recorded for this entry, so it cannot be changed.' } } });
  const { rerender } = render(list([MAYA]));
  settle('Maya Chen');
  decide('deny');
  expect(await screen.findByText(/already decided, perhaps in another tab/)).toBeInTheDocument();
  expect(screen.getByTestId('live-resolve-confirm')).toBeDisabled();
  expect(onChanged).not.toHaveBeenCalled(); // the page reads the list every two seconds as it is
  rerender(list([{ ...MAYA, resolution: 'HONOR' }]));
  expect(screen.queryByTestId('live-resolve-confirm')).toBeNull();
  expect(screen.getByTestId('live-resolve-settled')).toHaveTextContent('The decision is honored');
});

it("says the server's own sentence when it refuses for another reason, and can be used again", async () => {
  mockApi({ [RESOLVE]: { status: 409, body: { error: 'event_closed', message: 'This event is closed.' } } });
  render(list([MAYA]));
  settle('Maya Chen');
  decide('honor');
  expect(await screen.findByText('This event is closed.')).toBeInTheDocument();
  expect(screen.queryByText(/already decided/)).toBeNull();
  expect(screen.getByTestId('live-resolve-confirm')).toBeEnabled();
});

it('stays settled when so many came in since that the entry is not among the newest any more', () => {
  const { rerender } = render(list([MAYA, BEN]));
  settle('Maya Chen');
  rerender(list([{ ...MAYA, resolution: 'DENY' }, BEN]));
  rerender(list([BEN]));
  expect(screen.queryByTestId('live-resolve-confirm')).toBeNull();
  expect(screen.getByTestId('live-resolve-settled')).toHaveTextContent('The decision is denied');
});

it('calls its own decision its own, also when the new list is there before the answer', async () => {
  let answer!: () => void;
  const api = mockApi({ [RESOLVE]: () => new Promise((done) => { answer = () => done({ body: { ok: true } }); }) });
  const { rerender } = render(list([MAYA]));
  settle('Maya Chen');
  decide('deny');
  await waitFor(() => expect(requestsOf(api)).toHaveLength(1));
  rerender(list([{ ...MAYA, resolution: 'DENY' }]));
  expect(screen.queryByTestId('live-resolve-settled')).toBeNull();
  answer();
  expect(await screen.findByTestId('live-resolve-done')).toHaveTextContent('Maya Chen: denied. Recorded with your reason and the time.');
  expect(dialog()).toBeNull();
});
