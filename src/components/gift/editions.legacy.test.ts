import { readFileSync } from 'node:fs';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { readPresentation, storedPresentationSchema, type Presentation } from '@/lib/presentation';
import {
  allDesigns,
  oldGifts,
  shapes,
} from '../../../server/src/__tests__/fixtures/legacy-designs';
import { GiftExperience } from './GiftExperience';
import { label } from './editions';
import { artwork } from './artwork';

// Run the real stage, model selection and asset loaders. Only the GPU is absent.
// SVG keeps Three's scene elements out of the HTML namespace in jsdom.
vi.mock('@react-three/fiber', () => {
  const state = {
    gl: { domElement: document.createElement('canvas'), debug: {} },
    scene: {},
    invalidate() {},
  };
  return {
    Canvas: ({ children }: { children: ReactNode }) => createElement('svg', null, children),
    useThree: (select?: (s: typeof state) => unknown) => (select ? select(state) : state),
    useFrame: () => {},
  };
});
vi.mock('./collection/GiftModel', () => ({
  default: () => createElement('i', { id: 'wrong-model' }),
}));

const models: string[] = [];
const textures: string[] = [];
beforeEach(() => {
  localStorage.setItem('nova.motion', 'off');
  vi.stubGlobal('WebGL2RenderingContext', class {});
  vi.stubGlobal('IntersectionObserver', undefined);
  // Record what the model actually needs, then exercise the no-GPU fallback.
  vi.stubGlobal('fetch', async (url: string) => {
    models.push(url);
    return { ok: false };
  });
  vi.stubGlobal(
    'Image',
    class {
      src = '';
      async decode() {
        textures.push(this.src);
        throw new Error('No GPU');
      }
    }
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem('nova.motion');
  models.length = textures.length = 0;
});

function checkModel({ assetVersion, skin, wrap }: Presentation) {
  const file =
    skin === 'heirloom' || wrap === 'heirloom'
      ? 'heirloom-v1'
      : wrap === 'present'
        ? null
        : assetVersion === 2
          ? wrap === 'card'
            ? 'card-v2'
            : 'wax-v2'
          : skin === 'signature'
            ? 'signature-v1'
            : null;
  expect(models).toEqual(file ? ['/gifts/' + file + '.glb'] : []);
  if (file) {
    expect(readFileSync('public' + models[0]).toString('ascii', 0, 4)).toBe('glTF');
    expect(textures).toHaveLength(0);
  } else {
    expect(textures).toHaveLength(wrap === 'present' ? 2 : 6);
    for (const src of textures) expect(src.startsWith('data:image/svg+xml,%3Csvg')).toBe(true);
  }
}

function pictures(
  { skin, assetVersion, wrap, inside }: Presentation,
  opened: boolean,
  back: boolean
) {
  const side = opened ? (back ? '-reverse' : '-open') : back ? '-back' : '';
  if (assetVersion === 2) return [`/gifts/editions/${wrap}-${skin}${side}.webp`];
  if (skin === 'heirloom') return [`/gifts/heirloom-v1${side}.webp`];
  if (wrap === 'present') return [artwork(skin, 'sealed', wrap, opened, inside)];
  if (skin === 'signature') return [`/gifts/signature-v1${side || '-' + (wrap ?? 'wax')}.webp`];
  if (back) return [artwork(skin, 'back')];
  if (!opened) return [artwork(skin, 'sealed', wrap)];
  return [artwork(skin, 'lining'), artwork(inside ?? skin, 'note'), artwork(skin, 'pocket')];
}

describe('gifts sent before the collection changed', () => {
  it('accepts every original combination without normalising the design or changing its name', () => {
    expect(shapes).toHaveLength(85);
    let count = 0;
    for (const { name, presentation } of allDesigns()) {
      expect(storedPresentationSchema.parse(presentation)).toStrictEqual(presentation);
      const read = readPresentation({ presentation });
      expect(read).toStrictEqual(presentation);
      expect(label(read).name).toBe(name);
      count++;
    }
    expect(count).toBe(9180);
  });

  it.each(oldGifts)(
    '$id keeps its name, model and four views',
    async ({ design, metadata, name }) => {
      const read = readPresentation(metadata);
      expect(read).toStrictEqual(design);
      const { container, getByText } = render(createElement(GiftExperience, { design: read }));
      expect(container.querySelector('.nv-eyebrow')?.textContent).toBe(name);
      const stage = container.querySelector('.nv-stage')!;
      await waitFor(() => expect(stage.getAttribute('data-renderer')).toBe('static'), {
        onTimeout: () => new Error('The earlier model did not fall back to still pictures'),
      });
      expect(container.querySelector('#wrong-model')).toBeNull();
      checkModel(design);
      function check(opened: boolean, back: boolean) {
        const actual = Array.from(stage.querySelectorAll('.nv-poster img'), (img) =>
          img.getAttribute('src')
        );
        const expected = pictures(design, opened, back);
        expect(actual).toHaveLength(expected.length);
        expected.forEach((src, i) => {
          if (src.startsWith('data:image/svg+xml,%3Csvg')) {
            expect(actual[i] === src, 'inline artwork layer ' + i).toBe(true);
          } else {
            expect(actual[i]).toBe(src);
            expect(readFileSync('public' + src).toString('ascii', 8, 12), src).toBe('WEBP');
          }
        });
      }
      check(false, false);
      fireEvent.click(getByText('Back'));
      check(false, true);
      fireEvent.click(getByText('Front'));
      fireEvent.click(getByText('Open gift'));
      check(true, false);
      fireEvent.click(getByText('Back'));
      check(true, true);
    }
  );
});
