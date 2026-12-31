/**
 * Shared look for Ticket only pages: the orbit hero, buttons, pills, notices and
 * a small accessible dialog. Light surfaces are white; dark surfaces are deep
 * navy; calls to action are a solid royal blue.
 */
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { EventPhase } from './ticketPresentation';
import type { DeliveryStatus, GuestStatus } from '@/api/tickets';

export const HERO_ART = '/gifts/ticket-orbit.webp';

// ---------------------------------------------------------------------------
// Buttons
// ---------------------------------------------------------------------------

type Variant = 'primary' | 'secondary' | 'danger' | 'quiet';

const VARIANTS: Record<Variant, string> = {
  primary:
    'bg-[#1a2bd6] text-white shadow-[0_6px_18px_-8px_rgba(26,43,214,0.7)] hover:bg-[#1422b4] active:bg-[#101b94] disabled:bg-[#1a2bd6]/50 disabled:shadow-none',
  secondary:
    'bg-white text-slate-900 ring-1 ring-inset ring-slate-300 hover:bg-slate-50 dark:bg-white/5 dark:text-slate-100 dark:ring-white/15 dark:hover:bg-white/10',
  danger:
    'bg-white text-red-700 ring-1 ring-inset ring-red-200 hover:bg-red-50 dark:bg-red-500/10 dark:text-red-200 dark:ring-red-400/30 dark:hover:bg-red-500/20',
  quiet: 'text-[#1a2bd6] hover:bg-[#1a2bd6]/5 dark:text-[#9aa6ff] dark:hover:bg-white/5',
};

export function TButton({
  variant = 'primary',
  busy = false,
  className = '',
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; busy?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold tracking-[-0.005em] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a2bd6] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 ${VARIANTS[variant]} ${className}`}
    >
      {busy && <Spinner />}
      {children}
    </button>
  );
}

export function Spinner({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg className={`animate-spin ${className}`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

// ---------------------------------------------------------------------------
// Surfaces
// ---------------------------------------------------------------------------

/** White surface in light mode, deep navy in dark; generous padding, soft edge. */
export function Surface({ children, className = '', as: Tag = 'section', ...rest }: {
  children: ReactNode;
  className?: string;
  as?: 'section' | 'div' | 'aside' | 'article';
  id?: string;
  'data-testid'?: string;
  'aria-labelledby'?: string;
  'aria-label'?: string;
}) {
  return (
    <Tag
      {...rest}
      className={`rounded-[28px] bg-white p-5 shadow-[0_1px_0_rgba(15,23,42,0.04),0_12px_32px_-18px_rgba(15,23,42,0.25)] ring-1 ring-slate-200/70 sm:p-7 dark:bg-[#0f1530] dark:shadow-none dark:ring-white/10 ${className}`}
    >
      {children}
    </Tag>
  );
}

/**
 * The orbit artwork with dark type on its left. The art stays light in both themes
 * so the type keeps its contrast; the star sits on the right.
 */
