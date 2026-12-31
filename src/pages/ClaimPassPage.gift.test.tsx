import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, within } from '@testing-library/react';
import type { ClaimPass } from '@/api/guest.api';
import { renderRoute } from '@/test/renderRoute';
import { mockApi } from '@/test/apiMocks';
import { DEFAULT_SKIN } from '@/lib/presentation';
import { ClaimPassPage } from './ClaimPassPage';

vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => ({}) } }));

const PASS_URL = 'GET /api/qr/passes/gift123';

/** A personal gift sent from the front page: its look, note and sender's name come with the pass. */
const gift: ClaimPass = {
  kind: 'GIFT',
  status: 'ISSUED',
  amount: '5',
  assetCode: 'XLM',
  projectName: 'Gift for bob@example.test',
  senderName: 'Alice',
  note: 'Happy birthday, Bob!',
  presentation: { version: 1, assetVersion: 2, skin: 'emerald', wrap: 'present', reveal: 'unfold', celebration: 'confetti' },
  expiresAt: '2026-12-31T00:00:00.000Z',
  walletAddress: null,
  canRedeem: true,
  windowMessage: '',
};

const renderGift = () => renderRoute(<ClaimPassPage />, { path: '/claim-pass/:token', url: '/claim-pass/gift123' });

describe('a gift pass', () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows the sender's chosen look, their name and their note before the address step", async () => {
    mockApi({ [PASS_URL]: { body: gift } });
    renderGift();
    const address = await screen.findByTestId('wallet-address-input');
    const stage = document.querySelector('.nv-stage');
    expect(stage).toHaveAttribute('data-skin', 'emerald');
    expect(stage).toHaveAttribute('data-wrap', 'present');
    expect(screen.getByText('Alice sent you a gift.')).toBeVisible();
    const note = screen.getByText('Happy birthday, Bob!');
    expect(note.tagName).toBe('BLOCKQUOTE');
    expect(within(note.closest('.nv-reveal') as HTMLElement).getByText('From Alice')).toBeVisible();
    // The note comes before the step that asks for an address.
    expect(note.compareDocumentPosition(address) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/Gift for bob@example.test sent you/)).toBeNull();
  });

  it('falls back to the default look and the project name when a pass has no design or words', async () => {
    mockApi({ [PASS_URL]: { body: { ...gift, presentation: null, note: null, senderName: null } } });
    renderGift();
    await screen.findByTestId('wallet-address-input');
    // The shared fallback, which is always a free design (it was holoBlue, a locked one).
    expect(document.querySelector('.nv-stage')).toHaveAttribute('data-skin', DEFAULT_SKIN);
    expect(screen.getByText('Gift for bob@example.test sent you a gift.')).toBeVisible();
    expect(document.querySelector('blockquote')).toBeNull();
  });

  it('uses a neutral sender when the pass withholds a private project title', async () => {
    const withheld: ClaimPass = { ...gift, projectName: null, eventName: null, senderName: null, note: null };
    mockApi({ [PASS_URL]: { body: withheld } });
    renderGift();
    await screen.findByTestId('wallet-address-input');
    expect(screen.getByText('Someone sent you a gift.')).toBeVisible();
  });

  it('keeps a saved spot worded as before, ignoring gift words', async () => {
    mockApi({ [PASS_URL]: { body: { ...gift, kind: 'PASS', projectName: 'Volunteer Night', note: 'ignored', senderName: 'ignored' } } });
    renderGift();
    await screen.findByTestId('wallet-address-input');
    expect(screen.getByText('You saved a spot at Volunteer Night.')).toBeVisible();
    expect(screen.queryByText('ignored')).toBeNull();
  });
});
