import type { Page, Request } from '@playwright/test';
import { FeeBumpTransaction, TransactionBuilder } from '@stellar/stellar-sdk';
import type { Rig } from '../../support/rig';
import { noteRead } from './pace';

/**
 * What one page did about money, read off the wire and off the wallet, never from what the page says. Four things
 * are counted apart, because each can be right while the next is wrong:
 *
 *   released   transactions the server handed to this page to sign, on either route. The hash is worked out from
 *              the bytes themselves, not taken from the answer beside them.
 *   asked      requests the simulated wallet put before the person (its window opened), approved or not.
 *   handed     signed transactions this page sent towards the ledger, by hash, counted as they leave.
 *   requests   every request to the API, in order, with its status.
 *   messages   the thank-yous this page opened, by the alert they belong to, and how often it marked all as read.
 *
 * Transactions stay in this process: only a hash, a kind, an amount and a time limit are kept.
 */
export interface Release {
  /** The route that released it: funding/conversions/<id>/prepare, or deposits/prepare. */
  route: 'conversion' | 'payment';
  /** What the bytes say it is; 'unreadable' when a 200 answer could not be read (counted, never dropped). */
  is: 'conversion' | 'payment' | 'other' | 'unreadable';
  hash: string;
  /** XLM bought or paid, as the transaction says it. */
  amountXlm: string;
  validUntilMs: number;
  /** When this page got it (this machine's clock). */
  at: number;
  /** The conversion's id, for the conversion route. */
  conversionId: string | null;
}

export interface ApiRequest {
  method: string;
  /** The path with every id replaced. */
  path: string;
  /** The project the path names, or null. Kept in this process: the evidence says only whether it is the case's own. */
  project: string | null;
  /** null while unanswered, 0 when the request failed. */
  status: number | null;
  /** The server's code for a refusal, for the evidence. */
  error?: string;
}

/** One request about a message: when it left and was answered, by this machine's clock. */
export interface Opened {
  alert: string;
  t: number;
  until: number;
  /** null while unanswered, 0 when the request failed. */
  status: number | null;
}

export interface Wire {
  /** Every answer still on its way is read first. */
  releases(): Promise<Release[]>;
  asked: Array<'conversion' | 'payment' | 'other'>;
  handed: Array<{ hash: string; at: number }>;
  requests: ApiRequest[];
  messages: { opened: Opened[]; markedAllRead: number };
}

const shape = (pathname: string) =>
  pathname
    .replace(/\/projects\/[^/]+/, '/projects/<id>')
    .replace(/\/conversions\/(?!quote$)[^/]+/, '/conversions/<id>')
    .replace(/\/[\w-]{16,}(?=\/|$)/g, '/<id>');

/** What a transaction is, from its bytes. */
export function readTransaction(xdr: string, networkPassphrase: string): Pick<Release, 'is' | 'hash' | 'amountXlm' | 'validUntilMs'> {
  const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
  const hash = tx.hash().toString('hex');
  if (tx instanceof FeeBumpTransaction || tx.operations.length !== 1) return { is: 'other', hash, amountXlm: '', validUntilMs: Infinity };
  const [op] = tx.operations;
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  const validUntilMs = maxTime > 0 ? maxTime * 1000 : Infinity;
  if (op.type === 'pathPaymentStrictReceive' && op.destination === tx.source && op.destAsset.isNative()) return { is: 'conversion', hash, amountXlm: op.destAmount, validUntilMs };
  if (op.type === 'payment' && op.asset.isNative()) return { is: 'payment', hash, amountXlm: op.amount, validUntilMs };
  return { is: 'other', hash, amountXlm: '', validUntilMs };
}

