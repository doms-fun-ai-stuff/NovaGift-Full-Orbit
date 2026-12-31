// Port and health probes. "Ours" means the listener answers with the rig's own
// identity (the health JSON's role field, the API health shape, or the NovaGift
// web page), so the rig never mistakes another program for itself.
import { createServer } from 'node:net';
import { setTimeout as pause } from 'node:timers/promises';
import { loopbackUrl } from './config.mjs';

/** True when nothing holds the port on 127.0.0.1. */
export function portFree(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen({ port, host: '127.0.0.1', exclusive: true }, () => server.close(() => resolve(true)));
  });
}

export async function fetchJson(url, timeoutMs = 3000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // Not JSON: callers inspect text instead.
  }
  return { status: res.status, json, text };
}

/** How each process proves it is the rig's own. */
export const IDENTITY = {
  role: (expected) => ({ path: '/health', matches: ({ json }) => json?.role === expected }),
  api: { path: '/api/health', matches: ({ json }) => json?.services?.api === true },
  web: { path: '/', matches: ({ status, text }) => status === 200 && text.includes('<title>NovaGift</title>') },
};

/** 'free' | 'ours' | 'foreign' for one port. */
export async function identifyPort(port, identity) {
  if (await portFree(port)) return { state: 'free' };
  try {
    const answer = await fetchJson(loopbackUrl(port, identity.path));
    return identity.matches(answer) ? { state: 'ours', answer } : { state: 'foreign' };
  } catch {
    return { state: 'foreign' };
  }
}

/** Polls until the identity check passes, the process dies, or time runs out. */
export async function waitForIdentity(port, identity, { timeoutMs = 120_000, isAlive = () => true } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no answer yet';
  while (Date.now() < deadline) {
    if (!isAlive()) throw new Error(`exited before it answered (${last})`);
    try {
      const answer = await fetchJson(loopbackUrl(port, identity.path), 5000);
      if (identity.matches(answer)) return answer;
      last = `HTTP ${answer.status} without the expected identity`;
    } catch (error) {
      last = error.cause?.code ?? error.message;
    }
    await pause(500);
  }
  throw new Error(`no healthy answer on port ${port} after ${timeoutMs / 1000}s (${last})`);
}
