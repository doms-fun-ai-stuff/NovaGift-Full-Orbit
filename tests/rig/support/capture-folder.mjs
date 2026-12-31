// The folder a recorded journey is kept in: where it may be, what its index looks like, and the check that can be run on it
// afterwards, by anyone, without a rig, a browser or a network:
//   node tests/rig/support/capture-folder.mjs <folder>
// The check knows no ticket code of the run (none is kept anywhere): it looks for the form of one, and for links, tokens,
// secret keys and signed bytes, in every kept text and file name; for a QR picture in every picture; and for files that do
// not belong there. The recorder runs it too, at the end, with the run's own codes.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { evidenceLeaks } from '../../../scripts/rehearsal/lib/evidence-leaks.mjs';
import { whatShows } from './capture-safety.mjs';

const require = createRequire(import.meta.url);

export const INDEX = 'index.json';
export const PAGE = 'index.html';
/** What the journey found: what the page said and what the ledger says, apart. */
export const OUTCOME = 'outcome.json';
const TEXTS = [INDEX, PAGE, OUTCOME];
/** The ledgers a journey is recorded on, as the index names them. */
export const LEDGERS = Object.freeze(['simulation', 'testnet']);
/** The end of every caption on the simulation: a picture is passed on with its caption, and without the page around it. */
export const SIMULATED = '(simulated)';
/** Pictures are named by their place in the journey: "07-quote". */
export const PICTURE_NAME = /^\d\d-[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * How the folder of a person's film is named until it is finished: nobody has looked through such a film to its end. The
 * recorder (capture.ts) removes it when that person's browser is closed.
 */
export const UNFINISHED = '.unfinished-';
/**
 * Which run this is. The runner makes the folder's films go when it is told to stop, and the journey, another process, makes the
 * folder: so the runner's number for the run goes to what it starts, by the environment, and only while a run is recorded.
 */
const RUN_FORM = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const RUN = RUN_FORM.test(process.env.RIG_CAPTURE_RUN ?? '') ? process.env.RIG_CAPTURE_RUN : randomUUID();
if (process.env.RIG_CAPTURE_DIR) process.env.RIG_CAPTURE_RUN = RUN;
/** The mark that the run leaves in the folder it made: its number, and nothing else. It goes with the last unfinished film. */
export const RUN_MARK = '.capture-run';
/** What the mark in this folder says, or null when there is none, or something else lies there. */
function markIn(folder) {
  try {
    const path = join(folder, RUN_MARK);
    const said = lstatSync(path).isFile() ? readFileSync(path, 'utf8') : '';
    return RUN_FORM.test(said) ? said : null;
  } catch {
    return null;
  }
}

/**
 * Removes such films, but only from the folder that this very run made (its mark says so): a name proves nothing, and another
 * folder's films may be all that is left of another run. Of each it removes the videos, which are all a browser writes there,
 * and then the empty folder: one that holds anything else stays, for a person to look at, and the check of the folder reports
 * it. Answers how many are gone.
 */
export function dropUnfinished(folder) {
  if (markIn(folder) !== RUN) return 0;
  const films = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name.startsWith(UNFINISHED));
  let gone = 0;
  for (const { name } of films) {
    const film = join(folder, name);
    try {
      for (const entry of readdirSync(film, { withFileTypes: true })) if (entry.isFile() && extname(entry.name) === '.webm') unlinkSync(join(film, entry.name));
      rmdirSync(film);
      gone += 1;
    } catch {
      // It stays, and so does the mark.
    }
  }
  if (gone === films.length) unlinkSync(join(folder, RUN_MARK));
  return gone;
}

/** Why a run may not keep its pictures in this folder, or null. Nothing is made or changed here. */
export function captureFolderProblem(folder, root) {
  const path = resolve(folder);
  // A link on the way decides where the folder really is: the nearest part of the path that exists is followed.
  let there = path;
  while (!existsSync(there)) there = dirname(there);
  const real = join(realpathSync(there), relative(there, path));
  const top = realpathSync(root);
  if (real === top || real.startsWith(top + sep)) {
    if (relative(top, real).split(sep)[0] === '.rig') return 'is inside .rig, where the keys of the rig are';
    if (spawnSync('git', ['check-ignore', '-q', '--', real], { cwd: top }).status !== 0) return 'is inside the repository, where its files could be committed: name a folder outside it';
  }
  const stat = lstatSync(real, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isDirectory()) return 'is not a folder';
  const own = markIn(real) === RUN; // this run made it, and has kept nothing in it yet
  if (readdirSync(real).some((name) => !(own && name === RUN_MARK))) return 'is not empty: every run keeps a folder of its own';
  if (stat.mode & 0o077) return 'can be opened by others on this machine: name a new folder, it is made for you alone';
  return null;
}

