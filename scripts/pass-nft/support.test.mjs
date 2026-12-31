// How the watch reads the system's table of TCP connections, tested on made-up tables; that the first check stops outside
// the sandbox; what a started process may receive; when a page is told that it is online; and what is printed of a failure
// at the door. It starts and contacts nothing.
//   node --test scripts/pass-nft/support.test.mjs
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { insideSandbox } from './record.mjs';

// support.mjs refuses to be loaded for any other rig.
Object.assign(process.env, { NOVAGIFT_PASS_NFT: '1', RIG_PORT_OFFSET: '7850' });
const { firstCheck, leavingFrom, openBrowser, pageError, pageErrorLines, reasonOf, rowsOf, wholeEnvironment } = await import('./support.mjs');

test('the first check stops outside the sandbox, before it reads any setting', { skip: insideSandbox() }, () => {
  assert.throws(firstCheck, /^Error: Check failed at this runs in the sandbox/);
});

test('a started process gets the settings over what was inherited, and an address elsewhere in either stops the start', () => {
  const here = 'http://127.0.0.1:31850';
  const elsewhere = 'https://elsewhere.test'; // a name kept for tests: nobody has it
  assert.deepEqual(wholeEnvironment({ API_URL: here, PORT: '31851' }, { PATH: '/usr/bin', PORT: '1' }), {
    PATH: '/usr/bin', PORT: '31851', API_URL: here,
  });
  assert.throws(() => wholeEnvironment({ API_URL: here }, { SOME_URL: elsewhere }), /SOME_URL https:\/\/elsewhere\.test/, 'inherited');
  assert.throws(() => wholeEnvironment({ API_URL: elsewhere }, {}), /outside this machine/, 'set');
  // Only what the process really gets counts: the setting takes the place of the inherited one.
  assert.doesNotThrow(() => wholeEnvironment({ API_URL: here }, { API_URL: elsewhere }));
});

