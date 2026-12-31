import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Asset, Horizon, Keypair, Memo, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import type { ApiAnswer, Funding } from '../../support/api';
import { balance, friendbot, horizonJson, toStroops } from '../../support/ledger';
import type { Rig } from '../../support/rig';
import { usdcBalance } from '../../support/usdc';
import { assertLocalRig } from './loopback.mjs';

/**
 * The organizer of the USDC funding journeys (tests/rig/usdc/), on the simulated ledger only.
 *
 * plantHost() gives the host exactly 100 XLM, an authorized line for the rig's own USDC holding exactly
 * 250 USDC, sets the market to 0.2 USDC per XLM and resets the path-request counter. openBooks() runs once
 * the event exists and before anything is quoted: it names the distribution account, checks it has ample
 * XLM, checks that nothing so far asked the market for a price, and records the opening balances.
 *
 * How the host gets its USDC: the simulator has no "mint" control and its plain payments are XLM only, so a
 * separate funder account buys the USDC on the simulated market and has it delivered to the host (one
 * strict-receive path payment from the funder, never from the host). That happens before the observation
 * interval; the journeys count path payments from the host only.
 *
 * Keys stay in this process. Nothing here prints one.
 *
 * Local simulation only: every helper here that makes a request first checks that the rig is the simulation
 * with every address on loopback (support/loopback.mjs), and makes no request otherwise.
 */

export const STROOPS = 10_000_000n;
export const FEE = 100n;
export const HOST_XLM = 100n * STROOPS;
export const HOST_USDC = 250n * STROOPS;
export const RATE_USDC_PER_XLM = '0.2';
/** The distribution account pays guests and their fees; the rig funds it with 10,000 XLM at start. */
const DISTRIBUTION_AMPLE = 1_000n * STROOPS;

export const fixed7 = (stroops: bigint) => `${stroops / STROOPS}.${(stroops % STROOPS).toString().padStart(7, '0')}`;

export interface UsdcHost {
  host: Keypair;
  /** Buys the host's USDC; not part of any journey. */
  funder: Keypair;
  issuer: string;
  marketMaker: string;
}

export interface Books {
  distribution: string;
  memo: string;
  /** The Studio event's own id (not the project's), as the project detail names it. */
  eventId: string;
  opening: { ledger: number; host: { xlm: bigint; usdc: bigint }; distribution: { xlm: bigint } };
}

