import { chmodSync, existsSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BrowserContext, BrowserContextOptions, Locator, Page } from '@playwright/test';
import { ROOT } from '../../../scripts/rig/lib/config.mjs';
import { INDEX, OUTCOME, PAGE, PICTURE_NAME, SIMULATED, UNFINISHED, captureFolderProblems, indexPage, keepable, prepareCaptureFolder, showsQr, type CaptureIndex, type CapturedPerson, type FoundByJourney, type Ledger } from './capture-folder.mjs';
import { LOOK, hideAndNameLedger, hideAndWatch, whatShows, type PageLook } from './capture-safety.mjs';

/**
 * Pictures and video of a journey, for people who were not there. Off unless RIG_CAPTURE_DIR names a new folder; while it
 * is off nothing here does anything, and every browser is opened as it always was.
 *
 * One video for each person (the browser of hostBrowser or guestBrowser), a numbered picture at each station (capture), and
 * index.json with index.html beside them. Local files only, for their owner alone. No trace, no request log, no console
 * text and no signed transaction is kept.
 *
 * Which ledger it was stands on every page itself, from its first paint to its last frame, beside every video, and on the
 * simulation at the end of every caption: the header's own word scrolls away, and a guest's page has none. The words are the
 * journey's (judge-variant.ts), not the page's.
 *
 * The places where the app shows a ticket's code or a QR picture are hidden before the first paint of every document. A code
 * or a claim link anywhere else, a sign-in token and a secret key are not hidden but searched for, all the way through
 * (capture-safety.mjs says how, and what it does not see). When one is found, or the page cannot be checked, everything kept
 * of that person is deleted, pictures and video, and the journey says so at its end. The journey itself goes on: the pictures
 * are about it, not part of it.
 */

/** The organizer's window, and a phone's: even numbers, as the video format wants them. */
export const DESK = { width: 1440, height: 900 };
export const PHONE = { width: 412, height: 914 };
/** How long a station stays on screen before its picture, so that somebody watching the video can read it. */
const HOLD_MS = 900;
/** How long a page may be unable to answer (it is loading) before it counts as one that cannot be checked. */
const LOOK_MS = 6_000;

type Person = { entry: CapturedPerson; raw: string; context: BrowserContext | null; filmedFrom: number | null; closing: boolean; lookedLast: boolean };

let folder: string | null = null;
let index: CaptureIndex | null = null;
const people = new Map<BrowserContext, Person>();
/** The run's own ticket codes, as the pages themselves carry them. In memory only. */
const codes = new Set<string>();
const missing: string[] = [];

/** The folder of this run, or null while recording is off. */
export function captureDir(): string | null {
  if (!process.env.RIG_CAPTURE_DIR) return null;
  if (!folder) {
    process.umask(0o077); // the video is written by a program of its own, which takes this over
    folder = prepareCaptureFolder(process.env.RIG_CAPTURE_DIR, ROOT);
    index = { schema: 1, title: 'A recorded journey', ledger: null, mark: '', build: 'unknown', startedAt: new Date().toISOString(), finishedAt: null, result: 'running', problems: [], people: [], pictures: [] };
  }
  return folder;
}

/**
 * What the index says about the whole journey, before the first browser is opened. ledger and mark come from the journey's own
 * settings (judge-variant.ts), never from what a page says of itself: the mark stands on every page that is recorded.
 */
export function describeCapture(about: { title: string; ledger: Ledger; mark: string; build: string }): void {
  if (captureDir()) save(about);
}

function save(change: Partial<CaptureIndex> = {}): void {
  Object.assign(index!, change);
  for (const [name, text] of [[INDEX, `${JSON.stringify(index, null, 2)}\n`], [PAGE, indexPage(index!)]]) {
    writeFileSync(join(folder!, `${name}.new`), text, { mode: 0o600 });
    renameSync(join(folder!, `${name}.new`), join(folder!, name));
  }
}

/** Everything kept of a person is deleted, for good: `why` names the kind of thing, never the thing. */
function throwAway(person: Person, why: string): void {
  if (person.entry.thrownAway) return;
  Object.assign(person.entry, { thrownAway: why, videos: [] });
  const [gone, kept] = [true, false].map((his) => index!.pictures.filter((one) => (one.person === person.entry.name) === his));
  for (const { file } of gone) rmSync(join(folder!, file), { force: true });
  save({ pictures: kept });
  console.log(`[capture] ${person.entry.label}: the recording is thrown away (${why})`);
}