export function TicketHero({ eyebrow, title, children, actions, compact = false, titleId }: {
  eyebrow?: string;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  compact?: boolean;
  titleId?: string;
}) {
  return (
    <header
      className={`relative overflow-hidden rounded-[32px] bg-[#efe6ff] ring-1 ring-violet-200/70 dark:ring-white/10 ${compact ? 'min-h-[180px]' : 'min-h-[230px] sm:min-h-[260px]'}`}
    >
      <img
        src={HERO_ART}
        alt=""
        aria-hidden="true"
        className="absolute inset-0 h-full w-full object-cover object-[78%_50%] sm:object-right print:hidden"
      />
      {/* A soft wash keeps the left side calm for the type on narrow screens. */}
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-gradient-to-r from-[#f6f0ff]/95 via-[#f6f0ff]/70 to-transparent sm:via-[#f6f0ff]/40"
      />
      <div className={`relative flex h-full flex-col justify-end gap-3 px-6 sm:px-10 ${compact ? 'py-6' : 'py-8 sm:py-10'}`}>
        {eyebrow && (
          <p className="text-[12px] font-semibold uppercase tracking-[0.18em] text-[#3b2a8f]">{eyebrow}</p>
        )}
        <h1
          id={titleId}
          className="max-w-[16ch] [overflow-wrap:anywhere] text-[40px] leading-[0.95] tracking-tight text-[#0b1020] sm:max-w-[20ch] sm:text-[56px]"
        >
          {title}
        </h1>
        {children && <div className="max-w-[34ch] text-[15px] leading-relaxed text-slate-800 sm:max-w-[46ch] sm:text-base">{children}</div>}
        {actions && <div className="mt-2 flex flex-wrap gap-3 print:hidden">{actions}</div>}
      </div>
    </header>
  );
}

// ---------------------------------------------------------------------------
// Pills
// ---------------------------------------------------------------------------

function Pill({ tone, children, testId }: { tone: string; children: ReactNode; testId?: string }) {
  return (
    <span
      data-testid={testId}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[12px] font-semibold leading-none ${tone}`}
    >
      {children}
    </span>
  );
}

const PHASE: Record<EventPhase, { label: string; tone: string }> = {
  upcoming: { label: 'Upcoming', tone: 'bg-[#1a2bd6]/10 text-[#1a2bd6] dark:bg-[#7f8cff]/15 dark:text-[#b8c0ff]' },
  live: { label: 'Happening now', tone: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200' },
  ended: { label: 'Ended', tone: 'bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300' },
  closed: { label: 'Closed', tone: 'bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300' },
  cancelled: { label: 'Cancelled', tone: 'bg-red-100 text-red-800 dark:bg-red-400/15 dark:text-red-200' },
};

/** On the always-light hero art, pills keep their light-theme colours. */
const lightOnly = (tone: string) => tone.split(' ').filter((c) => !c.startsWith('dark:')).join(' ');

export function EventPhasePill({ phase, onArt = false }: { phase: EventPhase; onArt?: boolean }) {
  const p = PHASE[phase];
  return <Pill tone={onArt ? `${lightOnly(p.tone)} bg-white/90!` : p.tone} testId="event-status">{p.label}</Pill>;
}

const GUEST: Record<GuestStatus, { label: string; tone: string }> = {
  INVITED: { label: 'Invited', tone: 'bg-amber-100 text-amber-900 dark:bg-amber-400/15 dark:text-amber-200' },
  CONFIRMED: { label: 'Confirmed', tone: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200' },
  DECLINED: { label: 'Declined', tone: 'bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300' },
  CANCELLED: { label: 'Cancelled', tone: 'bg-red-100 text-red-800 dark:bg-red-400/15 dark:text-red-200' },
};

export function GuestStatusPill({ status }: { status: GuestStatus }) {
  const g = GUEST[status];
  return <Pill tone={g.tone} testId="guest-status">{g.label}</Pill>;
}

const DELIVERY: Record<DeliveryStatus, { label: string; tone: string }> = {
  PENDING: { label: 'Email sending', tone: 'bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-300' },
  SENT: { label: 'Email sent', tone: 'bg-sky-100 text-sky-900 dark:bg-sky-400/15 dark:text-sky-200' },
  FAILED: { label: 'Email failed', tone: 'bg-red-100 text-red-800 dark:bg-red-400/15 dark:text-red-200' },
};

export function DeliveryPill({ delivery }: { delivery: DeliveryStatus }) {
  const d = DELIVERY[delivery];
  return (
    <Pill tone={d.tone} testId="guest-delivery">
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${delivery === 'FAILED' ? 'bg-red-600' : delivery === 'SENT' ? 'bg-sky-600' : 'bg-slate-500'}`} />
      {d.label}
    </Pill>
  );
}

// ---------------------------------------------------------------------------
// Notices
// ---------------------------------------------------------------------------

type Tone = 'info' | 'success' | 'error' | 'warning';

const NOTICE: Record<Tone, string> = {
  info: 'bg-[#1a2bd6]/5 text-[#14208f] ring-[#1a2bd6]/15 dark:bg-[#7f8cff]/10 dark:text-[#cdd3ff] dark:ring-[#7f8cff]/20',
  success: 'bg-emerald-50 text-emerald-900 ring-emerald-200 dark:bg-emerald-400/10 dark:text-emerald-100 dark:ring-emerald-400/25',
  error: 'bg-red-50 text-red-900 ring-red-200 dark:bg-red-400/10 dark:text-red-100 dark:ring-red-400/25',
  warning: 'bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-400/10 dark:text-amber-100 dark:ring-amber-400/25',
};

