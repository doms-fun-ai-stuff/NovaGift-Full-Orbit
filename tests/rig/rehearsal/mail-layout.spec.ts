import { expect, test, type Browser } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { mailReference } from '../../../server/src/lib/studio-emails';
import { StudioApi, guest, type ApiAnswer } from '../support/api';
import { moveClockPast, resetClock } from '../support/clock';
import { balance, payWithMemo, toStroops, waitForTransaction } from '../support/ledger';
import { listMail, type Mail } from '../support/mail';
import { createQrEventPaced, cut, preparePeople, withClaimLinksRedacted } from '../support/rehearsal-kit';
import { loadRig, type Rig } from '../support/rig';
import { inbox, tokenOf } from './thanks-kit';

const hour = 3_600_000;

async function ok<T>(request: Promise<ApiAnswer<T>>, step: string) {
  const response = await request;
  expect(response.status, step).toBe(200);
  return response.body;
}

async function nextMail(rig: Rig, to: string, subject: RegExp, previous?: Mail, destinations = 1) {
  let fresh: Mail[] = [];
  await expect.poll(async () => {
    fresh = (await listMail(rig, { to, subject })).filter(m => m.id !== previous?.id);
    return fresh.length;
  }, { message: 'one new capture', timeout: 90_000 + 2 * rig.reminderIntervalMs }).toBe(1);
  const mail = fresh[0];
  expect(mail.from === 'NovaGift Studio <studio@novagift.test>', 'configured sender').toBe(true);
  expect([mail.to].flat().length === 1 && [mail.to].flat()[0] === to, 'single recipient').toBe(true);
  expect(mail.links.length, 'one distinct destination, and none in a receipt').toBe(destinations);
  return mail;
}

// Do not navigate Playwright to a claim link. The sink serves HTML with scripts
// disabled. Close the page before making assertions so no failure snapshot can
// contain the mail. Return measurements and comparisons only in diagnostics.
async function inspect(browser: Browser, rig: Rig, mail: Mail, width: number) {
  const page = await browser.newPage({ viewport: { width, height: 700 } });
  try {
    const source = rig.mailSink + '/api/messages/' + encodeURIComponent(mail.id) + '/html';
    await page.route('**/*', async route => {
      if (route.request().url() !== source || route.request().resourceType() !== 'document') return route.abort();
      const response = await route.fetch({ maxRedirects: 0 });
      // Block even embedded images and keep the sink's script and form restrictions.
      await route.fulfill({ response, headers: {
        ...response.headers(), 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
      } });
    });
    await page.goto(source);
    await page.keyboard.press('Tab');
    return await page.evaluate(() => {
      const button = document.querySelector<HTMLAnchorElement>('.ng-button a');
      const copy = document.querySelector<HTMLAnchorElement>('.ng-link');
      const table = document.querySelector('table.ng-page');
      // A receipt opens nothing in the simulation. Any other mail has its button and the same link again to copy.
      if (!table || !button !== !copy) throw new Error('Missing mail controls');
      const walker = document.createTreeWalker(table, NodeFilter.SHOW_TEXT);
      let clipped = 0, unreadable = 0;
      const range = document.createRange();
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue;
        range.selectNodeContents(node);
        const parent = node.parentElement!;
        const style = getComputedStyle(parent);
        const rects = Array.from(range.getClientRects());
        if (!parent.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) ||
          parseFloat(style.fontSize) < 12 || !rects.length || rects.every(r => r.width === 0)) unreadable++;
        for (const r of rects) {
          if (r.left < -1 || r.right > innerWidth + 1 || r.top + scrollY < -1 ||
            r.bottom + scrollY > document.documentElement.scrollHeight + 1) clipped++;
          for (let el: HTMLElement | null = parent; el; el = el.parentElement) {
            const box = el.getBoundingClientRect();
            const css = getComputedStyle(el);
            if (css.overflowX !== 'visible' && (r.left < box.left - 1 || r.right > box.right + 1)) clipped++;
            if (css.overflowY !== 'visible' && (r.top < box.top - 1 || r.bottom > box.bottom + 1)) clipped++;
          }
        }
      }
      const rows = Object.fromEntries(Array.from(table.querySelectorAll('th'), th =>
        [th.textContent, th.nextElementSibling?.textContent]));
      return {
        facts: {
          width: innerWidth, overflow: Math.max(document.body.scrollWidth, document.documentElement.scrollWidth) > innerWidth,
          clipped, unreadable,
          ...(button && copy ? {
            focused: document.activeElement === button,
            tallEnough: button.getBoundingClientRect().height >= 44,
            copyMatches: copy.href === button.href && copy.textContent === button.href,
          } : { links: document.links.length }),
          readable: !!table.querySelector('h1')?.textContent && (!button || !!button.textContent) && !!(rows['Collect by'] || rows.Ends || rows.Confirmed),
        },
        // These values stay in memory. Never pass them to expect or test.step.
        destination: button?.href, rows, words: table.textContent ?? '',
      };
    });
  } finally {
    await page.close();
  }
}

