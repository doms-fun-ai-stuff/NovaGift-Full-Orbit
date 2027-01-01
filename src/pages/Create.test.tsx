import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { QueryClient, useQuery } from '@tanstack/react-query';
import { HOST, makeFunding, mockApi, TEST_SETTINGS } from '@/test/apiMocks';
import { fakeSessionToken, makeAura } from '@/test/auraFixture';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { readLastGift, saveGiftDraft } from '@/lib/giftDraft';
import { storePendingDeposit } from '@/components/studio/pendingDeposit';
import { resetNewWalletMinimum } from '@/lib/newWalletMinimum';
import { starter } from '@/components/gift/useDesign';
import { useWalletStore } from '@/stores/useWalletStore';
import { watchWalletScope } from '@/lib/walletScope';
import { ApiError } from '@/lib/api/errors';
import { CONSENT_STORAGE_KEY, CONSENT_VERSION } from '@/contexts/ConsentContext.helpers';
import { expiryChoices, preferencesKey } from '@/contexts/PreferencesContext.helpers';
import { createGiftProject, deleteGiftProject } from '@/api/gift.api';
import { fetchProject, type ProjectDetail } from '@/api/projects.api';
import { addRecipients } from '@/api/recipients.api';
import { prepareStandardFunding, sendStandardGifts } from '@/api/standard.api';
import { fetchFunding } from '@/api/funding.api';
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
vi.mock('@/api/funding.api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/api/funding.api')>()),
  fetchFunding: vi.fn(),
}));
// The Studio deposit hook is tested with Studio funding; here it stands for "the wallet paid".
const deposit = vi.hoisted(() => ({ onRecorded: () => {}, pay: vi.fn() }));
vi.mock('@/components/studio/useEventDeposit', () => ({
  useEventDeposit: (_project: string, _funding: unknown, _owner: unknown, onRecorded: () => void) => {
    deposit.onRecorded = onRecorded;
    return { stage: 'idle', error: null, notice: null, hashInput: '', setHashInput: () => {}, pending: null, payWithWallet: deposit.pay, verifyManualHash: vi.fn() };
  },
}));

const EXPIRES = '2036-12-26T12:00:00.000Z'; // years away: the receipt of a sent gift stops at the expiry it shows
const project = (recipients: number) =>
  ({
    id: 'proj_gift',
    ownerWallet: HOST,
    funding: null,
    recipients: Array.from({ length: recipients }, (_, i) => ({ id: `rec_${i}`, email: 'bob@example.test', amount: '5', status: 'draft', gift: null })),
  }) as unknown as ProjectDetail;
/** The server's view once the gift was emailed (paid in full, its one recipient issued). */
const emailedProject = () =>
  ({
    id: 'proj_gift',
    ownerWallet: HOST,
    funding: makeFunding({ required: 5, funded: 5 }),
    qrEvent: { presentation: starter },
    recipients: [{ id: 'rec_0', email: 'bob@example.test', amount: '5', status: 'issued', gift: { expiresAt: EXPIRES, redeemedAt: null, destination: null, payout: null } }],
  }) as unknown as ProjectDetail;

function signIn() {
  useWalletStore.setState({ connected: true, publicKey: HOST });
  setSessionToken(fakeSessionToken(HOST));
  mockApi({ 'GET /api/aura': { body: makeAura(0) } });
}

async function fill(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByTestId('gift-email'), 'bob@example.test');
  await user.type(screen.getByTestId('gift-sender-name'), 'Alice');
}

