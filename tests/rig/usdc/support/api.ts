import { randomUUID } from 'node:crypto';
import { TransactionBuilder, type Keypair } from '@stellar/stellar-sdk';
import type { ApiAnswer, Funding, Payout, Ticket } from '../../support/api';
import { createInTurn } from '../../support/creations';
import type { Rig } from '../../support/rig';
import { assertLocalRig } from './loopback.mjs';
import { roomForRead } from './pace';

/**
 * The organizer's session, apart from any browser: what the database-backed API says, and what another device of
 * the same organizer would be answered. It differs from tests/rig/support/api.ts in one thing the money needs: it
 * can send an Idempotency-Key, so it can ask for a transaction exactly as a second device does.
 *
 * Nothing here keeps or returns a transaction: an answer that carries one is reported as `gotTransaction`, never
 * by its bytes.
 */

/** A conversion as its owner's API answers show it (the USDC contract, section 4). */
export interface Attempt {
  id: string;
  state: 'QUOTED' | 'PREPARED' | 'CONVERTED' | 'FAILED' | 'EXPIRED' | 'COMPLETE' | 'CLOSED';
  destAtomic: string;
  estimatedSourceAtomic: string;
  sendMaxAtomic: string;
  networkFeeAtomic: string;
  depositNetworkFeeAtomic: string;
  expiresAt: string;
  txHash: string | null;
  validUntil: string | null;
  actualSourceAtomic: string | null;
  feeChargedAtomic: string | null;
  failureCode: string | null;
  deposit: { state: 'PREPARED' | 'VERIFIED'; amountAtomic: string; validUntil: string } | null;
}

export type OwnerFunding = Funding & {
  conversion?: { enabled: boolean; eligible: boolean; reason: string | null; serverNow: string; policy: { quoteSeconds: number; toleranceBps: number }; attempt: Attempt | null } | null;
};

/** One route's answer to a device that prepared nothing. */
export interface Asked {
  route: 'deposits/prepare' | 'conversions/quote' | 'conversions/<id>/prepare';
  status: number;
  error: string | null;
  gotTransaction: boolean;
}

export interface MadeEvent {
  projectId: string;
  startAt: Date;
  endAt: Date;
  tickets: Ticket[];
}

const HOUR = 3_600_000;

export class Organizer {
  private constructor(
    private readonly rig: Rig,
    private readonly token: string,
  ) {}

