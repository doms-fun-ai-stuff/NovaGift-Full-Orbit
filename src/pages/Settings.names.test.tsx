import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, makeQueryClient, render, screen, waitFor } from '@/test-utils';
import { clearSessionToken, getSessionToken } from '@/lib/session';
import { GUEST_A, HOST, SETTINGS_KEY, TEST_SETTINGS, requestsOf } from '@/test/apiMocks';
import { holdNext, identitySession, mockNamesApi as mockApi, owner, reserved, signInIdentity } from '@/test/identityFixture';
import { useWalletStore } from '@/stores/useWalletStore';
import { Settings } from './Settings';

beforeEach(() => signInIdentity());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  clearSessionToken();
  vi.unstubAllGlobals();
});

const enter = (name: string) => fireEvent.change(screen.getByLabelText('Username'), { target: { value: name } });
const confirm = () => fireEvent.click(screen.getByRole('checkbox', { name: /cannot change/i }));
const reserve = () => screen.getByRole('button', { name: 'Reserve name' });

it('states the rules up front and requires confirmation for the exact spelling before a permanent reservation', async () => {
  const api = mockApi({
    'GET /api/names/me': { body: owner },
    'POST /api/names/me': { status: 201, body: reserved },
  });
  render(<Settings />);
  const panel = await screen.findByTestId('name-panel');
  expect(panel).toHaveTextContent(/2 to 24 ASCII letters, digits or underscores/i);
  expect(panel).toHaveTextContent(/0.*o.*1.*i.*l/);
  expect(panel).toHaveTextContent(/NovaGiftStudio.*admin.*support.*official.*help.*security.*team/);
  expect(panel).toHaveTextContent(/ignore underscores.*contain NovaGift/i);
  expect(panel).toHaveTextContent(/capitals don’t matter/i);
  expect(panel).toHaveTextContent(/one name per wallet per network/i);
  expect(panel).toHaveTextContent(/cannot change.*give up/i);
  expect(panel).toHaveTextContent(owner.network);
  expect(panel).toHaveTextContent(HOST);
  for (const invalid of ['x', 'x'.repeat(25), 'ø_7', 'a.b', 'a b']) {
    enter(invalid);
    expect(reserve()).toBeDisabled();
  }
  enter('xx');
  confirm();
  expect(reserve()).toBeEnabled();
  enter('X'.repeat(24));
  expect(reserve()).toBeDisabled();
  confirm();
  expect(reserve()).toBeEnabled();
  enter('Orbit_7');
  expect(reserve()).toBeDisabled();
  expect(requestsOf(api)).toHaveLength(1);
  confirm();
  fireEvent.click(reserve());
  expect(await screen.findByRole('switch', { name: /lookup/i })).not.toBeChecked();
  expect(panel).toHaveTextContent('Orbit_7');
  expect(panel).toHaveTextContent(/verified.*means only that the name was reserved by a signed-in session of that wallet/i);
  expect(screen.queryByLabelText('Username')).toBeNull();
  expect(requestsOf(api).at(-1)).toEqual({ key: 'POST /api/names/me', body: { name: 'Orbit_7' } });
});

