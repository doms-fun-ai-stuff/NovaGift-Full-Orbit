import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SaveMySpot } from './SaveMySpot';

function renderSpot(onSave = vi.fn().mockResolvedValue(undefined)) {
  render(<SaveMySpot amount="3" assetCode="XLM" onOpen={vi.fn()} onSave={onSave} />);
  return onSave;
}

describe('SaveMySpot dialog', () => {
  it('moves focus into the dialog, closes on Escape and returns focus to the button', async () => {
    const user = userEvent.setup();
    renderSpot();
    await user.click(screen.getByTestId('save-my-spot'));

    expect(screen.getByRole('dialog', { name: 'Save My Spot' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('save-my-spot-email')).toHaveFocus());

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('save-my-spot')).toHaveFocus());
  });

  it('keeps keyboard focus inside the dialog', async () => {
    const user = userEvent.setup();
    renderSpot();
    await user.click(screen.getByTestId('save-my-spot'));
    await user.type(screen.getByTestId('save-my-spot-email'), 'b@example.com');
    const dialog = screen.getByRole('dialog');
    for (let i = 0; i < 5; i++) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
  });

  it('sends the trimmed email and shows a refusal inside the dialog', async () => {
    const onSave = renderSpot(vi.fn().mockRejectedValue(new Error('A Claim Pass was already sent to this email.')));
    const user = userEvent.setup();
    await user.click(screen.getByTestId('save-my-spot'));
    await user.type(screen.getByTestId('save-my-spot-email'), ' b@example.com ');
    await user.click(screen.getByTestId('save-my-spot-submit'));
    expect(onSave).toHaveBeenCalledWith('b@example.com');
    expect(await screen.findByTestId('claim-error')).toHaveTextContent('already sent');
    expect(screen.getByRole('dialog')).toContainElement(screen.getByTestId('claim-error'));
  });

  it('says beside the field, from the start, that the host can see the address, and joins it to the field', async () => {
    const user = userEvent.setup();
    renderSpot();
    await user.click(screen.getByTestId('save-my-spot'));
    const field = screen.getByTestId('save-my-spot-email');
    const told = 'The host of this event can see this address.';
    expect(screen.getByText(told)).toBeVisible();
    expect(field).toHaveAccessibleDescription(told);
    await user.type(field, 'guest@example');
    expect(field).toHaveAccessibleDescription(`${told} Enter a full email address, such as you@example.com.`);
    await user.type(field, '.com');
    expect(field).toHaveAccessibleDescription(told);
  });

  it('says why Save is disabled when the email is not a full address', async () => {
    const user = userEvent.setup();
    renderSpot();
    await user.click(screen.getByTestId('save-my-spot'));
    await user.type(screen.getByTestId('save-my-spot-email'), 'guest');
    expect(screen.queryByTestId('save-my-spot-email-hint')).toBeNull(); // still typing
    await user.type(screen.getByTestId('save-my-spot-email'), '@example');
    expect(screen.getByTestId('save-my-spot-email-hint')).toHaveTextContent('Enter a full email address, such as you@example.com.');
    expect(screen.getByTestId('save-my-spot-submit')).toBeDisabled();
    await user.type(screen.getByTestId('save-my-spot-email'), '.com');
    expect(screen.queryByTestId('save-my-spot-email-hint')).toBeNull();
    expect(screen.getByTestId('save-my-spot-submit')).toBeEnabled();
  });
});
