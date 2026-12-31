/**
 * The 3D code fails to load (UI integration, step S21a): the file is missing, the connection drops, or the
 * module throws. A picture of the gift stands in, and the amount, the note and the collect action are there.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@/test-utils';
import type { Presentation } from '@/lib/presentation';
import { GiftExperience } from './GiftExperience';

const asked = vi.hoisted(() => ({ earlier: 0, collection: 0 }));
vi.mock('./GiftModel', () => {
  asked.earlier += 1;
  throw new Error('the 3D code for editions 1 and 2 could not be loaded');
});
vi.mock('./collection/GiftModel', () => {
  asked.collection += 1;
  throw new Error('the 3D code for editions 3 to 5 could not be loaded');
});

const stage = () => document.querySelector('.nv-stage')!;
const picture = () => document.querySelector('.nv-poster img')?.getAttribute('src');

let quiet: { mockRestore(): void };
beforeEach(() => {
  vi.stubGlobal('WebGL2RenderingContext', class {});
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private report: (entries: Array<{ isIntersecting: boolean }>) => void) {}
      observe() {
        this.report([{ isIntersecting: true }]);
      }
      disconnect() {}
    }
  );
  // React reports the failed import on the console; the stage handles it.
  quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  quiet.mockRestore();
});

describe('the 3D code cannot be loaded', () => {
  it.each([
    ['a gift of the current collection', { version: 1, assetVersion: 4, skin: 'silver', wrap: 'present', reveal: 'unfold', celebration: 'starlight' }, '/gifts/editions/v4-present-silver'],
    ['a Red Seal of edition 2', { version: 1, assetVersion: 2, skin: 'signature', wrap: 'wax', reveal: 'unfold', celebration: 'none' }, '/gifts/editions/wax-signature'],
  ] as Array<[string, Presentation, string]>)('%s: its picture stands in, and the gift opens with its amount, note and collect action', async (_what, design, address) => {
    render(
      <GiftExperience design={design} amount="3" asset="XLM" message="Enjoy!" senderName="Dana">
        <button type="button">Collect gift</button>
      </GiftExperience>
    );
    await waitFor(() => expect(stage()).toHaveAttribute('data-renderer', 'static'));
    expect(asked.earlier + asked.collection).toBeGreaterThan(0);
    expect(picture()).toBe(address + '.webp');
    fireEvent.click(screen.getByRole('button', { name: 'Open gift' }));
    fireEvent.click(screen.getByRole('button', { name: 'Skip animation' }));
    expect(stage()).toHaveAttribute('data-phase', 'open');
    expect(picture()).toBe(address + '-open.webp');
    expect(document.querySelector('.nv-message strong')).toHaveTextContent('3 XLM');
    expect(document.querySelector('.nv-message blockquote')).toHaveTextContent('Enjoy!');
    expect(screen.getByRole('button', { name: 'Collect gift' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Collect gift' })).toBeEnabled();
  });
});
