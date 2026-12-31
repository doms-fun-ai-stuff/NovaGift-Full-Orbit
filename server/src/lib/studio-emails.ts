/**
 * Emails for Studio: the ticket invitation, the Save My Spot confirmation and
 * the claim reminders for events, the gift email for a STANDARD project, and
 * the receipt of a saved spot or an emailed gift once it is paid.
 * They share one NovaGift layout so a guest recognises every message about a gift:
 * the wordmark, one action in the logo blue, the same link again to copy, and a
 * reference to quote. Nothing in a mail is loaded from anywhere: the mark is text.
 *
 * Every value that came from a host or guest is HTML-escaped. Times are shown
 * in the event's own timezone and the zone is named, so "6:00 PM" is never
 * ambiguous. The preview line (the snippet an inbox shows beside the subject,
 * often on a lock screen) carries only the event name and the next step: no
 * amounts, notes or links.
 */

import { createHash } from 'node:crypto';
import { isLoopbackUrl } from './stellar-net.js';

export interface StudioEmail {
  subject: string;
  html: string;
  text: string;
}

export interface InviteEmailParams {
  eventName: string;
  amount: string;
  assetCode: string;
  ticketUrl: string;
  startsAt: Date;
  endsAt: Date;
  timeZone?: string | null;
  /** The ticket's id (QrCode.id), never its code. The mail shows mailReference(id); without it, no reference. */
  referenceId?: string | null;
}

export interface SpotSavedEmailParams {
  eventName: string;
  amount: string;
  assetCode: string;
  claimUrl: string;
  /** When the gift can first be collected; null means it can be collected now. */
  redemptionOpensAt: Date | null;
  expiresAt: Date;
  timeZone?: string | null;
  /** The saved spot's id (ClaimPass.id), never its link token. The mail shows mailReference(id); without it, no reference. */
  referenceId?: string | null;
}

export interface ClaimReminderEmailParams {
  kind: 'open' | 'last_day';
  eventName: string;
  amount: string;
  assetCode: string;
  claimUrl: string;
  expiresAt: Date;
  timeZone?: string | null;
  /** SPOT (default): a guest saved a spot at an event. GIFT: a gift a host sent to this address. */
  passKind?: 'SPOT' | 'GIFT';
  /** The id of the spot or gift reminded of (ClaimPass.id), never a link token. The mail shows mailReference(id). */
  referenceId?: string | null;
}

export interface GiftEmailParams {
  projectName: string;
  senderName?: string | null;
  /** The sender's own note, shown as written (escaped, line breaks kept). */
  message?: string | null;
  amount: string;
  assetCode: string;
  claimUrl: string;
  expiresAt: Date;
  timeZone?: string | null;
  /** The gift's id (ClaimPass.id), never its link token. The mail shows mailReference(id); without it, no reference. */
  referenceId?: string | null;
}

export interface BoundGiftEmailParams {
  /** The gift's link. It holds a locator, which opens nothing without the recipient's sign-in. */
  link: string;
  expiresAt: Date;
  timeZone?: string | null;
}

export interface ReceiptEmailParams {
  /** SPOT: a spot saved at an event. GIFT: a gift a host sent to this address. */
  passKind: 'SPOT' | 'GIFT';
  /** The event's name, or the name of a gift's project (which is shown only when it is fit to show). */
  projectName: string;
  senderName?: string | null;
  /** What the ledger says was delivered, for example "6.61" and "USDC". */
  amount: string;
  assetCode: string;
  /** The gift in XLM, when it was converted on the way; null when it was delivered as it was given. */
  convertedFrom?: string | null;
  /** One sentence: why a gift that was to be converted came in XLM. */
  fallback?: string | null;
  /** The wallet that was paid, already shortened. */
  wallet: string;
  confirmedAt: Date;
  timeZone?: string | null;
  txHash: string;
  /** The transaction on the public explorer; null in the local simulation, which has none. */
  explorerUrl: string | null;
  /** The gift's or spot's id (ClaimPass.id). The mail shows mailReference(id), the same as every mail before it. */
  referenceId?: string | null;
}

