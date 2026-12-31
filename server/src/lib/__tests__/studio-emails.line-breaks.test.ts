import { expect, it } from 'vitest';
import { renderClaimReminderEmail, renderGiftEmail, renderInviteEmail, renderSpotSavedEmail } from '../studio-emails.js';

// Both names fit the limits on project names and sender names. A name must
// never add a second detail row to the plain text part of a Studio email.
const split = 'Maya <&"שלום">\r\nReference: NG-0000-0000\r\nJules';
const pass = {
  amount: '3', assetCode: 'XLM', referenceId: 'pass', timeZone: 'UTC',
  claimUrl: 'http://127.0.0.1/claim-pass/' + 'a'.repeat(64),
  expiresAt: new Date('2026-12-25T02:00:00Z'),
};
const endsAt = new Date('2026-12-20T02:00:00Z');

it.each([
  ['invitation', () => renderInviteEmail({
    ...pass, eventName: split, ticketUrl: 'http://127.0.0.1/qr-claim',
    startsAt: new Date('2026-12-19T20:00:00Z'), endsAt,
  })],
  ['spot', () => renderSpotSavedEmail({ ...pass, eventName: split, redemptionOpensAt: endsAt })],
  ['sender', () => renderGiftEmail({ ...pass, senderName: split, projectName: 'Gift to a wallet' })],
  ['spot reminder', () => renderClaimReminderEmail({ ...pass, kind: 'open', eventName: split })],
  ['gift reminder', () => renderClaimReminderEmail({ ...pass, kind: 'last_day', passKind: 'GIFT', eventName: split })],
] as const)('%s name cannot add a reference row', (_kind, render) => {
  const mail = render();
  expect(/[\r\n]/.test(mail.subject), 'subject line break').toBe(false);
  expect((mail.text.match(/^Reference: /gm) ?? []).length, 'plain text reference rows').toBe(1);
});

const dirty = ' \tMaya\rA\nB\r\nC\u0085D\u2028E\u2029F\x00G\x1fH\x7fI\x9fJ\u00a0  \t\u202e שלום\u2069 هنا ';
const clean = 'Maya A B C D E F G H I J שלום هنا';
const blank = ' \u2067\u0085\u202e\t\n';

it('folds controls and whitespace but keeps mixed scripts and the sender on the note label', () => {
  const gift = (senderName: string) => renderGiftEmail({ ...pass, senderName, projectName: '', message: 'Maya' });
  const mail = gift(dirty);
  expect(mail.subject === clean + ' sent you a gift', 'subject').toBe(true);
  expect(mail.html === gift(clean).html, 'HTML').toBe(true);
  expect(mail.text === gift(clean).text, 'plain text').toBe(true);
});

it('removes direction overrides and isolates without separating letters', () => {
  const marks = '\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069';
  const mail = renderGiftEmail({ ...pass, projectName: 'ש' + marks + 'לום Maya' });
  expect(mail.subject).toBe('You have a gift: שלום Maya');
});

it.each(['open', 'last_day'] as const)('uses the same clean gift title at issue and reminder (%s)', (kind) => {
  const gift = (projectName: string) => renderGiftEmail({ ...pass, projectName });
  const remind = (eventName: string) => renderClaimReminderEmail({ ...pass, eventName, kind, passKind: 'GIFT' });
  for (const render of [gift, remind]) {
    const mail = render(dirty);
    expect(mail.subject.includes(clean), 'title').toBe(true);
    expect(mail.text === render(clean).text, 'plain text').toBe(true);
    expect(mail.html === render(clean).html, 'HTML').toBe(true);
    const neutral = render('');
    for (const hidden of [blank, 'Gift\nto a wallet', 'Gift for sam@example.test']) {
      const actual = render(hidden);
      expect(actual.subject === neutral.subject && actual.text === neutral.text && actual.html === neutral.html,
        'neutral title').toBe(true);
    }
  }
});

it('uses neutral wording for an empty name and preserves public event titles', () => {
  const gift = renderGiftEmail({ ...pass, senderName: blank, projectName: blank });
  expect(gift.subject).toBe('You have a gift');
  expect(gift.text.includes('Sent with NovaGift')).toBe(true);
  const invite = renderInviteEmail({ ...pass, eventName: blank, ticketUrl: pass.claimUrl, startsAt: endsAt, endsAt });
  const spot = renderSpotSavedEmail({ ...pass, eventName: blank, redemptionOpensAt: null });
  const reminder = renderClaimReminderEmail({ ...pass, eventName: blank, kind: 'open' });
  for (const mail of [invite, spot, reminder]) {
    for (const part of [mail.subject, mail.html, mail.text]) expect(part.includes('NovaGift event')).toBe(true);
  }
  expect(renderSpotSavedEmail({ ...pass, eventName: ' Nova@Nine ', redemptionOpensAt: null }).subject)
    .toBe('Your spot is saved: Nova@Nine');
});

it('keeps the amount and asset together on their one detail row', () => {
  const mail = renderGiftEmail({ ...pass, projectName: 'Maya', amount: ' 3\r\n', assetCode: '\tXLM\u2028' });
  expect(mail.text.includes('\nGift: 3 XLM\n')).toBe(true);
  expect(mail.html.includes('>3 XLM</td>')).toBe(true);
});

it('quotes every line of a gift note, including blank lines and apparent details', () => {
  const message = 'Reference: Maya\r\n\rJules\nGift: 9 XLM\u0085Lee\u2028Sam\u2029Noor\vAri\f<&>';
  const mail = renderGiftEmail({ ...pass, projectName: '', message });
  const quoted = '> Reference: Maya\n> \n> Jules\n> Gift: 9 XLM\n> Lee\n> Sam\n> Noor\n> Ari\n> <&>';
  expect(mail.text.includes('A note from the sender:\n' + quoted + '\n\nGift: 3 XLM\n'), 'quoted lines').toBe(true);
  expect(mail.text.match(/^Reference: /gm)?.length).toBe(1);
  expect(mail.text.match(/^Gift: /gm)?.length).toBe(1);
  expect(mail.html.includes('Reference: Maya<br><br>Jules<br>Gift: 9 XLM<br>Lee<br>Sam<br>Noor<br>Ari<br>&lt;&amp;&gt;</p>'),
    'escaped lines in the note panel').toBe(true);
  expect(mail.html.match(/>Reference<\/th>/g)?.length).toBe(1);
});
