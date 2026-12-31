/**
 * Claim Window Helpers
 *
 * Event lifecycle windows:
 * 1. Event Window: startAt -> endAt (QR claims + Save My Spot allowed)
 * 2. Grace Window: endAt -> endAt + graceMinutes (in-flight claims only, NO new Save My Spot)
 * 3. Redemption Window: endAt -> redemptionEndsAt (ClaimPass redemption only)
 *
 * Redemption modes:
 * - AFTER_EVENT: Redemption only allowed after event ends (endAt < now <= effectiveRedemptionEndsAt)
 * - DURING_EVENT_AND_AFTER: Redemption allowed during event, grace, and redemption windows
 */

// Redemption mode enum (mirrors Prisma enum)
export type RedemptionMode = 'AFTER_EVENT' | 'DURING_EVENT_AND_AFTER';

export interface WindowCheckResult {
  allowed: boolean;
  reason?: string;
  window?: 'event' | 'grace' | 'redemption' | 'before' | 'after';
}

/**
 * Compute effective redemptionEndsAt with fallback for older events
 * Uses event.redemptionEndsAt if set, otherwise computes from endAt + 5 days
 */
export function effectiveRedemptionEndsAt(
  endAt: Date,
  redemptionEndsAt: Date | null | undefined,
  defaultDays: number = 5
): Date {
  if (redemptionEndsAt) {
    return redemptionEndsAt;
  }
  return computeRedemptionEndsAt(endAt, defaultDays);
}

/** Rescheduling can shorten collection but cannot extend an issued pass. */
export function collectionWindow(event: {
  startAt?: Date; endAt: Date; graceMinutes: number | null; redemptionMode?: string; redemptionEndsAt?: Date | null;
}, expiresAt: Date) {
  const end = effectiveRedemptionEndsAt(event.endAt, event.redemptionEndsAt);
  const deadline = expiresAt < end ? expiresAt : end;
  const afterEvent = event.redemptionMode === 'AFTER_EVENT';
  const opens = afterEvent
    ? new Date(event.endAt.getTime() + (event.graceMinutes ?? 0) * 60_000)
    : event.startAt;
  // After-event collection starts strictly after grace. During-event starts inclusively.
  const impossible = !!opens && (afterEvent ? opens >= deadline : opens > deadline);
  return { deadline, opens, impossible };
}

/** The moment a saved spot can first be collected, while that is still ahead; null once it can be, or never can. */
export function collectableFrom(event: Parameters<typeof collectionWindow>[0], expiresAt: Date, at: Date): Date | null {
  const { opens, impossible } = collectionWindow(event, expiresAt);
  return opens && !impossible && opens >= at ? opens : null;
}

/**
 * Check if current time is within the event window (startAt -> endAt)
 * QR claims and Save My Spot issuance are allowed during this window
 */
export function isWithinEventWindow(now: Date, startAt: Date, endAt: Date): boolean {
  return now >= startAt && now <= endAt;
}

/**
 * Check if current time is within the grace window (endAt -> endAt + graceMinutes)
 * Only in-flight claim completions allowed, NO new Save My Spot
 */
export function isWithinGraceWindow(
  now: Date,
  endAt: Date,
  graceMinutes?: number | null
): boolean {
  if (!graceMinutes || graceMinutes <= 0) return false;
  const graceEnd = new Date(endAt.getTime() + graceMinutes * 60 * 1000);
  return now > endAt && now <= graceEnd;
}

/**
 * Check if current time is within the redemption window (endAt -> redemptionEndsAt)
 * Only ClaimPass redemption is allowed during this window
 */
export function isWithinRedemptionWindow(
  now: Date,
  endAt: Date,
  redemptionEndsAt: Date | null | undefined
): boolean {
  if (!redemptionEndsAt) return false;
  return now > endAt && now <= redemptionEndsAt;
}

/**
 * Compute redemptionEndsAt from endAt and redemptionDays
 * Default is 5 days after event end
 */
export function computeRedemptionEndsAt(endAt: Date, redemptionDays: number = 5): Date {
  return new Date(endAt.getTime() + redemptionDays * 24 * 60 * 60 * 1000);
}

/**
 * Check if QR code claim is allowed (event window OR grace window for in-flight)
 */
export function canClaimQrCode(
  now: Date,
  startAt: Date,
  endAt: Date,
  graceMinutes?: number | null
): WindowCheckResult {
  if (now < startAt) {
    return {
      allowed: false,
      reason: `Event has not started yet. Opens at ${startAt.toISOString()}`,
      window: 'before',
    };
  }

  if (isWithinEventWindow(now, startAt, endAt)) {
    return { allowed: true, window: 'event' };
  }

  if (isWithinGraceWindow(now, endAt, graceMinutes)) {
    return { allowed: true, window: 'grace' };
  }

  return {
    allowed: false,
    reason: `Event has ended. Ended at ${endAt.toISOString()}`,
    window: 'after',
  };
}

