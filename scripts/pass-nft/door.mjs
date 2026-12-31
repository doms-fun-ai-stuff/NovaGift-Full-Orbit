// A door phone for the browser proof: the application's own door page, unchanged, in a browser of its own whose camera is
// simulated. Chromium's fake camera plays one picture from a file, and the door page starts that camera, decodes what it
// sees and sends its own scan. Nothing here decodes an entry code or admits anybody.
//
// While a code is shown, the file holds a live entry code as a picture. It is only ever in a folder of its own under the
// sandbox's private /tmp, is dark again after the scan, and is removed when the phone closes. No screenshot and no
// recording is made of this page, so the page itself is not handed out.
import { closeSync, mkdtempSync, openSync, rmSync, rmdirSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { devices, expect } from '@playwright/test';
import { check, isOnline, openBrowser } from './support.mjs';

// ---------------------------------------------------------------- the camera's file

// One frame of raw video (Y4M), 1280x720 as the door page asks its camera for (src/pages/tickets/doorCamera.ts). Chromium
// ends its own process when the header's last word is not a colour it knows, and looks for FRAME in the first 200 bytes.
const [WIDTH, HEIGHT] = [1280, 720];
const PLANE = WIDTH * HEIGHT; // one grey value for each point
const FRAME = Buffer.from('FRAME\n');
const NO_COLOUR = Buffer.alloc(PLANE / 2, 128);
export const HEADER = Buffer.from(`YUV4MPEG2 W${WIDTH} H${HEIGHT} F10:1 Ip A1:1 C420jpeg\n`);
/** Where the first frame's grey values begin. */
export const PLANE_AT = HEADER.length + FRAME.length;

const DARK_GREY = 38;
/** What the camera sees while nobody holds a code in front of it. */
export const DARK = Buffer.alloc(PLANE, DARK_GREY);

function wholePlane(grey) {
  check(Buffer.isBuffer(grey) && grey.length === PLANE, `a picture for the camera has ${WIDTH}x${HEIGHT} grey values`);
  return grey;
}

/** The whole file for these pictures, one frame each. */
export const videoOf = (planes) => Buffer.concat([HEADER, ...planes.flatMap((grey) => [FRAME, wholePlane(grey), NO_COLOUR])]);

/** Another picture in the first frame, in place: Chromium reads the file anew for every frame it shows. */
export function showIn(file, grey) {
  wholePlane(grey);
  const open = openSync(file, 'r+');
  try {
    check(writeSync(open, grey, 0, PLANE, PLANE_AT) === PLANE, 'the whole picture is in the camera\'s file');
  } finally {
    closeSync(open);
  }
}

/** A camera that sees the dark frame, in a new folder that only this account can open. */
function darkCamera() {
  const folder = mkdtempSync(join(tmpdir(), 'pass-nft-door-')); // mode 700
  const file = join(folder, 'camera.y4m');
  writeFileSync(file, videoOf([DARK]), { mode: 0o600, flag: 'wx' });
  return {
    show: (grey) => showIn(file, grey ?? DARK),
    remove() {
      try {
        showIn(file, DARK);
      } finally {
        rmSync(file, { force: true });
        rmdirSync(folder);
      }
    },
    switches: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-video-capture=${file}`],
  };
}

/**
 * The picture on the guest's screen as the camera would see it: 510 points wide in the middle of a dark frame. Her
 * browser draws it and answers the grey values; the picture is not decoded.
 */
export async function greyOf(image) {
  const base64 = await image.evaluate(
    async (node, { width, height, size, dark }) => {
      await node.decode();
      const canvas = Object.assign(document.createElement('canvas'), { width, height });
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = `rgb(${dark}, ${dark}, ${dark})`;
      ctx.fillRect(0, 0, width, height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(node, (width - size) / 2, (height - size) / 2, size, size);
      const { data } = ctx.getImageData(0, 0, width, height);
      let grey = '';
      for (let at = 0; at < data.length; at += 4) {
        grey += String.fromCharCode(Math.round(0.299 * data[at] + 0.587 * data[at + 1] + 0.114 * data[at + 2]));
      }
      return btoa(grey);
    },
    { width: WIDTH, height: HEIGHT, size: 510, dark: DARK_GREY }
  );
  return wholePlane(Buffer.from(base64, 'base64'));
}

// ---------------------------------------------------------------- what the door page says when a step fails

// The page's own words (src/pages/tickets/DoorPage.tsx, doorController.ts and doorOutcome.ts). Only these are printed.
const STATUSES = ['Scanning paused', 'Checking…', 'Camera unavailable', 'Ready to scan', 'Starting camera…'];
const MARKS = ['Live', 'Offline', 'Paused'];
const STEPS = ['pairing', 'pairFailed', 'noAccess', 'loading', 'ended', 'ready'];
const RESULTS = [
  'ADMIT', 'DO NOT ADMIT', 'HOLD', 'HOLD · already in', 'HOLD · ticket changed', 'Entry already recorded', 'Not admitted',
  'Not a ticket', 'Not checked',
];

/** What the page shows now, or null when it cannot be asked. It can hold names; doorSays lets none through. */
const look = (page) =>
  page
    .evaluate(() => ({
      status: document.querySelector('[data-testid="door-status"]')?.textContent.trim() ?? null,
      step: document.querySelector('[data-testid="door-phase"]')?.getAttribute('data-phase') ?? null,
      marks: [...document.querySelectorAll('[data-testid="door-page"] header span')].map((one) => one.textContent.trim()),
      result: document.querySelector('[data-testid="door-result-title"]')?.textContent.trim() ?? null,
      unanswered: document.querySelector('[data-testid="door-unresolved"]') !== null,
      online: navigator.onLine,
    }))
    .catch(() => null);

/** The same in fixed words, for the line of a failed check. */
export function doorSays(seen, scans, wanted) {
  if (!seen) return `the door page could not be read (scans sent: ${scans}), so it did not say "${wanted}"`;
  const { status, step, marks, result, unanswered, online } = seen;
  const reads =
    status === null
      ? `shows no status, so it is not paired or not ready (its step: ${STEPS.includes(step) ? step : 'unknown'})`
      : `reads ${STATUSES.includes(status) ? `"${status}"` : 'another sentence'}`;
  const answer = unanswered ? 'STOP, a scan without an answer' : result === null ? 'none' : RESULTS.includes(result) ? `"${result}"` : 'another one';
  const mark = MARKS.find((one) => marks.includes(one)) ?? 'none';
  return `the door page ${reads} (mark: ${mark}; told it is online: ${online === true}; scans sent: ${scans}; result: ${answer}), not "${wanted}"`;
}

// ---------------------------------------------------------------- the phone

/**
 * One launch of the browser has one camera file, so a door phone is a browser of its own. The organizer sets it up like
 * any other (`path` is the event's, `web` the origin of the rig's web server).
 */
export async function openDoorPhone({ chromium, web, owner, path, gate, watch = () => null }) {
  const { status, body } = await owner(`${path}/devices`, { gate, operator: 'Local staff' });
  check(status === 201, `the organizer sets up a door phone (HTTP ${status})`);
  const camera = darkCamera(); // before the launch, so that the browser finds the file
  let browser = null;
  let outside = new Set();
  let page;
  let scans = 0;
  let window = null;

  /** Answers the hosts outside this machine that this browser was asked for. */
  const close = async () => {
    // Closing the test event ends the access as well. So a failure here is only noted, and it hides no other one.
    const ended = await owner(`${path}/devices/${body.device.id}/revoke`, {}).catch(() => null);
    if (ended?.status !== 200) console.log('NOTE · the access of a door phone could not be ended before its test event is closed');
    try {
      await browser?.close();
    } finally {
      camera.remove();
    }
    return outside;
  };

  const shows = async (place, words) => {
    try {
      await expect(page.getByTestId(place)).toHaveText(words, { timeout: 15_000 });
    } catch {
      check(false, doorSays(await look(page), scans, words));
    }
  };

  try {
    ({ browser, outside } = await openBrowser(chromium, { args: ['--enable-unsafe-swiftshader', ...camera.switches] }));
    const context = await browser.newContext({ ...devices['Pixel 5'], baseURL: web, serviceWorkers: 'block' });
    context.setDefaultTimeout(15_000);
    window = watch(context); // before its first page: the caller counts this window's script errors until it is closed
    page = await context.newPage();
    page.on('request', (request) => (scans += request.url().endsWith('/gate/scan') ? 1 : 0));
  } catch (error) {
    await close();
    throw error;
  }

  return {
    /** Opens the setup link, which works once, and waits until the page has its camera and may scan. */
    async ready() {
      await page.goto(`${web}/door#${body.setup}`).catch(() => check(false, 'the door page opens')); // the error names the link
      await isOnline(page);
      await shows('door-status', 'Ready to scan');
      check(!new URL(page.url()).hash, 'the setup link is gone from the door page\'s address');
      const consent = page.getByRole('button', { name: 'Necessary Only', exact: true });
      if (await consent.isVisible()) await consent.click();
    },
    /** A picture (greyOf) comes into the camera's view; null: the dark frame again. */
    show: camera.show,
    /** Waits for the big word of a scan's result. "ADMIT" stands for two seconds at most. */
    result: (word) => shows('door-result-title', word),
    /** How many scan requests the page has sent by itself. */
    scans: () => scans,
    /** The door device that the organizer made for this phone: an admission by it carries this id. */
    deviceId: body.device.id,
    /** What `watch` answered for this phone's window. */
    window: () => window,
    close,
  };
}