/** What the page says of itself, or null when it cannot answer now. */
const ask = (page: Page): Promise<PageLook | null> =>
  Promise.race([
    page.evaluate((name) => (window as unknown as Record<string, (() => PageLook) | undefined>)[name]?.() ?? null, LOOK).catch(() => null),
    new Promise<null>((done) => setTimeout(done, 3_000, null)),
  ]);

/** True when the page was looked at and shows nothing it may not. */
async function look(person: Person, page: Page): Promise<boolean> {
  if (page.url() === 'about:blank') return true;
  for (const until = Date.now() + LOOK_MS; !person.entry.thrownAway; await new Promise((done) => setTimeout(done, 200))) {
    const seen = await ask(page);
    if (seen) {
      for (const code of seen.codes) codes.add(code);
      const [kind] = [...seen.found, ...whatShows(seen.texts, codes), ...(seen.styled ? [] : ['a page without the hiding style'])];
      if (kind) throwAway(person, kind);
      return !kind;
    }
    if (page.isClosed()) return false; // its last look was made before it closed, or settle() throws the recording away
    if (Date.now() > until) throwAway(person, 'a page that could not be checked');
  }
  return false;
}

/** Runs inside the page: a ring where somebody presses, so that a video shows the press and not only what came of it. */
function showPresses(): void {
  addEventListener(
    'pointerdown',
    ({ clientX, clientY }) => {
      const ring = document.createElement('div');
      ring.setAttribute('aria-hidden', 'true');
      ring.style.cssText = `position:fixed;left:${clientX - 18}px;top:${clientY - 18}px;width:36px;height:36px;box-sizing:border-box;border:3px solid #ff6a3d;border-radius:50%;box-shadow:0 0 0 2px #fff;pointer-events:none;z-index:2147483647`;
      document.documentElement.append(ring);
      setTimeout(() => ring.remove(), 600);
    },
    { capture: true, passive: true },
  );
}

/** Once the browser is closed its video is whole: it gets the person's name, or is deleted. */
function settle(person: Person): void {
  const { entry, raw } = person;
  if (!person.lookedLast) throwAway(person, 'a window that closed before its last look');
  const films = existsSync(raw) ? readdirSync(raw).map((file) => ({ path: join(raw, file), from: statSync(join(raw, file)).birthtimeMs })) : [];
  if (!entry.thrownAway) {
    entry.videos = films.sort((a, b) => a.from - b.from).map(({ path, from }, n) => {
      const file = `${entry.name}${n ? `-${n + 1}` : ''}.webm`;
      renameSync(path, join(folder!, file));
      chmodSync(join(folder!, file), 0o600);
      return { file, from: new Date(from).toISOString() };
    });
  }
  rmSync(raw, { recursive: true, force: true });
  save();
}

/**
 * The recording of one person: `options` for browser.newContext, then `start` before the first page is opened. Both are
 * empty while recording is off.
 */
export function recorder(name: string, label: string, size: { width: number; height: number }): { options: BrowserContextOptions; start(context: BrowserContext): Promise<void> } {
  const dir = captureDir();
  if (!dir) return { options: {}, start: async () => {} };
  if (!index!.ledger) throw new Error('RIG_CAPTURE_DIR is set, and this journey has not said on which ledger it is played (describeCapture): nothing is recorded without that name');
  const same = index!.people.filter((one) => one.name === name || one.name.startsWith(`${name}-`)).length;
  const entry: CapturedPerson = { name: same ? `${name}-${same + 1}` : name, label, screen: `${size.width}x${size.height}`, videos: [], thrownAway: null };
  // Its folder's name and the index keep an unfinished video apart: only settle() gives it a name of its own, and a runner that is
  // told to stop removes it (dropUnfinished).
  const person: Person = { entry, raw: join(dir, `${UNFINISHED}${entry.name}`), context: null, filmedFrom: null, closing: false, lookedLast: false };
  return {
    options: { viewport: size, screen: size, recordVideo: { dir: person.raw, size } },
    async start(context) {
      person.context = context;
      people.set(context, person);
      save({ people: [...index!.people, entry] });
      await context.addInitScript(hideAndWatch, hideAndNameLedger(index!.mark));
      await context.addInitScript(showPresses);
      context.on('page', (page) => {
        person.filmedFrom ??= Date.now();
        page.on('framenavigated', (frame) => {
          if (frame === page.mainFrame()) look(person, page).catch(() => throwAway(person, 'a page that could not be checked'));
        });
        page.on('close', () => {
          if (!person.closing) throwAway(person, 'a window that closed before its last look');
        });
      });
      // The last look is made on the way out, whoever closes this browser. One that is closed for us had none.
      const close = context.close.bind(context);
      context.close = async (options) => {
        const pages = context.pages();
        const clean = await Promise.all(pages.map((page) => look(person, page)));
        person.lookedLast = clean.every(Boolean);
        person.closing = true;
        await close(options);
      };
      context.on('close', () => settle(person));
    },
  };
}

