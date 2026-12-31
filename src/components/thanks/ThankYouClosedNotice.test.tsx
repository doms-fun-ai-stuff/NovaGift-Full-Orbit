/**
 * The seam between the thank-you dialog and the account-isolation layer.
 *
 * When the wallet changes (most often: the sender signed out in another tab), lib/walletScope mounts every page
 * afresh. The open thank-you goes with them, which is right; but it used to go without a word, and the person was
 * left on a signed-out page with no idea where the note went. A notice that holds nothing private now takes its
 * place, outside the pages that are thrown away.
 *
 * Real session, wallet store and wallet scope; only fetch is a stand-in.
 */
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@/test-utils';
import { setSessionToken } from '@/lib/session';
import { useWalletScope, watchWalletScope } from '@/lib/walletScope';
import { useWalletStore } from '@/stores/useWalletStore';
import { GUEST_A, HOST, mockApi, requestsOf } from '@/test/apiMocks';
import { fakeSessionToken } from '@/test/auraFixture';
import { ThankYouClosedNotice } from './ThankYouClosedNotice';
import { ThankYouDetailDialog } from './ThankYouDetailDialog';
import { dismissThankYouClosed } from './thankYouClosed';

const NOTE = 'You made my day 💙 (private words)';
const OPEN = 'POST /api/thanks/notifications/n_ty_1/open';
const SIGN_IN = 'Sign in with the wallet that sent this gift to read it.';
const detail = {
  text: NOTE,
  recipientLabel: 'Bob',
  createdAt: '2026-12-22T15:00:00.000Z',
  read: true,
  gift: { projectId: 'proj_front_1', amount: '3', assetCode: 'XLM', presentation: null },
};
const SIGNAL = 'novagift.walletScope';

/** What another tab's write looks like in this one: storage already changed, then the event. */
function fromAnotherTab(key: string, newValue: string | null) {
  if (newValue === null) localStorage.removeItem(key);
  else localStorage.setItem(key, newValue);
  window.dispatchEvent(new StorageEvent('storage', { key, newValue, storageArea: localStorage }));
}
/** The other tab signs out: it removes the session and announces "no wallet" (see lib/walletScope). */
const signOutInAnotherTab = () =>
  act(() => {
    fromAnotherTab('auth_token', null);
    fromAnotherTab(SIGNAL, JSON.stringify({ wallet: '', at: Date.now(), id: Math.random() }));
  });

/** The app's shape: pages are keyed on the wallet scope and thrown away when it changes; the notice is outside them. */
function Shell({ open }: { open: string | null }) {
  const scope = useWalletScope();
  const [first] = useState(scope); // a page mounted afresh has nothing open: the item was the first page's own state
  const wallet = useWalletStore((s) => (s.connected && s.publicKey) || null);
  return (
    <>
      <div key={scope} data-testid="pages">
        <Page initial={scope === first ? open : null} wallet={wallet} />
      </div>
      <ThankYouClosedNotice />
    </>
  );
}
/** A page holds which item is open in its own state, as the bell and the list do: a remount forgets it. */
function Page({ initial, wallet }: { initial: string | null; wallet: string | null }) {
  const [id, setId] = useState(initial);
  return <ThankYouDetailDialog notificationId={id} wallet={wallet} onClose={() => setId(null)} />;
}
const nothingPrivate = () => {
  expect(document.body.textContent).not.toContain(NOTE);
  expect(document.body.textContent).not.toContain('Bob');
  expect(screen.queryByTestId('thank-you-text')).toBeNull();
  expect(screen.queryByTestId('thank-you-view-gift')).toBeNull();
};