beforeEach(() => {
  vi.mocked(createGiftProject).mockResolvedValue({ id: 'proj_gift', ownerWallet: HOST });
  vi.mocked(fetchProject).mockResolvedValueOnce(project(0)).mockResolvedValue(project(1));
  vi.mocked(addRecipients).mockResolvedValue({ created: 1 });
  vi.mocked(prepareStandardFunding).mockResolvedValue({ funding: makeFunding({ required: 5, funded: 0 }), totalAtomic: '50000000', recipients: 1 });
  vi.mocked(sendStandardGifts).mockResolvedValue({ sent: 1, expiresAt: EXPIRES, funding: makeFunding({ required: 5, funded: 5 }) });
  vi.mocked(fetchFunding).mockResolvedValue(makeFunding({ required: 5, funded: 5 }));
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

describe('the gift builder', () => {
  it('invites a signed-out visitor to connect instead of failing, and still previews the design', () => {
    render(<Create />);
    expect(screen.getByTestId('gift-connect')).toHaveTextContent('Connect your wallet to send');
    expect(screen.queryByTestId('gift-send')).toBeNull();
    expect(document.querySelector('.nv-stage')).toHaveAttribute('data-skin', 'signature');
    expect(screen.getByRole('button', { name: /Preview recipient experience/ })).toBeEnabled();
  });

  it('requires the recipient email and the sender name, and follows the amount rules', async () => {
    signIn();
    const user = userEvent.setup();
    render(<Create />);
    await user.click(screen.getByTestId('gift-send'));
    expect(screen.getByText("Enter the recipient's email address.")).toBeVisible();
    expect(screen.getByText('Enter your name, so the recipient knows who the gift is from.')).toBeVisible();
    expect(createGiftProject).not.toHaveBeenCalled();

    await user.clear(screen.getByTestId('gift-amount'));
    await user.type(screen.getByTestId('gift-amount'), '0.5');
    expect(screen.getByText('Enter an amount of at least 1 XLM, such as 5 or 2.5, with up to 7 decimals.')).toBeVisible();
    await user.clear(screen.getByTestId('gift-amount'));
    await user.type(screen.getByTestId('gift-amount'), '2');
    // The minimum is the server's, read from GET /api/qr/settings (3 XLM in the test settings).
    expect(await screen.findByTestId('gift-min-warning')).toHaveTextContent('Gifts under 3 XLM cannot reach a brand-new wallet');
  });

  it('assumes no new-wallet minimum before the server reports one, and follows the server when it does', async () => {
    signIn();
    mockApi({ 'GET /api/aura': { body: makeAura(0) }, 'GET /api/qr/settings': { body: { ...TEST_SETTINGS, newWalletMinAtomic: '20000000' } } });
    const user = userEvent.setup();
    render(<Create />);
    await user.clear(screen.getByTestId('gift-amount'));
    await user.type(screen.getByTestId('gift-amount'), '2');
    expect(screen.queryByTestId('gift-min-warning')).toBeNull(); // 2 XLM opens a wallet on this server
    await user.clear(screen.getByTestId('gift-amount'));
    await user.type(screen.getByTestId('gift-amount'), '1.5');
    expect(await screen.findByTestId('gift-min-warning')).toHaveTextContent('Gifts under 2 XLM');
  });

  /** The rail beside Create: the list of projects, and how often it was read. */
  function rail(rows: Array<{ id: string; name: string }>) {
    const read = vi.fn(async () => rows);
    const List = () => <p data-testid="rail">{useQuery({ queryKey: ['studio', 'projects', 'list', 'page'], queryFn: read }).data?.map(({ name }) => name).join() ?? 'loading'}</p>;
    return { read, List, queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }) };
  }
  const listed = () => screen.getByTestId('rail');

  // Review 6, S8: Activity and the sidebar's search showed for half a minute the list read before the gift was made.
  // The reads share one allowance with the send's own: 100 a minute for one address. So a send costs one, at its end.
  it('has the lists of gifts read again once for a whole send: when the gift was sent', async () => {
    signIn();
    const lists = [['studio', 'projects', 'list', 'page'], ['activity', 'received']];
    const { read, List, queryClient } = rail([]);
    queryClient.setQueryData(lists[1], []);
    const old = () => lists.map((key) => queryClient.getQueryState(key)?.isInvalidated);
    deposit.pay.mockImplementation(async () => {}); // the wallet is asked, and has not paid yet
    const user = userEvent.setup();
    render(<><List /><Create /></>, { queryClient });
    await fill(user);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    expect(old()).toEqual([false, false]);
    await user.click(screen.getByTestId('gift-send'));
    await screen.findByTestId('gift-pay');
    expect(old(), 'made: known to be old, for whatever opens next').toEqual([true, true]);
    expect(read, 'and not read while the send is under way').toHaveBeenCalledTimes(1);
    await act(async () => deposit.onRecorded());
    await screen.findByTestId('gift-sent');
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(old(), 'the list on the screen was read, the other one is known to be old').toEqual([false, true]);
    await user.click(screen.getByRole('button', { name: 'Send another gift' }));
    await screen.findByTestId('gift-email');
    expect(read, 'a new form changes no list').toHaveBeenCalledTimes(2);
  });

  it('a gift that was made and not sent is read with the page that is opened next', async () => {
    signIn();
    const { read, List, queryClient } = rail([]);
    deposit.pay.mockImplementation(async () => {});
    const user = userEvent.setup();
    const { rerender } = render(<><List /><Create /></>, { queryClient });
    await fill(user);
    await user.click(screen.getByTestId('gift-send'));
    await screen.findByTestId('gift-pay');
    expect(read).toHaveBeenCalledTimes(1);
    rerender(<List />);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  });

  it('a gift removed by Start over leaves the list at once, before the server has answered', async () => {
    signIn();
    const { read, List, queryClient } = rail([{ id: 'proj_gift', name: 'Gift for bob' }, { id: 'other', name: 'Team lunch' }]);
    vi.mocked(addRecipients).mockRejectedValueOnce(new ApiError({ message: 'Refused', status: 400, code: 'validation_failed' }));
    vi.mocked(fetchProject).mockReset().mockResolvedValue(project(0));
    vi.mocked(deleteGiftProject).mockResolvedValueOnce({ deleted: true, projectId: 'proj_gift' });
    const user = userEvent.setup();
    render(<><List /><Create /></>, { queryClient });
    await fill(user);
    await user.click(screen.getByTestId('gift-send'));
    const again = await screen.findByTestId('gift-start-over');
    await waitFor(() => expect(listed()).toHaveTextContent('Gift for bob,Team lunch'));
    const before = read.mock.calls.length;
    read.mockImplementation(() => new Promise(() => {})); // the next answer does not come
    await user.click(again);
    await screen.findByTestId('gift-email');
    await waitFor(() => expect(listed()).toHaveTextContent(/^Team lunch$/));
    expect(read, 'and the list is read again, once').toHaveBeenCalledTimes(before + 1);
  });

  it('a gift that the server keeps stays in the list', async () => {
    signIn();
    const { List, queryClient } = rail([{ id: 'proj_gift', name: 'Gift for bob' }]);
    vi.mocked(addRecipients).mockRejectedValueOnce(new ApiError({ message: 'Refused', status: 400, code: 'validation_failed' }));
    vi.mocked(fetchProject).mockReset().mockResolvedValue(project(0));
    vi.mocked(deleteGiftProject).mockRejectedValueOnce(new ApiError({ message: 'Kept', status: 409, code: 'project_not_deletable' }));
    const user = userEvent.setup();
    render(<><List /><Create /></>, { queryClient });
    await fill(user);
    await user.click(screen.getByTestId('gift-send'));
    await user.click(await screen.findByTestId('gift-start-over'));
    await screen.findByText(/The gift was not removed and stays under Studio projects/);
    expect(listed()).toHaveTextContent('Gift for bob');
  });

  // On a phone the messages could be out of sight above the button: pressing Send seemed to do nothing.
  it('Send with something missing goes to the first field that needs it, with its message', async () => {
    signIn();
    const shown = vi.fn();
    Element.prototype.scrollIntoView = shown; // jsdom has none
    onTestFinished(() => void Reflect.deleteProperty(Element.prototype, 'scrollIntoView'));
    const user = userEvent.setup();
    render(<Create />);
    const send = await screen.findByTestId('gift-send');
    await waitFor(() => expect(send).toBeEnabled());
    expect(document.body, 'a form just opened does not take the focus').toHaveFocus();
    const goesTo = async (testId: string, message: string) => {
      shown.mockClear();
      await user.click(send);
      const field = screen.getByTestId(testId);
      expect(field).toHaveFocus();
      expect(field, 'a screen reader hears the message with the field').toHaveAccessibleDescription(message);
      expect(shown, 'the page moves once').toHaveBeenCalledTimes(1);
      expect((shown.mock.contexts[0] as Element).contains(field), 'to the field with its label').toBe(true);
    };
    await goesTo('gift-email', "Enter the recipient's email address.");
    await goesTo('gift-email', "Enter the recipient's email address."); // and again on every press
    await user.type(screen.getByTestId('gift-email'), 'bob@example.test');
    expect(screen.getByTestId('gift-email')).not.toHaveAccessibleDescription();
    await goesTo('gift-sender-name', 'Enter your name, so the recipient knows who the gift is from.');
    await user.clear(screen.getByTestId('gift-amount'));
    await user.click(send);
    expect(screen.getByTestId('gift-amount'), 'the first of two').toHaveFocus();
    expect(createGiftProject).not.toHaveBeenCalled();
  });

  it('will not send a locked design, and says why in Aura Points', async () => {
    signIn();
    render(<Create />, { routerProps: { initialEntries: [{ pathname: '/create', state: { presentation: { ...starter, skin: 'obsidian' } } }] } });
    await waitFor(() => expect(screen.getByTestId('gift-lock-reason')).toHaveTextContent('Unlocks at 1000 AP: 1000 to go'));
    expect(screen.getByTestId('gift-lock-reason')).toHaveTextContent('Choose an unlocked finish to send this gift.');
    // Said in the design's panel and above the button, and seen in both places.
    const said = screen.getAllByText(/Unlocks at 1000 AP: 1000 to go/);
    expect(said.map((reason) => reason.parentElement?.dataset.testid).sort()).toEqual(['gift-lock-reason', 'gift-send-why']);
    said.forEach((reason) => expect(reason).toBeVisible());
    expect(screen.getByTestId('gift-send')).toBeDisabled();
  });

  it('sends: one project, the wallet asked once to pay, then the gift emailed with a link to Studio', async () => {
    signIn();
    const user = userEvent.setup();
    render(<Create />);
    await fill(user);
    await user.type(screen.getByTestId('gift-note'), 'Happy birthday');
    await user.click(screen.getByTestId('gift-send'));

    const sent = await screen.findByTestId('gift-sent');
    expect(sent).toHaveTextContent('Gift emailed');
    expect(sent).toHaveTextContent('5 XLM');
    expect(sent).toHaveTextContent('bob@example.test');
    expect(sent).toHaveTextContent('The link expires');
    expect(screen.getByTestId('gift-studio-link')).toHaveAttribute('href', '/studio/projects/proj_gift');
    expect(createGiftProject).toHaveBeenCalledTimes(1);
    expect(deposit.pay).toHaveBeenCalledTimes(1);
    expect(prepareStandardFunding).toHaveBeenCalledWith('proj_gift', expect.objectContaining({ note: 'Happy birthday', senderName: 'Alice' }));
    expect(sendStandardGifts).toHaveBeenCalledWith('proj_gift', [{ email: 'bob@example.test', amountAtomic: '50000000' }], { note: expect.any(String), senderName: expect.any(String), presentation: expect.objectContaining({ skin: expect.any(String) }) }, 10080);
  });

  it('a double press on Send does not select the text that takes its place (walk round, 2.14)', async () => {
    signIn();
    const user = userEvent.setup();
    render(<Create />);
    await fill(user);
    const selects = (element: Element, detail: number) => fireEvent.mouseDown(element, { detail });
    const send = screen.getByTestId('gift-send');
    expect(selects(send, 1), 'the first press goes through').toBe(true);
    await user.click(send);
    const sent = await screen.findByTestId('gift-sent');
    expect(selects(sent, 2), 'the second press of the same double press').toBe(false);
    // The page is shorter now: on a real page the second press lands beside what this page draws, and selects from there.
    expect(selects(document.body, 2), 'the second press, beside the page').toBe(false);
    // Text that is double-clicked for its own sake is still selected.
    selects(sent, 1);
    expect(selects(sent, 2)).toBe(true);
  });

  it('"Send another gift" starts from an empty form: a quick press cannot send to the last recipient again (S32)', async () => {
    signIn();
    const user = userEvent.setup();
    render(<Create />);
    await user.clear(screen.getByTestId('gift-amount'));
    await user.type(screen.getByTestId('gift-amount'), '5.0');
    await fill(user);
    await user.type(screen.getByTestId('gift-note'), 'For your eyes only');
    await user.selectOptions(screen.getByLabelText('Link expires in'), '60');
    await user.click(screen.getByTestId('gift-send'));
    await user.click(await screen.findByRole('button', { name: 'Send another gift' }));
    await user.click(await screen.findByTestId('gift-send'));
    expect(createGiftProject, 'the press right after must not start a gift to the same person').toHaveBeenCalledTimes(1);
    expect(screen.getByText("Enter the recipient's email address.")).toBeVisible();
    expect(screen.getByTestId('gift-email')).toHaveValue('');
    expect(screen.getByTestId('gift-note')).toHaveValue('');
    expect(screen.getByTestId('gift-sender-name')).toHaveValue('');
    expect(screen.getByTestId('gift-amount')).toHaveValue('5');
    expect(screen.getByLabelText('Link expires in')).toHaveValue('10080');
  });

  it('a new gift after one that was left in Studio starts from an empty form too, and Start over keeps what was typed (S32)', async () => {
    signIn();
    vi.mocked(sendStandardGifts).mockRejectedValue(new ApiError({ message: 'Refused', status: 409, code: 'recipients_changed' }));
    const user = userEvent.setup();
    render(<Create />);
    await fill(user);
    vi.mocked(fetchProject).mockReset().mockResolvedValueOnce(project(0)).mockResolvedValue({
      ...project(1), recipients: [{ id: 'rec_0', email: 'carol@example.test', amount: '5', status: 'draft', gift: null }],
    } as unknown as ProjectDetail);
    await user.click(screen.getByTestId('gift-send'));
    await user.click(await screen.findByTestId('gift-start-new'));
    expect(await screen.findByTestId('gift-email')).toHaveValue('');

    vi.mocked(addRecipients).mockRejectedValueOnce(new ApiError({ message: 'Refused', status: 400, code: 'validation_failed' }));
    vi.mocked(fetchProject).mockReset().mockResolvedValue(project(0));
    vi.mocked(deleteGiftProject).mockResolvedValueOnce({ deleted: true, projectId: 'proj_gift' });
    await fill(user);
    await user.click(screen.getByTestId('gift-send'));
    await user.click(await screen.findByTestId('gift-start-over'));
    expect(await screen.findByTestId('gift-email'), 'the unsent gift was removed: its form can be corrected').toHaveValue('bob@example.test');
  });

  it('shows the two steps while paying, and a declined payment can be approved again', async () => {
    signIn();
    deposit.pay.mockResolvedValueOnce(undefined); // declined: the hook reports it, nothing is recorded
    const user = userEvent.setup();
    render(<Create />);
    await fill(user);
    await user.click(screen.getByTestId('gift-send'));
    expect(await screen.findByTestId('gift-pay-step')).toBeVisible();
    expect(screen.getByTestId('gift-step-1')).toHaveAttribute('data-state', 'active');
    expect(screen.getByTestId('gift-step-1')).toHaveTextContent('Pay for the gift: approve 5 XLM in your wallet');
    expect(screen.getByTestId('gift-step-2')).toHaveTextContent('Email the gift to bob@example.test');
    await user.click(screen.getByTestId('gift-pay'));
    expect(await screen.findByTestId('gift-sent')).toBeVisible();
    expect(deposit.pay).toHaveBeenCalledTimes(2);
    expect(createGiftProject).toHaveBeenCalledTimes(1);
  });

  it('after a reload, continues the saved gift instead of starting another', async () => {
    signIn();
    saveGiftDraft({ amount: '5', email: 'bob@example.test', senderName: 'Alice', note: '', expiresInMinutes: 60, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: starter, projectId: 'proj_gift' });
    vi.mocked(fetchProject).mockReset().mockResolvedValue(project(1));
    const user = userEvent.setup();
    render(<Create />);
    expect(await screen.findByTestId('gift-progress')).toHaveTextContent('Sending 5 XLM to bob@example.test');
    expect(screen.getByRole('link', { name: 'Studio projects' })).toHaveAttribute('href', '/studio/projects/proj_gift');
    await user.click(screen.getByTestId('gift-continue'));
    await waitFor(() => expect(screen.getByTestId('gift-sent')).toBeVisible());
    expect(createGiftProject).not.toHaveBeenCalled();
    expect(addRecipients).not.toHaveBeenCalled();
  });

  it('returning to the page after a gift was emailed shows a fresh form with a link to the last gift (Docker review)', async () => {
    signIn();
    saveGiftDraft({ amount: '5', email: 'bob@example.test', senderName: 'Alice', note: '', expiresInMinutes: 60, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: starter, projectId: 'proj_gift', sent: { expiresAt: EXPIRES } });
    render(<Create />);
    expect(await screen.findByTestId('gift-email')).toHaveValue('');
    expect(screen.queryByTestId('gift-sent')).toBeNull();
    const last = screen.getByTestId('gift-last');
    expect(last).toHaveTextContent('Your last gift, 5 XLM to bob@example.test, is under Studio projects.');
    expect(within(last).getByRole('link', { name: 'Studio projects' })).toHaveAttribute('href', '/studio/projects/proj_gift');
  });

  it('a reload while confirming the payment shows the gift as emailed when the server already sent it (no error loop)', async () => {
    // Docker review, MAJOR: the payment was recorded and the gift emailed just before the reload,
    // so this browser's draft still says "not sent".
    signIn();
    saveGiftDraft({ amount: '5', email: 'bob@example.test', senderName: 'Alice', note: '', expiresInMinutes: 60, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: starter, projectId: 'proj_gift' });
    vi.mocked(fetchProject).mockReset().mockResolvedValue(emailedProject());
    vi.mocked(prepareStandardFunding).mockRejectedValue(Object.assign(new Error('The gift has been sent, so its look and note can no longer change'), { code: 'gift_sent' }));
    render(<Create />);
    await waitFor(() => expect(screen.getByTestId('gift-sent')).toBeVisible());
    expect(screen.queryByTestId('gift-continue')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(prepareStandardFunding).not.toHaveBeenCalled();
    expect(sendStandardGifts).not.toHaveBeenCalled();
  });
});

// Round 3, defect 1: the page must never show one recipient while the gift goes to another.
describe('a gift changed in Studio after it was started (round 3)', () => {
  const saved = () =>
    saveGiftDraft({ amount: '5', email: 'bob@example.test', senderName: 'Alice', note: '', expiresInMinutes: 60, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: starter, projectId: 'proj_gift' });
  const carol = (status: 'draft' | 'issued') =>
    ({
      id: 'proj_gift',
      ownerWallet: HOST,
      funding: status === 'issued' ? makeFunding({ required: 5, funded: 5 }) : null,
      qrEvent: { presentation: starter },
      recipients: [{ id: 'rec_0', email: 'carol@example.test', amount: '5', status, gift: status === 'issued' ? { expiresAt: EXPIRES, redeemedAt: null, destination: null, payout: null } : null }],
    }) as unknown as ProjectDetail;

  it('shows the notice with Carol and two choices, and pays or sends nothing; the Studio version then shows Carol', async () => {
    signIn();
    saved();
    vi.mocked(fetchProject).mockReset().mockResolvedValue(carol('draft'));
    const user = userEvent.setup();
    render(<Create />);
    const notice = await screen.findByTestId('gift-changed-notice');
    expect(notice).toHaveTextContent('It now reads "carol@example.test, 5 XLM". No payment is recorded for this gift, and nothing was sent.');
    expect(notice).not.toHaveTextContent(/nothing was paid|nothing left|payment you approved/i);
    expect(screen.getByRole('heading', { name: 'This gift was changed in Studio' })).toBeInTheDocument();
    expect(screen.queryByText(/bob@example.test/)).not.toBeInTheDocument();
    expect(screen.queryByTestId('gift-continue')).not.toBeInTheDocument();
    expect(screen.getByTestId('gift-start-new')).toHaveTextContent('Start a new gift');
    await user.click(screen.getByTestId('gift-use-studio-version'));
    expect(await screen.findByTestId('gift-progress')).toHaveTextContent('Sending 5 XLM to carol@example.test');
    expect(screen.getByTestId('gift-continue')).toBeInTheDocument();
    expect(prepareStandardFunding).not.toHaveBeenCalled();
    expect(deposit.pay).not.toHaveBeenCalled();
    expect(sendStandardGifts).not.toHaveBeenCalled();
  });

  // Lead review follow-up (1): the notice must be true about money.
  it('when the gift already holds recorded funds, the notice says what is recorded and where that money stays', async () => {
    signIn();
    saved();
    vi.mocked(fetchProject).mockReset().mockResolvedValue({ ...carol('draft'), funding: makeFunding({ required: 5, funded: 5 }) } as ProjectDetail);
    render(<Create />);
    const notice = await screen.findByTestId('gift-changed-notice');
    expect(notice).toHaveTextContent(
      'It now reads "carol@example.test, 5 XLM". No further payment is recorded for this gift, and nothing was sent. The 5 XLM already paid stays with this gift in Studio, where you can finish it or take it back.',
    );
    expect(notice).not.toHaveTextContent('Nothing was paid or sent');
    expect(notice).not.toHaveTextContent(/nothing more was paid|no payment is recorded|payment you approved/i);
    expect(screen.getByTestId('gift-start-new')).toBeInTheDocument();
  });

  it.each([
    ['pending', { hash: 'd'.repeat(64), validUntil: Date.now() + 60_000 }],
    ['unresolved', { hash: 'd'.repeat(64), validUntil: Date.now() - 60_000, unresolved: true }],
  ])('while a payment for the gift is %s, the notice says it is being checked and no new gift is offered', async (_state, held) => {
    signIn();
    saved();
    storePendingDeposit('proj_gift', held);
    vi.mocked(fetchProject).mockReset().mockResolvedValue(carol('draft'));
    render(<Create />);
    const notice = await screen.findByTestId('gift-changed-notice');
    expect(notice).toHaveTextContent(
      'It now reads "carol@example.test, 5 XLM". Nothing was sent. A payment for this gift is still being checked, so a new gift cannot be started until it is settled.',
    );
    expect(notice).not.toHaveTextContent('Nothing was paid');
    expect(notice).not.toHaveTextContent(/no (further )?payment is recorded|payment you approved/i);
    expect(screen.queryByTestId('gift-start-new')).not.toBeInTheDocument();
    const studio = screen.getByTestId('gift-changed-studio');
    expect(studio).toHaveTextContent('Check the payment and finish this gift under Studio projects.');
    expect(within(studio).getByRole('link', { name: 'Studio projects' })).toHaveAttribute('href', '/studio/projects/proj_gift');
    storePendingDeposit('proj_gift', null);
  });

  // Lead review follow-up (2): the Gift emailed message names only recipients the server sent to.
  it('a gift sent from Studio to other recipients describes what the server sent, never the draft\'s address', async () => {
    signIn();
    saved();
    const issued = (id: string, email: string, amount: string) => ({ id, email, amount, status: 'issued', gift: { expiresAt: EXPIRES, redeemedAt: null, destination: null, payout: null } });
    vi.mocked(fetchProject)
      .mockReset()
      .mockResolvedValue({
        id: 'proj_gift',
        ownerWallet: HOST,
        funding: makeFunding({ required: 8, funded: 8 }),
        qrEvent: { presentation: starter },
        recipients: [issued('rec_0', 'carol@example.test', '5'), issued('rec_1', 'dave@example.test', '3')],
      } as unknown as ProjectDetail);
    render(<Create />);
    const sent = await screen.findByTestId('gift-sent');
    expect(sent).toHaveTextContent('This gift was sent from Studio to 2 recipients: "carol@example.test, 5 XLM", "dave@example.test, 3 XLM".');
    expect(sent).not.toHaveTextContent('bob@example.test');
    expect(sent).not.toHaveTextContent('is on its way to');
    expect(readLastGift(HOST)).toMatchObject({ email: '2 recipients', amount: '8' });
  });

  it('a gift already emailed to Carol says it went to Carol', async () => {
    signIn();
    saved();
    vi.mocked(fetchProject).mockReset().mockResolvedValue(carol('issued'));
    render(<Create />);
    const sent = await screen.findByTestId('gift-sent');
    expect(sent).toHaveTextContent('carol@example.test');
    expect(sent).not.toHaveTextContent('bob@example.test');
  });

  // Found while probing queued item 2 in the browser: with a wallet that connects at once (the simulation's own),
  // the press on "Connect your wallet to send" also sent the gift. The button became "Send gift" (a submit button)
  // in the same element while the press was still being handled, so the browser submitted the form with it.
  it('pressing "Connect your wallet to send" on a filled form only connects: nothing is created, paid or sent', async () => {
    mockApi({ 'GET /api/aura': { body: makeAura(0) } });
    const user = userEvent.setup();
    render(<Create />);
    await fill(user);
    const connectButton = screen.getByTestId('gift-connect');
    // A wallet that connects within the press itself, as the dev wallet does.
    const connect = vi.fn(() => {
      useWalletStore.setState({ connected: true, publicKey: HOST });
      setSessionToken(fakeSessionToken(HOST));
      return Promise.resolve({ publicKey: HOST, connected: true, outcome: 'connected' as const });
    });
    useWalletStore.setState({ connect });
    await user.click(connectButton);
    expect(connect).toHaveBeenCalledTimes(1);
    const send = await screen.findByTestId('gift-send');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(createGiftProject, 'no gift is created by the press that connected').not.toHaveBeenCalled();
    expect(deposit.pay).not.toHaveBeenCalled();
    expect(sendStandardGifts).not.toHaveBeenCalled();
    expect(send, 'Send is a button of its own, not the pressed one with another purpose').not.toBe(connectButton);
    // What was typed before connecting is still there, and Send is the sender's own next press.
    expect(screen.getByTestId('gift-email')).toHaveValue('bob@example.test');
    expect(screen.getByTestId('gift-sender-name')).toHaveValue('Alice');
    expect(screen.queryByTestId('gift-sent')).toBeNull();
  });
});

// Seam probe: the wallet leaves in another tab while the sender is at the front door. The app mounts the page afresh
// (what the departed wallet typed is gone), so the form says why it is empty and what is kept.
describe('the front door after a sign-out in another tab', () => {
  const WHY = 'You signed out, or changed wallet, in another tab. This form was cleared. A gift you had already started sending is kept: connect the same wallet to continue it.';
  const none = { connected: false, publicKey: '', walletType: undefined, accountUnconfirmed: false };
  const signOutInAnotherTab = () =>
    act(() => {
      localStorage.removeItem('auth_token');
      window.dispatchEvent(new StorageEvent('storage', { key: 'auth_token', newValue: null, storageArea: localStorage }));
      const signal = JSON.stringify({ wallet: '', at: Date.now(), id: Math.random() });
      localStorage.setItem('novagift.walletScope', signal);
      window.dispatchEvent(new StorageEvent('storage', { key: 'novagift.walletScope', newValue: signal, storageArea: localStorage }));
    });

  beforeEach(() => {
    sessionStorage.clear();
    watchWalletScope();
    // Start after a Disconnect made in this tab (the module remembers the last cause for as long as the tab lives).
    act(() => useWalletStore.setState({ ...none, connected: true, publicKey: HOST }));
    act(() => useWalletStore.setState(none));
  });

  it('says why the form is empty and what is kept, until a wallet connects here again', async () => {
    signIn();
    render(<Create />);
    expect(screen.queryByTestId('gift-signed-out-why')).toBeNull();
    signOutInAnotherTab();
    expect(await screen.findByTestId('gift-connect')).toBeVisible();
    expect(screen.getByTestId('gift-signed-out-why')).toHaveTextContent(WHY);
    act(() => signIn());
    await screen.findByTestId('gift-send');
    expect(screen.queryByTestId('gift-signed-out-why')).toBeNull();
  });

  it('says nothing of the kind to a visitor who never connected, or who pressed Disconnect here', () => {
    render(<Create />);
    expect(screen.getByTestId('gift-connect')).toBeVisible();
    expect(screen.queryByTestId('gift-signed-out-why')).toBeNull();
    act(() => signIn());
    act(() => {
      useWalletStore.setState(none);
      clearSessionToken();
    });
    expect(screen.queryByTestId('gift-signed-out-why')).toBeNull();
  });
});

it('a gift whose creation key made another one is not a dead end: Start over leaves it, and the next gift has a key of its own (review 4, B1)', async () => {
  signIn();
  saveGiftDraft({ amount: '5', email: 'ari@example.test', senderName: 'Jules', note: '', expiresInMinutes: 60, owner: HOST, idempotencyKey: 'gift-old', presentation: starter });
  vi.mocked(createGiftProject).mockRejectedValueOnce(new ApiError({ message: 'Started before', status: 409, code: 'idempotency_key_reused' }));
  const user = userEvent.setup();
  render(<Create />);
  await user.click(await screen.findByTestId('gift-continue'));
  expect(await screen.findByTestId('gift-error')).toHaveTextContent('Started before');
  await user.click(screen.getByTestId('gift-start-over'));
  await fill(user);
  await user.click(screen.getByTestId('gift-send'));
  expect(await screen.findByTestId('gift-sent')).toBeVisible();
  const [refused, fresh] = vi.mocked(createGiftProject).mock.calls.map(([input]) => input.idempotencyKey);
  expect([refused, fresh === refused]).toEqual(['gift-old', false]);
  expect(deleteGiftProject).not.toHaveBeenCalled();
});

it('can leave a refused Start over in Studio and start afresh without deleting again', async () => {
  signIn();
  saveGiftDraft({ amount: '5', email: 'ari@example.test', senderName: 'Jules', note: '', expiresInMinutes: 60, owner: HOST,
    idempotencyKey: 'gift-old', presentation: starter, projectId: 'proj_gift' });
  vi.mocked(fetchProject).mockReset().mockResolvedValue(project(0));
  vi.mocked(deleteGiftProject).mockRejectedValueOnce(new ApiError({
    message: 'Kept', status: 409, code: 'project_not_deletable', details: { reason: 'has_money_history' },
  }));
  render(<Create />);
  await userEvent.click(await screen.findByTestId('gift-start-over'));
  expect(await screen.findByTestId('gift-error')).toHaveTextContent(/reached Stellar/);
  expect(screen.getByTestId('gift-paid-studio')).toHaveAttribute('href', '/studio/projects/proj_gift');
  await userEvent.click(screen.getByTestId('gift-start-new'));
  expect(await screen.findByTestId('gift-send')).toBeVisible();
  expect(deleteGiftProject).toHaveBeenCalledTimes(1);
});

/** This browser may keep preferences, and Settings saved this default expiry on an earlier visit. */
function savedDefaultExpiry(minutes: number) {
  const preferences = { necessary: true, functional: true, analytics: false, marketing: false };
  localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({ version: CONSENT_VERSION, preferences }));
  localStorage.setItem(preferencesKey, JSON.stringify({ expiryMinutes: minutes }));
}

