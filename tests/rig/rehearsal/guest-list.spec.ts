import { rmSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { StudioApi } from '../support/api';
import { hostBrowser } from '../support/browser';
import { toStroops } from '../support/ledger';
import { loadRig } from '../support/rig';
import { preparePeople, type People } from '../support/rehearsal-kit';

/**
 * The recipient list a host brings as a CSV file, in a real browser: what the file says is what the dialog shows and
 * what the draft keeps, or nothing can be added. The files are real ones on the disk, chosen through the link the host
 * clicks, because two of the cases are the browser's own: it says nothing when a path is chosen that its field already
 * holds, and it cannot read a file that is gone. No gift is funded or sent here.
 *
 * One test for each case, so that a failure names its case and hides no other.
 */

const HEADER = 'name,email,amount,note';
const listOf = (...rows: string[]) => [HEADER, ...rows].join('\n') + '\n';

const rig = loadRig();
const run = Date.now().toString(36);
const mail = (who: string) => `${who}+${run}@example.test`;
let people: People;
let api: StudioApi;
let projectId = '';

test.beforeAll(async () => {
  test.skip(rig.mode !== 'sim', 'offline only: nothing here is about a ledger');
  people = await preparePeople(rig, { freshGuestB: false });
  api = await StudioApi.signIn(rig, people.host);
  const made = await api.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: `Guest list ${run}`, assetCode: 'XLM', budget: '50' });
  expect(made.status, 'the project is created').toBeLessThan(300);
  projectId = made.body.project.id;
});

const rows = (page: Page) => page.getByTestId('csv-preview-row');
const errors = (page: Page) => page.getByTestId('csv-row-error');
const add = (page: Page) => page.getByTestId('recipients-submit');
/** The people the preview shows, by the name in their row. */
const names = (page: Page) => rows(page).locator('td:nth-child(2)');

/** The host clicks the link and picks a file. The path goes to the browser, which decides itself whether anything changed. */
async function choose(page: Page, path: string) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByText('Choose a CSV file').click()]);
  await chooser.setFiles(path);
}

/** A slow disk: the browser's reading of the files with this name waits until it is let go. Everything else is the browser's own. */
async function holdReading(page: Page, name: string) {
  await page.evaluate((slow) => {
    const read = Blob.prototype.text;
    const held = { asked: 0, ended: 0, letGo: () => {} };
    const free = new Promise<void>((done) => (held.letGo = done));
    Object.assign(window, { heldReading: held });
    Blob.prototype.text = async function (this: Blob) {
      if (!(this instanceof File) || this.name !== slow) return read.call(this);
      held.asked += 1;
      await free;
      // Counted a moment after the page has its answer, so that whoever waits for it sees what the page made of it.
      return read.call(this).finally(() => setTimeout(() => (held.ended += 1), 250));
    };
  }, name);
  const count = (what: 'asked' | 'ended') => page.evaluate((key) => (window as unknown as { heldReading: Record<string, number> }).heldReading[key], what);
  return {
    asked: () => expect.poll(() => count('asked'), { message: 'the browser is reading the slow file' }).toBe(1),
    finish: async () => {
      await page.evaluate(() => (window as unknown as { heldReading: { letGo: () => void } }).heldReading.letGo());
      await expect.poll(() => count('ended'), { message: 'the slow file has been read' }).toBe(1);
    },
  };
}

/** The project's page with the dialog open on its CSV way, in the host's browser. */
const withDialog = (name: string, steps: (page: Page, file: (name: string, text: string) => string) => Promise<void>) =>
  test(name, async ({ browser }, testInfo) => {
    const studio = await hostBrowser(browser, rig, people.host);
    try {
      await studio.page.goto(`/studio/projects/${projectId}`);
      await studio.page.getByTestId('add-recipients').click();
      await studio.page.getByTestId('recipients-mode-csv').click();
      await steps(studio.page, (fileName, text) => {
        const path = testInfo.outputPath(fileName);
        writeFileSync(path, text);
        return path;
      });
    } finally {
      await studio.context.close();
    }
  });

