import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { pressNecessaryOnly } from '../../scripts/rehearsal/lib/privacy-notice.mjs';
import { StudioApi } from './support/api';
import { guestBrowser } from './support/browser';
import { waitForOneMail } from './support/mail';
import { loadRig, type Rig } from './support/rig';

const GATE = '/api/tickets/gate/';
const events = '/api/tickets/events';
const button = (page: Page, name: RegExp) => page.getByRole('button', { name });
type Summary = {
  event: { registered: number; checkedIn: number };
  recent: { gate: string; method: 'QR' | 'MANUAL'; name: string; attemptId: string }[];
};
type Setup = { setup: string; device: { id: string } };
type CameraSource = 'live' | 'denied' | 'stalled';
type Camera = {
  show: (pixels?: string) => Promise<void>;
  endTrack: () => void;
  restore: () => void;
  frames: number;
  opens: number;
  readySignals: number;
  pulses: number;
  admits: number;
};
declare global {
  interface Window {
    staffTestCamera: Camera;
  }
}

// Only the camera input is synthetic. The real guest page supplies the image,
// the real scanner decodes the video, and the real API decides each admission.
// Hold the image across many frames and remove it without replacing the stream.
function installCamera(source: CameraSource) {
  if (!navigator.mediaDevices) return;
  const frame = document.createElement('canvas');
  frame.width = 1280;
  frame.height = 720;
  const ctx = frame.getContext('2d')!;
  let qr: HTMLImageElement | null = null;
  let track: MediaStreamTrack | undefined;
  // A real, live video track whose canvas never paints a new frame. Hold the
  // canvas for the life of the tab so garbage collection cannot end the track.
  const silent = document.createElement('canvas');
  silent.width = frame.width;
  silent.height = frame.height;
  silent.getContext('2d');
  const camera: Camera = {
    frames: 0, opens: 0, readySignals: 0, pulses: 0, admits: 0,
    endTrack() {
      if (!track || track.readyState !== 'live') throw Error('Expected an active camera track');
      // Calling stop() alone does not dispatch the hardware interruption event.
      track.stop();
      track.dispatchEvent(new Event('ended'));
    },
    restore() { source = 'live'; },
    async show(pixels) {
      if (!pixels) { qr = null; return; }
      const image = new Image();
      image.src = 'data:image/png;base64,' + pixels;
      await image.decode();
      qr = image;
    },
  };
  window.staffTestCamera = camera;
  window.setInterval(() => {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, frame.width, frame.height);
    ctx.imageSmoothingEnabled = false;
    if (qr) ctx.drawImage(qr, 400, 120, 480, 480);
    camera.frames++;
  }, 66);
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
    value: async () => {
      if (source === 'denied') throw new DOMException('Camera access denied', 'NotAllowedError');
      camera.opens++;
      const stream = source === 'stalled' ? silent.captureStream(0) : frame.captureStream(15);
      track = stream.getVideoTracks()[0];
      return stream;
    },
  });
  Object.defineProperty(navigator, 'vibrate', {
    value: (duration: number | number[]) => {
      if ([duration].flat().some(n => n > 0)) camera.pulses++;
      return true;
    },
  });
  // Record transient as well as persistent approval signals, including false
  // positives that would be gone before an assertion could inspect the screen.
  let green = false;
  let ready = false;
  new MutationObserver(() => {
    const scanning = [...document.querySelectorAll('[data-testid="door-status"], [role="status"]')].some(el =>
      /^ready to scan[.]?$/i.test(el.textContent?.trim() || ''),
    );
    if (scanning && !ready) camera.readySignals++;
    ready = scanning;
    const showing = [...document.querySelectorAll('body *')].some(el =>
      !el.closest('button') && el.textContent?.trim().toUpperCase() === 'ADMIT' && el.getClientRects().length > 0,
    );
    if (!green && showing) camera.admits++;
    green = showing;
  }).observe(document, { subtree: true, characterData: true, childList: true, attributes: true });
}

