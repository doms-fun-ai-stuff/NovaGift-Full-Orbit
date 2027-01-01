// What is chosen in one tab is stored without touching what another tab stored meanwhile.
import userEvent from '@testing-library/user-event';
import { Toast } from '@/components/ui/Toast';
import { cleanup, render, screen } from '@/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CONSENT_STORAGE_KEY, CONSENT_VERSION } from './ConsentContext.helpers';
import { defaults, preferencesKey, readPreferences, usePreferences, type Preferences } from './PreferencesContext.helpers';

const choices: [string, Partial<Preferences>][] = [['One hour', { expiryMinutes: 60 }], ['Fold', { narrowRail: true }], ['Unfold', { narrowRail: false }]];
function Choices() {
  const { preferences, update } = usePreferences();
  return (
    <>
      {choices.map(([name, value]) => <button key={name} onClick={() => update(value)}>{name}</button>)}
      <output>{JSON.stringify(preferences)}</output>
    </>
  );
}
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const anotherTabStores = (values: Partial<Preferences>) => localStorage.setItem(preferencesKey, JSON.stringify({ ...readPreferences(), ...values }));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify({ version: CONSENT_VERSION, preferences: { necessary: true, functional: true, analytics: false, marketing: false }, timestamp: 1 }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

it('folding the rail stores that and nothing else: an expiry chosen in another tab stays', async () => {
  render(<Choices />);
  anotherTabStores({ expiryMinutes: 1440 });
  await press('Fold');
  expect(readPreferences()).toEqual({ ...defaults, expiryMinutes: 1440, narrowRail: true });
});

it('nor does it store again what was chosen here before another tab chose something else', async () => {
  render(<Choices />);
  await press('One hour');
  expect(readPreferences().expiryMinutes).toBe(60);
  anotherTabStores({ expiryMinutes: 1440 });
  await press('Fold');
  expect(readPreferences()).toEqual({ ...defaults, expiryMinutes: 1440, narrowRail: true });
});

it('a choice that could not be stored is stored with the next one that can', async () => {
  render(<Choices />);
  const refused = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Storage unavailable');
  });
  await press('One hour');
  expect(readPreferences().expiryMinutes).toBe(defaults.expiryMinutes);
  refused.mockRestore();
  await press('Fold');
  expect(readPreferences()).toEqual({ ...defaults, expiryMinutes: 60, narrowRail: true });
});

it('a choice that could not be stored says that it lasts for this visit, and does not speak of the expiry', async () => {
  render(<><Choices /><Toast /></>);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('Storage unavailable');
  });
  await press('Fold');
  expect(await screen.findByText('This choice will last for this visit only.')).toBeVisible();
});
