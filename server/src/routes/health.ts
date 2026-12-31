import { Router } from "express";
import { prisma } from "../db/client.js";
import { logger } from "../lib/log.js";

const r = Router();

type Check = { ok: boolean; error?: string };

/** One fixed word for whoever asks. The reason can name an address or a setting of this server: it goes to the log. */
function unavailable(service: 'Database' | 'Horizon' | 'RPC', reason: unknown): Check {
  logger.error({ reason: reason instanceof Error ? reason.message : String(reason) }, 'Health check: ' + service + ' unavailable');
  return { ok: false, error: service + ' unavailable' };
}

async function pingHorizon(url: string, timeoutMs = 2000): Promise<Check> {
  if (!url) return unavailable('Horizon', 'HORIZON_URL not set');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) return unavailable('Horizon', `HTTP ${res.status}`);
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("application/json")) await res.json(); else await res.text();
    return { ok: true };
  } catch (err) {
    return unavailable('Horizon', err);
  } finally {
    clearTimeout(t);
  }
}

// The simulated ledger (the rig's sim mode, Docker with --sim) serves Horizon on loopback. It has no
// Soroban RPC and Studio never calls one, so in that mode the RPC is not asked at all: a health
// report polled every few seconds must not reach a public server from an offline run.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
function onSimulatedLedger(): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(process.env.HORIZON_URL ?? '').hostname);
  } catch {
    return false;
  }
}

// Soroban exposes JSON-RPC at the configured URL. GET /info returns 404 on testnet.
async function rpcHealth(url: string): Promise<Check> {
  if (!url) return unavailable('RPC', 'SOROBAN_RPC_URL not set');
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getHealth' }),
      signal: AbortSignal.timeout(3000),
    });
    if (!response.ok) return unavailable('RPC', 'HTTP ' + response.status);
    const json = await response.json();
    return json.result?.status === 'healthy' && !json.error
      ? { ok: true } : unavailable('RPC', 'it says that it is not healthy');
  } catch (err) {
    return unavailable('RPC', err);
  }
}

// Both probes turn network errors into answers. Share the promise immediately,
// then measure the answer's lifetime from completion, even on a slow start.
function remember(probe: (url: string) => Promise<Check>) {
  let last: { url: string; expires: number; answer: Promise<Check> } | undefined;
  return (url: string) => {
    if (last?.url === url && performance.now() < last.expires) return last.answer;
    const entry = { url, expires: Infinity, answer: probe(url) };
    last = entry;
    entry.answer.then(result => {
      entry.expires = performance.now() + (result.ok ? 60_000 : 5_000);
    }, () => { entry.expires = 0; });
    return entry.answer;
  };
}

const checkHorizon = remember(pingHorizon);
const checkRpc = remember(rpcHealth);

r.get("/", async (_req, res) => {
  const started = Date.now();

  // Check database
  let dbOk = false;
  let dbError: string | undefined;
  try {
    await (await prisma).$queryRaw`SELECT 1`;
    dbOk = true;
  } catch (err) {
    dbError = unavailable('Database', err).error;
  }

  // Check Horizon
  const horizonCheck = await checkHorizon(process.env.HORIZON_URL ?? '');

  // Check RPC (not on the simulated ledger, see onSimulatedLedger)
  const rpcUnused = onSimulatedLedger();
  const rpcCheck = rpcUnused
    ? { ok: null, error: undefined }
    : await checkRpc(process.env.SOROBAN_RPC_URL ?? '');

  const response: any = {
    ok: dbOk && horizonCheck.ok,
    services: {
      api: true,
      db: dbOk,
      horizon: horizonCheck.ok,
      rpc: rpcCheck.ok
    },
    elapsed_ms: Date.now() - started,
    ts: new Date().toISOString()
  };

  // Add error details if any service failed
  if (dbError) response.errors = { ...response.errors, db: dbError };
  if (horizonCheck.error) response.errors = { ...response.errors, horizon: horizonCheck.error };
  if (rpcCheck.error) response.errors = { ...response.errors, rpc: rpcCheck.error };
  if (rpcUnused) response.notes = { rpc: 'not used in this mode: the simulated ledger has no Soroban RPC and Studio does not call one' };

  res.json(response);
});

export default r;
