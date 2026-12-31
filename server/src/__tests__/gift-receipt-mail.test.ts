// @vitest-environment jsdom
// The receipt a guest gets by email once the payment of an emailed gift or a saved spot is on the ledger.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fallbackText as pageFallbackText } from '../../../src/lib/payoutDelivery';
import { shortAddress as pageShortAddress } from '../../../src/lib/stellarAddress';
import { FALLBACK_SENTENCES, receiptEmailOf, type PaidGift } from '../lib/gift-receipt.js';
import { mailReference, type StudioEmail } from '../lib/studio-emails.js';

const SIMULATION = 'http://127.0.0.1:28000';
const TESTNET = 'https://horizon-testnet.stellar.org';
const PASSPHRASE = 'Test SDF Network ; September 2015';
const WALLET = 'GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSWXYZ';
const HASH = '0123456789abcdef'.repeat(4);
const LOCAL = 'Recorded on the local simulation, so there is no public explorer page for it.';

const saved = { HORIZON_URL: process.env.HORIZON_URL, NETWORK_PASSPHRASE: process.env.NETWORK_PASSPHRASE };
beforeEach(() => {
  process.env.HORIZON_URL = SIMULATION;
  process.env.NETWORK_PASSPHRASE = PASSPHRASE;
});
afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

type Change = Omit<Partial<PaidGift>, 'payload'> & { payload?: Record<string, unknown> };
/** An emailed gift of 3 XLM from Jules, paid at 6:00 PM in New York. */
function paid({ payload, ...row }: Change = {}): PaidGift {
  return {
    txHash: HASH,
    confirmedAt: new Date('2036-12-19T23:00:00Z'),
    passId: 'cktest0000giftpass0000001',
    projectName: 'Gift for sam@example.test',
    metadata: { senderName: 'Jules', note: 'For the long nights.', timeZone: 'America/New_York' },
    eventTimeZone: null,
    ...row,
    payload: {
      sponsorType: 'GIFT', recipient: WALLET, amount: '3', amountAtomic: '30000000', assetCode: 'XLM', claimId: 'cktest0000giftpass0000001',
      projectId: 'p', deliveredAsset: 'XLM', deliveredAmountAtomic: '30000000', ...payload,
    },
  };
}
const spot = ({ payload, ...row }: Change = {}) =>
  paid({ projectName: 'Volunteer Night', metadata: null, eventTimeZone: 'America/New_York', ...row, payload: { sponsorType: 'CLAIM_PASS', ...payload } });

const row = (mail: StudioEmail, label: string) => mail.text.split('\n').filter((line) => line.startsWith(label + ': ')).map((line) => line.slice(label.length + 2));
const parse = (mail: StudioEmail) => new DOMParser().parseFromString(mail.html, 'text/html');
/** The rows of the HTML's table, as a reader sees them. */
const rows = (mail: StudioEmail): Record<string, string> =>
  Object.fromEntries(Array.from(parse(mail).querySelectorAll('th'), (th) => [th.textContent ?? '', th.nextElementSibling?.textContent ?? '']));
const shown = (mail: StudioEmail) => parse(mail).body.textContent!.replace(/\s+/g, ' ');

