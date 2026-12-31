import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import type { EventSpec, StudioApi } from './api';
import { SETTLE_MS, balance, friendbot, horizonJson, toStroops } from './ledger';
import type { Rig } from './rig';

/**
 * Helpers for the rehearsal persona specs (tests/rig/rehearsal/). New file: the
 * judged journeys' helpers are reused as they are, never edited.
 */

type PngSync = { sync: { read(buffer: Buffer): { width: number; height: number; data: Buffer } } };
const { PNG } = createRequire(import.meta.url)('pngjs') as { PNG: PngSync };

/** Who takes part. Unlike the judged cast, guests A and B can sign: they later host and send gifts themselves. */
export interface People {
  host: Keypair;
  guestA: Keypair;
  /** Has no account at the start: the first payout to B creates it. */
  guestB: Keypair;
  /** A competing guest who never receives anything (no account, ever). */
  guestC: string;
}

interface WalletsFile {
  wallets: Record<'host' | 'guestA' | 'guestB', { publicKey: string; secret: string }>;
}

/**
 * Sim: fresh keys every run; the simulated Friendbot funds the host and guest A.
 * Testnet (later, never run by the browser tester): the disposable wallets file,
 * read only in this process, with guest B required to be new.
 */
export async function preparePeople(rig: Rig, { freshGuestB = true }: { freshGuestB?: boolean } = {}): Promise<People> {
  if (rig.mode === 'sim') {
    const people = { host: Keypair.random(), guestA: Keypair.random(), guestB: Keypair.random(), guestC: Keypair.random().publicKey() };
    await friendbot(rig, people.host.publicKey());
    await friendbot(rig, people.guestA.publicKey());
    return people;
  }
  const { wallets } = JSON.parse(readFileSync(resolve('.rig/wallets.testnet.json'), 'utf8')) as WalletsFile;
  const people = {
    host: Keypair.fromSecret(wallets.host.secret),
    guestA: Keypair.fromSecret(wallets.guestA.secret),
    guestB: Keypair.fromSecret(wallets.guestB.secret),
    guestC: Keypair.random().publicKey(),
  };
  for (const [role, id] of [['host', people.host.publicKey()], ['guestA', people.guestA.publicKey()]] as const) {
    if ((await balance(rig, id)) === null) throw new Error(`${role} ${id} has no Testnet account`);
  }
  // Only the persona journey needs a new guest B (its payout creates B's account); host-only specs pass freshGuestB: false.
  if (freshGuestB && (await balance(rig, people.guestB.publicKey())) !== null) throw new Error(`guestB ${people.guestB.publicKey()} already exists: rotate it first`);
  return people;
}

/** A supporting event made through the API. Its two creations take their turns inside StudioApi, like every other (support/creations.ts). */
export const createQrEventPaced = (api: StudioApi, spec: EventSpec) => api.createQrEvent(spec);

/**
 * A ticket code or token cut after three characters, for messages, logs and reports.
 * (Six of a ticket's eight characters left about a thousand guesses; three leave millions.)
 */
export const cut = (secretish: string) => (secretish.length > 3 ? `${secretish.slice(0, 3)}…` : secretish);

/** A claim or ticket URL with its code or token cut (origin and route stay readable). */
export function redactUrl(link: string): string {
  try {
    const url = new URL(link);
    const code = url.searchParams.get('code');
    if (code) url.searchParams.set('code', cut(code));
    const parts = url.pathname.split('/');
    if (parts.length > 2 && parts[1] === 'claim-pass') parts[2] = cut(parts[2]);
    url.pathname = parts.join('/');
    return decodeURIComponent(url.toString());
  } catch {
    return '<not a URL>';
  }
}

const decodedOrRaw = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/**
 * Every claim link in a text with its ticket code or Claim Pass token cut. A failing
 * Playwright step quotes the URL it was navigating to or waiting on ("navigating to",
 * "navigated to"), and that text goes into the JSON report, the console and the
 * error-context.md file Playwright writes beside a failed test.
 */
