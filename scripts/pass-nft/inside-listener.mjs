// The listener inside the sandbox of the first contact (first-contact-inside.mjs opens it; README, "The first contact").
// The tool's library speaks to an address and the reads-only relay listens on a socket file, so this stands between the
// two on the sandbox's own loopback. For each request of the library it makes ONE new request to the relay: the same
// verb, the same path and the same body, byte for byte, with headers of its own and the ticket by which the relay knows
// this run's program. Nothing of the library's headers goes on. The relay's status, content type and body come back as
// they are. It judges nothing but two sizes: what a call may be is the relay's to say.
// It is a library: loading it starts nothing and reads nothing. first-contact.test.mjs tries it against a stand-in.
import http from 'node:http';
import { LIMITS, RPC_SOCKET_FILE } from './reads-relay.mjs';

/** A message's whole body, or null when it is above `most`; the rest is read and dropped. Rejects when it breaks off. */
const bodyOf = (message, most) =>
  new Promise((whole, broken) => {
    let parts = [];
    let size = 0;
    message.on('data', (part) => {
      size += part.length;
      if (size > most) parts = [];
      else parts.push(part);
    });
    message.once('end', () => whole(size > most ? null : Buffer.concat(parts)));
    message.on('error', broken).once('close', () => broken(new Error('it broke off'))); // after an end neither changes anything
  });

/**
 * Opens the listener on 127.0.0.1, on a port that the system chooses, in front of the relay's `socketFile`. `ticket`
 * goes to the relay with every request and nowhere else: it is not printed, and no error here holds it. Answers
 * { url, close }: the address for the library, and what closes the listener with its connections, resolved when both
 * are closed. (Another socket file and other `limits` are given only by first-contact.test.mjs.)
 */
export async function openInsideListener({ socketFile = RPC_SOCKET_FILE, ticket, limits = LIMITS }) {
  /** One request to the relay, on a connection of its own. Resolves with its status, its content type and its whole body. */
  const askRelay = (method, path, body) =>
    new Promise((answered, failed) => {
      // The library's own verb and path go on, so that the relay is the one that judges them. (One that cannot be
      // written into a request makes this throw, which is a failure like any other: the library's connection is cut.)
      const request = http.request({
        socketPath: socketFile, agent: false, method, path,
        headers: { host: 'relay', 'content-type': 'application/json', 'content-length': body.length, 'x-run-ticket': ticket },
      });
      request.on('error', failed);
      request.once('response', (answer) => {
        bodyOf(answer, limits.answerBytes).then((bytes) => {
          if (bytes === null) throw new Error('an answer above its size');
          answered({ status: answer.statusCode, type: answer.headers['content-type'] ?? 'application/json', bytes });
        }).catch(failed);
      });
      request.end(body);
    });

  const listener = http.createServer((request, response) => {
    response.on('error', () => {}); // a library that has gone away
    const reply = (status, type, bytes) => {
      response.writeHead(status, { 'content-type': type, 'content-length': bytes.length, connection: 'close' });
      response.end(bytes);
    };
    // The library hears nothing before the relay's answer is here whole. So an answer that breaks off or is too large
    // is no answer to it, and not half of one.
    bodyOf(request, limits.callBytes).then(async (body) => {
      if (body === null) return reply(413, 'application/json', Buffer.from('{"error":"call_too_large"}')); // nothing goes on
      const { status, type, bytes } = await askRelay(request.method, request.url, body);
      reply(status, type, bytes);
    }).catch(() => request.socket.destroy()); // the relay hung up without an answer: so does this
  });
  await new Promise((ready, failed) => listener.once('error', failed).listen(0, '127.0.0.1', ready));

  const close = () =>
    new Promise((closed) => {
      listener.close(() => closed());
      listener.closeAllConnections();
    });
  return { url: `http://127.0.0.1:${listener.address().port}`, close };
}
