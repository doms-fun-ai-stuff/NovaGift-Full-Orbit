import { Agent, createServer, type RequestListener } from 'node:http';
import request from 'supertest';
import { afterAll, beforeAll } from 'vitest';

/**
 * One server for a whole test file and at most a hundred connections to it, used again and again: a crowd of a thousand
 * guests then leaves a hundred ports behind, where a connection for each request left ten thousand.
 */
export function keptServer(app: RequestListener) {
  const server = createServer(app);
  server.keepAliveTimeout = 0; // none: a connection is never closed on a request that is just being sent on it
  const agent = new Agent({ keepAlive: true, maxSockets: 100 });
  beforeAll(() => new Promise<void>((ready) => { server.listen(0, '127.0.0.1', ready); }));
  afterAll(() => new Promise((closed) => { agent.destroy(); server.close(closed); server.closeAllConnections(); }));
  const by = (method: 'get' | 'post' | 'head') => (path: string) => request(server)[method](path).agent(agent);
  return { get: by('get'), post: by('post'), head: by('head') };
}
