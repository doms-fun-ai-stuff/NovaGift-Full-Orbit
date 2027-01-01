/** The gift form opened with "Send a gift" on a contact (3.14): it is filled in, and nothing else is different. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useLocation } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { cleanup, render, screen } from '@/test-utils';
import { GUEST_A, HOST, SETTINGS_KEY, TEST_SETTINGS, mockApi } from '@/test/apiMocks';
import { fakeSessionToken, makeAura } from '@/test/auraFixture';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { useWalletStore } from '@/stores/useWalletStore';
import type { GiftContact } from '@/hooks/useGiftContact';
import { createGiftProject } from '@/api/gift.api';
import { starter } from '@/components/gift/useDesign';
import { saveGiftDraft } from '@/lib/giftDraft';
import { Create } from './Create';

vi.mock('@/hooks/useStudioAuthBootstrap', () => ({ useStudioAuthBootstrap: () => ({}) }));
vi.mock('@/api/gift.api', () => ({ createGiftProject: vi.fn() }));

const Place = () => <output data-testid="place">{JSON.stringify(useLocation())}</output>;
const open = (contact: GiftContact) =>
  render(<><Create /><Place /></>, { routerProps: { initialEntries: [{ pathname: '/create', state: { contact } }] } });
/** What the browser keeps for this step of its history, and so what a reload would find. */
const kept = () => screen.getByTestId('place').textContent!;

beforeEach(() => {
  localStorage.clear();
  useWalletStore.setState({ connected: true, publicKey: HOST });
  setSessionToken(fakeSessionToken(HOST));
  mockApi({ 'GET /api/aura': { body: makeAura(0) }, [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true } } });
});
afterEach(() => {
  cleanup();
  useWalletStore.setState({ connected: false, publicKey: '' });
  clearSessionToken();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('fills in the email of the contact, and keeps none of it in the page address or the history', async () => {
  open({ name: 'Erin', email: 'erin@example.test' });
  expect(await screen.findByTestId('gift-email')).toHaveValue('erin@example.test');
  expect(await screen.findByTestId('gift-delivery')).toHaveValue('email');
  expect(kept()).toContain('"pathname":"/create","search":"","hash":""');
  expect(kept()).not.toMatch(/Erin|erin@/);
});

it('fills in a wallet, shows the whole address, and still asks for it to be confirmed before anything is made', async () => {
  open({ name: 'Maya', wallet: GUEST_A });
  expect(await screen.findByTestId('gift-wallet')).toHaveValue(GUEST_A);
  expect(screen.getByTestId('gift-recipient-name')).toHaveValue('Maya');
  expect(screen.getByTestId('gift-contact-address')).toHaveTextContent('From your contact Maya. Check the whole address: ' + GUEST_A);
  expect(kept()).not.toContain(GUEST_A);
  const user = userEvent.setup();
  await user.type(screen.getByTestId('gift-sender-name'), 'Jules');
  await user.click(screen.getByTestId('gift-send'));
  expect(screen.getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
  expect(createGiftProject).not.toHaveBeenCalled();
  await user.click(screen.getByTestId('bound-confirm-back'));
  // Another address typed over it is no longer the contact's.
  await user.clear(screen.getByTestId('gift-wallet'));
  await user.paste(HOST);
  expect(screen.queryByTestId('gift-contact-address')).toBeNull();
});

it('fills in both when both are known: by email first, and the address under "To a wallet"', async () => {
  open({ name: 'Maya', email: 'maya@example.test', wallet: GUEST_A });
  const user = userEvent.setup();
  expect(await screen.findByTestId('gift-delivery')).toHaveValue('email');
  expect(screen.queryByTestId('gift-contact-address')).toBeNull();
  await user.selectOptions(screen.getByTestId('gift-delivery'), 'wallet');
  expect(screen.getByTestId('gift-wallet')).toHaveValue(GUEST_A);
  expect(screen.getByTestId('gift-contact-address')).toBeVisible();
});

it('lets a gift that was not finished go first, and says so; after it the form is filled in for the contact', async () => {
  saveGiftDraft({ owner: HOST, idempotencyKey: 'gift-older', amount: '5', email: 'erin@example.test', senderName: 'Jules', note: '', expiresInMinutes: 60, presentation: starter });
  open({ name: 'Maya', wallet: GUEST_A });
  expect(await screen.findByTestId('gift-contact-waits')).toHaveTextContent('This gift is not finished. After it, the form is filled in for Maya.');
  expect(screen.queryByTestId('gift-wallet')).toBeNull();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Start over' }));
  expect(await screen.findByTestId('gift-wallet')).toHaveValue(GUEST_A);
  expect(screen.queryByTestId('gift-contact-waits')).toBeNull();
});

it('fills in no wallet when the username saved for the contact has moved to another one, and says why', async () => {
  open({ name: 'Maya', nameMoved: true });
  expect(await screen.findByTestId('gift-wallet')).toHaveValue('');
  expect(screen.getByTestId('gift-contact-moved')).toHaveTextContent(
    'The username you saved for Maya now belongs to another wallet, so no wallet address is filled in. Ask Maya for the right one.',
  );
});
