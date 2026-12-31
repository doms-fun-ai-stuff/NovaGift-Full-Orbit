import { describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSingleFlight } from './useSingleFlight';

describe('useSingleFlight', () => {
  it('runs one action at a time and reports busy meanwhile', async () => {
    let finish = () => {};
    const action = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const { result } = renderHook(() => useSingleFlight());

    let first: Promise<void> = Promise.resolve();
    act(() => {
      first = result.current.run(action);
      void result.current.run(action); // the second click of a double click
    });
    expect(action).toHaveBeenCalledTimes(1);
    expect(result.current.busy).toBe(true);

    await act(async () => {
      finish();
      await first;
    });
    expect(result.current.busy).toBe(false);
    await act(() => result.current.run(async () => {}));
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('never rejects, so a failing action leaves no unhandled rejection', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useSingleFlight());
    await act(() => result.current.run(() => Promise.reject(new Error('boom'))));
    expect(result.current.busy).toBe(false);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});
