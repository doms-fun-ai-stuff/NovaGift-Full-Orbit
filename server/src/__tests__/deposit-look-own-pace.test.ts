import { describe, expect, it } from 'vitest';
import { XLM, acceptance } from './helpers/deposit-acceptance.js';

// The 15-second pace of prepare and reconcile is their own, per project and wallet (lib/deposit-attempt.ts).
// It is not the pace of the scan endpoint in qr.ts (per project, shared by the scan and the delete's
// check): neither holds the other back. The real routes, mounted as server.ts mounts them, on the
// in-memory database, with the look interval of production.

describe("the look's pace and the scan's pace are two", () => {
  it('a scan a moment ago does not hold back "Check again", and each endpoint then waits for its own pace', async () => {
    const w = acceptance({ paced: true });
    const p = w.project(w.wallet());
    const scanned = await w.scanRoute(p);
    expect([scanned.status, scanned.body.recorded]).toEqual([200, 0]);
    // The scan's pace is running; "Check again" is a look, and nothing stands in front of it.
    const checked = await w.check(p);
    expect([checked.status, checked.body.recorded, checked.body.attempt]).toEqual([200, 0, null]);
    // Now each is inside its own interval, and says so under its own name.
    const scannedAgain = await w.scanRoute(p);
    expect([scannedAgain.status, scannedAgain.body.error]).toEqual([429, 'scan_throttled']);
    const checkedAgain = await w.check(p);
    expect([checkedAgain.status, checkedAgain.body.error]).toEqual([429, 'look_throttled']);
  });

  it('a scan a moment ago does not hold back prepare, and a look a moment ago does not hold back the scan', async () => {
    const w = acceptance({ paced: true });
    const p = w.project(w.wallet());
    expect((await w.scanRoute(p)).status).toBe(200);
    const prepared = await w.prepare(p, 'device-key', XLM(6)); // a look, then the reservation
    expect(prepared.status).toBe(200);

    const q = w.project(w.wallet());
    expect((await w.check(q)).status).toBe(200); // a look
    const scanned = await w.scanRoute(q);
    expect([scanned.status, scanned.body.recorded]).toEqual([200, 0]);
  });
});