describe('the default expiry chosen in Settings', () => {
  it('starts a new gift with the saved default, also when Create is the first page opened', async () => {
    savedDefaultExpiry(1440);
    signIn();
    const user = userEvent.setup();
    render(<Create />);
    expect(screen.getByLabelText('Link expires in')).toHaveValue('1440');
    await fill(user);
    await user.click(screen.getByTestId('gift-send'));
    await screen.findByTestId('gift-sent');
    expect(sendStandardGifts).toHaveBeenCalledWith('proj_gift', expect.anything(), expect.anything(), 1440);
  });

  it('gives way to what the sender picks on the gift itself', async () => {
    savedDefaultExpiry(1440);
    signIn();
    const user = userEvent.setup();
    render(<Create />);
    await user.selectOptions(screen.getByLabelText('Link expires in'), '60');
    await fill(user);
    expect(screen.getByLabelText('Link expires in')).toHaveValue('60');
    await user.click(screen.getByTestId('gift-send'));
    await screen.findByTestId('gift-sent');
    expect(sendStandardGifts).toHaveBeenCalledWith('proj_gift', expect.anything(), expect.anything(), 60);
  });

  it('never changes a gift that was already started', async () => {
    savedDefaultExpiry(43200);
    signIn();
    saveGiftDraft({ amount: '5', email: 'bob@example.test', senderName: 'Alice', note: '', expiresInMinutes: 60, owner: HOST, idempotencyKey: 'gift-saved-key', presentation: starter, projectId: 'proj_gift' });
    vi.mocked(fetchProject).mockReset().mockResolvedValue(project(1));
    const user = userEvent.setup();
    render(<Create />);
    await user.click(await screen.findByTestId('gift-continue'));
    await screen.findByTestId('gift-sent');
    expect(sendStandardGifts).toHaveBeenCalledWith('proj_gift', expect.anything(), expect.anything(), 60);
  });

  it('stays at 7 days for a sender who never chose a default', () => {
    render(<Create />);
    expect(screen.getByLabelText('Link expires in')).toHaveValue('10080');
  });

  it('is offered in Settings with exactly the choices a gift has', () => {
    render(<Create />);
    const options = within(screen.getByLabelText('Link expires in')).getAllByRole('option');
    expect(options.map((o) => [(o as HTMLOptionElement).value, o.textContent])).toEqual(expiryChoices.map(({ id, label }) => [id, label]));
  });
});
