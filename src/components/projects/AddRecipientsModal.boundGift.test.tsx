/**
 * Screen 1 in Studio (feature 04; rules G1, G9, G13): Add recipients offers "To a wallet" only when the server
 * says such a gift can be made, and adds the recipient only after the sender has seen the network and the whole address.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render as baseRender, screen, waitFor, within } from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { clearSessionToken, setSessionToken } from '@/lib/session';
import { GUEST_A, HOST, mockApi, requestsOf, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { shortAddress } from '@/lib/stellarAddress';
import { AddRecipientsModal } from './AddRecipientsModal';

const BULK = 'POST /api/recipients/bulk';
const NETWORK = 'Test SDF Network ; September 2015';
const render = (ui: ReactElement) => baseRender(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
const TOKEN = ['e30', btoa(JSON.stringify({ exp: 4102444800 })).replace(/=+$/, ''), 'sig'].join('.');
const on = { [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true } } };

/** Puts a text into a field in one step, as a paste does. */
async function put(user: ReturnType<typeof userEvent.setup>, testId: string, text: string) {
  await user.click(screen.getByTestId(testId));
  await user.paste(text);
}

function renderModal(onAdded = vi.fn()) {
  render(<AddRecipientsModal open projectId="proj_std" existingEmails={[]} suggestedAmount="3" ownerWallet={HOST} onClose={vi.fn()} onAdded={onAdded} />);
  return onAdded;
}

