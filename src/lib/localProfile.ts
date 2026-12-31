import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { mayKeepNow } from '@/contexts/ConsentContext.helpers';

/** What a person puts on their own screen for a wallet. It stays in this browser: no request carries any of it. */
export interface LocalProfile {
  name: string;
  /** A small square picture as a data URL, made by photoOf. */
  photo?: string;
}

const CHANGED = 'nv:profile';
const PREFIX = 'nv.profile.';
const keyOf = (wallet: string) => PREFIX + wallet;
// By wallet, what may not be stored or could not be: it lasts as long as this page is open.
const visit = new Map<string, string>();

function subscribe(changed: () => void) {
  window.addEventListener(CHANGED, changed);
  window.addEventListener('storage', changed); // another tab of this browser
  return () => {
    window.removeEventListener(CHANGED, changed);
    window.removeEventListener('storage', changed);
  };
}

function read(wallet: string): string | null {
  const now = visit.get(wallet);
  if (now !== undefined || !mayKeepNow()) return now ?? null;
  try {
    return localStorage.getItem(keyOf(wallet));
  } catch {
    return null;
  }
}

function parse(raw: string | null): LocalProfile {
  try {
    const { name, photo } = JSON.parse(raw ?? '{}');
    return {
      name: typeof name === 'string' ? name : '',
      photo: typeof photo === 'string' && /^data:image\/(webp|png);base64,/.test(photo) ? photo : undefined,
    };
  } catch {
    return { name: '' };
  }
}

function write(wallet: string, change: Partial<LocalProfile>) {
  const profile = { ...parse(read(wallet)), ...change };
  const raw = JSON.stringify(profile);
  visit.set(wallet, raw);
  if (mayKeepNow()) {
    try {
      if (profile.name || profile.photo) localStorage.setItem(keyOf(wallet), raw);
      else localStorage.removeItem(keyOf(wallet));
      visit.delete(wallet);
    } catch {
      // It stays for this visit.
    }
  }
  window.dispatchEvent(new Event(CHANGED));
}

/** The permission was given or withdrawn. Withdrawn, no wallet's photo or name stays in this browser, or in another tab. */
export function followPermission(mayKeep: boolean) {
  try {
    if (!mayKeep) for (const key of Object.keys(localStorage)) if (key.startsWith(PREFIX)) localStorage.removeItem(key);
  } catch {
    // Nothing is stored where nothing can be.
  }
  window.dispatchEvent(new Event(CHANGED));
}

// By wallet, how often its photo was chosen or removed: the last time counts, however long a picture takes to open.
const turns = new Map<string, number>();

/** Without a file the photo is taken away. */
async function changePhoto(wallet: string, file?: File) {
  const turn = (turns.get(wallet) ?? 0) + 1;
  turns.set(wallet, turn);
  const allowed = mayKeepNow();
  // Withdrawn while the picture was being opened: it was chosen to be kept, and is not kept.
  const late = () => turns.get(wallet) !== turn || (allowed && !mayKeepNow());
  let photo: string | undefined;
  try {
    photo = file && (await photoOf(file));
  } catch (error) {
    if (late()) return;
    throw error;
  }
  if (!late()) write(wallet, { photo });
}

/** The photo and the name of this wallet on this device, under the same permission as the choices of Settings. */
export function useLocalProfile(wallet: string) {
  const mayKeep = useSyncExternalStore(subscribe, mayKeepNow);
  const raw = useSyncExternalStore(subscribe, () => read(wallet));
  const lasting = useSyncExternalStore(subscribe, () => mayKeepNow() && !visit.has(wallet));
  useEffect(() => {
    // Allowed after it was chosen: it is kept from now on.
    if (mayKeep && visit.has(wallet)) write(wallet, {});
  }, [mayKeep, wallet]);
  return {
    profile: useMemo(() => parse(raw), [raw]),
    mayKeep,
    lasting,
    setName: (name: string) => write(wallet, { name }),
    setPhoto: (file?: File) => changePhoto(wallet, file),
  };
}

const SIDE = 192;

/** The middle of a picture, small and drawn anew: neither the file nor what a camera wrote into it is kept. */
export async function photoOf(file: File): Promise<string> {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Choose a JPG, PNG or WebP picture.');
  if (file.size > 8 * 1024 * 1024) throw new Error('Choose a picture smaller than 8 MB.');
  try {
    const picture = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIDE;
    const side = Math.min(picture.width, picture.height);
    canvas.getContext('2d')!.drawImage(picture, (picture.width - side) / 2, (picture.height - side) / 2, side, side, 0, 0, SIDE, SIDE);
    picture.close();
    return canvas.toDataURL('image/webp', 0.88);
  } catch {
    throw new Error('This picture could not be opened. Try another one.');
  }
}
