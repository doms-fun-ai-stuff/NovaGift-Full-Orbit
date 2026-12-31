/**
 * Formatting utilities for displaying user-friendly data
 */

/**
 * Formats a Stellar public key or display name into a friendly sender name
 * for email invites and notifications.
 *
 * @param value - The value to format (can be a display name or public key)
 * @returns A human-friendly name
 *
 * @example
 * formatSenderName(null) // "NovaGift Sender"
 * formatSenderName("GABC123...XYZ789") // "GABC...XYZ7"
 * formatSenderName("Alice") // "Alice"
 */
export function formatSenderName(value?: string | null): string {
  if (!value) {
    return 'NovaGift Sender';
  }

  // If it's a Stellar public key (starts with G and is long), truncate it
  if (value.startsWith('G') && value.length >= 10) {
    return `${value.slice(0, 4)}...${value.slice(-4)}`;
  }

  // Otherwise, assume it's a display name and return as-is
  return value;
}
