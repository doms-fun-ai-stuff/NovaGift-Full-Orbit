import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { GUEST_A, GUEST_B, HOST } from '@/test/apiMocks';

const mocks = vi.hoisted(() => ({
  wallet: { connected: true, publicKey: '', liveAddress: vi.fn(), connect: vi.fn() },
  session: { wallet: null as string | null },
}));
vi.mock('@/stores/useWalletStore', () => ({ useWalletStore: { getState: () => mocks.wallet } }));
// The guard reads the session as the browser's storage holds it now (storedSessionWallet, in lib/session on this base).
vi.mock('@/lib/session', async (original) => ({ ...(await original<typeof import('@/lib/session')>()), storedSessionWallet: () => mocks.session.wallet }));

import { checkFundingAccount, FundingAccountError, requireFundingAccount, useFundingAccountGuard } from './accountGuard';

const A = HOST;
const B = GUEST_A;

describe('the funding account guard: live wallet = session wallet = project owner', () => {
  beforeEach(() => {
    mocks.wallet.connected = true;
    mocks.wallet.publicKey = A;
    mocks.wallet.liveAddress.mockReset().mockImplementation(async () => mocks.wallet.publicKey);
    mocks.wallet.connect.mockReset();
    mocks.session.wallet = A;
  });

  it('passes when the wallet, the session and the owner are the same account', async () => {
    expect(await checkFundingAccount(A)).toEqual({ ok: true, account: A });
    await expect(requireFundingAccount(A)).resolves.toBe(A);
  });

  it('the wallet was switched to another account: stops, and says which account is needed', async () => {
    mocks.wallet.publicKey = B;
    const result = await checkFundingAccount(A);
    expect(result).toMatchObject({ ok: false, reason: 'wallet_changed' });
    expect(result.ok === false && result.message).toBe(
      'Your wallet is now using account GAGD…Q2BS, not GAPW…23JP, the account that owns this event. Switch back to GAPW…23JP in your wallet to continue.',
    );
    await expect(requireFundingAccount(A)).rejects.toBeInstanceOf(FundingAccountError);
  });

  // Whether the wallet signed, and what it did with it, is not this check's to say: only what the caller knows is said.
  it('says what became of the wallet only as far as the page knows it: before the wallet, after an answer that may be a signature, and after a decline', async () => {
    const hook = renderHook(() => useFundingAccountGuard(A, true));
    await waitFor(() => expect(hook.result.current.status).toBe('ok'));
    mocks.wallet.publicKey = B;
    const said = async (ask: () => Promise<unknown>) => {
      let message = '';
      await act(async () => void (await ask().catch((error: Error) => (message = error.message))));
      return message.replace(/^Your wallet is now using account .*? the account that owns this event\. ?/, '').replace(/ ?Switch back to .*$/, '');
    };
    expect(await said(() => hook.result.current.require())).toBe('Your wallet was not asked.');
    expect(await said(() => hook.result.current.requireAfterAnswer(true))).toBe('NovaGift did not send the conversion (if your wallet sent it by itself, NovaGift finds it on Stellar).');
    // The page getting the focus back right after must not take that sentence away again.
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((hook.result.current as { message: string }).message).toContain('NovaGift did not send the conversion');
    expect(await said(() => hook.result.current.requireAfterAnswer(false)), 'declined: nothing needs saying').toBe('');
  });

  it("the wallet is the owner but the Studio session is another account's: stops", async () => {
    mocks.session.wallet = B;
    const result = await checkFundingAccount(A);
    expect(result).toMatchObject({ ok: false, reason: 'session_mismatch' });
    expect(result.ok === false && result.message).toMatch(/signed in to Studio as GAGD…Q2BS/);
  });

  it('wallet B with account A\'s session still in the browser (the stale session after a switch and reload): stops', async () => {
    mocks.wallet.publicKey = B;
    mocks.session.wallet = A;
    expect(await checkFundingAccount(A)).toMatchObject({ ok: false, reason: 'wallet_changed' });
  });

  it('wallet and session are the same account, but the event belongs to another: stops', async () => {
    mocks.wallet.publicKey = B;
    mocks.session.wallet = B;
    const result = await checkFundingAccount(A);
    expect(result).toMatchObject({ ok: false, reason: 'not_owner' });
    expect(result.ok === false && result.message).not.toMatch(/Switch back/);
  });

  it.each([
    ['no session', () => (mocks.session.wallet = null), 'no_session'],
    ['a disconnected wallet', () => (mocks.wallet.connected = false), 'no_wallet'],
    ['a wallet that cannot be read', () => mocks.wallet.liveAddress.mockRejectedValue(new Error('locked')), 'no_wallet'],
    ['a wallet that reports no account', () => mocks.wallet.liveAddress.mockResolvedValue(''), 'no_wallet'],
  ])('%s: stops', async (_what, arrange, reason) => {
    arrange();
    expect(await checkFundingAccount(A)).toMatchObject({ ok: false, reason });
  });

  it('an event with no owner on record: stops', async () => {
    expect(await checkFundingAccount(null)).toMatchObject({ ok: false, reason: 'no_owner' });
  });

  it('never opens a wallet window to find out: a disconnected wallet is not asked to connect', async () => {
    mocks.wallet.connected = false;
    await checkFundingAccount(A);
    expect(mocks.wallet.connect).not.toHaveBeenCalled();
    expect(mocks.wallet.liveAddress).not.toHaveBeenCalled();
  });

  describe('useFundingAccountGuard', () => {
    it('does nothing while it is off: no wallet read at all', async () => {
      const hook = renderHook(() => useFundingAccountGuard(A, false));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mocks.wallet.liveAddress).not.toHaveBeenCalled();
      expect(hook.result.current.status).toBe('off');
    });

    it('reads the account when the panel opens', async () => {
      const hook = renderHook(() => useFundingAccountGuard(A, true));
      expect(hook.result.current.status).toBe('checking');
      await waitFor(() => expect(hook.result.current).toMatchObject({ status: 'ok', account: A }));
    });

    it('notices a switch when the person comes back to the page, without any press', async () => {
      const hook = renderHook(() => useFundingAccountGuard(A, true));
      await waitFor(() => expect(hook.result.current.status).toBe('ok'));
      mocks.wallet.publicKey = B; // switched in the wallet app while the page was in the background
      act(() => void window.dispatchEvent(new Event('focus')));
      await waitFor(() => expect(hook.result.current).toMatchObject({ status: 'changed', reason: 'wallet_changed' }));
      // Switching back makes the panel usable again.
      mocks.wallet.publicKey = A;
      act(() => void window.dispatchEvent(new Event('focus')));
      await waitFor(() => expect(hook.result.current.status).toBe('ok'));
    });

    it('require() reads the wallet again at that moment and throws on a change', async () => {
      const hook = renderHook(() => useFundingAccountGuard(A, true));
      await waitFor(() => expect(hook.result.current.status).toBe('ok'));
      mocks.wallet.publicKey = GUEST_B;
      let error: unknown;
      await act(async () => {
        error = await hook.result.current.require().catch((e) => e);
      });
      expect(error).toBeInstanceOf(FundingAccountError);
      expect(hook.result.current.status).toBe('changed');
    });

    it('a slow earlier read never overwrites a later one', async () => {
      let releaseFirst: (value: string) => void = () => {};
      mocks.wallet.liveAddress.mockImplementationOnce(() => new Promise<string>((resolve) => (releaseFirst = resolve)));
      const hook = renderHook(() => useFundingAccountGuard(A, true));
      mocks.wallet.publicKey = B;
      act(() => void window.dispatchEvent(new Event('focus')));
      await waitFor(() => expect(hook.result.current.status).toBe('changed'));
      await act(async () => releaseFirst(A)); // the first read answers late, with the old account
      expect(hook.result.current.status).toBe('changed');
    });
  });
});
