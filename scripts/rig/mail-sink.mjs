#!/usr/bin/env node
/**
 * Local mail sink for the rig (port 24025 by default).
 *
 * Speaks the Resend "send email" API (POST /emails), so the app's own Resend
 * client, pointed here through RESEND_BASE_URL, delivers every email into
 * MAIL_SINK_DIR. The app never holds a real provider key.
 *
 * Optional relay to a real inbox (off unless both a key and an allowlist are set,
 * read from this process's own environment only):
 *   MAIL_RELAY_API_KEY    real Resend key, used only for the forwarded request
 *   MAIL_RELAY_ALLOWLIST  comma-separated addresses; a message is forwarded only
 *                         when every to, cc and bcc address is on it
 *   MAIL_RELAY_FROM       replaces the app's sender (Resend's test sender until a
 *                         domain is verified)
 *   MAIL_RELAY_URL        default https://api.resend.com; https only (loopback http for tests)
 * Every message is still stored here first. A forwarded message is sent once
 * with an Idempotency-Key (the app's own, or a hash of the forwarded request),
 * so an app retry after a failure cannot produce a second real email. When
 * Resend refuses or cannot be reached, the app gets a Resend-style error and
 * retries. The relay key is never stored or logged.
 *
 *   POST   /emails                 Resend request; bearer must equal RESEND_API_KEY -> { id }
 *                                  (an address starting with reject@ is refused with 422)
 *   GET    /api/messages?to=&subject=&since=
 *                                  -> { messages: [{ id, to: string[], from, subject, receivedAt, links, delivery }] }
 *                                  delivery: captured | sending | delivered | failed
 *                                  oldest first; to = exact address, subject = substring, since = ISO time
 *   GET    /api/messages/:id       the full stored message (html and text included)
 *   GET    /api/messages/:id/html  the HTML body as a page (scripts blocked)
 *   DELETE /api/messages           removes every message; only when MAIL_SINK_DIR ends in "sim"
 *   GET    /                       an inbox page for people, with each message's delivery
 *   GET    /health                 includes relay: { enabled, allowlisted } (a count, never the addresses)
 *
 * Each message is one JSON file with mode 0600 in a 0700 directory. Bodies and
 * recipients are never logged.
 */

import { createServer } from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DEFAULT_DIR = fileURLToPath(new URL('../../.rig/mail/sim', import.meta.url));

// ---------------------------------------------------------------- message parsing

const asList = (value) => (value === undefined || value === null ? [] : [value].flat().map(String));

/** "Guest <guest@example.test>" -> "guest@example.test" (lower case, for matching). */
export function bareAddress(address) {
  const match = /<([^>]+)>/.exec(address);
  return (match ? match[1] : address).trim().toLowerCase();
}

