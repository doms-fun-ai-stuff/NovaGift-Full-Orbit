// @vitest-environment jsdom
// studio-emails.layout.test.ts freezes the layout and the old examples. Here the
// expected fields come from the request, including when the event or sender name
// looks like markup. Only booleans and field names can reach a failure report.
import { describe, expect, it } from 'vitest';
import {
  mailReference,
  renderBoundGiftEmail,
  renderClaimReminderEmail,
  renderGiftEmail,
  renderInviteEmail,
  renderSpotSavedEmail,
  type StudioEmail,
} from '../studio-emails.js';

const name = 'Maya <b dir="rtl">שלום</b> & "Jules" \'Lee\'';
const multiline = name + '\r\nNoor';
const internal = 'Gift for sam@example.test';
const event = {
  amount: '7.125',
  assetCode: 'XLM',
  timeZone: 'America/Toronto',
  startsAt: new Date('2026-12-19T23:00:00Z'),
  endsAt: new Date('2026-12-20T02:00:00Z'),
};
const ticketUrl = 'http://127.0.0.1/qr-claim?code=sample&src=email';
const claimUrl = 'http://127.0.0.1/claim-pass/' + 'a'.repeat(64);
const link = 'http://127.0.0.1/gift/' + 'b'.repeat(32);
const pass = { ...event, expiresAt: new Date('2026-12-25T02:00:00Z'), claimUrl };
const start = 'Saturday, December 19, 2026 at 6:00 PM EST';
const end = 'Saturday, December 19, 2026 at 9:00 PM EST';
const deadline = 'Thursday, December 24, 2026 at 9:00 PM EST';
const collect = 'Collect your gift';
const neutral = 'Sent with NovaGift';

type Example = {
  kind: string;
  render: (who: string) => StudioEmail;
  action: string;
  url: string;
  reference?: string;
  by: (who: string) => string;
  heading: (who: string) => string;
  times: string[][];
};
const collectBy = [['Collect by', deadline]];
const examples: Example[] = [
  {
    kind: 'event invitation',
    action: 'View your ticket',
    url: ticketUrl,
    reference: 'ticket',
    render: (eventName) =>
      renderInviteEmail({ ...event, eventName, ticketUrl, referenceId: 'ticket' }),
    heading: () => 'You are invited',
    by: (who) => who,
    times: [
      ['Starts', start],
      ['Ends', end],
    ],
  },
  {
    kind: 'saved spot',
    action: collect,
    url: claimUrl,
    reference: 'spot',
    render: (eventName) =>
      renderSpotSavedEmail({
        ...pass,
        eventName,
        redemptionOpensAt: event.endsAt,
        referenceId: 'spot',
      }),
    heading: () => 'Your spot is saved',
    by: (who) => who,
    times: [['Opens', end], ...collectBy],
  },
  {
    kind: 'personal gift',
    action: collect,
    url: claimUrl,
    reference: 'gift',
    render: (senderName) =>
      renderGiftEmail({ ...pass, senderName, projectName: internal, referenceId: 'gift' }),
    heading: (who) => who + ' sent you a gift',
    by: (who) => 'From ' + who,
    times: collectBy,
  },
  ...(['open', 'last_day'] as const).map((kind): Example => ({
    kind: 'spot reminder ' + kind,
    action: collect,
    url: claimUrl,
    reference: 'spot',
    render: (eventName) =>
      renderClaimReminderEmail({ ...pass, eventName, kind, passKind: 'SPOT', referenceId: 'spot' }),
    heading: () =>
      kind === 'open' ? 'Your gift is ready to collect' : 'Last day to collect your gift',
    by: (who) => who,
    times: collectBy,
  })),
  {
    kind: 'personal gift reminder',
    action: collect,
    url: claimUrl,
    reference: 'gift',
    render: () =>
      renderClaimReminderEmail({
        ...pass,
        eventName: internal,
        kind: 'last_day',
        passKind: 'GIFT',
        referenceId: 'gift',
      }),
    heading: () => 'Last day to collect your gift',
    by: () => neutral,
    times: collectBy,
  },
  {
    // The sign-in link deliberately discloses neither amount nor reference.
    kind: 'wallet gift',
    action: 'Open the gift',
    url: link,
    render: () =>
      renderBoundGiftEmail({ link, expiresAt: pass.expiresAt, timeZone: pass.timeZone }),
    heading: () => 'A gift is waiting',
    by: () => neutral,
    times: collectBy,
  },
];

