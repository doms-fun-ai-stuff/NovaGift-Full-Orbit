import { existsSync, mkdirSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { expect, test, type BrowserContext, type Request, type Response, type Route } from '@playwright/test';
import type { PrismaClient } from '@prisma/client';
import { Keypair, type Horizon, type Transaction } from '@stellar/stellar-sdk';
import { TESTNET_HORIZON, TESTNET_PASSPHRASE } from '../../../scripts/rig/lib/config.mjs';
import { withPrisma } from '../../../scripts/rig/lib/db.mjs';
import { loadRigEnv } from '../../../scripts/rig/lib/envfile.mjs';
import { readRig, rigProblem } from '../../../scripts/rehearsal/lib/live-checks.mjs';
import { SESSION_PATH, changeSession, openSession, readSession, startParts, stopSession } from '../../../scripts/rehearsal/lib/live-session.mjs';
import { PAYS_IN } from '../../../scripts/rehearsal/lib/live-steps.mjs';
import { allowFaucet, allowPayment, envelopeIn } from '../../../scripts/rehearsal/lib/payment-guard.mjs';
import { TESTNET_RPC, type JudgePlan } from '../../../scripts/rehearsal/lib/judge-plan.mjs';
import type { Rig } from './rig';

/**
 * The payment check (scripts/rehearsal/lib/payment-guard.mjs) in front of everything a test sends to the ledger: every
 * browser the helpers open (hostBrowser, guestBrowser and openSignedOut on the live path; openGuest, openShared and
 * switchableSender in the simulator's own journeys) and the payments a test submits itself (payWithMemo, the USDC guest's
 * trustline). It reads the signed bytes. The application has one part in it: its database says which memos the projects
 * of this part have.
 *
 * Testnet: always on. The live command (scripts/rehearsal/run.mjs) keeps the session file it takes the allowance from,
 * and has marked the running part in it. Without that file (npm run demo:verify:testnet by itself, in a folder that has
 * no live session) the same rules hold for a session of that one run, kept under test-results/.
 * Simulator: off, so that the other specs stay as they are. REHEARSAL_PAYMENT_GUARD=1 turns it on for the live specs,
 * and live-payment-guard.spec.ts turns it on for itself (proveGuard) and shows a payment being refused.
 *
 * After the first refusal the session is stopped and everything further is refused, whatever the page tries.
 *
 * The judge's journey (judge-journey.ts) brings a plan of its own in place of an allowance: see guardByPlan.
 */

let proof: { allowance: number; refusals: string[]; number: number } | null = null;
const guardOn = (rig: Rig) => rig.mode === 'testnet' || proof !== null || process.env.REHEARSAL_PAYMENT_GUARD === '1';

/**
 * The simulator only: guard this spec with an allowance of so many XLM, and collect the refusals instead of failing. Each
 * further call begins a new session for the same wallets, because a refusal has stopped the one before.
 */
export function proveGuard(rig: Rig, allowance: number): string[] {
  if (rig.mode !== 'sim') throw new Error('the guard is proved on the simulator only');
  proof = { allowance, refusals: [], number: (proof?.number ?? 0) + 1 };
  ownSession(rig, partNow()); // now, not at the first payment: the projects made from here on are its own
  return proof.refusals;
}

let judge: { plan: JudgePlan; since: Date } | null = null;
/**
 * From here on every browser this process opens is held to this plan (scripts/rehearsal/lib/judge-plan.mjs): every
 * transaction it may send, by name, once each, in order, with exact numbers. On the simulation as on Testnet, so that the
 * plan has been seen at work before it guards a run there. Nothing of the live command's session is read or written.
 */
export function guardByPlan(plan: JudgePlan): void {
  judge = { plan, since: new Date() };
}

/** The account that NovaGift's own payments come from and that deposits go to, as this rig's settings name it. */
export const distributionOf = (rig: Rig): string => Keypair.fromSecret(loadRigEnv(rig.mode).DISTRIBUTION_SECRET).publicKey();

/** The part of the live command this spec is: its file name (PAYS_IN in scripts/rehearsal/lib/live-steps.mjs). */
const partNow = () => basename(test.info().file, '.spec.ts');
const plannedFor = (part: string): number => {
  const line = Object.values(PAYS_IN).flat().find((one) => one.part === part);
  const planned = proof?.allowance ?? line?.xlm;
  if (planned === undefined) throw new Error(`${part} has no planned amount (PAYS_IN in scripts/rehearsal/lib/live-steps.mjs), so it may not pay on a guarded ledger`);
  return planned;
};

/** The wallets this process has opened a browser or signed for: a further proof session knows them from its start. */
const known = new Set<string>();

/** The session of one run by itself: the runner's process id is the same for all its workers, so a restart brings no new allowance. */
function ownSession(rig: Rig, part: string): string {
  const path = resolve('test-results', `payment-session-${rig.mode}-${part}-${process.ppid}${proof && proof.number > 1 ? `-${proof.number}` : ''}.json`);
  if (existsSync(path)) return path;
  mkdirSync(dirname(path), { recursive: true });
  const accounts: Record<string, string> = { distribution: distributionOf(rig) };
  for (const publicKey of known) accounts[`wallet${Object.keys(accounts).length}`] = publicKey;
  openSession(path, { date: new Date().toISOString().slice(0, 10), commit: null, offset: Number(process.env.RIG_PORT_OFFSET || 0), accounts });
  startParts(path, [{ part, xlm: plannedFor(part) }]);
  return path;
}

const sessionOf = (rig: Rig, part: string) => (rig.mode === 'testnet' && existsSync(SESSION_PATH) ? SESSION_PATH : ownSession(rig, part));

/** A wallet the caller plays. In the live session it has to be one of its own; a session of one run learns it here. */
function knowWallet(rig: Rig, publicKey: string): void {
  const path = sessionOf(rig, partNow());
  if (Object.values(readSession(path)!.accounts).includes(publicKey)) return;
  if (path === SESSION_PATH) throw new Error('this wallet is not one of the live session, so no browser may sign with it on Testnet');
  known.add(publicKey);
  changeSession(path, ({ session }: { session: { accounts: Record<string, string> } }) => {
    session.accounts[`wallet${Object.keys(session.accounts).length}`] = publicKey;
  });
}

/** The deposit memos of the projects made since this part began, from the rig's own database: a payment for any other project was not planned. */
async function memosOfPart(rig: Rig, session: string, part: string): Promise<string[]> {
  const startedAt = readSession(session)?.parts[part]?.startedAt;
  return startedAt ? memosSince(rig, new Date(startedAt)) : [];
}

async function memosSince(rig: Rig, since: Date): Promise<string[]> {
  try {
    return await withPrisma(loadRigEnv(rig.mode).DATABASE_URL, async (prisma: PrismaClient) => {
      const events = await prisma.qrEvent.findMany({ where: { depositMemo: { not: null }, project: { createdAt: { gte: since } } }, select: { depositMemo: true } });
      return events.map(({ depositMemo }) => depositMemo!);
    });
  } catch {
    throw new Error('Payment refused before it reached the ledger: the projects of this part could not be read from the database of the rig');
  }
}

/**
 * Stops the live session, so that neither this test nor the live command sends anything more. ledger: because the ledger
 * refused or did not answer, so the command asks it nothing more either.
 */
export function stopLive(rig: Rig, reason: string, { ledger = false } = {}): void {
  if (rig.mode !== 'testnet' || !existsSync(SESSION_PATH)) return;
  stopSession(SESSION_PATH, reason, { ledger });
}

/** Something was refused: the session is stopped, and the test fails with the reason (a proof only notes it). */
function refused(rig: Rig, reason: string, { ledger = false } = {}): void {
  stopSession(sessionOf(rig, partNow()), reason, { ledger });
  if (proof) proof.refusals.push(reason);
  else expect.soft(reason, reason).toBe('');
}

let rigChecked = false;
/** Once in each test process, in a live session: the rig that answers is the one the part needs, and its inbox forwards nothing. */
async function checkRigOnce(rig: Rig): Promise<void> {
  if (rigChecked || rig.mode !== 'testnet' || !existsSync(SESSION_PATH)) return;
  const problem = rigProblem(await readRig({ web: rig.web, mail: rig.mailSink }), { boundGifts: partNow() === 'live-new-features' });
  if (problem) {
    stopLive(rig, problem);
    throw new Error(problem);
  }
  rigChecked = true;
}

const FAUCET = /^https?:\/\/friendbot\.stellar\.org(\/|$)|\/friendbot([/?]|$)/;
/**
 * The addresses of our own server that hand signed bytes on to a ledger (server/src/routes/stellar.ts and
 * envelope-mvp.ts; payment-guard.test.mjs fails when a route file learns to submit and is not named here). No planned
 * payment takes that way, and the check could not see where it goes from there.
 */
const OWN_RELAYS = /\/api\/(stellar|envelope-mvp)\/submit\/?(\?|$)/i;
/** Everything that hands a transaction to a ledger: our own relays, Horizon's two addresses and a Soroban RPC's root. */
const LEDGER_SENDS = /\/api\/(stellar|envelope-mvp)\/submit\/?(\?|$)|\/transactions(_async)?\/?(\?|$)|^https?:\/\/[^/]*(soroban|rpc)[^/]*\/|^https?:\/\/friendbot\.stellar\.org(\/|$)|\/friendbot([/?]|$)/i;

/**
 * What a request is: money from a faucet, a transaction for a ledger, one handed to our own server to send on, a request to an
 * RPC of which nobody can say what it asks (Playwright has no body for it), or nothing of the kind.
 */
export function kindOf(request: Pick<Request, 'url' | 'method' | 'postData'>): 'faucet' | 'transaction' | 'own relay' | 'unreadable' | null {
  if (FAUCET.test(request.url())) return 'faucet';
  if (request.method() !== 'POST') return null;
  if (OWN_RELAYS.test(request.url())) return 'own relay';
  const soroban = !/\/transactions/.test(new URL(request.url()).pathname);
  if (!soroban) return 'transaction';
  const body = request.postData();
  if (body === null) return 'unreadable';
  return body.includes('sendTransaction') ? 'transaction' : null;
}
const viaOwnRelay = (request: Request) => `Payment refused before it reached the ledger: a page handed it to ${new URL(request.url()).pathname}, where our own server would send it on`;
const unreadable = (request: Request) => `Payment refused before it reached the ledger: what a page asks of ${new URL(request.url()).host} cannot be read`;

/** Under a plan, everything that goes to anywhere but this copy, and from this copy what hands a transaction on. */
const leavesOrSends = (own: string) => new RegExp(`^(?!${own.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?:/|$))https?:|${LEDGER_SENDS.source}`, 'i');
/** Where a journey under a plan may read: the ledger of its run, and on Testnet the Soroban RPC of the app's Swap page. */
const ledgersOf = (rig: Pick<Rig, 'mode' | 'horizon'>) => (rig.mode === 'testnet' ? [TESTNET_HORIZON, TESTNET_RPC] : [rig.horizon]).map((url) => new URL(url).origin);
/** One question to the RPC, by its name: no list of several, and nothing that cannot be read. */
function questionToRpc(body: string | null): boolean {
  try {
    const call = JSON.parse(body ?? '') as { method?: unknown };
    return typeof call?.method === 'string' && call.method !== 'sendTransaction';
  } catch {
    return false;
  }
}

/**
 * What the plan does with a request that leaves this copy or hands a transaction on. The four kinds of kindOf are what they
 * are; 'read': a question to this run's ledger; 'elsewhere': a page or a file of any other place, which the journey does not
 * need and does not get; 'unlisted': anything else that carries something out, wherever it goes.
 */
export function kindUnderPlan(request: Pick<Request, 'url' | 'method' | 'postData'>, rig: Pick<Rig, 'mode' | 'horizon' | 'web'>): 'faucet' | 'transaction' | 'own relay' | 'unreadable' | 'read' | 'elsewhere' | 'unlisted' {
  const kind = kindOf(request);
  if (kind) return kind;
  const { origin } = new URL(request.url());
  if (origin === new URL(rig.web).origin) return 'read';
  const known = ledgersOf(rig).includes(origin);
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method())) return known ? 'read' : 'elsewhere';
  return known && origin === new URL(TESTNET_RPC).origin && request.method() === 'POST' && questionToRpc(request.postData()) ? 'read' : 'unlisted';
}

