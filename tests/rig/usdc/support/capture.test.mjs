// node --import tsx --test tests/rig/usdc/support/capture.test.mjs   (npm run test:usdc:support)
// The recorder's safety (tests/rig/support/capture-safety.mjs and capture-folder.mjs): what is found in a page's text and in
// a finished folder, that the part which runs inside the page needs nothing from outside, and that what it finds is named by
// its kind and never by its value. No browser, no rig and no network: the page is a jsdom document, and what jsdom lacks of a
// browser (constructed style sheets, checkVisibility) is stood in for below.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { Account, Asset, Keypair, Networks, Operation, TransactionBuilder } from '@stellar/stellar-sdk';
import { ROOT } from '../../../../scripts/rig/lib/config.mjs';
import { INDEX, OUTCOME, PAGE, PICTURE_NAME, SIMULATED, RUN_MARK, captureFolderProblem, captureFolderProblems, dropUnfinished, indexPage, keepable, prepareCaptureFolder, showsQr, textProblems } from '../../support/capture-folder.mjs';
import { HIDDEN, HIDING_STYLE, hideAndNameLedger, hideAndWatch, hideAndWatchOptions, whatShows } from '../../support/capture-safety.mjs';
import { onTestnet, simulated } from '../../support/judge-variant.ts';

const { PNG } = createRequire(import.meta.url)('pngjs');
const QRCode = createRequire(import.meta.url)('qrcode');
const CODE = 'K7MNP4QX';
/** A made-up sign-in token, put together here so that this file holds no string in the shape of a secret. */
const TOKEN = ['{"alg":"HS256"}', '{"sub":"test-only"}', 'signature-test-only'].map((part) => Buffer.from(part).toString('base64url')).join('.');
/** The secret of an event's invitation, in the shape the server gives it (server/src/lib/tickets/credentials.ts). */
const INVITE = Buffer.alloc(32, 7).toString('base64url');

test('a ticket code is found whole, in small letters, with spaces, and in pieces; the memo, an address and a hash are not', () => {
  const account = Keypair.random().publicKey();
  const harmless = ['Tickets (2)', 'QR-001', 'NG-ABCDEFGHJK', account, 'ab'.repeat(32), '6 XLM still needed'];
  assert.deepEqual(whatShows(harmless, [CODE]), []);
  for (const shown of [[CODE], ['Ticket ' + CODE + ' sent'], ['k7mnp4qx'], ['K7MN P4QX'], ['K7MN-P4QX'], ['K7M', 'NP4', 'QX']]) {
    assert.deepEqual(whatShows([...harmless, ...shown], [CODE]), ['a ticket code'], shown.join('|'));
  }
  assert.deepEqual(whatShows([CODE], []), [], 'without the run\'s codes only the forms are known');
});

test('a secret key, a sign-in token and a claim link are found by their form, whoever\'s they are, and never repeated', () => {
  const secret = Keypair.random().secret();
  for (const [text, kind] of [
    [`key ${secret}`, 'a secret key'],
    [TOKEN, 'a sign-in token'],
    ['http://localhost:24010/qr-claim?code=ABCDEFGH', 'a claim link'],
    ['open /claim-pass/0123456789abcdef now', 'a claim link'],
    ['?token=0123456789', 'a claim link'],
    [`https://nova.example/ticket?event=cmq1x2y3z#${INVITE}`, 'an event ticket or door link'],
    [`open /ticket#${INVITE} now`, 'an event ticket or door link'],
    [`http://localhost:24010/door#${INVITE}`, 'an event ticket or door link'],
  ]) {
    const kinds = whatShows([text]);
    assert.deepEqual(kinds, [kind], kind);
    assert.ok(!kinds.join().includes(text.slice(4, 12)));
  }
  // Pages of the event line whose address holds no secret.
  assert.deepEqual(whatShows(['/ticket', '/ticket?event=cmq1x2y3z', '/tickets/cmq1x2y3z#guests', '/door', 'Next door #1, ticket #123456']), []);
  // In pieces, or glued to a word: the checksum tells a key from any other capitals.
  assert.deepEqual(whatShows([secret.slice(0, 20), secret.slice(20)]), ['a secret key']);
  assert.deepEqual(whatShows([`A${secret}`]), ['a secret key']);
  assert.deepEqual(whatShows(['S' + 'A'.repeat(20), 'B'.repeat(35)]), []);
});

