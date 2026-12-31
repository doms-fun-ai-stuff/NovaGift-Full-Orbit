/** What the form says when an event was not created, may have been created, or was created by an earlier press. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { CreateTicketEventForm } from './CreateTicketEventForm';

const CREATE = 'POST /api/tickets/events';
const created = { id: 'event-a', name: 'First Night' };

function open() {
  const onCreated = vi.fn();
  const client = new QueryClient();
  client.setQueryData(['tickets', 'events'], { events: [] });
  render(
    <QueryClientProvider client={client}>
      <CreateTicketEventForm onCreated={onCreated} onCancel={() => undefined} />
    </QueryClientProvider>,
  );
  fireEvent.change(screen.getByLabelText('Event name'), { target: { value: 'First Night' } });
  fireEvent.change(screen.getByLabelText('Venue'), { target: { value: 'The Hall' } });
  return { onCreated, listIsOld: () => client.getQueryState(['tickets', 'events'])?.isInvalidated };
}
const create = () => fireEvent.click(screen.getByTestId('ticket-event-create-submit'));
const said = () => screen.findByTestId('ticket-create-error');

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ['the connection is lost', () => Promise.reject(new TypeError('Failed to fetch'))],
  ['the server fails', { status: 502, body: {} }],
  ['the server gives up waiting', { status: 408, body: {} }],
])('does not say that nothing was created when %s, and the same press again makes one event', async (_, answer) => {
  const api = mockApi({ [CREATE]: [answer, { body: { event: created } }] });
  const { onCreated, listIsOld } = open();
  create();
  const words = await said();
  expect(words).toHaveTextContent('We could not confirm that the event was created');
  expect(words).toHaveTextContent('Press Create event again with the same details: the event is never made twice.');
  expect(words).not.toHaveTextContent('was not created');
  expect(listIsOld()).toBe(true); // the list behind the form is read again, and has the event if it was made
  await waitFor(() => expect(screen.getByTestId('ticket-event-create-submit')).toBeEnabled());
  create();
  await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created));
  const [first, second] = requestsOf(api).map((r) => r.body);
  expect(second).toEqual(first);
  expect(first.requestId).toBeTruthy();
});

it('says that nothing was created when the server refused', async () => {
  mockApi({ [CREATE]: { status: 400, body: { error: 'invalid_dates', message: 'The event must end after it starts.' } } });
  open();
  create();
  const words = await said();
  expect(words).toHaveTextContent('The event was not created');
  expect(words).toHaveTextContent('The event must end after it starts.');
  expect(words).not.toHaveTextContent('could not confirm');
});

it('says that the event is there when a field was changed after a press that had gone through', async () => {
  const api = mockApi({
    [CREATE]: [
      { status: 502, body: {} },
      { status: 409, body: { error: 'request_reused', message: 'This request id was already used to create a different event.' } },
    ],
  });
  const { listIsOld } = open();
  create();
  await said();
  await waitFor(() => expect(screen.getByTestId('ticket-event-create-submit')).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Venue'), { target: { value: 'The Garden' } });
  create();
  await waitFor(() => expect(screen.getByTestId('ticket-create-error')).toHaveTextContent('The event was created by an earlier press'));
  const [first, second] = requestsOf(api).map((r) => r.body);
  expect([second.requestId, first.venue, second.venue]).toEqual([first.requestId, 'The Hall', 'The Garden']); // so the server can refuse a second event
  expect(listIsOld()).toBe(true);
  const words = screen.getByTestId('ticket-create-error');
  expect(words).toHaveTextContent('It has the details of that moment. Press Cancel to find it in your list.');
  expect(words).not.toHaveTextContent('request id');
});

it('tells the host which fields guests can share with calendars', () => {
  open();
  expect(screen.getByText(/event name and venue.*calendars/i)).toBeInTheDocument();
});
