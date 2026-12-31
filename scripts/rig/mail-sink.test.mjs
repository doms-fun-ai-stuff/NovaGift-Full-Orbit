import test, { describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startMailSink, extractLinks, relayFromEnv } from './mail-sink.mjs';

const root = mkdtempSync(join(tmpdir(), 'ng-mail-sink-'));
const dir = join(root, 'sim');
const apiKey = 're_rig_' + Math.random().toString(36).slice(2);
let sink;
let resend;

test.before(async () => {
  sink = await startMailSink({ dir, apiKey });
  // The Resend SDK reads RESEND_BASE_URL once, when it is first imported: set it first, exactly like the app.
  process.env.RESEND_BASE_URL = sink.url;
  const { Resend } = await import('resend');
  resend = new Resend(apiKey);
});

test.after(async () => {
  await sink?.close();
  rmSync(root, { recursive: true, force: true });
});

const ticketLink = 'http://127.0.0.1:25173/claim-pass/' + 'ab'.repeat(32);
const list = async (query = '') => (await (await fetch(sink.url + '/api/messages' + query)).json()).messages;

test('the Resend SDK delivers into the sink and the list returns the real link', async () => {
  const { data, error } = await resend.emails.send({
    from: 'NovaGift <noreply@novagift.dev>',
    to: 'Guest B <guest.b@example.test>',
    subject: 'Your spot is saved: Volunteer Night',
    html: '<p>Hi</p><a href="' + ticketLink + '?from=email&amp;v=1">Collect your gift</a>',
    text: 'Collect your gift: ' + ticketLink + '?from=email&v=1',
  });
  assert.equal(error, null);
  assert.ok(data.id);

  const messages = await list('?to=guest.b@example.test');
  assert.equal(messages.length, 1);
  assert.equal(messages[0].id, data.id);
  assert.deepEqual(messages[0].to, ['Guest B <guest.b@example.test>']);
  assert.equal(messages[0].subject, 'Your spot is saved: Volunteer Night');
  assert.deepEqual(messages[0].links, [ticketLink + '?from=email&v=1']);

  const full = await (await fetch(sink.url + '/api/messages/' + data.id)).json();
  assert.match(full.html, /Collect your gift/);
  assert.match(full.text, /Collect your gift/);

  const page = await fetch(sink.url + '/api/messages/' + data.id + '/html');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  assert.match(await page.text(), /href=/);
});

test('the inbox page lists captured mail with a link to each message and runs no scripts', async () => {
  const page = await fetch(sink.url + '/');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type'), /text\/html/);
  assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
  const html = await page.text();
  assert.match(html, /Your spot is saved: Volunteer Night/);
  assert.match(html, /href="\/api\/messages\/[^"]+\/html"/);
  // The recipient's display name contains angle brackets: it must arrive escaped.
  assert.match(html, /Guest B &lt;guest\.b@example\.test&gt;/);
});

test('each message is its own private file', () => {
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  assert.equal(files.length, 1);
  assert.equal(statSync(join(dir, files[0])).mode & 0o777, 0o600);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
});

test('an address starting with reject@ is refused and nothing is stored', async () => {
  const { data, error } = await resend.emails.send({ from: 'a@example.test', to: 'reject@example.test', subject: 'x', html: '<p>x</p>' });
  assert.equal(data, null);
  assert.equal(error.name, 'validation_error');
  assert.equal((await list('?to=reject@example.test')).length, 0);
});

test('a wrong or missing API key is refused', async () => {
  const body = JSON.stringify({ from: 'a@example.test', to: 'b@example.test', subject: 'x', html: 'x' });
  const missing = await fetch(sink.url + '/emails', { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });
  assert.equal(missing.status, 401);
  const wrong = await fetch(sink.url + '/emails', {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer re_wrong' },
  });
  assert.equal(wrong.status, 403);
});

test('a request without a body or recipient is rejected the way Resend rejects it', async () => {
  const { error } = await resend.emails.send({ from: 'a@example.test', to: 'b@example.test', subject: 'x' });
  assert.equal(error.name, 'missing_required_field');
});

test('subject and since filters narrow the list', async () => {
  const cutoff = new Date().toISOString();
  await new Promise((resolve) => setTimeout(resolve, 5));
  await resend.emails.send({ from: 'a@example.test', to: 'guest.b@example.test', subject: 'Redemption Now Open: Volunteer Night', text: 'Collect: ' + ticketLink });
  assert.equal((await list('?subject=redemption%20now%20open')).length, 1);
  assert.equal((await list('?since=' + encodeURIComponent(cutoff))).length, 1);
  assert.equal((await list('?to=guest.b@example.test')).length, 2);
  assert.equal((await fetch(sink.url + '/api/messages?since=yesterday')).status, 400);
});