async function present(page: Page, pixels?: string) {
  await page.evaluate(data => window.staffTestCamera.show(data), pixels);
}
async function feedback(page: Page) {
  return page.evaluate(() => {
    const { pulses, admits } = window.staffTestCamera;
    return { pulses, admits };
  });
}
async function noApproval(page: Page) {
  expect(await feedback(page)).toEqual({ pulses: 0, admits: 0 });
}
async function admit(page: Page, name: string) {
  await expect(page.getByText(/^admit$/i)).toBeVisible();
  await expect(page.getByTestId('door-result-name')).toHaveText(name);
  await expect.poll(async () => (await feedback(page)).admits).toBe(1);
  expect((await feedback(page)).pulses).toBe(1);
}

// No staff member inherits the owner's cookie, wallet or storage. Keep captured
// links and ticket images in memory only, outside locators and test attachments.
async function phone(browser: Browser, rig: Rig) {
  const handset = await guestBrowser(browser, rig, true);
  await handset.context.route('**/*', route =>
    new URL(route.request().url()).origin === rig.web ? route.continue() : route.abort(),
  );
  return handset;
}
async function getPass(browser: Browser, rig: Rig, to: string) {
  const mail = await waitForOneMail(rig, { to });
  const link = mail.links.find(url => url.startsWith(rig.web + '/ticket?') && url.includes('#'));
  if (!link) throw new Error('Captured invitation has no private ticket link');
  const { context, page } = await phone(browser, rig);
  try {
    await page.evaluate(url => location.assign(url), link);
    await button(page, /^open my invitation$/i).click();
    const image = page.getByRole('img', { name: /qr|entry code/i });
    await expect(image).toBeVisible();
    return (await image.screenshot({ animations: 'disabled' })).toString('base64');
  } finally {
    await context.close();
  }
}

