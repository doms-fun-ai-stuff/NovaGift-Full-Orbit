/**
 * Ticket only events (API-1): a host's invitation list, RSVPs and QR tickets,
 * with no gift, funding or wallet involved. Host calls carry the Studio session;
 * guest calls are public and send the private guest session only in POST bodies.
 */
import { ApiError } from '@/lib/api/errors';
import { messageForError } from './errorMessages';
import { requestJson } from './http';

/**
 * requestJson for the ticket endpoints that keep sentences of their own for a code. A 429 is throttling whatever code
 * its body carries: its sentence is the general one (wait, then try again), never the one kept for that code, such as
 * "access has ended" or "no longer active". Status and code stay as they came, so what may be retried is unchanged.
 */
export async function ticketRequest<T>(path: string, options: Parameters<typeof requestJson>[1]): Promise<T> {
  try {
    return await requestJson<T>(path, options);
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) error.message = messageForError(undefined, 429);
    throw error;
  }
}

/** The web half of the opt-in review flag (the API has TICKET_EVENTS=1). */
export function ticketEventsEnabled(): boolean {
  return import.meta.env.VITE_TICKET_EVENTS === 'true';
}

export type TicketEventStatus = 'OPEN' | 'CANCELLED' | 'CLOSED';

export type TicketEvent = {
  id: string;
  name: string;
  venue: string;
  timeZone: string;
  startsAt: string;
  endsAt: string;
  rsvpUntil: string;
  capacity: number;
  identityCheck: boolean;
  status: TicketEventStatus;
  invited: number;
  registered: number;
  checkedIn: number;
};

export type GuestStatus = 'INVITED' | 'CONFIRMED' | 'DECLINED' | 'CANCELLED';
export type DeliveryStatus = 'PENDING' | 'SENT' | 'FAILED';

export type TicketGuest = {
  id: string;
  name: string;
  email: string;
  status: GuestStatus;
  delivery: DeliveryStatus;
  checkedInAt: string | null;
};

export type PassOptions = {
  passArtwork?: number | null;
  entrance?: string | null;
  accessLabel?: string | null;
};

export type NewTicketEvent = PassOptions & {
  passPerk?: string;
  name: string;
  venue: string;
  timeZone: string;
  startsAt: string;
  endsAt: string;
  rsvpUntil: string;
  capacity: number;
  identityCheck: boolean;
  requestId: string;
};

export type InviteRow = { name: string; email: string };
export type InviteRowStatus = 'valid' | 'duplicate' | 'invalid' | 'full';
export type InviteRowResult = { row: number; status: InviteRowStatus; reason?: string };
export type InviteResult = { rows: InviteRowResult[]; created: number };

export type GuestAction = 'resend' | 'reissue' | 'cancel';

/** The most rows one invitation batch may carry. */
export const MAX_INVITE_ROWS = 200;

const TICKET_MESSAGES: Record<string, string> = {
  not_found: 'This event could not be found. It may belong to another Studio account.',
};

export function fetchTicketEvents(): Promise<{ events: TicketEvent[] }> {
  return ticketRequest('/api/tickets/events', { auth: true, messages: TICKET_MESSAGES });
}

export function createTicketEvent(body: NewTicketEvent): Promise<{ event: TicketEvent }> {
  return ticketRequest('/api/tickets/events', { method: 'POST', body, auth: true, messages: TICKET_MESSAGES });
}

export function fetchTicketEvent(id: string, signal?: AbortSignal): Promise<{ event: TicketEvent; guests: TicketGuest[]; serverTime: string }> {
  return ticketRequest(`/api/tickets/events/${encodeURIComponent(id)}`, { auth: true, messages: TICKET_MESSAGES, signal });
}

export function inviteGuests(
  eventId: string,
  body: { rows: InviteRow[]; confirmed: boolean; preview: boolean },
): Promise<InviteResult> {
  return ticketRequest(`/api/tickets/events/${encodeURIComponent(eventId)}/invite`, {
    method: 'POST',
    body,
    auth: true,
    messages: TICKET_MESSAGES,
  });
}

/**
 * What the list showed of this guest when the question "Cancel?" or "Reissue?" was opened, and not when it is answered: the row
 * can change behind the open question. With it the server refuses (409, code roster_changed) when the guest is another by then,
 * and changes nothing. Resend takes no notice of it.
 */
export type SeenGuest = Pick<TicketGuest, 'status'> & { checkedIn: boolean };