it.each([
  [true, 'So people can send you gifts by name, without asking for your wallet address.'],
  [false, 'So people can find you by name and keep you in their contacts.'],
])('says what a username is for before any rule (3.13; gifts to a wallet: %s)', async (boundGifts, purpose) => {
  mockApi({ [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, verifiedNames: true, boundGifts } }, 'GET /api/names/me': { body: owner } });
  render(<Settings />);
  const panel = await screen.findByTestId('name-panel');
  const text = panel.textContent!;
  expect(text.indexOf(purpose)).toBeGreaterThan(-1);
  for (const later of ['One name per wallet', '0 counts as o', 'Lookup starts off']) expect(text.indexOf(later)).toBeGreaterThan(text.indexOf(purpose));
  // The field comes before the rules for it, and the rules describe it.
  const field = screen.getByLabelText('Username');
  expect(field).toHaveAccessibleDescription(/2 to 24 ASCII letters.*0 counts as o/);
  expect(field.compareDocumentPosition(screen.getByText(/One name per wallet/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('names the network on the card as the header does, and gives what the wallet shows for it second', async () => {
  mockApi({
    'GET /api/names/me': { body: owner },
    [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, network: 'simulated', verifiedNames: true } },
  });
  render(<Settings />);
  await screen.findByTestId('name-panel');
  const network = await screen.findByTestId('name-network');
  expect(network).toHaveTextContent(/^Local simulation$/);
  expect(network.nextElementSibling).toHaveTextContent('Your wallet shows this network as: ' + owner.network);
});

it('shows only the existing name and changes lookup solely on explicit consent', async () => {
  const api = mockApi({
    'GET /api/names/me': { body: reserved },
    'PUT /api/names/visibility': [
      { body: { ...reserved, profile: { ...reserved.profile, discoverable: true } } },
      { body: reserved },
    ],
  });
  render(<Settings />);
  const panel = await screen.findByTestId('name-panel');
  expect(panel).toHaveTextContent(/Orbit_7/);
  expect(panel).toHaveTextContent(/signed-in users who type the exact name.*name.*address.*network/i);
  expect(screen.queryByRole('button', { name: 'Reserve name' })).toBeNull();
  const toggle = screen.getByRole('switch', { name: /lookup/i });
  expect(toggle).not.toBeChecked();
  expect(requestsOf(api)).toHaveLength(1);
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toBeChecked());
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(requestsOf(api).slice(1).map(r => r.body)).toEqual([{ discoverable: true }, { discoverable: false }]);
});

it.each([
  [429, 'reservation_limit', /too many.*hour/i],
  [409, 'name_unavailable', /taken.*already has a name/i],
  [400, 'reserved_name', /reserved word/i],
  [403, 'active_session_required', /active wallet.*sign in again/i],
  [503, 'not_checked', /couldn’t check.*try again/i],
] as const)('explains %s %s at reservation', async (status, error, wording) => {
  mockApi({ 'GET /api/names/me': { body: owner }, 'POST /api/names/me': { status, body: { error } } });
  render(<Settings />);
  await screen.findByTestId('name-panel');
  enter('ORBIT_7');
  confirm();
  fireEvent.click(reserve());
  expect(await screen.findByRole('alert')).toHaveTextContent(wording);
  expect(screen.queryByRole('switch')).toBeNull();
});

it('shows pending activation instead of reservation until a fresh active sign-in', async () => {
  signInIdentity(HOST, 'pending activation');
  useWalletStore.setState({ signXdr: async () => '' });
  const api = mockApi({
    'GET /api/names/me': { body: owner },
    'POST /auth/sep10/challenge': { body: { xdr: 'fixture', networkPassphrase: owner.network } },
    'POST /auth/sep10/verify': { body: { token: identitySession(), accountStatus: 'active', sub: HOST } },
  });
  render(<Settings />);
  expect(await screen.findByTestId('name-panel')).toHaveTextContent(/pending activation/i);
  expect(screen.queryByLabelText('Username')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }));
  expect(await screen.findByLabelText('Username')).toBeVisible();
  expect(requestsOf(api).some(r => r.key === 'POST /api/names/me')).toBe(false);
});

it('shows lookup off after a failed change only when the fresh owner read confirms it', async () => {
  mockApi({ 'GET /api/names/me': { body: reserved }, 'PUT /api/names/visibility': { status: 503, body: { error: 'not_checked' } } });
  render(<Settings />);
  const toggle = await screen.findByRole('switch', { name: /lookup/i });
  fireEvent.click(toggle);
  expect(await screen.findByRole('alert')).toHaveTextContent(/try again/i);
  const refreshed = screen.getByRole('switch', { name: /lookup off/i });
  expect(refreshed).toBeEnabled();
  expect(refreshed).not.toBeChecked();
});

it.each([false, undefined, 'true'])('hides names from a connected wallet without a session when verifiedNames is %s', async verifiedNames => {
  clearSessionToken();
  const api = mockApi({ [SETTINGS_KEY]: { body: { verifiedNames } } });
  const queryClient = makeQueryClient();
  render(<Settings />, { queryClient });
  expect(screen.queryByTestId('name-panel')).toBeNull();
  await waitFor(() => expect(queryClient.getQueryData(['app-settings'])).toMatchObject({ verifiedNames: false }));
  expect(screen.queryByTestId('name-panel')).toBeNull();
  expect(requestsOf(api)).toHaveLength(0);
});

it('offers sign-in before a session only once the public setting is true', async () => {
  clearSessionToken();
  const api = mockApi({});
  render(<Settings />);
  expect(screen.queryByTestId('name-panel')).toBeNull();
  expect(await screen.findByTestId('name-panel')).toHaveTextContent(/Sign in with your wallet/);
  expect(requestsOf(api)).toHaveLength(0);
});

