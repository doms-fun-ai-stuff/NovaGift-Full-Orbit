import { requestJson } from '@/api/http';
import { guestStore, type GuestEvent, type GuestStatus, type GuestTicket } from '@/api/tickets';
import { formatInZone } from '../ticketPresentation';
import type { Face } from './visual/PassStage';

export const artworks = ['Midnight Vinyl', 'Toronto Dusk', 'Sapphire Clover', 'Celestial Orbit'];
export const leathers = ['Noir', 'Saddle', 'Cobalt'];
export type Pass = GuestTicket & {
  edition: string;
  remembered: boolean;
  artwork: number;
  keepsake: { version: number; perk: string } | null;
};
export type PassDetails = Omit<GuestEvent, 'id' | 'rsvpUntil' | 'passArtwork'>;
export type Collection = {
  serverTime: string;
  terminal: { edition: string; event: PassDetails; status: GuestStatus } | null;
  passes: Pass[];
  leather?: number;
  holder: string | null;
  active: string | null;
  otherDeviceHolder?: boolean;
};

export function walletRequest(
  signal: AbortSignal,
  action: 'remember' | 'list' | 'forget',
  waitFor?: string,
  edition?: string
) {
  return requestJson<Collection>('/api/tickets/guest/wallet', {
    method: 'POST',
    signal,
    body: { session: guestStore.get('session') ?? undefined, action, waitFor, edition },
  });
}

// Serialize quick changes so an old response cannot overwrite a later pick.
// Never cache guest credentials or appearance choices in localStorage.
let pendingStyle = Promise.resolve();
export function saveStyle(edition: string, value: { leather: number } | { artwork: number }) {
  const session = guestStore.get('session') ?? undefined;
  const save = async () => {
    const response = await fetch('/api/tickets/guest/wallet', {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'style', session, edition, ...value }),
    });
    if (!response.ok) throw new Error('Could not save appearance');
  };
  pendingStyle = pendingStyle.then(save, save);
  return pendingStyle;
}

export function faceFor(pass: Pass, artwork: number): Face {
  const { event, guest, edition } = pass;
  const words = event.name.split(/\s+/).filter(Boolean);
  const prefix = (
    words.length > 1
      ? words
          .slice(0, 2)
          .map((w) => Array.from(w)[0])
          .join('')
      : Array.from(event.name).slice(0, 2).join('')
  ).toUpperCase();
  return {
    name: event.name,
    holder: guest.name,
    venue: event.venue.split(',').at(-1)!.trim(),
    date: formatInZone(event.startsAt, event.timeZone, 'dd MMM').toUpperCase(),
    time: formatInZone(event.startsAt, event.timeZone, 'HH:mm'),
    edition:
      prefix +
      '-' +
      Number.parseInt(edition.replace(/-/g, '').slice(0, 12), 16)
        .toString(36)
        .toUpperCase()
        .padStart(10, '0'),
    access: event.accessLabel || 'General admission',
    artwork,
    admitted: !!guest.checkedInAt,
    colour: (event.passArtwork ?? 0) === 0 ? 0 : event.passArtwork === 3 ? 2 : 1,
  };
}

export function download(blob: Blob, file: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = file;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

export const infoTitles = {
  details: 'More details',
  entry: 'Entry status',
  reentry: 'Re-entry instructions',
  calendar: 'Add to calendar',
};
export type InfoSheet = keyof typeof infoTitles;