/**
 * The judge's plan in front of one person's browser. The first request to a ledger or a faucet that is not as listed is
 * refused, fails the test and stops the plan: none after it passes, and the journey ends before its next press that makes
 * somebody pay (judge-journey.ts). What NovaGift's own server was asked to pay before that, it pays, unless the copy is
 * stopped (judge-testnet/run.mjs does that).
 *
 * Every request that leaves this copy is looked at, not only what looks like a transaction: a signed transaction sent to an
 * address nobody thought of is refused like one with a wrong amount. A redirect cannot be taken back: the browser follows it by
 * itself, and nobody is asked about the second address. So after a 307 or 308 the same signed bytes may go out once more before
 * the plan is stopped, which the ledger applies once at most; and on Testnet the browser knows no other places than those of the
 * run, by their names (playwright.rig.config.ts).
 */
async function guardWithPlan(context: BrowserContext, rig: Rig, role: string, { plan, since }: { plan: JudgePlan; since: Date }): Promise<void> {
  const refuse = (reason: string) => {
    plan.stop(reason);
    expect.soft(reason, reason).toBe('');
  };
  const own = new URL(rig.web);
  const asked = new Set<Request>(); // the faucet requests that passed
  const sent = new Map<Request, string>(); // the transactions that passed, by their hash
  await context.route(leavesOrSends(own.origin), async (route: Route) => {
    const request = route.request();
    try {
      const kind = kindUnderPlan(request, rig);
      // After a stop nobody outside is asked anything more, questions included.
      if (kind === 'read' && plan.stopped()) return await route.abort();
      if (kind === 'own relay') throw new Error(viaOwnRelay(request));
      if (kind === 'unreadable') throw new Error(unreadable(request));
      if (kind === 'unlisted') throw new Error(`Refused before it left: a page sends a ${request.method()} to ${new URL(request.url()).host}, which is not in the plan of this run`);
      if (kind === 'elsewhere') return await route.abort();
      // A second request for the same account is turned away and noted: the account is on its way already. Only when the
      // faucet's answer to the first failed does the plan let one more pass.
      if (kind === 'faucet') {
        if (!plan.faucet({ role, url: request.url() })) return await route.abort();
        asked.add(request);
        // The simulation's rehearsal of a faucet that fails: its first answer to each wallet never comes.
        if (rig.mode === 'sim' && process.env.RIG_JUDGE_FAUCET_FAILS === '1' && plan.report().faucet.some((one) => one.role === role && one.asked === 1)) return await route.abort();
      }
      if (kind === 'transaction') {
        // Only the deposit has a memo, and it goes to Horizon: for what goes to the RPC the database is not asked.
        const memos = new URL(request.url()).pathname.endsWith('/transactions') ? await memosSince(rig, since) : [];
        sent.set(request, plan.allow({ role, url: request.url(), body: request.postData(), memos }).hash);
      }
    } catch (error) {
      await route.abort();
      return refuse((error as Error).message);
    }
    return route.fallback();
  });
  // No page of the journey needs one to anywhere but this copy, and nobody could read what goes over it.
  await context.routeWebSocket((url) => url.host !== own.host, (socket) => {
    void socket.close();
    refuse(`Refused before it left: a page opens a WebSocket to ${new URL(socket.url()).host}`);
  });
  const ended = (request: Request, status: number | null) => {
    if (asked.delete(request)) plan.faucetAnswered({ role, ok: status !== null && status >= 200 && status < 300 });
    const hash = sent.get(request);
    if (hash && sent.delete(request)) plan.answered({ hash, status });
  };
  context.on('requestfailed', (request) => ended(request, null));
  context.on('response', (response) => {
    const { origin, host } = new URL(response.url());
    ended(response.request(), response.status());
    if (origin === own.origin) return;
    if ([301, 302, 303, 307, 308].includes(response.status())) refuse(`${host} answered a page with a redirect (HTTP ${response.status()})`);
    // Somebody public said that this machine asks too much: the run ends there, and nobody is asked once more.
    if (rig.mode === 'testnet' && response.status() === 429) refuse(`${origin === new URL(TESTNET_HORIZON).origin ? 'Horizon' : host} answered a page with HTTP 429`);
  });
}
/** Testnet's Horizon said that this machine asks too much: the run ends there. */
const tooMany = (rig: Rig, response: Response) => rig.mode === 'testnet' && response.status() === 429 && new URL(response.url()).origin === new URL(rig.horizon).origin;

