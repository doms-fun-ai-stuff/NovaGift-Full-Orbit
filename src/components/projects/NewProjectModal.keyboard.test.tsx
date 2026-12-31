/**
 * The project wizard with the keyboard alone: the cards are real choices, the dialog keeps the focus while it is open
 * and gives it back to the button that opened it.
 */
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { ToastProvider } from '@/hooks/useToast';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { NewProjectModal } from './NewProjectModal';

const CREATE = 'POST /api/qr/projects';
function Address() {
  const { pathname, search } = useLocation();
  return <output data-testid="address">{pathname + search}</output>;
}
/** The projects page around the wizard: a link before it, the button that opens it, and something after it. */
function Page() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <a href="/contacts">Contacts</a>
      <button data-testid="opener" onClick={() => setOpen(true)}>New Project</button>
      {open && <NewProjectModal isOpen onClose={() => setOpen(false)} />}
      <button>After</button>
      <Address />
    </>
  );
}
async function openWizard(routes: Parameters<typeof mockApi>[0] = {}) {
  const api = mockApi({ [CREATE]: { body: { project: { id: 'proj_1' } } }, ...routes });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <MemoryRouter>
          <Page />
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup();
  screen.getByTestId('opener').focus();
  await user.keyboard('{Enter}');
  const dialog = screen.getByRole('dialog', { name: 'Create new project' });
  const created = () => requestsOf(api).filter((r) => r.key === CREATE).map((r) => r.body);
  return { user, dialog, created };
}
const kinds = () => screen.getByRole('radiogroup', { name: 'Choose the type of project you want to create' });
/** Chooses a kind and fills in the first step, from the title on. */
async function firstStep(user: ReturnType<typeof userEvent.setup>, kind: 'Standard Gift' | 'QR Event') {
  await user.tab();
  await user.keyboard('[Space]');
  if (kind === 'QR Event') await user.keyboard('{ArrowRight}');
  await user.tab();
  await user.keyboard('Book club');
  await user.tab();
  await user.keyboard('9');
}

