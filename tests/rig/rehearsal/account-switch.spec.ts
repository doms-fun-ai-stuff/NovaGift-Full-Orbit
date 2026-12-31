import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { StudioApi } from '../support/api';
import { appStarted } from '../support/browser';
import { pressToCreate } from '../support/creations';
import { friendbot } from '../support/ledger';
import { createQrEventPaced, paymentsInto } from '../support/rehearsal-kit';
import { loadRig, type Rig } from '../support/rig';
import { claimAndThankWithReplyKey } from '../support/thanks';
import { sendGift } from './thanks-kit';
import { answerPrivacyNotice } from '../../../scripts/rehearsal/lib/privacy-notice.mjs';

/**
 * Two wallets, one shared browser. Wallet A signs in and has a project, a contact,
 * a notification and an activity row. A opens a page (the projects list, contacts,
 * activity, A's own project page) whose answers are held on the way back
 * (page.route), disconnects, and wallet B connects in the same tab; only then do
 * A's answers arrive. Nothing of A's may be in the page while the header
 * shows anyone but A or the stored session belongs to anyone but A: the page is
 * watched at every DOM change and every animation frame, not only at the end. The
 * same holds after a reload, after switching back to A (nothing of B's), and when
 * the wallet changes account underneath the page without a disconnect.
 *
 * Sim only: the dev wallet signs with the key stored in this browser, so "another
 * person connects their wallet" is the header's Disconnect, another key, Connect.
 * The server has no notification or activity for a front-door gift in this build,
 * so each wallet's own answer to /api/notifications and /api/activity gets one
 * marked row added on the way back (by the session the request carried).
 */

const SETTLE_MS = 2500;
const short = (publicKey: string) => `${publicKey.slice(0, 4)}${publicKey.slice(-4)}`;

interface Wallet {
  name: 'A' | 'B';
  keys: Keypair;
  /** A word only this wallet's data carries. */
  tag: string;
  /** The wallet's own project (its page is where a sender watches a gift). */
  projectId: string;
}

type Kind = 'projects' | 'project' | 'contacts' | 'notifications' | 'activity';
const LISTS: Record<string, Kind> = { '/api/qr/projects': 'projects', '/api/contacts': 'contacts', '/api/notifications': 'notifications', '/api/activity': 'activity' };
/** The private read a request is: one of the lists, or one project's own page. */
const kindOf = (pathname: string): Kind | null => LISTS[pathname] ?? (/^\/api\/qr\/projects\/[^/]+$/.test(pathname) ? 'project' : null);

/** The wallet a request's session belongs to (the token's subject). The token itself is never kept. */
function subjectOf(route: Route): string | null {
  const bearer = route.request().headers().authorization?.split(' ')[1];
  try {
    return (JSON.parse(Buffer.from(bearer!.split('.')[1], 'base64url').toString()) as { sub?: string }).sub ?? null;
  } catch {
    return null;
  }
}

/** The owner's own marked row, added to the answer its own session received. */
function marked(kind: Kind, owner: Wallet, body: string): string {
  if (kind !== 'notifications' && kind !== 'activity') return body;
  const json = JSON.parse(body) as { data?: Record<string, unknown> };
  if (!json.data) return body;
  if (kind === 'notifications') {
    const data = json.data as { totalUnread: number; recentNotifications: unknown[] };
    data.totalUnread += 1;
    data.recentNotifications.unshift({ id: `n-${owner.tag}`, type: 'system', title: `${owner.tag} notification`, message: `A private update for wallet ${owner.name}`, timestamp: Date.now(), read: false });
  } else {
    const data = json.data as { items: unknown[] };
    data.items.unshift({ id: `act-${owner.tag}`, type: 'sent', amount: '3', currency: 'XLM', status: 'completed', date: new Date().toISOString(), from: owner.keys.publicKey(), to: `${owner.tag}-activity` });
  }
  return JSON.stringify(json);
}

