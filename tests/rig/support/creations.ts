import { resolve } from 'node:path';
import { expect, test, type Page, type Request, type Response } from '@playwright/test';
import { takeCreationTurns } from '../../../scripts/rehearsal/lib/creation-turns.mjs';
import { loadRig } from './rig';

/**
 * Everything under tests/rig that creates a project, an event or a gift does it through this file: the API allows ten
 * creations a minute for one address, and on a rig every browser is one address (scripts/rehearsal/lib/creation-turns.mjs
 * says how the turns are counted, and why from the answer).
 *
 *   in a browser   await pressToCreate(page, () => page.getByTestId('gift-send').click());
 *   by the API     nothing to do: StudioApi (support/api.ts) sends every creation through createInTurn.
 *
 * Run it again (POST /api/qr/projects/:id/run-again) has a limit of its own on the server, and takes no turn.
 */

/** What the app says for every refusal of a request that came too often (src/api/errorMessages.ts). */
export const LIMIT_SENTENCE = 'Too many requests right now. Others on the same internet connection may count too. Wait a minute, then try again.';
/** The two requests that eventCreateLimiter (server/src/routes/qr.ts) counts. */
export const CREATES = /^\/api\/qr\/(projects|events)$/;
/** The server's window: after this long a refused creation is accepted, whatever was counted before. */
const LIMIT_WINDOW_MS = 60_000;
/** How long a press may take to get its creation answered before the caller's own check of the page takes over. */
const ANSWER_TIMEOUT_MS = 60_000;

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The turns of this rig: one file for each web port, shared by every test process that drives that rig. */
export const takeTurns = (count = 1): Promise<() => void> => takeCreationTurns(resolve('.rig/creation-turns-' + new URL(loadRig().web).port), count);

/** The limit was met although every creation takes a turn: say it in the output of the run, never only in a longer time. */
function sayLimitMet(where: string, waitMs: number) {
  const said = `the server's limit of ten creations a minute was met ${where}; waiting ${Math.round(waitMs / 1000)} s as told, then asking once more`;
  console.log('[creations] ' + said);
  test.info().annotations.push({ type: 'creation limit met', description: said });
}

/** One press, with its turns. Resolves to the answer that named the limit, or to null when there was none. */
async function pressInTurn(page: Page, press: () => Promise<unknown>, count: number, turns?: () => void): Promise<Response | null> {
  const answered = turns ?? (await takeTurns(count));
  const creates = (request: Request) => request.method() === 'POST' && CREATES.test(new URL(request.url()).pathname);
  let left = count;
  let settle: (refused: Response | null) => void = () => {};
  const outcome = new Promise<Response | null>((done) => (settle = done));
  const over = (refused: Response | null) => {
    page.off('response', onResponse).off('requestfailed', onFailed);
    answered();
    settle(refused);
  };
  const onResponse = (response: Response) => {
    if (!creates(response.request())) return;
    left -= 1;
    if (response.status() === 429) over(response);
    else if (left === 0 || !response.ok()) over(null);
  };
  const onFailed = (request: Request) => creates(request) && over(null); // its answer was lost: the server may have counted it
  page.on('response', onResponse).on('requestfailed', onFailed);
  await press();
  // No creation was answered in this time: the page says why, and the caller's own check reads it. The turn stays on its
  // way, and is still noted when a late answer comes.
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((done) => (timer = setTimeout(done, ANSWER_TIMEOUT_MS, null)));
  return Promise.race([outcome, late]).finally(() => clearTimeout(timer));
}

/**
 * BROWSER. Waits for a turn, presses the button that creates a gift or a project (`count`: 2 for an event, which is a
 * project and an event), and returns when the server has answered. `turns`: taken beforehand with takeTurns, where the
 * press must not wait.
 *
 * Should the page name the limit all the same, that is a step of its own: the page's sentence is asserted, the time the
 * answer names is waited out, and "Try again" (in the wizard: Create) is pressed once. A second refusal fails with the sentence.
 */
export async function pressToCreate(page: Page, press: () => Promise<unknown>, { count = 1, turns }: { count?: number; turns?: () => void } = {}): Promise<void> {
  const refused = await pressInTurn(page, press, count, turns);
  if (!refused) return;
  await test.step('the page names the limit on creations: wait as it says, and press Try again once', async () => {
    await expect(page.getByText(LIMIT_SENTENCE).first(), 'the page names the limit').toBeVisible();
    const waitMs = (Number(refused.headers()['retry-after']) * 1000 || LIMIT_WINDOW_MS) + 1000;
    sayLimitMet('on the page', waitMs);
    await sleep(waitMs);
    const tryAgain = page.getByTestId('gift-continue').or(page.getByTestId('wizard-submit'));
    const left = new URL(refused.url()).pathname.endsWith('/events') ? 1 : count;
    if (await pressInTurn(page, () => tryAgain.click(), left)) throw new Error(`Met twice, a minute apart: "${LIMIT_SENTENCE}"`);
  });
}

/** API. One creation, in its turn. A refusal is said, waited out and asked again once; a second one fails with the page's sentence. */
export async function createInTurn<T extends { status: number }>(create: () => Promise<T>): Promise<T> {
  const once = async () => {
    const answered = await takeTurns();
    return create().finally(answered);
  };
  const answer = await once();
  if (answer.status !== 429) return answer;
  sayLimitMet('by a request of the test itself', LIMIT_WINDOW_MS + 1000);
  await sleep(LIMIT_WINDOW_MS + 1000);
  const again = await once();
  if (again.status === 429) throw new Error(`Met twice, a minute apart, by a request of the test itself: "${LIMIT_SENTENCE}"`);
  return again;
}
