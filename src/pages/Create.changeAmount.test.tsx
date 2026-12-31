import { signInIdentity } from '@/test/identityFixture';
/**
 * More than the wallet holds (walk round, 1.6): the form remarks it while the amount is typed, and a payment that the
 * server refused for too little XLM leads back to the form with everything typed. The way back is the server's word: it
 * looks for a payment on the ledger and removes the gift first, and while it refuses the gift stays as it is.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { GUEST_A, HOST, makeFunding, mockApi, SETTINGS_KEY, TEST_SETTINGS, TX_HASH } from '@/test/apiMocks';
import { fakeSessionToken, makeAura } from '@/test/auraFixture';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { readGiftDraft, saveGiftDraft, type GiftDraft } from '@/lib/giftDraft';
import { storePendingDeposit } from '@/components/studio/pendingDeposit';
import { resetNewWalletMinimum } from '@/lib/newWalletMinimum';
import { starter } from '@/components/gift/useDesign';
import { useWalletStore } from '@/stores/useWalletStore';
import { ApiError } from '@/lib/api/errors';
import { createGiftProject, deleteGiftProject } from '@/api/gift.api';
import { fetchProject, type ProjectDetail } from '@/api/projects.api';
import { addRecipients } from '@/api/recipients.api';
import { prepareStandardFunding, sendStandardGifts } from '@/api/standard.api';
import { Create } from './Create';

vi.mock('@/hooks/useStudioAuthBootstrap', () => ({ useStudioAuthBootstrap: () => ({}) }));
vi.mock('@/api/gift.api', () => ({ createGiftProject: vi.fn(), deleteGiftProject: vi.fn() }));
vi.mock('@/api/projects.api', () => ({ fetchProject: vi.fn() }));
vi.mock('@/api/recipients.api', () => ({ addRecipients: vi.fn() }));
vi.mock('@/api/standard.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/standard.api')>()),
  prepareStandardFunding: vi.fn(),
  sendStandardGifts: vi.fn(),
}));
// The deposit hook is tested with Studio funding; here it stands for "the server refused to prepare the payment".
const deposit = vi.hoisted(() => ({ error: null as string | null, pay: vi.fn() }));
vi.mock('@/components/studio/useEventDeposit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/studio/useEventDeposit')>()),
  useEventDeposit: () => ({ stage: 'idle', error: deposit.error, notice: null, pending: null, unresolved: false, ended: false, payWithWallet: deposit.pay }),
}));

const NOT_ENOUGH = "Your wallet's account does not hold enough XLM for this payment, so your wallet was not asked. It needs 99999.00001 XLM to spend (the amount and the network fee), beyond the minimum that Stellar makes every account keep. Add XLM to it and press again.";
const project = (over: object = {}) =>
  ({ id: 'proj_gift', ownerWallet: HOST, funding: null, recipients: [{ id: 'rec_0', email: 'bob@example.test', amount: '99999', status: 'draft', gift: null }], ...over }) as unknown as ProjectDetail;
const refusal = (reason: string) => new ApiError({ message: 'Kept', status: 409, code: 'project_not_deletable', details: { reason } });
const throttled = () => new ApiError({ message: 'Later', status: 429, code: 'scan_throttled', details: { retryAfterSeconds: 9 } });

function signIn(routes: Parameters<typeof mockApi>[0] = {}) {
  useWalletStore.setState({ connected: true, publicKey: HOST });
  setSessionToken(fakeSessionToken(HOST));
  return mockApi({ 'GET /api/aura': { body: makeAura(0) }, ...routes });
}
const holding = (xlm: string) => ({ [`GET /api/wallet/balances/${HOST}`]: { body: { ok: true, account: HOST, xlm, balances: [{ code: 'XLM', issuer: null, balance: xlm }] } } });
const at = (id: string) => screen.getByTestId(id);

/** The gift is written, and its payment is refused: the page shows the server's reason. */
async function tooMuch(user: ReturnType<typeof userEvent.setup>) {
  render(<Create />);
  await user.clear(at('gift-amount'));
  await user.type(at('gift-amount'), '99999');
  await user.type(at('gift-email'), 'bob@example.test');
  await user.type(at('gift-sender-name'), 'Jules');
  await user.type(at('gift-note'), 'Well done');
  await user.selectOptions(screen.getByLabelText('Link expires in'), '1440');
  await user.click(at('gift-send'));
  expect(await screen.findByTestId('gift-pay-error')).toHaveTextContent('does not hold enough XLM');
}

/** The page is loaded again with the gift saved: the payment step comes with the sender's own press. */
async function resumed(user: ReturnType<typeof userEvent.setup>) {
  render(<Create />);
  await user.click(await screen.findByTestId('gift-continue'));
  expect(await screen.findByTestId('gift-pay-error')).toBeVisible();
}

