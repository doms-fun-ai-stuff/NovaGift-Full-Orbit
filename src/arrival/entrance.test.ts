// The entrance (landing.html): one way in that works from the first paint, and a moving sky that never stands in
// front of it. The page's own HTML is loaded here, the moving scene is a stand-in: what is tested is when it is
// asked for at all, and that the link into the application works whatever happens to it.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getByRole, queryByRole } from '@testing-library/react';
import { GRACE_MS, openEntrance, SETTLED } from './entrance';

const HTML = readFileSync(resolve(__dirname, '../../landing.html'), 'utf8');
const css = /<style>([\s\S]*)<\/style>/.exec(HTML)![1].replace(/\/\*[\s\S]*?\*\//g, '');

type Graphics = 'fast' | 'slow' | 'none';
const tick = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); };
let close: (() => void) | undefined;
/** Frames the browser would have painted, run by hand: a machine that paints nothing is a list nobody empties. */
let frames: FrameRequestCallback[] = [];
let now = 0;
const paint = (count: number, every: number) => {
  for (let i = 0; i < count; i++) {
    now += every;
    const due = frames;
    frames = [];
    due.forEach((frame) => frame(now));
  }
};

function visit({ graphics = 'fast' as Graphics, reduced = false, arrivesAfter = 0, fails = false } = {}) {
  document.documentElement.innerHTML = HTML.replace(/<!doctype html>/i, '').replace(/<\/?html[^>]*>/g, '');
  const listeners = new Set<() => void>();
  const media = { matches: reduced, addEventListener: (_: string, f: () => void) => listeners.add(f), removeEventListener: (_: string, f: () => void) => listeners.delete(f) };
  vi.stubGlobal('matchMedia', () => media);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(((kind: string, options?: { failIfMajorPerformanceCaveat?: boolean }) => {
    if (kind !== 'webgl2' || graphics === 'none' || (graphics === 'slow' && options?.failIfMajorPerformanceCaveat)) return null;
    return { getExtension: () => ({ loseContext: () => {} }) };
  }) as never);
  const scene = { resize: vi.fn(), draw: vi.fn(), dispose: vi.fn() };
  const makeScene = vi.fn(async () => {
    if (arrivesAfter) await new Promise((done) => setTimeout(done, arrivesAfter));
    if (fails) throw new Error('the model did not arrive');
    return scene;
  });
  const load = vi.fn(async () => ({ makeScene }));
  close = openEntrance({ load });
  return {
    load, scene,
    reduce(value: boolean) { media.matches = value; listeners.forEach((listener) => listener()); },
    view: () => document.querySelector('main')!.dataset.view,
    link: () => getByRole(document.body, 'link', { name: 'Enter NovaGift' }) as HTMLAnchorElement,
    button: (name: string) => queryByRole(document.body, 'button', { name }),
    /** Presses the link; true when the browser would follow it at once, by itself. */
    press(init: MouseEventInit = {}) {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init });
      let followed = false;
      document.addEventListener('click', (e) => { followed = !e.defaultPrevented; e.preventDefault(); }, { once: true });
      getByRole(document.body, 'link', { name: 'Enter NovaGift' }).dispatchEvent(event);
      return followed;
    },
    /** The time the scene was last drawn at (0 is the start of the introduction). */
    drawnAt: () => scene.draw.mock.lastCall?.[0] as number,
    /** How far the oval has come towards the visitor (0 is where it stands, 1 fills the window). */
    openedBy: () => scene.draw.mock.lastCall?.[4] as number,
  };
}

beforeEach(() => {
  localStorage.clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  now = 0;
  frames = [];
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (frame: FrameRequestCallback) => frames.push(frame));
  vi.stubGlobal('cancelAnimationFrame', () => { frames = []; });
});
afterEach(() => {
  close?.();
  close = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.innerHTML = '';
});

