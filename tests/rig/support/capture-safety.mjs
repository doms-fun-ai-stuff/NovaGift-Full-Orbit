// What a picture or a video of a journey must never show, and how that is made sure of (capture.ts, the recorder).
//
// A ticket's code, a claim link and a QR picture are money to whoever reads them; a sign-in token and a secret key are the
// account itself. The organizer's page prints codes in full, so three layers stand one behind the other:
//   1. HIDDEN takes the places where the app shows a ticket's code or a QR picture off the picture. The style is in each
//      document before anything of that document can be painted (hideAndWatch runs as an init script, before the page's own
//      scripts). A claim link is hidden only where it stands beside its QR picture (.qr-container); a sign-in token and a
//      secret key are hidden nowhere. For these there is only the next layer.
//   2. The page's text is searched for a code, a link, a token and a key: by itself, whatever comes onto the page in the moment
//      it comes, the whole page soon after and once a second, and from outside around every picture (whatShows), which is
//      searched for a QR picture as well.
//   3. Whatever is found, and whatever could not be checked, costs the whole recording of that person (capture.ts).
// What this does not see: a secret drawn as a picture that is no QR picture, a QR picture in a video beside the stations, and
// one that a style alone makes readable for less than a second.
// What is found is named by its kind, never by its value.
import { StrKey } from '@stellar/stellar-sdk';

/**
 * The places of the app that show a ticket's code or a QR picture. src/test/captureHides.test.tsx holds this list against the
 * real components. They are made invisible, not removed: the page keeps its shape, and a journey can still press what is there.
 */
export const HIDDEN = Object.freeze([
  '[data-testid="ticket-row"] > td.font-mono', // the code in full
  '[data-testid="qr-download-png"]', // the button that hands the ticket out, named after its code
  '[data-testid="invite-ticket-select"]', // the codes to choose from
  'section:has([data-testid="invite-send"]) > p[role="status"]', // "Invitation for ticket ... sent to ..."
  'img[src^="data:image"]', // every QR picture the app draws
  '.qr-container', // the QR picture and link of an envelope
  '#live-pair-link', // a door helper's pairing link, written out where the browser does not let the page copy it
]);
/** The hiding style says of itself that it is applied: the check asks the page for this, not only for the style's presence. */
const MARK = '--capture-hides';
/** One rule for each place: a selector that a browser does not know would take a shared rule down with it. */
export const HIDING_STYLE = [
  `:root { ${MARK}: yes; }`,
  ...HIDDEN.map((place) => `${place} { opacity: 0 !important; transition: none !important; animation: none !important; }`),
  'vite-error-overlay { display: none !important; }', // a build error of the development server prints files of this machine
].join('\n');
const RULES = HIDDEN.length + 2;

/**
 * The words that name the ledger, on every page of a recording: a strip along the upper edge of the window. It belongs to the
 * root element, so it is there before the page has a body, over all that the app draws (but for a native modal dialog, of which
 * the journey opens none), and it does not scroll away. A press goes through it. The page begins below it, and what is
 * scrolled into view stops below it. A dialog keeps 16 px from that edge, and the app's notices and a phone's last buttons are
 * at the other one. One rule on each line, as above.
 */
const STRIP_PX = 18;
const stripStyle = (words) => [
  `:root::after { content: ${JSON.stringify(words)} !important; display: block !important; position: fixed !important; inset: 0 0 auto 0 !important; z-index: 2147483647 !important; box-sizing: border-box !important; height: ${STRIP_PX}px !important; margin: 0 !important; padding: 0 8px !important; font: 700 13px/${STRIP_PX}px system-ui, sans-serif !important; letter-spacing: normal !important; text-align: center !important; white-space: nowrap !important; overflow: hidden !important; color: #16202e !important; background: #ffd84d !important; opacity: 1 !important; visibility: visible !important; transform: none !important; animation: none !important; transition: none !important; pointer-events: none !important; }`,
  `:root { scroll-padding-top: ${STRIP_PX}px !important; }`,
  `body { padding-top: ${STRIP_PX}px !important; }`,
];

