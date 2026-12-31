import { describe, it, expect } from 'vitest';
import { carriedFrom, startsFromSchema, type RunAgainSource, type StartsFrom } from '../run-again.js';

// The copying rule of "Run it again", one field at a time, and the one shape the stored start of a
// draft (Project.startsFrom) may have. Every name here is a test persona.
const LOOK = { version: 1, assetVersion: 2, wrap: 'card', skin: 'signature', reveal: 'unfold', celebration: 'confetti' } as const;
const TEMPLATE = 'Thank you for helping at launch night.';
const SIGNED = 'The NovaGift volunteers desk';
const MAYA = { name: 'Maya (test persona)', email: 'maya@inbox.test', wallet: null, amount: '3' };
const LEE = { name: 'Lee (test persona)', email: 'lee@inbox.test', wallet: null, amount: '3' };
const ARI_WALLET = 'GDB5BHCVWVENEYBE73TT6FR35IYNJBYGKJTQ2O6BHF6CDMN66UVEJEHG';
const OTHER_WALLET = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const ARI = { name: 'Ari (test persona)', email: null, wallet: ARI_WALLET, amount: '3' };
const KEYS = ['note', 'presentation', 'senderName', 'suggestedAmount', 'suggestedCount', 'wordsLeftBehind'];

const standard = (over: Partial<RunAgainSource> = {}, metadata: unknown = { presentation: LOOK, note: TEMPLATE, senderName: SIGNED }): RunAgainSource => ({
  kind: 'STANDARD',
  assetCode: 'XLM',
  event: { eventType: 'DIRECT', poolSize: 1, amountAtomic: 90_000_000n, metadata },
  recipients: [MAYA, LEE, ARI],
  ...over,
});
const qrEvent = (metadata: unknown = { presentation: LOOK }): RunAgainSource => ({
  kind: 'QR_EVENT',
  assetCode: 'XLM',
  event: { eventType: 'POOL', poolSize: 3, amountAtomic: 30_000_000n, metadata },
  recipients: [],
});
const start = (over: Partial<StartsFrom> = {}): StartsFrom => ({
  presentation: LOOK, note: null, senderName: null, suggestedAmount: '3', suggestedCount: 3, wordsLeftBehind: null, ...over,
});
/** Everything a reusable message may not hold: in a sentence a host could have written, and in a signature. */
const PRIVATE_DETAILS: Array<[string, string, string, string]> = [
  ['an email address', 'Questions go to desk@novagift.test please.', 'desk@novagift.test', 'desk@novagift.test'],
  ['a wallet address', 'Send it back to ' + OTHER_WALLET + ' if unused.', OTHER_WALLET, OTHER_WALLET],
  ['a deposit memo', 'Funded with memo NG-ABCDEFGHJK last time.', 'NG-ABCDEFGHJK', 'Memo NG-ABCDEFGHJK'],
  ['a link', 'Collect it at https://novagift.test/claim-pass/abc123 today.', 'claim-pass', 'https://novagift.test/desk'],
  ['a link without its scheme', 'See www.novagift.test for the rest.', 'www.novagift.test', 'www.novagift.test'],
  ['a date in digits', 'See you again on 2026-12-24.', '2026-12-24', 'Since 2026-12-24'],
  ['a date with slashes', 'See you again on 24/12/2026.', '24/12/2026', 'Since 24/12/2026'],
  ['a date with a month name', 'See you again on December 24.', 'December 24', 'The December 24 team'],
  // The independent review's inputs (B1): a day with st, nd, rd or th; a date of two parts; with dashes; year first with slashes.
  ['a date with an ordinal day', 'See you on December 24th!', 'December 24th', 'The December 24th team'],
  ['a short month and an ordinal day', 'See you Dec 24th, 2026', 'Dec 24th', 'Since Dec 24th'],
  ['a date of two parts', 'See you 12/24 at 6pm', '12/24', 'Team 12/24'],
  ['a date with dashes, day first', 'See you 24-12-2026', '24-12-2026', 'Since 24-12-2026'],
  ['a date with slashes, year first', 'See you 2026/12/24', '2026/12/24', 'Since 2026/12/24'],
  // Two costs of those forms, on the safe side: these are left behind too.
  ['two numbers that read like a date', 'We are open 24/7.', '24/7', 'Open 24/7'],
  ['a version number', 'Version 1.5 is out.', '1.5', 'Team 1.5'],
  // The stricter rule (review S1): no digit at all, no "@", "/" or "*", no dotted token, no payment reference, no long unbroken run of letters.
  ['a phone number', 'Call the desk on +1 415 555 0134.', '415 555 0134', 'Desk 415.555.0134'],
  ['a street address', 'We meet at 12 Rue de la Paix, flat 4, 75002 Paris.', '12 Rue de la Paix', 'Flat 4, Rue de la Paix'],
  ['an address with a space before the at sign', 'Write to desk @ example.com any time.', 'desk @', 'desk @ example'],
  ['a link without scheme or www', 'Open novagift.app/gift/8f3a9c to see it.', 'novagift.app', 'novagift.app'],
  ['a short link', 'Photos are at bit.ly/3xYz for a week.', 'bit.ly', 'bit.ly/abc'],
  ['a domain alone', 'More on example.com soon.', 'example.com', 'example.com'],
  ['a payment reference without its prefix', 'Paid under ABCDEFGH23 last time.', 'ABCDEFGH23', 'Ref ABCDEFGH23'],
  ['a payment reference with spaces', 'Paid under NG - ABCDEFGHJK last time.', 'ABCDEFGHJK', 'NG - ABCDEFGHJK'],
  ['a wallet address in lower case', 'Send it to ' + OTHER_WALLET.toLowerCase() + ' please.', OTHER_WALLET.toLowerCase(), OTHER_WALLET.toLowerCase()],
  ['a wallet address of letters only', 'Send it to G' + 'ABCDEFGHJKLMNPQRSTUVWXYZ'.repeat(3).slice(0, 55) + ' please.', 'GABCDEFGHJKLMNPQRSTUVWXYZABCDEFGH', 'G' + 'ABCDEFGHJKLMNPQRSTUVWXYZ'.repeat(3).slice(0, 55)],
  ['a federation address', 'Tip the desk at desk*lobstr.co if you like.', 'desk*lobstr', 'desk*lobstr.co'],
  ['a date with the month in capitals', 'See you on 24 DECEMBER.', '24 DECEMBER', 'Since 24 DECEMBER'],
  ['a date in another language', 'Rendez-vous le 24 décembre.', '24 décembre', 'Depuis le 24 décembre'],
  ['a weekday and a day', 'See you on Friday the 24th.', 'the 24th', 'Friday the 24th crew'],
  ['a year', 'Happy New Year 2026!', '2026', 'Class of 2026'],
  ['a time of day', 'Doors open at 18:30.', '18:30', 'The 18:30 crew'],
  ['a count', 'The top 10 may win a second gift.', '10', 'Top 10 team'],
  ['a slash between words', 'Bring a friend and/or a snack.', 'and/or', 'Desk/Team'],
];