describe('the page before any script', () => {
  it('has one way in, a plain link to the start of the application (the welcome page: App.test.tsx), named by the words on it', () => {
    document.documentElement.innerHTML = HTML;
    const links = document.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute('href', '/');
    expect(links[0]).not.toHaveAttribute('aria-label');
    expect(links[0].textContent?.replace(/\s+/g, ' ').trim()).toBe('Enter NovaGift');
    expect(document.querySelector('h1')).toHaveTextContent('NovaGift');
  });

  it('shows no control yet, says the money is test money, and names no network', () => {
    document.documentElement.innerHTML = HTML;
    expect(document.querySelector('#controls')).toHaveAttribute('hidden');
    expect(document.body).toHaveTextContent('test money, which has no value');
    expect(document.documentElement.textContent).not.toMatch(/testnet|mainnet|stellar|real money/i);
  });

  it('is styled without a script: the way in is never held back, the still picture follows by itself', () => {
    expect(HTML, 'no style sheet that could be late').not.toMatch(/stylesheet/);
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, selector]) => /#enter|#prompt/.test(selector));
    expect(rules.length).toBeGreaterThan(3);
    for (const [, , body] of rules) expect(body).not.toMatch(/opacity:\s*0|visibility:\s*hidden|display:\s*none/);
    expect(css).toMatch(/deep-field\.webp/);
    expect(css).toMatch(/afterglow\.webp/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });
});

describe('when the moving sky is asked for', () => {
  it.each([
    ['the device asks for less motion', { reduced: true }, {}],
    ['motion is off in NovaGift', {}, { 'nova.motion': 'off' }],
  ])('%s: the still picture, and nothing more is loaded', async (_why, options, stored) => {
    Object.entries(stored).forEach(([key, value]) => localStorage.setItem(key, value));
    const page = visit(options);
    await tick(5000);
    expect(page.view()).toBe('still');
    expect(page.load).not.toHaveBeenCalled();
    expect(page.press()).toBe(true);
    // Asking for it is still possible.
    expect(page.button('Play motion')).toBeVisible();
    expect(page.button('Replay introduction')).toBeNull();
  });

  it('no WebGL: the still picture, no control that could do nothing, and the link works', async () => {
    const page = visit({ graphics: 'none' });
    await tick(5000);
    expect(page.view()).toBe('still');
    expect(page.load).not.toHaveBeenCalled();
    expect(document.querySelector('#controls')).toHaveAttribute('hidden');
    expect(page.press()).toBe(true);
  });

  it('WebGL only in software: the still picture, until the person asks for motion', async () => {
    const page = visit({ graphics: 'slow' });
    await tick(5000);
    expect(page.view()).toBe('still');
    expect(page.load).not.toHaveBeenCalled();
    page.button('Play motion')!.click();
    await tick();
    expect(page.load).toHaveBeenCalledTimes(1);
    expect(page.view()).toBe('live');
    expect(page.button('Pause motion')).toBeVisible();
  });

  it('a machine that draws it well: the introduction from its start, when it is ready in time', async () => {
    const page = visit();
    await tick();
    expect(page.view()).toBe('live');
    expect(page.drawnAt()).toBe(0);
  });

  it('ready only after the still picture is on the screen: it goes on from that picture instead of starting in the dark', async () => {
    const page = visit({ arrivesAfter: GRACE_MS + 500 });
    now = GRACE_MS + 500;
    await tick(GRACE_MS + 500);
    expect(page.view()).toBe('live');
    expect(page.drawnAt()).toBe(SETTLED);
  });

  it('the device asks for less motion while it is on its way: it does not start by itself, and Play still does', async () => {
    const page = visit({ arrivesAfter: 700 });
    page.reduce(true);
    await tick(700);
    expect(page.view()).toBe('still');
    expect(page.scene.dispose).toHaveBeenCalled();
    expect(frames).toHaveLength(0);
    page.button('Play motion')!.click();
    await tick(700);
    expect(page.view()).toBe('live');
  });

  it('switched off in NovaGift in another tab meanwhile: the same', async () => {
    const page = visit({ arrivesAfter: 700 });
    localStorage.setItem('nova.motion', 'off');
    await tick(700);
    expect(page.view()).toBe('still');
  });

  it('a scene that does not arrive leaves the still picture and the link', async () => {
    const page = visit({ fails: true });
    await tick();
    expect(page.view()).toBe('still');
    expect(document.querySelector('#controls')).toHaveAttribute('hidden');
    expect(page.press()).toBe(true);
  });

  it('a machine that turns out too slow gets the still picture back', async () => {
    const page = visit();
    await tick();
    paint(30, 400);
    expect(page.view()).toBe('still');
    expect(page.scene.dispose).toHaveBeenCalled();
    expect(page.press()).toBe(true);
  });

  it('a machine that only starts slowly keeps it', async () => {
    const page = visit();
    await tick();
    paint(3, 500);
    paint(200, 16);
    expect(page.view()).toBe('live');
  });

  it('the device starts asking for less motion while it plays: it stands still', async () => {
    const page = visit();
    await tick();
    paint(20, 16);
    page.reduce(true);
    expect(page.button('Play motion')).toBeVisible();
    expect(frames).toHaveLength(0);
    expect(page.press()).toBe(true);
  });
});