/** What gives itself away by its form, whoever's it is: [kind, regular expression]. */
export const SHAPES = Object.freeze([
  ['a secret key', '(?<![A-Z0-9])S[A-Z2-7]{55}(?![A-Z0-9])'],
  ['a sign-in token', 'eyJ[\\w-]{8,}\\.[\\w-]{8,}\\.[\\w-]{8,}'],
  ['a claim link', '(?:qr-claim|claim-pass)/?[?#/]\\S{4,}|[?&#](?:code|token|t)=[^\\s&]{6,}'],
  // The event line's own two: a guest's ticket (/ticket?event=...#..., server/src/routes/tickets.ts) and a door helper's pairing
  // (/door#..., src/api/ticketHost.ts). What stands behind the # is the whole secret.
  ['an event ticket or door link', '/(?:ticket|door)/?(?:\\?[^\\s#]*)?#[\\w-]{6,}'],
]);

const plain = (text) => text.replace(/[\s-]+/g, '').toUpperCase();
/** A secret key also when the page broke it in pieces or glued it to other letters: then its checksum decides. */
const holdsSecret = (text) => [...text.matchAll(/(?=(S[A-Z2-7]{55}))/g)].some(([, key]) => StrKey.isValidEd25519SecretSeed(key));

/**
 * What these pieces of text show that nobody may read: the kinds, never the values. codes: the run's own ticket codes, found
 * also when they stand in pieces, with spaces, or in small letters.
 * @param {string[]} texts @param {Iterable<string>} codes
 */
export function whatShows(texts, codes = []) {
  const kinds = new Set();
  const whole = plain(texts.join(''));
  for (const code of codes) if (plain(code).length >= 6 && whole.includes(plain(code))) kinds.add('a ticket code');
  for (const [kind, shape] of SHAPES) if (texts.some((text) => new RegExp(shape).test(text))) kinds.add(kind);
  if (holdsSecret(texts.join('').replace(/\s+/g, ''))) kinds.add('a secret key');
  return [...kinds];
}

/** Under this name the page keeps the look that hideAndWatch installs. */
export const LOOK = '__captureLook';
export const hideAndWatchOptions = Object.freeze({ name: LOOK, css: HIDING_STYLE, rules: RULES, mark: MARK, shapes: SHAPES, words: null });
/** The same with the words that name the ledger: what the recorder gives every page. */
export function hideAndNameLedger(words) {
  if (!words) throw new Error('nothing is recorded without the name of its ledger');
  const strip = stripStyle(words);
  return Object.freeze({ ...hideAndWatchOptions, css: [HIDING_STYLE, ...strip].join('\n'), rules: RULES + strip.length, words });
}

/**
 * Runs INSIDE the page, before any script of its own, in every document (BrowserContext.addInitScript): it can use nothing
 * of this file. It puts the style in place and then watches the page's text by itself, because a video has 25 pictures a
 * second and nobody outside looks that often. window[name]() answers
 *   { styled, found, texts, codes }
 * whether the style was there before the first paint and still applies, what was found since the window opened (kinds), what
 * a person can read now, and the ticket codes this page knows.
 */
