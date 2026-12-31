/**
 * The admitted guest's keepsake. Shown only after the door has checked the guest
 * in while the event is open. The parent decides when to show it, owns the live
 * announcement and passes `animate` once for the arrival. This file only draws.
 * The ticket is midnight indigo in both themes, so its contrast never changes.
 */
import { useId } from 'react';
import type { GuestTicket } from '@/api/tickets';
import { formatInZone } from './ticketPresentation';
import './arrival.css';

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

type DayPart = 'morning' | 'afternoon' | 'evening' | 'late' | 'smallHours';

const GREETING: Record<DayPart, { hello: string; farewell: string }> = {
  morning: { hello: 'Good morning', farewell: 'Enjoy your morning.' },
  afternoon: { hello: 'Good afternoon', farewell: 'Enjoy your afternoon.' },
  evening: { hello: 'Good evening', farewell: 'Enjoy your evening.' },
  late: { hello: 'Good evening', farewell: 'Enjoy the night.' },
  smallHours: { hello: 'Into the small hours', farewell: 'Enjoy the night.' },
};

const FALLBACK_GREETING = { hello: 'You’re in', farewell: 'Enjoy yourself.' };

/** The part of the day at the venue when the guest was admitted, or null if the time cannot be read. */
function dayPart(iso: string, timeZone: string): DayPart | null {
  const text = formatInZone(iso, timeZone, 'H');
  if (!/^\d{1,2}$/.test(text)) return null;
  const hour = Number(text);
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 17) return 'afternoon';
  if (hour >= 17 && hour < 22) return 'evening';
  if (hour >= 22) return 'late';
  return 'smallHours';
}

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? '';
}