test('a page is told that it is online before a proof gets it, and again at each new address', async () => {
  const sent = [];
  const main = {};
  const page = Object.assign(new EventEmitter(), { mainFrame: () => main });
  const context = Object.assign(new EventEmitter(), {
    route: async () => {},
    newCDPSession: async () => ({ send: async (...call) => void sent.push(call) }),
    newPage: async () => {
      context.emit('page', page); // the browser says so before the proof has it
      return page;
    },
  });
  const { browser } = await openBrowser({ launch: async () => ({ newContext: async () => context }) });
  const proofs = await browser.newContext();
  assert.equal(await proofs.newPage(), page);
  const call = ['Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: 1e9, uploadThroughput: 1e9 }];
  assert.deepEqual(sent, [call], 'once');
  page.emit('framenavigated', {}); // a frame inside the page
  assert.deepEqual(sent, [call]);
  page.emit('framenavigated', main);
  assert.deepEqual(sent, [call, call]);
});

test('of a failure at the door only the kind and the place are printed, never the address in it', () => {
  const error = new Error('page.goto: failed at http://127.0.0.1:33023/door#private');
  error.stack = 'Error: page.goto\n    at ready (file:///somewhere/scripts/pass-nft/door.mjs:12:3)';
  assert.equal(reasonOf(error), 'Error [door.mjs:12]');
});

const HEAD = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode';
const row = (here, there, state = '01', inode = '4242') =>
  `   0: ${here} ${there} ${state} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1 0000000000000000 20 4 30 10 -1`;
const table = (...rows) => rowsOf([HEAD, ...rows, ''].join('\n'));

const HERE = '0100007F'; // 127.0.0.1
const OUTSIDE = '05000A0A'; // 10.10.0.5
const API = '7C6A'; // port 31850
const NOWHERE = '00000000:0000';

test('of a page\'s script error only fixed words and plain file names are kept', () => {
  const web = 'http://127.0.0.1:33023';
  const error = Object.assign(new TypeError('Cannot read properties of undefined (reading \'owner\')'), {
    stack: [
      'TypeError: Cannot read properties of undefined',
      `    at render (${web}/src/pages/tickets/pass/PassDialog.tsx?t=1766900000000:150:12)`,
      `    at commit (${web}/node_modules/react/index.js?v=0a1b2c3d:8841:5)`,
      `    at other (${web}/node_modules/.vite/deps/chunk-RLJ2RCJQ.js?v=0a1b2c3d:12:5)`, // no file of this checkout
    ].join('\n'),
  });
  assert.deepEqual(pageError(error, `${web}/passes`, 'check 05'), {
    name: 'TypeError',
    places: ['src/pages/tickets/pass/PassDialog.tsx:150', 'node_modules/react/index.js:8841'],
    on: '/passes',
    during: 'check 05',
    what: 'a property of nothing was read',
  });
  assert.deepEqual(pageErrorLines([pageError(error, `${web}/passes`, 'check 05')], 'door phone 2'), [
    'TypeError at src/pages/tickets/pass/PassDialog.tsx:150 on /passes in door phone 2 during "check 05"',
  ]);
});

test('whatever a page puts into an error or its own address, none of it is kept', () => {
  const key = 'S'.padEnd(56, 'A7'); // has the length of a wallet's secret; made up
  const code = 'NGT1-somebody'; // made up
  const made = Object.assign(new Error(`the wallet ${key} of ${code} could not sign`), {
    name: `Leak ${key}`,
    stack: [
      `Leak: ${key}`,
      `    at one (http://127.0.0.1:33023/src/${key}.ts:3:1)`, // a long run of letters and digits
      `    at two (http://127.0.0.1:33023/src/pages/${code} guest.ts:4:1)`, // not a plain name
      `    at three (http://127.0.0.1:33023/src/notes/${code}.txt:5:1)`, // not a source file
      '    at four (http://127.0.0.1:33023/elsewhere/src.ts:6:1)', // not under src/ or node_modules/
      `    at five (http://127.0.0.1:33023/src/${code}.ts:4:1)`, // a code in the full shape of a source file: no such file
      `    at six (http://127.0.0.1:33023/src/pages/${code}_x-1.tsx:7:1)`, // hyphens and underscores, as entry codes have
      `    at seven (http://127.0.0.1:33023/src/${code}/../api/ticketNft.ts:8:1)`, // climbs to a file that exists
      `    at eight (http://127.0.0.1:33023/src/api/./${code}/../ticketNft.ts:9:1)`, // the same with a "." part
    ].join('\n'),
  });
  assert.deepEqual(
    pageError({ stack: '    at here (http://127.0.0.1:33023/src/api/ticketNft.ts:8:1)' }, 'about:blank', 'x').places,
    ['src/api/ticketNft.ts:8'],
    'the file that "seven" and "eight" climb to exists and is kept under its own plain name'
  );
  // Even if every name were taken for a file, the shape, the rule against "." and ".." parts and the long-run rule
  // still hold: "seven" and "eight" stay out although the file they climb to exists. The code in a file's plain shape is
  // what only the look into the checkout keeps out.
  assert.deepEqual(pageError(made, 'about:blank', 'x', () => true).places, [`src/${code}.ts:4`, `src/pages/${code}_x-1.tsx:7`]);
  const kept = pageError(made, `http://127.0.0.1:33023/door/${code}?setup=${key}#${key}`, 'the admission at the door');
  assert.deepEqual(kept, { name: 'another kind', places: [], on: 'another page', during: 'the admission at the door' });
  for (const text of [JSON.stringify(kept), ...pageErrorLines([kept], 'door phone 1')]) {
    assert.ok(!text.includes(key) && !text.includes(code) && !text.includes('somebody'), text);
  }
  // The empty page of a new tab, and an error that is no Error at all.
  // As the browser gave it on 28 Dec 2026: a name, a message and a stack that names no file. It is an object made here
  // and not an error thrown here, whose stack would name this test file.
  const refused = {
    name: 'SecurityError',
    message: 'Failed to read the \'localStorage\' property from \'Window\': Access is denied for this document.',
    stack: 'SecurityError: Failed to read the \'localStorage\' property from \'Window\': Access is denied for this document.\n    at <anonymous>:2:11',
  };
  assert.deepEqual(pageError(refused, 'about:blank', 'before its first check'), {
    name: 'SecurityError', places: [], on: 'blank', during: 'before its first check', what: 'storage is refused for this document',
  });
  assert.deepEqual(pageError(undefined, 'not an address', 'x'), { name: 'Error', places: [], on: 'another page', during: 'x' });
});

test('only connections that leave this machine are reported, in both tables', () => {
  assert.deepEqual(leavingFrom(table(row(`${HERE}:C350`, `${HERE}:${API}`))), []);
  const [left] = leavingFrom(table(row(`${HERE}:C350`, `${HERE}:${API}`), row(`${OUTSIDE}:C351`, '08080808:01BB', '02', '77')));
  assert.equal(left.there.text, '8.8.8.8:443');
  assert.equal(left.inode, '77');

  const sixth = (last) => `${'0'.repeat(24)}${last}`;
  assert.deepEqual(leavingFrom(table(row(`${sixth('01000000')}:C350`, `${sixth('01000000')}:${API}`))), [], '::1');
  const mapped = '0000000000000000FFFF0000';
  assert.deepEqual(leavingFrom(table(row(`${mapped}${HERE}:C350`, `${mapped}${HERE}:${API}`))), [], '127.0.0.1 inside IPv6');
  assert.equal(leavingFrom(table(row(`${mapped}${OUTSIDE}:C350`, `${mapped}08080808:0050`))).length, 1);
  assert.equal(leavingFrom(table(row(`${sixth('01000000')}:C350`, 'B80D0120000000000000000001000000:01BB'))).length, 1, 'a public IPv6 address');
});

test('a listener and a connection nobody has any more are not reported', () => {
  assert.deepEqual(leavingFrom(table(row(`${HERE}:${API}`, NOWHERE, '0A'), row(`${OUTSIDE}:C351`, '08080808:01BB', '06', '0'))), []);
});

test('the self-check shows exactly one connection, and neither its other end nor any other', () => {
  const all = table(
    row(`${HERE}:C350`, `${HERE}:${API}`, '01', '11'), // the one that is shown
    row(`${HERE}:${API}`, `${HERE}:C350`, '01', '12'), // its other end, in the API
    row(`${HERE}:C351`, `${HERE}:${API}`, '01', '13'), // another one to the same port
  );
  assert.deepEqual(leavingFrom(all), []);
  const shown = leavingFrom(all, { here: 0xc350, there: 31850 });
  assert.deepEqual(shown.map(({ inode, there }) => [inode, there.text]), [['11', '127.0.0.1:31850']]);
});
