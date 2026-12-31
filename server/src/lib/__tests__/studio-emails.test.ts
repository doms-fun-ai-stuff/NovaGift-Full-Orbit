import { describe, it, expect, afterEach, afterAll } from 'vitest';
import {
  escapeHtml,
  formatEventTime,
  renderInviteEmail,
  renderSpotSavedEmail,
  renderClaimReminderEmail,
  renderGiftEmail,
} from '../studio-emails.js';

const TESTNET = 'Test SDF Network ; September 2015';
const startsAt = new Date('2026-12-19T23:00:00Z');
const endsAt = new Date('2026-12-20T02:00:00Z');
const expiresAt = new Date('2026-12-25T02:00:00Z');
const ticketUrl = 'http://127.0.0.1:25173/qr-claim?code=abc123&src=email';
const claimUrl = 'http://127.0.0.1:25173/claim-pass/' + 'f'.repeat(64);

const firstHref = (html: string) => html.match(/href="([^"]+)"/)?.[1];
const preview = (html: string) => html.match(/<div style="display:none[^>]*>([^&<]*)/)?.[1] ?? '';

function allEmails(eventName = 'Volunteer Night', timeZone: string | null = 'America/New_York') {
  return [
    renderInviteEmail({ eventName, amount: '3', assetCode: 'XLM', ticketUrl, startsAt, endsAt, timeZone }),
    renderSpotSavedEmail({ eventName, amount: '3', assetCode: 'XLM', claimUrl, redemptionOpensAt: endsAt, expiresAt, timeZone }),
    renderSpotSavedEmail({ eventName, amount: '3', assetCode: 'XLM', claimUrl, redemptionOpensAt: null, expiresAt, timeZone }),
    renderClaimReminderEmail({ kind: 'open', eventName, amount: '3', assetCode: 'XLM', claimUrl, expiresAt, timeZone }),
    renderClaimReminderEmail({ kind: 'last_day', eventName, amount: '3', assetCode: 'XLM', claimUrl, expiresAt, timeZone }),
  ];
}

const initialHorizon = process.env.HORIZON_URL;
const initialNetwork = process.env.NETWORK_PASSPHRASE;
afterEach(() => {
  if (initialNetwork === undefined) delete process.env.NETWORK_PASSPHRASE;
  else process.env.NETWORK_PASSPHRASE = initialNetwork;
  if (initialHorizon === undefined) delete process.env.HORIZON_URL;
  else process.env.HORIZON_URL = initialHorizon;
});
afterAll(() => {
  // A following suite imports the network guard. An absent variable must still be absent.
  expect(process.env.NETWORK_PASSPHRASE === initialNetwork).toBe(true);
  expect(process.env.HORIZON_URL === initialHorizon).toBe(true);
});

describe('studio emails', () => {
  it('escapes every character that could break out of HTML', () => {
    expect(escapeHtml('<a href="x">\'&\'</a>')).toBe('&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
  });

  it('escapes a hostile event name everywhere it appears in the HTML', () => {
    for (const email of allEmails('<script>alert(1)</script> & "Friends"')) {
      expect(email.html).not.toContain('<script>');
      expect(email.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;Friends&quot;');
      expect(email.text).toContain('<script>alert(1)</script> & "Friends"');
    }
  });

  it('formats times in the event zone with the zone named', () => {
    expect(formatEventTime(startsAt, 'America/New_York')).toBe('Saturday, December 19, 2026 at 6:00 PM EST');
    expect(formatEventTime(startsAt, 'Europe/Berlin')).toBe('Sunday, December 20, 2026 at 12:00 AM GMT+1');
  });

  it('falls back to UTC for a missing or unknown zone, and says so', () => {
    expect(formatEventTime(startsAt, null)).toBe('Saturday, December 19, 2026 at 11:00 PM UTC');
    expect(formatEventTime(startsAt, 'Mars/Olympus_Mons')).toBe('Saturday, December 19, 2026 at 11:00 PM UTC');
    const [invite] = allEmails('Volunteer Night', 'Mars/Olympus_Mons');
    expect(invite.text).toContain('Time zone: UTC');
  });

  it('shows the event times and the named zone in both HTML and text', () => {
    const [invite] = allEmails();
    for (const body of [invite.html, invite.text]) {
      expect(body).toContain('Saturday, December 19, 2026 at 6:00 PM EST');
      expect(body).toContain('Saturday, December 19, 2026 at 9:00 PM EST');
      expect(body).toContain('America/New York');
    }
  });

  it('makes the call to action the first link and repeats it as plain text', () => {
    const [invite, saved, savedNow, open, lastDay] = allEmails();
    expect(firstHref(invite.html)).toBe(escapeHtml(ticketUrl));
    expect(invite.text).toContain('View your ticket: ' + ticketUrl);
    for (const email of [saved, savedNow, open, lastDay]) {
      expect(firstHref(email.html)).toBe(claimUrl);
      expect(email.text).toContain('Collect your gift: ' + claimUrl);
    }
  });

  it('includes the gift amount in the body but keeps amounts and links out of the preview line', () => {
    for (const email of allEmails()) {
      expect(email.html).toContain('3 XLM');
      expect(email.text).toContain('Gift: 3 XLM');
      const line = preview(email.html);
      expect(line).toContain('Volunteer Night');
      expect(line).not.toMatch(/XLM|http|\d+ ?XLM/);
    }
  });

  it('never prints undefined or null', () => {
    for (const email of [...allEmails(), ...allEmails('Night', undefined as unknown as null)]) {
      for (const part of [email.subject, email.html, email.text]) expect(part).not.toMatch(/undefined|null|NaN/);
    }
  });

  it('keeps subjects on one line and uses the reminder wording guests already know', () => {
    const [invite, saved, , open, lastDay] = allEmails('Volunteer\r\nBcc: x@example.test');
    for (const email of [invite, saved, open, lastDay]) expect(email.subject).not.toMatch(/[\r\n]/);
    expect(invite.subject).toBe('You are invited: Volunteer Bcc: x@example.test');
    expect(open.subject).toBe('Redemption Now Open: Volunteer Bcc: x@example.test');
    expect(lastDay.subject).toBe('Last Day to Redeem: Volunteer Bcc: x@example.test');
  });

  it('says when a saved gift opens, or that it can be collected now', () => {
    const [, saved, savedNow] = allEmails();
    expect(saved.text).toContain('Opens: Saturday, December 19, 2026 at 9:00 PM EST');
    expect(savedNow.text).toContain('Opens: Now');
    expect(saved.text).toContain('Collect by: Thursday, December 24, 2026 at 9:00 PM EST');
  });

  it('declares light and dark support and an accessible document', () => {
    for (const { html } of allEmails()) {
      expect(html).toContain('<html lang="en">');
      expect(html).toContain('name="color-scheme" content="light dark"');
      expect(html).toContain('prefers-color-scheme: dark');
      expect(html).toMatch(/<title>[^<]+<\/title>/);
      expect(html).toContain('role="presentation"');
    }
  });

  it('labels test funds on Testnet', () => {
    // A public Testnet Horizon: an earlier test file in the same process may have left a loopback one (the simulator).
    const savedHorizon = process.env.HORIZON_URL;
    process.env.HORIZON_URL = 'https://horizon-testnet.stellar.org';
    try {
      process.env.NETWORK_PASSPHRASE = TESTNET;
      expect(allEmails()[0].text).toContain('Test XLM has no cash value.');
      process.env.NETWORK_PASSPHRASE = 'Public Global Stellar Network ; September 2015';
      expect(allEmails()[0].text).not.toContain('Test XLM');
    } finally {
      if (savedHorizon === undefined) delete process.env.HORIZON_URL;
      else process.env.HORIZON_URL = savedHorizon;
    }
  });

  it('refuses a link that is not http or https', () => {
    expect(() =>
      renderClaimReminderEmail({ kind: 'open', eventName: 'X', amount: '3', assetCode: 'XLM', claimUrl: 'javascript:alert(1)', expiresAt })
    ).toThrow(/http or https/);
  });
});

describe('gift email (STANDARD project)', () => {
  const gift = (overrides: Partial<Parameters<typeof renderGiftEmail>[0]> = {}) =>
    renderGiftEmail({
      projectName: 'Thank-you gifts',
      senderName: 'Grace Hopper',
      amount: '12.5',
      assetCode: 'XLM',
      claimUrl,
      expiresAt,
      timeZone: 'America/New_York',
      ...overrides,
    });

  it('names the sender, the amount, the deadline and its zone, with the personal link first', () => {
    const email = gift();
    expect(email.subject).toBe('Grace Hopper sent you a gift');
    expect(firstHref(email.html)).toBe(claimUrl);
    for (const line of [
      'Gift: 12.5 XLM',
      'Collect by: Thursday, December 24, 2026 at 9:00 PM EST',
      'Time zone: America/New York',
      'Collect your gift: ' + claimUrl,
    ]) {
      expect(email.text).toContain(line);
    }
    expect(email.html).toContain('12.5 XLM');
    for (const part of [email.text, email.html]) {
      expect(part.includes('If you do not collect it by Thursday, December 24, 2026 at 9:00 PM EST, this link stops working and the sender can take the gift back. This link is personal: anyone who has it can collect your gift, so please do not forward it.')).toBe(true);
    }
  });

  it('falls back to the project name without a sender, and treats a blank sender as none', () => {
    for (const senderName of [undefined, null, '  ']) {
      const email = gift({ senderName });
      expect(email.subject).toBe('You have a gift: Thank-you gifts');
      expect(email.text).toContain('You have a gift from Thank-you gifts.');
    }
  });

  it('keeps the amount, links and anything private out of the preview line', () => {
    const line = preview(gift().html);
    expect(line).toContain('Grace Hopper');
    expect(line).not.toMatch(/XLM|http|12\.5/);
  });

  it('escapes hostile names and keeps the subject on one line', () => {
    const email = gift({ senderName: '<b>Eve</b>\r\nBcc: x@example.test', projectName: '<script>x</script>' });
    expect(email.html).not.toMatch(/<script>|<b>Eve/);
    expect(email.html).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(email.subject).not.toMatch(/[\r\n]/);
  });

  it('never prints undefined or null', () => {
    for (const email of [gift(), gift({ senderName: undefined, timeZone: undefined })]) {
      for (const part of [email.subject, email.html, email.text]) expect(part).not.toMatch(/undefined|null|NaN/);
    }
  });

  it('words a gift reminder as a gift, and keeps the saved-spot wording by default', () => {
    const base = { kind: 'last_day' as const, eventName: 'Thank-you gifts', amount: '3', assetCode: 'XLM', claimUrl, expiresAt };
    const giftReminder = renderClaimReminderEmail({ ...base, passKind: 'GIFT' });
    expect(giftReminder.subject).toBe('Last day to collect your gift: Thank-you gifts');
    expect(giftReminder.text).toContain('The sender of this gift sent it to this address.');
    expect(giftReminder.text).not.toContain('save your spot');
    expect(firstHref(giftReminder.html)).toBe(claimUrl);
    expect(renderClaimReminderEmail(base).subject).toBe('Last Day to Redeem: Thank-you gifts');
  });
});

describe('a gift email with the sender\'s note', () => {
  const gift = (message?: string | null, senderName?: string | null) =>
    renderGiftEmail({ projectName: 'Thank-you gifts', senderName, message, amount: '5', assetCode: 'XLM', claimUrl, expiresAt });

  it('quotes the note, escaped, with its line breaks, under the sender\'s name', () => {
    const mail = gift('Thank you <3\nSee you & yours soon', 'Dana');
    expect(mail.html).toContain('A note from Dana');
    expect(mail.html).toContain('Thank you &lt;3<br>See you &amp; yours soon');
    expect(mail.text.includes('A note from Dana:\n> Thank you <3\n> See you & yours soon')).toBe(true);
    expect(preview(mail.html)).not.toContain('Thank you');
  });

  it('labels a note without a name, and leaves the block out when there is no note', () => {
    expect(gift('Hi').html).toContain('A note from the sender');
    for (const none of [undefined, null, '   ']) {
      const mail = gift(none);
      expect(mail.html).not.toContain('A note from');
      expect(mail.text).not.toContain('A note from');
    }
  });
});

describe('a personal gift never shows the recipient\'s address as its title (Docker review polish)', () => {
  const titled = 'Gift for jules-friend@example.test';
  it('heads the gift email with the sender, or with neutral words when there is no name', () => {
    const named = renderGiftEmail({ projectName: titled, senderName: 'Dana', message: 'For you', amount: '5', assetCode: 'XLM', claimUrl, expiresAt });
    expect(named.subject).toBe('Dana sent you a gift');
    expect(named.html).toContain('Dana sent you a gift');
    const nameless = renderGiftEmail({ projectName: titled, amount: '5', assetCode: 'XLM', claimUrl, expiresAt });
    expect(nameless.subject).toBe('You have a gift');
    for (const mail of [named, nameless]) {
      expect(mail.html).not.toContain('jules-friend@example.test');
      expect(mail.text).not.toContain('jules-friend@example.test');
    }
    // A host's own project name is still shown.
    expect(renderGiftEmail({ projectName: 'Thank-you gifts', amount: '5', assetCode: 'XLM', claimUrl, expiresAt }).subject).toBe(
      'You have a gift: Thank-you gifts'
    );
  });

  it('keeps the address out of the gift reminder too', () => {
    for (const kind of ['open', 'last_day'] as const) {
      const mail = renderClaimReminderEmail({ kind, passKind: 'GIFT', eventName: titled, amount: '5', assetCode: 'XLM', claimUrl, expiresAt });
      expect(mail.subject + mail.html + mail.text).not.toContain('jules-friend@example.test');
    }
  });
});

describe('the network line follows the network mode (Docker review polish)', () => {
  const gift = () => renderGiftEmail({ projectName: 'Thank-you gifts', amount: '5', assetCode: 'XLM', claimUrl, expiresAt });

  it('names the local simulation when Horizon is on loopback', () => {
    process.env.NETWORK_PASSPHRASE = TESTNET;
    process.env.HORIZON_URL = 'http://127.0.0.1:28000';
    expect(gift().text).toContain('This gift was sent on a local simulation of Stellar. No real money moved.');
    expect(gift().text).not.toContain('Stellar test network');
  });

  it('names Stellar Testnet on a public Testnet Horizon', () => {
    process.env.NETWORK_PASSPHRASE = TESTNET;
    process.env.HORIZON_URL = 'https://horizon-testnet.stellar.org';
    expect(gift().text).toContain('Gifts are paid on the Stellar test network. Test XLM has no cash value.');
  });
});
