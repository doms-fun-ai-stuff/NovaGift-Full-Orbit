import { describe, it, expect, vi, afterEach } from 'vitest';
import { useLocation } from 'react-router-dom';
import { act, render, screen, waitFor, within } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { GUEST_A, HOST, SETTINGS_KEY, TEST_SETTINGS, mockApi, requestsOf } from '@/test/apiMocks';
import { NETWORK_ERROR_MESSAGE } from '@/api/errorMessages';
import ContactsPage from './ContactsPage';

const auth = vi.hoisted(() => ({ hasSession: true }));
vi.mock('@/hooks/useStudioAuthBootstrap', () => ({
  useStudioAuthBootstrap: () => ({ bootstrapping: false, hasSession: auth.hasSession, authError: null, retry: vi.fn() }),
}));
vi.mock('@/stores/useWalletStore', () => ({
  useWalletStore: Object.assign((select: (s: { connected: boolean }) => unknown) => select({ connected: false }), { getState: () => ({}), subscribe: () => () => {} }),
}));

describe('ContactsPage', () => {
  afterEach(() => {
    auth.hasSession = true;
    vi.unstubAllGlobals();
  });

  it('asks to connect a wallet instead of loading when signed out', () => {
    auth.hasSession = false;
    const api = mockApi({});
    render(<ContactsPage />);
    expect(screen.getByTestId('connect-wallet')).toBeInTheDocument();
    expect(api).not.toHaveBeenCalled();
  });

  it('brings back the Connect wallet prompt when the API answers 401', async () => {
    mockApi({ 'GET /api/contacts': { status: 401, body: { error: 'unauthorized' } } });
    render(<ContactsPage />);
    expect(await screen.findByTestId('connect-wallet')).toBeInTheDocument();
  });

  it('lists the signed-in wallet contacts', async () => {
    mockApi({
      'GET /api/contacts': { body: { items: [{ id: 'c1', displayName: 'Erin', email: 'erin@example.test' }], total: 1, page: 1, pageSize: 20 } },
    });
    render(<ContactsPage />);
    expect(await screen.findByText('Erin')).toBeInTheDocument();
  });

  it('a double click on Add Contact adds the contact once', async () => {
    const empty = { body: { items: [], total: 0, page: 1, pageSize: 20 } };
    const api = mockApi({ 'GET /api/contacts': empty, 'POST /api/contacts': { body: { id: 'c1', displayName: 'Erin' } } });
    render(<ContactsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Add Contact/ }));
    await user.type(screen.getByPlaceholderText('Enter full name'), 'Erin');
    await user.type(screen.getByPlaceholderText('email@example.com (optional)'), 'erin@example.test');
    const add = screen.getAllByRole('button', { name: /Add Contact/ }).at(-1)!;
    act(() => {
      add.click();
      add.click();
    });
    await waitFor(() => expect(requestsOf(api).filter((r) => r.key === 'GET /api/contacts').length).toBeGreaterThan(1));
    expect(requestsOf(api).filter((r) => r.key === 'POST /api/contacts')).toHaveLength(1);
  });

  const Arrived = () => {
    const { pathname, search, hash, state } = useLocation();
    return <output data-testid="arrived">{JSON.stringify([pathname + search + hash, state])}</output>;
  };
  const arrived = () => JSON.parse(screen.getByTestId('arrived').textContent!);

  it.each([
    ['off', false, [{ name: 'Erin', email: 'erin@example.test' }]],
    ['on', true, [{ name: 'Erin', email: 'erin@example.test', wallet: HOST }, { name: 'Noah', wallet: GUEST_A }]],
  ] as const)('"Send a gift" opens the gift form for a contact a gift can go to, and leaves the page address clean (3.14, gifts to a wallet %s)', async (_, boundGifts, expected) => {
    const rows = [{ id: 'c1', displayName: 'Erin', email: 'erin@example.test', wallet: HOST }, { id: 'c2', displayName: 'Noah', wallet: GUEST_A }];
    const api = mockApi({
      [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts } },
      'GET /api/contacts': { body: { items: rows, total: 2, page: 1, pageSize: 20 } },
    });
    for (const [index, contact] of expected.entries()) {
      const view = render(<><ContactsPage /><Arrived /></>);
      const buttons = await screen.findAllByRole('button', { name: /^Send a gift to/ });
      if (boundGifts) await waitFor(() => expect(screen.getAllByRole('button', { name: /^Send a gift to/ })).toHaveLength(2));
      else expect(buttons).toHaveLength(1);
      // Noah has a wallet address only: where a gift cannot go to one, the row says what is missing.
      await waitFor(() => expect(screen.queryAllByText('To send a gift, add an email address.')).toHaveLength(boundGifts ? 0 : 1));
      await userEvent.setup().click(await screen.findByRole('button', { name: 'Send a gift to ' + contact.name }));
      await waitFor(() => expect(arrived(), String(index)).toEqual(['/create', { contact }])); // the contact is read again first
      view.unmount();
    }
    expect(requestsOf(api).every((r) => r.key.startsWith('GET'))).toBe(true);
  });

  it('says that a gift needs an email address only once the settings are there: until then a wallet address may be enough', async () => {
    const api = mockApi({
      [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: false } },
      'GET /api/contacts': { body: { items: [{ id: 'c2', displayName: 'Noah', wallet: GUEST_A }], total: 1, page: 1, pageSize: 20 } },
    });
    let answer = () => {};
    const settings = new Promise<void>((resolve) => (answer = resolve));
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes('/api/qr/settings')) await settings;
      return api(input, init);
    });
    render(<ContactsPage />);
    expect(await screen.findByText('Noah')).toBeInTheDocument();
    expect(screen.queryByText('To send a gift, add an email address.')).toBeNull();
    answer();
    expect(await screen.findByText('To send a gift, add an email address.')).toBeInTheDocument();
  });

  it('says when a search finds nobody, keeps the size of the whole book, and gives the way back to it (2.10)', async () => {
    const erin = { id: 'c1', displayName: 'Erin', email: 'erin@example.test' };
    const book = { total: 3, vip: 1, team: 2 };
    const answer = (...items: unknown[]) => ({ body: { items, total: items.length, page: 1, pageSize: 20, book } });
    mockApi({ 'GET /api/contacts': [answer(erin), answer(), answer(erin)] });
    render(<ContactsPage />);
    const user = userEvent.setup();
    await screen.findByText('Erin');
    await user.click(screen.getByLabelText('Search contacts'));
    await user.paste('zzz');
    expect(await screen.findByText('No match for “zzz”')).toBeVisible();
    expect(screen.getByText('You have 3 contacts.')).toBeVisible();
    expect(screen.queryByText('No contacts yet')).toBeNull();
    const figure = (name: string) => screen.getByText(name).parentElement!;
    expect(figure('Total Contacts')).toHaveTextContent('Total Contacts3');
    expect(figure('VIP Contacts')).toHaveTextContent('VIP Contacts1');
    expect(figure('Team Members')).toHaveTextContent('Team Members2');
    await user.click(screen.getByRole('button', { name: 'Show all contacts' }));
    expect(await screen.findByText('Erin')).toBeVisible();
    expect(screen.getByLabelText('Search contacts')).toHaveValue('');
  });

  it.each([
    ['answers 500', async () => new Response('{"error":"internal_server_error"}', { status: 500 }), 'Something went wrong. Please try again.'],
    ['answers with a cut body', async () => new Response('{"items":[{"displayName":"Er', { status: 200 }), NETWORK_ERROR_MESSAGE],
    ['cannot be reached', async () => Promise.reject(new TypeError('Failed to fetch')), NETWORK_ERROR_MESSAGE],
  ])('gives no figures of a book it could not read: the server %s', async (_, reply, sentence) => {
    const api = mockApi({});
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => (String(input).includes('/api/contacts') ? reply() : api(input, init)));
    render(<ContactsPage />);
    expect((await screen.findByTestId('contacts-error')).textContent).toBe(sentence);
    for (const name of ['Total Contacts', 'VIP Contacts', 'Team Members'])
      expect(screen.getByText(name).parentElement!.textContent).toBe(`${name}–not available`);
    expect(screen.getByText('Selected').parentElement).toHaveTextContent('Selected0');
    expect(screen.queryByText('No contacts yet')).toBeNull();
  });

  it('does not call an empty list all selected, and keeps the contact that was chosen before the search', async () => {
    const erin = { id: 'c1', displayName: 'Erin', email: 'erin@example.test' };
    const answer = (...items: unknown[]) => ({ body: { items, total: items.length, page: 1, pageSize: 20, book: { total: 1, vip: 0, team: 0 } } });
    mockApi({ 'GET /api/contacts': [answer(erin), answer(), answer(erin)] });
    render(<ContactsPage />);
    const user = userEvent.setup();
    const all = () => screen.getByLabelText('Select all shown');
    await user.click(await screen.findByLabelText('Select Erin'));
    expect(all()).toBeChecked();
    await user.click(screen.getByLabelText('Search contacts'));
    await user.paste('zzz');
    expect(await screen.findByText('No match for “zzz”')).toBeVisible();
    expect(all()).not.toBeChecked();
    expect(all()).toBeDisabled();
    expect(screen.getByTestId('contacts-delete')).toHaveTextContent('Delete (1)');
    await user.click(screen.getByRole('button', { name: 'Show all contacts' }));
    expect(await screen.findByLabelText('Select Erin')).toBeChecked();
    expect(all()).toBeEnabled();
    expect(all()).toBeChecked();
  });

  it('says that no contact has a tag, and says "No contacts yet" only of an empty book (2.10)', async () => {
    const answer = (total: number) => ({ body: { items: [], total: 0, page: 1, pageSize: 20, book: { total, vip: 0, team: 0 } } });
    mockApi({ 'GET /api/contacts': [answer(0), answer(1)] });
    render(<ContactsPage />);
    expect(screen.queryByText('No contacts yet')).toBeNull(); // nothing is known before the first answer
    expect(await screen.findByText('No contacts yet')).toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: 'VIP' }));
    expect(await screen.findByText('No contact has the tag “VIP”')).toBeVisible();
    expect(screen.getByText('You have 1 contact.')).toBeVisible();
  });

  const book = (items: unknown[] = [{ id: 'c1', displayName: 'Erin', email: 'erin@example.test' }]) => ({
    body: { items, total: items.length, page: 1, pageSize: 20 },
  });

  it.each([
    ['is saved', { body: { id: 'c1', displayName: 'Erin' } }],
    ['is refused', { status: 400, body: { error: 'invalid_email', message: 'Enter a valid email address' } }],
  ])('a slow save keeps its own form until the answer, so it cannot close or mark the next one (the contact %s)', async (how, answer) => {
    const two = book([{ id: 'c1', displayName: 'Erin', email: 'erin@example.test' }, { id: 'c2', displayName: 'Noah', email: 'noah@example.test' }]);
    const api = mockApi({ 'GET /api/contacts': two, 'PUT /api/contacts/c1': answer });
    const respond = api.getMockImplementation()!;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    api.mockImplementation(async (...args) => {
      const reply = await respond(...args);
      if (args[1]?.method === 'PUT') await held;
      return reply;
    });
    render(<ContactsPage />);
    const user = userEvent.setup();
    const row = async (name: string) => (await screen.findByText(name)).closest('tr')!;
    await user.click(within(await row('Erin')).getByRole('button', { name: 'Edit' }));
    await user.click(screen.getByRole('button', { name: /Save Changes/ }));

    const form = screen.getByRole('dialog', { name: 'Edit Contact' });
    await user.keyboard('{Escape}');
    expect(form).toBeInTheDocument();
    expect(within(form).getByRole('button', { name: 'Close' })).toBeDisabled();
    expect(within(form).getByRole('button', { name: 'Cancel' })).toBeDisabled();

    await act(async () => release());
    if (how === 'is saved') await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    else {
      await waitFor(() => expect(within(form).getByRole('button', { name: 'Cancel' })).toBeEnabled());
      expect(within(form).getByRole('alert')).toBeInTheDocument();
      await user.click(within(form).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('dialog')).toBeNull();
    }
    // The next form is its own: open, with its own contact and no word of the first.
    await user.click(within(await row('Noah')).getByRole('button', { name: 'Edit' }));
    expect(screen.getByPlaceholderText('Enter full name')).toHaveValue('Noah');
    expect(within(screen.getByRole('dialog')).queryByRole('alert')).toBeNull();
  });

  it('names a bad email inside the dialog before sending anything (bug bash M4)', async () => {
    const api = mockApi({ 'GET /api/contacts': book([]) });
    render(<ContactsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Add Contact/ }));
    await user.type(screen.getByPlaceholderText('Enter full name'), 'Erin');
    await user.type(screen.getByPlaceholderText('email@example.com (optional)'), 'erin@');
    await user.click(screen.getAllByRole('button', { name: /Add Contact/ }).at(-1)!);
    const error = screen.getByTestId('contact-field-error');
    expect(error).toHaveAttribute('data-field', 'email');
    expect(error).toHaveTextContent('Email address: enter a valid address');
    expect(requestsOf(api).map((r) => r.key)).not.toContain('POST /api/contacts');
  });

  it("shows the server's refusal inside the dialog, naming the field", async () => {
    mockApi({
      'GET /api/contacts': book([]),
      'POST /api/contacts': { status: 400, body: { error: 'validation_failed', message: 'Invalid', details: [{ path: ['displayName'], message: 'Too long' }] } },
    });
    render(<ContactsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Add Contact/ }));
    await user.type(screen.getByPlaceholderText('Enter full name'), 'Erin');
    await user.type(screen.getByPlaceholderText('email@example.com (optional)'), 'erin@example.test');
    await user.click(screen.getAllByRole('button', { name: /Add Contact/ }).at(-1)!);
    expect(await screen.findByTestId('contact-form-error')).toHaveTextContent('Full name: enter a name of up to 100 characters.');
    expect(screen.queryByTestId('contacts-error')).toBeNull(); // not hidden behind the dialog
  });

  it('asks before deleting, and deletes only on Delete', async () => {
    const api = mockApi({ 'GET /api/contacts': book(), 'DELETE /api/contacts': { body: { deleted: 1 } } });
    render(<ContactsPage />);
    const user = userEvent.setup();
    await screen.findByText('Erin');
    await user.click(screen.getAllByRole('checkbox').at(-1)!);
    await user.click(screen.getByTestId('contacts-delete'));
    expect(screen.getByTestId('contacts-delete-confirm')).toHaveTextContent('Delete 1 contact? This cannot be undone.');
    await user.click(screen.getByRole('button', { name: 'Keep them' }));
    expect(requestsOf(api).map((r) => r.key)).not.toContain('DELETE /api/contacts');
    await user.click(screen.getByTestId('contacts-delete'));
    await user.click(screen.getByTestId('contacts-delete-yes'));
    await waitFor(() => expect(requestsOf(api).filter((r) => r.key === 'DELETE /api/contacts')).toHaveLength(1));
  });

  it('names every control for a screen reader, and says which tag is pressed', async () => {
    const tags = ['Team'];
    mockApi({ 'GET /api/contacts': book([{ id: 'c1', displayName: 'Erin', email: 'erin@example.test', tags }]) });
    render(<ContactsPage />);
    const user = userEvent.setup();
    await screen.findByText('Erin');

    expect(screen.getByRole('textbox', { name: 'Search contacts' })).toHaveAttribute('placeholder', 'Search name, email, or wallet...');
    expect(screen.getByRole('textbox', { name: 'Contacts to import, as CSV', hidden: true })).toBeInTheDocument();
    const all = screen.getByRole('checkbox', { name: 'Select all shown' });
    const one = screen.getByRole('checkbox', { name: 'Select Erin' });
    await user.click(one);
    expect(one).toBeChecked();
    expect(all).toBeChecked();

    const team = screen.getByRole('button', { name: 'Team' });
    expect(team).toHaveAttribute('aria-pressed', 'false');
    await user.click(team);
    expect(team).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'VIP' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('the add and edit form is a dialog with a name, and each of its fields has one', async () => {
    mockApi({ 'GET /api/contacts': book([{ id: 'c1', displayName: 'Erin', email: 'erin@example.test', tags: ['Team'] }]) });
    render(<ContactsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const form = within(screen.getByRole('dialog', { name: 'Edit Contact' }));
    expect(form.getByRole('textbox', { name: 'Full Name *' })).toHaveValue('Erin');
    const email = form.getByRole('textbox', { name: 'Email Address' });
    expect(email).toHaveValue('erin@example.test');
    const wallet = form.getByRole('textbox', { name: 'Stellar Wallet Address' });
    expect(wallet).toHaveAccessibleDescription('Public key starting with G (optional)');

    const tags = within(form.getByRole('group', { name: 'Tags' }));
    const team = tags.getByRole('button', { name: 'Team' });
    expect(team).toHaveAttribute('aria-pressed', 'true');
    expect(team).toHaveTextContent('✓ Team'); // the mark is for the eye; the pressed state says the same
    await user.click(team);
    expect(team).toHaveAttribute('aria-pressed', 'false');

    // What is wrong with a field is read out with the field.
    await user.clear(email);
    await user.type(email, 'erin@');
    await user.type(wallet, 'GABC');
    await user.click(form.getByRole('button', { name: /Save Changes/ }));
    expect(email).toHaveAccessibleDescription('Email address: enter a valid address, such as name@example.com.');
    expect(wallet).toHaveAccessibleDescription('Stellar wallet address: enter a public key that starts with G and is 56 characters long.');
    expect(wallet).toBeInvalid();
    await user.click(form.getByRole('button', { name: 'Cancel' }));

    await user.click(screen.getByRole('button', { name: /Add Contact/ }));
    expect(screen.getByRole('dialog', { name: 'Add New Contact' })).toBeInTheDocument();
  });

  it('the form holds the keyboard while it is open, closes with Escape without saving, and gives the focus back', async () => {
    const api = mockApi({ 'GET /api/contacts': book() });
    render(<ContactsPage />);
    const user = userEvent.setup();
    for (const [opener, name] of [['Edit', 'Edit Contact'], [/Add Contact/, 'Add New Contact']] as const) {
      const button = await screen.findByRole('button', { name: opener });
      await user.click(button);
      const form = screen.getByRole('dialog', { name });
      expect(form).toHaveAttribute('aria-modal', 'true');
      expect(within(form).getByRole('textbox', { name: 'Full Name *' })).toHaveFocus();
      expect(screen.queryByRole('textbox', { name: 'Search contacts' })).toBeNull(); // the page behind is out of reach
      for (let i = 0; i < 16; i += 1) {
        await user.tab({ shift: i > 12 });
        expect(form).toContainElement(document.activeElement as HTMLElement);
      }
      await user.type(within(form).getByRole('textbox', { name: 'Full Name *' }), ' the second');
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(button).toHaveFocus();
    }
    expect(screen.getByText('Erin')).toBeInTheDocument();
    expect(requestsOf(api).map((r) => r.key)).not.toContain('POST /api/contacts');
  });

  it('reports every imported row: created, duplicates and the reason a row was refused', async () => {
    mockApi({
      'GET /api/contacts': book([]),
      'POST /api/contacts/import': {
        body: {
          created: 1, duplicates: 1, invalid: 1, total: 3,
          rows: [
            { row: 2, status: 'created', name: 'Ann' },
            { row: 3, status: 'duplicate', name: 'Bob' },
            { row: 4, status: 'invalid', name: 'Cy', reason: 'The wallet is not a valid Stellar address.' },
          ],
        },
      },
    });
    render(<ContactsPage />);
    const user = userEvent.setup();
    await user.click(await screen.findByText(/Import Contacts from CSV/));
    await user.type(screen.getByPlaceholderText(/name,email,wallet,tags/), 'name,email{enter}Ann,a@example.test');
    await user.click(screen.getByRole('button', { name: /Import Contacts/ }));
    expect(await screen.findByTestId('contacts-import-result')).toHaveTextContent(
      'Imported 1 of 3 rows, 1 already in your contacts, 1 not imported.',
    );
    expect(screen.getAllByTestId('contacts-import-row').map((r) => r.textContent)).toEqual([
      'Row 3 (Bob): already in your contacts',
      'Row 4 (Cy): The wallet is not a valid Stellar address.',
    ]);
  });
});
