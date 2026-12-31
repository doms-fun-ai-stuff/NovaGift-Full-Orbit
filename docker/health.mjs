// Docker health check: node docker/health.mjs <port> <path> [role]
// Healthy when the endpoint answers 200 and, with a role, its health JSON names
// that role (the API's /api/health must report services.api instead).
const [port, path, role] = process.argv.slice(2);
try {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { signal: AbortSignal.timeout(4000) });
  const body = await res.json().catch(() => ({}));
  const ok = res.ok && (role ? body.role === role : body.services?.api === true);
  process.exit(ok ? 0 : 1);
} catch {
  process.exit(1);
}