export function guestAction(
  eventId: string,
  guestId: string,
  action: GuestAction,
  seen?: SeenGuest,
): Promise<{ ok: true; already?: undefined; delivery: 'SENT' | 'FAILED' } | { ok: true; already: true; delivery: TicketGuest['delivery'] }> {
  return ticketRequest(
    `/api/tickets/events/${encodeURIComponent(eventId)}/guests/${encodeURIComponent(guestId)}/${action}`,
    { method: 'POST', body: seen ? { seen } : {}, auth: true, messages: TICKET_MESSAGES },
  );
}

export function cancelTicketEvent(eventId: string, reason: string): Promise<{ ok: true }> {
  return ticketRequest(`/api/tickets/events/${encodeURIComponent(eventId)}/cancel`, {
    method: 'POST',
    body: { reason },
    auth: true,
    messages: TICKET_MESSAGES,
  });
}

// ---------------------------------------------------------------------------
// Guest side
// ---------------------------------------------------------------------------

export type GuestEvent = PassOptions & {
  id: string;
  name: string;
  venue: string;
  timeZone: string;
  startsAt: string;
  endsAt: string;
  rsvpUntil: string;
  status: TicketEventStatus;
  identityCheck: boolean;
};

export type GuestView = {
  name: string;
  status: GuestStatus;
  checkedInAt: string | null;
  gate?: string | null;
  hasKeepsake?: boolean;
  /** The opaque entry code the QR carries; null unless the ticket is usable now. */
  code: string | null;
};

export type GuestTicket = { event: GuestEvent; guest: GuestView };
export type GuestResponse = GuestTicket & { serverTime: string };

const GUEST_MESSAGES: Record<string, string> = {
  not_found: 'This ticket link is no longer active.',
};

export function openGuestInvite(invite: string): Promise<GuestResponse & { session: string }> {
  return ticketRequest('/api/tickets/guest/open', { method: 'POST', body: { invite }, messages: GUEST_MESSAGES });
}

export function viewGuestTicket(session: string, signal?: AbortSignal, waitForEntry = false): Promise<GuestResponse> {
  return ticketRequest('/api/tickets/guest/view', { method: 'POST', signal, body: waitForEntry ? { session, waitForEntry } : { session }, messages: GUEST_MESSAGES });
}

export function rsvpGuestTicket(session: string, accept: boolean, signal?: AbortSignal): Promise<GuestResponse> {
  return ticketRequest('/api/tickets/guest/rsvp', { method: 'POST', signal, body: { session, accept }, messages: GUEST_MESSAGES });
}

export function recoverGuestTicket(email: string, eventId: string): Promise<{ ok: true }> {
  return requestJson('/api/tickets/guest/recover', { method: 'POST', body: { email, eventId } });
}

/**
 * The guest's private values live in this tab only (sessionStorage): the
 * unexchanged invite (so a reload before the tap keeps it), the session the
 * invite was exchanged for, and the event id recovery needs.
 */
const STORE_KEYS = {
  invite: 'ng.ticket.invite',
  session: 'ng.ticket.session',
  event: 'ng.ticket.event',
} as const;

type StoreKey = keyof typeof STORE_KEYS;

// Some private browsers disable storage. Keep the active guest in this page
// only in that case, and clear the value on every switch of invitation.
const memory = new Map<StoreKey, string>();
export const guestStore = {
  get(key: StoreKey): string | null {
    try {
      return sessionStorage.getItem(STORE_KEYS[key]) ?? memory.get(key) ?? null;
    } catch {
      return memory.get(key) ?? null;
    }
  },
  set(key: StoreKey, value: string): void {
    memory.set(key, value);
    try {
      sessionStorage.setItem(STORE_KEYS[key], value);
    } catch {
      /* Storage unavailable: the value lives only in memory for this page. */
    }
  },
  remove(key: StoreKey): void {
    memory.delete(key);
    try {
      sessionStorage.removeItem(STORE_KEYS[key]);
    } catch {
      /* nothing stored */
    }
  },
};

// ---------------------------------------------------------------------------
// Invitation addresses and CSV
// ---------------------------------------------------------------------------

/** Keep tabs, line breaks and invisible marks for the server to reject. */
export function trimInviteEmail(email: string): string {
  return /[^\S ]/.test(email) ? email : email.trim();
}