type Expected = { id: string; deadline: string; kind: 'GIFT' | 'PASS' | 'ticket'; zone?: string };

async function checkMail(browser: Browser, rig: Rig, mail: Mail, expected: Expected) {
  const link = mail.links[0];
  const timeZone = expected.zone ?? 'UTC';
  const when = new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(new Date(expected.deadline));
  const reference = mailReference(expected.id);
  const field = expected.kind === 'ticket' ? 'Ends' : 'Collect by';
  const response = await fetch(rig.mailSink + '/api/messages/' + encodeURIComponent(mail.id));
  expect(response.status).toBe(200);
  const { text } = await response.json() as { text: string };
  const lines = text.split(/\r?\n/);
  expect(lines.includes(link), 'plain copy link').toBe(true);
  expect(lines.includes('Gift: 3 XLM'), 'plain amount').toBe(true);
  expect(lines.includes('Reference: ' + reference), 'plain reference').toBe(true);
  expect(lines.includes(field + ': ' + when) && lines.includes('Time zone: ' + timeZone), 'plain deadline').toBe(true);
  for (const width of [320, 390]) {
    const view = await inspect(browser, rig, mail, width);
    expect(view.facts, 'mail ' + cut(mail.id) + ' at ' + width).toEqual({
      width, overflow: false, clipped: 0, unreadable: 0, focused: true, tallEnough: true,
      copyMatches: true, readable: true,
    });
    expect(view.destination === link, 'button destination').toBe(true);
    expect(view.rows.Reference === reference, 'HTML reference').toBe(true);
    expect(view.rows[field] === when && view.rows['Time zone'] === timeZone, 'HTML deadline').toBe(true);
    expect(view.rows.Gift === '3 XLM', 'HTML amount').toBe(true);
  }
  if (expected.kind === 'ticket') return;
  expect(link.startsWith(rig.web + '/claim-pass/'), 'local pass link').toBe(true);
  const pass = await ok(guest.pass(rig, tokenOf(link)), 'open pass');
  expect(pass.kind === expected.kind && pass.status === 'ISSUED' && pass.amount === '3', 'same hold').toBe(true);
  expect('expiresAt' in pass && pass.expiresAt === expected.deadline, 'exact pass deadline').toBe(true);
  return { senderName: pass.senderName, note: pass.note };
}

const RECEIPT = /^Receipt: your gift/;

/**
 * Collects a gift or a spot and reads its receipt: one mail, which says what the ledger delivered, to which wallet, when
 * and in which transaction. It opens nothing, and says nothing that belongs to the gift's own mail.
 */
