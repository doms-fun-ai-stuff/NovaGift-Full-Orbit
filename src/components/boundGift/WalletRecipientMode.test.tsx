import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@/test-utils';
import userEvent from '@testing-library/user-event';
import { GUEST_A, HOST, mockApi, requestsOf } from '@/test/apiMocks';
import { signInHost, signOutHost } from '@/test/auraFixture';
import { WalletRecipientMode } from './WalletRecipientMode';

const BULK = 'POST /api/recipients/bulk';

describe('Add recipients, "To a wallet" (the part on its own)', () => {
  afterEach(() => {
    cleanup();
    signOutHost();
    vi.unstubAllGlobals();
  });

  it('says what this way does before anything is typed, and starts from the suggested amount', () => {
    mockApi({});
    render(<WalletRecipientMode projectId="proj_std" ownerWallet={HOST} suggestedAmount="3" onAdded={vi.fn()} />);
    expect(screen.getByText(/This recipient gets no email\. After you send, you share a link with them, and only the wallet you name here can open it and collect the gift\./)).toBeInTheDocument();
    expect(screen.getByTestId('wallet-recipient-amount')).toHaveValue('3');
  });

  it('D1: the review cautions an amount under the new-wallet minimum (the server\'s, 3 XLM here), and not an amount that can open a wallet', async () => {
    mockApi({});
    const user = userEvent.setup();
    render(<WalletRecipientMode projectId="proj_std" ownerWallet={HOST} suggestedAmount="2" onAdded={vi.fn()} />);
    await user.click(screen.getByTestId('wallet-recipient-address'));
    await user.paste(GUEST_A);
    await user.click(screen.getByTestId('wallet-recipient-review'));
    expect(await screen.findByTestId('bound-confirm-caution')).toHaveTextContent(
      '2 XLM is less than 3 XLM, the least that opens a new wallet on Stellar. If this wallet has never received XLM, the gift is refused when you add it, before anything is paid.',
    );
    await user.click(screen.getByTestId('bound-confirm-back'));
    await user.clear(screen.getByTestId('wallet-recipient-amount'));
    await user.type(screen.getByTestId('wallet-recipient-amount'), '3');
    await user.click(screen.getByTestId('wallet-recipient-review'));
    expect(screen.getByTestId('bound-confirm')).toBeInTheDocument();
    expect(screen.queryByTestId('bound-confirm-caution')).toBeNull();
  });

  it('Back from the review returns to what was typed and adds nothing; a typed address is taken trimmed and in capitals', async () => {
    signInHost(HOST);
    const api = mockApi({ [BULK]: { body: { created: 1 } } });
    const onAdded = vi.fn();
    const user = userEvent.setup();
    render(<WalletRecipientMode projectId="proj_std" ownerWallet={HOST} suggestedAmount="3" onAdded={onAdded} />);
    await user.click(screen.getByTestId('wallet-recipient-address'));
    await user.paste(GUEST_A.toLowerCase());
    await user.click(screen.getByTestId('wallet-recipient-review'));
    expect(screen.getByTestId('bound-confirm-wallet')).toHaveTextContent(GUEST_A);
    await user.click(screen.getByTestId('bound-confirm-back'));
    expect(screen.getByTestId('wallet-recipient-address')).toHaveValue(GUEST_A.toLowerCase());
    expect(requestsOf(api).filter((r) => r.key === BULK)).toEqual([]);

    await user.click(screen.getByTestId('wallet-recipient-review'));
    await user.click(screen.getByTestId('bound-confirm-send'));
    await waitFor(() => expect(onAdded).toHaveBeenCalledTimes(1));
    expect((requestsOf(api).find((r) => r.key === BULK)?.body as { recipients: Array<{ wallet: string }> }).recipients[0].wallet).toBe(GUEST_A);
  });
});
