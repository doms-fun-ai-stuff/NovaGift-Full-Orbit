/** The door's name search: only what belongs to the name in the box can be picked. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { doorStore } from '@/api/ticketGate';
import { mockApi } from '@/test/apiMocks';
import { DoorLookup } from './DoorLookup';

const LOOKUP = 'POST /api/tickets/gate/lookup';
const GUESTS = [
  { guestId: 'guest-sam', name: 'Sam Lee', checkedInAt: null },
  { guestId: 'guest-ben', name: 'Ben Ortiz', checkedInAt: null },
];
const onPick = vi.fn();
const type = (value: string) => fireEvent.change(screen.getByTestId('door-lookup-input'), { target: { value } });

beforeEach(() => {
  onPick.mockClear();
  doorStore.set('session', 'door-session');
  mockApi({
    [LOOKUP]: (body) => {
      const { q } = body as { q: string };
      return { body: { guests: GUESTS.filter((g) => g.name.toLowerCase().includes(q.toLowerCase())) } };
    },
  });
  render(<DoorLookup enabled timeZone="America/Toronto" cameraNote={null} onPick={onPick} onBack={null} onAccessEnded={vi.fn()} />);
});
afterEach(() => {
  cleanup();
  doorStore.remove('session');
  vi.unstubAllGlobals();
});

it('takes the earlier name away as soon as another one is typed, and offers the new one when it is there', async () => {
  type('Sam');
  expect(await screen.findByRole('button', { name: 'Sam Lee' })).toBeEnabled();
  type('Ben');
  expect(screen.queryByRole('button', { name: 'Sam Lee' })).toBeNull();
  expect(screen.getByText('Searching…')).toBeInTheDocument();
  fireEvent.click(await screen.findByRole('button', { name: 'Ben Ortiz' }));
  expect(onPick).toHaveBeenCalledTimes(1);
  expect(onPick).toHaveBeenCalledWith(GUESTS[1]);
});

it('does not say of a new name that nobody matches it before it was looked up', async () => {
  type('Zoe');
  expect(await screen.findByText(/No confirmed guest matches “Zoe”/)).toBeInTheDocument();
  type('Ben');
  expect(screen.queryByText(/No confirmed guest matches/)).toBeNull();
  expect(await screen.findByRole('button', { name: 'Ben Ortiz' })).toBeEnabled();
});
