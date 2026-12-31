import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect } from '@playwright/test';
import { balance, horizonJson } from '../../support/ledger';
import { usdcBalance } from '../../support/usdc';
import type { Attempt } from './api';
import { EVIDENCE, FEE, STROOPS, fixed7, operationsSentBy, pathRequests, submissionCounts } from './fixture';
import type { Case } from './kit';
import { DECLARED_UNMATCHED, declaredUnmatched, readMoneyReport, unmatchedProblem, type MoneyReport, type UnmatchedPayment } from './money-check.mjs';
import type { Release } from './watch';

/**
 * What happened to the money in a case, each thing counted from its own source, so that no single one can hide
 * what another shows:
 *
 *   released, asked       the wire and the wallet of every page of the organizer (support/watch.ts)
 *   handedOver            the simulated ledger's own counter of submissions, by hash, repeats included
 *   onLedger              the organizer's transactions as the ledger records them, failed ones too
 *   event                 what the funding account gained on the ledger, and what the database-backed API says
 *   spent                 the organizer's own balances against the opening ones
 *
 * A case states the whole of it (toEqual), never only the part it is about.
 */
export interface Facts {
  /** Different transactions released to the pages. */
  released: { conversions: number; payments: number; unreadable: number };
  /** Transactions that more than one page was handed. The rule: none. */
  releasedTwice: number;
  /** Times a transaction was released while an earlier one could still land. The rule: none (rule F1). */
  signableTogether: number;
  /** Requests a wallet put before the person. */
  asked: { conversions: number; payments: number };
  /** Submissions the simulated ledger counted; other: of a transaction no route had released to that page. */
  handedOver: { conversions: number; payments: number; other: number };
  /** Transactions of the organizer in a ledger. payments: every XLM payment to the funding account, also one made outside the app. */
  onLedger: { conversions: number; payments: number; failed: number };
  event: { gained: string; funded: string; excess: string; deposits: number };
  /** Price requests of the organizer: what a conversion into exactly the XLM due costs (strict-receive). */
  priceRequests: number;
  /** Price requests for a guest who may take a gift as USDC: what its XLM is worth (strict-send). Never the organizer's. */
  guestPriceRequests: number;
  /** Down by; a minus sign means up by. */
  spent: { xlm: string; usdc: string };
}

const amount = (stroops: bigint) => (stroops < 0n ? `-${fixed7(-stroops)}` : fixed7(stroops));

/** Every release to any page of the case, with the window it went to. */
export async function releasesOf(c: Case): Promise<Array<Release & { window: number }>> {
  return (await Promise.all(c.windows.map(async (w, window) => (await w.wire.releases()).map((r) => ({ ...r, window }))))).flat().sort((a, b) => a.at - b.at);
}

/** How many releases of a new transaction came while an earlier released one was neither in a ledger nor past its limit. */
async function signableTogether(c: Case, releases: Release[]): Promise<number> {
  const first = releases.filter((r, i) => releases.findIndex((other) => other.hash === r.hash) === i);
  const handed = c.windows.flatMap((w) => w.wire.handed);
  const closed = new Map<string, number>();
  for (const { hash } of first) {
    const tx = await horizonJson<{ created_at: string }>(c.rig, `/transactions/${hash}`);
    // A close time is a whole second, rounded down: it cannot have landed before a page handed it over.
    if (tx) closed.set(hash, Math.max(Date.parse(tx.created_at), ...handed.filter((h) => h.hash === hash).map((h) => h.at).slice(0, 1)));
  }
  let count = 0;
  for (const [i, later] of first.entries()) {
    for (const earlier of first.slice(0, i)) {
      const landed = closed.get(earlier.hash);
      // Settled: in a ledger that closed before this release (the same millisecond is not before), or its time limit (and the proof's 5 seconds) had passed.
      if ((landed !== undefined && landed < later.at) || later.at > earlier.validUntilMs + 5_000) continue;
      count += 1;
    }
  }
  return count;
}

