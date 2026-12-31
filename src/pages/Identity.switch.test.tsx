import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@/test-utils';
import { clearSessionToken, getSessionToken, setSessionToken } from '@/lib/session';
import { watchWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { GUEST_A, GUEST_B, HOST, requestsOf } from '@/test/apiMocks';
import { holdNext, identitySession, mockNamesApi, owner, reserved, signInIdentity } from '@/test/identityFixture';
import ContactsPage from './ContactsPage';
import { Settings } from './Settings';

// Real store, session and storage listeners. Keep the pages mounted even when
// the app layout would have remounted them, including same-wallet changes.
beforeEach(() => {
  watchWalletScope();
  signInIdentity();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  clearSessionToken();
  useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
  vi.unstubAllGlobals();
});

const oldMatch = { name: 'Old_Lookup', network: owner.network, wallet: GUEST_B };
const oldBook = {
  items: [{ id: 'a', displayName: 'Old contact', ownerWallet: HOST, network: owner.network, label: 'active' }],
  total: 1,
};
const nextOwner = { ...owner, wallet: GUEST_A };
const json = (body: unknown) => new Response(JSON.stringify(body));

function fixture() {
  let hold = false;
  let next = false;
  const pending: Array<{ answer: () => void; signal?: AbortSignal | null }> = [];
  const requests: string[] = [];
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === '/api/qr/settings') return json({ verifiedNames: true });
    requests.push(path);
    const body = path === '/api/names/me' ? next ? nextOwner : reserved
      : path === '/api/contacts' ? next ? { items: [], total: 0 } : oldBook
      : path === '/api/names/lookup' ? oldMatch : {};
    if (hold) {
      // Deliberately answer even after the abort, as though the body was already buffered.
      return new Promise<Response>(resolve => pending.push({ answer: () => resolve(json(body)), signal: init?.signal }));
    }
    return json(body);
  });
  return {
    pending, requests,
    pause: () => { hold = true; },
    change: () => { hold = false; next = true; },
    release: () => act(async () => { pending.forEach(request => request.answer()); }),
  };
}

function fromAnotherTab(value: string | null) {
  if (value) localStorage.setItem('auth_token', value);
  else localStorage.removeItem('auth_token');
  window.dispatchEvent(new StorageEvent('storage', { key: 'auth_token' }));
}

const switches = [
  ['another wallet here', () => signInIdentity(GUEST_A)],
  ['another wallet in a second tab', () => fromAnotherTab(identitySession(GUEST_A))],
  ['another network here', () => setSessionToken(identitySession(HOST, 'other simulation'))],
  ['another network in a second tab', () => fromAnotherTab(identitySession(HOST, 'other simulation'))],
  ['sign-out here', () => clearSessionToken()],
  ['sign-out in another tab', () => fromAnotherTab(null)],
] as const;

function expectPrivateDataGone() {
  expect(screen.queryByText('Orbit_7')).toBeNull();
  expect(screen.queryByText('Old contact')).toBeNull();
  expect(screen.queryByText(GUEST_B)).toBeNull();
  expect(screen.queryByTestId('name-confirmation')).toBeNull();
  expect(screen.queryByDisplayValue('Draft contact')).toBeNull();
  expect(screen.queryByDisplayValue('Draft import')).toBeNull();
  expect(screen.queryByDisplayValue('Old_Lookup')).toBeNull();
}

function startLookup() {
  fireEvent.click(screen.getByTestId('contact-add-by-name'));
  fireEvent.change(screen.getByLabelText('Exact username'), { target: { value: oldMatch.name } });
  fireEvent.click(screen.getByTestId('contact-lookup'));
}

