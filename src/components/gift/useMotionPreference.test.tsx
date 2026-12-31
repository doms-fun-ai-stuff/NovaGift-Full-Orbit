// S03: one answer to "is motion on". The gift stage's switch, the thank-you card, the notices and the theme
// change all read useMotionPreference('recipient'): the device's reduced-motion setting, then the choice kept
// under nova.motion (the key the gift stage always used). A gift never hides anything because motion is off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { formatDecimalAmount } from '@/lib/stellarAmount';
import { GiftExperience } from './GiftExperience';
import { starter } from './useDesign';
import { useMotionPreference } from './useMotionPreference';
import { useReveal } from './useReveal';

const KEY = 'nova.motion';

/** The device asks for reduced motion. */
let device: { mockRestore: () => void } | undefined;
function reduceOnTheDevice() {
  const original = window.matchMedia;
  device = vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
    ...original(query),
    matches: query.includes('prefers-reduced-motion'),
  }));
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  device?.mockRestore(); // this spy alone: the shared stubs of the test setup stay in place
  device = undefined;
  localStorage.clear();
});

describe('the motion setting', () => {
  it('is on until someone switches it off, and is kept under the key the gift stage always used', () => {
    const first = renderHook(() => useMotionPreference('recipient'));
    expect(first.result.current).toMatchObject({ enabled: true, locked: false });
    act(() => first.result.current.setMotion(false));
    expect(first.result.current.enabled).toBe(false);
    expect(localStorage.getItem(KEY)).toBe('off');
    first.unmount();

    const next = renderHook(() => useMotionPreference('recipient'));
    expect(next.result.current.enabled).toBe(false);
    act(() => next.result.current.setMotion(true));
    expect(localStorage.getItem(KEY)).toBe('on');
  });

  it('gives the gift stage and every other reader the same answer, whichever of them changes it', () => {
    const gift = renderHook(() => useReveal(starter));
    const elsewhere = renderHook(() => useMotionPreference('recipient'));
    expect(gift.result.current.motion).toBe(true);

    act(() => gift.result.current.toggle()); // the gift stage's own "Motion on" switch
    expect(gift.result.current.motion).toBe(false);
    expect(elsewhere.result.current.enabled).toBe(false);
    expect(localStorage.getItem(KEY)).toBe('off');

    act(() => elsewhere.result.current.setMotion(true));
    expect(elsewhere.result.current.enabled).toBe(true);
    expect(gift.result.current.motion).toBe(true);
    expect(localStorage.getItem(KEY)).toBe('on');
  });

  it("lets the device's reduced motion win: nothing in the app can switch motion back on", () => {
    localStorage.setItem(KEY, 'on');
    reduceOnTheDevice();
    const setting = renderHook(() => useMotionPreference('recipient'));
    const gift = renderHook(() => useReveal(starter));
    expect(setting.result.current).toMatchObject({ enabled: false, locked: true });
    expect(gift.result.current).toMatchObject({ motion: false, reduced: true });
    act(() => setting.result.current.setMotion(true));
    act(() => gift.result.current.toggle());
    expect(setting.result.current.enabled).toBe(false);
    expect(gift.result.current.motion).toBe(false);
    expect(localStorage.getItem(KEY)).toBe('on'); // the stored choice is not rewritten either
  });
});

describe('a gift when motion is off', () => {
  const amount = formatDecimalAmount('5', 'XLM');
  const gift = () =>
    render(
      <GiftExperience design={starter} amount="5" asset="XLM" message="Happy birthday, Bob!" senderName="Alice">
        <button type="button">Collect</button>
      </GiftExperience>
    );
  const everythingIsShown = () => {
    expect(screen.getByText(amount)).toBeVisible();
    expect(screen.getByText('Happy birthday, Bob!')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Collect' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /Skip animation/ })).toBeNull();
  };

  it.each([
    ['switched off in the app', () => localStorage.setItem(KEY, 'off')],
    ['reduced on the device', reduceOnTheDevice],
  ])('%s: it opens at once and shows the amount, the note and the collect action', (_how, arrange) => {
    arrange();
    gift();
    fireEvent.click(screen.getByRole('button', { name: /Open gift/ }));
    everythingIsShown();
  });

  it('switched off somewhere else in the middle of an opening: the gift settles open with everything shown', () => {
    const elsewhere = renderHook(() => useMotionPreference('recipient'));
    gift();
    fireEvent.click(screen.getByRole('button', { name: /Open gift/ }));
    expect(screen.getByRole('button', { name: /Skip animation/ })).toBeVisible();
    act(() => elsewhere.result.current.setMotion(false));
    everythingIsShown();
  });
});