async function simPost(rig: Rig, path: string, body: unknown): Promise<Record<string, unknown>> {
  assertLocalRig(rig);
  const res = await fetch(`${rig.horizon}/__sim/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`the simulator refused /__sim/${path}: HTTP ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

/** The simulator's own USDC and its market maker. */
export async function simAssets(rig: Rig): Promise<{ issuer: string; marketMaker: string; usdcPerXlm: string; depth: string }> {
  assertLocalRig(rig);
  const res = await fetch(`${rig.horizon}/__sim/assets`);
  if (!res.ok) throw new Error(`the simulator answered HTTP ${res.status} for /__sim/assets`);
  const { usdc, market } = (await res.json()) as { usdc: { issuer: string }; market: { usdcPerXlm: string; marketMaker: string; depth: string } };
  return { issuer: usdc.issuer, marketMaker: market.marketMaker, usdcPerXlm: market.usdcPerXlm, depth: market.depth };
}

export const setMarket = (rig: Rig, market: { usdcPerXlm?: string; depth?: string; strictReceiveRate?: { usdc: string; xlm: string }; detours?: boolean }) => simPost(rig, 'market', market);
/** From now on there is no market between USDC and XLM, in either direction (a depth of 0). Returns how to bring it back as it was. */
export async function noMarket(rig: Rig): Promise<() => Promise<unknown>> {
  const { depth } = await simAssets(rig);
  await setMarket(rig, { depth: '0' });
  return () => setMarket(rig, { depth });
}
export const freezeLine = (rig: Rig, account: string, frozen: boolean) => simPost(rig, 'trustline', { account, frozen });
export const closeLedger = (rig: Rig) => simPost(rig, 'tick', {});
/** Whether a wallet made from now on starts with the simulated 250 USDC. A copy started without that grant refuses. */
export const giveDemoUsdc = (rig: Rig, on: boolean) => simPost(rig, 'demo-usdc', { on });

/** How often anything asked the simulated market for a price, by Horizon endpoint. */
export async function pathRequests(rig: Rig): Promise<{ 'strict-receive': number; 'strict-send': number }> {
  assertLocalRig(rig);
  const res = await fetch(`${rig.horizon}/__sim/path-requests`);
  if (!res.ok) throw new Error(`the simulator answered HTTP ${res.status} for /__sim/path-requests`);
  return ((await res.json()) as { counts: { 'strict-receive': number; 'strict-send': number } }).counts;
}
export const resetPathRequests = (rig: Rig) => simPost(rig, 'path-requests', { reset: true });

/**
 * How often each transaction was handed to the simulated Horizon, by its hash, since the ledger was wiped:
 * every POST /transactions that could be decoded counts, also one the
 * ledger answered with the receipt it already had. A hash that was never handed over is not listed.
 */
export async function submissionCounts(rig: Rig): Promise<{ [hash: string]: number }> {
  assertLocalRig(rig);
  const res = await fetch(`${rig.horizon}/__sim/submissions`);
  if (!res.ok) throw new Error(`the simulator answered HTTP ${res.status} for /__sim/submissions`);
  return ((await res.json()) as { counts: { [hash: string]: number } }).counts ?? {};
}

async function submit(rig: Rig, signer: Keypair, operation: ReturnType<typeof Operation.payment>, memo?: string): Promise<string> {
  assertLocalRig(rig);
  const server = new Horizon.Server(rig.horizon, { allowHttp: true });
  const builder = new TransactionBuilder(await server.loadAccount(signer.publicKey()), { fee: FEE.toString(), networkPassphrase: rig.networkPassphrase })
    .addOperation(operation)
    .setTimeout(60);
  if (memo !== undefined) builder.addMemo(Memo.text(memo));
  const tx = builder.build();
  tx.sign(signer);
  return (await server.submitTransaction(tx)).hash;
}

/** A payment made from outside the app (another wallet app), with the memo it was given or with none. Returns its hash. */
export const payFromOutside = (rig: Rig, from: Keypair, to: string, xlm: number, memo?: string): Promise<string> =>
  submit(rig, from, Operation.payment({ destination: to, asset: Asset.native(), amount: fixed7(BigInt(xlm) * STROOPS) }), memo);

/** A stranger's own account on the simulated ledger, with 10,000 XLM. */
export async function stranger(rig: Rig): Promise<Keypair> {
  assertLocalRig(rig);
  const wallet = Keypair.random();
  await friendbot(rig, wallet.publicKey());
  return wallet;
}

/** The simulator's fault switches (scripts/rig/sim-horizon.mjs): each applies to the next submission only; 'clear' removes them. */
export const setFault = (rig: Rig, fault: 'hold' | 'apply-then-drop' | 'drop-before-apply' | 'clear') => simPost(rig, 'faults', fault === 'clear' ? { fault } : { fault, times: 1 });

/**
 * Makes `count` transactions from one account on the simulated ledger: the smallest payment there is, to an
 * account made for it. For a history the reservation cannot read in one page of 200 (server/src/lib/deposit-history.ts).
 * Returns how long it took. (1,000 and 2,500 of them: server/src/__tests__/studio-conversion.test.ts.)
 */
export async function manyTransactions(rig: Rig, from: Keypair, count: number): Promise<{ seconds: number; to: string }> {
  assertLocalRig(rig);
  const to = Keypair.random().publicKey();
  await friendbot(rig, to);
  const server = new Horizon.Server(rig.horizon, { allowHttp: true });
  const account = await server.loadAccount(from.publicKey());
  const began = Date.now();
  for (let n = 0; n < count; n += 1) {
    const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: rig.networkPassphrase })
      .addOperation(Operation.payment({ destination: to, asset: Asset.native(), amount: '0.0000001' }))
      .setTimeout(300)
      .build();
    tx.sign(from);
    await server.submitTransaction(tx);
  }
  return { seconds: Math.round((Date.now() - began) / 1000), to };
}

