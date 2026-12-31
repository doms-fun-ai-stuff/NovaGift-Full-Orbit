/**
 * S29: one NovaGift layout for the Studio mails. The wordmark, the logo-blue action, the reference line, and what
 * the verifier reads from captured mail: one action and a fallback link in HTML and in plain text, nothing remote,
 * a layout that holds at 320 wide, and no secret outside the link.
 *
 * The examples are in studio-emails.samples.ts; fixtures/studio-emails-before-s29/ holds them as the layout rendered
 * them before S29.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as studioEmails from '../studio-emails.js';
import { escapeHtml, renderBoundGiftEmail, renderGiftEmail } from '../studio-emails.js';
import { MAIL_SAMPLES, SAMPLE_ENV } from './studio-emails.samples.js';

const { mailReference } = studioEmails;

const LOGO_BLUE = '#0500f1';
const FALLBACK = 'If the button does not work, copy this link into your browser:';
const REFERENCE_SHAPE = /^NG-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

const before = (name: string, kind: 'html' | 'txt') =>
  readFileSync(new URL('./fixtures/studio-emails-before-s29/' + name + '.' + kind, import.meta.url), 'utf8');
const subjectsBefore = JSON.parse(
  readFileSync(new URL('./fixtures/studio-emails-before-s29/subjects.json', import.meta.url), 'utf8')
) as Record<string, string>;

const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;
const hrefs = (html: string) => [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1]);
const previewLine = (html: string) => html.match(/<div style="display:none[\s\S]*?<\/div>/)?.[0];
const fallbackParagraph = (html: string) => html.match(/<p[^>]*>If the button does not work[\s\S]*?<\/p>/)?.[0];
const referenceIn = (text: string) => text.match(/^Reference: (.+)$/m)?.[1] ?? null;
/** Every run of four characters of a value, lower case. */
const runsOfFour = (value: string) => Array.from({ length: Math.max(0, value.length - 3) }, (_, at) => value.slice(at, at + 4).toLowerCase());

const decode = (value: string) =>
  value.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** What a reader sees of the HTML, one entry per line or cell: the body without the hidden preview line, tags removed. */