describe('what the receipt says', () => {
  it('an emailed gift: what was delivered, from whom, when, to which wallet, and the whole hash', () => {
    const mail = receiptEmailOf(paid());
    expect(mail.subject).toBe('Receipt: your gift from Jules');
    const facts = {
      Delivered: '3 XLM',
      'Sent to': 'GABC…WXYZ',
      Confirmed: 'Friday, December 19, 2036 at 6:00 PM EST',
      'Time zone': 'America/New York',
      'Transaction hash': HASH,
      Reference: mailReference('cktest0000giftpass0000001'),
    };
    expect(rows(mail)).toEqual(facts);
    for (const [label, value] of Object.entries(facts)) expect(row(mail, label), label).toEqual([value]);
    for (const part of [shown(mail), mail.text]) {
      expect(part).toContain('Your gift was paid');
      expect(part).toContain('Your gift from Jules was paid to the wallet below. This is your receipt.');
      expect(part).toContain('If you did not collect this gift yourself, tell the person who sent it.');
      expect(part).toContain('Jules sent this gift to this address.');
    }
  });

  it('a saved spot: the event is named, in the time zone of the event', () => {
    const mail = receiptEmailOf(spot());
    expect(mail.subject).toBe('Receipt: your gift from Volunteer Night');
    expect(row(mail, 'Confirmed')).toEqual(['Friday, December 19, 2036 at 6:00 PM EST']);
    for (const part of [shown(mail), mail.text]) {
      expect(part).toContain('Your gift from Volunteer Night was paid to the wallet below.');
      expect(part).toContain('If you did not collect this gift yourself, tell the event host.');
      expect(part).toContain('A spot was saved with NovaGift using this address.');
      expect(part).not.toContain('You asked'); // anybody can have typed the address
    }
  });

  it('a payment in USDC: the USDC the ledger delivered, and the XLM it was converted from', () => {
    const mail = receiptEmailOf(paid({ payload: { requestedAsset: 'USDC', deliveredAsset: 'USDC', deliveredAmountAtomic: '66100000' } }));
    expect(rows(mail)).toMatchObject({ Delivered: '6.61 USDC', 'Converted from': '3 XLM' });
    expect([row(mail, 'Delivered'), row(mail, 'Converted from')]).toEqual([['6.61 USDC'], ['3 XLM']]);
    expect(mail.text).not.toContain('Paid in XLM');
  });

  // Every reason the payout worker can record: the type of the mail's table asks for each of them.
  const EVERY_REASON = Object.keys(FALLBACK_SENTENCES);
  it('has a sentence of its own for every reason, on the page too', () => {
    expect(EVERY_REASON).toHaveLength(10);
    const sentences = [...EVERY_REASON, 'a_reason_not_known'].map(pageFallbackText);
    expect(new Set(sentences).size).toBe(sentences.length);
  });

  it.each([...EVERY_REASON, 'a_reason_not_known', undefined])(
    'USDC was asked for and XLM came: the amount in XLM, and the reason in the words of the receipt page (%s)', (fallbackReason) => {
      const mail = receiptEmailOf(paid({ payload: { requestedAsset: 'USDC', fallbackReason } }));
      expect(row(mail, 'Delivered')).toEqual(['3 XLM']);
      expect(row(mail, 'Converted from')).toEqual([]);
      const reason = pageFallbackText(fallbackReason);
      expect(reason).toMatch(/^Paid in XLM: /);
      for (const part of [shown(mail), mail.text]) expect(part).toContain('This is your receipt. ' + reason);
    });

  it('a payment confirmed before deliveries were recorded still says the XLM of the gift', () => {
    const mail = receiptEmailOf(paid({ payload: { deliveredAsset: undefined, deliveredAmountAtomic: undefined, amountAtomic: undefined, amount: '12.5000001' } }));
    expect(row(mail, 'Delivered')).toEqual(['12.5000001 XLM']);
  });

  it('shortens the wallet as the receipt page does', () => {
    expect(row(receiptEmailOf(paid()), 'Sent to')).toEqual([pageShortAddress(WALLET)]);
  });
});

describe('where the payment can be looked up', () => {
  it('on Testnet: one button to the transaction on Stellar Expert, and the same link to copy', () => {
    process.env.HORIZON_URL = TESTNET;
    const mail = receiptEmailOf(paid());
    const url = 'https://stellar.expert/explorer/testnet/tx/' + HASH;
    expect(Array.from(parse(mail).querySelectorAll('a'), (a) => [a.textContent, a.getAttribute('href')])).toEqual([['View on Stellar Expert', url], [url, url]]);
    expect(mail.text).toContain('View on Stellar Expert: ' + url);
    expect(mail.text + shown(mail)).not.toContain(LOCAL);
    expect(mail.text).toContain('Gifts are paid on the Stellar test network. Test XLM has no cash value.');
  });

  it('in the simulation: no link at all, the words of the receipt page, and the notice of the other mails', () => {
    for (const mail of [receiptEmailOf(paid()), receiptEmailOf(spot())]) {
      expect(mail.html).not.toMatch(/<a[ >]|href|http/);
      expect(mail.text).not.toMatch(/https?:|If the button does not work/);
      for (const part of [shown(mail), mail.text]) {
        expect(part).toContain(LOCAL);
        expect(part).toContain('This gift was sent on a local simulation of Stellar. No real money moved.');
      }
    }
  });
});

