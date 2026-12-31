import { useToast } from '@/hooks/useToast.helpers';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useFunctionalConsent } from './ConsentContext.helpers';
import {
  defaults,
  preferencesKey,
  PreferencesContext,
  readPreferences,
  type Preferences,
} from './PreferencesContext.helpers';

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const remember = useFunctionalConsent();
  const { addToast } = useToast();
  const [changes, setChanges] = useState<Partial<Preferences>>();
  // What was chosen here and is not stored yet.
  const waiting = useRef<Partial<Preferences>>({});
  const [storageError, setStorageError] = useState(false);
  // Consent hydrates after mount. Keep visit-only choices live across routes,
  // and do not write anything until the user actually changes a preference.
  const saved = useMemo(() => (remember ? readPreferences() : defaults), [remember]);
  const preferences = useMemo(() => ({ ...saved, ...changes }), [saved, changes]);
  useEffect(() => {
    if (!remember || !Object.keys(waiting.current).length) return;
    try {
      // Another tab may have stored something since this one read it: only what was chosen here is changed.
      localStorage.setItem(preferencesKey, JSON.stringify({ ...readPreferences(), ...waiting.current }));
      waiting.current = {};
      setStorageError(false);
    } catch {
      setStorageError(true);
    }
  }, [changes, remember]);

  const expiryChanged = changes?.expiryMinutes !== undefined;
  useEffect(() => {
    if (storageError && remember)
      addToast(`${expiryChanged ? 'Your default expiry' : 'This choice'} will last for this visit only.`, 'warning');
  }, [storageError, remember, expiryChanged, addToast]);

  const update = (values: Partial<Preferences>) => {
    waiting.current = { ...waiting.current, ...values };
    setChanges((previous) => ({ ...previous, ...values }));
  };
  return (
    <PreferencesContext.Provider
      value={{ preferences, update, persistent: remember && !storageError }}
    >
      {children}
    </PreferencesContext.Provider>
  );
}
