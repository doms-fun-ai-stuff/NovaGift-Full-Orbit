import { vi } from 'vitest';
import type { Funding, Payout } from '@/api/funding.api';
import type { Ticket } from '@/api/guest.api';

/** Valid ed25519 account addresses (checksums included). */
export const HOST = 'GAPWPEZ5IMHAH7KO5QVJENKN2PMRC6ILAFX75RLF52C6EG6ULPFP23JP';
export const DISTRIBUTION = 'GDQYNIO73N6NTKGN6NEDYOWSHVATOPQL3QZ5KN6QOIUPXOGUR7ALM46B';
export const GUEST_A = 'GAGDBQADRAQIMTQNAKTFBFCJ7PD2F4ELRBTACGN5BRHB4EWQDKGHQ2BS';
export const GUEST_B = 'GA4DMSHGZ2GEE4HBGZPN7GMVIR2RU6VX6PBA6GPF74OXPCJEVSXUDNPS';
export const TX_HASH = 'a'.repeat(64);

const XLM = 10_000_000n;
const stroops = (xlm: number) => (BigInt(xlm) * XLM).toString();

/** Funding for a 2 x 3 XLM event; pass whole-XLM amounts to override. */
export function makeFunding(
  over: { funded?: number; paid?: number; reserved?: number; refunded?: number; required?: number; float?: boolean } = {},
): Funding {
  const required = over.required ?? 6;
  const funded = over.funded ?? 0;
  const paid = over.paid ?? 0;
  const reserved = over.reserved ?? 0;
  const refunded = over.refunded ?? 0;
  const spendable = funded - refunded;
  const shortfall = Math.max(0, required - funded);
  return {
    eventId: 'evt_1',
    assetCode: 'XLM',
    requiredAtomic: stroops(required),
    fundedAtomic: stroops(funded),
    paidAtomic: stroops(paid),
    reservedAtomic: stroops(reserved),
    availableAtomic: stroops(Math.max(0, Math.min(spendable, required) - paid - reserved)),
    excessAtomic: stroops(Math.max(0, spendable - required)),
    shortfallAtomic: stroops(shortfall),
    refundedAtomic: stroops(refunded),
    isFullyFunded: shortfall === 0,
    deposit: {
      destination: DISTRIBUTION,
      memo: 'NG-ABCDEFGHIJ',
      memoType: 'text',
      amountDueAtomic: stroops(shortfall),
      networkPassphrase: 'Test SDF Network ; September 2015',
    },
    deposits: funded
      ? [{ txHash: TX_HASH, source: HOST, amountAtomic: stroops(funded), ledger: 42, createdAt: '2026-12-19T00:00:00Z', explorerUrl: `https://stellar.expert/explorer/testnet/tx/${TX_HASH}` }]
      : [],
    float: over.float === false ? null : { balanceAtomic: stroops(20), reserveAtomic: stroops(1), liabilitiesAtomic: stroops(6), feeFloatAtomic: stroops(13) },
  };
}

export function makePayout(over: Partial<Payout> = {}): Payout {
  return {
    id: 'job_1',
    kind: 'QR',
    codeId: 'code_1',
    recipientId: null,
    destination: GUEST_A,
    amountAtomic: stroops(3),
    status: 'queued',
    txHash: null,
    explorerUrl: null,
    confirmedAt: null,
    ...over,
  };
}

