import { describe, it, expect } from 'vitest';
import { clampDemoMinutes, demoPresetFromUrl, demoShortcutEnabled } from './demoPreset';

describe('demo preset', () => {
  it('is on only when VITE_DEMO_SHORTCUT is exactly "true"', () => {
    expect(demoShortcutEnabled({ VITE_DEMO_SHORTCUT: 'true' })).toBe(true);
    expect(demoShortcutEnabled({ VITE_DEMO_SHORTCUT: 'false' })).toBe(false);
    expect(demoShortcutEnabled({})).toBe(false);
  });

  it('keeps the URL minutes between 2 and 120, defaulting to 5', () => {
    expect(clampDemoMinutes('5')).toBe(5);
    expect(clampDemoMinutes('1')).toBe(2);
    expect(clampDemoMinutes('999')).toBe(120);
    expect(clampDemoMinutes('7.6')).toBe(8);
    expect(clampDemoMinutes('soon')).toBe(5);
    expect(clampDemoMinutes(null)).toBe(5);
  });

  it('reads the Volunteer Night preset from the URL', () => {
    expect(demoPresetFromUrl(new URLSearchParams('demo=volunteer-night&minutes=1'))).toEqual({
      name: 'Volunteer Night',
      budget: '6',
      poolSize: 2,
      perClaimAmount: '3',
      codeCount: 2,
      graceMinutes: 0,
      durationMinutes: 2,
    });
    expect(demoPresetFromUrl(new URLSearchParams('demo=other'))).toBeNull();
    expect(demoPresetFromUrl(new URLSearchParams(''))).toBeNull();
  });
});