it.each(switches)('immediately hides the name, lookup, contacts and drafts on %s', async (_, change) => {
  const api = fixture();
  render(<><Settings /><ContactsPage /></>);
  await screen.findByText('Old contact');
  await screen.findByText('Orbit_7');
  fireEvent.change(screen.getByPlaceholderText(/name,email,wallet,tags/), { target: { value: 'Draft import' } });
  startLookup();
  await screen.findByText(GUEST_B);
  fireEvent.change(screen.getByLabelText('Display name'), { target: { value: 'Draft contact' } });
  const count = api.requests.length;
  api.change();
  act(() => { change(); });
  expectPrivateDataGone();
  if (_.includes('network')) expect(api.requests).toHaveLength(count);
  act(() => signInIdentity(GUEST_A));
  await screen.findByLabelText('Username');
  expectPrivateDataGone();
});

it.each(switches)('throws out an unfinished manual contact and search on %s', async (_, change) => {
  const api = fixture();
  render(<ContactsPage />);
  await screen.findByText('Old contact');
  fireEvent.change(screen.getByPlaceholderText(/Search name/), { target: { value: 'Private search' } });
  fireEvent.click(screen.getByRole('button', { name: /Add Contact/ }));
  fireEvent.change(screen.getByPlaceholderText('Enter full name'), { target: { value: 'Draft contact' } });
  expect(screen.getByDisplayValue('Draft contact')).toBeVisible();
  api.change();
  act(() => { change(); });
  expectPrivateDataGone();
  expect(screen.queryByDisplayValue('Private search')).toBeNull();
});

it.each(switches)('cancels and discards late owner, lookup and contact responses on %s', async (_, change) => {
  const api = fixture();
  render(<ContactsPage />);
  await screen.findByTestId('contact-add-by-name');
  api.pause();
  render(<Settings />);
  fireEvent.change(screen.getByPlaceholderText(/Search name/), { target: { value: 'Held search' } });
  startLookup();
  await waitFor(() => expect(api.pending).toHaveLength(3));
  api.change();
  act(() => { change(); });
  const aborted = api.pending.every(request => request.signal?.aborted);
  act(() => signInIdentity(GUEST_A));
  await screen.findByLabelText('Username');
  await api.release();
  expectPrivateDataGone();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(aborted).toBe(true);
});

it('clears an unfinished reservation even on a batched trip to another network and back', async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => json(String(input).endsWith('/api/qr/settings') ? { verifiedNames: true } : owner));
  render(<Settings />);
  fireEvent.change(await screen.findByLabelText('Username'), { target: { value: 'Unfinished' } });
  fireEvent.click(screen.getByTestId('name-confirm'));
  act(() => {
    fromAnotherTab(identitySession(HOST, 'other simulation'));
    fromAnotherTab(identitySession());
  });
  expect(screen.queryByDisplayValue('Unfinished')).toBeNull();
  expect(await screen.findByTestId('name-confirm')).not.toBeChecked();
});

it('discards a late delete without refreshing a different wallet using the old private filter', async () => {
  const api = fixture();
  render(<ContactsPage />);
  await screen.findByText('Old contact');
  fireEvent.change(screen.getByPlaceholderText(/Search name/), { target: { value: 'Private filter' } });
  fireEvent.click(screen.getAllByRole('checkbox').at(-1)!);
  fireEvent.click(screen.getByTestId('contacts-delete'));
  api.pause();
  fireEvent.click(screen.getByTestId('contacts-delete-yes'));
  await waitFor(() => expect(api.pending).toHaveLength(1));
  api.change();
  act(() => signInIdentity(GUEST_A));
  await screen.findByText('No contacts yet');
  const count = api.requests.length;
  await api.release();
  expect(api.requests).toHaveLength(count);
  expectPrivateDataGone();
});

it('refuses contact rows from a different wallet or network', async () => {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => String(input).includes('/api/names/')
    ? json(owner)
    : json({ items: [
      { ...oldBook.items[0], network: 'other simulation' },
      { ...oldBook.items[0], id: 'b', ownerWallet: GUEST_A },
    ], total: 2 }));
  render(<ContactsPage />);
  expect(await screen.findByRole('alert')).toHaveTextContent(/wallet or network/i);
  expectPrivateDataGone();
});