describe('Add recipients: to a wallet', () => {
  beforeEach(() => setSessionToken(TOKEN));
  afterEach(() => {
    clearSessionToken();
    vi.unstubAllGlobals();
  });

  it.each([true, false])('explains a contact without email and offers wallet review only when enabled (%s)', async enabled => {
    const api = mockApi({
      ...(enabled ? on : {}),
      'GET /api/contacts': { body: { items: [{ id: 'c1', displayName: 'Noor', wallet: GUEST_A }], total: 1, page: 1, pageSize: 100 } },
      [BULK]: { body: { created: 1 } },
    });
    renderModal();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('recipients-mode-contacts'));
    expect(await screen.findByTestId('contact-option')).toBeDisabled();
    expect(screen.getByText(enabled ? /No email. You can send to this wallet./ : /No email. Add an email address to send a gift./)).toBeVisible();
    if (!enabled) {
      expect(screen.queryByTestId('contact-use-wallet')).toBeNull();
      return;
    }
    await user.click(screen.getByTestId('contact-use-wallet'));
    expect(screen.getByTestId('wallet-recipient-address')).toHaveValue(GUEST_A);
    expect(screen.getByTestId('wallet-recipient-name')).toHaveValue('Noor');
    await user.click(screen.getByTestId('wallet-recipient-review'));
    expect(screen.getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
    expect(requestsOf(api).some(r => r.key === BULK)).toBe(false);
    await user.click(screen.getByTestId('bound-confirm-send'));
    expect(requestsOf(api).find(r => r.key === BULK)?.body).toEqual({
      projectId: 'proj_std', recipients: [{ name: 'Noor', amount: '3', wallet: GUEST_A, network: NETWORK }],
    });
  });

  it('is not offered while gifts to a wallet are switched off: the three ways of before, and nothing else', async () => {
    mockApi({});
    renderModal();
    // The settings have arrived once the new-wallet minimum is known to the modal; the tabs are then final.
    await waitFor(() => expect(screen.getAllByRole('tab').map((t) => t.getAttribute('data-testid'))).toEqual(['recipients-mode-csv', 'recipients-mode-manual', 'recipients-mode-contacts']));
    await new Promise((done) => setTimeout(done, 50));
    expect(screen.queryByTestId('recipients-mode-wallet')).toBeNull();
    expect(screen.getByTestId('recipients-submit')).toBeInTheDocument();
  });

  it('is offered when they are on, checks the address, and adds nothing before the sender has reviewed it', async () => {
    const api = mockApi({ ...on, [BULK]: { body: { created: 1, recipients: [] } } });
    const onAdded = renderModal();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('recipients-mode-wallet'));
    // Its own button adds one reviewed recipient; the list button of the other ways is not shown here.
    expect(screen.queryByTestId('recipients-submit')).toBeNull();
    expect(screen.getByTestId('wallet-recipient-amount')).toHaveValue('3');

    await user.click(screen.getByTestId('wallet-recipient-review'));
    expect(screen.getByRole('alert')).toHaveTextContent("Enter the recipient's Stellar address.");
    await put(user, 'wallet-recipient-address', 'GNOTANADDRESS');
    await user.click(screen.getByTestId('wallet-recipient-review'));
    expect(screen.getByRole('alert')).toHaveTextContent('A gift sent to a wallet needs that wallet: a Stellar account address.');
    await user.clear(screen.getByTestId('wallet-recipient-address'));
    await put(user, 'wallet-recipient-address', HOST);
    await user.click(screen.getByTestId('wallet-recipient-review'));
    expect(screen.getByRole('alert')).toHaveTextContent('A gift cannot be sent to your own wallet.');
    expect(screen.queryByTestId('bound-confirm')).toBeNull();

    await user.clear(screen.getByTestId('wallet-recipient-address'));
    await put(user, 'wallet-recipient-address', GUEST_A);
    await put(user, 'wallet-recipient-name', 'Maya (test persona)');
    await user.click(screen.getByTestId('wallet-recipient-review'));
    const box = await screen.findByTestId('bound-confirm');
    expect(within(box).getByTestId('bound-confirm-network')).toHaveTextContent('Stellar Testnet');
    expect(within(box).getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
    expect(within(box).getByTestId('bound-confirm-name')).toHaveTextContent('Maya (test persona)');
    expect(box).toHaveTextContent('3 XLM');
    expect(within(box).getByTestId('bound-confirm-expiry')).toHaveTextContent('This gift expires when the time you choose at step 2, Send gifts, runs out (7 days unless you change it).');
    expect(within(box).getByTestId('bound-confirm-only')).toHaveTextContent('Only this wallet can open and collect the gift.');
    expect(within(box).getByTestId('bound-confirm-lost')).toHaveTextContent('A recipient who loses access to this wallet cannot collect the gift.');
    expect(requestsOf(api).filter((r) => r.key === BULK)).toEqual([]);

    await user.dblClick(within(box).getByTestId('bound-confirm-send'));
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(1));
    expect(requestsOf(api).filter((r) => r.key === BULK)).toEqual([
      { key: BULK, body: { projectId: 'proj_std', recipients: [{ name: 'Maya (test persona)', amount: '3', wallet: GUEST_A, network: NETWORK }] } },
    ]);
  });

  it('stores a recipient without a name under the shortened wallet, and shows a refusal by the server in plain words', async () => {
    const api = mockApi({ ...on, [BULK]: [{ status: 409, body: { error: 'duplicate_wallet', message: 'Two recipients of this gift share a wallet' } }, { body: { created: 1 } }] });
    const onAdded = renderModal();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('recipients-mode-wallet'));
    await put(user, 'wallet-recipient-address', GUEST_A);
    await user.click(screen.getByTestId('wallet-recipient-review'));
    expect(screen.queryByTestId('bound-confirm-name')).toBeNull();
    await user.click(await screen.findByTestId('bound-confirm-send'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Two recipients of this gift share a wallet. Each wallet can receive one gift of a project.');
    expect(onAdded).not.toHaveBeenCalled();
    await user.click(screen.getByTestId('bound-confirm-send'));
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(1));
    expect((requestsOf(api).filter((r) => r.key === BULK)[1].body as { recipients: unknown[] }).recipients).toEqual([
      { name: shortAddress(GUEST_A), amount: '3', wallet: GUEST_A, network: NETWORK },
    ]);
  });

  it('the settings answer flips to off while the dialog is on "To a wallet": the wallet way is gone at once, and the dialog is back on its first way with its list button', async () => {
    const api = mockApi({ ...on, [BULK]: { body: { created: 1 } } });
    const client = new QueryClient();
    const onAdded = vi.fn();
    baseRender(
      <QueryClientProvider client={client}>
        <AddRecipientsModal open projectId="proj_std" existingEmails={[]} suggestedAmount="3" ownerWallet={HOST} onClose={vi.fn()} onAdded={onAdded} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('recipients-mode-wallet'));
    await put(user, 'wallet-recipient-address', GUEST_A);
    await user.click(screen.getByTestId('wallet-recipient-review'));
    expect(await screen.findByTestId('bound-confirm')).toBeInTheDocument();
    expect(screen.queryByTestId('recipients-submit')).toBeNull();

    // The public answer is cached for a minute and can change under the dialog: now it says "not offered".
    mockApi({ [BULK]: { body: { created: 1 } } });
    await client.refetchQueries({ queryKey: ['app-settings'] });
    await waitFor(() => expect(screen.queryByTestId('recipients-mode-wallet')).toBeNull());

    // Nothing of the wallet way is left on screen: not its fields, not the review with its "Add this recipient".
    expect(screen.queryByTestId('bound-confirm')).toBeNull();
    expect(screen.queryByTestId('bound-confirm-send')).toBeNull();
    expect(screen.queryByTestId('wallet-recipient-address')).toBeNull();
    expect(screen.queryByTestId('wallet-recipient-review')).toBeNull();
    // The dialog shows the first of its three ways, as when it opens, with the list button back.
    expect(screen.getAllByRole('tab').map((t) => t.getAttribute('data-testid'))).toEqual(['recipients-mode-csv', 'recipients-mode-manual', 'recipients-mode-contacts']);
    expect(screen.getByTestId('recipients-mode-csv')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('csv-input')).toBeInTheDocument();
    expect(screen.getByTestId('recipients-submit')).toBeDisabled();
    expect(onAdded).not.toHaveBeenCalled();
    expect(requestsOf(api).filter((r) => r.key === BULK)).toEqual([]);
  });

  it('stays as it is while a wallet recipient is being added: no other way of adding, and it does not close', async () => {
    const api = mockApi({ ...on, [BULK]: { body: { created: 1 } } });
    const answer = api.getMockImplementation()!;
    let release!: () => void;
    const arrived = new Promise<void>((done) => (release = done));
    api.mockImplementation(async (input, init) => {
      if (init?.method === 'POST') await arrived;
      return answer(input, init);
    });
    const onAdded = vi.fn();
    const onClose = vi.fn();
    render(<AddRecipientsModal open projectId="proj_std" existingEmails={[]} suggestedAmount="3" ownerWallet={HOST} onClose={onClose} onAdded={onAdded} />);
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('recipients-mode-wallet'));
    await put(user, 'wallet-recipient-address', GUEST_A);
    await user.click(screen.getByTestId('wallet-recipient-review'));
    await user.click(screen.getByTestId('bound-confirm-send'));
    await user.click(screen.getByTestId('recipients-mode-csv'));
    expect(screen.queryByTestId('csv-input')).toBeNull();
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    release();
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith(1));
  });

  it.each([['4', '4'], ['', '10']])('an amount typed for the contacts goes along to a wallet (%j); without one, what is left of the budget is offered', async (typed, offered) => {
    mockApi({ ...on, 'GET /api/contacts': { body: { items: [{ id: 'c1', displayName: 'Noor', wallet: GUEST_A }], total: 1, page: 1, pageSize: 100 } } });
    render(<AddRecipientsModal open projectId="proj_std" existingEmails={[]} suggestedAmount="" budgetLeft={100_000_000n} ownerWallet={HOST} onClose={vi.fn()} onAdded={vi.fn()} />);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('recipients-mode-contacts'));
    if (typed) await put(user, 'contacts-amount', typed);
    await user.click(await screen.findByTestId('contact-use-wallet'));
    expect(screen.getByTestId('wallet-recipient-amount')).toHaveValue(offered);
  });

  it("opens without the saved contact's wallet once that recipient was added", async () => {
    mockApi({
      ...on,
      'GET /api/contacts': { body: { items: [{ id: 'c1', displayName: 'Noor', wallet: GUEST_A }], total: 1, page: 1, pageSize: 100 } },
      [BULK]: { body: { created: 1 } },
    });
    function Reopened() {
      const [open, setOpen] = useState(true);
      return (
        <>
          <button data-testid="open-again" onClick={() => setOpen(true)} />
          <AddRecipientsModal open={open} projectId="proj_std" existingEmails={[]} suggestedAmount="3" ownerWallet={HOST} onClose={() => setOpen(false)} onAdded={() => setOpen(false)} />
        </>
      );
    }
    render(<Reopened />);
    const user = userEvent.setup();
    await user.click(screen.getByTestId('recipients-mode-contacts'));
    await user.clear(await screen.findByTestId('contacts-amount'));
    await put(user, 'contacts-amount', '8');
    await user.click(await screen.findByTestId('contact-use-wallet'));
    expect(screen.getByTestId('wallet-recipient-amount')).toHaveValue('8');
    await user.click(screen.getByTestId('wallet-recipient-review'));
    await user.click(screen.getByTestId('bound-confirm-send'));
    await waitFor(() => expect(screen.queryByTestId('bound-confirm')).toBeNull());

    await user.click(screen.getByTestId('open-again'));
    expect(screen.getByTestId('wallet-recipient-address')).toHaveValue('');
    expect(screen.getByTestId('wallet-recipient-name')).toHaveValue('');
    expect(screen.getByTestId('wallet-recipient-amount')).toHaveValue('3');
  });

  it('refuses an amount under the smallest gift before the review', async () => {
    mockApi(on);
    renderModal();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('recipients-mode-wallet'));
    await put(user, 'wallet-recipient-address', GUEST_A);
    await user.clear(screen.getByTestId('wallet-recipient-amount'));
    await user.type(screen.getByTestId('wallet-recipient-amount'), '0.5');
    await user.click(screen.getByTestId('wallet-recipient-review'));
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an amount of at least 1 XLM, such as 5 or 2.5, with up to 7 decimals.');
    expect(screen.queryByTestId('bound-confirm')).toBeNull();
  });
});
