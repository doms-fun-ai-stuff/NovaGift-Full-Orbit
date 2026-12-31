// The loopback gate: the one way out for the browser of demo-clicks.mjs. It is a small forward proxy on this computer.
// Chromium is started with it as its only proxy, for this computer's own addresses too, so whatever a page, a redirect,
// a WebSocket or a link in an email asks for arrives here first. The gate passes on what goes to this computer at one of
// the demo's ports, and refuses everything else.
//
// The address is judged as the browser wrote it, and no name is ever looked up: what passes is connected to as 127.0.0.1
// or ::1. The gate counts what it passed and refused. It keeps no address, path, header or body, and prints nothing.
//
// It can be given a list of known names (`knownNames`), which the journey does on Stellar Testnet only. Then it also counts
// how often it refused each name of that list, and all other hosts outside this computer together. A host that is not on the
// list is compared with it and forgotten: it is not kept, printed or answered. The list lets nothing through.
//
// It does not look into what it passes on, and it is no sandbox: it sees what Chromium sends to its proxy. The switches
// in GATE_BROWSER_ARGS are there to close the ways past a proxy, and they are the browser's own obedience. What holds a
// browser that does not obey is around it: it runs in a network of its own, with the gate's socket file as its one way out
// (gate-bridge.mjs).
import http from 'node:http';
import net from 'node:net';

/** For `bypass` of Playwright's proxy option: this computer's own addresses go through the gate as well. */
export const GATE_PROXY_BYPASS = '<-loopback>';

