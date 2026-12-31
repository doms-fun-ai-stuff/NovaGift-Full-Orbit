import { readFileSync } from 'node:fs';
import { expect, test, type Download, type Page } from '@playwright/test';
import { StudioApi } from '../support/api';
import { downloadTicketPng, hostBrowser, sendInvite } from '../support/browser';
import { waitForOneMail } from '../support/mail';
import { decodeQrPng } from '../support/qr';
import { loadRig } from '../support/rig';
import { createQrEventPaced, cut, expectApiHealthy, pngFacts, preparePeople, recordDialogs, redactUrl, ticketFacts } from '../support/rehearsal-kit';

/**
 * Gap row 6, delivery: every individual QR download is a real image that decodes
 * to its own ticket, "Download all" gives one image per ticket, an emailed invite
 * is a true event invite for the ticket it names, and the event poster is checked
 * to carry no ticket while its Download PNG gives a real image of the poster.
 * Images are always decoded from the downloaded file.
 */

const saveDownload = async (download: Download, path: string) => {
  await download.saveAs(path);
  return path;
};

async function openEvent(page: Page, projectId: string) {
  await page.goto(`/studio/projects/${projectId}`);
  await expect(page.getByTestId('ticket-row')).toHaveCount(3);
  return page.getByTestId('ticket-row').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-code') ?? ''));
}

