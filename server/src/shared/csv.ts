/** CSV quoting protects cell boundaries. The apostrophe keeps the decoded cell literal,
 * even if a spreadsheet skips leading whitespace or invisible controls. */
export function spreadsheetText(value: string): string {
  return /^[\t\r\n]|^[\s\p{Cc}\p{Cf}]*[=+\-@]/u.test(value) ? "'" + value : value;
}