/** Adds a full stop unless the text already ends a sentence ("Gala!" stays as it is). */
function fullStop(text: string): string {
  return /[.!?…]$/.test(text.trim()) ? '' : '.';
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The event's date at the venue, as a short range when it spans more than one day. */
function eventDate(event: GuestTicket['event']): string {
  const { startsAt, endsAt, timeZone } = event;
  const startDay = formatInZone(startsAt, timeZone, 'yyyy-MM-dd');
  const endDay = formatInZone(endsAt, timeZone, 'yyyy-MM-dd');
  if (!DAY.test(endDay) || startDay === endDay) return formatInZone(startsAt, timeZone, 'EEE d MMM yyyy');
  const sameYear = startDay.slice(0, 4) === endDay.slice(0, 4);
  const start = formatInZone(startsAt, timeZone, sameYear ? 'EEE d MMM' : 'EEE d MMM yyyy');
  return `${start} – ${formatInZone(endsAt, timeZone, 'EEE d MMM yyyy')}`;
}

/** "7:42 PM EST", plus the day when admission fell on a different date from the start. */
function admittedTime(checkedInAt: string, event: GuestTicket['event']): string {
  const time = formatInZone(checkedInAt, event.timeZone, 'h:mm a zzz');
  const admittedDay = formatInZone(checkedInAt, event.timeZone, 'yyyy-MM-dd');
  const startDay = formatInZone(event.startsAt, event.timeZone, 'yyyy-MM-dd');
  if (DAY.test(admittedDay) && DAY.test(startDay) && admittedDay !== startDay) {
    return `${time}, ${formatInZone(checkedInAt, event.timeZone, 'EEE d MMM')}`;
  }
  return time;
}

// ---------------------------------------------------------------------------
// Artwork geometry (computed once)
// ---------------------------------------------------------------------------

const C = 100;
const r2 = (n: number) => Math.round(n * 100) / 100;
const polar = (radius: number, degrees: number): [number, number] => {
  const a = (degrees * Math.PI) / 180;
  return [r2(C + radius * Math.cos(a)), r2(C + radius * Math.sin(a))];
};

/** A scalloped coin edge. Each scallop is a small arc that bulges outward. */
function scallopPath(radius: number, count: number, bulge: number): string {
  let d = '';
  for (let i = 0; i <= count; i++) {
    const [x, y] = polar(radius, (i / count) * 360 - 90);
    d += i === 0 ? `M${x} ${y}` : `A${bulge} ${bulge} 0 0 1 ${x} ${y}`;
  }
  return `${d}Z`;
}

/** Fine milled ticks around the rim. */
function tickPath(inner: number, outer: number, count: number): string {
  let d = '';
  for (let i = 0; i < count; i++) {
    const deg = (i / count) * 360;
    const [x1, y1] = polar(inner, deg);
    const [x2, y2] = polar(outer, deg);
    d += `M${x1} ${y1}L${x2} ${y2}`;
  }
  return d;
}

/** A four point star with concave sides. */
function sparkle(x: number, y: number, s: number): string {
  return `M${x} ${r2(y - s)}Q${x} ${y} ${r2(x + s)} ${y}Q${x} ${y} ${x} ${r2(y + s)}Q${x} ${y} ${r2(x - s)} ${y}Q${x} ${y} ${x} ${r2(y - s)}Z`;
}

const SCALLOP = scallopPath(88, 40, 7.6);
const TICKS = tickPath(82.4, 85.8, 120);
const BAND = 66.8;
/** Ornaments in the lower band: a star at each end of the word, one at the bottom, beads between. */
const RING_STARS = [204, 336, 90].map((deg, i) => {
  const [x, y] = polar(BAND, deg);
  return sparkle(x, y, i === 2 ? 5.2 : 4.2);
}).join('');
const RING_BEADS = Array.from({ length: 7 }, (_, k) => 336 + (k + 1) * 14.25)
  .flatMap((deg) => [deg, 180 - deg])
  .map((deg) => {
    const [x, y] = polar(BAND, deg);
    return `M${r2(x - 1.05)} ${y}a1.05 1.05 0 1 0 2.1 0a1.05 1.05 0 1 0 -2.1 0`;
  })
  .join('');
const CHECK = 'M79.5 101.5L94.5 116L121.5 86';
const GLINT = sparkle(43, 45, 10.5);
const GLINT_SMALL = sparkle(158, 150, 4);

/** Soft specks across the indigo, kept mostly to the margins: x, y, radius, opacity. */
const SPECKS: Array<[number, number, number, number]> = [
  [24, 30, 1.1, 0.7], [48, 74, 0.7, 0.5], [18, 128, 0.9, 0.45], [40, 196, 1.3, 0.6], [22, 262, 0.7, 0.5],
  [56, 318, 1, 0.55], [30, 384, 0.8, 0.4], [334, 26, 0.8, 0.55], [312, 62, 1.2, 0.7], [340, 118, 0.7, 0.45],
  [318, 188, 1, 0.6], [338, 250, 1.3, 0.55], [304, 306, 0.7, 0.45], [328, 372, 1, 0.5], [92, 212, 0.6, 0.4],
  [268, 224, 0.6, 0.4], [100, 300, 0.8, 0.45], [258, 292, 0.7, 0.4], [80, 150, 0.5, 0.35], [282, 148, 0.5, 0.35],
];
const SPECK_SPARKLES = [sparkle(66, 40, 5), sparkle(300, 214, 4), sparkle(44, 300, 3.5)];

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

function Specks() {
  return (
    <svg className="arrival-specks" viewBox="0 0 358 430" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      {SPECKS.map(([x, y, r, o], i) => (
        <circle key={i} cx={x} cy={y} r={r} fill={i % 4 === 0 ? '#f1dfb3' : '#dcd0ff'} opacity={o} />
      ))}
      {SPECK_SPARKLES.map((d, i) => (
        <path key={i} d={d} fill={i === 1 ? '#f1dfb3' : '#e4dbff'} opacity={0.75 - i * 0.12} />
      ))}
    </svg>
  );
}

function AdmissionSeal({ uid }: { uid: string }) {
  const id = (name: string) => `${uid}-${name}`;
  const url = (name: string) => `url(#${id(name)})`;
  const arc = `#${id('arc')}`;
  return (
    <svg className="arrival-seal-art" viewBox="0 0 200 200" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id('gold')} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fbefcf" />
          <stop offset="0.22" stopColor="#e4c37c" />
          <stop offset="0.45" stopColor="#b98a3b" />
          <stop offset="0.62" stopColor="#f2da9c" />
          <stop offset="0.8" stopColor="#a9782d" />
          <stop offset="1" stopColor="#7a5418" />
        </linearGradient>
        <radialGradient id={id('face')} cx="0.38" cy="0.3" r="0.85">
          <stop offset="0" stopColor="#f6e1aa" />
          <stop offset="0.55" stopColor="#d3a95a" />
          <stop offset="1" stopColor="#9b7027" />
        </radialGradient>
        <radialGradient id={id('medal')} cx="0.4" cy="0.32" r="0.8">
          <stop offset="0" stopColor="#fcefcc" />
          <stop offset="0.6" stopColor="#dfba6d" />
          <stop offset="1" stopColor="#a97c2f" />
        </radialGradient>
        <linearGradient id={id('check')} x1="80" y1="86" x2="121" y2="116" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#c89b4a" />
          <stop offset="0.5" stopColor="#9a6f26" />
          <stop offset="1" stopColor="#74511a" />
        </linearGradient>
        <radialGradient id={id('shine')} cx="0.3" cy="0.22" r="0.6">
          <stop offset="0" stopColor="#fffaf0" stopOpacity="0.7" />
          <stop offset="0.55" stopColor="#fffaf0" stopOpacity="0.08" />
          <stop offset="1" stopColor="#fffaf0" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id('shade')} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0.45" stopColor="#3d2606" stopOpacity="0" />
          <stop offset="1" stopColor="#3d2606" stopOpacity="0.38" />
        </linearGradient>
        <radialGradient id={id('glint')}>
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.85" />
          <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
        <path id={id('arc')} d="M39 100A61 61 0 0 1 161 100" fill="none" />
      </defs>

      {/* Scalloped coin and milled rim */}
      <path d={SCALLOP} fill={url('gold')} stroke="#6b4913" strokeWidth="0.8" />
      <circle cx={C} cy={C} r="86.6" fill="none" stroke="#fff2cc" strokeOpacity="0.55" strokeWidth="0.6" />
      <path d={TICKS} stroke="#74501a" strokeOpacity="0.55" strokeWidth="0.7" />
      <circle cx={C} cy={C} r="81.6" fill="none" stroke="#fff1c9" strokeOpacity="0.7" strokeWidth="0.6" />

      {/* Lettered band between fine rules */}
      <circle cx={C} cy={C} r="80" fill={url('face')} stroke="#6b4913" strokeWidth="1.3" />
      <circle cx={C} cy={C} r="77.4" fill="none" stroke="#fff3d1" strokeOpacity="0.75" strokeWidth="0.55" />
      <circle cx={C} cy={C} r="56.2" fill="none" stroke="#fff3d1" strokeOpacity="0.75" strokeWidth="0.55" />

      <g fontFamily="Antonio, 'Inter Variable', sans-serif" fontWeight="700" fontSize="15" letterSpacing="4.2" textAnchor="middle">
        <text fill="#fff6dc" fillOpacity="0.85" transform="translate(-0.3 -0.8)">
          <textPath href={arc} startOffset="51%">ADMITTED</textPath>
        </text>
        <text fill="#4a3009" fillOpacity="0.55" transform="translate(0.4 1)">
          <textPath href={arc} startOffset="51%">ADMITTED</textPath>
        </text>
        <text fill="#7a5419">
          <textPath href={arc} startOffset="51%">ADMITTED</textPath>
        </text>
      </g>
      <path d={RING_STARS} fill="#fff4d4" fillOpacity="0.8" transform="translate(-0.4 -0.6)" />
      <path d={RING_STARS} fill="#7a5419" />
      <path d={RING_BEADS} fill="#fff4d4" fillOpacity="0.7" transform="translate(-0.3 -0.5)" />
      <path d={RING_BEADS} fill="#7a5419" />

      {/* Centre medallion with a raised check */}
      <circle cx={C} cy={C} r="53.6" fill={url('medal')} stroke="#6b4913" strokeWidth="1.3" />
      <circle cx={C} cy={C} r="50" fill="none" stroke="#7a5519" strokeOpacity="0.55" strokeWidth="0.7" strokeDasharray="0.1 2.3" strokeLinecap="round" />
      <circle cx={C} cy={C} r="46.4" fill="none" stroke="#fff3d1" strokeOpacity="0.6" strokeWidth="0.5" />
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <path d={CHECK} stroke="#4a3009" strokeOpacity="0.5" strokeWidth="10" transform="translate(0.8 1.6)" />
        <path d={CHECK} stroke="#fff6dc" strokeOpacity="0.9" strokeWidth="10" transform="translate(-0.6 -0.9)" />
        <path d={CHECK} stroke={url('check')} strokeWidth="8.6" />
      </g>

      {/* Metallic light and the star glint */}
      <path d={SCALLOP} fill={url('shine')} />
      <path d={SCALLOP} fill={url('shade')} />
      <circle cx="43" cy="45" r="13" fill={url('glint')} />
      <path d={GLINT} fill="#fffdf6" />
      <path d={GLINT_SMALL} fill="#fffdf6" fillOpacity="0.7" />
    </svg>
  );
}

