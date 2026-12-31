/**
 * The funding account guard and a session that changes in another tab (from a review:
 * the outcome "session cleared in another tab"). The real session module is used here, on purpose:
 * another tab changes only the browser's storage. On the build the review was written against, the session
 * module kept its own copy of the token and the guard read that copy, so a sign-out in another tab went
 * unnoticed. On the reservation base the session module reads the browser's storage itself (lib/session,
 * storedSessionWallet), which is what the guard uses.
 * The tokens are made up here (no signature, no server) and never printed.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { GUEST_A, HOST } from '@/test/apiMocks';

const mocks = vi.hoisted(() => ({ wallet: { connected: true, publicKey: '', liveAddress: vi.fn(), connect: vi.fn() } }));
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => mocks.wallet } }));

import { clearSessionToken, getSessionToken, setSessionToken } from '@/lib/session';
import { checkFundingAccount, FundingAccountError, useFundingAccountGuard } from './accountGuard';

const base64url = (value: object) => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const sessionFor = (account: string) => `${base64url({ alg: 'none' })}.${base64url({ sub: account, exp: Math.floor(Date.now() / 1000) + 3600 })}.x`;
/** What another tab does: it changes the browser's storage, and this tab only hears the storage event. */
const otherTab = (change: () => void) =>
  act(() => {
    change();
    window.dispatchEvent(new StorageEvent('storage', { key: 'auth_token' }));
  });

beforeEach(() => {
  clearSessionToken();
  localStorage.clear();
  mocks.wallet.connected = true;
  mocks.wallet.publicKey = HOST;
  mocks.wallet.liveAddress.mockReset().mockImplementation(async () => mocks.wallet.publicKey);
  setSessionToken(sessionFor(HOST));
});

describe('the session as the browser holds it now, not as this tab remembers it', () => {
  it('signed out in another tab: the guard reports it at once', async () => {
    const { result } = renderHook(() => useFundingAccountGuard(HOST, true));
    await waitFor(() => expect(result.current.status).toBe('ok'));
    await otherTab(() => localStorage.removeItem('auth_token'));
    await waitFor(() => expect(result.current).toMatchObject({ status: 'changed', reason: 'no_session' }));
    // On this base the session module reads the browser's storage too: this tab has no session left to send.
    expect(getSessionToken()).toBeNull();
  });

  it('signed out in another tab, and no event reached this tab: the check before an approval and the check after the wallet answered both stop', async () => {
    const { result } = renderHook(() => useFundingAccountGuard(HOST, true));
    await waitFor(() => expect(result.current.status).toBe('ok'));
    localStorage.removeItem('auth_token');
    expect(await checkFundingAccount(HOST)).toMatchObject({ ok: false, reason: 'no_session' });
    await act(async () => {
      await expect(result.current.require()).rejects.toBeInstanceOf(FundingAccountError);
    });
    await act(async () => {
      await expect(result.current.requireAfterAnswer()).rejects.toMatchObject({ reason: 'no_session', message: expect.stringContaining('NovaGift did not send the conversion (if your wallet sent it by itself, NovaGift finds it on Stellar).') });
    });
    expect(result.current.status).toBe('changed');
  });

  it('another account signed in from another tab: the guard stops, naming the session\'s account', async () => {
    const { result } = renderHook(() => useFundingAccountGuard(HOST, true));
    await waitFor(() => expect(result.current.status).toBe('ok'));
    await otherTab(() => localStorage.setItem('auth_token', sessionFor(GUEST_A)));
    await waitFor(() => expect(result.current).toMatchObject({ status: 'changed', reason: 'session_mismatch' }));
  });

  it('signed in again as the owner in another tab: the guard is satisfied again', async () => {
    const { result } = renderHook(() => useFundingAccountGuard(HOST, true));
    await waitFor(() => expect(result.current.status).toBe('ok'));
    await otherTab(() => localStorage.removeItem('auth_token'));
    await waitFor(() => expect(result.current.status).toBe('changed'));
    await otherTab(() => localStorage.setItem('auth_token', sessionFor(HOST)));
    await waitFor(() => expect(result.current).toMatchObject({ status: 'ok', account: HOST }));
  });

  it('a stored session that has expired counts as none', async () => {
    localStorage.setItem('auth_token', `${base64url({ alg: 'none' })}.${base64url({ sub: HOST, exp: Math.floor(Date.now() / 1000) - 10 })}.x`);
    expect(await checkFundingAccount(HOST)).toMatchObject({ ok: false, reason: 'no_session' });
  });
});

// f6: the event page watches the account with its own guard beside the funding card's. What one of them learns
// (a check before an approval, the check after a wallet answered) the other must show too, without waiting
// for a focus or storage event of its own.
describe('two guards on one page: what one learns, the other shows', () => {
  it('the card\'s check after a wallet answer finds another account: the page\'s guard reports it too, in the same words', async () => {
    const card = renderHook(() => useFundingAccountGuard(HOST, true));
    const page = renderHook(() => useFundingAccountGuard(HOST, true));
    await waitFor(() => expect(card.result.current.status).toBe('ok'));
    await waitFor(() => expect(page.result.current.status).toBe('ok'));
    mocks.wallet.publicKey = GUEST_A; // switched in the wallet app; no event reaches the page
    await act(async () => {
      await expect(card.result.current.requireAfterAnswer()).rejects.toBeInstanceOf(FundingAccountError);
    });
    await waitFor(() => expect(page.result.current).toMatchObject({ status: 'changed', reason: 'wallet_changed' }));
    expect((page.result.current as { message: string }).message).toContain('NovaGift did not send the conversion (if your wallet sent it by itself, NovaGift finds it on Stellar).');
    // And back: the next check that finds the owner again is heard by the other as well.
    mocks.wallet.publicKey = HOST;
    await act(async () => void (await page.result.current.recheck()));
    await waitFor(() => expect(card.result.current.status).toBe('ok'));
  });

  it('guards that agree do not keep asking each other: one press, a bounded number of account reads', async () => {
    const card = renderHook(() => useFundingAccountGuard(HOST, true));
    const page = renderHook(() => useFundingAccountGuard(HOST, true));
    await waitFor(() => expect(card.result.current.status).toBe('ok'));
    await waitFor(() => expect(page.result.current.status).toBe('ok'));
    mocks.wallet.liveAddress.mockClear();
    await act(async () => void (await card.result.current.require()));
    await new Promise((done) => setTimeout(done, 50));
    expect(mocks.wallet.liveAddress.mock.calls.length).toBe(1);
    mocks.wallet.publicKey = GUEST_A;
    await act(async () => void (await card.result.current.require().catch(() => {})));
    await waitFor(() => expect(page.result.current.status).toBe('changed'));
    await new Promise((done) => setTimeout(done, 50));
    expect(mocks.wallet.liveAddress.mock.calls.length).toBeLessThanOrEqual(4);
  });

  it('a guard that is off hears nothing and reads nothing', async () => {
    const card = renderHook(() => useFundingAccountGuard(HOST, true));
    const off = renderHook(() => useFundingAccountGuard(HOST, false));
    await waitFor(() => expect(card.result.current.status).toBe('ok'));
    mocks.wallet.publicKey = GUEST_A;
    await act(async () => void (await card.result.current.require().catch(() => {})));
    await new Promise((done) => setTimeout(done, 30));
    expect(off.result.current.status).toBe('off');
  });
});