export interface HostOptions {
  /** XLM the host ends with, in stroops (default 100 XLM). */
  xlm?: bigint;
  /** USDC the host ends with, in stroops (default 250 USDC); 0n gives a line with nothing on it. */
  usdc?: bigint;
  /** false: the host has no USDC line at all. */
  trustline?: boolean;
  usdcPerXlm?: string;
}

/**
 * A host with exactly `xlm` XLM and `usdc` rig USDC on an authorized line, the market at the given rate and
 * the path-request counter at zero.
 */
export async function plantHost(rig: Rig, { xlm = HOST_XLM, usdc = HOST_USDC, trustline = true, usdcPerXlm = RATE_USDC_PER_XLM }: HostOptions = {}): Promise<UsdcHost> {
  assertLocalRig(rig);
  const { issuer, marketMaker } = await simAssets(rig);
  const host = Keypair.random();
  const funder = Keypair.random();
  await friendbot(rig, funder.publicKey());
  await setMarket(rig, { usdcPerXlm });
  const usdcAsset = new Asset('USDC', issuer);
  // The host's one own transaction here (the change-trust) costs one fee: start that much above the target.
  const start = xlm + (trustline ? FEE : 0n);
  await submit(rig, funder, Operation.createAccount({ destination: host.publicKey(), startingBalance: fixed7(start) }));
  if (trustline) await submit(rig, host, Operation.changeTrust({ asset: usdcAsset }));
  if (trustline && usdc > 0n) {
    await submit(
      rig,
      funder,
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: '5000',
        destination: host.publicKey(),
        destAsset: usdcAsset,
        destAmount: fixed7(usdc),
        path: [],
      }),
    );
  }
  const have = { xlm: await balance(rig, host.publicKey()), usdc: await usdcBalance(rig, host.publicKey(), issuer) };
  if (have.xlm !== xlm || have.usdc !== (trustline ? usdc : null)) {
    throw new Error(`the host was not set up as asked: ${have.xlm} stroops of XLM and ${have.usdc} of USDC`);
  }
  const line = await trustlineOf(rig, host.publicKey(), issuer);
  if (trustline && line?.authorized !== true) throw new Error('the host\'s USDC line is not authorized');
  await resetPathRequests(rig);
  return { host, funder, issuer, marketMaker };
}

export async function trustlineOf(rig: Rig, account: string, issuer: string): Promise<{ balance: bigint; authorized: boolean } | null> {
  assertLocalRig(rig);
  const record = await horizonJson<{ balances: Array<{ asset_code?: string; asset_issuer?: string; balance: string; is_authorized?: boolean }> }>(rig, `/accounts/${account}`);
  const line = record?.balances.find((b) => b.asset_code === 'USDC' && b.asset_issuer === issuer);
  return line ? { balance: toStroops(line.balance), authorized: line.is_authorized === true } : null;
}

export async function latestLedger(rig: Rig): Promise<number> {
  assertLocalRig(rig);
  const root = await horizonJson<{ history_latest_ledger: number }>(rig, '/');
  return Number(root?.history_latest_ledger ?? 0);
}

/** What openBooks asks of the organizer's session (support/api.ts Organizer). */
export interface OrganizerReads {
  funding(projectId: string): Promise<Funding>;
  raw<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<ApiAnswer<T>>;
}

/**
 * Once the event exists and before anything is quoted: the distribution account (as the funding answer names
 * it), its balance, the host's balances and the ledger they were read at. Creating an event and opening its
 * page must not have asked the market for a price.
 */
