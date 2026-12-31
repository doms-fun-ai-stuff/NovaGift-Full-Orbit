// Request paths in the rig's log lines, redacted the way the Docker gateway's access log is
// (docker/nginx.conf): no query string ("?..." shows there was one), and every path segment that
// is not a fixed route word (docker/nginx-route-words.map, the same list) becomes ":param". So when
// the API cannot be reached, Vite's "http proxy error: /api/qr/<code>" becomes
// "http proxy error: /api/qr/:param" in .rig/logs/<mode>-<offset>/web.log and in the terminal.
// Only paths under /api, /auth, /hooks, /qr-claim and /claim-pass are touched.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './config.mjs';

export const ROUTE_WORDS = new Set(
  readFileSync(join(ROOT, 'docker', 'nginx-route-words.map'), 'utf8')
    .split('\n')
    .map((line) => line.match(/^([a-z0-9-]+)\s+\//)?.[1])
    .filter(Boolean),
);

/** "/api/qr/ABC123?code=X" -> "/api/qr/:param?...". */
export function redactPath(path) {
  const cut = path.search(/[?#]/);
  const bare = cut === -1 ? path : path.slice(0, cut);
  const segments = bare.split('/').map((segment, i) => (i === 0 || segment === '' || ROUTE_WORDS.has(segment) ? segment : ':param'));
  return segments.join('/') + (cut === -1 ? '' : '?...');
}

const REQUEST_PATH = /((?:https?|wss?):\/\/[^\s/"'<>]+)?(\/(?:api|auth|hooks|qr-claim|claim-pass)(?=[/?#\s"'<>,)]|$)[^\s"'<>]*)/g;

/** One log line with every request path in it redacted. */
export const redactLine = (line) => line.replace(REQUEST_PATH, (_match, origin = '', path) => origin + redactPath(path));
