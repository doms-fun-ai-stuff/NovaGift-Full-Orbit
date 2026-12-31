import { chromium, devices, type Page } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { artwork, type Plate } from '../src/components/gift/artwork';
import { finishes } from '../src/components/gift/finish';
import type { SkinId } from '../src/lib/presentation';
import { families, familySkins } from '../server/src/shared/presentation';
import { boxPaper } from '../src/components/gift/boxPaper';

const wraps = ['envelope', 'wax', 'present'] as const;

function assets() {
  for (const family of families) {
    const geometry = { wax: 'wax-v2', heirloom: 'heirloom-v1', card: 'card-v2', present: '' }[
      family
    ];
    let max = 0;
    for (const skin of familySkins[family]) {
      const paths = ['', '-back', '-open', '-reverse'].map(
        (suffix) => 'editions/' + family + '-' + skin + suffix + '.webp'
      );
      if (geometry) paths.push(geometry + '.glb');
      const payload = paths.reduce(
        (sum, path) => sum + readFileSync('dist/gifts/' + path).length,
        0
      );
      const maps =
        family === 'present'
          ? Buffer.byteLength(boxPaper(skin)) +
            Math.max(
              ...Object.keys(finishes).map((key) =>
                Buffer.byteLength(artwork(key as SkinId, 'note'))
              )
            )
          : 0;
      max = Math.max(max, payload + maps);
    }
    console.log(family, 'edition 2 maximum including all posters (bytes)', max);
    if (max > 2_000_000) throw new Error('Family budget exceeded');
  }
  for (const model of ['signature', 'heirloom']) {
    const stem = model + '-v1';
    const files = readdirSync('public/gifts').filter((file) => file.startsWith(stem));
    if (!files.includes(stem + '.glb') || !files.some((file) => file.endsWith('.webp')))
      throw new Error('Missing artwork for ' + model);
    const bytes = files.reduce(
      (total, file) => total + readFileSync('dist/gifts/' + file).length,
      0
    );
    console.log(model, 'including fallback angles (bytes)', bytes);
    if (bytes > 2_000_000) throw new Error('Model over budget');
  }
  const skins = Object.keys(finishes) as SkinId[];
  const wrapped = skins.filter((id) => id !== 'heirloom');
  const plates: Plate[] = ['lining', 'pocket', 'flap', 'seal', 'back', 'note'];
  for (const wrap of wraps) {
    let maxSVG = 0,
      maxURI = 0;
    for (const skin of wrapped)
      for (const inside of skins) {
        const selected = wrap === 'present' ? (['wrap', 'note'] as const) : plates;
        const uris = selected.map((layer) =>
          artwork(layer === 'note' ? inside : skin, layer, layer === 'seal' ? wrap : undefined)
        );
        maxURI = Math.max(maxURI, Buffer.byteLength(uris.join('')));
        maxSVG = Math.max(
          maxSVG,
          Buffer.byteLength(uris.map((uri) => decodeURIComponent(uri.split(',')[1])).join(''))
        );
      }
    console.log(
      'All',
      wrapped.length * skins.length,
      wrap,
      'face pairs. Maximum SVG source and encoded bytes for selected maps',
      { maxSVG, maxURI }
    );
    if (maxURI > 2_000_000) throw new Error('Asset budget exceeded');
  }
  const files = readdirSync('dist/assets');
  if (!files.some((name) => name.startsWith('GiftModel-')))
    throw new Error('Run npm run build first');
  if (files.some((name) => /GiftFixture|Atelier|Pendant/.test(name)))
    throw new Error('Fixture bundle present');
  for (const name of files.filter((file) => /\.(js|css)$/.test(file))) {
    const bytes = readFileSync('dist/assets/' + name);
    if (bytes.includes('/dev/gift') || bytes.includes('Development preview · Sample gift'))
      throw new Error('Dev fixture leaked into production');
    console.log(name, { bytes: bytes.length, gzip: gzipSync(bytes).length });
  }
}

