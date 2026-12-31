/**
 * The one email check the forms share. It is the server's own rule (zod's email check, which every
 * route that takes an address uses), so the form never lets through an address the server then
 * refuses: letters, digits and _ ' + - in dot-separated parts before the @ (no dot first, last or
 * doubled; the last character not an apostrophe), then dot-separated labels of letters, digits and
 * hyphens that each start with a letter or digit, ending in at least two letters.
 * src/lib/email.test.ts compares the two on a table of addresses.
 */
const EMAIL = /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;

export function isEmail(text: string): boolean {
  return EMAIL.test(text.trim());
}

/**
 * A hint for an address that looks finished but is not ("guest@example"), so a
 * disabled Send button explains itself. A half-typed address gets no hint yet.
 */
export function incompleteEmailHint(text: string, example = 'name@example.com'): string | null {
  const value = text.trim();
  return value && !EMAIL.test(value) && /@|\s/.test(text) ? `Enter a full email address, such as ${example}.` : null;
}
