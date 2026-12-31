/**
 * The simulated wallet's window (local rig only): what a person sees and can do with it, with the keyboard
 * alone as well. Real transactions built here; the window draws what devWalletPrompt.ts decodes from them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Account, Asset, Memo, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { askDevWallet, pendingRequest } from '@/lib/wallet/devWalletPrompt';
import { DISTRIBUTION, HOST, TEST_SETTINGS } from '@/test/apiMocks';

// Public addresses only: this window never holds a key.
const address = (publicKey: string) => ({ publicKey: () => publicKey });
const owner = address(HOST);
const distribution = address(DISTRIBUTION);
const issuer = address(TEST_SETTINGS.usdc.issuer);
const short = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;
const inSeconds = (seconds: number) => Math.floor(Date.now() / 1000) + seconds;

const builder = (memo?: Memo) => new TransactionBuilder(new Account(owner.publicKey(), '41'), { fee: '100', networkPassphrase: Networks.TESTNET, ...(memo ? { memo } : {}) });
const conversion = (maxTime = inSeconds(30)) =>
  builder()
    .addOperation(
      Operation.pathPaymentStrictReceive({ sendAsset: new Asset('USDC', issuer.publicKey()), sendMax: '1.206', destination: owner.publicKey(), destAsset: Asset.native(), destAmount: '6', path: [] }),
    )
    .setTimebounds(0, maxTime)
    .build()
    .toXDR();
const payment = (maxTime = inSeconds(120)) =>
  builder(Memo.text('NG-ABCDEFGHIJ'))
    .addOperation(Operation.payment({ destination: distribution.publicKey(), asset: Asset.native(), amount: '6' }))
    .setTimebounds(0, maxTime)
    .build()
    .toXDR();
const other = () =>
  builder()
    .addOperation(Operation.accountMerge({ destination: distribution.publicKey() }))
    .setTimebounds(0, inSeconds(60))
    .build()
    .toXDR();

/** Asks the wallet, as the dev wallet does, and waits for its window. */
async function ask(xdr: string) {
  const outcome = { answered: false, approved: null as boolean | null };
  await act(async () => {
    void askDevWallet(xdr, Networks.TESTNET, owner.publicKey()).then((approved) => {
      outcome.answered = true;
      outcome.approved = approved;
    });
  });
  const window = await screen.findByTestId('dev-wallet-prompt');
  return { outcome, window, approve: within(window).getByTestId('dev-wallet-approve'), decline: within(window).getByTestId('dev-wallet-decline') };
}
/** Approve answers once the short hold after opening is over. */
const ready = (approve: HTMLElement) => waitFor(() => expect(approve).toHaveAttribute('aria-disabled', 'false'));
const closed = () => waitFor(() => expect(screen.queryByTestId('dev-wallet-prompt')).toBeNull());

beforeEach(() => {
  vi.stubEnv('VITE_HORIZON_URL', 'http://127.0.0.1:8000');
});
afterEach(async () => {
  // A window a failed test left open would sit in front of the next test.
  const { answerRequest } = await import('@/lib/wallet/devWalletPrompt');
  await act(async () => {
    for (let open = pendingRequest(); open; open = pendingRequest()) answerRequest(open.id, false);
  });
  document.body.querySelectorAll('[data-test-opener]').forEach((el) => el.remove());
  vi.unstubAllEnvs();
});

