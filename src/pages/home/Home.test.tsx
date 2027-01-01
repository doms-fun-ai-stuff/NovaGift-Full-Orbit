import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useLocation } from 'react-router-dom';
import { render } from '@/test-utils';
import { clearSessionToken } from '@/lib/session';
import { useWalletStore } from '@/stores/useWalletStore';
import { signInHost } from '@/test/auraFixture';
import { GUEST_A, HOST } from '@/test/apiMocks';
import Home from './Home';

const person = { id: 'one', displayName: 'Noor Haddad', email: 'noor@example.test', wallet: null, tags: [] };
const asked: string[] = [];
let book: unknown[] = [];

beforeEach(() => {
  localStorage.clear();
  asked.length = 0;
  book = [person];
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.includes('/api/contacts')) return Promise.resolve(new Response('{}'));
    asked.push(url);
    return Promise.resolve(new Response(JSON.stringify({ items: book, total: book.length })));
  }));
});
afterEach(() => {
  act(() => {
    clearSessionToken();
    useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined });
  });
  vi.unstubAllGlobals();
});

const Where = () => <output data-testid="where">{JSON.stringify(useLocation())}</output>;
const open = () => render(<><Home /><Where /></>, { routerProps: { initialEntries: ['/home'] } });

it('signed out, asks for no contacts and shows nobody', async () => {
  open();
  expect(screen.getByRole('link', { name: 'someone you know' })).toHaveAttribute('href', '/contacts');
  expect(screen.getByRole('link', { name: 'Create a gift' })).toHaveAttribute('href', '/create');
  expect(screen.getByRole('link', { name: 'Open a gift' })).toHaveAttribute('href', '/open');
  expect(screen.queryByRole('button')).toBeNull();
  await act(async () => {});
  expect(asked).toEqual([]);
});

it('says that an empty book is empty', async () => {
  book = [];
  signInHost();
  open();
  expect(await screen.findByText(/^No contacts yet/)).toBeVisible();
  expect(screen.queryByRole('button')).toBeNull();
});

it('says of the latest contacts only that none of them has an email address', async () => {
  book = [{ ...person, email: null, wallet: GUEST_A }];
  signInHost();
  open();
  // Whoever has one may be among the older contacts, which this page does not read.
  const link = await screen.findByRole('link', { name: 'Contacts' });
  expect(link).toHaveAttribute('href', '/contacts');
  expect(link.parentElement).toHaveTextContent(
    'None of your latest contacts has an email address. Open Contacts to choose someone else or add one.');
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByText(/^No contacts yet/)).toBeNull();
});

it('reads a chosen contact again and hands it to the gift form, not to the address', async () => {
  signInHost();
  open();
  fireEvent.click(await screen.findByRole('button', { name: 'Send a gift to Noor Haddad' }));
  await waitFor(() => expect(JSON.parse(screen.getByTestId('where').textContent!).pathname).toBe('/create'));
  const { state, search } = JSON.parse(screen.getByTestId('where').textContent!);
  expect(state.contact).toEqual({ name: 'Noor Haddad', email: 'noor@example.test' });
  expect(search).toBe('');
  expect(asked).toHaveLength(2);
});

it.each(['Ann\\Lee', '100% Ann', 'Ann_Lee', `Ann "Lee" O'Neil`])('hands on a contact named %s', async (displayName) => {
  book = [{ ...person, displayName }];
  // As the server's search does: a backslash is no character to look for there.
  const answered = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation((input, init) => {
    const q = new URL(String(input), 'http://test').searchParams.get('q');
    return q?.includes('\\') ? Promise.resolve(new Response(JSON.stringify({ items: [], total: 0 }))) : answered(input, init);
  });
  signInHost();
  open();
  fireEvent.click(await screen.findByRole('button', { name: `Send a gift to ${displayName}` }));
  await waitFor(() => expect(JSON.parse(screen.getByTestId('where').textContent!).pathname).toBe('/create'));
  expect(JSON.parse(screen.getByTestId('where').textContent!).state.contact.name).toBe(displayName);
  // Each reading is of the same list. No name was searched for.
  expect(asked.map((url) => new URL(url, 'http://test').searchParams.get('q'))).toEqual(['', '']);
});

it('waits ten seconds for the contacts, then says that they could not be read and reads them again when asked', async () => {
  vi.useFakeTimers();
  try {
    const answered = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) =>
      String(input).includes('/api/contacts')
        ? new Promise((_, refuse) => init!.signal!.addEventListener('abort', () => refuse(new DOMException('Aborted', 'AbortError'))))
        : answered(input, init));
    signInHost();
    open();
    await act(() => vi.advanceTimersByTimeAsync(9_900));
    expect(screen.getByText('Reading your contacts…')).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(screen.getByText('Your contacts could not be read.')).toBeVisible();
    vi.mocked(fetch).mockImplementation(answered);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(screen.getByRole('button', { name: 'Send a gift to Noor Haddad' })).toBeVisible();
    expect(screen.queryByText('Your contacts could not be read.')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('shows enough of each person to tell two apart', async () => {
  book = [
    { ...person, id: 'a', displayName: 'Sam Reed', email: 'reed@example.test' },
    { ...person, id: 'b', displayName: 'Sam Rowe', email: 'rowe@example.test' },
    { ...person, id: 'c', displayName: 'Sam Rowe', email: 'other.rowe@example.test' },
  ];
  signInHost();
  open();
  await screen.findByText('Sam Reed');
  const shown = screen.getAllByRole('button').map((one) => one.textContent);
  expect(shown).toEqual(['SRSam Reed', 'SRSam Rowerowe@example.test', 'SRSam Roweother.rowe@example.test']);
});

it('sends nobody on whose address has changed since the list was read', async () => {
  signInHost();
  open();
  const button = await screen.findByRole('button', { name: 'Send a gift to Noor Haddad' });
  book = [{ ...person, email: 'other@example.test' }];
  fireEvent.click(button);
  expect(await screen.findByText(/^This contact may have changed/)).toBeVisible();
  expect(JSON.parse(screen.getByTestId('where').textContent!).pathname).toBe('/home');
});

it('shows nobody of the former wallet once the session ends or another wallet signs in', async () => {
  signInHost(HOST);
  open();
  await screen.findByRole('button', { name: 'Send a gift to Noor Haddad' });
  act(() => clearSessionToken());
  expect(screen.queryByRole('button')).toBeNull();
  book = [];
  act(() => signInHost(GUEST_A));
  expect(await screen.findByText(/^No contacts yet/)).toBeVisible();
  expect(screen.queryByText('Noor')).toBeNull();
});
