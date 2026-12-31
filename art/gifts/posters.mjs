// Run from the NovaGift root against the local development fixture only.
import { chromium } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';

const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
  args: ['--enable-unsafe-swiftshader'],
});

try {
  const page = await browser.newPage({
    viewport: process.argv.includes('--editions')
      ? { width: 1024, height: 800 }
      : { width: 1280, height: 1024 },
    reducedMotion: 'reduce',
  });
  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  async function picture(label) {
    const style = await page.addStyleTag({
      content: `
      html,body,body * { background: transparent !important; visibility:hidden !important; }
      .nv-stage {position: fixed !important; inset:0 !important; width:100vw !important; height:100vh !important;}
      .nv-stage canvas {visibility:visible !important}
    `,
    });
    await page.waitForTimeout(process.argv.includes('--editions') ? 275 : 600);
    const png = await page.screenshot({ omitBackground: true });
    await style.evaluate((el) => el.remove());
    // Trim only transparent margins from the app's real WebGL frame.
    const poster = await page.evaluate(async (encoded) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + encoded;
      await img.decode();
      const frame = document.createElement('canvas');
      const w = (frame.width = img.width),
        h = (frame.height = img.height);
      const ctx = frame.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const rgba = ctx.getImageData(0, 0, w, h).data;
      let l = w,
        t = h,
        r = 0,
        b = 0;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          if (rgba[(y * w + x) * 4 + 3] > 0) {
            l = Math.min(l, x);
            r = Math.max(r, x);
            t = Math.min(t, y);
            b = Math.max(b, y);
          }
      if (l < 2 || t < 2 || r >= w - 2 || b >= h - 2 || r - l < 300)
        throw new Error('Empty, clipped or opaque render');
      frame.width = r - l + 3;
      frame.height = b - t + 3;
      ctx.drawImage(img, 1 - l, 1 - t);
      return frame.toDataURL('image/webp', 0.94).split(',')[1];
    }, png.toString('base64'));
    const data = Buffer.from(poster, 'base64');
    console.log(label, data.length);
    const target =
      label.startsWith('editions/') || label.startsWith('heirloom')
        ? 'public/gifts/' + label
        : 'public/gifts/signature-v1-' + label;
    await writeFile(target + '.webp', data);
  }
  if (process.argv.includes('--editions')) {
    const { familySkins } = await import('../../server/src/shared/presentation.ts');
    const port = Number(process.env.NOVA_PREVIEW_PORT || 5182);
    await mkdir('public/gifts/editions', { recursive: true });
    const pick = process.argv.find((arg) => arg.startsWith('--family='))?.split('=')[1];
    for (const [family, skins] of Object.entries(familySkins)) {
      if (pick && family !== pick) continue;
      for (const skin of skins) {
        const name = 'editions/' + family + '-' + skin;
        await page.goto(
          'http://localhost:' + port + '/dev/gift?edition=2&wrap=' + family + '&skin=' + skin
        );
        await page.locator('[data-renderer=webgl]').waitFor({ timeout: 12000 });
        await picture(name);
        await click('Back');
        await picture(name + '-back');
        await click('Open gift');
        await page.locator('[data-phase=open]').waitFor();
        await picture(name + '-open');
        await click('Back');
        await picture(name + '-reverse');
      }
    }
  } else if (process.argv.includes('--heirloom')) {
    await page.goto('http://localhost:5182/dev/gift?study=heirloom');
    await page.locator('[data-renderer=webgl]').waitFor();
    await click('Expand showroom');
    await picture('heirloom-v1');
    await click('Back');
    await picture('heirloom-v1-back');
    await click('Demo opening');
    await picture('heirloom-v1-open');
    await click('Back');
    await picture('heirloom-v1-reverse');
  } else
    for (const wrap of ['wax', 'envelope']) {
      await page.goto('http://localhost:5182/dev/gift?skin=signature&wrap=' + wrap);
      await page.locator('[data-renderer=webgl]').waitFor();
      await click('Front');
      await picture(wrap);
      if (wrap === 'wax') {
        await click('Back');
        await picture('back');
        await click('Open gift');
        await click('Front');
        await picture('open');
        await click('Back');
        await picture('reverse');
      }
    }
} finally {
  await browser.close();
}
