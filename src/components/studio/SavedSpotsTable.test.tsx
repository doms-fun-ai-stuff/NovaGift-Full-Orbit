/**
 * Round 4, C1b: a "Release spot" action on Studio's saved-spots table. It is offered only on a spot still
 * waiting whose expiry is in the future, asks first in plain words, sends one request per click, reloads
 * the figures after a release and, on a failure, says why and leaves the row as it was.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SavedSpot } from '@/api/funding.api';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { SavedSpotsTable } from './SavedSpotsTable';

const FUTURE = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
const PAST = new Date(Date.now() - 60_000).toISOString();
const spot = (over: Partial<SavedSpot>): SavedSpot => ({
  id: 'pass_1', email: 'b@example.test', status: 'ISSUED', reservedAmount: '3', issuedAt: '2026-12-19T00:00:00Z',
  expiresAt: FUTURE, redeemedAt: null, walletAddress: null, ...over,
});
const REVOKE = 'POST /api/qr/projects/proj_1/claim-passes/pass_1/revoke';
const rowOf = (email: string) => screen.getAllByTestId('saved-spot-row').find((r) => r.textContent?.includes(email))!;

describe('Release spot on the saved-spots table (round 4, C1b)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is offered only on a spot still waiting whose expiry is in the future', () => {
    mockApi({});
    render(
      <SavedSpotsTable
        projectId="proj_1"
        onReleased={vi.fn()}
        spots={[
          spot({ id: 'pass_1', email: 'waiting@example.test' }),
          spot({ id: 'pass_2', email: 'lapsed@example.test', expiresAt: PAST }),
          spot({ id: 'pass_3', email: 'claimed@example.test', status: 'REDEEMED', redeemedAt: '2026-12-20T00:00:00Z' }),
          spot({ id: 'pass_4', email: 'ended@example.test', status: 'EXPIRED' }),
        ]}
      />,
    );
    expect(within(rowOf('waiting@example.test')).getByTestId('saved-spot-release')).toHaveTextContent('Release spot');
    for (const email of ['lapsed@example.test', 'claimed@example.test', 'ended@example.test']) {
      expect(within(rowOf(email)).queryByTestId('saved-spot-release')).not.toBeInTheDocument();
    }
  });

  it('asks first, in plain words: the link stops working, the guest is not told, the amount returns to the budget', async () => {
    const api = mockApi({ [REVOKE]: { body: { success: true } } });
    render(<SavedSpotsTable projectId="proj_1" onReleased={vi.fn()} spots={[spot({})]} />);
    await userEvent.click(screen.getByTestId('saved-spot-release'));
    expect(screen.getByTestId('saved-spot-release-confirm-text')).toHaveTextContent(
      "Release the spot saved for b@example.test? The guest's link stops working, and the guest is not told. The 3 XLM held for them returns to the event's available budget.",
    );
    expect(requestsOf(api)).toEqual([]); // nothing is sent until the host confirms
  });

  it('by keyboard: the question opens on its safe answer, says whose spot it is and what follows, and Keep it leads back', async () => {
    mockApi({});
    render(<SavedSpotsTable projectId="proj_1" onReleased={vi.fn()} spots={[spot({})]} />);
    const user = userEvent.setup();
    act(() => screen.getByTestId('saved-spot-release').focus());
    await user.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: 'Keep it' })).toHaveFocus();
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(/Release the spot saved for b@example\.test\? The guest's link stops working/);
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('saved-spot-release')).toHaveFocus());
  });

  it('a double click on the confirmation sends one request, and the page reloads its figures once', async () => {
    const api = mockApi({ [REVOKE]: { body: { success: true } } });
    const onReleased = vi.fn();
    render(<SavedSpotsTable projectId="proj_1" onReleased={onReleased} spots={[spot({})]} />);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('saved-spot-release'));
    await user.dblClick(screen.getByTestId('saved-spot-release-confirm'));
    await waitFor(() => expect(onReleased).toHaveBeenCalledTimes(1));
    expect(requestsOf(api).filter((r) => r.key === REVOKE)).toHaveLength(1);
  });

  it.each([
    [{ status: 400, body: { error: 'pass_redeemed', message: 'Cannot revoke a redeemed pass' } }, 'The guest has already claimed this spot, so it can no longer be released.'],
    [{ status: 404, body: { error: 'pass_not_found', message: 'Claim Pass not found' } }, 'This saved spot was not found. Refresh the page to see the current list.'],
  ])('a refused release says why, closes the confirmation and has the page reload its figures (%o)', async (reply, message) => {
    mockApi({ [REVOKE]: reply });
    const onReleased = vi.fn();
    render(<SavedSpotsTable projectId="proj_1" onReleased={onReleased} spots={[spot({})]} />);
    await userEvent.click(screen.getByTestId('saved-spot-release'));
    await userEvent.click(screen.getByTestId('saved-spot-release-confirm'));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByTestId('saved-spot-release-confirm')).not.toBeInTheDocument(); // the dialog is closed
    expect(onReleased).toHaveBeenCalledTimes(1); // the list and the funding figures are read again
    expect(screen.getByRole('alert')).toHaveTextContent(message); // and the true message stays
  });

  it('a spot the host released (ended while its expiry is still ahead) reads Released; one past its expiry reads Expired', () => {
    mockApi({});
    render(
      <SavedSpotsTable
        projectId="proj_1"
        onReleased={vi.fn()}
        spots={[
          spot({ id: 'pass_5', email: 'released@example.test', status: 'EXPIRED', endedEarly: true }),
          spot({ id: 'pass_6', email: 'lapsed@example.test', status: 'EXPIRED', expiresAt: PAST, endedEarly: false }),
        ]}
      />,
    );
    expect(rowOf('released@example.test')).toHaveTextContent('Released');
    expect(rowOf('released@example.test')).not.toHaveTextContent('Expired');
    expect(rowOf('lapsed@example.test')).toHaveTextContent('Expired');
    expect(rowOf('lapsed@example.test')).not.toHaveTextContent('Released');
  });

  it('regression fix: Released and Expired come from the server (endedEarly), never from this device\'s clock', () => {
    mockApi({});
    render(
      <SavedSpotsTable
        projectId="proj_1"
        onReleased={vi.fn()}
        spots={[
          // The device clock is behind the server's: the expiry looks ahead here, but the server says it passed.
          spot({ id: 'pass_7', email: 'flag-missing@example.test', status: 'EXPIRED' }),
          spot({ id: 'pass_8', email: 'flag-false@example.test', status: 'EXPIRED', endedEarly: false }),
          // The device clock is ahead of the server's: the expiry looks past here, but the host released it early.
          spot({ id: 'pass_9', email: 'released-early@example.test', status: 'EXPIRED', expiresAt: PAST, endedEarly: true }),
        ]}
      />,
    );
    for (const email of ['flag-missing@example.test', 'flag-false@example.test']) {
      expect(rowOf(email)).toHaveTextContent('Expired');
      expect(rowOf(email)).not.toHaveTextContent('Released');
    }
    expect(rowOf('released-early@example.test')).toHaveTextContent('Released');
    expect(rowOf('released-early@example.test')).not.toHaveTextContent('Expired');
  });
});
