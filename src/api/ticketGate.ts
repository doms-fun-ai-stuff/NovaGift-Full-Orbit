/**
 * Ticket only door (API-2, staff side): the public /gate endpoints a paired
 * scanner calls. Every call is a JSON POST with the credential in the body;
 * the setup token and the per-tab session never appear in a URL, a log or an
 * error message. Admission decisions are HTTP 200; auth and validation
 * failures are non-2xx.
 */
import { ApiError } from '@/lib/api/errors';
import { newRequestId, ticketRequest } from './tickets';

export type GateInfo = {
  eventId: string;
  name: string;
  timeZone: string;
  gate: string;
  operator: string;
  identityCheck: boolean;
  expiresAt: string;
  open: boolean;
  startsAt: string;
  serverTime: string;
};

export type GateOutcome =
  | 'ADMITTED'
  | 'RECORDED'
  | 'DUPLICATE'
  | 'CONFIRM_IDENTITY'
  | 'INVALID'
  | 'CLOSED'
  | 'FULL'
  | 'NO_ENTRY';

export type GateDecision = {
  outcome: GateOutcome;
  name?: string;
  gate?: string;
  checkedInAt?: string;
  challenge?: string;
  reason?: string;
};

export type GateGuest = { guestId: string; name: string; checkedInAt: string | null };

/** What one attempt admits: a scanned entry code or a guest staff picked by name. */
export type ScanTarget = { code: string } | { guestId: string };

/** The shortest search the server accepts. */
export const LOOKUP_MIN_CHARS = 2;

/** A scan or recovery that has not answered by now is treated as uncertain. */
const DECISION_TIMEOUT_MS = 8000;
const STATUS_TIMEOUT_MS = 8000;

const GATE_MESSAGES: Record<string, string> = {
  not_found: 'This door link is no longer active.',
  forbidden: 'Door access for this phone has ended.',
};

const OUTCOMES: ReadonlySet<string> = new Set<GateOutcome>([
  'ADMITTED',
  'RECORDED',
  'DUPLICATE',
  'CONFIRM_IDENTITY',
  'INVALID',
  'CLOSED',
  'FULL',
  'NO_ENTRY',
]);

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

/** A decision the scanner understands, or null for any other reply (treated as uncertain). */
export function parseDecision(raw: unknown): GateDecision | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = raw as Record<string, unknown>;
  if (typeof body.outcome !== 'string' || !OUTCOMES.has(body.outcome)) return null;
  if (body.outcome === 'ADMITTED' && (!optionalString(body.name) || !optionalString(body.gate) ||
      !Number.isFinite(Date.parse(optionalString(body.checkedInAt) ?? '')))) return null;
  return {
    outcome: body.outcome as GateOutcome,
    name: optionalString(body.name),
    gate: optionalString(body.gate),
    checkedInAt: optionalString(body.checkedInAt),
    challenge: optionalString(body.challenge),
    reason: optionalString(body.reason),
  };
}

function parseGateInfo(raw: unknown): GateInfo {
  const body = (raw ?? {}) as Record<string, unknown>;
  const text = (key: string): string => (typeof body[key] === 'string' ? (body[key] as string) : '');
  if (!text('eventId') || !text('expiresAt')) {
    throw new ApiError({ message: 'The door service sent an unexpected reply. Try again.', status: 502 });
  }
  return {
    eventId: text('eventId'),
    name: text('name'),
    timeZone: text('timeZone') || 'UTC',
    gate: text('gate'),
    operator: text('operator'),
    identityCheck: body.identityCheck === true,
    expiresAt: text('expiresAt'),
    open: body.open === true,
    startsAt: text('startsAt'),
    serverTime: text('serverTime') || new Date().toISOString(),
  };
}