/** Attach before the page's first navigation. */
export async function watchWire(page: Page, rig: Rig): Promise<Wire> {
  const horizon = new URL(rig.horizon).host;
  const releases: Release[] = [];
  const reading: Array<Promise<void>> = [];
  const entries = new Map<Request, ApiRequest>();
  const opening = new Map<Request, Opened>();
  const answered = (request: Request, status: number) => {
    const message = opening.get(request);
    if (message) Object.assign(message, { until: Date.now(), status });
  };
  const wire: Wire = {
    releases: async () => {
      await Promise.all(reading);
      return [...releases];
    },
    asked: [],
    handed: [],
    requests: [],
    messages: { opened: [], markedAllRead: 0 },
  };

  // The wallet's window is a new element for each request it asks about, so its openings are its requests. Told
  // to this process as they happen: a page that is loaded again loses nothing.
  await page.exposeFunction('novagiftJourneyWalletAsked', (kind: string) => {
    wire.asked.push(kind === 'conversion' || kind === 'payment' ? kind : 'other');
  });
  await page.addInitScript(() => {
    const seen = new WeakSet<Element>();
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          const windows = [node, ...node.querySelectorAll('[data-testid="dev-wallet-prompt"]')].filter((el) => el.matches('[data-testid="dev-wallet-prompt"]'));
          for (const opened of windows) {
            if (seen.has(opened)) continue;
            seen.add(opened);
            (window as unknown as { novagiftJourneyWalletAsked: (kind: string) => void }).novagiftJourneyWalletAsked(opened.getAttribute('data-kind') ?? '');
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
  });

  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'POST' && url.host === horizon && url.pathname === '/transactions') {
      let hash = 'unreadable';
      try {
        hash = readTransaction(new URLSearchParams(request.postData() ?? '').get('tx') ?? '', rig.networkPassphrase).hash;
      } catch {
        // Counted as a transaction nobody released.
      }
      wire.handed.push({ hash, at: Date.now() });
      return;
    }
    if (!url.pathname.startsWith('/api/')) return;
    noteRead(request.method(), url.pathname);
    const project = /\/projects\/([^/]+)/.exec(url.pathname)?.[1] ?? null;
    const entry: ApiRequest = { method: request.method(), path: shape(url.pathname), project, status: null };
    entries.set(request, entry);
    wire.requests.push(entry);
    if (request.method() !== 'POST') return;
    if (url.pathname === '/api/notifications/mark-all-read') wire.messages.markedAllRead += 1;
    const alert = /^\/api\/thanks\/notifications\/([^/]+)\/open$/.exec(url.pathname)?.[1];
    if (!alert) return;
    const message: Opened = { alert: decodeURIComponent(alert), t: Date.now(), until: Date.now(), status: null };
    opening.set(request, message);
    wire.messages.opened.push(message);
  });
  page.on('requestfailed', (request) => {
    const entry = entries.get(request);
    if (entry) entry.status = 0;
    answered(request, 0);
  });
  page.on('response', (response) => {
    const request = response.request();
    const entry = entries.get(request);
    if (entry) entry.status = response.status();
    answered(request, response.status());
    if (entry && response.status() >= 400) void response.json().then((body: { error?: string }) => (entry.error = body.error), () => {});
    if (request.method() !== 'POST' || response.status() !== 200) return;
    const { pathname } = new URL(response.url());
    const conversion = /^\/api\/qr\/projects\/[^/]+\/funding\/conversions\/([^/]+)\/prepare$/.exec(pathname);
    if (!conversion && !/^\/api\/qr\/projects\/[^/]+\/deposits\/prepare$/.test(pathname)) return;
    const at = Date.now();
    const base = { route: conversion ? ('conversion' as const) : ('payment' as const), at, conversionId: conversion?.[1] ?? null };
    reading.push(
      response.json().then(
        (body: { xdr?: string }) => void releases.push({ ...base, ...readTransaction(body.xdr ?? '', rig.networkPassphrase) }),
        () => void releases.push({ ...base, is: 'unreadable', hash: `unreadable-${at}-${releases.length}`, amountXlm: '', validUntilMs: Infinity }),
      ).catch(() => void releases.push({ ...base, is: 'unreadable', hash: `unreadable-${at}-${releases.length}`, amountXlm: '', validUntilMs: Infinity })),
    );
  });
  return wire;
}