/** A message in a live region: errors interrupt (alert); the rest are polite (status). */
export function Notice({ tone = 'info', title, children, action, testId }: {
  tone?: Tone;
  title?: string;
  children?: ReactNode;
  action?: ReactNode;
  testId?: string;
}) {
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      data-testid={testId}
      className={`rounded-2xl px-4 py-3.5 text-[15px] leading-relaxed ring-1 ring-inset ${NOTICE[tone]}`}
    >
      {title && <p className="font-semibold">{title}</p>}
      {children && <div className={title ? 'mt-0.5' : ''}>{children}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function LoadingBlock({ label }: { label: string }) {
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-3 px-1 py-10 text-slate-600 dark:text-slate-300">
      <Spinner className="h-5 w-5" />
      <span>{label}</span>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Dialog
// ---------------------------------------------------------------------------

/** A group of choices is one stop for the Tab key: the chosen one. */
const chosenIn = (panel: HTMLElement | null, group: string) =>
  Array.from(panel?.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked') ?? []).some((radio) => radio.name === group);

/**
 * A modal with a title, focus moved inside on open and returned on close,
 * Escape to dismiss and the page behind made inert to clicks.
 */
export function TicketDialog({ open, title, onClose, children, footer, testId }: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer: ReactNode;
  testId?: string;
}) {
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    opener.current = document.activeElement;
    const first = panel.current?.querySelector<HTMLElement>('textarea, input, button');
    (first ?? panel.current)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeRef.current();
      }
      if (e.key === 'Tab' && panel.current) {
        const items = Array.from(
          panel.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]'),
        ).filter((item) => !(item instanceof HTMLInputElement && item.type === 'radio' && !item.checked && chosenIn(panel.current, item.name)));
        if (!items.length) {
          e.preventDefault();
          panel.current.focus();
          return;
        }
        const firstItem = items[0];
        const lastItem = items[items.length - 1];
        const outside = !items.some((item) => item === document.activeElement);
        if (e.shiftKey && (outside || document.activeElement === firstItem)) {
          e.preventDefault();
          lastItem.focus();
        } else if (!e.shiftKey && (outside || document.activeElement === lastItem)) {
          e.preventDefault();
          firstItem.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6 print:hidden">
      <div className="absolute inset-0 bg-slate-950/50 backdrop-blur-[2px]" aria-hidden="true" onClick={onClose} />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        data-testid={testId}
        className="relative max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-[28px] bg-white p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-[28px] dark:bg-[#0f1530] dark:ring-1 dark:ring-white/10"
      >
        <h2 id={titleId} className="text-[28px] leading-tight tracking-tight text-slate-950 dark:text-white">
          {title}
        </h2>
        <div className="mt-3 text-[15px] leading-relaxed text-slate-700 dark:text-slate-300">{children}</div>
        <div className="mt-6 flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">{footer}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Form fields
// ---------------------------------------------------------------------------

export const inputClass =
  'block w-full min-w-0 min-h-12 rounded-2xl border-0 bg-slate-50 px-4 py-3 text-[16px] text-slate-950 ring-1 ring-inset ring-slate-200 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1a2bd6] aria-[invalid=true]:ring-red-400 dark:bg-white/5 dark:text-white dark:ring-white/10 dark:placeholder:text-slate-500 dark:focus:bg-white/10 dark:focus:ring-[#7f8cff]';

export function Field({ label, hint, error, htmlFor, children }: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-[14px] font-semibold text-slate-800 dark:text-slate-200">
        {label}
      </label>
      {children}
      {hint && !error && (
        <p id={`${htmlFor}-hint`} className="text-[13px] leading-snug text-slate-500 dark:text-slate-400">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${htmlFor}-error`} className="text-[13px] font-medium leading-snug text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
    </div>
  );
}

/** A large switch-style checkbox with a title and a line of explanation. */
export function ToggleRow({ id, checked, onChange, title, detail, disabled, testId }: {
  id: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  title: string;
  detail: ReactNode;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <label
      htmlFor={id}
      className={`flex min-h-14 cursor-pointer items-start gap-4 rounded-2xl px-4 py-3.5 ring-1 ring-inset ring-slate-200 transition-colors has-[:checked]:bg-[#1a2bd6]/[0.04] has-[:checked]:ring-[#1a2bd6]/40 dark:ring-white/10 dark:has-[:checked]:bg-[#7f8cff]/10 dark:has-[:checked]:ring-[#7f8cff]/40 ${disabled ? 'opacity-60' : ''}`}
    >
      <input
        id={id}
        type="checkbox"
        role="switch"
        aria-checked={checked}
        data-testid={testId}
        className="peer sr-only"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span
        aria-hidden="true"
        className={`relative mt-0.5 inline-flex h-7 w-12 shrink-0 rounded-full transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[#1a2bd6] peer-focus-visible:ring-offset-2 ${checked ? 'bg-[#1a2bd6]' : 'bg-slate-300 dark:bg-white/20'}`}
      >
        <span className={`absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-6' : 'translate-x-1'}`} />
      </span>
      <span className="min-w-0">
        <span className="block text-[15px] font-semibold text-slate-900 dark:text-white">{title}</span>
        <span className="mt-0.5 block text-[13px] leading-snug text-slate-600 dark:text-slate-400">{detail}</span>
      </span>
    </label>
  );
}