export async function openBooks(rig: Rig, api: OrganizerReads, who: UsdcHost, projectId: string): Promise<Books> {
  assertLocalRig(rig);
  const funding = await api.funding(projectId);
  if (!funding.deposit) throw new Error('the funding answer names no distribution account');
  const distribution = funding.deposit.destination;
  const distributionXlm = await balance(rig, distribution);
  if (distributionXlm === null || distributionXlm < DISTRIBUTION_AMPLE) throw new Error('the distribution account does not hold ample XLM');
  const asked = await pathRequests(rig);
  if (asked['strict-receive'] !== 0 || asked['strict-send'] !== 0) {
    throw new Error(`the market was asked for a price before any quote was requested: ${JSON.stringify(asked)}`);
  }
  const detail = await api.raw<{ project?: { qrEvent?: { id?: unknown } } }>('GET', `/api/qr/projects/${projectId}`);
  const eventId = detail.body.project?.qrEvent?.id;
  if (detail.status !== 200 || typeof eventId !== 'string' || !eventId) throw new Error(`the project detail names no event id (HTTP ${detail.status})`);
  return {
    distribution,
    memo: funding.deposit.memo,
    eventId,
    opening: {
      ledger: await latestLedger(rig),
      host: { xlm: (await balance(rig, who.host.publicKey()))!, usdc: (await usdcBalance(rig, who.host.publicKey(), who.issuer)) ?? 0n },
      distribution: { xlm: distributionXlm },
    },
  };
}

/** One operation of an account's history as the simulated Horizon records it. */
export interface HistoryOp {
  hash: string;
  successful: boolean;
  ledger: number;
  memoType: string;
  feeCharged: bigint;
  type: string;
  from: string;
  to: string;
  amount: bigint;
  destNative: boolean;
  sourceAssetCode: string | null;
  sourceAssetIssuer: string | null;
  sourceAmount: bigint | null;
  sourceMax: bigint | null;
  path: unknown[];
}

interface TxRecord {
  paging_token?: string;
  hash: string;
  successful: boolean;
  ledger: number;
  memo_type: string;
  fee_charged: string;
  source_account: string;
}
interface OpRecord {
  type: string;
  source_account: string;
  from?: string;
  to?: string;
  account?: string;
  amount?: string;
  starting_balance?: string;
  asset_type?: string;
  source_asset_code?: string;
  source_asset_issuer?: string;
  source_amount?: string;
  source_max?: string;
  path?: unknown[];
}

/** Page sizes of the two history reads; the simulated Horizon serves at most 200 records a page. */
export const TX_PAGE = 200;
export const OPS_PAGE = 200;

/**
 * Every operation of every transaction the account sent, failed ones included, oldest first, read from the
 * ledger. All of it or an error, never a silent part: the account's transactions are read page after page
 * (cursor) until a page comes back short, and a transaction whose operations fill a whole page, or that shows
 * none, stops the read (a Stellar transaction has at most 100 operations, so a full page of 200 means the
 * answer cannot be trusted). Paging needs one paging token per transaction; two transactions sharing a token
 * while more than one page is read also stop it, because the cursor could step over one of them.
 */