// Count actual WebGL draw batches on distinct animation frames. This measures
// draw cadence in Chromium, not displayed frames on a physical phone.
async function measure(page: Page, wrap: keyof typeof familySkins, skin: string) {
  const errors: string[] = [];
  page.on('pageerror', (err) => errors.push(err.message));
  await page.addInitScript(() => {
    localStorage.setItem(
      'nv.consent.preferences',
      JSON.stringify({ version: '1.0', preferences: { necessary: true } })
    );
    const stats = { frames: [] as number[] };
    Object.assign(window, { studioStats: stats });
    const proto = WebGL2RenderingContext.prototype;

    for (const method of ['drawElements', 'drawArrays'] as const) {
      const draw = proto[method];
      Reflect.set(proto, method, function (this: WebGL2RenderingContext, ...args: unknown[]) {
        // Fiber queues its next frame before drawing. A second rAF latch would
        // suppress every other frame. The document timeline is constant for
        // all draws in a frame, including each mesh and the back face.
        const frame = document.timeline.currentTime;
        if (
          typeof frame === 'number' &&
          stats.frames.at(-1) !== frame &&
          this.canvas instanceof HTMLCanvasElement &&
          this.canvas.closest('.nv-stage')
        ) {
          stats.frames.push(frame);
        }
        return Reflect.apply(draw, this, args);
      });
    }
  });
  const query = 'edition=2&skin=' + skin + '&celebration=starlight&wrap=' + wrap;
  await page.goto('http://localhost:5182/dev/gift?' + query);
  await page.locator('[data-renderer=webgl]').waitFor({ timeout: 15000 });
  console.log(
    'Emulation',
    wrap,
    await page.evaluate(() => {
      const canvas = document.querySelector('canvas')!;
      const context = canvas.getContext('webgl2')!;
      const dbg = context.getExtension('WEBGL_debug_renderer_info');
      return {
        width: innerWidth,
        height: innerHeight,
        dpr: devicePixelRatio,
        pixels: [canvas.width, canvas.height],
        renderer: dbg ? context.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown',
      };
    })
  );
  for (const action of ['Open gift', 'Replay animation', 'Replay animation']) {
    const result = await page.evaluate(async (name) => {
      const stats = (window as unknown as { studioStats: { frames: number[] } }).studioStats;
      const button = Array.from(document.querySelectorAll('button')).find(
        (el) => el.textContent?.trim() === name
      )!;
      const stage = document.querySelector('.nv-stage')!;
      stats.frames = [];
      const start = performance.now();
      const canvas = stage.querySelector('canvas')!;
      let movingPixels: number[] = [];
      button.click();
      do {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        if (!movingPixels.length && performance.now() - start > 500)
          movingPixels = [canvas.width, canvas.height];
        if (performance.now() - start > 5000) throw new Error('Reveal timed out');
      } while (stage.getAttribute('data-phase') !== 'open' || performance.now() - start < 1000);
      const elapsed = performance.now() - start;
      const frames = stats.frames.filter((x) => x >= start);
      const deltas = frames
        .slice(1)
        .map((n, i) => n - frames[i])
        .sort((a, b) => a - b);
      return {
        durationMs: Math.round(elapsed),
        movingPixels,
        drawFrames: frames.length,
        fps: +((frames.length * 1000) / elapsed).toFixed(1),
        p95Ms: +(deltas[Math.floor(0.95 * deltas.length)] ?? 0).toFixed(1),
      };
    }, action);
    console.log(action, result);
    if (errors.length || !result.drawFrames)
      throw new Error('Invalid WebGL sample ' + errors.join(' '));
    await page.waitForTimeout(2100);
  }
}

assets();
if (!process.argv.includes('--assets-only')) {
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
    args: ['--enable-unsafe-swiftshader'],
  });
  try {
    console.log('Chromium', browser.version(), 'Software emulation only');
    for (const wrap of families) {
      const skin = familySkins[wrap][0];
      console.log(skin, wrap);
      const page = await browser.newPage({ ...devices['Pixel 5'] });
      await measure(page, wrap, skin);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}
