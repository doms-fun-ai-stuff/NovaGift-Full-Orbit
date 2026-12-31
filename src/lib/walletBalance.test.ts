import { describe, expect, it, vi } from 'vitest';
import { announceBalanceChange, onBalanceChange } from './walletBalance';

describe('walletBalance', () => {
  it('tells the listeners of that account and of no other', () => {
    const [mine, theirs] = [vi.fn(), vi.fn()];
    const stops = [onBalanceChange('GMINE', mine), onBalanceChange('GTHEIRS', theirs)];
    announceBalanceChange('GMINE');
    expect([mine.mock.calls.length, theirs.mock.calls.length]).toEqual([1, 0]);
    stops.forEach((stop) => stop());
  });

  it('stops when told to, also twice, and leaves the other listeners of the account', () => {
    const [first, second] = [vi.fn(), vi.fn()];
    const stop = onBalanceChange('GMINE', first);
    const stopSecond = onBalanceChange('GMINE', second);
    stop();
    stop();
    announceBalanceChange('GMINE');
    expect([first.mock.calls.length, second.mock.calls.length]).toEqual([0, 1]);
    stopSecond();
    announceBalanceChange('GMINE');
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('a listener that stops while it is told does not keep the next one from being told', () => {
    const next = vi.fn();
    const stop = onBalanceChange('GMINE', () => stop());
    const stopNext = onBalanceChange('GMINE', next);
    announceBalanceChange('GMINE');
    expect(next).toHaveBeenCalledTimes(1);
    stopNext();
  });

  it('a listener that fails neither reaches the caller nor keeps the others from being told', () => {
    const [warn, next] = [vi.spyOn(console, 'warn').mockImplementation(() => {}), vi.fn()];
    const stop = onBalanceChange('GMINE', () => { throw new Error('a page of its own trouble'); });
    const stopNext = onBalanceChange('GMINE', next);
    expect(() => announceBalanceChange('GMINE')).not.toThrow();
    expect([next.mock.calls.length, warn.mock.calls.length]).toEqual([1, 1]);
    [stop, stopNext].forEach((end) => end());
    warn.mockRestore();
  });

  it('no account: nothing to listen for and nothing to tell', () => {
    const listener = vi.fn();
    onBalanceChange(null, listener)();
    announceBalanceChange(undefined);
    expect(listener).not.toHaveBeenCalled();
  });
});
