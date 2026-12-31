/**
 * Timezone handling utilities for DST-safe time conversions
 * Uses date-fns-tz for reliable IANA timezone support
 */

import { toZonedTime, fromZonedTime, formatInTimeZone } from 'date-fns-tz';
import { parseISO, isValid, format } from 'date-fns';

export interface LocalTimeInput {
  dateLocal: string; // YYYY-MM-DD
  timeLocal: string; // HH:mm
  timeZone: string; // IANA timezone (e.g., America/New_York)
}

export interface LocalTimeResult {
  utc: Date;
  localDisplay: string; // Human-readable local time with timezone
}

/**
 * Convert local date + time + timezone to UTC Date
 *
 * Handles DST edge cases:
 * - Invalid time (DST gap): Throws error with code "invalid_local_time"
 * - Ambiguous time (DST fall-back): Uses earlier instant (standard time)
 *
 * @param dateLocal - Local date in YYYY-MM-DD format
 * @param timeLocal - Local time in HH:mm format
 * @param timeZone - IANA timezone (e.g., America/New_York)
 * @returns UTC Date object
 * @throws Error with message "invalid_local_time" if time is in DST gap
 */
export function zonedLocalToUtc(input: LocalTimeInput): Date {
  const { dateLocal, timeLocal, timeZone } = input;

  // Validate inputs
  if (!dateLocal || !/^\d{4}-\d{2}-\d{2}$/.test(dateLocal)) {
    throw new Error('invalid_date_format');
  }
  if (!timeLocal || !/^\d{2}:\d{2}$/.test(timeLocal)) {
    throw new Error('invalid_time_format');
  }
  if (!timeZone) {
    throw new Error('missing_timezone');
  }

  // Combine date and time
  const localDateTimeStr = `${dateLocal}T${timeLocal}:00`;
  const localDate = parseISO(localDateTimeStr);

  if (!isValid(localDate)) {
    throw new Error('invalid_date_time');
  }

  try {
    // Convert local time to UTC using date-fns-tz v3
    // fromZonedTime converts from a local time in a timezone to UTC
    const utcDate = fromZonedTime(localDate, timeZone);

    // Verify round-trip to detect DST gaps
    // If the time doesn't exist (DST gap), the round-trip will produce a different time
    const roundTrip = toZonedTime(utcDate, timeZone);
    const roundTripStr = format(roundTrip, 'yyyy-MM-dd HH:mm');
    const expectedStr = `${dateLocal} ${timeLocal}`;

    if (roundTripStr !== expectedStr) {
      // Time is in DST gap (invalid)
      throw new Error('invalid_local_time');
    }

    return utcDate;
  } catch (error: any) {
    if (error.message === 'invalid_local_time') {
      throw error;
    }
    // Catch invalid timezone or other date-fns-tz errors
    throw new Error('timezone_conversion_failed');
  }
}

/**
 * Format a UTC date as local time with timezone display
 * Used for UI rendering
 */
export function formatLocalTime(utcDate: Date, timeZone: string): string {
  try {
    const formatted = formatInTimeZone(utcDate, timeZone, 'PPpp');
    return `${formatted} (${timeZone})`;
  } catch {
    // Fallback to UTC if timezone is invalid
    return utcDate.toISOString();
  }
}

/**
 * Validate that a timezone is a valid IANA timezone
 */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    // Attempt to format a date with the timezone
    const testDate = new Date();
    formatInTimeZone(testDate, timeZone, 'yyyy-MM-dd');
    return true;
  } catch {
    return false;
  }
}