describe('the simulated wallet window', () => {
  it('is titled as a simulated wallet for the local rig and is a modal dialog with a name', async () => {
    const { window } = await ask(conversion());
    expect(window).toHaveAttribute('role', 'dialog');
    expect(window).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByRole('dialog', { name: 'Approve this conversion?' })).toBe(window);
    expect(within(window).getByTestId('dev-wallet-banner')).toHaveTextContent('Simulated wallet · local rig');
    expect(window).toHaveTextContent('This stands in for a wallet app. It is not a real wallet and holds no real money.');
    expect(window).toHaveTextContent('Everything below is read from the transaction the page asked this wallet to sign, not from the page.');
  });

  it('the conversion, in the words of the first approval', async () => {
    const { window } = await ask(conversion());
    const part = (id: string) => within(window).getByTestId(id);
    expect(part('dev-wallet-summary')).toHaveTextContent('Convert at most 1.2060000 USDC into exactly 6 XLM, into this same account.');
    expect(part('dev-wallet-what')).toHaveTextContent(`USDC issued by ${short(issuer.publicKey())}.`);
    expect(part('dev-wallet-memo')).toHaveTextContent('No memo.');
    expect(part('dev-wallet-account')).toHaveTextContent(owner.publicKey());
    expect(part('dev-wallet-account')).toHaveTextContent("This wallet's account.");
    expect(part('dev-wallet-network')).toHaveTextContent('Local simulation');
    expect(part('dev-wallet-network')).toHaveTextContent('A simulated ledger on this computer, not a public network. Passphrase: Test SDF Network ; September 2015');
    expect(part('dev-wallet-fee')).toHaveTextContent('At most 0.00001 XLM, paid by the signing account on top of the amount above.');
    expect(part('dev-wallet-time')).toHaveTextContent(/^Time limitIt must reach the network by .+, in (30|29) seconds\. After that it cannot happen\.$/);
    expect(within(window).queryByTestId('dev-wallet-warnings')).toBeNull();
    expect(within(window).queryByTestId('dev-wallet-destination')).toBeNull();
  });

  it('the payment, in the words of the second approval: amount, the account in full, the memo', async () => {
    const { window } = await ask(payment());
    const part = (id: string) => within(window).getByTestId(id);
    expect(screen.getByRole('dialog', { name: 'Approve this payment?' })).toBe(window);
    expect(part('dev-wallet-summary')).toHaveTextContent(`Pay 6 XLM to ${short(distribution.publicKey())}.`);
    expect(part('dev-wallet-destination')).toHaveTextContent(distribution.publicKey());
    expect(part('dev-wallet-destination')).toHaveTextContent('A wallet cannot know whose account this is. Check it against the destination the page shows.');
    expect(part('dev-wallet-memo')).toHaveTextContent('NG-ABCDEFGHIJ (text)');
    expect(part('dev-wallet-time')).toHaveTextContent(/, in (2 minutes|1 minute 59 seconds)\. After that it cannot happen\.$/);
  });

  it('any other transaction names its operations and warns in plain words', async () => {
    const { window } = await ask(other());
    expect(screen.getByRole('dialog', { name: 'Approve this transaction?' })).toBe(window);
    expect(within(window).getByTestId('dev-wallet-summary')).toHaveTextContent('This transaction has 1 operation that this simulated wallet does not put into plain words.');
    expect(within(window).getByTestId('dev-wallet-operations')).toHaveTextContent('close this account and send everything it holds to another (accountMerge)');
    expect(within(window).getByRole('alert')).toHaveTextContent('Approving signs all of it, exactly as built. Decline unless you know what every operation does.');
  });

  it('Approve answers yes and closes the window', async () => {
    const { outcome, approve } = await ask(conversion());
    await ready(approve);
    await userEvent.click(approve);
    await closed();
    expect(outcome).toEqual({ answered: true, approved: true });
  });

  it('Decline answers no and closes the window', async () => {
    const { outcome, decline } = await ask(payment());
    await userEvent.click(decline);
    await closed();
    expect(outcome).toEqual({ answered: true, approved: false });
  });

  it('a click that arrives as the window opens cannot approve: Approve is switched off for a moment, Decline never is', async () => {
    const { outcome, approve, decline } = await ask(conversion());
    expect(approve).toHaveAttribute('aria-disabled', 'true');
    expect(decline).toBeEnabled();
    await userEvent.click(approve);
    fireEvent.click(approve);
    expect(outcome.answered).toBe(false);
    await ready(approve);
    expect(outcome.answered).toBe(false);
  });

  it('during that moment Approve is still where Tab expects it, so a quick Tab, Tab, Enter does not land on Decline', async () => {
    const { outcome, approve, decline, window } = await ask(conversion());
    await waitFor(() => expect(window.contains(document.activeElement)).toBe(true));
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(decline);
    await user.tab();
    expect(document.activeElement).toBe(approve);
    await user.keyboard('{Enter}');
    // Too early to approve, and it did not decline either: the request is still open.
    expect(outcome.answered).toBe(false);
    await ready(approve);
    await user.keyboard('{Enter}');
    await closed();
    expect(outcome.approved).toBe(true);
  });

  it('clicking beside the window is not an answer', async () => {
    const { outcome } = await ask(conversion());
    await userEvent.click(screen.getByTestId('dev-wallet-overlay'));
    // Nothing behind the window can be pressed while it is open, and a press there is not an answer either.
    expect(document.body.style.pointerEvents).toBe('none');
    fireEvent.pointerDown(document.body);
    fireEvent.mouseDown(document.body);
    fireEvent.click(document.body);
    expect(outcome.answered).toBe(false);
    expect(screen.getByTestId('dev-wallet-prompt')).toBeInTheDocument();
  });

  it('past its time limit the request says so and cannot be approved; Decline still closes it', async () => {
    const { outcome, approve, decline, window } = await ask(conversion(inSeconds(-5)));
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 600))));
    expect(approve).toBeDisabled();
    expect(within(window).getByTestId('dev-wallet-time')).toHaveTextContent("By this device's clock that time has passed.");
    expect(within(window).getByTestId('dev-wallet-expired')).toHaveTextContent(
      "By this device's clock the time limit has passed, so Approve is switched off. Decline closes this request without signing.",
    );
    await userEvent.click(approve);
    expect(outcome.answered).toBe(false);
    await userEvent.click(decline);
    await closed();
    expect(outcome.approved).toBe(false);
  });

  it('two requests: the second window opens when the first is answered, with its own text', async () => {
    const first = await ask(conversion());
    const second = { approved: null as boolean | null };
    await act(async () => {
      void askDevWallet(payment(), Networks.TESTNET, owner.publicKey()).then((approved) => {
        second.approved = approved;
      });
    });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByTestId('dev-wallet-summary')).toHaveTextContent('Convert at most');
    await userEvent.click(first.decline);
    await waitFor(() => expect(screen.getByTestId('dev-wallet-summary')).toHaveTextContent('Pay 6 XLM'));
    // A new window holds Approve again: the click that answered the first cannot answer the second.
    expect(screen.getByTestId('dev-wallet-approve')).toHaveAttribute('aria-disabled', 'true');
    expect(second.approved).toBeNull();
    await userEvent.click(screen.getByTestId('dev-wallet-decline'));
    await closed();
    expect(second.approved).toBe(false);
  });
});

