import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from '@playwright/test';
import { answerPrivacyNotice, pressNecessaryOnly } from './privacy-notice.mjs';

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser.close());

/** A page that grows above the notice each time the mouse goes down on it, as long as it has something left to load. */
async function pageThatGrows(times, { closes = true } = {}) {
  const page = await browser.newPage();
  await page.setContent(`
    <div id="above" style="height: 100px"></div>
    <section><h3>We respect your privacy</h3><button>Necessary Only</button></section>
    <button id="next">Next</button>`);
  await page.evaluate(([left, goes]) => {
    window.seen = { down: 0, answered: 0, next: 0 };
    const box = document.querySelector('section');
    box.addEventListener('pointerdown', () => {
      window.seen.down++;
      if (left-- > 0) document.querySelector('#above').style.height = window.seen.down * 200 + 'px';
    });
    box.querySelector('button').addEventListener('click', () => {
      window.seen.answered++;
      if (goes) box.remove();
    });
    document.querySelector('#next').addEventListener('click', () => window.seen.next++);
  }, [times, closes]);
  return { page, seen: () => page.evaluate(() => window.seen) };
}

test('one press is lost when the notice moves between the press and the release', async () => {
  const { page, seen } = await pageThatGrows(1);
  await page.getByRole('button', { name: 'Necessary Only' }).click();
  assert.deepEqual(await seen(), { down: 1, answered: 0, next: 0 });
  await page.close();
});

test('the notice is pressed until it is gone, answered once, and the action behind it goes on', async () => {
  const { page, seen } = await pageThatGrows(2);
  await answerPrivacyNotice(page);
  await page.getByRole('button', { name: 'Next' }).click({ timeout: 10_000 });
  assert.deepEqual(await seen(), { down: 3, answered: 1, next: 1 });
  await page.close();
});

test('a notice that never goes is an error after five presses, not an endless loop', async () => {
  const { page, seen } = await pageThatGrows(0, { closes: false });
  await assert.rejects(pressNecessaryOnly(page), /hidden/);
  assert.equal((await seen()).answered, 5);
  await page.close();
});