/** A page as the recorder sees it: the script that runs before the page's own, and a stand-in for what jsdom lacks. */
function open(body, { url = 'http://127.0.0.1:24010/studio', style = true, firstPaint = 40, options = hideAndWatchOptions } = {}) {
  const { window } = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const { document } = window;
  window.CSSStyleSheet = class {
    replaceSync(css) {
      this.css = css;
      this.cssRules = css.split('}').filter((rule) => rule.trim());
    }
  };
  document.adoptedStyleSheets = [];
  let at = 1;
  window.performance.now = () => at++;
  window.performance.getEntriesByType = (type) => (type === 'paint' && firstPaint !== null ? [{ name: 'first-paint', startTime: firstPaint }] : []);
  const real = window.getComputedStyle.bind(window);
  const strip = () => /:root::after \{ content: ("[^"]*") !important;/.exec(document.adoptedStyleSheets.map(({ css }) => css).join('\n'))?.[1] ?? 'none';
  window.getComputedStyle = (element, part) => (element === document.documentElement ? { getPropertyValue: () => (part === '::after' ? strip() : document.adoptedStyleSheets.length ? ' yes' : '') } : real(element));
  // What the hiding style does to these elements, as the browser would answer it.
  window.Element.prototype.checkVisibility = function () {
    if (this.closest('[hidden], head')) return false;
    return !(document.adoptedStyleSheets.length && HIDDEN.some((place) => !place.includes(':has(') && this.closest(place)));
  };
  if (style) window.eval(`(${hideAndWatch.toString()})(${JSON.stringify(options)})`);
  document.body.innerHTML = body;
  opened.push(window);
  return { window, document, look: () => JSON.parse(JSON.stringify(window[hideAndWatchOptions.name]())) };
}
const opened = [];
afterEach(() => {
  for (const window of opened.splice(0)) window.close();
});

const TICKETS = `<table><tr data-testid="ticket-row" data-code="${CODE}"><td>QR-001</td><td class="font-mono">${CODE}</td><td>Active</td><td><button data-testid="qr-download-png">PNG</button></td></tr></table>`;

test('the script inside the page needs nothing from outside it: the tickets table is clean, and the codes come from its rows', () => {
  const seen = open(TICKETS).look();
  assert.deepEqual([seen.styled, seen.found, seen.codes], [true, [], [CODE]]);
  assert.ok(seen.texts.includes('QR-001') && seen.texts.includes('Active'));
  assert.ok(!seen.texts.join().includes(CODE) && !seen.texts.includes('PNG'), 'what the style hides is not among what can be read');
});

test('a code anywhere else on the page is found: in a sentence, in pieces, in a field and in a choice; and it stays found', () => {
  for (const [body, what] of [
    [`<p>Invitation for ticket ${CODE} sent</p>`, 'a sentence'],
    [`<p><b>${CODE.slice(0, 4)}</b><b>${CODE.slice(4)}</b></p>`, 'two pieces'],
    [`<input value="${CODE}">`, 'a field'],
    [`<select><option>${CODE}</option></select>`, 'a choice'],
  ]) {
    const page = open(TICKETS + body);
    assert.deepEqual(page.look().found, ['a ticket code'], what);
    page.document.body.innerHTML = '<p>Projects</p>';
    assert.deepEqual(page.look().found, ['a ticket code'], `${what}: it was in the video, whatever the page shows now`);
  }
  assert.deepEqual(open(`${TICKETS}<p hidden>${CODE}</p><script>"${CODE}"</script>`).look().found, [], 'what nobody can read is not found');
  const guest = open(`<h1>Your gift</h1><p>${CODE}</p>`, { url: `http://127.0.0.1:24010/qr-claim?code=${CODE}` });
  assert.deepEqual([guest.look().codes, guest.look().found], [[CODE], ['a ticket code']], 'a guest\'s page knows the code of its own address');
});

test('the page watches by itself: a code that stood there for a moment only is found, and kept over the next document', async () => {
  const page = open(TICKETS);
  page.document.body.insertAdjacentHTML('beforeend', `<p id="toast">${CODE}</p>`);
  await new Promise((done) => setTimeout(done, 200));
  page.document.getElementById('toast').remove();
  assert.deepEqual(page.look().found, ['a ticket code']);
  assert.equal(page.window.sessionStorage.getItem(hideAndWatchOptions.name), '["a ticket code"]', 'the kind is kept, not the code');
});

test('what stood there for a few milliseconds is found as well: a sentence, a text that changed, a field, and what was there as the page was left', async () => {
  const soon = (ms) => new Promise((done) => setTimeout(done, ms));
  const secret = Keypair.random().secret();
  for (const [what, show, hide, kind] of [
    ['a sentence', ({ body }) => body.insertAdjacentHTML('beforeend', `<div id="toast"><p>Ticket <b>${CODE}</b> sent</p></div>`), ({ body }) => body.querySelector('#toast').remove(), 'a ticket code'],
    ['a text that changed', ({ body }) => (body.querySelector('#line').firstChild.data = TOKEN), ({ body }) => (body.querySelector('#line').firstChild.data = 'done'), 'a sign-in token'],
    ['a field', ({ body }) => body.insertAdjacentHTML('beforeend', `<input id="key" value="${secret}">`), ({ body }) => body.querySelector('#key').remove(), 'a secret key'],
    ['a link in an email', ({ body }) => body.insertAdjacentHTML('beforeend', `<p id="mail">Your ticket: http://127.0.0.1:24010/ticket?event=cmq1x2y3z#${INVITE}</p>`), ({ body }) => body.querySelector('#mail').remove(), 'an event ticket or door link'],
  ]) {
    const page = open(`${TICKETS}<p id="line">done</p>`);
    await soon(150); // the look after the page came is over
    show(page.document);
    await soon(5);
    hide(page.document);
    assert.deepEqual(JSON.parse(page.window.sessionStorage.getItem(hideAndWatchOptions.name) ?? '[]'), [kind], `${what}: noted in the moment it came`);
    assert.deepEqual(page.look().found, [kind], what);
  }
  // Shown by a class, without any new text, and gone with the page: the look on the way out finds it.
  const left = open(`${TICKETS}<p id="line" hidden>${CODE}</p>`);
  await soon(150);
  left.document.getElementById('line').hidden = false;
  assert.equal(left.window.sessionStorage.getItem(hideAndWatchOptions.name), null);
  left.window.dispatchEvent(new left.window.Event('pagehide'));
  assert.equal(left.window.sessionStorage.getItem(hideAndWatchOptions.name), '["a ticket code"]');
});

test('what comes onto a page is read once as it comes, and the whole page is not read for it', async () => {
  const page = open(TICKETS);
  await new Promise((done) => setTimeout(done, 150));
  let asked = 0;
  const { checkVisibility } = page.window.Element.prototype;
  page.window.Element.prototype.checkVisibility = function (...how) {
    asked += 1;
    return checkVisibility.apply(this, how);
  };
  for (let n = 0; n < 50; n += 1) {
    page.document.body.insertAdjacentHTML('beforeend', `<p>Row ${n}</p>`);
    await Promise.resolve();
  }
  assert.equal(asked, 0, 'harmless text asks the browser for no layout');
  await new Promise((done) => setTimeout(done, 250));
  assert.ok(asked > 0 && asked < 3 * 60, `one look for all of them: ${asked}`);
});

test('a page without the style, with another one in its place, or painted before it is not taken for a clean one', () => {
  const page = open(TICKETS);
  page.document.adoptedStyleSheets = [];
  assert.deepEqual([page.look().styled, page.look().found.includes('a page without the hiding style')], [false, true]);
  assert.equal(open(TICKETS, { firstPaint: 0 }).look().styled, false, 'the first paint came before the style');
  assert.equal(open(TICKETS, { firstPaint: null }).look().styled, true, 'nothing is painted yet');
  assert.equal(open(TICKETS, { style: false }).window[hideAndWatchOptions.name], undefined, 'where the script did not run there is nobody to ask');
  // Each place has a rule of its own, so one that a browser does not know cannot take the others with it.
  assert.equal(HIDING_STYLE.split('\n').length, hideAndWatchOptions.rules);
  for (const place of HIDDEN) assert.ok(HIDING_STYLE.includes(`\n${place} { opacity: 0 !important;`), place);
});

test('every page carries the words of its ledger from the injected style, on both ledgers, and one that lost them is not taken for a clean one', () => {
  for (const [{ mark }, says] of [[simulated(async () => {}), /^SIMULATED\b.*no real network$/], [onTestnet, /^Stellar Testnet\b.*without value$/]]) {
    assert.match(mark, says);
    const options = hideAndNameLedger(mark);
    assert.deepEqual([options.name, options.words], [hideAndWatchOptions.name, mark]);
    assert.ok(options.css.startsWith(HIDING_STYLE) && options.css.split('\n').length === options.rules, 'in the one sheet that hides, a rule on each line');
    const strip = options.css.split('\n').find((rule) => rule.startsWith(':root::after '));
    for (const part of [`content: ${JSON.stringify(mark)}`, 'position: fixed', 'pointer-events: none', 'opacity: 1', 'visibility: visible']) assert.ok(strip.includes(`${part} !important;`), part);
    const page = open(TICKETS, { options });
    assert.deepEqual([page.look().styled, page.look().found], [true, []]);
    page.document.adoptedStyleSheets[0].css = HIDING_STYLE;
    assert.deepEqual(page.look().found, ['a page that does not name its ledger']);
  }
  assert.throws(() => hideAndNameLedger(''), /without the name of its ledger/);
});

/** A folder as the recorder leaves it: one picture, one video, the index, its page and what the journey found. */
function finished(change = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'ng-capture-'));
  dirs.push(dir);
  const folder = join(dir, 'run');
  mkdirSync(folder, { mode: 0o700 });
  const index = {
    schema: 1, title: 'One judge\'s journey', ledger: 'simulation', mark: 'SIMULATED · local simulation, no real network', build: 'ba3f6706', startedAt: '2026-12-28T22:00:00.000Z', finishedAt: '2026-12-28T22:04:00.000Z', result: 'passed',
    people: [{ name: 'organizer', label: 'The organizer', screen: '1440x900', videos: [{ file: 'organizer.webm', from: '2026-12-28T22:00:01.000Z' }], thrownAway: null }],
    pictures: [{ file: '01-projects.png', person: 'organizer', step: 'a. The event', caption: 'Projects, before "Volunteer Night" & anything else (simulated)', at: '2026-12-28T22:00:05.000Z', videoSecond: 4 }],
    ...change.index,
  };
  const save = (name, bytes) => writeFileSync(join(folder, name), bytes, { mode: 0o600 });
  save(INDEX, JSON.stringify(index));
  save(PAGE, indexPage(index));
  save(OUTCOME, JSON.stringify(change.outcome ?? { page: { paid: '3 XLM' }, ledger: { transactions: [{ hash: 'ab'.repeat(32), account: Keypair.random().publicKey(), amount: '3.0000000' }] } }));
  save('01-projects.png', PNG.sync.write(new PNG({ width: 40, height: 30 })));
  save('organizer.webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]));
  return { dir, folder, save };
}
const dirs = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('a finished folder is clean; a code, a link, a token, a key or signed bytes in any kept text is a problem, named by its kind', async () => {
  const { folder } = finished();
  assert.deepEqual(captureFolderProblems(folder, { codes: [CODE] }), []);
  const wallet = Keypair.random();
  const tx = new TransactionBuilder(new Account(wallet.publicKey(), '1'), { fee: '100', networkPassphrase: Networks.TESTNET }).addOperation(Operation.payment({ destination: wallet.publicKey(), asset: Asset.native(), amount: '1' })).setTimeout(60).build();
  tx.sign(wallet);
  for (const [value, says] of [
    [`ticket ${CODE}`, /ticket code/],
    [`http://127.0.0.1:24010/qr-claim?code=${CODE}`, /claim link/],
    [TOKEN, /sign-in token/],
    [wallet.secret(), /secret key/],
    [tx.toXDR(), /transaction envelope|signed bytes/],
  ]) {
    for (const where of ['index', 'outcome']) {
      const caption = [{ file: '01-projects.png', person: 'organizer', step: 'a', caption: value, at: '2026-12-28T22:00:05.000Z', videoSecond: null }];
      const { folder: bad } = finished(where === 'index' ? { index: { pictures: caption } } : { outcome: { page: { said: value } } });
      const problems = captureFolderProblems(bad); // nobody told it the run's codes: the form is enough
      assert.ok(problems.some((problem) => says.test(problem)), `${where}: ${says}`);
      assert.ok(!problems.join('\n').includes(value), 'the value is not repeated');
      if (where === 'index') assert.ok(problems.some((problem) => problem.startsWith(`${PAGE}:`)), 'the page is read as well as the index');
    }
  }
  assert.deepEqual(textProblems('5.7416539 USDC, 57416539 units, ledger 6337258, NG-ABCDEFGHJK, 2026-12-28'), [], 'amounts, a memo and a date are no codes');
  assert.match(textProblems('k7mnp4qx', [CODE]).join(), /ticket code/, 'the run itself also knows its codes in small letters');
});