/**
 * From the second review ("the prompt refreshes its displayed time once a
 * second and its click handler uses that rendered value", and "the independent wallet window remains mounted
 * with the original account"). Both tests fail on build 0b421dd.
 */
describe('the simulated wallet window at its time limit, and when its account is gone', () => {
  it('Approve pressed after the limit, before the window has drawn itself again: nothing is approved, and the window then says the time has passed', async () => {
    const limit = inSeconds(30);
    const { outcome, window, approve } = await ask(conversion(limit));
    await ready(approve);
    expect(within(window).queryByTestId('dev-wallet-expired')).toBeNull();
    // The clock moves past the limit while the window still shows what it drew before it (no timer has run).
    const clock = vi.spyOn(Date, 'now').mockReturnValue(limit * 1000 + 120);
    try {
      expect(approve, 'as last drawn, Approve still looks pressable').toHaveAttribute('aria-disabled', 'false');
      fireEvent.click(approve);
      await waitFor(() => expect(within(window).getByTestId('dev-wallet-expired')).toBeInTheDocument());
      expect(outcome.answered, 'the press approved nothing').toBe(false);
      expect(approve).toBeDisabled();
      expect(within(window).getByTestId('dev-wallet-time')).toHaveTextContent("By this device's clock that time has passed.");
      fireEvent.click(approve);
      expect(outcome.answered).toBe(false);
    } finally {
      clock.mockRestore();
    }
    fireEvent.click(within(window).getByTestId('dev-wallet-decline'));
    await closed();
    expect(outcome).toEqual({ answered: true, approved: false });
  });

  it('nobody answers until the time limit: the window closes by itself, and nothing was approved', async () => {
    const { outcome } = await ask(conversion(inSeconds(2)));
    await waitFor(() => expect(screen.queryByTestId('dev-wallet-prompt')).toBeNull(), { timeout: 4000 });
    expect(outcome).toEqual({ answered: true, approved: false });
  });

  it('the request\'s account or session is no longer current: the window closes by itself, and nothing was approved', async () => {
    let current = true;
    const outcome = { answered: false, approved: null as boolean | null, closedByWallet: false };
    await act(async () => {
      void askDevWallet(payment(), Networks.TESTNET, owner.publicKey(), { stillCurrent: () => current, onClosed: () => (outcome.closedByWallet = true) }).then((approved) => {
        outcome.answered = true;
        outcome.approved = approved;
      });
    });
    const window = await screen.findByTestId('dev-wallet-prompt');
    expect(within(window).getByTestId('dev-wallet-destination')).toHaveTextContent(distribution.publicKey());
    current = false;
    // Nobody presses anything and no event is fired: the wallet looks for itself, a few times a second.
    await closed();
    expect(outcome).toEqual({ answered: true, approved: false, closedByWallet: true });
    expect(document.body).not.toHaveTextContent(distribution.publicKey());
  });
});

