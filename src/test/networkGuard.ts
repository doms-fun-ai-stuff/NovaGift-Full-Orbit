// Unit tests must not need or touch the network. This guard, loaded first by
// vitest.config.ts, refuses every connection that does not stay on this machine
// (fetch, XMLHttpRequest and WebSocket in jsdom, http, https, net, tls and DNS
// lookups all end in net.Socket#connect or dns.lookup; DNS queries through
// dns.Resolver and dns.resolve*, and jsdom's synchronous XMLHttpRequest, which it
// sends from a child process, are refused where they start) and fails the test that
// tried, naming the address. Loopback (localhost, 127.0.0.0/8, ::1), 0.0.0.0, this
// machine's host name and local sockets stay allowed, so a test may still start its
// own server. Not covered: child processes and worker threads a test starts itself.
//
// The refused connection fails the way an unreachable host does (the socket
// emits an error), so the code under test sees an ordinary network error; the
// test then fails in afterEach even if that code swallowed the error. An attempt
// made after a file's last test (a timer left running) fails the file in afterAll.
import dns from 'node:dns';
import net from 'node:net';
import os from 'node:os';
import { afterAll, afterEach, expect } from 'vitest';

export type NetworkAttempt = { address: string; via: string; test: string; stack: string };

const attempts: NetworkAttempt[] = [];

