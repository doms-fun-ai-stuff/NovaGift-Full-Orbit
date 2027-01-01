/**
 * "Send a gift" on a contact while usernames are on (3.14): the contact is read again at the press, because the username
 * it was saved with may belong to another wallet by now, and because the contact itself may have been changed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLocation } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { cleanup, render, screen } from '@/test-utils';
import { GUEST_A, HOST, SETTINGS_KEY, TEST_SETTINGS, requestsOf } from '@/test/apiMocks';
import { mockNamesApi, owner, signInIdentity } from '@/test/identityFixture';
import { clearSessionToken } from '@/lib/session';
import ContactsPage from './ContactsPage';

const maya = { id: 'c1', network: owner.network, displayName: 'Maya', wallet: GUEST_A, label: 'not checked' };
const book = (row: object) => ({ body: { items: [row], total: 1, page: 1, pageSize: 20 } });
const Arrived = () => {
  const { pathname, search, state } = useLocation();
  return <output data-testid="arrived">{JSON.stringify([pathname + search, state])}</output>;
};
const arrived = () => JSON.parse(screen.getByTestId('arrived').textContent!);
const open = (...answers: object[]) => {
  const api = mockNamesApi({
    [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true, verifiedNames: true } },
    'GET /api/names/me': { body: owner },
    'GET /api/contacts': answers,
  });
  render(<><ContactsPage /><Arrived /></>, { routerProps: { initialEntries: ['/contacts'] } });
  return api;
};
const press = async () => userEvent.setup().click(await screen.findByRole('button', { name: 'Send a gift to Maya' }));

beforeEach(() => signInIdentity());
afterEach(() => {
  cleanup();
  clearSessionToken();
  vi.unstubAllGlobals();
});

it('takes the address along when the username still belongs to it, or there was none', async () => {
  const api = open(book(maya));
  await press();
  await vi.waitFor(() => expect(arrived()).toEqual(['/create', { contact: { name: 'Maya', wallet: GUEST_A } }]));
  expect(requestsOf(api).filter((r) => r.key === 'GET /api/contacts')).toHaveLength(2);
  expect(requestsOf(api).some((r) => r.key.startsWith('POST'))).toBe(false); // it uses up none of the counted checks
});

it('takes neither address along when the username now belongs to another wallet', async () => {
  open(book(maya), book({ ...maya, nameMoved: true }));
  await press();
  await vi.waitFor(() => expect(arrived()).toEqual(['/create', { contact: { name: 'Maya', nameMoved: true } }]));
  expect(screen.getByTestId('arrived').textContent).not.toContain(GUEST_A);
});

it.each([
  ['cannot be read again', { status: 500, body: { error: 'internal_server_error' } }, /.+/],
  ['is gone', { body: { items: [], total: 0, page: 1, pageSize: 20 } }, 'This contact was removed or changed, so no gift was started. The list shows your contacts as they are now.'],
])('stays on the page and says so when the contact %s', async (_, answer, text) => {
  open(book(maya), answer);
  await press();
  expect(await screen.findByTestId('contacts-error')).toHaveTextContent(text);
  expect(arrived()[0]).toBe('/contacts');
  expect(screen.queryAllByRole('button', { name: 'Send a gift to Maya' })).toHaveLength(text instanceof RegExp ? 1 : 0);
});

// Review 6, S1: a row can be older than the contact (changed in another tab, or by hand here since). Whatever the row
// holds, a gift goes only where the contact says now, and never to a place the sender has not seen.
describe('the contact was changed after its row was drawn', () => {
  const NOTE = 'This contact has changed since the list was read. It is shown here as it is now: check it, then press Send a gift again.';
  const both = { ...maya, email: 'maya@example.test' };
  it.each([
    ['another email, no wallet and no username', { id: 'c1', displayName: 'Maya', email: 'maya@example.test' }, { email: 'new@example.test' }, 'new@example.test'],
    ['another email beside the same wallet', both, { email: 'new@example.test' }, 'new@example.test'],
    ['another wallet', both, { wallet: HOST }, HOST],
  ])('%s: the row shows it, the page says so, and the form opens only at the next press', async (_, before, change, shown) => {
    const after = { ...before, ...change };
    open(book(before), book(after));
    await press();
    expect(await screen.findByTestId('contacts-error')).toHaveTextContent(NOTE);
    expect(screen.getByRole('row', { name: /Maya/ })).toHaveTextContent(shown);
    expect(arrived()[0]).toBe('/contacts');
    await press();
    await vi.waitFor(() => expect(arrived()[0]).toBe('/create'));
    expect(arrived()[1].contact).toMatchObject(change);
  });

  it('not changed, only no longer on this page of the list: it is found by its name, and the form opens', async () => {
    const other = book({ ...maya, id: 'c2', displayName: 'Noah' });
    const api = open(book(maya), other, book(maya));
    await press();
    await vi.waitFor(() => expect(arrived()).toEqual(['/create', { contact: { name: 'Maya', wallet: GUEST_A } }]));
    expect(api.mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/api/contacts')).at(-1)).toContain('q=Maya&page=1');
  });
});
