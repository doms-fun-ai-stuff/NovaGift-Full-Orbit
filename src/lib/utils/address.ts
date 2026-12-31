/**
 * Address formatting utilities
 */

/**
 * Format a Stellar address for display
 * @param address - Full Stellar address (G...)
 * @returns Truncated address (e.g., "GABC...XYZ")
 */
export function formatAddress(address: string): string {
  if (!address || address.length < 10) return address;
  return `${address.slice(0, 4)}...${address.slice(-4)}`;
}
