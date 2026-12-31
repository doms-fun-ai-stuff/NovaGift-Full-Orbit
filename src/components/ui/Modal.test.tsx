import { useState } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Gift } from 'lucide-react';
import { Modal } from './Modal';

describe('Modal (the shared dialog frame on Radix Dialog)', () => {
  it('is a dialog named by its title, with the body, the footer and a Close button', () => {
    const onClose = vi.fn();
    render(
      <Modal title="Add a recipient" description="One person, one gift." icon={Gift} onClose={onClose} testId="sample-modal" footer={<button type="button">Save</button>}>
        <p>Body text</p>
      </Modal>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Add a recipient' });
    expect(dialog).toHaveAttribute('data-testid', 'sample-modal');
    expect(dialog).toHaveAccessibleDescription('One person, one gift.');
    expect(screen.getByRole('heading', { name: 'Add a recipient' })).toHaveFocus();
    expect(dialog).toHaveTextContent('Body text');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape', () => {
    const onClose = vi.fn();
    render(<Modal title="Details" onClose={onClose}>Body</Modal>);
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a press beside a form closes nothing and keeps what was typed; Escape still closes it, and a press beside a dialog without fields', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { unmount } = render(
      <Modal title="Edit Contact" onClose={onClose}>
        <input aria-label="Full name" />
      </Modal>,
    );
    await user.type(screen.getByRole('textbox', { name: 'Full name' }), 'Maya');
    await user.click(document.querySelector('.np-overlay')!);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Full name' })).toHaveValue('Maya');
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    unmount();

    render(<Modal title="Clear cached data?" onClose={onClose}>Body</Modal>);
    await user.click(document.querySelector('.np-overlay')!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('gives the keyboard back to the control that opened it', async () => {
    function Page() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Open details</button>
          {open && <Modal title="Details" onClose={() => setOpen(false)}>Body</Modal>}
        </>
      );
    }
    render(<Page />);
    const opener = screen.getByRole('button', { name: 'Open details' });
    opener.focus();
    fireEvent.click(opener);
    expect(screen.getByRole('heading', { name: 'Details' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it('cannot be closed while busy, and shows an error as an alert', () => {
    const onClose = vi.fn();
    render(<Modal title="Saving" busy error="Could not save. Try again." onClose={onClose}>Body</Modal>);
    expect(screen.getByRole('button', { name: 'Close' })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not save. Try again.');
  });
});