/** Runs in the page before its scripts: reports every wallet's tag found in the page, with who the page says is signed in. */
function watchPage(tags: Array<[string, string]>) {
  const told = new Set<string>();
  const KINDS: Array<[string, (tag: string) => string]> = [
    ['project', (tag) => `${tag} project`],
    ['contact', (tag) => `${tag} contact`],
    ['notification', (tag) => `${tag} notification`],
    ['activity', (tag) => `${tag}-activity`],
  ];
  const look = (when: 'dom' | 'frame') => {
    const text = document.body?.textContent ?? '';
    const found = tags.flatMap(([owner, tag]) => KINDS.filter(([, mark]) => text.includes(mark(tag))).map(([kind]) => [owner, kind]));
    if (!found.length) return;
    const tip = document.querySelector('.nova-wallet-tip')?.textContent ?? '';
    const shown = /Disconnect (G\S{3})\.\.\.(\S{4})/.exec(tip);
    let session = 'none';
    try {
      const payload = localStorage.getItem('auth_token')?.split('.')[1];
      if (payload) {
        const sub = String((JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: string }).sub);
        session = sub.slice(0, 4) + sub.slice(-4);
      }
    } catch {
      session = 'unreadable';
    }
    for (const [owner, kind] of found) {
      const line = [owner, kind, shown ? shown[1] + shown[2] : 'none', session, when, location.pathname].join('|');
      if (told.has(line)) continue;
      told.add(line);
      void (window as unknown as { __sighting: (line: string) => Promise<void> }).__sighting(line);
    }
  };
  new MutationObserver(() => look('dom')).observe(document, { subtree: true, childList: true, characterData: true });
  const frame = () => {
    look('frame');
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

test('Account switch in a shared browser: nothing of the previous wallet is shown, and its late answers are dropped', async ({ browser }, testInfo) => {
  const rig = loadRig();
  test.skip(rig.mode !== 'sim', 'the wallet switch is modelled with the dev wallet (sim mode only)');
  test.setTimeout(8 * 60_000);
  const run = Date.now().toString(36).toUpperCase();
  const A: Wallet = { name: 'A', keys: Keypair.random(), tag: `ZQA${run}`, projectId: '' };
  const B: Wallet = { name: 'B', keys: Keypair.random(), tag: `ZQB${run}`, projectId: '' };
  const wallets = [A, B];
  const nameOf = (shortKey: string) => wallets.find((w) => short(w.keys.publicKey()) === shortKey)?.name ?? shortKey;

  // Each wallet's own data, made the way its owner would: signed in, through the API.
  for (const wallet of wallets) {
    await friendbot(rig, wallet.keys.publicKey());
    const api = await StudioApi.signIn(rig, wallet.keys);
    const created = await api.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: `${wallet.tag} project`, assetCode: 'XLM', budget: '3' });
    expect(created.status).toBe(200);
    wallet.projectId = created.body.project.id;
    expect((await api.raw('POST', '/api/contacts', { displayName: `${wallet.tag} contact`, email: `${wallet.tag.toLowerCase()}@inbox.test`, tags: [] })).status, `wallet ${wallet.name}'s contact is saved`).toBeLessThan(300);
  }

  const context: BrowserContext = await browser.newContext({ baseURL: rig.web, viewport: { width: 1440, height: 960 }, timezoneId: 'UTC' });
  // The dev wallet's key: A's at first; a key the test puts there later (the switch) survives reloads.
  await context.addInitScript((secret) => {
    if (!localStorage.getItem('novagift_dev_wallet_secret')) localStorage.setItem('novagift_dev_wallet_secret', secret);
  }, A.keys.secret());

  // What the page showed, and when: [phase, owner of the data, which data, wallet in the header, session's wallet, dom|frame, path].
  let phase = 'setup';
  const sightings: string[][] = [];
  await context.exposeBinding('__sighting', (_source, line: string) => {
    const [owner, kind, shown, session, when, path] = line.split('|');
    // A project's ID is cut after three characters before it reaches any report.
    sightings.push([phase, owner, kind, nameOf(shown), nameOf(session), when, path.replace(/(\/studio\/projects\/)([^/]{3})[^/]*/, '$1$2…')]);
  });
  await context.addInitScript(watchPage, wallets.map((w) => [w.name, w.tag] as [string, string]));

  // A's answers can be held on the way back; each wallet's notifications and activity get its marked row.
  let holdFor: Wallet | null = null;
  const held: Array<{ kind: Kind; release: () => void }> = [];
  await context.route('**/api/**', async (route) => {
    const kind = kindOf(new URL(route.request().url()).pathname);
    const owner = wallets.find((w) => w.keys.publicKey() === subjectOf(route));
    if (route.request().method() !== 'GET' || !kind || !owner) return route.continue();
    const response = await route.fetch().catch(() => null); // the server has answered A; the answer is now "on its way"
    if (!response) return route.abort().catch(() => {});
    // The page may have gone while its answer was being read (a reload): nothing to deliver.
    const text = await response.text().catch(() => null);
    if (text === null) return route.abort().catch(() => {});
    const body = marked(kind, owner, text);
    if (holdFor === owner) await new Promise<void>((release) => held.push({ kind, release }));
    await route.fulfill({ response, body }).catch(() => {}); // the page may have gone (a reload): nothing to deliver
  });

  const page: Page = await context.newPage();
  await answerPrivacyNotice(page);

  const state = () =>
    page.evaluate(() => {
      const tip = document.querySelector('.nova-wallet-tip')?.textContent ?? '';
      const shown = /Disconnect (G\S{3})\.\.\.(\S{4})/.exec(tip);
      let session = 'none';
      try {
        const payload = localStorage.getItem('auth_token')?.split('.')[1];
        if (payload) {
          const sub = String((JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: string }).sub);
          session = sub.slice(0, 4) + sub.slice(-4);
        }
      } catch {
        session = 'unreadable';
      }
      return { header: shown ? shown[1] + shown[2] : 'none', session };
    });
  /** The header shows this wallet and the stored session is its own. */
  const signedInAs = async (wallet: Wallet) => {
    await appStarted(page);
    await expect.poll(state, { message: `wallet ${wallet.name} is connected and signed in`, timeout: 30_000 }).toEqual({ header: short(wallet.keys.publicKey()), session: short(wallet.keys.publicKey()) });
  };
  const power = page.locator('.nova-connect');
  /** Another person takes over the tab: Disconnect in the header, their key in the dev wallet, Connect. No reload. */
  const switchTo = async (wallet: Wallet) => {
    await expect(power).toHaveAttribute('aria-label', 'Disconnect wallet');
    await power.click();
    await expect(power).toHaveAttribute('aria-label', 'Connect wallet');
    await page.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), wallet.keys.secret());
    await power.click();
    await expect(power).toHaveAttribute('aria-label', 'Disconnect wallet');
  };
  /** Opens the bell, lets the panel render, and closes it again (its rows are in the page only while open). */
  const lookAtBell = async () => {
    await page.getByRole('button', { name: /^Notifications, / }).click();
    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
    await page.waitForTimeout(500);
    await page.keyboard.press('Escape');
  };
  const ownRow = (wallet: Wallet) => page.getByText(wallet.tag).first();
  const problems: string[] = [];
  /** A check that is recorded, not thrown, so one run lists everything that is wrong. */
  const check = async (what: string, assertion: () => Promise<void>) => {
    await assertion().catch(() => problems.push(`${phase}: ${what}`));
  };

  const surfaces: Array<{ name: string; path: string; kind: Kind }> = [
    { name: 'projects', path: '/studio/projects', kind: 'projects' },
    { name: 'contacts', path: '/contacts', kind: 'contacts' },
    { name: 'activity', path: '/activity', kind: 'activity' },
  ];

  try {
    for (const surface of surfaces) {
      await test.step(`${surface.name}: A's answers are still on their way when B takes over the tab`, async () => {
        phase = `${surface.name} 1 A signed in`;
        await page.goto(surface.path);
        await signedInAs(A);
        await expect(ownRow(A), `A sees A's own ${surface.name}`).toBeVisible();
        await lookAtBell();

        // A opens the page again; this time the answers to A's requests are held on their way back.
        phase = `${surface.name} 2 A's answers held`;
        holdFor = A;
        await page.reload();
        await expect.poll(() => held.map((h) => h.kind), { message: `A's ${surface.name} and notifications requests are in flight`, timeout: 30_000 }).toEqual(expect.arrayContaining([surface.kind, 'notifications']));

        phase = `${surface.name} 3 B connected, A's answers not yet delivered`;
        await switchTo(B);
        await check('B is signed in with B\'s own session after Connect', () => signedInAs(B));
        holdFor = null;

        phase = `${surface.name} 4 A's late answers delivered to B's tab`;
        for (const answer of held.splice(0)) answer.release();
        await page.waitForTimeout(SETTLE_MS);
        await lookAtBell();
        await check(`B sees B's own ${surface.name}`, () => expect(ownRow(B)).toBeVisible());
        await check('nothing of A is in the page', () => expect(page.getByText(A.tag)).toHaveCount(0));

        phase = `${surface.name} 5 B reloads`;
        await page.reload();
        await check('B is still signed in after the reload', () => signedInAs(B));
        await check(`B sees B's own ${surface.name} after the reload`, () => expect(ownRow(B)).toBeVisible());
        await lookAtBell();
        await check('nothing of A is in the page after the reload', () => expect(page.getByText(A.tag)).toHaveCount(0));

        // B's data is on screen and in memory; A takes the tab back without a reload.
        phase = `${surface.name} 6 back to A`;
        await switchTo(A);
        await check('A is signed in with A\'s own session after Connect', () => signedInAs(A));
        await page.waitForTimeout(SETTLE_MS);
        await lookAtBell();
        await check(`A sees A's own ${surface.name} again`, () => expect(ownRow(A)).toBeVisible());
        await check('nothing of B is in the page', () => expect(page.getByText(B.tag)).toHaveCount(0));

        phase = `${surface.name} 7 A reloads`;
        await page.reload();
        await check('A is still signed in after the reload', () => signedInAs(A));
        await check(`A sees A's own ${surface.name} after the reload`, () => expect(ownRow(A)).toBeVisible());
        await check('nothing of B is in the page after the reload', () => expect(page.getByText(B.tag)).toHaveCount(0));
      });
    }

    await test.step('project page: A leaves the tab on A\'s own project, and its answer arrives after B takes over', async () => {
      phase = 'project page 1 A signed in';
      await page.goto(`/studio/projects/${A.projectId}`);
      await signedInAs(A);
      await expect(ownRow(A), 'A sees A\'s own project page').toBeVisible();

      phase = 'project page 2 A\'s answers held';
      holdFor = A;
      await page.reload();
      await expect.poll(() => held.map((h) => h.kind), { message: 'A\'s project and notifications requests are in flight', timeout: 30_000 }).toEqual(expect.arrayContaining(['project', 'notifications']));

      phase = 'project page 3 B connected, A\'s answers not yet delivered';
      await switchTo(B);
      await check('B is signed in with B\'s own session after Connect', () => signedInAs(B));
      holdFor = null;

      phase = 'project page 4 A\'s late answers delivered to B\'s tab';
      for (const answer of held.splice(0)) answer.release();
      await page.waitForTimeout(SETTLE_MS);
      await lookAtBell();
      await check('B is told this project belongs to another wallet', () => expect(page.getByRole('heading', { name: 'You do not have access to this project' })).toBeVisible());
      await check('nothing of A is in the page', () => expect(page.getByText(A.tag)).toHaveCount(0));

      phase = 'project page 5 B reloads';
      await page.reload();
      await check('B is still signed in after the reload', () => signedInAs(B));
      await check('B is still told this project belongs to another wallet', () => expect(page.getByRole('heading', { name: 'You do not have access to this project' })).toBeVisible());
      await check('nothing of A is in the page after the reload', () => expect(page.getByText(A.tag)).toHaveCount(0));

      phase = 'project page 6 back to A';
      await switchTo(A);
      await check('A is signed in with A\'s own session after Connect', () => signedInAs(A));
      await page.waitForTimeout(SETTLE_MS);
      await check('A sees A\'s own project page again', () => expect(ownRow(A)).toBeVisible());
      await check('nothing of B is in the page', () => expect(page.getByText(B.tag)).toHaveCount(0));
    });

    await test.step('the wallet changes account underneath the page (no Disconnect), then the page reloads', async () => {
      // What a wallet extension does when its owner picks another account: the app is not told to sign out.
      phase = 'account changed 1 A signed in';
      await page.goto('/studio/projects');
      await signedInAs(A);
      await expect(ownRow(A)).toBeVisible();
      phase = 'account changed 2 reload with B\'s account in the wallet';
      await page.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), B.keys.secret());
      await page.reload();
      await check('the header shows B and the session is B\'s own', () => signedInAs(B));
      await page.waitForTimeout(SETTLE_MS);
      await lookAtBell();
      await check('B sees B\'s own projects', () => expect(ownRow(B)).toBeVisible());
      await check('nothing of A is in the page', () => expect(page.getByText(A.tag)).toHaveCount(0));
    });
  } finally {
    for (const answer of held.splice(0)) answer.release();
    // Another wallet's data in the page: the data's owner is not the wallet in the header, or not the session's wallet.
    const leaks = sightings.filter(([, owner, , shown, session]) => owner !== shown || owner !== session);
    const lines = [...new Set(leaks.map(([at, owner, kind, shown, session, when, path]) => `${at}: ${owner}'s ${kind} in the page at ${path} while the header showed ${shown} and the session was ${session}'s (${when})`))];
    testInfo.annotations.push({ type: 'sightings of a wallet\'s data (all, legitimate ones included)', description: String(sightings.length) });
    testInfo.annotations.push({ type: 'another wallet\'s data in the page', description: lines.join(' || ') || 'never' });
    testInfo.annotations.push({ type: 'failed checks', description: problems.join(' || ') || 'none' });
    await context.close();
    expect(lines, 'no wallet\'s data was ever in the page for another wallet').toEqual([]);
    expect(problems, 'every state check held').toEqual([]);
  }
});

