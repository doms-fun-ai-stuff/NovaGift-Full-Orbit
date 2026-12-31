/**
 * Confetti on the stage (UI integration, step S21b).
 *
 * A gift of editions 3 to 5 opened with Confetti gets the cannon: a burst drawn over the stage, and foil
 * that settles on the gift until it is shaken off. A gift of editions 1 and 2 keeps the burst it was issued
 * with. Neither delays the amount, the note or the collect action, and Skip ends both.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test-utils';
import type { Presentation } from '@/lib/presentation';
import { GiftExperience } from './GiftExperience';

// Stand-ins for the two 3D modules. Each says it has drawn and shows what the stage handed it.
type Handed = {
  design: Presentation;
  onReady: () => void;
  motion?: boolean;
  floating?: boolean;
  platform?: { lifted: boolean; motion: boolean };
  confetti?: { launch: number; shake: number };
};
vi.mock('./GiftModel', async () => {
  const { useEffect } = await import('react');
  function EarlierModel(props: Handed) {
    const { onReady } = props;
    useEffect(() => onReady(), [onReady]);
    return (
      <i
        data-testid="earlier-model"
        data-props={Object.keys(props).filter((key) => (props as Record<string, unknown>)[key] !== undefined).sort().join(' ')}
      />
    );
  }
  return { default: EarlierModel };
});
vi.mock('./collection/GiftModel', async () => {
  const { useEffect } = await import('react');
  function CollectionModel({ design, onReady, motion, floating, platform, confetti }: Handed) {
    useEffect(() => onReady(), [onReady]);
    return (
      <i
        data-testid="collection-model"
        data-initial={design.initial ?? ''}
        data-motion={String(motion)}
        data-floating={String(floating)}
        data-platform={platform ? (platform.lifted ? 'lifted' : 'standing') : 'none'}
        data-confetti={confetti ? (confetti.shake ? 'shaken' : 'landing') : 'none'}
      />
    );
  }
  return { default: CollectionModel };
});

// The cannon's canvas, stood in for by a marker that reports its first frame as the real one does.
const cannon = vi.hoisted(() => ({ mounted: 0 }));
vi.mock('./collection/Confetti', async () => {
  const { useEffect } = await import('react');
  function Cannon({ onLaunch }: { onLaunch: (now: number) => void }) {
    useEffect(() => {
      cannon.mounted += 1;
      onLaunch(performance.now());
    }, [onLaunch]);
    return <div data-testid="cannon" className="nv-burst confetti" data-effect="confetti" />;
  }
  return { default: Cannon };
});

const stage = () => document.querySelector('.nv-stage')!;
const model = () => screen.findByTestId('collection-model');
const gift = (wrap: Presentation['wrap'], skin: Presentation['skin'], assetVersion: Presentation['assetVersion'], extra: Partial<Presentation> = {}): Presentation => ({
  version: 1,
  assetVersion,
  skin,
  ...(wrap ? { wrap } : {}),
  reveal: 'unfold',
  celebration: 'none',
  ...extra,
});
const recipient = (design: Presentation) =>
  render(
    <GiftExperience design={design} amount="3" asset="XLM" message="Enjoy!" senderName="Dana">
      <button type="button">Collect gift</button>
    </GiftExperience>
  );
const button = (name: string | RegExp) => screen.getByRole('button', { name });

class Observer {
  constructor(private report: (entries: Array<{ isIntersecting: boolean }>) => void) {}
  observe() {
    this.report([{ isIntersecting: true }]);
  }
  disconnect() {}
}
beforeEach(() => {
  vi.stubGlobal('WebGL2RenderingContext', class {});
  vi.stubGlobal('IntersectionObserver', Observer);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  localStorage.clear();
});

const money = () => document.querySelector('.nv-message strong');
/** The model, once it has been found: with the clock stopped nothing may wait. */
const shown = () => screen.getByTestId('collection-model');
/** Let lazily loaded modules arrive, then move the clock. */
const settle = async () => {
  await act(async () => {
    await vi.dynamicImportSettled();
  });
};
const advance = async (ms: number) => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await settle();
};
beforeEach(() => {
  cannon.mounted = 0;
});