test('health reports the contract shape and the last delivery', async () => {
  const health = await (await fetch(sink.url + '/health')).json();
  assert.equal(health.ok, true);
  assert.equal(health.role, 'mail-sink');
  assert.ok(Date.parse(health.lastTickAt));
});

test('an unknown or malformed id is a 404, not a file read', async () => {
  assert.equal((await fetch(sink.url + '/api/messages/..%2F..%2Fetc%2Fpasswd')).status, 404);
  assert.equal((await fetch(sink.url + '/api/messages/00000000-0000-4000-8000-000000000000')).status, 404);
});

test('DELETE clears a sim sink but is refused for any other mode', async () => {
  const other = await startMailSink({ dir: join(root, 'testnet'), apiKey });
  try {
    assert.equal((await fetch(other.url + '/api/messages', { method: 'DELETE' })).status, 403);
  } finally {
    await other.close();
  }
  const res = await fetch(sink.url + '/api/messages', { method: 'DELETE' });
  assert.deepEqual(await res.json(), { deleted: 2 });
  assert.equal((await list()).length, 0);
});

test('link extraction decodes entities, keeps only web links and removes duplicates', () => {
  const html = '<a href="https://a.test/x?y=1&amp;z=2">a</a><a href=\'mailto:x@y.test\'>m</a><a href="https://a.test/x?y=1&amp;z=2">again</a>';
  assert.deepEqual(extractLinks(html, 'see https://b.test/path.'), ['https://a.test/x?y=1&z=2', 'https://b.test/path.']);
});

// ---------------------------------------------------------------- relay to a real inbox

const RELAY_KEY = 're_live_' + Math.random().toString(36).slice(2) + 'secret';
const RESEND_TEST_SENDER = 'NovaGift <onboarding@resend.dev>';