const ENTITIES = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&lt;': '<', '&gt;': '>' };
const decodeEntities = (value) => value.replace(/&(amp|quot|#39|lt|gt);/g, (entity) => ENTITIES[entity]);

/** Every distinct http(s) link in the HTML hrefs, then the plain text, in order of appearance. */
export function extractLinks(html = '', text = '') {
  const fromHtml = [...html.matchAll(/href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((m) => decodeEntities(m[1] ?? m[2]));
  const fromText = text.match(/https?:\/\/[^\s<>"')]+/g) ?? [];
  return [...new Set([...fromHtml, ...fromText].map((link) => link.trim()))].filter((link) => /^https?:\/\//i.test(link));
}

/** A Resend-style error, or null when the request can be accepted. */
function validationError(body) {
  for (const field of ['from', 'to', 'subject']) {
    if (asList(body[field]).length === 0) {
      return { statusCode: 422, name: 'missing_required_field', message: 'Missing "' + field + '" field.' };
    }
  }
  if (!body.html && !body.text) {
    return { statusCode: 422, name: 'missing_required_field', message: 'Missing "html" or "text" field.' };
  }
  const recipients = [...asList(body.to), ...asList(body.cc), ...asList(body.bcc)];
  if (recipients.some((address) => bareAddress(address).startsWith('reject@'))) {
    // Same refusal the QA harness simulates: lets tests prove a provider rejection is not reported as sent.
    return { statusCode: 422, name: 'validation_error', message: 'Deliberate QA refusal' };
  }
  return null;
}

function toMessage(body) {
  return {
    id: randomUUID(),
    receivedAt: new Date().toISOString(),
    from: String(body.from),
    to: asList(body.to),
    cc: asList(body.cc),
    bcc: asList(body.bcc),
    replyTo: asList(body.reply_to),
    subject: String(body.subject),
    html: body.html ?? null,
    text: body.text ?? null,
    headers: body.headers ?? {},
    tags: body.tags ?? [],
  };
}

const summary = (message) => ({
  id: message.id,
  to: message.to,
  from: message.from,
  subject: message.subject,
  receivedAt: message.receivedAt,
  links: extractLinks(message.html ?? '', message.text ?? ''),
  delivery: message.delivery?.status ?? 'captured',
});

// ---------------------------------------------------------------- storage

function createStore(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const fileFor = (id) => join(dir, id + '.json');
  const ids = () =>
    readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length))
      .filter((id) => ID_PATTERN.test(id));
  const read = (id) => JSON.parse(readFileSync(fileFor(id), 'utf8'));
  return {
    save(message) {
      const temp = fileFor(message.id) + '.tmp';
      writeFileSync(temp, JSON.stringify(message), { mode: 0o600 });
      renameSync(temp, fileFor(message.id));
    },
    get: (id) => (ID_PATTERN.test(id) && ids().includes(id) ? read(id) : null),
    all: () => ids().map(read).sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)),
    clear() {
      const removed = ids();
      for (const id of removed) rmSync(fileFor(id));
      return removed.length;
    },
  };
}

/** Applies the list filters; returns null when "since" is not a time. */
function filterMessages(messages, params) {
  const to = params.get('to')?.trim().toLowerCase();
  const subject = params.get('subject')?.toLowerCase();
  const sinceRaw = params.get('since');
  const since = sinceRaw ? Date.parse(sinceRaw) : null;
  if (sinceRaw && Number.isNaN(since)) return null;
  return messages.filter(
    (m) =>
      (!to || [...m.to, ...m.cc, ...m.bcc].some((address) => bareAddress(address) === to)) &&
      (!subject || m.subject.toLowerCase().includes(subject)) &&
      (since === null || Date.parse(m.receivedAt) >= since)
  );
}

// ---------------------------------------------------------------- relay to a real inbox (opt-in)

const DEFAULT_RELAY_URL = 'https://api.resend.com';
const RELAY_TIMEOUT_MS = 15_000;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Relay settings from the sink's own environment (the app's environment never carries them). */
export function relayFromEnv(env) {
  // Real mail is a Testnet option (the launcher refuses it for a simulated copy), so a simulated copy's sink
  // never relays. Relay settings in its environment can only be left over: a tmux server keeps the
  // environment it was started with, and a window of a later run inherits it.
  const given = env.RIG_MODE === 'sim' ? {} : env;
  return {
    apiKey: given.MAIL_RELAY_API_KEY || undefined,
    allowlist: given.MAIL_RELAY_ALLOWLIST ?? '',
    from: given.MAIL_RELAY_FROM || undefined,
    url: given.MAIL_RELAY_URL || undefined,
  };
}

const parseAllowlist = (value) =>
  new Set(asList(value).flatMap((entry) => entry.split(',')).map((entry) => entry.trim()).filter(Boolean).map(bareAddress));

/** Object keys sorted at every level, so the same request always hashes the same. */
function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

/** Resend accepts keys of 1 to 256 characters and remembers them for 24 hours. */
const validIdempotencyKey = (key) => typeof key === 'string' && key.length >= 1 && key.length <= 256;

/**
 * Builds the relay, or returns null when no key is configured. Refuses a key
 * without an allowlist and any endpoint that would send the key in clear text.
 * The key lives only in this closure: nothing returned exposes it.
 */
function createRelay({ apiKey, allowlist, from, url = DEFAULT_RELAY_URL } = {}) {
  if (!apiKey) return null;
  const allowed = parseAllowlist(allowlist);
  if (allowed.size === 0) throw new Error('MAIL_RELAY_API_KEY is set but MAIL_RELAY_ALLOWLIST is empty; refusing to start');
  const endpoint = new URL(url);
  const safe = endpoint.protocol === 'https:' || (endpoint.protocol === 'http:' && LOOPBACK_HOSTS.has(endpoint.hostname));
  if (!safe) throw new Error('MAIL_RELAY_URL must use https (plain http only on loopback, for tests)');
  const emailsUrl = new URL('emails', endpoint.href.endsWith('/') ? endpoint.href : endpoint.href + '/').href;

  /** The upstream reply as { ok, providerId } or { ok: false, status, name, message }. */
  async function post(payload, idempotencyKey) {
    let res;
    try {
      res = await fetch(emailsUrl, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(RELAY_TIMEOUT_MS),
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
          // Resend rejects requests without a User-Agent.
          'User-Agent': 'novagift-mail-sink/1',
        },
        body: JSON.stringify(payload),
      });
    } catch {
      return { ok: false, status: 502, name: 'application_error', message: 'The mail sink could not reach Resend' };
    }
    const reply = await res.json().catch(() => ({}));
    if (res.ok && typeof reply.id === 'string') return { ok: true, providerId: reply.id };
    return {
      ok: false,
      status: res.ok ? 502 : res.status,
      name: typeof reply.name === 'string' ? reply.name : 'application_error',
      message: 'Resend did not accept the relayed message' + (typeof reply.message === 'string' ? ': ' + reply.message : ''),
    };
  }

  return {
    allowlisted: allowed.size,
    /** True only when every recipient, including cc and bcc, is allowlisted. */
    covers: (message) => [...message.to, ...message.cc, ...message.bcc].every((address) => allowed.has(bareAddress(address))),
    /** Sends the app's request once, with the sender replaced when MAIL_RELAY_FROM is set. */
    async forward(body, appIdempotencyKey) {
      const payload = from ? { ...body, from } : body;
      const idempotencyKey = validIdempotencyKey(appIdempotencyKey)
        ? appIdempotencyKey
        : 'novagift-sink-' + createHash('sha256').update(canonicalJson(payload)).digest('hex');
      return { idempotencyKey, ...(await post(payload, idempotencyKey)) };
    },
  };
}