describe('going in', () => {
  it.each([{}, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }])('is the browser’s own at every moment, however often it is pressed: %j', async (init) => {
    const page = visit();
    const words = () => document.querySelector('main')!.outerHTML.replace(/ data-view="live"/, '');
    await tick();
    expect(page.press(init), 'in the introduction').toBe(true);
    paint(200, 16);
    const before = words();
    for (const when of ['settled', 'again, because the page did not come', 'and again']) {
      expect(page.press(init), when).toBe(true);
      expect(words(), 'nothing of the way in is changed by the press').toBe(before);
      paint(5, 16);
    }
    await tick(5000);
    expect(page.press(init), 'and later').toBe(true);
  });

  it('pressed, the oval comes towards the visitor and goes back: if the page never comes, all is as it was', async () => {
    const page = visit();
    await tick();
    paint(200, 16);
    expect(page.openedBy()).toBe(0);
    page.press();
    paint(28, 16);
    expect(page.openedBy()).toBeGreaterThan(0.2);
    expect(page.openedBy(), 'not over the words').toBeLessThan(0.3);
    paint(60, 16);
    expect(page.openedBy()).toBe(0);
    // Stopped half-way it does not stay there.
    page.press();
    paint(20, 16);
    page.button('Pause motion')!.click();
    expect(page.openedBy()).toBe(0);
  });

  it('back from NovaGift, with the page as it was left: the introduction is over and does not begin again', async () => {
    const page = visit();
    await tick();
    paint(10, 16);
    window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    expect(page.drawnAt()).toBe(SETTLED);
    expect(page.press()).toBe(true);
  });

  it('Enter with nothing focused goes in; on a button it is the button’s own', async () => {
    const page = visit({ graphics: 'none' });
    await tick();
    const click = vi.spyOn(page.link(), 'click').mockImplementation(() => {});
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(click).toHaveBeenCalledTimes(1);
    document.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(click).toHaveBeenCalledTimes(1);
  });
});

describe('the two controls', () => {
  it('pause, play and replay say what they do next', async () => {
    const page = visit();
    await tick();
    paint(200, 16);
    page.button('Pause motion')!.click();
    expect(page.button('Pause motion')).toBeNull();
    expect(page.button('Play motion')).toBeVisible();
    expect(frames).toHaveLength(0);
    page.button('Play motion')!.click();
    expect(frames).toHaveLength(1);
    page.button('Replay introduction')!.click();
    expect(page.drawnAt()).toBeLessThan(0.1);
    expect(page.button('Pause motion')).toBeVisible();
  });
});