export async function facts(c: Case): Promise<Facts> {
  const { rig, who, books } = c;
  const host = who.host.publicKey();
  const releases = await releasesOf(c);
  const kindOf = new Map(releases.map((r) => [r.hash, r.is]));
  const distinct = (is: Release['is']) => new Set(releases.filter((r) => r.is === is).map((r) => r.hash)).size;
  const counts = await submissionCounts(rig);
  const counted = (is: Release['is']) =>
    [...kindOf].filter(([, kind]) => kind === is).reduce((sum, [hash]) => sum + (counts[hash] ?? 0) - (c.handedBefore[hash] ?? 0), 0);
  const sent = (await operationsSentBy(rig, host)).filter((op) => op.ledger > books.opening.ledger);
  const funding = await c.api.funding(c.projectId);
  const asked = c.windows.flatMap((w) => w.wire.asked);
  const prices = await pathRequests(rig);
  return {
    released: { conversions: distinct('conversion'), payments: distinct('payment'), unreadable: distinct('unreadable') + distinct('other') },
    releasedTwice: [...kindOf.keys()].filter((hash) => new Set(releases.filter((r) => r.hash === hash).map((r) => r.window)).size > 1).length,
    signableTogether: await signableTogether(c, releases),
    asked: { conversions: asked.filter((kind) => kind === 'conversion').length, payments: asked.filter((kind) => kind !== 'conversion').length },
    handedOver: {
      conversions: counted('conversion'),
      payments: counted('payment'),
      other: c.windows.flatMap((w, window) => w.wire.handed.filter(({ hash }) => !releases.some((r) => r.hash === hash && r.window === window))).length,
    },
    onLedger: {
      conversions: sent.filter((op) => op.successful && op.type.startsWith('path_payment')).length,
      payments: sent.filter((op) => op.successful && op.type === 'payment' && op.to === books.distribution && op.destNative).length,
      failed: sent.filter((op) => !op.successful).length,
    },
    event: {
      gained: amount((await balance(rig, books.distribution))! - books.opening.distribution.xlm),
      funded: amount(BigInt(funding.fundedAtomic)),
      excess: amount(BigInt(funding.excessAtomic)),
      deposits: funding.deposits.length,
    },
    priceRequests: prices['strict-receive'],
    guestPriceRequests: prices['strict-send'],
    spent: {
      xlm: amount(books.opening.host.xlm - (await balance(rig, host))!),
      usdc: amount(books.opening.host.usdc - ((await usdcBalance(rig, host, who.issuer)) ?? 0n)),
    },
  };
}

type Change = { [K in keyof Facts]?: Partial<Facts[K]> | Facts[K] };
const changed = (base: Facts, change: Change): Facts =>
  Object.fromEntries(Object.entries(base).map(([key, value]) => {
    const other = change[key as keyof Facts];
    return [key, other === undefined ? value : typeof value === 'object' ? { ...value, ...(other as object) } : other];
  })) as unknown as Facts;

/** Nothing was asked for and nothing moved. */
export const nothing = (change: Change = {}): Facts =>
  changed(
    {
      released: { conversions: 0, payments: 0, unreadable: 0 },
      releasedTwice: 0,
      signableTogether: 0,
      asked: { conversions: 0, payments: 0 },
      handedOver: { conversions: 0, payments: 0, other: 0 },
      onLedger: { conversions: 0, payments: 0, failed: 0 },
      event: { gained: amount(0n), funded: amount(0n), excess: amount(0n), deposits: 0 },
      priceRequests: 0,
      guestPriceRequests: 0,
      spent: { xlm: amount(0n), usdc: amount(0n) },
    },
    change,
  );

/** At the fixture's market, 0.2 USDC for 1 XLM. */
const usdcFor = (xlmWhole: number) => (BigInt(xlmWhole) * STROOPS) / 5n;
const fees = (count: number) => BigInt(count) * FEE;

