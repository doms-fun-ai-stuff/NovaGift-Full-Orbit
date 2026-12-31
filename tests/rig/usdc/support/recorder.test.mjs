// node --import tsx --test tests/rig/usdc/support/recorder.test.mjs   (npm run test:usdc:support)
// The recorder itself (tests/rig/support/capture.ts), with a browser that is only stood in for: what it gives every page, what
// it writes beside a picture, and what a folder says of itself at the end. No browser, no rig and no network.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';
import { INDEX, OUTCOME, PAGE, captureFolderProblems, dropUnfinished } from '../../support/capture-folder.mjs';
import { onTestnet, simulated } from '../../support/judge-variant.ts';

const { PNG } = createRequire(import.meta.url)('pngjs');
const CODE = 'K7MNP4QX';
const onThisComputer = simulated(async () => {});
const about = ({ ledger, mark }) => ({ title: 'One judge', ledger, mark, build: 'ba3f6706' });

const [before, umask, made] = [process.env.RIG_CAPTURE_DIR, process.umask(), []];
afterEach(() => {
  process.umask(umask);
  if (before === undefined) delete process.env.RIG_CAPTURE_DIR;
  else process.env.RIG_CAPTURE_DIR = before;
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

let runs = 0;
/** The recorder as a test process has it: one run, one folder. */
async function newRun() {
  const dir = mkdtempSync(join(tmpdir(), 'ng-recorder-'));
  made.push(dir);
  const folder = join(dir, 'run');
  process.env.RIG_CAPTURE_DIR = folder;
  return { folder, recorder: await import(`../../support/capture.ts?run=${(runs += 1)}`), index: () => JSON.parse(readFileSync(join(folder, INDEX), 'utf8')) };
}

/** A person's browser with one page that shows these texts; its film is written when it is closed. */
async function person(recorder, { name = 'organizer', texts = ['Projects'], codes = [] } = {}) {
  const film = recorder.recorder(name, `The ${name}`, recorder.DESK);
  const [scripts, listeners] = [[], new Map()];
  const context = {
    addInitScript: async (run, given) => void scripts.push({ run, given }),
    on: (what, then) => listeners.set(what, then),
    pages: () => [page],
    close: async () => listeners.get('close')(),
  };
  const page = {
    context: () => context,
    on: () => {},
    url: () => 'http://127.0.0.1:24010/studio',
    isClosed: () => false,
    bringToFront: async () => {},
    waitForTimeout: async () => {},
    evaluate: async () => ({ styled: true, found: [], texts, codes }),
    screenshot: async () => PNG.sync.write(new PNG({ width: 40, height: 30 })),
  };
  await film.start(context);
  listeners.get('page')?.(page);
  const { dir } = film.options.recordVideo;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'raw.webm'), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1]), { mode: 0o600 });
  return { context, page, scripts };
}

test('every page is given the words of its ledger with the hiding style, and on the simulation every caption ends with them', async () => {
  for (const [variant, ending] of [[onThisComputer, ' (simulated)'], [onTestnet, '']]) {
    const { recorder, index, folder } = await newRun();
    recorder.describeCapture(about(variant));
    const { context, page, scripts } = await person(recorder);
    assert.equal(scripts[0].run.name, 'hideAndWatch', 'before anything else of the recorder');
    assert.equal(scripts[0].given.words, variant.mark);
    assert.ok(scripts[0].given.css.includes(JSON.stringify(variant.mark)));
    await recorder.capture(page, '01-projects', { step: 'A', caption: 'There is no project yet' });
    await context.close();
    assert.deepEqual([index().ledger, index().mark], [variant.ledger, variant.mark]);
    assert.deepEqual(index().pictures.map(({ caption }) => caption), [`There is no project yet${ending}`]);
    assert.ok(readFileSync(join(folder, PAGE), 'utf8').includes(`There is no project yet${ending} <small>`));
  }
});

/** What a journey hands over at its end, in the form of judge-journey.ts. */
const found = (...lines) => (result, problems) => ({
  schema: 1, journey: 'One judge', ledger: onThisComputer.mark, build: 'ba3f6706', startedAt: 'a', finishedAt: 'b', result, problems,
  whatThePagesSaid: lines.map((text) => ({ step: 'A', who: 'organizer', what: 'a line', at: 'a', text })),
});

