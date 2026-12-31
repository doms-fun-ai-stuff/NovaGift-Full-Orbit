/** The day of a fixed moment as a page names it on this machine: these tests run in every time zone. */
export const dayHere = (iso: string, month: 'long' | 'short' = 'long'): string =>
  new Date(iso).toLocaleDateString('en-US', month === 'long' ? { month, day: 'numeric', year: 'numeric' } : { month, day: 'numeric' });
