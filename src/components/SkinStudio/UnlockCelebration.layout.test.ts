import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const read = (relative: string) => fs.readFileSync(path.resolve(__dirname, relative), 'utf8');

// jsdom has no layout, so this guards the rule itself (Docker review: the unlock banner's message was
// squeezed into a narrow column because the full-width .nv-link Dismiss took the row).
describe('the unlock banner layout', () => {
  it('keeps Dismiss to its own width, so the message takes the row', () => {
    expect(read('../../styles/gift.css')).toMatch(/\.nv-link \{\s*width: 100%;/); // why the override is needed
    const css = read('./collection.css');
    expect(css).toMatch(/\.nv-unlocked \.nv-link \{[^}]*flex: 0 0 auto;[^}]*width: auto;/);
    expect(css).toMatch(/\.nv-unlocked p \{[^}]*flex: 1;[^}]*min-width: 0;/);
  });
});
