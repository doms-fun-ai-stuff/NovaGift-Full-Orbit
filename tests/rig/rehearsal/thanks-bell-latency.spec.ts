import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from '../support/api';
import { loadRig, type Rig } from '../support/rig';
import { bell, bellUnread, expectBell, newSender, sendGift, tokenOf, unlocksAfter, type Gift } from './thanks-kit';
import { answerPrivacyNotice } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';

/**
 * A measurement, not a judged journey (queued item 3): how long after a thank-you is saved does an online
 * sender's bell show it? The sender's tab is open and visible on the front page; a recipient saves a note
 * through the API; the page itself records the moment its bell's count goes up. The count is known beforehand (the notes
 * saved so far, and the designs that the gifts paid so far unlock), and only what the page shows after a save measures it.
 *
 * Runs only when asked: BELL_LATENCY=<label> (for example "before" or "after"). Samples go to
 * test-results/bell-latency-<label>.json (timings only). BELL_LATENCY_MAX_MS, when set, makes the slowest
 * sample a hard limit. BELL_LATENCY_SPREAD_MS is how far apart the notes are saved at most (default 30 s, the
 * bell's old interval, so that the samples fall evenly across its cycle).
 *
 * The server allows ten claims in five minutes per address, so twenty samples are taken in two halves.
 */
const LABEL = process.env.BELL_LATENCY ?? '';
const SAMPLES = Number(process.env.BELL_LATENCY_SAMPLES ?? 20);
const SPREAD_MS = Number(process.env.BELL_LATENCY_SPREAD_MS ?? 30_000);
const MAX_MS = process.env.BELL_LATENCY_MAX_MS ? Number(process.env.BELL_LATENCY_MAX_MS) : null;
const CLAIM_WINDOW_MS = 5 * 60_000 + 5_000;
const json = { 'content-type': 'application/json' };

/** The recipient collects the gift; the reply key and payout id stay in memory for the note saved later. */
async function claim(rig: Rig, gift: Gift): Promise<{ payoutId: string; replyKey: string }> {
  const token = tokenOf(gift.link);
  const redeem = await fetch(`${rig.web}/api/qr/passes/${token}/redeem`, { method: 'POST', headers: json, body: JSON.stringify({ wallet: Keypair.random().publicKey() }) });
  expect(redeem.status, 'setup: the gift was claimed').toBe(200);
  const replyKey = String(((await redeem.json()) as { replyKey?: unknown }).replyKey ?? '');
  let payoutId = '';
  await expect
    .poll(async () => {
      const pass = (await (await fetch(`${rig.web}/api/qr/passes/${token}`)).json()) as { payout?: { id: string; status: string } | null };
      payoutId = pass.payout?.id ?? '';
      return pass.payout?.status;
    }, { timeout: 90_000, message: 'setup: the payout was confirmed' })
    .toBe('confirmed');
  return { payoutId, replyKey };
}