describe('a gift of editions 3 to 5 opened with Confetti', () => {
  it('fires the cannon, lets the foil settle on the gift, and offers to shake it off', async () => {
    recipient(gift('present', 'emerald', 3, { celebration: 'confetti' }));
    await model();
    vi.useFakeTimers();
    fireEvent.click(button('Open gift'));
    expect(stage()).toHaveAttribute('data-phase', 'opening');
    expect(screen.queryByTestId('cannon')).toBeNull();
    await advance(1200); // three quarters through the 1.56 s opening
    expect(screen.getByTestId('cannon')).toBeInTheDocument();
    expect(stage()).toHaveAttribute('data-confetti', 'falling');
    await advance(400); // the opening has ended: the money and the words are there while the foil falls
    expect(stage()).toHaveAttribute('data-phase', 'open');
    expect(money()).toHaveTextContent('3 XLM');
    expect(button('Collect gift')).toBeEnabled();
    expect(shown()).toHaveAttribute('data-confetti', 'landing');
    expect(screen.queryByRole('button', { name: 'Shake off confetti' })).toBeNull();
    await advance(1600); // 1.9 s after the cannon fired
    expect(stage()).toHaveAttribute('data-confetti', 'caught');
    fireEvent.click(button('Shake off confetti'));
    expect(stage()).toHaveAttribute('data-confetti', 'shaking');
    expect(shown()).toHaveAttribute('data-confetti', 'shaken');
    expect(screen.queryByRole('button', { name: 'Shake off confetti' })).toBeNull();
    await advance(2000); // the foil has fallen away
    expect(stage()).not.toHaveAttribute('data-confetti');
    expect(shown()).toHaveAttribute('data-confetti', 'none');
    expect(money()).toHaveTextContent('3 XLM');
    expect(cannon.mounted).toBe(1);
  });

  it('keeps the cannon on stage for its 2.9 seconds, then leaves the gift to be replayed', async () => {
    recipient(gift('wax', 'signature', 5, { celebration: 'confetti' }));
    await model();
    vi.useFakeTimers();
    fireEvent.click(button('Open gift'));
    await advance(1200);
    await advance(2800); // 4.0 s: the earlier burst would have been gone at 3.41 s
    expect(screen.getByTestId('cannon')).toBeInTheDocument();
    expect(button('Skip animation')).toBeInTheDocument();
    await advance(100); // 1.17 s + 2.9 s
    expect(screen.queryByTestId('cannon')).toBeNull();
    expect(button('Replay animation')).toBeInTheDocument();
  });

  it('Skip ends the cannon and the foil at once and shows the money and the words', async () => {
    recipient(gift('card', 'starlight', 3, { celebration: 'confetti' }));
    await model();
    vi.useFakeTimers();
    fireEvent.click(button('Open gift'));
    await advance(1300);
    expect(screen.getByTestId('cannon')).toBeInTheDocument();
    fireEvent.click(button('Skip animation'));
    await settle();
    expect(screen.queryByTestId('cannon')).toBeNull();
    expect(stage()).not.toHaveAttribute('data-confetti');
    expect(stage()).toHaveAttribute('data-phase', 'open');
    expect(money()).toHaveTextContent('3 XLM');
    expect(button('Collect gift')).toBeEnabled();
  });

  it('with motion off there is no cannon and no foil', async () => {
    localStorage.setItem('nova.motion', 'off');
    recipient(gift('heirloom', 'obsidian', 3, { celebration: 'confetti' }));
    await model();
    vi.useFakeTimers();
    fireEvent.click(button('Open gift'));
    await advance(5000);
    expect(cannon.mounted).toBe(0);
    expect(document.querySelector('.nv-burst')).toBeNull();
    expect(stage()).not.toHaveAttribute('data-confetti');
    expect(money()).toHaveTextContent('3 XLM');
  });

  it('opened with Starlight it gets the stars as before, and no cannon', async () => {
    recipient(gift('wax', 'holoBlue', 3, { celebration: 'starlight' }));
    await model();
    vi.useFakeTimers();
    fireEvent.click(button('Open gift'));
    await advance(1300);
    expect(document.querySelectorAll('[data-effect=starlight] i')).toHaveLength(31);
    expect(cannon.mounted).toBe(0);
    expect(stage()).not.toHaveAttribute('data-confetti');
  });

  it('opened with None it gets nothing', async () => {
    recipient(gift('present', 'silver', 4, { celebration: 'none' }));
    await model();
    vi.useFakeTimers();
    fireEvent.click(button('Open gift'));
    await advance(4000);
    expect(document.querySelector('.nv-burst')).toBeNull();
    expect(cannon.mounted).toBe(0);
    expect(money()).toHaveTextContent('3 XLM');
  });
});

describe('a gift of editions 1 and 2 opened with Confetti keeps the burst it was issued with', () => {
  it.each([
    ['a Red Seal of edition 2', gift('wax', 'signature', 2, { celebration: 'confetti' })],
    ['an original envelope', gift(undefined, 'vaporwave', 1, { celebration: 'confetti' })],
  ])('%s: 64 pieces, gone 1.85 s after the opening ends, no cannon, nothing to shake off', async (_what, design) => {
    recipient(design);
    await screen.findByTestId('earlier-model');
    vi.useFakeTimers();
    fireEvent.click(button('Open gift'));
    await advance(1200);
    expect(document.querySelectorAll('[data-effect=confetti] i')).toHaveLength(64);
    expect(screen.queryByTestId('cannon')).toBeNull();
    expect(stage()).not.toHaveAttribute('data-confetti');
    await advance(2200); // 3.4 s
    expect(document.querySelector('.nv-burst')).not.toBeNull();
    await advance(20); // 1.56 s + 1.85 s
    expect(document.querySelector('.nv-burst')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Shake off confetti' })).toBeNull();
    expect(cannon.mounted).toBe(0);
    expect(screen.getByTestId('earlier-model')).toHaveAttribute('data-props', 'active design designPreview floating onFailure onReady phase startedAt view');
  });
});
