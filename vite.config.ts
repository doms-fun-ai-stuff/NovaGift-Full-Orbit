import { defineConfig, loadEnv, type Plugin, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';

// The local rig (scripts/rig) serves the app and the API from one origin: it
// sets API_PROXY_TARGET and Vite forwards the API paths there, so the browser
// never makes a cross-origin call. Without it, keep the original /api proxy.
const apiProxyTarget = process.env.API_PROXY_TARGET;
// With RIG_PUBLIC_ORIGIN, phones on the network use this proxy: forward each one's
// address (X-Forwarded-For) so the API, trusting one hop, limits each device separately.
const forwardClientAddress = Boolean(process.env.RIG_PUBLIC_ORIGIN);

// Sign-in leaves no trace on the server, so in the rig Vite logs which account
// signed in (the public key from the verify answer, never the session token).
// The real-run co-pilot (npm run demo:real) reads that line from the web log.
const reportSignIns: ProxyOptions['configure'] = (proxy) => {
  proxy.on('proxyRes', (res, req) => {
    if (req.url !== '/auth/sep10/verify' || res.statusCode !== 200) return;
    const chunks: Buffer[] = [];
    res.on('data', (chunk: Buffer) => chunks.push(chunk));
    res.on('end', () => {
      try {
        const { sub } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { sub?: string };
        if (sub) console.log(`[rig] signed in ${sub}`);
      } catch {
        // Not JSON: nothing to report.
      }
    });
  });
};

const proxy = apiProxyTarget
  ? Object.fromEntries(
      ['/api', '/auth', '/hooks'].map((prefix) => [
        prefix,
        { target: apiProxyTarget, changeOrigin: true, xfwd: forwardClientAddress, configure: prefix === '/auth' ? reportSignIns : undefined },
      ]),
    )
  : { '/api': { target: process.env.VITE_API_BASE || 'http://localhost:4000', changeOrigin: true } };

// With RIG_PUBLIC_ORIGIN the rig sets VITE_PUBLIC_ORIGIN so phones can load the
// app; Vite answers only hostnames it allows (IP addresses always pass).
const publicOrigin = process.env.VITE_PUBLIC_ORIGIN;
const allowedHosts = publicOrigin ? [new URL(publicOrigin).hostname] : undefined;

// index.html asks for VITE_TICKET_EVENTS, and Vite reports a name that is not set as a typing mistake at every start. Not set
// means that ticket events are off, so it gets that value, unless the shell or a .env file says otherwise.
const ticketEventsOffByDefault: Plugin = {
  name: 'ticket-events-off-by-default',
  config: (_config, { mode }) =>
    loadEnv(mode, __dirname).VITE_TICKET_EVENTS === undefined ? { define: { 'import.meta.env.VITE_TICKET_EVENTS': JSON.stringify('false') } } : undefined,
};

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss(), ticketEventsOffByDefault],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    // All interfaces by default; the rig passes --host 127.0.0.1 (or 0.0.0.0 with RIG_PUBLIC_ORIGIN).
    host: true,
    allowedHosts,
    // Browser tests (demo:verify, docker:verify) set RIG_NO_RELOAD=1: Vite stops
    // watching source files, so an edit elsewhere in the tree cannot reload a
    // page in the middle of a journey (hot reload itself stays on, because Vite
    // uses it to reload after optimizing dependencies on a cold start).
    watch: process.env.RIG_NO_RELOAD === '1' ? { ignored: ['**'] } : undefined,
    proxy,
    // The first four are Vite's own, which this list replaces. .rig holds the rig's settings, wallets, captured mail and
    // the key of its mail relay: none of it is ever served, except the dependency cache below (.rig/vite).
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.rig/*', '**/.rig/!(vite)/**'] },
  },
  // The rig gives each copy its own dependency cache (.rig/vite/<mode>[-<offset>]); otherwise Vite's default.
  cacheDir: process.env.RIG_VITE_CACHE_DIR || undefined,
  optimizeDeps: {
    // The rig bundles the libraries afresh at every start. Vite reuses a bundle while the lockfile and its own
    // settings are the same, so one left by an older commit lacks the library a newer commit imports: Vite then finds it
    // when a page asks for it, bundles again and reloads every open page, with whatever was typed into it or on its way.
    force: Boolean(process.env.RIG_VITE_CACHE_DIR),
    // Browser tests also scan the entrance and every page (not the pages' unit tests) for dependencies at start-up, so a page
    // opened mid-journey (a claim page on a phone) cannot discover a new
    // dependency and make Vite reload the browser under the test.
    entries: process.env.RIG_NO_RELOAD === '1' ? ['index.html', 'landing.html', 'src/pages/**/*.tsx', '!src/pages/**/*.test.tsx'] : undefined,
  },
  // Two pages: the application, and the entrance (landing.html), which loads nothing of it.
  build: { rollupOptions: { input: { main: path.resolve(__dirname, 'index.html'), landing: path.resolve(__dirname, 'landing.html') } } },
  define: {
    __API_BASE__: JSON.stringify(process.env.VITE_API_BASE || 'http://localhost:4000'),
  },
});
