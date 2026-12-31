/**
 * The gift on the page of the person it was made for (walk, 2.2): sealed when the page opens, open a moment later, by
 * itself and once. Only the picture does this. What the person reads and presses stands there from the first moment.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@/test-utils';
import type { Presentation } from '@/lib/presentation';
import { Preview } from './GiftExperience';
import { DirectGift } from './PublicGift';
import { openingMs } from './stageModel';

const model = vi.hoisted(() => ({ draws: true, onReady: () => {} }));
vi.mock('./collection/GiftModel', async () => {
  const { useEffect } = await import('react');
  function Model({ onReady }: { onReady: () => void }) {
    useEffect(() => {
      model.onReady = onReady;
      if (model.draws) onReady();
    }, [onReady]);
    return <i data-testid="model" />;
  }
  return { default: Model };
});

const design: Presentation = { version: 1, assetVersion: 3, skin: 'vaporwave', wrap: 'present', reveal: 'unfold', celebration: 'none' };
const LINK = '/claim-pass/a-secret-link-of-one-gift';
const page = (over: Partial<Presentation> = {}, submitted = false) => (
  <DirectGift gift={{ amount: '3', assetCode: 'XLM', presentation: { ...design, ...over } }} sender="Jules" message="Enjoy!" submitted={submitted}>
    <input aria-label="Your Stellar address" />
    <button type="button">Claim 3 XLM</button>
  </DirectGift>
);
const open = (link = LINK, over?: Partial<Presentation>) => render(page(over), { routerProps: { initialEntries: [link] } });
const stage = () => document.querySelector('.nv-stage')!;
const phase = () => stage().getAttribute('data-phase');
/** Lets the lazy model arrive, then time pass. */
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

const screenful = { report: (_entries: Array<{ isIntersecting: boolean; intersectionRatio?: number }>) => {}, onScreen: true };
class Observer {
  constructor(callback: typeof screenful.report) {
    screenful.report = callback;
  }
  observe() {
    screenful.report([{ isIntersecting: screenful.onScreen }]);
  }
  disconnect() {}
}

beforeAll(() => import('./collection/GiftModel'), 60_000);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] });
  vi.stubGlobal('WebGL2RenderingContext', class {});
  vi.stubGlobal('IntersectionObserver', Observer);
  model.draws = true;
  screenful.onScreen = true;
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('the caption over a gift somebody was sent names what it is made of; only a preview calls itself one (walk 4.8)', async () => {
  const caption = () => document.querySelector('.nv-stage-top > span')!.textContent;
  open();
  expect(caption()).toBe('Iridescent check · Satin bow');
  await pass(100);
  expect(stage(), 'also once the model is drawn').toHaveAttribute('data-renderer', 'webgl');
  expect(caption()).toBe('Iridescent check · Satin bow');
  cleanup();
  render(<Preview close={() => {}} design={design} amount="3" asset="XLM" />);
  await pass(100);
  expect(caption()).toBe('3D preview');
});