describe('carriedFrom: what Run it again takes from a project', () => {
  const VINYL = { version: 1, assetVersion: 4, wrap: 'present', skin: 'silver', reveal: 'unfold', celebration: 'confetti' } as const;

  it('I-2 a ribbon initial chosen for one person stays behind, as their message does; the design itself is carried', () => {
    const one = carriedFrom(standard({ recipients: [MAYA] }, { presentation: { ...VINYL, initial: 'M' } }));
    expect(one.startsFrom?.presentation).toEqual(VINYL);
    expect(JSON.stringify(one)).not.toContain('initial');
    // Given to several people, or on an event's tickets, it was the host's choice for everyone and belongs to the look.
    for (const several of [standard({}, { presentation: { ...VINYL, initial: 'N' } }), qrEvent({ presentation: { ...VINYL, initial: 'N' } })]) {
      expect(carriedFrom(several).startsFrom?.presentation).toEqual({ ...VINYL, initial: 'N' });
    }
  });

  it('I-1 a QR event gives its kind and asset, a budget of amount times count, and a start of its look, per-gift amount and gift count', () => {
    expect(carriedFrom(qrEvent())).toEqual({ kind: 'QR_EVENT', assetCode: 'XLM', budget: '9', startsFrom: start() });
    const odd = carriedFrom({ ...qrEvent(), event: { eventType: 'CHECKIN', poolSize: 7, amountAtomic: 12_500_000n, metadata: null } });
    expect([odd.budget, odd.startsFrom]).toEqual(['8.75', start({ presentation: null, suggestedAmount: '1.25', suggestedCount: 7 })]);
  });

  it('I-1 a Standard project sent to several people gives a start of its look, its message and signature, the amount they share and their number', () => {
    expect(carriedFrom(standard())).toEqual({ kind: 'STANDARD', assetCode: 'XLM', budget: '9', startsFrom: start({ note: TEMPLATE, senderName: SIGNED }) });
  });

  it('I-2 the answer has exactly four fields and the start exactly six, whatever else the project holds', () => {
    const loaded = { ...standard(), id: 'original-id', name: 'Original name', status: 'ENDED', budget: '500', ownerWallet: ARI_WALLET, issueAt: new Date() };
    const carried = carriedFrom(loaded as RunAgainSource);
    expect(Object.keys(carried).sort()).toEqual(['assetCode', 'budget', 'kind', 'startsFrom']);
    expect(Object.keys(carried.startsFrom!).sort()).toEqual(KEYS);
    expect(JSON.stringify(carried)).not.toMatch(/original-id|Original name|ENDED|500/);
  });

  it('I-2 a gift written to one person gives no words, neither the note nor the signature, and the start says why', () => {
    const personal = carriedFrom(standard({ recipients: [MAYA] }, { presentation: LOOK, note: 'Happy birthday, see you on Friday', senderName: 'Your cousin' }));
    expect(personal.startsFrom).toEqual(start({ suggestedCount: 1, wordsLeftBehind: 'not_to_several' }));
    expect(personal.budget).toBe('3');
    const nobody = carriedFrom(standard({ recipients: [] }));
    expect([nobody.startsFrom, nobody.budget]).toEqual([start({ suggestedAmount: null, suggestedCount: null, wordsLeftBehind: 'not_to_several' }), '0']);
    // Nothing was left behind when there was nothing: the reason stays empty.
    expect(carriedFrom(standard({ recipients: [MAYA] }, { presentation: LOOK })).startsFrom?.wordsLeftBehind).toBeNull();
  });

  it.each([
    ['a first name', 'Thank you Maya, and everyone at the desk.'],
    ['a first name in other letter case', 'thank you LEE and friends'],
    ['an email address', 'Questions go to lee@inbox.test please.'],
    ['a wallet address', 'Paid to ' + ARI_WALLET + ' as agreed.'],
  ])('I-2 a message that names a recipient by %s is not carried, and the start says why', (_what, note) => {
    const { startsFrom } = carriedFrom(standard({}, { presentation: LOOK, note, senderName: SIGNED }));
    // The signature names nobody, so it stays; the look and the suggestions are untouched.
    expect(startsFrom).toEqual(start({ senderName: SIGNED, wordsLeftBehind: 'names_recipient' }));
  });

  it.each([
    ['two-letter names', ['Li Na', 'Bo Yu'], 'Li and Bo, thank you both for everything.'],
    ['a two-letter family name', ['Li Na', 'Bo Yu'], 'Thanks to the Yu family and friends.'],
    ['a name typed without its accents', ['José Álvarez', 'Zoë Ünal'], 'Dear Jose and Zoe, thank you.'],
    ['a name with its accents, stored without', ['Jose Alvarez', 'Zoe Unal'], 'Dear José and Zoë, thank you.'],
    ['a name in the other Unicode form (a letter followed by a combining accent)', ['José Álvarez', 'Zoë Ünal'], 'Dear Jose\u{301}, thank you.'],
    ['a name in capitals without accents', ['José Álvarez', 'Zoë Ünal'], 'THANK YOU ALVAREZ FAMILY'],
  ])('I-2 a message that names a recipient by %s is not carried (review B1)', (_what, names, note) => {
    const recipients = names.map((name, index) => ({ name, email: 'guest' + index + '@inbox.test', wallet: null, amount: '3' }));
    const { startsFrom } = carriedFrom(standard({ recipients }, { presentation: LOOK, note, senderName: SIGNED }));
    expect(startsFrom).toEqual(start({ suggestedCount: 2, senderName: SIGNED, wordsLeftBehind: 'names_recipient' }));
  });

  it('I-2 a signature that names a recipient is not carried, and the message beside it is', () => {
    const { startsFrom } = carriedFrom(standard({}, { note: TEMPLATE, senderName: 'From Ari with thanks' }));
    expect([startsFrom?.note, startsFrom?.senderName, startsFrom?.wordsLeftBehind]).toEqual([TEMPLATE, null, 'names_recipient']);
  });

  it.each(PRIVATE_DETAILS)('I-2 through the rule: a message that holds %s is not carried, nor a signature that does', (_what, text, detail, signature) => {
    const asNote = carriedFrom(standard({}, { presentation: LOOK, note: text, senderName: SIGNED }));
    expect(asNote.startsFrom).toEqual(start({ senderName: SIGNED, wordsLeftBehind: 'private_detail' }));
    expect(JSON.stringify(asNote)).not.toContain(detail);
    const asSignature = carriedFrom(standard({}, { presentation: LOOK, note: TEMPLATE, senderName: signature }));
    expect(asSignature.startsFrom).toEqual(start({ note: TEMPLATE, wordsLeftBehind: 'private_detail' }));
    expect(JSON.stringify(asSignature)).not.toContain(signature);
  });

  it('I-2 a recipient stored under an email address is recognised by the name part of it, never by its domain', () => {
    const byEmail = [{ name: 'noor.k+gift@inbox.test', email: 'noor.k+gift@inbox.test', wallet: null, amount: '3' }, LEE];
    expect(carriedFrom(standard({ recipients: byEmail }, { note: 'For Noor, with thanks.' })).startsFrom?.note).toBeNull();
    expect(carriedFrom(standard({ recipients: byEmail }, { note: 'Your inbox has the details.' })).startsFrom?.note).toBe('Your inbox has the details.');
    // Part of a longer word is not a name: "Lee" is not found in "sleeves".
    expect(carriedFrom(standard({ recipients: byEmail }, { note: 'Roll up your sleeves.' })).startsFrom?.note).toBe('Roll up your sleeves.');
  });

  it('I-2 plain words are carried: sentences, accents, line breaks, emoji, a month as a verb, short abbreviations', () => {
    const plain = [
      'Roll up your sleeves.', 'Thank you, all of you!', 'It may rain, so bring a coat.', 'Merci à toutes et à tous, à bientôt.',
      'Thank you.\nSee you next time.', 'Thank you 💙', 'Bring snacks, e.g. fruit, i.e. something to share.',
    ];
    for (const note of plain) {
      expect(carriedFrom(standard({}, { note })).startsFrom?.note).toBe(note);
      expect(startsFromSchema.safeParse(start({ note })).success, note).toBe(true);
    }
  });

  it.each([
    ['a zero-width space inside a name', 'Thank you Ma\u{200B}ya and friends.'],
    ['a soft hyphen inside a name', 'Thank you Ma\u{AD}ya and friends.'],
    ['a one-letter name word', 'Plan K is ready, thank you.'],
  ])('I-2 a message that names a recipient through %s is not carried (review S1)', (_what, note) => {
    const recipients = [MAYA, { name: 'Noor K', email: 'noor@inbox.test', wallet: null, amount: '3' }];
    expect(carriedFrom(standard({ recipients }, { presentation: LOOK, note })).startsFrom).toEqual(start({ suggestedCount: 2, wordsLeftBehind: 'names_recipient' }));
  });

  it('what no rule of this kind can see is still carried, and is the host\'s to catch in the notice: a nickname, another script, a date in words, an address spelled out', () => {
    const recipients = [{ name: 'Robert Smith', email: 'robert@inbox.test', wallet: null, amount: '3' }, { name: 'Maria Petrova', email: 'maria@inbox.test', wallet: null, amount: '3' }];
    for (const note of ['Dear Bob, thank you.', 'Дорогая Мария, спасибо.', 'See you on december the twenty-fourth.', 'Write to the desk at example dot com.', 'See you tomorrow.']) {
      expect(carriedFrom(standard({ recipients }, { note })).startsFrom?.note, note).toBe(note);
    }
  });

  it("I-2 a QR event's stored words are not carried: no screen writes them, so nobody can say whom they were for", () => {
    expect(carriedFrom(qrEvent({ presentation: LOOK, note: TEMPLATE, senderName: SIGNED })).startsFrom).toEqual(start());
  });

  it('I-2 the sender time zone, the legacy skin and every other stored key are left behind', () => {
    const stored = { presentation: LOOK, note: TEMPLATE, senderName: SIGNED, timeZone: 'America/Toronto', skinId: 'coral', venue: 'Room 4', remindedAt: '2026-12-01' };
    const text = JSON.stringify(carriedFrom(standard({}, stored)));
    for (const left of ['America/Toronto', 'coral', 'Room 4', '2026-12-01', 'timeZone', 'venue']) expect(text).not.toContain(left);
    expect(carriedFrom(standard({}, { skinId: 'coral' })).startsFrom?.presentation).toBeNull();
    expect(carriedFrom(standard({}, { presentation: { ...LOOK, skin: 'not-a-skin' } })).startsFrom?.presentation).toBeNull();
    expect(carriedFrom(standard({}, 'not an object')).startsFrom?.presentation).toBeNull();
  });

  it('I-2 gifts of different amounts give their number and their total, and no per-gift amount', () => {
    const carried = carriedFrom(standard({ recipients: [MAYA, { ...LEE, amount: '5.5' }, { ...ARI, amount: '1.0000001' }] }));
    expect([carried.startsFrom?.suggestedAmount, carried.startsFrom?.suggestedCount, carried.budget]).toEqual([null, 3, '9.5000001']);
  });

  it('I-2 the whole total held on a Standard ledger is never offered as the amount of one gift', () => {
    const carried = carriedFrom(standard({ recipients: [MAYA, LEE] }));
    expect([carried.startsFrom?.suggestedAmount, carried.startsFrom?.suggestedCount, carried.budget]).toEqual(['3', 2, '6']);
  });

  it('I-2 an amount that is not exact to 7 decimals gives no amount and no total', () => {
    const carried = carriedFrom(standard({ recipients: [MAYA, { ...LEE, amount: '3.00000001' }] }));
    expect([carried.startsFrom?.suggestedAmount, carried.startsFrom?.suggestedCount, carried.budget]).toEqual([null, 2, '0']);
  });

  it('reads an amount held as a database decimal without rounding it', () => {
    const decimal = (text: string) => ({ toFixed: () => text });
    const carried = carriedFrom(standard({ recipients: [{ ...MAYA, amount: decimal('2.5') }, { ...LEE, amount: decimal('2.5000000') }] }));
    expect([carried.startsFrom?.suggestedAmount, carried.startsFrom?.suggestedCount, carried.budget]).toEqual(['2.5', 2, '5']);
  });

  it('a project that was never set up gives its kind and asset, a zero budget and no start at all', () => {
    expect(carriedFrom({ kind: 'QR_EVENT', assetCode: 'XLM', event: null, recipients: [] })).toEqual({ kind: 'QR_EVENT', assetCode: 'XLM', budget: '0', startsFrom: null });
  });
});