/** Converted, nothing paid: the first approval alone. */
export const convertedOnly = (c: Case, change: Change = {}): Facts =>
  changed(
    nothing({
      released: { conversions: 1 },
      asked: { conversions: 1 },
      handedOver: { conversions: 1 },
      onLedger: { conversions: 1 },
      priceRequests: 1,
      spent: { xlm: amount(fees(1) - BigInt(c.dueXlm) * STROOPS), usdc: amount(usdcFor(c.dueXlm)) },
    }),
    change,
  );

/** Funded once from USDC: one conversion, one payment, one of everything, two network fees. */
export const fundedFromUsdc = (c: Case, change: Change = {}): Facts =>
  changed(
    nothing({
      released: { conversions: 1, payments: 1 },
      asked: { conversions: 1, payments: 1 },
      handedOver: { conversions: 1, payments: 1 },
      onLedger: { conversions: 1, payments: 1 },
      event: { gained: fixed7(BigInt(c.dueXlm) * STROOPS), funded: fixed7(BigInt(c.dueXlm) * STROOPS), deposits: 1 },
      priceRequests: 1,
      spent: { xlm: amount(fees(2)), usdc: amount(usdcFor(c.dueXlm)) },
    }),
    change,
  );

/** Funded once with plain XLM: one payment, no price, no USDC. */
export const fundedInXlm = (c: Case, change: Change = {}): Facts =>
  changed(
    nothing({
      released: { payments: 1 },
      asked: { payments: 1 },
      handedOver: { payments: 1 },
      onLedger: { payments: 1 },
      event: { gained: fixed7(BigInt(c.dueXlm) * STROOPS), funded: fixed7(BigInt(c.dueXlm) * STROOPS), deposits: 1 },
      spent: { xlm: amount(BigInt(c.dueXlm) * STROOPS + fees(1)) },
    }),
    change,
  );

/** The organizer's XLM, down by `whole` XLM (up, when negative), this many network fees, and any smaller payments of theirs. */
export const xlmDown = (whole: number, feesPaid: number, small = 0n) => amount(BigInt(whole) * STROOPS + fees(feesPaid) + small);
/** What that much XLM costs in USDC at the fixture's market. */
export const usdcDown = (xlmWhole: number) => amount(usdcFor(xlmWhole));
export const whole = (xlmWhole: number) => amount(BigInt(xlmWhole) * STROOPS);

/** The event as its owner's API answers show it. The draft itself is a digest: it carries the ticket codes, which no failed comparison may print. */
export async function draftOf(c: Case) {
  const { body } = await c.api.raw<{ project: unknown }>('GET', `/api/qr/projects/${c.projectId}`);
  const { conversion, ...funding } = await c.api.funding(c.projectId);
  return { draft: createHash('sha256').update(JSON.stringify(body.project)).digest('hex'), funding, conversion: conversion?.attempt ?? null };
}

/** The case's conversion as the database holds it now, by the id the preparing page was given; the last of `prepared`, when there were more. */
export async function conversionOf(c: Case, prepared = 1): Promise<Attempt> {
  const ids = [...new Set((await releasesOf(c)).map((r) => r.conversionId).filter((id): id is string => id !== null))];
  expect(ids.length, 'conversions this case prepared').toBe(prepared);
  return c.api.conversion(c.projectId, ids[prepared - 1]);
}
/** The event was funded from the conversion: COMPLETE, with the verified payment linked to it. */
export async function expectComplete(c: Case, paidXlm = c.dueXlm, prepared = 1): Promise<void> {
  const { state, deposit } = await conversionOf(c, prepared);
  expect([state, deposit?.state, deposit?.amountAtomic], 'the conversion is complete and names the payment it funded').toEqual(['COMPLETE', 'VERIFIED', String(BigInt(paidXlm) * STROOPS)]);
}