it('hides names without an error for a signed-in owner 404 even when public settings say on', async () => {
  const api = mockApi({ 'GET /api/names/me': { status: 404 } });
  render(<Settings />);
  await waitFor(() => expect(requestsOf(api)).toHaveLength(1));
  expect(screen.queryByTestId('name-panel')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByLabelText('Username')).toBeNull();
});

it('keeps the first wallet’s spelling and explains the second wallet’s case collision', async () => {
  const api = mockApi({
    'GET /api/names/me': [{ body: owner }, { body: { ...owner, wallet: GUEST_A } }, { body: reserved }],
    'POST /api/names/me': [{ status: 201, body: reserved }, { status: 409, body: { error: 'name_unavailable' } }],
  });
  render(<Settings />);
  await screen.findByLabelText('Username');
  enter('Orbit_7');
  confirm();
  fireEvent.click(reserve());
  expect(await screen.findByTestId('your-name')).toHaveTextContent('Orbit_7');
  act(() => signInIdentity(GUEST_A));
  await screen.findByLabelText('Username');
  expect(screen.getByTestId('name-panel')).toHaveTextContent(GUEST_A);
  enter('ORBIT_7');
  confirm();
  fireEvent.click(reserve());
  expect(await screen.findByRole('alert')).toHaveTextContent(/taken/i);
  expect(screen.queryByTestId('your-name')).toBeNull();
  act(() => signInIdentity());
  expect(await screen.findByTestId('your-name')).toHaveTextContent('Orbit_7');
  expect(screen.queryByLabelText('Username')).toBeNull();
  expect(requestsOf(api).filter(r => r.key.startsWith('POST')).map(r => r.body)).toEqual([
    { name: 'Orbit_7' }, { name: 'ORBIT_7' },
  ]);
});

it('keeps the unchecked session through a 429 and enables reservation after a passing wallet check', async () => {
  signInIdentity(HOST, 'not checked');
  const original = getSessionToken();
  useWalletStore.setState({ signXdr: async () => '' });
  const api = mockApi({
    'GET /api/names/me': { body: owner },
    'POST /auth/sep10/challenge': { body: { xdr: 'fixture', networkPassphrase: owner.network } },
    'POST /auth/sep10/verify': [
      { status: 429, body: { error: 'verify_limit' } },
      { body: { token: identitySession(), accountStatus: 'active', sub: HOST } },
    ],
  });
  render(<Settings />);
  const panel = await screen.findByTestId('name-panel');
  expect(panel).toHaveTextContent(/signed in.*not checked.*reserve.*gift/i);
  expect(screen.queryByLabelText('Username')).toBeNull();
  const retry = screen.getByRole('button', { name: 'Check wallet again' });
  fireEvent.click(retry);
  expect(await screen.findByRole('alert')).toHaveTextContent(/too many.*minute/i);
  expect(getSessionToken() === original).toBe(true);
  fireEvent.click(retry);
  expect(await screen.findByLabelText('Username')).toBeVisible();
  expect(screen.queryByText(/not checked/i)).toBeNull();
  expect(requestsOf(api).some(r => r.key === 'POST /api/names/me')).toBe(false);
});

it('offers an unchecked owner a new check even with a permanent name', async () => {
  signInIdentity(HOST, 'not checked');
  mockApi({ 'GET /api/names/me': { body: reserved } });
  render(<Settings />);
  expect(await screen.findByTestId('your-name')).toHaveTextContent('Orbit_7');
  expect(screen.getByRole('button', { name: 'Check wallet again' })).toBeEnabled();
  expect(screen.queryByLabelText('Username')).toBeNull();
});

const publicOwner = { ...reserved, profile: { ...reserved.profile, discoverable: true } };

it.each(['lost answer', '503 after update'])('re-reads visibility after a %s instead of asserting lookup is off', async failure => {
  const api = mockApi({
    'GET /api/names/me': [{ body: reserved }, { body: publicOwner }],
    'PUT /api/names/visibility': () => {
      if (failure === 'lost answer') throw new TypeError('Failed to fetch');
      return { status: 503, body: { error: 'not_checked' } };
    },
  });
  render(<Settings />);
  fireEvent.click(await screen.findByRole('switch'));
  await screen.findByRole('alert');
  expect(screen.queryByText(/Full name lookup off/)).toBeNull();
  expect(await screen.findByRole('switch', { name: /lookup on/i })).toBeChecked();
  expect(requestsOf(api).map(r => r.key)).toEqual(['GET /api/names/me', 'PUT /api/names/visibility', 'GET /api/names/me']);
});