beforeEach(() => {
  deposit.error = NOT_ENOUGH;
  vi.mocked(createGiftProject).mockResolvedValue({ id: 'proj_gift', ownerWallet: HOST });
  vi.mocked(fetchProject).mockReset().mockResolvedValueOnce(project({ recipients: [] })).mockResolvedValue(project());
  vi.mocked(addRecipients).mockResolvedValue({ created: 1 });
  vi.mocked(prepareStandardFunding).mockResolvedValue({ funding: makeFunding({ required: 99999 }), totalAtomic: '999990000000', recipients: 1 });
  vi.mocked(deleteGiftProject).mockResolvedValue({ deleted: true, projectId: 'proj_gift' });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useWalletStore.setState({ connected: false, publicKey: '' });
  clearSessionToken();
  localStorage.clear();
  resetNewWalletMinimum();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('an amount above what the wallet holds', () => {
  const type = async (user: ReturnType<typeof userEvent.setup>, amount: string) => {
    await user.clear(at('gift-amount'));
    await user.type(at('gift-amount'), amount);
  };

  it('is remarked at the field, with the fee and what Stellar keeps in the account, and never names the balance', async () => {
    signIn(holding('120.0000000'));
    const user = userEvent.setup();
    render(<Create />);
    await type(user, '121');
    const remark = await screen.findByTestId('gift-balance-warning');
    expect(remark).toHaveTextContent('When it was last read, your wallet held too little for this gift and the network fee.');
    expect(at('gift-amount')).toHaveAccessibleDescription(remark.textContent!);
    expect(at('gift-amount'), 'the balance may have changed since: only the server refuses').toHaveAttribute('aria-invalid', 'false');
    expect(document.querySelector('form')).not.toHaveTextContent('120'); // the header hides it until it is asked for

    await type(user, '120'); // the whole balance: nothing is left for the fee
    expect(at('gift-balance-warning')).toHaveTextContent('held too little');
    await type(user, '119.5');
    expect(at('gift-balance-warning')).toHaveTextContent('This may be more than your wallet can pay: Stellar keeps part of its XLM in the account, usually 1 XLM or more.');
    await type(user, '118.9');
    expect(screen.queryByTestId('gift-balance-warning')).toBeNull();
    expect(at('gift-amount')).not.toHaveAccessibleDescription();
  });

  // Review 6, S2: the reading was made when the form opened, and the wallet can have been topped up since.
  it.each([
    ['the window has the focus again', () => fireEvent.focus(window)],
    ['the amount field is entered', () => { at('gift-email').focus(); at('gift-amount').focus(); }],
  ])('is read again when %s, at most once in 30 seconds', async (_when, comeBack) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const BALANCE = `GET /api/wallet/balances/${HOST}`;
    const balance = (xlm: string) => holding(xlm)[BALANCE];
    const api = signIn({ [BALANCE]: [balance('6'), balance('500')] });
    const reads = () => api.mock.calls.filter(([url]) => String(url).includes('/api/wallet/balances/')).length;
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Create />);
    await type(user, '40');
    expect(await screen.findByTestId('gift-balance-warning')).toHaveTextContent('When it was last read');
    act(() => comeBack());
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(reads(), 'read a moment ago').toBe(1);
    expect(at('gift-balance-warning')).toBeVisible();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(reads(), 'never by a timer').toBe(1);
    act(() => comeBack());
    await waitFor(() => expect(screen.queryByTestId('gift-balance-warning')).toBeNull());
    expect(reads()).toBe(2);
  });

  it('says nothing while the balance is not known, nor about something that is no amount', async () => {
    const api = signIn({ [`GET /api/wallet/balances/${HOST}`]: { status: 502, body: { ok: false, error: { code: 'UPSTREAM_ERROR' } } } });
    const user = userEvent.setup();
    render(<Create />);
    await type(user, '99999');
    await waitFor(() => expect(api.mock.calls.some(([url]) => String(url).includes('/api/wallet/balances/'))).toBe(true));
    expect(screen.queryByTestId('gift-balance-warning')).toBeNull();
    cleanup();

    signIn(holding('0.5'));
    render(<Create />);
    await type(user, '7');
    await screen.findByTestId('gift-balance-warning');
    await type(user, '7x');
    expect(screen.queryByTestId('gift-balance-warning')).toBeNull();
  });
});

