// S02 (design tokens and theme). Two things later steps lean on:
// 1. the three variables of the new look resolve in the light and in the dark theme, and white
//    text on the primary fill stays readable (4.5 to 1) wherever it sits on the gradient;
// 2. the theme provider still restores the choice stored on the device.
// jsdom applies the rules of an injected sheet in order (no specificity), which is enough here:
// tokens.css declares :root first and .light after it, as the browser resolves them.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ThemeProvider } from './ThemeContext';
import { useTheme, type Theme } from './ThemeContext.helpers';

const TOKENS = fs.readFileSync(path.resolve(__dirname, '../styles/tokens.css'), 'utf8');
const KEY = 'novagift_theme';
const NEW_TOKENS = ['--nv-logo-blue', '--nv-action-fill', '--nv-action-shadow'] as const;
const THEMES: Theme[] = ['light', 'dark'];

function Probe() {
  const { theme, toggleTheme } = useTheme();
  return <button onClick={toggleTheme}>{theme}</button>;
}
const mount = () => render(<ThemeProvider><Probe /></ThemeProvider>);

/** What the root element resolves each new variable to once the provider has applied a theme. */
function tokensIn(theme: Theme) {
  localStorage.setItem(KEY, theme);
  const view = mount();
  expect(document.documentElement.className).toBe(theme);
  const style = getComputedStyle(document.documentElement);
  const values = Object.fromEntries(NEW_TOKENS.map((name) => [name, style.getPropertyValue(name).trim()]));
  view.unmount();
  document.documentElement.className = '';
  return values as Record<(typeof NEW_TOKENS)[number], string>;
}

/** WCAG 2 relative luminance of #rrggbb, and the contrast ratio of two such colours. */
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const channel = parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}
const sixDigits = (hex: string) => (hex.length === 4 ? `#${[...hex.slice(1)].map((c) => c + c).join('')}` : hex);

let sheet: HTMLStyleElement;
beforeEach(() => {
  localStorage.clear();
  document.documentElement.className = '';
  sheet = document.createElement('style');
  sheet.textContent = TOKENS;
  document.head.append(sheet);
});
afterEach(() => sheet.remove());

describe('the tokens of the new look', () => {
  it('resolve in the light and in the dark theme', () => {
    for (const theme of THEMES) {
      const values = tokensIn(theme);
      for (const name of NEW_TOKENS) expect(values[name], `${name} in the ${theme} theme`).not.toBe('');
      expect(values['--nv-logo-blue'], `the logo blue in the ${theme} theme`).toMatch(/^#[0-9a-f]{6}$/i);
    }
    // The logo has one blue: primary controls carry it in both themes.
    expect(tokensIn('light')['--nv-logo-blue']).toBe(tokensIn('dark')['--nv-logo-blue']);
  });

  it('give the pill button its fill and shadow, and keep its text at 4.5 to 1 on every stop of the fill', () => {
    const pill = TOKENS.match(/\.nv-action-pill \{([^}]*)\}/)?.[1] ?? '';
    expect(pill).toMatch(/background: var\(--nv-action-fill\)[^;]*var\(--nv-logo-blue\);/);
    expect(pill).toMatch(/box-shadow: var\(--nv-action-shadow\);/);
    expect(pill).toMatch(/border-radius: 999px;/);
    const text = sixDigits(pill.match(/(?:^|[\s;])color: (#[0-9a-f]{3,6});/i)?.[1] ?? '');
    expect(text).toMatch(/^#[0-9a-f]{6}$/i);
    for (const theme of THEMES) {
      const values = tokensIn(theme);
      const blue = values['--nv-logo-blue'];
      // Luminance is convex along a gradient between two stops, so the lightest point is a stop.
      const stops = values['--nv-action-fill'].replaceAll('var(--nv-logo-blue)', blue).match(/#[0-9a-f]{6}\b/gi) ?? [];
      expect(stops.length, `colour stops of the fill in the ${theme} theme`).toBeGreaterThanOrEqual(2);
      for (const stop of [...stops, blue]) {
        expect(contrast(text, stop), `${text} on ${stop} in the ${theme} theme`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('the theme provider', () => {
  it('restores the choice stored on the device', () => {
    for (const theme of THEMES) {
      localStorage.setItem(KEY, theme);
      const view = mount();
      expect(screen.getByRole('button').textContent).toBe(theme);
      expect(document.documentElement.className).toBe(theme);
      view.unmount();
      document.documentElement.className = '';
    }
  });

  it('starts light when nothing is stored, and keeps the class the page set before the app started', () => {
    const first = mount();
    expect(screen.getByRole('button').textContent).toBe('light');
    first.unmount();

    // index.html applies the stored theme before first paint; the provider trusts that class.
    document.documentElement.className = 'dark';
    localStorage.setItem(KEY, 'light');
    mount();
    expect(screen.getByRole('button').textContent).toBe('dark');
  });

  it('stores a new choice, and the next visit starts with it', () => {
    const first = mount();
    fireEvent.click(screen.getByRole('button'));
    expect(screen.getByRole('button').textContent).toBe('dark');
    expect(document.documentElement.className).toBe('dark');
    expect(localStorage.getItem(KEY)).toBe('dark');
    first.unmount();

    document.documentElement.className = '';
    mount();
    expect(screen.getByRole('button').textContent).toBe('dark');
  });
});
