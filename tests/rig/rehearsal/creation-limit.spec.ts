import { expect, test, type Page } from '@playwright/test';
import { appStarted } from '../support/browser';
import { LIMIT_SENTENCE } from '../support/creations';
import { loadRig } from '../support/rig';
import { createEventInWizard, toMinute } from '../support/wizard';
import { newSender, openFrontDoor, sendGift, type Sender } from './thanks-kit';

/**
 * What the helpers do when the server's limit on creations (ten a minute for one address) is met after all, because
 * somebody else spent the minute: it is a named step, never a wait that runs out. The page's sentence is read, the time
 * the server names is waited out, "Try again" is pressed once, and the output of the run says so. A second refusal
 * fails with the page's sentence. About a minute and a half, most of it the server's own minute. Sim only.
 */

/** Spends the server's minute past everybody's turns: requests that create nothing (no name, no budget) and are counted all the same. */
const spendTheMinute = (page: Page) =>
  page.evaluate(async () => {
    for (let sent = 1; sent <= 11; sent += 1) {
      const answer = await fetch('/api/qr/projects', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + localStorage.getItem('auth_token') }, body: '{}' });
      if (answer.status === 429) return true;
    }
    return false;
  });
const limitSaid = () => test.info().annotations.filter(({ type }) => type === 'creation limit met').length;

/** Answers the next `times` requests to `path` as the server answers past its limit, a second before the window closes. */
async function refuse(page: Page, path: string, times: number) {
  const seen = { requests: 0 };
  await page.route('**' + path, (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    seen.requests += 1;
    if (seen.requests > times) return route.continue();
    return route.fulfill({ status: 429, headers: { 'retry-after': '1', 'ratelimit-policy': '10;w=60' }, contentType: 'text/html', body: 'Too many event creation requests, please try again later' });
  });
  return seen;
}

test.describe('The limit of ten creations a minute, met after all', () => {
  let sender: Sender;
  test.beforeEach(async ({ browser }) => {
    test.skip(loadRig().mode !== 'sim', 'the front door is driven with the simulated wallet');
    sender = await newSender(browser, loadRig());
  });
  test.afterEach(() => sender?.context.close());

  test('a gift at the front door and a creation through the API are both told to wait, wait once, and are made', async () => {
    await openFrontDoor(sender.page);
    await appStarted(sender.page);
    await expect.poll(() => sender.page.evaluate(() => !!localStorage.getItem('auth_token')), { message: 'signed in' }).toBe(true);
    expect(await spendTheMinute(sender.page), 'the server refuses a further creation').toBe(true);
    const [gift, made] = await Promise.all([
      sendGift(sender, loadRig()),
      sender.api.raw('POST', '/api/qr/projects', { name: 'Made after the limit', assetCode: 'XLM', budget: '3' }),
    ]);
    expect(gift.projectId, 'the gift was sent').not.toBe('');
    expect(made.status).toBe(200);
    expect(limitSaid(), 'the run says that the limit was met, once for each').toBe(2);
  });

  test('the wizard, refused at its second step: Create is pressed once more and makes the event of the project it has', async () => {
    const events = await refuse(sender.page, '/api/qr/events', 1);
    const before = (await sender.api.projects()).length;
    await createEventInWizard(sender.page, { name: 'Refused once', budgetXlm: 3, gifts: 1, amountXlm: 3, codes: 1, endAt: toMinute(Date.now() + 3_600_000) });
    expect([events.requests, (await sender.api.projects()).length - before, limitSaid()], 'asked twice, one project, said once').toEqual([2, 1, 1]);
  });

  test('refused twice: it fails with the sentence of the page, after one more press and not a third', async () => {
    const projects = await refuse(sender.page, '/api/qr/projects', Infinity);
    await expect(sendGift(sender, loadRig())).rejects.toThrow(LIMIT_SENTENCE);
    expect(projects.requests).toBe(2);
  });
});