/**
 * Review round 3: the cases an independent reviewer found by reading the code.
 * Each one holds an answer on its way back (page.route) or uses a second tab of the same browser, and each
 * failed on the build before the round-3 fix. The same watcher as above runs in every tab.
 */
interface Shared {
  rig: Rig;
  A: Wallet;
  B: Wallet;
  context: BrowserContext;
  page: Page;
  /** Per-wallet API sessions for setup and cross-checks. */
  api: { A: StudioApi; B: StudioApi };
  setPhase: (phase: string) => void;
  newTab: () => Promise<Page>;
  state: (page: Page) => Promise<{ header: string; session: string }>;
  signedInAs: (page: Page, wallet: Wallet, timeout?: number) => Promise<void>;
  /** Disconnect in the header, the other key in the dev wallet, Connect. No reload. */
  switchTo: (page: Page, wallet: Wallet) => Promise<void>;
  lookAtBell: (page: Page) => Promise<void>;
  check: (what: string, assertion: () => Promise<void>) => Promise<void>;
  /** Routes added by a case see every API request first; return false to let the request go on as usual. */
  intercept: (handler: (route: Route) => Promise<boolean>) => void;
  finish: () => Promise<void>;
}

async function share(browser: import('@playwright/test').Browser, testInfo: import('@playwright/test').TestInfo): Promise<Shared> {
  const rig = loadRig();
  const run = `${Date.now().toString(36).toUpperCase()}${Math.floor(Math.random() * 1296).toString(36).toUpperCase()}`;
  const A: Wallet = { name: 'A', keys: Keypair.random(), tag: `ZQA${run}`, projectId: '' };
  const B: Wallet = { name: 'B', keys: Keypair.random(), tag: `ZQB${run}`, projectId: '' };
  const wallets = [A, B];
  const nameOf = (shortKey: string) => wallets.find((w) => short(w.keys.publicKey()) === shortKey)?.name ?? shortKey;
  const api = {} as Shared['api'];
  for (const wallet of wallets) {
    await friendbot(rig, wallet.keys.publicKey());
    const session = await StudioApi.signIn(rig, wallet.keys);
    api[wallet.name] = session;
    const created = await session.raw<{ project: { id: string } }>('POST', '/api/qr/projects', { name: `${wallet.tag} project`, assetCode: 'XLM', budget: '3' });
    expect(created.status).toBe(200);
    wallet.projectId = created.body.project.id;
    expect((await session.raw('POST', '/api/contacts', { displayName: `${wallet.tag} contact`, email: `${wallet.tag.toLowerCase()}@inbox.test`, tags: [] })).status).toBeLessThan(300);
  }

  const context = await browser.newContext({ baseURL: rig.web, viewport: { width: 1440, height: 960 }, timezoneId: 'UTC' });
  await context.addInitScript((secret) => {
    if (!localStorage.getItem('novagift_dev_wallet_secret')) localStorage.setItem('novagift_dev_wallet_secret', secret);
  }, A.keys.secret());
  let phase = 'setup';
  const sightings: string[][] = [];
  await context.exposeBinding('__sighting', (_source, line: string) => {
    const [owner, kind, shown, session, when, path] = line.split('|');
    sightings.push([phase, owner, kind, nameOf(shown), nameOf(session), when, path.replace(/(\/studio\/projects\/)([^/]{3})[^/]*/, '$1$2…')]);
  });
  await context.addInitScript(watchPage, wallets.map((w) => [w.name, w.tag] as [string, string]));

  const handlers: Array<(route: Route) => Promise<boolean>> = [];
  const serve = async (route: Route) => {
    for (const handler of handlers) if (await handler(route)) return;
    const kind = kindOf(new URL(route.request().url()).pathname);
    const owner = wallets.find((w) => w.keys.publicKey() === subjectOf(route));
    if (route.request().method() !== 'GET' || !kind || !owner) return route.continue();
    const response = await route.fetch().catch(() => null);
    if (!response) return route.abort().catch(() => {});
    // The page may have gone while its answer was being read (a case closes it at its end): nothing to deliver.
    const text = await response.text().catch(() => null);
    if (text === null) return route.abort().catch(() => {});
    await route.fulfill({ response, body: marked(kind, owner, text) }).catch(() => {});
  };
  await context.route('**/api/**', serve);
  await context.route('**/auth/sep10/**', async (route) => {
    for (const handler of handlers) if (await handler(route)) return;
    await route.continue();
  });

  const newTab = async () => {
    const tab = await context.newPage();
    await answerPrivacyNotice(tab);
    return tab;
  };
  const page = await newTab();
  const state: Shared['state'] = (tab) =>
    tab.evaluate(() => {
      const tip = document.querySelector('.nova-wallet-tip')?.textContent ?? '';
      const shown = /Disconnect (G\S{3})\.\.\.(\S{4})/.exec(tip);
      let session = 'none';
      try {
        const payload = localStorage.getItem('auth_token')?.split('.')[1];
        if (payload) {
          const sub = String((JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: string }).sub);
          session = sub.slice(0, 4) + sub.slice(-4);
        }
      } catch {
        session = 'unreadable';
      }
      return { header: shown ? shown[1] + shown[2] : 'none', session };
    });
  const signedInAs: Shared['signedInAs'] = async (tab, wallet, timeout = 30_000) => {
    await appStarted(tab);
    await expect.poll(() => state(tab), { message: `wallet ${wallet.name} is connected and signed in`, timeout }).toEqual({ header: short(wallet.keys.publicKey()), session: short(wallet.keys.publicKey()) });
  };
  const switchTo: Shared['switchTo'] = async (tab, wallet) => {
    const power = tab.locator('.nova-connect');
    await expect(power).toHaveAttribute('aria-label', 'Disconnect wallet');
    await power.click();
    await expect(power).toHaveAttribute('aria-label', 'Connect wallet');
    await tab.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), wallet.keys.secret());
    await power.click();
    await expect(power).toHaveAttribute('aria-label', 'Disconnect wallet');
  };
  const lookAtBell: Shared['lookAtBell'] = async (tab) => {
    await tab.getByRole('button', { name: /^Notifications, / }).click();
    await expect(tab.getByRole('heading', { name: 'Notifications' })).toBeVisible();
    await tab.waitForTimeout(500);
    await tab.keyboard.press('Escape');
  };
  const problems: string[] = [];
  const check: Shared['check'] = async (what, assertion) => {
    await assertion().catch(() => problems.push(`${phase}: ${what}`));
  };
  const finish = async () => {
    const leaks = sightings.filter(([, owner, , shown, session]) => owner !== shown || owner !== session);
    const lines = [...new Set(leaks.map(([at, owner, kind, shown, session, when, path]) => `${at}: ${owner}'s ${kind} in the page at ${path} while the header showed ${shown} and the session was ${session}'s (${when})`))];
    testInfo.annotations.push({ type: 'sightings of a wallet\'s data (all, legitimate ones included)', description: String(sightings.length) });
    testInfo.annotations.push({ type: 'another wallet\'s data in the page', description: lines.join(' || ') || 'never' });
    testInfo.annotations.push({ type: 'failed checks', description: problems.join(' || ') || 'none' });
    await context.close();
    expect(lines, 'no wallet\'s data was ever in the page for another wallet').toEqual([]);
    expect(problems, 'every state check held').toEqual([]);
  };
  return { rig, A, B, context, page, api, setPhase: (next) => void (phase = next), newTab, state, signedInAs, switchTo, lookAtBell, check, intercept: (handler) => void handlers.unshift(handler), finish };
}