export function hideAndWatch({ name, css, rules, mark, shapes, words }) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  const since = performance.now();
  const found = new Set();
  // What was found is kept over the window's next document: the recording is lost, whatever the next one shows.
  try {
    for (const kind of JSON.parse(sessionStorage.getItem(name) ?? '[]')) found.add(kind);
  } catch {
    // a document without storage (an empty page) has nothing from before
  }
  const note = (kind) => {
    if (found.has(kind)) return;
    found.add(kind);
    try {
      sessionStorage.setItem(name, JSON.stringify([...found]));
    } catch {
      // the next look from outside reads it here
    }
  };
  const flat = (text) => text.replace(/[\s-]+/g, '').toUpperCase();
  const shown = (element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true });
  const FIELDS = 'input, textarea, select';
  /** Every text under this node with the element that shows it, in the order of the page: its text, then what stands in its fields. */
  const pieces = (root) => {
    const out = [];
    const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = root.nodeType === Node.TEXT_NODE ? root : nodes.nextNode(); node; node = nodes.nextNode()) {
      const { data, parentElement } = node;
      if (data.trim() && parentElement && !parentElement.closest('script, style, noscript, template, select, textarea')) out.push([data, parentElement]);
    }
    for (const field of [...(root.matches?.(FIELDS) ? [root] : []), ...(root.querySelectorAll?.(FIELDS) ?? [])]) {
      if (['hidden', 'password', 'checkbox', 'radio'].includes(field.type)) continue;
      out.push([field.tagName === 'SELECT' ? [...field.selectedOptions].map((option) => option.text).join(' ') : field.value, field]);
    }
    return out;
  };
  /** Everything a person can read now. */
  const readable = () => pieces(document).flatMap(([text, element]) => (shown(element) ? [text] : []));
  /** The codes this page has: in its tickets table, and in its own address when it is a guest's. */
  const own = () =>
    [
      ...[...document.querySelectorAll('[data-testid="ticket-row"]')].map((row) => row.getAttribute('data-code')),
      ...['code', 'token'].map((word) => new URLSearchParams(location.search).get(word)),
      /\/claim-pass\/([^/]+)/.exec(location.pathname)?.[1],
    ].filter((code) => code && flat(code).length >= 6);
  const forms = shapes.map(([kind, shape]) => [kind, new RegExp(shape)]);
  /** What these texts hold that nobody may read, by its kind. */
  const kinds = (texts, codes) => {
    const whole = flat(texts.join(''));
    return [...(codes.some((code) => whole.includes(flat(code))) ? ['a ticket code'] : []), ...forms.flatMap(([kind, form]) => (texts.some((text) => form.test(text)) ? [kind] : []))];
  };
  const look = () => {
    const texts = readable();
    const codes = own();
    kinds(texts, codes).forEach(note);
    const firstPaint = performance.getEntriesByType('paint')[0]?.startTime ?? Infinity;
    const applied = document.documentElement ? getComputedStyle(document.documentElement).getPropertyValue(mark).trim() === 'yes' : true;
    const styled = since <= firstPaint && document.adoptedStyleSheets.includes(sheet) && sheet.cssRules.length === rules && applied;
    if (!styled) note('a page without the hiding style');
    const root = document.documentElement;
    if (words && root && !getComputedStyle(root, '::after').getPropertyValue('content').includes(words)) note('a page that does not name its ledger');
    return { styled, found: [...found], texts, codes };
  };
  let waiting = false;
  const soon = () => {
    if (waiting) return;
    waiting = true;
    setTimeout(() => {
      waiting = false;
      look();
    }, 100);
  };
  /**
   * Before the browser paints what a script just put there, only that is read: each new node once, as it comes, and no layout
   * is asked for. The whole page is looked at in the same moment only when a code, a link, a token or a key is in it, hidden or
   * not; everything else waits for the look soon after, of which there is one in 100 ms at most. So the cost grows with what the
   * page puts in and not with its length, and a notice that stands there for a few milliseconds is found.
   */
  const came = (changes) => {
    const nodes = new Set(changes.flatMap(({ type, target, addedNodes }) => (type === 'childList' ? [...addedNodes] : [target])));
    const texts = [...nodes].flatMap((node) => (node.isConnected && !nodes.has(node.parentNode) ? pieces(node).map(([text]) => text) : []));
    if (texts.length && kinds(texts, own()).length) look();
    soon();
  };
  new MutationObserver(came).observe(document, { subtree: true, childList: true, characterData: true });
  setInterval(look, 1000); // what became readable by a class or a style, or stands in a field, without any new text
  addEventListener('pagehide', look, { capture: true }); // and what stood there when the page was left
  Object.defineProperty(window, name, { value: look, configurable: true });
}
