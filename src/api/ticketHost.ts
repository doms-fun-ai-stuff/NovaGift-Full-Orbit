/**
 * Ticket only · the door, host side (API-2 owner endpoints). Every call carries
 * the Studio session. Setup tokens returned by createDoorDevice are one-use
 * credentials: callers keep them in memory only, never in storage or logs.
 */
import { ticketRequest, type TicketEvent } from './tickets';

export type DoorDeviceState = 'PENDING' | 'ACTIVE' | 'REVOKED' | 'EXPIRED';

export type DoorDevice = {
  id: string;
  gate: string;
  operator: string;
  expiresAt: string;
  state: DoorDeviceState;
};

export type EntryMethod = 'QR' | 'MANUAL';
export type EntryResolution = 'HONOR' | 'DENY' | 'HOLD';

export type DoorEntry = {
  guestId: string;
  name: string;
  gate: string;
  operator: string;
  checkedInAt: string;
  method: EntryMethod;
  attemptId: string;
  deviceId: string;
  resolution: EntryResolution | null;
};

export type EventSummary = {
  event: TicketEvent;
  serverTime: string;
  version: string;
  devices: DoorDevice[];
  recent: DoorEntry[];
};

const HOST_MESSAGES: Record<string, string> = {
  not_found: 'This event could not be found. It may belong to another Studio account.',
};

const base = (eventId: string) => `/api/tickets/events/${encodeURIComponent(eventId)}`;

export function fetchEventSummary(eventId: string, signal?: AbortSignal): Promise<EventSummary> {
  return ticketRequest(`${base(eventId)}/summary`, { auth: true, messages: HOST_MESSAGES, signal });
}

export function createDoorDevice(
  eventId: string,
  body: { operator: string; gate: string },
): Promise<{ device: DoorDevice; setup: string }> {
  return ticketRequest(`${base(eventId)}/devices`, { method: 'POST', body, auth: true, messages: HOST_MESSAGES });
}

export function revokeDoorDevice(eventId: string, deviceId: string): Promise<{ ok: true }> {
  return ticketRequest(`${base(eventId)}/devices/${encodeURIComponent(deviceId)}/revoke`, {
    method: 'POST',
    body: {},
    auth: true,
    messages: HOST_MESSAGES,
  });
}

export function resolveDoorEntry(
  eventId: string,
  body: { guestId: string; decision: EntryResolution; reason: string },
): Promise<{ ok: true }> {
  return ticketRequest(`${base(eventId)}/resolve`, { method: 'POST', body, auth: true, messages: HOST_MESSAGES });
}

export function closeTicketEvent(eventId: string): Promise<{ ok: true }> {
  return ticketRequest(`${base(eventId)}/close`, { method: 'POST', body: {}, auth: true, messages: HOST_MESSAGES });
}

/** How long a fresh setup link can be used to pair (API-2: ten minutes). */
export const SETUP_LIFETIME_MS = 10 * 60 * 1000;

/** The pairing address a door phone opens. The setup token travels in the fragment only. */
export function doorSetupUrl(setup: string): string {
  return `${window.location.origin}/door#${setup}`;
}

/** Where the door scanner returns the host after their own session (read by the /door page). */
export const DOOR_RETURN_KEY = 'ng.door.return';