async function prepare(browser: Browser, identityCheck: boolean) {
  const rig = loadRig();
  if (rig.mode !== 'sim' || process.env.RIG_PORT_OFFSET !== '6370' ||
      rig.web !== 'http://127.0.0.1:31543' || rig.mailSink !== 'http://127.0.0.1:30395') {
    throw new Error('The staff journey requires the isolated Event Mode simulator');
  }
  const owner = await StudioApi.signIn(rig, Keypair.random());
  const at = (minutes: number) => new Date(Date.now() + minutes * 60000).toISOString();
  const created = await owner.raw<{ event: { id: string } }>('POST', events, {
    name: 'After Hours Toronto', venue: 'Harbourfront Centre', timeZone: 'America/Toronto',
    requestId: randomUUID(), capacity: 2, identityCheck, startsAt: at(-30), rsvpUntil: at(60), endsAt: at(120),
  });
  expect([200, 201]).toContain(created.status);
  const path = events + '/' + created.body.event.id;
  const names = ['Maya Chen', 'Alex Patel'];
  const rows = names.map(name => ({ name, email: 'staff-' + randomUUID() + '@inbox.test' }));
  const sent = await owner.raw<{ created: number }>('POST', path + '/invite', { rows, confirmed: true, preview: false });
  expect(sent.body.created).toBe(2);
  const summary = async () => {
    const result = await owner.raw<Summary>('GET', path + '/summary');
    expect(result.status).toBe(200);
    return result.body;
  };
  const cancelTicket = async (n: number) => {
    const roster = await owner.raw<{ guests: { id: string; name: string }[] }>('GET', path);
    const guest = roster.body.guests.find(g => g.name === names[n]);
    if (!guest) throw Error('Guest missing before cancellation');
    const result = await owner.raw<{ok:boolean}>('POST', path + '/guests/' + guest.id + '/cancel', {});
    expect(result.body.ok).toBe(true);
  };
  const devices: BrowserContext[] = [];
  const grants = new Set<string>();
  const pair = async (gate: string, source: CameraSource = 'live') => {
    const grant = await owner.raw<Setup>('POST', path + '/devices', { gate, operator: 'Taylor' });
    expect([200, 201]).toContain(grant.status);
    grants.add(grant.body.device.id);
    const { page, context } = await phone(browser, rig);
    devices.push(context);
    if (source === 'denied') {
      // Without a camera the name search covers the page, the privacy notice with it, at once: this phone has answered it before.
      await page.goto(rig.web + '/ticket');
      await pressNecessaryOnly(page);
    }
    const scans: string[] = [];
    const recoveries: string[] = [];
    let offScope = 0;
    page.on('request', request => {
      const endpoint = new URL(request.url()).pathname;
      if (endpoint === GATE + 'scan') scans.push(request.postDataJSON().attemptId);
      if (endpoint === GATE + 'recover') recoveries.push(request.postDataJSON().attemptId);
      if (endpoint.startsWith('/auth/') || /^\/api\/(?:tickets\/events|wallet|qr|gift|outbox|aura|envelope)/.test(endpoint)) offScope++;
    });
    await page.addInitScript(installCamera, source);
    await page.setViewportSize({ width: source === 'denied' ? 320 : 390, height: 844 });
    const paired = page.waitForResponse(r => new URL(r.url()).pathname === GATE + 'pair');
    await page.evaluate(url => location.assign(url), rig.web + '/door#' + grant.body.setup);
    expect((await paired).ok()).toBe(true);
    await expect(page.getByText(gate, { exact: false }).first()).toBeVisible();
    await expect.poll(() => new URL(page.url()).hash.length).toBe(0);
    if (source === 'denied') {
      await expect(page.getByTestId('door-camera-note')).toContainText(/camera access is blocked/i);
    } else if (source === 'live') {
      await expect(page.getByTestId('door-status')).toHaveText('Ready to scan');
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(offScope, 'no wallet or owner requests during staff onboarding').toBe(0);
    const revoke = async () => {
      const result = await owner.raw<{ ok: boolean }>('POST', path + '/devices/' + grant.body.device.id + '/revoke', {});
      expect(result.body.ok).toBe(true);
    };
    return { page, context, scans, recoveries, revoke, offScope: () => offScope };
  };
  return { pair, summary, cancelTicket, names, pass: (n: number) => getPass(browser, rig, rows[n].email),
    async close() {
      try {
        const results = await Promise.allSettled([...grants].map(id =>
          owner.raw('POST', path + '/devices/' + id + '/revoke', {})));
        expect(results.every(r => r.status === 'fulfilled' && r.value.status === 200)).toBe(true);
      } finally {
        try {
          expect((await owner.raw('POST', path + '/close', {})).status).toBe(200);
        } finally {
          await Promise.all(devices.map(device => device.close()));
        }
      }
    } };
}

test('Staff · identity mismatch, confirmation, held frame and duplicate at another door', async ({ browser }) => {
  const event = await prepare(browser, true);
  try {
    const pass = await event.pass(0);
    const east = await event.pair('East door');
    const { page } = east;
    const match = button(page, /yes, the name matches/i);
    await present(page, pass);
    await expect(match).toBeVisible();
    await expect(page.getByText(event.names[0], { exact: true }).first()).toBeVisible();
    await noApproval(page);
    expect((await event.summary()).event.checkedIn).toBe(0);
    await present(page);
    await button(page, /doesn.t match/i).click();
    await noApproval(page);
    expect((await event.summary()).recent).toHaveLength(0);

    await expect(page.getByTestId('door-result-title')).toHaveText(/name doesn.t match/i);
    await button(page, /^scan next$/i).click();
    await expect(page.getByTestId('door-status')).toHaveText('Ready to scan');
    await page.waitForTimeout(850);
    await present(page, pass);
    await expect(match).toBeVisible();
    await noApproval(page);
    await match.click();
    await admit(page, event.names[0]);
    expect(east.scans).toHaveLength(3);
    expect(east.scans[1] === east.scans[2] && east.scans[0] !== east.scans[1]).toBe(true);

    // Keep presenting the same ticket even past the feedback timeout.
    const frame = await page.evaluate(() => window.staffTestCamera.frames);
    await expect.poll(() => page.evaluate(() => window.staffTestCamera.frames)).toBeGreaterThan(frame + 36);
    await expect(page.getByText(/^admit$/i)).toHaveCount(0);
    expect(east.scans).toHaveLength(3);
    expect((await feedback(page)).admits).toBe(1);
    expect((await feedback(page)).pulses).toBeLessThanOrEqual(1);
    await present(page);

    const west = await event.pair('West door');
    await present(west.page, pass);
    await expect(west.page.getByText(/hold · already in/i).first()).toBeVisible();
    await expect(west.page.getByText(/East door/).first()).toBeVisible();
    await noApproval(west.page);
    expect((await event.summary()).recent).toMatchObject([{ gate: 'East door', name: event.names[0], method: 'QR' }]);
    expect(east.offScope() + west.offScope()).toBe(0);
  } finally {
    await event.close();
  }
});

test('Staff · permission denied, scoped lookup, identity check and replacement phone', async ({ browser }) => {
  const event = await prepare(browser, true);
  try {
    const first = await event.pair('North door', 'denied');
    const { page } = first;
    const search = page.getByRole('searchbox').or(page.getByRole('textbox', { name: /name|search/i }));
    await search.fill('Alex');
    await expect(page.getByText(event.names[1], { exact: true }).first()).toBeVisible();
    expect(await page.evaluate(() => document.body.innerText.includes('@inbox.test'))).toBe(false);
    await page.getByRole('button', { name: /Alex Patel/ }).click();
    await button(page, /yes, continue to id check/i).click();
    await expect(button(page, /yes, the name matches/i)).toBeVisible();
    await noApproval(page);
    expect((await event.summary()).event.checkedIn).toBe(0);

    await first.revoke();
    await button(page, /yes, the name matches/i).click();
    await expect(page.getByText(/access ended|revoked|pair again/i).first()).toBeVisible();
    await noApproval(page);
    await expect(page.getByText(event.names[1], { exact: true })).toHaveCount(0);
    expect((await event.summary()).event.checkedIn).toBe(0);

    const spare = await event.pair('North door', 'denied');
    await spare.page.getByRole('searchbox').or(spare.page.getByRole('textbox', { name: /name|search/i })).fill('Alex');
    await spare.page.getByRole('button', { name: /Alex Patel/ }).click();
    await button(spare.page, /yes, continue to id check/i).click();
    await noApproval(spare.page);
    await button(spare.page, /yes, the name matches/i).click();
    await admit(spare.page, event.names[1]);
    expect((await event.summary()).recent).toMatchObject([{ name: event.names[1], gate: 'North door', method: 'MANUAL' }]);
    expect(first.offScope() + spare.offScope()).toBe(0);
  } finally {
    await event.close();
  }
});

test('Staff · offline pause, lost success, recovery after reload and fresh admission', async ({ browser }) => {
  const event = await prepare(browser, false);
  try {
    const firstPass = await event.pass(0);
    const nextPass = await event.pass(1);
    const door = await event.pair('South door');
    const { page, context } = door;

    await context.setOffline(true);
    await expect(page.getByText(/offline|connection lost/i).first()).toBeVisible();
    await present(page, firstPass);
    const frame = await page.evaluate(() => window.staffTestCamera.frames);
    await expect.poll(() => page.evaluate(() => window.staffTestCamera.frames)).toBeGreaterThan(frame + 10);
    await noApproval(page);
    expect(door.scans).toHaveLength(0);
    expect((await event.summary()).event.checkedIn).toBe(0);
    // Leave the ticket in the frame while the network comes back. A healthy
    // connection alone must not reopen this lane or approve the waiting guest.
    const status = () => page.waitForResponse(r => new URL(r.url()).pathname === GATE + 'status');
    const restarted = status();
    await context.setOffline(false);
    expect((await restarted).ok()).toBe(true);
    const resume = button(page, /^resume scanning$/i);
    await expect(resume).toBeVisible();
    await expect(page.getByTestId('door-paused')).toContainText(/connection restored/i);
    await expect(page.getByTestId('door-status')).toHaveText('Scanning paused');
    await expect(page.getByTestId('door-open-lookup')).toBeDisabled();
    const restoredFrame = await page.evaluate(() => window.staffTestCamera.frames);
    await expect.poll(() => page.evaluate(() => window.staffTestCamera.frames)).toBeGreaterThan(restoredFrame + 12);
    expect(door.scans, 'an in-frame ticket cannot auto-admit on reconnect').toHaveLength(0);
    await noApproval(page);
    expect((await event.summary()).event.checkedIn).toBe(0);

    // A reload cannot clear the operator's pause. Resume explicitly and verify
    // that the phone rechecks access with the server before reading a new QR.
    await present(page);
    await page.reload();
    await expect(resume).toBeVisible();
    await expect(page.getByTestId('door-status')).toHaveText('Scanning paused');
    const authorized = status();
    await resume.click();
    expect((await authorized).ok()).toBe(true);
    await expect(page.getByTestId('door-status')).toHaveText('Ready to scan');
    await expect(page.locator('video').first()).toBeVisible();
    expect(door.scans, 'no replay after reconnect').toHaveLength(0);

    let committed = false;
    // The server receives the scan exactly once. Only the reply disappears.
    await page.route('**' + GATE + 'scan', async route => {
      const response = await route.fetch();
      committed = response.ok() && (await response.json()).outcome === 'ADMITTED';
      await route.abort('failed');
    }, { times: 1 });
    await page.route('**' + GATE + 'recover', route => route.abort('failed'));
    await present(page, firstPass);
    await expect(page.getByText(/result is unknown/i).first()).toBeVisible();
    expect(committed, 'loss happened after the admission was committed').toBe(true);
    await noApproval(page);
    expect(door.scans).toHaveLength(1);
    expect((await event.summary()).event.checkedIn).toBe(1);
    await present(page, nextPass);
    await noApproval(page);
    expect(door.scans).toHaveLength(1);
    await present(page);
    await page.unroute('**' + GATE + 'recover');
    await page.reload();
    await expect(page.getByTestId('door-result-title')).toHaveText(/entry already recorded/i);
    expect(door.recoveries.length > 0 && door.recoveries.every(id => id === door.scans[0])).toBe(true);
    expect(door.scans, 'recovery must never repeat the scan').toHaveLength(1);
    await noApproval(page);
    expect((await event.summary()).event.checkedIn).toBe(1);

    await button(page, /^scan next$/i).click();
    await present(page, nextPass);
    await admit(page, event.names[1]);
    expect(door.scans).toHaveLength(2);
    const result = await event.summary();
    expect(result.event.checkedIn).toBe(2);
    expect(new Set(result.recent.map(entry => entry.attemptId)).size).toBe(2);
    expect(door.offScope()).toBe(0);
  } finally {
    await event.close();
  }
});

test('Staff · a late committed reply after device access ends cannot authorize passage', async ({ browser }) => {
  const event = await prepare(browser, false);
  let release = () => {};
  const hold = new Promise<void>(resolve => { release = resolve; });
  try {
    const pass = await event.pass(0);
    const door = await event.pair('East door');
    const { page } = door;
    let committed = false;
    await page.route('**' + GATE + 'scan', async route => {
      const response = await route.fetch();
      committed = response.ok() && (await response.json()).outcome === 'ADMITTED';
      await hold;
      await route.fulfill({ response });
    }, { times: 1 });
    await present(page, pass);
    await expect.poll(() => committed).toBe(true);
    await expect(page.getByTestId('door-checking')).toBeVisible();
    await door.revoke();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByRole('heading', { name: 'Door access ended' })).toBeVisible();
    const delayed = page.waitForResponse(response => new URL(response.url()).pathname === GATE + 'scan');
    release();
    await delayed;
    await page.waitForTimeout(400);
    await noApproval(page);
    await expect(page.getByTestId('door-result-name')).toHaveCount(0);
    expect((await event.summary()).event.checkedIn).toBe(1);
    expect(door.scans).toHaveLength(1);
  } finally {
    release();
    await event.close();
  }
});