/** Puts the check in front of this browser's requests. Call it before the first page is opened. role: whose browser it is, for a plan. */
export async function guardLedger(context: BrowserContext, rig: Rig, wallet?: Keypair, role = 'nobody'): Promise<void> {
  if (judge) return guardWithPlan(context, rig, role, judge);
  if (!guardOn(rig)) return;
  await checkRigOnce(rig);
  const part = partNow();
  sessionOf(rig, part); // a session of one run begins here, before the page can make a project
  if (wallet) knowWallet(rig, wallet.publicKey());
  await context.route(LEDGER_SENDS, async (route: Route) => {
    const request = route.request();
    const kind = kindOf(request);
    if (kind === null) return route.fallback();
    if (kind === 'faucet') {
      test.info().annotations.push({ type: 'faucet refused', description: 'a page asked the faucet for money and was turned away' });
      return route.abort();
    }
    if (kind === 'own relay') {
      await route.abort();
      return refused(rig, viaOwnRelay(request));
    }
    if (kind === 'unreadable') {
      await route.abort();
      return refused(rig, unreadable(request));
    }
    try {
      const session = sessionOf(rig, part);
      allowPayment({ session, part, url: request.url(), envelope: envelopeIn(request.postData()), memos: await memosOfPart(rig, session, part), ...ledgerOf(rig) });
    } catch (error) {
      await route.abort();
      return refused(rig, (error as Error).message);
    }
    return route.fallback();
  });
  context.on('response', (response) => {
    if (tooMany(rig, response)) refused(rig, 'Horizon answered a page with HTTP 429', { ledger: true });
  });
}

