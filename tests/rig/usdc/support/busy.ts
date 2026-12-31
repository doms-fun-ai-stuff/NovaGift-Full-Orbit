import { request as httpRequest } from 'node:http';
import { expect } from '@playwright/test';
import { Keypair } from '@stellar/stellar-sdk';
import { loopbackUrl, portOffset, rigPorts } from '../../../../scripts/rig/lib/config.mjs';
import { horizonJson } from '../../support/ledger';
import type { Rig } from '../../support/rig';
import { Organizer } from './api';
import { payFromOutside, stranger } from './fixture';
import { assertLocalRig } from './loopback.mjs';

/**
 * A busy evening of NovaGift's shared funding account, made of real payouts: the smallest part of
 * tests/rig/rehearsal/busy-funding.spec.ts (payOut, busyness) that funding from USDC needs. Copied, because a spec
 * cannot import another spec. Nothing is written to the simulated ledger behind the app's back, so the money check
 * still balances afterwards.
 */
export const BUSY = 250;
const WINDOW_MS = 10 * 60_000;
const GIFT_XLM = 3;
let guests = 0;

/**
 * One guest's claim, sent straight to the API from a loopback address of the guest's own (Linux answers all of
 * 127.0.0.0/8): the claim limits count per address, and through the web origin every guest would be 127.0.0.1.
 */
function claimFromOwnAddress(code: string): Promise<string> {
  guests += 1;
  const localAddress = `127.78.${Math.floor(guests / 250) % 250}.${(guests % 250) + 1}`;
  const body = JSON.stringify({ code, wallet: Keypair.random().publicKey() });
  return new Promise((done, failed) => {
    const request = httpRequest(
      `${loopbackUrl(rigPorts(portOffset()).api)}/api/qr/claim`,
      { method: 'POST', localAddress, agent: false, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } },
      (response) => {
        let text = '';
        response.setEncoding('utf8').on('data', (chunk: string) => (text += chunk));
        // Only the server's code for a refusal is kept: an accepted claim's answer is the guest's.
        response.on('end', () => done(response.statusCode === 200 ? 'accepted' : `HTTP ${response.statusCode} ${/"error":"([a-z_]+)"/.exec(text)?.[1] ?? ''}`));
      },
    );
    request.on('error', failed);
    request.end(body);
  });
}

/** Another organizer's event of `count` gifts: funded, active, claimed by `count` guests, each paid by the payout worker to a wallet that did not exist. Returns once all are confirmed. */
export async function payOut(rig: Rig, count = BUSY): Promise<{ payouts: number; seconds: number }> {
  assertLocalRig(rig);
  const began = Date.now();
  const host = await stranger(rig);
  const api = await Organizer.signIn(rig, host);
  const event = await api.createEvent('Busy evening', count, GIFT_XLM);
  expect(event.tickets.length, 'one ticket for each payout').toBe(count);
  const { destination, memo } = (await api.funding(event.projectId)).deposit!;
  expect((await api.recordDeposit(event.projectId, await payFromOutside(rig, host, destination, count * GIFT_XLM, memo))).status, 'the other event is funded').toBe(200);
  expect((await api.activate(event.projectId)).status, 'the other event is active').toBe(200);
  const refused: string[] = [];
  for (let at = 0; at < count; at += 20) {
    refused.push(...(await Promise.all(event.tickets.slice(at, at + 20).map((ticket) => claimFromOwnAddress(ticket.code)))).filter((answer) => answer !== 'accepted'));
  }
  expect(refused, 'every guest\'s claim is accepted').toEqual([]);
  await expect
    .poll(async () => {
      const payouts = await api.payouts(event.projectId);
      if (payouts.some((p) => p.status === 'failed')) throw new Error('a payout failed');
      return payouts.filter((p) => p.status === 'confirmed').length;
    }, { timeout: 8 * 60_000, intervals: [2_000], message: 'the payout worker confirms every payout' })
    .toBe(count);
  return { payouts: count, seconds: Math.round((Date.now() - began) / 1000) };
}

/** The successful transactions the shared account sent in the ten minutes before now, read from the ledger page by page. */
export async function payoutsInTenMinutes(rig: Rig, account: string): Promise<number> {
  assertLocalRig(rig);
  type Sent = { created_at: string; successful: boolean; source_account: string; paging_token: string };
  const since = Date.now() - WINDOW_MS;
  let count = 0;
  for (let cursor = ''; ; ) {
    const page: { _embedded: { records: Sent[] } } | null = await horizonJson<{ _embedded: { records: Sent[] } }>(rig, `/accounts/${account}/transactions?order=desc&limit=200${cursor && `&cursor=${cursor}`}`);
    const records = page?._embedded.records ?? [];
    for (const one of records) {
      if (Date.parse(one.created_at) < since) return count;
      if (one.successful && one.source_account === account) count += 1;
    }
    if (records.length < 200) return count;
    cursor = records[records.length - 1].paging_token;
  }
}
