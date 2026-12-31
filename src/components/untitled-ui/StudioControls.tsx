// Adapted from Untitled UI React (MIT, see LICENSE in this directory).
// components/base/{progress-indicators/simple-circle,toggle/toggle} and
// components/foundations/featured-icon, using NovaGift's theme tokens and icons.
import type { LucideIcon } from 'lucide-react';
import './fields.css';

export function CircleProgressBar({ label, value }: { label: string; value: number }) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
      className="studio-circle"
    >
      <span>{value}%</span>
      <svg viewBox="0 0 60 60" fill="none" strokeWidth="5" aria-hidden="true">
        <circle stroke="var(--nv-line)" cx="30" cy="30" r="26" />
        {value > 0 && (
          <circle
            stroke="currentColor"
            cx="30"
            cy="30"
            r="26"
            strokeDasharray="100"
            strokeDashoffset={100 - value}
            pathLength="100"
            strokeLinecap="round"
          />
        )}
      </svg>
    </div>
  );
}

export function Toggle({
  label,
  isSelected,
  onChange,
  hideLabel,
  disabled,
  describedBy,
}: {
  label: string;
  isSelected: boolean;
  hideLabel?: boolean;
  disabled?: boolean;
  describedBy?: string;
  onChange: (selected: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={isSelected}
      aria-describedby={describedBy}
      disabled={disabled}
      aria-label={hideLabel ? label : undefined}
      className="studio-toggle"
      onClick={() => onChange(!isSelected)}
    >
      <span aria-hidden="true" className="h-5 w-9 shrink-0 rounded-full p-0.5">
        <span
          className="block h-4 w-4 rounded-full bg-white shadow-sm transition-transform"
          style={{ transform: isSelected ? 'translateX(16px)' : undefined }}
        />
      </span>
      {!hideLabel && label}
    </button>
  );
}

export function FeaturedIcon({ icon: Icon }: { icon: LucideIcon }) {
  return (
    <span className="studio-featured" aria-hidden="true">
      <Icon size={18} strokeWidth={1.9} />
    </span>
  );
}