// ---------------------------------------------------------------- HTTP

function readBody(req) {
  return new Promise((resolvePromise, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolvePromise(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const sendJson = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
};

const escapeHtml = (value) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function sendHtml(res, message) {
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    // A captured email is untrusted content: show it, but never run its scripts or let it submit forms.
    'Content-Security-Policy': "default-src 'none'; img-src data: http: https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(message.html ?? '<pre>' + escapeHtml(message.text ?? '') + '</pre>');
}

const DELIVERY_LABELS = {
  captured: 'Captured only',
  sending: 'Sending to a real inbox',
  delivered: 'Delivered to a real inbox',
  failed: 'Relay failed',
};

/** A plain inbox page, newest first, so a person can read captured mail in a browser. */
function sendInbox(res, messages, relay) {
  const rows = [...messages]
    .reverse()
    .map(
      (message) =>
        '<tr><td>' +
        escapeHtml(message.receivedAt) +
        '</td><td>' +
        escapeHtml(message.to.join(', ')) +
        '</td><td><a href="/api/messages/' +
        encodeURIComponent(message.id) +
        '/html">' +
        escapeHtml(message.subject || '(no subject)') +
        '</a></td><td>' +
        escapeHtml(DELIVERY_LABELS[message.delivery] ?? message.delivery) +
        '</td></tr>'
    )
    .join('');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(
    '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="5">' +
      '<title>NovaGift captured mail</title><style>body{font-family:system-ui,sans-serif;margin:2rem;color:#1f1b3a}' +
      'table{border-collapse:collapse;width:100%}td,th{text-align:left;padding:.5rem .75rem;border-bottom:1px solid #ddd}' +
      'p{color:#555}</style></head><body><h1>Captured mail</h1>' +
      '<p>Every email NovaGift sends in this local rig lands here. ' +
      (relay
        ? 'Messages addressed only to the ' + relay.allowlisted + ' allowlisted address(es) are also delivered to a real inbox through Resend.'
        : 'Nothing leaves this machine.') +
      ' The page refreshes every 5 seconds.</p>' +
      (rows
        ? '<table><thead><tr><th>Received</th><th>To</th><th>Subject</th><th>Delivery</th></tr></thead><tbody>' + rows + '</tbody></table>'
        : '<p>No messages yet.</p>') +
      '</body></html>'
  );
}

const sha256 = (value) => createHash('sha256').update(value).digest();

/** null when the bearer token matches, else the Resend-style error to return. */
function authError(req, apiKey) {
  const match = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  if (!match) {
    return { statusCode: 401, name: 'missing_api_key', message: 'Missing API key in the authorization header.' };
  }
  // Hashing first gives equal lengths, so the comparison time does not depend on the key.
  if (!timingSafeEqual(sha256(match[1]), sha256(apiKey))) {
    return { statusCode: 403, name: 'invalid_api_key', message: 'API key is invalid' };
  }
  return null;
}

/**
 * Starts the sink. Resolves { url, port, close() }.
 * allowDelete defaults to true only for a directory named "sim".
 * relay ({ apiKey, allowlist, from, url }, see relayFromEnv) is off unless it has a key.
 */
export async function startMailSink({ port = 0, host = '127.0.0.1', dir = DEFAULT_DIR, apiKey, allowDelete, relay: relayOptions } = {}) {
  if (!apiKey) throw new Error('The mail sink needs RESEND_API_KEY so only the app can deliver to it');
  const relay = createRelay(relayOptions);
  const root = resolve(dir);
  const store = createStore(root);
  const deleteAllowed = allowDelete ?? basename(root) === 'sim';
  const startedAt = new Date().toISOString();
  let lastTickAt = null;

  async function receive(req, res) {
    const denied = authError(req, apiKey);
    if (denied) return sendJson(res, denied.statusCode, denied);
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch (error) {
      const status = error.statusCode ?? 400;
      return sendJson(res, status, { statusCode: status, name: 'invalid_request', message: 'Body must be JSON' });
    }
    const invalid = validationError(body ?? {});
    if (invalid) return sendJson(res, invalid.statusCode, invalid);
    const message = toMessage(body);
    const relayIt = relay !== null && relay.covers(message);
    message.delivery = relayIt ? { status: 'sending' } : { status: 'captured', reason: relay ? 'not_allowlisted' : 'relay_off' };
    store.save(message);
    lastTickAt = message.receivedAt;
    console.log('[mail-sink] stored message ' + message.id);
    if (!relayIt) return sendJson(res, 200, { id: message.id });
    return relayMessage(req, res, message, body);
  }

  /** Forwards a stored message, records the outcome on it, and answers the app accordingly. */
  async function relayMessage(req, res, message, body) {
    const outcome = await relay.forward(body, req.headers['idempotency-key']);
    const at = new Date().toISOString();
    message.delivery = outcome.ok
      ? { status: 'delivered', providerId: outcome.providerId, at, idempotencyKey: outcome.idempotencyKey }
      : { status: 'failed', httpStatus: outcome.status, error: outcome.name, at, idempotencyKey: outcome.idempotencyKey };
    store.save(message);
    if (outcome.ok) {
      console.log('[mail-sink] relayed message ' + message.id);
      return sendJson(res, 200, { id: message.id });
    }
    console.log('[mail-sink] relay failed for message ' + message.id + ' (' + outcome.status + ' ' + outcome.name + ')');
    // A Resend-style error makes the app's own retry logic run; the retry reuses the idempotency key.
    return sendJson(res, outcome.status, { statusCode: outcome.status, name: outcome.name, message: outcome.message });
  }

  function route(req, res, url) {
    const parts = url.pathname.split('/').filter(Boolean);
    if (req.method === 'POST' && url.pathname === '/emails') return receive(req, res);
    if (req.method === 'GET' && url.pathname === '/') return sendInbox(res, store.all().map(summary), relay);
    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, {
        ok: true,
        role: 'mail-sink',
        startedAt,
        lastTickAt,
        messages: store.all().length,
        relay: { enabled: relay !== null, allowlisted: relay?.allowlisted ?? 0 },
      });
    }
    if (parts[0] === 'api' && parts[1] === 'messages') {
      if (parts.length === 2 && req.method === 'GET') {
        const messages = filterMessages(store.all(), url.searchParams);
        if (!messages) return sendJson(res, 400, { error: 'invalid_since', message: 'since must be an ISO time' });
        return sendJson(res, 200, { messages: messages.map(summary) });
      }
      if (parts.length === 2 && req.method === 'DELETE') {
        if (!deleteAllowed) return sendJson(res, 403, { error: 'delete_disabled', message: 'Deleting is only allowed in sim mode' });
        return sendJson(res, 200, { deleted: store.clear() });
      }
      const message = req.method === 'GET' && (parts.length === 3 || parts[3] === 'html') ? store.get(parts[2]) : null;
      if (message && parts.length === 3) return sendJson(res, 200, message);
      if (message && parts.length === 4) return sendHtml(res, message);
    }
    return sendJson(res, 404, { error: 'not_found' });
  }

  const server = createServer((req, res) => {
    Promise.resolve(route(req, res, new URL(req.url ?? '/', 'http://' + host))).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
    });
  });
  await new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolvePromise);
  });
  const actualPort = server.address().port;
  return {
    url: 'http://' + host + ':' + actualPort,
    port: actualPort,
    relayEnabled: relay !== null,
    close: () =>
      new Promise((resolvePromise) => {
        server.close(() => resolvePromise());
        server.closeAllConnections();
      }),
  };
}

async function main() {
  const sink = await startMailSink({
    port: Number(process.env.MAIL_SINK_PORT || 24025),
    dir: process.env.MAIL_SINK_DIR || DEFAULT_DIR,
    apiKey: process.env.RESEND_API_KEY,
    relay: relayFromEnv(process.env),
  });
  console.log('[mail-sink] listening on ' + sink.url + (sink.relayEnabled ? ' (relay on)' : ' (capture only)'));
  const stop = async (signal) => {
    console.log('[mail-sink] ' + signal + ' received, stopping');
    await sink.close();
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error('[mail-sink] failed to start: ' + error.message);
    process.exit(1);
  });
}