/** Keep the physical line even when a quoted cell spans several lines. */
function* csvRecords(text: string, given?: string) {
  let row: string[] = [];
  let cell = '';
  let quote: 'open' | 'closed' | undefined;
  let separator = given;
  let first = true;
  let line = 1;
  let rowLine = 1;
  let quoteLine = 1;
  const endCell = () => {
    row.push(cell);
    cell = '';
    quote = undefined;
  };
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\n' || ch === '\r') {
      const pair = ch === '\r' && src[i + 1] === '\n';
      if (pair) i++;
      if (quote === 'open') cell += pair ? '\r\n' : ch;
      else {
        endCell();
        if (first && row.every((c) => !c.trim())) separator = given;
        else first = false;
        yield { cells: row, line: rowLine };
        row = [];
        rowLine = line + 1;
      }
      line++;
    } else if (quote === 'open') {
      if (ch !== '"') cell += ch;
      else if (src[i + 1] === '"') {
        cell += '"';
        i++;
      } else quote = 'closed';
    } else if (ch === separator || (!separator && (ch === ',' || ch === ';' || ch === '\t'))) {
      separator = ch;
      endCell();
    } else if (ch === '"' && !quote && !cell.trim()) {
      quote = 'open';
      quoteLine = line;
    } else if (ch === '"' || (quote === 'closed' && ch.trim())) {
      throw new Error(`Line ${line} has a misplaced quote.`);
    } else cell += ch;
  }
  if (quote === 'open') throw new Error(`Line ${quoteLine} has an unclosed quote.`);
  if (cell || quote || row.length) {
    endCell();
    yield { cells: row, line: rowLine };
  }
}

export function parseCsv(text: string): string[][] {
  return Array.from(csvRecords(text), (record) => record.cells);
}

/** One guest row read from a file, with the line it came from for feedback. */
export type CsvGuestRow = InviteRow & { line: number };

type GuestColumns = { name: number; email: number; width: number };

function guestHeader(cells: string[], line: number): GuestColumns | null {
  // An address makes this a data row, even for a guest named "Email".
  if (cells.some((cell) => cell.includes('@'))) return null;
  const columns = cells.map((cell) => {
    const label = cell.toLowerCase().replace(/[\s_-]+/g, '');
    if (label === 'email' || label === 'emailaddress') return 'email';
    if (['name', 'fullname', 'guest', 'guestname'].includes(label)) return 'name';
  });
  for (const column of ['email', 'name'] as const) {
    if (columns.indexOf(column) !== columns.lastIndexOf(column)) {
      throw new Error(`Line ${line} has more than one ${column} column.`);
    }
  }
  const email = columns.indexOf('email');
  const name = columns.indexOf('name');
  if (email === 0 && name < 0 && cells.length === 2) {
    throw new Error(`Line ${line} could be a header or a guest named Email. Start the list with a line that says: name,email`);
  }
  return email < 0 ? null : { name, email, width: cells.length };
}

/** In a list without a header the separator is the one right before the first address: a name may hold the others. */
function separatorBeforeAddress(text: string): string | undefined {
  const line = text.split(/[\r\n]/).find((l) => /[^,;\s]/.test(l)) ?? '';
  return line.includes('@') ? /[,;\t](?=[^,;\t]*$)/.exec(line.slice(0, line.indexOf('@')))?.[0] : undefined;
}

/** Without a header, expect name,email. Keep incomplete rows for the API to explain. */
export function guestRowsFromCsv(text: string): CsvGuestRow[] {
  let columns: GuestColumns | null = null;
  const out: CsvGuestRow[] = [];
  for (const { cells, line } of csvRecords(text, separatorBeforeAddress(text))) {
    if (cells.every((c) => !c.trim())) continue;
    if (!columns) {
      columns = guestHeader(cells, line);
      if (columns) continue;
      columns = { name: 0, email: 1, width: 2 };
    }
    // A spreadsheet leaves an empty cell at the end where a column was once used. It says nothing, so it is no reason to refuse.
    if (cells.slice(columns.width).some((c) => c.trim())) {
      throw new Error(`Line ${line} has too many columns. If a name has a comma in it, put the name in quotes.`);
    }
    out.push({
      name: (cells[columns.name] ?? '').trim(),
      email: trimInviteEmail(cells[columns.email] ?? ''),
      line,
    });
  }
  return out;
}

/** A fresh idempotency key (stable for one create form). */
export function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // RFC 4122 v4 from getRandomValues, for older browsers.
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