  /** The sign-in the web app uses (SEP-10). */
  static async signIn(rig: Rig, host: Keypair): Promise<Organizer> {
    assertLocalRig(rig);
    const post = async (path: string, body: unknown) => {
      const res = await fetch(`${rig.web}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error(`${path} answered HTTP ${res.status}`);
      return (await res.json()) as { xdr?: string; token?: string };
    };
    const challenge = TransactionBuilder.fromXDR((await post('/auth/sep10/challenge', { account: host.publicKey() })).xdr!, rig.networkPassphrase);
    challenge.sign(host);
    return new Organizer(rig, (await post('/auth/sep10/verify', { signedXDR: challenge.toXDR() })).token!);
  }

  async raw<T = Record<string, unknown>>(method: string, path: string, body?: unknown, key?: string): Promise<ApiAnswer<T>> {
    await roomForRead(method, path);
    const res = await fetch(`${this.rig.web}${path}`, {
      method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.token}`, ...(key ? { 'idempotency-key': key } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as ApiAnswer<T>['body'] };
  }

  private async ok<T>(method: string, path: string, body?: unknown): Promise<T> {
    const answer = await this.raw<T>(method, path, body);
    if (answer.status !== 200) throw new Error(`${method} ${path.replace(/[\w-]{16,}/g, '<id>')} answered HTTP ${answer.status} ${answer.body.error ?? ''}`);
    return answer.body;
  }

  funding = async (projectId: string): Promise<OwnerFunding> => (await this.ok<{ funding: OwnerFunding }>('GET', `/api/qr/projects/${projectId}/funding`)).funding;
  payouts = async (projectId: string): Promise<Payout[]> => (await this.ok<{ payouts: Payout[] }>('GET', `/api/outbox/projects/${projectId}/payouts`)).payouts;
  end = (projectId: string) => this.ok('POST', `/api/qr/projects/${projectId}/end`);
  activate = (projectId: string) => this.raw('POST', `/api/qr/projects/${projectId}/activate`);
  refund = (projectId: string) => this.raw<{ refundAtomic?: string }>('POST', `/api/qr/projects/${projectId}/refund`, {});
  recordDeposit = (projectId: string, txHash: string) => this.raw<{ alreadyRecorded?: boolean }>('POST', `/api/qr/projects/${projectId}/deposits`, { txHash });
  claimPasses = async (projectId: string) =>
    (await this.ok<{ claimPasses: Array<{ status: string; expiresAt: string }> }>('GET', `/api/qr/projects/${projectId}/claim-passes`)).claimPasses;

  /** The conversion as it stands, whatever its state. For a prepared one the server may look at the ledger, as it does for any device. */
  conversion = async (projectId: string, id: string): Promise<Attempt> =>
    (await this.ok<{ attempt: Attempt }>('POST', `/api/qr/projects/${projectId}/funding/conversions/${id}/confirm`, {})).attempt;

  async tickets(projectId: string): Promise<Ticket[]> {
    const { project } = await this.ok<{ project: { qrEvent?: { codes?: Array<{ id: string; code: string }> } } }>('GET', `/api/qr/projects/${projectId}`);
    return (project.qrEvent?.codes ?? []).map(({ id, code }) => ({ id, code, url: `${this.rig.web}/qr-claim?code=${code}` }));
  }

  private eventBody = (projectId: string, startAt: Date, endAt: Date, gifts: number, amountXlm: number) => ({
    projectId, startAt: startAt.toISOString(), endAt: endAt.toISOString(), eventType: 'POOL', poolSize: gifts, amount: String(amountXlm),
    graceMinutes: 0, redemptionDays: 5, redemptionMode: 'AFTER_EVENT',
  });

  /** One project or event, in its turn: the server creates ten a minute for one address (tests/rig/support/creations.ts). */
  private async create<T>(path: '/api/qr/projects' | '/api/qr/events', body: unknown): Promise<T> {
    const answer = await createInTurn(() => this.raw<T>('POST', path, body));
    if (answer.status !== 200) throw new Error(`POST ${path} answered HTTP ${answer.status} ${answer.body.error ?? ''}`);
    return answer.body;
  }

  /** An event made with the wizard's own three calls. */
  async createEvent(name: string, gifts: number, amountXlm = 3): Promise<MadeEvent> {
    const { project } = await this.create<{ project: { id: string } }>('/api/qr/projects', { name, assetCode: 'XLM', budget: String(gifts * amountXlm) });
    const startAt = new Date(Date.now() - 60_000);
    const endAt = new Date(Date.now() + HOUR);
    const { event } = await this.create<{ event: { id: string } }>('/api/qr/events', this.eventBody(project.id, startAt, endAt, gifts, amountXlm));
    await this.ok('POST', `/api/qr/events/${event.id}/codes`, { count: gifts });
    return { projectId: project.id, startAt, endAt, tickets: await this.tickets(project.id) };
  }

  /** The organizer finishes the wizard again on the draft with other gifts: the money terms of the event change. */
  async editGifts(event: MadeEvent, gifts: number, amountXlm: number): Promise<void> {
    await this.ok('PATCH', `/api/qr/projects/${event.projectId}`, { budget: String(gifts * amountXlm) });
    await this.create('/api/qr/events', this.eventBody(event.projectId, event.startAt, event.endAt, gifts, amountXlm));
  }

  /** Another device presses for a quote, waits out the server's pace, and is answered. */
  async quoteElsewhere(projectId: string, dueAtomic: bigint, issuer: string): Promise<{ status: number; error: string | null }> {
    for (;;) {
      const answer = await this.raw<{ retryAfterSeconds?: number }>('POST', `/api/qr/projects/${projectId}/funding/conversions/quote`, { expectedDueAtomic: String(dueAtomic), sourceAsset: { code: 'USDC', issuer } }, randomUUID());
      if (answer.status !== 429) return { status: answer.status, error: answer.body.error ?? null };
      await new Promise((done) => setTimeout(done, (answer.body.retryAfterSeconds ?? 5) * 1000));
    }
  }

  /**
   * What another device of this organizer is answered right now by every route that can release a transaction, each
   * asked with a key of its own. Only for a moment in which something is unresolved: with nothing in the way the
   * server would, rightly, reserve one for this device.
   */
  async anotherDevice(projectId: string, dueAtomic: bigint, issuer: string, conversionId?: string): Promise<Asked[]> {
    const ask = async (route: Asked['route'], path: string, body: unknown): Promise<Asked> => {
      const answer = await this.raw<{ xdr?: unknown }>('POST', path, body, randomUUID());
      return { route, status: answer.status, error: answer.body.error ?? null, gotTransaction: 'xdr' in answer.body };
    };
    const conversions = `/api/qr/projects/${projectId}/funding/conversions`;
    return [
      await ask('deposits/prepare', `/api/qr/projects/${projectId}/deposits/prepare`, { expectedDueAtomic: String(dueAtomic) }),
      await ask('conversions/quote', `${conversions}/quote`, { expectedDueAtomic: String(dueAtomic), sourceAsset: { code: 'USDC', issuer } }),
      ...(conversionId ? [await ask('conversions/<id>/prepare', `${conversions}/${conversionId}/prepare`, {})] : []),
    ];
  }
}