/** The one ledger a payment may go to. On Testnet that is the public address itself, whatever the rig's settings say. */
const ledgerOf = (rig: Rig) => ({ horizon: rig.mode === 'testnet' ? TESTNET_HORIZON : rig.horizon, passphrase: TESTNET_PASSPHRASE });

/** Sends a transaction of the test's own, after the same check. `trustline`: the USDC guest opens its line for this issuer. */
export async function submitGuarded(rig: Rig, server: Horizon.Server, tx: Transaction, { signer, trustline }: { signer: Keypair; trustline?: string }): Promise<string> {
  if (guardOn(rig)) {
    const part = partNow();
    if (!trustline) knowWallet(rig, signer.publicKey());
    try {
      const session = sessionOf(rig, part);
      allowPayment({
        session, part, url: new URL('/transactions', server.serverURL.toString()).toString(), envelope: tx.toXDR(), ...ledgerOf(rig),
        ...(trustline ? { trustline: true, usdcIssuer: trustline } : { memos: await memosOfPart(rig, session, part) }),
      });
    } catch (error) {
      refused(rig, (error as Error).message);
      throw error;
    }
  }
  try {
    return (await server.submitTransaction(tx)).hash;
  } catch (error) {
    if ((error as { response?: { status?: number } }).response?.status === 429) stopLive(rig, 'Horizon answered a payment of the test itself with HTTP 429', { ledger: true });
    throw error;
  }
}

/** Counts the USDC guest's account before the faucet is asked for it. */
export function countFaucet(rig: Rig, account: string): void {
  if (!guardOn(rig)) return;
  const part = partNow();
  allowFaucet({ session: sessionOf(rig, part), part, account });
}
