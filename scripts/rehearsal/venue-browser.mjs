#!/usr/bin/env node
// Real local API, signed simulated funding, mobile Chromium. No request URLs in evidence.
import { chromium, expect } from '@playwright/test';
import { runExclusive, audit, offset, dir, save } from './venue-run.mjs';
import { makeContext, fundedEvent } from './claim-throughput.mjs';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { answerPrivacyNotice } from './lib/privacy-notice.mjs';
const ctx = makeContext(offset),
  ip = '127.0.0.1',
  report = { browser: 'Chromium 390x844 touch emulation', runs: [], external: 0 };
const step = (x) => {
  report.stage = x;
  console.log('VENUE screen', x);
  save('browser.json', report);
};
const shots = [];
const wallet = () => Keypair.random().publicKey();
async function scenario({ db, env, delay }) {
  const b = await chromium.launch({
    headless: true,
    args: ['--disable-background-networking', '--enable-unsafe-swiftshader'],
  });
  try {
    const ev = await fundedEvent(ctx, 6, 'After Hours Toronto', ip);
    async function phone(index, mode) {
      const code = ev.codes[index],
        address = wallet(),
        link = ctx.web + '/qr-claim?code=' + encodeURIComponent(code);
      const c = await b.newContext({
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 1.5,
        locale: 'en-CA',
        timezoneId: 'America/Toronto',
      });
      const record = {
        mode,
        opens: 0,
        claims: 0,
        options: 0,
        settings: 0,
        prices: 0,
        withProof: 0,
        receipts: 0,
        offline: 0,
        blocked: 0,
        losses: 0,
      };
      report.runs.push(record);
      let failReads = false;
      await c.route('**/*', async (route) => {
        const req = route.request(),
          u = new URL(req.url());
        if (u.origin !== ctx.web) {
          report.external++;
          return route.abort();
        }
        const path = u.pathname;
        if (path === '/api/qr/settings') record.settings++;
        if (path === '/api/prices' || path.startsWith('/api/prices/')) record.prices++;
        if (path === '/api/qr/payout-options') record.options++;
        if (path === '/api/qr/' + code) {
          if (record.claims) {
            record.receipts++;
            if (failReads) {
              record.losses++;
              return route.abort('connectionreset');
            }
            if (mode === 'firstRead' && record.receipts === 1) {
              record.losses++;
              return route.abort('connectionreset');
            }
          } else record.opens++;
        }
        if (path === '/api/qr/claim' && req.method() === 'POST') {
          record.claims++;
          if (req.headers()['x-ticket-proof']) record.withProof++;
          if (mode === 'lostPost') {
            const res = await route.fetch({ maxRetries: 0, maxRedirects: 0 });
            record.serverStatus = res.status();
            record.losses++;
            failReads = true;
            return route.abort('connectionreset');
          }
        }
        return route.continue();
      });
      async function open() {
        const p = await c.newPage();
        p.setDefaultTimeout(24000);
        await answerPrivacyNotice(p);
        await p.goto(link, { waitUntil: 'domcontentloaded' });
        return p;
      }
      async function start() {
        const p = await open();
        const input = p.getByTestId('wallet-address-input');
        await input.waitFor();
        await input.fill(address);
        await sleep(950);
        return p;
      }
      return {
        c,
        index,
        record,
        address,
        code,
        open,
        start,
        restore() {
          failReads = false;
        },
      };
    }
    const snap = async (p, label) => {
      await p.evaluate(() => window.scrollTo(0, 0));
      await p.evaluate(() => document.fonts.ready);
      await sleep(220);
      assert(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
      await p.screenshot({
        path: join(dir, label + '.png'),
        fullPage: true,
        animations: 'disabled',
      });
      shots.push(label);
    };
    const click = async (p) => p.getByTestId('claim-confirm').click();
    const check = (p) => p.getByRole('button', { name: 'Check payment status' });
    const receipt = (p) => p.getByTestId('claim-receipt');
    const paid = async (p, g, ms = 60000) => {
      await expect(receipt(p)).toHaveAttribute('data-status', 'confirmed', { timeout: ms });
      const j = (
        await db.outbox.findMany({
          where: { type: 'QR_PAYOUT' },
          select: { txHash: true, confirmedAt: true, payload: true },
        })
      ).find((x) => x.payload.recipient === g.address);
      assert(j?.confirmedAt && j.txHash && (await receipt(p).textContent()).includes(j.txHash));
      g.record.visibleDelayMs ??= Date.now() - j.confirmedAt.getTime();
      g.record.hashMatched = true;
      const stored = await p.evaluate(() =>
        Object.entries(localStorage).filter(([k]) => k.startsWith('nv.qr.'))
      );
      assert(
        !JSON.stringify(stored).includes(g.address) && !JSON.stringify(stored).includes(g.code)
      );
      assert(g.record.claims === 1 && g.record.withProof === 1);
    };
    step('cross-origin');
    const proofHeaders = {
      origin: ctx.web,
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type,x-ticket-proof',
    };
    for (const path of [
      '/api/qr/claim',
      '/api/qr/payout-options',
      '/api/qr/' + ev.codes[0],
      '/api/qr/settings',
      '/api/qr/projects',
      '/api/qr/events',
      '/auth/challenge',
    ]) {
      const r = await fetch(ctx.api + path, { method: 'OPTIONS', headers: proofHeaders });
      assert.equal(r.status, 204);
      const guest =
        path.includes('/claim') || path.includes('payout-options') || path.endsWith(ev.codes[0]);
      assert.equal(r.headers.get('access-control-allow-origin'), ctx.web);
      assert.equal(/x-ticket-proof/i.test(r.headers.get('access-control-allow-headers')), guest);
      assert.equal(/retry-after/i.test(r.headers.get('access-control-expose-headers')), guest);
    }
    report.corsChecks = 7;
    step('countdown');
    const wait = await phone(0, 'countdown');
    // Use the application limiter. Invalid account input cannot reserve a gift.
    const windowStart = Date.now();
    for (let i = 0; i < 10; i++) {
      const res = await ctx.call('POST', '/api/qr/claim', {
        ip,
        body: { code: wait.code, wallet: 'bad' },
      });
      assert.equal(res.status, 400);
    }
    let page = await wait.start();
    const reply = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/api/qr/claim')
    );
    await click(page);
    const blocked = await reply;
    assert.equal(blocked.status(), 429);
    const seconds = Number(blocked.headers()['retry-after']);
    assert(seconds > 0 && seconds <= 300);
    const deadline = Date.now() + seconds * 1000;
    const verifyTime = async (p) => {
      const el = p.getByTestId('claim-retry');
      await el.waitFor();
      const shown = Number(await el.getAttribute('data-retry-seconds')),
        expected = Math.ceil((deadline - Date.now()) / 1000);
      assert(
        Math.abs(shown - expected) <= 2 && (await p.getByTestId('claim-confirm').isDisabled())
      );
      (wait.record.seconds ??= []).push({ shown, expected });
    };
    wait.record.retryAfter = seconds;
    await verifyTime(page);
    await snap(page, '02-wait');
    await sleep(2100);
    await page.reload();
    await verifyTime(page);
    await page.close();
    page = await wait.open();
    await verifyTime(page);
    await page.close();
    step('acknowledged');
    const first = await phone(1, 'firstRead');
    const p = await first.start();
    await snap(p, '01-review');
    await click(p);
    await p.getByTestId('claim-success').waitFor();
    assert(!(await p.getByText(/^Paid:/).count()));
    await snap(p, '03-accepted');
    await paid(p, first);
    await snap(p, '06-confirmed');
    await p.close();
    const again = await first.open();
    await paid(again, first);
    const before = first.record.receipts;
    await sleep(10100);
    assert.equal(before, first.record.receipts);
    first.record.terminalSilent = true;
    await first.c.close();
    step('interrupted');
    const lost = await phone(2, 'lostPost'),
      pl = await lost.start();
    await click(pl);
    await pl.getByTestId('claim-recovering').waitFor();
    await snap(pl, '04-checking');
    assert(
      !(await pl.getByTestId('claim-success').count()) &&
        !(await pl.getByTestId('claim-confirm').count())
    );
    lost.restore();
    await check(pl).click();
    await pl.getByTestId('claim-success').waitFor();
    await sleep(2300);
    if (
      await check(pl)
        .isEnabled({ timeout: 1000 })
        .catch(() => false)
    )
      await check(pl).click();
    if ((await receipt(pl).getAttribute('data-status')) === 'submitted')
      await snap(pl, '05-processing');
    await paid(pl, lost);
    await lost.c.close();
    step('close-after-acceptance');
    const closed = await phone(3, 'close'),
      pc = await closed.start();
    await click(pc);
    await pc.getByTestId('claim-success').waitFor();
    await snap(pc, '03-secured');
    await expect
      .poll(
        async () =>
          (
            await db.outbox.findMany({
              where: { type: 'QR_PAYOUT' },
              select: { submittedAt: true, confirmedAt: true, payload: true },
            })
          ).some(
            (x) => x.payload.recipient === closed.address && !!x.submittedAt && !x.confirmedAt
          ),
        { timeout: 9000, intervals: [150] }
      )
      .toBe(true);
    await check(pc).click();
    await expect(receipt(pc)).toHaveAttribute('data-status', 'submitted', { timeout: 4500 });
    await snap(pc, '05-processing');
    await pc.close();
    await sleep(9300);
    const back = await closed.open();
    await paid(back, closed);
    await closed.c.close();
    step('offline-resume');
    const offline = await phone(4, 'offline'),
      po = await offline.start();
    await click(po);
    await po.getByTestId('claim-success').waitFor();
    await sleep(700);
    await offline.c.setOffline(true);
    await expect(check(po)).toBeDisabled();
    await snap(po, '07-offline');
    const reads = offline.record.receipts;
    await sleep(11000);
    assert.equal(offline.record.receipts, reads);
    offline.record.noOfflineReads = true;
    await offline.c.setOffline(false);
    await paid(po, offline);
    await offline.c.close();
    step('competing');
    const winner = await phone(5, 'winner'),
      other = await phone(5, 'competitor');
    const pw = await winner.start(),
      px = await other.start();
    await click(pw);
    await pw.getByTestId('claim-success').waitFor();
    await click(px);
    await px.getByTestId('ticket-used').waitFor();
    assert(!(await px.getByTestId('claim-success').count()) && !(await receipt(px).count()));
    await snap(px, '08-other');
    other.record.neutral = true;
    await paid(pw, winner);
    await winner.c.close();
    await other.c.close();
    step('real-window');
    page = await wait.open();
    await verifyTime(page);
    await page.getByTestId('wallet-address-input').fill(wait.address);
    await sleep(Math.max(0, deadline - Date.now() + 1250));
    wait.record.finalState = await page.evaluate(() => ({
      addressLength: document.querySelector('[data-testid=wallet-address-input]')?.value?.length,
      remaining: document.querySelector('[data-testid=claim-retry]')?.dataset.retrySeconds,
      disabled: document.querySelector('[data-testid=claim-confirm]')?.disabled,
    }));
    step('after-deadline');
    await expect(page.getByTestId('claim-confirm')).toBeEnabled();
    assert(Date.now() - windowStart >= 300000);
    await click(page);
    await page.getByTestId('claim-success').waitFor();
    await expect(receipt(page)).toHaveAttribute('data-status', 'confirmed', { timeout: 32000 });
    assert(wait.record.claims === 2 && wait.record.withProof === 2);
    wait.record.realExpiryMs = Date.now() - windowStart;
    await wait.c.close();
    const ledger = await audit(env);
    report.ledger = ledger;
    report.shots = shots;
    report.delay = delay;
    assert(
      ledger.ok &&
        ledger.accountStroops.paid === '180000000' &&
        ledger.accountStroops.difference === '0'
    );
    assert(report.runs.every((g) => g.prices === 0 && g.settings === 0));
    step('passed');
  } finally {
    await b.close();
  }
}
try {
  await runExclusive(scenario);
} catch (e) {
  console.log(
    'VENUE screen failed',
    report.stage,
    e.name,
    /^[A-Z_]+$/.test(e.code) ? e.code : '',
    String(e.stack).match(/venue-browser.mjs:\d+:\d+/)?.[0]
  );
  process.exitCode = 1;
}
