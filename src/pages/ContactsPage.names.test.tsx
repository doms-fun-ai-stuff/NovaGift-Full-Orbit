import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@/test-utils';
import { useWalletStore } from '@/stores/useWalletStore';
import { clearSessionToken } from '@/lib/session';
import { GUEST_A, GUEST_B, HOST, SETTINGS_KEY, requestsOf } from '@/test/apiMocks';
import { holdNext, identitySession, mockNamesApi as mockApi, owner, signInIdentity } from '@/test/identityFixture';
import ContactsPage from './ContactsPage';

beforeEach(() => signInIdentity());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  clearSessionToken();
  vi.unstubAllGlobals();
});

const match = { name: 'Sky_01', network: owner.network, wallet: GUEST_A };
const verified = { ...match, id: 'c1', ownerWallet: HOST, displayName: 'Fixture', label: 'verified', ageSeconds: 125 };
const book = (...items: unknown[]) => ({ body: { items, total: items.length, page: 1, pageSize: 20 } });
const enabled = { 'GET /api/names/me': { body: owner }, 'GET /api/contacts': book() };
const open = async () => {
  render(<ContactsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Add by name' }));
};
const enter = (name: string) => fireEvent.change(screen.getByLabelText('Exact username'), { target: { value: name } });
const lookup = () => {
  enter(match.name);
  fireEvent.click(screen.getByRole('button', { name: 'Look up' }));
};

it('uses all five server labels and rechecks just the unchecked address by wallet and row ID', async () => {
  const unchecked = { id: 'c5', network: owner.network, displayName: 'Retry fixture', wallet: GUEST_B, label: 'not checked' };
  const api = mockApi({
    ...enabled,
    'GET /api/contacts': book(verified, unchecked, ...['pending activation', 'active', 'email only'].map((label, i) =>
      ({ id: 'test' + i, network: owner.network, displayName: 'Item ' + i, label,
        wallet: i === 2 ? null : HOST, ageSeconds: i === 2 ? null : 60 }))),
    'POST /api/contacts/c5/check': { body: { ...unchecked, label: 'active', ageSeconds: 0 } },
  });
  render(<ContactsPage />);
  expect(await screen.findAllByTestId('contact-label')).toHaveLength(5);
  for (const label of ['pending activation', 'active', 'verified', 'email only', 'not checked']) {
    expect(screen.getByText(label)).toBeVisible();
  }
  expect(screen.getAllByText('Checked 1 minute ago')).toHaveLength(2);
  expect(screen.getByText(match.name)).toBeVisible();
  expect(screen.getByText(/means only that the name was reserved by a signed-in session of that wallet/i)).toBeVisible();
  const row = within(screen.getByText('Retry fixture').closest('tr')!);
  fireEvent.click(row.getByRole('button', { name: 'Check again' }));
  expect(await row.findByText('active')).toBeVisible();
  expect(screen.queryByText('not checked')).toBeNull();
  expect(row.getByText('Checked just now')).toBeVisible();
  expect(screen.getByText('Checked 2 minutes ago')).toBeVisible();
  expect(requestsOf(api).at(-1)).toEqual({ key: 'POST /api/contacts/c5/check' });
  expect(requestsOf(api).filter(r => r.key === 'GET /api/contacts')).toHaveLength(1);
});

it('shows the exact name, network and full address before saving the confirmed pair without any payment call', async () => {
  const api = mockApi({
    ...enabled,
    'POST /api/names/lookup': { body: match },
    'POST /api/contacts': { status: 201, body: verified },
    'DELETE /api/contacts': { body: { deleted: 1 } },
  });
  await open();
  enter('x');
  expect(screen.getByRole('button', { name: 'Look up' })).toBeDisabled();
  lookup();
  const preview = await screen.findByTestId('name-confirmation');
  for (const field of [match.name, 'Stellar Testnet', match.wallet]) expect(within(preview).getByText(field)).toBeVisible();
  expect(preview).not.toHaveTextContent('Test SDF Network');
  expect(requestsOf(api).filter(r => r.key.startsWith('POST'))).toEqual([
    { key: 'POST /api/names/lookup', body: { name: 'Sky_01' } },
  ]);
  enter('Sky_02');
  expect(screen.queryByTestId('name-confirmation')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save contact' })).toBeNull();
  lookup();
  await screen.findByTestId('name-confirmation');
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Fixture' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save contact' }));
  expect(await screen.findByText('verified')).toBeVisible();
  expect(requestsOf(api).find(r => r.key === 'POST /api/contacts')?.body).toEqual({
    displayName: 'Fixture', name: 'Sky_01', wallet: GUEST_A,
  });
  fireEvent.click(screen.getAllByRole('checkbox').at(-1)!);
  fireEvent.click(screen.getByTestId('contacts-delete'));
  fireEvent.click(screen.getByTestId('contacts-delete-yes'));
  await waitFor(() => expect(screen.queryByText('verified')).toBeNull());
  expect(requestsOf(api).filter(r => !r.key.startsWith('GET')).map(r => r.key)).toEqual([
    'POST /api/names/lookup', 'POST /api/names/lookup', 'POST /api/contacts', 'DELETE /api/contacts',
  ]);
});

