const PASS_TOKEN = /^[A-Za-z0-9_-]{32,256}$/;
// What the link of a gift to a wallet ends with (server/src/lib/bound-gift.ts). A pass token has 64 characters.
const LOCATOR = /^[0-9a-f]{32}$/;
const TICKET_CODE = /^[A-Za-z0-9_-]{4,31}$/;
/** The server makes ticket codes of capitals and digits only, so small letters are the same code typed another way. */
const ticket = (code: string) => ({ to: `/qr-claim?code=${encodeURIComponent(code.toUpperCase())}` });

export type OpenTarget = { to: string } | { problem: 'old_envelope' | 'unknown' };

/**
 * Where a pasted gift link (emailed, or shared for a gift to a wallet), ticket link, Claim Pass token or ticket code leads.
 * Links of the retired envelope flow (/claim/…, /c/…, /open/…) are recognised
 * and explained instead of opening a page that can only fail.
 */
export function openTarget(input: string, origin: string): OpenTarget {
  const text = input.trim();
  if (!text) return { problem: 'unknown' };
  if (LOCATOR.test(text)) return { to: `/gift/${text}` };
  if (PASS_TOKEN.test(text)) return { to: `/claim-pass/${text}` };
  if (TICKET_CODE.test(text)) return ticket(text);
  let url: URL;
  try {
    url = new URL(text, origin);
  } catch {
    return { problem: 'unknown' };
  }
  const pass = url.pathname.match(/^\/claim-pass\/([A-Za-z0-9_-]+)\/?$/);
  if (pass) return { to: `/claim-pass/${pass[1]}` };
  const shared = url.pathname.match(/^\/gift\/([0-9a-f]{32})\/?$/);
  if (shared) return { to: `/gift/${shared[1]}` };
  const code = url.pathname.replace(/\/$/, '') === '/qr-claim' ? url.searchParams.get('code') : null;
  if (code && TICKET_CODE.test(code)) return ticket(code);
  if (/^\/(?:claim|c|open)\/[^/]+/.test(url.pathname)) return { problem: 'old_envelope' };
  return { problem: 'unknown' };
}
