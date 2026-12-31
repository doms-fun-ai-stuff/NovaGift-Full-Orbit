import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLogger, createServer, loadConfigFromFile } from 'vite';
import { RIG_DIR, ROOT } from './config.mjs';
import { composeEnv } from './envfile.mjs';

/** optimizeDeps of vite.config.ts as the web process of a rig, or a person's own `npm run dev`, reads it. */
async function optimizeDeps(env) {
  const names = ['RIG_VITE_CACHE_DIR', 'RIG_NO_RELOAD'];
  const before = names.map((name) => process.env[name]);
  const put = (name, value) => (value === undefined ? delete process.env[name] : (process.env[name] = value));
  try {
    for (const name of names) put(name, env[name]);
    const { config } = await loadConfigFromFile({ command: 'serve', mode: 'development' }, undefined, ROOT, 'silent');
    return config.optimizeDeps ?? {};
  } finally {
    names.forEach((name, n) => put(name, before[n]));
  }
}

test('every start of a rig bundles the libraries afresh, whatever an older commit left in its cache', async () => {
  const { RIG_VITE_CACHE_DIR } = composeEnv('sim', 1000);
  assert.equal((await optimizeDeps({ RIG_VITE_CACHE_DIR })).force, true, 'npm run rig:up');
  assert.equal((await optimizeDeps({ RIG_VITE_CACHE_DIR, RIG_NO_RELOAD: '1' })).force, true, 'a browser test');
});

test('npm run dev keeps its cache', async () => {
  const deps = await optimizeDeps({});
  assert.equal(Boolean(deps.force), false);
  assert.equal(deps.entries, undefined);
});

test('the scan of a browser test reads every page and none of their unit tests', async () => {
  const { entries } = await optimizeDeps({ RIG_NO_RELOAD: '1' });
  assert.ok(entries.includes('src/pages/**/*.tsx'));
  assert.ok(entries.includes('landing.html'), 'the entrance is a page of its own, with libraries that no other page may load first');
  assert.ok(entries.includes('!src/pages/**/*.test.tsx'), 'vitest and the testing library are not bundled for a browser');
});

/** The path as it is written, without the tidying that fetch does: { status, text }. */
const ask = (port, path) =>
  new Promise((resolve, reject) => {
    get({ host: '127.0.0.1', port, path }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, text }));
    }).on('error', reject);
  });

test('the development server gives out no file under .rig, however the address is written, and still serves its own libraries from there', { timeout: 120_000 }, async (t) => {
  const name = `unit-${randomBytes(4).toString('hex')}`;
  const cache = `.rig/vite/${name}`;
  const before = process.env.RIG_VITE_CACHE_DIR;
  process.env.RIG_VITE_CACHE_DIR = cache;
  let server;
  t.after(async () => {
    await server?.close();
    if (before === undefined) delete process.env.RIG_VITE_CACHE_DIR;
    else process.env.RIG_VITE_CACHE_DIR = before;
    for (const dir of [join(RIG_DIR, name), join(ROOT, cache)]) rmSync(dir, { recursive: true, force: true });
  });
  mkdirSync(join(RIG_DIR, name), { recursive: true, mode: 0o700 });
  // One directly in .rig, as the relay settings are, and others deeper, as the mails and the logs are.
  const direct = `.rig/${name}/mail-relay.json`;
  const files = [direct, `.rig/${name}/launch.token`, `.rig/${name}/sim.env`, `.rig/${name}/a.log`, `.rig/${name}/page.html`];
  for (const file of files) writeFileSync(join(ROOT, file), '{"apiKey":"made-up-secret"}', { mode: 0o600 });
  const top = `.rig/${name}.json`;
  writeFileSync(join(ROOT, top), '{"apiKey":"made-up-secret"}', { mode: 0o600 });
  t.after(() => rmSync(join(ROOT, top), { force: true }));

  server = await createServer({ root: ROOT, configFile: join(ROOT, 'vite.config.ts'), logLevel: 'silent', server: { host: '127.0.0.1', port: 0, watch: null, hmr: false }, optimizeDeps: { noDiscovery: true, include: ['react'], entries: [] } });
  await server.listen();
  const { port } = server.httpServer.address();
  const spellings = [
    ...[...files, top].flatMap((file) => ['/' + file, `/@fs${ROOT}/${file}`]),
    ...['?raw', '?import', '?import&raw', '?inline', '?url&inline', '?v=1', '#x'].map((end) => `/${direct}${end}`),
    `/%2erig/${name}/mail-relay.json`, `/src/../${direct}`, `/src/%2e%2e/${direct}`, `/.rig//${name}/mail-relay.json`, `//${direct}`, `/${cache}/../../${name}/mail-relay.json`, `/${cache}/%2e%2e/%2e%2e/${name}/mail-relay.json`,
  ];
  for (const path of spellings) {
    const { status, text } = await ask(port, path);
    assert.ok(!text.includes('made-up-secret'), `${status} ${path.replace(ROOT, '')}`);
  }
  assert.equal((await ask(port, '/' + top)).status, 403);
  // A list of our own replaces Vite's: what it refuses by itself has to be in ours too.
  for (const pattern of ['.env', '.env.*', '*.{crt,pem}', '**/.git/**']) assert.ok(server.config.server.fs.deny.includes(pattern), pattern);

  const main = await ask(port, '/src/main.tsx');
  const library = new RegExp(`/${cache}/deps/[^"]+`).exec(main.text)?.[0];
  assert.ok(library, 'the page loads its libraries from the cache under .rig');
  assert.equal((await ask(port, library)).status, 200);
});

/** index.html as the development server gives it out, and what Vite warned about meanwhile. */
async function pageWith(t, ticketEvents) {
  const before = process.env.VITE_TICKET_EVENTS;
  const put = (value) => (value === undefined ? delete process.env.VITE_TICKET_EVENTS : (process.env.VITE_TICKET_EVENTS = value));
  const cacheDir = mkdtempSync(join(tmpdir(), 'vite-config-'));
  t.after(() => rmSync(cacheDir, { recursive: true, force: true }));
  const warned = [];
  let server;
  try {
    put(ticketEvents);
    server = await createServer({
      root: ROOT, configFile: join(ROOT, 'vite.config.ts'), cacheDir, customLogger: { ...createLogger('silent'), warn: (text) => warned.push(text) },
      server: { middlewareMode: true, watch: null, hmr: false, ws: false, preTransformRequests: false }, optimizeDeps: { noDiscovery: true, include: [], entries: [] },
    });
    return { html: await server.transformIndexHtml('/index.html', readFileSync(join(ROOT, 'index.html'), 'utf8')), warned };
  } finally {
    await server?.close();
    put(before);
  }
}

test('a start without ticket events fills their place in the page with "false" and warns of no mistyped name', async (t) => {
  const { html, warned } = await pageWith(t, undefined);
  assert.deepEqual(warned.filter((text) => text.includes('VITE_')), []);
  assert.ok(html.includes("var t = 'false' === 'true' &&"));
});

test('a start with ticket events says so in the page', async (t) => {
  const { html, warned } = await pageWith(t, 'true');
  assert.deepEqual(warned.filter((text) => text.includes('VITE_')), []);
  assert.ok(html.includes("var t = 'true' === 'true' &&"));
});