/** A stand-in for api.resend.com that records requests and, like Resend, remembers idempotency keys. */
async function startUpstream() {
  const requests = [];
  const sent = new Map();
  let mode = 'ok';
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    requests.push({ method: req.method, path: req.url, headers: req.headers, body: JSON.parse(raw) });
    const reply = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (mode === '422') return reply(422, { statusCode: 422, name: 'validation_error', message: 'You can only send testing emails to your own email address' });
    if (mode === '500') return reply(500, { statusCode: 500, name: 'application_error', message: 'An unexpected error occurred.' });
    const key = req.headers['idempotency-key'];
    if (!sent.has(key)) sent.set(key, 'up-' + (sent.size + 1));
    return reply(200, { id: sent.get(key) });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: 'http://127.0.0.1:' + server.address().port,
    requests,
    emailsSent: () => sent.size,
    setMode: (next) => (mode = next),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function send(url, body, headers = {}) {
  const res = await fetch(url + '/emails', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey, ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

const stored = async (url, id) => (await fetch(url + '/api/messages/' + id)).json();
const mail = (to, extra = {}) => ({
  from: 'NovaGift <noreply@novagift.dev>',
  to,
  subject: 'Your spot is saved: Volunteer Night',
  html: '<a href="' + ticketLink + '">Collect your gift</a>',
  text: 'Collect your gift: ' + ticketLink,
  ...extra,
});

describe('relay to a real inbox', () => {
  let upstream;
  let relaySink;
  const relayDir = join(root, 'relay');
  const relayOptions = (url) => ({ apiKey: RELAY_KEY, allowlist: 'Inbox.Owner@Example.test, second@example.test', from: RESEND_TEST_SENDER, url });

  before(async () => {
    upstream = await startUpstream();
    relaySink = await startMailSink({ dir: relayDir, apiKey, relay: relayOptions(upstream.url) });
  });

  after(async () => {
    await relaySink?.close();
    await upstream?.close();
  });

  test('the relay is off by default, and with an allowlist but no key', async () => {
    for (const relay of [undefined, { allowlist: 'inbox.owner@example.test' }]) {
      const plain = await startMailSink({ dir: join(root, 'plain'), apiKey, relay });
      try {
        assert.deepEqual((await (await fetch(plain.url + '/health')).json()).relay, { enabled: false, allowlisted: 0 });
        const { status, json } = await send(plain.url, mail('inbox.owner@example.test'));
        assert.equal(status, 200);
        assert.deepEqual((await stored(plain.url, json.id)).delivery, { status: 'captured', reason: 'relay_off' });
      } finally {
        await plain.close();
      }
    }
    assert.equal(upstream.requests.length, 0);
  });

  test('an allowlisted recipient is forwarded exactly once with the relay key and the sender override', async () => {
    const { status, json } = await send(relaySink.url, mail('Inbox Owner <INBOX.owner@example.test>'));
    assert.equal(status, 200);
    assert.equal(upstream.requests.length, 1);
    const [request] = upstream.requests;
    assert.equal(request.method, 'POST');
    assert.equal(request.path, '/emails');
    assert.equal(request.headers.authorization, 'Bearer ' + RELAY_KEY);
    assert.match(request.headers['idempotency-key'], /^novagift-sink-[0-9a-f]{64}$/);
    assert.ok(request.headers['user-agent']);
    assert.equal(request.body.from, RESEND_TEST_SENDER);
    assert.equal(request.body.to, 'Inbox Owner <INBOX.owner@example.test>');
    assert.equal(request.body.html, mail('x').html);
    assert.equal(request.body.text, mail('x').text);

    const message = await stored(relaySink.url, json.id);
    assert.equal(message.from, 'NovaGift <noreply@novagift.dev>', 'the local copy keeps what the app sent');
    assert.equal(message.delivery.status, 'delivered');
    assert.equal(message.delivery.providerId, 'up-1');
    assert.ok(Date.parse(message.delivery.at));
    const [listed] = (await (await fetch(relaySink.url + '/api/messages')).json()).messages;
    assert.equal(listed.delivery, 'delivered');
  });

  test('a recipient not on the allowlist is stored, not forwarded, and the app still gets 200', async () => {
    const before = upstream.requests.length;
    const { status, json } = await send(relaySink.url, mail('stranger@example.test'));
    assert.equal(status, 200);
    assert.equal(upstream.requests.length, before);
    assert.deepEqual((await stored(relaySink.url, json.id)).delivery, { status: 'captured', reason: 'not_allowlisted' });
  });

  test('mixed recipients are not forwarded, whether the stranger is in to, cc or bcc', async () => {
    const before = upstream.requests.length;
    for (const extra of [{ to: ['inbox.owner@example.test', 'stranger@example.test'] }, { cc: 'stranger@example.test' }, { bcc: ['stranger@example.test'] }]) {
      const { status, json } = await send(relaySink.url, mail('inbox.owner@example.test', extra));
      assert.equal(status, 200);
      assert.equal((await stored(relaySink.url, json.id)).delivery.reason, 'not_allowlisted');
    }
    assert.equal(upstream.requests.length, before);
  });

  test('a Resend refusal reaches the app as a Resend-style error and is recorded', async () => {
    upstream.setMode('422');
    try {
      const { status, json } = await send(relaySink.url, mail('second@example.test', { subject: 'Refused' }));
      assert.equal(status, 422);
      assert.deepEqual(Object.keys(json).sort(), ['message', 'name', 'statusCode']);
      assert.equal(json.statusCode, 422);
      assert.equal(json.name, 'validation_error');
      const [failed] = (await (await fetch(relaySink.url + '/api/messages?subject=Refused')).json()).messages;
      const message = await stored(relaySink.url, failed.id);
      assert.equal(message.delivery.status, 'failed');
      assert.equal(message.delivery.httpStatus, 422);
      assert.equal(message.delivery.error, 'validation_error');
    } finally {
      upstream.setMode('ok');
    }
  });

  test('an unreachable Resend gives the app a 502 and is recorded', async () => {
    const gone = createServer();
    await new Promise((resolve) => gone.listen(0, '127.0.0.1', resolve));
    const deadUrl = 'http://127.0.0.1:' + gone.address().port;
    const sink = await startMailSink({ dir: join(root, 'relay-down'), apiKey, relay: relayOptions(deadUrl) });
    // Freed only now: freed earlier, the port can be given to the sink itself, which then answers its own relay with 403.
    await new Promise((resolve) => gone.close(resolve));
    try {
      const { status, json } = await send(sink.url, mail('inbox.owner@example.test'));
      assert.equal(status, 502);
      assert.equal(json.name, 'application_error');
      const [listed] = (await (await fetch(sink.url + '/api/messages')).json()).messages;
      assert.equal(listed.delivery, 'failed');
      assert.equal((await stored(sink.url, listed.id)).delivery.httpStatus, 502);
    } finally {
      await sink.close();
    }
  });

  test('a retry reuses the idempotency key, so the real inbox gets the email once; the app key wins when sent', async () => {
    const retried = mail('inbox.owner@example.test', { subject: 'Redemption Now Open: Volunteer Night' });
    upstream.setMode('500');
    assert.equal((await send(relaySink.url, retried)).status, 500);
    upstream.setMode('ok');
    const sentBefore = upstream.emailsSent();
    assert.equal((await send(relaySink.url, retried)).status, 200);
    assert.equal((await send(relaySink.url, retried)).status, 200, 'a retry after a lost answer');
    const keys = upstream.requests.slice(-3).map((request) => request.headers['idempotency-key']);
    assert.equal(new Set(keys).size, 1);
    assert.equal(upstream.emailsSent(), sentBefore + 1);

    await send(relaySink.url, mail('inbox.owner@example.test', { subject: 'Own key' }), { 'Idempotency-Key': 'invite/code-1' });
    assert.equal(upstream.requests.at(-1).headers['idempotency-key'], 'invite/code-1');
  });

  test('the inbox page shows each delivery outcome', async () => {
    const html = await (await fetch(relaySink.url + '/')).text();
    for (const label of ['Delivered to a real inbox', 'Captured only', 'Relay failed']) assert.match(html, new RegExp(label));
    assert.match(html, /2 allowlisted address/);
  });

  test('the relay key and the allowlisted addresses never reach a stored file or the health response', async () => {
    const health = await (await fetch(relaySink.url + '/health')).text();
    assert.deepEqual(JSON.parse(health).relay, { enabled: true, allowlisted: 2 });
    assert.doesNotMatch(health, /inbox\.owner|second@/i);
    assert.ok(!health.includes(RELAY_KEY));
    for (const folder of [relayDir, join(root, 'relay-down'), join(root, 'plain')]) {
      for (const name of readdirSync(folder)) assert.ok(!readFileSync(join(folder, name), 'utf8').includes(RELAY_KEY), name);
    }
  });

  test('refuses to start with a key but no allowlist, or with an endpoint that is not https', async () => {
    const dir = join(root, 'refused');
    await assert.rejects(startMailSink({ dir, apiKey, relay: { apiKey: RELAY_KEY, allowlist: ' , ' } }), /ALLOWLIST is empty/);
    for (const url of ['http://mail.example.test', 'ftp://127.0.0.1/']) {
      await assert.rejects(startMailSink({ dir, apiKey, relay: { apiKey: RELAY_KEY, allowlist: 'a@example.test', url } }), /MAIL_RELAY_URL/);
    }
    const cli = fileURLToPath(new URL('./mail-sink.mjs', import.meta.url));
    const env = { PATH: process.env.PATH, RESEND_API_KEY: apiKey, MAIL_SINK_PORT: '0', MAIL_SINK_DIR: dir, MAIL_RELAY_API_KEY: RELAY_KEY };
    const failure = (() => {
      try {
        execFileSync(process.execPath, [cli], { env, stdio: 'pipe', encoding: 'utf8', timeout: 10_000 });
      } catch (error) {
        return error;
      }
      return null;
    })();
    assert.ok(failure, 'the command line must exit instead of listening');
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /ALLOWLIST is empty/);
    assert.ok(!failure.stderr.includes(RELAY_KEY));
  });

  test('relay settings come from the MAIL_RELAY_* variables only', () => {
    assert.deepEqual(relayFromEnv({ RESEND_API_KEY: 're_app' }), { apiKey: undefined, allowlist: '', from: undefined, url: undefined });
    assert.deepEqual(
      relayFromEnv({ MAIL_RELAY_API_KEY: 'k', MAIL_RELAY_ALLOWLIST: 'a@x.test', MAIL_RELAY_FROM: RESEND_TEST_SENDER, MAIL_RELAY_URL: 'https://api.resend.com' }),
      { apiKey: 'k', allowlist: 'a@x.test', from: RESEND_TEST_SENDER, url: 'https://api.resend.com' }
    );
  });

  test('a simulated copy never relays: real mail is a Testnet option, so relay settings found in its environment are left from something else', () => {
    // A tmux server keeps the environment it was started with; a window of a later sim run inherits it.
    const stale = { MAIL_RELAY_API_KEY: 'k', MAIL_RELAY_ALLOWLIST: 'a@x.test', MAIL_RELAY_FROM: RESEND_TEST_SENDER, MAIL_RELAY_URL: 'https://api.resend.com' };
    assert.deepEqual(relayFromEnv({ ...stale, RIG_MODE: 'sim' }), { apiKey: undefined, allowlist: '', from: undefined, url: undefined });
    assert.equal(relayFromEnv({ ...stale, RIG_MODE: 'testnet' }).apiKey, 'k');
  });
});
