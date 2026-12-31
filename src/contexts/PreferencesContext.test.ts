import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook } from '@/test-utils';
import { useConsent } from './ConsentContext.helpers';
import {
  defaults,
  preferencesKey,
  readPreferences,
  usePreferences,
} from './PreferencesContext.helpers';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it('migrates supported day choices and the existing wallet style without rewriting them', () => {
  localStorage.setItem(
    'novagift_settings',
    JSON.stringify({ defaultExpiry: '7', notifications: false })
  );
  localStorage.setItem('nv.header.walletStyle', 'Cobalt');
  expect(readPreferences()).toEqual({
    expiryMinutes: 10080,
    notifications: false,
    walletStyle: 'Cobalt',
  });
  expect(localStorage.getItem(preferencesKey)).toBeNull();
});

it('starts at the seven days Create has always started at, and knows its longest choice', () => {
  expect(defaults.expiryMinutes).toBe(10080);
  localStorage.setItem('novagift_settings', '{"defaultExpiry":"30"}');
  expect(readPreferences().expiryMinutes).toBe(43200);
});

it.each([
  '{',
  'null',
  '{"defaultExpiry":"0"}',
  '{"expiryMinutes":720}',
  '{"expiryMinutes":-1,"walletStyle":"Blue"}',
])('keeps the Create defaults for invalid or unsupported settings %s', (saved) => {
  localStorage.setItem(preferencesKey, saved);
  expect(readPreferences()).toEqual(defaults);
});

it('keeps choices in memory until functional storage is enabled, and stops saving after opt-out', () => {
  localStorage.setItem(preferencesKey, JSON.stringify({ ...defaults, walletStyle: 'Cobalt' }));
  const { result } = renderHook(() => ({ ...usePreferences(), consent: useConsent() }));
  expect(result.current.preferences).toEqual(defaults);
  act(() => result.current.update({ notifications: false }));
  expect(result.current.preferences.notifications).toBe(false);
  expect(readPreferences().notifications).toBe(true);
  act(() => result.current.consent.updatePreferences({ functional: true }));
  expect(readPreferences()).toEqual({ ...defaults, walletStyle: 'Cobalt', notifications: false });
  act(() => result.current.consent.updatePreferences({ functional: false }));
  act(() => result.current.update({ expiryMinutes: 1440 }));
  expect(result.current.preferences.expiryMinutes).toBe(1440);
  expect(readPreferences().expiryMinutes).toBe(defaults.expiryMinutes);
});

it('falls back to visit-only preferences when the browser refuses to save', () => {
  const { result } = renderHook(() => ({ ...usePreferences(), consent: useConsent() }));
  act(() => result.current.consent.updatePreferences({ functional: true }));
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Storage unavailable');
  });
  act(() => result.current.update({ walletStyle: 'Outline' }));
  expect(result.current.persistent).toBe(false);
  expect(result.current.preferences.walletStyle).toBe('Outline');
});
