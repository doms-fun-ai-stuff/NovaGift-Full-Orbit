/**
 * The still pictures of the 22 current designs on the stage (UI integration, steps S20 and S21a):
 * closed and open, front and back, each its own. They are what a recipient sees while the 3D model
 * loads and whenever it cannot be drawn. This file runs without WebGL, as a browser without it does;
 * which model is loaded, and when, is in GiftStage.models.test.tsx.
 */
import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@/test-utils';
import { currentDesigns, type Presentation } from '@/lib/presentation';
import { GiftExperience } from './GiftExperience';
import { label } from './editions';

// Counts every time a 3D model is mounted: without WebGL none may be.
const models = vi.hoisted(() => {
  const mounted: string[] = [];
  const standIn = () => ({
    default: ({ design }: { design: Presentation }) => {
      mounted.push([design.assetVersion, design.wrap, design.skin].join(' '));
      return <i data-testid="gift-model" />;
    },
  });
  return { mounted, standIn };
});
vi.mock('./GiftModel', models.standIn);
vi.mock('./collection/GiftModel', models.standIn);

const stage = () => document.querySelector('.nv-stage')!;
const picture = () => document.querySelector('.nv-stage .nv-poster img')?.getAttribute('src');
const design = (wrap: Presentation['wrap'], skin: Presentation['skin'], assetVersion: Presentation['assetVersion']): Presentation => ({
  version: 1,
  assetVersion,
  skin,
  wrap,
  reveal: 'instant',
  celebration: 'none',
});

afterEach(() => {
  cleanup();
  models.mounted.length = 0;
  vi.unstubAllGlobals();
});

describe('a gift of the current collection on the stage', () => {
  it.each(currentDesigns.map(({ wrap, skin, assetVersion }) => [wrap, skin, assetVersion] as const))(
    '%s %s, edition %i: its own picture closed, from behind, open and open from behind; no 3D code is asked for',
    async (wrap, skin, assetVersion) => {
      const gift = design(wrap, skin, assetVersion);
      render(<GiftExperience design={gift} amount="3" asset="XLM" message="Enjoy!" />);
      expect(stage()).toHaveAttribute('data-edition', String(assetVersion));
      expect(stage()).toHaveAttribute('data-wrap', wrap);
      expect(stage()).toHaveAttribute('data-skin', skin);
      expect(document.querySelector('.nv-eyebrow')).toHaveTextContent(label(gift).name);
      const own = assetVersion === 2 ? '' : 'v' + assetVersion + '-';
      const others = assetVersion === 5 ? '' : own;
      const base = '/gifts/editions/';
      const seen: Array<string | null | undefined> = [picture()];
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      seen.push(picture());
      fireEvent.click(screen.getByRole('button', { name: 'Front' }));
      fireEvent.click(screen.getByRole('button', { name: 'Open gift' }));
      expect(stage()).toHaveAttribute('data-phase', 'open');
      seen.push(picture());
      fireEvent.click(screen.getByRole('button', { name: 'Back' }));
      seen.push(picture());
      expect(seen).toEqual([
        base + own + wrap + '-' + skin + '.webp',
        base + others + wrap + '-' + skin + '-back.webp',
        base + others + wrap + '-' + skin + '-open.webp',
        base + others + wrap + '-' + skin + '-reverse.webp',
      ]);
      for (const address of seen) expect(existsSync('public' + address), String(address)).toBe(true);
      // The opened gift says what it holds, with or without a model.
      expect(document.querySelector('.nv-message')).toHaveTextContent('3 XLM');
      expect(document.querySelector('.nv-message blockquote')).toHaveTextContent('Enjoy!');
      await new Promise((done) => setTimeout(done, 20));
      expect(stage()).toHaveAttribute('data-renderer', 'static');
      expect(screen.queryByTestId('gift-model')).toBeNull();
      expect(models.mounted).toEqual([]);
    }
  );

  it('names the design to a screen reader, never "red wax seal" for a Blue Seal', () => {
    render(<GiftExperience design={design('wax', 'vaporwave', 5)} />);
    const group = document.querySelector('.nv-interact')!;
    expect(group.getAttribute('aria-label')).toContain('Vaporwave Blue Seal.');
    expect(group.getAttribute('aria-label')).not.toContain('red wax');
  });
});
