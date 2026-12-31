import QRCode from 'qrcode';

type OriginEnv = { VITE_PUBLIC_ORIGIN?: string };

/**
 * Whether a ticket is still nobody's: unused, not held by a saved spot, and not emailed
 * (or assigned) to a guest. Which of these go in a file is decided by the server
 * (handouts), which records them as exported at the same moment.
 */
export function isShareableTicket(code: { status: string; assignedContact?: string | null }): boolean {
  return code.status === 'ACTIVE' && !code.assignedContact;
}

/** Nobody's and never exported as a file: the tickets the invite form offers. */
export function isFreeTicket(code: { status: string; assignedContact?: string | null; exportedAt?: string | null }): boolean {
  return isShareableTicket(code) && !code.exportedAt;
}

/** An export could not record which tickets it hands out, so it handed nothing out. */
export class TicketListUnavailable extends Error {
  constructor() {
    super('Could not check which tickets are still free to hand out, so nothing was exported. Please try again.');
  }
}

/**
 * The origin ticket links point at. A host often runs Studio on localhost, which
 * a guest's phone cannot open; VITE_PUBLIC_ORIGIN (for example the laptop's LAN
 * address) makes every QR, download and copied link use a reachable address.
 * Unset, links use the page's own origin.
 */
export function publicOrigin(env: OriginEnv = import.meta.env): string {
  const configured = env.VITE_PUBLIC_ORIGIN?.trim();
  if (!configured) return window.location.origin;
  try {
    return new URL(configured).origin;
  } catch {
    console.warn(`[qrTicket] Ignoring VITE_PUBLIC_ORIGIN "${configured}": not an absolute URL.`);
    return window.location.origin;
  }
}

/** The URL every ticket QR encodes; the emailed invitation links to the same URL. */
export function ticketUrl(code: string, origin: string = publicOrigin()): string {
  return `${origin}/qr-claim?code=${encodeURIComponent(code)}`;
}

const TICKET_SIZE = 512;
const QUIET_ZONE = 4;
const TICKET_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

/** The event's name in one or two lines of at most `maxWidth`; what does not fit ends in "…". */
function nameLines(ctx: CanvasRenderingContext2D, name: string, maxWidth: number): string[] {
  const fits = (text: string) => ctx.measureText(text).width <= maxWidth;
  const shorten = (text: string) => {
    if (fits(text)) return text;
    let cut = text;
    while (cut && !fits(`${cut}…`)) cut = cut.slice(0, -1);
    return `${cut.trimEnd()}…`;
  };
  const words = name.trim().split(/\s+/);
  let first = words.shift() ?? '';
  while (words.length && fits(`${first} ${words[0]}`)) first += ` ${words.shift()}`;
  return [shorten(first), ...(words.length ? [shorten(words.join(' '))] : [])];
}

/**
 * A PNG data URL of a ticket: its QR code, and under it the event's name and the code in letters, for a
 * guest whose camera does not read it. Error correction M and a 4-module quiet zone keep it scannable
 * when printed small or shown on a phone screen. Without `words` it is the QR code alone.
 */
export async function ticketPngDataUrl(url: string, words?: { eventName: string; code: string }): Promise<string> {
  const canvas = document.createElement('canvas');
  const ctx = words ? canvas.getContext('2d') : null;
  if (!words || !ctx) return QRCode.toDataURL(url, { type: 'image/png', errorCorrectionLevel: 'M', margin: QUIET_ZONE, width: TICKET_SIZE });

  const { modules } = QRCode.create(url, { errorCorrectionLevel: 'M' });
  const nameFont = `600 26px ${TICKET_FONT}`;
  ctx.font = nameFont;
  const name = nameLines(ctx, words.eventName, TICKET_SIZE - 64);
  canvas.width = TICKET_SIZE;
  canvas.height = TICKET_SIZE + name.length * 34 + 108;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Whole pixels for every module: nothing is smoothed.
  const scale = Math.floor(TICKET_SIZE / (modules.size + 2 * QUIET_ZONE));
  const edge = Math.floor((TICKET_SIZE - modules.size * scale) / 2);
  ctx.fillStyle = '#000000';
  for (let row = 0; row < modules.size; row += 1) {
    for (let col = 0; col < modules.size; col += 1) {
      if (modules.get(row, col)) ctx.fillRect(edge + col * scale, edge + row * scale, scale, scale);
    }
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  let y = TICKET_SIZE;
  const line = (text: string, font: string, height: number) => {
    ctx.font = font;
    ctx.fillText(text, TICKET_SIZE / 2, y);
    y += height;
  };
  for (const text of name) line(text, nameFont, 34);
  y += 12;
  line('Ticket code', `16px ${TICKET_FONT}`, 24);
  line(words.code, '700 38px ui-monospace, "Cascadia Mono", Menlo, Consolas, monospace', 44);
  return canvas.toDataURL('image/png');
}

export function ticketFileName(eventName: string, index: number, code: string): string {
  const slug = eventName.trim().replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'event';
  return `${slug}-ticket-${String(index + 1).padStart(3, '0')}-${code}.png`;
}

export function downloadDataUrl(dataUrl: string, fileName: string): void {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
