import { createContext, useContext } from 'react';

// The same durations are available in Settings and on a new gift (pages/Create.tsx; a test compares the two).
export const expiryChoices = [
  { id: '60', label: '1 hour' },
  { id: '1440', label: '1 day' },
  { id: '4320', label: '3 days' },
  { id: '10080', label: '7 days' },
  { id: '43200', label: '30 days' },
];

export const walletStyles = ['Solid', 'Outline', 'Cobalt'] as const;
export type WalletStyle = (typeof walletStyles)[number];
export type Preferences = {
  walletStyle: WalletStyle;
  expiryMinutes: number;
  notifications: boolean;
  /** The rail beside the page as it was left: folded to its icons, or not. Not set, it goes by the window (AppLayout). */
  narrowRail?: boolean;
};

export const defaults: Preferences = {
  walletStyle: 'Solid',
  // What a new gift has always started with: someone who never opens Settings sees no change.
  expiryMinutes: 10080,
  notifications: true,
};
export const preferencesKey = 'nv.preferences';

export function readPreferences(): Preferences {
  try {
    const saved = JSON.parse(
      localStorage.getItem(preferencesKey) ?? localStorage.getItem('novagift_settings') ?? '{}'
    );
    const style = saved.walletStyle ?? localStorage.getItem('nv.header.walletStyle');
    // The previous page stored days and offered durations Create cannot send.
    const minutes = saved.expiryMinutes ?? Number(saved.defaultExpiry) * 1440;
    return {
      walletStyle: walletStyles.find((choice) => choice === style) ?? defaults.walletStyle,
      expiryMinutes: expiryChoices.some(({ id }) => Number(id) === minutes)
        ? minutes
        : defaults.expiryMinutes,
      notifications: saved.notifications !== false,
      narrowRail: typeof saved.narrowRail === 'boolean' ? saved.narrowRail : undefined,
    };
  } catch {
    return defaults;
  }
}

export const PreferencesContext = createContext<{
  preferences: Preferences;
  update: (values: Partial<Preferences>) => void;
  persistent: boolean;
} | null>(null);

export function usePreferences() {
  const value = useContext(PreferencesContext);
  if (!value) throw new Error('usePreferences requires a PreferencesProvider');
  return value;
}
