/**
 * Exact XLM amount helpers. Amounts travel as decimal strings of stroops
 * (1 XLM = 10,000,000 stroops); BigInt keeps them exact, because a float
 * cannot represent most 7-decimal values.
 */
import { groupThousands } from './decimal';

const STROOPS_PER_XLM = 10_000_000n;
const DECIMALS = 7;

function toStroops(atomic: string | bigint): bigint {
  if (typeof atomic === 'bigint') return atomic;
  const text = atomic.trim();
  if (!/^-?\d+$/.test(text)) throw new Error(`Not a stroop amount: "${atomic}"`);
  return BigInt(text);
}

/** "30000000" -> "3", "15000001" -> "1.5000001". No grouping, so the result is also valid API input. */
export function stroopsToXlm(atomic: string | bigint): string {
  const stroops = toStroops(atomic);
  const sign = stroops < 0n ? '-' : '';
  const abs = stroops < 0n ? -stroops : stroops;
  const whole = abs / STROOPS_PER_XLM;
  const fraction = (abs % STROOPS_PER_XLM).toString().padStart(DECIMALS, '0').replace(/0+$/, '');
  return sign + whole.toString() + (fraction ? '.' + fraction : '');
}

/** "3.5" -> 35000000n. Rejects more than 7 decimals instead of rounding money. */
export function xlmToStroops(xlm: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,7}))?$/.exec(xlm.trim());
  if (!match) throw new Error(`Not an XLM amount: "${xlm}"`);
  return BigInt(match[1]) * STROOPS_PER_XLM + BigInt((match[2] ?? '').padEnd(DECIMALS, '0'));
}

/** Any classic Stellar amount (7 decimals, like XLM and USDC) with its code: "6.61 USDC". Missing values render as a dash. */
export function formatAsset(atomic: string | bigint | null | undefined, code: string): string {
  if (atomic === null || atomic === undefined || atomic === '') return '—';
  return `${stroopsToXlm(atomic)} ${code}`;
}

/** Display form for stroop strings: "3 XLM". Missing values render as a dash. */
export function formatXlm(atomic: string | bigint | null | undefined): string {
  return formatAsset(atomic, 'XLM');
}

/**
 * An amount from the API for display, exactly: "1000.1234560" XLM -> "1,000.123456 XLM".
 * Anything that is not a plain decimal is shown as it came.
 */
export function formatDecimalAmount(amount: string, code: string): string {
  const trimmed = trimDecimal(amount.trim());
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return `${amount} ${code}`;
  const [whole, fraction] = trimmed.split('.');
  return `${groupThousands(whole)}${fraction ? `.${fraction}` : ''} ${code}`;
}

/** Trims a decimal amount string from the API ("3.0000000" -> "3") without parsing it as a float. */
export function trimDecimal(amount: string): string {
  return /^\d+\.\d+$/.test(amount) ? amount.replace(/\.?0+$/, '') : amount;
}