const LOOPBACK_NAMES = new Set(['localhost', '::1', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', '0.0.0.0', '::', os.hostname().toLowerCase()]);
export function isLoopback(host: string | undefined | null): boolean {
  if (!host) return true; // net defaults to localhost
  const name = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  return LOOPBACK_NAMES.has(name) || name.endsWith('.localhost') || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(name) || /^::ffff:127\./.test(name);
}

function currentTest(): string {
  try {
    const state = expect.getState();
    return [state.testPath?.replace(/^.*?\/(src|tests)\//, '$1/'), state.currentTestName].filter(Boolean).join(' > ') || '(outside a test)';
  } catch {
    return '(outside a test)';
  }
}

function refuse(address: string, via: string): Error {
  const attempt = { address, via, test: currentTest(), stack: (new Error().stack ?? '').split('\n').slice(3, 12).join('\n') };
  attempts.push(attempt);
  const error = new Error(`[network guard] a unit test tried to reach ${address} (${via}); unit tests must stay on this machine: stub fetch or mock the module that connects`);
  (error as NodeJS.ErrnoException).code = 'ENETUNREACH';
  return error;
}

/** The attempts recorded so far, cleared (for the guard's own test). */
export function takeNetworkAttempts(): NetworkAttempt[] {
  return attempts.splice(0, attempts.length);
}

/** True when this module's hooks are the ones in place. */
export const networkGuardInstalled = () => (net.Socket.prototype.connect as { networkGuard?: boolean }).networkGuard === true;

type ConnectArgs = Parameters<net.Socket['connect']>;
function target(args: unknown[]): { host?: string; port?: unknown; path?: string } {
  let first = args[0];
  if (Array.isArray(first)) first = first[0]; // net's internal normalized form: [options, callback]
  if (first && typeof first === 'object') {
    const options = first as { host?: string; port?: unknown; path?: string };
    return { host: options.host, port: options.port, path: options.path };
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return { path: first };
  return { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
}

if (!networkGuardInstalled()) {
  const realConnect = net.Socket.prototype.connect;
  const guardedConnect = function (this: net.Socket, ...args: ConnectArgs) {
    const { host, port, path } = target(args);
    // http passes path: null for a TCP connection; only a non-empty path is a local socket.
    if (!path && !isLoopback(host)) {
      const error = refuse(`${host}:${port}`, 'socket connect');
      process.nextTick(() => this.destroy(error));
      return this;
    }
    return realConnect.apply(this, args);
  } as typeof realConnect & { networkGuard?: boolean };
  guardedConnect.networkGuard = true;
  net.Socket.prototype.connect = guardedConnect;

  const realLookup = dns.lookup;
  const guardedLookup = function (hostname: string, ...rest: unknown[]) {
    if (!isLoopback(hostname)) {
      const callback = rest.find((r) => typeof r === 'function') as ((e: Error) => void) | undefined;
      const error = refuse(hostname, 'DNS lookup');
      if (callback) process.nextTick(() => callback(error));
      return undefined;
    }
    return (realLookup as (...a: unknown[]) => unknown)(hostname, ...rest);
  } as unknown as typeof realLookup;
  dns.lookup = guardedLookup;
  const realPromiseLookup = dns.promises.lookup;
  dns.promises.lookup = (async (hostname: string, ...rest: unknown[]) => {
    if (!isLoopback(hostname)) throw refuse(hostname, 'DNS lookup');
    return (realPromiseLookup as (...a: unknown[]) => unknown)(hostname, ...rest);
  }) as typeof realPromiseLookup;

  // dns.Resolver and dns.resolve* (c-ares) send their own queries without dns.lookup or a socket connect.
  const RESOLVE_METHODS = ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt', 'reverse'];
  type AnyFunction = (this: unknown, ...args: unknown[]) => unknown;
  const guardCallbacks = (owner: Record<string, unknown>) => {
    for (const method of RESOLVE_METHODS) {
      const real = owner[method] as AnyFunction | undefined;
      if (typeof real !== 'function') continue;
      owner[method] = function (this: unknown, hostname: string, ...rest: unknown[]) {
        if (isLoopback(hostname)) return real.call(this, hostname, ...rest);
        const callback = rest.find((r) => typeof r === 'function') as ((e: Error) => void) | undefined;
        const error = refuse(hostname, 'DNS resolve');
        if (callback) process.nextTick(() => callback(error));
        return undefined;
      };
    }
  };
  const guardPromises = (owner: Record<string, unknown>) => {
    for (const method of RESOLVE_METHODS) {
      const real = owner[method] as AnyFunction | undefined;
      if (typeof real !== 'function') continue;
      owner[method] = async function (this: unknown, hostname: string, ...rest: unknown[]) {
        if (isLoopback(hostname)) return real.call(this, hostname, ...rest);
        throw refuse(hostname, 'DNS resolve');
      };
    }
  };
  guardCallbacks(dns as unknown as Record<string, unknown>);
  guardCallbacks(dns.Resolver.prototype as unknown as Record<string, unknown>);
  guardPromises(dns.promises as unknown as Record<string, unknown>);
  guardPromises(dns.promises.Resolver.prototype as unknown as Record<string, unknown>);

  // jsdom sends a synchronous XMLHttpRequest from a child process this guard does not reach: refuse it at open().
  if (typeof globalThis.XMLHttpRequest === 'function') {
    const realOpen = XMLHttpRequest.prototype.open as (this: XMLHttpRequest, ...args: unknown[]) => void;
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
      const [, url, isAsync] = args;
      if (args.length > 2 && isAsync === false) {
        let parsed: URL | null = null;
        try {
          parsed = new URL(String(url), globalThis.location?.href ?? 'http://localhost/');
        } catch {
          parsed = null;
        }
        if (parsed && !isLoopback(parsed.hostname)) throw refuse(`${parsed.protocol}//${parsed.host}${parsed.pathname}`, 'synchronous XMLHttpRequest');
      }
      return realOpen.apply(this, args);
    } as typeof XMLHttpRequest.prototype.open;
  }

  // fetch: refused before it reaches a socket, so the message names the whole URL (without its query).
  const realFetch = globalThis.fetch;
  if (realFetch) {
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      let url: URL | null = null;
      try {
        url = new URL(raw, globalThis.location?.href ?? 'http://localhost/');
      } catch {
        url = null;
      }
      if (url && /^(https?|wss?):$/.test(url.protocol) && !isLoopback(url.hostname)) {
        throw refuse(`${url.protocol}//${url.host}${url.pathname}`, 'fetch');
      }
      return realFetch(input, init);
    };
  }
}

function failOnAttempts(when: string) {
  const found = takeNetworkAttempts();
  if (!found.length) return;
  const lines = found.map((a) => `  - ${a.address} (${a.via}) during ${a.test}\n${a.stack.replace(/^/gm, '      ')}`);
  throw new Error(`[network guard] ${found.length} connection attempt(s) left this machine ${when}:\n${lines.join('\n')}`);
}

afterEach(() => failOnAttempts('in this test'));
afterAll(() => failOnAttempts("after this file's last test"));
