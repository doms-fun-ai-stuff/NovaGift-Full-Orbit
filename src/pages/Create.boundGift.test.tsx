import { signInIdentity } from '@/test/identityFixture';
/**
 * Screen 1 of a gift to a wallet (feature 04; rules G1, G9, G13; check B-1): the front page offers it only when the
 * server says such a gift can be made, and nothing is created before the sender has confirmed the wallet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, makeQueryClient, render, screen, waitFor, within } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { confirmedPayout, GUEST_A, HOST, makeFunding, makePayout, mockApi, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { fakeSessionToken, makeAura } from '@/test/auraFixture';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { readGiftDraft, saveGiftDraft } from '@/lib/giftDraft';
import { storePendingDeposit } from '@/components/studio/pendingDeposit';
import { resetNewWalletMinimum } from '@/lib/newWalletMinimum';
import { shortAddress } from '@/lib/stellarAddress';
import { starter } from '@/components/gift/useDesign';
import { useWalletStore } from '@/stores/useWalletStore';
import { errorFromResponse } from '@/api/http';
import { ApiError } from '@/lib/api/errors';
import { createGiftProject } from '@/api/gift.api';
import { fetchProject, type ProjectDetail } from '@/api/projects.api';
import { addRecipients } from '@/api/recipients.api';
import { prepareStandardFunding, sendStandardGifts } from '@/api/standard.api';
import { addBoundRecipients, fetchSentBoundGifts, sendBoundGifts, type SentBoundGift } from '@/api/boundGift.api';
import { fetchFunding, fetchPayouts } from '@/api/funding.api';
import { Create } from './Create';

vi.mock('@/hooks/useStudioAuthBootstrap', () => ({ useStudioAuthBootstrap: () => ({}) }));
vi.mock('@/api/gift.api', () => ({ createGiftProject: vi.fn() }));
vi.mock('@/api/projects.api', () => ({ fetchProject: vi.fn() }));
vi.mock('@/api/recipients.api', () => ({ addRecipients: vi.fn() }));
vi.mock('@/api/standard.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/standard.api')>()),
  prepareStandardFunding: vi.fn(),
  sendStandardGifts: vi.fn(),
}));
vi.mock('@/api/funding.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/funding.api')>()),
  fetchFunding: vi.fn(), fetchPayouts: vi.fn(),
}));
vi.mock('@/api/boundGift.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/boundGift.api')>()),
  addBoundRecipients: vi.fn(),
  sendBoundGifts: vi.fn(),
  fetchSentBoundGifts: vi.fn(),
}));
// The Studio deposit hook is tested with Studio funding; here it stands for "the wallet paid".
const deposit = vi.hoisted(() => ({ onRecorded: () => {}, pay: vi.fn() }));
vi.mock('@/components/studio/useEventDeposit', () => ({
  useEventDeposit: (_project: string, _funding: unknown, _owner: unknown, onRecorded: () => void) => {
    deposit.onRecorded = onRecorded;
    return { stage: 'idle', error: null, notice: null, hashInput: '', setHashInput: () => {}, pending: null, payWithWallet: deposit.pay, verifyManualHash: vi.fn() };
  },
}));

const NETWORK = 'Test SDF Network ; September 2015';
const EXPIRES = '2036-12-30T12:00:00.000Z'; // years away: a receipt no longer says "held" past the expiry it shows
const MAYA = 'Maya (test persona)';
const LINK = 'http://127.0.0.1:30873/gift/0123456789abcdef0123456789abcdef';
/** The sender's record of the gift once it exists. */
const sentRecord = { recipientId: 'rec_0', name: MAYA, wallet: GUEST_A, network: 'Test SDF Network ; September 2015', email: null, amount: '5', assetCode: 'XLM', status: 'ISSUED', expiresAt: EXPIRES, link: LINK, redeemedAt: null, payout: null, reply: null } as SentBoundGift;
const boundRow = (status: 'draft' | 'issued') => ({
  id: 'rec_0', name: MAYA, amount: '5', status, wallet: GUEST_A, boundNetwork: NETWORK,
  gift: status === 'draft' ? null : { expiresAt: EXPIRES, redeemedAt: null, destination: null, payout: null },
});
const project = (rows: unknown[], funded = 0) =>
  ({ id: 'proj_gift', ownerWallet: HOST, qrEvent: { presentation: starter }, funding: funded ? makeFunding({ required: 5, funded }) : null, recipients: rows }) as unknown as ProjectDetail;

function signIn(boundGifts: boolean, settings: { network?: 'simulated' } = {}) {
  useWalletStore.setState({ connected: true, publicKey: HOST });
  setSessionToken(fakeSessionToken(HOST));
  mockApi({ 'GET /api/aura': { body: makeAura(0) }, [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts, ...settings } } });
}

/** Puts a text into a field in one step, as a paste does (typing 56 characters redraws the whole builder 56 times). */
async function put(user: ReturnType<typeof userEvent.setup>, testId: string, text: string) {
  await user.click(screen.getByTestId(testId));
  await user.paste(text);
}

/** Chooses "To a wallet" once the settings have arrived, and fills the form. */
async function writeWalletGift(user: ReturnType<typeof userEvent.setup>, wallet = GUEST_A, name = MAYA) {
  await user.selectOptions(await screen.findByTestId('gift-delivery'), 'wallet');
  if (wallet) await put(user, 'gift-wallet', wallet);
  if (name) await put(user, 'gift-recipient-name', name);
  await put(user, 'gift-sender-name', 'Jules (test persona)');
}