test('Staff · offline stops an outstanding identity decision before confirmation', async ({ browser }) => {
  const event = await prepare(browser, true);
  try {
    const pass = await event.pass(0);
    const door = await event.pair('North door');
    const { page, context } = door;
    await present(page, pass);
    await expect(page.getByTestId('door-identity')).toBeVisible();
    await present(page);
    await context.setOffline(true);
    await expect(page.getByTestId('door-paused')).toContainText(/STOP.*offline/i);
    await expect(page.getByTestId('door-identity-match').and(page.locator(':enabled'))).toHaveCount(0, { timeout: 1200 });
    expect(await page.evaluate(() => {
      const el = document.querySelector('[data-testid="door-paused"]')!;
      const r = el.getBoundingClientRect();
      const front = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
      return el.contains(front) ? 'stop' : (front?.closest('[data-testid]')?.getAttribute('data-testid') || 'covered');
    }), 'the STOP message is not obscured by a decision sheet').toBe('stop');
    await noApproval(page);
    expect(door.scans).toHaveLength(1);
    expect((await event.summary()).event.checkedIn).toBe(0);
  } finally {
    await event.close();
  }
});

test('Staff · a cancelled ticket cannot be confirmed from an old identity prompt', async ({ browser }) => {
  const event = await prepare(browser, true);
  try {
    const pass = await event.pass(0);
    const door = await event.pair('South door');
    const { page } = door;
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 320, height: 667 });
    await present(page, pass);
    await expect(page.getByTestId('door-identity-name')).toHaveText(event.names[0]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await event.cancelTicket(0);
    await button(page, /yes, the name matches/i).click();
    await expect(page.getByTestId('door-result-title')).toHaveText('DO NOT ADMIT');
    await expect(page.getByTestId('door-result')).toHaveAttribute('data-tone', 'deny');
    await noApproval(page);
    const summary = await event.summary();
    expect(summary.event.checkedIn).toBe(0);
    expect(summary.event.registered).toBe(1);
    expect(summary.recent).toHaveLength(0);
  } finally {
    await event.close();
  }
});

