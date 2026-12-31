import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { starter } from './useDesign';
import { openingMs } from './stageModel';
import { useReveal } from './useReveal';

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('local reveal', () => {
  it('settles in 1.56 seconds, cancels particles on skip and never hides an existing claim on replay', () => {
    const { result } = renderHook(() => useReveal(starter));
    const fetch = vi.spyOn(globalThis, 'fetch');
    act(() => result.current.play());
    expect(result.current.phase).toBe('opening');
    act(() => vi.advanceTimersByTime(1200));
    expect(result.current.celebrating).toBe(true);
    act(() => result.current.skip());
    expect(result.current.phase).toBe('open');
    expect(result.current.celebrating).toBe(false);
    act(() => result.current.play());
    expect(result.current.revealed).toBe(true);
    act(() => vi.advanceTimersByTime(openingMs - 1));
    expect(result.current.phase).toBe('opening');
    act(() => vi.advanceTimersByTime(1));
    expect(result.current.phase).toBe('open');
    act(() => vi.advanceTimersByTime(2000));
    expect(result.current.celebrating).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('gives a recipient preference precedence in the middle of a reveal and on reload', () => {
    const { result, unmount } = renderHook(() => useReveal(starter));
    act(() => result.current.play());
    act(() => result.current.toggle());
    expect(result.current.phase).toBe('open');
    expect(result.current.celebrating).toBe(false);
    unmount();
    const next = renderHook(() => useReveal(starter));
    act(() => next.result.current.play());
    expect(next.result.current.phase).toBe('open');
    expect(next.result.current.motion).toBe(false);
    expect(next.result.current.celebrating).toBe(false);
  });
  it('uses OS reduced motion even if the sender chose effects', () => {
    const media = window.matchMedia('');
    vi.spyOn(window, 'matchMedia').mockReturnValue({ ...media, matches: true });
    const { result } = renderHook(() => useReveal({ ...starter, celebration: 'confetti' }));
    act(() => result.current.toggle());
    act(() => result.current.play());
    expect(result.current.motion).toBe(false);
    expect(result.current.phase).toBe('open');
    act(() => vi.advanceTimersByTime(1600));
    expect(result.current.celebrating).toBe(false);
  });
  it('cancels timers on navigation and never restores a partial animation', () => {
    const first = renderHook(() => useReveal(starter));
    act(() => first.result.current.play());
    first.unmount();
    const second = renderHook(() => useReveal(starter));
    act(() => vi.advanceTimersByTime(3000));
    expect(second.result.current.phase).toBe('closed');
    expect(second.result.current.celebrating).toBe(false);
  });
});