/**
 * A picture of this page as it is now: "07-quote", in the order of the journey. `at` is brought to the middle of the window
 * first. Nothing happens while recording is off, and a picture that cannot be taken does not stop the journey: the end of
 * the test names it.
 */
export async function capture(page: Page, name: string, { step, caption, at }: { step: string; caption: string; at?: Locator }): Promise<void> {
  const person = people.get(page.context());
  if (!person || person.entry.thrownAway) return;
  const file = `${name}.png`;
  try {
    if (!PICTURE_NAME.test(name) || existsSync(join(folder!, file))) throw new Error('no name for a picture, or one that is taken');
    await page.bringToFront();
    await at?.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }), null, { timeout: 5_000 });
    await page.waitForTimeout(HOLD_MS);
    if (!(await look(person, page))) return;
    const png = await page.screenshot({ animations: 'disabled', timeout: 15_000 });
    // Looked at on both sides of the picture: what stands there before and after stood there in between.
    if (!(await look(person, page))) return;
    if (showsQr(png)) return throwAway(person, 'a QR picture');
    writeFileSync(join(folder!, file), png, { mode: 0o600 });
    const videoSecond = person.filmedFrom === null ? null : Math.round((Date.now() - person.filmedFrom) / 1000);
    const words = index!.ledger === 'simulation' ? `${caption} ${SIMULATED}` : caption;
    save({ pictures: [...index!.pictures, { file, person: person.entry.name, step, caption: words, at: new Date().toISOString(), videoSecond }] });
  } catch {
    missing.push(`the picture ${name} could not be taken`);
  }
}

/**
 * When every browser of the journey is closed: writes what it found (outcome.json), finishes the index and checks the whole
 * folder. Answers what is wrong, for the test to say; the index and the record then say "failed" and why. Until that check has
 * come to its end they say so too, so that none that was broken off is taken for a clean one.
 *
 * `found` makes the record for a result and the problems known by then. While recording is off it goes to the file `elsewhere`,
 * looked through like the other. codes: the ticket codes the journey itself has read. least: how many pictures and films
 * the journey keeps when it is whole, if its caller knows (captureFolderProblems); a folder with fewer is a problem then.
 */
export function finishCapture(
  result: FoundByJourney['result'],
  found: (result: FoundByJourney['result'], problems: string[]) => FoundByJourney,
  { codes: own, elsewhere, least = null }: { codes: Iterable<string>; elsewhere: string; least?: { pictures: number; films: number } | null },
): string[] {
  for (const code of own) codes.add(code);
  const write = (file: string, ended: FoundByJourney['result'], known: string[]): string[] => {
    const { text, problems } = keepable(found(ended, known), codes);
    writeFileSync(file, text, { mode: 0o600 });
    return problems.filter((problem) => !known.includes(problem));
  };
  if (!folder || !index) return write(elsewhere, result, []);
  const unchecked = ['the folder was not checked to its end'];
  save({ result: 'failed', problems: unchecked, finishedAt: new Date().toISOString() });
  const problems = [
    ...index.people.flatMap(({ label, thrownAway }) => (thrownAway ? [`${label}: the recording was thrown away (${thrownAway})`] : [])),
    ...missing,
    ...write(join(folder, OUTCOME), 'failed', unchecked),
    ...captureFolderProblems(folder, { codes, least }),
  ];
  const last = problems.length ? 'failed' : result;
  save({ result: last, problems });
  write(join(folder, OUTCOME), last, problems);
  return problems;
}