describe('a gift arrives sealed and opens by itself, once', () => {
  it('is sealed first, then opens without a press', async () => {
    open();
    expect(phase()).toBe('closed');
    await pass(100);
    expect(stage(), 'the model has drawn').toHaveAttribute('data-renderer', 'webgl');
    expect(phase(), 'long enough to be seen sealed').toBe('closed');
    await pass(1000);
    expect(phase()).toBe('opening');
    await pass(openingMs);
    expect(phase()).toBe('open');
  });

  it('the amount, the note and the form are there from the first moment, and what is typed stays', async () => {
    open();
    const field = screen.getByLabelText('Your Stellar address');
    const shown = () => {
      expect(document.querySelector('.nv-message strong')).toHaveTextContent('3 XLM');
      expect(document.querySelector('.nv-message blockquote')).toHaveTextContent('Enjoy!');
      expect(screen.getByRole('button', { name: 'Claim 3 XLM' })).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Open gift' }), 'nothing to press first').toBeNull();
      // One line with the same look in every moment: it must not push the form down or up.
      expect(document.querySelectorAll('.nv-reveal > button')).toHaveLength(1);
      expect(document.querySelector('.nv-reveal > button')).toHaveClass('nv-link', { exact: true });
      expect(screen.getByLabelText('Your Stellar address')).toBe(field);
    };
    shown();
    fireEvent.change(field, { target: { value: 'GABC' } });
    await pass(1100);
    expect(phase()).toBe('opening');
    shown();
    await pass(openingMs);
    expect(phase()).toBe('open');
    shown();
    expect(field).toHaveValue('GABC');
  });

  it('can be opened at once', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Skip animation' }));
    expect(phase()).toBe('open');
  });

  it('a reload does not play it again; another gift does', async () => {
    open();
    await pass(1100);
    expect(phase()).toBe('opening');
    cleanup(); // reloaded in the middle of it
    open();
    expect(phase()).toBe('open');
    await pass(5000);
    expect(phase()).toBe('open');
    cleanup();
    open('/claim-pass/the-link-of-another-gift');
    expect(phase()).toBe('closed');
  });

  it('what this browser remembers does not give the link away', async () => {
    open();
    await pass(1100);
    const kept = JSON.stringify({ ...localStorage });
    expect(kept).toContain('nova.giftsOpened');
    expect(kept).not.toContain('a-secret-link-of-one-gift');
  });

  it('waits until most of the gift is on the screen, as on a phone scrolled down to the address', async () => {
    screenful.onScreen = false;
    open();
    await pass(10_000);
    expect(phase()).toBe('closed');
    act(() => screenful.report([{ isIntersecting: true, intersectionRatio: 0.2 }]));
    await pass(10_000);
    expect(phase()).toBe('closed');
    act(() => screenful.report([{ isIntersecting: true, intersectionRatio: 0.7 }]));
    await pass(1100);
    expect(phase()).toBe('opening');
  });
});

describe('the still, open gift at once', () => {
  it('for a person whose device asks for less motion', () => {
    const media = window.matchMedia('');
    vi.spyOn(window, 'matchMedia').mockReturnValue({ ...media, matches: true });
    open();
    expect(phase()).toBe('open');
  });

  it('for a person who turned motion off here', () => {
    localStorage.setItem('nova.motion', 'off');
    open();
    expect(phase()).toBe('open');
  });

  it('where 3D cannot be drawn', () => {
    vi.stubGlobal('WebGL2RenderingContext', undefined);
    open();
    expect(phase()).toBe('open');
  });

  it.each([
    ['asks to save data', { connection: { saveData: true } }],
    ['has a slow connection', { connection: { effectiveType: '3g' } }],
    ['has little memory', { deviceMemory: 2 }],
  ])('on a phone that %s', (_what, device) => {
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), device));
    open();
    expect(phase()).toBe('open');
  });

  it('when the model takes too long, without an animation', async () => {
    model.draws = false;
    open();
    expect(phase()).toBe('closed');
    await pass(2600);
    expect(phase()).toBe('open');
    act(() => model.onReady());
    await pass(5000);
    expect(phase(), 'a model that arrives later finds it open').toBe('open');
  });

  it('once it was collected, also when that happened while it was still sealed', async () => {
    const view = open();
    expect(phase()).toBe('closed');
    view.rerender(page({}, true));
    expect(phase()).toBe('open');
    await pass(3000);
    expect(phase()).toBe('open');
    cleanup();
    localStorage.clear();
    render(page({}, true), { routerProps: { initialEntries: [LINK] } });
    expect(phase()).toBe('open');
  });
});

it('a design whose sender chose an instant opening is sealed first as well', async () => {
  open(LINK, { reveal: 'instant' });
  expect(phase()).toBe('closed');
  expect(document.querySelector('.nv-reveal > button'), 'there is nothing to skip or to play again').toBeNull();
  await pass(1100);
  expect(phase()).toBe('open');
});