export function redactClaimLinks(text: string): string {
  return text
    .replace(/([?&](?:code|token|t)=)([^&#\s"'`\\<>]+)/g, (_match, key: string, value: string) => key + cut(decodedOrRaw(value)))
    .replace(/(\/claim-pass\/)([^/?#\s"'`\\<>]+)/g, (_match, route: string, token: string) => route + cut(token));
}

/** Runs a step that would quote a claim link if it failed, and rethrows any failure with every claim link redacted. */
export async function withClaimLinksRedacted<T>(step: () => Promise<T>): Promise<T> {
  try {
    return await step();
  } catch (error) {
    const original = error as Error;
    const redacted = new Error(redactClaimLinks(String(original?.message ?? error)));
    redacted.name = original?.name ?? 'Error';
    redacted.stack = redactClaimLinks(String(original?.stack ?? redacted.stack));
    throw redacted;
  }
}

/** page.goto for a ticket link or a Claim Pass link: a failure (a navigation timeout, say) never shows the whole link. */
export const gotoClaim = (page: Page, link: string, options?: Parameters<Page['goto']>[1]) => withClaimLinksRedacted(() => page.goto(link, options));

/** page.reload on a claim page: its failure quotes the page's URL ("navigated to ..."), which is the claim link. */
export const reloadClaim = (page: Page, options?: Parameters<Page['reload']>[0]) => withClaimLinksRedacted(() => page.reload(options));

/** page.waitForURL on a claim page: its timeout error would quote the claim URL the page navigated to. */
export const waitForClaimUrl = (page: Page, url: Parameters<Page['waitForURL']>[0], options?: Parameters<Page['waitForURL']>[1]) =>
  withClaimLinksRedacted(() => page.waitForURL(url, options));

/** The facts a decoded ticket QR must carry, with nothing usable in them. */
export function ticketFacts(decoded: string) {
  const url = new URL(decoded);
  return { origin: url.origin, route: url.pathname, code: url.searchParams.get('code') ?? '', params: [...url.searchParams.keys()].sort() };
}

/** Reads the exported file's own bytes: a PNG signature and the decoded pixel size (never rebuilt from data). */
export function pngFacts(path: string): { bytes: number; signature: boolean; width: number; height: number } {
  const buffer = readFileSync(path);
  const signature = buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const image = PNG.sync.read(buffer);
  return { bytes: buffer.length, signature, width: image.width, height: image.height };
}

/**
 * Writes a YUV4MPEG2 (.y4m) file that shows the exported PNG, centred on a white
 * frame, for Chromium's fake camera (--use-file-for-fake-video-capture). Pure
 * JavaScript: BT.601 RGB to I420, no system packages.
 */
export function pngToY4m(pngPath: string, y4mPath: string, frame = { width: 640, height: 480 }, frames = 30): void {
  const image = PNG.sync.read(readFileSync(pngPath));
  const { width: W, height: H } = frame;
  // Scale the image to fit inside the frame with a margin (nearest neighbour keeps the modules crisp).
  const scale = Math.min((W * 0.8) / image.width, (H * 0.8) / image.height);
  const w = Math.floor(image.width * scale);
  const h = Math.floor(image.height * scale);
  const left = Math.floor((W - w) / 2);
  const top = Math.floor((H - h) / 2);
  const rgb = (x: number, y: number): [number, number, number] => {
    const ix = x - left;
    const iy = y - top;
    if (ix < 0 || iy < 0 || ix >= w || iy >= h) return [255, 255, 255];
    const sx = Math.min(image.width - 1, Math.floor(ix / scale));
    const sy = Math.min(image.height - 1, Math.floor(iy / scale));
    const o = (sy * image.width + sx) * 4;
    const a = image.data[o + 3] / 255; // transparent pixels sit on white
    return [0, 1, 2].map((c) => Math.round(image.data[o + c] * a + 255 * (1 - a))) as [number, number, number];
  };
  const Y = Buffer.alloc(W * H);
  const U = Buffer.alloc((W / 2) * (H / 2));
  const V = Buffer.alloc((W / 2) * (H / 2));
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const [r, g, b] = rgb(x, y);
      Y[y * W + x] = Math.max(0, Math.min(255, Math.round(0.299 * r + 0.587 * g + 0.114 * b)));
    }
  }
  for (let y = 0; y < H; y += 2) {
    for (let x = 0; x < W; x += 2) {
      const [r, g, b] = rgb(x, y);
      const i = (y / 2) * (W / 2) + x / 2;
      U[i] = Math.max(0, Math.min(255, Math.round(128 - 0.168736 * r - 0.331264 * g + 0.5 * b)));
      V[i] = Math.max(0, Math.min(255, Math.round(128 + 0.5 * r - 0.418688 * g - 0.081312 * b)));
    }
  }
  const header = Buffer.from(`YUV4MPEG2 W${W} H${H} F30:1 Ip A1:1 C420jpeg\n`);
  const frameBytes = Buffer.concat([Buffer.from('FRAME\n'), Y, U, V]);
  writeFileSync(y4mPath, Buffer.concat([header, ...Array.from({ length: frames }, () => frameBytes)]));
}

/** The API answers its health check through the same origin the browsers use (an expected failure must never be an outage). */
export async function expectApiHealthy(rig: Rig): Promise<void> {
  const res = await fetch(`${rig.web}/api/health`).catch(() => null);
  expect(res?.status, 'the API is up and healthy before an expected-failure check').toBe(200);
}

/** A payout as the guest's own page received it while polling its ticket or Claim Pass. */
export interface PolledPayout {
  status: string;
  txHash: string | null;
}

/** The answers a page has received whose bodies are still being read. */
const unread = new WeakMap<PolledPayout[], Set<Promise<void>>>();
/** Every answer this page has received so far is in the list. */
const allRead = async (polled: PolledPayout[]) => void (await Promise.all(unread.get(polled) ?? []));

/**
 * Records the payout in every ticket (GET /api/qr/:code) and Claim Pass
 * (GET /api/qr/passes/:token) answer this guest page receives. Attach before
 * the first navigation.
 */
export function watchReceipts(page: Page): PolledPayout[] {
  const seen: PolledPayout[] = [];
  const reads = new Set<Promise<void>>();
  unread.set(seen, reads);
  page.on('response', (res) => {
    if (res.request().method() !== 'GET') return;
    const path = new URL(res.url()).pathname;
    if (!/^\/api\/qr\/(passes\/[^/]+|[^/]+)$/.test(path)) return;
    const read = res.json().then(
      (body: { payout?: { status?: string; txHash?: string | null } | null } | null) => {
        if (body?.payout?.status) seen.push({ status: body.payout.status, txHash: body.payout.txHash ?? null });
      },
      () => {}, // the page went away before its answer was read
    );
    reads.add(read);
    void read.finally(() => reads.delete(read));
  });
  return seen;
}

/**
 * The guest's own receipt says confirmed and shows exactly the hash the ledger
 * recorded for this payout; and every confirmed payout the page polled carries
 * that same hash. Status and hash are checked together. Hashes are public.
 */
export async function expectReceipt(page: Page, ledgerHash: string, polled: PolledPayout[]): Promise<void> {
  const receipt = page.getByTestId('claim-receipt');
  await expect(receipt).toHaveAttribute('data-status', 'confirmed');
  const shown = ((await receipt.locator('p.font-mono').first().textContent()) ?? '').trim();
  expect(shown, 'the hash on the guest\'s receipt is the ledger\'s').toBe(ledgerHash);
  await allRead(polled);
  const confirmed = polled.filter((p) => p.status === 'confirmed');
  expect(confirmed.length, 'the page polled a confirmed payout').toBeGreaterThan(0);
  expect([...new Set(confirmed.map((p) => p.txHash))], 'every confirmed payout the page polled carries the ledger\'s hash').toEqual([ledgerHash]);
}

/** The transaction hash the receipt on the page shows (public). */
export const receiptHash = async (page: Page): Promise<string> => ((await page.getByTestId('claim-receipt').locator('p.font-mono').first().textContent()) ?? '').trim();

/**
 * The one payment into `account` from `from` that the ledger holds now and `known` does not list. With the hash of the
 * receipt it has to be that payment. None yet may be a history that is behind, and is read again until the time is up; two, or another
 * one than the receipt's, is a payment too many and fails at once.
 */
export async function newPayment(rig: Rig, account: string, from: string, known: string[], sinceLedger = 0, receipt?: string): Promise<{ type: string; amount: bigint; hash: string }> {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const fresh = (await paymentsInto(rig, account, from, sinceLedger)).filter((p) => !known.includes(p.hash));
    if (fresh.length || Date.now() > deadline) {
      expect(fresh.length, 'exactly one new payment on the ledger').toBe(1);
      if (receipt !== undefined) expect(fresh[0].hash, 'the new payment is the one the receipt names').toBe(receipt);
      return fresh[0];
    }
    await new Promise((done) => setTimeout(done, 2000));
  }
}

/** The Studio progress card's "Completion" percentage as a number. */
export async function completionPct(page: Page): Promise<number> {
  const value = page.locator('xpath=//div[normalize-space(text())="Completion"]/following-sibling::div[1]');
  await expect(value).toHaveText(/^\s*\d+%\s*$/);
  return Number(/\d+/.exec((await value.textContent()) ?? '')![0]);
}

/** The rehearsal specs' name for support/ledger's paced and patient read: one pace for the whole process. */
export const horizonRead = horizonJson;

/**
 * Runs a read that may end with HTTP 429 (support/ledger's helpers throw it once their own tries are used up) again after
 * a wait. Not on Testnet, where the first HTTP 429 ends the run.
 */
export async function retry429<T>(read: () => Promise<T>): Promise<T> {
  if (process.env.RIG_MODE === 'testnet') return read();
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await read();
    } catch (error) {
      if (attempt === 8 || !/HTTP 429/.test(String((error as Error).message))) throw error;
      await new Promise((done) => setTimeout(done, attempt * 3000));
    }
  }
}

/** Native balance in stroops, or null without an account (throttled and 429-tolerant on Testnet). */
export async function balanceOf(rig: Rig, accountId: string): Promise<bigint | null> {
  const account = await horizonRead<{ balances: Array<{ asset_type: string; balance: string }> }>(rig, `/accounts/${accountId}`);
  if (!account) return null;
  const native = account.balances.find((b) => b.asset_type === 'native');
  return native ? toStroops(native.balance) : 0n;
}

/** The ledger the network has closed most recently: a run's starting point for its own history. */
export async function latestLedger(rig: Rig): Promise<number> {
  const page = await horizonRead<{ _embedded: { records: Array<{ sequence: number }> } }>(rig, '/ledgers?order=desc&limit=1');
  const sequence = Number(page?._embedded.records[0]?.sequence);
  if (!Number.isFinite(sequence)) throw new Error('the latest ledger could not be read');
  return sequence;
}

/** A transaction and its operations as Horizon records them (throttled, 429-tolerant). */
export async function readTx(rig: Rig, hash: string) {
  const tx = await horizonRead<{ hash: string; successful: boolean; ledger: number; source_account: string; fee_charged: string; memo_type: string; memo?: string }>(rig, `/transactions/${hash}`);
  if (!tx) return null;
  const ops = await horizonRead<{ _embedded: { records: Array<{ type: string; source_account: string; from?: string; to?: string; funder?: string; account?: string; amount?: string; starting_balance?: string; asset_type?: string }> } }>(rig, `/transactions/${hash}/operations?limit=200`);
  return { tx, ops: ops?._embedded.records ?? [] };
}

/** readTx for a transaction that a history names: until its operations are there too. Horizon may show them a moment later. */
async function readWholeTx(rig: Rig, hash: string) {
  const deadline = Date.now() + SETTLE_MS;
  for (;;) {
    const read = await readTx(rig, hash);
    if (read && (read.ops.length || !read.tx.successful)) return read;
    if (Date.now() > deadline) throw new Error(`${hash} is in an account's history, and its operations could not be read in ${SETTLE_MS / 1000} s`);
    await new Promise((done) => setTimeout(done, 1500));
  }
}

/**
 * The balances of these accounts once nothing is under way for them: two readings that agree, on Testnet with a newly
 * closed ledger between them. `ledger` was closed before the second reading, so whatever comes later is not in it.
 */
export async function settledView(rig: Rig, accounts: string[]): Promise<{ ledger: number; balances: Record<string, bigint | null> }> {
  const ids = [...new Set(accounts)];
  const look = async () => {
    const ledger = await latestLedger(rig);
    const balances: Record<string, bigint | null> = {};
    for (const id of ids) balances[id] = await balanceOf(rig, id);
    return { ledger, balances };
  };
  const deadline = Date.now() + SETTLE_MS;
  let last = await look();
  for (;;) {
    await new Promise((done) => setTimeout(done, rig.mode === 'testnet' ? 6000 : 500));
    const next = await look();
    if (ids.every((id) => next.balances[id] === last.balances[id]) && (rig.mode !== 'testnet' || next.ledger > last.ledger)) return next;
    if (Date.now() > deadline) throw new Error(`the accounts of this run did not come to rest in ${SETTLE_MS / 1000} s`);
    last = next;
  }
}

/**
 * Every successful native payment or account creation the ledger records into
 * `account` from `from` in ledgers after `sinceLedger` (amounts in stroops),
 * oldest first. On Testnet the guests' wallets have history from earlier runs
 * with the same distribution account, so a run reads only its own ledgers.
 */
export async function paymentsInto(rig: Rig, account: string, from: string, sinceLedger = 0): Promise<Array<{ type: string; amount: bigint; hash: string; ledger: number }>> {
  const page = await horizonRead<{ _embedded: { records: Array<{ hash: string; ledger: number }> } }>(rig, `/accounts/${account}/transactions?limit=200&order=desc`);
  const found: Array<{ type: string; amount: bigint; hash: string; ledger: number }> = [];
  for (const record of (page?._embedded.records ?? []).filter((r) => Number(r.ledger) > sinceLedger)) {
    const read = await readWholeTx(rig, record.hash);
    if (!read.tx.successful) continue;
    for (const op of read.ops) {
      const payer = op.from ?? op.funder ?? op.source_account;
      const to = op.to ?? op.account;
      const native = op.type === 'create_account' || op.asset_type === 'native';
      if (native && payer === from && to === account && (op.type === 'payment' || op.type === 'create_account')) {
        found.push({ type: op.type, amount: toStroops(op.amount ?? op.starting_balance ?? '0'), hash: read.tx.hash, ledger: Number(read.tx.ledger) });
      }
    }
  }
  return found.reverse();
}

/** One payment or account creation out of an account, as the ledger holds it. */
export interface Outgoing {
  type: string;
  asset: string;
  amount: bigint;
  to: string;
  hash: string;
  /** What the transaction cost its source on top of the amount. */
  fee: bigint;
}

/**
 * Everything `account` sent in ledgers after `sinceLedger`, oldest first, to anyone and in any asset: one entry for each
 * operation of every transaction it is the source of. An operation that is no payment is listed with an amount of zero.
 */
export async function sentBy(rig: Rig, account: string, sinceLedger: number): Promise<Outgoing[]> {
  const page = await horizonRead<{ _embedded: { records: Array<{ hash: string; ledger: number; source_account: string }> } }>(rig, `/accounts/${account}/transactions?limit=200&order=desc`);
  const sent: Outgoing[] = [];
  for (const record of (page?._embedded.records ?? []).filter((r) => Number(r.ledger) > sinceLedger && r.source_account === account).reverse()) {
    const read = await readWholeTx(rig, record.hash);
    if (!read.tx.successful) continue;
    for (const op of read.ops) {
      sent.push({
        type: op.type,
        asset: op.type === 'create_account' ? 'native' : (op.asset_type ?? 'none'),
        amount: toStroops(op.amount ?? op.starting_balance ?? '0'),
        to: op.to ?? op.account ?? '',
        hash: read.tx.hash,
        fee: BigInt(read.tx.fee_charged),
      });
    }
  }
  return sent;
}

/**
 * What a page did towards a payment from its wallet, read off the wire. The dev wallet signs inside the page and
 * makes no request of its own, and since the deposit reservation the page builds nothing itself (it used to ask
 * POST /api/wallet/build-xlm-payment before every wallet request, which is what these specs counted).
 *
 * released   Transactions NovaGift released to this page for its wallet to sign: 200 answers of
 *            POST /api/qr/projects/:id/deposits/prepare that carry a transaction, each transaction counted once
 *            (after the wallet signed, the page asks again and is given the same one). The wallet can be asked only
 *            with a released transaction in hand, so 0 means it was not asked and 1 means it was asked for one
 *            payment. A 200 answer that could not be read (the page had gone) counts as one more: never too few.
 * submitted  Signed transactions this page sent towards the ledger: its POST /transactions requests, counted as they
 *            leave the page (also one that a test then holds back or that never gets an answer).
 */
export interface WalletWatch {
  /** Reads every answer that is still on its way first, so a count taken right after an action is complete. */
  released(): Promise<number>;
  /** The releases read so far, without waiting: for a count kept beside others and compared once the page has settled. */
  releasedSoFar(): number;
  submitted(): number;
}

/** Attach before the page's first navigation. */
export function watchWallet(page: Page): WalletWatch {
  const hashes = new Set<string>();
  const reads: Array<Promise<void>> = [];
  let unreadable = 0;
  let submitted = 0;
  page.on('request', (req) => {
    if (req.method() === 'POST' && new URL(req.url()).pathname === '/transactions') submitted += 1;
  });
  page.on('response', (res) => {
    if (res.request().method() !== 'POST' || res.status() !== 200) return;
    if (!/^\/api\/qr\/projects\/[^/]+\/deposits\/prepare$/.test(new URL(res.url()).pathname)) return;
    reads.push(
      res.json().then(
        (body: { xdr?: unknown; attempt?: { txHash?: unknown } } | null) => {
          const hash = body?.attempt?.txHash;
          if (typeof body?.xdr === 'string' && body.xdr !== '' && typeof hash === 'string') hashes.add(hash);
          else if (body?.xdr !== undefined) unreadable += 1; // a transaction without its hash: counted, never merged
        },
        () => {
          unreadable += 1;
        },
      ),
    );
  });
  return {
    released: async () => {
      await Promise.all(reads);
      return hashes.size + unreadable;
    },
    releasedSoFar: () => hashes.size + unreadable,
    submitted: () => submitted,
  };
}

/** Collects every browser dialog (alert, confirm, prompt) a page raises, answering each as a person would (OK). */
export function recordDialogs(page: Page, into: Array<{ type: string; message: string }>): void {
  page.on('dialog', async (dialog) => {
    into.push({ type: dialog.type(), message: dialog.message().slice(0, 160) });
    await dialog.accept().catch(() => {});
  });
}
