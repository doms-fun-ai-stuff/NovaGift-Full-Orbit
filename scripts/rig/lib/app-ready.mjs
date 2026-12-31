// Whether a browser could load the web app right now: the page and every module it imports,
// statically or lazily, answer 200. The Vite dev server answers its HTML at once but prepares
// source files on demand and holds dependency requests while it is still bundling them, so
// on a cold start a page can sit on "Loading NovaGift…" for a long time. Walking the module
// graph waits for all of that, and leaves every file prepared for the first real visitor.
// Used by the web service's Docker health check (docker/health-web.mjs).

/**
 * Module specifiers in Vite's answer for one module: static imports and exports and, unless
 * `dynamic` is false, import("…"). Dependency bundles are walked without import("…"): their
 * comments quote examples such as import('./MyComponent'), and what they load lazily is theirs.
 */
export function importsIn(code, { dynamic = true } = {}) {
  const found = new Set();
  const patterns = [
    /(?:^|[;\n}])\s*(?:import|export)\s*(?:[\w$*{}\s,]+?\s*from\s*)?["']([^"'\n]+)["']/g,
    ...(dynamic ? [/\bimport\(\s*["']([^"'\n]+)["']\s*\)/g] : []),
  ];
  for (const pattern of patterns) for (const [, spec] of code.matchAll(pattern)) if (/^(\/|\.\.?\/)/.test(spec)) found.add(spec);
  return [...found];
}

/** Module scripts of a page: <script type="module" src> and the imports of inline module scripts. */
export function modulesInHtml(html) {
  const found = new Set();
  for (const [, attributes, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (!/type=["']?module/i.test(attributes)) continue;
    const src = attributes.match(/\bsrc=["']([^"']+)["']/i)?.[1];
    if (src) found.add(src);
    for (const spec of importsIn(body)) found.add(spec);
  }
  return [...found];
}

const shown = (url) => url.pathname; // never a query string
const isDependency = (url) => /\/node_modules\/|\/deps\//.test(url.pathname);

/**
 * Fetches the page at `path` and every module reachable from it, once each.
 * Resolves { modules, failed }: failed lists "path status" (or "path error"); empty means ready.
 */
export async function walkApp(baseUrl, { path = '/', fetchImpl = fetch, concurrency = 8, requestTimeoutMs = 60_000 } = {}) {
  const origin = new URL(baseUrl).origin;
  const failed = [];
  const page = await fetchImpl(new URL(path, origin), { signal: AbortSignal.timeout(requestTimeoutMs) }).catch((error) => error);
  if (!(page instanceof Response) || page.status !== 200) {
    return { modules: 0, failed: [`${new URL(path, origin).pathname} ${page instanceof Response ? page.status : page.message}`] };
  }
  const seen = new Set();
  const queue = [];
  const add = (spec, from) => {
    const url = new URL(spec, from);
    if (url.origin !== origin || seen.has(url.href)) return;
    seen.add(url.href);
    queue.push(url);
  };
  for (const spec of modulesInHtml(await page.text())) add(spec, new URL(path, origin));
  async function worker() {
    while (queue.length) {
      const url = queue.shift();
      try {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(requestTimeoutMs) });
        if (res.status !== 200) {
          failed.push(`${shown(url)} ${res.status}`);
          await res.arrayBuffer().catch(() => {});
          continue;
        }
        for (const spec of importsIn(await res.text(), { dynamic: !isDependency(url) })) add(spec, url);
      } catch (error) {
        failed.push(`${shown(url)} ${error.name === 'TimeoutError' ? 'timed out' : error.message}`);
      }
    }
  }
  // Workers stop when the queue is empty, but a module still loading can add more: repeat until settled.
  while (queue.length) await Promise.all(Array.from({ length: concurrency }, worker));
  return { modules: seen.size, failed };
}

/** Walks the app until one walk finds every module, or the deadline passes. Resolves the last walk, with tries. */
export async function waitForApp(baseUrl, { deadlineMs = 300_000, pauseMs = 2000, ...options } = {}) {
  const end = Date.now() + deadlineMs;
  for (let tries = 1; ; tries += 1) {
    const walk = await walkApp(baseUrl, options);
    if (!walk.failed.length || Date.now() + pauseMs > end) return { ...walk, tries };
    await new Promise((done) => setTimeout(done, pauseMs));
  }
}
