import type { Page } from '@playwright/test';

/**
 * Claim links kept out of failure text for the judged journeys. A failing Playwright
 * navigation quotes the URL it was opening ("navigating to ..."), and that text goes into
 * the JSON report, the console and the error-context.md beside a failed test; on Testnet
 * those would be real claim links. The rehearsal specs use the same helpers from
 * rehearsal-kit.ts; this small file keeps rehearsal-only code out of the judged journeys.
 */

/** A ticket code or token cut after three characters. */
const cut = (secretish: string) => (secretish.length > 3 ? `${secretish.slice(0, 3)}…` : secretish);

const decodedOrRaw = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** Every claim link in a text with its ticket code or Claim Pass token cut. */
export function redactClaimLinks(text: string): string {
  return text
    .replace(/([?&](?:code|token|t)=)([^&#\s"'`\\<>]+)/g, (_match, key: string, value: string) => key + cut(decodedOrRaw(value)))
    .replace(/(\/claim-pass\/)([^/?#\s"'`\\<>]+)/g, (_match, route: string, token: string) => route + cut(token));
}

/** Runs a step that would quote a claim link if it failed, and rethrows any failure with every claim link redacted. */
export async function withClaimLinksRedacted<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    const original = error as Error;
    const redacted = new Error(redactClaimLinks(String(original?.message ?? error)));
    redacted.name = original?.name ?? 'Error';
    redacted.stack = redactClaimLinks(String(original?.stack ?? redacted.stack));
    throw redacted;
  }
}

/** page.goto for a ticket link or a Claim Pass link: a failure (a navigation timeout, say) never shows the whole link. */
export const gotoClaim = (page: Page, link: string, options?: Parameters<Page['goto']>[1]) => withClaimLinksRedacted(() => page.goto(link, options));

/** page.reload on a claim page: its failure quotes the page's URL ("navigated to ..."), which is the claim link. */
export const reloadClaim = (page: Page, options?: Parameters<Page['reload']>[0]) => withClaimLinksRedacted(() => page.reload(options));
