import sha256 from 'crypto-js/sha256';

// The gift on the page of the person it was made for: it stands there sealed and opens by itself, once in this browser.

/** How long the drawn gift is seen sealed before it opens. */
export const sealedMs = 900;
/** How long a sealed gift that is on the screen waits for its model. After that the still, open picture stands there. */
export const patienceMs = 2500;

const KEY = 'nova.giftsOpened';
const KEPT = 50;
/** A name for the gift's link that does not give the link away: it holds the gift. */
const nameOf = (link: string) => sha256(`novagift opened v1:${link}`).toString().slice(0, 16);

function opened(): string[] {
  try {
    const names: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(names) ? names.filter((name) => typeof name === 'string') : [];
  } catch {
    return []; // No storage, or not ours: the gift is then sealed again after a reload.
  }
}

export const openedBefore = (link: string) => opened().includes(nameOf(link));

export function rememberOpened(link: string): void {
  const name = nameOf(link);
  try {
    localStorage.setItem(KEY, JSON.stringify([name, ...opened().filter((other) => other !== name)].slice(0, KEPT)));
  } catch {
    // Kept for this visit only.
  }
}

/** What a phone says of itself before anything is loaded. Not every browser says it: `patienceMs` is for the others. */
type Device = { connection?: { saveData?: boolean; effectiveType?: string }; deviceMemory?: number };

/** Whether this device can be expected to draw the opening: 3D, and neither a slow connection nor little memory. */
export function drawsOpenings(): boolean {
  const { connection, deviceMemory } = navigator as Device;
  const slow = connection?.saveData || /^(slow-2g|2g|3g)$/.test(connection?.effectiveType ?? '') || (deviceMemory ?? 8) <= 2;
  return !!window.WebGL2RenderingContext && !slow;
}
