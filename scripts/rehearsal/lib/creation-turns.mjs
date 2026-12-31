// Turns for the API's limit on new projects and events: 10 a minute for one address (eventCreateLimiter in
// server/src/routes/qr.ts). On a rig every browser and every test process is one address, and a gift is a project,
// so everything under tests/rig that creates one takes its turn here (tests/rig/support/creations.ts).
//
// The server counts a creation when the request ARRIVES, in a 60 second window that opens with the first arrival.
// So a turn here counts from the moment its request was seen ANSWERED, not from the moment it was taken; until then
// it is on its way, and counts as well. Whatever a slow machine does to the time between taking a turn and the
// request reaching the server, no window of the server's then holds more than TURNS_A_WINDOW: take the turn of that
// window that was taken last. Every other one was then either still on its way, or had been answered inside that same
// window, less than 60 seconds before. Both count, so the last one was given only if the others were at most eight.
// (The rule this replaces stamped a turn when it was taken. A first burst that reached the server three seconds late
// then shared its window with the next burst, and eight of nine were refused: creation-turns.test.mjs.)
//
// The turns live in one file for each rig, shared by every process that uses the rig. A line is a fact ("taken",
// "answered" or "returned", an id, a time) and is only ever appended, so there is no lock that a stopped process
// could leave behind. The file outlives a restart of the rig. The server then starts counting from nothing while the
// file still counts the last minute's turns: that costs a wait of a minute at most, and is never too early.
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname } from 'node:path';

/** One fewer than the server allows, for a creation made by hand while a test runs. */
export const TURNS_A_WINDOW = 9;
/** A second longer than the server's window. */
export const WINDOW_MS = 61_000;
/**
 * A turn whose request was never seen answered (its test failed first, or its process was stopped) is taken to
 * have been answered this long after it was taken. Longer than any wait of a spec between a turn and its request,
 * so it is never too early, and short enough that a lost turn does not hold the others up for good.
 */
export const UNSEEN_MS = 150_000;

/** @typedef {{ id: string, takenAt: number, answeredAt?: number }} Turn */

/** The turns a file holds, in the order they were taken; a line that is cut short is no fact. @param {string} text @returns {Turn[]} */
export function readTurns(text) {
  /** @type {Map<string, Turn>} */
  const turns = new Map();
  for (const line of text.split('\n').slice(0, -1)) {
    const [fact, id, at] = line.split(' ');
    const turn = turns.get(id);
    if (fact === 'taken') turns.set(id, { id, takenAt: Number(at) });
    if (fact === 'returned') turns.delete(id);
    if (fact === 'answered' && turn && turn.answeredAt === undefined) turn.answeredAt = Number(at);
  }
  return [...turns.values()];
}

/**
 * The turns that count at `now`. One taken more than a window ahead of now was written before the clock was set back
 * (a rehearsal with the clock some weeks ahead leaves such turns): it says nothing of the last minute, and counting it
 * would hold everyone up until its day comes.
 * @param {Turn[]} turns @param {number} now
 */
export const counted = (turns, now) =>
  turns.filter((turn) => turn.takenAt <= now + WINDOW_MS && now < (turn.answeredAt ?? turn.takenAt + UNSEEN_MS) + WINDOW_MS);

/** Whether turn `id` stands: with the turns written down before it that still count, it fits the window. @param {Turn[]} turns @param {string} id @param {number} now */
export const stands = (turns, id, now) => counted(turns.slice(0, turns.findIndex((turn) => turn.id === id)), now).length < TURNS_A_WINDOW;

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/**
 * Waits for a turn to create one project or event, or for `count` turns at once (an event is made of a project and
 * an event). Resolves to `answered`: call it once the requests have been answered, or can no longer be made.
 * @param {string} file the turns of one rig
 * @param {number} [count]
 * @param {{ now?: () => number, sleep?: (ms: number) => Promise<void> }} [clock] for tests
 * @returns {Promise<() => void>}
 */
export async function takeCreationTurns(file, count = 1, { now = Date.now, sleep = pause } = {}) {
  if (count > TURNS_A_WINDOW) throw new Error(`${count} turns were asked for at once, and a minute has ${TURNS_A_WINDOW}`);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const ids = Array.from({ length: count }, (_, n) => `${randomBytes(6).toString('hex')}.${n + 1}`);
  const write = (fact) => appendFileSync(file, ids.map((id) => `${fact} ${id} ${now()}\n`).join(''), { mode: 0o600 });
  const turns = () => readTurns(readFileSync(file, { encoding: 'utf8', flag: 'a+' }));
  for (;;) {
    if (counted(turns(), now()).length + count <= TURNS_A_WINDOW) {
      write('taken');
      // Two processes can both have seen the last free place. The order of the lines decides, and the later one waits.
      if (stands(turns(), ids[count - 1], now())) break;
      write('returned');
    }
    await sleep(1000);
  }
  let noted = false;
  return () => {
    if (!noted) write('answered');
    noted = true;
  };
}