export async function operationsSentBy(rig: Rig, account: string): Promise<HistoryOp[]> {
  assertLocalRig(rig);
  const out: HistoryOp[] = [];
  const seen = new Set<string>();
  const tokens = new Set<string>();
  let cursor: string | null = null;
  let paged = false;
  for (let pageNumber = 1; ; pageNumber++) {
    if (pageNumber > 1000) throw new Error('the account history did not end after 1000 pages');
    const page: { _embedded: { records: TxRecord[] } } | null = await horizonJson<{ _embedded: { records: TxRecord[] } }>(
      rig,
      `/accounts/${account}/transactions?order=asc&limit=${TX_PAGE}&include_failed=true${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
    );
    if (!page) throw new Error('the account whose history was asked for does not exist on the ledger');
    const records: TxRecord[] = page._embedded.records;
    if (records.length > TX_PAGE) throw new Error(`the ledger returned ${records.length} transactions for a page of ${TX_PAGE}`);
    const full = records.length === TX_PAGE;
    paged ||= full;
    for (const tx of records) {
      if (seen.has(tx.hash)) throw new Error('the ledger returned a transaction twice while its history was read page by page');
      seen.add(tx.hash);
      if (tx.paging_token !== undefined) {
        if (paged && tokens.has(tx.paging_token)) throw new Error('two transactions share one paging token, so a history of more than one page cannot be read reliably');
        tokens.add(tx.paging_token);
      }
      if (tx.source_account !== account) continue;
      out.push(...(await operationsOf(rig, tx)));
    }
    if (!full) return out;
    const last = records[records.length - 1].paging_token;
    if (!last || last === cursor) throw new Error('the ledger gave no cursor to continue the account history from');
    cursor = last;
  }
}

async function operationsOf(rig: Rig, tx: TxRecord): Promise<HistoryOp[]> {
  const ops = await horizonJson<{ _embedded: { records: OpRecord[] } }>(rig, `/transactions/${tx.hash}/operations?order=asc&limit=${OPS_PAGE}`);
  const records = ops?._embedded.records ?? [];
  if (records.length === 0) throw new Error('a transaction of the account shows no operations on the ledger');
  if (records.length >= OPS_PAGE) throw new Error(`a transaction shows ${records.length} operations, a full page: the list may be cut short`);
  const out: HistoryOp[] = [];
  {
    for (const op of records) {
      out.push({
        hash: tx.hash,
        successful: tx.successful,
        ledger: Number(tx.ledger),
        memoType: tx.memo_type,
        feeCharged: BigInt(tx.fee_charged),
        type: op.type,
        from: op.from ?? op.source_account,
        to: op.to ?? op.account ?? '',
        amount: toStroops(op.amount ?? op.starting_balance ?? '0'),
        destNative: op.asset_type === 'native' || op.type === 'create_account',
        sourceAssetCode: op.source_asset_code ?? null,
        sourceAssetIssuer: op.source_asset_issuer ?? null,
        sourceAmount: op.source_amount === undefined ? null : toStroops(op.source_amount),
        sourceMax: op.source_max === undefined ? null : toStroops(op.source_max),
        path: op.path ?? [],
      });
    }
  }
  return out;
}

/** Where this run's evidence goes: outside the repository when USDC_EVIDENCE names a folder, else test-results/usdc. */
export const EVIDENCE = resolve(process.env.USDC_EVIDENCE ?? 'test-results/usdc');

const json = (value: unknown) => JSON.stringify(value, (_, v) => (typeof v === 'bigint' ? String(v) : v), 2) + '\n';

/**
 * fixture.json as the exporter reads it (scripts/optc/ledger.mjs,
 * validateFixture): the identities of the case and no others (host, distribution, issuer; the accounts that
 * only set the fixture up, the funder and the simulator's market maker, are not identities of the case), the
 * event's real id, and the opening balances as decimal amounts. Public keys and ids only.
 */
export function fixtureOf(caseName: string, rig: Rig, who: UsdcHost, books: Books, ids: { projectId: string }) {
  const build = process.env.USDC_BUILD;
  if (!build || !/^[0-9a-f]{7,64}$/.test(build)) throw new Error('USDC_BUILD must name the build (a commit id); tests/rig/usdc/run.mjs sets it');
  return {
    case: caseName,
    build,
    rigOffset: Number(process.env.RIG_PORT_OFFSET || 0),
    networkPassphrase: rig.networkPassphrase,
    identities: { host: who.host.publicKey(), distribution: books.distribution, issuer: who.issuer },
    projectId: ids.projectId,
    eventId: books.eventId,
    memo: books.memo,
    opening: {
      ledger: books.opening.ledger,
      host: { xlm: fixed7(books.opening.host.xlm), usdc: fixed7(books.opening.host.usdc) },
      distribution: { xlm: fixed7(books.opening.distribution.xlm) },
    },
  };
}

export function writeFixture(caseName: string, rig: Rig, who: UsdcHost, books: Books, ids: { projectId: string }): void {
  const dir = resolve(EVIDENCE, caseName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'fixture.json'), json(fixtureOf(caseName, rig, who, books, ids)));
}

export function writeEvidence(caseName: string, file: string, value: unknown): void {
  const dir = resolve(EVIDENCE, caseName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, file), typeof value === 'string' ? value : json(value));
}