/** The requests of a page that could change something in Studio, in order: "POST /api/qr/projects/<id>/deposits 200". */
export const changesAsked = (c: Case, window = 0): string[] =>
  c.windows[window].wire.requests.filter((r) => r.method !== 'GET' && r.path.startsWith('/api/qr/')).map((r) => `${r.method} ${r.path} ${r.status}`);
/** Everything a page asks of Studio to fund an event with plain XLM: prepared, confirmed after the wallet, recorded. The same with funding from USDC on and off. */
export const PLAIN_XLM_REQUESTS = ['POST /api/qr/projects/<id>/deposits/prepare 200', 'POST /api/qr/projects/<id>/deposits/prepare 200', 'POST /api/qr/projects/<id>/deposits 200'] as const;
export const conversionRequests = (c: Case): string[] => c.windows.flatMap((w) => w.wire.requests).filter((r) => r.path.includes('/funding/conversions/')).map((r) => `${r.method} ${r.path} ${r.status}`);

// ---------------------------------------------------------------- the money check

const declaredFile = () => resolve(EVIDENCE, DECLARED_UNMATCHED);
const readText = (file: string) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};
/** From here to the end of this rig, these payments are in NovaGift's account and credited to no event. */
export function declareUnmatched(payments: UnmatchedPayment[]): void {
  mkdirSync(EVIDENCE, { recursive: true });
  writeFileSync(declaredFile(), JSON.stringify([...(declaredUnmatched(readText(declaredFile())) ?? []), ...payments]));
}

/**
 * The repository's money check, on this rig, now: every figure rebuilt from the ledger alone agrees with the
 * database to the last stroop, and the payments credited to no event are exactly the declared ones, plus
 * `meanwhile`, which are only so at this moment (a payment that landed and that no look has found yet).
 */
export async function moneyCheck(c: Case, meanwhile: UnmatchedPayment[] = []): Promise<MoneyReport> {
  const report = resolve('test-results/ledger-check.json');
  rmSync(report, { force: true });
  const since = Date.now();
  const exitCode = await new Promise<number>((done) =>
    execFile(process.execPath, ['scripts/rig/ledger-check.mjs', '--mode', 'sim', '--settings', 'rig', '--json'], { env: { ...process.env, RIG_MODE: 'sim' }, timeout: 120_000 }, (error) =>
      done(error ? (typeof error.code === 'number' ? error.code : 1) : 0),
    ),
  );
  const judged = readMoneyReport(readText(report), { since, exitCode });
  expect([judged.outcome, judged.problem], 'the money check').toEqual(['passed', null]);
  const declared = declaredUnmatched(readText(declaredFile()));
  expect(unmatchedProblem(judged.report, declared && [...declared, ...meanwhile])).toBeNull();
  const mine = judged.report!.events.find((event) => event.id === c.books.eventId);
  expect(mine?.identityHolds, 'funded = paid + reserved + available + excess + refunded').toBe(true);
  return judged.report!;
}

/** The case's own balance sheet in the money check, in whole XLM. */
export async function expectSheet(c: Case, want: { funded: number; paid?: number; reserved?: number; available?: number; excess?: number; refunded?: number }): Promise<MoneyReport> {
  const report = await moneyCheck(c);
  const { sheet } = report.events.find((event) => event.id === c.books.eventId)!;
  const atomic = (xlmWhole = 0) => String(BigInt(xlmWhole) * STROOPS);
  expect({ funded: sheet.funded, paid: sheet.paid, reserved: sheet.reserved, available: sheet.available, excess: sheet.excess, refunded: sheet.refunded }, 'the event\'s balance sheet').toEqual({
    funded: atomic(want.funded), paid: atomic(want.paid), reserved: atomic(want.reserved), available: atomic(want.available), excess: atomic(want.excess), refunded: atomic(want.refunded),
  });
  return report;
}

/** The whole of what happened, compared with the whole of what should have. */
export async function expectFacts(c: Case, want: Facts, why: string): Promise<void> {
  expect(await facts(c), why).toEqual(want);
}