/** POSTs to a gate endpoint, giving up (as a network failure) after `timeoutMs`. */
async function gatePost<T>(path: string, body: Record<string, unknown>, timeoutMs: number, outer?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const forward = () => controller.abort();
  outer?.addEventListener('abort', forward, { once: true });
  try {
    return await ticketRequest<T>(`/api/tickets/gate/${path}`, {
      method: 'POST',
      body,
      messages: GATE_MESSAGES,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', forward);
  }
}

export async function pairGate(setup: string): Promise<{ session: string; info: GateInfo }> {
  const raw = await gatePost<Record<string, unknown>>('pair', { setup }, STATUS_TIMEOUT_MS);
  const session = typeof raw?.session === 'string' ? raw.session : '';
  if (!session) throw new ApiError({ message: 'The door service sent an unexpected reply. Try again.', status: 502 });
  return { session, info: parseGateInfo(raw) };
}

export async function gateStatus(session: string): Promise<GateInfo> {
  return parseGateInfo(await gatePost<unknown>('status', { session }, STATUS_TIMEOUT_MS));
}

export async function lookupGuests(session: string, q: string, signal?: AbortSignal): Promise<GateGuest[]> {
  const raw = await gatePost<{ guests?: unknown }>('lookup', { session, q }, STATUS_TIMEOUT_MS, signal);
  const value = raw?.guests;
  const list: unknown[] = Array.isArray(value) ? value : [];
  const guests: GateGuest[] = [];
  for (const item of list) {
    const g = (item ?? {}) as Record<string, unknown>;
    if (typeof g.guestId !== 'string' || typeof g.name !== 'string') continue;
    guests.push({ guestId: g.guestId, name: g.name, checkedInAt: typeof g.checkedInAt === 'string' ? g.checkedInAt : null });
  }
  return guests.slice(0, 10);
}

/** Resolves to null when the reply is not a decision this scanner understands. */
export async function scanTicket(
  session: string,
  attemptId: string,
  target: ScanTarget,
  challenge?: string,
): Promise<GateDecision | null> {
  const body: Record<string, unknown> = { session, attemptId, ...target };
  if (challenge) {
    body.challenge = challenge;
    body.confirmed = true;
  }
  return parseDecision(await gatePost<unknown>('scan', body, DECISION_TIMEOUT_MS));
}

export async function recoverAttempt(session: string, attemptId: string): Promise<GateDecision | null> {
  return parseDecision(await gatePost<unknown>('recover', { session, attemptId }, DECISION_TIMEOUT_MS));
}

export const newAttemptId = newRequestId;

/** The server refused this phone's access (revoked, replaced, expired or ended). */
export function isAccessEnded(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

/**
 * True when the request may or may not have been applied: no reply, a timeout,
 * a server fault or an unreadable body. These are recovered, never re-sent.
 */
export function isUncertain(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  if (error.isNetworkError) return true;
  const status = error.status ?? 0;
  return status === 0 || status === 408 || status >= 500;
}

// ---------------------------------------------------------------------------
// Per-tab storage
// ---------------------------------------------------------------------------

/** An attempt sent (or about to be sent) whose outcome this tab has not seen yet. */
export type PendingAttempt = {
  attemptId: string;
  /** The session the attempt was made with, so a re-paired tab can still recover it. */
  session: string;
  method: 'QR' | 'MANUAL';
  savedAt: number;
};

const KEYS = {
  setup: 'ng.door.setup',
  session: 'ng.door.session',
  pending: 'ng.door.pending',
  return: 'ng.door.return',
  paused: 'ng.door.paused',
} as const;

type DoorKey = keyof typeof KEYS;

// Private browsing may disable storage; the values then live in this page only.
const memory = new Map<DoorKey, string>();

export const doorStore = {
  get(key: DoorKey): string | null {
    try {
      return sessionStorage.getItem(KEYS[key]) ?? memory.get(key) ?? null;
    } catch {
      return memory.get(key) ?? null;
    }
  },
  set(key: DoorKey, value: string): void {
    memory.set(key, value);
    try {
      sessionStorage.setItem(KEYS[key], value);
    } catch {
      /* storage unavailable: memory only */
    }
  },
  remove(key: DoorKey): void {
    memory.delete(key);
    try {
      sessionStorage.removeItem(KEYS[key]);
    } catch {
      /* nothing stored */
    }
  },
};

export function loadPending(): PendingAttempt | null {
  const raw = doorStore.get('pending');
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<PendingAttempt>;
    if (typeof p.attemptId === 'string' && typeof p.session === 'string' && typeof p.savedAt === 'number') {
      return { attemptId: p.attemptId, session: p.session, method: p.method === 'MANUAL' ? 'MANUAL' : 'QR', savedAt: p.savedAt };
    }
  } catch {
    /* unreadable: dropped below */
  }
  doorStore.remove('pending');
  return null;
}

export function savePending(pending: PendingAttempt): void {
  doorStore.set('pending', JSON.stringify(pending));
}

export function clearPending(attemptId?: string): void {
  if (attemptId && loadPending()?.attemptId !== attemptId) return;
  doorStore.remove('pending');
}