it.each([
  [404, 'no_match', /^No match\.$/],
  [403, 'forbidden', /lookup was refused/i],
  [429, 'lookup_limit', /too many.*try again/i],
  [503, 'not_checked', /couldn’t check.*try again/i],
] as const)('explains lookup %s %s without offering to save', async (status, error, message) => {
  mockApi({ ...enabled, 'POST /api/names/lookup': { status, body: { error } } });
  await open();
  lookup();
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
  expect(screen.queryByRole('button', { name: 'Save contact' })).toBeNull();
});

it('drops a stale preview on a refused save and requires another lookup', async () => {
  mockApi({
    ...enabled, 'POST /api/names/lookup': { body: match },
    'POST /api/contacts': { status: 409, body: { error: 'name_mismatch' } },
  });
  await open();
  lookup();
  fireEvent.click(await screen.findByRole('button', { name: 'Save contact' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/look up.*again/i);
  expect(screen.queryByTestId('name-confirmation')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save contact' })).toBeNull();
});

it.each([GUEST_B, ''])('warns before changing or clearing a verified wallet and removes the mark on save (%#)', async wallet => {
  const email = 'test@fixture.invalid';
  const changed = { id: 'c1', displayName: 'Fixture', wallet, email, network: owner.network, ageSeconds: wallet ? 0 : null, label: wallet ? 'active' : 'email only' };
  const api = mockApi({
    ...enabled,
    'GET /api/contacts': [book({ ...verified, email }), book(changed)],
    'PUT /api/contacts/c1': { body: changed },
  });
  render(<ContactsPage />);
  await screen.findByText('verified');
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  const input = screen.getByDisplayValue(GUEST_A);
  expect(screen.queryByText(/remove the verified mark/i)).toBeNull();
  fireEvent.change(input, { target: { value: wallet } });
  expect(screen.getByText(/remove the verified mark/i)).toBeVisible();
  fireEvent.change(input, { target: { value: GUEST_A } });
  expect(screen.queryByText(/remove the verified mark/i)).toBeNull();
  fireEvent.change(input, { target: { value: wallet } });
  fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
  expect(await screen.findByText(changed.label)).toBeVisible();
  expect(screen.queryByText('verified')).toBeNull();
  expect(screen.queryByText(match.name)).toBeNull();
  expect(requestsOf(api).filter(r => !r.key.startsWith('GET'))).toEqual([
    { key: 'PUT /api/contacts/c1', body: { email, wallet, displayName: 'Fixture', tags: [] } },
  ]);
});

it.each([false, undefined])('keeps contacts but hides name controls and labels when verifiedNames is %s', async verifiedNames => {
  const api = mockApi({ ...enabled, [SETTINGS_KEY]: { body: { verifiedNames } }, 'GET /api/contacts': book(verified) });
  render(<ContactsPage />);
  expect(await screen.findByText('Fixture')).toBeVisible();
  expect(screen.queryByTestId('contact-label')).toBeNull();
  expect(screen.queryByTestId('contact-add-by-name')).toBeNull();
  expect(screen.queryByText(match.name)).toBeNull();
  expect(requestsOf(api).map(r => r.key)).toEqual(['GET /api/contacts']);
});

it('keeps the old address book with no new controls or errors when names are off', async () => {
  const api = mockApi({
    'GET /api/names/me': { status: 404 },
    'GET /api/contacts': book({ id: 'c1', displayName: 'Legacy fixture', wallet: GUEST_A }),
  });
  render(<ContactsPage />);
  expect(await screen.findByText('Legacy fixture')).toBeVisible();
  await waitFor(() => expect(requestsOf(api).map(r => r.key)).toContain('GET /api/names/me'));
  expect(screen.queryByRole('button', { name: 'Add by name' })).toBeNull();
  expect(screen.queryByTestId('contact-label')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('can check again immediately after saving a name that the ledger could not check', async () => {
  const unchecked = { ...verified, name: undefined, label: 'not checked' };
  mockApi({
    ...enabled,
    'POST /api/contacts/c1/check': { body: verified },
    'POST /api/names/lookup': { body: match },
    'POST /api/contacts': { status: 201, body: unchecked },
  });
  await open();
  lookup();
  fireEvent.click(await screen.findByRole('button', { name: 'Save contact' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
  expect(await screen.findByText('verified')).toBeVisible();
});

it('keeps the server’s not checked label and retry when the owner service is unavailable', async () => {
  const unchecked = { ...verified, name: undefined, label: 'not checked' };
  mockApi({
    'GET /api/names/me': { status: 503, body: { error: 'not_checked' } },
    'GET /api/contacts': book(unchecked),
    'POST /api/contacts/c1/check': { body: verified },
  });
  render(<ContactsPage />);
  await screen.findByRole('alert');
  expect(await screen.findByText('not checked')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  expect(await screen.findByText('verified')).toBeVisible();
});

it('explains capitals and saves the displayed spelling when the search used lowercase', async () => {
  const api = mockApi({
    ...enabled, 'POST /api/names/lookup': { body: match },
    'POST /api/contacts': { status: 201, body: verified },
  });
  await open();
  expect(screen.getByText(/capitals don’t matter/i)).toBeVisible();
  enter(match.name.toLowerCase());
  fireEvent.click(screen.getByRole('button', { name: 'Look up' }));
  expect(await screen.findByTestId('name-confirmation')).toHaveTextContent(match.name);
  fireEvent.click(screen.getByRole('button', { name: 'Save contact' }));
  await screen.findByText('verified');
  expect(requestsOf(api).at(-1)?.body).toMatchObject({ name: match.name, wallet: match.wallet });
});

it('expires a verified row at 900 seconds without polling, then refreshes it individually', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  const api = mockApi({
    ...enabled, 'GET /api/contacts': book({ ...verified, ageSeconds: 899 }),
    'POST /api/contacts/c1/check': { body: { ...verified, ageSeconds: 0 } },
  });
  render(<ContactsPage />);
  expect(await screen.findByText('Checked 14 minutes ago')).toBeVisible();
  expect(screen.getByText(match.name)).toBeVisible();
  expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled();
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText('not checked')).toBeVisible();
  expect(screen.queryByText(match.name)).toBeNull();
  expect(requestsOf(api)).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  expect(await screen.findByText('Checked just now')).toBeVisible();
  expect(screen.getByText(match.name)).toBeVisible();
});

it.each([
  ['127', /try again in 3 minutes/i],
  ['60', /try again in 1 minute\./i],
  ['1', /try again in 1 second\./i],
  [undefined, /try again in an hour/i],
] as const)('explains the wallet’s hourly contact check limit and wait (%s) without retrying', async (retry, wait) => {
  const api = mockApi({
    ...enabled, 'GET /api/contacts': book(verified),
    'POST /api/contacts/c1/check': {
      status: 429, body: { error: 'contact_check_limit' }, headers: retry ? { 'Retry-After': retry } : undefined,
    },
  });
  render(<ContactsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
  const message = await screen.findByRole('alert');
  expect(message).toHaveTextContent(/wallet.*hourly.*contact checks/i);
  expect(message).toHaveTextContent(wait);
  expect(screen.getByText('Checked 2 minutes ago')).toBeVisible();
  expect(screen.queryByText('verified')).toBeNull();
  expect(screen.queryByText(match.name)).toBeNull();
  expect(requestsOf(api).filter(r => r.key.endsWith('/check'))).toHaveLength(1);
});

it.each([verified, { ...verified, name: undefined, label: 'not checked', ageSeconds: null }])(
  'keeps the row unchecked if refresh answers for another address (initially $label)', async initial => {
  mockApi({
    ...enabled, 'GET /api/contacts': book(initial),
    'POST /api/contacts/c1/check': { body: { ...verified, wallet: GUEST_B } },
  });
  render(<ContactsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/contact has changed/i);
  expect(screen.queryByText('verified')).toBeNull();
  expect(screen.getByText('not checked')).toBeVisible();
  expect(screen.queryByText(match.name)).toBeNull();
});

it('keeps an expired verified row unchecked across a held owner retry without a new list answer', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  const api = mockApi({
    'GET /api/names/me': [{ status: 503 }, { body: owner }],
    'GET /api/contacts': book(verified),
  });
  render(<ContactsPage />);
  await screen.findByText('verified');
  expect(screen.getByText('Checked 2 minutes ago')).toBeVisible();
  act(() => vi.advanceTimersByTime(800_000));
  expect(screen.getByText('not checked')).toBeVisible();
  const release = holdNext(api);
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(screen.queryByTestId('contact-label')).toBeNull();
  await act(async () => release());
  await screen.findByTestId('contact-add-by-name');
  expect(screen.getByTestId('contact-label')).toHaveTextContent('not checked');
  expect(screen.queryByText(match.name)).toBeNull();
  expect(requestsOf(api).filter(r => r.key === 'GET /api/contacts')).toHaveLength(1);
});

it.each(['active', 'pending activation', 'verified'])('retires %s on wake after a sleep without timer ticks', async label => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  const api = mockApi({ ...enabled, 'GET /api/contacts': book({
    ...verified, label, name: label === 'verified' ? match.name : undefined,
  }) });
  render(<ContactsPage />);
  await screen.findByText(label);
  vi.setSystemTime(Date.now() + 800_000);
  fireEvent(document, new Event('visibilitychange'));
  expect(screen.getByTestId('contact-label')).toHaveTextContent('not checked');
  expect(screen.queryByText(match.name)).toBeNull();
  expect(screen.queryByText(/Checked .* ago/)).toBeNull();
  expect(requestsOf(api)).toHaveLength(2);
});

it.each(['search', 'tag'])('drops verification after a wallet edit under a %s even if the next GET fails', async filter => {
  const changed = { ...verified, wallet: GUEST_B, label: 'not checked', name: undefined, ageSeconds: null };
  const api = mockApi({
    ...enabled,
    'GET /api/contacts': [book(verified), book({ ...verified, displayName: 'Filtered' }), { status: 500 }],
    'PUT /api/contacts/c1': { body: changed },
  });
  render(<ContactsPage />);
  await screen.findByText('verified');
  if (filter === 'search') fireEvent.change(screen.getByPlaceholderText(/Search name/), { target: { value: 'Filter' } });
  else fireEvent.click(screen.getByRole('button', { name: 'VIP' }));
  await screen.findByText('Filtered');
  expect(screen.getByText('verified')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByDisplayValue(GUEST_A), { target: { value: GUEST_B } });
  expect(screen.getByText(/remove the verified mark/i)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
  await screen.findByTestId('contacts-error');
  expect(requestsOf(api).at(-2)).toMatchObject({ key: 'PUT /api/contacts/c1', body: { wallet: GUEST_B } });
  expect(screen.queryByText('verified')).toBeNull();
  expect(screen.queryByText(match.name)).toBeNull();
  expect(screen.getByText('not checked')).toBeVisible();
});

it.each([
  [409, 'contact_changed'], [404, 'contact_not_found'], [503, 'not_checked'], [0, 'offline'],
] as const)('removes an existing verified label when a row check fails with %s %s', async (status, error) => {
  mockApi({
    ...enabled, 'GET /api/contacts': book(verified),
    'POST /api/contacts/c1/check': () => {
      if (!status) throw new TypeError('Failed to fetch');
      return { status, body: { error } };
    },
  });
  render(<ContactsPage />);
  await screen.findByText('verified');
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  await screen.findByRole('alert');
  expect(screen.getByTestId('contact-label')).toHaveTextContent('not checked');
  expect(screen.queryByText(match.name)).toBeNull();
  expect(screen.queryByText(/Checked .* ago/)).toBeNull();
});

it.each([429, 503])('waits for Retry-After on lookup %s across edits, form submits and reopening', async status => {
  const api = mockApi({
    ...enabled,
    'POST /api/names/lookup': [
      { status, body: { error: status === 503 ? 'not_checked' : 'lookup_limit' }, headers: { 'Retry-After': '7' } },
      { body: match },
    ],
  });
  await open();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  await act(async () => { lookup(); });
  const button = () => screen.getByTestId('contact-lookup');
  expect(button()).toBeDisabled();
  expect(button()).toHaveTextContent(/7s/);
  enter('Other_01');
  fireEvent.submit(button().closest('form')!);
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  fireEvent.click(screen.getByTestId('contact-add-by-name'));
  enter(match.name);
  act(() => vi.advanceTimersByTime(6999));
  expect(button()).toBeDisabled();
  expect(button()).toHaveTextContent(/1s/);
  act(() => vi.advanceTimersByTime(1));
  expect(button()).toBeEnabled();
  expect(requestsOf(api).filter(r => r.key.startsWith('POST'))).toHaveLength(1);
  await act(async () => { button().click(); });
  expect(screen.getByTestId('name-confirmation')).toHaveTextContent(match.name);
});

it.each(['not checked', 'active'])('preserves pasted CSV, search and selection when wallet recheck returns %s', async status => {
  signInIdentity(HOST, 'not checked');
  useWalletStore.setState({ signXdr: async () => '' });
  const api = mockApi({
    ...enabled,
    'GET /api/contacts': book(verified),
    'POST /auth/sep10/challenge': { body: { xdr: 'fixture', networkPassphrase: owner.network } },
    'POST /auth/sep10/verify': { body: { token: identitySession(HOST, owner.network, status), accountStatus: status, sub: HOST } },
  });
  render(<ContactsPage />);
  const button = await screen.findByRole('button', { name: 'Check wallet again' });
  fireEvent.click(screen.getByText(/Import Contacts from CSV/));
  fireEvent.change(screen.getByPlaceholderText(/name,email,wallet,tags/), { target: { value: 'Draft import' } });
  fireEvent.change(screen.getByPlaceholderText(/Search name/), { target: { value: 'Fixture' } });
  fireEvent.click(screen.getAllByRole('checkbox').at(-1)!);
  fireEvent.click(button);
  await waitFor(() => expect(requestsOf(api).filter(r => r.key === 'GET /api/names/me')).toHaveLength(2));
  await screen.findByText('verified');
  expect(screen.getByPlaceholderText(/Search name/)).toHaveValue('Fixture');
  expect(screen.getByPlaceholderText(/name,email,wallet,tags/)).toHaveValue('Draft import');
  expect(screen.getByPlaceholderText(/name,email,wallet,tags/)).toBeVisible();
  expect(screen.getAllByRole('checkbox').at(-1)).toBeChecked();
  if (status === 'not checked') expect(screen.getByRole('alert')).toHaveTextContent(/still.*ledger/i);
  else expect(screen.queryByRole('button', { name: 'Check wallet again' })).toBeNull();
});

it.each(['different row', 'same address', 'changed address'])('finishes the held search after Check again (%s)', async scenario => {
  const same = scenario === 'same address';
  const result = { ...verified, displayName: 'Search result', id: scenario === 'different row' ? 'c2' : 'c1',
    wallet: same ? GUEST_A : GUEST_B, label: same ? 'verified' : 'active', name: same ? match.name : undefined };
  const api = mockApi({
    ...enabled, 'GET /api/contacts': [book(verified), book(result)],
    'POST /api/contacts/c1/check': { status: 409, body: { error: 'contact_changed' } },
  });
  render(<ContactsPage />);
  await screen.findByText('verified');
  const release = holdNext(api);
  fireEvent.change(screen.getByPlaceholderText(/Search name/), { target: { value: 'Search' } });
  const search = api.mock.calls.at(-1)?.[1]?.signal;
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  await screen.findByTestId('contacts-error');
  await act(async () => release());
  expect(search?.aborted).toBe(false);
  expect(screen.getByText('Search result')).toBeVisible();
  expect(screen.queryByText('Fixture')).toBeNull();
  expect(screen.getByTestId('contact-label')).toHaveTextContent(same ? 'not checked' : 'active');
  expect(requestsOf(api).filter(r => r.key === 'GET /api/contacts')).toHaveLength(2);
});

it('keeps the new list when a row check finishes after a search changed the saved address', async () => {
  const api = mockApi({
    ...enabled,
    'GET /api/contacts': [book(verified), book({ ...verified, displayName: 'Changed', wallet: GUEST_B, label: 'active', name: undefined })],
    'POST /api/contacts/c1/check': { body: verified },
  });
  render(<ContactsPage />);
  await screen.findByText('verified');
  const release = holdNext(api);
  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  fireEvent.change(screen.getByPlaceholderText(/Search name/), { target: { value: 'Changed' } });
  await screen.findByText('Changed');
  await act(async () => release());
  expect(screen.getByText('active')).toBeVisible();
  expect(screen.queryByText(match.name)).toBeNull();
});

it.each(['lookup', 'by-name save'])('submits only one %s on a double press', async operation => {
  const api = mockApi({
    ...enabled, 'POST /api/names/lookup': { body: match }, 'POST /api/contacts': { body: verified, status: 201 },
  });
  await open();
  enter(match.name);
  const looking = operation === 'lookup';
  if (!looking) lookup();
  const button = await screen.findByTestId(looking ? 'contact-lookup' : 'contact-save-name');
  const release = holdNext(api);
  act(() => { button.click(); button.click(); });
  const key = looking ? 'POST /api/names/lookup' : 'POST /api/contacts';
  expect(requestsOf(api).filter(r => r.key === key)).toHaveLength(1);
  expect(button).toBeDisabled();
  await act(async () => release());
  if (looking) expect(await screen.findByTestId('name-confirmation')).toHaveTextContent(match.name);
  else expect(await screen.findByText('verified')).toBeVisible();
});

it.each(['manual', 'by name'])('never asks the wallet to sign during save (%s), edit or delete', async method => {
  const signXdr = vi.fn(async () => '');
  useWalletStore.setState({ signXdr });
  const saved = method === 'by name' ? verified : { ...verified, label: 'active', name: undefined };
  const api = mockApi({
    ...enabled,
    'POST /api/names/lookup': { body: match },
    'POST /api/contacts': { body: saved, status: 201 },
    'PUT /api/contacts/c1': { body: { ...saved, displayName: 'Edited' } },
    'DELETE /api/contacts': { body: { deleted: 1 } },
  });
  if (method === 'by name') {
    await open();
    lookup();
    fireEvent.change(await screen.findByLabelText('Display name'), { target: { value: saved.displayName } });
    fireEvent.click(screen.getByTestId('contact-save-name'));
  } else {
    render(<ContactsPage />);
    await screen.findByTestId('contact-add-by-name');
    fireEvent.click(screen.getByRole('button', { name: /Add Contact/ }));
    fireEvent.change(screen.getByPlaceholderText('Enter full name'), { target: { value: saved.displayName } });
    fireEvent.change(screen.getByPlaceholderText(/^GXXX/), { target: { value: GUEST_A } });
    fireEvent.click(screen.getAllByRole('button', { name: /Add Contact/ }).at(-1)!);
  }
  await screen.findByText(saved.displayName);
  expect(signXdr.mock.calls.length).toBe(0);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByPlaceholderText('Enter full name'), { target: { value: 'Edited' } });
  fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
  await screen.findByText('Edited');
  expect(signXdr.mock.calls.length).toBe(0);
  fireEvent.click(screen.getAllByRole('checkbox').at(-1)!);
  fireEvent.click(screen.getByTestId('contacts-delete'));
  fireEvent.click(screen.getByTestId('contacts-delete-yes'));
  await screen.findByText('No contacts yet');
  expect(signXdr.mock.calls.length).toBe(0);
  expect(requestsOf(api).filter(r => r.key.includes('/contacts') && !r.key.startsWith('GET')).map(r => r.key))
    .toEqual(['POST /api/contacts', 'PUT /api/contacts/c1', 'DELETE /api/contacts']);
});

it('retires the expired reading on the row even after a clock correction and edit redraw', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  const api = mockApi({ ...enabled, 'GET /api/contacts': book({ ...verified, ageSeconds: 899 }) });
  render(<ContactsPage />);
  await screen.findByText('verified');
  act(() => vi.advanceTimersByTime(1000));
  expect(screen.getByText('not checked')).toBeVisible();
  vi.setSystemTime(Date.now() - 60_000);
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByTestId('contact-label')).toHaveTextContent('not checked');
  expect(screen.queryByText(match.name)).toBeNull();
  expect(requestsOf(api)).toHaveLength(2);
});

it('uses the body wait instead of an hour when the check header is hidden', async () => {
  mockApi({
    ...enabled, 'GET /api/contacts': book(verified),
    'POST /api/contacts/c1/check': { status: 429, body: { error: 'contact_check_limit', retryAfterSeconds: 17 } },
  });
  render(<ContactsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Check again' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/17 seconds/i);
});