it('says lookup is unknown when the visibility change and the owner re-read both fail', async () => {
  mockApi({
    'GET /api/names/me': [{ body: reserved }, { status: 503 }, { body: publicOwner }],
    'PUT /api/names/visibility': { status: 503, body: { error: 'not_checked' } },
  });
  render(<Settings />);
  fireEvent.click(await screen.findByRole('switch'));
  expect(await screen.findByRole('alert')).toHaveTextContent(/don’t know whether.*lookup/i);
  expect(screen.queryByText(/Full name lookup off/)).toBeNull();
  expect(screen.queryByRole('switch')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('switch')).toBeChecked();
});

it.each([503, 429])('waits for Retry-After on reservation %s even after editing and submitting with Enter', async status => {
  const api = mockApi({
    'GET /api/names/me': { body: owner },
    'POST /api/names/me': [
      { status, body: { error: status === 503 ? 'not_checked' : 'reservation_limit' }, headers: { 'Retry-After': '5' } },
      { body: reserved },
    ],
  });
  render(<Settings />);
  await screen.findByLabelText('Username');
  enter('Orbit_6');
  confirm();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  const button = screen.getByTestId('name-reserve');
  await act(async () => { button.click(); });
  expect(button).toBeDisabled();
  expect(button).toHaveTextContent(/5s/);
  enter('Orbit_7');
  confirm();
  fireEvent.submit(button.closest('form')!);
  act(() => vi.advanceTimersByTime(4999));
  expect(button).toBeDisabled();
  expect(button).toHaveTextContent(/1s/);
  act(() => vi.advanceTimersByTime(1));
  expect(button).toBeEnabled();
  expect(requestsOf(api).filter(r => r.key.startsWith('POST'))).toHaveLength(1);
  await act(async () => { button.click(); });
  expect(screen.getByTestId('your-name')).toHaveTextContent('Orbit_7');
});