it.each([
  ['Settings', 'expiry'], ['Contacts', 'expiry'], ['Settings', 'sign-out'], ['Contacts', 'sign-out'],
])('explains an approval that came too late in %s after %s without reviving the session', async (page, reason) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  setSessionToken(identitySession(HOST, owner.network, 'not checked', Date.now() / 1000 + 90));
  let approve!: () => void;
  const sign = vi.fn(() => new Promise<string>(resolve => { approve = () => resolve(''); }));
  useWalletStore.setState({ signXdr: sign });
  mockNamesApi({
    'GET /api/names/me': { body: owner },
    'GET /api/contacts': { body: oldBook },
    'POST /auth/sep10/challenge': { body: { xdr: 'fixture', networkPassphrase: owner.network } },
    'POST /auth/sep10/verify': { body: { token: identitySession(), accountStatus: 'active', sub: HOST } },
  });
  render(page === 'Settings' ? <Settings /> : <ContactsPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'Check wallet again' }));
  await waitFor(() => expect(sign).toHaveBeenCalledOnce());
  if (reason === 'expiry') vi.setSystemTime(Date.now() + 91_000);
  else act(() => clearSessionToken());
  await act(async () => approve());
  expect(!!getSessionToken()).toBe(false);
  expectPrivateDataGone();
  expect(await screen.findByRole('alert')).toHaveTextContent(/session ended.*approval.*sign in again/i);
});

it.each([
  ['reserve', 'POST /api/names/me'],
  ['visibility', 'PUT /api/names/visibility'],
  ['by-name save', 'POST /api/contacts'],
  ['row check', 'POST /api/contacts/a/check'],
])('discards a held %s answer after switching wallets', async (operation, request) => {
  const settings = operation === 'reserve' || operation === 'visibility';
  const row = { ...oldBook.items[0], ...oldMatch, label: 'verified', ageSeconds: 0 };
  const api = mockNamesApi({
    'GET /api/names/me': [{ body: operation === 'visibility' ? reserved : owner }, { body: nextOwner }],
    'GET /api/contacts': [
      { body: { items: [{ ...row, name: undefined, label: 'not checked', ageSeconds: null }], total: 1 } },
      { body: { items: [], total: 0 } },
    ],
    'POST /api/names/lookup': { body: oldMatch },
    'POST /api/names/me': { body: reserved, status: 201 },
    'PUT /api/names/visibility': { body: { ...reserved, profile: { ...reserved.profile, discoverable: true } } },
    'POST /api/contacts': { body: row, status: 201 },
    'POST /api/contacts/a/check': { body: row },
  });
  render(settings ? <Settings /> : <ContactsPage />);
  if (operation === 'reserve') {
    fireEvent.change(await screen.findByLabelText('Username'), { target: { value: reserved.profile.name } });
    fireEvent.click(screen.getByTestId('name-confirm'));
  } else if (operation === 'by-name save') {
    await screen.findByTestId('contact-add-by-name');
    startLookup();
    await screen.findByText(GUEST_B);
  }
  const button = await screen.findByTestId(
    operation === 'reserve' ? 'name-reserve' : operation === 'visibility' ? 'name-lookup-switch'
      : operation === 'by-name save' ? 'contact-save-name' : 'contact-check-again',
  );
  const release = holdNext(api);
  fireEvent.click(button);
  await waitFor(() => expect(requestsOf(api).at(-1)?.key).toBe(request));
  const signal = api.mock.calls.at(-1)?.[1]?.signal;
  act(() => signInIdentity(GUEST_A));
  expectPrivateDataGone();
  if (settings) {
    await screen.findByLabelText('Username');
    expect(screen.getByTestId('name-panel')).toHaveTextContent(GUEST_A);
  } else {
    await screen.findByText('No contacts yet');
    await screen.findByTestId('contact-add-by-name');
  }
  const count = requestsOf(api).length;
  await act(async () => release());
  expectPrivateDataGone();
  expect(screen.queryByText(oldMatch.name)).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('switch')).toBeNull();
  expect(requestsOf(api)).toHaveLength(count);
  if (operation === 'row check') expect(signal?.aborted).toBe(true);
});