function fields(example: Example) {
  return [
    ...(example.reference ? [['Gift', '7.125 XLM']] : []),
    ...example.times,
    ['Time zone', 'America/Toronto'],
    ...(example.reference ? [['Reference', mailReference(example.reference)!]] : []),
  ];
}

function checkPrivacy(value: string) {
  expect(/\bG[A-Z2-7]{55}\b|\bG[A-Z2-7]{3}…[A-Z2-7]{4}\b/.test(value), 'wallet').toBe(false);
  expect(/[^\s@]+@[^\s@]+/.test(value), 'mailbox').toBe(false);
  expect(value.includes('Gift for') || value.includes('Gift to a wallet'), 'internal title').toBe(
    false
  );
}

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const structure = (doc: Document) =>
  Array.from(doc.querySelectorAll('*'), (el) =>
    [el.tagName, ...Array.from(el.attributes, (a) => a.name + '=' + a.value)].join(' ')
  ).join('\n');

describe.each(examples)('$kind with a name in two scripts', (example) => {
  it('keeps one subject and exactly the original HTML structure across line breaks', () => {
    const mail = example.render(multiline);
    const flat = example.render(name + ' Noor');
    expect(mail.subject === flat.subject && !/[\r\n]/.test(mail.subject), 'subject').toBe(true);
    expect(mail.html === flat.html, 'one name throughout HTML, including preview').toBe(true);
    expect(mail.text === flat.text, 'one name throughout plain text').toBe(true);
    checkPrivacy(mail.subject);
    expect(
      structure(parse(mail.html)) === structure(parse(example.render('Maya').html)),
      'markup'
    ).toBe(true);
  });

  it('shows the right sender, action, copy link and complete set of HTML rows', () => {
    const { html } = example.render(multiline);
    const doc = parse(html);
    checkPrivacy(html);
    checkPrivacy(doc.body.textContent ?? '');
    const who = name + ' Noor';
    const title = doc.querySelector('h1');
    expect(title?.textContent === example.heading(who), 'heading').toBe(true);
    expect(title?.nextElementSibling?.textContent === example.by(who), 'from').toBe(true);
    const rows = Array.from(doc.querySelectorAll('th'), (th) => [
      th.textContent,
      th.nextElementSibling?.textContent,
    ]);
    expect(JSON.stringify(rows) === JSON.stringify(fields(example)), 'detail rows').toBe(true);
    const button = doc.querySelector('.ng-button a');
    const copy = doc.querySelector('.ng-link');
    expect(
      button?.textContent === example.action && button.getAttribute('href') === example.url,
      'action'
    ).toBe(true);
    expect(
      copy?.textContent === example.url && copy.getAttribute('href') === example.url,
      'copy link'
    ).toBe(true);
  });

  it('gives the same facts in plain text, with one entire copy link on a line of its own', () => {
    const { text } = example.render(name);
    checkPrivacy(text);
    const lines = text.split('\n');
    expect(
      lines[0] === 'NovaGift' &&
        lines[2] === example.heading(name) &&
        lines[3] === example.by(name),
      'from'
    ).toBe(true);
    const details = lines.filter((line) =>
      /^(Gift|Starts|Ends|Opens|Collect by|Time zone|Reference):/.test(line)
    );
    expect(
      details.join('\n') ===
        fields(example)
          .map((pair) => pair.join(': '))
          .join('\n'),
      'details'
    ).toBe(true);
    expect(lines.includes(example.action + ': ' + example.url), 'action').toBe(true);
    expect(lines.filter((line) => line === example.url).length, 'whole copy link').toBe(1);
  });
});
