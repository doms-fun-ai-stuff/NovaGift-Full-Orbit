import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@/test-utils';
import { GUEST_A, HOST, mockApi, requestsOf, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { signInIdentity, holdNext } from '@/test/identityFixture';
import { signOutHost } from '@/test/auraFixture';
import { NETWORK_PASSPHRASE as network } from '@/config/stellar';
import { WalletRecipientMode } from './WalletRecipientMode';

const lookup = 'POST /api/names/lookup';
const bulk = 'POST /api/recipients/bulk';
const match = { name: 'Maya_2', wallet: GUEST_A, network };
const show = (extra = {}, status = 'active') => {
  signInIdentity(HOST, status);
  const api = mockApi({
    [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true, verifiedNames: true } },
    [lookup]: { body: match }, [bulk]: { body: { created: 1 } }, ...extra,
  });
  render(<WalletRecipientMode projectId="proj_std" ownerWallet={HOST} suggestedAmount="3" onAdded={vi.fn()} />);
  return api;
};
const press = (id: string) => fireEvent.click(screen.getByTestId(id));
async function choose() {
  fireEvent.click(await screen.findByTestId('gift-use-username'));
  fireEvent.change(screen.getByTestId('gift-username'), { target: { value: 'maya_2' } });
  press('gift-lookup');
}
afterEach(() => {
  cleanup();
  signOutHost();
  vi.unstubAllGlobals();
});

it('U9 previews stored spelling, network and address and adds only after explicit confirmation', async () => {
  const api = show();
  await choose();
  const answer = await screen.findByTestId('name-confirmation');
  for (const value of [match.name, 'Stellar Testnet', match.wallet]) expect(answer).toHaveTextContent(value);
  press('wallet-recipient-review');
  expect(screen.getByTestId('bound-confirm')).toHaveTextContent('Verified name: Maya_2');
  expect(screen.getByTestId('bound-confirm-verified-name')).toHaveTextContent(match.name);
  expect(screen.getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
  expect(requestsOf(api)).toEqual([{ key: lookup, body: { name: 'maya_2' } }]);
  press('bound-confirm-send');
  await waitFor(() => expect(requestsOf(api)[1]).toMatchObject({
    key: bulk, body: { recipients: [{ amount: '3', username: match.name, wallet: GUEST_A, network }] },
  }));
});

it('B-2 requires a new lookup and retains the original input after a refusal', async () => {
  show({ [bulk]: { status: 409, body: { error: 'username_changed' } } });
  await choose();
  await screen.findByTestId('name-confirmation');
  press('wallet-recipient-review');
  press('bound-confirm-send');
  expect(await screen.findByTestId('gift-username')).toHaveValue('maya_2');
  expect(screen.queryByText(/Verified name:/)).toBeNull();
  expect(screen.getByRole('alert')).toHaveTextContent(/look it up again/i);
  press('wallet-recipient-review');
  expect(screen.queryByTestId('bound-confirm')).toBeNull();
});

it.each([
  [404, 'no_match', /no match/i],
  [429, 'lookup_limit', /too many/i],
  [503, 'not_checked', /not checked/i],
] as const)('explains lookup %s and cannot review an unanswered username', async (status, error, message) => {
  show({ [lookup]: { status, body: { error, retryAfterSeconds: 17 } } });
  await choose();
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
  if (status !== 404) expect(screen.getByTestId('gift-lookup')).toHaveTextContent(/17s/);
  press('wallet-recipient-review');
  expect(screen.queryByTestId('bound-confirm')).toBeNull();
});

it('an unchecked session cannot choose a name and can still type a wallet', async () => {
  const api = show({}, 'not checked');
  await choose();
  expect(screen.getByRole('alert')).toHaveTextContent(/wallet was not checked/i);
  expect(requestsOf(api)).toEqual([]);
  press('gift-use-address');
  expect(screen.getByTestId('wallet-recipient-address')).toBeVisible();
});

it('A-4 a wallet with other signers is told why it cannot look a name up, and can still type a wallet', async () => {
  const api = show({}, 'unsupported signers');
  await choose();
  expect(screen.getByRole('alert')).toHaveTextContent(/own key is not its only signer/i);
  expect(screen.getByRole('alert')).not.toHaveTextContent(/sign in|not checked/i);
  expect(requestsOf(api)).toEqual([]);
  press('gift-use-address');
  expect(screen.getByTestId('wallet-recipient-address')).toBeVisible();
});

it('A-4 a name that no longer counts as verified is refused with the way on, and its wallet can be typed', async () => {
  const message = 'This username no longer counts as verified, because its wallet has changed how it signs. Use the wallet address instead.';
  show({ [bulk]: { status: 409, body: { error: 'username_not_verified', message } } });
  await choose();
  await screen.findByTestId('name-confirmation');
  press('wallet-recipient-review');
  press('bound-confirm-send');
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
  expect(screen.queryByText(/Verified name:/)).toBeNull();
  press('gift-use-address');
  expect(screen.getByTestId('wallet-recipient-address')).toBeVisible();
});

it('discards a late match on a session change', async () => {
  const api = show();
  await screen.findByTestId('gift-use-username');
  const release = holdNext(api);
  await choose();
  await act(async () => { signInIdentity(GUEST_A); release(); });
  expect(screen.queryByTestId('name-confirmation')).toBeNull();
  expect(screen.queryByDisplayValue('maya_2')).toBeNull();
});

it.each([[false, true], [true, false]])('requires both settings (%s, %s)', async (boundGifts, verifiedNames) => {
  const api = show({ [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts, verifiedNames } } });
  await waitFor(() => expect(api).toHaveBeenCalled());
  expect(screen.queryByTestId('gift-use-username')).toBeNull();
});

it.each([[661, '12 minutes'], [60, '1 minute']] as const)('Studio explains the wallet limit for a %ss wait and still accepts an address', async (retryAfterSeconds, wait) => {
  const api = show({ [bulk]: [
    { status: 429, body: { error: 'username_wallet_limit', retryAfterSeconds } },
    { body: { created: 1 } },
  ] });
  await choose();
  await screen.findByTestId('name-confirmation');
  press('wallet-recipient-review');
  press('bound-confirm-send');
  expect(await screen.findByRole('alert')).toHaveTextContent(
    `NovaGift has checked 120 usernames for your wallet in the last hour, the most for one wallet. Nothing was added. Try again in ${wait}, or add the recipient by wallet address.`,
  );
  press('gift-use-address');
  fireEvent.change(screen.getByTestId('wallet-recipient-address'), { target: { value: GUEST_A } });
  press('wallet-recipient-review');
  press('bound-confirm-send');
  await waitFor(() => expect(requestsOf(api)[2]).toMatchObject({ key: bulk, body: { recipients: [{ wallet: GUEST_A }] } }));
  expect(JSON.stringify(requestsOf(api)[2].body)).not.toContain('username');
});
