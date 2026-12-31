/**
 * Emails for Ticket only events: the invitation or ticket link, a guest's
 * cancellation and the event's cancellation.
 *
 * Every value from an organizer or guest is HTML-escaped, subjects are a
 * single line, links must be http or https, and there are no images, scripts
 * or remote resources. Times are shown in the venue's time zone with the zone
 * named. The preview line carries only the event name and the next step: no
 * link, name or address. Nothing here mentions money: Ticket only has none.
 */
import { calendarData, googleCalendarUrl, removeCalendarEntry } from '../../shared/calendar.js';
import { escapeHtml, formatEventTime } from '../studio-emails.js';

export interface TicketEmail {
  subject: string;
  html: string;
  text: string;
}

export interface TicketEmailEvent {
  name: string;
  venue: string;
  timeZone: string;
  startsAt: Date;
  endsAt: Date;
  rsvpUntil: Date;
  identityCheck: boolean;
}

export type LinkPurpose = 'INVITE' | 'RESEND' | 'REISSUE' | 'RECOVERY';

export interface LinkEmailParams {
  event: TicketEmailEvent;
  guestName: string;
  /** CONFIRMED guests get "your ticket" wording; others are asked to reply. */
  confirmed: boolean;
  /** True only after checking the ticket and event again at dispatch. */
  offerCalendar?: boolean;
  purpose: LinkPurpose;
  url: string;
}

interface Detail {
  label: string;
  value: string;
}

interface Content {
  preview: string;
  heading: string;
  eventName: string;
  paragraphs: string[];
  details: Detail[];
  action: { label: string; url: string } | null;
  calendarUrl?: string | null;
  note: string | null;
  reason: string;
}

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const DARK_MODE_CSS = `
  @media (prefers-color-scheme: dark) {
    .ng-page { background-color: #121117 !important; }
    .ng-card { background-color: #1d1b24 !important; border-color: #353140 !important; }
    .ng-panel { background-color: #26232f !important; }
    .ng-text { color: #eeebf5 !important; }
    .ng-muted { color: #b8b3c6 !important; }
    .ng-link { color: #c0b8ff !important; }
    .ng-footer { border-top-color: #353140 !important; }
  }`;

const PREVIEW_PADDING = '&#8199;&#847; '.repeat(40);

const FOOTER_NOTE = 'NovaGift Ticket only: no payment is taken or made for this event.';

function singleLine(value: string): string {
  return value.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

function webUrl(url: string): string {
  const { protocol } = new URL(url);
  if (protocol !== 'https:' && protocol !== 'http:') throw new Error('Email links must use http or https');
  return url;
}

function zoneLabel(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone.replace(/_/g, ' ');
  } catch {
    return 'UTC';
  }
}

function eventDetails(event: TicketEmailEvent, withReplyBy: boolean): Detail[] {
  return [
    { label: 'Venue', value: singleLine(event.venue) },
    { label: 'Starts', value: formatEventTime(event.startsAt, event.timeZone) },
    { label: 'Ends', value: formatEventTime(event.endsAt, event.timeZone) },
    ...(withReplyBy ? [{ label: 'Reply by', value: formatEventTime(event.rsvpUntil, event.timeZone) }] : []),
    { label: 'Time zone', value: zoneLabel(event.timeZone) },
  ];
}

function detailRows(details: Detail[]): string {
  return details
    .map(
      ({ label, value }) =>
        `<tr><th scope="row" align="left" class="ng-muted" style="padding:10px 16px;font-size:14px;font-weight:600;color:#5d5870;vertical-align:top;white-space:nowrap;">${escapeHtml(label)}</th>` +
        `<td class="ng-text" style="padding:10px 16px;font-size:16px;line-height:1.45;color:#1b1825;">${escapeHtml(value)}</td></tr>`
    )
    .join('');
}