const median = (values: number[]) => {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : Math.round((sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2);
};

test('Bell latency: from "thank-you saved" to "the online sender\'s bell shows it"', async ({ browser }) => {
  test.skip(LABEL === '', 'a measurement: set BELL_LATENCY=<label> to run it');
  test.setTimeout(40 * 60_000);
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'simulation only');
  const sender = await newSender(browser, rig);
  // Gifts are sent from a second tab, so the measured tab is never reloaded or navigated between samples.
  const desk = { ...sender, page: await sender.context.newPage() };
  await answerPrivacyNotice(desk.page);
  const page = sender.page;
  await page.goto('/create');
  await expect(page.getByTestId('gift-send')).toBeVisible();
  await expect.poll(() => bellUnread(page), { timeout: 15_000 }).toBe(0);
  await page.bringToFront();
  // The page writes down when its bell's count changes: its own clock, the same machine as the test's.
  await bell(page).evaluate((button) => {
    const w = window as unknown as { __bell: Array<{ at: number; unread: number }> };
    w.__bell = [];
    const read = () => Number(/(\d+) unread/.exec(button.getAttribute('aria-label') ?? '')?.[1] ?? NaN);
    new MutationObserver(() => w.__bell.push({ at: Date.now(), unread: read() })).observe(button, { attributes: true, attributeFilter: ['aria-label'] });
  });
  const requests: number[] = [];
  let refused = 0;
  page.on('response', (response) => {
    if (new URL(response.url()).pathname !== '/api/notifications') return;
    requests.push(Date.now());
    if (response.status() === 429) refused += 1;
  });

  const samples: number[] = [];
  const measuredFor: number[] = [];
  let paid = 0;
  /** The bell's number: one for each note saved, one for each design unlocked; this sender opens nothing. */
  const expected = () => samples.length + unlocksAfter(paid).length;
  for (let half = 0; samples.length < SAMPLES; half += 1) {
    const batch = Math.min(10, SAMPLES - samples.length);
    const batchStarted = Date.now();
    const ready: Array<{ payoutId: string; replyKey: string }> = [];
    for (let n = 0; n < batch; n += 1) {
      ready.push(await claim(rig, await sendGift(desk, rig)));
      paid += 1;
    }
    await page.bringToFront();
    await expect.poll(() => bellUnread(page), { timeout: 45_000, message: 'the page itself shows the notes so far and the designs of these gifts' }).toBe(expected());
    const from = Date.now();
    for (const gift of ready) {
      await page.waitForTimeout(Math.random() * SPREAD_MS);
      expect(await bellUnread(page), 'nothing but the notes changed the number').toBe(expected());
      const seenBefore = await page.evaluate(() => (window as unknown as { __bell: unknown[] }).__bell.length);
      const saved = await fetch(`${rig.web}/api/thanks/gifts/${encodeURIComponent(gift.payoutId)}`, { method: 'POST', headers: { ...json, authorization: `GiftReply ${gift.replyKey}` }, body: JSON.stringify({ text: `Latency sample ${samples.length + 1}` }) });
      const t0 = Date.now();
      expect(saved.status, 'the thank-you was saved').toBe(200);
      // A page that was reloaded meanwhile (for example by the dev server, when a source file changed) read its bell
      // on load and lost its record: the run is void, and says so.
      expect(await page.evaluate(() => Array.isArray((window as unknown as { __bell?: unknown }).__bell)), 'the measured page was not reloaded during the run (do not edit src/ while measuring)').toBe(true);
      const shownAt = await page.waitForFunction(([from, want]) => (window as unknown as { __bell: Array<{ at: number; unread: number }> }).__bell.slice(from).find((change) => change.unread === want)?.at ?? null, [seenBefore, expected() + 1] as const, { timeout: 90_000, polling: 100 });
      samples.push(Math.max(0, (await shownAt.jsonValue())! - t0));
    }
    measuredFor.push(Date.now() - from);
    const wait = samples.length < SAMPLES ? batchStarted + CLAIM_WINDOW_MS - Date.now() : 0;
    if (wait > 0) await page.waitForTimeout(wait); // the next ten claims need a new five-minute window
    void half;
  }

  const measuredMs = measuredFor.reduce((sum, ms) => sum + ms, 0);
  const result = {
    label: LABEL,
    samples: samples.length,
    medianMs: median(samples),
    slowestMs: Math.max(...samples),
    fastestMs: Math.min(...samples),
    sortedMs: [...samples].sort((x, y) => x - y),
    withinFiveSeconds: samples.filter((ms) => ms <= 5000).length,
    bellReadsPerMinuteWhileMeasuring: Math.round((requests.length / ((Date.now() - requests[0]) / 60_000)) * 10) / 10,
    bellReadsRefused: refused,
    measuredSeconds: Math.round(measuredMs / 1000),
  };
  mkdirSync('test-results', { recursive: true });
  writeFileSync(`test-results/bell-latency-${LABEL}.json`, `${JSON.stringify(result, null, 2)}\n`);
  for (const [type, description] of Object.entries(result)) test.info().annotations.push({ type, description: JSON.stringify(description) });
  console.log(`[bell latency: ${LABEL}] median ${result.medianMs} ms, slowest ${result.slowestMs} ms, ${result.withinFiveSeconds}/${result.samples} within 5 s, ${result.bellReadsPerMinuteWhileMeasuring} bell reads a minute, ${refused} refused`);
  await expectBell(await StudioApi.signIn(rig, sender.key), { paidGifts: paid, thanks: Array(SAMPLES).fill('unread') }); // the first session may be over
  expect(refused, 'no bell read was refused by the rate limit').toBe(0);
  if (MAX_MS !== null) expect(result.slowestMs, 'the slowest sample').toBeLessThanOrEqual(MAX_MS);
  await sender.context.close();
});