function Sparkle() {
  return (
    <svg className="arrival-keepsake-mark" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <path d={sparkle(6, 6, 5.5)} fill="currentColor" />
    </svg>
  );
}

// ---------------------------------------------------------------------------

export default function ArrivalTicket({ data, animate }: { data: GuestTicket; animate: boolean }) {
  const { event, guest } = data;
  const reactId = useId();
  const uid = `arrival${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const checkedInAt = guest.checkedInAt;
  if (!checkedInAt) return null;

  const part = dayPart(checkedInAt, event.timeZone);
  const words = part ? GREETING[part] : FALLBACK_GREETING;
  const first = firstName(guest.name);
  const longName = guest.name.trim().length > 24;

  return (
    <section
      className="arrival"
      data-testid="guest-checked-in"
      data-animate={animate ? 'true' : undefined}
      aria-labelledby={`${uid}-title`}
    >
      <div className="arrival-ticket">
        <div className="arrival-main">
          <Specks />
          <div className="arrival-main-body">
            <p className="arrival-eyebrow">{words.hello}</p>
            <h1 id={`${uid}-title`} className="arrival-title">
              {first ? <>Welcome, {first}{fullStop(first)}</> : 'Welcome.'}
            </h1>
            <p className="arrival-lede">
              You’re officially checked in to <span className="arrival-event">{event.name}</span>
              {fullStop(event.name)}
            </p>

            <div className="arrival-seal" data-testid="guest-arrival-stamp" role="img" aria-label="Gold seal marked Admitted">
              <AdmissionSeal uid={uid} />
              <span className="arrival-seal-sweep" aria-hidden="true" />
            </div>

            <p className="arrival-admitted">
              Admitted at <time dateTime={checkedInAt}>{admittedTime(checkedInAt, event)}</time>
              {guest.gate ? ' · ' + guest.gate : ''}
            </p>
            <p className="arrival-farewell">{words.farewell}</p>
          </div>
        </div>

        <div className="arrival-stub">
          <dl className="arrival-details">
            <div className="arrival-detail arrival-detail--guest">
              <dt>Guest</dt>
              <dd className="arrival-guest" data-long={longName ? 'true' : undefined}>{guest.name}</dd>
            </div>
            <div className="arrival-detail">
              <dt>Date</dt>
              <dd>{eventDate(event)}</dd>
            </div>
            <div className="arrival-detail arrival-detail--venue">
              <dt>Venue</dt>
              <dd>{event.venue}</dd>
            </div>
          </dl>
          <p className="arrival-keepsake">
            <Sparkle />
            <span>{guest.hasKeepsake && 'Keepsake only. '}This ticket can’t be used to enter again.</span>
          </p>
        </div>
      </div>
    </section>
  );
}