function renderHtml(content: Content): string {
  const url = content.action ? escapeHtml(webUrl(content.action.url)) : null;
  const paragraphs = content.paragraphs
    .map((p) => `<p class="ng-text" style="margin:0 0 16px 0;font-size:17px;line-height:1.55;color:#1b1825;">${escapeHtml(p)}</p>`)
    .join('\n');
  const button =
    url && content.action
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0;">
<tr><td style="border-radius:8px;background-color:#4b3fd6;"><a href="${url}" style="display:inline-block;padding:16px 30px;font-family:${FONT};font-size:17px;font-weight:700;line-height:1.2;color:#ffffff;text-decoration:none;border-radius:8px;">${escapeHtml(content.action.label)}</a></td></tr>
</table>
<p class="ng-muted" style="margin:0 0 20px 0;font-size:14px;line-height:1.5;color:#5d5870;">If the button does not work, copy this link into your browser:<br><a class="ng-link" href="${url}" style="color:#4b3fd6;word-break:break-all;">${url}</a></p>`
      : '';
  const note = content.note
    ? `<p class="ng-text" style="margin:0 0 16px 0;font-size:15px;line-height:1.5;color:#1b1825;">${escapeHtml(content.note)}</p>`
    : '';
  const calendar = content.calendarUrl
    ? `<p><a href="${escapeHtml(webUrl(content.calendarUrl))}" target="_blank" rel="noopener noreferrer">Add to Google Calendar</a></p>`
    : '';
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
<table role="presentation" class="ng-card" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e4e1ee;border-radius:12px;">
<tr><td style="padding:28px 28px 8px 28px;font-family:${FONT};">
<p class="ng-muted" style="margin:0 0 20px 0;font-size:13px;font-weight:700;letter-spacing:0.08em;text-transform:uppercase;color:#5d5870;">NovaGift</p>
<h1 class="ng-text" style="margin:0 0 6px 0;font-size:26px;line-height:1.3;font-weight:700;color:#1b1825;">${escapeHtml(content.heading)}</h1>
<p class="ng-muted" style="margin:0 0 20px 0;font-size:17px;line-height:1.4;color:#5d5870;">${escapeHtml(content.eventName)}</p>
${paragraphs}
<table role="presentation" class="ng-panel" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f6f5fa;border-radius:8px;font-family:${FONT};">${detailRows(content.details)}</table>
${button}
${note}${calendar}
</td></tr>
<tr><td class="ng-muted ng-footer" style="padding:16px 28px 24px 28px;border-top:1px solid #e4e1ee;font-family:${FONT};font-size:13px;line-height:1.5;color:#5d5870;">${escapeHtml(content.reason)}<br>${escapeHtml(FOOTER_NOTE)}</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function renderText(content: Content): string {
  return [
    'NovaGift',
    '',
    content.heading,
    content.eventName,
    '',
    ...content.paragraphs.flatMap((p) => [p, '']),
    ...content.details.map(({ label, value }) => `${label}: ${value}`),
    '',
    ...(content.action ? [`${content.action.label}: ${webUrl(content.action.url)}`, ''] : []),
    ...(content.note ? [content.note, ''] : []),
    ...(content.calendarUrl ? [`Add to Google Calendar: ${webUrl(content.calendarUrl)}`, ''] : []),
    '--',
    content.reason,
    FOOTER_NOTE,
  ].join('\n');
}

function render(subject: string, content: Content): TicketEmail {
  return { subject: singleLine(subject), html: renderHtml(content), text: renderText(content) };
}

const LINK_NOTE =
  'This link is personal and works once. After you open it, keep the page open. If you need it again, ask for a new link on the ticket page with this email address. Please do not forward it.';

/** The invitation, ticket, replacement or recovery link. */
export function renderLinkEmail(params: LinkEmailParams): TicketEmail {
  const { event, confirmed, purpose, url } = params;
  const calendar = confirmed && params.offerCalendar && calendarData({
    name: event.name,
    venue: event.venue,
    timeZone: event.timeZone,
    startsAt: event.startsAt.toISOString(),
    endsAt: event.endsAt.toISOString(),
  });
  const eventName = singleLine(event.name);
  const name = singleLine(params.guestName);
  const greeting = name ? `Hello ${name},` : 'Hello,';

  let subject: string;
  let heading: string;
  let lead: string;
  if (purpose === 'REISSUE') {
    subject = confirmed ? `Your new ticket: ${eventName}` : `Your new invitation link: ${eventName}`;
    heading = confirmed ? 'Your ticket was replaced' : 'Your invitation link was replaced';
    lead = confirmed
      ? 'The organizer issued you a new ticket. Earlier links and QR codes no longer work; use this one.'
      : 'The organizer sent you a new invitation link. Earlier links no longer work; use this one.';
  } else if (purpose === 'RECOVERY') {
    subject = confirmed ? `Your ticket link: ${eventName}` : `Your invitation link: ${eventName}`;
    heading = 'Here is your new link';
    lead = 'Someone asked for a new link to this ticket page using this email address. If that was not you, you can ignore this email.';
  } else if (purpose === 'RESEND') {
    // Sent at any time of the event: the guest may be inside already, or the time to reply may be over.
    subject = confirmed ? `Your ticket: ${eventName}` : `Your invitation: ${eventName}`;
    heading = confirmed ? 'Here is your ticket link' : 'Here is your invitation link';
    lead = confirmed
      ? `You are on the guest list for ${eventName}. Open your ticket page to see your ticket and its current status.`
      : `You are on the invitation list for ${eventName}. Open your invitation page to see its current status.`;
  } else if (confirmed) {
    subject = `Your ticket: ${eventName}`;
    heading = 'Your ticket is ready';
    lead = `You are on the guest list for ${eventName}. Open your ticket to see your entry QR code, and keep it handy for the door.`;
  } else {
    subject = `You are invited: ${eventName}`;
    heading = 'You are invited';
    lead = `You are invited to ${eventName}. Open your invitation to accept or decline.`;
  }

  return render(subject, {
    preview: confirmed ? `Your ticket for ${eventName}. Open it from this email.` : purpose === 'RESEND' ? `Your invitation link for ${eventName}.` : `You are invited to ${eventName}. Reply from this email.`,
    heading,
    eventName,
    paragraphs: [
      greeting,
      lead,
      ...(event.identityCheck
        ? ['Bring photo ID that matches the name on your ticket. Staff will check the name at the door. No ID details are saved.']
        : []),
    ],
    details: eventDetails(event, !confirmed),
    action: { label: confirmed ? 'Open your ticket' : 'Open your invitation', url },
    calendarUrl: calendar ? googleCalendarUrl(calendar) : null,
    note: LINK_NOTE,
    reason: 'The organizer of this event used this address. If you did not expect it, you can ignore it.',
  });
}

/** Tells a guest their ticket or invitation was cancelled by the organizer. */
export function renderGuestCancelledEmail(params: { event: TicketEmailEvent; guestName: string }): TicketEmail {
  const eventName = singleLine(params.event.name);
  const name = singleLine(params.guestName);
  return render(`Your ticket was cancelled: ${eventName}`, {
    preview: `Your place at ${eventName} was cancelled by the organizer.`,
    heading: 'Your ticket was cancelled',
    eventName,
    paragraphs: [
      name ? `Hello ${name},` : 'Hello,',
      'The organizer cancelled your place at this event. Your earlier links and QR code no longer work.',
      removeCalendarEntry,
      'If you think this is a mistake, please contact the organizer directly.',
    ],
    details: eventDetails(params.event, false),
    action: null,
    note: null,
    reason: 'The organizer of this event used this address.',
  });
}

/** Tells a guest the whole event was cancelled. */
export function renderEventCancelledEmail(params: { event: TicketEmailEvent; guestName: string; reason: string }): TicketEmail {
  const eventName = singleLine(params.event.name);
  const name = singleLine(params.guestName);
  const reason = params.reason.trim();
  return render(`Event cancelled: ${eventName}`, {
    preview: `${eventName} has been cancelled by the organizer.`,
    heading: 'This event is cancelled',
    eventName,
    paragraphs: [
      name ? `Hello ${name},` : 'Hello,',
      'The organizer cancelled this event. Your ticket and links no longer admit anyone.',
      ...(reason ? [`Message from the organizer: ${reason}`] : []),
      removeCalendarEntry,
    ],
    details: eventDetails(params.event, false),
    action: null,
    note: null,
    reason: 'The organizer of this event used this address.',
  });
}