describe('the project wizard with the keyboard alone', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('the two kinds of project are one named choice that Tab reaches, Space takes and the arrows change', async () => {
    const { user } = await openWizard();
    const [standard, event] = within(kinds()).getAllByRole('radio');
    expect(standard).toHaveAccessibleName('Standard Gift');
    expect(standard).toHaveAccessibleDescription(/Traditional gifting with email/);
    expect(standard).not.toHaveAccessibleDescription(/wallet|personalized/i); // 3.15: this start has neither
    expect(event).toHaveAccessibleName('QR Event');
    expect(event).toHaveAccessibleDescription(/QR code-based gifting for events/);
    expect(standard).not.toBeChecked();
    expect(event).not.toBeChecked();

    await user.tab();
    expect(standard).toHaveFocus();
    await user.keyboard('[Space]');
    expect(standard).toBeChecked();
    expect(screen.getByTestId('wizard-kind-standard')).toHaveClass('np-card-on');
    await user.keyboard('{ArrowRight}');
    expect(event).toBeChecked();
    expect(event).toHaveFocus();
    expect(standard).not.toBeChecked();
    expect(screen.getByTestId('wizard-kind-qr')).toHaveClass('np-card-on');
    // The choice is one stop: the next is the name, and the way back leads to what is chosen.
    await user.tab();
    expect(screen.getByTestId('wizard-name')).toHaveFocus();
    await user.tab({ shift: true });
    expect(event).toHaveFocus();
  });

  it('creates a project and asks for its recipients: "Add Now" is a choice like the first one', async () => {
    const { user, created } = await openWizard();
    await firstStep(user, 'Standard Gift');
    await user.keyboard('{Tab}{Tab}');
    expect(screen.getByTestId('wizard-next')).toHaveFocus();
    await user.keyboard('{Enter}');

    const when = screen.getByRole('radiogroup', { name: 'Would you like to add recipients now or later?' });
    const [later, now] = within(when).getAllByRole('radio');
    expect(later).toHaveAccessibleName('Add Later');
    expect(now).toHaveAccessibleName('Add Now');
    expect(later).toBeChecked();
    await user.tab();
    expect(later).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(now).toBeChecked();
    await user.tab();
    expect(screen.getByTestId('wizard-skin')).toHaveFocus();
    await user.keyboard('{Tab}{Tab}{Tab}');
    expect(screen.getByTestId('wizard-submit')).toHaveFocus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('/studio/projects/proj_1?addRecipients=1'));
    expect(created()).toEqual([{ name: 'Book club', kind: 'STANDARD', assetCode: 'XLM', budget: '9' }]);
  });

  it('a new step starts at its title: Enter pressed twice on Next does not create the project unasked', async () => {
    const { user, created } = await openWizard();
    await firstStep(user, 'Standard Gift');
    await user.keyboard('{Tab}{Tab}{Enter}{Enter}');
    expect(screen.getByRole('heading', { name: 'Add Recipients' })).toHaveFocus();
    expect(created()).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByRole('heading', { name: 'Create New Project' })).toHaveFocus();
  });

  it('the focus goes into the dialog, starts at its title and never leaves it with Tab', async () => {
    const { user, dialog } = await openWizard();
    expect(within(dialog).getByRole('heading', { name: 'Create New Project' })).toHaveFocus();
    // Before anything is chosen Next cannot be reached: a card and Cancel are the only two stops.
    for (let i = 0; i < 5; i++) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }
    await user.click(screen.getByTestId('wizard-kind-qr'));
    const seen = new Set<string>();
    for (let i = 0; i < 12; i++) {
      await user.tab({ shift: i % 12 > 6 });
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
      seen.add(document.activeElement?.getAttribute('data-testid') ?? document.activeElement?.textContent ?? '');
    }
    expect(seen).toContain('wizard-name');
    expect(seen).toContain('Cancel');
    // Round the end and back to the choice, it is at the card that is chosen, not at the other one.
    screen.getByRole('button', { name: 'Cancel' }).focus();
    await user.tab();
    expect(screen.getByRole('radio', { name: 'QR Event' })).toHaveFocus();
    await user.tab({ shift: true });
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it.each(['Escape', 'Cancel'])('%s closes it and the focus is back on the button that opened it', async (way) => {
    const { user } = await openWizard();
    await firstStep(user, 'Standard Gift');
    if (way === 'Escape') await user.keyboard('{Escape}');
    else await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(screen.getByTestId('opener')).toHaveFocus());
  });

  it('Escape closes nothing while the project is being created', async () => {
    const { user, created } = await openWizard();
    await firstStep(user, 'Standard Gift');
    await user.click(screen.getByTestId('wizard-next'));
    let answer = () => {};
    const answered = new Promise<void>((done) => (answer = done));
    const server = fetch;
    vi.stubGlobal('fetch', async (...request: Parameters<typeof fetch>) => {
      const response = await server(...request);
      await answered;
      return response;
    });
    await user.click(screen.getByTestId('wizard-submit'));
    await waitFor(() => expect(created()).toHaveLength(1));
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Create new project' })).toBeInTheDocument();
    answer();
    await waitFor(() => expect(screen.getByTestId('address')).toHaveTextContent('/studio/projects/proj_1'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a press beside the dialog closes nothing, as before: what was typed is still there', async () => {
    const { user, dialog } = await openWizard();
    await firstStep(user, 'Standard Gift');
    fireEvent.pointerDown(dialog.parentElement!);
    fireEvent.click(dialog.parentElement!);
    expect(screen.getByTestId('wizard-name')).toHaveValue('Book club');
  });

  it('every field of the three steps has the name that stands above it, and its hint where it has one', async () => {
    const { user, dialog } = await openWizard();
    /** What stands on the step now: no field without a name, and no label that belongs to nothing. */
    const allTied = () => {
      for (const field of dialog.querySelectorAll('input, select, textarea')) expect(field).toHaveAccessibleName();
      for (const label of dialog.querySelectorAll('label')) expect(label.control, label.textContent ?? '').not.toBeNull();
    };
    await firstStep(user, 'QR Event');
    allTied();
    expect(screen.getByLabelText('Project Name')).toHaveValue('Book club');
    await user.click(screen.getByTestId('wizard-next'));
    expect(await screen.findByLabelText('Event Type')).toHaveValue('POOL');
    allTied();
    expect(screen.getByLabelText('Pool Size')).toBe(screen.getByTestId('wizard-pool-size'));
    expect(screen.getByLabelText('Amount per Claim')).toBe(screen.getByTestId('wizard-amount'));
    expect(screen.getByLabelText('Grace Period (minutes)')).toBe(screen.getByTestId('wizard-grace'));
    expect(screen.getByLabelText('Grace Period (minutes)')).toHaveAccessibleDescription('Extra time to claim after the end, up to 120 minutes');
    expect(screen.getByLabelText('Redemption Window (days)')).toHaveAccessibleDescription('Days to redeem "Save My Spot" passes, up to 30');
    const collected = screen.getByRole('radiogroup', { name: 'Saved spots can be collected' });
    expect(collected).toHaveAccessibleDescription(/When guests who chose "Save My Spot" can use their Claim Pass/);
    expect(within(collected).getAllByRole('radio').map((r) => (r as HTMLInputElement).value)).toEqual(['AFTER_EVENT', 'DURING_EVENT_AND_AFTER']);
    // A press on the words goes to their field, as with the first step's.
    await user.click(screen.getByText('Amount per Claim'));
    expect(screen.getByTestId('wizard-amount')).toHaveFocus();
    await user.clear(screen.getByTestId('wizard-amount'));
    await user.keyboard('3');
    await user.clear(screen.getByTestId('wizard-pool-size'));
    await user.type(screen.getByTestId('wizard-pool-size'), '2');
    await user.click(screen.getByTestId('wizard-next'));
    expect(await screen.findByLabelText('Number of Codes to Generate Now')).toBe(screen.getByTestId('wizard-code-count'));
    expect(screen.getByTestId('wizard-code-count')).toHaveAccessibleDescription(/^Recommended: 2 \(matches pool size\)/);
    allTied();
  });

  it('a kind that can no longer change is shown as chosen and cannot be changed with the keyboard either', async () => {
    const { user } = await openWizard({ 'POST /api/qr/events': { status: 500, body: { error: 'internal_error' } } });
    await firstStep(user, 'QR Event');
    await user.click(screen.getByTestId('wizard-next'));
    await user.clear(screen.getByTestId('wizard-pool-size'));
    await user.type(screen.getByTestId('wizard-pool-size'), '2');
    await user.click(screen.getByTestId('wizard-next'));
    await user.click(screen.getByTestId('wizard-submit'));
    await screen.findByTestId('wizard-draft-note');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    const [standard, event] = within(kinds()).getAllByRole('radio');
    expect(event).toBeChecked();
    expect(event).toBeDisabled();
    expect(standard).toBeDisabled();
    await user.tab();
    expect(screen.getByTestId('wizard-name')).toHaveFocus();
  });
});
