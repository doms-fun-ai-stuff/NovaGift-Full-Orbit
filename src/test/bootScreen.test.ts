// @vitest-environment node
// The static boot screen in index.html is all a guest sees until the app's files arrive.
// When one of them fails to load (a dropped connection, a server restart, or Chrome's
// ERR_NETWORK_CHANGED while Docker starts containers), the page must recover or say what
// to do instead of showing "Loading NovaGift…" forever. jsdom runs index.html's classic
// scripts but never the app's module, which is what a failed load looks like.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { describe, expect, it } from 'vitest';

const INDEX = readFileSync(resolve(__dirname, '../../index.html'), 'utf8');
const KEY = 'novagift_boot_retry';
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

type Resource = { name: string; responseStatus?: number };
function openPage({ retryMs = 20, slowMs = 60_000, retries, resources }: { retryMs?: number; slowMs?: number; retries?: { n: number; first: number }; resources?: Resource[] } = {}) {
  const html = INDEX.replace(/data-retry-ms="\d+"/, `data-retry-ms="${retryMs}"`).replace(/data-slow-ms="\d+"/, `data-slow-ms="${slowMs}"`);
  const reloads: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => {
    if (/navigation/.test(error.message)) reloads.push(error.message); // jsdom's answer to location.reload()
  });
  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'http://localhost:5282/qr-claim?code=ZZZ0000000',
    virtualConsole,
    beforeParse(window) {
      if (retries) window.sessionStorage.setItem(KEY, JSON.stringify(retries));
      // What the browser's resource timing says about the files it fetched (jsdom keeps none).
      if (resources) Object.defineProperty(window.performance, 'getEntriesByType', { value: (type: string) => (type === 'resource' ? resources : []) });
    },
  });
  const { document } = dom.window;
  return {
    reloads,
    window: dom.window,
    status: () => document.querySelector('.nv-boot [role="status"]')?.textContent?.trim() ?? '',
    text: () => document.querySelector('.nv-boot')?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    /** The app's module (or one it imports) failed to load: the browser fires error at its script element. */
    failAppLoad: () => document.querySelector('script[type="module"][src="/src/main.tsx"]')!.dispatchEvent(new dom.window.Event('error')),
    /** The development server's /@vite/client (Vite adds it to the page) failed to load; the app can still start without it. */
    failViteClient: () => {
      const script = document.createElement('script');
      script.type = 'module';
      script.src = '/@vite/client';
      document.head.appendChild(script);
      script.dispatchEvent(new dom.window.Event('error'));
    },
    /** What React does on its first render: the boot screen is replaced. */
    renderApp: () => {
      document.getElementById('root')!.innerHTML = '<div>app</div>';
    },
    stored: () => dom.window.sessionStorage.getItem(KEY),
  };
}

describe('boot screen (index.html)', () => {
  it('when the app files fail to load, it says so and loads the page again by itself', async () => {
    const page = openPage();
    page.failAppLoad();
    expect(page.status(), 'the guest is told what is happening').toMatch(/trying again/i);
    await wait(300);
    expect(page.reloads, 'the page reloads itself once').toHaveLength(1);
    expect(JSON.parse(page.stored() ?? '{}').n).toBe(1);
  });

  it('after three tries in a row it stops and says what to do', async () => {
    const page = openPage({ retries: { n: 3, first: Date.now() } });
    page.failAppLoad();
    await wait(300);
    expect(page.reloads, 'no endless reloading').toHaveLength(0);
    expect(page.status()).toMatch(/could not load/i);
    expect(page.text()).toMatch(/check your connection.*reload this page/i);
  });

  it('when the tries are used up and the server answered with an error, it says so instead of blaming the connection', async () => {
    const page = openPage({ retries: { n: 3, first: Date.now() }, resources: [{ name: 'http://localhost:5282/src/main.tsx', responseStatus: 200 }, { name: 'http://localhost:5282/src/App.tsx', responseStatus: 500 }] });
    page.failAppLoad();
    await wait(100);
    expect(page.text()).toMatch(/app server answered with an error \(HTTP 500\)/i);
    expect(page.text()).not.toMatch(/check your connection/i);
  });

  it('when the tries are used up and no answer arrived, it names both possible causes', async () => {
    const page = openPage({ retries: { n: 3, first: Date.now() }, resources: [{ name: 'http://localhost:5282/src/main.tsx', responseStatus: 200 }] });
    page.failAppLoad();
    await wait(100);
    expect(page.text()).toMatch(/did not arrive/i);
    expect(page.text()).toMatch(/connection/i);
    expect(page.text()).toMatch(/app server is running/i);
  });

  it('never reloads a page whose app is already on screen', async () => {
    const page = openPage();
    page.renderApp();
    page.failAppLoad();
    await wait(300);
    expect(page.reloads).toHaveLength(0);
  });

  it('never reloads once the app is on screen, even when a reload was already waiting (lost /@vite/client)', async () => {
    const page = openPage({ retryMs: 100 });
    page.failViteClient();
    expect(page.status()).toMatch(/trying again/i);
    page.renderApp(); // the app's own files arrived: it starts before the reload is due
    await wait(500);
    expect(page.reloads, 'a running page (perhaps with an address being typed) must not be reloaded').toHaveLength(0);
  });

  it('never reloads a running app, whatever is lost afterwards', async () => {
    const page = openPage({ retryMs: 10 });
    page.renderApp();
    page.failViteClient();
    page.failAppLoad();
    page.window.dispatchEvent(new page.window.ErrorEvent('error', { message: 'a later error' }));
    await wait(300);
    expect(page.reloads).toHaveLength(0);
  });

  it('a slow start says it is still loading and what to do if nothing changes', async () => {
    const page = openPage({ slowMs: 30 });
    await wait(200);
    expect(page.status()).toMatch(/still loading/i);
    expect(page.text()).toMatch(/reload this page/i);
    expect(page.reloads).toHaveLength(0);
  });

  it('an error while the app starts is shown, not retried', async () => {
    const page = openPage();
    page.window.dispatchEvent(new page.window.ErrorEvent('error', { message: 'Missing required Vite environment variables' }));
    await wait(300);
    expect(page.status()).toMatch(/could not start/i);
    expect(page.reloads).toHaveLength(0);
  });

  it('forgets earlier tries once the app is on screen', async () => {
    const page = openPage({ retries: { n: 2, first: Date.now() } });
    page.renderApp();
    await wait(50);
    expect(page.stored()).toBeNull();
  });
});

describe('the files index.html names', () => {
  it('are all there, the tab icon too', () => {
    const { document } = new JSDOM(INDEX).window;
    const local = [...document.querySelectorAll('[href], [src], [content]')]
      .flatMap((element) => ['href', 'src', 'content'].map((name) => element.getAttribute(name) ?? ''))
      .filter((address) => /^\/(?!\/)/.test(address));
    expect(local).toContain('/src/main.tsx'); // the page was read: an empty list would prove nothing
    // Vite serves public/ as the root of the site; only the app's own source (/src/) comes from beside it.
    const missing = local.filter((address) => !existsSync(resolve(__dirname, '../..', address.startsWith('/src/') ? '.' : 'public', `.${address}`)));
    expect(missing).toEqual([]);
  });
});
