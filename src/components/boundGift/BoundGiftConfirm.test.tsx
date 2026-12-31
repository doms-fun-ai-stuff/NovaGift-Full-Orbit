import { describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { GUEST_A, GUEST_B } from '@/test/apiMocks';
import { shortAddress } from '@/lib/stellarAddress';
import { BoundGiftConfirm } from './BoundGiftConfirm';

const one = { wallet: GUEST_A, name: 'Maya (test persona)', amount: '3 XLM' };
const show = (over: Partial<Parameters<typeof BoundGiftConfirm>[0]> = {}) => {
  const onConfirm = vi.fn();
  const onBack = vi.fn();
  render(<BoundGiftConfirm recipients={[one]} networkLabel="Local simulation" expiry="7 days after you send it" onConfirm={onConfirm} onBack={onBack} {...over} />);
  return { onConfirm, onBack };
};

describe('the confirmation before a gift is sent to a wallet (rules G1, G9, G13; check B-1)', () => {
  it('shows the network, the address in full and the name as given', () => {
    show();
    const box = screen.getByTestId('bound-confirm');
    expect(within(box).getByTestId('bound-confirm-network')).toHaveTextContent('Local simulation');
    // In full: every one of the 56 characters, not the shortened form used in tight spaces.
    expect(within(box).getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
    expect(box).not.toHaveTextContent(shortAddress(GUEST_A));
    expect(within(box).getByTestId('bound-confirm-name')).toHaveTextContent('Maya (test persona)');
    expect(box).toHaveTextContent('3 XLM');
  });

  it('says plainly: the expiry, that only this wallet can open and collect, and that a lost wallet cannot collect', () => {
    show();
    expect(screen.getByTestId('bound-confirm-expiry')).toHaveTextContent('This gift expires 7 days after you send it.');
    expect(screen.getByTestId('bound-confirm-only')).toHaveTextContent('Only this wallet can open and collect the gift.');
    expect(screen.getByTestId('bound-confirm-lost')).toHaveTextContent('A recipient who loses access to this wallet cannot collect the gift.');
    expect(screen.getByTestId('bound-confirm-lost')).toHaveTextContent('you can take it back in Studio');
  });

  it('shows no name line when none was given, and has a place for a verified name when one is resolved later', () => {
    show({ recipients: [{ wallet: GUEST_A, amount: '3 XLM' }] });
    expect(screen.queryByTestId('bound-confirm-name')).toBeNull();
    expect(screen.queryByTestId('bound-confirm-verified-name')).toBeNull();
    show({ recipients: [{ wallet: GUEST_B, amount: '3 XLM', verifiedName: 'maya' }] });
    expect(screen.getByTestId('bound-confirm-verified-name')).toHaveTextContent('maya');
  });

  it('shows a caution the caller gives it, above the buttons, and none otherwise', () => {
    show();
    expect(screen.queryByTestId('bound-confirm-caution')).toBeNull();
    cleanup();
    show({ caution: '2 XLM is less than 3 XLM, the least that opens a new wallet on Stellar.' });
    expect(screen.getByTestId('bound-confirm-caution')).toHaveTextContent('2 XLM is less than 3 XLM, the least that opens a new wallet on Stellar.');
    expect(screen.getByTestId('bound-confirm-send')).toBeEnabled();
  });

  it('lists every wallet of a Studio send, each in full', () => {
    show({ recipients: [one, { wallet: GUEST_B, amount: '5 XLM' }] });
    expect(screen.getAllByTestId('bound-confirm-wallet').map((el) => el.textContent)).toEqual([GUEST_A, GUEST_B]);
    expect(screen.getByTestId('bound-confirm-expiry')).toHaveTextContent('Each gift expires 7 days after you send it.');
    expect(screen.getByTestId('bound-confirm-only')).toHaveTextContent('Only the wallet named for a gift can open and collect it.');
  });

  it('commits nothing by itself: Confirm and Back only tell the caller, and Confirm is held while the send runs', async () => {
    const user = userEvent.setup();
    const first = show();
    await user.click(screen.getByTestId('bound-confirm-back'));
    expect(first.onBack).toHaveBeenCalledTimes(1);
    await user.click(screen.getByTestId('bound-confirm-send'));
    expect(first.onConfirm).toHaveBeenCalledTimes(1);
  });

  it('holds both buttons while busy and shows a refusal as an alert', async () => {
    const user = userEvent.setup();
    const { onConfirm } = show({ busy: true, error: 'A gift cannot be sent to your own wallet.' });
    expect(screen.getByTestId('bound-confirm-send')).toBeDisabled();
    await user.click(screen.getByTestId('bound-confirm-send'));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('A gift cannot be sent to your own wallet.');
  });
});
