// Test helper (not a test), loaded with --import by docker-health-web.test.mjs: docker/health-web.mjs
// asks http://127.0.0.1:5173 (the web container's Vite); here that address is sent to the test's own
// stand-in server named in HEALTH_TEST_BASE, so no other process on this machine is asked.
const target = process.env.HEALTH_TEST_BASE;
const realFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  return realFetch(target && url.startsWith('http://127.0.0.1:5173') ? target + url.slice('http://127.0.0.1:5173'.length) : input, init);
};