/** Makes the folder, for its owner alone, with the mark of this run, and answers where it is. */
export function prepareCaptureFolder(folder, root) {
  const problem = captureFolderProblem(folder, root);
  if (problem) throw new Error(`RIG_CAPTURE_DIR ${problem}`);
  mkdirSync(resolve(folder), { recursive: true, mode: 0o700 });
  const real = realpathSync(folder);
  if (markIn(real) !== RUN) writeFileSync(join(real, RUN_MARK), RUN, { flag: 'wx', mode: 0o600 });
  return real;
}

/** Whether this PNG shows a QR picture, whatever it says. */
export function showsQr(png) {
  const { PNG } = require('pngjs');
  const jsQR = require('jsqr');
  const { width, height, data } = PNG.sync.read(png);
  const found = (jsQR.default ?? jsQR)(new Uint8ClampedArray(data.buffer, data.byteOffset, data.length), width, height);
  return Boolean(found?.binaryData?.length);
}

const html = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** The index as a plain page: no script, no request, only the files beside it. */
export function indexPage(index) {
  const person = (name) => index.people.find((one) => one.name === name);
  const steps = [...new Set(index.pictures.map(({ step }) => step))];
  const film = (one) =>
    one.thrownAway
      ? `<p>${html(one.label)}: the recording was thrown away (${html(one.thrownAway)}).</p>`
      : one.videos.length
        ? one.videos.map(({ file, from }) => `<figure><video controls preload="metadata" src="${html(file)}"></video><figcaption><b>${html(index.mark)}</b><br>${html(one.label)}, ${html(one.screen)}, from ${html(from)}: <a href="${html(file)}">${html(file)}</a></figcaption></figure>`).join('\n')
        : `<p>${html(one.label)}: no video.</p>`;
  const picture = (one) =>
    `<figure><a href="${html(one.file)}"><img loading="lazy" src="${html(one.file)}" alt="${html(one.caption)}"></a><figcaption><b>${html(one.file.slice(0, 2))}</b> ${html(person(one.person)?.label ?? one.person)}: ${html(one.caption)} <small>${html(one.at)}${one.videoSecond === null ? '' : `, video at ${clock(one.videoSecond)}`}</small></figcaption></figure>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${html(index.title)}</title>
<style>
body { font: 16px/1.5 system-ui, sans-serif; margin: 2rem auto; max-width: 1100px; padding: 0 1rem; color: #16202e; background: #fff; }
figure { margin: 1.5rem 0; } figcaption { margin-top: .4rem; } small { color: #5a6675; }
img, video { max-width: 100%; max-height: 80vh; border: 1px solid #ccd3dc; border-radius: 6px; }
</style>
</head>
<body>
<h1>${html(index.title)}</h1>
<p><b>${html(index.mark)}</b></p>
<p>Build ${html(index.build)}. Started ${html(index.startedAt)}${index.finishedAt ? `, finished ${html(index.finishedAt)}` : ''}. The journey: <b>${html(index.result)}</b>.</p>${index.problems?.length ? `\n<ul>${index.problems.map((problem) => `<li>${html(problem)}</li>`).join('')}</ul>` : ''}
<p>In the pictures and the video the places where the app shows a ticket's code or a QR picture are hidden. A ticket's code or a claim link anywhere else, a sign-in token and a secret key are not hidden but searched for, all the way through, and so is a QR picture in every picture: a recording in which one is found is thrown away. What the pages said and what the ledger says stand apart in <a href="${OUTCOME}">${OUTCOME}</a>.</p>
<h2>Video</h2>
${index.people.map(film).join('\n')}
${steps.map((step) => `<h2>${html(step)}</h2>\n${index.pictures.filter((one) => one.step === step).map(picture).join('\n')}`).join('\n')}
</body>
</html>
`;
}

/** A ticket code standing by itself: eight signs of the alphabet the server makes codes from (server/src/lib/ids.ts), a letter among them. */
const CODE_FORM = /(?<![A-Za-z0-9])(?=[2-9]*[A-HJ-NP-Z])[A-HJ-NP-Z2-9]{8}(?![A-Za-z0-9])/;

/** What one kept text holds that it may not: kinds only. */
export function textProblems(text, codes = []) {
  const problems = whatShows([text], codes);
  if (CODE_FORM.test(text)) problems.push('a word in the form of a ticket code');
  return [...problems, ...evidenceLeaks(text)];
}

/**
 * What a journey found, as a text that may be kept: it is looked through before it is written. A line that a page said and that
 * holds what nobody may read is left out, and the record says "failed" and why. When such a thing stands anywhere else in it,
 * only what the journey was is left. codes: the run's own.
 */
