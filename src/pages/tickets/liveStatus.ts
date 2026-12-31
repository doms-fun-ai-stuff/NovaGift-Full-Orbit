/**
 * Freshness for the live dashboard. "Live" is shown only while this browser is
 * online, the last poll succeeded and the figures are younger than
 * STALE_AFTER_MS; anything else reads as reconnecting or offline, so an old
 * count is never presented as current.
 */
import { useEffect, useState } from 'react';

export const POLL_MS = 2_000;
export const STALE_AFTER_MS = 2 * POLL_MS;

export type Freshness = 'live' | 'delayed' | 'offline';

export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);
  return online;
}

/** The current time, re-read every `intervalMs` so time-based labels move on their own. */
export function useNow(intervalMs = 1_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function freshnessOf({ online, dataUpdatedAt, errorUpdatedAt, now }: {
  online: boolean;
  dataUpdatedAt: number;
  errorUpdatedAt: number;
  now: number;
}): Freshness {
  if (!online) return 'offline';
  if (errorUpdatedAt > dataUpdatedAt) return 'delayed';
  if (now - dataUpdatedAt >= STALE_AFTER_MS) return 'delayed';
  return 'live';
}

/** "3 min" / "45 s": a short, human age for a countdown or a last update. */
export function shortDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest ? `${m} min ${rest} s` : `${m} min`;
}

/** A short reference for an attempt id that staff can read aloud. */
export function attemptRef(attemptId: string): string {
  return attemptId.replace(/-/g, '').slice(0, 8).toUpperCase();
}

/** Session storage that never throws (private modes may disable it). */
export const tabStore = {
  get(key: string): string | null {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      sessionStorage.setItem(key, value);
    } catch {
      /* storage unavailable: the value is simply not kept */
    }
  },
};
