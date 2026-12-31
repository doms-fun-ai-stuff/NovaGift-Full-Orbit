import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { GUEST_A, HOST, makeFunding, makeRecipientRow, makeStandardProjectResponse, mockApi, requestsOf, SETTINGS_KEY, TEST_SETTINGS, TX_HASH } from '@/test/apiMocks';
import { makeAura, signInHost, signOutHost } from '@/test/auraFixture';
import { prepared, PREPARE, walletSigns } from '@/test/preparedDeposit';
import { useWalletStore } from '@/stores/useWalletStore';
import { sendPreparedXlm } from '@/services/xlm';
import { Create } from './Create';

vi.mock('@/services/xlm', async original => ({
  ...(await original<typeof import('@/services/xlm')>()), sendPreparedXlm: vi.fn(),
}));

const originalLiveAddress = useWalletStore.getState().liveAddress;
afterEach(() => {
  cleanup();
  signOutHost();
  useWalletStore.setState({ liveAddress: originalLiveAddress });
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const SEND = 'POST /api/qr/projects/proj_1/standard/send';
const SENT = 'GET /api/bound-gifts/sent/proj_1';
const HOUR = 3_600_000;

// Start on the empty form. Only the wallet and HTTP replies are substitutes. The page itself saves
// the in-flight draft. A send whose answer is lost may finish after the first check sees a draft.
async function send(wallet: boolean, loseAnswer: boolean) {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const expiresAt = new Date(Date.now() + HOUR).toISOString();
  const due = makeFunding({ required: 5 });
  const paid = makeFunding({ required: 5, funded: 5 });
  const email = 'ari@example.test';
  const row = { ...makeRecipientRow(0, { amount: '5' }), email, ...(wallet && {
    wallet: GUEST_A, email: null, metadata: { bound: { network: due.deposit!.networkPassphrase } },
  }) };
  let started = false;
  let expired = false;
  let unread = false;
  const api = mockApi({
    [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true } },
    'GET /api/aura': { body: makeAura(0) },
    'GET /api/outbox/projects/proj_1/payouts': { body: { payouts: [] } },
    [`GET /accounts/${HOST}`]: { body: {} },
    'POST /api/qr/projects': { body: { project: { id: 'proj_1', ownerWallet: HOST } } },
    'GET /api/qr/projects/proj_1': () => {
      const recipients = expired ? [{ ...row, status: 'EXPIRED', pass: { status: 'EXPIRED', expiresAt } }] : started ? [row] : [];
      const response = makeStandardProjectResponse({ recipients, funding: expired ? makeFunding({ required: 5, funded: 7 }) : started ? paid : null });
      return { body: { ...response, project: { ...response.project, id: 'proj_1',
        qrEvent: started ? { eventType: 'DIRECT', amountAtomic: '50000000', poolSize: 1 } : null } } };
    },
    'POST /api/recipients/bulk': { body: { created: 1 } },
    'POST /api/qr/projects/proj_1/standard/prepare': { body: { funding: due, totalAtomic: due.requiredAtomic, recipients: 1 } },
    'GET /api/qr/projects/proj_1/funding': { body: { funding: due } },
    [PREPARE]: prepared(TX_HASH, due),
    'POST /api/qr/projects/proj_1/deposits': { body: { funding: paid, deposit: paid.deposits[0], alreadyRecorded: false } },
    [SEND]: () => {
      started = true;
      // An extra transfer by hand was recorded after the first deposit answer.
      return loseAnswer ? { status: 502 } : { body: { sent: 1, expiresAt, funding: makeFunding({ required: 5, funded: 7, reserved: 5 }) } };
    },
    [SENT]: () => unread ? { status: 503 } : { body: { gifts: loseAnswer && !expired ? [] : [{
      recipientId: row.id, wallet: GUEST_A, amount: '5', assetCode: 'XLM', expiresAt,
      status: expired ? 'EXPIRED' : 'ISSUED', link: expired ? null : 'http://127.0.0.1/gift/test',
    }] } },
  });
  signInHost();
  useWalletStore.setState({ liveAddress: async () => HOST });
  vi.mocked(sendPreparedXlm, { partial: true }).mockImplementation(walletSigns());
  const view = render(<Create />);
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  if (wallet) await user.selectOptions(await screen.findByTestId('gift-delivery'), 'wallet');
  fireEvent.change(screen.getByTestId(wallet ? 'gift-wallet' : 'gift-email'), { target: { value: wallet ? GUEST_A : email } });
  fireEvent.change(screen.getByTestId('gift-sender-name'), { target: { value: 'Jules' } });
  await user.selectOptions(screen.getByLabelText('Link expires in'), '60');
  await user.click(screen.getByTestId('gift-send'));
  if (wallet) await user.click(await screen.findByTestId('bound-confirm-send'));
  if (loseAnswer) await screen.findByTestId('gift-check-send');
  const receipt = () => screen.findByTestId(wallet ? 'gift-invitation' : 'gift-sent');
  return {
    receipt, api,
    returnLater(failRecord = false) {
      view.unmount();
      vi.setSystemTime(Date.now() + HOUR + 1);
      expired = true;
      unread = failRecord;
      render(<Create />);
    },
    restoreRecord() { unread = false; },
  };
}

it.each([false, true])('S22 · a lost send followed by reload after expiry (wallet %s)', async wallet => {
  const page = await send(wallet, true);
  page.returnLater(wallet);
  const receipt = await page.receipt();
  if (wallet) await screen.findByTestId('gift-invitation-unread');
  expect.soft(receipt.textContent).not.toMatch(/is on its way|is held for|It is also on|They open the link/);
  expect.soft(screen.queryByTestId('gift-sent-extra')?.textContent ?? '').toContain('2 XLM');
  if (wallet) {
    page.restoreRecord();
    await userEvent.click(screen.getByText('Try again'));
    await waitFor(() => expect(receipt).toHaveTextContent('Expired, not collected'));
    expect(screen.queryByTestId('bound-share-link')).toBeNull();
  }
  expect(screen.getByTestId('gift-studio-link')).toBeVisible();
  expect(sendPreparedXlm).toHaveBeenCalledTimes(1);
  expect(requestsOf(page.api).filter(r => r.key === SEND)).toHaveLength(1);
});

it.each([false, true])('S22 · the send answer updates the excess, and an open receipt does not promise a live gift indefinitely (wallet %s)', async wallet => {
  const page = await send(wallet, false);
  const receipt = await page.receipt();
  if (wallet) await screen.findByTestId('bound-share-link');
  expect.soft(screen.queryByTestId('gift-sent-extra')?.textContent ?? '').toContain('2 XLM');
  await act(() => vi.advanceTimersByTimeAsync(31_000));
  expect.soft(receipt.textContent).not.toMatch(/is on its way|is held for|They open the link/);
  if (wallet) {
    expect.soft(Boolean(screen.queryByTestId('bound-share-link'))).toBe(false);
    expect(requestsOf(page.api).filter(r => r.key === SENT)).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByTestId('bound-share-link')).toBeVisible();
  }
});