/** Chromium's switches against the ways past a proxy. The proxy itself is given with Playwright's `proxy` option. */
export const GATE_BROWSER_ARGS = Object.freeze([
  // The browser looks up no name by itself, so nothing can be told to a name server or connected to by name.
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost',
  // No HTTP over UDP, which an HTTP proxy cannot carry.
  '--disable-quic',
  // No UDP of a page's WebRTC past the proxy. In both spellings, because Chromium ignores a switch it does not know.
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  '--webrtc-ip-handling-policy=disable_non_proxied_udp',
  // No looking up the names of a page's links before anybody presses them.
  '--dns-prefetch-disable',
]);

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);
const PORT = /^[1-9]\d{0,4}$/;
/** A host, in brackets if it is an IPv6 address, then perhaps ":" and a port. A user name before the host does not fit. */
const HOST_AND_PORT = /^(\[[^\]]*\]|[^:@[\]]*)(?::([^:]*))?$/;
/** "http://", the host and port, then perhaps a path or a query. */
const HTTP_ADDRESS = /^http:\/\/([^/?#\\]*)([/?][^#]*)?$/i;

/** Headers that are between a browser and its proxy only. */
const PROXY_HEADERS = ['proxy-connection', 'proxy-authorization', 'proxy-authenticate'];
/** With the headers that speak of one connection only. The browser's and the demo's are two, each with its own. */
const HOP_HEADERS = [...PROXY_HEADERS, 'connection', 'keep-alive'];

// ---------------------------------------------------------------- rules, without a socket

/**
 * Where a request may go: { host, port }, or { refused } with the reason. The host must be 127.0.0.1 or localhost,
 * written just so, and the port one of `ports`. A port that is no number from 1 to 65535 is malformed, whatever the host.
 * @param {string} hostText
 * @param {string} portText
 * @param {Iterable<number>} ports
 * @returns {{ host: '127.0.0.1', port: number } | { refused: 'outside' | 'otherPort' | 'malformed' }}
 */
export function gateDestination(hostText, portText, ports) {
  const port = typeof portText === 'string' && PORT.test(portText) ? Number(portText) : 0;
  if (typeof hostText !== 'string' || port < 1 || port > 65_535) return { refused: 'malformed' };
  if (!LOOPBACK.has(hostText.toLowerCase())) return { refused: 'outside' };
  return new Set(ports).has(port) ? { host: '127.0.0.1', port } : { refused: 'otherPort' };
}

/** Judges "host:port". The text is not made into a URL first, because that would turn 127.1 into 127.0.0.1. */
function judgeHostAndPort(text, ports, portIfNone) {
  const parts = HOST_AND_PORT.exec(text);
  return parts ? gateDestination(parts[1], parts[2] ?? portIfNone, ports) : { refused: 'malformed' };
}

/** Judges a whole http:// address, which is how a browser asks its proxy for a page. Answers the path to ask for as well. */
function judgeAddress(text, ports) {
  const parts = HTTP_ADDRESS.exec(text);
  if (!parts) return { refused: 'malformed' };
  const rest = parts[2] ?? '/';
  return { ...judgeHostAndPort(parts[1], ports, '80'), path: rest.startsWith('/') ? rest : `/${rest}` };
}

/** The host that "host:port" or a whole http:// address names, in small letters. Only to be compared with the known names. */
const hostIn = (asked) => HOST_AND_PORT.exec(HTTP_ADDRESS.exec(asked)?.[1] ?? asked)?.[1].toLowerCase();

/** Node's list of name, value, name, value, without the headers of these names. */
const without = (rawHeaders, names) =>
  rawHeaders.filter((_, index) => !names.includes(rawHeaders[index - (index % 2)].toLowerCase()));

const ignore = () => {};

/** Answers a caller on its bare connection and ends the connection. */
function turnAway(socket, status) {
  socket.write(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
  socket.destroySoon();
}

// ---------------------------------------------------------------- the gate

/**
 * Opens the gate. With `socketFile` it listens on a new socket file at that path and on no port, and who can open the file
 * is a matter of the folder it is in. Without, it listens on 127.0.0.1 at a port that the system chooses, and `server` is
 * its address for Playwright's proxy option. `close` ends every connection too, and may be called again. `connect` is there
 * for the tests, which count its calls.
 *
 * With `knownNames`, whole host names in small letters, `counts()` also has refusedOutside: `byName`, how often each of them
 * was refused, and `others`, how often any other host outside this computer was. Together they are `refused.outside`.
 * @param {{ ports: Iterable<number>, socketFile?: string, knownNames?: Iterable<string>, connect?: typeof net.connect }} options
 */
export async function startLoopbackGate({ ports, socketFile, knownNames, connect = net.connect }) {
  const allowed = new Set(ports);
  if (!allowed.size || ![...allowed].every((port) => Number.isInteger(port) && port >= 1 && port <= 65_535)) {
    throw new TypeError('The gate needs the ports of the demo, as whole numbers from 1 to 65535.');
  }
  const refusals = { outside: 0, otherPort: 0, malformed: 0 };
  const known = knownNames && new Map([...knownNames].map((name) => [name, 0]));
  let others = 0;
  let passed = 0;
  let closed = null;

  /** Counts a refusal. With known names, one that would have led outside is counted once more: under its name, or with the others. */
  const refuse = (refused, asked) => {
    refusals[refused] += 1;
    if (!known || refused !== 'outside') return;
    const name = hostIn(asked);
    if (known.has(name)) known.set(name, known.get(name) + 1);
    else others += 1;
  };

  /** Every open connection, of the browser and to the demo. An error of one ends it and is told to nobody. */
  const sockets = new Set();
  const hold = (socket) => {
    sockets.add(socket);
    socket.on('error', ignore);
    socket.once('close', () => sockets.delete(socket));
    if (closed) socket.destroy();
    return socket;
  };

  /** Connects to a port of this computer. A server that listens as "localhost" may be on ::1 only, so that is tried next. */
  const dial = (port, answer, host = '127.0.0.1') => {
    const onward = hold(connect({ host, port, noDelay: true }));
    const failed = (error) => {
      if (host === '127.0.0.1' && error.code === 'ECONNREFUSED') dial(port, answer, '::1');
      else answer(error);
    };
    onward.once('error', failed);
    onward.once('connect', () => {
      onward.off('error', failed);
      answer(null, onward);
    });
  };

  /** Joins a caller to a port, both ways. `told` is written to the caller first, and `first` to the port. */
  const join = (socket, port, told, first) => {
    dial(port, (error, onward) => {
      if (error) return turnAway(socket, '502 Bad Gateway');
      if (socket.destroyed) return onward.destroy();
      if (told.length) socket.write(told);
      if (first.length) onward.write(first);
      for (const [from, to] of [[socket, onward], [onward, socket]]) {
        from.pipe(to);
        from.once('close', () => to.destroySoon()); // what was already read of `from` still arrives
      }
    });
  };

  const server = http.createServer();
  server.on('connection', hold);

  // https:// and WebSockets: the browser asks for a connection to "host:port" and speaks through it by itself.
  server.on('connect', (request, socket, head) => {
    const { refused, port } = judgeHostAndPort(request.url, allowed);
    if (refused) {
      refuse(refused, request.url);
      return turnAway(socket, '403 Forbidden');
    }
    passed += 1;
    join(socket, port, 'HTTP/1.1 200 Connection Established\r\n\r\n', head);
  });

  // http://: the gate makes the request itself. A redirect goes back as it is, and where it leads is judged when the
  // browser asks for that.
  server.on('request', (request, response) => {
    const { refused, port, path } = judgeAddress(request.url, allowed);
    if (refused) {
      refuse(refused, request.url);
      response.writeHead(refused === 'malformed' ? 400 : 403, { 'content-length': 0, connection: 'close' }).end();
      return;
    }
    passed += 1;
    response.sendDate = false; // the demo's own Date header, or none
    const onward = http.request({
      host: '127.0.0.1',
      port,
      method: request.method,
      path,
      headers: [...without(request.rawHeaders, HOP_HEADERS), 'Connection', 'close'], // one connection to the demo for each request
      // Without an `agent`: Node uses this function only when none is given, not even `agent: false`.
      createConnection: (_options, made) => {
        dial(port, made);
      },
    });
    onward.on('response', (answer) => {
      response.writeHead(answer.statusCode, answer.statusMessage, without(answer.rawHeaders, HOP_HEADERS));
      response.flushHeaders(); // an answer whose body comes later is not kept waiting for it
      answer.on('error', () => response.destroy());
      answer.pipe(response);
    });
    onward.on('error', () => {
      if (response.headersSent || response.destroyed) response.destroy();
      else response.writeHead(502, { 'content-length': 0, connection: 'close' }).end();
    });
    response.on('close', () => onward.destroy());
    request.pipe(onward);
  });

  // Chromium opens a WebSocket with CONNECT. This is for a caller that asks for one as for a page.
  server.on('upgrade', (request, socket, head) => {
    const { refused, port, path } = judgeAddress(request.url, allowed);
    if (refused) {
      refuse(refused, request.url);
      return turnAway(socket, refused === 'malformed' ? '400 Bad Request' : '403 Forbidden');
    }
    passed += 1;
    const headers = without(request.rawHeaders, PROXY_HEADERS);
    const lines = headers.map((text, index) => (index % 2 ? `${text}\r\n` : `${text}: `)).join('');
    const asked = Buffer.from(`${request.method} ${path} HTTP/1.1\r\n${lines}\r\n`, 'latin1');
    join(socket, port, '', Buffer.concat([asked, head]));
  });

  // What Node cannot read as HTTP is refused. A caller that hung up or was too slow only loses its connection.
  server.on('clientError', (error, socket) => {
    if (!/^HPE_(?!INVALID_EOF_STATE)/.test(error.code)) return socket.destroy();
    refusals.malformed += 1;
    turnAway(socket, '400 Bad Request');
  });

  await new Promise((ready, failed) => {
    server.on('error', failed); // it stays, so that an error after the start is thrown at nobody
    server.listen(socketFile ? { path: socketFile } : { port: 0, host: '127.0.0.1' }, ready);
  });

  return {
    server: socketFile ? null : `http://127.0.0.1:${server.address().port}`,
    counts: () => ({
      passed,
      refused: { ...refusals },
      ...(known ? { refusedOutside: { byName: Object.fromEntries(known), others } } : {}),
    }),
    close() {
      closed ??= new Promise((done) => {
        server.close(() => done());
        for (const socket of sockets) socket.destroy();
      });
      return closed;
    },
  };
}
