import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import { importsIn, modulesInHtml, waitForApp, walkApp } from './app-ready.mjs';

// A tiny stand-in for the Vite dev server: a page, an entry module, a dependency bundle with a
// shared chunk, and a lazily imported page. `answers` can make a path fail for a while.
const FILES = {
  '/qr-claim': '<!doctype html><script type="module" src="/@vite/client"></script><script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window);</script><div id="root"></div><script type="module" src="/src/main.tsx"></script>',
  '/@vite/client': 'export const x = 1;',
  '/@react-refresh': 'export default {};',
  '/src/main.tsx': 'import __vite__cjsImport0_react from "/node_modules/.vite/deps/react.js?v=1a2b";\nimport App from "/src/App.tsx";\nimport "/src/index.css";',
  '/src/index.css': 'const __vite__css = "body { background: url(/assets/a.png) }";',
  '/src/App.tsx': 'const Lazy = lazy(() => import("/src/pages/Lazy.tsx"));\nexport default function App() {}',
  '/src/pages/Lazy.tsx': 'export default 1;',
  '/node_modules/.vite/deps/react.js': 'import {\n  a\n} from "./chunk-A.js?v=1a2b";\nexport { a };',
  '/node_modules/.vite/deps/chunk-A.js': '// A component loaded later:\n// const Other = lazy(() => import("./MyComponent"));\nconst doc = "lazy(() => import(\'./MyComponent\'))";\nexport const a = 1;',
};
const answers = new Map();
const asked = [];
let server;
let base;
before(async () => {
  server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    asked.push(req.url);
    const forced = answers.get(path);
    if (forced?.length) {
      res.statusCode = forced.shift();
      return res.end('no');
    }
    if (!(path in FILES)) {
      res.statusCode = 404;
      return res.end('not found');
    }
    res.end(FILES[path]);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('finds static imports, exports, import() and relative chunk imports, never a URL inside a string', () => {
  assert.deepEqual(importsIn(FILES['/src/main.tsx']), ['/node_modules/.vite/deps/react.js?v=1a2b', '/src/App.tsx', '/src/index.css']);
  assert.deepEqual(importsIn(FILES['/node_modules/.vite/deps/react.js']), ['./chunk-A.js?v=1a2b']);
  assert.deepEqual(importsIn(FILES['/src/App.tsx']), ['/src/pages/Lazy.tsx']);
  assert.deepEqual(importsIn(FILES['/src/index.css']), []);
  assert.deepEqual(importsIn(FILES['/node_modules/.vite/deps/chunk-A.js'], { dynamic: false }), [], 'a dependency bundle\'s comments are not modules');
  assert.deepEqual(importsIn('import x from "react"; import y from "https://cdn.example/y.js";'), [], 'only paths on the same server');
  assert.deepEqual(modulesInHtml(FILES['/qr-claim']), ['/@vite/client', '/@react-refresh', '/src/main.tsx']);
});

test('a page whose every module answers is ready, and each module is asked for once', async () => {
  asked.length = 0;
  const walk = await walkApp(base, { path: '/qr-claim' });
  assert.deepEqual(walk.failed, []);
  assert.equal(walk.modules, 8);
  assert.equal(asked.filter((u) => u.startsWith('/src/main.tsx')).length, 1);
});

test('a module that does not answer 200 makes the page not ready, named without its query string', async () => {
  answers.set('/node_modules/.vite/deps/chunk-A.js', [504]);
  const walk = await walkApp(base, { path: '/qr-claim' });
  assert.deepEqual(walk.failed, ['/node_modules/.vite/deps/chunk-A.js 504']);
});

test('a page that does not answer is not ready', async () => {
  answers.set('/qr-claim', [502]);
  assert.deepEqual((await walkApp(base, { path: '/qr-claim' })).failed, ['/qr-claim 502']);
});

test('waiting: walks again until a walk finds every module', async () => {
  answers.set('/src/pages/Lazy.tsx', [503, 503]);
  const ready = await waitForApp(base, { path: '/qr-claim', pauseMs: 10, deadlineMs: 5000 });
  assert.deepEqual(ready.failed, []);
  assert.equal(ready.tries, 3);
});

test('waiting gives up at the deadline and says what failed', async () => {
  answers.set('/src/App.tsx', Array(1000).fill(500));
  const ready = await waitForApp(base, { path: '/qr-claim', pauseMs: 20, deadlineMs: 200 });
  assert.deepEqual(ready.failed, ['/src/App.tsx 500']);
  answers.delete('/src/App.tsx');
});
