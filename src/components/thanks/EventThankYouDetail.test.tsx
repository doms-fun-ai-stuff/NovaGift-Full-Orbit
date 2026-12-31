import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@/test-utils';
import { HOST, mockApi } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { ThankYouDetailDialog } from './ThankYouDetailDialog';

const OPEN = 'POST /api/thanks/notifications/n_event/open';
const detail = {
  text: 'Lovely evening', createdAt: '2036-12-24T15:00:00.000Z', read: true,
  event: { name: 'Volunteer Night', ticketNumber: 2, emailedTo: null as string | null },
  gift: { projectId: 'proj_event', amount: '3', assetCode: 'XLM', presentation: null },
};
const openIt = (body: unknown) => {
  signInHost();
  mockApi({ [OPEN]: { body } });
  render(<ThankYouDetailDialog notificationId="n_event" wallet={HOST} onClose={vi.fn()} />);
  return screen.findByTestId('thank-you-detail');
};

afterEach(() => {
  cleanup();
  signOutHost();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('the host opens the thank-you of a guest at their event', () => {
  it('reads the event, the ticket, the amount and the words, and no name', async () => {
    const dialog = await openIt(detail);
    expect(await within(dialog).findByRole('heading', { name: 'A guest at Volunteer Night sent you a thank-you' })).toBeVisible();
    expect(within(dialog).getByTestId('thank-you-text')).toHaveTextContent('Lovely evening');
    expect(within(dialog).getByTestId('thank-you-gift')).toHaveTextContent(/^For your gift of 3 XLM$/);
    expect(within(dialog).getByTestId('thank-you-ticket')).toHaveTextContent(/^Ticket 2$/);
    expect(within(dialog).getByRole('link', { name: 'View event' })).toHaveAttribute('href', '/studio/projects/proj_event');
  });

  // A ticket can be forwarded: the address is where it went, and nobody proved that it wrote.
  it('says where an invited ticket was sent, never that the thank-you is from there', async () => {
    const dialog = await openIt({ ...detail, event: { ...detail.event, emailedTo: 'invited@example.test' } });
    expect(await within(dialog).findByTestId('thank-you-ticket')).toHaveTextContent(/^Ticket 2, sent to invited@example\.test$/);
    expect(within(dialog).getByRole('heading')).toHaveTextContent(/^A guest at Volunteer Night sent you a thank-you$/);
    expect(dialog.textContent).not.toMatch(/from/i);
  });
});