export const confirmedPayout = (over: Partial<Payout> = {}) =>
  makePayout({
    status: 'confirmed',
    txHash: 'b'.repeat(64),
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${'b'.repeat(64)}`,
    confirmedAt: '2026-12-19T00:00:10Z',
    ...over,
  });

export function makeTicket(over: Partial<Ticket> = {}): Ticket {
  return {
    active: true,
    amount: '3',
    assetCode: 'XLM',
    eventId: 'evt_1',
    eventName: 'Volunteer Night',
    status: 'ACTIVE',
    eventType: 'POOL',
    projectId: 'proj_1',
    windowStatus: 'active',
    reserved: false,
    ...over,
  };
}

/** GET /api/qr/projects/:id for a 2 x 3 XLM "Volunteer Night" event with one used and one active ticket. */
export function makeProjectResponse(over: { status?: string; funding?: Funding | null } = {}) {
  return {
    project: {
      id: 'proj_1',
      name: 'Volunteer Night',
      kind: 'QR_EVENT',
      assetCode: 'XLM',
      budget: '6',
      status: over.status ?? 'DRAFT',
      ownerWallet: HOST,
      recipients: [],
      qrEvent: {
        id: 'evt_1',
        startAt: '2026-12-19T00:00:00Z',
        endAt: '2036-12-31T00:00:00Z', // years away: the pages compare it with the clock, and a past end reads as closed
        eventType: 'POOL',
        poolSize: 2,
        amountAtomic: '30000000',
        spentAtomic: '30000000',
        generated: 2,
        redeemed: 1,
        codes: [
          { id: 'code_1', code: 'TICKET1', status: 'USED', claimTxHash: 'b'.repeat(64), assignedContact: null },
          { id: 'code_2', code: 'TICKET2', status: 'ACTIVE', claimTxHash: null, assignedContact: null },
        ],
      },
    },
    claimPassStats: { issued: 0, redeemed: 0, expired: 0, total: 0, reservedAmount: 0 },
    windowStatus: { status: 'active', message: 'Open' },
    funding: over.funding === undefined ? makeFunding({ funded: 3 }) : over.funding,
  };
}

/** A STANDARD project's recipient row as GET /api/qr/projects/:id returns it. */
export function makeRecipientRow(n: number, over: { status?: string; pass?: unknown; amount?: string } = {}) {
  return {
    id: `rec_${n}`,
    name: `Guest ${n}`,
    email: `guest${n}@example.test`,
    wallet: null,
    amount: over.amount ?? '3',
    assetCode: 'XLM',
    channel: 'EMAIL',
    status: over.status ?? 'DRAFT',
    pass: over.pass ?? null,
  };
}

/** GET /api/qr/projects/:id for a STANDARD project with three 3 XLM recipients. */
export function makeStandardProjectResponse(over: { status?: string; funding?: Funding | null; recipients?: unknown[] } = {}) {
  return {
    project: {
      id: 'proj_std',
      name: 'Team Thanks',
      kind: 'STANDARD',
      assetCode: 'XLM',
      budget: '9',
      status: over.status ?? 'DRAFT',
      ownerWallet: HOST,
      recipients: over.recipients ?? [1, 2, 3].map((n) => makeRecipientRow(n)),
      qrEvent: null,
    },
    claimPassStats: { issued: 0, redeemed: 0, expired: 0, total: 0, reservedAmount: 0 },
    windowStatus: null,
    funding: over.funding ?? null,
  };
}

type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };
type Route = Reply | ((body: unknown) => Reply | Promise<Reply>);

/**
 * Stubs global fetch with routes keyed "METHOD /path" (query strings ignored).
 * Unmatched requests fail the test loudly. Returns the mock for call assertions.
 */
/** GET /api/qr/settings as the rig's server answers it; every mockApi serves it unless a test overrides it. */
export const TEST_SETTINGS = {
  network: 'testnet',
  newWalletMinAtomic: '30000000',
  minGiftAtomic: '10000000',
  usdcPayouts: true,
  usdc: { code: 'USDC', issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5' },
  pointsPerGift: 10,
};
export const SETTINGS_KEY = 'GET /api/qr/settings';
/** The route of a server that names this ledger in its settings; null: it names none that the page knows. */
export const onLedger = (network: 'simulated' | 'testnet' | null) => ({ [SETTINGS_KEY]: { body: { ...TEST_SETTINGS, network } } });

export function mockApi(routes: Record<string, Route | Route[]>) {
  const all = { [SETTINGS_KEY]: { body: TEST_SETTINGS }, ...routes };
  const queues = new Map(Object.entries(all).map(([k, v]) => [k, Array.isArray(v) ? [...v] : [v]]));
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    const key = `${init?.method ?? 'GET'} ${path}`;
    const queue = queues.get(key);
    if (!queue) throw new Error(`Unexpected request: ${key}`);
    // Each route answers in order; the last answer repeats.
    const route = queue.length > 1 ? queue.shift()! : queue[0];
    const reply = await Promise.race([
      typeof route === 'function' ? route(init?.body ? JSON.parse(String(init.body)) : undefined) : route,
      // As the browser's own fetch: a request that is given up ends with an error, whatever the server does.
      new Promise<never>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('The request was given up.', 'AbortError')));
      }),
    ]);
    return new Response(JSON.stringify(reply.body ?? {}), {
      status: reply.status ?? 200,
      headers: { 'Content-Type': 'application/json', ...reply.headers },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** An answer that comes only when the test sends it, for a page that is used while a request is under way. */
export function lateReply() {
  let send!: (reply: Reply) => void;
  const answer = new Promise<Reply>((resolve) => {
    send = resolve;
  });
  return { route: () => answer, send };
}

/** Requests made so far, as "METHOD /path" with their parsed JSON bodies (the shared settings read left out). */
export function requestsOf(fetchMock: ReturnType<typeof mockApi>) {
  return fetchMock.mock.calls
    .map(([input, init]) => ({
      key: `${init?.method ?? 'GET'} ${new URL(String(input), 'http://localhost').pathname}`,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }))
    .filter((request) => request.key !== SETTINGS_KEY);
}
