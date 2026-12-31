// Playwright writes an error-context.md beside a failed test: a snapshot of everything the page said at that moment. The
// organizer's page carries ticket codes and names, and on Testnet those can be claimed, so these files are removed as soon as
// the test has run. The failure itself (which assertion, which locator) stays in the JSON report and in the log.
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** Removes every page snapshot in this folder and below it, and follows no link. Answers how many there were. */
export function dropPageSnapshots(dir) {
  let entries = [];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0; // nothing was written there
  }
  let dropped = 0;
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) dropped += dropPageSnapshots(path);
    else if (entry.name === 'error-context.md') {
      rmSync(path, { force: true });
      dropped += 1;
    }
  }
  return dropped;
}