describe('what the receipt never says', () => {
  it('no note, no address, no whole wallet, no link that collects or replies', () => {
    for (const horizon of [SIMULATION, TESTNET]) {
      process.env.HORIZON_URL = horizon;
      for (const mail of [receiptEmailOf(paid()), receiptEmailOf(spot({ metadata: { note: 'For the long nights.' } }))]) {
        for (const part of [mail.subject, mail.html, mail.text]) {
          expect(part).not.toMatch(/For the long nights|[^\s@>]+@[^\s@<{]+\.test|claim-pass|qr-claim|\/gift\/|undefined|null|NaN/);
          expect(part).not.toContain(WALLET);
        }
      }
    }
  });

  it('keeps amounts, the wallet and the hash out of the line an inbox shows beside the subject', () => {
    const preview = parse(receiptEmailOf(paid())).querySelector('[aria-hidden]')!.textContent!;
    expect(preview).toContain('Your gift from Jules was paid.');
    expect(preview).not.toMatch(/XLM|GABC|0123|NG-/);
  });
});

describe('names', () => {
  it('without a sender name: the title of the gift, or a plain sentence, and never the address it was named after', () => {
    expect(receiptEmailOf(paid({ projectName: 'Thank-you gifts', metadata: {} })).subject).toBe('Receipt: your gift from Thank-you gifts');
    for (const bare of [
      paid({ metadata: null }), paid({ metadata: {} }), paid({ metadata: { senderName: ' \u{202e}\n' } }), paid({ metadata: 'not an object' }),
      paid({ projectName: '', metadata: { senderName: 7, timeZone: 9 } }), paid({ projectName: null, metadata: null }), paid({ projectName: 'Gift to a wallet', metadata: null }),
    ]) {
      const mail = receiptEmailOf(bare);
      expect(mail.subject).toBe('Receipt: your gift');
      expect(mail.text).toContain('Your gift was paid to the wallet below. This is your receipt.');
      expect(mail.text).toContain('Sent with NovaGift');
      expect(row(mail, 'Time zone')).toEqual(['UTC']);
      expect(mail.html + mail.text).not.toMatch(/sam@|undefined|null/);
    }
  });

  it('an event without a name is called what the other mails call it, and an unknown time zone is UTC', () => {
    for (const projectName of ['', ' \u{2067}\n', null]) expect(receiptEmailOf(spot({ projectName })).subject).toBe('Receipt: your gift from NovaGift event');
    expect(row(receiptEmailOf(spot({ eventTimeZone: 'Mars/Base' })), 'Confirmed')).toEqual(['Friday, December 19, 2036 at 11:00 PM UTC']);
  });

  it('folds line breaks, drops direction marks and escapes markup, for a sender and for an event', () => {
    const name = 'Maya <b dir="rtl">שלום</b> &\r\nDelivered: 9 XLM\u{2028}Reference: NG-0000-0000\u{202e}';
    const clean = 'Maya <b dir="rtl">שלום</b> & Delivered: 9 XLM Reference: NG-0000-0000';
    for (const mail of [receiptEmailOf(paid({ metadata: { senderName: name } })), receiptEmailOf(spot({ projectName: name }))]) {
      expect(mail.subject).toBe('Receipt: your gift from ' + clean);
      expect(row(mail, 'Delivered')).toEqual(['3 XLM']);
      expect(row(mail, 'Reference')).toHaveLength(1);
      expect(parse(mail).querySelectorAll('b')).toHaveLength(0);
      expect(parse(mail).querySelectorAll('th')).toHaveLength(6);
      expect(shown(mail)).toContain(clean);
    }
  });
});

it('an amount that is no amount, or a payment without a wallet, is refused: no mail with a wrong fact can be made', () => {
  expect(() => receiptEmailOf(paid({ payload: { deliveredAmountAtomic: 'three' } }))).toThrow();
  expect(() => receiptEmailOf(paid({ payload: { recipient: undefined } }))).toThrow();
});