for (const [what, amount] of [
  ['with a word behind it (2,5 lumens)', '2,5 lumens'],
  ['with a sign nobody sees in it', '2,\u200B5'],
  ['with eight digits behind it (2,50000000)', '2,50000000'],
] as const) {
  withDialog(`An amount written with a comma, ${what}, is never read as 2`, async (page, file) => {
    await choose(page, file('comma.csv', listOf(`Ada Lovelace,${mail('ada')},3,`, `Grace Hopper,${mail('grace')},${amount}`)));
    await expect(names(page)).toHaveText(['Ada Lovelace', 'Grace Hopper']);
    await expect(errors(page), 'only the row with the comma is refused').toHaveCount(1);
    await expect(rows(page).nth(1).getByTestId('csv-row-error'), 'and the row says why').not.toBeEmpty();
    await expect(add(page)).toBeDisabled();
  });
}

withDialog('A phone number behind an amount with a point is another column, and the row is taken', async (page, file) => {
  await choose(page, file('phone.csv', listOf(`Luz Marino,${mail('luz')},2.5,4165550123`)));
  await expect(names(page)).toHaveText(['Luz Marino']);
  await expect(rows(page).first()).toContainText('2.5 XLM');
  await expect(errors(page)).toHaveCount(0);
  await expect(add(page)).toBeEnabled();
});

withDialog('An amount with a point is kept to the last digit in the saved draft', async (page, file) => {
  const wanted = { [mail('mary')]: '2.5', [mail('joan')]: '1.0000001' };
  await choose(page, file('point.csv', listOf(`Mary Jackson,${mail('mary')},2.5,friend`, `Joan Clarke,${mail('joan')},1.0000001,`)));
  await expect(rows(page)).toHaveCount(2);
  await expect(errors(page)).toHaveCount(0);
  await add(page).click();
  await expect(page.getByTestId('recipient-row')).toHaveCount(2);
  const { status, body } = await api.raw<{ project: { recipients: Array<{ email: string; amount: string }> } }>('GET', `/api/qr/projects/${projectId}`);
  expect(status).toBe(200);
  const kept = Object.fromEntries(body.project.recipients.map((r) => [r.email, String(toStroops(String(r.amount)))]));
  expect(kept, 'the draft as the server holds it, in stroops').toEqual(Object.fromEntries(Object.entries(wanted).map(([email, amount]) => [email, String(toStroops(amount))])));
});

withDialog('Two files one after the other, the first one slow: only the second one counts', async (page, file) => {
  const slow = await holdReading(page, 'slow.csv');
  await choose(page, file('slow.csv', listOf(`Slow Sam,${mail('sam')},9,`)));
  await slow.asked();
  await choose(page, file('quick.csv', listOf(`Quick Quinn,${mail('quinn')},3,`)));
  await expect(names(page)).toHaveText(['Quick Quinn']);
  await slow.finish();
  await expect(names(page), 'the slow file came last and changes nothing').toHaveText(['Quick Quinn']);
  await expect(add(page)).toBeEnabled();
});

withDialog('The same file chosen again after it was corrected: the new rows are shown', async (page, file) => {
  const path = file('guests.csv', listOf(`Grace Hopper,${mail('grace')},2,5`));
  await choose(page, path);
  await expect(errors(page)).toHaveCount(1);
  await expect(add(page)).toBeDisabled();
  file('guests.csv', listOf(`Grace Hopper,${mail('grace')},2.5,`, `Ada Lovelace,${mail('ada')},3,`));
  await choose(page, path);
  await expect(names(page)).toHaveText(['Grace Hopper', 'Ada Lovelace']);
  await expect(rows(page).first()).toContainText('2.5 XLM');
  await expect(errors(page)).toHaveCount(0);
  await expect(add(page)).toBeEnabled();
});

withDialog('A file that cannot be read says so, and nothing of the list before it can be added', async (page, file) => {
  await choose(page, file('first.csv', listOf(`Ada Lovelace,${mail('ada')},3,`)));
  await expect(add(page)).toBeEnabled();
  // Gone while the browser reads it, as when a stick is pulled out: the browser's own error, not one made up here.
  const slow = await holdReading(page, 'gone.csv');
  const gone = file('gone.csv', listOf(`Gone Gary,${mail('gary')},4,`));
  await choose(page, gone);
  await slow.asked();
  await expect(page.getByRole('status').filter({ hasText: 'Reading the file' })).toBeVisible();
  await expect(rows(page), 'the list before it is no longer there').toHaveCount(0);
  await expect(add(page)).toBeDisabled();
  rmSync(gone);
  await slow.finish();
  await expect(page.getByRole('alert')).toContainText('The file could not be read.');
  await expect(rows(page)).toHaveCount(0);
  await expect(add(page)).toBeDisabled();
});