describe('the simulated wallet window with the keyboard alone', () => {
  function opener() {
    const button = document.createElement('button');
    button.textContent = 'Convert in my wallet';
    button.setAttribute('data-test-opener', '');
    document.body.appendChild(button);
    button.focus();
    return button;
  }

  it('focus moves into the window when it opens, onto its text and not onto a button', async () => {
    opener();
    const { window, approve, decline } = await ask(conversion());
    await waitFor(() => expect(window.contains(document.activeElement)).toBe(true));
    expect(document.activeElement).toBe(within(window).getByTestId('dev-wallet-text'));
    expect(document.activeElement).not.toBe(approve);
    expect(document.activeElement).not.toBe(decline);
  });

  it('Tab reaches Decline, then Approve, and never leaves the window', async () => {
    const outside = opener();
    const { window, approve, decline } = await ask(conversion());
    await ready(approve);
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(decline);
    await user.tab();
    expect(document.activeElement).toBe(approve);
    for (let n = 0; n < 6; n++) {
      await user.tab();
      expect(window.contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(outside);
    }
    for (let n = 0; n < 6; n++) {
      await user.tab({ shift: true });
      expect(window.contains(document.activeElement)).toBe(true);
    }
  });

  // Review, prompt: at 390 px the row was reversed by CSS (flex-col-reverse), so Approve was seen first while
  // Tab reached Decline first. The row is never reversed now; the browser check of the positions is in
  // tests/rig/usdc/prompt.spec.ts.
  it('Decline comes before Approve in the document, and no style reverses the row at any width', async () => {
    const { window, approve, decline } = await ask(conversion());
    const row = within(window).getByTestId('dev-wallet-actions');
    expect([...row.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['Decline', 'Approve']);
    expect(decline.compareDocumentPosition(approve) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.className).not.toMatch(/reverse/);
    expect(`${approve.className} ${decline.className}`).not.toMatch(/(^|\s)(sm:|md:|lg:)?-?order-/);
  });

  it('Enter on Approve approves; focus goes back to the control it came from', async () => {
    const outside = opener();
    const { outcome, approve } = await ask(conversion());
    await ready(approve);
    const user = userEvent.setup();
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(approve);
    await user.keyboard('{Enter}');
    await closed();
    expect(outcome.approved).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(outside));
  });

  it('Space on Decline declines; Escape declines too', async () => {
    const outside = opener();
    const first = await ask(payment());
    const user = userEvent.setup();
    await user.tab();
    expect(document.activeElement).toBe(first.decline);
    await user.keyboard(' ');
    await closed();
    expect(first.outcome.approved).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(outside));

    const second = await ask(payment());
    await waitFor(() => expect(second.window.contains(document.activeElement)).toBe(true));
    await user.keyboard('{Escape}');
    await closed();
    expect(second.outcome.approved).toBe(false);
  });

  it('a key still held from the press that opened the window approves nothing', async () => {
    opener();
    const { outcome, window } = await ask(conversion());
    await waitFor(() => expect(window.contains(document.activeElement)).toBe(true));
    const user = userEvent.setup();
    await user.keyboard('{Enter}{Enter} ');
    expect(outcome.answered).toBe(false);
  });

  it('focus is given back even when the control it came from is switched off for a moment', async () => {
    const outside = opener();
    const { decline } = await ask(conversion());
    outside.disabled = true;
    await userEvent.click(decline);
    await closed();
    expect(document.activeElement).not.toBe(outside);
    outside.disabled = false;
    await waitFor(() => expect(document.activeElement).toBe(outside));
  });

  it('the page behind the window is hidden from assistive technology while it is open', async () => {
    const outside = opener();
    const page = document.createElement('main');
    page.setAttribute('data-test-opener', '');
    page.appendChild(outside);
    document.body.appendChild(page);
    await ask(conversion());
    await waitFor(() => expect(page).toHaveAttribute('aria-hidden', 'true'));
  });
});
