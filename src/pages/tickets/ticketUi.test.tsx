/** The dialog of the ticket pages: the Tab key does not leave it, whatever can be pressed in it at the moment. */
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { TButton, TicketDialog } from './ticketUi';

afterEach(cleanup);

const page = (busy: boolean) => (
  <>
    <button type="button">Behind, before</button>
    <TicketDialog
      open
      title="Close this event?"
      onClose={vi.fn()}
      testId="dialog"
      footer={<><TButton disabled={busy}>Not yet</TButton><TButton busy={busy}>Close event</TButton></>}
    >
      <p>Entry ends for everyone.</p>
    </TicketDialog>
    <button type="button">Behind, after</button>
  </>
);

it('holds the focus while its answer is awaited and nothing in it can be pressed', async () => {
  const user = userEvent.setup();
  const { rerender } = render(page(false));
  await user.click(screen.getByRole('button', { name: 'Close event' }));
  rerender(page(true));
  for (const shift of [false, true, false]) {
    await user.tab({ shift });
    expect(screen.getByTestId('dialog')).toHaveFocus();
  }
  rerender(page(false));
  await user.tab();
  expect(screen.getByRole('button', { name: 'Not yet' })).toHaveFocus();
});

it('goes round a group of choices as the browser does, with the chosen one as its one stop', async () => {
  const user = userEvent.setup();
  render(
    <>
      <button type="button">Behind, before</button>
      <TicketDialog open title="Settle" onClose={vi.fn()} testId="dialog" footer={<TButton>Record</TButton>}>
        <label><input type="radio" name="d" defaultChecked={false} />Honor</label>
        <label><input type="radio" name="d" defaultChecked />Deny</label>
      </TicketDialog>
    </>,
  );
  screen.getByLabelText('Deny').focus();
  await user.tab({ shift: true });
  expect(screen.getByRole('button', { name: 'Record' })).toHaveFocus();
  await user.tab();
  expect(screen.getByLabelText('Deny')).toHaveFocus();
});
