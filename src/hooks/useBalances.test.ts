import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { announceBalanceChange } from '@/lib/walletBalance';
import { useBalances } from './useBalances';

describe('useBalances', () => {
  it('returns balances on success', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({
        ok: true,
        xlm: '100.5',
        balances: [{ code: 'XLM', issuer: null, balance: '100.5' }],
      }), { status: 200 }),
    );

    const { result } = renderHook(() => useBalances('GTEST'));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.xlm).toBe('100.5');
    expect(result.current.balances).toHaveLength(1);
    expect(result.current.unfunded).toBe(false);
    expect(result.current.err).toBeNull();

    fetchSpy.mockRestore();
  });

  it('treats 404 as non-fatal unfunded state (not an error)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({
        ok: false,
        error: 'ACCOUNT_NOT_FOUND',
        code: 'ACCOUNT_NOT_FOUND',
      }), { status: 404 }),
    );

    const { result } = renderHook(() => useBalances('GUNFUNDED'));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.xlm).toBe('0');
    expect(result.current.balances).toEqual([]);
    expect(result.current.unfunded).toBe(true);
    expect(result.current.err).toBeNull();

    fetchSpy.mockRestore();
  });

  it('treats ACCOUNT_NOT_FOUND code on 200 as non-fatal unfunded state', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({
        ok: false,
        error: 'ACCOUNT_NOT_FOUND',
      }), { status: 200 }),
    );

    const { result } = renderHook(() => useBalances('GUNFUNDED2'));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.unfunded).toBe(true);
    expect(result.current.err).toBeNull();

    fetchSpy.mockRestore();
  });

  it('sets err on non-404 failure', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({
        ok: false,
        error: 'Internal server error',
      }), { status: 500 }),
    );

    const { result } = renderHook(() => useBalances('GFAIL'));

    await waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.err).toBe('Internal server error');
    expect(result.current.unfunded).toBe(false);

    fetchSpy.mockRestore();
  });

  it('XLM is the native balance, not a token that somebody issued under that name, whichever comes first', async () => {
    const issued = { code: 'XLM', issuer: 'GISSUER', balance: '17' };
    const answer = (balances: unknown[], xlm: string) =>
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, xlm, balances }), { status: 200 }));
    const fetchSpy = answer([issued, { code: 'XLM', issuer: null, balance: '2' }], '17');
    const first = renderHook(() => useBalances('GTWO'));
    await waitFor(() => expect(first.result.current.readFor).toBe('GTWO'));
    expect(first.result.current.xlm).toBe('2');
    answer([issued], '4');
    const second = renderHook(() => useBalances('GNONE'));
    await waitFor(() => expect(second.result.current.readFor).toBe('GNONE'));
    expect(second.result.current.xlm, "no native row: the server's own figure").toBe('4');
    fetchSpy.mockRestore();
  });

  it('only the answer that the account was not found says so; another 404 is a failure', async () => {
    const answer = (body: unknown) => vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(body), { status: 404 }));
    const fetchSpy = answer({ ok: false, error: { code: 'ACCOUNT_NOT_FOUND', message: 'Account not found on the network' } }); // as the server says it
    const known = renderHook(() => useBalances('GNEW'));
    await waitFor(() => expect(known.result.current.unfunded).toBe(true));
    expect(known.result.current.err).toBeNull();
    answer({ error: 'Not found' });
    const route = renderHook(() => useBalances('GROUTE'));
    await waitFor(() => expect(route.result.current.err).not.toBeNull());
    expect(route.result.current.unfunded).toBe(false);
    fetchSpy.mockRestore();
  });

  // Review 6, S2.
  it('drops an answer that belongs to an earlier wallet, and says whose balance it shows', async () => {
    const waiting: Record<string, (xlm: string) => void> = {};
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => new Promise((resolve) => {
      waiting[String(url).split('/').pop()!] = (xlm) => resolve(new Response(JSON.stringify({ ok: true, xlm, balances: [{ code: 'XLM', issuer: null, balance: xlm }] })));
    }));
    const { result, rerender } = renderHook(({ account }) => useBalances(account), { initialProps: { account: 'GFIRST' } });
    rerender({ account: 'GSECOND' });
    await act(async () => waiting.GSECOND('2'));
    expect(result.current).toMatchObject({ xlm: '2', readFor: 'GSECOND', loading: false });
    await act(async () => waiting.GFIRST('100'));
    expect(result.current).toMatchObject({ xlm: '2', readFor: 'GSECOND', loading: false });
    fetchSpy.mockRestore();
  });

  /** A server whose answers are given by the test, and the accounts it was asked for, in order. */
  function held() {
    const asked: Array<{ account: string; answer: (body: unknown) => void }> = [];
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => new Promise((resolve) => {
      asked.push({ account: String(url).split('/').pop()!, answer: (body) => resolve(new Response(JSON.stringify(body))) });
    }));
    const holds = (xlm: string) => ({ ok: true, xlm, balances: [{ code: 'XLM', issuer: null, balance: xlm }] });
    return { asked, spy, holds, accounts: () => asked.map((one) => one.account) };
  }

  it("a change of wallet: the other account's figures, and its failure, are never shown for this one, and it says that it is reading", async () => {
    const { asked, spy, holds } = held();
    const { result, rerender } = renderHook(({ account }) => useBalances(account), { initialProps: { account: 'GFIRST' as string | null } });
    expect(result.current).toMatchObject({ xlm: '0', loading: true, err: null }); // from the first moment on
    await act(async () => asked[0].answer(holds('100')));
    expect(result.current).toMatchObject({ xlm: '100', loading: false, readFor: 'GFIRST' });
    rerender({ account: 'GSECOND' });
    expect(result.current).toMatchObject({ xlm: '0', balances: [], unfunded: false, loading: true, readFor: 'GFIRST' });
    await act(async () => asked[1].answer({ ok: false, error: 'Internal server error' }));
    expect(result.current).toMatchObject({ xlm: '0', loading: false, err: 'Internal server error' });
    rerender({ account: 'GTHIRD' });
    expect(result.current).toMatchObject({ loading: true, err: null });
    await act(async () => asked[2].answer({ ok: false, error: 'ACCOUNT_NOT_FOUND' }));
    expect(result.current).toMatchObject({ unfunded: true, loading: false });
    rerender({ account: 'GFOURTH' });
    expect(result.current).toMatchObject({ unfunded: false, loading: true });
    rerender({ account: null });
    expect(result.current).toMatchObject({ xlm: '0', balances: [], unfunded: false, loading: false, err: null });
    spy.mockRestore();
  });

  it('a change that was confirmed is read at once, however short a time ago the last reading was; one of another wallet is not, and nothing is heard after leaving', async () => {
    const { asked, spy, holds, accounts } = held();
    const { result, unmount } = renderHook(() => useBalances('GMINE'));
    await act(async () => asked[0].answer(holds('100')));
    act(() => announceBalanceChange('GTHEIRS'));
    act(() => result.current.readAgain()); // somebody came back to the page: not twice in half a minute
    expect(accounts()).toEqual(['GMINE']);
    act(() => announceBalanceChange('GMINE'));
    expect(accounts()).toEqual(['GMINE', 'GMINE']);
    expect(result.current, 'the last figures stay until the new ones are there').toMatchObject({ xlm: '100', loading: true });
    await act(async () => asked[1].answer(holds('94')));
    expect(result.current).toMatchObject({ xlm: '94', loading: false });
    unmount();
    announceBalanceChange('GMINE');
    expect(accounts()).toHaveLength(2);
    spy.mockRestore();
  });

  it('two that ask in the same moment are answered by one request; whoever asks later gets an answer of its own', async () => {
    const { asked, spy, holds, accounts } = held();
    // The header and the page's own line, as development runs them: each effect twice.
    const both = renderHook(() => [useBalances('GBOTH'), useBalances('GBOTH')], { wrapper: StrictMode });
    expect(accounts()).toEqual(['GBOTH']);
    await act(async () => asked[0].answer(holds('100')));
    expect(both.result.current.map((one) => [one.xlm, one.loading])).toEqual([['100', false], ['100', false]]);
    act(() => announceBalanceChange('GBOTH'));
    expect(accounts()).toHaveLength(2);
    await act(async () => undefined);
    // Asked again before the last question was answered: a change may lie between the two, so this one is not shared.
    act(() => announceBalanceChange('GBOTH'));
    expect(accounts()).toHaveLength(3);
    await act(async () => asked[2].answer(holds('88')));
    await act(async () => asked[1].answer(holds('94'))); // the earlier question, answered later
    expect(both.result.current.map((one) => one.xlm)).toEqual(['88', '88']);
    spy.mockRestore();
  });

  // Horizon's public server can still answer from the ledger before the one that confirmed the change.
  describe('once more, about six seconds after a confirmed change: one timer, never a loop', () => {
    const AFTER = 6_000;
    /** Counts the readings; every one is answered at once. */
    const counted = () => {
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ ok: true, xlm: '1', balances: [] })));
      return { spy, reads: (account?: string) => spy.mock.calls.filter(([url]) => !account || String(url).endsWith('/' + account)).length };
    };
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => {
      cleanup();
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('one change gives exactly two readings, at once and six seconds later, however long the page stays open and however many show the balance', async () => {
      const { reads } = counted();
      renderHook(() => [useBalances('GMINE'), useBalances('GMINE')], { wrapper: StrictMode }); // the header and the page's own line
      await pass(60_000);
      expect(reads(), 'the reading as it opens; nothing by the clock').toBe(1);
      act(() => announceBalanceChange('GMINE'));
      expect(reads()).toBe(2);
      await pass(AFTER - 1);
      expect(reads()).toBe(2);
      await pass(1);
      expect(reads()).toBe(3);
      await pass(10 * 60_000);
      expect(reads()).toBe(3);
    });

    it('a newer change starts the six seconds again: each is read at once, and once more for both', async () => {
      const { reads } = counted();
      renderHook(() => useBalances('GMINE'));
      await pass(0);
      act(() => announceBalanceChange('GMINE'));
      await pass(4_000);
      act(() => announceBalanceChange('GMINE'));
      expect(reads()).toBe(3);
      await pass(AFTER - 1);
      expect(reads()).toBe(3);
      await pass(60_000);
      expect(reads()).toBe(4);
    });

    it('it goes with the last one who shows that balance: leaving, or a change of account, before the six seconds gives one reading', async () => {
      const { reads } = counted();
      const first = renderHook(() => useBalances('GMINE'));
      const second = renderHook(() => useBalances('GMINE'));
      await pass(0);
      const opened = reads('GMINE');
      act(() => announceBalanceChange('GMINE'));
      second.unmount(); // one still shows it
      await pass(AFTER);
      expect(reads('GMINE')).toBe(opened + 2);
      act(() => announceBalanceChange('GMINE'));
      first.unmount();
      await pass(60_000);
      expect(reads('GMINE'), 'the last one left: only the reading at once').toBe(opened + 3);

      const moved = renderHook(({ account }) => useBalances(account), { initialProps: { account: 'GFIRST' } });
      await pass(0);
      act(() => announceBalanceChange('GFIRST'));
      moved.rerender({ account: 'GSECOND' });
      await pass(60_000);
      expect([reads('GFIRST'), reads('GSECOND')]).toEqual([2, 1]);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it('does not load when account is null', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { result } = renderHook(() => useBalances(null));

    expect(result.current.loading).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockRestore();
  });
});
