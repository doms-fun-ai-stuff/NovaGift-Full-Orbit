// Six browsers for the six-person run, one for each person, each with a profile folder of its own that is closed and opened
// again on the last day. Maya uses a touch screen and asks for less movement, Lee a phone; the others sit at a desk.
// A profile holds its person's simulated wallet, so it stays in the run's private folder under .rig and is removed at the
// end; a run that stopped keeps its six, and the next run removes them before it makes its own.
//
// The app's simulated wallet signs without asking, so nobody could decline and nobody could count how often it was asked.
// In these browsers it asks the person first: its module (src/lib/wallet/devWallet.ts) is served with a question in front
// of the signature. Nothing else of the app is changed.
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, devices } from '@playwright/test';
import { isStudioRead } from './six-people-room.mjs';
import { answerPrivacyNotice } from './privacy-notice.mjs';

const DESK = { viewport: { width: 1440, height: 960 } };
const DEVICES = {
  Maya: { viewport: { width: 1180, height: 820 }, hasTouch: true, reducedMotion: 'reduce' },
  Lee: { ...devices['Pixel 5'], defaultBrowserType: undefined },
};
/** Who presses with a finger. */
export const TOUCH = ['Maya', 'Lee'];

/** The simulated wallet's module, asking window.walletAsked(kind) before it signs. A sign-in only signs named values, and moves nothing. */
export function walletThatAsks(source) {
  const signs = 'export function signWithDevWallet(';
  if (!source.includes(signs)) throw new Error('src/lib/wallet/devWallet.ts no longer has the function that signs, so nobody could count or decline an approval');
  return source.replace(signs, 'function signAsApproved(') + `
export async function signWithDevWallet(xdr, networkPassphrase) {
  const { operations } = TransactionBuilder.fromXDR(xdr, networkPassphrase);
  const kind = operations.every(({ type }) => type === 'manageData') ? 'sign-in' : 'payment';
  if (!(await window.walletAsked(kind))) throw new Error('The user declined the request');
  return signAsApproved(xdr, networkPassphrase);
}
`;
}

/** Removes the profiles of every earlier run under `root`, and nothing else of them. Answers how many runs had some. */
export function forgetEarlierProfiles(root) {
  if (!existsSync(root)) return 0;
  const kept = readdirSync(root).map((run) => join(root, run, 'profiles')).filter((folder) => existsSync(folder));
  for (const folder of kept) rmSync(folder, { recursive: true, force: true });
  return kept.length;
}

/**
 * `folder`: where the profiles are made. `people`: { name: { keys } }. `onStudioRead` is told of every Studio read of any
 * page. Each browser starts signed out, as at a first visit.
 */
export function createBrowsers({ folder, web, people, onStudioRead }) {
  const open = {}; // by person: { context, page }
  const asked = Object.fromEntries(Object.keys(people).map((person) => [person, { payment: 0, 'sign-in': 0, declineNext: false }]));
  const refusals = []; // answers of 400 and more, with every id cut: what a finding needs

  async function start(person) {
    const context = await chromium.launchPersistentContext(join(folder, person), { baseURL: web, timezoneId: 'UTC', ...(DEVICES[person] ?? DESK), args: ['--disk-cache-size=1000000'] });
    await context.exposeBinding('walletAsked', (_source, kind) => {
      const wallet = asked[person];
      wallet[kind] += 1;
      if (kind !== 'payment' || !wallet.declineNext) return true;
      wallet.declineNext = false;
      return false;
    });
    await context.route(/\/src\/lib\/wallet\/devWallet\.ts(?:\?|$)/, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, body: walletThatAsks(await response.text()) });
    });
    await context.addInitScript((secret) => {
      if (localStorage.getItem('novagift_dev_wallet_secret')) return;
      localStorage.setItem('novagift_dev_wallet_secret', secret);
      sessionStorage.setItem('novagift:dev-wallet-disconnected', '1'); // a first visit: nobody is signed in yet
    }, people[person].keys.secret());
    context.on('request', (request) => {
      if (isStudioRead(request.method(), new URL(request.url()).pathname, !!request.headers().authorization)) onStudioRead();
    });
    context.on('response', (response) => {
      const { pathname } = new URL(response.url());
      if (response.status() >= 400 && /^\/(?:api|auth)\//.test(pathname)) refusals.push({ at: new Date().toISOString(), person, answer: response.status() + ' ' + response.request().method() + ' ' + pathname.replace(/[^/]{16,}/g, (id) => id.slice(0, 3) + '…') });
    });
    const page = context.pages()[0] ?? (await context.newPage());
    page.setDefaultTimeout(30_000);
    page.setDefaultNavigationTimeout(60_000);
    // Like every first visit: the privacy banner is answered with "Necessary Only" whenever it is in the way.
    await answerPrivacyNotice(page);
    open[person] = { context, page };
    return page;
  }
  const close = async (person) => {
    await open[person]?.context.close();
    delete open[person];
  };

  /** A browser nobody signs in on, without a profile: what a link alone shows. The caller closes it. */
  async function stranger() {
    const browser = await chromium.launch();
    const context = await browser.newContext({ baseURL: web, timezoneId: 'UTC', ...DESK });
    await context.addInitScript(() => sessionStorage.setItem('novagift:dev-wallet-disconnected', '1'));
    return { page: await context.newPage(), close: () => browser.close() };
  }

  return {
    start,
    close,
    stranger,
    page: (person) => open[person].page,
    /** How often this person's wallet was asked so far: { payment, 'sign-in' }. */
    asked: (person) => ({ payment: asked[person].payment, 'sign-in': asked[person]['sign-in'] }),
    /** The next payment this person is asked for is declined, once. */
    declineNext: (person) => void (asked[person].declineNext = true),
    refusals,
    closeAll: () => Promise.all(Object.keys(open).map(close)),
    /** Closes all six and removes their profiles from the disk. */
    async remove() {
      await Promise.all(Object.keys(open).map(close));
      rmSync(folder, { recursive: true, force: true });
    },
  };
}
