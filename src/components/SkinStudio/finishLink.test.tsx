/**
 * /skins?finish=<gift>:<finish>: a link to one design of the current collection (the Overview has one for each).
 * ?reward=<finish> names a finish only; four finishes are made in more than one gift, so a link to a design names both.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@/test-utils';
import { mockApi } from '@/test/apiMocks';
import { currentDesigns } from '@/lib/presentation';
import { finishKey, label } from '../gift/editions';
import SkinStudioRoute from './SkinStudioRoute';

const visit = (query: string) => render(<SkinStudioRoute />, { routerProps: { initialEntries: ['/skins' + query] } });
const shown = () => document.querySelector('.nv-config h2')?.textContent;

beforeEach(() => {
  localStorage.clear();
  mockApi({});
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('a link to one design', () => {
  it.each(currentDesigns.map((design) => [finishKey(design), design] as const))('%s opens with that design in front, and stores nothing', (key, design) => {
    visit('?finish=' + key);
    expect(shown()).toBe(label(design).name);
    const stage = document.querySelector('.nv-stage')!;
    expect(stage).toHaveAttribute('data-wrap', design.wrap);
    expect(stage).toHaveAttribute('data-edition', String(design.assetVersion));
    expect(localStorage.getItem('nova.gift.default')).toBeNull();
  });

  it.each(['', 'holoBlue', 'card:signature', 'WAX:holoBlue', 'wax:holoBlue ', 'constructor', '<img src=x>'])('ignores %j: the page opens as it does without it', (asked) => {
    const plain = visit('');
    const usual = shown();
    plain.unmount();
    visit('?finish=' + encodeURIComponent(asked));
    expect(shown()).toBe(usual);
  });
});
