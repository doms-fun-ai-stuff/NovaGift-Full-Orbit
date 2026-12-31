import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@/test-utils';
import { getSessionToken, clearSessionToken } from '@/lib/session';
import { useWalletStore } from '@/stores/useWalletStore';
import { HOST } from '@/test/apiMocks';
import { identitySession, mockNamesApi as mockApi, owner } from '@/test/identityFixture';
import ContactsPage from './ContactsPage';

const challenge = { body: { xdr: 'fixture', networkPassphrase: owner.network } };
const approve = vi.fn(async () => '');

beforeEach(() => {
  approve.mockClear();
  useWalletStore.setState({ connected: true, publicKey: HOST, walletType: 'xbull', signXdr: approve });
});
afterEach(() => {
  cleanup();
  clearSessionToken();
  vi.unstubAllGlobals();
});

it.each([
  [403, 'unsupported_signers', 'This wallet cannot sign in, because its own key alone cannot approve a payment from it.'],
  [429, 'verify_limit', 'Too many sign-in attempts for this wallet. Try again in a minute.'],
  [503, 'not_checked', 'We couldn’t check this wallet on the ledger, so try signing in again shortly.'],
] as const)('explains a %i sign-in refusal in one sentence and lets the person retry', async (status, error, sentence) => {
  mockApi({
    'POST /auth/sep10/challenge': challenge,
    'POST /auth/sep10/verify': [
      { status, body: { error } },
      { body: { token: identitySession(), sub: HOST, accountStatus: 'active' } },
    ],
    'GET /api/names/me': { body: owner },
    'GET /api/contacts': { body: { items: [], total: 0 } },
  });
  render(<ContactsPage />);
  fireEvent.click(screen.getByTestId('connect-wallet'));
  expect((await screen.findByRole('alert')).textContent).toBe(sentence);
  expect(!!getSessionToken()).toBe(false);
  fireEvent.click(screen.getByTestId('connect-wallet'));
  expect(await screen.findByText('Total Contacts')).toBeVisible();
  expect(approve).toHaveBeenCalledTimes(2);
});

it('declines a challenge from another network before asking the wallet', async () => {
  mockApi({ 'POST /auth/sep10/challenge': { body: { ...challenge.body, networkPassphrase: 'another simulation' } } });
  render(<ContactsPage />);
  fireEvent.click(screen.getByTestId('connect-wallet'));
  expect(await screen.findByRole('alert')).toHaveTextContent(/network/i);
  expect(approve).not.toHaveBeenCalled();
});

it('does not install a session for another network after approval', async () => {
  mockApi({
    'POST /auth/sep10/challenge': challenge,
    'POST /auth/sep10/verify': { body: { sub: HOST, token: identitySession(HOST, 'another simulation'), accountStatus: 'active' } },
    'GET /api/contacts': { body: { items: [], total: 0 } },
  });
  render(<ContactsPage />);
  fireEvent.click(screen.getByTestId('connect-wallet'));
  await waitFor(() => expect(approve).toHaveBeenCalledOnce());
  expect(!!getSessionToken()).toBe(false);
  expect(screen.getByRole('alert')).toHaveTextContent(/network/i);
});

it('enters Contacts with a not checked session and can replace it without signing out', async () => {
  mockApi({
    'POST /auth/sep10/challenge': challenge,
    'POST /auth/sep10/verify': [
      { body: { token: identitySession(HOST, owner.network, 'not checked'), sub: HOST, accountStatus: 'not checked' } },
      { body: { token: identitySession(), sub: HOST, accountStatus: 'active' } },
    ],
    'GET /api/names/me': { body: owner },
    'GET /api/contacts': { body: { items: [], total: 0 } },
  });
  render(<ContactsPage />);
  fireEvent.click(screen.getByTestId('connect-wallet'));
  expect(await screen.findByText('Total Contacts')).toBeVisible();
  expect(await screen.findByText(/signed in.*not checked/i)).toBeVisible();
  expect(!!getSessionToken()).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Check wallet again' }));
  await waitFor(() => expect(screen.queryByText(/not checked/i)).toBeNull());
  expect(approve).toHaveBeenCalledTimes(2);
  expect(!!getSessionToken()).toBe(true);
  expect(screen.getByText('Total Contacts')).toBeVisible();
});

it('A-4 signs a wallet with other signers in like any other: no refusal, its contacts, and no way to add by name', async () => {
  mockApi({
    'POST /auth/sep10/challenge': challenge,
    'POST /auth/sep10/verify': {
      body: { token: identitySession(HOST, owner.network, 'unsupported signers'), sub: HOST, accountStatus: 'unsupported signers' },
    },
    'GET /api/names/me': { body: owner },
    'GET /api/contacts': { body: { items: [], total: 0 } },
  });
  render(<ContactsPage />);
  fireEvent.click(screen.getByTestId('connect-wallet'));
  expect(await screen.findByText('Total Contacts')).toBeVisible();
  expect(!!getSessionToken()).toBe(true);
  expect(await screen.findByRole('button', { name: /Add Contact/ })).toBeEnabled();
  expect(screen.queryByTestId('contact-add-by-name')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Check wallet again' })).toBeNull();
  expect(approve).toHaveBeenCalledTimes(1);
});

it('uses the sign-in wait in the body when Retry-After is hidden', async () => {
  mockApi({
    'POST /auth/sep10/challenge': challenge,
    'POST /auth/sep10/verify': { status: 429, body: { error: 'verify_limit', retryAfterSeconds: 12 } },
  });
  render(<ContactsPage />);
  fireEvent.click(screen.getByTestId('connect-wallet'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Try again in 12 seconds.');
});