test('a folder that may be shown says how the journey ended; one with a problem says "failed" and why, in both records', async () => {
  const cases = [
    ['nothing', async () => {}, []],
    ['a stray file', async ({ folder }) => writeFileSync(join(folder, 'trace.zip'), 'x', { mode: 0o600 }), [/kind "\.zip" that the index does not list/]],
    ['a page that showed a code', async ({ recorder }) => (await person(recorder, { name: 'guest', texts: [CODE], codes: [CODE] })).context.close(), [/The guest: the recording was thrown away \(a ticket code\)/]],
    ['a picture that could not be taken', async ({ recorder }) => {
      const { context, page } = await person(recorder, { name: 'guest' });
      page.screenshot = async () => { throw new Error('no picture'); };
      await recorder.capture(page, '02-lost', { step: 'A', caption: 'Lost' });
      await context.close();
    }, [/the picture 02-lost could not be taken/]],
    ['a line with a code', async () => {}, [/outcome\.json: a line that a page said is left out/], [CODE]],
  ];
  for (const [what, spoil, says, lines = []] of cases) {
    for (const ended of ['passed', 'failed']) {
      const run = await newRun();
      run.recorder.describeCapture(about(onThisComputer));
      const { context } = await person(run.recorder);
      await context.close();
      await spoil(run);
      const problems = run.recorder.finishCapture(ended, found('6 XLM', ...lines), { codes: [CODE], elsewhere: join(run.folder, 'never.json') });
      assert.equal(problems.length, says.length, `${what}: ${problems.join('; ')}`);
      says.forEach((says, n) => assert.match(problems[n], says, what));
      const outcome = JSON.parse(readFileSync(join(run.folder, OUTCOME), 'utf8'));
      const last = problems.length ? 'failed' : ended;
      assert.deepEqual([run.index().result, run.index().problems, outcome.result, outcome.problems], [last, problems, last, problems], what);
      assert.ok(readFileSync(join(run.folder, PAGE), 'utf8').includes(`The journey: <b>${last}</b>`), what);
      assert.ok(!readFileSync(join(run.folder, OUTCOME), 'utf8').includes(CODE), what);
      if (!problems.length) assert.deepEqual(captureFolderProblems(run.folder, { codes: [CODE] }), [], 'and it is clean as it was left');
    }
  }
});

test('a film that is not finished lies where the runners look for it when they are told to stop', async () => {
  const { recorder, folder } = await newRun();
  recorder.describeCapture(about(onThisComputer));
  await person(recorder);
  assert.equal(readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory()).length, 1);
  assert.equal(dropUnfinished(folder), 1);
  assert.deepEqual(readdirSync(folder).sort(), [PAGE, INDEX].sort());
});

test('a check that does not come to its end leaves no record that says "passed"', async () => {
  const { recorder, folder, index } = await newRun();
  recorder.describeCapture(about(onThisComputer));
  const { context, page } = await person(recorder);
  await recorder.capture(page, '01-projects', { step: 'A', caption: 'Projects' });
  await context.close();
  const bytes = readFileSync(join(folder, '01-projects.png'));
  writeFileSync(join(folder, '01-projects.png'), bytes.subarray(0, 30)); // the decoder throws at it
  assert.throws(() => recorder.finishCapture('passed', found(), { codes: [], elsewhere: join(folder, 'never.json') }));
  const said = ['the folder was not checked to its end'];
  const outcome = JSON.parse(readFileSync(join(folder, OUTCOME), 'utf8'));
  assert.deepEqual([index().result, index().problems, outcome.result, outcome.problems], ['failed', said, 'failed', said]);
});

test('without a recording, what the journey found is looked through all the same', async () => {
  delete process.env.RIG_CAPTURE_DIR;
  const { finishCapture } = await import(`../../support/capture.ts?run=${(runs += 1)}`);
  const dir = mkdtempSync(join(tmpdir(), 'ng-recorder-'));
  made.push(dir);
  const read = () => JSON.parse(readFileSync(join(dir, OUTCOME), 'utf8'));
  assert.deepEqual(finishCapture('passed', found('6 XLM'), { codes: [CODE], elsewhere: join(dir, OUTCOME) }), []);
  assert.deepEqual([read().result, read().problems, read().whatThePagesSaid[0].text], ['passed', [], '6 XLM']);
  assert.match(finishCapture('passed', found(CODE.toLowerCase()), { codes: [CODE], elsewhere: join(dir, OUTCOME) }).join(), /a line that a page said is left out/);
  assert.equal(read().result, 'failed');
  assert.ok(!existsSync(join(dir, INDEX)));
});

test('a journey that has not said on which ledger it is played is not recorded', async () => {
  const { recorder } = await newRun();
  assert.throws(() => recorder.recorder('organizer', 'The organizer', recorder.DESK), /has not said on which ledger/);
  delete process.env.RIG_CAPTURE_DIR;
  const off = await import('../../support/capture.ts?run=off');
  assert.deepEqual(off.recorder('organizer', 'The organizer', off.DESK).options, {}, 'while recording is off nothing is asked');
});