/**
 * Check if Save My Spot (ClaimPass issuance) is allowed
 * Only allowed during event window - NOT during grace period
 */
export function canIssueSaveMySpot(
  now: Date,
  startAt: Date,
  endAt: Date
): WindowCheckResult {
  if (now < startAt) {
    return {
      allowed: false,
      reason: `Event has not started yet. Opens at ${startAt.toISOString()}`,
      window: 'before',
    };
  }

  if (isWithinEventWindow(now, startAt, endAt)) {
    return { allowed: true, window: 'event' };
  }

  return {
    allowed: false,
    reason: `Save My Spot is no longer available. Event ended at ${endAt.toISOString()}`,
    window: 'after',
  };
}

/**
 * Check if ClaimPass redemption is allowed
 *
 * redemptionMode behavior:
 * - AFTER_EVENT (default): Redemption only allowed after event ends
 *   (now > endAt AND now <= effectiveRedemptionEndsAt)
 * - DURING_EVENT_AND_AFTER: Redemption allowed during event, grace, and redemption windows
 */
export function canRedeemClaimPass(
  now: Date,
  startAt: Date,
  endAt: Date,
  graceMinutes: number | null | undefined,
  redemptionEndsAt: Date | null | undefined,
  redemptionMode: RedemptionMode = 'AFTER_EVENT'
): WindowCheckResult {
  // Compute effective deadline using fallback
  const deadline = effectiveRedemptionEndsAt(endAt, redemptionEndsAt, 5);

  // Before event starts - not allowed for any mode
  if (now < startAt) {
    return {
      allowed: false,
      reason: 'Event has not started yet.',
      window: 'before',
    };
  }

  // After redemption window ends - not allowed for any mode
  if (now > deadline) {
    return {
      allowed: false,
      reason: 'Redemption period has ended.',
      window: 'after',
    };
  }

  // AFTER_EVENT mode: redemption only allowed after event ends
  if (redemptionMode === 'AFTER_EVENT') {
    if (isWithinEventWindow(now, startAt, endAt)) {
      return {
        allowed: false,
        reason: 'Redemption opens after event ends.',
        window: 'event',
      };
    }

    if (isWithinGraceWindow(now, endAt, graceMinutes)) {
      // During grace, still waiting for redemption window
      return {
        allowed: false,
        reason: 'Redemption opens after grace period ends.',
        window: 'grace',
      };
    }

    // After event and grace, before deadline - allowed
    return { allowed: true, window: 'redemption' };
  }

  // DURING_EVENT_AND_AFTER mode: allowed during event, grace, and redemption
  if (isWithinEventWindow(now, startAt, endAt)) {
    return { allowed: true, window: 'event' };
  }

  if (isWithinGraceWindow(now, endAt, graceMinutes)) {
    return { allowed: true, window: 'grace' };
  }

  // In redemption window
  return { allowed: true, window: 'redemption' };
}

export interface EventWindowStatus {
  status: 'upcoming' | 'active' | 'grace' | 'redemption-only' | 'ended';
  /** Plain words with no time in them: the instant is endsAt, for the viewer to show in their own zone. */
  message: string;
  /** When this state ends (for upcoming: when the event starts); absent once the event has ended. */
  endsAt?: Date;
  /** True when the host ended the event with End, whatever its scheduled times say. */
  endedByHost: boolean;
}

/**
 * The event window's state now. A project the host ended is ended, whatever
 * its times say. Uses effectiveRedemptionEndsAt for older events.
 */
export function getEventWindowStatus(
  now: Date,
  startAt: Date,
  endAt: Date,
  graceMinutes?: number | null,
  redemptionEndsAt?: Date | null,
  projectStatus?: string | null
): EventWindowStatus {
  if (projectStatus === 'ENDED') {
    return { status: 'ended', message: 'The host ended this event', endedByHost: true };
  }
  // Use fallback for older events without redemptionEndsAt
  const deadline = effectiveRedemptionEndsAt(endAt, redemptionEndsAt, 5);

  if (now < startAt) {
    return { status: 'upcoming', message: 'The event has not started yet', endsAt: startAt, endedByHost: false };
  }

  if (isWithinEventWindow(now, startAt, endAt)) {
    return { status: 'active', message: 'The event is open', endsAt: endAt, endedByHost: false };
  }

  if (isWithinGraceWindow(now, endAt, graceMinutes)) {
    const graceEnd = new Date(endAt.getTime() + (graceMinutes || 0) * 60 * 1000);
    return { status: 'grace', message: 'Claims already started can still finish', endsAt: graceEnd, endedByHost: false };
  }

  // Check redemption-only window using effective deadline (with fallback)
  if (now > endAt && now <= deadline) {
    return { status: 'redemption-only', message: 'Saved spots can still be collected', endsAt: deadline, endedByHost: false };
  }

  return { status: 'ended', message: 'The event has ended', endedByHost: false };
}