export function keepable(outcome, codes = []) {
  const problems = [...outcome.problems];
  const leftOut = (what, kinds) => {
    const problem = `${OUTCOME}: ${what} is left out${kinds}`;
    if (!problems.includes(problem)) problems.push(problem);
  };
  const written = (kept) => `${JSON.stringify(problems.length ? { ...kept, result: 'failed', problems } : kept, null, 2)}\n`;
  const whatThePagesSaid = outcome.whatThePagesSaid.map((one) => {
    const kinds = textProblems(JSON.stringify(one, null, 2), codes).join(', ');
    if (!kinds) return one;
    leftOut('a line that a page said', ` (${one.what}): ${kinds}`);
    return { step: one.step, who: one.who, what: one.what, at: one.at, text: `(left out: ${kinds})` };
  });
  const text = written({ ...outcome, whatThePagesSaid });
  const kinds = textProblems(text, codes).join(', ');
  if (!kinds) return { text, problems };
  leftOut('what the journey found', `: ${kinds}`);
  const { schema, journey, ledger, build, startedAt, finishedAt } = outcome;
  return { text: written({ schema, journey, ledger, build, startedAt, finishedAt }), problems };
}

const PNG_START = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const WEBM_START = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

/**
 * Everything that is wrong with a finished folder; an empty list when it may be shown. codes: the run's own, if known. least:
 * { pictures, films }, how many the caller knows that the journey keeps when it is whole. Without it a folder with few of them,
 * or none, is no problem here: this check cannot know what the journey was. With it only real ones count: listed, there, a PNG
 * or a video by its first bytes, and for a film with something after them.
 */
export function captureFolderProblems(folder, { codes = [], least = null } = {}) {
  if (least && ![least.pictures, least.films].every((count) => Number.isInteger(count) && count >= 0)) throw new TypeError('least names how many pictures and how many films: two whole numbers');
  const problems = [];
  const good = { pictures: 0, films: 0 };
  const say = (file, what) => problems.push(`${file}: ${what}`);
  if ((lstatSync(folder).mode & 0o077) !== 0) problems.push('the folder can be opened by others on this machine');
  const files = readdirSync(folder, { withFileTypes: true });
  let index = null;
  try {
    index = JSON.parse(readFileSync(join(folder, INDEX), 'utf8'));
  } catch {
    say(INDEX, 'is missing or cannot be read');
  }
  const listed = new Set([...TEXTS, ...(index?.pictures ?? []).map(({ file }) => file), ...(index?.people ?? []).flatMap(({ videos }) => videos.map(({ file }) => file))]);
  for (const entry of files) {
    if (entry.name === RUN_MARK && markIn(folder)) continue; // the number of a run, and nothing else
    // A name can carry a code too, so a file that does not belong here is not named.
    if (!listed.has(entry.name)) {
      problems.push(`a ${entry.isFile() ? `file of the kind "${/^\.[a-z0-9]{1,5}$/.test(extname(entry.name)) ? extname(entry.name) : 'other'}"` : 'folder or link'} that the index does not list`);
      continue;
    }
    const path = join(folder, entry.name);
    if (!entry.isFile()) {
      say(entry.name, 'is no plain file');
      continue;
    }
    if ((lstatSync(path).mode & 0o077) !== 0) say(entry.name, 'can be read by others on this machine');
    const bytes = readFileSync(path);
    if (TEXTS.includes(entry.name)) for (const kind of textProblems(bytes.toString('utf8'), codes)) say(entry.name, kind);
    if (entry.name.endsWith('.png')) {
      if (!bytes.subarray(0, 4).equals(PNG_START)) say(entry.name, 'is no PNG');
      else {
        good.pictures += 1;
        if (showsQr(bytes)) say(entry.name, 'shows a QR picture');
      }
    }
    if (entry.name.endsWith('.webm')) {
      if (!bytes.subarray(0, 4).equals(WEBM_START)) say(entry.name, 'is no video');
      else if (bytes.length > WEBM_START.length) good.films += 1;
      else if (least) say(entry.name, 'is an empty video');
    }
  }
  for (const [what, count] of Object.entries(good)) if (least && count < least[what]) problems.push(`only ${count} of at least ${least[what]} ${what}`);
  if (index && !(LEDGERS.includes(index.ledger) && index.mark)) say(INDEX, 'names no ledger: neither the simulation nor Stellar Testnet');
  if (index?.ledger === 'simulation') {
    for (const { file, caption } of index.pictures) if (!String(caption).endsWith(SIMULATED)) say(INDEX, `the caption of ${file} does not end with "${SIMULATED}"`);
  }
  const present = new Set(files.map(({ name }) => name));
  for (const file of listed) if (!present.has(file)) say(file, 'is listed but not there');
  for (const { name, videos, thrownAway } of index?.people ?? []) {
    if (thrownAway && (videos.length || index.pictures.some(({ person }) => person === name))) say(INDEX, `lists pictures or video of ${name}, whose recording was thrown away`);
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const folder = process.argv[2];
  if (!folder || !existsSync(folder)) {
    console.error(`usage: node tests/rig/support/${basename(process.argv[1])} <folder of a recorded journey>`);
    process.exit(2);
  }
  const problems = captureFolderProblems(resolve(folder));
  for (const problem of problems) console.error(`[capture] ${problem}`);
  console.log(problems.length ? `[capture] ${problems.length} problem(s): do not show or pass on this folder` : '[capture] clean: no code, link, token or key in the kept texts, no QR picture, no other file');
  process.exit(problems.length ? 1 : 0);
}
