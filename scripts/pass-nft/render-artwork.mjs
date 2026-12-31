// Renders the one public picture of the keepsake NFT with the app's own ticket painter and records its hash.
//   node scripts/pass-nft/outside.mjs run paint        (inside.mjs starts it in the sandbox; README)
// Run it once before the first proof in a checkout without the picture: the next run's settings take the hash from its
// record. It needs no database and no rig.
//
// Where the picture in the checkout is the one that the tracked record names (artwork-record.json), it paints nothing
// and stops, also when the picture's source has changed: a new artwork is a new picture and a new record, in commits of
// their own. The rule goes by that record alone. git is not asked: in a worktree its data lies outside this checkout,
// where the sandbox cannot see it.
//
// The picture is a specimen: the painter's public form draws no guest name and no edition code, and the date
// and time are left blank. Writes public/pass-nft/after-hours-midnight-vinyl.png, the one file the server ever serves
// and verifies, and .rig/pass-nft-artwork.json, whose sha256 becomes the setting PASS_NFT_ARTWORK_SHA256. Both are in
// folders that the sandbox leaves writable; the source is read-only there, so the record cannot live beside this file.
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { RIG_DIR, ROOT, loopbackUrl } from '../rig/lib/config.mjs';
import { writePrivateFile } from '../rig/lib/private-file.mjs';
import { portFree } from '../rig/lib/probe.mjs';
import { recordedArtwork } from './artwork-record.mjs';
import { refuseLinkedFolders } from './ownership.mjs';
import { insideSandbox } from './record.mjs';
import { check, onlyThisMachine, openBrowser, pagesStayedHere, stopped } from './support.mjs';

const PORT = 33024;
const ORIGIN = loopbackUrl(PORT);
const FILE = 'public/pass-nft/after-hours-midnight-vinyl.png';
const RECORD = '.rig/pass-nft-artwork.json';
const [WIDTH, HEIGHT] = [1200, 1800];

const face = {
  name: 'After Hours',
  venue: 'Toronto',
  access: 'VIP admission',
  date: '',
  time: '',
  holder: 'Specimen One',
  edition: 'AH-0000000001',
  artwork: 0,
  admitted: true,
  colour: 0,
};

/** Runs in the page, as text so that no loader rewrites its import(). Answers the canvas pixels as a new PNG. */
const paint = (input, options) => `(async () => {
  const { souvenir } = await import('/src/pages/tickets/pass/visual/ticket.ts');
  const picture = await createImageBitmap(await souvenir(${JSON.stringify(input)}, ${JSON.stringify(options)}));
  const canvas = document.createElement('canvas');
  canvas.width = picture.width;
  canvas.height = picture.height;
  canvas.getContext('2d').drawImage(picture, 0, 0);
  return canvas.toDataURL('image/png').split(',')[1];
})()`;

const loadFont = `(async () => {
  const font = new FontFace('PassInter', "url('/pass-art/inter.woff2')", { weight: '100 900' });
  document.fonts.add(await font.load());
  return document.fonts.check('650 21px PassInter');
})()`;

/** The chunk names of a PNG file, in order. */
function chunkNames(png) {
  const names = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) names.push(png.toString('latin1', at + 4, at + 8));
  return names;
}

async function render() {
  check(await portFree(PORT), `port ${PORT} is free`);
  // Only on loopback, and only for the length of this script.
  const vite = await createServer({
    configFile: false,
    root: ROOT,
    appType: 'custom',
    logLevel: 'error',
    cacheDir: join(RIG_DIR, 'vite', 'pass-nft-artwork'),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: PORT, strictPort: true, hmr: false, watch: null },
  });
  let browser;
  try {
    await vite.listen();
    const opened = await openBrowser(chromium);
    browser = opened.browser;
    const context = await browser.newContext();
    const page = await context.newPage();
    // openBrowser cuts off and records what is outside this machine. This page may ask this one server only.
    await page.route(/^https?:/, (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      if (url.pathname === '/blank') {
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>blank</title>' });
      }
      return route.continue();
    });
    await page.goto(`${ORIGIN}/blank`);
    check((await page.evaluate(loadFont)) === true, 'the ticket font is loaded');

    const other = { ...face, holder: 'Another Name', edition: 'ZZ-9999999999' };
    const open = { publicStub: true };
    const picture = await page.evaluate(paint(face, open));
    check(picture === (await page.evaluate(paint(other, open))), 'the picture does not depend on the holder or the edition');
    check(
      (await page.evaluate(paint(face, {}))) !== (await page.evaluate(paint(other, {}))),
      'the private souvenir does depend on them, so the comparison above means something',
    );
    pagesStayedHere(opened.outside);
    check(!opened.outside.size, 'the picture was painted without asking for anything outside this machine');
    return Buffer.from(picture, 'base64');
  } finally {
    await browser?.close();
    await vite.close();
  }
}

try {
  check(insideSandbox(), 'this runs in the sandbox (node scripts/pass-nft/outside.mjs run paint)');
  onlyThisMachine();
  refuseLinkedFolders();
  // outside.mjs asks the same before it starts anything (paintProblem). This program is the one that writes.
  check(!recordedArtwork().sha256, 'a picture to paint (the one in this checkout is the recorded one already, so nothing was painted)');
  const png = await render();
  check(png.readUInt32BE(16) === WIDTH && png.readUInt32BE(20) === HEIGHT, `the picture is ${WIDTH} by ${HEIGHT}`);
  // Colour information may stay. Text, time and camera chunks may not.
  const allowed = new Set(['IHDR', 'sRGB', 'gAMA', 'cHRM', 'sBIT', 'IDAT', 'IEND']);
  check(chunkNames(png).every((name) => allowed.has(name)), 'the file carries no metadata');

  const sha256 = createHash('sha256').update(png).digest('hex');
  mkdirSync(dirname(join(ROOT, FILE)), { recursive: true });
  chmodSync(dirname(join(ROOT, FILE)), 0o755);
  // Each is written as a new file of its own and then put in place of the name: a link there is replaced, never
  // followed. The picture is a public file, although the sandbox sets a private umask; its record is the rig's own.
  writePrivateFile(join(ROOT, FILE), png);
  chmodSync(join(ROOT, FILE), 0o644);
  writePrivateFile(join(ROOT, RECORD), `${JSON.stringify({ file: FILE, sha256 }, null, 2)}\n`);
  console.log(`PASS · ${FILE} written, sha256 ${sha256}`);
} catch (error) {
  stopped(error);
}
