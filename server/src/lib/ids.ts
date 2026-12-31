import { randomBytes } from "crypto";

/**
 * Base32 character set (excludes 0, 1, I, O for clarity)
 */
const BASE32_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/**
 * Generates a short random code from BASE32_CHARS. Each symbol comes from its
 * own random byte (256 is a multiple of 32, so every symbol is equally likely),
 * so an 8-symbol code carries 40 random bits. Uniqueness is the caller's job.
 * @param length - Length of the code (default: 8)
 * @returns A short base32 code
 */
export function shortCode(length: number = 8): string {
  const bytes = randomBytes(length);
  let result = "";
  for (let i = 0; i < length; i++) {
    result += BASE32_CHARS[bytes[i] & 0x1f];
  }
  return result;
}

/**
 * Converts atomic amount (7 decimal places) to human readable
 * @param atomic - Amount in atomic units (BigInt)
 * @returns Human readable amount string
 */
export function fromAtomic(atomic: bigint): string {
  const divisor = BigInt(10000000); // 10^7
  const whole = atomic / divisor;
  const fraction = atomic % divisor;
  
  if (fraction === BigInt(0)) {
    return whole.toString();
  }
  
  return `${whole}.${fraction.toString().padStart(7, "0").replace(/0+$/, "")}`;
}

/**
 * Converts human readable amount to atomic units (7 decimal places)
 * @param amount - Human readable amount string
 * @returns Amount in atomic units (BigInt)
 */
export function toAtomic(amount: string): bigint {
  const [whole, fraction = "0"] = amount.split(".");
  const paddedFraction = fraction.padEnd(7, "0").slice(0, 7);
  return BigInt(whole) * BigInt(10000000) + BigInt(paddedFraction);
}
