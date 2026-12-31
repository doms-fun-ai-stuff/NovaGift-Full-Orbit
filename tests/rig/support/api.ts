import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk';
import { CREATES, createInTurn } from './creations';
import type { Rig } from './rig';
import { toStroops } from './ledger';
import { isStudioRead, noteStudioRead, readInTurn } from './studio-reads';

export interface ApiAnswer<T = Record<string, unknown>> {
  status: number;
  body: T & { error?: string };
  /** What a refusal (HTTP 429) asks the caller to wait. */
  retryAfterMs?: number;
}

/** Funding as the API reports it (decimal strings of stroops). */
export interface Funding {
  requiredAtomic: string;
  fundedAtomic: string;
  paidAtomic: string;
  reservedAtomic: string;
  availableAtomic: string;
  excessAtomic: string;
  refundedAtomic: string;
  shortfallAtomic: string;
  isFullyFunded: boolean;
  deposit: { destination: string; memo: string; amountDueAtomic: string } | null;
  deposits: Array<{ txHash: string; source: string; amountAtomic: string; ledger: number }>;
  /** The operator's own money in the shared account: balance - liabilities - reserve (null when Horizon is unreachable). */
  float?: { balanceAtomic: string; reserveAtomic: string; liabilitiesAtomic: string; feeFloatAtomic: string } | null;
}

export interface Payout {
  kind: 'QR' | 'PASS' | 'GIFT' | 'REFUND';
  destination: string;
  amountAtomic: string;
  status: 'queued' | 'submitted' | 'confirmed' | 'failed';
  txHash: string | null;
  /** USDC payouts: what the guest asked for, what arrived, and the least that was promised. */
  requestedAsset?: 'XLM' | 'USDC' | null;
  deliveredAsset?: 'XLM' | 'USDC' | null;
  deliveredAmountAtomic?: string | null;
  minReceiveAtomic?: string | null;
  fallbackReason?: string | null;
}

export interface Ticket {
  id: string;
  code: string;
  url: string;
}

export interface CreatedEvent {
  projectId: string;
  endAt: Date;
  tickets: Ticket[];
}

export interface EventSpec {
  name: string;
  poolSize: number;
  amountXlm: number;
  /** Event window relative to now, in ms (negative is the past). */
  startsInMs: number;
  endsInMs: number;
}