function connect(wallet: string) {
  useWalletStore.setState({ connected: true, publicKey: wallet, walletType: 'freighter', accountUnconfirmed: false });
  setSessionToken(fakeSessionToken(wallet));
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined, accountUnconfirmed: false });
  watchWalletScope();
  dismissThankYouClosed();
});
afterEach(() => {
  cleanup();
  act(() => useWalletStore.setState({ connected: false, publicKey: '', walletType: undefined, accountUnconfirmed: false }));
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('a thank-you that was open when the wallet changed', () => {
  it('says why it closed and how to read it again, after a sign-out in another tab', async () => {
    connect(HOST);
    mockApi({ [OPEN]: { body: detail } });
    render(<Shell open="n_ty_1" />);
    expect(await screen.findByTestId('thank-you-text')).toHaveTextContent(NOTE);

    signOutInAnotherTab();

    // The same look that loses the note shows the reason: never a bare signed-out page.
    nothingPrivate();
    const notice = screen.getByTestId('thank-you-closed');
    expect(within(notice).getByTestId('thank-you-closed-why')).toHaveTextContent('This thank-you was closed because you signed out, or changed wallet, in another tab.');
    expect(within(notice).getByTestId('thank-you-denied')).toHaveTextContent(SIGN_IN);
    expect(within(notice).getByTestId('thank-you-closed-how')).toHaveTextContent('It is kept for you: open it again from the bell, or from Thank-yous on the Activity page.');
    // The notice is the dialog now: one of them, with a heading and a way out.
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(within(notice).getByRole('heading', { name: 'Thank-you closed' })).toBeVisible();

    fireEvent.click(within(notice).getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('thank-you-closed')).toBeNull();
    nothingPrivate();
  });

  it('says so while the note was still on its way, and the late answer is never shown', async () => {
    connect(HOST);
    const api = mockApi({ [OPEN]: { body: detail } });
    const answer = api.getMockImplementation()!;
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    api.mockImplementation(async (input, init) => {
      if (String(input).includes('/api/thanks/notifications/')) await gate;
      return answer(input, init);
    });
    render(<Shell open="n_ty_1" />);
    expect(await screen.findByText('Opening…')).toBeVisible();

    signOutInAnotherTab();
    expect(screen.getByTestId('thank-you-closed-why')).toBeVisible();

    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    nothingPrivate();
    expect(screen.getByTestId('thank-you-denied')).toHaveTextContent(SIGN_IN);
    expect(requestsOf(api).filter((r) => r.key === OPEN)).toHaveLength(1);
  });

  it('names the wallet change when it happened in this tab', async () => {
    connect(HOST);
    mockApi({ [OPEN]: { body: detail } });
    render(<Shell open="n_ty_1" />);
    await screen.findByTestId('thank-you-text');

    // The wallet app moved to another account: the store reports the new one, in this tab.
    act(() => useWalletStore.setState({ connected: true, publicKey: GUEST_A, walletType: 'freighter', accountUnconfirmed: false }));

    nothingPrivate();
    expect(screen.getByTestId('thank-you-closed-why')).toHaveTextContent('This thank-you was closed because the connected wallet changed.');
    expect(screen.getByTestId('thank-you-denied')).toHaveTextContent(SIGN_IN);
  });

  it('says nothing when no thank-you was open', async () => {
    connect(HOST);
    mockApi({ [OPEN]: { body: detail } });
    render(<Shell open={null} />);
    signOutInAnotherTab();
    expect(screen.queryByTestId('thank-you-closed')).toBeNull();
  });

  it('says nothing when the person closed the thank-you before the wallet changed', async () => {
    connect(HOST);
    mockApi({ [OPEN]: { body: detail } });
    render(<Shell open="n_ty_1" />);
    await screen.findByTestId('thank-you-text');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('thank-you-detail')).toBeNull();
    signOutInAnotherTab();
    expect(screen.queryByTestId('thank-you-closed')).toBeNull();
  });

  it('says nothing when the page with the open thank-you is simply left (no wallet change)', async () => {
    connect(HOST);
    mockApi({ [OPEN]: { body: detail } });
    const { rerender } = render(<Shell open="n_ty_1" />);
    await screen.findByTestId('thank-you-text');
    rerender(<ThankYouClosedNotice />); // the page is gone (the browser's Back button), the wallet is the same
    expect(screen.queryByTestId('thank-you-closed')).toBeNull();
    nothingPrivate();
  });

  it('holds nothing of the thank-you: no id, no words, nothing in storage', async () => {
    connect(HOST);
    mockApi({ [OPEN]: { body: detail } });
    render(<Shell open="n_ty_1" />);
    await screen.findByTestId('thank-you-text');
    signOutInAnotherTab();
    const notice = screen.getByTestId('thank-you-closed');
    expect(notice.outerHTML).not.toContain('n_ty_1');
    expect(notice.outerHTML).not.toContain('proj_front_1');
    expect(JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })).not.toContain('private words');
  });
});