const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

const PERSONAL_LINK_NOTE =
  'This link is personal: anyone who has it can collect your gift, so please do not forward it.';

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Crockford's alphabet: no I, L, O or U, so a reference survives being read out or typed in.
const REFERENCE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * The reference a mail shows for a gift, a saved spot or a ticket (decision D12): "NG-" and eight characters,
 * for example NG-7K2M-9QXD. It is a label to quote to the host and nothing else. It is made from the record's
 * id by a one-way hash, so the id cannot be read back out of it, and never from a link, a link token, a ticket
 * code or a locator: it opens nothing. null without an id, and then a mail has no reference line.
 *
 * This function is the whole rule: change it here and every mail (and whatever else shows a reference) follows.
 */
export function mailReference(id: string | null | undefined): string | null {
  const key = id?.trim();
  if (!key) return null;
  // 40 bits of the hash, five for each character.
  let bits = createHash('sha256').update('novagift:mail-reference:v1:' + key).digest().readUIntBE(0, 5);
  let label = '';
  for (let i = 0; i < 8; i++) {
    label = REFERENCE_ALPHABET[bits % 32] + label;
    bits = Math.floor(bits / 32);
  }
  return `NG-${label.slice(0, 4)}-${label.slice(4)}`;
}

/** An IANA zone the runtime understands, or UTC when the stored zone is missing or unknown. */
function resolveTimeZone(timeZone?: string | null): string {
  if (!timeZone) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

/** For example "Saturday, December 19, 2026 at 6:00 PM EST". Falls back to UTC for an unknown zone. */
export function formatEventTime(date: Date, timeZone?: string | null): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    timeZone: resolveTimeZone(timeZone),
  }).format(date);
}

/** "America/New_York" reads as "America/New York"; short names such as "EST" alone are ambiguous. */
function zoneLabel(timeZone?: string | null): string {
  return singleLine(resolveTimeZone(timeZone).replace(/_/g, ' '));
}

/** Clean a field before interpolation so the subject, preview and both bodies agree. */
function singleLine(value: string): string {
  return value.replace(/[\u202a-\u202e\u2066-\u2069]/gu, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
}

const DEFAULT_EVENT_NAME = 'NovaGift event';

/** Links come from server configuration, but a non-web scheme in a button would be dangerous. */
function webUrl(url: string): string {
  const { protocol } = new URL(url);
  if (protocol !== 'https:' && protocol !== 'http:') {
    throw new Error('Email links must use http or https');
  }
  return url;
}

const onLocalSimulation = () => isLoopbackUrl(process.env.HORIZON_URL ?? '');

/** Names the network from the network mode: the local simulation (a loopback Horizon), Stellar Testnet, or Stellar. */
function networkLine(): string {
  if (onLocalSimulation()) {
    return 'This gift was sent on a local simulation of Stellar. No real money moved.';
  }
  return process.env.NETWORK_PASSPHRASE === TESTNET_PASSPHRASE
    ? 'Gifts are paid on the Stellar test network. Test XLM has no cash value.'
    : 'Gifts are paid on the Stellar network.';
}

const EMAIL_ADDRESS = /[^\s@]+@[^\s@]+/;

/**
 * A project name fit to show the recipient, or null. The front-door gift names
 * its project after the recipient's address, which must never be the heading
 * of the mail that address receives.
 */
export function publicTitle(name: string): string | null {
  const title = name.trim();
  // Older drafts used “Gift for [name] (GABC…WXYZ)” or “Gift for the wallet GABC…WXYZ”.
  const legacyWallet = /^Gift for .*G[A-Z2-7]{3}…[A-Z2-7]{4}\)?$/s;
  return title && title !== 'Gift to a wallet' && !EMAIL_ADDRESS.test(title) && !legacyWallet.test(title) ? title : null;
}

