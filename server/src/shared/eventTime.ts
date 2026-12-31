/** A ticket instant must carry its own offset. Never interpret a date in the reader's zone. */
export function instant(value: string): number {
  if (
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(
      value
    )
  )
    return NaN;
  const at = Date.parse(value);
  const day = value.slice(0, 10);
  // Date.parse normalizes some impossible dates into the following month.
  return Number.isFinite(at) && new Date(day).toISOString().startsWith(day) ? at : NaN;
}

export function venueDates(timeZone: string) {
  if (!timeZone || /^[+-]/.test(timeZone)) return null;
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
  } catch {
    return null;
  }
}
