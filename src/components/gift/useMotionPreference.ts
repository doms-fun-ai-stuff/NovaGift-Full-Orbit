import { useEffect, useState, useSyncExternalStore } from 'react';

const mediaQuery = '(prefers-reduced-motion: reduce)';
const motionKeys = {
  recipient: 'nova.motion',
  giftPreview: 'nova.giftPreview.motion',
  skinDeck: 'nova.skinDeck.motion',
} as const;

function subscribe(update: () => void) {
  const media = window.matchMedia?.(mediaQuery);
  media?.addEventListener?.('change', update);
  return () => media?.removeEventListener?.('change', update);
}

function prefersReducedMotion() {
  return window.matchMedia?.(mediaQuery).matches ?? false;
}

function readMotion(key: string) {
  try {
    const value = localStorage.getItem(key);
    if (value === 'on' || value === 'off') return value === 'on';
  } catch {
    // Use the device preference when storage is unavailable.
  }
  return undefined;
}

// The deck and gift preview can opt in independently. A real gift always
// respects the recipient's device and never reads the designer's overrides.
export function useMotionPreference(scope: keyof typeof motionKeys) {
  const key = motionKeys[scope];
  const reduced = useSyncExternalStore(subscribe, prefersReducedMotion, () => true);
  const locked = reduced && scope === 'recipient';
  const [saved, setSaved] = useState(() => readMotion(key));
  const [siteEnabled, setSiteEnabled] = useState(
    () => scope === 'recipient' || readMotion(motionKeys.recipient) !== false
  );
  useEffect(() => {
    const sync = (event: Event) => {
      const value = (event as CustomEvent<boolean>).detail;
      if (scope === 'recipient') setSaved(value);
      else setSiteEnabled(value);
    };
    window.addEventListener('nova:motion', sync);
    return () => window.removeEventListener('nova:motion', sync);
  }, [scope]);
  const fallback = !reduced && siteEnabled;
  const enabled = !locked && (saved ?? fallback);

  function setMotion(value: boolean) {
    if (locked) return;
    const next = scope !== 'recipient' && value === fallback ? undefined : value;
    setSaved(next);
    try {
      if (next === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, next ? 'on' : 'off');
    } catch {
      // Keep the choice for this visit.
    }
    if (scope === 'recipient')
      window.dispatchEvent(new CustomEvent('nova:motion', { detail: value }));
  }

  return { enabled, setMotion, locked };
}
