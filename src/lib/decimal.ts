/**
 * Exact decimal arithmetic on plain strings ("45.1234567", "0.1188"), for
 * balances, prices and the values shown from them: everything is a scaled
 * BigInt, nothing passes through floating point, and rounding happens only
 * when a number is formatted for display. Non-negative amounts only.
 */
const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

type Scaled = { units: bigint; scale: number };

function parse(text: string): Scaled | null {
  const match = DECIMAL.exec(text.trim());
  if (!match) return null;
  const fraction = match[2] ?? '';
  return { units: BigInt(match[1] + fraction), scale: fraction.length };
}

function rescale({ units, scale }: Scaled, to: number): bigint {
  return units * 10n ** BigInt(to - scale);
}

function text({ units, scale }: Scaled): string {
  const digits = units.toString().padStart(scale + 1, '0');
  const whole = digits.slice(0, digits.length - scale);
  const fraction = digits.slice(digits.length - scale).replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole;
}

/** A plain non-negative decimal string such as "0.1188" (no sign, exponent or grouping). */
export function isDecimal(value: unknown): value is string {
  return typeof value === 'string' && DECIMAL.test(value.trim());
}

/** The exact product, e.g. "45.1234567" x "0.1188" = "5.36054665596"; null when either is not a decimal. */
export function multiplyDecimals(a: string, b: string): string | null {
  const x = parse(a);
  const y = parse(b);
  return x && y ? text({ units: x.units * y.units, scale: x.scale + y.scale }) : null;
}

/** The exact sum of decimal strings ("0" for none). */
export function addDecimals(values: string[]): string {
  const parsed = values.map((value) => {
    const p = parse(value);
    if (!p) throw new Error(`Not a decimal: ${value}`);
    return p;
  });
  const scale = Math.max(0, ...parsed.map((p) => p.scale));
  return text({ units: parsed.reduce((sum, p) => sum + rescale(p, scale), 0n), scale });
}

/** Negative, zero or positive as a is less than, equal to or greater than b. */
export function compareDecimals(a: string, b: string): number {
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) throw new Error('Not a decimal');
  const scale = Math.max(x.scale, y.scale);
  const diff = rescale(x, scale) - rescale(y, scale);
  return diff === 0n ? 0 : diff < 0n ? -1 : 1;
}

/** Rounded half up to exactly `places` decimals, for display: roundDecimal("5.36054665596", 2) = "5.36". */
export function roundDecimal(value: string, places: number): string {
  const p = parse(value);
  if (!p) throw new Error(`Not a decimal: ${value}`);
  let units = p.units;
  if (p.scale > places) {
    const divisor = 10n ** BigInt(p.scale - places);
    units = units / divisor + ((units % divisor) * 2n >= divisor ? 1n : 0n);
  } else {
    units = rescale(p, places);
  }
  const digits = units.toString().padStart(places + 1, '0');
  const whole = digits.slice(0, digits.length - places);
  return places ? `${whole}.${digits.slice(digits.length - places)}` : whole;
}

/** "1234567" -> "1,234,567": thousands separators on the whole-number part of a decimal string. */
export const groupThousands = (whole: string) => whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/**
 * US dollars for display: "$1,234.56". A non-zero amount that rounds to zero
 * reads "< $0.01" rather than pretending to be nothing.
 */
export function formatUsd(value: string, places = 2): string {
  const rounded = roundDecimal(value, places);
  const [whole, fraction] = rounded.split('.');
  if (/^[0.]+$/.test(rounded) && /[1-9]/.test(value)) return `< $${places ? `0.${'0'.repeat(places - 1)}1` : '1'}`;
  return `$${groupThousands(whole)}${fraction ? `.${fraction}` : ''}`;
}

/** A price for display: four decimals under $1 (XLM is about $0.12), two from $1 up. */
export function formatPrice(priceUsd: string): string {
  return formatUsd(priceUsd, compareDecimals(priceUsd, '1') < 0 ? 4 : 2);
}