it('explains a second unchecked sign-in and still allows a later successful check', async () => {
  signInIdentity(HOST, 'not checked');
  useWalletStore.setState({ signXdr: async () => '' });
  mockApi({
    'GET /api/names/me': { body: owner },
    'POST /auth/sep10/challenge': { body: { xdr: 'fixture', networkPassphrase: owner.network } },
    'POST /auth/sep10/verify': ['not checked', 'active'].map(status => ({
      body: { token: identitySession(HOST, owner.network, status), accountStatus: status, sub: HOST },
    })),
  });
  render(<Settings />);
  fireEvent.click(await screen.findByRole('button', { name: 'Check wallet again' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(/still.*ledger/i);
  expect(!!getSessionToken()).toBe(true);
  expect(screen.queryByLabelText('Username')).toBeNull();
  fireEvent.click(await screen.findByRole('button', { name: 'Check wallet again' }));
  expect(await screen.findByLabelText('Username')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each(['lost', 'unreadable'])('offers to check the permanent name after a %s reservation answer', async failure => {
  const api = mockApi({
    'GET /api/names/me': [{ body: owner }, { body: reserved }],
    'POST /api/names/me': () => { throw new TypeError('Failed to fetch'); },
  });
  render(<Settings />);
  await screen.findByLabelText('Username');
  enter('Orbit_7');
  confirm();
  if (failure === 'unreadable') api.mockResolvedValueOnce(new Response('{', { status: 201 }));
  fireEvent.click(reserve());
  expect(await screen.findByRole('alert')).toHaveTextContent(/may already be reserved.*permanent/i);
  fireEvent.click(screen.getByRole('button', { name: 'Check your name' }));
  expect(await screen.findByTestId('your-name')).toHaveTextContent('Orbit_7');
  expect(screen.queryByTestId('name-reserve')).toBeNull();
  expect(requestsOf(api).filter(r => r.key.startsWith('POST'))).toHaveLength(1);
});

it('shows a pending owner the existing name without suggesting another reservation or sign-in', async () => {
  signInIdentity(HOST, 'pending activation');
  mockApi({ 'GET /api/names/me': { body: reserved } });
  render(<Settings />);
  expect(await screen.findByTestId('your-name')).toHaveTextContent(reserved.profile.name);
  const panel = screen.getByTestId('name-panel');
  expect(panel).toHaveTextContent(/pending activation/i);
  expect(panel).not.toHaveTextContent(/sign in again|before reserving/i);
  expect(screen.queryByTestId('name-reserve')).toBeNull();
  expect(screen.getByRole('switch')).toBeEnabled();
});

it('only describes available actions for an unchecked wallet', async () => {
  signInIdentity(HOST, 'not checked');
  mockApi({ 'GET /api/names/me': { body: owner } });
  render(<Settings />);
  const panel = await screen.findByTestId('name-panel');
  expect(panel).toHaveTextContent(/can’t reserve a name/i);
  expect(panel).not.toHaveTextContent(/bind a gift|gift by name/i);
});

it('submits only one reservation on a double press', async () => {
  const api = mockApi({ 'GET /api/names/me': { body: owner }, 'POST /api/names/me': { body: reserved, status: 201 } });
  render(<Settings />);
  await screen.findByLabelText('Username');
  enter('Orbit_7');
  confirm();
  const button = reserve();
  const release = holdNext(api);
  act(() => { button.click(); button.click(); });
  expect(requestsOf(api).filter(r => r.key === 'POST /api/names/me')).toHaveLength(1);
  expect(button).toBeDisabled();
  await act(async () => release());
  expect(await screen.findByTestId('your-name')).toHaveTextContent('Orbit_7');
});

it('does not advertise lookup as off while the visibility reply is still outstanding', async () => {
  const api = mockApi({
    'GET /api/names/me': { body: reserved },
    'PUT /api/names/visibility': { body: publicOwner },
  });
  render(<Settings />);
  const toggle = await screen.findByRole('switch');
  const release = holdNext(api);
  fireEvent.click(toggle);
  expect(screen.queryByText(/Full name lookup off/)).toBeNull();
  expect(screen.queryByRole('switch')).toBeNull();
  expect(screen.getByText(/updating.*lookup/i)).toBeVisible();
  await act(async () => release());
  expect(await screen.findByRole('switch', { name: /lookup on/i })).toBeChecked();
});

const reason = /own key is not its only signer, or cannot authorize every operation alone/i;
it('A-4 says in one sentence why a wallet with other signers has no username, and calls no sign-in failed', async () => {
  signInIdentity(HOST, 'unsupported signers');
  const api = mockApi({ 'GET /api/names/me': { body: owner } });
  render(<Settings />);
  const panel = await screen.findByTestId('name-panel');
  const said = await screen.findByTestId('name-none');
  expect(said).toBeVisible();
  expect(said).toHaveTextContent(reason);
  expect(said.textContent!.match(/[.!?](\s|$)/g)).toHaveLength(1);
  expect(panel).toHaveTextContent(HOST);
  expect(panel).not.toHaveTextContent(/sign in|sign-in|not checked|failed|pending/i);
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByLabelText('Username')).toBeNull();
  expect(panel.querySelector('button')).toBeNull();
  expect(requestsOf(api).filter(r => !r.key.startsWith('GET'))).toEqual([]);
});

it.each(['unsupported signers', 'not checked', 'something new'])(
  'A-4 a holder whose session says "%s" keeps the name, can hide it and cannot show it', async status => {
    signInIdentity(HOST, status);
    mockApi({
      'GET /api/names/me': { body: publicOwner },
      'PUT /api/names/visibility': { body: reserved },
    });
    render(<Settings />);
    expect(await screen.findByTestId('your-name')).toHaveTextContent('Orbit_7');
    if (status === 'unsupported signers') {
      expect(screen.getByTestId('name-none')).toHaveTextContent(reason);
      expect(screen.getByTestId('name-none')).toHaveTextContent(/stays reserved.*no longer counts as verified/i);
    } else expect(screen.queryByTestId('name-none')).toBeNull();
    const lookup = screen.getByRole('switch', { name: /lookup on/i });
    expect(lookup).toBeEnabled();
    fireEvent.click(lookup);
    await waitFor(() => expect(screen.getByRole('switch', { name: /lookup off/i })).toBeDisabled());
    expect(screen.getByRole('switch', { name: /lookup off/i })).toHaveAccessibleDescription(
      status === 'unsupported signers' ? 'This wallet cannot turn lookup on.' : 'You can turn lookup on once your wallet has been checked.');
  });

it('A-4 a signer added while the page was open: the refused reservation gives the reason', async () => {
  mockApi({
    'GET /api/names/me': { body: owner },
    'POST /api/names/me': { status: 403, body: { error: 'sole_signer_required', message: 'Server words.' } },
  });
  render(<Settings />);
  await screen.findByLabelText('Username');
  enter('Orbit_7');
  confirm();
  fireEvent.click(reserve());
  expect(await screen.findByRole('alert')).toHaveTextContent(reason);
});