beforeEach(() => {
  vi.mocked(createGiftProject).mockResolvedValue({ id: 'proj_gift', ownerWallet: HOST });
  vi.mocked(fetchProject).mockResolvedValueOnce(project([])).mockResolvedValue(project([boundRow('draft')]));
  vi.mocked(addBoundRecipients).mockResolvedValue({ created: 1 });
  vi.mocked(prepareStandardFunding).mockResolvedValue({ funding: makeFunding({ required: 5, funded: 0 }), totalAtomic: '50000000', recipients: 1 });
  vi.mocked(sendBoundGifts).mockResolvedValue({ sent: 1, expiresAt: EXPIRES, funding: makeFunding({ required: 5, funded: 5 }) });
  vi.mocked(fetchFunding).mockResolvedValue(makeFunding({ required: 5, funded: 5 }));
  vi.mocked(fetchPayouts).mockResolvedValue([]);
  vi.mocked(fetchSentBoundGifts).mockResolvedValue([sentRecord]);
  deposit.pay.mockImplementation(async () => deposit.onRecorded());
});
afterEach(() => {
  cleanup();
  useWalletStore.setState({ connected: false, publicKey: '' });
  clearSessionToken();
  localStorage.clear();
  resetNewWalletMinimum();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('the gift form with gifts to a wallet switched off (the default)', () => {
  it('offers no way to send to a wallet: the form is the emailed-gift form', async () => {
    signIn(false);
    render(<Create />);
    // Wait for the settings to have been read, then look.
    expect(await screen.findByTestId('gift-network')).toHaveTextContent('Stellar Testnet');
    expect(screen.queryByTestId('gift-delivery')).toBeNull();
    expect(screen.queryByTestId('gift-wallet')).toBeNull();
    expect(screen.queryByTestId('gift-recipient-name')).toBeNull();
    expect(screen.getByTestId('gift-email')).toBeVisible();
    expect(screen.getByText(/then we email your recipient a personal link/)).toBeVisible();
  });
});

describe('the gift form with gifts to a wallet switched on', () => {
  it('still sends by email unless the sender chooses the wallet', async () => {
    signIn(true);
    render(<Create />);
    expect(await screen.findByTestId('gift-delivery')).toHaveValue('email');
    expect(screen.getByTestId('gift-email')).toBeVisible();
    expect(screen.queryByTestId('gift-wallet')).toBeNull();
  });

  it('the choice is short enough for a narrow field; what it means stands under it, in full', async () => {
    signIn(true);
    const user = userEvent.setup();
    render(<Create />);
    const delivery = await screen.findByTestId('gift-delivery');
    expect(within(delivery).getAllByRole('option').map((one) => one.textContent)).toEqual(['By email: a personal link', 'To a wallet']);
    expect(delivery).not.toHaveAccessibleDescription();
    await user.selectOptions(delivery, 'wallet');
    expect(delivery).toHaveAccessibleDescription('Only that wallet can open and collect the gift.');
  });

  it('takes a Stellar address in place of the email, and refuses a missing one, a malformed one and the sender\'s own', async () => {
    signIn(true);
    const user = userEvent.setup();
    render(<Create />);
    await writeWalletGift(user, '', '');
    expect(screen.queryByTestId('gift-email')).toBeNull();
    await user.click(screen.getByTestId('gift-send'));
    expect(screen.getByText("Enter the recipient's Stellar address.")).toBeVisible();

    await user.type(screen.getByTestId('gift-wallet'), 'GABC');
    expect(screen.getByText('A gift sent to a wallet needs that wallet: a Stellar account address. It starts with G and is 56 characters long.')).toBeVisible();
    await user.click(screen.getByTestId('gift-send'));
    expect(screen.queryByTestId('bound-confirm')).toBeNull();

    await user.clear(screen.getByTestId('gift-wallet'));
    await put(user, 'gift-wallet', HOST);
    expect(screen.getByText('A gift cannot be sent to your own wallet.')).toBeVisible();
    await user.click(screen.getByTestId('gift-send'));
    expect(screen.queryByTestId('bound-confirm')).toBeNull();
    expect(createGiftProject).not.toHaveBeenCalled();
  });

  it('shows the network, the address in full and the name before anything is created; Back keeps what was typed', async () => {
    signIn(true);
    const user = userEvent.setup();
    render(<Create />);
    await writeWalletGift(user);
    await user.click(screen.getByTestId('gift-send'));

    const box = await screen.findByTestId('bound-confirm');
    expect(within(box).getByTestId('bound-confirm-network')).toHaveTextContent('Stellar Testnet');
    expect(within(box).getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
    expect(within(box).getByTestId('bound-confirm-name')).toHaveTextContent(MAYA);
    expect(box).toHaveTextContent('5 XLM');
    expect(within(box).getByTestId('bound-confirm-expiry')).toHaveTextContent(/^This gift expires 7 days after you send it \(about .+\)\.$/);
    expect(within(box).getByTestId('bound-confirm-only')).toHaveTextContent('Only this wallet can open and collect the gift.');
    expect(within(box).getByTestId('bound-confirm-lost')).toHaveTextContent('A recipient who loses access to this wallet cannot collect the gift.');
    // Nothing is committed by looking: no project, no recipient, no draft, no payment.
    expect(createGiftProject).not.toHaveBeenCalled();
    expect(addBoundRecipients).not.toHaveBeenCalled();
    expect(readGiftDraft(HOST)).toBeNull();
    expect(deposit.pay).not.toHaveBeenCalled();

    await user.click(within(box).getByTestId('bound-confirm-back'));
    expect(screen.getByTestId('gift-wallet')).toHaveValue(GUEST_A);
    expect(screen.getByTestId('gift-recipient-name')).toHaveValue(MAYA);
    expect(createGiftProject).not.toHaveBeenCalled();
  });

  it('D1: an amount under the new-wallet minimum is cautioned on the confirmation, before the sender confirms; an amount that can open a wallet is not', async () => {
    signIn(true);
    const user = userEvent.setup();
    render(<Create />);
    await writeWalletGift(user);
    await user.clear(screen.getByTestId('gift-amount'));
    await user.type(screen.getByTestId('gift-amount'), '2');
    // The minimum is the server's (3 XLM in the test settings).
    expect(await screen.findByTestId('gift-min-warning')).toBeInTheDocument();
    await user.click(screen.getByTestId('gift-send'));
    expect(await screen.findByTestId('bound-confirm-caution')).toHaveTextContent(
      '2 XLM is less than 3 XLM, the least that opens a new wallet on Stellar. If this wallet has never received XLM, the gift is refused when you confirm, before anything is paid.',
    );
    await user.click(screen.getByTestId('bound-confirm-back'));
    await user.clear(screen.getByTestId('gift-amount'));
    await user.type(screen.getByTestId('gift-amount'), '3');
    await user.click(screen.getByTestId('gift-send'));
    expect(await screen.findByTestId('bound-confirm')).toBeInTheDocument();
    expect(screen.queryByTestId('bound-confirm-caution')).toBeNull();
  });

  it('D1: when the server refuses the recipient because the wallet is not on the ledger and the gift is too small, nothing is prepared or paid, its words are shown, and the gift can be started over', async () => {
    signIn(true);
    const words = 'This wallet does not exist on Stellar yet, and a new wallet needs at least 3 XLM to open. Send at least 3 XLM, or ask the recipient to use a wallet that has already received XLM.';
    vi.mocked(addBoundRecipients).mockRejectedValueOnce(new ApiError({ message: words, status: 400, code: 'wallet_not_activated' }));
    const user = userEvent.setup();
    render(<Create />);
    await writeWalletGift(user);
    await user.clear(screen.getByTestId('gift-amount'));
    await user.type(screen.getByTestId('gift-amount'), '2');
    await user.click(screen.getByTestId('gift-send'));
    await user.click(await screen.findByTestId('bound-confirm-send'));
    expect(await screen.findByTestId('gift-error')).toHaveTextContent(words);
    expect(prepareStandardFunding).not.toHaveBeenCalled();
    expect(deposit.pay).not.toHaveBeenCalled();
    expect(sendBoundGifts).not.toHaveBeenCalled();
    // Not paid for: the sender can drop it and write the gift again with another amount.
    expect(screen.getByTestId('gift-start-over')).toBeVisible();
  });

  it('on Confirm: one project, the recipient bound to the wallet on this network, one payment, one send that lists the wallet', async () => {
    signIn(true);
    const user = userEvent.setup();
    render(<Create />);
    await writeWalletGift(user);
    await user.click(screen.getByTestId('gift-send'));
    await user.click(await screen.findByTestId('bound-confirm-send'));

    await waitFor(() => expect(sendBoundGifts).toHaveBeenCalledTimes(1));
    expect(createGiftProject).toHaveBeenCalledTimes(1);
    expect(vi.mocked(createGiftProject).mock.calls[0][0]).toMatchObject({ name: 'Gift to a wallet', budget: '5' });
    expect(addBoundRecipients).toHaveBeenCalledWith('proj_gift', [{ name: MAYA, amount: '5', wallet: GUEST_A, network: NETWORK }]);
    expect(addRecipients).not.toHaveBeenCalled();
    expect(deposit.pay).toHaveBeenCalledTimes(1);
    expect(sendBoundGifts).toHaveBeenCalledWith('proj_gift', [{ email: '', amountAtomic: '50000000', wallet: GUEST_A, network: NETWORK }], { note: expect.any(String), senderName: expect.any(String), presentation: expect.objectContaining({ skin: expect.any(String) }) }, 10080);
    expect(sendStandardGifts).not.toHaveBeenCalled();
    // The saved gift names the wallet and the network, so a reload continues the same gift.
    await waitFor(() => expect(readGiftDraft(HOST)).toMatchObject({ wallet: GUEST_A, network: NETWORK, recipientName: MAYA, email: '', projectId: 'proj_gift' }));
    // It was never emailed, and the page does not say it was.
    const invitation = await screen.findByTestId('gift-invitation');
    expect(invitation).toHaveTextContent('Invitation created');
    expect(invitation).not.toHaveTextContent(/\b(sent|delivered|emailed)\b/i);
    // Screen 2: the link comes from the sender's record of this gift, with both share actions.
    expect(await within(invitation).findByTestId('bound-share-link')).toHaveTextContent(LINK);
    expect(new URL(within(invitation).getByTestId('bound-share-telegram').getAttribute('href') ?? '').searchParams.get('url')).toBe(LINK);
    expect(within(invitation).getByTestId('bound-share-copy')).toBeInTheDocument();
    expect(fetchSentBoundGifts).toHaveBeenCalledWith('proj_gift');
  });

  it('the sender keeps the share step of a gift just created when the cached settings answer flips to off', async () => {
    signIn(true);
    const queryClient = makeQueryClient();
    const user = userEvent.setup();
    render(<Create />, { queryClient });
    await writeWalletGift(user);
    await user.click(screen.getByTestId('gift-send'));
    await user.click(await screen.findByTestId('bound-confirm-send'));
    expect(await screen.findByTestId('bound-share-telegram')).toBeInTheDocument();

    // The public answer is cached for a minute and can change under the page: now it says "not offered".
    mockApi({ 'GET /api/aura': { body: makeAura(0) }, [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: false } } });
    await queryClient.refetchQueries({ queryKey: ['app-settings'] });
    await waitFor(() => expect(queryClient.getQueryData<{ boundGifts: boolean }>(['app-settings'])?.boundGifts).toBe(false));

    const invitation = screen.getByTestId('gift-invitation');
    expect(invitation).toHaveTextContent('Invitation created');
    expect(within(invitation).getByTestId('bound-share-link')).toHaveTextContent(LINK);
    expect(within(invitation).getByTestId('bound-share-telegram')).toBeInTheDocument();
    expect(within(invitation).getByTestId('bound-share-copy')).toBeInTheDocument();
    expect(screen.getByTestId('gift-studio-link')).toHaveAttribute('href', '/studio/projects/proj_gift');
  });

  it('a recipient without a name is stored under the shortened wallet', async () => {
    signIn(true);
    const user = userEvent.setup();
    render(<Create />);
    await writeWalletGift(user, GUEST_A, '');
    await user.click(screen.getByTestId('gift-send'));
    expect(screen.queryByTestId('bound-confirm-name')).toBeNull();
    await user.click(await screen.findByTestId('bound-confirm-send'));
    await waitFor(() => expect(addBoundRecipients).toHaveBeenCalledTimes(1));
    expect(addBoundRecipients).toHaveBeenCalledWith('proj_gift', [{ name: shortAddress(GUEST_A), amount: '5', wallet: GUEST_A, network: NETWORK }]);
    expect(vi.mocked(createGiftProject).mock.calls[0][0]).toMatchObject({ name: 'Gift to a wallet' });
  });

  it('a double click on Confirm makes one gift', async () => {
    signIn(true);
    const user = userEvent.setup();
    render(<Create />);
    await writeWalletGift(user);
    await user.click(screen.getByTestId('gift-send'));
    await user.dblClick(await screen.findByTestId('bound-confirm-send'));
    await waitFor(() => expect(sendBoundGifts).toHaveBeenCalledTimes(1));
    expect(createGiftProject).toHaveBeenCalledTimes(1);
    expect(addBoundRecipients).toHaveBeenCalledTimes(1);
    expect(deposit.pay).toHaveBeenCalledTimes(1);
  });

  it('shows the pay step for the wallet, never an email step', async () => {
    signIn(true);
    deposit.pay.mockResolvedValueOnce(undefined); // declined: nothing is recorded
    const user = userEvent.setup();
    render(<Create />);
    await writeWalletGift(user);
    await user.click(screen.getByTestId('gift-send'));
    await user.click(await screen.findByTestId('bound-confirm-send'));
    expect(await screen.findByTestId('gift-pay-step')).toBeVisible();
    const label = `${MAYA} (${shortAddress(GUEST_A)})`;
    expect(screen.getByTestId('gift-progress')).toHaveTextContent(`Sending 5 XLM to ${label}`);
    expect(screen.getByTestId('gift-step-2')).toHaveTextContent(`Create the invitation for ${label}`);
    expect(screen.getByTestId('gift-progress')).not.toHaveTextContent(/email/i);
  });

  it('a refusal by the server is shown in plain words, and the gift can be started over', async () => {
    signIn(true);
    vi.mocked(addBoundRecipients).mockRejectedValueOnce(
      new ApiError({ message: 'That network is not the one this server pays on, so the gift cannot be bound to this wallet from here.', status: 400, code: 'network_mismatch' }),
    );
    const user = userEvent.setup();
    render(<Create />);
    await writeWalletGift(user);
    await user.click(screen.getByTestId('gift-send'));
    await user.click(await screen.findByTestId('bound-confirm-send'));
    expect(await screen.findByTestId('gift-error')).toHaveTextContent('That network is not the one this server pays on');
    expect(screen.getByTestId('gift-start-over')).toBeVisible();
    expect(sendBoundGifts).not.toHaveBeenCalled();
    expect(deposit.pay).not.toHaveBeenCalled();
  });
});

describe('a gift to a wallet that was already started (the settings answer is public and cached)', () => {
  const saved = (over: Record<string, unknown> = {}) =>
    saveGiftDraft({
      amount: '5', email: '', senderName: 'Jules (test persona)', note: '', expiresInMinutes: 60, owner: HOST, idempotencyKey: 'gift-saved-key',
      presentation: starter, projectId: 'proj_gift', wallet: GUEST_A, network: NETWORK, recipientName: MAYA, ...over,
    });

  const issued = { ...boundRow('issued'), name: 'Noor', amount: '3' };
  const emailed = { id: 'rec_1', status: 'issued', amount: '4', email: 'ari@example.test', gift: { expiresAt: EXPIRES } };
  describe.each(['wallet', 'email'])('lost send answer for a %s gift', kind => {
    const wallet = kind === 'wallet';
    const sentPanel = wallet ? 'gift-invitation' : 'gift-sent';
    const send = wallet ? sendBoundGifts : sendStandardGifts;
    const draft = wallet ? boundRow('draft') : { ...emailed, amount: '5', status: 'draft', gift: null };
    const issued = wallet ? boundRow('issued') : { ...emailed, amount: '5' };

    async function loseAnswer(outcome: 'issued' | 'draft' | 'offline') {
      signIn(true);
      saved(wallet ? {} : { wallet: undefined, network: undefined, recipientName: undefined, email: emailed.email });
      vi.mocked(fetchProject).mockReset().mockResolvedValue(project([draft], 5));
      vi.mocked(send).mockImplementationOnce(async () => {
        vi.mocked(fetchProject).mockClear();
        if (outcome === 'offline') {
          vi.mocked(fetchProject).mockRejectedValue(new Error('Offline'));
          vi.mocked(fetchSentBoundGifts).mockRejectedValue(new Error('Offline'));
          throw new TypeError('Failed to fetch');
        }
        vi.mocked(fetchProject).mockResolvedValue(project([outcome === 'issued' ? issued : draft], 5));
        vi.mocked(fetchSentBoundGifts).mockResolvedValue(outcome === 'issued' ? [sentRecord] : []);
        if (outcome === 'issued') throw new ApiError({ status: 502, message: 'Lost answer' });
        throw new Error('Timed out');
      });
      const view = render(<Create />);
      await userEvent.click(await screen.findByTestId('gift-continue'));
      expect(fetchProject).toHaveBeenCalledWith('proj_gift');
      if (wallet) expect(fetchSentBoundGifts).toHaveBeenCalledWith('proj_gift');
      expect(deposit.pay).not.toHaveBeenCalled();
      return view;
    }

    it('shows the issued gift immediately', async () => {
      await loseAnswer('issued');
      expect(await screen.findByTestId(sentPanel)).toBeVisible();
      expect(screen.queryByTestId('gift-paid-unsent')).toBeNull();
      expect(send).toHaveBeenCalledTimes(1);
    });

    /** The page that does not know: no sentence that nothing was sent, and no way to a second gift. */
    async function unknown() {
      const panel = await screen.findByTestId('gift-send-unknown');
      expect(panel).toHaveTextContent('We don’t know yet whether this gift was sent.');
      expect(panel).toHaveTextContent('It can go out only once');
      expect(panel).not.toHaveTextContent(/not sent|money is safe/i);
      for (const id of ['gift-continue', 'gift-start-new', 'gift-start-over', 'gift-pay-step', 'gift-paid-unsent', 'gift-send']) {
        expect(screen.queryByTestId(id)).toBeNull();
      }
      expect(screen.queryByText(/approve .* in your wallet/i)).toBeNull();
      expect(screen.getByTestId('gift-paid-studio')).toHaveAttribute('href', '/studio/projects/proj_gift');
      return screen.getByTestId('gift-check-send');
    }

    it('a project that still reads as a draft proves nothing, also after a reload: only a second send settles it (review S1)', async () => {
      const view = await loseAnswer('draft');
      await unknown();
      view.unmount();
      render(<Create />);
      await unknown();
      await waitFor(() => expect(fetchProject).toHaveBeenCalledTimes(2));
      await unknown();
      expect(send).toHaveBeenCalledTimes(1);
      vi.mocked(send).mockResolvedValueOnce({ sent: 1, expiresAt: EXPIRES, funding: makeFunding({ required: 5, funded: 5 }) });
      await userEvent.click(screen.getByTestId('gift-send-again'));
      expect(await screen.findByTestId(sentPanel)).toBeVisible();
      expect(send).toHaveBeenCalledTimes(2);
      expect(vi.mocked(send).mock.calls[1]).toEqual(vi.mocked(send).mock.calls[0]); // the same project, list, design and expiry
      expect(createGiftProject).not.toHaveBeenCalled();
      expect(deposit.pay).not.toHaveBeenCalled();
    });

    it('a second send refused for the gift itself settles it: the ways on are back', async () => {
      await loseAnswer('draft');
      await unknown();
      vi.mocked(send).mockRejectedValueOnce(new ApiError({ message: 'Refused for the gift itself.', status: 400, code: 'wallet_not_activated' }));
      await userEvent.click(screen.getByTestId('gift-send-again'));
      expect(await screen.findByTestId('gift-continue')).toBeEnabled();
      expect(screen.getByTestId('gift-error')).toHaveTextContent('Refused for the gift itself.');
      if (wallet) expect(screen.getByTestId('gift-paid-unsent')).toBeVisible();
      if (wallet) expect(screen.getByTestId('gift-start-new')).toBeVisible();
      expect(screen.queryByTestId('gift-pay-step')).toBeNull();
    });

    it('keeps only a read available through a failed check and a reload', async () => {
      const view = await loseAnswer('offline');
      await userEvent.click(await unknown());
      await unknown();
      view.unmount();
      render(<Create />);
      const check = await unknown();
      vi.mocked(fetchProject).mockResolvedValue(project([issued], 5));
      vi.mocked(fetchSentBoundGifts).mockResolvedValue([sentRecord]);
      await userEvent.click(check);
      expect(await screen.findByTestId(sentPanel)).toBeVisible();
      expect(send).toHaveBeenCalledTimes(1);
      expect(deposit.pay).not.toHaveBeenCalled();
      expect(prepareStandardFunding).not.toHaveBeenCalled();
      expect(createGiftProject).not.toHaveBeenCalled();
    });
  });

  function resumeIssued(rows: unknown[]) {
    signIn(true);
    const latest = project(rows, 7);
    vi.mocked(fetchProject).mockReset().mockResolvedValue({
      ...latest, qrEvent: { ...latest.qrEvent!, presentation: { ...starter, skin: 'coral' }, note: 'Welcome' },
    });
    vi.mocked(fetchSentBoundGifts).mockResolvedValue([{ ...sentRecord, name: 'Noor', amount: '3' }]);
    render(<Create />);
  }

  it('an email replaced with a wallet shows the issued invitation, design and last-gift label', async () => {
    saved({ wallet: undefined, network: undefined, recipientName: undefined, email: 'maya@example.test' });
    resumeIssued([issued]);
    const panel = await screen.findByTestId('gift-invitation');
    expect(panel).toHaveTextContent('3 XLM in Coral');
    expect(panel).toHaveTextContent(`Noor (${shortAddress(GUEST_A)})`);
    expect(readGiftDraft(HOST)?.email).toBe('');
    await userEvent.click(within(panel).getByText('Send another gift'));
    expect(await screen.findByTestId('gift-last')).toHaveTextContent(`3 XLM to Noor (${shortAddress(GUEST_A)})`);
    expect(screen.getByTestId('gift-last')).toHaveTextContent('Coral');
  });

  it('a wallet replaced with email forgets the earlier binding, name and preview', async () => {
    saved({ username: 'Maya_2', note: 'Earlier' });
    resumeIssued([emailed]);
    expect(await screen.findByTestId('gift-sent')).toHaveTextContent('4 XLM in Coral is on its way to ari@example.test');
    expect(screen.queryByTestId('gift-confirmed-username')).toBeNull();
    expect(readGiftDraft(HOST)?.wallet).toBeUndefined();
    expect(readGiftDraft(HOST)?.note).toBe('Welcome');
    await userEvent.click(screen.getByText('Send another gift'));
    expect(await screen.findByTestId('gift-last')).toHaveTextContent('4 XLM to ari@example.test');
  });

  it('lists both kinds, with the wallet label and amount, without claiming everyone received mail', async () => {
    saved();
    resumeIssued([issued, emailed]);
    const panel = await screen.findByTestId('gift-sent');
    expect(panel).toHaveTextContent(`Noor (${shortAddress(GUEST_A)}), 3 XLM`);
    expect(panel).toHaveTextContent('ari@example.test, 4 XLM');
    expect(panel).toHaveTextContent('Coral');
    expect(panel).not.toHaveTextContent('Gift emailed');
    await userEvent.click(screen.getByText('Send another gift'));
    expect(await screen.findByTestId('gift-last')).toHaveTextContent('7 XLM to 2 recipients');
  });

  it('an issued recipient with no destination leaves only a Studio reference', async () => {
    saved({ username: 'Maya_2' });
    resumeIssued([{ ...emailed, email: '' }]);
    const panel = await screen.findByTestId('gift-sent');
    // Who sent it from where is not known here: this page may have sent it and lost the answer.
    expect(panel).toHaveTextContent('This gift was sent. Its details are in Studio.');
    expect(panel).not.toHaveTextContent(/Maya|emailed|XLM|collect/i);
    expect(screen.getByTestId('gift-studio-link')).toHaveAttribute('href', '/studio/projects/proj_gift');
    await userEvent.click(screen.getByText('Send another gift'));
    expect(await screen.findByTestId('gift-last')).toHaveTextContent('Your last gift was sent. See Studio projects.');
    expect(screen.getByTestId('gift-last')).not.toHaveTextContent(/Maya|XLM/);
  });

  it('after a reload continues the same gift to the same wallet, whatever the settings say now', async () => {
    signIn(false); // the cached answer flipped, or the server switched creation off meanwhile
    saved();
    vi.mocked(fetchProject).mockReset().mockResolvedValue(project([boundRow('draft')], 5));
    const user = userEvent.setup();
    render(<Create />);
    expect(await screen.findByTestId('gift-progress')).toHaveTextContent(`Sending 5 XLM to ${MAYA} (${shortAddress(GUEST_A)})`);
    await user.click(screen.getByTestId('gift-continue'));
    await waitFor(() => expect(sendBoundGifts).toHaveBeenCalledWith('proj_gift', [{ email: '', amountAtomic: '50000000', wallet: GUEST_A, network: NETWORK }], { note: expect.any(String), senderName: expect.any(String), presentation: expect.objectContaining({ skin: expect.any(String) }) }, 60));
    expect(createGiftProject).not.toHaveBeenCalled();
    expect(addBoundRecipients).not.toHaveBeenCalled();
    expect(sendStandardGifts).not.toHaveBeenCalled();
  });

  it('a reload after the send answer was lost shows the same gift as created, and sends nothing again', async () => {
    signIn(false);
    saved();
    vi.mocked(fetchProject).mockReset().mockResolvedValue(project([boundRow('issued')], 5));
    render(<Create />);
    expect(await screen.findByTestId('gift-invitation')).toHaveTextContent('Invitation created');
    expect(sendBoundGifts).not.toHaveBeenCalled();
    expect(createGiftProject).not.toHaveBeenCalled();
    expect(deposit.pay).not.toHaveBeenCalled();
  });

  // Hands-on review D1 (c): a gift that was paid for and then refused must not be a dead end.
  const NOT_THERE = 'This wallet does not exist on Stellar yet, and a new wallet needs at least 3 XLM to open. Send at least 3 XLM, or ask the recipient to use a wallet that has already received XLM.';
  /** The server's funding after the whole payment was taken back in Studio: recorded, returned, and due again. */
  const takenBack = () => {
    const funding = makeFunding({ required: 5, funded: 5, refunded: 5 });
    return { ...funding, shortfallAtomic: '50000000', availableAtomic: '0', isFullyFunded: false, deposit: funding.deposit && { ...funding.deposit, amountDueAtomic: '50000000' } };
  };

  it('a changed recipient does not make requested money available again', async () => {
    signIn(true);
    saved();
    vi.mocked(fetchProject).mockReset().mockResolvedValue({ ...project([{ ...emailed, status: 'draft', gift: null }]), funding: takenBack() });
    render(<Create />);
    const changed = await screen.findByTestId('gift-changed');
    expect(changed).toHaveTextContent('ari@example.test');
    expect(changed).not.toHaveTextContent(/already paid stays|Nothing was paid/);
    expect(changed).not.toHaveTextContent(/no (further )?payment is recorded|payment you approved/i);
    expect(changed).toHaveTextContent('A refund of 5 XLM was requested.');
    expect(screen.getByTestId('gift-start-new')).toBeVisible();
  });

  it('D1: a paid gift the server refuses to send says where the money is and offers the two ways on, before and after Try again and after a reload', async () => {
    signIn(true);
    saved();
    vi.mocked(fetchProject).mockReset().mockResolvedValue(project([boundRow('draft')], 5));
    vi.mocked(sendBoundGifts).mockReset().mockRejectedValue(new ApiError({ message: NOT_THERE, status: 400, code: 'wallet_not_activated' }));
    const user = userEvent.setup();
    const view = render(<Create />);
    const said = 'The 5 XLM you paid is with this gift in Studio. It was not sent and is not held for anyone. Finish this gift in Studio, where you can change it or take the money back, or start a new gift: this one stays in Studio.';
    // As a reload shows it: paid, not sent.
    expect(await screen.findByTestId('gift-paid-unsent')).toHaveTextContent(said);
    expect(screen.getByTestId('gift-paid-studio')).toHaveAttribute('href', '/studio/projects/proj_gift');
    expect(screen.getByTestId('gift-start-new')).toBeVisible();
    // The send is refused: the server's words, the same notice, the same two ways on.
    await user.click(screen.getByTestId('gift-continue'));
    expect(await screen.findByTestId('gift-error')).toHaveTextContent(NOT_THERE);
    expect(screen.getByTestId('gift-continue')).toHaveTextContent('Try again');
    expect(screen.getByTestId('gift-paid-unsent')).toHaveTextContent(said);
    expect(screen.getByTestId('gift-paid-studio')).toHaveTextContent('Finish this gift in Studio');
    // The old sentence promised that the gift could be finished here; it is replaced, not repeated.
    expect(screen.getByTestId('gift-progress')).not.toHaveTextContent('Nothing is lost if you stop here');
    expect(deposit.pay).not.toHaveBeenCalled();
    // After a reload: the same.
    view.unmount();
    render(<Create />);
    expect(await screen.findByTestId('gift-paid-unsent')).toHaveTextContent(said);
    // Start a new gift: the form is back, and the paid gift is left alone (nothing is deleted or sent).
    await user.click(screen.getByTestId('gift-start-new'));
    expect(await screen.findByTestId('gift-send')).toBeVisible();
    expect(readGiftDraft(HOST)).toBeNull();
    expect(sendBoundGifts).toHaveBeenCalledTimes(1);
    expect(deposit.pay).not.toHaveBeenCalled();
  });

  it('D1: while a payment for it is still being checked, a new gift is not offered (the same rule as elsewhere)', async () => {
    signIn(true);
    saved();
    storePendingDeposit('proj_gift', { hash: 'a'.repeat(64), validUntil: Date.now() + 60_000 });
    vi.mocked(fetchProject).mockReset().mockResolvedValue(project([boundRow('draft')], 5));
    render(<Create />);
    expect(await screen.findByTestId('gift-paid-unsent')).toHaveTextContent('The 5 XLM you paid is with this gift in Studio.');
    expect(screen.getByTestId('gift-paid-studio')).toBeVisible();
    expect(screen.queryByTestId('gift-start-new')).toBeNull();
    storePendingDeposit('proj_gift', null);
  });

  it('D1: after the money was taken back in Studio, the front page says so and does not offer to pay for the gift again', async () => {
    signIn(true);
    saved();
    vi.mocked(fetchProject).mockReset().mockResolvedValue({ ...project([boundRow('draft')], 5), funding: takenBack() } as unknown as ProjectDetail);
    const user = userEvent.setup();
    render(<Create />);
    expect(await screen.findByTestId('gift-taken-back')).toHaveTextContent(
      'A refund of 5 XLM was requested. Nothing was sent.',
    );
    expect(screen.queryByTestId('gift-pay-step')).toBeNull();
    expect(screen.getByTestId('gift-progress')).not.toHaveTextContent(/approve/i);
    expect(screen.getByTestId('gift-step-1')).toHaveTextContent('Refund requested');
    expect(screen.queryByTestId('gift-step-2'), 'no step of sending while the money goes back').toBeNull();
    expect(screen.getByTestId('gift-progress')).not.toHaveTextContent(/invitation created|emailed/i);
    expect(screen.queryByTestId('gift-continue')).toBeNull();
    expect(screen.getByTestId('gift-paid-studio')).toHaveAttribute('href', '/studio/projects/proj_gift');
    await user.click(screen.getByTestId('gift-start-new'));
    expect(await screen.findByTestId('gift-send')).toBeVisible();
    expect(deposit.pay).not.toHaveBeenCalled();
    expect(sendBoundGifts).not.toHaveBeenCalled();
  });

  it.each([
    ['queued', 'The refund of 5 XLM is on its way.'],
    ['submitted', 'The refund of 5 XLM is on its way.'],
    ['confirmed', 'The refund of 5 XLM was confirmed on Stellar.'],
    ['failed', 'The refund of 5 XLM failed. Use Try again in Studio.'],
  ] as const)('reads the refund payout on the front page when it is %s', async (status, text) => {
    signIn(true);
    saved();
    vi.mocked(fetchProject).mockReset().mockResolvedValue({ ...project([boundRow('draft')]), funding: takenBack() });
    vi.mocked(fetchPayouts).mockResolvedValue([makePayout({ kind: 'REFUND', amountAtomic: '50000000', status })]);
    render(<Create />);
    await waitFor(() => expect(screen.getByTestId('gift-taken-back')).toHaveTextContent(text));
    expect(fetchPayouts).toHaveBeenCalledWith('proj_gift');
  });

  it('on the local simulation the confirmed refund is said to be there, not on Stellar', async () => {
    signIn(true, { network: 'simulated' });
    saved();
    vi.mocked(fetchProject).mockReset().mockResolvedValue({ ...project([boundRow('draft')]), funding: takenBack() });
    vi.mocked(fetchPayouts).mockResolvedValue([confirmedPayout({ kind: 'REFUND', amountAtomic: '50000000', explorerUrl: null })]);
    render(<Create />);
    await waitFor(() => expect(screen.getByTestId('gift-taken-back')).toHaveTextContent('The refund of 5 XLM was confirmed on the local simulation. Nothing was sent.'));
    expect(screen.getByTestId('gift-taken-back')).not.toHaveTextContent('Stellar');
  });

  it('a new partial deposit after a refund shows the remainder due', async () => {
    signIn(true);
    saved();
    const funding = { ...takenBack(), fundedAtomic: '70000000', availableAtomic: '20000000', shortfallAtomic: '30000000', deposit: null };
    vi.mocked(fetchProject).mockReset().mockResolvedValue({ ...project([boundRow('draft')]), funding });
    render(<Create />);
    expect(await screen.findByTestId('gift-pay-step')).toBeVisible();
    expect(screen.getByTestId('gift-step-1')).toHaveTextContent('remaining 3 XLM');
    expect(screen.queryByTestId('gift-taken-back')).toBeNull();
  });

  it('an emailed gift with the whole payment requested back can be left in Studio', async () => {
    signIn(true);
    saved({ wallet: undefined, network: undefined, recipientName: undefined, email: 'maya@example.test' });
    const emailed = { id: 'rec_0', name: 'maya@example.test', email: 'maya@example.test', amount: '5', status: 'draft', wallet: null, gift: null };
    vi.mocked(fetchProject).mockReset().mockResolvedValue({ ...project([emailed], 5), funding: takenBack() } as unknown as ProjectDetail);
    render(<Create />);
    expect(await screen.findByTestId('gift-taken-back')).toHaveTextContent('A refund of 5 XLM was requested.');
    expect(screen.queryByTestId('gift-pay-step')).toBeNull();
    expect(screen.getByTestId('gift-progress')).not.toHaveTextContent(/approve/i);
    expect(screen.getByTestId('gift-paid-studio')).toHaveAttribute('href', '/studio/projects/proj_gift');
    await userEvent.click(screen.getByTestId('gift-start-new'));
    expect(await screen.findByTestId('gift-send')).toBeVisible();
    expect(deposit.pay).not.toHaveBeenCalled();
  });

  it('coming back after it was created shows a fresh form and names the last gift by its wallet, never a blank', async () => {
    signIn(true);
    saved({ sent: { expiresAt: EXPIRES } });
    render(<Create />);
    const last = await screen.findByTestId('gift-last');
    expect(last).toHaveTextContent(`Your last gift, 5 XLM to ${MAYA} (${shortAddress(GUEST_A)}), is under Studio projects.`);
    expect(screen.queryByTestId('gift-invitation')).toBeNull();
  });
});

describe('confirmed usernames on the front page', () => {
  const lookup = 'POST /api/names/lookup';
  const match = { wallet: GUEST_A, network: NETWORK, name: 'Maya_2' };
  const binding = { wallet: GUEST_A, network: NETWORK, username: match.name };
  async function ready(hidden = false) {
    // A refused preview leaves the one-shot empty-project answer unused.
    vi.mocked(fetchProject).mockReset().mockResolvedValueOnce(project([])).mockResolvedValue(project([{ ...boundRow('draft'), amount: '3' }]));
    // The gift below is of 3 XLM, and the server prepares the recipients' own total.
    vi.mocked(prepareStandardFunding).mockResolvedValue({ funding: makeFunding({ required: 3, funded: 0 }), totalAtomic: '30000000', recipients: 1 });
    vi.mocked(fetchFunding).mockResolvedValue(makeFunding({ required: 3, funded: 3 }));
    signInIdentity();
    mockApi({
      'GET /api/aura': { body: makeAura(0) },
      [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true, verifiedNames: true } },
      [lookup]: [{ body: match }, hidden ? { status: 404, body: { error: 'no_match' } } : { body: match }],
    });
    const user = userEvent.setup();
    const view = render(<Create />);
    await writeWalletGift(user, '', 'Maya');
    await user.clear(screen.getByTestId('gift-amount'));
    await user.type(screen.getByTestId('gift-amount'), '3');
    await user.click(await screen.findByTestId('gift-use-username'));
    await put(user, 'gift-username', 'maya_2');
    await user.click(screen.getByTestId('gift-lookup'));
    expect(await screen.findByTestId('name-confirmation')).toHaveTextContent(GUEST_A);
    await user.click(screen.getByTestId('gift-send'));
    expect(screen.getByTestId('bound-confirm-verified-name')).toHaveTextContent(match.name);
    expect(screen.getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
    expect(screen.getByTestId('bound-confirm-network')).toHaveTextContent('Stellar Testnet');
    expect(createGiftProject).not.toHaveBeenCalled();
    expect(readGiftDraft(HOST)).toBeNull();
    return { user, view };
  }

  it.each([
    [true, 'It starts with G and is 56 characters long. For a username, choose “Use a username” above.'],
    [false, 'It starts with G and is 56 characters long.'],
  ])('a username typed as the address is told where it belongs, where usernames are on: %s (walk round, 4.11)', async (verifiedNames, end) => {
    signInIdentity();
    mockApi({ 'GET /api/aura': { body: makeAura(0) }, [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true, verifiedNames } } });
    const user = userEvent.setup();
    render(<Create />);
    await writeWalletGift(user, 'maya_2');
    const field = screen.getByTestId('gift-wallet');
    await waitFor(() => expect(document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(new RegExp(`${end}$`)));
    await user.clear(field);
    await put(user, 'gift-wallet', GUEST_A.slice(0, 30)); // an address being typed is not a username
    expect(document.getElementById(field.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(/56 characters long\.$/);
  });

  it('until the name is looked up Send cannot be pressed, and the reason stands directly above it', async () => {
    signInIdentity();
    mockApi({
      'GET /api/aura': { body: makeAura(0) },
      [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true, verifiedNames: true } },
      [lookup]: { body: match },
    });
    const user = userEvent.setup();
    render(<Create />);
    await writeWalletGift(user, '', 'Maya');
    expect(screen.queryByTestId('gift-send-why')).toBeNull();
    await user.click(await screen.findByTestId('gift-use-username'));
    await put(user, 'gift-username', 'maya_2');
    const send = screen.getByTestId('gift-send');
    expect(send).toBeDisabled();
    const why = screen.getByTestId('gift-send-why');
    expect(why).toHaveTextContent('Look up the username above before you send this gift.');
    expect(send.closest('.nv-actions')?.previousElementSibling).toBe(why);
    await user.click(screen.getByTestId('gift-lookup'));
    await waitFor(() => expect(send).toBeEnabled());
    expect(screen.queryByTestId('gift-send-why')).toBeNull();
  });

  it('Send with a username that is the sender\'s own wallet goes to the username', async () => {
    signInIdentity();
    mockApi({
      'GET /api/aura': { body: makeAura(0) },
      [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true, verifiedNames: true } },
      [lookup]: { body: { ...match, wallet: HOST } },
    });
    const user = userEvent.setup();
    render(<Create />);
    await writeWalletGift(user, '', 'Maya');
    await user.click(await screen.findByTestId('gift-use-username'));
    await put(user, 'gift-username', 'maya_2');
    await user.click(screen.getByTestId('gift-lookup'));
    await waitFor(() => expect(screen.getByTestId('gift-send')).toBeEnabled());
    await user.click(screen.getByTestId('gift-send'));
    expect(screen.getByRole('alert')).toHaveTextContent('A gift cannot be sent to your own wallet.');
    expect(screen.getByTestId('gift-username')).toHaveFocus();
    expect(createGiftProject).not.toHaveBeenCalled();
  });

  it('B-2 refuses a hidden name before creating a project and keeps the typed spelling', async () => {
    const { user } = await ready(true);
    await user.click(screen.getByTestId('bound-confirm-send'));
    expect(await screen.findByTestId('gift-username')).toHaveValue('maya_2');
    expect(screen.getByRole('alert')).toHaveTextContent('No match.');
    expect(createGiftProject).not.toHaveBeenCalled();
    expect(addBoundRecipients).not.toHaveBeenCalled();
    expect(deposit.pay).not.toHaveBeenCalled();
  });

  it('B-1 double confirmation and reload after a lost send answer keep one project, payment and username', async () => {
    const { user, view } = await ready();
    vi.mocked(fetchProject).mockResolvedValue(project([{ ...boundRow('draft'), amount: '3' }]));
    vi.mocked(prepareStandardFunding).mockResolvedValue({ funding: makeFunding({ required: 3, funded: 0 }), totalAtomic: '30000000', recipients: 1 });
    vi.mocked(fetchFunding).mockResolvedValue(makeFunding({ required: 3, funded: 3 }));
    vi.mocked(sendBoundGifts).mockImplementationOnce(async () => {
      vi.mocked(fetchProject).mockRejectedValue(new Error('Offline'));
      vi.mocked(fetchSentBoundGifts).mockRejectedValue(new Error('Offline'));
      throw new Error('Answer lost');
    });
    await user.dblClick(screen.getByTestId('bound-confirm-send'));
    expect(screen.queryByTestId('gift-paid-unsent')).toBeNull();
    expect(await screen.findByTestId('gift-send-unknown')).toBeVisible();
    expect(readGiftDraft(HOST)).toMatchObject({ ...binding, projectId: 'proj_gift' });
    expect(addBoundRecipients).toHaveBeenCalledWith('proj_gift', [{ ...binding, amount: '3', name: 'Maya' }]);
    expect(sendBoundGifts).toHaveBeenCalledWith('proj_gift', [{ ...binding, amountAtomic: '30000000', email: '' }], { note: expect.any(String), senderName: expect.any(String), presentation: expect.objectContaining({ skin: expect.any(String) }) }, 10080);
    view.unmount();
    vi.mocked(fetchSentBoundGifts).mockResolvedValue([{ ...sentRecord, amount: '3' }]);
    vi.mocked(fetchProject).mockResolvedValue(project([{ ...boundRow('issued'), amount: '3' }], 3));
    render(<Create />);
    expect(await screen.findByTestId('gift-invitation')).toBeVisible();
    expect(sendBoundGifts).toHaveBeenCalledTimes(1);
    expect(createGiftProject).toHaveBeenCalledTimes(1);
    expect(deposit.pay).toHaveBeenCalledTimes(1);
  });

  it('"Send another gift" forgets the wallet, the name and the username looked up for the last one (S32)', async () => {
    const { user } = await ready();
    vi.mocked(prepareStandardFunding).mockResolvedValue({ funding: makeFunding({ required: 3, funded: 0 }), totalAtomic: '30000000', recipients: 1 });
    vi.mocked(fetchFunding).mockResolvedValue(makeFunding({ required: 3, funded: 3 }));
    await user.click(screen.getByTestId('bound-confirm-send'));
    await user.click(await screen.findByRole('button', { name: 'Send another gift' }));
    await user.click(await screen.findByTestId('gift-send'));
    expect(screen.queryByTestId('bound-confirm'), 'the review of the last wallet must not open again').toBeNull();
    await user.selectOptions(screen.getByTestId('gift-delivery'), 'wallet');
    expect(screen.queryByTestId('name-confirmation')).toBeNull();
    expect(screen.queryByTestId('gift-username')).toBeNull();
    expect(screen.getByTestId('gift-wallet')).toHaveValue('');
    expect(screen.getByTestId('gift-recipient-name')).toHaveValue('');
    expect(createGiftProject).toHaveBeenCalledTimes(1);
  });

  it('B-2 retains the input if visibility changes during the server add and asks for review again', async () => {
    const { user } = await ready();
    // The background project refresh also sees the empty list after a refused add.
    vi.mocked(fetchProject).mockResolvedValue(project([]));
    vi.mocked(addBoundRecipients).mockRejectedValueOnce(new ApiError({ code: 'username_changed', status: 409, message: 'Look it up again.' }));
    await user.click(screen.getByTestId('bound-confirm-send'));
    expect(await screen.findByTestId('gift-username')).toHaveValue('maya_2');
    expect(screen.queryByTestId('name-confirmation')).toBeNull();
    await user.click(screen.getByTestId('gift-lookup'));
    await screen.findByTestId('name-confirmation');
    await user.click(screen.getByTestId('gift-continue'));
    expect(screen.getByTestId('bound-confirm-verified-name')).toHaveTextContent('Maya_2');
    expect(addBoundRecipients).toHaveBeenCalledTimes(1);
    expect(prepareStandardFunding).not.toHaveBeenCalled();
    expect(deposit.pay).not.toHaveBeenCalled();
  });

  it('explains the hourly limit and lets the sender review the same address without the name', async () => {
    const { user } = await ready();
    vi.mocked(fetchProject).mockResolvedValue(project([]));
    const failure = await errorFromResponse(Response.json(
      { error: 'username_wallet_limit', retryAfterSeconds: 661 }, { status: 429 },
    ));
    vi.mocked(addBoundRecipients).mockRejectedValueOnce(failure);
    await user.click(screen.getByTestId('bound-confirm-send'));
    expect(await screen.findByTestId('gift-error')).toHaveTextContent(
      'NovaGift has checked 120 usernames for your wallet in the last hour, the most for one wallet. Nothing was added. Try again in 12 minutes, or add the recipient by wallet address.',
    );
    expect(deposit.pay).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('gift-review-address'));
    expect(screen.getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
    expect(screen.queryByTestId('bound-confirm-verified-name')).toBeNull();
    await user.click(screen.getByTestId('bound-confirm-send'));
    expect(await screen.findByTestId('gift-invitation')).toBeVisible();
    expect(addBoundRecipients).toHaveBeenLastCalledWith('proj_gift', [
      { name: 'Maya', wallet: GUEST_A, network: NETWORK, amount: '3' },
    ]);
    expect(createGiftProject).toHaveBeenCalledTimes(1);
  });

  it.each(['username_not_verified', 'sole_signer_required'])('A-4 reviews the same address after the refusal %s: the username is never tried again', async code => {
    const { user } = await ready();
    vi.mocked(fetchProject).mockResolvedValue(project([]));
    vi.mocked(addBoundRecipients).mockRejectedValueOnce(new ApiError({ code, status: 409, message: 'The server says why.' }));
    await user.click(screen.getByTestId('bound-confirm-send'));
    expect(await screen.findByTestId('gift-error')).toHaveTextContent('The server says why.');
    expect(screen.queryByTestId('gift-lookup')).toBeNull();
    await user.click(await screen.findByTestId('gift-continue'));
    expect(screen.getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
    expect(screen.queryByTestId('bound-confirm-verified-name')).toBeNull();
    await user.click(screen.getByTestId('bound-confirm-send'));
    expect(await screen.findByTestId('gift-invitation')).toBeVisible();
    expect(vi.mocked(addBoundRecipients).mock.lastCall![1][0]).not.toHaveProperty('username');
  });

  it.each(['cached', 'reloaded'])('reviews the address after an add refusal with usernames off (%s settings)', async settings => {
    const { user, view } = await ready();
    vi.mocked(fetchProject).mockResolvedValue(project([]));
    vi.mocked(addBoundRecipients).mockRejectedValueOnce(new ApiError({
      code: settings === 'cached' ? 'usernames_disabled' : 'username_changed', status: 403, message: 'Look it up again.',
    }));
    await user.click(screen.getByTestId('bound-confirm-send'));
    await screen.findByTestId('gift-error');
    if (settings === 'reloaded') {
      view.unmount();
      signIn(true);
      render(<Create />);
    }
    const retry = await screen.findByTestId('gift-continue');
    await waitFor(() => expect(retry).toBeEnabled());
    await user.click(retry);
    expect(screen.getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
    expect(screen.getByTestId('bound-confirm-network')).toHaveTextContent('Stellar Testnet');
    expect(screen.queryByTestId('bound-confirm-verified-name')).toBeNull();
    expect(addBoundRecipients).toHaveBeenCalledTimes(1);
    expect(deposit.pay).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('bound-confirm-send'));
    expect(await screen.findByTestId('gift-invitation')).toBeVisible();
    expect(addBoundRecipients).toHaveBeenLastCalledWith('proj_gift', [
      { name: 'Maya', wallet: GUEST_A, network: NETWORK, amount: '3' },
    ]);
    expect(vi.mocked(sendBoundGifts).mock.calls[0][1][0]).not.toHaveProperty('username');
    expect(createGiftProject).toHaveBeenCalledTimes(1);
    expect(deposit.pay).toHaveBeenCalledTimes(1);
  });

  it('explains when wallet gifts are unavailable after a refused addition', async () => {
    signIn(false);
    saveGiftDraft({ ...binding, amount: '5', email: '', senderName: 'Jules', note: '', presentation: starter, owner: HOST,
      usernameRefused: 'add', projectId: 'proj_gift', idempotencyKey: 'gift-saved-key', expiresInMinutes: 60 });
    render(<Create />);
    expect(await screen.findByTestId('gift-continue')).toBeDisabled();
    expect(screen.getByText(/Wallet gifts are unavailable/)).toBeVisible();
    expect(screen.getByTestId('gift-start-over')).toBeEnabled();
    expect(deposit.pay).not.toHaveBeenCalled();
  });

  it('a small gift that is already paid is reviewed without the promise that nothing is paid yet (review W4)', async () => {
    signIn(true);
    saveGiftDraft({ ...binding, amount: '2', email: '', senderName: 'Jules', note: '', presentation: starter, owner: HOST,
      usernameRefused: 'send', projectId: 'proj_gift', idempotencyKey: 'gift-saved-key', expiresInMinutes: 60 });
    vi.mocked(fetchProject).mockReset().mockResolvedValue({ ...project([{ ...boundRow('draft'), amount: '2' }]), funding: makeFunding({ required: 2, funded: 2 }) });
    render(<Create />);
    await userEvent.click(await screen.findByTestId('gift-review-address'));
    const caution = screen.getByTestId('bound-confirm-caution');
    expect(caution).toHaveTextContent('A gift under 3 XLM cannot open a new wallet on Stellar.');
    expect(caution).toHaveTextContent('what you paid stays in this project');
    expect(caution).not.toHaveTextContent(/before anything is paid/i);
  });

  it('a paid gift that cannot be read after a reload says so, asks for no payment, and the next try brings back the way on', async () => {
    signIn(true);
    saveGiftDraft({ ...binding, amount: '5', email: '', senderName: 'Jules', note: '', presentation: starter, owner: HOST,
      projectId: 'proj_gift', idempotencyKey: 'gift-saved-key', expiresInMinutes: 60, usernameRefused: 'send' });
    vi.mocked(fetchProject).mockReset()
      .mockRejectedValueOnce(new ApiError({ message: 'Could not reach NovaGift. Check your connection and try again.', isNetworkError: true }))
      .mockResolvedValue(project([boundRow('draft')], 5));
    vi.mocked(sendBoundGifts).mockRejectedValueOnce(new ApiError({ code: 'username_changed', status: 409, message: 'Check the wallet again.' }));
    const user = userEvent.setup();
    render(<Create />);
    expect(await screen.findByTestId('gift-error')).toHaveTextContent('Could not reach NovaGift. Check your connection and try again.');
    expect(screen.getByTestId('gift-step-1')).toHaveTextContent('unless it is already paid');
    expect(screen.getByTestId('gift-progress')).not.toHaveTextContent(/approve/i);
    expect(screen.getByTestId('gift-continue')).toHaveTextContent('Try again');
    await user.click(screen.getByTestId('gift-continue'));
    expect(await screen.findByTestId('gift-review-address')).toBeVisible();
    expect(screen.getByTestId('gift-paid-unsent')).toBeVisible();
    expect(deposit.pay).not.toHaveBeenCalled();
    expect(createGiftProject).not.toHaveBeenCalled();
  });

  it('Try again on a paid gift asks for no payment while it is being read (review S3)', async () => {
    signIn(true);
    saveGiftDraft({ ...binding, amount: '5', email: '', senderName: 'Jules', note: '', presentation: starter, owner: HOST,
      projectId: 'proj_gift', idempotencyKey: 'gift-saved-key', expiresInMinutes: 60 });
    let read!: (project: ProjectDetail) => void;
    vi.mocked(fetchProject).mockReset()
      .mockRejectedValueOnce(new ApiError({ message: 'Could not reach NovaGift. Check your connection and try again.', isNetworkError: true }))
      .mockReturnValueOnce(new Promise((done) => (read = done)));
    let sent!: () => void;
    vi.mocked(sendBoundGifts).mockReturnValueOnce(new Promise((done) => (sent = () => done({ sent: 1, expiresAt: EXPIRES, funding: makeFunding({ required: 5, funded: 5 }) }))));
    const user = userEvent.setup();
    render(<Create />);
    await screen.findByTestId('gift-error');
    await user.click(screen.getByTestId('gift-continue'));
    const step = screen.getByTestId('gift-step-1');
    expect(step).toHaveTextContent('checking whether 5 XLM is already paid');
    expect(screen.getByTestId('gift-progress')).not.toHaveTextContent(/approve/i);
    await act(async () => read(project([boundRow('draft')], 5)));
    await waitFor(() => expect(sendBoundGifts).toHaveBeenCalledTimes(1));
    expect(readGiftDraft(HOST)?.sendPending).toBe(true);
    await act(async () => sent());
    expect(await screen.findByTestId('gift-invitation')).toBeVisible();
    expect(deposit.pay).not.toHaveBeenCalled();
  });

  it('after rollback confirms the same address again without a name or another payment', async () => {
    signIn(false);
    saveGiftDraft({ ...binding, amount: '5', email: '', senderName: 'Jules', note: '', presentation: starter, owner: HOST,
      projectId: 'proj_gift', idempotencyKey: 'gift-saved-key', expiresInMinutes: 60 });
    vi.mocked(fetchProject).mockReset().mockResolvedValue(project([boundRow('draft')], 5));
    vi.mocked(sendBoundGifts).mockRejectedValueOnce(new ApiError({ code: 'username_changed', status: 409, message: 'Check the wallet again.' }));
    const user = userEvent.setup();
    render(<Create />);
    await user.click(await screen.findByTestId('gift-continue'));
    expect(await screen.findByTestId('gift-paid-unsent')).toBeVisible();
    await user.click(await screen.findByTestId('gift-review-address'));
    expect(screen.queryByTestId('bound-confirm-verified-name')).toBeNull();
    expect(screen.getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
    expect(sendBoundGifts).toHaveBeenCalledTimes(1);
    await user.dblClick(screen.getByTestId('bound-confirm-send'));
    expect(await screen.findByTestId('gift-invitation')).toBeVisible();
    expect(sendBoundGifts).toHaveBeenLastCalledWith('proj_gift', [
      { wallet: GUEST_A, network: NETWORK, email: '', amountAtomic: '50000000', walletOnly: true },
    ], { note: expect.any(String), senderName: expect.any(String), presentation: expect.objectContaining({ skin: expect.any(String) }) }, 60);
    expect(readGiftDraft(HOST)?.username).toBeUndefined();
    expect(deposit.pay).not.toHaveBeenCalled();
    expect(createGiftProject).not.toHaveBeenCalled();
  });
});