async function collectAndCheckReceipt(browser: Browser, rig: Rig, o: { api: StudioApi; projectId: string; link: string; to: string; id: string; zone?: string; from: string; notIn: string[] }) {
  const wallet = Keypair.random().publicKey();
  const began = Date.now();
  await ok(guest.redeemPass(rig, tokenOf(o.link), wallet), 'collect');
  const mail = await nextMail(rig, o.to, RECEIPT, undefined, 0);
  expect(mail.subject === 'Receipt: your gift from ' + o.from, 'it names who the gift is from').toBe(true);
  const [paid] = (await o.api.payouts(o.projectId)).filter((p) => p.destination === wallet);
  expect(paid.status, 'the receipt follows the confirmed payment').toBe('confirmed');
  expect(await balance(rig, wallet), 'and the money').toBe(toStroops('3'));

  const timeZone = o.zone ?? 'UTC';
  // The time of the payment itself, so real time, however far the rig's clock was moved. The page rounds down to a minute.
  const minutes = new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  });
  const possible = new Set<string>();
  for (let at = began - 60_000; at <= Date.parse(mail.receivedAt) + 60_000; at += 30_000) possible.add(minutes.format(new Date(at)));
  const wanted = {
    Delivered: '3 XLM', 'Sent to': wallet.slice(0, 4) + '…' + wallet.slice(-4), 'Time zone': timeZone,
    'Transaction hash': paid.txHash!, Reference: mailReference(o.id)!,
  };
  const { text, html } = await (await fetch(rig.mailSink + '/api/messages/' + encodeURIComponent(mail.id))).json() as { text: string; html: string };
  const lines = text.split(/\r?\n/);
  for (const [label, value] of Object.entries(wanted)) expect(lines.includes(label + ': ' + value), 'plain ' + label).toBe(true);
  expect(lines.some((line) => line.startsWith('Confirmed: ') && possible.has(line.slice(11))), 'plain time').toBe(true);
  // Only whether it is there: a failure must not print the mail.
  const secrets = { 'the whole wallet': wallet, 'an address': '@', 'a link': '://', 'the link to collect': tokenOf(o.link), ...Object.fromEntries(o.notIn.map((words, i) => ['private words ' + (i + 1), words])) };
  for (const width of [320, 390]) {
    const view = await inspect(browser, rig, mail, width);
    expect(view.facts, 'receipt ' + cut(mail.id) + ' at ' + width).toEqual({ width, overflow: false, clipped: 0, unreadable: 0, links: 0, readable: true });
    for (const [label, value] of Object.entries(wanted)) expect(view.rows[label] === value, 'HTML ' + label).toBe(true);
    expect(possible.has(view.rows.Confirmed ?? ''), 'HTML time').toBe(true);
    for (const [what, value] of Object.entries(secrets)) expect([text, view.words].some((words) => words.includes(value)), what + ' is not in the receipt').toBe(false);
  }
  expect(html.includes(tokenOf(o.link)) || o.notIn.some((words) => html.includes(words)), 'nor behind its words').toBe(false);
}

