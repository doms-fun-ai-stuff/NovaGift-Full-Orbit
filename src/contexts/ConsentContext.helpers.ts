import { createContext, useContext } from 'react';

export interface ConsentPreferences {
  necessary: boolean; // Always true, required for basic functionality
  functional: boolean; // Keeps the choices made in Settings (PreferencesContext)
  // Never asked for and read by nothing: kept false so that what a browser has stored keeps its shape.
  analytics: boolean;
  marketing: boolean;
}

export interface ConsentContextType {
  preferences: ConsentPreferences;
  hasConsented: boolean;
  showConsentBanner: boolean;
  updatePreferences: (prefs: Partial<ConsentPreferences>) => void;
  rejectOptional: () => void;
  dismissBanner: () => void;
}

export const ConsentContext = createContext<ConsentContextType | undefined>(undefined);

export const CONSENT_STORAGE_KEY = 'nv.consent.preferences';
export const CONSENT_VERSION = '1.0';

export function useConsent() {
  const context = useContext(ConsentContext);
  if (context === undefined) {
    throw new Error('useConsent must be used within a ConsentProvider');
  }
  return context;
}

/** What this browser has stored of it now. Another tab may have changed it since this page was opened. */
export function mayKeepNow(): boolean {
  try {
    const { version, preferences } = JSON.parse(localStorage.getItem(CONSENT_STORAGE_KEY) ?? '{}');
    return version === CONSENT_VERSION && preferences?.functional === true;
  } catch {
    return false;
  }
}

// Helper hooks for specific consent types
export function useFunctionalConsent(): boolean {
  const { preferences } = useConsent();
  return preferences.functional;
}