async function call<T>(method: string, url: string, body?: unknown, token?: string): Promise<ApiAnswer<T>> {
  const res = await fetch(url, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const retryAfter = Number(res.headers.get('retry-after'));
  return {
    status: res.status,
    body: (await res.json().catch(() => ({}))) as ApiAnswer<T>['body'],
    ...(res.status === 429 && retryAfter > 0 ? { retryAfterMs: retryAfter * 1000 } : {}),
  };
}

function expectOk<T>(answer: ApiAnswer<T>, what: string): T {
  if (answer.status !== 200) throw new Error(`${what} answered HTTP ${answer.status} ${answer.body.error ?? ''}`);
  return answer.body;
}

/** Calls a guest would make: no session, same origin as the browser. */
export const guest = {
  claim: (rig: Rig, code: string, wallet: string) => call('POST', `${rig.web}/api/qr/claim`, { code, wallet }),
  /** A personal gift's first redemption alone answers with `replyKey`: never print or record it. */
  redeemPass: (rig: Rig, token: string, wallet: string) => call<{ replyKey?: string }>('POST', `${rig.web}/api/qr/passes/${token}/redeem`, { wallet }),
  /** Public settings: the network and the minimums (stroop strings). */
  settings: (rig: Rig) =>
    call<{ network: string; newWalletMinAtomic: string; minGiftAtomic: string; usdcPayouts: boolean; pointsPerGift: number }>('GET', `${rig.web}/api/qr/settings`),
  pass: (rig: Rig, token: string) =>
    call<{ kind: string; status: string; amount: string; senderName?: string | null; note?: string | null; presentation?: { skin: string; assetVersion: number; wrap?: string } | null }>(
      'GET',
      `${rig.web}/api/qr/passes/${token}`,
    ),
  ticket: (rig: Rig, code: string) => call<{ status: string; active: boolean; reserved: boolean }>('GET', `${rig.web}/api/qr/${code}`),
};

/** The host's Studio session, signed in through the same SEP-10 flow the web app uses. */
export class StudioApi {
  private constructor(private readonly rig: Rig, private readonly token: string) {}

  static async signIn(rig: Rig, host: Keypair): Promise<StudioApi> {
    const challenge = expectOk(await call<{ xdr: string }>('POST', `${rig.web}/auth/sep10/challenge`, { account: host.publicKey() }), 'SEP-10 challenge');
    const tx = TransactionBuilder.fromXDR(challenge.xdr, rig.networkPassphrase);
    tx.sign(host);
    const session = expectOk(await call<{ token: string }>('POST', `${rig.web}/auth/sep10/verify`, { signedXDR: tx.toXDR() }), 'SEP-10 verify');
    return new StudioApi(rig, session.token);
  }

  private request<T = Record<string, unknown>>(method: string, path: string, body?: unknown): Promise<ApiAnswer<T>> {
    const send = () => {
      noteStudioRead(method, path);
      return call<T>(method, `${this.rig.web}${path}`, body, this.token);
    };
    if (isStudioRead(method, path)) return readInTurn(send);
    return method === 'POST' && CREATES.test(path) ? createInTurn(send) : send();
  }

  /** Any signed-in call, for checks the browser cannot make (a request the UI would never send). */
  raw<T = Record<string, unknown>>(method: string, path: string, body?: unknown) {
    return this.request<T>(method, path, body);
  }

  /**
   * A supporting event made straight through the API with the same three calls
   * the New Project wizard makes (project, event, tickets). The event under test
   * is created in the wizard itself.
   */
  async createQrEvent(spec: EventSpec): Promise<CreatedEvent> {
    const budget = String(spec.poolSize * spec.amountXlm);
    const { project } = expectOk(await this.request<{ project: { id: string } }>('POST', '/api/qr/projects', { name: spec.name, assetCode: 'XLM', budget }), 'create project');
    const endAt = new Date(Date.now() + spec.endsInMs);
    const { event } = expectOk(
      await this.request<{ event: { id: string } }>('POST', '/api/qr/events', {
        projectId: project.id,
        startAt: new Date(Date.now() + spec.startsInMs).toISOString(),
        endAt: endAt.toISOString(),
        eventType: 'POOL',
        poolSize: spec.poolSize,
        amount: String(spec.amountXlm),
        graceMinutes: 0,
        redemptionDays: 5,
        redemptionMode: 'AFTER_EVENT',
      }),
      'create event',
    );
    expectOk(await this.request('POST', `/api/qr/events/${event.id}/codes`, { count: spec.poolSize }), 'generate tickets');
    return { projectId: project.id, endAt, tickets: await this.tickets(project.id) };
  }

  /** The event's tickets, each with the URL its QR code and invitation carry. */
  async tickets(projectId: string): Promise<Ticket[]> {
    const { project } = expectOk(await this.request<{ project: { qrEvent?: { codes?: Array<{ id: string; code: string }> } } }>('GET', `/api/qr/projects/${projectId}`), 'project detail');
    const codes = project.qrEvent?.codes;
    if (!codes) throw new Error('project detail has no qrEvent.codes');
    return codes.map(({ id, code }) => ({ id, code, url: `${this.rig.web}/qr-claim?code=${code}` }));
  }

  async funding(projectId: string): Promise<Funding> {
    return expectOk(await this.request<{ funding: Funding }>('GET', `/api/qr/projects/${projectId}/funding`), 'funding').funding;
  }

  activate(projectId: string) {
    return this.request('POST', `/api/qr/projects/${projectId}/activate`);
  }

  recordDeposit(projectId: string, txHash: string) {
    return this.request('POST', `/api/qr/projects/${projectId}/deposits`, { txHash });
  }

  /**
   * STANDARD projects: send every unsent gift, with links that expire after `expiresInMinutes`. The server
   * requires the recipients the sender saw (`expected`, emails and stroops); this helper reads them from the
   * project just before, as a page that shows the current list would.
   */
  async sendGifts(projectId: string, expiresInMinutes: number) {
    const { project } = expectOk(await this.request<{ project: { recipients?: Array<{ email: string | null; amount: string }> } }>('GET', `/api/qr/projects/${projectId}`), 'project detail');
    const expected = (project.recipients ?? []).map((r) => ({ email: r.email ?? '', amountAtomic: String(toStroops(String(r.amount))) }));
    return this.request('POST', `/api/qr/projects/${projectId}/standard/send`, { expiresInMinutes, expected });
  }

  refund(projectId: string) {
    return this.request('POST', `/api/qr/projects/${projectId}/refund`, {});
  }

  /** A STANDARD project's recipients with their gift's expiry (never a token). */
  async recipients(projectId: string): Promise<Array<{ email: string; status: string; pass: { expiresAt: string } | null }>> {
    const { project } = expectOk(await this.request<{ project: { recipients?: Array<{ email: string; status: string; pass: { expiresAt: string } | null }> } }>('GET', `/api/qr/projects/${projectId}`), 'project detail');
    return project.recipients ?? [];
  }

  /** The host's projects (id, name and kind), newest first as the API lists them. */
  async projects(): Promise<Array<{ id: string; name: string; kind: string }>> {
    return expectOk(await this.request<{ projects: Array<{ id: string; name: string; kind: string }> }>('GET', '/api/qr/projects'), 'projects').projects;
  }

  async payouts(projectId: string): Promise<Payout[]> {
    return expectOk(await this.request<{ payouts: Payout[] }>('GET', `/api/outbox/projects/${projectId}/payouts`), 'payouts').payouts;
  }
}