test('Staff · background and foreground during a pending scan require a fresh status and a non-green recovery', async ({ browser }) => {
  const event = await prepare(browser, false);
  let release = () => {};
  const hold = new Promise<void>(resolve => { release = resolve; });
  try {
    const pass = await event.pass(0);
    const door = await event.pair('West door');
    const { page } = door;
    let committed = false;
    await page.route('**' + GATE + 'scan', async route => {
      const response = await route.fetch();
      committed = response.ok() && (await response.json()).outcome === 'ADMITTED';
      await hold;
      await route.fulfill({ response });
    }, { times: 1 });
    await present(page, pass);
    await expect.poll(() => committed).toBe(true);
    await expect(page.getByTestId('door-checking')).toBeVisible();
    // Headless tabs stay visible. Simulate the OS visibility events only.
    // The actual posting, disconnect logic and server recovery are unchanged.
    const visibility = (state: 'hidden' | 'visible') => page.evaluate(value => {
      Object.defineProperty(document, 'visibilityState', { value, configurable: true });
      Object.defineProperty(document, 'hidden', { value: value === 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
    await visibility('hidden');
    await present(page);
    await expect(page.getByTestId('door-unresolved')).toBeVisible();
    await expect(page.getByText(event.names[0], { exact: true })).toHaveCount(0);
    await noApproval(page);
    const revalidated = page.waitForResponse(response => new URL(response.url()).pathname === GATE + 'status');
    const delayed = page.waitForResponse(response => new URL(response.url()).pathname === GATE + 'scan');
    await visibility('visible');
    release();
    await delayed;
    expect((await revalidated).ok()).toBe(true);
    await expect(page.getByTestId('door-result-title')).toHaveText(/entry already recorded/i);
    await expect(page.getByTestId('door-result')).toHaveAttribute('data-tone', 'hold');
    await noApproval(page);
    expect(door.scans).toHaveLength(1);
    expect(door.recoveries.length > 0 && door.recoveries.every(id => id === door.scans[0])).toBe(true);
    expect((await event.summary()).event.checkedIn).toBe(1);
  } finally {
    release();
    await event.close();
  }
});


for (const fault of ['ended', 'stalled'] as const) {
  test('Staff · ' + fault + ' video track requires a safe fallback and deliberate camera retry', async ({ browser }) => {
    const event = await prepare(browser, false);
    try {
      const pass = await event.pass(0);
      const door = await event.pair('West door', fault === 'ended' ? 'live' : 'stalled');
      const { page } = door;
      const signals = () => page.evaluate(() => window.staffTestCamera.readySignals);
      const opens = () => page.evaluate(() => window.staffTestCamera.opens);
      if (fault === 'ended') {
        expect(await signals(), 'the original track was ready before interruption').toBe(1);
        await page.evaluate(() => window.staffTestCamera.endTrack());
      }
      // A stopped track has an immediate failure signal. For a silent track the
      // scanner has the four-second startup grace interval to obtain frames.
      await expect(page.getByTestId('door-camera-note')).toContainText(/camera|video/i, {
        timeout: fault === 'ended' ? 1500 : 6500,
      });
      await expect(page.getByTestId('door-status')).not.toHaveText('Ready to scan');
      const attempts = await opens();
      expect(attempts).toBeGreaterThan(0);
      await page.evaluate(() => window.staffTestCamera.restore());
      await present(page, pass);
      await page.getByRole('searchbox').fill('Maya');
      await expect(button(page, /Maya Chen/)).toBeVisible();
      expect(await opens(), 'no automatic camera restart while looking up a guest').toBe(attempts);
      expect(await signals(), 'no false visual or spoken Ready').toBe(fault === 'ended' ? 1 : 0);
      expect(door.scans).toHaveLength(0);
      await noApproval(page);
      expect((await event.summary()).event.checkedIn).toBe(0);

      await present(page);
      await page.getByTestId('door-lookup-back').click();
      await expect(page.getByTestId('door-lookup')).toBeHidden();
      await expect(page.getByTestId('door-status')).toHaveText('Ready to scan');
      expect(await opens()).toBeGreaterThan(attempts);
      await noApproval(page);
      await present(page, pass);
      await admit(page, event.names[0]);
      expect(door.scans).toHaveLength(1);
      expect((await event.summary()).recent).toMatchObject([{ gate: 'West door', method: 'QR', name: event.names[0] }]);
      expect(door.offScope()).toBe(0);
    } finally {
      await event.close();
    }
  });
}


test('Staff · a camera that only flickers does not lock staff into the name search', async ({ browser }) => {
  const event = await prepare(browser, false);
  try {
    const { page, scans } = await event.pair('West door', 'live');
    const status = page.getByTestId('door-status');
    const lookup = page.getByTestId('door-lookup');
    const fail = () => page.evaluate(() => window.staffTestCamera.endTrack());
    // The first failure leads to the names by itself.
    await fail();
    await expect(lookup).toBeVisible();
    // The camera comes back for a moment and dies, on the way back and at each further try: its own page stays.
    await page.getByTestId('door-lookup-back').click();
    for (let turn = 0; turn < 3; turn++) {
      await expect(status).toHaveText('Ready to scan');
      await fail();
      await expect(status).toHaveText('Camera unavailable');
      await page.waitForTimeout(700);
      await expect(lookup).toBeHidden();
      await button(page, /^try camera again$/i).click();
    }
    // A camera that has worked for a while and then fails leads to the names again.
    await expect(status).toHaveText('Ready to scan');
    await page.waitForTimeout(7_000);
    await fail();
    await expect(lookup).toBeVisible();
    await noApproval(page);
    expect(scans).toHaveLength(0);
  } finally {
    await event.close();
  }
});


test('Staff · restoring a denied camera and cancelling ID leave entry unspent', async ({ browser }) => {
  const event = await prepare(browser, true);
  try {
    const pass = await event.pass(0);
    const { page, scans, offScope } = await event.pair('East', 'denied');
    await expect(page.getByTestId('door-camera-note')).toContainText(/blocked/i);
    expect(scans).toHaveLength(0);
    // Still blocked: the way back leads to the camera's own page and stays there, and the lookup opens again when asked.
    await page.getByTestId('door-lookup-back').click();
    await expect(page.getByTestId('door-status')).toHaveText('Camera unavailable');
    await page.waitForTimeout(700);
    await expect(page.getByTestId('door-lookup')).toBeHidden();
    // Its words name the button that stands there, and no longer ask for a QR in the frame.
    await expect(page.getByText(/blocked.*then tap Try camera again/)).toBeVisible();
    await expect(page.getByText('Guests can still be checked in by name.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Try camera again' })).toBeVisible();
    await page.getByTestId('door-open-lookup').click();
    await expect(page.getByTestId('door-lookup')).toBeVisible();
    await page.evaluate(() => window.staffTestCamera.restore());
    await page.getByTestId('door-lookup-back').click();
    await expect(page.getByTestId('door-status')).toHaveText('Ready to scan');
    await present(page, pass);
    await expect(page.getByTestId('door-identity')).toBeVisible();
    await present(page);
    await page.getByTestId('door-identity-cancel').click();
    await expect(page.getByTestId('door-result-title')).toHaveText(/not admitted/i);
    await noApproval(page);
    expect((await event.summary()).event.checkedIn).toBe(0);
    await page.getByTestId('door-next').click();
    await expect(page.getByTestId('door-status')).toHaveText('Ready to scan');
    await page.waitForTimeout(900);
    await present(page, pass);
    await expect(page.getByTestId('door-identity-name')).toHaveText(event.names[0]);
    await page.getByTestId('door-identity-match').click();
    await admit(page, event.names[0]);
    expect((await event.summary()).event.checkedIn).toBe(1);
    expect(offScope()).toBe(0);
  } finally {
    await event.close();
  }
});
