// Loaded before tsx in the local sim's three server processes only.
import { subscribe } from 'node:diagnostics_channel';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { urlToHttpOptions } from 'node:url';

const header = 'x-novagift-sender';

function install() {
  const sender = new URL(import.meta.url).searchParams.get('sender');
  if (process.env.RIG_MODE !== 'sim' || !['api', 'worker', 'scheduler'].includes(sender)) return;
  const sim = new URL(process.env.HORIZON_URL);
  if (sim.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(sim.hostname)) return;

  // Node's fetch uses undici. Mark each outgoing request at creation, when
  // its actual origin is known, without copying a Request or its body.
  subscribe('undici:request:create', ({ request }) => {
    try {
      if (request.origin === sim.origin) request.addHeader(header, sender);
    } catch { /* Attribution is optional. */ }
  });

  // http.get ends the request internally. Supply headers before calling either
  // entry point, preserving both (url[, options], cb) and (options, cb).
  for (const method of ['request', 'get']) {
    const original = http[method];
    http[method] = function (...args) {
      try {
        const [first] = args;
        const url = typeof first === 'string' || first instanceof URL;
        const index = url ? 1 : 0;
        const options = typeof args[index] === 'object' ? args[index] : {};
        const target = url ? { ...urlToHttpOptions(new URL(first)), ...options } : options;
        const host = target.hostname || target.host || 'localhost';
        if (!target.socketPath && (target.protocol ?? 'http:') === sim.protocol &&
            host === sim.hostname.replace(/^\[|\]$/g, '') && String(target.port ?? 80) === (sim.port || '80')) {
          const headers = Array.isArray(options.headers)
            ? [...options.headers, header, sender]
            : { ...options.headers, [header]: sender };
          if (typeof args[index] === 'function') args.splice(index, 0, { headers });
          else args[index] = { ...options, headers };
        }
      } catch { /* Pass the original arguments through. */ }
      return original.apply(this, args);
    };
  }
  syncBuiltinESMExports();
}

try { install(); } catch { /* No diagnostics failure should prevent startup. */ }
