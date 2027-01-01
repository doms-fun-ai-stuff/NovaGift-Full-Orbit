import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Payout } from '@/api/funding.api';
import { Brand } from '@/components/layout/Brand';
import './guest.css';

const TONES = {
  error: { page: 'is-error', tag: 'is-muted' },
  warn: { page: 'is-warn', tag: 'is-warn' },
  pass: { page: 'is-pass', tag: 'is-pass' },
  info: { page: 'is-info', tag: 'is-info' },
} as const;

interface GuestNoticeProps {
  tone: keyof typeof TONES;
  tag: string;
  title: string;
  testId?: string;
  /** The logo above it, for a page that a stranger may see first. */
  brand?: boolean;
  children?: ReactNode;
}

/** Full-screen message for guest states that need no gift reveal: errors, holds, used tickets. */
export function GuestNotice({ tone, tag, title, testId, brand, children }: GuestNoticeProps) {
  return (
    <div
      className={`nv-guest-page ${TONES[tone].page}`}
    >
      <div data-testid={testId} className="nv-guest-card">
        {brand && <Brand />}
        <div className={`nv-guest-tag ${TONES[tone].tag}`}>{tag}</div>
        <h1 className="nv-guest-title">{title}</h1>
        {children}
      </div>
    </div>
  );
}

export function GuestLoading({ label }: { label: string }) {
  return (
    <div className="nv-guest-page">
      <div className="nv-guest-loading" role="status">
        <div className="nv-guest-spinner"></div>
        <p className="nv-guest-text">{label}</p>
      </div>
    </div>
  );
}

export function HomeButton({ onClick, label = 'Go to NovaGift', secondary }: { onClick: () => void; label?: string; secondary?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={secondary ? 'nv-button secondary' : 'nv-button'}
    >
      {label}
    </button>
  );
}

export function ReceiptHomeButton({ payout, onClick }: { payout?: Payout | null; onClick: () => void }) {
  const navigate = useNavigate();
  const paid = payout?.status === 'confirmed' && payout.txHash;
  return paid ? <HomeButton onClick={() => navigate('/create')} label="Create a gift of your own" /> : <HomeButton onClick={onClick} />;
}
