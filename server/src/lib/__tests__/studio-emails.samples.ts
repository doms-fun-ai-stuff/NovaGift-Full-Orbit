/**
 * One example of every Studio mail, made of test values only: no real address, link, ticket code or id.
 *
 * fixtures/studio-emails-before-s29/ holds these same examples as the layout rendered them before the NovaGift
 * layout (S29), so a test can show that every sentence, link and line of the old mails is still there.
 */
import {
  renderBoundGiftEmail,
  renderClaimReminderEmail,
  renderGiftEmail,
  renderInviteEmail,
  renderSpotSavedEmail,
  type StudioEmail,
} from '../studio-emails.js';

/** The network the fixtures were rendered for: the local simulation, as on the rig. */
export const SAMPLE_ENV = { HORIZON_URL: 'http://127.0.0.1:28000', NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015' };

const WEB = 'http://127.0.0.1:25173';
const timeZone = 'America/New_York';
const startsAt = new Date('2026-12-19T23:00:00Z');
const endsAt = new Date('2026-12-20T02:00:00Z');
const expiresAt = new Date('2026-12-25T02:00:00Z');

export interface MailSample {
  name: string;
  /** The link the mail carries, and the part of it that opens the gift or ticket. */
  url: string;
  secret: string;
  /** The id the mail's reference is made from; null for the one mail that takes none. */
  referenceId: string | null;
  render(): StudioEmail;
}

const token = (seed: string) => seed.repeat(4); // 64 hex characters, like a claim link's token
const claimUrl = (secret: string) => WEB + '/claim-pass/' + secret;

function spot(name: string, secret: string, referenceId: string, render: (claim: string) => StudioEmail): MailSample {
  return { name, url: claimUrl(secret), secret, referenceId, render: () => render(claimUrl(secret)) };
}

const event = { eventName: 'Volunteer Night', amount: '3', assetCode: 'XLM', timeZone };
const gift = { projectName: 'Thank-you gifts', amount: '12.5', assetCode: 'XLM', expiresAt, timeZone };
const TICKET = { id: 'cktest0000ticket000000001', code: 'Tk7Qx2Lm' };
const SPOT_PASS = 'cktest0000spotpass0000001';
const GIFT_PASS = 'cktest0000giftpass0000001';
const LOCATOR = '9f8e7d6c5b4a39281706f5e4d3c2b1a0';

export const MAIL_SAMPLES: MailSample[] = [
  {
    name: 'invite',
    url: WEB + '/qr-claim?code=' + TICKET.code + '&src=email',
    secret: TICKET.code,
    referenceId: TICKET.id,
    render: () =>
      renderInviteEmail({ ...event, ticketUrl: WEB + '/qr-claim?code=' + TICKET.code + '&src=email', startsAt, endsAt, referenceId: TICKET.id }),
  },
  spot('spot-saved', token('1a2b3c4d5e6f7081'), SPOT_PASS, (url) =>
    renderSpotSavedEmail({ ...event, claimUrl: url, redemptionOpensAt: endsAt, expiresAt, referenceId: SPOT_PASS })
  ),
  spot('spot-saved-now', token('2b3c4d5e6f708192'), SPOT_PASS, (url) =>
    renderSpotSavedEmail({ ...event, claimUrl: url, redemptionOpensAt: null, expiresAt, referenceId: SPOT_PASS })
  ),
  spot('reminder-open', token('3c4d5e6f708192a3'), SPOT_PASS, (url) =>
    renderClaimReminderEmail({ ...event, kind: 'open', claimUrl: url, expiresAt, referenceId: SPOT_PASS })
  ),
  spot('reminder-last-day', token('4d5e6f708192a3b4'), SPOT_PASS, (url) =>
    renderClaimReminderEmail({ ...event, kind: 'last_day', claimUrl: url, expiresAt, referenceId: SPOT_PASS })
  ),
  spot('gift-reminder-open', token('5e6f708192a3b4c5'), GIFT_PASS, (url) =>
    renderClaimReminderEmail({ kind: 'open', passKind: 'GIFT', eventName: gift.projectName, amount: gift.amount, assetCode: 'XLM', claimUrl: url, expiresAt, timeZone, referenceId: GIFT_PASS })
  ),
  spot('gift-reminder-last-day', token('6f708192a3b4c5d6'), GIFT_PASS, (url) =>
    renderClaimReminderEmail({ kind: 'last_day', passKind: 'GIFT', eventName: gift.projectName, amount: gift.amount, assetCode: 'XLM', claimUrl: url, expiresAt, timeZone, referenceId: GIFT_PASS })
  ),
  spot('gift', token('708192a3b4c5d6e7'), GIFT_PASS, (url) =>
    renderGiftEmail({ ...gift, senderName: 'Grace Hopper', message: 'Thank you <3\nSee you & yours soon', claimUrl: url, referenceId: GIFT_PASS })
  ),
  spot('gift-no-sender', token('8192a3b4c5d6e7f8'), GIFT_PASS, (url) => renderGiftEmail({ ...gift, claimUrl: url, referenceId: GIFT_PASS })),
  {
    name: 'bound-gift',
    url: WEB + '/gift/' + LOCATOR,
    secret: LOCATOR,
    referenceId: null,
    render: () => renderBoundGiftEmail({ link: WEB + '/gift/' + LOCATOR, expiresAt, timeZone }),
  },
];
