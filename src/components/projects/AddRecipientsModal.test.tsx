import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, fireEvent, render as baseRender, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import sample from '../../../samples/demo-recipients.csv?raw';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { mockApi, requestsOf } from '@/test/apiMocks';
import { AddRecipientsModal } from './AddRecipientsModal';

const BULK = 'POST /api/recipients/bulk';
// The modal reads the public settings (the new-wallet minimum) through React Query.
const render = (ui: ReactElement) => baseRender(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
const TOKEN = ['e30', btoa(JSON.stringify({ exp: 4102444800 })).replace(/=+$/, ''), 'sig'].join('.');

function renderModal(onAdded = vi.fn()) {
  render(
    <AddRecipientsModal open projectId="proj_std" existingEmails={['taken@example.test']} suggestedAmount="5" onClose={vi.fn()} onAdded={onAdded} />,
  );
  return onAdded;
}

/** The dialog as the project page keeps it: closed after an add or by the host, and opened again by its button. */
function Reopened({ onAdded }: { onAdded: (count: number) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button data-testid="open-again" onClick={() => setOpen(true)} />
      <AddRecipientsModal open={open} projectId="proj_std" existingEmails={[]} suggestedAmount="5" onClose={() => setOpen(false)}
        onAdded={(count) => { setOpen(false); onAdded(count); }} />
    </>
  );
}
async function typeMaya(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId('recipients-mode-manual'));
  await user.type(screen.getByTestId('manual-name'), 'Maya');
  await user.type(screen.getByTestId('manual-email'), 'maya@example.test');
  await user.type(screen.getByTestId('manual-amount'), '3');
  await user.click(screen.getByTestId('manual-add'));
}

