/** Building blocks for the door scanner: large controls on a near-black navy page. */
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { LoaderCircle, ScanQrCode } from 'lucide-react';

type Variant = 'primary' | 'go' | 'danger' | 'quiet' | 'dark';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-white text-[#0a1030] hover:bg-slate-100',
  dark: 'bg-[#1a1300] text-white hover:bg-black',
  go: 'bg-[#087549] text-white hover:bg-[#06663f]',
  danger: 'bg-[#b4141f] text-white hover:bg-[#9d111b]',
  quiet: 'bg-white/10 text-white ring-1 ring-white/20 hover:bg-white/15',
};

export function DoorButton({
  variant = 'primary',
  className = '',
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex min-h-14 w-full items-center justify-center gap-2.5 rounded-2xl px-5 text-[18px] font-semibold leading-tight transition-colors focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#8da2ff] focus-visible:ring-offset-2 focus-visible:ring-offset-[#070b18] disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:h-6 [&_svg]:w-6 [&_svg]:shrink-0 ${VARIANTS[variant]} ${className}`}
    >
      {children}
    </button>
  );
}

export function DoorSpinner({ className = 'h-6 w-6' }: { className?: string }) {
  return <LoaderCircle aria-hidden="true" className={`animate-spin motion-reduce:animate-none ${className}`} />;
}

/** The NovaGift door mark. */
export function DoorMark({ size = 'h-11 w-11' }: { size?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#3346ff] to-[#7b3fe4] text-white shadow-[0_8px_24px_-10px_rgba(80,90,255,0.9)] ${size}`}
    >
      <ScanQrCode className="h-[58%] w-[58%]" strokeWidth={2.25} />
    </span>
  );
}

/**
 * A bottom sheet for one decision. Focus moves to its heading, stays inside with Tab and
 * goes back to where it was at the end; Escape counts as the cancel action. The page
 * behind it stays mounted (the camera keeps running).
 */
export function DoorSheet({
  title,
  icon,
  onCancel,
  children,
  footer,
  testId,
}: {
  title: string;
  icon?: ReactNode;
  onCancel: () => void;
  children: ReactNode;
  footer: ReactNode;
  testId?: string;
}) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const cancelRef = useRef(onCancel);

  useEffect(() => {
    cancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    const opener = document.activeElement;
    const sheet = sheetRef.current;
    headingRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancelRef.current();
      if (e.key !== 'Tab') return;
      const controls = Array.from(sheet?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? []);
      // From the heading (no control: -1) Tab goes to the first one and Shift+Tab to the last.
      const from = controls.findIndex((control) => control === document.activeElement);
      const next = e.shiftKey ? controls.at(from <= 0 ? -1 : from - 1) : controls[(from + 1) % controls.length];
      e.preventDefault();
      next?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      // Not when the next screen has taken the focus already.
      const now = document.activeElement;
      if (opener instanceof HTMLElement && (now === document.body || sheet?.contains(now))) opener.focus();
    };
  }, []);

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/75 sm:items-center sm:p-6">
      <section
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        data-testid={testId}
        className="max-h-[92dvh] w-full max-w-md overflow-y-auto rounded-t-[28px] bg-[#0f1633] px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-6 text-white ring-1 ring-white/15 sm:rounded-[28px] sm:px-7"
      >
        <div className="flex items-center gap-3">
          {icon}
          <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-[24px] font-bold leading-tight focus:outline-none">
            {title}
          </h2>
        </div>
        <div className="mt-4 text-[17px] leading-relaxed text-slate-200">{children}</div>
        <div className="mt-6 grid gap-3">{footer}</div>
      </section>
    </div>
  );
}
