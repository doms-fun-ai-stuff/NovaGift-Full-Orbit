/**
 * The sender's own words on a Standard project's page after the gifts were sent (review S3): a stored signature is
 * shown where the stored note is shown, also when there is no note. Before sending, the fields of Prepare funding
 * show both (StandardWords.test.tsx).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@/test-utils';
import type { ProjectDetail } from '@/api/projects.api';
import { HOST, mockApi } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { GiftThankYouPanel } from './GiftThankYouPanel';

const AT = '2026-12-22T15:00:00.000Z';
function sentProject({ note, senderName, recipients = 2, status = 'issued' }: { note: string | null; senderName: string | null; recipients?: number; status?: 'draft' | 'issued' }): ProjectDetail {
  return {
    id: 'proj_std', name: 'Launch night thanks', kind: 'STANDARD', status: status === 'draft' ? 'DRAFT' : 'ACTIVE', ownerWallet: HOST, funding: null,
    qrEvent: { id: 'evt_1', note, senderName },
    recipients: Array.from({ length: recipients }, (_, i) => ({
      id: 'rec_' + i, name: 'Guest ' + i, email: 'guest' + i + '@example.test', amount: '3', asset: 'XLM', channel: 'email', status,
      gift: status === 'draft' ? null : { expiresAt: AT, redeemedAt: null, destination: null, payout: null },
    })),
  } as unknown as ProjectDetail;
}

afterEach(() => {
  cleanup();
  signOutHost();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("a Standard project's page: the sender's own signature", () => {
  it('a signature sent without a note is shown, as the signature of the gifts', () => {
    signInHost();
    mockApi({});
    render(<GiftThankYouPanel project={sentProject({ note: null, senderName: 'The volunteers desk' })} />);
    expect(screen.getByTestId('gift-own-signature')).toHaveTextContent('Signed The volunteers desk, with no note.');
    expect(screen.queryByTestId('gift-own-note')).toBeNull();
  });

  it('with a note, the signature stays where it was: beside the note', () => {
    signInHost();
    mockApi({});
    render(<GiftThankYouPanel project={sentProject({ note: 'Thank you for helping at launch night.', senderName: 'The volunteers desk' })} />);
    expect(screen.getByTestId('gift-thank-you')).toHaveTextContent('Your note to the recipients, signed The volunteers desk');
    expect(screen.queryByTestId('gift-own-signature')).toBeNull();
  });

  it('nothing is shown for a project with neither, nor for a draft that has only a signature (its fields show it)', () => {
    signInHost();
    mockApi({});
    const neither = render(<GiftThankYouPanel project={sentProject({ note: null, senderName: null })} />);
    expect(screen.queryByTestId('gift-thank-you')).toBeNull();
    neither.unmount();
    render(<GiftThankYouPanel project={sentProject({ note: null, senderName: 'The volunteers desk', status: 'draft' })} />);
    expect(screen.queryByTestId('gift-thank-you')).toBeNull();
  });

  it('signed out, nothing of it is drawn', () => {
    mockApi({});
    render(<GiftThankYouPanel project={sentProject({ note: null, senderName: 'The volunteers desk' })} />);
    expect(screen.queryByTestId('gift-own-signature')).toBeNull();
  });
});