describe('startsFromSchema: the one shape the stored start of a draft may have', () => {
  it('I-2 accepts what the rule gives, for both kinds of project, and gives it back unchanged', () => {
    for (const source of [qrEvent(), standard(), standard({ recipients: [MAYA] }), standard({ recipients: [MAYA, { ...LEE, amount: '5' }] })]) {
      const { startsFrom } = carriedFrom(source);
      expect(startsFromSchema.parse(startsFrom)).toEqual(startsFrom);
    }
  });

  it.each([
    ['an email', { email: 'maya@inbox.test' }],
    ['a recipient', { recipient: { name: 'Maya (test persona)', email: 'maya@inbox.test' } }],
    ['a wallet', { wallet: ARI_WALLET }],
    ['a deposit memo', { depositMemo: 'NG-ABCDEFGHJK' }],
    ['a claim link', { claimUrl: 'https://novagift.test/claim-pass/abc123' }],
    ['a date', { startAt: '2026-12-24T18:30:00.000Z' }],
    ['a time zone', { timeZone: 'America/Toronto' }],
    ['a name', { name: 'Original name' }],
    ['the original project', { projectId: 'coriginal0000000000000000' }],
    ['a budget', { budget: '500' }],
  ])('I-2 refuses a start with any key beyond the six: %s', (_what, extra) => {
    expect(startsFromSchema.safeParse({ ...start(), ...extra }).success).toBe(false);
  });

  it.each(PRIVATE_DETAILS)('I-2 refuses a start whose message or signature holds %s, even if the rule were passed by', (_what, text, _detail, signature) => {
    expect(startsFromSchema.safeParse(start({ note: text })).success).toBe(false);
    expect(signature.length).toBeLessThanOrEqual(60);
    expect(startsFromSchema.safeParse(start({ senderName: signature })).success).toBe(false);
    // The same start without the detail is accepted: it is the detail that is refused, nothing else about it.
    expect(startsFromSchema.safeParse(start({ note: TEMPLATE, senderName: SIGNED })).success).toBe(true);
  });

  it('I-2 refuses a value that is not what its key says: an address as an amount, a date as a count, free text as a look', () => {
    const wrong: Array<Partial<Record<keyof StartsFrom, unknown>>> = [
      { suggestedAmount: 'maya@inbox.test' }, { suggestedAmount: '2026-12-24' }, { suggestedAmount: '-3' }, { suggestedAmount: 3 }, { suggestedAmount: '3.00000001' },
      { suggestedCount: 0 }, { suggestedCount: 1.5 }, { suggestedCount: '3' }, { suggestedCount: -2 },
      { presentation: { ...LOOK, email: 'maya@inbox.test' } }, { presentation: { ...LOOK, skin: 'not-a-skin' } }, { presentation: 'signature' },
      { note: '' }, { note: 'x'.repeat(501) }, { note: 7 }, { senderName: 'x'.repeat(61) },
      { wordsLeftBehind: 'because maya@inbox.test' }, { wordsLeftBehind: true },
    ];
    for (const over of wrong) expect(startsFromSchema.safeParse({ ...start(), ...over }).success, JSON.stringify(over)).toBe(false);
    for (const missing of KEYS) {
      const partial: Record<string, unknown> = { ...start() };
      delete partial[missing];
      expect(startsFromSchema.safeParse(partial).success, 'without ' + missing).toBe(false);
    }
    for (const notAnObject of [null, 'a start', 7, [start()]]) expect(startsFromSchema.safeParse(notAnObject).success).toBe(false);
  });
});