describe('AddRecipientsModal', () => {
  beforeEach(() => setSessionToken(TOKEN));
  afterEach(() => {
    clearSessionToken();
    vi.unstubAllGlobals();
  });

  it('imports the demo CSV after a clean preview, sending only the accepted fields', async () => {
    const api = mockApi({ [BULK]: { body: { created: 4 } } });
    const onAdded = renderModal();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('recipients-mode-csv'));
    await user.click(screen.getByTestId('csv-input'));
    await user.paste(sample);

    expect(screen.getAllByTestId('csv-preview-row')).toHaveLength(4);
    expect(screen.queryByTestId('csv-row-error')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('recipients-submit'));

    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(4));
    const body = requestsOf(api)[0].body as { projectId: string; recipients: Record<string, string>[] };
    expect(body.projectId).toBe('proj_std');
    expect(Object.keys(body.recipients[0]).sort()).toEqual(['amount', 'email', 'name', 'wallet']);
    expect(body.recipients[0]).toMatchObject({ name: 'Alex Morgan', email: 'alex.morgan@example.test', amount: '25' });
  });

  // The host may have taken someone off the project since, or corrected the address: the old one must not come back.
  it('opens empty after a batch was added: the people of that batch are not added with the next one', async () => {
    const api = mockApi({ [BULK]: { body: { created: 1 } } });
    const onAdded = vi.fn();
    render(<Reopened onAdded={onAdded} />);
    const user = userEvent.setup();
    await typeMaya(user);
    await user.click(screen.getByTestId('recipients-submit'));
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(1));

    await user.click(screen.getByTestId('open-again'));
    expect(screen.getByTestId('recipients-mode-manual')).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByText(/maya@example.test/)).toBeNull();
    expect(screen.getByTestId('recipients-submit')).toBeDisabled();

    await user.type(screen.getByTestId('manual-name'), 'Lee');
    await user.type(screen.getByTestId('manual-email'), 'lee@example.test');
    await user.type(screen.getByTestId('manual-amount'), '4');
    await user.click(screen.getByTestId('manual-add'));
    await user.click(screen.getByTestId('recipients-submit'));
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(2));
    expect((requestsOf(api)[1].body as { recipients: { email: string }[] }).recipients.map((r) => r.email)).toEqual(['lee@example.test']);
  });

  it('takes no other list while people are being added: the answer would wipe it', async () => {
    const api = mockApi({ [BULK]: { body: { created: 1 } } });
    const answer = api.getMockImplementation()!;
    let release!: () => void;
    const arrived = new Promise<void>((done) => (release = done));
    api.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') await arrived;
      return answer(input, init);
    });
    const onAdded = vi.fn();
    render(<Reopened onAdded={onAdded} />);
    const user = userEvent.setup();
    await typeMaya(user);
    await user.click(screen.getByTestId('recipients-submit'));
    await user.type(screen.getByTestId('manual-name'), 'Lee');
    expect(screen.getByTestId('manual-name'), 'typed into a list that is about to be emptied').toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(screen.getByText(/maya@example.test/)).toBeVisible();
    await user.click(screen.getByTestId('recipients-mode-csv'));
    expect(screen.queryByTestId('csv-input')).toBeNull();
    release();
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(1));
    await user.click(screen.getByTestId('open-again'));
    await user.type(screen.getByTestId('manual-name'), 'Lee');
    expect(screen.getByTestId('manual-name')).toHaveValue('Lee');
  });

  it('keeps the people typed by hand when it was closed without adding them', async () => {
    const api = mockApi({});
    render(<Reopened onAdded={vi.fn()} />);
    const user = userEvent.setup();
    await typeMaya(user);
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('recipients-submit')).toBeNull();
    await user.click(screen.getByTestId('open-again'));
    expect(screen.getByText(/maya@example.test/)).toBeVisible();
    expect(screen.getByTestId('recipients-submit')).toHaveTextContent('Add 1 recipient');
    expect(requestsOf(api)).toEqual([]);
  });

  describe('a CSV file', () => {
    const list = (amount: string) => 'name,email,amount\nMaya,maya@example.test,' + amount;
    /** A file that is read when the test says so. */
    const slowFile = (name: string) => {
      let settle!: { read: (text: string) => void; fail: () => void };
      const text = new Promise<string>((resolve, reject) => {
        settle = { read: resolve, fail: () => reject(new Error('gone')) };
      });
      return { file: Object.assign(new File([], name), { text: () => text }), ...settle };
    };
    const choose = (file: File) => fireEvent.change(screen.getByLabelText('Choose a CSV file'), { target: { files: [file] } });
    const input = () => screen.getByTestId('csv-input');
    const submit = () => screen.getByTestId('recipients-submit');

    it('requires a choice for ambiguous dots and sends only the confirmed decimal values', async () => {
      const api = mockApi({ [BULK]: { body: { created: 2 } } });
      renderModal();
      fireEvent.change(input(), { target: { value: list('"1.000"') + '\nLee,lee@example.test,12.345' } });
      const review = screen.getByTestId('csv-decimal-review');
      expect(review).toHaveTextContent('Row 2');
      expect(review).toHaveTextContent('1.000 means 1 XLM');
      expect(review).toHaveTextContent('1000 XLM');
      expect(review).toHaveTextContent('12.345 means 12.345 XLM');
      expect(review).toHaveTextContent('12345 XLM');
      expect(submit()).toBeDisabled();
      fireEvent.click(submit());
      expect(requestsOf(api).some((r) => r.key === BULK)).toBe(false);
      const confirm = screen.getByRole('checkbox', { name: /decimal point/i });
      fireEvent.click(confirm);
      expect(submit()).toBeEnabled();
      fireEvent.click(confirm);
      expect(submit()).toBeDisabled();
      fireEvent.click(confirm);
      fireEvent.click(submit());
      await waitFor(() => expect(requestsOf(api).find((r) => r.key === BULK)?.body).toMatchObject({
        recipients: [{ amount: '1.000' }, { amount: '12.345' }],
      }));
    });

    it('resets the decimal choice after edits and file replacement and keeps the other checks', async () => {
      renderModal();
      const confirm = () => fireEvent.click(screen.getByRole('checkbox', { name: /decimal point/i }));
      fireEvent.change(input(), { target: { value: list('002.500') } });
      expect(screen.getByTestId('csv-decimal-review')).toHaveTextContent('002.500 means 2.5 XLM. For 2500 XLM');
      confirm();
      expect(submit()).toBeEnabled();
      fireEvent.change(input(), { target: { value: list('1.000') } });
      expect(submit()).toBeDisabled();
      confirm();
      const next = slowFile('guests.csv');
      choose(next.file);
      await act(async () => next.read(list('1.000')));
      expect(submit()).toBeDisabled();
      fireEvent.change(input(), { target: { value: list('1.000') + '\nLee,taken@example.test,4' } });
      confirm();
      expect(submit()).toBeDisabled();
      expect(screen.getByTestId('csv-row-error')).toHaveTextContent('already a recipient');
    });

    it.each(['1000', '1.00', '1.0000', '1.0000001'])('leaves an unambiguous %s alone', (amount) => {
      renderModal();
      fireEvent.change(input(), { target: { value: list(amount) } });
      expect(screen.queryByTestId('csv-decimal-review')).toBeNull();
      expect(submit()).toBeEnabled();
    });

    it('empties the list while it is read, so that nothing of the list before can be added', async () => {
      renderModal();
      fireEvent.change(input(), { target: { value: list('2') } });
      expect(submit()).toBeEnabled();
      const next = slowFile('next.csv');
      choose(next.file);
      expect(submit()).toBeDisabled();
      expect(screen.queryByTestId('csv-preview-row')).toBeNull();
      expect(screen.getByRole('status')).toHaveTextContent('Reading the file…');
      await act(async () => next.read(list('2.5')));
      expect(screen.getByTestId('csv-preview-row')).toHaveTextContent('2.5 XLM');
      expect(screen.queryByRole('status')).toBeNull();
      expect(submit()).toBeEnabled();
    });

    it('of two files only the one chosen last counts, whichever is read first', async () => {
      renderModal();
      const [older, newer] = [slowFile('older.csv'), slowFile('newer.csv')];
      choose(older.file);
      choose(newer.file);
      await act(async () => older.read(list('2')));
      expect(submit()).toBeDisabled(); // still waiting for the newer one
      await act(async () => newer.read(list('2.5')));
      expect(input()).toHaveValue(list('2.5'));
      const [slow, quick] = [slowFile('slow.csv'), slowFile('quick.csv')];
      choose(slow.file);
      choose(quick.file);
      await act(async () => quick.read(list('4')));
      await act(async () => slow.read(list('3')));
      expect(input()).toHaveValue(list('4'));
    });

    it('does not write over what was typed while it was read', async () => {
      renderModal();
      const late = slowFile('late.csv');
      choose(late.file);
      fireEvent.change(input(), { target: { value: list('7') } });
      expect(screen.queryByRole('status')).toBeNull();
      await act(async () => late.read(list('2')));
      expect(input()).toHaveValue(list('7'));
    });

    it('can be chosen again after it was corrected: the browser keeps no choice', async () => {
      renderModal();
      const picker = screen.getByLabelText<HTMLInputElement>('Choose a CSV file');
      const saved = slowFile('guests.csv');
      await userEvent.setup().upload(picker, saved.file);
      expect(picker.files).toHaveLength(0);
      await act(async () => saved.read(list('25')));
      expect(input()).toHaveValue(list('25'));
    });

    it('stays ready to add when its own tab is pressed again', () => {
      renderModal();
      fireEvent.change(input(), { target: { value: list('2.5') } });
      fireEvent.click(screen.getByTestId('recipients-mode-csv'));
      expect(screen.getByTestId('csv-preview-row')).toHaveTextContent('2.5 XLM');
      expect(submit()).toBeEnabled();
    });

    it('is checked again when the project gets or loses a recipient meanwhile', () => {
      const client = new QueryClient();
      const modal = (existingEmails: string[]) => (
        <QueryClientProvider client={client}>
          <AddRecipientsModal open projectId="proj_std" existingEmails={existingEmails} suggestedAmount="5" onClose={vi.fn()} onAdded={vi.fn()} />
        </QueryClientProvider>
      );
      const { rerender } = baseRender(modal([]));
      fireEvent.change(input(), { target: { value: list('2.5') } });
      expect(submit()).toBeEnabled();
      rerender(modal(['maya@example.test']));
      expect(screen.getByTestId('csv-row-error')).toHaveTextContent('already a recipient');
      expect(submit()).toBeDisabled();
      rerender(modal([]));
      expect(screen.queryByTestId('csv-row-error')).toBeNull();
      expect(submit()).toBeEnabled();
    });

    it('that cannot be read says so, and leaves nothing to add', async () => {
      renderModal();
      fireEvent.change(input(), { target: { value: list('2') } });
      const lost = slowFile('lost.csv');
      choose(lost.file);
      await act(async () => lost.fail());
      expect(screen.getByRole('alert')).toHaveTextContent('The file could not be read. Choose another one, or paste its text.');
      expect(submit()).toBeDisabled();
      fireEvent.change(input(), { target: { value: list('2') } });
      expect(screen.queryByRole('alert')).toBeNull();
      expect(submit()).toBeEnabled();
    });
  });

  it('shows each bad row with its reason and keeps submit disabled', async () => {
    renderModal();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('csv-input'));
    await user.paste('name,email,amount\n"Kim, Charlie",kim@example.test,0.5\nTaken,taken@example.test,2');
    const errors = screen.getAllByTestId('csv-row-error').map((e) => e.textContent);
    expect(errors).toEqual([
      'Amount must be at least 1 XLM: a smaller payment cannot open a new Stellar account.',
      'This email is already a recipient of this project.',
    ]);
    expect(within(screen.getAllByTestId('csv-preview-row')[0]).getByText('Kim, Charlie')).toBeInTheDocument();
    expect(screen.getByTestId('recipients-submit')).toBeDisabled();
  });

  it('says how many rows are ready and what to fix when a CSV has a bad row (Docker review)', async () => {
    renderModal();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('csv-input'));
    await user.paste('name,email,amount\nAda,ada@example.test,3\nBo,bo@example.test,3\nCy,not-an-email,3');
    const summary = screen.getByTestId('recipients-summary');
    expect(summary).toHaveTextContent('2 of 3 rows are ready. Fix the row below, or remove it, to add the rest.');
    expect(summary).toHaveTextContent(/Row \d+: .*email/i);
    expect(screen.getByTestId('recipients-submit')).toBeDisabled();
  });

  // M3 (wording): the address is saved with the recipient and never checked when the gift is collected.
  it('says under the Stellar address field that it is for the sender\'s records, and that the link decides the wallet', async () => {
    renderModal();
    await userEvent.setup().click(screen.getByTestId('recipients-mode-manual'));
    const note = 'For your records only. Anyone who opens the emailed link can collect the gift to a wallet they choose.';
    expect(screen.getByText(note)).toBeVisible();
    expect(screen.getByTestId('manual-wallet')).toHaveAccessibleDescription(note);
    expect(screen.getByTestId('manual-wallet')).toHaveAccessibleName('Stellar address (optional)');
  });

  it('says the same about the wallet column of a CSV', () => {
    renderModal(); // the CSV mode comes first
    const note = 'The wallet column is for your records only. Anyone who opens the emailed link can collect the gift to a wallet they choose.';
    expect(screen.getByText(note)).toBeVisible();
    expect(screen.getByTestId('csv-input')).toHaveAccessibleDescription(note);
  });

  it('adds recipients by hand, checking each one', async () => {
    const api = mockApi({ [BULK]: { body: { created: 1 } } });
    renderModal();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('recipients-mode-manual'));
    await user.type(screen.getByTestId('manual-name'), 'Dana');
    await user.type(screen.getByTestId('manual-email'), 'Dana@Example.test');
    await user.type(screen.getByTestId('manual-amount'), '1.123456789');
    await user.click(screen.getByTestId('manual-add'));
    expect(screen.getByRole('alert')).toHaveTextContent('Amount has more than 7 decimals.');

    await user.clear(screen.getByTestId('manual-amount'));
    await user.type(screen.getByTestId('manual-amount'), '4');
    await user.click(screen.getByTestId('manual-add'));
    expect(screen.getByText('Dana · dana@example.test · 4 XLM')).toBeInTheDocument();
    await user.click(screen.getByTestId('recipients-submit'));
    await waitFor(() =>
      expect(requestsOf(api)[0].body).toEqual({ projectId: 'proj_std', recipients: [{ name: 'Dana', email: 'dana@example.test', amount: '4' }] }),
    );
  });

  it('pages through signed-in contacts with a sensible amount and skips contacts without email', async () => {
    const api = mockApi({
      'GET /api/contacts': {
        body: {
          items: [
            { id: 'c1', displayName: 'Erin', email: 'erin@example.test', wallet: null },
            { id: 'c2', displayName: 'No Mail', email: null, wallet: 'GAGDBQADRAQIMTQNAKTFBFCJ7PD2F4ELRBTACGN5BRHB4EWQDKGHQ2BS' },
          ],
          total: 2,
          page: 1,
          pageSize: 100,
        },
      },
      [BULK]: { body: { created: 1 } },
    });
    renderModal();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('recipients-mode-contacts'));
    const options = await screen.findAllByTestId('contact-option');
    expect(options[1]).toBeDisabled();
    expect(screen.getByTestId('contacts-amount')).toHaveValue('5');
    await user.click(options[0]);
    await user.click(screen.getByTestId('recipients-submit'));

    await waitFor(() => expect(requestsOf(api).map((r) => r.key)).toContain(BULK));
    const contactsCall = api.mock.calls.find(([url]) => String(url).includes('/api/contacts'))!;
    expect(String(contactsCall[0])).toContain('pageSize=100');
    expect((contactsCall[1]?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(requestsOf(api).find((r) => r.key === BULK)?.body).toEqual({
      projectId: 'proj_std',
      recipients: [{ name: 'Erin', email: 'erin@example.test', amount: '5' }],
    });
  });

  describe('one amount for several contacts (walk round, 1.7)', () => {
    const contacts = { 'GET /api/contacts': { body: { items: ['Erin', 'Omar', 'Tia'].map((name, i) => ({ id: 'c' + i, displayName: name, email: name.toLowerCase() + '@example.test', wallet: null })), total: 3, page: 1, pageSize: 100 } } };
    async function open(props: { suggestedAmount?: string; budgetLeft?: bigint }) {
      mockApi(contacts);
      render(<AddRecipientsModal open projectId="proj_std" existingEmails={[]} suggestedAmount="" onClose={vi.fn()} onAdded={vi.fn()} {...props} />);
      const user = userEvent.setup();
      await user.click(screen.getByTestId('recipients-mode-contacts'));
      return { user, options: await screen.findAllByTestId('contact-option') };
    }

    it('says at the field what the amount is, and starts empty: the budget is for all of them, not for each', async () => {
      const { user, options } = await open({ budgetLeft: 100_000_000n });
      const amount = screen.getByRole('textbox', { name: 'XLM for each person' });
      expect(screen.getByText('XLM for each person')).toBeVisible();
      expect(amount).toHaveValue('');
      expect(amount).toHaveAccessibleDescription('Left of the budget: 10 XLM.');
      await user.click(options[0]);
      await user.click(options[1]);
      expect(screen.queryByTestId('recipients-summary'), 'nothing is wrong yet: the amount is still to come').toBeNull();
      expect(screen.getByTestId('recipients-submit')).toBeDisabled();
    });

    it('shows the sum against the budget; more than that can still be added', async () => {
      const { user, options } = await open({ budgetLeft: 100_000_000n });
      const sum = () => screen.getByTestId('contacts-sum').textContent;
      await user.type(screen.getByTestId('contacts-amount'), '5');
      expect(sum(), 'nobody is chosen').toBe('Left of the budget: 10 XLM.');
      await user.click(options[0]);
      expect(sum()).toBe('1 × 5 XLM = 5 XLM, of the 10 XLM left of the budget.');
      await user.click(options[1]);
      expect(sum(), 'exactly the budget').toBe('2 × 5 XLM = 10 XLM, of the 10 XLM left of the budget.');
      await user.click(options[2]);
      expect(sum()).toBe('3 × 5 XLM = 15 XLM, 5 XLM more than what is left of the budget (10 XLM).');
      expect(screen.getByTestId('recipients-submit')).toBeEnabled();
      await user.type(screen.getByTestId('contacts-amount'), 'x');
      expect(sum()).toBe('Left of the budget: 10 XLM.');
      expect(screen.getByTestId('recipients-summary')).toHaveTextContent('Amount must be a number of XLM');
    });

    it('a budget that is all planned is said to be so', async () => {
      const { user, options } = await open({ suggestedAmount: '3', budgetLeft: 0n });
      expect(screen.getByTestId('contacts-amount')).toHaveValue('3');
      expect(screen.getByTestId('contacts-sum')).toHaveTextContent('The whole budget is planned already.');
      await user.click(options[0]);
      expect(screen.getByTestId('contacts-sum').textContent).toBe('1 × 3 XLM = 3 XLM. The whole budget is planned already.');
    });
  });

  it.each([
    ['recipients_locked', /Recipients are locked once funding has arrived/],
    ['duplicate_email', /already on the list/],
  ])('explains a %s refusal in plain words', async (error, message) => {
    mockApi({ [BULK]: { status: 409, body: { error } } });
    renderModal();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('recipients-mode-manual'));
    await user.type(screen.getByTestId('manual-name'), 'Dana');
    await user.type(screen.getByTestId('manual-email'), 'dana@example.test');
    await user.type(screen.getByTestId('manual-amount'), '4');
    await user.click(screen.getByTestId('manual-add'));
    await user.click(screen.getByTestId('recipients-submit'));
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
  });

  it('warns, without refusing, about gifts under the new-wallet minimum from the public settings', async () => {
    mockApi({});
    renderModal();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('csv-input'));
    await user.paste('name,email,amount\nKim,kim@example.test,2\nLee,lee@example.test,5');
    expect(await screen.findByTestId('recipients-new-wallet-warning')).toHaveTextContent(
      '1 recipient gets less than 3 XLM. Anyone whose Stellar wallet is brand new will not be able to collect a gift that small',
    );
    expect(screen.getByTestId('recipients-submit')).toBeEnabled();
  });
});