test.describe('Delivery (gap row 6)', () => {
  test.describe.configure({ mode: 'serial' });
  let projectId = '';
  let eventName = '';
  let api: StudioApi;
  let people: Awaited<ReturnType<typeof preparePeople>>;

  test.beforeAll(async () => {
    const rig = loadRig();
    people = await preparePeople(rig, { freshGuestB: false });
    api = await StudioApi.signIn(rig, people.host);
    eventName = `Delivery Night ${Date.now().toString(36)}`;
    ({ projectId } = await createQrEventPaced(api, { name: eventName, poolSize: 3, amountXlm: 1, startsInMs: -60_000, endsInMs: 60 * 60_000 }));
  });

  test('each PNG button and Download all give real images of distinct tickets; an invite carries the ticket it names', async ({ browser }, testInfo) => {
    const rig = loadRig();
    const studio = await hostBrowser(browser, rig, people.host);
    const dialogs: Array<{ type: string; message: string }> = [];
    recordDialogs(studio.page, dialogs);
    try {
      const codes = await openEvent(studio.page, projectId);
      const one: string[] = [];
      for (const [i, code] of codes.entries()) {
        const path = testInfo.outputPath(`ticket-${i + 1}.png`);
        await downloadTicketPng(studio.page, code, path);
        expect(pngFacts(path).signature).toBe(true);
        one.push(decodeQrPng(path));
      }
      expect(one.map((u) => ticketFacts(u).code === codes[one.indexOf(u)]), 'each PNG carries its own row\'s ticket').toEqual([true, true, true]);
      expect(new Set(one).size).toBe(3);
      expect(one.every((u) => ticketFacts(u).route === '/qr-claim' && ticketFacts(u).origin === new URL(rig.web).origin)).toBe(true);

      // Download all: one file per ticket, spaced out by the page.
      const all: string[] = [];
      const collected = new Promise<void>((done) => {
        studio.page.on('download', async (d) => {
          all.push(decodeQrPng(await saveDownload(d, testInfo.outputPath(`all-${all.length + 1}-${Date.now()}.png`))));
          if (all.length === 3) done();
        });
      });
      await studio.page.getByTestId('qr-download-all').click();
      await Promise.race([collected, studio.page.waitForTimeout(20_000)]);
      testInfo.annotations.push({ type: 'download all', description: `${all.length} files: ${all.map(redactUrl).join(', ')}` });
      expect(all.length).toBe(3);
      expect(new Set(all).size === 3 && all.every((u) => one.includes(u)), 'Download all gives the same three tickets').toBe(true);

      // A true event invite: ticket 2, emailed from the Studio form, links to ticket 2 and names the event.
      const tickets = await api.tickets(projectId);
      const second = tickets.find((t) => t.code === codes[1])!;
      const to = `invitee-${Date.now().toString(36)}@inbox.test`;
      const since = new Date();
      // Its PNG was downloaded above and given to nobody: the form offers it only after the host says so.
      await sendInvite(studio.page, second.id, to, { alreadyExported: true });
      const invite = await waitForOneMail(rig, { to, since });
      const links = invite.links.filter((l) => l.includes('/qr-claim'));
      testInfo.annotations.push({ type: 'invite', description: `subject "${invite.subject}", claim links: ${links.map(redactUrl).join(', ')}` });
      expect(invite.subject).toContain(eventName);
      expect(links.length).toBeGreaterThan(0);
      expect(links.every((l) => l === one[1]), 'the invite links to the ticket it names, decoded from its own PNG').toBe(true);
      expect(dialogs).toEqual([]);
    } finally {
      await studio.context.close();
    }
  });

  // What the poster shows and what its button gives, recorded once; the two tests below assert on these facts.
  const poster = {
    visible: false, clicked: false, button: '', alert: '', downloaded: false,
    png: null as null | { bytes: number; signature: boolean; width: number; height: number },
    downloadQr: '', downloadBytesHold: [] as string[],
    ticketCodes: [] as string[], namePrinted: false, drawings: -1, ticketsInMarkup: [] as string[], guestLine: '', downloadTickets: [] as string[],
  };

  test('poster: what it shows and what its Download PNG button gives', async ({ browser }, testInfo) => {
    const rig = loadRig();
    const studio = await hostBrowser(browser, rig, people.host);
    try {
      poster.ticketCodes = await openEvent(studio.page, projectId);
      const card = studio.page.getByTestId('event-poster');
      await expect(card).toBeVisible();
      poster.visible = true;
      const button = studio.page.getByRole('button', { name: 'Download PNG' });
      await expect(button).toBeEnabled();
      const downloaded = studio.page.waitForEvent('download', { timeout: 20_000 }).then(async (download) => {
        poster.downloaded = true;
        // The poster file is read from its own bytes like every ticket image: is it a PNG, and does it hide a ticket?
        const path = await saveDownload(download, testInfo.outputPath('poster-download.png'));
        poster.png = pngFacts(path);
        const raw = readFileSync(path).toString('latin1');
        poster.downloadBytesHold = [...poster.ticketCodes.filter((code) => raw.includes(code)).map(cut), ...(/qr-claim|claim-pass|code=/i.test(raw) ? ['a claim link'] : [])];
        try {
          const decoded = decodeQrPng(path);
          poster.downloadQr = redactUrl(decoded);
          poster.downloadTickets = [decoded].filter((text) => /qr-claim|claim-pass|code=/i.test(text) || poster.ticketCodes.some((code) => text.includes(code))).map(redactUrl);
        } catch {
          poster.downloadQr = ''; // no QR code in the file
          poster.downloadTickets = [];
        }
        return 'downloads a PNG';
      }).catch(() => '');
      await button.click();
      poster.clicked = true;
      const alert = studio.page.getByRole('alert').filter({ hasText: 'poster' });
      const failed = alert.waitFor({ timeout: 20_000 }).then(() => 'shows "Could not create the poster image"').catch(() => '');
      poster.button = (await Promise.race([downloaded, failed])) || 'NOTHING HAPPENED';
      poster.alert = (await alert.allTextContents()).join(' ').trim();
      // Everything on and behind the poster: anything a phone could scan, and its whole markup (text, alt text, data attributes).
      const panel = card.locator('xpath=..');
      poster.drawings = await panel.locator('img, canvas, svg, picture, object, embed, iframe, a, [style*="url("]').count();
      const markup = await panel.evaluate((element) => element.outerHTML);
      poster.namePrinted = markup.includes(eventName);
      poster.ticketsInMarkup = [...poster.ticketCodes.filter((code) => markup.includes(code)).map(cut), ...(/qr-claim|claim-pass|code=/i.test(markup) ? ['a claim link'] : [])];
      poster.guestLine = (await studio.page.getByTestId('poster-guest-line').innerText()).trim();
      testInfo.annotations.push({
        type: 'poster',
        description: `button: ${poster.button}; image: ${poster.png ? `${poster.png.width}x${poster.png.height}, ${poster.png.bytes} bytes` : 'none'}; images or drawings on the poster: ${poster.drawings}; tickets or claim links in its markup: ${poster.ticketsInMarkup.length}; guest line: "${poster.guestLine}"`,
      });
    } finally {
      await studio.context.close();
    }
  });

  test('the poster\'s Download PNG button gives a real PNG of the poster, with no ticket code or link in it', async () => {
    // EventPoster.tsx draws the poster's own text on a plain canvas (it once failed in html2canvas on the page's colours).
    await expectApiHealthy(loadRig());
    expect(poster.visible, 'the poster was on the page').toBe(true);
    expect(poster.clicked, 'the Download PNG button was clicked').toBe(true);
    expect(poster.button, 'what the button did').toBe('downloads a PNG');
    expect(poster.alert, 'no error message').toBe('');
    expect(poster.png?.signature, 'the file is a real PNG').toBe(true);
    expect(poster.png?.width, 'drawn at twice the poster card\'s width').toBe(680);
    expect(poster.png?.height ?? 0, 'tall enough for the four lines').toBeGreaterThan(200);
    expect(poster.downloadQr, 'no QR code in the image').toBe('');
    expect(poster.downloadBytesHold, 'no ticket code or claim link in the file\'s bytes').toEqual([]);
  });

  test('the event poster carries no ticket: no QR code, claim link or ticket code on or behind it', async () => {
    // Every ticket is one guest's gift. The poster used to draw ticket 1's personal claim link, so whoever
    // scanned a printed poster first took ticket 1, which may already have been emailed to its invitee.
    await expectApiHealthy(loadRig());
    expect(poster.ticketCodes.length, 'the event\'s three tickets were read').toBe(3);
    expect(poster.namePrinted, 'the poster read is this event\'s').toBe(true);
    expect(poster.drawings, 'images or drawings on the poster (a phone could scan one)').toBe(0);
    expect(poster.ticketsInMarkup, 'tickets or claim links in the poster\'s markup').toEqual([]);
    expect(poster.downloadTickets, 'tickets or claim links in a downloaded poster file').toEqual([]);
    expect(poster.guestLine, 'the poster tells guests how they get their gift').toBe('Scan the personal ticket your host emails or hands you to claim your 1 XLM.');
  });
});