test('Studio mail fits a phone and still points to the same reservation', async ({ browser }) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'Local simulation only');
  if (!Number(process.env.RIG_PORT_OFFSET) || !rig.clockFile ||
      [rig.horizon, rig.web, rig.mailSink].some(url => new URL(url).hostname !== '127.0.0.1')) {
    throw new Error('Use a dedicated local sim with RIG_PORT_OFFSET');
  }
  const health = await (await fetch(rig.mailSink + '/health')).json() as { relay: { enabled: boolean } };
  expect(health.relay.enabled, 'capture only').toBe(false);
  resetClock(rig);
  try {
    await withClaimLinksRedacted(async () => {
      const { host } = await preparePeople(rig);
      const api = await StudioApi.signIn(rig, host);
      const fund = async (id: string) => {
        const { deposit } = await api.funding(id);
        if (!deposit || deposit.amountDueAtomic !== '30000000') throw new Error('Expected one 3 XLM deposit');
        const hash = await payWithMemo(rig, host, deposit.destination, '3', deposit.memo);
        await waitForTransaction(rig, hash);
        await ok(api.recordDeposit(id, hash), 'record deposit');
      };

      const maya = inbox('maya');
      const lee = inbox('lee');
      const { project } = await ok(api.raw<{ project: { id: string } }>('POST', '/api/qr/projects',
        { name: 'Gift for ' + maya, budget: '3', assetCode: 'XLM' }), 'create gift');
      await ok(api.raw('POST', '/api/recipients/bulk',
        { projectId: project.id, recipients: [{ name: 'Maya', email: maya, amount: '3' }] }), 'add recipient');
      const zone = 'America/Toronto';
      const signed = 'Jules <&> "שלום"';
      let lastLink = '';
      await ok(api.raw('POST', `/api/qr/projects/${project.id}/standard/prepare`,
        { senderName: signed, note: 'x'.repeat(480), timeZone: zone }), 'prepare gift');
      await fund(project.id);
      const sent = await ok(api.sendGifts(project.id, 48 * 60), 'send gift');
      const owner = await ok(api.raw<{ project: { recipients: { claimPassId: string }[] } }>(
        'GET', '/api/qr/projects/' + project.id), 'read issued gift');
      const gift = { kind: 'GIFT', id: owner.project.recipients[0].claimPassId, deadline: String(sent.expiresAt) } as const;
      const first = await test.step('gift', async () =>
        checkMail(browser, rig, await nextMail(rig, maya, /sent you a gift/), { ...gift, zone }));

      const eventName = 'Night <&> "שלום" ' + 'W'.repeat(70);
      const event = await createQrEventPaced(api, {
        name: eventName, startsInMs: -60_000, endsInMs: hour, poolSize: 1, amountXlm: 3,
      });
      await fund(event.projectId);
      await ok(api.activate(event.projectId), 'activate event');
      const detail = await ok(api.raw<{ project: { qrEvent: { id: string } } }>(
        'GET', '/api/qr/projects/' + event.projectId), 'read event');
      const [ticket] = event.tickets;
      await test.step('ticket invitation', async () => {
        await ok(api.raw('POST', `/api/qr/events/${detail.project.qrEvent.id}/invites`,
          { email: lee, codeId: ticket.id }), 'invite');
        const invite = await nextMail(rig, lee, /^You are invited/);
        expect(invite.links[0] === ticket.url, 'same ticket').toBe(true);
        await checkMail(browser, rig, invite, { kind: 'ticket', id: ticket.id, deadline: event.endAt.toISOString() });
      });

      const issued = await ok(api.raw<{ passId: string; expiresAt: string }>('POST', '/api/qr/passes/issue',
        { email: lee, projectId: event.projectId, code: ticket.code }), 'save spot');
      const spot = { kind: 'PASS', id: issued.passId, deadline: issued.expiresAt } as const;
      const original = await nextMail(rig, lee, /^Your spot is saved/);
      await test.step('saved spot', () => checkMail(browser, rig, original, spot));
      await test.step('resend the saved spot', async () => {
        // There is no resend control on the page. The host's session can ask for it, for a saved spot only.
        const resend = await ok(api.raw('POST', `/api/qr/projects/${event.projectId}/claim-passes/${issued.passId}/resend`), 'resend spot');
        expect(resend.expiresAt === spot.deadline, 'deadline unchanged').toBe(true);
        const replacement = await nextMail(rig, lee, /^Your spot is saved/, original);
        expect(replacement.links[0] !== original.links[0], 'rotated link').toBe(true);
        expect((await guest.pass(rig, tokenOf(original.links[0]))).status, 'old link retired').toBe(404);
        await checkMail(browser, rig, replacement, spot);
      });

      // moveClockPast adds to the offset. Each target is absolute.
      moveClockPast(rig, event.endAt);
      await test.step('spot opens', async () =>
        checkMail(browser, rig, await nextMail(rig, lee, /^Redemption Now Open/), spot));
      resetClock(rig);
      moveClockPast(rig, new Date(Date.parse(gift.deadline) - 23 * hour));
      await test.step('last day of the gift', async () => {
        const reminder = await nextMail(rig, maya, /^Last day to collect/);
        // The scheduler uses the event zone (UTC for a DIRECT ledger).
        const again = await checkMail(browser, rig, reminder, gift);
        expect(!!first && !!again && again.senderName === first.senderName && again.note === first.note,
          'same personal gift').toBe(true);
        lastLink = reminder.links[0];
      });
      expect((await listMail(rig, { to: maya, subject: RECEIPT })).length, 'no receipt before the gift is collected').toBe(0);
      await test.step('receipt of the gift', () => collectAndCheckReceipt(browser, rig, {
        api, projectId: project.id, link: lastLink, to: maya, id: gift.id, zone, from: signed, notIn: ['xxxx', maya],
      }));
      resetClock(rig);
      moveClockPast(rig, new Date(Date.parse(spot.deadline) - 23 * hour));
      await test.step('last day of the spot', async () => {
        const reminder = await nextMail(rig, lee, /^Last Day to Redeem/);
        await checkMail(browser, rig, reminder, spot);
        lastLink = reminder.links[0];
      });
      await test.step('receipt of the spot', () => collectAndCheckReceipt(browser, rig, {
        api, projectId: event.projectId, link: lastLink, to: lee, id: spot.id, from: eventName, notIn: [ticket.code, lee],
      }));
      // Two more looks of the scheduler, which looks for payments without a receipt every five seconds.
      await new Promise((done) => setTimeout(done, 12_000));
      for (const to of [maya, lee]) expect((await listMail(rig, { to, subject: RECEIPT })).length, 'one receipt, and never a second').toBe(1);
    });
  } finally {
    resetClock(rig);
  }
});