const pathOf = (route: Route) => new URL(route.request().url()).pathname;
const ownRow = (page: Page, wallet: Wallet) => page.getByText(wallet.tag).first();
const THANK_YOU_ITEM = 'You received a thank-you';

test.describe('Account isolation, review round 3', () => {
  test.skip(() => loadRig().mode !== 'sim', 'the wallet switch is modelled with the dev wallet (sim mode only)');
  test.describe.configure({ timeout: 10 * 60_000 });

  test('1. a sign-in for A that finishes after B connected installs nothing, and B cannot open A\'s thank-you', async ({ browser }, testInfo) => {
    const s = await share(browser, testInfo);
    const { A, B, page } = s;
    const note = `${A.tag} notification of thanks, for the sender only`;
    let heldVerify: Array<() => void> | null = null;
    s.intercept(async (route) => {
      if (!heldVerify || !pathOf(route).endsWith('/auth/sep10/verify')) return false;
      const waiting = heldVerify;
      heldVerify = null; // only A's sign-in is held; B's own goes through
      const response = await route.fetch().catch(() => null); // the server has signed A in; the answer is on its way
      if (!response) return route.abort().then(() => true, () => true);
      await new Promise<void>((release) => waiting.push(release));
      await route.fulfill({ response }).catch(() => {});
      return true;
    });
    await page.addInitScript(() => {
      if (sessionStorage.getItem('qa-drop-session') !== '1') return;
      sessionStorage.removeItem('qa-drop-session');
      localStorage.removeItem('auth_token');
    });
    try {
      s.setPhase('late sign-in 1 A signed in');
      await page.goto('/studio/projects');
      await s.signedInAs(page, A);
      await expect(ownRow(page, A)).toBeVisible();

      // A real private thank-you for A, when this build can make one (the recipient's requests, revision 2).
      let thankYou = 'a marked notification only';
      const gift = await sendGift({ key: A.keys, context: s.context, page, api: s.api.A }, s.rig, { email: `${A.tag.toLowerCase()}-friend@inbox.test`, senderName: 'Wallet A' }).catch(() => null);
      const failed = gift ? await claimAndThankWithReplyKey(s.rig, gift.link, note) : 'the gift could not be sent at the front door';
      if (!failed) {
        await page.goto('/studio/projects');
        await page.getByRole('button', { name: /^Notifications, / }).click();
        await expect(page.getByText(THANK_YOU_ITEM).first(), 'A sees the real thank-you in the bell').toBeVisible({ timeout: 30_000 });
        await page.getByText(THANK_YOU_ITEM).first().click();
        await expect(page.getByTestId('thank-you-text'), 'A can open A\'s own thank-you').toHaveText(note);
        await page.keyboard.press('Escape');
        thankYou = 'a real thank-you, opened by A';
      }
      testInfo.annotations.push({ type: 'thank-you used', description: failed ? `${thankYou} (${failed})` : thankYou });
      // Whatever became of the gift, the case goes on from A's projects page.
      await page.goto('/studio/projects');
      await s.signedInAs(page, A);
      await expect(ownRow(page, A)).toBeVisible();

      s.setPhase('late sign-in 2 A signs in again, the answer is held');
      // As after the 900-second session ran out: the next page load starts without a session. It is removed
      // before that page's own scripts run (not in the page A is looking at, where the watcher would see A's
      // projects on screen with no session for a frame and count it).
      await page.evaluate(() => sessionStorage.setItem('qa-drop-session', '1'));
      const waiting: Array<() => void> = [];
      heldVerify = waiting;
      await page.reload();
      await expect.poll(() => waiting.length, { message: 'A\'s sign-in answer is on its way', timeout: 30_000 }).toBe(1);

      s.setPhase('late sign-in 3 B connected, A\'s sign-in not yet answered');
      await s.switchTo(page, B);
      await s.check('B is signed in with B\'s own session, without waiting for A\'s sign-in', () => s.signedInAs(page, B, 10_000));
      await s.check('B sees B\'s own projects', () => expect(ownRow(page, B)).toBeVisible());

      s.setPhase('late sign-in 4 A\'s sign-in answer delivered to B\'s tab');
      waiting[0]();
      await page.waitForTimeout(SETTLE_MS);
      await s.check('the header shows B and the session is B\'s own', () => s.signedInAs(page, B, 5_000));
      await page.getByRole('button', { name: /^Notifications, / }).click();
      await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
      await page.waitForTimeout(500);
      // B does what a curious person would: opens whatever thank-you the bell offers.
      if (await page.getByText(THANK_YOU_ITEM).first().isVisible()) await page.getByText(THANK_YOU_ITEM).first().click().catch(() => {});
      await page.waitForTimeout(1000);
      await s.check('B is offered no thank-you (B has none)', () => expect(page.getByText(THANK_YOU_ITEM)).toHaveCount(0));
      await s.check('A\'s thank-you text is not in the page', () => expect(page.getByText(note)).toHaveCount(0));
      await page.keyboard.press('Escape');
      await page.keyboard.press('Escape');
      await s.check('nothing of A is in the page', () => expect(page.getByText(A.tag)).toHaveCount(0));
      await s.check('B still sees B\'s own projects', () => expect(ownRow(page, B)).toBeVisible());

      s.setPhase('late sign-in 5 B reloads');
      await page.reload();
      await s.check('B is still signed in after the reload', () => s.signedInAs(page, B));
      await s.check('nothing of A is in the page after the reload', () => expect(page.getByText(A.tag)).toHaveCount(0));
    } finally {
      await s.finish();
    }
  });

  test('2. a second tab: sign-out, another wallet and an account change in one tab reach the other tab', async ({ browser }, testInfo) => {
    const s = await share(browser, testInfo);
    const { A, B, page: tab1 } = s;
    const power = (tab: Page) => tab.locator('.nova-connect');
    /** Moves inside the app, without a new page load: what was held in memory stays in memory. */
    const goInApp = (tab: Page, path: string) =>
      tab.evaluate((to) => {
        history.pushState({}, '', to);
        dispatchEvent(new PopStateEvent('popstate'));
      }, path);
    try {
      s.setPhase('second tab 1 A in both tabs');
      await tab1.goto('/studio/projects');
      await s.signedInAs(tab1, A);
      await expect(ownRow(tab1, A)).toBeVisible();
      const tab2 = await s.newTab();
      await tab2.goto('/studio/projects');
      await s.signedInAs(tab2, A);
      await expect(ownRow(tab2, A)).toBeVisible();

      s.setPhase('second tab 2 A signs out in tab 2');
      await power(tab2).click();
      await expect(power(tab2)).toHaveAttribute('aria-label', 'Connect wallet');
      await s.check('tab 1 is signed out too', () => expect(power(tab1)).toHaveAttribute('aria-label', 'Connect wallet', { timeout: 5_000 }));
      await s.check('tab 1 shows nothing of A', () => expect(tab1.getByText(A.tag)).toHaveCount(0));
      await goInApp(tab1, '/contacts');
      await tab1.waitForTimeout(SETTLE_MS);
      await s.check('tab 1 loads none of A\'s contacts from memory', () => expect(tab1.getByText(A.tag)).toHaveCount(0));

      s.setPhase('second tab 3 B connects in tab 2');
      await tab2.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), B.keys.secret());
      await power(tab2).click();
      await s.check('tab 2 is signed in as B', () => s.signedInAs(tab2, B));
      await s.check('tab 2 shows B\'s own projects', () => expect(ownRow(tab2, B)).toBeVisible());
      await tab1.waitForTimeout(SETTLE_MS);
      await s.check('tab 1 stays signed out', () => expect(power(tab1)).toHaveAttribute('aria-label', 'Connect wallet'));
      await goInApp(tab1, '/studio/projects');
      await tab1.waitForTimeout(SETTLE_MS);
      await s.check('tab 1 shows nothing of A or B while it is signed out', async () => {
        await expect(tab1.getByText(A.tag)).toHaveCount(0);
        await expect(tab1.getByText(B.tag)).toHaveCount(0);
      });

      s.setPhase('second tab 4 tab 1 reloads and connects');
      await tab1.reload();
      await tab1.waitForTimeout(1000);
      await s.check('tab 1 is still signed out after a reload', () => expect(power(tab1)).toHaveAttribute('aria-label', 'Connect wallet'));
      await power(tab1).click();
      await s.check('tab 1 is signed in as B after Connect', () => s.signedInAs(tab1, B));
      await s.check('tab 1 shows B\'s own projects', () => expect(ownRow(tab1, B)).toBeVisible());
      await s.check('tab 1 shows nothing of A', () => expect(tab1.getByText(A.tag)).toHaveCount(0));
      await s.check('tab 2 is still signed in as B', () => s.signedInAs(tab2, B, 5_000));

      // The wallet changes account underneath tab 2 (no Disconnect), and tab 2 reloads: tab 1 still shows B.
      s.setPhase('second tab 5 the account changes in tab 2');
      await tab2.evaluate((secret) => localStorage.setItem('novagift_dev_wallet_secret', secret), A.keys.secret());
      await tab2.reload();
      await s.check('tab 2 is signed in as A', () => s.signedInAs(tab2, A));
      await s.check('tab 1 no longer shows B as connected', () => expect(power(tab1)).toHaveAttribute('aria-label', 'Connect wallet', { timeout: 5_000 }));
      await s.check('tab 1 shows nothing of B', () => expect(tab1.getByText(B.tag)).toHaveCount(0));
      await goInApp(tab1, '/contacts');
      await tab1.waitForTimeout(SETTLE_MS);
      await s.check('tab 1 loads nothing of A or B from memory', async () => {
        await expect(tab1.getByText(A.tag)).toHaveCount(0);
        await expect(tab1.getByText(B.tag)).toHaveCount(0);
      });
      await s.check('tab 2 still shows A\'s own projects', () => expect(ownRow(tab2, A)).toBeVisible());
    } finally {
      await s.finish();
    }
  });

  test('3. a 401 for A\'s held request does not sign B out', async ({ browser }, testInfo) => {
    const s = await share(browser, testInfo);
    const { A, B, page } = s;
    let hold = false;
    const held: Array<() => void> = [];
    s.intercept(async (route) => {
      if (!hold || route.request().method() !== 'GET' || pathOf(route) !== '/api/contacts' || subjectOf(route) !== A.keys.publicKey()) return false;
      await new Promise<void>((release) => held.push(release));
      await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'unauthorized', message: 'Session expired' }) }).catch(() => {});
      return true;
    });
    try {
      s.setPhase('held 401 1 A signed in');
      await page.goto('/contacts');
      await s.signedInAs(page, A);
      await expect(ownRow(page, A)).toBeVisible();

      s.setPhase('held 401 2 A\'s contacts request is held');
      hold = true;
      await page.reload();
      await expect.poll(() => held.length, { message: 'A\'s contacts request is in flight', timeout: 30_000 }).toBeGreaterThan(0);

      s.setPhase('held 401 3 B connected');
      await s.switchTo(page, B);
      hold = false;
      await s.check('B is signed in', () => s.signedInAs(page, B));
      await s.check('B sees B\'s own contacts', () => expect(ownRow(page, B)).toBeVisible());

      s.setPhase('held 401 4 A\'s request is answered 401 in B\'s tab');
      for (const release of held.splice(0)) release();
      const seen = new Set<string>();
      for (let i = 0; i < 30; i += 1) {
        seen.add((await s.state(page)).session);
        await page.waitForTimeout(100);
      }
      await s.check('B\'s session was never removed', async () => expect([...seen]).toEqual([short(B.keys.publicKey())]));
      await s.check('B is not asked to connect again', () => expect(page.getByTestId('connect-wallet')).toHaveCount(0));
      await s.check('B still sees B\'s own contacts', () => expect(ownRow(page, B)).toBeVisible());
      await s.check('nothing of A is in the page', () => expect(page.getByText(A.tag)).toHaveCount(0));
    } finally {
      for (const release of held.splice(0)) release();
      await s.finish();
    }
  });

  test('4. a deposit answer held across the switch: recorded once for its owner, nothing of it for B', async ({ browser }, testInfo) => {
    const s = await share(browser, testInfo);
    const { A, B, page, rig } = s;
    const event = (name: string) => createQrEventPaced(s.api.A, { name, poolSize: 1, amountXlm: 3, startsInMs: 0, endsInMs: 60 * 60_000 });
    const heldEvent = await event(`${A.tag} project held`);
    const lostEvent = await event(`${A.tag} project lost`);
    const settings = await s.api.A.funding(heldEvent.projectId);
    const distribution = (settings as unknown as { deposit: { destination: string } }).deposit.destination;
    const before = (await paymentsInto(rig, distribution, A.keys.publicKey())).map((p) => p.hash);
    let mode: 'hold' | 'lose' | null = null;
    const held: Array<() => void> = [];
    let lost = 0;
    s.intercept(async (route) => {
      if (!mode || route.request().method() !== 'POST' || !/^\/api\/qr\/projects\/[^/]+\/deposits$/.test(pathOf(route))) return false;
      if (mode === 'lose') {
        lost += 1;
        await route.abort('connectionreset').catch(() => {}); // the record call never reaches the server
        return true;
      }
      const response = await route.fetch().catch(() => null); // the server has recorded the deposit; the answer is on its way
      if (!response) return route.abort().then(() => true, () => true);
      await new Promise<void>((release) => held.push(release));
      await route.fulfill({ response }).catch(() => {});
      return true;
    });
    const pendingKey = (id: string) => page.evaluate((key) => localStorage.getItem(key) !== null, `novagift.pendingDeposit.${id}`);
    try {
      s.setPhase('deposit 1 A pays, the record answer is held');
      await page.goto(`/studio/projects/${heldEvent.projectId}`);
      await s.signedInAs(page, A);
      mode = 'hold';
      await page.getByTestId('fund-with-wallet').click();
      await expect.poll(() => held.length, { message: 'A\'s payment is on Stellar and its record answer is on its way', timeout: 90_000 }).toBe(1);

      s.setPhase('deposit 2 B connected, A\'s record answer not yet delivered');
      await s.switchTo(page, B);
      await s.check('B is signed in', () => s.signedInAs(page, B));
      s.setPhase('deposit 3 A\'s record answer delivered to B\'s tab');
      held[0]();
      await page.waitForTimeout(SETTLE_MS);
      await s.check('B is told this project belongs to another wallet', () => expect(page.getByRole('heading', { name: 'You do not have access to this project' })).toBeVisible());
      await s.check('nothing of A is in the page', () => expect(page.getByText(A.tag)).toHaveCount(0));
      await s.check('B is still signed in with B\'s own session', () => s.signedInAs(page, B, 5_000));
      await s.check('the payment is no longer held as unknown in this browser', async () => expect(await pendingKey(heldEvent.projectId)).toBe(false));
      const funded = await s.api.A.funding(heldEvent.projectId);
      await s.check('the server recorded exactly one deposit for A\'s project, with no excess', async () => {
        expect(funded.deposits.length).toBe(1);
        expect(funded.isFullyFunded).toBe(true);
        expect(funded.excessAtomic).toBe('0');
      });

      s.setPhase('deposit 4 back to A');
      await s.switchTo(page, A);
      await s.check('A is signed in', () => s.signedInAs(page, A));
      await s.check('A sees the project funded', () => expect(page.getByTestId('funding-status')).toHaveText('Funded', { timeout: 30_000 }));
      await s.check('A is not offered to pay again', () => expect(page.getByTestId('fund-with-wallet')).toBeDisabled());

      // The other way round: the record call is lost, and B takes over before any retry.
      s.setPhase('deposit 5 A pays another project, the record call is lost');
      await page.goto(`/studio/projects/${lostEvent.projectId}`);
      await s.signedInAs(page, A);
      mode = 'lose';
      await page.getByTestId('fund-with-wallet').click();
      await expect.poll(() => lost, { message: 'A\'s payment was sent and its record call was lost', timeout: 90_000 }).toBeGreaterThan(0);
      await s.switchTo(page, B);
      const lostBefore = lost;
      await s.check('B is signed in', () => s.signedInAs(page, B));
      await page.waitForTimeout(8_000); // long enough for two automatic retries, had they kept running
      await s.check('no record call for A\'s payment is made with B\'s session', async () => expect(lost).toBe(lostBefore));
      await s.check('A\'s payment is still held for A in this browser', async () => expect(await pendingKey(lostEvent.projectId)).toBe(true));
      await s.check('nothing of A is in the page', () => expect(page.getByText(A.tag)).toHaveCount(0));
      expect((await s.api.A.funding(lostEvent.projectId)).deposits.length, 'not recorded yet').toBe(0);

      s.setPhase('deposit 6 A returns and the payment is recorded by itself');
      mode = null;
      await s.switchTo(page, A);
      await s.check('A is signed in', () => s.signedInAs(page, A));
      await s.check('A sees the project funded without pressing anything', () => expect(page.getByTestId('funding-status')).toHaveText('Funded', { timeout: 60_000 }));
      const recovered = await s.api.A.funding(lostEvent.projectId);
      await s.check('exactly one deposit, no excess', async () => {
        expect(recovered.deposits.length).toBe(1);
        expect(recovered.excessAtomic).toBe('0');
      });
      const paid = (await paymentsInto(rig, distribution, A.keys.publicKey())).filter((p) => !before.includes(p.hash));
      await s.check('the simulated ledger holds exactly two 3 XLM payments from A (one per project)', async () => expect(paid.map((p) => p.amount)).toEqual([30_000_000n, 30_000_000n]));
    } finally {
      for (const release of held.splice(0)) release();
      await s.finish();
    }
  });

  test('5. toasts: A\'s toast leaves with A, and A\'s late toast is not shown to B', async ({ browser }, testInfo) => {
    const s = await share(browser, testInfo);
    const { A, B, page } = s;
    let holdDelete = false;
    const held: Array<() => void> = [];
    s.intercept(async (route) => {
      const method = route.request().method();
      // The event step fails once the project exists, so the wizard holds a half-made project (a draft).
      if (method === 'POST' && pathOf(route) === '/api/qr/events') {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'internal_error', message: 'The event could not be created' }) }).catch(() => {});
        return true;
      }
      if (!holdDelete || method !== 'DELETE' || !/^\/api\/qr\/projects\/[^/]+$/.test(pathOf(route))) return false;
      const response = await route.fetch().catch(() => null); // the server has removed the draft; the answer is on its way
      if (!response) return route.abort().then(() => true, () => true);
      await new Promise<void>((release) => held.push(release));
      await route.fulfill({ response }).catch(() => {});
      return true;
    });
    /** A starts a QR event in the wizard; its event step fails; A gives up with Cancel, which removes the draft. */
    const abandonWizard = async (name: string) => {
      await page.goto('/studio/projects');
      await s.signedInAs(page, A);
      await page.getByTestId('wizard-open').first().click();
      await page.getByTestId('wizard-kind-qr').click();
      await page.getByTestId('wizard-name').fill(name);
      await page.getByTestId('wizard-budget').fill('3');
      await page.getByTestId('wizard-next').click();
      const start = new Date(Math.floor(Date.now() / 60_000) * 60_000);
      const end = new Date(start.getTime() + 60 * 60_000);
      await page.getByTestId('wizard-start-date').fill(start.toISOString().slice(0, 10));
      await page.getByTestId('wizard-start-time').fill(start.toISOString().slice(11, 16));
      await page.getByTestId('wizard-end-date').fill(end.toISOString().slice(0, 10));
      await page.getByTestId('wizard-end-time').fill(end.toISOString().slice(11, 16));
      await page.getByTestId('wizard-pool-size').fill('1');
      await page.getByTestId('wizard-amount').fill('3');
      await page.getByTestId('wizard-next').click();
      await page.getByTestId('wizard-code-count').fill('1');
      await pressToCreate(page, () => page.getByTestId('wizard-submit').click(), { count: 2 });
      const wizard = page.locator('[aria-label="Create new project"]');
      await expect(wizard.getByRole('alert').first(), 'the event step failed').toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('wizard-draft-note'), `the wizard says a draft was left (it said: ${await wizard.getByRole('alert').first().innerText()})`).toBeVisible();
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    };
    try {
      s.setPhase('toast 1 A\'s toast is on screen');
      const first = `${A.tag} project shown`;
      await abandonWizard(first);
      await expect(page.getByText(`The unfinished project "${first}" was removed.`), 'A sees the toast').toBeVisible();

      s.setPhase('toast 2 B takes over while A\'s toast is on screen');
      await s.switchTo(page, B);
      await s.check('A\'s toast is gone the moment B is connected', () => expect(page.getByText(first)).toHaveCount(0, { timeout: 1_000 }));
      await s.check('B is signed in', () => s.signedInAs(page, B));

      s.setPhase('toast 3 back to A, whose next answer is held');
      await s.switchTo(page, A);
      const second = `${A.tag} project late`;
      holdDelete = true;
      await abandonWizard(second);
      await expect.poll(() => held.length, { message: 'the draft was removed and the answer is on its way', timeout: 30_000 }).toBe(1);

      s.setPhase('toast 4 B connected, A\'s answer not yet delivered');
      await s.switchTo(page, B);
      await s.check('B is signed in', () => s.signedInAs(page, B));
      s.setPhase('toast 5 A\'s answer delivered to B\'s tab');
      held[0]();
      await page.waitForTimeout(SETTLE_MS);
      await s.check('no toast names A\'s project', () => expect(page.getByText(A.tag)).toHaveCount(0));
      await s.check('B sees B\'s own projects', () => expect(ownRow(page, B)).toBeVisible());
    } finally {
      for (const release of held.splice(0)) release();
      await s.finish();
    }
  });
});