test('a folder that names no ledger, or whose captions leave out that it was simulated, may not be shown', () => {
  const problems = (change) => captureFolderProblems(finished({ index: change }).folder);
  const picture = (caption) => ({ pictures: [{ file: '01-projects.png', person: 'organizer', step: 'a', caption, at: '2026-12-28T22:00:05.000Z', videoSecond: null }] });
  assert.equal(SIMULATED, '(simulated)');
  for (const change of [{ ledger: undefined }, { ledger: null }, { ledger: 'mainnet' }, { mark: '' }]) assert.deepEqual(problems(change), ['index.json: names no ledger: neither the simulation nor Stellar Testnet'], JSON.stringify(change));
  for (const caption of ['Funded', '(simulated) Funded', '']) assert.deepEqual(problems(picture(caption)), ['index.json: the caption of 01-projects.png does not end with "(simulated)"'], caption);
  assert.deepEqual(problems(picture('Funded (simulated)')), []);
  assert.deepEqual(problems({ ledger: 'testnet', mark: onTestnet.mark, ...picture('Funded') }), [], 'on Testnet nothing was simulated');
});

test('what the journey found is looked through before it is written: a line that may not be kept is left out, and the record says "failed" and why', () => {
  const said = (what, text) => ({ step: 'B', who: 'organizer', what, at: '2026-12-28T22:00:05.000Z', text });
  const found = (...lines) => ({ schema: 1, journey: 'One judge', ledger: onTestnet.mark, build: 'ba3f6706', startedAt: 'a', finishedAt: 'b', result: 'passed', problems: [], whatThePagesSaid: lines, whatTheLedgerSays: { transactions: [{ hash: 'ab'.repeat(32) }] } });
  const clean = keepable(found(said('amount due', '6 XLM')), [CODE]);
  assert.deepEqual([clean.problems, JSON.parse(clean.text)], [[], found(said('amount due', '6 XLM'))]);
  for (const [value, kind] of [[`sent ${CODE}`, 'a ticket code'], ['k7mn-p4qx', 'a ticket code'], [TOKEN, 'a sign-in token'], [Keypair.random().secret(), 'a secret key'], [`/qr-claim?code=${CODE}`, 'a claim link']]) {
    const { text, problems } = keepable(found(said('amount due', '6 XLM'), said('a notice', value)), [CODE]);
    const kept = JSON.parse(text);
    assert.ok(!text.includes(value) && !text.includes(CODE));
    assert.deepEqual(textProblems(text, [CODE]), []);
    assert.deepEqual([kept.result, kept.problems, problems.length], ['failed', problems, 1]);
    assert.match(problems[0], new RegExp(`^${OUTCOME}: a line that a page said is left out \\(a notice\\): .*${kind}`));
    assert.deepEqual([kept.whatThePagesSaid[0].text, kept.whatTheLedgerSays.transactions.length], ['6 XLM', 1], 'everything else stays');
    assert.match(kept.whatThePagesSaid[1].text, /^\(left out: /);
  }
  // Somewhere else in it: then only what the journey is, and why nothing more is kept.
  const { text, problems } = keepable({ ...found(), whatTheLedgerSays: { memo: CODE } }, []);
  assert.deepEqual([Object.keys(JSON.parse(text)).sort(), problems], [['build', 'finishedAt', 'journey', 'ledger', 'problems', 'result', 'schema', 'startedAt'], [`${OUTCOME}: what the journey found is left out: a word in the form of a ticket code`]]);
  // Said twice, it is one problem; what was wrong before stays beside it.
  assert.deepEqual(keepable({ ...found(said('a notice', TOKEN)), result: 'failed', problems: ['x', ...keepable(found(said('a notice', TOKEN))).problems] }).problems.length, 2);
});

test('files that do not belong there, open rights, a QR picture and a missing file are problems', async () => {
  const cases = [
    ['a trace', ({ save }) => save('trace.zip', 'x'), /kind "\.zip" that the index does not list/],
    ['an unfinished video', ({ folder }) => mkdirSync(join(folder, '.organizer')), /a folder or link that the index does not list/],
    ['a link', ({ folder }) => symlinkSync('/etc/hosts', join(folder, 'notes')), /a folder or link/],
    ['a file others can read', ({ folder }) => chmodSync(join(folder, '01-projects.png'), 0o644), /01-projects\.png: can be read by others/],
    ['a folder others can open', ({ folder }) => chmodSync(folder, 0o755), /the folder can be opened by others/],
    ['a listed file that is gone', ({ folder }) => rmSync(join(folder, 'organizer.webm')), /organizer\.webm: is listed but not there/],
    ['a text that calls itself a picture', ({ save }) => save('01-projects.png', 'hello'), /01-projects\.png: is no PNG/],
    ['no index', ({ folder }) => rmSync(join(folder, INDEX)), /index\.json: is missing/],
  ];
  for (const [what, spoil, says] of cases) {
    const made = finished();
    spoil(made);
    assert.ok(captureFolderProblems(made.folder).some((problem) => says.test(problem)), what);
  }
  const named = finished();
  named.save(`${CODE}.png`, 'x');
  assert.ok(!captureFolderProblems(named.folder).join().includes(CODE), 'a stray file\'s name is not repeated: it may be a code');
  const qr = await QRCode.toBuffer(`http://127.0.0.1:24010/qr-claim?code=${CODE}`, { width: 300 });
  assert.equal(showsQr(qr), true);
  assert.equal(showsQr(PNG.sync.write(new PNG({ width: 300, height: 300 }))), false);
  const shown = finished();
  shown.save('01-projects.png', qr);
  assert.deepEqual(captureFolderProblems(shown.folder), ['01-projects.png: shows a QR picture']);
  const lost = finished({ index: { people: [{ name: 'organizer', label: 'The organizer', screen: '1440x900', videos: [], thrownAway: 'a ticket code' }] } });
  assert.ok(captureFolderProblems(lost.folder).some((problem) => /recording was thrown away/.test(problem)), 'nothing of a person whose recording was thrown away may be left');
});

/** A folder that this run made, or, with another mark or none, one that it did not, with two unfinished films in it. */
const FILMS = ['.unfinished-organizer', '.unfinished-guest-1'];
function brokenOff(mark = null) {
  const dir = mkdtempSync(join(tmpdir(), 'ng-capture-'));
  dirs.push(dir);
  const folder = prepareCaptureFolder(join(dir, 'run'), ROOT);
  if (mark !== null) rmSync(join(folder, RUN_MARK));
  if (mark) writeFileSync(join(folder, RUN_MARK), mark, { mode: 0o600 });
  for (const name of FILMS) {
    mkdirSync(join(folder, name));
    writeFileSync(join(folder, name, 'a1b2.webm'), 'x');
  }
  return { dir, folder };
}

test('the raw films of a broken-off run are removed by their own name, in that folder alone, and nothing else is', () => {
  const { dir, folder } = brokenOff();
  for (const other of ['.organizer', 'unfinished-notes']) mkdirSync(join(folder, other));
  for (const file of ['.unfinished-notes', 'organizer.webm', INDEX]) writeFileSync(join(folder, file), 'a plain file');
  mkdirSync(join(dir, 'other', '.unfinished-organizer'), { recursive: true });
  symlinkSync(join(dir, 'other', '.unfinished-organizer'), join(folder, '.unfinished-link'));
  mkdirSync(join(folder, 'below', '.unfinished-organizer'), { recursive: true });
  assert.equal(dropUnfinished(folder), 2);
  assert.deepEqual([...FILMS, RUN_MARK].map((name) => existsSync(join(folder, name))), [false, false, false], 'the mark goes with the last of them');
  for (const kept of ['.organizer', 'unfinished-notes', '.unfinished-notes', '.unfinished-link', 'below/.unfinished-organizer', 'organizer.webm', INDEX]) assert.ok(existsSync(join(folder, kept)), kept);
  assert.ok(existsSync(join(dir, 'other', '.unfinished-organizer')), 'no link is followed');
  assert.equal(dropUnfinished(join(dir, 'never made')), 0);
});

test('films in a folder that this run did not make are never removed, whatever they are called', () => {
  const another = '1b0c5e2e-0000-4000-8000-000000000001';
  for (const [what, mark] of [['no mark', ''], ['another run\'s mark', another], ['a mark that is none', 'mine']]) {
    const { folder } = brokenOff(mark);
    assert.equal(dropUnfinished(folder), 0, what);
    for (const name of FILMS) assert.ok(existsSync(join(folder, name, 'a1b2.webm')), what);
  }
  const { dir, folder } = brokenOff('');
  writeFileSync(join(dir, 'mark'), readFileSync(join(brokenOff().folder, RUN_MARK)));
  symlinkSync(join(dir, 'mark'), join(folder, RUN_MARK));
  assert.equal(dropUnfinished(folder), 0, 'a link to this run\'s mark is no mark');
});

test('a film\'s folder that holds anything but videos stays with what is in it, and the check of the folder reports it', () => {
  const { folder } = brokenOff();
  const [first, second] = FILMS.map((name) => join(folder, name));
  writeFileSync(join(first, 'notes.txt'), 'a person\'s');
  mkdirSync(join(first, 'deeper'));
  writeFileSync(join(first, 'deeper', 'other.webm'), 'x');
  assert.equal(dropUnfinished(folder), 1);
  assert.deepEqual([existsSync(second), readdirSync(first).sort()], [false, ['deeper', 'notes.txt']]);
  assert.ok(existsSync(join(first, 'deeper', 'other.webm')) && existsSync(join(folder, RUN_MARK)));
  assert.ok(captureFolderProblems(folder).includes('a folder or link that the index does not list'));
});

test('the runner removes the films of a journey that another process recorded for it, and of no other', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-capture-'));
  dirs.push(dir);
  const own = JSON.stringify(pathToFileURL(join(ROOT, 'tests/rig/support/capture-folder.mjs')).href);
  // The runner of this script starts the journey as the real ones do: with its own environment and nothing added.
  const journey = `import { mkdirSync, writeFileSync } from 'node:fs'; const { prepareCaptureFolder } = await import(${own}); const folder = prepareCaptureFolder(process.env.RIG_CAPTURE_DIR, process.argv[1]); mkdirSync(folder + '/.unfinished-guest'); writeFileSync(folder + '/.unfinished-guest/a.webm', 'x');`;
  const runner = `import { spawnSync } from 'node:child_process'; const { dropUnfinished } = await import(${own}); const [root, journey, other] = process.argv.slice(1); const { status } = spawnSync(process.execPath, ['--input-type=module', '-e', journey, root]); console.log(status, dropUnfinished(process.env.RIG_CAPTURE_DIR), dropUnfinished(other));`;
  const { folder: other } = brokenOff();
  const { RIG_CAPTURE_RUN: _run, ...env } = process.env;
  const { stdout, stderr } = spawnSync(process.execPath, ['--input-type=module', '-e', runner, ROOT, journey, other], { encoding: 'utf8', cwd: ROOT, env: { ...env, RIG_CAPTURE_DIR: join(dir, 'run') } });
  assert.equal(stdout, '0 1 0\n', stderr);
  assert.deepEqual([readdirSync(join(dir, 'run')), FILMS.every((name) => existsSync(join(other, name)))], [[], true]);
});