describe('"Change the amount" after the server refused the payment for too little XLM', () => {
  it('asks the server to remove the gift first; then the form is back with everything typed, and the next gift has a new key', async () => {
    signIn();
    const user = userEvent.setup();
    await tooMuch(user);
    let yes!: (answer: { deleted: true; projectId: string }) => void;
    vi.mocked(deleteGiftProject).mockReturnValueOnce(new Promise((resolve) => (yes = resolve)));
    await user.click(at('gift-change-amount'));
    expect(deleteGiftProject).toHaveBeenCalledWith('proj_gift');
    expect(await screen.findByTestId('gift-status'), 'the server has not said yes').toHaveTextContent('Checking that nothing was paid for this gift…');
    expect(screen.queryByTestId('gift-amount')).toBeNull();
    expect(screen.queryByTestId('gift-pay'), 'nothing can be paid for a gift that is being removed').toBeNull();
    expect(readGiftDraft(HOST)).toMatchObject({ projectId: 'proj_gift' });

    yes({ deleted: true, projectId: 'proj_gift' });
    expect(await screen.findByTestId('gift-amount')).toHaveValue('99999');
    expect(at('gift-amount'), 'the field to change').toHaveFocus();
    expect(at('gift-email')).toHaveValue('bob@example.test');
    expect(at('gift-sender-name')).toHaveValue('Jules');
    expect(at('gift-note')).toHaveValue('Well done');
    expect(screen.getByLabelText('Link expires in')).toHaveValue('1440');
    expect(readGiftDraft(HOST)).toBeNull();

    await user.clear(at('gift-amount'));
    await user.type(at('gift-amount'), '5');
    await user.click(at('gift-send'));
    await waitFor(() => expect(createGiftProject).toHaveBeenCalledTimes(2));
    const [first, second] = vi.mocked(createGiftProject).mock.calls.map(([input]) => input.idempotencyKey);
    expect(second).not.toBe(first);
  });

  it('after a reload it fills the form from the gift itself', async () => {
    signIn();
    saveGiftDraft({ amount: '99999', email: 'bob@example.test', senderName: 'Jules', note: 'Well done', expiresInMinutes: 60, owner: HOST,
      idempotencyKey: 'gift-1', presentation: starter, projectId: 'proj_gift', recipientAdded: true });
    vi.mocked(fetchProject).mockReset().mockResolvedValue(project({ funding: makeFunding({ required: 99999 }) }));
    const user = userEvent.setup();
    await resumed(user);
    await user.click(at('gift-change-amount'));
    expect(await screen.findByTestId('gift-amount')).toHaveValue('99999');
    expect(at('gift-email')).toHaveValue('bob@example.test');
    expect(at('gift-sender-name')).toHaveValue('Jules');
    expect(at('gift-note')).toHaveValue('Well done');
    expect(screen.getByLabelText('Link expires in')).toHaveValue('60');
  });

  it.each([
    ['a payment reached the ledger', () => refusal('has_money_history'), 'A payment for it reached Stellar, so it is kept.'],
    ['a payment may still arrive', () => refusal('payment_in_progress'), 'A payment for it may still be on its way, so it was kept.'],
    ['the ledger was looked at a moment ago', throttled, 'Try again in 9 seconds.'],
  ])('the server refuses because %s: the gift stays exactly as it is, and the page says why', async (_why, refused, words) => {
    signIn();
    const user = userEvent.setup();
    await tooMuch(user);
    const before = readGiftDraft(HOST);
    vi.mocked(deleteGiftProject).mockRejectedValueOnce(refused());
    await user.click(at('gift-change-amount'));
    expect(await screen.findByTestId('gift-error')).toHaveTextContent(words);
    expect(screen.queryByTestId('gift-amount')).toBeNull();
    expect(readGiftDraft(HOST)).toEqual(before);
    expect(createGiftProject).toHaveBeenCalledTimes(1);
    expect(sendStandardGifts).not.toHaveBeenCalled();

    deposit.error = null; // the refused payment is not on the page any more; the way back still is
    await user.click(at('gift-change-amount'));
    expect(await screen.findByTestId('gift-amount')).toHaveValue('99999');
  });

  // The second reviewer of review 6: the first press removed the gift, and only the answer was lost.
  it('the answer to the removal was lost, and the next press hears that the gift is gone: it counts as removed, and the form opens', async () => {
    const answers = [() => { throw new TypeError('Failed to fetch'); }, () => ({ status: 404, body: { error: 'project_not_found', message: 'Project not found' } })];
    signIn({ 'DELETE /api/qr/projects/proj_gift': () => answers.shift()!() });
    vi.mocked(deleteGiftProject).mockImplementation((await vi.importActual<typeof import('@/api/drafts.api')>('@/api/drafts.api')).deleteDraftProject);
    const user = userEvent.setup();
    await tooMuch(user);
    await user.click(at('gift-change-amount'));
    expect(await screen.findByTestId('gift-error')).toBeVisible();
    expect(screen.queryByTestId('gift-amount')).toBeNull();
    await user.click(at('gift-change-amount'));
    expect(await screen.findByTestId('gift-amount')).toHaveValue('99999');
    expect(screen.queryByRole('button', { name: /Approve/ })).toBeNull();
    expect(readGiftDraft(HOST)).toBeNull();
  });

  // Review 6, S16: the server keeps a gift for any payment it finds, also for a part of the amount.
  it('the server found a payment for a part of it: the page says so, does not call the gift funded, and asks for the rest', async () => {
    signIn({ 'GET /api/qr/projects/proj_gift/funding': { body: { funding: makeFunding({ required: 99999, funded: 40000 }) } } });
    const user = userEvent.setup();
    await tooMuch(user);
    vi.mocked(deleteGiftProject).mockRejectedValueOnce(refusal('funded'));
    await user.click(at('gift-change-amount'));
    expect(await screen.findByTestId('gift-error')).toHaveTextContent('A payment for it was found and recorded, so it was kept.');
    expect(document.body).not.toHaveTextContent(/is funded/);
    expect(screen.getByRole('button', { name: /59,?999 XLM/ })).toBeEnabled();
  });

  it('leaving a refused gift in Studio empties the form all the same (S32)', async () => {
    signIn();
    const user = userEvent.setup();
    await tooMuch(user);
    vi.mocked(deleteGiftProject).mockRejectedValueOnce(refusal('has_money_history'));
    await user.click(at('gift-change-amount'));
    await user.click(await screen.findByTestId('gift-start-new'));
    expect(await screen.findByTestId('gift-email')).toHaveValue('');
    expect(at('gift-amount')).toHaveValue('5');
  });

  const started = (over: Partial<GiftDraft> = {}): GiftDraft => ({ amount: '99999', email: 'bob@example.test', senderName: 'Jules', note: '', expiresInMinutes: 60, owner: HOST,
    idempotencyKey: 'gift-1', presentation: starter, projectId: 'proj_gift', recipientAdded: true, ...over });

  it('is offered for no other reason, and not once something was paid or may have been', async () => {
    signIn();
    const user = userEvent.setup();
    const reads = (funding: ReturnType<typeof makeFunding>) => vi.mocked(fetchProject).mockReset().mockResolvedValue(project({ funding }));
    deposit.error = 'Your wallet declined the payment.';
    reads(makeFunding({ required: 99999 }));
    saveGiftDraft(started());
    await resumed(user);
    expect(screen.queryByTestId('gift-change-amount'), 'another reason').toBeNull();
    cleanup();

    deposit.error = NOT_ENOUGH;
    reads(makeFunding({ required: 99999, funded: 3 }));
    await resumed(user);
    expect(screen.queryByTestId('gift-change-amount'), 'part of it is paid').toBeNull();
    cleanup();

    reads(makeFunding({ required: 99999 }));
    storePendingDeposit('proj_gift', { hash: TX_HASH, validUntil: null });
    await resumed(user);
    expect(screen.queryByTestId('gift-change-amount'), 'a payment is being checked').toBeNull();
  });

  it('a gift to a wallet comes back to its own form, with its address and name', async () => {
    signIn({ [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true } } });
    const network = 'Test SDF Network ; September 2015';
    saveGiftDraft(started({ email: '', wallet: GUEST_A, network, recipientName: 'Maya (test persona)' }));
    vi.mocked(fetchProject).mockReset().mockResolvedValue(project({
      funding: makeFunding({ required: 99999 }),
      recipients: [{ id: 'rec_0', email: null, wallet: GUEST_A, boundNetwork: network, name: 'Maya (test persona)', amount: '99999', status: 'draft', gift: null }],
    }));
    const user = userEvent.setup();
    await resumed(user);
    await user.click(at('gift-change-amount'));
    expect(await screen.findByTestId('gift-wallet')).toHaveValue(GUEST_A);
    expect(at('gift-recipient-name')).toHaveValue('Maya (test persona)');
    expect(at('gift-amount')).toHaveValue('99999');
  });

  it('a gift to a username comes back with that username, to be looked up again before it can be sent', async () => {
    signIn({ [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true, verifiedNames: true } } });
    signInIdentity();
    const network = 'Test SDF Network ; September 2015';
    saveGiftDraft(started({ email: '', wallet: GUEST_A, network, username: 'Maya_2', usernameInput: 'maya_2' }));
    vi.mocked(fetchProject).mockReset().mockResolvedValue(project({
      funding: makeFunding({ required: 99999 }),
      recipients: [{ id: 'rec_0', email: null, wallet: GUEST_A, boundNetwork: network, name: 'Maya_2', amount: '99999', status: 'draft', gift: null }],
    }));
    const user = userEvent.setup();
    await resumed(user);
    await user.click(at('gift-change-amount'));
    expect(await screen.findByTestId('gift-username')).toHaveValue('maya_2');
    expect(at('gift-send-why')).toHaveTextContent('Look up the username above before you send this gift.');
    expect(at('gift-send')).toBeDisabled();
  });
});
