// The network guard (src/test/networkGuard.ts, loaded first for every unit test)
// refuses connections that leave this machine and names the address. Every attempt
// below is refused before a packet is sent; each test first checks the guard is in
// place, so a missing guard fails here instead of reaching the network.
import { spawn } from 'node:child_process';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import http, { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import net from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { isLoopback, networkGuardInstalled, takeNetworkAttempts } from './networkGuard';

const PUBLIC_HOST = 'horizon-testnet.stellar.org';
/** This machine's own non-loopback IPv4 address (a request to it stays on the machine), if it has one. */
const OWN_IP = Object.values(os.networkInterfaces()).flat().find((a) => a && !a.internal && a.family === 'IPv4')?.address;
/** The loopback address /etc/hosts gives this machine's host name, if it gives one. */
const HOSTNAME_ADDRESS = (() => {
  try {
    const line = readFileSync('/etc/hosts', 'utf8').split('\n').find((l) => l.split(/\s+/).slice(1).some((n) => n.toLowerCase() === os.hostname().toLowerCase()));
    const address = line?.split(/\s+/)[0];
    return address && /^127\./.test(address) ? address : undefined;
  } catch {
    return undefined;
  }
})();

function installed() {
  expect(networkGuardInstalled(), 'the network guard is not installed: check setupFiles in vitest.config.ts').toBe(true);
}

describe('network guard', () => {
  it('tells loopback from everything else', () => {
    for (const host of ['localhost', '127.0.0.1', '127.1.2.3', '::1', '[::1]', 'app.localhost']) expect(isLoopback(host), host).toBe(true);
    for (const host of [PUBLIC_HOST, '10.0.0.1', '192.168.1.10', 'localhost.example.com', '128.0.0.1']) expect(isLoopback(host), host).toBe(false);
  });

  it('refuses fetch to a public host and names the address', async () => {
    installed();
    await expect(fetch(`https://${PUBLIC_HOST}/accounts/GABC`)).rejects.toThrow(`a unit test tried to reach https://${PUBLIC_HOST}/accounts/GABC (fetch)`);
    expect(takeNetworkAttempts().map((a) => a.address)).toEqual([`https://${PUBLIC_HOST}/accounts/GABC`]);
  });

  it('refuses a raw socket (what http, https, XMLHttpRequest and WebSocket use) before any DNS lookup', async () => {
    installed();
    const error = await new Promise<Error>((resolve) => net.connect(443, PUBLIC_HOST).on('error', resolve));
    expect(error.message).toContain(`a unit test tried to reach ${PUBLIC_HOST}:443 (socket connect)`);
    expect(takeNetworkAttempts().map((a) => a.via)).toEqual(['socket connect']);
  });

  it.skipIf(!OWN_IP)('refuses an http request to an address that needs no DNS lookup', async () => {
    installed();
    // This machine's own network address is not loopback, but a request to it stays here: if the
    // guard let it through, it would only meet a closed local port (ECONNREFUSED).
    const error = await new Promise<Error>((resolve) => http.get(`http://${OWN_IP}:9/x`).on('error', resolve));
    expect(error.message).toContain(`a unit test tried to reach ${OWN_IP}:9 (socket connect)`);
    expect(takeNetworkAttempts().map((a) => a.address)).toEqual([`${OWN_IP}:9`]);
  });

  it('refuses DNS queries through dns.Resolver and dns.resolve* before any packet is sent', async () => {
    installed();
    // A stand-in DNS server on loopback records any query that gets out.
    const fake = dgram.createSocket('udp4');
    const queries: number[] = [];
    fake.on('message', (packet) => queries.push(packet.length));
    await new Promise<void>((resolve) => fake.bind(0, '127.0.0.1', resolve));
    const server = `127.0.0.1:${fake.address().port}`;
    const saved = dns.getServers();
    try {
      const resolver = new dns.Resolver({ timeout: 500, tries: 1 });
      resolver.setServers([server]);
      const viaResolver = await new Promise<Error | null>((resolve) => resolver.resolve4(PUBLIC_HOST, (e) => resolve(e)));
      expect(viaResolver?.message).toContain(`a unit test tried to reach ${PUBLIC_HOST} (DNS resolve)`);
      const promises = new dns.promises.Resolver({ timeout: 500, tries: 1 });
      promises.setServers([server]);
      await expect(promises.resolve4(PUBLIC_HOST)).rejects.toThrow('(DNS resolve)');
      dns.setServers([server]);
      await expect(dns.promises.resolve4(PUBLIC_HOST)).rejects.toThrow('(DNS resolve)');
      const viaModule = await new Promise<Error | null>((resolve) => dns.resolveTxt(PUBLIC_HOST, (e) => resolve(e)));
      expect(viaModule?.message).toContain('(DNS resolve)');
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(queries, 'a DNS query left the process').toEqual([]);
    } finally {
      dns.setServers(saved);
      fake.close();
    }
    expect(takeNetworkAttempts().map((a) => a.via)).toEqual(['DNS resolve', 'DNS resolve', 'DNS resolve', 'DNS resolve']);
  });

  it.skipIf(!OWN_IP)('refuses a synchronous jsdom XMLHttpRequest (jsdom sends it from a child process)', async () => {
    installed();
    // The stand-in server runs in its own process: a synchronous request blocks this one.
    const script = "const s=require('http').createServer((q,r)=>{console.log('reached '+q.url);r.end('ok')});s.listen(0,process.argv[1],()=>console.log('port '+s.address().port));";
    const server = spawn(process.execPath, ['-e', script, OWN_IP!], { stdio: ['ignore', 'pipe', 'ignore'] });
    let output = '';
    server.stdout.on('data', (chunk) => (output += chunk));
    try {
      for (let i = 0; i < 100 && !/port \d+/.test(output); i += 1) await new Promise((resolve) => setTimeout(resolve, 50));
      const port = output.match(/port (\d+)/)?.[1];
      const request = new XMLHttpRequest();
      let thrown: unknown = null;
      try {
        request.open('GET', `http://${OWN_IP}:${port}/sync`, false);
        request.send();
      } catch (error) {
        thrown = error;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(output.includes('reached'), 'the synchronous request reached the server').toBe(false);
      expect(String(thrown)).toMatch(/network guard/);
    } finally {
      server.kill();
    }
    expect(takeNetworkAttempts().map((a) => a.via)).toEqual(['synchronous XMLHttpRequest']);
  });

  it('lets a test reach this machine as 0.0.0.0 and by its own host name', async () => {
    installed();
    const server = createServer((_req, res) => res.end('ok'));
    const bind = HOSTNAME_ADDRESS ?? '127.0.0.1';
    await new Promise<void>((resolve) => server.listen(0, bind, resolve));
    try {
      const { port } = server.address() as AddressInfo;
      if (bind === '127.0.0.1') expect(await (await fetch(`http://0.0.0.0:${port}/`)).text()).toBe('ok');
      if (HOSTNAME_ADDRESS) expect(await (await fetch(`http://${os.hostname()}:${port}/`)).text()).toBe('ok');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    const zero = createServer((_req, res) => res.end('ok'));
    await new Promise<void>((resolve) => zero.listen(0, '127.0.0.1', resolve));
    try {
      expect(await (await fetch(`http://0.0.0.0:${(zero.address() as AddressInfo).port}/`)).text()).toBe('ok');
    } finally {
      await new Promise((resolve) => zero.close(resolve));
    }
    expect(takeNetworkAttempts()).toEqual([]);
  });

  it('refuses jsdom XMLHttpRequest to a public host', async () => {
    installed();
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {}); // jsdom reports the failed request on the console
    const outcome = await new Promise<string>((resolve) => {
      const request = new XMLHttpRequest();
      request.onload = () => resolve('loaded');
      request.onerror = () => resolve('error');
      request.open('GET', `https://${PUBLIC_HOST}/`);
      request.send();
    });
    quiet.mockRestore();
    expect(outcome).toBe('error');
    // jsdom resolves the name first, so the refusal can come from the DNS lookup or the socket.
    const attempts = takeNetworkAttempts();
    expect(attempts.length).toBeGreaterThan(0);
    expect(attempts.every((a) => a.address.startsWith(PUBLIC_HOST))).toBe(true);
  });

  it('refuses a DNS lookup of a public name', async () => {
    installed();
    const error = await new Promise<Error | null>((resolve) => dns.lookup(PUBLIC_HOST, (e) => resolve(e)));
    expect(error?.message).toContain(`a unit test tried to reach ${PUBLIC_HOST} (DNS lookup)`);
    await expect(dns.promises.lookup(PUBLIC_HOST)).rejects.toThrow('(DNS lookup)');
    expect(takeNetworkAttempts()).toHaveLength(2);
  });

  it('lets a test talk to its own server on loopback', async () => {
    installed();
    const server = createServer((_req, res) => res.end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/`);
      expect(await res.text()).toBe('ok');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
    expect(takeNetworkAttempts()).toEqual([]);
  });
});