function visibleLines(html: string): string[] {
  return html
    .slice(html.indexOf('<body'))
    .replace(/<div style="display:none[\s\S]*?<\/div>/, '')
    .replace(/<br\s*\/?>/g, '\n')
    .replace(/<\/(p|h1|th|td|tr|table)>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .split('\n')
    .map((line) => decode(line).trim())
    .filter(Boolean);
}

const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const [key, value] of Object.entries(SAMPLE_ENV)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
});
afterEach(() => {
  for (const key of Object.keys(SAMPLE_ENV)) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe('the NovaGift layout: the mark and the action', () => {
  it('heads every mail with the NovaGift wordmark as text on the logo blue, bold even where styles are stripped', () => {
    for (const sample of MAIL_SAMPLES) {
      const { html, text } = sample.render();
      const mark = html.match(/<td class="ng-mark" style="([^"]*)">(.*?)<\/td>/);
      expect(mark?.[2], sample.name).toBe('<strong>NovaGift</strong>');
      expect(mark?.[1], sample.name).toContain('background-color:' + LOGO_BLUE + ';');
      expect(mark?.[1], sample.name).toContain('color:#ffffff;');
      expect(html.indexOf('class="ng-mark"'), sample.name).toBeLessThan(html.indexOf('<h1'));
      expect(text.startsWith('NovaGift\n'), sample.name).toBe(true);
    }
  });

  it('gives the one action the logo blue, and leaves none of the old purple', () => {
    for (const sample of MAIL_SAMPLES) {
      const { html } = sample.render();
      expect(html, sample.name).toMatch(new RegExp('<td class="ng-button" style="[^"]*background-color:' + LOGO_BLUE + ';[^"]*"><a href="'));
      expect(html, sample.name).not.toContain('#4b3fd6');
    }
  });

  it('has one action and one fallback link, both to the same address, in HTML and in plain text', () => {
    for (const sample of MAIL_SAMPLES) {
      const { html, text } = sample.render();
      const address = escapeHtml(sample.url);
      expect(hrefs(html), sample.name).toEqual([address, address]);
      expect(count(html, '<a '), sample.name).toBe(2);
      expect(fallbackParagraph(html), sample.name).toContain(FALLBACK + '<br><a ');
      // Plain text: the action on its own line, and the fallback sentence with the link under it.
      expect(text, sample.name).toMatch(new RegExp('^[A-Z][a-z ]+: ' + sample.url.replace(/[.?]/g, '\\$&') + '$', 'm'));
      expect(text, sample.name).toContain('\n' + FALLBACK + '\n' + sample.url + '\n');
      expect(count(text, sample.url), sample.name).toBe(2);
    }
  });

  it('says in plain text everything the HTML shows', () => {
    for (const sample of MAIL_SAMPLES) {
      const { html, text } = sample.render();
      const shown = visibleLines(html);
      expect(shown.length, sample.name).toBeGreaterThan(8);
      for (const line of shown) expect(text, sample.name + ': ' + line).toContain(line);
    }
  });
});

describe('the NovaGift layout: nothing remote, and 320 wide', () => {
  it('loads nothing: no image, font, stylesheet, script, frame or tracking pixel, and no address but the link', () => {
    for (const sample of MAIL_SAMPLES) {
      const { html } = sample.render();
      expect(html, sample.name).not.toMatch(/<(img|picture|svg|video|audio|source|object|embed|iframe|script|link|base|form|input)\b/i);
      expect(html, sample.name).not.toMatch(/@import|@font-face|url\(|\ssrc=|\ssrcset=|\sbackground=/i);
      expect(html.split(escapeHtml(sample.url)).join(''), sample.name).not.toMatch(/https?:|\/\//i);
    }
  });

  it('is one fluid column with no fixed width, and wraps a long word wherever a host or guest wrote the text', () => {
    for (const sample of MAIL_SAMPLES) {
      const { html } = sample.render();
      expect(html, sample.name).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
      const card = html.match(/<table role="presentation" class="ng-card" width="100%"[^>]*style="([^"]*)"/)?.[1] ?? '';
      expect(card, sample.name).toContain('max-width:560px;');
      expect(card, sample.name).toContain('table-layout:fixed;');
      // No width in pixels anywhere (the card's limit is a maximum), and nothing demands a minimum.
      expect(html, sample.name).not.toMatch(/\swidth="\d+"/);
      expect(html, sample.name).not.toMatch(/[;"\s]width:\s*\d/);
      expect(html, sample.name).not.toMatch(/min-width/);
      // Every heading, paragraph and cell of text breaks a long word; a label (th) is our own short word and stays whole.
      const blocks = [...html.matchAll(/<(h1|p|td)\b[^>]*class="ng-(?:text|muted)[^"]*"[^>]*>/g)].map((match) => match[0]);
      expect(blocks.length, sample.name).toBeGreaterThanOrEqual(7);
      for (const block of blocks) {
        expect(block, sample.name).toContain('word-break:break-word;');
        expect(block, sample.name).toContain('overflow-wrap:anywhere;');
      }
    }
  });
});

describe('the reference (decision D12): one function makes it', () => {
  it('is NG- and eight characters, the same every time for the same id, and different for another id', () => {
    const reference = mailReference('cktest0000giftpass0000001');
    expect(reference).toMatch(REFERENCE_SHAPE);
    expect(mailReference('cktest0000giftpass0000001')).toBe(reference);
    expect(mailReference(' cktest0000giftpass0000001 ')).toBe(reference);
    expect(mailReference('cktest0000giftpass0000002')).toMatch(REFERENCE_SHAPE);
    expect(mailReference('cktest0000giftpass0000002')).not.toBe(reference);
    const many = new Set(Array.from({ length: 2000 }, (_, n) => mailReference('cktest' + n)));
    expect(many.size).toBe(2000);
    for (const one of many) expect(one).toMatch(REFERENCE_SHAPE);
  });

  it('is nothing at all without an id', () => {
    for (const none of [undefined, null, '', '   ']) expect(mailReference(none)).toBe(null);
  });

  it('is made from the id alone and does not show it', () => {
    // One argument: no link, token, ticket code or locator can reach the function.
    expect(mailReference).toHaveLength(1);
    for (const id of ['cktest0000giftpass0000001', 'cktest0000ticket000000001', 'ABCD1234EFGH5678', '0123456789abcdef0123456789abcdef']) {
      const reference = mailReference(id) as string;
      for (const run of runsOfFour(reference.slice(3).replace('-', ''))) expect(id.toLowerCase(), id).not.toContain(run);
    }
  });
});

describe('the reference in the mails', () => {
  const referenced = MAIL_SAMPLES.filter((sample) => sample.referenceId !== null);

  it('is a line of its own in the plain text and a row of the details in the HTML, for every mail given an id', () => {
    expect(referenced.map((sample) => sample.name)).toEqual([
      'invite', 'spot-saved', 'spot-saved-now', 'reminder-open', 'reminder-last-day',
      'gift-reminder-open', 'gift-reminder-last-day', 'gift', 'gift-no-sender',
    ]);
    for (const sample of referenced) {
      const { html, text } = sample.render();
      const reference = mailReference(sample.referenceId) as string;
      expect(text, sample.name).toContain('\nTime zone: America/New York\nReference: ' + reference + '\n\n');
      expect(count(text, 'Reference'), sample.name).toBe(1);
      expect(html, sample.name).toMatch(new RegExp('<th scope="row"[^>]*>Reference</th><td[^>]*>' + reference + '</td></tr></table>'));
      expect(count(html, 'Reference'), sample.name).toBe(1);
    }
  });

  it('is left out, with no empty line or label, when a caller gives no id', () => {
    for (const referenceId of [undefined, null, '', '  ']) {
      const mail = renderGiftEmail({ projectName: 'Thank-you gifts', amount: '5', assetCode: 'XLM', claimUrl: MAIL_SAMPLES[7].url, expiresAt: new Date('2026-12-25T02:00:00Z'), referenceId });
      for (const part of [mail.subject, mail.html, mail.text]) expect(part).not.toMatch(/Reference|undefined|null|NaN/);
    }
  });

  it('cannot be used to open the gift: it follows the id, never the link', () => {
    const gift = { projectName: 'Thank-you gifts', amount: '5', assetCode: 'XLM', expiresAt: new Date('2026-12-25T02:00:00Z') };
    const [linkA, linkB] = [MAIL_SAMPLES[7].url, MAIL_SAMPLES[8].url];
    const sameGiftNewLink = [linkA, linkB].map((claimUrl) => referenceIn(renderGiftEmail({ ...gift, claimUrl, referenceId: 'cktest0000giftpass0000001' }).text));
    expect(sameGiftNewLink[0]).toMatch(REFERENCE_SHAPE);
    expect(sameGiftNewLink[1]).toBe(sameGiftNewLink[0]);
    const otherGiftSameLink = referenceIn(renderGiftEmail({ ...gift, claimUrl: linkA, referenceId: 'cktest0000giftpass0000002' }).text);
    expect(otherGiftSameLink).toMatch(REFERENCE_SHAPE);
    expect(otherGiftSameLink).not.toBe(sameGiftNewLink[0]);

    for (const sample of referenced) {
      const reference = referenceIn(sample.render().text) as string;
      expect(reference, sample.name).toBe(mailReference(sample.referenceId));
      // No run of four characters of the reference is in the link, and none of the secret is in the reference.
      for (const run of runsOfFour(reference.slice(3).replace('-', ''))) expect(sample.url.toLowerCase(), sample.name).not.toContain(run);
      for (const run of runsOfFour(sample.secret)) expect(reference.toLowerCase(), sample.name).not.toContain(run);
      // It has the shape of nothing that opens a gift: a link token is 64 hex characters (routes/qr.ts), a bound
      // gift's locator 32 (lib/bound-gift.ts), and a ticket code 8 characters, 10 at most where a claim reads one.
      expect(reference, sample.name).not.toMatch(/^[0-9a-f]{64}$/i);
      expect(reference, sample.name).not.toMatch(/^[0-9a-f]{32}$/i);
      expect(reference.length, sample.name).toBeGreaterThan(10);
      // The link with the reference in the secret's place is another address, which no pass or ticket answers to.
      expect(sample.url.replace(sample.secret, reference), sample.name).not.toBe(sample.url);
    }
  });

  it('no mail holds its link\'s secret outside the link itself', () => {
    for (const sample of MAIL_SAMPLES) {
      const { subject, html, text } = sample.render();
      const address = escapeHtml(sample.url);
      // HTML: the button, the fallback link and the fallback link's own text. Plain text: the action and the fallback.
      expect(count(html, address), sample.name).toBe(3);
      expect(count(html.toLowerCase(), sample.secret.toLowerCase()), sample.name).toBe(3);
      expect(html.split(address).join('').toLowerCase(), sample.name).not.toContain(sample.secret.toLowerCase());
      expect(count(text, sample.url), sample.name).toBe(2);
      expect(text.split(sample.url).join('').toLowerCase(), sample.name).not.toContain(sample.secret.toLowerCase());
      expect(subject.toLowerCase(), sample.name).not.toContain(sample.secret.toLowerCase());
      expect(previewLine(html), sample.name).not.toMatch(/http|claim-pass|qr-claim|\/gift\//);
    }
  });

  it('the mail of a wallet-bound gift takes no reference and shows exactly what it showed before', () => {
    const sample = MAIL_SAMPLES.find(({ name }) => name === 'bound-gift')!;
    // Even if a caller passed an id, the renderer has no parameter that reaches the mail.
    const smuggled = renderBoundGiftEmail({
      link: sample.url, expiresAt: new Date('2026-12-25T02:00:00Z'), timeZone: 'America/New_York',
      ...({ referenceId: 'cktest0000giftpass0000001', amount: '3', assetCode: 'XLM', senderName: 'Jules' } as object),
    });
    for (const mail of [smuggled, sample.render()]) {
      for (const part of [mail.subject, mail.html, mail.text]) expect(part).not.toMatch(/Reference|NG-|Jules|3 XLM/);
      expect(visibleLines(mail.html)).toEqual(visibleLines(before('bound-gift', 'html')));
    }
  });
});

describe('every sentence, subject, link and line of the mails before S29 is still there', () => {
  it('keeps each subject', () => {
    expect(Object.fromEntries(MAIL_SAMPLES.map((sample) => [sample.name, sample.render().subject]))).toEqual(subjectsBefore);
  });

  it('keeps the old plain text exactly apart from reference, fallback link and quote marks on the note', () => {
    for (const sample of MAIL_SAMPLES) {
      const { text } = sample.render();
      const reference = mailReference?.(sample.referenceId);
      const without = text
        .replace(reference ? '\nReference: ' + reference : '', '')
        .replace(FALLBACK + '\n' + sample.url + '\n\n', '');
      const expected = before(sample.name, 'txt')
        .replace('Thank you <3\nSee you & yours soon', '> Thank you <3\n> See you & yours soon');
      expect(without === expected, sample.name).toBe(true);
    }
  });

  it('keeps what the HTML shows: the same lines in the same order, with the reference row as the one addition', () => {
    for (const sample of MAIL_SAMPLES) {
      const { html } = sample.render();
      const reference = mailReference?.(sample.referenceId);
      const shown = visibleLines(html);
      const at = reference ? shown.indexOf('Reference') : -1;
      const without = at < 0 ? shown : [...shown.slice(0, at), ...shown.slice(at + 2)];
      expect(without, sample.name).toEqual(visibleLines(before(sample.name, 'html')));
      if (at >= 0) expect(shown[at + 1], sample.name).toBe(reference);
    }
  });

  it('keeps the links, the fallback paragraph (but for its colour), the preview line and the title', () => {
    for (const sample of MAIL_SAMPLES) {
      const { html } = sample.render();
      const old = before(sample.name, 'html');
      expect(hrefs(html), sample.name).toEqual(hrefs(old));
      // The paragraph gains the declarations that wrap a long word, and its link the logo blue; nothing else moves.
      const paragraph = (fallbackParagraph(html) ?? '').replace('word-break:break-word;overflow-wrap:anywhere;', '').replace(LOGO_BLUE, '#4b3fd6');
      expect(paragraph, sample.name).toBe(fallbackParagraph(old));
      expect(previewLine(html), sample.name).toBe(previewLine(old));
      expect(html.match(/<title>[\s\S]*?<\/title>/)?.[0], sample.name).toBe(old.match(/<title>[\s\S]*?<\/title>/)?.[0]);
    }
  });
});