interface Detail {
  label: string;
  value: string;
  /** A code to read out or copy: set in a fixed-width face, so it keeps to one line on a 320 px screen. */
  code?: boolean;
}

function giftDetail(amount: string, assetCode: string): Detail {
  return { label: 'Gift', value: singleLine(`${amount} ${assetCode}`) };
}

/** Everything one email says; the layout decides how it looks. */
interface EmailContent {
  preview: string;
  heading: string;
  eventName: string;
  intro: string;
  details: Detail[];
  /** The one button, with its link again to copy; null for a mail with nothing to open. */
  action: { label: string; url: string } | null;
  note: string;
  reason: string;
  /** A note the sender wrote, quoted under the introduction. */
  message?: { label: string; lines: string[] } | null;
  /** mailReference(id) of the gift, spot or ticket; shown as the last detail. */
  reference?: string | null;
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

// The blue of the NovaGift signature: the wordmark's ground and the one action.
const LOGO_BLUE = '#0500f1';

// A long name, note or amount wraps inside a 320 px screen instead of widening the mail.
const WRAP = 'word-break:break-word;overflow-wrap:anywhere;';

const CODE_FONT = "ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono','Courier New',monospace";

const FALLBACK_LINE = 'If the button does not work, copy this link into your browser:';

// The wordmark is text in a cell, not a picture: a mail has no address to load one from. A client that strips
// styles shows "NovaGift" in bold on its own line.
const WORDMARK =
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 22px 0;">` +
  `<tr><td class="ng-mark" style="padding:9px 24px 10px 24px;background-color:${LOGO_BLUE};border-radius:50%;font-family:Georgia,'Times New Roman',Times,serif;font-size:19px;font-style:italic;font-weight:700;line-height:1.2;color:#ffffff;"><strong>NovaGift</strong></td></tr>` +
  `</table>`;

// Light colours are inline (every client honours them); the dark palette is a
// media query that clients with a dark mode apply over them.
const DARK_MODE_CSS = `
  @media (prefers-color-scheme: dark) {
    .ng-page { background-color: #121117 !important; }
    .ng-card { background-color: #1d1b24 !important; border-color: #353140 !important; }
    .ng-panel { background-color: #26232f !important; }
    .ng-text { color: #eeebf5 !important; }
    .ng-muted { color: #b8b3c6 !important; }
    .ng-link { color: #a0abff !important; }
    .ng-footer { border-top-color: #353140 !important; }
  }`;

// Invisible padding after the preview stops inbox lists from pulling body text into the snippet.
const PREVIEW_PADDING = '&#8199;&#847; '.repeat(40);

function detailRows(details: Detail[]): string {
  return details
    .map(
      ({ label, value, code }) =>
        `<tr><th scope="row" align="left" class="ng-muted" style="padding:10px 8px 10px 16px;font-size:13px;font-weight:600;color:#5d5870;vertical-align:top;white-space:nowrap;">${escapeHtml(label)}</th>` +
        `<td class="ng-text" style="padding:10px 16px 10px 8px;font-size:${code ? 14 : 15}px;line-height:1.45;color:#1b1825;${WRAP}${code ? `font-family:${CODE_FONT};` : ''}">${escapeHtml(value)}</td></tr>`
    )
    .join('');
}

function messageBlock(message: EmailContent['message']): string {
  if (!message) return '';
  const text = message.lines.map(escapeHtml).join('<br>');
  return (
    `<table role="presentation" class="ng-panel" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 20px 0;table-layout:fixed;background-color:#f6f5fa;border-left:4px solid ${LOGO_BLUE};border-radius:8px;">` +
    `<tr><td style="padding:14px 16px;font-family:${FONT};">` +
    `<p class="ng-muted" style="margin:0 0 6px 0;font-size:13px;font-weight:600;color:#5d5870;${WRAP}">${escapeHtml(message.label)}</p>` +
    `<p class="ng-text" style="margin:0;font-size:15px;line-height:1.5;color:#1b1825;${WRAP}">${text}</p>` +
    `</td></tr></table>\n`
  );
}

/** The details a mail lists, with the reference as the last of them when the mail has one. */
function detailsOf(content: EmailContent): Detail[] {
  return content.reference ? [...content.details, { label: 'Reference', value: content.reference, code: true }] : content.details;
}

function renderHtml(content: EmailContent): string {
  const { action } = content;
  const url = action && escapeHtml(webUrl(action.url));
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<title>${escapeHtml(content.heading)}</title>
<style>${DARK_MODE_CSS}
</style>
</head>
<body class="ng-page" style="margin:0;padding:0;background-color:#f4f3f8;">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;" aria-hidden="true">${escapeHtml(content.preview)}${PREVIEW_PADDING}</div>
<table role="presentation" class="ng-page" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f3f8;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" class="ng-card" width="100%" cellpadding="0" cellspacing="0" border="0" style="table-layout:fixed;max-width:560px;background-color:#ffffff;border:1px solid #e4e1ee;border-radius:12px;">
<tr><td style="padding:28px 28px 8px 28px;font-family:${FONT};">
${WORDMARK}
<h1 class="ng-text" style="margin:0 0 6px 0;font-size:24px;line-height:1.3;font-weight:700;color:#1b1825;${WRAP}">${escapeHtml(content.heading)}</h1>
<p class="ng-muted" style="margin:0 0 20px 0;font-size:16px;line-height:1.4;color:#5d5870;${WRAP}">${escapeHtml(content.eventName)}</p>
<p class="ng-text" style="margin:0 0 20px 0;font-size:16px;line-height:1.55;color:#1b1825;${WRAP}">${escapeHtml(content.intro)}</p>
${messageBlock(content.message)}<table class="ng-panel" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f6f5fa;border-radius:8px;font-family:${FONT};">${detailRows(detailsOf(content))}</table>
${action ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0;">
<tr><td class="ng-button" style="border-radius:999px;background-color:${LOGO_BLUE};"><a href="${url}" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:16px;font-weight:600;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:999px;">${escapeHtml(action.label)}</a></td></tr>
</table>
` : ''}<p class="ng-text" style="margin:${action ? '0' : '20px'} 0 16px 0;font-size:15px;line-height:1.5;color:#1b1825;${WRAP}">${escapeHtml(content.note)}</p>
${action ? `<p class="ng-muted" style="margin:0 0 20px 0;font-size:13px;line-height:1.5;color:#5d5870;${WRAP}">${FALLBACK_LINE}<br><a class="ng-link" href="${url}" style="color:${LOGO_BLUE};word-break:break-all;">${url}</a></p>
` : ''}</td></tr>
<tr><td class="ng-muted ng-footer" style="padding:16px 28px 24px 28px;border-top:1px solid #e4e1ee;font-family:${FONT};font-size:12px;line-height:1.5;color:#5d5870;${WRAP}">${escapeHtml(content.reason)}<br>${escapeHtml(networkLine())}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

/** The plain-text form says everything the HTML shows, in the same order, the link to copy included. */
function renderText(content: EmailContent): string {
  const { action } = content;
  const url = action && webUrl(action.url);
  return [
    'NovaGift',
    '',
    content.heading,
    content.eventName,
    '',
    content.intro,
    '',
    ...(content.message ? [`${content.message.label}:`, ...content.message.lines.map(line => '> ' + line), ''] : []),
    ...detailsOf(content).map(({ label, value }) => `${label}: ${value}`),
    '',
    ...(action ? [`${action.label}: ${url}`, ''] : []),
    content.note,
    '',
    ...(action ? [FALLBACK_LINE, url, ''] : []),
    '--',
    content.reason,
    networkLine(),
  ].join('\n');
}

function render(subject: string, content: EmailContent): StudioEmail {
  return { subject, html: renderHtml(content), text: renderText(content) };
}

export function renderInviteEmail(params: InviteEmailParams): StudioEmail {
  const eventName = singleLine(params.eventName) || DEFAULT_EVENT_NAME;
  const { amount, assetCode, ticketUrl, startsAt, endsAt, timeZone } = params;
  return render(`You are invited: ${eventName}`, {
    preview: `Your ticket for ${eventName} is inside. Nothing is collected until you confirm.`,
    heading: 'You are invited',
    eventName,
    intro: `${eventName} has a thank-you gift waiting for you. Open your ticket during the event to collect it, or save your spot and collect it later.`,
    details: [
      giftDetail(amount, assetCode),
      { label: 'Starts', value: formatEventTime(startsAt, timeZone) },
      { label: 'Ends', value: formatEventTime(endsAt, timeZone) },
      { label: 'Time zone', value: zoneLabel(timeZone) },
    ],
    action: { label: 'View your ticket', url: ticketUrl },
    note: 'Opening the link only shows your ticket. Nothing is collected or reserved until you confirm.',
    reason: 'The host of this event sent this invitation to this address. If you did not expect it, you can ignore it.',
    reference: mailReference(params.referenceId),
  });
}

export function renderSpotSavedEmail(params: SpotSavedEmailParams): StudioEmail {
  const eventName = singleLine(params.eventName) || DEFAULT_EVENT_NAME;
  const { amount, assetCode, claimUrl, redemptionOpensAt, expiresAt, timeZone } = params;
  const expires = formatEventTime(expiresAt, timeZone);
  return render(`Your spot is saved: ${eventName}`, {
    preview: `Your gift from ${eventName} is reserved for you. Keep this email to collect it.`,
    heading: 'Your spot is saved',
    eventName,
    intro: redemptionOpensAt
      ? 'Your gift is reserved for you. You can collect it from the opening time below.'
      : 'Your gift is reserved for you and you can collect it now.',
    details: [
      giftDetail(amount, assetCode),
      { label: 'Opens', value: redemptionOpensAt ? formatEventTime(redemptionOpensAt, timeZone) : 'Now' },
      { label: 'Collect by', value: expires },
      { label: 'Time zone', value: zoneLabel(timeZone) },
    ],
    action: { label: 'Collect your gift', url: claimUrl },
    note: `You will need a Stellar wallet address when you collect. If the gift is not collected by ${expires}, the reservation is released. ${PERSONAL_LINK_NOTE}`,
    reason: 'You asked NovaGift to save your spot with this address.',
    reference: mailReference(params.referenceId),
  });
}

export function renderClaimReminderEmail(params: ClaimReminderEmailParams): StudioEmail {
  if (params.passKind === 'GIFT') return renderGiftReminder(params);
  const eventName = singleLine(params.eventName) || DEFAULT_EVENT_NAME;
  const { kind, amount, assetCode, claimUrl, expiresAt, timeZone } = params;
  const expires = formatEventTime(expiresAt, timeZone);
  const lastDay = kind === 'last_day';
  // The subject wording is the one guests (and the QA harness) already know.
  const subject = lastDay ? `Last Day to Redeem: ${eventName}` : `Redemption Now Open: ${eventName}`;
  return render(subject, {
    preview: lastDay
      ? `Last day to collect your reserved gift from ${eventName}.`
      : `Your reserved gift from ${eventName} is ready to collect.`,
    heading: lastDay ? 'Last day to collect your gift' : 'Your gift is ready to collect',
    eventName,
    intro: lastDay
      ? `Your gift from ${eventName} is still reserved for you, but only until ${expires}.`
      : `Your gift from ${eventName} is still reserved for you and you can collect it now.`,
    details: [
      giftDetail(amount, assetCode),
      { label: 'Collect by', value: expires },
      { label: 'Time zone', value: zoneLabel(timeZone) },
    ],
    action: { label: 'Collect your gift', url: claimUrl },
    note: `You will need a Stellar wallet address when you collect. ${PERSONAL_LINK_NOTE}`,
    reason: 'You asked NovaGift to save your spot with this address.',
    reference: mailReference(params.referenceId),
  });
}

function giftDeadlineNote(expires: string) {
  return `If you do not collect it by ${expires}, this link stops working and the sender can take the gift back. ${PERSONAL_LINK_NOTE}`;
}

/** Reminder for a sent gift, separate from a saved spot at an event. */
function renderGiftReminder(params: ClaimReminderEmailParams): StudioEmail {
  const { kind, amount, assetCode, claimUrl, expiresAt, timeZone } = params;
  const title = publicTitle(singleLine(params.eventName)); // never the recipient's own address
  const expires = formatEventTime(expiresAt, timeZone);
  const lastDay = kind === 'last_day';
  const fromTitle = title ? ` from ${title}` : '';
  return render(lastDay ? `Last day to collect your gift${title ? ': ' + title : ''}` : `Your gift is waiting${title ? ': ' + title : ''}`, {
    preview: lastDay ? `Last day to collect your gift${fromTitle}.` : `Your gift${fromTitle} is waiting for you.`,
    heading: lastDay ? 'Last day to collect your gift' : 'Your gift is waiting',
    eventName: title ?? 'Sent with NovaGift',
    intro: lastDay
      ? `Your gift${fromTitle} is waiting for you, but only until ${expires}.`
      : `Your gift${fromTitle} is waiting for you and you can collect it now.`,
    details: [
      giftDetail(amount, assetCode),
      { label: 'Collect by', value: expires },
      { label: 'Time zone', value: zoneLabel(timeZone) },
    ],
    action: { label: 'Collect your gift', url: claimUrl },
    note: `You will need a Stellar wallet address when you collect. ${giftDeadlineNote(expires)}`,
    reason: 'The sender of this gift sent it to this address. If you did not expect it, you can ignore it.',
    reference: mailReference(params.referenceId),
  });
}

export function renderGiftEmail(params: GiftEmailParams): StudioEmail {
  const { amount, assetCode, claimUrl, expiresAt, timeZone } = params;
  const senderName = singleLine(params.senderName ?? '') || null;
  // Preserve the note's paragraphs. Both renderers must agree on where each quoted line starts.
  const message = params.message?.replace(/\r\n|[\r\v\f\u0085\u2028\u2029]/gu, '\n').trim();
  const title = publicTitle(singleLine(params.projectName));
  const expires = formatEventTime(expiresAt, timeZone);
  const from = senderName ?? title ?? 'someone';
  const subject = senderName ? `${senderName} sent you a gift` : title ? `You have a gift: ${title}` : 'You have a gift';
  return render(subject, {
    preview: `A gift from ${from} is waiting for you. Collect it with your personal link.`,
    // A personal gift is headed by its sender; the project name only when it is fit to show.
    heading: senderName ? `${senderName} sent you a gift` : 'You have a gift',
    eventName: title ?? (senderName ? `From ${senderName}` : 'Sent with NovaGift'),
    intro: senderName
      ? `${senderName} sent you a gift through NovaGift. Open your personal link and enter a Stellar wallet address to collect it.`
      : title
        ? `You have a gift from ${title}. Open your personal link and enter a Stellar wallet address to collect it.`
        : 'Someone sent you a gift through NovaGift. Open your personal link and enter a Stellar wallet address to collect it.',
    details: [
      giftDetail(amount, assetCode),
      { label: 'Collect by', value: expires },
      { label: 'Time zone', value: zoneLabel(timeZone) },
    ],
    action: { label: 'Collect your gift', url: claimUrl },
    note: giftDeadlineNote(expires),
    reason: senderName
      ? `${senderName} sent this gift to this address. If you did not expect it, you can ignore it.`
      : 'The sender of this gift used this address. If you did not expect it, you can ignore it.',
    message: message ? { label: senderName ? `A note from ${senderName}` : 'A note from the sender', lines: message.split('\n') } : null,
    reference: mailReference(params.referenceId),
  });
}

/**
 * The email of a gift bound to a wallet (lib/bound-gift.ts). It says what the link says to a stranger and when the
 * gift ends, and no more: no sender, note, amount, look or recipient, because an address proves nothing about
 * who reads its mail. The page shows the rest to the wallet the gift was sent to. It takes no id and so shows
 * no reference: that stays so until the owner decides otherwise (D12).
 */
export function renderBoundGiftEmail(params: BoundGiftEmailParams): StudioEmail {
  const { link, expiresAt, timeZone } = params;
  const expires = formatEventTime(expiresAt, timeZone);
  return render('A gift is waiting for you', {
    preview: 'A gift is waiting. Sign in with the wallet it was sent to.',
    heading: 'A gift is waiting',
    eventName: 'Sent with NovaGift',
    intro: 'A gift is waiting. Sign in with the wallet it was sent to.',
    details: [
      { label: 'Collect by', value: expires },
      { label: 'Time zone', value: zoneLabel(timeZone) },
    ],
    action: { label: 'Open the gift', url: link },
    note:
      'Open the link in a browser where that wallet is, or on a computer, and sign in with it. Only that wallet can see and ' +
      `collect the gift. If it is not collected by ${expires}, the sender can take it back.`,
    reason: 'Someone sent a gift through NovaGift and gave this address. If you did not expect it, you can ignore it.',
  });
}

/**
 * The receipt of a saved spot or an emailed gift, sent once its payment is on the ledger. It says what the receipt page
 * says and opens nothing: the server keeps only the hash of the gift's link, so there is no link to collect, to reply
 * or to come back with. Its one button, on Testnet, is the transaction on the public explorer. The sender's note is
 * not repeated: the gift email carried it.
 */
export function renderReceiptEmail(params: ReceiptEmailParams): StudioEmail {
  const isSpot = params.passKind === 'SPOT';
  const name = singleLine(params.projectName);
  const senderName = isSpot ? null : singleLine(params.senderName ?? '') || null;
  const title = isSpot ? name || DEFAULT_EVENT_NAME : publicTitle(name);
  const from = senderName ?? title;
  const gift = from ? `Your gift from ${from}` : 'Your gift';
  const { explorerUrl, timeZone } = params;
  const noPublicPage = !explorerUrl && onLocalSimulation() ? 'Recorded on the local simulation, so there is no public explorer page for it. ' : '';
  return render(from ? `Receipt: your gift from ${from}` : 'Receipt: your gift', {
    preview: `${gift} was paid. This is your receipt.`,
    heading: 'Your gift was paid',
    eventName: title ?? (senderName ? `From ${senderName}` : 'Sent with NovaGift'),
    intro: `${gift} was paid to the wallet below. This is your receipt.${params.fallback ? ' ' + params.fallback : ''}`,
    details: [
      { label: 'Delivered', value: singleLine(`${params.amount} ${params.assetCode}`) },
      ...(params.convertedFrom ? [{ label: 'Converted from', value: singleLine(params.convertedFrom) }] : []),
      { label: 'Sent to', value: params.wallet, code: true },
      { label: 'Confirmed', value: formatEventTime(params.confirmedAt, timeZone) },
      { label: 'Time zone', value: zoneLabel(timeZone) },
      { label: 'Transaction hash', value: params.txHash, code: true },
    ],
    action: explorerUrl ? { label: 'View on Stellar Expert', url: explorerUrl } : null,
    note: `${noPublicPage}You do not need to do anything. If you did not collect this gift yourself, tell ${isSpot ? 'the event host' : 'the person who sent it'}.`,
    reason: isSpot
      ? 'A spot was saved with NovaGift using this address.'
      : senderName
        ? `${senderName} sent this gift to this address.`
        : 'The sender of this gift used this address.',
    reference: mailReference(params.referenceId),
  });
}
