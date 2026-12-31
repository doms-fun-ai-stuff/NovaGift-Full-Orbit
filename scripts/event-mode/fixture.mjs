// Real routing and mail capture. Never emit a private credential, response body, URL or mail.
import { randomUUID } from 'node:crypto';
import { Keypair } from '@stellar/stellar-sdk';
import { loadRig } from '../../tests/rig/support/rig.ts';
import { StudioApi } from '../../tests/rig/support/api.ts';
import { listMail } from '../../tests/rig/support/mail.ts';
import { friendbot } from '../../tests/rig/support/ledger.ts';
import { rigPorts } from '../rig/lib/config.mjs';
import { loadRigEnv } from '../rig/lib/envfile.mjs';

export const rig = loadRig();
export const ports = rigPorts();
const local = port => 'http://127.0.0.1:' + port;
const privateOffset = process.env.NOVAGIFT_PASS_NFT === '1' ? 7850 : process.env.NOVAGIFT_PASS_REVIEW === '1' ? 7615 : 6370;
if (rig.mode !== 'sim' || process.env.RIG_PORT_OFFSET !== String(privateOffset) ||
    rig.web !== local(ports.web) || rig.mailSink !== local(ports.mail) ||
    rig.horizon !== local(ports.sim)) throw Error('Ticket checks require the private, shifted local simulator');
export const env = loadRigEnv('sim', privateOffset);
if (env.RIG_LOOPBACK_ONLY !== '1' || env.TICKET_EVENTS !== '1' || new URL(env.DATABASE_URL).hostname !== '127.0.0.1' ||
    Number(new URL(env.DATABASE_URL).port) !== ports.db) throw Error('Private ticket simulation is not enabled');
export const base = '/api/tickets';
export const run = randomUUID().slice(0, 10);
export const email = i => 'ticket-' + run + '-' + i + '@inbox.test';
export function check(ok, what) { if (!ok) throw Error('Check failed at ' + what); }
export function bodyOf(result, what) {
  if (result.status < 200 || result.status >= 300) {
    const reason = /^[a-z0-9_-]{1,50}$/i.test(result.body?.error) ? result.body.error : 'no code';
    throw Error(what + ' returned HTTP ' + result.status + ' (' + reason + ')');
  }
  return result.body;
}
export async function host(key = Keypair.random()) {
  await friendbot(rig, key.publicKey());
  const h = await StudioApi.signIn(rig, key);
  return (path, body, method = body ? 'POST' : 'GET') => h.raw(method, base + path, body);
}
export async function post(path, data, origin = rig.web, options = {}) {
  const res = await fetch(origin + base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data), signal: AbortSignal.timeout(15000), ...options });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
export function eventData(extra = {}) {
  const date = n => new Date(Date.now() + n * 60000).toISOString();
  return { requestId: randomUUID(), name: 'After Hours Toronto', venue: 'Harbourfront Centre · East entrance',
    capacity: 200, identityCheck: false, timeZone: 'America/Toronto', startsAt: date(-10), endsAt: date(150), rsvpUntil: date(120), ...extra };
}
export async function create(h, extra = {}) {
  return bodyOf(await h('/events', eventData(extra)), 'create').event;
}
export async function message(to, old = new Set()) {
  const found = (await listMail(rig, {to})).filter(m => !old.has(m.id));
  for (const m of found.sort((a,b) => Date.parse(b.receivedAt) - Date.parse(a.receivedAt))) {
    const link = m.links.find(l => l.startsWith(rig.web + '/ticket') && l.includes('#'));
    if (link) return {link, id:m.id, invite: decodeURIComponent(new URL(link).hash.slice(1))};
  }
  throw Error('No matching invitation in the private inbox');
}
export async function open(to) {
  const {invite} = await message(to);
  return bodyOf(await post('/guest/open',{invite}), 'exchange');
}
export async function batch(values, fn, concurrency = 8) {
  let next = 0;
  const answers = new Array(values.length);
  await Promise.all(Array.from({length:Math.min(concurrency, values.length)}, async () => {
    while (next < values.length) { const i = next++; answers[i] = await fn(values[i], i); }
  }));
  return answers;
}