test('a caller may name how many pictures and films there have to be; only real ones count, and without a number it is as it was', () => {
  const { folder, save } = finished();
  const problems = (least) => captureFolderProblems(folder, { least });
  assert.deepEqual([captureFolderProblems(folder), problems({ pictures: 1, films: 1 }), problems({ pictures: 0, films: 0 })], [[], [], []]);
  assert.deepEqual(problems({ pictures: 11, films: 2 }), ['only 1 of at least 11 pictures', 'only 1 of at least 2 films']);
  save('organizer.webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  assert.deepEqual(captureFolderProblems(folder), []);
  assert.deepEqual(problems({ pictures: 1, films: 1 }), ['organizer.webm: is an empty video', 'only 0 of at least 1 films']);
  save('organizer.webm', '');
  save('01-projects.png', 'hello');
  assert.deepEqual(problems({ pictures: 1, films: 1 }).slice(-2), ['only 0 of at least 1 pictures', 'only 0 of at least 1 films']);
  // Listed twice, or lying there and not listed, it is one picture, or none.
  const one = { file: '01-projects.png', person: 'organizer', step: 'a', caption: 'x (simulated)', at: 'a', videoSecond: null };
  const twice = finished({ index: { pictures: [one, one] } });
  twice.save('02-more.png', PNG.sync.write(new PNG({ width: 4, height: 4 })));
  assert.ok(captureFolderProblems(twice.folder, { least: { pictures: 2, films: 1 } }).includes('only 1 of at least 2 pictures'));
  const empty = finished({ index: { pictures: [], people: [] } });
  for (const file of ['01-projects.png', 'organizer.webm']) rmSync(join(empty.folder, file));
  assert.deepEqual(captureFolderProblems(empty.folder), [], 'a folder with nothing to see is clean as long as nobody says what it should hold');
  for (const least of [{ pictures: 1 }, { pictures: '1', films: 1 }, { pictures: -1, films: 0 }, { pictures: 1.5, films: 0 }]) assert.throws(() => problems(least), /two whole numbers/);
});

test('the mark of the run is no problem in a folder and holds nothing else; another file of that name is one', () => {
  const { folder, save } = finished();
  save(RUN_MARK, '1b0c5e2e-0000-4000-8000-000000000001');
  assert.deepEqual(captureFolderProblems(folder), []);
  save(RUN_MARK, `1b0c5e2e-0000-4000-8000-000000000001 ${CODE}`);
  assert.deepEqual(captureFolderProblems(folder), ['a file of the kind "other" that the index does not list']);
});

test('the check runs on its own from the command line, and its exit code says it', () => {
  const run = (folder) => spawnSync(process.execPath, ['tests/rig/support/capture-folder.mjs', ...(folder ? [folder] : [])], { cwd: ROOT, encoding: 'utf8' });
  const { folder, save } = finished();
  assert.deepEqual([run(folder).status, run().status], [0, 2]);
  save(OUTCOME, JSON.stringify({ said: CODE }));
  const { status, stderr, stdout } = run(folder);
  assert.equal(status, 1);
  assert.match(stderr, /outcome\.json: a word in the form of a ticket code/);
  assert.ok(!(stderr + stdout).includes(CODE));
});

test('the page of the index is plain: every word escaped, no script, and only files beside it', () => {
  const index = JSON.parse(readFileSync(join(finished().folder, INDEX), 'utf8'));
  const page = indexPage({ ...index, title: '<script>alert(1)</script>' });
  assert.doesNotMatch(page, /<script/i);
  assert.match(page, /before &quot;Volunteer Night&quot; &amp; anything else/);
  for (const [, link] of page.matchAll(/(?:src|href)="([^"]*)"/g)) assert.match(link, /^[a-z0-9.-]+$/, link);
  assert.match(page, /video at 0:04/);
  assert.match(indexPage({ ...index, result: 'failed', problems: ['a <b> & c'] }), /The journey: <b>failed<\/b>\.<\/p>\n<ul><li>a &lt;b&gt; &amp; c<\/li><\/ul>/);
  assert.match(page, /anything else \(simulated\) <small>/);
  const [, film] = /<figure><video.*?<figcaption>(.*?)<\/figcaption>/.exec(page);
  assert.ok(film.includes(index.mark), 'a video says on which ledger it was made');
});

test('the folder is new, for its owner alone, and never where git would pick its files up', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ng-capture-place-'));
  dirs.push(dir);
  const made = prepareCaptureFolder(join(dir, 'a', 'run'), ROOT);
  assert.equal(captureFolderProblem(made, ROOT), null, 'an empty one of our own may be used');
  chmodSync(made, 0o755);
  assert.match(captureFolderProblem(made, ROOT), /can be opened by others/);
  assert.match(captureFolderProblem(join(dir, 'a'), ROOT), /is not empty/);
  writeFileSync(join(dir, 'file'), '');
  assert.match(captureFolderProblem(join(dir, 'file'), ROOT), /is not a folder/);
  assert.match(captureFolderProblem(join(ROOT, 'docs', 'capture-of-a-run'), ROOT), /inside the repository/);
  assert.match(captureFolderProblem(join(ROOT, '.rig', 'capture-of-a-run'), ROOT), /inside \.rig/);
  // Only git can say that; in a copy without it (a downloaded archive) every place in the folder is refused.
  if (existsSync(join(ROOT, '.git'))) assert.equal(captureFolderProblem(join(ROOT, 'test-results', 'capture-of-a-run'), ROOT), null, 'a folder git ignores is fine');
  symlinkSync(ROOT, join(dir, 'link'));
  assert.match(captureFolderProblem(join(dir, 'link', 'docs', 'capture-of-a-run'), ROOT), /inside the repository/, 'a link does not hide where it is');
  assert.throws(() => prepareCaptureFolder(join(ROOT, 'docs', 'capture-of-a-run'), ROOT), /RIG_CAPTURE_DIR is inside the repository/);
});

test('the pictures of the journey are named and numbered in the order they are taken', () => {
  for (const good of ['01-projects', '12-paid-in-usdc']) assert.match(good, PICTURE_NAME);
  for (const bad of ['1-projects', '01 projects', '01-Projects', '../01-a', '01-a.png']) assert.doesNotMatch(bad, PICTURE_NAME);
});
