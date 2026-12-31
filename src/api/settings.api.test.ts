import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, SETTINGS_KEY, TEST_SETTINGS } from '@/test/apiMocks';
import { DEFAULT_SETTINGS, fetchSettings } from './settings.api';

describe('whether a gift to a wallet can be made (GET /api/qr/settings, boundGifts)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is off while the settings are loading or cannot be read', () => {
    expect(DEFAULT_SETTINGS.boundGifts).toBe(false);
  });

  it('is on only when the server says exactly true', async () => {
    mockApi({ [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true } } });
    expect((await fetchSettings()).boundGifts).toBe(true);
  });

  it('is off when the field is false, absent (an older server) or anything else', async () => {
    for (const body of [{ ...TEST_SETTINGS, boundGifts: false }, TEST_SETTINGS, { ...TEST_SETTINGS, boundGifts: 'true' }, { ...TEST_SETTINGS, boundGifts: 1 }]) {
      mockApi({ [SETTINGS_KEY]: { body } });
      expect((await fetchSettings()).boundGifts).toBe(false);
    }
  });

  it('changes nothing else in what the app reads from the settings', async () => {
    mockApi({ [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, boundGifts: true } } });
    const withField = await fetchSettings();
    mockApi({});
    const without = await fetchSettings();
    expect({ ...withField, boundGifts: false }).toEqual(without);
    expect(Object.keys(withField).sort()).toEqual(Object.keys(without).sort());
  });
});
