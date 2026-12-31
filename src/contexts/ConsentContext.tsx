import { useState, useEffect, ReactNode } from 'react';
import {
  ConsentContext,
  ConsentPreferences,
  CONSENT_STORAGE_KEY,
  CONSENT_VERSION,
} from './ConsentContext.helpers';
import { followPermission } from '@/lib/localProfile';

export function ConsentProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState<ConsentPreferences>({
    necessary: true,
    functional: false,
    analytics: false,
    marketing: false,
  });

  const [hasConsented, setHasConsented] = useState(false);
  const [showConsentBanner, setShowConsentBanner] = useState(false);

  // Load consent preferences on mount
  useEffect(() => {
    try {
      const stored = localStorage.getItem(CONSENT_STORAGE_KEY);
      if (stored) {
        const parsed = JSON.parse(stored);
        // Check if consent version matches (for future consent updates)
        if (parsed.version === CONSENT_VERSION) {
          setPreferences(parsed.preferences);
          setHasConsented(true);
          setShowConsentBanner(false);
          return;
        }
      }
    } catch (error) {
      console.error('Error loading consent preferences:', error);
    }

    // Show banner if no valid consent found
    setShowConsentBanner(true);
  }, []);

  const updatePreferences = (newPrefs: Partial<ConsentPreferences>) => {
    const updated = { ...preferences, ...newPrefs, necessary: true };
    setPreferences(updated);

    // Save to localStorage (using basic localStorage since this is consent itself)
    try {
      localStorage.setItem(
        CONSENT_STORAGE_KEY,
        JSON.stringify({
          version: CONSENT_VERSION,
          preferences: updated,
          timestamp: Date.now(),
        })
      );

      // Also set individual flags for easy access by other parts of the app
      localStorage.setItem('nv.consent.functional', updated.functional.toString());
      localStorage.setItem('nv.consent.analytics', updated.analytics.toString());
      localStorage.setItem('nv.consent.marketing', updated.marketing.toString());

      setHasConsented(true);
    } catch (error) {
      console.error('Error saving consent preferences:', error);
    }
    followPermission(updated.functional);
  };

  const rejectOptional = () => {
    updatePreferences({
      functional: false,
      analytics: false,
      marketing: false,
    });
    setShowConsentBanner(false);
  };

  const dismissBanner = () => {
    setShowConsentBanner(false);
  };

  return (
    <ConsentContext.Provider
      value={{
        preferences,
        hasConsented,
        showConsentBanner,
        updatePreferences,
        rejectOptional,
        dismissBanner,
      }}
    >
      {children}
    </ConsentContext.Provider>
  );
}
